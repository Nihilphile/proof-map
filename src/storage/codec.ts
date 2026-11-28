import yaml from 'yaml';
import { z } from 'zod';
import {
  DEFAULT_NODES_DIR,
  type DirectState,
  EVIDENCE_KINDS,
  EPISTEMIC_STATUSES,
  type EquivBridge,
  type EquivEdge,
  type EvidenceEntry,
  type NodeId,
  ProofMapError,
  type ProofNode,
  type ProofNodeBase,
  type SpecializesEdge,
  type WorkspaceConfig,
  isTerminalStatus,
  parseAttemptId,
  parseClaimId,
  parseExperimentId,
  parseFactId,
  parseGoalId,
  parseLemmaId,
  parseNodeId,
  parseNonEmptyString,
  parseRelWorkspacePath,
} from '../domain/types.js';
import { formatFactRef, parseFactRef, parseMarkdownSections } from './sections.js';

const evidenceEntryRawSchema = z
  .object({
    path: z.string(),
    kind: z.enum(EVIDENCE_KINDS),
    summary: z.string(),
  })
  .strict();

const specializesEdgeRawSchema = z
  .object({
    target: z.string(),
    exact: z.boolean(),
    delta: z.string(),
  })
  .strict();

const equivEdgeRawSchema = z
  .object({
    peer: z.string(),
    bridge: z.string(),
  })
  .strict();

const baseFrontmatterShape = {
  id: z.string(),
  statement: z.string(),
  status: z.enum(EPISTEMIC_STATUSES),
  outcome: z.string().optional(),
  facts: z.array(z.string()).optional(),
  informed_by: z.array(z.string()).optional(),
  evidence: z.array(evidenceEntryRawSchema).optional(),
  supersedes: z.array(z.string()).optional(),
};

const goalFrontmatterSchema = z
  .object({
    ...baseFrontmatterShape,
    kind: z.literal('goal'),
    specializes: z.array(specializesEdgeRawSchema).optional(),
    equiv: z.array(equivEdgeRawSchema).optional(),
  })
  .strict();

const lemmaFrontmatterSchema = z
  .object({
    ...baseFrontmatterShape,
    kind: z.literal('lemma'),
    specializes: z.array(specializesEdgeRawSchema).optional(),
    equiv: z.array(equivEdgeRawSchema).optional(),
  })
  .strict();

const attemptFrontmatterSchema = z
  .object({
    ...baseFrontmatterShape,
    kind: z.literal('attempt'),
    target: z.string(),
    needs: z.array(z.string()).optional(),
  })
  .strict();

const experimentFrontmatterSchema = z
  .object({
    ...baseFrontmatterShape,
    kind: z.literal('experiment'),
  })
  .strict();

const factFrontmatterSchema = z
  .object({
    ...baseFrontmatterShape,
    kind: z.literal('fact'),
  })
  .strict();

const nodeFrontmatterSchema = z.discriminatedUnion('kind', [
  goalFrontmatterSchema,
  lemmaFrontmatterSchema,
  attemptFrontmatterSchema,
  experimentFrontmatterSchema,
  factFrontmatterSchema,
]);

const workspaceConfigRawSchema = z
  .object({
    name: z.string().min(1),
    root_goal: z.string().optional(),
    nodes_dir: z.string().min(1).optional(),
  })
  .strict();

function splitFrontmatter(raw: string): { readonly yamlText: string; readonly body: string } {
  const normalized = raw.replaceAll('\r\n', '\n');
  if (!normalized.startsWith('---\n')) {
    throw new ProofMapError(
      'E_INVALID_NODE_MARKDOWN',
      'node.md must start with YAML frontmatter delimited by "---".',
    );
  }

  const closingMatch = /\n---(?:\n|$)/.exec(normalized.slice(3));
  if (!closingMatch || closingMatch.index === undefined) {
    throw new ProofMapError(
      'E_INVALID_NODE_MARKDOWN',
      'node.md YAML frontmatter is missing a closing "---" delimiter.',
    );
  }

  const yamlText = normalized.slice(4, 3 + closingMatch.index);
  const afterClose = normalized.slice(3 + closingMatch.index + closingMatch[0].length);

  let body = afterClose;
  if (body.startsWith('\n')) {
    body = body.slice(1);
  }
  if (body.endsWith('\n')) {
    body = body.slice(0, -1);
  }

  return { yamlText, body };
}

function parseDirectState(
  status: (typeof EPISTEMIC_STATUSES)[number],
  rawOutcome: string | undefined,
  nodeId: string,
): DirectState {
  if (isTerminalStatus(status)) {
    if (rawOutcome === undefined || rawOutcome.trim().length === 0) {
      throw new ProofMapError(
        'E_MISSING_OUTCOME',
        `Node '${nodeId}' has terminal status '${status}' and requires a non-empty outcome.`,
        { hint: 'Provide a concise non-empty outcome explaining why this node reached its terminal status.' },
      );
    }
    return {
      status,
      outcome: parseNonEmptyString(rawOutcome, 'outcome'),
    };
  }

  if (rawOutcome !== undefined && rawOutcome.trim().length > 0) {
    return {
      status,
      outcome: parseNonEmptyString(rawOutcome, 'outcome'),
    };
  }
  return { status };
}

function parseEvidenceList(
  entries: readonly z.infer<typeof evidenceEntryRawSchema>[] | undefined,
): readonly EvidenceEntry[] {
  if (!entries || entries.length === 0) return [];
  return entries.map((entry) => ({
    path: parseRelWorkspacePath(entry.path),
    kind: entry.kind,
    summary: parseNonEmptyString(entry.summary, 'evidence.summary'),
  }));
}

function parseSpecializesList(
  edges: readonly z.infer<typeof specializesEdgeRawSchema>[] | undefined,
): readonly SpecializesEdge[] {
  if (!edges || edges.length === 0) return [];
  return edges.map((edge) => ({
    target: parseClaimId(edge.target),
    exact: edge.exact,
    delta: parseNonEmptyString(edge.delta, 'specializes.delta'),
  }));
}

function parseEquivBridge(raw: string): EquivBridge {
  const trimmed = raw.trim();
  if (trimmed === 'open') {
    return { kind: 'open' };
  }
  return { kind: 'node', nodeId: parseNodeId(trimmed) };
}

function parseEquivList(
  edges: readonly z.infer<typeof equivEdgeRawSchema>[] | undefined,
): readonly EquivEdge[] {
  if (!edges || edges.length === 0) return [];
  return edges.map((edge) => ({
    peer: parseClaimId(edge.peer),
    bridge: parseEquivBridge(edge.bridge),
  }));
}

export function parseNodeMarkdown(args: {
  readonly idFromDir: string;
  readonly raw: string;
}): ProofNode {
  const { yamlText, body } = splitFrontmatter(args.raw);

  let parsedYaml: unknown;
  try {
    parsedYaml = yaml.parse(yamlText);
  } catch (err) {
    throw new ProofMapError(
      'E_INVALID_YAML',
      `Failed to parse YAML frontmatter for node '${args.idFromDir}': ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const result = nodeFrontmatterSchema.safeParse(parsedYaml);
  if (!result.success) {
    throw new ProofMapError(
      'E_INVALID_NODE_FRONTMATTER',
      `Invalid frontmatter in node '${args.idFromDir}': ${result.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ')}`,
      { details: result.error.issues },
    );
  }

  const fm = result.data;
  if (fm.id !== args.idFromDir) {
    throw new ProofMapError(
      'E_NODE_ID_MISMATCH',
      `Node frontmatter id '${fm.id}' does not match directory name '${args.idFromDir}'.`,
    );
  }

  const sections = parseMarkdownSections(body);
  const direct = parseDirectState(fm.status, fm.outcome, fm.id);
  const supersedes: readonly NodeId[] | undefined =
    fm.supersedes && fm.supersedes.length > 0 ? fm.supersedes.map(parseNodeId) : undefined;

  const base: ProofNodeBase = {
    statement: parseNonEmptyString(fm.statement, 'statement'),
    direct,
    body,
    sections,
    facts: (fm.facts ?? []).map(parseFactRef),
    informedBy: (fm.informed_by ?? []).map(parseNodeId),
    evidence: parseEvidenceList(fm.evidence),
    ...(supersedes !== undefined ? { supersedes } : {}),
  };

  switch (fm.kind) {
    case 'goal':
      return {
        ...base,
        kind: 'goal',
        id: parseGoalId(fm.id),
        specializes: parseSpecializesList(fm.specializes),
        ownedEquiv: parseEquivList(fm.equiv),
      };
    case 'lemma':
      return {
        ...base,
        kind: 'lemma',
        id: parseLemmaId(fm.id),
        specializes: parseSpecializesList(fm.specializes),
        ownedEquiv: parseEquivList(fm.equiv),
      };
    case 'attempt':
      return {
        ...base,
        kind: 'attempt',
        id: parseAttemptId(fm.id),
        target: parseClaimId(fm.target),
        needs: (fm.needs ?? []).map(parseClaimId),
      };
    case 'experiment':
      return {
        ...base,
        kind: 'experiment',
        id: parseExperimentId(fm.id),
      };
    case 'fact':
      return {
        ...base,
        kind: 'fact',
        id: parseFactId(fm.id),
      };
    default: {
      const _exhaustive: never = fm;
      return _exhaustive;
    }
  }
}

export function serializeNodeMarkdown(node: ProofNode): string {
  const fm: Record<string, unknown> = {
    id: node.id,
    kind: node.kind,
    statement: node.statement,
    status: node.direct.status,
  };

  if (node.direct.outcome !== undefined) {
    fm['outcome'] = node.direct.outcome;
  }

  switch (node.kind) {
    case 'goal':
    case 'lemma': {
      if (node.specializes.length > 0) {
        fm['specializes'] = node.specializes.map((edge) => ({
          target: edge.target,
          exact: edge.exact,
          delta: edge.delta,
        }));
      }
      if (node.ownedEquiv.length > 0) {
        fm['equiv'] = node.ownedEquiv.map((edge) => ({
          peer: edge.peer,
          bridge: edge.bridge.kind === 'open' ? 'open' : edge.bridge.nodeId,
        }));
      }
      break;
    }
    case 'attempt': {
      fm['target'] = node.target;
      if (node.needs.length > 0) {
        fm['needs'] = [...node.needs];
      }
      break;
    }
    case 'experiment':
    case 'fact':
      break;
    default: {
      const _exhaustive: never = node;
      return _exhaustive;
    }
  }

  if (node.facts.length > 0) {
    fm['facts'] = node.facts.map(formatFactRef);
  }
  if (node.informedBy.length > 0) {
    fm['informed_by'] = [...node.informedBy];
  }
  if (node.evidence.length > 0) {
    fm['evidence'] = node.evidence.map((entry) => ({
      path: entry.path,
      kind: entry.kind,
      summary: entry.summary,
    }));
  }
  if (node.supersedes !== undefined && node.supersedes.length > 0) {
    fm['supersedes'] = [...node.supersedes];
  }

  const yamlText = yaml.stringify(fm, { lineWidth: 0 });
  const normalizedBody = node.body.replaceAll('\r\n', '\n');
  if (normalizedBody.length === 0) {
    return `---\n${yamlText}---\n`;
  }
  return `---\n${yamlText}---\n\n${normalizedBody}\n`;
}

export function parseConfigYaml(raw: string): WorkspaceConfig {
  let parsed: unknown;
  try {
    parsed = yaml.parse(raw);
  } catch (err) {
    throw new ProofMapError(
      'E_INVALID_CONFIG',
      `Failed to parse .proof-map/config.yaml: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const result = workspaceConfigRawSchema.safeParse(parsed);
  if (!result.success) {
    throw new ProofMapError(
      'E_INVALID_CONFIG',
      `Invalid .proof-map/config.yaml: ${result.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ')}`,
      { details: result.error.issues },
    );
  }

  const name = parseNonEmptyString(result.data.name, 'config.name');
  const nodesDir =
    result.data.nodes_dir !== undefined
      ? parseRelWorkspacePath(result.data.nodes_dir)
      : DEFAULT_NODES_DIR;

  if (result.data.root_goal !== undefined) {
    return {
      name,
      rootGoal: parseGoalId(result.data.root_goal),
      nodesDir,
    };
  }

  return {
    name,
    nodesDir,
  };
}

export function serializeConfigYaml(config: WorkspaceConfig): string {
  const raw: Record<string, unknown> = {
    name: config.name,
  };
  if (config.rootGoal !== undefined) {
    raw['root_goal'] = config.rootGoal;
  }
  raw['nodes_dir'] = config.nodesDir;
  return yaml.stringify(raw, { lineWidth: 0 });
}
