import yaml from 'yaml';
import { z } from 'zod';
import { isAttemptNode, isClaimNode } from '../domain/index-graph.js';
import { validateGraphInvariants } from '../domain/invariants.js';
import { diffPropagation, propagateGraph } from '../domain/propagate.js';
import {
  type AttemptId,
  type AttemptNode,
  type ClaimId,
  type ClaimNode,
  type DirectState,
  EPISTEMIC_STATUSES,
  EVIDENCE_KINDS,
  type EpistemicStatus,
  type EquivBridge,
  type EquivEdge,
  type EvidenceEntry,
  type EvidenceKind,
  type FactRef,
  type GraphInvariantError,
  type LemmaId,
  type LemmaNode,
  type NodeId,
  type NodeIdForKind,
  type NodeKind,
  type ProofGraph,
  ProofMapError,
  type ProofNode,
  type ProofNodeBase,
  type PropagationReceiptLine,
  type PropagationResult,
  type SectionSlug,
  type SpecializesEdge,
  type TwoTierFilesManifest,
  type WorkspaceConfig,
  canonicalEquivOwner,
  compareNodeId,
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
import {
  type NodePatch,
  type WorkspaceStore,
  parseFactRef,
  parseMarkdownSections,
} from '../storage/index.js';

export type OnCommitHook = (args: {
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
  readonly filesByNode: ReadonlyMap<NodeId, TwoTierFilesManifest>;
}) => Promise<void>;

export interface CanonicalizedEquivRecord {
  readonly ownerId: ClaimId;
  readonly peerId: ClaimId;
  readonly movedFrom: ClaimId;
}

function buildDirectState(args: {
  readonly nodeId: string;
  readonly status: EpistemicStatus;
  readonly outcome?: string;
}): DirectState {
  if (isTerminalStatus(args.status)) {
    if (args.outcome === undefined || args.outcome.trim().length === 0) {
      throw new ProofMapError(
        'E_MISSING_OUTCOME',
        `Node '${args.nodeId}' with terminal status '${args.status}' requires a non-empty outcome.`,
        { hint: 'Provide a concise non-empty outcome explaining why this node reached its terminal status.' },
      );
    }
    return {
      status: args.status,
      outcome: parseNonEmptyString(args.outcome, 'outcome'),
    };
  }

  if (args.outcome !== undefined && args.outcome.trim().length > 0) {
    return {
      status: args.status,
      outcome: parseNonEmptyString(args.outcome, 'outcome'),
    };
  }
  return { status: args.status };
}

function equivBridgesEqual(a: EquivBridge, b: EquivBridge): boolean {
  if (a.kind === 'open' && b.kind === 'open') {
    return true;
  }
  if (a.kind === 'node' && b.kind === 'node') {
    return a.nodeId === b.nodeId;
  }
  return false;
}

function upsertEvidenceEntries(
  existing: readonly EvidenceEntry[],
  incoming: readonly EvidenceEntry[],
): readonly EvidenceEntry[] {
  const next = [...existing];
  for (const item of incoming) {
    const idx = next.findIndex((e) => e.path === item.path);
    if (idx >= 0) {
      next[idx] = item;
    } else {
      next.push(item);
    }
  }
  return next;
}

function upsertOwnedEquiv(
  existing: readonly EquivEdge[],
  edge: EquivEdge,
): { readonly next: readonly EquivEdge[]; readonly changed: boolean } {
  const idx = existing.findIndex((e) => e.peer === edge.peer);
  if (idx >= 0) {
    const prev = existing[idx];
    if (prev && equivBridgesEqual(prev.bridge, edge.bridge)) {
      return { next: existing, changed: false };
    }
    const copy = [...existing];
    copy[idx] = edge;
    return { next: copy, changed: true };
  }
  return { next: [...existing, edge], changed: true };
}

function removeOwnedEquiv(
  existing: readonly EquivEdge[],
  peerId: ClaimId,
): { readonly next: readonly EquivEdge[]; readonly changed: boolean } {
  const filtered = existing.filter((e) => e.peer !== peerId);
  return { next: filtered, changed: filtered.length !== existing.length };
}

function requireNode(graph: ProofGraph, id: NodeId): ProofNode {
  const node = graph.nodes.get(id);
  if (!node) {
    throw new ProofMapError('E_NOT_FOUND', `Node '${id}' not found in workspace.`);
  }
  return node;
}

function requireClaimNode(graph: ProofGraph, id: ClaimId, role: string): ClaimNode {
  const node = requireNode(graph, id);
  if (!isClaimNode(node)) {
    throw new ProofMapError(
      'E_KIND_MISMATCH',
      `${role} '${id}' is a '${node.kind}', expected 'goal' or 'lemma'.`,
    );
  }
  return node;
}

function isNodeStructurallyEqual(a: ProofNode, b: ProofNode): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

export async function createNode<K extends NodeKind>(args: {
  readonly store: WorkspaceStore;
  readonly kind: K;
  readonly statement: string;
  readonly preferredId?: string;
  readonly body?: string;
  readonly status?: EpistemicStatus;
  readonly outcome?: string;
  readonly facts?: readonly FactRef[];
  readonly informedBy?: readonly NodeId[];
  readonly specializes?: readonly SpecializesEdge[];
  readonly equiv?: readonly EquivEdge[];
  readonly target?: string;
  readonly needs?: readonly string[];
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly nodeId: NodeIdForKind<K>;
  readonly dir: string;
  readonly node: ProofNode;
  readonly receipts: readonly PropagationReceiptLine[];
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}> {
  const statement = parseNonEmptyString(args.statement, 'statement');
  const body = args.body ?? '';
  const sections = parseMarkdownSections(body);
  const facts = args.facts ?? [];
  const informedBy = (args.informedBy ?? []).map(parseNodeId);

  const isClaim = args.kind === 'goal' || args.kind === 'lemma';
  const isAttempt = args.kind === 'attempt';

  if (isAttempt && args.target === undefined) {
    throw new ProofMapError('E_INVALID_INPUT', "Creating an 'attempt' node requires 'target'.");
  }
  if (!isAttempt && (args.target !== undefined || (args.needs !== undefined && args.needs.length > 0))) {
    throw new ProofMapError(
      'E_INVALID_INPUT',
      `'target' and 'needs' are only valid for 'attempt' nodes, not '${args.kind}'.`,
    );
  }
  if (
    !isClaim &&
    ((args.specializes !== undefined && args.specializes.length > 0) ||
      (args.equiv !== undefined && args.equiv.length > 0))
  ) {
    throw new ProofMapError(
      'E_INVALID_INPUT',
      `'specializes' and 'equiv' are only valid for 'goal' or 'lemma' nodes, not '${args.kind}'.`,
    );
  }

  let beforeProp: PropagationResult | undefined;

  const committed = await args.store.transact({
    validate: (candidate) => validateGraphInvariants({ graph: candidate }),
    run: async (ctx) => {
      beforeProp = propagateGraph(ctx.graph);
      const allocated = await ctx.allocateId({
        kind: args.kind,
        ...(args.preferredId !== undefined ? { preferredId: args.preferredId } : {}),
      });

      const direct = buildDirectState({
        nodeId: allocated.id,
        status: args.status ?? 'open',
        ...(args.outcome !== undefined ? { outcome: args.outcome } : {}),
      });

      const base: ProofNodeBase = {
        statement,
        direct,
        body,
        sections,
        facts,
        informedBy,
        evidence: [],
      };

      const peerPatches = new Map<ClaimId, ClaimNode>();
      let ownedEquiv: EquivEdge[] = [];

      if (isClaim && args.equiv && args.equiv.length > 0) {
        const selfClaimId = parseClaimId(allocated.id);
        for (const eq of args.equiv) {
          const peerId = parseClaimId(eq.peer);
          if (peerId === selfClaimId) {
            ownedEquiv.push({ peer: peerId, bridge: eq.bridge });
            continue;
          }
          const existingPeer = peerPatches.get(peerId) ?? ctx.graph.nodes.get(peerId);
          if (!existingPeer || !isClaimNode(existingPeer)) {
            ownedEquiv.push({ peer: peerId, bridge: eq.bridge });
            continue;
          }
          const [ownerId] = canonicalEquivOwner(selfClaimId, peerId);
          if (ownerId === selfClaimId) {
            ownedEquiv = [...upsertOwnedEquiv(ownedEquiv, { peer: peerId, bridge: eq.bridge }).next];
          } else {
            const updatedPeerEquiv = upsertOwnedEquiv(existingPeer.ownedEquiv, {
              peer: selfClaimId,
              bridge: eq.bridge,
            });
            peerPatches.set(peerId, {
              ...existingPeer,
              ownedEquiv: updatedPeerEquiv.next,
            });
          }
        }
      }

      let newNode: ProofNode;
      switch (args.kind) {
        case 'goal':
          newNode = {
            ...base,
            kind: 'goal',
            id: parseGoalId(allocated.id),
            specializes: args.specializes ?? [],
            ownedEquiv,
          };
          break;
        case 'lemma':
          newNode = {
            ...base,
            kind: 'lemma',
            id: parseLemmaId(allocated.id),
            specializes: args.specializes ?? [],
            ownedEquiv,
          };
          break;
        case 'attempt':
          newNode = {
            ...base,
            kind: 'attempt',
            id: parseAttemptId(allocated.id),
            target: parseClaimId(args.target ?? ''),
            needs: (args.needs ?? []).map(parseClaimId),
          };
          break;
        case 'experiment':
          newNode = {
            ...base,
            kind: 'experiment',
            id: parseExperimentId(allocated.id),
          };
          break;
        case 'fact':
          newNode = {
            ...base,
            kind: 'fact',
            id: parseFactId(allocated.id),
          };
          break;
        default: {
          const _exhaustive: never = args.kind;
          throw new ProofMapError('E_INVALID_INPUT', `Unsupported node kind: ${String(_exhaustive)}`);
        }
      }

      const patches: NodePatch[] = [
        ...[...peerPatches.values()].map((node) => ({ node })),
        { node: newNode },
      ];

      return {
        patches,
        result: {
          nodeId: allocated.id,
          dir: allocated.dir,
          node: newNode,
        },
      };
    },
  });

  const afterProp = propagateGraph(committed.graph);
  const receipts = beforeProp
    ? diffPropagation({ before: beforeProp, after: afterProp })
    : [];

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop: afterProp,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    nodeId: committed.result.nodeId,
    dir: committed.result.dir,
    node: committed.result.node,
    receipts,
    graph: committed.graph,
    prop: afterProp,
  };
}

export async function tryAttempt(args: {
  readonly store: WorkspaceStore;
  readonly targetClaim: string;
  readonly strategy: string;
  readonly preferredId?: string;
  readonly needs?: readonly string[];
  readonly newLemmas?: readonly {
    readonly preferredId?: string;
    readonly statement: string;
  }[];
  readonly facts?: readonly FactRef[];
  readonly informedBy?: readonly NodeId[];
  readonly body?: string;
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly attemptId: AttemptId;
  readonly createdLemmaIds: readonly LemmaId[];
  readonly receipts: readonly PropagationReceiptLine[];
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}> {
  const targetClaimId = parseClaimId(args.targetClaim);
  const strategy = parseNonEmptyString(args.strategy, 'strategy');
  const existingNeeds = (args.needs ?? []).map(parseClaimId);
  const newLemmaSpecs = (args.newLemmas ?? []).map((spec) => ({
    ...(spec.preferredId !== undefined ? { preferredId: spec.preferredId } : {}),
    statement: parseNonEmptyString(spec.statement, 'lemma statement'),
  }));
  const facts = args.facts ?? [];
  const informedBy = (args.informedBy ?? []).map(parseNodeId);
  const body = args.body ?? '';
  const sections = parseMarkdownSections(body);

  let beforeProp: PropagationResult | undefined;

  const committed = await args.store.transact({
    validate: (candidate) => validateGraphInvariants({ graph: candidate }),
    run: async (ctx) => {
      beforeProp = propagateGraph(ctx.graph);

      const attemptAlloc = await ctx.allocateId({
        kind: 'attempt',
        ...(args.preferredId !== undefined ? { preferredId: args.preferredId } : {}),
      });

      const createdLemmas: LemmaNode[] = [];
      const createdLemmaIds: LemmaId[] = [];
      for (const spec of newLemmaSpecs) {
        const lemmaAlloc = await ctx.allocateId({
          kind: 'lemma',
          ...(spec.preferredId !== undefined ? { preferredId: spec.preferredId } : {}),
        });
        createdLemmaIds.push(lemmaAlloc.id);
        createdLemmas.push({
          kind: 'lemma',
          id: lemmaAlloc.id,
          statement: spec.statement,
          direct: { status: 'open' },
          body: '',
          sections: [],
          facts: [],
          informedBy: [],
          evidence: [],
          specializes: [],
          ownedEquiv: [],
        });
      }

      const attemptNode: AttemptNode = {
        kind: 'attempt',
        id: attemptAlloc.id,
        statement: strategy,
        direct: { status: 'open' },
        body,
        sections,
        facts,
        informedBy,
        evidence: [],
        target: targetClaimId,
        needs: [...existingNeeds, ...createdLemmaIds],
      };

      const patches: NodePatch[] = [
        ...createdLemmas.map((node) => ({ node })),
        { node: attemptNode },
      ];

      return {
        patches,
        result: {
          attemptId: attemptAlloc.id,
          createdLemmaIds,
        },
      };
    },
  });

  const afterProp = propagateGraph(committed.graph);
  const receipts = beforeProp
    ? diffPropagation({ before: beforeProp, after: afterProp })
    : [];

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop: afterProp,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    attemptId: committed.result.attemptId,
    createdLemmaIds: committed.result.createdLemmaIds,
    receipts,
    graph: committed.graph,
    prop: afterProp,
  };
}

export async function resolveNode(args: {
  readonly store: WorkspaceStore;
  readonly id: string;
  readonly status: EpistemicStatus;
  readonly outcome?: string;
  readonly evidence?: readonly EvidenceEntry[];
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly nodeId: NodeId;
  readonly beforeStatus: EpistemicStatus;
  readonly afterStatus: EpistemicStatus;
  readonly receipts: readonly PropagationReceiptLine[];
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}> {
  const nodeId = parseNodeId(args.id);
  const nextDirect = buildDirectState({
    nodeId,
    status: args.status,
    ...(args.outcome !== undefined ? { outcome: args.outcome } : {}),
  });

  let beforeProp: PropagationResult | undefined;

  const committed = await args.store.transact({
    validate: (candidate) => validateGraphInvariants({ graph: candidate }),
    run: async (ctx) => {
      const existing = requireNode(ctx.graph, nodeId);
      beforeProp = propagateGraph(ctx.graph);
      const beforeStatus = beforeProp.states.get(nodeId)?.effectiveStatus ?? existing.direct.status;

      const nextEvidence =
        args.evidence !== undefined && args.evidence.length > 0
          ? upsertEvidenceEntries(existing.evidence, args.evidence)
          : existing.evidence;

      const updated: ProofNode = {
        ...existing,
        direct: nextDirect,
        evidence: nextEvidence,
      };

      return {
        patches: [{ node: updated }],
        result: { beforeStatus },
      };
    },
  });

  const afterProp = propagateGraph(committed.graph);
  const afterStatus = afterProp.states.get(nodeId)?.effectiveStatus ?? args.status;
  const receipts = beforeProp
    ? diffPropagation({ before: beforeProp, after: afterProp, excludeNodeId: nodeId })
    : [];

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop: afterProp,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    nodeId,
    beforeStatus: committed.result.beforeStatus,
    afterStatus,
    receipts,
    graph: committed.graph,
    prop: afterProp,
  };
}

export async function editNode(args: {
  readonly store: WorkspaceStore;
  readonly id: string;
  readonly statement?: string;
  readonly body?: string;
  readonly appendBody?: string;
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly nodeId: NodeId;
  readonly node: ProofNode;
  readonly receipts: readonly PropagationReceiptLine[];
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}> {
  if (args.body !== undefined && args.appendBody !== undefined) {
    throw new ProofMapError('E_INVALID_INPUT', 'Cannot specify both body and appendBody in editNode.');
  }
  if (args.statement === undefined && args.body === undefined && args.appendBody === undefined) {
    throw new ProofMapError(
      'E_INVALID_INPUT',
      'editNode requires at least one of statement, body, or appendBody.',
    );
  }

  const nodeId = parseNodeId(args.id);
  const nextStatement =
    args.statement !== undefined ? parseNonEmptyString(args.statement, 'statement') : undefined;

  let beforeProp: PropagationResult | undefined;

  const committed = await args.store.transact({
    validate: (candidate) => validateGraphInvariants({ graph: candidate }),
    run: async (ctx) => {
      const existing = requireNode(ctx.graph, nodeId);
      beforeProp = propagateGraph(ctx.graph);

      let nextBody = existing.body;
      if (args.body !== undefined) {
        nextBody = args.body;
      } else if (args.appendBody !== undefined) {
        const trimmedAppend = args.appendBody.replace(/^\n+/, '');
        nextBody =
          existing.body.trim().length === 0
            ? trimmedAppend
            : `${existing.body.replace(/\n+$/, '')}\n\n${trimmedAppend}`;
      }

      const updated: ProofNode = {
        ...existing,
        ...(nextStatement !== undefined ? { statement: nextStatement } : {}),
        body: nextBody,
        sections: parseMarkdownSections(nextBody),
      };

      return {
        patches: [{ node: updated }],
        result: updated,
      };
    },
  });

  const afterProp = propagateGraph(committed.graph);
  const receipts = beforeProp
    ? diffPropagation({ before: beforeProp, after: afterProp })
    : [];

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop: afterProp,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    nodeId,
    node: committed.result,
    receipts,
    graph: committed.graph,
    prop: afterProp,
  };
}

function findIncomingReferences(
  graph: ProofGraph,
  targetId: NodeId,
): readonly { readonly nodeId: NodeId; readonly field: string }[] {
  const refs: { readonly nodeId: NodeId; readonly field: string }[] = [];
  const sortedIds = [...graph.nodes.keys()].sort(compareNodeId);

  for (const id of sortedIds) {
    if (id === targetId) continue;
    const node = graph.nodes.get(id);
    if (!node) continue;

    if (node.facts.some((f) => f.factId === targetId)) {
      refs.push({ nodeId: node.id, field: 'facts' });
    }
    if (node.informedBy.includes(targetId)) {
      refs.push({ nodeId: node.id, field: 'informed_by' });
    }
    if (node.supersedes?.includes(targetId)) {
      refs.push({ nodeId: node.id, field: 'supersedes' });
    }

    if (isAttemptNode(node)) {
      if (node.target === targetId) {
        refs.push({ nodeId: node.id, field: 'target' });
      }
      if (node.needs.some((n) => n === targetId)) {
        refs.push({ nodeId: node.id, field: 'needs' });
      }
    } else if (isClaimNode(node)) {
      if (node.specializes.some((s) => s.target === targetId)) {
        refs.push({ nodeId: node.id, field: 'specializes' });
      }
      if (node.ownedEquiv.some((e) => e.peer === targetId)) {
        refs.push({ nodeId: node.id, field: 'equiv' });
      }
      if (node.ownedEquiv.some((e) => e.bridge.kind === 'node' && e.bridge.nodeId === targetId)) {
        refs.push({ nodeId: node.id, field: 'equiv.bridge' });
      }
    }
  }

  return refs;
}

export async function removeNode(args: {
  readonly store: WorkspaceStore;
  readonly id: string;
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly removedId: NodeId;
  readonly receipts: readonly PropagationReceiptLine[];
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}> {
  const nodeId = parseNodeId(args.id);
  let beforeProp: PropagationResult | undefined;

  const committed = await args.store.transact({
    validate: (candidate) => validateGraphInvariants({ graph: candidate }),
    run: async (ctx) => {
      requireNode(ctx.graph, nodeId);
      const refs = findIncomingReferences(ctx.graph, nodeId);
      if (refs.length > 0) {
        throw new ProofMapError(
          'E_NODE_REFERENCED',
          `Cannot remove node '${nodeId}' because it is referenced by: ${refs.map((r) => `${r.nodeId}.${r.field}`).join(', ')}.`,
          {
            hint: 'Remove or update all referencing edges before deleting this node.',
            details: refs,
          },
        );
      }

      beforeProp = propagateGraph(ctx.graph);
      let configUpdate: WorkspaceConfig | undefined;
      if (ctx.graph.config.rootGoal === nodeId) {
        configUpdate = {
          name: ctx.graph.config.name,
          nodesDir: ctx.graph.config.nodesDir,
        };
      }

      return {
        patches: [],
        deletes: [nodeId],
        ...(configUpdate !== undefined ? { configUpdate } : {}),
        result: nodeId,
      };
    },
  });

  const afterProp = propagateGraph(committed.graph);
  const receipts = beforeProp
    ? diffPropagation({ before: beforeProp, after: afterProp })
    : [];

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop: afterProp,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    removedId: committed.result,
    receipts,
    graph: committed.graph,
    prop: afterProp,
  };
}

export type MutableEdgeKind = 'needs' | 'specializes' | 'equiv' | 'informed-by' | 'uses-fact';

export async function mutateEdge(args: {
  readonly store: WorkspaceStore;
  readonly sourceId: string;
  readonly edgeKind: MutableEdgeKind;
  readonly action: 'add' | 'rm';
  readonly targetId: string;
  readonly exact?: boolean;
  readonly delta?: string;
  readonly bridge?: EquivBridge;
  readonly section?: SectionSlug;
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly sourceId: NodeId;
  readonly targetId: string;
  readonly edgeKind: MutableEdgeKind;
  readonly action: 'add' | 'rm';
  readonly changed: boolean;
  readonly receipts: readonly PropagationReceiptLine[];
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}> {
  const sourceId = parseNodeId(args.sourceId);
  let beforeProp: PropagationResult | undefined;

  const committed = await args.store.transact({
    validate: (candidate) => validateGraphInvariants({ graph: candidate }),
    run: async (ctx) => {
      const sourceNode = requireNode(ctx.graph, sourceId);
      beforeProp = propagateGraph(ctx.graph);

      switch (args.edgeKind) {
        case 'needs': {
          if (!isAttemptNode(sourceNode)) {
            throw new ProofMapError(
              'E_KIND_MISMATCH',
              `Edge 'needs' requires an 'attempt' source node, got '${sourceNode.kind}' (${sourceId}).`,
            );
          }
          const targetClaimId = parseClaimId(args.targetId);
          if (args.action === 'add') {
            if (sourceNode.needs.includes(targetClaimId)) {
              return { patches: [], result: { changed: false } };
            }
            const updated: AttemptNode = {
              ...sourceNode,
              needs: [...sourceNode.needs, targetClaimId],
            };
            return { patches: [{ node: updated }], result: { changed: true } };
          }
          const nextNeeds = sourceNode.needs.filter((n) => n !== targetClaimId);
          if (nextNeeds.length === sourceNode.needs.length) {
            return { patches: [], result: { changed: false } };
          }
          return {
            patches: [{ node: { ...sourceNode, needs: nextNeeds } }],
            result: { changed: true },
          };
        }

        case 'specializes': {
          if (!isClaimNode(sourceNode)) {
            throw new ProofMapError(
              'E_KIND_MISMATCH',
              `Edge 'specializes' requires a claim ('goal' or 'lemma') source node, got '${sourceNode.kind}' (${sourceId}).`,
            );
          }
          const targetClaimId = parseClaimId(args.targetId);
          if (args.action === 'add') {
            if (args.delta === undefined || args.delta.trim().length === 0) {
              throw new ProofMapError(
                'E_INVALID_INPUT',
                "Adding a 'specializes' edge requires a non-empty 'delta'.",
              );
            }
            const nextEdge: SpecializesEdge = {
              target: targetClaimId,
              exact: args.exact ?? false,
              delta: parseNonEmptyString(args.delta, 'delta'),
            };
            const existingIdx = sourceNode.specializes.findIndex((s) => s.target === targetClaimId);
            if (existingIdx >= 0) {
              const prev = sourceNode.specializes[existingIdx];
              if (prev && prev.exact === nextEdge.exact && prev.delta === nextEdge.delta) {
                return { patches: [], result: { changed: false } };
              }
              const copy = [...sourceNode.specializes];
              copy[existingIdx] = nextEdge;
              return {
                patches: [{ node: { ...sourceNode, specializes: copy } }],
                result: { changed: true },
              };
            }
            return {
              patches: [{ node: { ...sourceNode, specializes: [...sourceNode.specializes, nextEdge] } }],
              result: { changed: true },
            };
          }
          const nextSpecs = sourceNode.specializes.filter((s) => s.target !== targetClaimId);
          if (nextSpecs.length === sourceNode.specializes.length) {
            return { patches: [], result: { changed: false } };
          }
          return {
            patches: [{ node: { ...sourceNode, specializes: nextSpecs } }],
            result: { changed: true },
          };
        }

        case 'equiv': {
          const sourceClaim = requireClaimNode(ctx.graph, parseClaimId(sourceId), 'Equiv source');
          const targetClaimId = parseClaimId(args.targetId);
          if (sourceClaim.id === targetClaimId) {
            throw new ProofMapError(
              'E_INVARIANT_VIOLATION',
              `Claim '${sourceClaim.id}' cannot declare 'equiv' with itself.`,
            );
          }
          const targetClaim = requireClaimNode(ctx.graph, targetClaimId, 'Equiv target');
          const [ownerId, peerId] = canonicalEquivOwner(sourceClaim.id, targetClaim.id);
          const ownerNode = ownerId === sourceClaim.id ? sourceClaim : targetClaim;
          const peerNode = peerId === sourceClaim.id ? sourceClaim : targetClaim;

          if (args.action === 'add') {
            const bridge: EquivBridge = args.bridge ?? { kind: 'open' };
            const ownerUpdate = upsertOwnedEquiv(ownerNode.ownedEquiv, { peer: peerId, bridge });
            const peerCleanup = removeOwnedEquiv(peerNode.ownedEquiv, ownerId);
            const patches: NodePatch[] = [];
            if (ownerUpdate.changed) {
              patches.push({ node: { ...ownerNode, ownedEquiv: ownerUpdate.next } });
            }
            if (peerCleanup.changed) {
              patches.push({ node: { ...peerNode, ownedEquiv: peerCleanup.next } });
            }
            return { patches, result: { changed: patches.length > 0 } };
          }

          const ownerRemoval = removeOwnedEquiv(ownerNode.ownedEquiv, peerId);
          const peerRemoval = removeOwnedEquiv(peerNode.ownedEquiv, ownerId);
          const patches: NodePatch[] = [];
          if (ownerRemoval.changed) {
            patches.push({ node: { ...ownerNode, ownedEquiv: ownerRemoval.next } });
          }
          if (peerRemoval.changed) {
            patches.push({ node: { ...peerNode, ownedEquiv: peerRemoval.next } });
          }
          return { patches, result: { changed: patches.length > 0 } };
        }

        case 'informed-by': {
          const targetNodeId = parseNodeId(args.targetId);
          if (args.action === 'add') {
            if (sourceNode.informedBy.includes(targetNodeId)) {
              return { patches: [], result: { changed: false } };
            }
            return {
              patches: [{ node: { ...sourceNode, informedBy: [...sourceNode.informedBy, targetNodeId] } }],
              result: { changed: true },
            };
          }
          const nextInformed = sourceNode.informedBy.filter((n) => n !== targetNodeId);
          if (nextInformed.length === sourceNode.informedBy.length) {
            return { patches: [], result: { changed: false } };
          }
          return {
            patches: [{ node: { ...sourceNode, informedBy: nextInformed } }],
            result: { changed: true },
          };
        }

        case 'uses-fact': {
          const parsedRef = args.targetId.includes('#')
            ? parseFactRef(args.targetId)
            : { factId: parseFactId(args.targetId) };
          if (
            parsedRef.section !== undefined &&
            args.section !== undefined &&
            parsedRef.section !== args.section
          ) {
            throw new ProofMapError(
              'E_INVALID_INPUT',
              `Conflicting fact section '${parsedRef.section}' in targetId and '${args.section}' in section option.`,
            );
          }
          const finalSection = parsedRef.section ?? args.section;
          const nextRef: FactRef = {
            factId: parsedRef.factId,
            ...(finalSection !== undefined ? { section: finalSection } : {}),
          };
          const matchesRef = (existing: FactRef): boolean =>
            existing.factId === nextRef.factId && existing.section === nextRef.section;

          if (args.action === 'add') {
            if (sourceNode.facts.some(matchesRef)) {
              return { patches: [], result: { changed: false } };
            }
            return {
              patches: [{ node: { ...sourceNode, facts: [...sourceNode.facts, nextRef] } }],
              result: { changed: true },
            };
          }
          const nextFacts = sourceNode.facts.filter((f) => !matchesRef(f));
          if (nextFacts.length === sourceNode.facts.length) {
            return { patches: [], result: { changed: false } };
          }
          return {
            patches: [{ node: { ...sourceNode, facts: nextFacts } }],
            result: { changed: true },
          };
        }

        default: {
          const _exhaustive: never = args.edgeKind;
          throw new ProofMapError('E_INVALID_INPUT', `Unsupported edge kind: ${String(_exhaustive)}`);
        }
      }
    },
  });

  const afterProp = propagateGraph(committed.graph);
  const receipts = beforeProp
    ? diffPropagation({ before: beforeProp, after: afterProp })
    : [];

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop: afterProp,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    sourceId,
    targetId: args.targetId,
    edgeKind: args.edgeKind,
    action: args.action,
    changed: committed.result.changed,
    receipts,
    graph: committed.graph,
    prop: afterProp,
  };
}

export async function setEquivBridge(args: {
  readonly store: WorkspaceStore;
  readonly claimA: string;
  readonly claimB: string;
  readonly bridge: EquivBridge;
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly ownerId: ClaimId;
  readonly peerId: ClaimId;
  readonly bridge: EquivBridge;
  readonly receipts: readonly PropagationReceiptLine[];
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}> {
  const idA = parseClaimId(args.claimA);
  const idB = parseClaimId(args.claimB);
  if (idA === idB) {
    throw new ProofMapError(
      'E_INVALID_INPUT',
      `Cannot set equiv bridge between '${idA}' and itself.`,
    );
  }
  const [ownerId, peerId] = canonicalEquivOwner(idA, idB);
  let beforeProp: PropagationResult | undefined;

  const committed = await args.store.transact({
    validate: (candidate) => validateGraphInvariants({ graph: candidate }),
    run: async (ctx) => {
      const ownerNode = requireClaimNode(ctx.graph, ownerId, 'Equiv claim');
      const peerNode = requireClaimNode(ctx.graph, peerId, 'Equiv claim');
      beforeProp = propagateGraph(ctx.graph);

      const hasOnOwner = ownerNode.ownedEquiv.some((e) => e.peer === peerId);
      const hasOnPeer = peerNode.ownedEquiv.some((e) => e.peer === ownerId);
      if (!hasOnOwner && !hasOnPeer) {
        throw new ProofMapError(
          'E_NOT_FOUND',
          `No equiv edge exists between '${idA}' and '${idB}'.`,
          { hint: 'Add the equiv edge first before updating its bridge.' },
        );
      }

      const ownerUpdate = upsertOwnedEquiv(ownerNode.ownedEquiv, {
        peer: peerId,
        bridge: args.bridge,
      });
      const peerCleanup = removeOwnedEquiv(peerNode.ownedEquiv, ownerId);

      const patches: NodePatch[] = [];
      if (ownerUpdate.changed) {
        patches.push({ node: { ...ownerNode, ownedEquiv: ownerUpdate.next } });
      }
      if (peerCleanup.changed) {
        patches.push({ node: { ...peerNode, ownedEquiv: peerCleanup.next } });
      }

      return { patches, result: undefined };
    },
  });

  const afterProp = propagateGraph(committed.graph);
  const receipts = beforeProp
    ? diffPropagation({ before: beforeProp, after: afterProp })
    : [];

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop: afterProp,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    ownerId,
    peerId,
    bridge: args.bridge,
    receipts,
    graph: committed.graph,
    prop: afterProp,
  };
}

export async function mutateEvidence(args: {
  readonly store: WorkspaceStore;
  readonly id: string;
  readonly action: 'add' | 'rm';
  readonly path: string;
  readonly kind?: EvidenceKind;
  readonly summary?: string;
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly nodeId: NodeId;
  readonly evidence: readonly EvidenceEntry[];
  readonly changed: boolean;
  readonly receipts: readonly PropagationReceiptLine[];
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}> {
  const nodeId = parseNodeId(args.id);
  const relPath = parseRelWorkspacePath(args.path);
  let newEntry: EvidenceEntry | undefined;

  if (args.action === 'add') {
    if (args.kind === undefined) {
      throw new ProofMapError('E_INVALID_INPUT', "Adding evidence requires 'kind'.");
    }
    if (args.summary === undefined || args.summary.trim().length === 0) {
      throw new ProofMapError('E_INVALID_INPUT', "Adding evidence requires a non-empty 'summary'.");
    }
    newEntry = {
      path: relPath,
      kind: args.kind,
      summary: parseNonEmptyString(args.summary, 'summary'),
    };
  }

  let beforeProp: PropagationResult | undefined;

  const committed = await args.store.transact({
    validate: (candidate) => validateGraphInvariants({ graph: candidate }),
    run: async (ctx) => {
      const existing = requireNode(ctx.graph, nodeId);
      beforeProp = propagateGraph(ctx.graph);

      if (args.action === 'add' && newEntry !== undefined) {
        const prevIdx = existing.evidence.findIndex((e) => e.path === relPath);
        if (prevIdx >= 0) {
          const prev = existing.evidence[prevIdx];
          if (prev && prev.kind === newEntry.kind && prev.summary === newEntry.summary) {
            return { patches: [], result: { evidence: existing.evidence, changed: false } };
          }
        }
        const nextEvidence = upsertEvidenceEntries(existing.evidence, [newEntry]);
        return {
          patches: [{ node: { ...existing, evidence: nextEvidence } }],
          result: { evidence: nextEvidence, changed: true },
        };
      }

      const nextEvidence = existing.evidence.filter((e) => e.path !== relPath);
      if (nextEvidence.length === existing.evidence.length) {
        return { patches: [], result: { evidence: existing.evidence, changed: false } };
      }
      return {
        patches: [{ node: { ...existing, evidence: nextEvidence } }],
        result: { evidence: nextEvidence, changed: true },
      };
    },
  });

  const afterProp = propagateGraph(committed.graph);
  const receipts = beforeProp
    ? diffPropagation({ before: beforeProp, after: afterProp })
    : [];

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop: afterProp,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    nodeId,
    evidence: committed.result.evidence,
    changed: committed.result.changed,
    receipts,
    graph: committed.graph,
    prop: afterProp,
  };
}

const batchEvidenceSchema = z
  .object({
    path: z.string(),
    kind: z.enum(EVIDENCE_KINDS),
    summary: z.string(),
  })
  .strict();

const batchSpecializesSchema = z
  .object({
    target: z.string(),
    exact: z.boolean(),
    delta: z.string(),
  })
  .strict();

const batchBridgeSchema = z.union([
  z.string(),
  z.object({ kind: z.literal('open') }).strict(),
  z.object({ kind: z.literal('node'), nodeId: z.string() }).strict(),
]);

const batchEquivSchema = z
  .object({
    peer: z.string(),
    bridge: batchBridgeSchema.optional(),
  })
  .strict();

const batchBaseShape = {
  id: z.string(),
  statement: z.string(),
  status: z.enum(EPISTEMIC_STATUSES).optional(),
  outcome: z.string().optional(),
  facts: z.array(z.string()).optional(),
  informed_by: z.array(z.string()).optional(),
  evidence: z.array(batchEvidenceSchema).optional(),
  supersedes: z.array(z.string()).optional(),
  body: z.string().optional(),
};

const batchNodeSchema = z.discriminatedUnion('kind', [
  z
    .object({
      ...batchBaseShape,
      kind: z.literal('goal'),
      specializes: z.array(batchSpecializesSchema).optional(),
      equiv: z.array(batchEquivSchema).optional(),
    })
    .strict(),
  z
    .object({
      ...batchBaseShape,
      kind: z.literal('lemma'),
      specializes: z.array(batchSpecializesSchema).optional(),
      equiv: z.array(batchEquivSchema).optional(),
    })
    .strict(),
  z
    .object({
      ...batchBaseShape,
      kind: z.literal('attempt'),
      target: z.string(),
      needs: z.array(z.string()).optional(),
    })
    .strict(),
  z
    .object({
      ...batchBaseShape,
      kind: z.literal('experiment'),
    })
    .strict(),
  z
    .object({
      ...batchBaseShape,
      kind: z.literal('fact'),
    })
    .strict(),
]);

const batchPatchSchema = z
  .object({
    root_goal: z.string().optional(),
    nodes: z.array(batchNodeSchema),
  })
  .strict();

type BatchNodeInput = z.infer<typeof batchNodeSchema>;

function parseBatchBridge(raw: z.infer<typeof batchBridgeSchema> | undefined): EquivBridge {
  if (raw === undefined) {
    return { kind: 'open' };
  }
  if (typeof raw === 'string') {
    const trimmed = raw.trim();
    if (trimmed === 'open') {
      return { kind: 'open' };
    }
    return { kind: 'node', nodeId: parseNodeId(trimmed) };
  }
  if (raw.kind === 'open') {
    return { kind: 'open' };
  }
  return { kind: 'node', nodeId: parseNodeId(raw.nodeId) };
}

function buildBatchNodeFromInput(
  input: BatchNodeInput,
  existing: ProofNode | undefined,
): ProofNode {
  if (existing !== undefined && existing.kind !== input.kind) {
    throw new ProofMapError(
      'E_KIND_MISMATCH',
      `Batch patch cannot change kind of existing node '${input.id}' from '${existing.kind}' to '${input.kind}'.`,
    );
  }

  const statement = parseNonEmptyString(input.statement, `nodes[${input.id}].statement`);
  const body = input.body ?? existing?.body ?? '';
  const sections = parseMarkdownSections(body);

  let direct: DirectState;
  if (input.status !== undefined) {
    direct = buildDirectState({
      nodeId: input.id,
      status: input.status,
      ...(input.outcome !== undefined ? { outcome: input.outcome } : {}),
    });
  } else if (input.outcome !== undefined) {
    direct = buildDirectState({
      nodeId: input.id,
      status: existing?.direct.status ?? 'open',
      outcome: input.outcome,
    });
  } else {
    direct = existing?.direct ?? { status: 'open' };
  }

  const facts: readonly FactRef[] =
    input.facts !== undefined ? input.facts.map(parseFactRef) : (existing?.facts ?? []);
  const informedBy: readonly NodeId[] =
    input.informed_by !== undefined
      ? input.informed_by.map(parseNodeId)
      : (existing?.informedBy ?? []);
  const evidence: readonly EvidenceEntry[] =
    input.evidence !== undefined
      ? input.evidence.map((e) => ({
          path: parseRelWorkspacePath(e.path),
          kind: e.kind,
          summary: parseNonEmptyString(e.summary, `nodes[${input.id}].evidence.summary`),
        }))
      : (existing?.evidence ?? []);
  const supersedes: readonly NodeId[] | undefined =
    input.supersedes !== undefined
      ? input.supersedes.length > 0
        ? input.supersedes.map(parseNodeId)
        : undefined
      : existing?.supersedes;

  const base: ProofNodeBase = {
    statement,
    direct,
    body,
    sections,
    facts,
    informedBy,
    evidence,
    ...(supersedes !== undefined ? { supersedes } : {}),
  };

  switch (input.kind) {
    case 'goal': {
      const prevGoal = existing && existing.kind === 'goal' ? existing : undefined;
      return {
        ...base,
        kind: 'goal',
        id: parseGoalId(input.id),
        specializes:
          input.specializes !== undefined
            ? input.specializes.map((s) => ({
                target: parseClaimId(s.target),
                exact: s.exact,
                delta: parseNonEmptyString(s.delta, `nodes[${input.id}].specializes.delta`),
              }))
            : (prevGoal?.specializes ?? []),
        ownedEquiv: input.equiv !== undefined ? [] : (prevGoal?.ownedEquiv ?? []),
      };
    }
    case 'lemma': {
      const prevLemma = existing && existing.kind === 'lemma' ? existing : undefined;
      return {
        ...base,
        kind: 'lemma',
        id: parseLemmaId(input.id),
        specializes:
          input.specializes !== undefined
            ? input.specializes.map((s) => ({
                target: parseClaimId(s.target),
                exact: s.exact,
                delta: parseNonEmptyString(s.delta, `nodes[${input.id}].specializes.delta`),
              }))
            : (prevLemma?.specializes ?? []),
        ownedEquiv: input.equiv !== undefined ? [] : (prevLemma?.ownedEquiv ?? []),
      };
    }
    case 'attempt': {
      const prevAttempt = existing && existing.kind === 'attempt' ? existing : undefined;
      return {
        ...base,
        kind: 'attempt',
        id: parseAttemptId(input.id),
        target: parseClaimId(input.target),
        needs:
          input.needs !== undefined ? input.needs.map(parseClaimId) : (prevAttempt?.needs ?? []),
      };
    }
    case 'experiment':
      return {
        ...base,
        kind: 'experiment',
        id: parseExperimentId(input.id),
      };
    case 'fact':
      return {
        ...base,
        kind: 'fact',
        id: parseFactId(input.id),
      };
    default: {
      const _exhaustive: never = input;
      return _exhaustive;
    }
  }
}

export async function applyBatchPatch(args: {
  readonly store: WorkspaceStore;
  readonly patchYaml: string;
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly createdIds: readonly NodeId[];
  readonly updatedIds: readonly NodeId[];
  readonly canonicalizedEquivs: readonly CanonicalizedEquivRecord[];
  readonly receipts: readonly PropagationReceiptLine[];
  readonly graph: ProofGraph;
  readonly prop: PropagationResult;
}> {
  let rawParsed: unknown;
  try {
    rawParsed = yaml.parse(args.patchYaml);
  } catch (err) {
    throw new ProofMapError(
      'E_INVALID_YAML',
      `Failed to parse batch patch YAML: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const parsed = batchPatchSchema.safeParse(rawParsed);
  if (!parsed.success) {
    throw new ProofMapError(
      'E_INVALID_BATCH_PATCH',
      `Invalid batch patch YAML: ${parsed.error.issues.map((i) => `${i.path.join('.') || '<root>'}: ${i.message}`).join('; ')}`,
      { details: parsed.error.issues },
    );
  }

  const seenBatchIds = new Set<string>();
  for (const item of parsed.data.nodes) {
    if (seenBatchIds.has(item.id)) {
      throw new ProofMapError(
        'E_DUPLICATE_ID',
        `Duplicate node id '${item.id}' in batch patch.`,
      );
    }
    seenBatchIds.add(item.id);
  }

  let beforeProp: PropagationResult | undefined;

  const committed = await args.store.transact({
    validate: (candidate) => validateGraphInvariants({ graph: candidate }),
    run: async (ctx) => {
      beforeProp = propagateGraph(ctx.graph);
      const workingNodes = new Map<NodeId, ProofNode>(ctx.graph.nodes);
      const touchedIds = new Set<NodeId>();
      const createdIds: NodeId[] = [];

      for (const item of parsed.data.nodes) {
        const nodeId = parseNodeId(item.id);
        const existing = ctx.graph.nodes.get(nodeId);
        const built = buildBatchNodeFromInput(item, existing);
        workingNodes.set(built.id, built);
        touchedIds.add(built.id);
        if (existing === undefined) {
          createdIds.push(built.id);
        }
      }

      const declaredEquivs = new Map<string, { readonly ownerId: ClaimId; readonly peerId: ClaimId; readonly bridge: EquivBridge }>();
      const canonicalizedEquivs: CanonicalizedEquivRecord[] = [];

      for (const item of parsed.data.nodes) {
        if ((item.kind !== 'goal' && item.kind !== 'lemma') || item.equiv === undefined) {
          continue;
        }
        const sourceId = parseClaimId(item.id);
        for (const rawEq of item.equiv) {
          const targetId = parseClaimId(rawEq.peer);
          const bridge = parseBatchBridge(rawEq.bridge);
          const sourceNode = workingNodes.get(sourceId);
          if (!sourceNode || !isClaimNode(sourceNode)) continue;

          const targetNode = workingNodes.get(targetId);
          if (sourceId === targetId || !targetNode || !isClaimNode(targetNode)) {
            workingNodes.set(sourceId, {
              ...sourceNode,
              ownedEquiv: [...sourceNode.ownedEquiv, { peer: targetId, bridge }],
            });
            touchedIds.add(sourceId);
            continue;
          }

          const [ownerId, peerId] = canonicalEquivOwner(sourceId, targetId);
          const pairKey = `${ownerId}<->${peerId}`;
          const prevDeclared = declaredEquivs.get(pairKey);
          if (prevDeclared !== undefined && !equivBridgesEqual(prevDeclared.bridge, bridge)) {
            throw new ProofMapError(
              'E_CONFLICTING_EQUIV',
              `Batch patch specifies conflicting equiv bridges for (${ownerId}, ${peerId}).`,
            );
          }
          declaredEquivs.set(pairKey, { ownerId, peerId, bridge });

          if (ownerId !== sourceId) {
            canonicalizedEquivs.push({ ownerId, peerId, movedFrom: sourceId });
          }

          const ownerNode = workingNodes.get(ownerId);
          const peerNode = workingNodes.get(peerId);
          if (ownerNode && isClaimNode(ownerNode)) {
            const updatedOwner = upsertOwnedEquiv(ownerNode.ownedEquiv, { peer: peerId, bridge });
            if (updatedOwner.changed) {
              workingNodes.set(ownerId, { ...ownerNode, ownedEquiv: updatedOwner.next });
              touchedIds.add(ownerId);
            }
          }
          if (peerNode && isClaimNode(peerNode)) {
            const cleanedPeer = removeOwnedEquiv(peerNode.ownedEquiv, ownerId);
            if (cleanedPeer.changed) {
              workingNodes.set(peerId, { ...peerNode, ownedEquiv: cleanedPeer.next });
              touchedIds.add(peerId);
            }
          }
        }
      }

      let configUpdate: WorkspaceConfig | undefined;
      if (parsed.data.root_goal !== undefined) {
        const rootGoalId = parseGoalId(parsed.data.root_goal);
        const rootNode = workingNodes.get(rootGoalId);
        if (!rootNode) {
          throw new ProofMapError(
            'E_NOT_FOUND',
            `Batch patch root_goal '${rootGoalId}' does not exist in the workspace or patch.`,
          );
        }
        if (rootNode.kind !== 'goal') {
          throw new ProofMapError(
            'E_KIND_MISMATCH',
            `Batch patch root_goal '${rootGoalId}' is a '${rootNode.kind}', expected 'goal'.`,
          );
        }
        if (ctx.graph.config.rootGoal !== rootGoalId) {
          configUpdate = {
            ...ctx.graph.config,
            rootGoal: rootGoalId,
          };
        }
      }

      const patches: NodePatch[] = [];
      const updatedIds: NodeId[] = [];
      for (const id of [...touchedIds].sort(compareNodeId)) {
        const nextNode = workingNodes.get(id);
        if (!nextNode) continue;
        const prevNode = ctx.graph.nodes.get(id);
        if (prevNode === undefined) {
          patches.push({ node: nextNode });
        } else if (!isNodeStructurallyEqual(prevNode, nextNode)) {
          patches.push({ node: nextNode });
          updatedIds.push(id);
        }
      }

      createdIds.sort(compareNodeId);

      return {
        patches,
        ...(configUpdate !== undefined ? { configUpdate } : {}),
        result: {
          createdIds,
          updatedIds,
          canonicalizedEquivs,
        },
      };
    },
  });

  const afterProp = propagateGraph(committed.graph);
  const receipts = beforeProp
    ? diffPropagation({ before: beforeProp, after: afterProp })
    : [];

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop: afterProp,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    createdIds: committed.result.createdIds,
    updatedIds: committed.result.updatedIds,
    canonicalizedEquivs: committed.result.canonicalizedEquivs,
    receipts,
    graph: committed.graph,
    prop: afterProp,
  };
}

export async function reconcileWorkspace(args: {
  readonly store: WorkspaceStore;
  readonly checkDiskEvidence?: boolean;
  readonly onCommit?: OnCommitHook;
}): Promise<{
  readonly nodeCount: number;
  readonly canonicalizedEquivs: readonly CanonicalizedEquivRecord[];
  readonly errors: readonly GraphInvariantError[];
  readonly prop: PropagationResult;
  readonly graph: ProofGraph;
}> {
  const committed = await args.store.transact({
    validate: () => [],
    run: async (ctx) => {
      const workingNodes = new Map<NodeId, ProofNode>(ctx.graph.nodes);
      const dirtyIds = new Set<NodeId>();
      const canonicalizedEquivs: CanonicalizedEquivRecord[] = [];

      const sortedIds = [...workingNodes.keys()].sort(compareNodeId);
      for (const id of sortedIds) {
        const current = workingNodes.get(id);
        if (!current || !isClaimNode(current)) continue;

        const retained: EquivEdge[] = [];
        let changedCurrent = false;

        for (const eq of current.ownedEquiv) {
          if (eq.peer === current.id) {
            retained.push(eq);
            continue;
          }
          const peerNode = workingNodes.get(eq.peer);
          if (!peerNode || !isClaimNode(peerNode)) {
            retained.push(eq);
            continue;
          }
          const [ownerId, peerId] = canonicalEquivOwner(current.id, eq.peer);
          if (ownerId === current.id) {
            retained.push(eq);
            continue;
          }

          changedCurrent = true;
          canonicalizedEquivs.push({
            ownerId,
            peerId,
            movedFrom: current.id,
          });

          const existingOnOwner = peerNode.ownedEquiv.find((e) => e.peer === peerId);
          const chosenBridge =
            existingOnOwner !== undefined && existingOnOwner.bridge.kind === 'node'
              ? existingOnOwner.bridge
              : eq.bridge;
          const ownerUpdate = upsertOwnedEquiv(peerNode.ownedEquiv, {
            peer: peerId,
            bridge: chosenBridge,
          });
          if (ownerUpdate.changed) {
            workingNodes.set(ownerId, {
              ...peerNode,
              ownedEquiv: ownerUpdate.next,
            });
            dirtyIds.add(ownerId);
          }
        }

        if (changedCurrent) {
          workingNodes.set(current.id, {
            ...current,
            ownedEquiv: retained,
          });
          dirtyIds.add(current.id);
        }
      }

      const patches: NodePatch[] = [];
      for (const id of [...dirtyIds].sort(compareNodeId)) {
        const node = workingNodes.get(id);
        if (node) {
          patches.push({ node });
        }
      }

      return {
        patches,
        result: { canonicalizedEquivs },
      };
    },
  });

  const prop = propagateGraph(committed.graph);
  const errors = validateGraphInvariants({
    graph: committed.graph,
    propagation: prop,
    checkDiskEvidence: args.checkDiskEvidence ?? false,
    filesByNode: committed.filesByNode,
  });

  if (args.onCommit) {
    await args.onCommit({
      graph: committed.graph,
      prop,
      filesByNode: committed.filesByNode,
    });
  }

  return {
    nodeCount: committed.graph.nodes.size,
    canonicalizedEquivs: committed.result.canonicalizedEquivs,
    errors,
    prop,
    graph: committed.graph,
  };
}
