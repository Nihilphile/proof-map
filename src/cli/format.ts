import { isAttemptNode, isClaimNode, isFactNode } from '../domain/index-graph.js';
import type {
  PathStep,
  ProvedSpecializationMatch,
  SiblingDeadEnd,
} from '../domain/projection.js';
import {
  type BriefL0,
  type BriefL1,
  type EffectiveNodeState,
  type EpistemicStatus,
  type GraphInvariantError,
  type NodeId,
  type ProofGraph,
  ProofMapError,
  type ProofNode,
  type PropagationOrigin,
  type PropagationReceiptLine,
  type PropagationResult,
  type TwoTierFilesManifest,
} from '../domain/types.js';
import { serializeNodeMarkdown } from '../storage/codec.js';
import type { FlagSpec } from './args.js';

export function formatOrigin(origin: PropagationOrigin): string {
  switch (origin.kind) {
    case 'direct':
      return 'direct';
    case 'attempt-proved':
      return `attempt ${origin.attemptId}`;
    case 'needs-refuted':
      return `need ${origin.claimId} refuted`;
    case 'equiv-verified':
      return `equiv ${origin.peerId} (bridge ${origin.bridgeNodeId})`;
    case 'equiv-unverified':
      return `unverified equiv ${origin.peerId}`;
    case 'specializes-exact-refuted':
      return `exact specialization ${origin.childId} refuted`;
    default: {
      const _exhaustive: never = origin;
      return _exhaustive;
    }
  }
}

function isLiveStatus(status: EpistemicStatus): boolean {
  return status === 'open' || status === 'active' || status === 'conditional';
}

function formatByteSize(bytes: number): string {
  if (bytes < 1024) return `${bytes}B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)}KB`;
  return `${(bytes / (1024 * 1024)).toFixed(1)}MB`;
}

function formatFileMetrics(lineCount: number | undefined, sizeBytes: number | undefined): string {
  const parts: string[] = [];
  if (lineCount !== undefined) {
    parts.push(`${lineCount}L`);
  }
  if (sizeBytes !== undefined) {
    parts.push(formatByteSize(sizeBytes));
  }
  return parts.join(', ');
}

function formatExcerpt(text: string): string {
  const lines = text.trim().split('\n');
  if (lines.length <= 1) {
    return lines[0] ?? '';
  }
  return lines.map((line, idx) => (idx === 0 ? line : `    ${line}`)).join('\n');
}

export function formatL0Brief(args: {
  readonly brief: BriefL0;
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}): string {
  const { brief, graph, prop } = args;
  const includedIds = new Set<NodeId>(brief.nodes.map((n) => n.id));
  const sections: string[] = [];

  const rootPart =
    brief.rootGoal !== undefined
      ? ` | root: ${brief.rootGoal} [${prop.states.get(brief.rootGoal)?.effectiveStatus ?? 'open'}]`
      : '';
  sections.push(`MAP: ${brief.workspaceName}${rootPart} | nodes: ${brief.totalNodes}`);

  const goalLines: string[] = [];
  for (const summary of brief.nodes) {
    if (summary.kind !== 'goal') continue;
    const directNote =
      summary.directStatus !== summary.effectiveStatus ? ` (direct: ${summary.directStatus})` : '';
    goalLines.push(`  ${summary.id} [${summary.effectiveStatus}]${directNote} ${summary.statement}`);
  }
  if (goalLines.length > 0) {
    sections.push(`GOAL\n${goalLines.join('\n')}`);
  }

  const frontierLines: string[] = [];
  for (const claim of brief.activeFrontier) {
    const node = graph.nodes.get(claim.id);
    if (!node || !isClaimNode(node)) continue;
    const liveConsumers: string[] = [];
    for (const attemptId of graph.consumersByClaim.get(node.id) ?? []) {
      if (!includedIds.has(attemptId)) continue;
      const attempt = graph.nodes.get(attemptId);
      const attemptState = prop.states.get(attemptId);
      if (
        attempt &&
        isAttemptNode(attempt) &&
        attemptState &&
        attemptState.readiness !== 'closed' &&
        isLiveStatus(attemptState.effectiveStatus)
      ) {
        liveConsumers.push(`${attempt.id}->${attempt.target}`);
      }
    }
    if (node.kind === 'goal' && liveConsumers.length === 0) {
      continue;
    }
    const blocksSuffix =
      liveConsumers.length > 0 ? ` (blocks: ${liveConsumers.join(', ')})` : '';
    frontierLines.push(`  ${claim.id} [${claim.effectiveStatus}] ${claim.statement}${blocksSuffix}`);
  }

  for (const summary of brief.nodes) {
    if (summary.kind !== 'attempt' || !isLiveStatus(summary.effectiveStatus)) continue;
    const node = graph.nodes.get(summary.id);
    const state = prop.states.get(summary.id);
    if (!node || !isAttemptNode(node) || !state) continue;
    const readiness = state.readiness !== undefined ? ` | ${state.readiness}` : '';
    const waitingOn =
      state.blockingNeeds.length > 0 ? ` [needs: ${state.blockingNeeds.join(', ')}]` : '';
    frontierLines.push(
      `  ${node.id} [${state.effectiveStatus}${readiness}] -> ${node.target}: ${node.statement}${waitingOn}`,
    );
  }

  for (const summary of brief.nodes) {
    const node = graph.nodes.get(summary.id);
    if (!node || !isClaimNode(node)) continue;
    for (const eq of node.ownedEquiv) {
      if (!includedIds.has(eq.peer)) continue;
      const bridgeVerified =
        eq.bridge.kind === 'node' && prop.states.get(eq.bridge.nodeId)?.effectiveStatus === 'proved';
      if (bridgeVerified) continue;
      const bridgeLabel =
        eq.bridge.kind === 'open'
          ? 'bridge: open'
          : `bridge: ${eq.bridge.nodeId} (${prop.states.get(eq.bridge.nodeId)?.effectiveStatus ?? 'open'})`;
      frontierLines.push(`  EQUIV ${node.id} <-> ${eq.peer} [${bridgeLabel}]`);
    }
  }

  if (frontierLines.length > 0) {
    sections.push(`FRONTIER\n${frontierLines.join('\n')}`);
  }

  const provedFactLines: string[] = [];
  for (const summary of brief.nodes) {
    const node = graph.nodes.get(summary.id);
    if (!node) continue;
    if (isFactNode(node)) {
      const secSuffix =
        node.sections.length > 0
          ? ` (${node.sections.map((s) => `#${s.slug}`).join(', ')})`
          : '';
      provedFactLines.push(`  ${node.id} [fact] ${node.statement}${secSuffix}`);
      continue;
    }
    if (summary.effectiveStatus === 'proved') {
      let specNote = '';
      if (isClaimNode(node) && node.specializes.length > 0) {
        const specs = node.specializes
          .map((s) => `${s.target} ${s.exact ? 'exact' : 'approx'}: ${s.delta}`)
          .join('; ');
        specNote = ` (specializes ${specs})`;
      }
      const outcomeNote = summary.outcome !== undefined ? ` | ${summary.outcome}` : '';
      provedFactLines.push(
        `  ${node.id} [${node.kind} | proved] ${node.statement}${specNote}${outcomeNote}`,
      );
    }
  }
  if (provedFactLines.length > 0) {
    sections.push(`PROVED / FACTS\n${provedFactLines.join('\n')}`);
  }

  const pitfallLines: string[] = [];
  for (const summary of brief.nodes) {
    if (summary.effectiveStatus !== 'refuted' && summary.effectiveStatus !== 'abandoned') {
      continue;
    }
    const state = prop.states.get(summary.id);
    const reason =
      summary.outcome ??
      (state && state.origin.kind !== 'direct' ? formatOrigin(state.origin) : summary.effectiveStatus);
    pitfallLines.push(
      `  ${summary.id} [${summary.kind} | ${summary.effectiveStatus}] ${summary.statement} | ${reason}`,
    );
  }
  if (pitfallLines.length > 0) {
    sections.push(`PITFALLS\n${pitfallLines.join('\n')}`);
  }

  if (brief.conflicts.length > 0) {
    const conflictLines = brief.conflicts.map(
      (c) =>
        `  ${c.nodeId}: proved (${formatOrigin(c.sources[0])}) vs refuted (${formatOrigin(c.sources[1])})`,
    );
    sections.push(`CONFLICTS\n${conflictLines.join('\n')}`);
  }

  return sections.join('\n\n');
}

export function formatFilesSection(files: TwoTierFilesManifest): string | undefined {
  if (files.curated.length === 0 && files.untracked.length === 0 && files.hiddenCount === 0) {
    return undefined;
  }
  const lines: string[] = [];
  for (const entry of files.curated) {
    const metrics = entry.exists
      ? formatFileMetrics(entry.lineCount, entry.sizeBytes)
      : 'missing';
    const meta = metrics.length > 0 ? `${entry.kind}, ${metrics}` : entry.kind;
    lines.push(`  [curated] ${entry.path} (${meta}) - ${entry.summary}`);
  }
  for (const file of files.untracked) {
    const metrics = formatFileMetrics(file.lineCount, file.sizeBytes);
    lines.push(`  [untracked] ${file.path} (${metrics})`);
  }
  if (files.hiddenCount > 0) {
    lines.push(`  +${files.hiddenCount} more untracked`);
  }
  return `FILES\n${lines.join('\n')}`;
}

export function formatL1Brief(args: {
  readonly brief: BriefL1;
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
  readonly steppingStones: readonly ProvedSpecializationMatch[];
  readonly siblingDeadEnds: readonly SiblingDeadEnd[];
}): string {
  const { brief, graph, prop, steppingStones, siblingDeadEnds } = args;
  const { node, effectiveState } = brief;
  const blocks: string[] = [];

  const readinessTag =
    effectiveState.readiness !== undefined ? ` | ${effectiveState.readiness}` : '';
  const derivedTag =
    effectiveState.effectiveStatus !== node.direct.status || effectiveState.origin.kind !== 'direct'
      ? ` (direct: ${node.direct.status}, via: ${formatOrigin(effectiveState.origin)})`
      : '';

  const headLines = [
    `NODE: ${node.id} [${node.kind} | ${effectiveState.effectiveStatus}${readinessTag}]${derivedTag}`,
    `STMT: ${node.statement}`,
  ];
  if (node.direct.outcome !== undefined) {
    headLines.push(`OUTCOME: ${node.direct.outcome}`);
  }
  blocks.push(headLines.join('\n'));

  if (brief.consumers.length > 0) {
    const lines = brief.consumers.map((c) => {
      const attemptNode = graph.nodes.get(c.id);
      const targetStr = attemptNode && isAttemptNode(attemptNode) ? ` -> ${attemptNode.target}` : '';
      const rTag = c.readiness !== undefined ? ` | ${c.readiness}` : '';
      return `  ${c.id}${targetStr} [${c.effectiveStatus}${rTag}] ${c.statement}`;
    });
    blocks.push(`WAITING ON ${node.id}\n${lines.join('\n')}`);
  }

  if (brief.attempts.length > 0) {
    const lines = brief.attempts.map((a) => {
      const attemptNode = graph.nodes.get(a.id);
      const rTag = a.readiness !== undefined ? ` | ${a.readiness}` : '';
      const needsNote =
        attemptNode && isAttemptNode(attemptNode) && attemptNode.needs.length > 0
          ? ` (needs: ${attemptNode.needs.join(', ')})`
          : '';
      return `  ${a.id} [${a.effectiveStatus}${rTag}] ${a.statement}${needsNote}`;
    });
    blocks.push(`ATTEMPTS\n${lines.join('\n')}`);
  }

  if (brief.needs.length > 0) {
    const lines = brief.needs.map((n) => `  ${n.id} [${n.effectiveStatus}] ${n.statement}`);
    blocks.push(`NEEDS\n${lines.join('\n')}`);
  }

  if (steppingStones.length > 0) {
    const lines = steppingStones.map((s) => {
      const kindTag = s.exact ? 'exact' : 'approx';
      const hopTag = s.hops === 1 ? '1 hop' : `${s.hops} hops`;
      const outNote = s.outcome !== undefined ? ` | ${s.outcome}` : '';
      return `  ${s.claimId} [proved | ${kindTag} | ${hopTag}] ${s.statement} (delta: ${s.deltaPath.join(' -> ')})${outNote}`;
    });
    blocks.push(`STEPPING STONE\n${lines.join('\n')}`);
  }

  if (brief.specializesOut.length > 0) {
    const lines = brief.specializesOut.map((sp) => {
      const st = sp.targetState?.effectiveStatus ?? 'open';
      const kindTag = sp.exact ? 'exact' : 'approx';
      return `  ${sp.target} [${st}] (${kindTag}, delta: ${sp.delta})`;
    });
    blocks.push(`SPECIALIZES\n${lines.join('\n')}`);
  }

  if (brief.equivPeers.length > 0) {
    const lines = brief.equivPeers.map((eq) => {
      const peerStatus = prop.states.get(eq.peer)?.effectiveStatus ?? 'open';
      if (eq.bridge.kind === 'open') {
        return `  ${eq.peer} [${peerStatus}] (bridge: open)`;
      }
      const bridgeStatus = prop.states.get(eq.bridge.nodeId)?.effectiveStatus ?? 'open';
      const verified = bridgeStatus === 'proved' ? 'verified' : 'unverified';
      return `  ${eq.peer} [${peerStatus}] (bridge: ${eq.bridge.nodeId} [${bridgeStatus}], ${verified})`;
    });
    blocks.push(`EQUIV PEERS\n${lines.join('\n')}`);
  }

  if (siblingDeadEnds.length > 0) {
    const lines = siblingDeadEnds.map(
      (d) => `  ${d.attemptId} -> ${d.targetId} [${d.status}]: ${d.reason}`,
    );
    blocks.push(`DEAD ENDS NEARBY\n${lines.join('\n')}`);
  }

  if (brief.factRefs.length > 0) {
    const lines = brief.factRefs.map((ref) => {
      const label = ref.section !== undefined ? `${ref.factId}#${ref.section}` : ref.factId;
      const body = ref.excerpt !== undefined ? formatExcerpt(ref.excerpt) : '(missing)';
      return `  ${label}: ${body}`;
    });
    blocks.push(`PREMISES\n${lines.join('\n')}`);
  }

  if (brief.informedBy.length > 0) {
    const lines = brief.informedBy.map(
      (ib) => `  ${ib.id} [${ib.kind} | ${ib.effectiveStatus}] ${ib.statement}`,
    );
    blocks.push(`INFORMED BY\n${lines.join('\n')}`);
  }

  const filesBlock = formatFilesSection(brief.files);
  if (filesBlock !== undefined) {
    blocks.push(filesBlock);
  }

  return blocks.join('\n\n');
}

export function formatNodeShow(args: {
  readonly node: ProofNode;
  readonly effectiveState: EffectiveNodeState;
  readonly nodesDir: string;
}): string {
  const { node, effectiveState, nodesDir } = args;
  const derivedTag =
    effectiveState.effectiveStatus !== node.direct.status || effectiveState.origin.kind !== 'direct'
      ? ` (direct: ${node.direct.status}, via: ${formatOrigin(effectiveState.origin)})`
      : '';
  const header = `NODE: ${node.id} [${node.kind} | ${effectiveState.effectiveStatus}]${derivedTag} | dir: ${nodesDir}/${node.id}`;
  return `${header}\n\n${serializeNodeMarkdown(node).trimEnd()}`;
}

export function formatPaths(args: {
  readonly from: NodeId;
  readonly to: NodeId;
  readonly paths: readonly (readonly PathStep[])[];
}): string {
  if (args.paths.length === 0) {
    return `No path between ${args.from} and ${args.to}.`;
  }
  return args.paths
    .map((steps) =>
      steps
        .map((step, idx) => (idx === 0 ? step.nodeId : `--${step.via ?? '?'}--> ${step.nodeId}`))
        .join(' '),
    )
    .join('\n');
}

export function formatValidationReport(args: {
  readonly nodeCount: number;
  readonly errors: readonly GraphInvariantError[];
}): string {
  if (args.errors.length === 0) {
    return `OK (${args.nodeCount} nodes, 0 invariant errors)`;
  }
  const lines = [
    `ERROR [E_INVARIANT_VIOLATION]: ${args.errors.length} invariant error(s) across ${args.nodeCount} nodes`,
    ...args.errors.map((err) => `  [${err.kind}] ${err.message}`),
  ];
  return lines.join('\n');
}

export function formatReceipt(args: {
  readonly okLine: string;
  readonly receipts?: readonly PropagationReceiptLine[];
  readonly nextHint?: string;
}): string {
  const lines = [`OK ${args.okLine}`];
  if (args.receipts !== undefined && args.receipts.length > 0) {
    lines.push(`PROPAGATED: ${args.receipts.map((r) => r.summary).join('; ')}`);
  }
  if (args.nextHint !== undefined && args.nextHint.length > 0) {
    lines.push(`NEXT: ${args.nextHint}`);
  }
  return lines.join('\n');
}

function isInvariantErrorItem(
  value: unknown,
): value is { readonly kind: string; readonly message: string } {
  return (
    typeof value === 'object' &&
    value !== null &&
    'kind' in value &&
    typeof value.kind === 'string' &&
    'message' in value &&
    typeof value.message === 'string'
  );
}

export function formatError(err: unknown): string {
  if (err instanceof ProofMapError) {
    const lines = [`ERROR [${err.code}]: ${err.message}`];
    if (err.code === 'E_INVARIANT_VIOLATION' && Array.isArray(err.details)) {
      for (const item of err.details) {
        if (isInvariantErrorItem(item)) {
          lines.push(`  [${item.kind}] ${item.message}`);
        }
      }
    }
    if (err.hint !== undefined) {
      lines.push(`HINT: ${err.hint}`);
    }
    return lines.join('\n');
  }
  const msg = err instanceof Error ? err.message : String(err);
  return `ERROR [E_INTERNAL]: ${msg}`;
}

export interface DescribeActionEntry {
  readonly usage: string;
  readonly summary: string;
  readonly flags: readonly FlagSpec[];
}

export interface DescribeSubResourceEntry {
  readonly path: string;
  readonly summary: string;
}

export function formatDescribe(args: {
  readonly title: string;
  readonly usagePrefix: string;
  readonly actions: readonly DescribeActionEntry[];
  readonly subResources?: readonly DescribeSubResourceEntry[];
  readonly notes?: readonly string[];
}): string {
  const sections: string[] = [args.title];

  const actionLines: string[] = [];
  for (const act of args.actions) {
    actionLines.push(`  ${args.usagePrefix} ${act.usage}`);
    actionLines.push(`    ${act.summary}`);
    for (const flag of act.flags) {
      const hint = flag.valueHint !== undefined ? ` ${flag.valueHint}` : '';
      actionLines.push(`      --${flag.name}${hint}  ${flag.description}`);
    }
  }
  sections.push(`ACTIONS\n${actionLines.join('\n')}`);

  if (args.subResources !== undefined && args.subResources.length > 0) {
    const subLines = args.subResources.map((sub) => `  ${sub.path}  ${sub.summary}`);
    sections.push(`SUB-RESOURCES\n${subLines.join('\n')}`);
  }

  if (args.notes !== undefined && args.notes.length > 0) {
    sections.push(args.notes.join('\n'));
  }

  return sections.join('\n\n');
}
