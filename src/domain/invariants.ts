import { isAttemptNode, isClaimNode } from './index-graph.js';
import { propagateGraph } from './propagate.js';
import {
  type AttemptId,
  CLAIM_KINDS,
  type ClaimId,
  type GraphInvariantError,
  type NodeId,
  type ProofGraph,
  type PropagationResult,
  type TwoTierFilesManifest,
  canonicalEquivOwner,
  compareNodeId,
} from './types.js';

function sameId(a: string, b: string): boolean {
  return a === b;
}

class ClaimUnionFind {
  private readonly parent = new Map<ClaimId, ClaimId>();

  constructor(claimIds: readonly ClaimId[]) {
    for (const id of claimIds) {
      this.parent.set(id, id);
    }
  }

  find(id: ClaimId): ClaimId {
    let curr = id;
    while (true) {
      const p = this.parent.get(curr);
      if (p === undefined || p === curr) {
        break;
      }
      curr = p;
    }
    let walker = id;
    while (walker !== curr) {
      const next = this.parent.get(walker);
      this.parent.set(walker, curr);
      if (next === undefined) break;
      walker = next;
    }
    return curr;
  }

  union(a: ClaimId, b: ClaimId): void {
    const ra = this.find(a);
    const rb = this.find(b);
    if (ra === rb) return;
    if (compareNodeId(ra, rb) < 0) {
      this.parent.set(rb, ra);
    } else {
      this.parent.set(ra, rb);
    }
  }
}

function findShortestEquivPath(
  graph: ProofGraph,
  from: ClaimId,
  to: ClaimId,
): readonly ClaimId[] {
  if (from === to) {
    return [from];
  }
  const visited = new Set<ClaimId>([from]);
  const prev = new Map<ClaimId, ClaimId>();
  const queue: ClaimId[] = [from];

  for (let head = 0; head < queue.length; head += 1) {
    const curr = queue[head];
    if (curr === undefined) break;
    const edges = graph.equivAdjacency.get(curr) ?? [];
    for (const edge of edges) {
      const peerNode = graph.nodes.get(edge.peer);
      if (!peerNode || !isClaimNode(peerNode)) continue;
      if (visited.has(edge.peer)) continue;
      visited.add(edge.peer);
      prev.set(edge.peer, curr);
      if (edge.peer === to) {
        const path: ClaimId[] = [to];
        let step: ClaimId | undefined = curr;
        while (step !== undefined) {
          path.push(step);
          step = prev.get(step);
        }
        path.reverse();
        return path;
      }
      queue.push(edge.peer);
    }
  }

  return [from, to];
}

interface ContractedEdgeWitness {
  readonly target: ClaimId;
  readonly attemptId: AttemptId;
  readonly need: ClaimId;
}

function checkSpecializesAcyclicity(
  graph: ProofGraph,
  claimIds: readonly ClaimId[],
  errors: GraphInvariantError[],
): void {
  const color = new Map<ClaimId, 0 | 1 | 2>();
  for (const id of claimIds) {
    color.set(id, 0);
  }
  const stack: ClaimId[] = [];
  const emittedKeys = new Set<string>();

  const dfs = (u: ClaimId): void => {
    color.set(u, 1);
    stack.push(u);

    const node = graph.nodes.get(u);
    if (node && isClaimNode(node)) {
      const targets = node.specializes
        .map((s) => s.target)
        .filter((targetId) => {
          if (targetId === u) return false;
          const targetNode = graph.nodes.get(targetId);
          return targetNode !== undefined && isClaimNode(targetNode);
        })
        .sort(compareNodeId);

      for (const v of targets) {
        const state = color.get(v) ?? 0;
        if (state === 1) {
          const startIdx = stack.indexOf(v);
          const cycle = startIdx >= 0 ? [...stack.slice(startIdx), v] : [u, v];
          const key = cycle.join('->');
          if (!emittedKeys.has(key)) {
            emittedKeys.add(key);
            errors.push({
              kind: 'specializes-cycle',
              cycle,
              message: `Circular specializes dependency detected: ${cycle.join(' -> ')}.`,
            });
          }
        } else if (state === 0) {
          dfs(v);
        }
      }
    }

    stack.pop();
    color.set(u, 2);
  };

  for (const id of claimIds) {
    if (color.get(id) === 0) {
      dfs(id);
    }
  }
}

function buildConcreteCycleFromWitnesses(
  graph: ProofGraph,
  witnesses: readonly ContractedEdgeWitness[],
): readonly NodeId[] {
  const cycle: NodeId[] = [];
  for (let i = 0; i < witnesses.length; i += 1) {
    const w = witnesses[i];
    if (!w) continue;
    if (cycle.length === 0 || cycle[cycle.length - 1] !== w.target) {
      cycle.push(w.target);
    }
    cycle.push(w.attemptId, w.need);

    const nextW = witnesses[(i + 1) % witnesses.length];
    if (nextW && w.need !== nextW.target) {
      const equivBridge = findShortestEquivPath(graph, w.need, nextW.target);
      for (let k = 1; k < equivBridge.length; k += 1) {
        const hop = equivBridge[k];
        if (hop !== undefined) {
          cycle.push(hop);
        }
      }
    }
  }

  const first = witnesses[0];
  if (first && cycle[cycle.length - 1] !== first.target) {
    cycle.push(first.target);
  }
  return cycle;
}

function checkReducesToAcyclicity(
  graph: ProofGraph,
  claimIds: readonly ClaimId[],
  sortedIds: readonly NodeId[],
  errors: GraphInvariantError[],
): void {
  const uf = new ClaimUnionFind(claimIds);

  for (const claimId of claimIds) {
    const equivEdges = graph.equivAdjacency.get(claimId) ?? [];
    for (const edge of equivEdges) {
      const peerNode = graph.nodes.get(edge.peer);
      if (peerNode && isClaimNode(peerNode)) {
        uf.union(claimId, edge.peer);
      }
    }
  }

  const adj = new Map<ClaimId, Map<ClaimId, ContractedEdgeWitness>>();
  const emittedSelfCycles = new Set<string>();

  for (const id of sortedIds) {
    const node = graph.nodes.get(id);
    if (!node || !isAttemptNode(node)) continue;

    const targetNode = graph.nodes.get(node.target);
    if (!targetNode || !isClaimNode(targetNode)) continue;
    const fromRep = uf.find(node.target);

    const sortedNeeds = [...node.needs].sort(compareNodeId);
    for (const needId of sortedNeeds) {
      const needNode = graph.nodes.get(needId);
      if (!needNode || !isClaimNode(needNode)) continue;
      const toRep = uf.find(needId);

      if (fromRep === toRep) {
        const cycle = buildConcreteCycleFromWitnesses(graph, [
          { target: node.target, attemptId: node.id, need: needId },
        ]);
        const key = cycle.join('->');
        if (!emittedSelfCycles.has(key)) {
          emittedSelfCycles.add(key);
          errors.push({
            kind: 'reduces-to-cycle',
            cycle,
            message: `Circular proof reduction detected across equivalence class: ${cycle.join(' -> ')}.`,
          });
        }
        continue;
      }

      let neighbors = adj.get(fromRep);
      if (neighbors === undefined) {
        neighbors = new Map<ClaimId, ContractedEdgeWitness>();
        adj.set(fromRep, neighbors);
      }
      if (!neighbors.has(toRep)) {
        neighbors.set(toRep, {
          target: node.target,
          attemptId: node.id,
          need: needId,
        });
      }
    }
  }

  const reps = [...new Set(claimIds.map((id) => uf.find(id)))].sort(compareNodeId);
  const color = new Map<ClaimId, 0 | 1 | 2>();
  for (const rep of reps) {
    color.set(rep, 0);
  }

  const repStack: ClaimId[] = [];
  const witnessStack: ContractedEdgeWitness[] = [];
  const emittedCycles = new Set<string>();

  const dfs = (uRep: ClaimId): void => {
    color.set(uRep, 1);
    repStack.push(uRep);

    const neighbors = adj.get(uRep);
    if (neighbors !== undefined) {
      const nextReps = [...neighbors.keys()].sort(compareNodeId);
      for (const vRep of nextReps) {
        const witness = neighbors.get(vRep);
        if (!witness) continue;
        const state = color.get(vRep) ?? 0;
        if (state === 1) {
          const startIdx = repStack.indexOf(vRep);
          const cycleWitnesses =
            startIdx >= 0 ? [...witnessStack.slice(startIdx), witness] : [witness];
          const cycle = buildConcreteCycleFromWitnesses(graph, cycleWitnesses);
          const key = cycle.join('->');
          if (!emittedCycles.has(key)) {
            emittedCycles.add(key);
            errors.push({
              kind: 'reduces-to-cycle',
              cycle,
              message: `Circular proof reduction detected: ${cycle.join(' -> ')}.`,
            });
          }
        } else if (state === 0) {
          witnessStack.push(witness);
          dfs(vRep);
          witnessStack.pop();
        }
      }
    }

    repStack.pop();
    color.set(uRep, 2);
  };

  for (const rep of reps) {
    if (color.get(rep) === 0) {
      dfs(rep);
    }
  }
}

export function validateGraphInvariants(args: {
  readonly graph: ProofGraph;
  readonly propagation?: PropagationResult;
  readonly checkDiskEvidence?: boolean;
  readonly filesByNode?: ReadonlyMap<NodeId, TwoTierFilesManifest>;
}): readonly GraphInvariantError[] {
  const { graph } = args;
  const errors: GraphInvariantError[] = [];
  const sortedIds = [...graph.nodes.keys()].sort(compareNodeId);
  const claimIds: ClaimId[] = [];

  for (const id of sortedIds) {
    const node = graph.nodes.get(id);
    if (!node) continue;

    if (isClaimNode(node)) {
      claimIds.push(node.id);
    }

    const seenFacts = new Set<string>();
    for (const ref of node.facts) {
      const key = `${ref.factId}#${ref.section ?? ''}`;
      if (seenFacts.has(key)) {
        errors.push({
          kind: 'duplicate-edge',
          nodeId: node.id,
          field: 'facts',
          targetId: ref.factId,
          message: `Node '${node.id}' has duplicate fact reference '${ref.section !== undefined ? `${ref.factId}#${ref.section}` : ref.factId}'.`,
        });
        continue;
      }
      seenFacts.add(key);

      if (sameId(ref.factId, node.id)) {
        errors.push({
          kind: 'self-edge',
          nodeId: node.id,
          field: 'facts',
          message: `Node '${node.id}' cannot reference itself in 'facts'.`,
        });
        continue;
      }

      const target = graph.nodes.get(ref.factId);
      if (!target) {
        errors.push({
          kind: 'dangling-ref',
          nodeId: node.id,
          field: 'facts',
          targetId: ref.factId,
          message: `Node '${node.id}' references missing fact '${ref.factId}'.`,
        });
      } else if (target.kind !== 'fact') {
        errors.push({
          kind: 'kind-mismatch',
          nodeId: node.id,
          field: 'facts',
          targetId: ref.factId,
          expectedKinds: ['fact'],
          actualKind: target.kind,
          message: `Node '${node.id}' fact reference '${ref.factId}' points to a '${target.kind}', expected 'fact'.`,
        });
      } else if (
        ref.section !== undefined &&
        !target.sections.some((sec) => sec.slug === ref.section)
      ) {
        errors.push({
          kind: 'missing-section',
          nodeId: node.id,
          factId: ref.factId,
          section: ref.section,
          message: `Node '${node.id}' references missing section '#${ref.section}' in fact '${ref.factId}'.`,
        });
      }
    }

    const seenInformedBy = new Set<NodeId>();
    for (const sourceId of node.informedBy) {
      if (seenInformedBy.has(sourceId)) {
        errors.push({
          kind: 'duplicate-edge',
          nodeId: node.id,
          field: 'informedBy',
          targetId: sourceId,
          message: `Node '${node.id}' has duplicate 'informed_by' reference to '${sourceId}'.`,
        });
        continue;
      }
      seenInformedBy.add(sourceId);

      if (sameId(sourceId, node.id)) {
        errors.push({
          kind: 'self-edge',
          nodeId: node.id,
          field: 'informedBy',
          message: `Node '${node.id}' cannot reference itself in 'informed_by'.`,
        });
      } else if (!graph.nodes.has(sourceId)) {
        errors.push({
          kind: 'dangling-ref',
          nodeId: node.id,
          field: 'informedBy',
          targetId: sourceId,
          message: `Node '${node.id}' references missing node '${sourceId}' in 'informed_by'.`,
        });
      }
    }

    if (node.supersedes !== undefined) {
      const seenSupersedes = new Set<NodeId>();
      for (const targetId of node.supersedes) {
        if (seenSupersedes.has(targetId)) {
          errors.push({
            kind: 'duplicate-edge',
            nodeId: node.id,
            field: 'supersedes',
            targetId,
            message: `Node '${node.id}' has duplicate 'supersedes' reference to '${targetId}'.`,
          });
          continue;
        }
        seenSupersedes.add(targetId);

        if (sameId(targetId, node.id)) {
          errors.push({
            kind: 'self-edge',
            nodeId: node.id,
            field: 'supersedes',
            message: `Node '${node.id}' cannot supersede itself.`,
          });
        } else if (!graph.nodes.has(targetId)) {
          errors.push({
            kind: 'dangling-ref',
            nodeId: node.id,
            field: 'supersedes',
            targetId,
            message: `Node '${node.id}' supersedes missing node '${targetId}'.`,
          });
        }
      }
    }

    if (isAttemptNode(node)) {
      if (sameId(node.target, node.id)) {
        errors.push({
          kind: 'self-edge',
          nodeId: node.id,
          field: 'target',
          message: `Attempt '${node.id}' cannot target itself.`,
        });
      } else {
        const target = graph.nodes.get(node.target);
        if (!target) {
          errors.push({
            kind: 'dangling-ref',
            nodeId: node.id,
            field: 'target',
            targetId: node.target,
            message: `Attempt '${node.id}' targets missing claim '${node.target}'.`,
          });
        } else if (!isClaimNode(target)) {
          errors.push({
            kind: 'kind-mismatch',
            nodeId: node.id,
            field: 'target',
            targetId: node.target,
            expectedKinds: CLAIM_KINDS,
            actualKind: target.kind,
            message: `Attempt '${node.id}' target '${node.target}' is a '${target.kind}', expected 'goal' or 'lemma'.`,
          });
        }
      }

      const seenNeeds = new Set<ClaimId>();
      for (const needId of node.needs) {
        if (seenNeeds.has(needId)) {
          errors.push({
            kind: 'duplicate-edge',
            nodeId: node.id,
            field: 'needs',
            targetId: needId,
            message: `Attempt '${node.id}' has duplicate need '${needId}'.`,
          });
          continue;
        }
        seenNeeds.add(needId);

        if (sameId(needId, node.id)) {
          errors.push({
            kind: 'self-edge',
            nodeId: node.id,
            field: 'needs',
            message: `Attempt '${node.id}' cannot need itself.`,
          });
          continue;
        }

        const needNode = graph.nodes.get(needId);
        if (!needNode) {
          errors.push({
            kind: 'dangling-ref',
            nodeId: node.id,
            field: 'needs',
            targetId: needId,
            message: `Attempt '${node.id}' needs missing claim '${needId}'.`,
          });
        } else if (!isClaimNode(needNode)) {
          errors.push({
            kind: 'kind-mismatch',
            nodeId: node.id,
            field: 'needs',
            targetId: needId,
            expectedKinds: CLAIM_KINDS,
            actualKind: needNode.kind,
            message: `Attempt '${node.id}' need '${needId}' is a '${needNode.kind}', expected 'goal' or 'lemma'.`,
          });
        }
      }
    } else if (isClaimNode(node)) {
      const seenSpecializes = new Set<ClaimId>();
      for (const spec of node.specializes) {
        if (seenSpecializes.has(spec.target)) {
          errors.push({
            kind: 'duplicate-edge',
            nodeId: node.id,
            field: 'specializes',
            targetId: spec.target,
            message: `Claim '${node.id}' has duplicate 'specializes' edge to '${spec.target}'.`,
          });
          continue;
        }
        seenSpecializes.add(spec.target);

        if (spec.target === node.id) {
          errors.push({
            kind: 'self-edge',
            nodeId: node.id,
            field: 'specializes',
            message: `Claim '${node.id}' cannot specialize itself.`,
          });
          continue;
        }

        const target = graph.nodes.get(spec.target);
        if (!target) {
          errors.push({
            kind: 'dangling-ref',
            nodeId: node.id,
            field: 'specializes',
            targetId: spec.target,
            message: `Claim '${node.id}' specializes missing claim '${spec.target}'.`,
          });
        } else if (!isClaimNode(target)) {
          errors.push({
            kind: 'kind-mismatch',
            nodeId: node.id,
            field: 'specializes',
            targetId: spec.target,
            expectedKinds: CLAIM_KINDS,
            actualKind: target.kind,
            message: `Claim '${node.id}' specializes '${spec.target}' which is a '${target.kind}', expected 'goal' or 'lemma'.`,
          });
        }
      }

      const seenEquiv = new Set<ClaimId>();
      for (const eq of node.ownedEquiv) {
        if (seenEquiv.has(eq.peer)) {
          errors.push({
            kind: 'duplicate-edge',
            nodeId: node.id,
            field: 'equiv',
            targetId: eq.peer,
            message: `Claim '${node.id}' has duplicate 'equiv' edge to '${eq.peer}'.`,
          });
          continue;
        }
        seenEquiv.add(eq.peer);

        if (eq.peer === node.id) {
          errors.push({
            kind: 'self-edge',
            nodeId: node.id,
            field: 'equiv',
            message: `Claim '${node.id}' cannot declare 'equiv' with itself.`,
          });
          continue;
        }

        const peer = graph.nodes.get(eq.peer);
        if (!peer) {
          errors.push({
            kind: 'dangling-ref',
            nodeId: node.id,
            field: 'equiv',
            targetId: eq.peer,
            message: `Claim '${node.id}' declares 'equiv' with missing claim '${eq.peer}'.`,
          });
        } else if (!isClaimNode(peer)) {
          errors.push({
            kind: 'kind-mismatch',
            nodeId: node.id,
            field: 'equiv',
            targetId: eq.peer,
            expectedKinds: CLAIM_KINDS,
            actualKind: peer.kind,
            message: `Claim '${node.id}' equiv peer '${eq.peer}' is a '${peer.kind}', expected 'goal' or 'lemma'.`,
          });
        }

        if (peer && isClaimNode(peer)) {
          const [expectedOwner] = canonicalEquivOwner(node.id, eq.peer);
          if (expectedOwner !== node.id) {
            errors.push({
              kind: 'split-equiv-owner',
              nodeId: node.id,
              peerId: eq.peer,
              expectedOwner,
              message: `Equiv edge (${node.id}, ${eq.peer}) must be owned canonically by '${expectedOwner}', not '${node.id}'.`,
            });
          }
        }

        if (eq.bridge.kind === 'node' && !graph.nodes.has(eq.bridge.nodeId)) {
          errors.push({
            kind: 'dangling-ref',
            nodeId: node.id,
            field: 'equiv.bridge',
            targetId: eq.bridge.nodeId,
            message: `Equiv edge (${node.id}, ${eq.peer}) references missing bridge node '${eq.bridge.nodeId}'.`,
          });
        }
      }
    }
  }

  checkSpecializesAcyclicity(graph, claimIds, errors);
  checkReducesToAcyclicity(graph, claimIds, sortedIds, errors);

  if (args.checkDiskEvidence && args.filesByNode !== undefined) {
    for (const id of sortedIds) {
      const manifest = args.filesByNode.get(id);
      if (!manifest) continue;
      for (const entry of manifest.curated) {
        if (!entry.exists) {
          errors.push({
            kind: 'missing-evidence-file',
            nodeId: id,
            path: entry.path,
            message: `Node '${id}' references missing evidence file '${entry.path}'.`,
          });
        }
      }
    }
  }

  const propagation = args.propagation ?? propagateGraph(graph);
  for (const conflict of propagation.conflicts) {
    errors.push({
      kind: 'epistemic-conflict',
      conflict,
      message: `Epistemic conflict on '${conflict.nodeId}': node is simultaneously proved (${conflict.sources[0].kind}) and refuted (${conflict.sources[1].kind}).`,
    });
  }

  return errors;
}
