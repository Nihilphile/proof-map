import { isAttemptNode, isClaimNode, isFactNode } from './index-graph.js';
import {
  type AttemptId,
  type BriefL0,
  type BriefL0NodeSummary,
  type BriefL1,
  type ClaimId,
  EPISTEMIC_STATUSES,
  type EffectiveNodeState,
  type EpistemicStatus,
  NODE_KINDS,
  type NodeId,
  type NodeKind,
  type ProofGraph,
  ProofMapError,
  type ProofNode,
  type PropagationResult,
  type TwoTierFilesManifest,
  type ViewerEdge,
  type ViewerGraph,
  type ViewerNode,
  compareNodeId,
} from './types.js';

const EMPTY_FILES_MANIFEST: TwoTierFilesManifest = {
  curated: [],
  untracked: [],
  hiddenCount: 0,
};

function requireEffectiveState(prop: PropagationResult, id: NodeId): EffectiveNodeState {
  const state = prop.states.get(id);
  if (!state) {
    throw new ProofMapError(
      'E_INTERNAL_STATE',
      `Propagation state missing for node '${id}'.`,
    );
  }
  return state;
}

function toNodeSummary(node: ProofNode, state: EffectiveNodeState): BriefL0NodeSummary {
  return {
    id: node.id,
    kind: node.kind,
    statement: node.statement,
    directStatus: node.direct.status,
    effectiveStatus: state.effectiveStatus,
    ...(state.readiness !== undefined ? { readiness: state.readiness } : {}),
    ...(node.direct.outcome !== undefined ? { outcome: node.direct.outcome } : {}),
  };
}

function isLiveStatus(status: EpistemicStatus): boolean {
  return status === 'open' || status === 'active' || status === 'conditional';
}

function collectFocusedSubgraph(graph: ProofGraph, startId: NodeId): ReadonlySet<NodeId> {
  const included = new Set<NodeId>();
  const expanded = new Set<NodeId>();
  const queue: NodeId[] = [];

  const includeOnly = (id: NodeId): void => {
    if (graph.nodes.has(id)) {
      included.add(id);
    }
  };

  const enqueue = (id: NodeId): void => {
    if (!graph.nodes.has(id)) return;
    included.add(id);
    if (!expanded.has(id)) {
      expanded.add(id);
      queue.push(id);
    }
  };

  const startNode = graph.nodes.get(startId);
  if (!startNode) {
    return included;
  }

  enqueue(startId);
  if (isAttemptNode(startNode)) {
    includeOnly(startNode.target);
  } else if (isFactNode(startNode)) {
    for (const consumerId of graph.factConsumers.get(startNode.id) ?? []) {
      includeOnly(consumerId);
    }
  } else if (startNode.kind === 'experiment') {
    for (const informedId of graph.informsIn.get(startNode.id) ?? []) {
      includeOnly(informedId);
    }
  }

  for (let head = 0; head < queue.length; head += 1) {
    const currId = queue[head];
    if (currId === undefined) break;
    const node = graph.nodes.get(currId);
    if (!node) continue;

    for (const factRef of node.facts) {
      includeOnly(factRef.factId);
    }
    for (const srcId of node.informedBy) {
      includeOnly(srcId);
    }
    if (node.supersedes !== undefined) {
      for (const supId of node.supersedes) {
        includeOnly(supId);
      }
    }

    if (isClaimNode(node)) {
      for (const attemptId of graph.attemptsByClaim.get(node.id) ?? []) {
        enqueue(attemptId);
      }
      for (const specIn of graph.specializesIn.get(node.id) ?? []) {
        enqueue(specIn.child);
      }
      for (const eq of graph.equivAdjacency.get(node.id) ?? []) {
        enqueue(eq.peer);
        if (eq.bridge.kind === 'node') {
          enqueue(eq.bridge.nodeId);
        }
      }
    } else if (isAttemptNode(node)) {
      for (const needId of node.needs) {
        enqueue(needId);
      }
    }
  }

  return included;
}

function countLiveConsumers(
  claimId: ClaimId,
  graph: ProofGraph,
  prop: PropagationResult,
  includedIds: ReadonlySet<NodeId>,
): number {
  const consumers = graph.consumersByClaim.get(claimId) ?? [];
  let count = 0;
  for (const attemptId of consumers) {
    if (!includedIds.has(attemptId)) continue;
    const state = prop.states.get(attemptId);
    if (state && state.readiness !== 'closed' && isLiveStatus(state.effectiveStatus)) {
      count += 1;
    }
  }
  return count;
}

export function projectL0Brief(args: {
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
  readonly focusId?: NodeId;
}): BriefL0 {
  const { graph, prop, focusId } = args;

  let includedIds: ReadonlySet<NodeId>;
  if (focusId !== undefined) {
    if (!graph.nodes.has(focusId)) {
      throw new ProofMapError('E_NOT_FOUND', `Focus node '${focusId}' not found in workspace.`);
    }
    includedIds = collectFocusedSubgraph(graph, focusId);
  } else {
    includedIds = new Set(graph.nodes.keys());
  }

  const sortedIds = [...includedIds].sort(compareNodeId);

  const countsByKind: Record<NodeKind, number> = {
    goal: 0,
    lemma: 0,
    attempt: 0,
    experiment: 0,
    fact: 0,
  };
  for (const kind of NODE_KINDS) {
    countsByKind[kind] = 0;
  }

  const countsByStatus: Record<EpistemicStatus, number> = {
    open: 0,
    active: 0,
    conditional: 0,
    superseded: 0,
    proved: 0,
    refuted: 0,
    abandoned: 0,
  };
  for (const status of EPISTEMIC_STATUSES) {
    countsByStatus[status] = 0;
  }

  const nodes: BriefL0NodeSummary[] = [];
  const openGoals: BriefL0NodeSummary[] = [];
  const readyAttempts: BriefL0NodeSummary[] = [];
  const frontierCandidates: {
    readonly summary: BriefL0NodeSummary;
    readonly liveConsumers: number;
  }[] = [];

  for (const id of sortedIds) {
    const node = graph.nodes.get(id);
    if (!node) continue;
    const state = requireEffectiveState(prop, id);
    const summary = toNodeSummary(node, state);

    countsByKind[node.kind] += 1;
    countsByStatus[state.effectiveStatus] += 1;
    nodes.push(summary);

    if (node.kind === 'goal' && isLiveStatus(state.effectiveStatus)) {
      openGoals.push(summary);
    }

    if (isAttemptNode(node) && state.readiness === 'ready') {
      readyAttempts.push(summary);
    }

    if (isClaimNode(node) && isLiveStatus(state.effectiveStatus)) {
      frontierCandidates.push({
        summary,
        liveConsumers: countLiveConsumers(node.id, graph, prop, includedIds),
      });
    }
  }

  frontierCandidates.sort((a, b) => {
    if (b.liveConsumers !== a.liveConsumers) {
      return b.liveConsumers - a.liveConsumers;
    }
    return compareNodeId(a.summary.id, b.summary.id);
  });

  const activeFrontier = frontierCandidates.map((item) => item.summary);
  const conflicts = prop.conflicts.filter((c) => includedIds.has(c.nodeId));

  return {
    workspaceName: graph.config.name,
    ...(graph.config.rootGoal !== undefined ? { rootGoal: graph.config.rootGoal } : {}),
    totalNodes: nodes.length,
    countsByKind,
    countsByStatus,
    activeFrontier,
    readyAttempts,
    openGoals,
    conflicts,
    nodes,
  };
}

function summarizeIds(
  ids: readonly NodeId[],
  graph: ProofGraph,
  prop: PropagationResult,
): readonly BriefL0NodeSummary[] {
  const summaries: BriefL0NodeSummary[] = [];
  for (const id of ids) {
    const node = graph.nodes.get(id);
    if (!node) continue;
    const state = requireEffectiveState(prop, id);
    summaries.push(toNodeSummary(node, state));
  }
  return summaries;
}

export function projectL1Brief(args: {
  readonly id: NodeId;
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
  readonly filesByNode: ReadonlyMap<NodeId, TwoTierFilesManifest>;
}): BriefL1 {
  const { id, graph, prop, filesByNode } = args;
  const node = graph.nodes.get(id);
  if (!node) {
    throw new ProofMapError('E_NOT_FOUND', `Node '${id}' not found in workspace.`);
  }

  const effectiveState = requireEffectiveState(prop, id);
  const files = filesByNode.get(id) ?? EMPTY_FILES_MANIFEST;

  const attempts = isClaimNode(node)
    ? summarizeIds(graph.attemptsByClaim.get(node.id) ?? [], graph, prop)
    : [];
  const needs = isAttemptNode(node)
    ? summarizeIds([...node.needs].sort(compareNodeId), graph, prop)
    : [];
  const consumers = isClaimNode(node)
    ? summarizeIds(graph.consumersByClaim.get(node.id) ?? [], graph, prop)
    : [];

  const specializesOut = isClaimNode(node)
    ? [...node.specializes]
        .sort((a, b) => compareNodeId(a.target, b.target))
        .map((spec) => {
          const targetState = prop.states.get(spec.target);
          return {
            target: spec.target,
            exact: spec.exact,
            delta: spec.delta,
            ...(targetState !== undefined ? { targetState } : {}),
          };
        })
    : [];

  const specializesIn = isClaimNode(node)
    ? (graph.specializesIn.get(node.id) ?? []).map((spec) => {
        const childState = prop.states.get(spec.child);
        return {
          child: spec.child,
          exact: spec.exact,
          delta: spec.delta,
          ...(childState !== undefined ? { childState } : {}),
        };
      })
    : [];

  const equivPeers = isClaimNode(node) ? (graph.equivAdjacency.get(node.id) ?? []) : [];

  const factRefs = node.facts.map((ref) => {
    const factNode = graph.nodes.get(ref.factId);
    let excerpt: string | undefined;
    if (factNode && isFactNode(factNode)) {
      if (ref.section !== undefined) {
        const sec = factNode.sections.find((s) => s.slug === ref.section);
        if (sec) {
          excerpt = sec.body.length > 0 ? sec.body : sec.heading;
        }
      } else {
        excerpt = factNode.statement;
      }
    }
    return {
      factId: ref.factId,
      ...(ref.section !== undefined ? { section: ref.section } : {}),
      ...(excerpt !== undefined ? { excerpt } : {}),
    };
  });

  const informedBy = summarizeIds([...node.informedBy].sort(compareNodeId), graph, prop);
  const informs = summarizeIds(graph.informsIn.get(node.id) ?? [], graph, prop);

  return {
    node,
    effectiveState,
    files,
    attempts,
    needs,
    consumers,
    specializesOut,
    specializesIn,
    equivPeers,
    factRefs,
    informedBy,
    informs,
  };
}

export interface ProvedSpecializationMatch {
  readonly claimId: ClaimId;
  readonly hops: number;
  readonly exact: boolean;
  readonly deltaPath: readonly string[];
  readonly statement: string;
  readonly outcome?: string;
}

export function findNearestProvedSpecializations(args: {
  readonly claimId: ClaimId;
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}): readonly ProvedSpecializationMatch[] {
  const { claimId, graph, prop } = args;
  const visited = new Set<ClaimId>([claimId]);
  const matches: ProvedSpecializationMatch[] = [];

  interface QueueEntry {
    readonly id: ClaimId;
    readonly hops: number;
    readonly exact: boolean;
    readonly deltaPath: readonly string[];
  }

  const queue: QueueEntry[] = [{ id: claimId, hops: 0, exact: true, deltaPath: [] }];

  for (let head = 0; head < queue.length; head += 1) {
    const curr = queue[head];
    if (!curr) break;

    const incoming = graph.specializesIn.get(curr.id) ?? [];
    for (const edge of incoming) {
      if (visited.has(edge.child)) continue;
      visited.add(edge.child);

      const childNode = graph.nodes.get(edge.child);
      if (!childNode || !isClaimNode(childNode)) continue;

      const nextHops = curr.hops + 1;
      const nextExact = curr.exact && edge.exact;
      const nextDeltaPath = [...curr.deltaPath, edge.delta];
      const childState = prop.states.get(edge.child);

      if (childState?.effectiveStatus === 'proved') {
        matches.push({
          claimId: edge.child,
          hops: nextHops,
          exact: nextExact,
          deltaPath: nextDeltaPath,
          statement: childNode.statement,
          ...(childNode.direct.outcome !== undefined ? { outcome: childNode.direct.outcome } : {}),
        });
      } else {
        queue.push({
          id: edge.child,
          hops: nextHops,
          exact: nextExact,
          deltaPath: nextDeltaPath,
        });
      }
    }
  }

  matches.sort((a, b) => {
    if (a.hops !== b.hops) return a.hops - b.hops;
    return compareNodeId(a.claimId, b.claimId);
  });

  return matches;
}

export interface SiblingDeadEnd {
  readonly attemptId: AttemptId;
  readonly targetId: ClaimId;
  readonly status: EpistemicStatus;
  readonly reason: string;
}

function describeDeadEndReason(node: ProofNode, state: EffectiveNodeState): string {
  if (node.direct.outcome !== undefined) {
    return node.direct.outcome;
  }
  if (state.origin.kind === 'needs-refuted') {
    return `need ${state.origin.claimId} refuted`;
  }
  return `marked ${state.effectiveStatus}`;
}

export function findSiblingDeadEnds(args: {
  readonly id: NodeId;
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}): readonly SiblingDeadEnd[] {
  const { id, graph, prop } = args;
  const node = graph.nodes.get(id);
  if (!node) return [];

  const targetClaims = new Set<ClaimId>();
  let excludeAttemptId: AttemptId | undefined;

  if (isAttemptNode(node)) {
    targetClaims.add(node.target);
    excludeAttemptId = node.id;
  } else if (isClaimNode(node)) {
    targetClaims.add(node.id);
    const consumers = graph.consumersByClaim.get(node.id) ?? [];
    for (const attemptId of consumers) {
      const attempt = graph.nodes.get(attemptId);
      if (attempt && isAttemptNode(attempt)) {
        targetClaims.add(attempt.target);
      }
    }
  } else {
    return [];
  }

  const results = new Map<AttemptId, SiblingDeadEnd>();
  for (const targetId of [...targetClaims].sort(compareNodeId)) {
    const attemptIds = graph.attemptsByClaim.get(targetId) ?? [];
    for (const attemptId of attemptIds) {
      if (attemptId === excludeAttemptId) continue;
      if (results.has(attemptId)) continue;
      const attempt = graph.nodes.get(attemptId);
      const state = prop.states.get(attemptId);
      if (!attempt || !isAttemptNode(attempt) || !state) continue;
      if (state.effectiveStatus !== 'refuted' && state.effectiveStatus !== 'abandoned') {
        continue;
      }
      results.set(attemptId, {
        attemptId,
        targetId,
        status: state.effectiveStatus,
        reason: describeDeadEndReason(attempt, state),
      });
    }
  }

  return [...results.values()].sort((a, b) => {
    const targetCmp = compareNodeId(a.targetId, b.targetId);
    if (targetCmp !== 0) return targetCmp;
    return compareNodeId(a.attemptId, b.attemptId);
  });
}

export interface PathStep {
  readonly nodeId: NodeId;
  readonly via?: string;
}

interface DirectedStep {
  readonly nextId: NodeId;
  readonly via: string;
}

function getPathNeighbors(graph: ProofGraph, nodeId: NodeId): readonly DirectedStep[] {
  const node = graph.nodes.get(nodeId);
  if (!node) return [];

  const out: DirectedStep[] = [];
  const seen = new Set<string>();
  const add = (nextId: NodeId, via: string): void => {
    if (!graph.nodes.has(nextId)) return;
    const key = `${nextId}|${via}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push({ nextId, via });
  };

  if (isClaimNode(node)) {
    for (const attemptId of graph.attemptsByClaim.get(node.id) ?? []) {
      add(attemptId, 'attempts');
    }
    for (const consumerId of graph.consumersByClaim.get(node.id) ?? []) {
      add(consumerId, 'needed-by');
    }
    for (const spec of node.specializes) {
      add(spec.target, 'specializes');
    }
    for (const specIn of graph.specializesIn.get(node.id) ?? []) {
      add(specIn.child, 'specialized-by');
    }
    for (const eq of graph.equivAdjacency.get(node.id) ?? []) {
      add(eq.peer, 'equiv');
    }
  } else if (isAttemptNode(node)) {
    for (const needId of node.needs) {
      add(needId, 'needs');
    }
    add(node.target, 'target');
  } else if (isFactNode(node)) {
    for (const consumerId of graph.factConsumers.get(node.id) ?? []) {
      add(consumerId, 'used-by');
    }
  }

  for (const factRef of node.facts) {
    add(factRef.factId, 'uses-fact');
  }
  for (const srcId of node.informedBy) {
    add(srcId, 'informed-by');
  }
  for (const dstId of graph.informsIn.get(node.id) ?? []) {
    add(dstId, 'informs');
  }

  out.sort((a, b) => {
    const idCmp = compareNodeId(a.nextId, b.nextId);
    if (idCmp !== 0) return idCmp;
    return a.via < b.via ? -1 : a.via > b.via ? 1 : 0;
  });

  return out;
}

export function findPathsBetween(args: {
  readonly graph: ProofGraph;
  readonly from: NodeId;
  readonly to: NodeId;
  readonly maxPaths?: number;
}): readonly (readonly PathStep[])[] {
  const { graph, from, to } = args;
  const maxPaths = Math.max(1, args.maxPaths ?? 5);

  if (!graph.nodes.has(from)) {
    throw new ProofMapError('E_NOT_FOUND', `Source node '${from}' not found in workspace.`);
  }
  if (!graph.nodes.has(to)) {
    throw new ProofMapError('E_NOT_FOUND', `Target node '${to}' not found in workspace.`);
  }
  if (from === to) {
    return [[{ nodeId: from }]];
  }

  const MAX_EXPANSIONS = 10_000;
  const found: (readonly PathStep[])[] = [];
  const queue: (readonly PathStep[])[] = [[{ nodeId: from }]];
  let expansions = 0;

  for (let head = 0; head < queue.length && found.length < maxPaths && expansions < MAX_EXPANSIONS; head += 1) {
    const currentPath = queue[head];
    if (!currentPath) break;
    const lastStep = currentPath[currentPath.length - 1];
    if (!lastStep) continue;
    expansions += 1;

    const visitedInPath = new Set<NodeId>(currentPath.map((s) => s.nodeId));
    const neighbors = getPathNeighbors(graph, lastStep.nodeId);

    for (const step of neighbors) {
      if (visitedInPath.has(step.nextId)) continue;
      const nextPath: readonly PathStep[] = [
        ...currentPath,
        { nodeId: step.nextId, via: step.via },
      ];
      if (step.nextId === to) {
        found.push(nextPath);
        if (found.length >= maxPaths) {
          break;
        }
      } else {
        queue.push(nextPath);
      }
    }
  }

  return found;
}

export function projectViewerGraph(args: {
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
  readonly filesByNode: ReadonlyMap<NodeId, TwoTierFilesManifest>;
  readonly generatedAt?: string;
}): ViewerGraph {
  const { graph, prop, filesByNode } = args;
  const sortedIds = [...graph.nodes.keys()].sort(compareNodeId);

  const nodes: ViewerNode[] = [];
  const edges: ViewerEdge[] = [];
  const goalScopes: Record<string, readonly NodeId[]> = {};
  let hasGoals = false;

  for (const id of sortedIds) {
    const node = graph.nodes.get(id);
    if (!node) continue;
    const state = requireEffectiveState(prop, id);

    if (node.kind === 'goal') {
      hasGoals = true;
      goalScopes[node.id] = [...collectFocusedSubgraph(graph, node.id)].sort(compareNodeId);
    }

    nodes.push({
      id: node.id,
      kind: node.kind,
      statement: node.statement,
      directStatus: node.direct.status,
      effectiveStatus: state.effectiveStatus,
      ...(node.direct.outcome !== undefined ? { outcome: node.direct.outcome } : {}),
      ...(state.readiness !== undefined ? { readiness: state.readiness } : {}),
      origin: state.origin,
      blockingNeeds: state.blockingNeeds,
      bodyMarkdown: node.body,
      sections: node.sections,
      files: filesByNode.get(node.id) ?? EMPTY_FILES_MANIFEST,
      workspaceRelDir: `${graph.config.nodesDir}/${node.id}`,
    });

    if (isAttemptNode(node)) {
      edges.push({
        id: `attempts:${node.id}->${node.target}`,
        kind: 'attempts',
        source: node.id,
        target: node.target,
      });
      for (const needId of [...node.needs].sort(compareNodeId)) {
        edges.push({
          id: `needs:${node.id}->${needId}`,
          kind: 'needs',
          source: node.id,
          target: needId,
        });
      }
    } else if (isClaimNode(node)) {
      for (const spec of [...node.specializes].sort((a, b) => compareNodeId(a.target, b.target))) {
        edges.push({
          id: `specializes:${node.id}->${spec.target}`,
          kind: 'specializes',
          source: node.id,
          target: spec.target,
          label: spec.delta,
          exact: spec.exact,
        });
      }
      for (const eq of [...node.ownedEquiv].sort((a, b) => compareNodeId(a.peer, b.peer))) {
        const verified =
          eq.bridge.kind === 'node' &&
          prop.states.get(eq.bridge.nodeId)?.effectiveStatus === 'proved';
        const label =
          eq.bridge.kind === 'open' ? 'bridge: open' : `bridge: ${eq.bridge.nodeId}`;
        edges.push({
          id: `equiv:${node.id}<->${eq.peer}`,
          kind: 'equiv',
          source: node.id,
          target: eq.peer,
          label,
          verified,
        });
      }
    }

    for (const srcId of [...node.informedBy].sort(compareNodeId)) {
      edges.push({
        id: `informed-by:${node.id}->${srcId}`,
        kind: 'informed-by',
        source: node.id,
        target: srcId,
      });
    }

    for (const factRef of node.facts) {
      const suffix = factRef.section !== undefined ? `#${factRef.section}` : '';
      edges.push({
        id: `uses-fact:${node.id}->${factRef.factId}${suffix}`,
        kind: 'uses-fact',
        source: node.id,
        target: factRef.factId,
        ...(factRef.section !== undefined
          ? { section: factRef.section, label: `#${factRef.section}` }
          : {}),
      });
    }
  }

  edges.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));

  return {
    workspaceName: graph.config.name,
    ...(graph.config.rootGoal !== undefined ? { rootGoal: graph.config.rootGoal } : {}),
    generatedAt: args.generatedAt ?? new Date().toISOString(),
    nodes,
    edges,
    conflicts: prop.conflicts,
    ...(hasGoals ? { goalScopes } : {}),
  };
}
