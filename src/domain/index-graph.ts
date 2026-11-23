import {
  type AttemptId,
  type AttemptNode,
  type ClaimId,
  type ClaimNode,
  type FactId,
  type FactNode,
  type NodeId,
  type ProofGraph,
  type ProofNode,
  type SpecializesInEdge,
  type SymmetricEquivEdge,
  type WorkspaceConfig,
  compareNodeId,
} from './types.js';

export function isClaimNode(node: ProofNode): node is ClaimNode {
  return node.kind === 'goal' || node.kind === 'lemma';
}

export function isAttemptNode(node: ProofNode): node is AttemptNode {
  return node.kind === 'attempt';
}

export function isFactNode(node: ProofNode): node is FactNode {
  return node.kind === 'fact';
}

function pushToMap<K extends string, V>(map: Map<K, V[]>, key: K, value: V): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.push(value);
  } else {
    map.set(key, [value]);
  }
}

function toSortedIdAdjacencyMap<K extends string, V extends string>(
  raw: Map<K, V[]>,
): ReadonlyMap<K, readonly V[]> {
  const sortedKeys = [...raw.keys()].sort(compareNodeId);
  const out = new Map<K, readonly V[]>();
  for (const key of sortedKeys) {
    const values = raw.get(key) ?? [];
    const deduped = [...new Set(values)].sort(compareNodeId);
    out.set(key, deduped);
  }
  return out;
}

function toSortedEdgeMap<K extends string, V>(
  raw: Map<K, V[]>,
  compareValues: (a: V, b: V) => number,
): ReadonlyMap<K, readonly V[]> {
  const sortedKeys = [...raw.keys()].sort(compareNodeId);
  const out = new Map<K, readonly V[]>();
  for (const key of sortedKeys) {
    const values = raw.get(key) ?? [];
    out.set(key, [...values].sort(compareValues));
  }
  return out;
}

export function buildProofGraph(args: {
  readonly rootDir: string;
  readonly config: WorkspaceConfig;
  readonly nodes: readonly ProofNode[];
}): ProofGraph {
  const sortedNodes = [...args.nodes].sort((a, b) => compareNodeId(a.id, b.id));
  const nodes = new Map<NodeId, ProofNode>();
  const attemptsByClaimRaw = new Map<ClaimId, AttemptId[]>();
  const consumersByClaimRaw = new Map<ClaimId, AttemptId[]>();
  const specializesInRaw = new Map<ClaimId, SpecializesInEdge[]>();
  const equivAdjacencyRaw = new Map<ClaimId, SymmetricEquivEdge[]>();
  const informsInRaw = new Map<NodeId, NodeId[]>();
  const factConsumersRaw = new Map<FactId, NodeId[]>();

  for (const node of sortedNodes) {
    nodes.set(node.id, node);

    for (const sourceId of node.informedBy) {
      pushToMap(informsInRaw, sourceId, node.id);
    }

    for (const factRef of node.facts) {
      pushToMap(factConsumersRaw, factRef.factId, node.id);
    }

    if (isAttemptNode(node)) {
      pushToMap(attemptsByClaimRaw, node.target, node.id);
      for (const needId of node.needs) {
        pushToMap(consumersByClaimRaw, needId, node.id);
      }
    } else if (isClaimNode(node)) {
      for (const spec of node.specializes) {
        pushToMap(specializesInRaw, spec.target, {
          child: node.id,
          exact: spec.exact,
          delta: spec.delta,
        });
      }

      for (const eq of node.ownedEquiv) {
        pushToMap(equivAdjacencyRaw, node.id, {
          peer: eq.peer,
          bridge: eq.bridge,
          owner: node.id,
        });
        if (eq.peer !== node.id) {
          pushToMap(equivAdjacencyRaw, eq.peer, {
            peer: node.id,
            bridge: eq.bridge,
            owner: node.id,
          });
        }
      }
    }
  }

  return {
    rootDir: args.rootDir,
    config: args.config,
    nodes,
    attemptsByClaim: toSortedIdAdjacencyMap(attemptsByClaimRaw),
    consumersByClaim: toSortedIdAdjacencyMap(consumersByClaimRaw),
    specializesIn: toSortedEdgeMap(specializesInRaw, (a, b) => compareNodeId(a.child, b.child)),
    equivAdjacency: toSortedEdgeMap(equivAdjacencyRaw, (a, b) => {
      const peerCmp = compareNodeId(a.peer, b.peer);
      if (peerCmp !== 0) return peerCmp;
      return compareNodeId(a.owner, b.owner);
    }),
    informsIn: toSortedIdAdjacencyMap(informsInRaw),
    factConsumers: toSortedIdAdjacencyMap(factConsumersRaw),
  };
}
