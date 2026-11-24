import { isAttemptNode, isClaimNode } from './index-graph.js';
import {
  type AttemptId,
  type AttemptNode,
  type AttemptReadiness,
  type ClaimId,
  type EffectiveNodeState,
  type EpistemicConflict,
  type EpistemicStatus,
  type NodeId,
  type ProofGraph,
  type ProofNode,
  type PropagationOrigin,
  type PropagationReceiptLine,
  type PropagationResult,
  compareNodeId,
  isTerminalStatus,
} from './types.js';

function originSortKey(origin: PropagationOrigin): readonly [number, string, string] {
  switch (origin.kind) {
    case 'direct':
      return [0, '', ''];
    case 'attempt-proved':
      return [1, origin.attemptId, ''];
    case 'needs-refuted':
      return [2, origin.claimId, ''];
    case 'specializes-exact-refuted':
      return [3, origin.childId, ''];
    case 'equiv-verified':
      return [4, origin.peerId, origin.bridgeNodeId];
    case 'equiv-unverified':
      return [5, origin.peerId, ''];
    default: {
      const _exhaustive: never = origin;
      return _exhaustive;
    }
  }
}

function compareOrigin(a: PropagationOrigin, b: PropagationOrigin): number {
  const [ra, a1, a2] = originSortKey(a);
  const [rb, b1, b2] = originSortKey(b);
  if (ra !== rb) return ra - rb;
  if (a1 !== b1) return compareNodeId(a1, b1);
  if (a2 !== b2) return compareNodeId(a2, b2);
  return 0;
}

interface NodeChannels {
  proved?: PropagationOrigin;
  refuted?: PropagationOrigin;
  abandoned?: PropagationOrigin;
  conditional?: PropagationOrigin;
  attemptRefutedNeed?: PropagationOrigin;
}

function proposeOrigin(
  current: PropagationOrigin | undefined,
  candidate: PropagationOrigin,
): { readonly next: PropagationOrigin; readonly changed: boolean } {
  if (current === undefined || compareOrigin(candidate, current) < 0) {
    return { next: candidate, changed: true };
  }
  return { next: current, changed: false };
}

function isDirectSupersededOrAbandoned(node: ProofNode): boolean {
  return node.direct.status === 'superseded' || node.direct.status === 'abandoned';
}

function computeReadiness(
  attempt: AttemptNode,
  effectiveStatus: EpistemicStatus,
  states: ReadonlyMap<NodeId, EffectiveNodeState>,
): { readonly readiness: AttemptReadiness; readonly blockingNeeds: readonly ClaimId[] } {
  const blockingNeeds: ClaimId[] = [];
  let hasRefutedOrAbandonedNeed = false;
  let hasConditionalNeed = false;
  let allProvedOrConditional = true;

  for (const needId of [...attempt.needs].sort(compareNodeId)) {
    const needStatus = states.get(needId)?.effectiveStatus;
    if (needStatus !== 'proved') {
      blockingNeeds.push(needId);
    }
    if (needStatus === 'refuted' || needStatus === 'abandoned') {
      hasRefutedOrAbandonedNeed = true;
      allProvedOrConditional = false;
    } else if (needStatus === 'conditional') {
      hasConditionalNeed = true;
    } else if (needStatus !== 'proved') {
      allProvedOrConditional = false;
    }
  }

  if (
    effectiveStatus === 'proved' ||
    effectiveStatus === 'refuted' ||
    effectiveStatus === 'abandoned' ||
    effectiveStatus === 'superseded'
  ) {
    return { readiness: 'closed', blockingNeeds };
  }

  if (hasRefutedOrAbandonedNeed) {
    return { readiness: 'blocked', blockingNeeds };
  }

  if (blockingNeeds.length === 0) {
    return { readiness: 'ready', blockingNeeds };
  }

  if (allProvedOrConditional && hasConditionalNeed) {
    return { readiness: 'conditional-ready', blockingNeeds };
  }

  return { readiness: 'waiting', blockingNeeds };
}

export function propagateGraph(graph: ProofGraph): PropagationResult {
  const sortedIds = [...graph.nodes.keys()].sort(compareNodeId);
  const channels = new Map<NodeId, NodeChannels>();

  for (const id of sortedIds) {
    const node = graph.nodes.get(id);
    if (!node) continue;
    const ch: NodeChannels = {};
    const directStatus = node.direct.status;
    switch (directStatus) {
      case 'proved':
        ch.proved = { kind: 'direct' };
        break;
      case 'refuted':
        ch.refuted = { kind: 'direct' };
        break;
      case 'abandoned':
        ch.abandoned = { kind: 'direct' };
        break;
      case 'conditional':
        ch.conditional = { kind: 'direct' };
        break;
      case 'open':
      case 'active':
      case 'superseded':
        break;
      default: {
        const _exhaustive: never = directStatus;
        void _exhaustive;
      }
    }
    channels.set(id, ch);
  }

  const isProvedChannel = (id: NodeId): boolean => {
    const node = graph.nodes.get(id);
    if (!node || isDirectSupersededOrAbandoned(node)) return false;
    return channels.get(id)?.proved !== undefined;
  };

  const isRefutedChannel = (id: NodeId): boolean => {
    const node = graph.nodes.get(id);
    if (!node || isDirectSupersededOrAbandoned(node)) return false;
    return channels.get(id)?.refuted !== undefined;
  };

  const isConditionalChannel = (id: NodeId): boolean => {
    const node = graph.nodes.get(id);
    if (!node || isDirectSupersededOrAbandoned(node)) return false;
    return channels.get(id)?.conditional !== undefined;
  };

  let changed = true;
  while (changed) {
    changed = false;

    for (const id of sortedIds) {
      const node = graph.nodes.get(id);
      const ch = channels.get(id);
      if (!node || !ch) continue;

      if (isAttemptNode(node)) {
        if (node.direct.status !== 'superseded') {
          const sortedNeeds = [...node.needs].sort(compareNodeId);
          let firstRefutedNeed: ClaimId | undefined;
          for (const needId of sortedNeeds) {
            if (isRefutedChannel(needId)) {
              firstRefutedNeed = needId;
              break;
            }
          }

          if (firstRefutedNeed !== undefined) {
            const origin: PropagationOrigin = { kind: 'needs-refuted', claimId: firstRefutedNeed };
            if (node.direct.status === 'proved') {
              const res = proposeOrigin(ch.attemptRefutedNeed, origin);
              if (res.changed) {
                ch.attemptRefutedNeed = res.next;
                changed = true;
              }
            } else if (node.direct.status !== 'refuted' && node.direct.status !== 'abandoned') {
              const res = proposeOrigin(ch.abandoned, origin);
              if (res.changed) {
                ch.abandoned = res.next;
                changed = true;
              }
            }
          }
        }
      } else if (isClaimNode(node)) {
        if (!isDirectSupersededOrAbandoned(node)) {
          const attempts: readonly AttemptId[] = graph.attemptsByClaim.get(node.id) ?? [];
          for (const attemptId of attempts) {
            if (isProvedChannel(attemptId)) {
              const res = proposeOrigin(ch.proved, { kind: 'attempt-proved', attemptId });
              if (res.changed) {
                ch.proved = res.next;
                changed = true;
              }
            }
          }
        }

        const equivEdges = graph.equivAdjacency.get(node.id) ?? [];
        for (const edge of equivEdges) {
          const peerNode = graph.nodes.get(edge.peer);
          const peerCh = channels.get(edge.peer);
          if (!peerNode || !peerCh || !isClaimNode(peerNode)) continue;
          if (isDirectSupersededOrAbandoned(peerNode)) continue;

          const bridgeVerified = edge.bridge.kind === 'node' && isProvedChannel(edge.bridge.nodeId);
          if (bridgeVerified && edge.bridge.kind === 'node') {
            const origin: PropagationOrigin = {
              kind: 'equiv-verified',
              peerId: node.id,
              bridgeNodeId: edge.bridge.nodeId,
            };
            if (isProvedChannel(node.id)) {
              const res = proposeOrigin(peerCh.proved, origin);
              if (res.changed) {
                peerCh.proved = res.next;
                changed = true;
              }
            }
            if (isRefutedChannel(node.id)) {
              const res = proposeOrigin(peerCh.refuted, origin);
              if (res.changed) {
                peerCh.refuted = res.next;
                changed = true;
              }
            }
            if (isConditionalChannel(node.id)) {
              const res = proposeOrigin(peerCh.conditional, origin);
              if (res.changed) {
                peerCh.conditional = res.next;
                changed = true;
              }
            }
          } else if (
            (isProvedChannel(node.id) || isConditionalChannel(node.id)) &&
            (peerNode.direct.status === 'open' || peerNode.direct.status === 'active')
          ) {
            const origin: PropagationOrigin = { kind: 'equiv-unverified', peerId: node.id };
            const res = proposeOrigin(peerCh.conditional, origin);
            if (res.changed) {
              peerCh.conditional = res.next;
              changed = true;
            }
          }
        }

        if (isRefutedChannel(node.id)) {
          for (const spec of node.specializes) {
            if (!spec.exact) continue;
            const parentNode = graph.nodes.get(spec.target);
            const parentCh = channels.get(spec.target);
            if (!parentNode || !parentCh || !isClaimNode(parentNode)) continue;
            if (isDirectSupersededOrAbandoned(parentNode)) continue;

            const origin: PropagationOrigin = {
              kind: 'specializes-exact-refuted',
              childId: node.id,
            };
            const res = proposeOrigin(parentCh.refuted, origin);
            if (res.changed) {
              parentCh.refuted = res.next;
              changed = true;
            }
          }
        }
      }
    }
  }

  const prelimStates = new Map<NodeId, EffectiveNodeState>();
  const conflicts: EpistemicConflict[] = [];

  for (const id of sortedIds) {
    const node = graph.nodes.get(id);
    const ch = channels.get(id);
    if (!node || !ch) continue;

    if (ch.proved !== undefined && ch.refuted !== undefined) {
      conflicts.push({
        nodeId: id,
        kind: 'proved-and-refuted',
        sources: [ch.proved, ch.refuted],
      });
    } else if (ch.proved !== undefined && ch.attemptRefutedNeed !== undefined) {
      conflicts.push({
        nodeId: id,
        kind: 'proved-and-refuted',
        sources: [ch.proved, ch.attemptRefutedNeed],
      });
    }

    let effectiveStatus: EpistemicStatus;
    let origin: PropagationOrigin;

    if (isTerminalStatus(node.direct.status)) {
      effectiveStatus = node.direct.status;
      origin = { kind: 'direct' };
    } else if (node.direct.status === 'superseded') {
      effectiveStatus = 'superseded';
      origin = { kind: 'direct' };
    } else if (ch.proved !== undefined && ch.proved.kind !== 'direct') {
      effectiveStatus = 'proved';
      origin = ch.proved;
    } else if (ch.refuted !== undefined && ch.refuted.kind !== 'direct') {
      effectiveStatus = 'refuted';
      origin = ch.refuted;
    } else if (ch.abandoned !== undefined && ch.abandoned.kind !== 'direct') {
      effectiveStatus = 'abandoned';
      origin = ch.abandoned;
    } else if (ch.conditional !== undefined && ch.conditional.kind !== 'direct') {
      effectiveStatus = 'conditional';
      origin = ch.conditional;
    } else {
      effectiveStatus = node.direct.status;
      origin = { kind: 'direct' };
    }

    prelimStates.set(id, {
      nodeId: id,
      effectiveStatus,
      origin,
      blockingNeeds: [],
    });
  }

  const states = new Map<NodeId, EffectiveNodeState>();
  for (const id of sortedIds) {
    const node = graph.nodes.get(id);
    const prelim = prelimStates.get(id);
    if (!node || !prelim) continue;

    if (isAttemptNode(node)) {
      const { readiness, blockingNeeds } = computeReadiness(
        node,
        prelim.effectiveStatus,
        prelimStates,
      );
      states.set(id, {
        ...prelim,
        readiness,
        blockingNeeds,
      });
    } else {
      states.set(id, prelim);
    }
  }

  return { states, conflicts };
}

function formatOriginReason(origin: PropagationOrigin): string {
  switch (origin.kind) {
    case 'direct':
      return 'direct';
    case 'attempt-proved':
      return `via ${origin.attemptId}`;
    case 'needs-refuted':
      return `need ${origin.claimId} refuted`;
    case 'equiv-verified':
      return `via equiv ${origin.peerId}, bridge ${origin.bridgeNodeId}`;
    case 'equiv-unverified':
      return `via unverified equiv ${origin.peerId}`;
    case 'specializes-exact-refuted':
      return `via exact specialization ${origin.childId} refuted`;
    default: {
      const _exhaustive: never = origin;
      return _exhaustive;
    }
  }
}

function formatReadinessChange(
  nodeId: NodeId,
  readiness: AttemptReadiness,
  blockingNeeds: readonly ClaimId[],
): string {
  switch (readiness) {
    case 'ready':
      return `${nodeId} -> ready [all needs proved]`;
    case 'conditional-ready':
      return `${nodeId} -> conditional-ready [needs proved or conditional]`;
    case 'blocked':
      return `${nodeId} -> blocked [need refuted or abandoned]`;
    case 'waiting':
      return `${nodeId} -> waiting [${blockingNeeds.length} blocking need(s)]`;
    case 'closed':
      return `${nodeId} -> closed`;
    default: {
      const _exhaustive: never = readiness;
      return _exhaustive;
    }
  }
}

export function diffPropagation(args: {
  readonly before: PropagationResult;
  readonly after: PropagationResult;
  readonly excludeNodeId?: NodeId;
}): readonly PropagationReceiptLine[] {
  const sortedIds = [...args.after.states.keys()].sort(compareNodeId);
  const lines: PropagationReceiptLine[] = [];

  for (const nodeId of sortedIds) {
    if (nodeId === args.excludeNodeId) continue;

    const next = args.after.states.get(nodeId);
    if (!next) continue;
    const prev = args.before.states.get(nodeId);

    if (prev === undefined) {
      if (next.origin.kind !== 'direct') {
        lines.push({
          nodeId,
          summary: `${nodeId} -> ${next.effectiveStatus} (${formatOriginReason(next.origin)})`,
        });
      } else if (
        next.readiness === 'ready' ||
        next.readiness === 'conditional-ready' ||
        next.readiness === 'blocked'
      ) {
        lines.push({
          nodeId,
          summary: formatReadinessChange(nodeId, next.readiness, next.blockingNeeds),
        });
      }
      continue;
    }

    const statusChanged = prev.effectiveStatus !== next.effectiveStatus;
    const readinessChanged = prev.readiness !== next.readiness;

    if (statusChanged) {
      const suffix =
        next.origin.kind === 'direct' ? '' : ` (${formatOriginReason(next.origin)})`;
      lines.push({
        nodeId,
        summary: `${nodeId} -> ${next.effectiveStatus}${suffix}`,
      });
    } else if (readinessChanged && next.readiness !== undefined) {
      lines.push({
        nodeId,
        summary: formatReadinessChange(nodeId, next.readiness, next.blockingNeeds),
      });
    }
  }

  return lines;
}
