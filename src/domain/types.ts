import path from 'node:path';

export class ProofMapError extends Error {
  readonly code: string;
  readonly hint?: string;
  readonly details?: unknown;

  constructor(
    code: string,
    message: string,
    options?: {
      readonly hint?: string;
      readonly details?: unknown;
    },
  ) {
    super(message);
    this.name = 'ProofMapError';
    this.code = code;
    if (options?.hint !== undefined) {
      this.hint = options.hint;
    }
    if (options?.details !== undefined) {
      this.details = options.details;
    }
    Object.setPrototypeOf(this, new.target.prototype);
  }
}

export const NODE_ID_PATTERN = /^[A-Z][A-Za-z0-9_-]{0,31}$/;
export const SECTION_SLUG_PATTERN = /^[a-zA-Z][a-zA-Z0-9_-]*$/;

export const NODE_KINDS = ['goal', 'lemma', 'attempt', 'experiment', 'fact'] as const;
export type NodeKind = (typeof NODE_KINDS)[number];

export const CLAIM_KINDS = ['goal', 'lemma'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export const NODE_KIND_PREFIX: Readonly<Record<NodeKind, string>> = {
  goal: 'G',
  lemma: 'L',
  attempt: 'A',
  experiment: 'E',
  fact: 'F',
};

export const NON_TERMINAL_STATUSES = ['open', 'active', 'conditional', 'superseded'] as const;
export type NonTerminalStatus = (typeof NON_TERMINAL_STATUSES)[number];

export const TERMINAL_STATUSES = ['proved', 'refuted', 'abandoned'] as const;
export type TerminalStatus = (typeof TERMINAL_STATUSES)[number];

export const EPISTEMIC_STATUSES = [...NON_TERMINAL_STATUSES, ...TERMINAL_STATUSES] as const;
export type EpistemicStatus = NonTerminalStatus | TerminalStatus;

export function isTerminalStatus(status: EpistemicStatus): status is TerminalStatus {
  return status === 'proved' || status === 'refuted' || status === 'abandoned';
}

export const EVIDENCE_KINDS = ['script', 'plot', 'data', 'log', 'artifact'] as const;
export type EvidenceKind = (typeof EVIDENCE_KINDS)[number];

export type GoalId = string & { readonly __brand: 'GoalId' };
export type LemmaId = string & { readonly __brand: 'LemmaId' };
export type AttemptId = string & { readonly __brand: 'AttemptId' };
export type ExperimentId = string & { readonly __brand: 'ExperimentId' };
export type FactId = string & { readonly __brand: 'FactId' };

export type ClaimId = GoalId | LemmaId;
export type NodeId = ClaimId | AttemptId | ExperimentId | FactId;

export type NodeIdForKind<K extends NodeKind> = K extends 'goal'
  ? GoalId
  : K extends 'lemma'
    ? LemmaId
    : K extends 'attempt'
      ? AttemptId
      : K extends 'experiment'
        ? ExperimentId
        : K extends 'fact'
          ? FactId
          : never;

export type SectionSlug = string & { readonly __brand: 'SectionSlug' };
export type RelWorkspacePath = string & { readonly __brand: 'RelWorkspacePath' };
export type NonEmptyString = string & { readonly __brand: 'NonEmptyString' };

export function isValidNodeId(raw: string): boolean {
  return NODE_ID_PATTERN.test(raw);
}

function assertValidNodeId(raw: string, label: string): string {
  if (!NODE_ID_PATTERN.test(raw)) {
    throw new ProofMapError(
      'E_INVALID_ID',
      `Invalid ${label} '${raw}': must match ${NODE_ID_PATTERN.source}.`,
      { hint: 'Use an uppercase-leading ID of 1-32 ASCII letters, digits, _, or - (e.g., G1, L2, A1).' },
    );
  }
  return raw;
}

export function parseGoalId(raw: string): GoalId {
  return assertValidNodeId(raw, 'GoalId') as GoalId;
}

export function parseLemmaId(raw: string): LemmaId {
  return assertValidNodeId(raw, 'LemmaId') as LemmaId;
}

export function parseAttemptId(raw: string): AttemptId {
  return assertValidNodeId(raw, 'AttemptId') as AttemptId;
}

export function parseExperimentId(raw: string): ExperimentId {
  return assertValidNodeId(raw, 'ExperimentId') as ExperimentId;
}

export function parseFactId(raw: string): FactId {
  return assertValidNodeId(raw, 'FactId') as FactId;
}

export function parseClaimId(raw: string): ClaimId {
  return assertValidNodeId(raw, 'ClaimId') as ClaimId;
}

export function parseNodeId(raw: string): NodeId {
  return assertValidNodeId(raw, 'NodeId') as NodeId;
}

export function parseNodeIdForKind<K extends NodeKind>(kind: K, raw: string): NodeIdForKind<K> {
  switch (kind) {
    case 'goal':
      return parseGoalId(raw) as NodeIdForKind<K>;
    case 'lemma':
      return parseLemmaId(raw) as NodeIdForKind<K>;
    case 'attempt':
      return parseAttemptId(raw) as NodeIdForKind<K>;
    case 'experiment':
      return parseExperimentId(raw) as NodeIdForKind<K>;
    case 'fact':
      return parseFactId(raw) as NodeIdForKind<K>;
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

export function isValidSectionSlug(raw: string): boolean {
  return SECTION_SLUG_PATTERN.test(raw);
}

export function parseSectionSlug(raw: string): SectionSlug {
  if (!SECTION_SLUG_PATTERN.test(raw)) {
    throw new ProofMapError(
      'E_INVALID_SECTION_SLUG',
      `Invalid SectionSlug '${raw}': must match ${SECTION_SLUG_PATTERN.source}.`,
      { hint: 'Use an ASCII-letter-leading slug containing only letters, digits, _, or - (e.g., bounds).' },
    );
  }
  return raw as SectionSlug;
}

export function parseRelWorkspacePath(raw: string): RelWorkspacePath {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ProofMapError('E_INVALID_PATH', 'Workspace relative path must be non-empty.');
  }
  if (trimmed.includes('\0')) {
    throw new ProofMapError('E_INVALID_PATH', `Workspace relative path '${raw}' contains a NUL byte.`);
  }
  if (/^[A-Za-z]:/.test(trimmed)) {
    throw new ProofMapError(
      'E_INVALID_PATH',
      `Workspace relative path '${raw}' must not include a Windows drive letter.`,
    );
  }
  if (trimmed.startsWith('/') || trimmed.startsWith('\\')) {
    throw new ProofMapError(
      'E_INVALID_PATH',
      `Workspace relative path '${raw}' must be relative (no leading slash).`,
    );
  }

  const posixRaw = trimmed.replaceAll('\\', '/');
  const rawSegments = posixRaw.split('/');
  if (rawSegments.some((segment) => segment === '..')) {
    throw new ProofMapError(
      'E_INVALID_PATH',
      `Workspace relative path '${raw}' must not contain parent-directory traversal ('..').`,
    );
  }

  const normalized = path.posix.normalize(posixRaw);
  if (
    normalized.length === 0 ||
    normalized === '.' ||
    normalized === '..' ||
    normalized.startsWith('/') ||
    normalized.startsWith('../') ||
    normalized.endsWith('/')
  ) {
    throw new ProofMapError(
      'E_INVALID_PATH',
      `Workspace relative path '${raw}' normalized to an invalid path '${normalized}'.`,
    );
  }

  return normalized as RelWorkspacePath;
}

export function parseNonEmptyString(raw: string, fieldName = 'value'): NonEmptyString {
  const trimmed = raw.trim();
  if (trimmed.length === 0) {
    throw new ProofMapError('E_INVALID_INPUT', `${fieldName} must be a non-empty string.`);
  }
  return trimmed as NonEmptyString;
}

interface NodeIdSortKey {
  readonly alphaPrefix: string;
  readonly middle: string;
  readonly hasDigits: 0 | 1;
  readonly digits: bigint;
  readonly raw: string;
}

function buildNodeIdSortKey(id: string): NodeIdSortKey {
  const alphaMatch = /^([A-Za-z]+)(.*)$/.exec(id);
  const alphaPrefix = alphaMatch?.[1] ?? '';
  const rest = alphaMatch?.[2] ?? id;
  const digitMatch = /^(.*?)(\d+)$/.exec(rest);
  if (digitMatch && digitMatch[2] !== undefined) {
    return {
      alphaPrefix,
      middle: digitMatch[1] ?? '',
      hasDigits: 1,
      digits: BigInt(digitMatch[2]),
      raw: id,
    };
  }
  return {
    alphaPrefix,
    middle: rest,
    hasDigits: 0,
    digits: 0n,
    raw: id,
  };
}

function compareCodepoints(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

// Tuple projection guarantees a strict total order (transitive even when mixing L2, L10, L1A).
export function compareNodeId(a: string, b: string): number {
  if (a === b) return 0;
  const ka = buildNodeIdSortKey(a);
  const kb = buildNodeIdSortKey(b);

  const alphaCmp = compareCodepoints(ka.alphaPrefix, kb.alphaPrefix);
  if (alphaCmp !== 0) return alphaCmp;

  const middleCmp = compareCodepoints(ka.middle, kb.middle);
  if (middleCmp !== 0) return middleCmp;

  if (ka.hasDigits !== kb.hasDigits) {
    return ka.hasDigits - kb.hasDigits;
  }

  if (ka.digits !== kb.digits) {
    return ka.digits < kb.digits ? -1 : 1;
  }

  return compareCodepoints(ka.raw, kb.raw);
}

export function canonicalEquivOwner(a: ClaimId, b: ClaimId): readonly [ClaimId, ClaimId] {
  return compareNodeId(a, b) <= 0 ? [a, b] : [b, a];
}

export type DirectState =
  | {
      readonly status: TerminalStatus;
      readonly outcome: NonEmptyString;
    }
  | {
      readonly status: NonTerminalStatus;
      readonly outcome?: NonEmptyString;
    };

export interface FactRef {
  readonly factId: FactId;
  readonly section?: SectionSlug;
}

export interface EvidenceEntry {
  readonly path: RelWorkspacePath;
  readonly kind: EvidenceKind;
  readonly summary: NonEmptyString;
}

export interface SpecializesEdge {
  readonly target: ClaimId;
  readonly exact: boolean;
  readonly delta: NonEmptyString;
}

export type EquivBridge =
  | { readonly kind: 'open' }
  | { readonly kind: 'node'; readonly nodeId: NodeId };

export interface EquivEdge {
  readonly peer: ClaimId;
  readonly bridge: EquivBridge;
}

export interface MarkdownSection {
  readonly slug: SectionSlug;
  readonly heading: string;
  readonly level: number;
  readonly body: string;
}

export interface ProofNodeBase {
  readonly statement: NonEmptyString;
  readonly direct: DirectState;
  readonly body: string;
  readonly sections: readonly MarkdownSection[];
  readonly facts: readonly FactRef[];
  readonly informedBy: readonly NodeId[];
  readonly evidence: readonly EvidenceEntry[];
  readonly supersedes?: readonly NodeId[];
}

export interface GoalNode extends ProofNodeBase {
  readonly kind: 'goal';
  readonly id: GoalId;
  readonly specializes: readonly SpecializesEdge[];
  readonly ownedEquiv: readonly EquivEdge[];
}

export interface LemmaNode extends ProofNodeBase {
  readonly kind: 'lemma';
  readonly id: LemmaId;
  readonly specializes: readonly SpecializesEdge[];
  readonly ownedEquiv: readonly EquivEdge[];
}

export type ClaimNode = GoalNode | LemmaNode;

export interface AttemptNode extends ProofNodeBase {
  readonly kind: 'attempt';
  readonly id: AttemptId;
  readonly target: ClaimId;
  readonly needs: readonly ClaimId[];
}

export interface ExperimentNode extends ProofNodeBase {
  readonly kind: 'experiment';
  readonly id: ExperimentId;
}

export interface FactNode extends ProofNodeBase {
  readonly kind: 'fact';
  readonly id: FactId;
}

export type ProofNode = ClaimNode | AttemptNode | ExperimentNode | FactNode;

export const DEFAULT_NODES_DIR = '.proof-map/nodes';

export interface WorkspaceConfig {
  readonly name: string;
  readonly rootGoal?: GoalId;
  readonly nodesDir: string;
}

export interface SpecializesInEdge {
  readonly child: ClaimId;
  readonly exact: boolean;
  readonly delta: NonEmptyString;
}

export interface SymmetricEquivEdge {
  readonly peer: ClaimId;
  readonly bridge: EquivBridge;
  readonly owner: ClaimId;
}

export interface ProofGraph {
  readonly rootDir: string;
  readonly config: WorkspaceConfig;
  readonly nodes: ReadonlyMap<NodeId, ProofNode>;
  readonly attemptsByClaim: ReadonlyMap<ClaimId, readonly AttemptId[]>;
  readonly consumersByClaim: ReadonlyMap<ClaimId, readonly AttemptId[]>;
  readonly specializesIn: ReadonlyMap<ClaimId, readonly SpecializesInEdge[]>;
  readonly equivAdjacency: ReadonlyMap<ClaimId, readonly SymmetricEquivEdge[]>;
  readonly informsIn: ReadonlyMap<NodeId, readonly NodeId[]>;
  readonly factConsumers: ReadonlyMap<FactId, readonly NodeId[]>;
}

export type AttemptReadiness = 'waiting' | 'ready' | 'conditional-ready' | 'blocked' | 'closed';

export type PropagationOrigin =
  | { readonly kind: 'direct' }
  | { readonly kind: 'attempt-proved'; readonly attemptId: AttemptId }
  | { readonly kind: 'needs-refuted'; readonly claimId: ClaimId }
  | { readonly kind: 'equiv-verified'; readonly peerId: ClaimId; readonly bridgeNodeId: NodeId }
  | { readonly kind: 'equiv-unverified'; readonly peerId: ClaimId }
  | { readonly kind: 'specializes-exact-refuted'; readonly childId: ClaimId };

export interface EpistemicConflict {
  readonly nodeId: NodeId;
  readonly kind: 'proved-and-refuted';
  readonly sources: readonly [PropagationOrigin, PropagationOrigin];
}

export interface EffectiveNodeState {
  readonly nodeId: NodeId;
  readonly effectiveStatus: EpistemicStatus;
  readonly readiness?: AttemptReadiness;
  readonly origin: PropagationOrigin;
  readonly blockingNeeds: readonly ClaimId[];
}

export interface PropagationResult {
  readonly states: ReadonlyMap<NodeId, EffectiveNodeState>;
  readonly conflicts: readonly EpistemicConflict[];
}

export interface PropagationReceiptLine {
  readonly nodeId: NodeId;
  readonly summary: string;
}

export type GraphInvariantError =
  | {
      readonly kind: 'reduces-to-cycle';
      readonly cycle: readonly NodeId[];
      readonly message: string;
    }
  | {
      readonly kind: 'specializes-cycle';
      readonly cycle: readonly ClaimId[];
      readonly message: string;
    }
  | {
      readonly kind: 'dangling-ref';
      readonly nodeId: NodeId;
      readonly field: string;
      readonly targetId: NodeId;
      readonly message: string;
    }
  | {
      readonly kind: 'missing-section';
      readonly nodeId: NodeId;
      readonly factId: FactId;
      readonly section: SectionSlug;
      readonly message: string;
    }
  | {
      readonly kind: 'kind-mismatch';
      readonly nodeId: NodeId;
      readonly field: string;
      readonly targetId: NodeId;
      readonly expectedKinds: readonly NodeKind[];
      readonly actualKind: NodeKind;
      readonly message: string;
    }
  | {
      readonly kind: 'split-equiv-owner';
      readonly nodeId: ClaimId;
      readonly peerId: ClaimId;
      readonly expectedOwner: ClaimId;
      readonly message: string;
    }
  | {
      readonly kind: 'missing-evidence-file';
      readonly nodeId: NodeId;
      readonly path: RelWorkspacePath;
      readonly message: string;
    }
  | {
      readonly kind: 'epistemic-conflict';
      readonly conflict: EpistemicConflict;
      readonly message: string;
    }
  | {
      readonly kind: 'self-edge';
      readonly nodeId: NodeId;
      readonly field: string;
      readonly message: string;
    }
  | {
      readonly kind: 'duplicate-edge';
      readonly nodeId: NodeId;
      readonly field: string;
      readonly targetId: NodeId;
      readonly message: string;
    };

export interface CuratedEvidenceFile extends EvidenceEntry {
  readonly exists: boolean;
  readonly lineCount?: number;
  readonly sizeBytes?: number;
}

export interface UntrackedWorkspaceFile {
  readonly path: RelWorkspacePath;
  readonly lineCount?: number;
  readonly sizeBytes: number;
}

export interface TwoTierFilesManifest {
  readonly curated: readonly CuratedEvidenceFile[];
  readonly untracked: readonly UntrackedWorkspaceFile[];
  readonly hiddenCount: number;
}

export interface BriefL0NodeSummary {
  readonly id: NodeId;
  readonly kind: NodeKind;
  readonly statement: string;
  readonly directStatus: EpistemicStatus;
  readonly effectiveStatus: EpistemicStatus;
  readonly readiness?: AttemptReadiness;
  readonly outcome?: string;
}

export interface BriefL0 {
  readonly workspaceName: string;
  readonly rootGoal?: GoalId;
  readonly totalNodes: number;
  readonly countsByKind: Readonly<Record<NodeKind, number>>;
  readonly countsByStatus: Readonly<Record<EpistemicStatus, number>>;
  readonly activeFrontier: readonly BriefL0NodeSummary[];
  readonly readyAttempts: readonly BriefL0NodeSummary[];
  readonly openGoals: readonly BriefL0NodeSummary[];
  readonly conflicts: readonly EpistemicConflict[];
  readonly nodes: readonly BriefL0NodeSummary[];
}

export interface BriefL1 {
  readonly node: ProofNode;
  readonly effectiveState: EffectiveNodeState;
  readonly files: TwoTierFilesManifest;
  readonly attempts: readonly BriefL0NodeSummary[];
  readonly needs: readonly BriefL0NodeSummary[];
  readonly consumers: readonly BriefL0NodeSummary[];
  readonly specializesOut: readonly {
    readonly target: ClaimId;
    readonly exact: boolean;
    readonly delta: NonEmptyString;
    readonly targetState?: EffectiveNodeState;
  }[];
  readonly specializesIn: readonly {
    readonly child: ClaimId;
    readonly exact: boolean;
    readonly delta: NonEmptyString;
    readonly childState?: EffectiveNodeState;
  }[];
  readonly equivPeers: readonly SymmetricEquivEdge[];
  readonly factRefs: readonly {
    readonly factId: FactId;
    readonly section?: SectionSlug;
    readonly excerpt?: string;
  }[];
  readonly informedBy: readonly BriefL0NodeSummary[];
  readonly informs: readonly BriefL0NodeSummary[];
}

export type ViewerEdgeKind =
  | 'attempts'
  | 'needs'
  | 'specializes'
  | 'equiv'
  | 'informed-by'
  | 'uses-fact';

export interface ViewerEdge {
  readonly id: string;
  readonly kind: ViewerEdgeKind;
  readonly source: NodeId;
  readonly target: NodeId;
  readonly label?: string;
  readonly exact?: boolean;
  readonly verified?: boolean;
  readonly section?: SectionSlug;
}

export interface ViewerNode {
  readonly id: NodeId;
  readonly kind: NodeKind;
  readonly statement: string;
  readonly directStatus: EpistemicStatus;
  readonly effectiveStatus: EpistemicStatus;
  readonly outcome?: string;
  readonly readiness?: AttemptReadiness;
  readonly origin: PropagationOrigin;
  readonly blockingNeeds: readonly ClaimId[];
  readonly bodyMarkdown: string;
  readonly sections: readonly MarkdownSection[];
  readonly files: TwoTierFilesManifest;
  readonly workspaceRelDir: string;
}

export interface ViewerGraph {
  readonly workspaceName: string;
  readonly rootGoal?: GoalId;
  readonly generatedAt: string;
  readonly nodes: readonly ViewerNode[];
  readonly edges: readonly ViewerEdge[];
  readonly conflicts: readonly EpistemicConflict[];
  readonly goalScopes?: Readonly<Record<string, readonly NodeId[]>>;
}
