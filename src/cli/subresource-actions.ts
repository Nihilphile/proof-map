import path from 'node:path';
import { isAttemptNode, isClaimNode } from '../domain/index-graph.js';
import { propagateGraph } from '../domain/propagate.js';
import {
  type ClaimId,
  type NodeId,
  ProofMapError,
  compareNodeId,
  parseClaimId,
  parseNonEmptyString,
  parseRelWorkspacePath,
} from '../domain/types.js';
import {
  createNode,
  mutateEdge,
  mutateEvidence,
  setEquivBridge,
  tryAttempt,
} from '../engine/operations.js';
import {
  type ActionContext,
  type ActionOutput,
  assertMaxPositionals,
  parseFactsOption,
  parseNodeIdsOption,
  readOptionText,
  requirePositional,
  requireStore,
} from './actions.js';
import {
  inferEvidenceKind,
  parseBridgeArg,
  parseEvidenceKindArg,
  parseEvidenceSpec,
  parseNewLemmaSpec,
  parseStatusArg,
} from './args.js';
import { formatFilesSection, formatReceipt } from './format.js';

export async function runAttemptsList(ctx: ActionContext, claimId: ClaimId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${claimId}/attempts list`);
  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const attemptIds = graph.attemptsByClaim.get(claimId) ?? [];

  const rows = attemptIds
    .map((id) => {
      const node = graph.nodes.get(id);
      const state = prop.states.get(id);
      if (!node || !isAttemptNode(node) || !state) return undefined;
      return {
        id: node.id,
        effectiveStatus: state.effectiveStatus,
        readiness: state.readiness,
        needs: node.needs,
        statement: node.statement,
      };
    })
    .filter((row): row is NonNullable<typeof row> => row !== undefined);

  const text =
    rows.length === 0
      ? `(no attempts for ${claimId})`
      : rows
          .map((r) => {
            const rTag = r.readiness !== undefined ? ` | ${r.readiness}` : '';
            const needsNote = r.needs.length > 0 ? ` [needs: ${r.needs.join(', ')}]` : '';
            return `${r.id} [${r.effectiveStatus}${rTag}] ${r.statement}${needsNote}`;
          })
          .join('\n');

  return { text, json: { claimId, attempts: rows } };
}

export async function runAttemptsAdd(ctx: ActionContext, claimId: ClaimId): Promise<ActionOutput> {
  const strategy = requirePositional(ctx.args, 0, 'strategy');
  assertMaxPositionals(ctx.args, 1, `${claimId}/attempts add`);
  const store = requireStore(ctx);

  const preferredId = ctx.args.strings.get('id');
  const needs = ctx.args.lists.get('needs') ?? [];
  const newLemmas = (ctx.args.lists.get('new') ?? []).map(parseNewLemmaSpec);
  const facts = parseFactsOption(ctx.args);
  const informedBy = parseNodeIdsOption(ctx.args, 'informed-by');
  const body = await readOptionText({
    parsed: ctx.args,
    inlineKey: 'body',
    fileKey: 'body-file',
    cwd: ctx.cwd,
  });

  const res = await tryAttempt({
    store,
    targetClaim: claimId,
    strategy,
    ...(preferredId !== undefined ? { preferredId } : {}),
    needs,
    newLemmas,
    facts,
    informedBy,
    ...(body !== undefined ? { body } : {}),
  });

  const createdNote =
    res.createdLemmaIds.length > 0 ? ` (new lemmas: ${res.createdLemmaIds.join(', ')})` : '';
  return {
    text: formatReceipt({
      okLine: `created attempt ${res.attemptId} -> ${claimId}${createdNote}`,
      receipts: res.receipts,
      nextHint: `proof-map ${res.attemptId} brief`,
    }),
    json: {
      attemptId: res.attemptId,
      targetClaim: claimId,
      createdLemmaIds: res.createdLemmaIds,
      receipts: res.receipts,
    },
  };
}

export async function runSpecializesList(ctx: ActionContext, claimId: ClaimId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${claimId}/specializes list`);
  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const node = graph.nodes.get(claimId);
  if (!node || !isClaimNode(node)) {
    throw new ProofMapError('E_NOT_FOUND', `Claim '${claimId}' not found.`);
  }

  const children = (graph.specializesIn.get(claimId) ?? []).map((edge) => ({
    child: edge.child,
    status: prop.states.get(edge.child)?.effectiveStatus ?? 'open',
    exact: edge.exact,
    delta: edge.delta,
  }));
  const parents = [...node.specializes]
    .sort((a, b) => compareNodeId(a.target, b.target))
    .map((edge) => ({
      target: edge.target,
      status: prop.states.get(edge.target)?.effectiveStatus ?? 'open',
      exact: edge.exact,
      delta: edge.delta,
    }));

  const lines: string[] = [];
  for (const c of children) {
    lines.push(`${c.child} [${c.status}] -> ${claimId} (${c.exact ? 'exact' : 'approx'}, delta: ${c.delta})`);
  }
  for (const p of parents) {
    lines.push(`${claimId} -> ${p.target} [${p.status}] (${p.exact ? 'exact' : 'approx'}, delta: ${p.delta})`);
  }

  return {
    text: lines.length === 0 ? `(no specializes edges for ${claimId})` : lines.join('\n'),
    json: { claimId, specializedBy: children, specializes: parents },
  };
}

export async function runSpecializesAdd(ctx: ActionContext, claimId: ClaimId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 1, `${claimId}/specializes add`);
  const store = requireStore(ctx);

  const delta = parseNonEmptyString(ctx.args.strings.get('delta') ?? '', 'delta');
  const exact = ctx.args.booleans.has('exact');
  const newRaw = ctx.args.strings.get('new');
  const existingChild = ctx.args.positionals[0];

  if (newRaw !== undefined && existingChild !== undefined) {
    throw new ProofMapError('E_USAGE', 'Specify either <CHILD_ID> or --new, not both.');
  }
  if (newRaw === undefined && existingChild === undefined) {
    throw new ProofMapError('E_USAGE', 'Specify <CHILD_ID> or --new "<statement>" with --delta.');
  }

  if (newRaw !== undefined) {
    const spec = parseNewLemmaSpec(newRaw);
    const preferredId = ctx.args.strings.get('id') ?? spec.preferredId;
    const statusRaw = ctx.args.strings.get('status');
    const status = statusRaw !== undefined ? parseStatusArg(statusRaw) : undefined;
    const outcome = ctx.args.strings.get('outcome');
    const body = await readOptionText({
      parsed: ctx.args,
      inlineKey: 'body',
      fileKey: 'body-file',
      cwd: ctx.cwd,
    });
    const facts = parseFactsOption(ctx.args);
    const informedBy = parseNodeIdsOption(ctx.args, 'informed-by');

    const res = await createNode({
      store,
      kind: 'lemma',
      statement: spec.statement,
      ...(preferredId !== undefined ? { preferredId } : {}),
      ...(status !== undefined ? { status } : {}),
      ...(outcome !== undefined ? { outcome } : {}),
      ...(body !== undefined ? { body } : {}),
      facts,
      informedBy,
      specializes: [{ target: claimId, exact, delta }],
    });

    return {
      text: formatReceipt({
        okLine: `created ${res.nodeId} specializing ${claimId} (${exact ? 'exact' : 'approx'})`,
        receipts: res.receipts,
        nextHint: `proof-map ${res.nodeId} brief`,
      }),
      json: {
        childId: res.nodeId,
        targetId: claimId,
        exact,
        delta,
        receipts: res.receipts,
      },
    };
  }

  const childId = parseClaimId(existingChild ?? '');
  const res = await mutateEdge({
    store,
    sourceId: childId,
    edgeKind: 'specializes',
    action: 'add',
    targetId: claimId,
    exact,
    delta,
  });

  return {
    text: formatReceipt({
      okLine: `${childId} specializes ${claimId} (${exact ? 'exact' : 'approx'})`,
      receipts: res.receipts,
    }),
    json: { childId, targetId: claimId, exact, delta, changed: res.changed, receipts: res.receipts },
  };
}

export async function runSpecializesRm(ctx: ActionContext, claimId: ClaimId): Promise<ActionOutput> {
  const childId = parseClaimId(requirePositional(ctx.args, 0, 'CHILD_ID'));
  assertMaxPositionals(ctx.args, 1, `${claimId}/specializes rm`);
  const store = requireStore(ctx);
  const res = await mutateEdge({
    store,
    sourceId: childId,
    edgeKind: 'specializes',
    action: 'rm',
    targetId: claimId,
  });
  return {
    text: formatReceipt({ okLine: `removed specializes ${childId} -> ${claimId}`, receipts: res.receipts }),
    json: { childId, targetId: claimId, changed: res.changed, receipts: res.receipts },
  };
}

export async function runEquivList(ctx: ActionContext, claimId: ClaimId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${claimId}/equiv list`);
  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const edges = graph.equivAdjacency.get(claimId) ?? [];

  const rows = edges.map((eq) => ({
    peer: eq.peer,
    peerStatus: prop.states.get(eq.peer)?.effectiveStatus ?? 'open',
    owner: eq.owner,
    bridge: eq.bridge,
    bridgeStatus:
      eq.bridge.kind === 'node' ? (prop.states.get(eq.bridge.nodeId)?.effectiveStatus ?? 'open') : undefined,
  }));

  const text =
    rows.length === 0
      ? `(no equiv peers for ${claimId})`
      : rows
          .map((r) => {
            const bridgeLabel =
              r.bridge.kind === 'open'
                ? 'bridge: open'
                : `bridge: ${r.bridge.nodeId} [${r.bridgeStatus}]`;
            return `${claimId} <-> ${r.peer} [${r.peerStatus}] (${bridgeLabel}, owner: ${r.owner})`;
          })
          .join('\n');

  return { text, json: { claimId, equiv: rows } };
}

export async function runEquivAdd(ctx: ActionContext, claimId: ClaimId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 1, `${claimId}/equiv add`);
  const store = requireStore(ctx);

  const bridge = parseBridgeArg(ctx.args.strings.get('bridge'));
  const newRaw = ctx.args.strings.get('new');
  const existingPeer = ctx.args.positionals[0];

  if (newRaw !== undefined && existingPeer !== undefined) {
    throw new ProofMapError('E_USAGE', 'Specify either <PEER_ID> or --new, not both.');
  }
  if (newRaw === undefined && existingPeer === undefined) {
    throw new ProofMapError('E_USAGE', 'Specify <PEER_ID> or --new "<statement>".');
  }

  if (newRaw !== undefined) {
    const spec = parseNewLemmaSpec(newRaw);
    const preferredId = ctx.args.strings.get('id') ?? spec.preferredId;
    const body = await readOptionText({
      parsed: ctx.args,
      inlineKey: 'body',
      fileKey: 'body-file',
      cwd: ctx.cwd,
    });
    const facts = parseFactsOption(ctx.args);
    const informedBy = parseNodeIdsOption(ctx.args, 'informed-by');

    const res = await createNode({
      store,
      kind: 'lemma',
      statement: spec.statement,
      ...(preferredId !== undefined ? { preferredId } : {}),
      ...(body !== undefined ? { body } : {}),
      facts,
      informedBy,
      equiv: [{ peer: claimId, bridge }],
    });

    const bridgeLabel = bridge.kind === 'open' ? 'open' : bridge.nodeId;
    return {
      text: formatReceipt({
        okLine: `created ${res.nodeId} equiv ${claimId} (bridge: ${bridgeLabel})`,
        receipts: res.receipts,
        nextHint: `proof-map ${res.nodeId} brief`,
      }),
      json: { peerId: res.nodeId, claimId, bridge, receipts: res.receipts },
    };
  }

  const peerId = parseClaimId(existingPeer ?? '');
  const res = await mutateEdge({
    store,
    sourceId: claimId,
    edgeKind: 'equiv',
    action: 'add',
    targetId: peerId,
    bridge,
  });

  const bridgeLabel = bridge.kind === 'open' ? 'open' : bridge.nodeId;
  return {
    text: formatReceipt({
      okLine: `linked ${claimId} <-> ${peerId} (bridge: ${bridgeLabel})`,
      receipts: res.receipts,
    }),
    json: { claimId, peerId, bridge, changed: res.changed, receipts: res.receipts },
  };
}

export async function runEquivBridge(ctx: ActionContext, claimId: ClaimId): Promise<ActionOutput> {
  const peerId = parseClaimId(requirePositional(ctx.args, 0, 'PEER_ID'));
  const bridgeRaw = requirePositional(ctx.args, 1, 'open|BRIDGE_ID');
  assertMaxPositionals(ctx.args, 2, `${claimId}/equiv bridge`);
  const store = requireStore(ctx);
  const bridge = parseBridgeArg(bridgeRaw);
  const res = await setEquivBridge({ store, claimA: claimId, claimB: peerId, bridge });
  const bridgeLabel = bridge.kind === 'open' ? 'open' : bridge.nodeId;
  return {
    text: formatReceipt({
      okLine: `updated equiv bridge ${res.ownerId} <-> ${res.peerId} to ${bridgeLabel}`,
      receipts: res.receipts,
    }),
    json: { ownerId: res.ownerId, peerId: res.peerId, bridge: res.bridge, receipts: res.receipts },
  };
}

export async function runEquivRm(ctx: ActionContext, claimId: ClaimId): Promise<ActionOutput> {
  const peerId = parseClaimId(requirePositional(ctx.args, 0, 'PEER_ID'));
  assertMaxPositionals(ctx.args, 1, `${claimId}/equiv rm`);
  const store = requireStore(ctx);
  const res = await mutateEdge({
    store,
    sourceId: claimId,
    edgeKind: 'equiv',
    action: 'rm',
    targetId: peerId,
  });
  return {
    text: formatReceipt({ okLine: `removed equiv ${claimId} <-> ${peerId}`, receipts: res.receipts }),
    json: { claimId, peerId, changed: res.changed, receipts: res.receipts },
  };
}

export async function runNeedsList(ctx: ActionContext, attemptId: NodeId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${attemptId}/needs list`);
  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const node = graph.nodes.get(attemptId);
  if (!node || !isAttemptNode(node)) {
    throw new ProofMapError('E_KIND_MISMATCH', `Node '${attemptId}' is not an attempt.`);
  }

  const rows = [...node.needs].sort(compareNodeId).map((needId) => ({
    id: needId,
    effectiveStatus: prop.states.get(needId)?.effectiveStatus ?? 'open',
    statement: graph.nodes.get(needId)?.statement ?? '',
  }));

  const text =
    rows.length === 0
      ? `(no needs on ${attemptId})`
      : rows.map((r) => `${r.id} [${r.effectiveStatus}] ${r.statement}`).join('\n');
  return { text, json: { attemptId, needs: rows } };
}

export async function runNeedsAdd(ctx: ActionContext, attemptId: NodeId): Promise<ActionOutput> {
  const needId = requirePositional(ctx.args, 0, 'CLAIM_ID');
  assertMaxPositionals(ctx.args, 1, `${attemptId}/needs add`);
  const store = requireStore(ctx);
  const res = await mutateEdge({
    store,
    sourceId: attemptId,
    edgeKind: 'needs',
    action: 'add',
    targetId: needId,
  });
  return {
    text: formatReceipt({ okLine: `${attemptId} now needs ${needId}`, receipts: res.receipts }),
    json: { attemptId, needId, changed: res.changed, receipts: res.receipts },
  };
}

export async function runNeedsRm(ctx: ActionContext, attemptId: NodeId): Promise<ActionOutput> {
  const needId = requirePositional(ctx.args, 0, 'CLAIM_ID');
  assertMaxPositionals(ctx.args, 1, `${attemptId}/needs rm`);
  const store = requireStore(ctx);
  const res = await mutateEdge({
    store,
    sourceId: attemptId,
    edgeKind: 'needs',
    action: 'rm',
    targetId: needId,
  });
  return {
    text: formatReceipt({ okLine: `removed need ${needId} from ${attemptId}`, receipts: res.receipts }),
    json: { attemptId, needId, changed: res.changed, receipts: res.receipts },
  };
}

export async function runInformedByList(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${nodeId}/informed-by list`);
  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const node = graph.nodes.get(nodeId);
  if (!node) {
    throw new ProofMapError('E_NOT_FOUND', `Node '${nodeId}' not found.`);
  }

  const rows = [...node.informedBy].sort(compareNodeId).map((srcId) => ({
    id: srcId,
    kind: graph.nodes.get(srcId)?.kind ?? 'unknown',
    effectiveStatus: prop.states.get(srcId)?.effectiveStatus ?? 'open',
    statement: graph.nodes.get(srcId)?.statement ?? '',
  }));

  const text =
    rows.length === 0
      ? `(no informed-by references on ${nodeId})`
      : rows.map((r) => `${r.id} [${r.kind} | ${r.effectiveStatus}] ${r.statement}`).join('\n');
  return { text, json: { nodeId, informedBy: rows } };
}

export async function runInformedByAdd(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  const targetId = requirePositional(ctx.args, 0, 'NODE_ID');
  assertMaxPositionals(ctx.args, 1, `${nodeId}/informed-by add`);
  const store = requireStore(ctx);
  const res = await mutateEdge({
    store,
    sourceId: nodeId,
    edgeKind: 'informed-by',
    action: 'add',
    targetId,
  });
  return {
    text: formatReceipt({ okLine: `${nodeId} informed-by ${targetId}`, receipts: res.receipts }),
    json: { nodeId, targetId, changed: res.changed, receipts: res.receipts },
  };
}

export async function runInformedByRm(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  const targetId = requirePositional(ctx.args, 0, 'NODE_ID');
  assertMaxPositionals(ctx.args, 1, `${nodeId}/informed-by rm`);
  const store = requireStore(ctx);
  const res = await mutateEdge({
    store,
    sourceId: nodeId,
    edgeKind: 'informed-by',
    action: 'rm',
    targetId,
  });
  return {
    text: formatReceipt({ okLine: `removed informed-by ${targetId} from ${nodeId}`, receipts: res.receipts }),
    json: { nodeId, targetId, changed: res.changed, receipts: res.receipts },
  };
}

export async function runEvidenceList(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${nodeId}/evidence list`);
  const store = requireStore(ctx);
  const { filesByNode } = await store.loadGraph();
  const manifest = filesByNode.get(nodeId);
  if (!manifest) {
    throw new ProofMapError('E_NOT_FOUND', `Node '${nodeId}' not found.`);
  }
  const formatted = formatFilesSection(manifest);
  return {
    text: formatted ?? `(no evidence or workspace files in ${nodeId})`,
    json: { nodeId, files: manifest },
  };
}

export async function runEvidenceAdd(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  const rawSpec = requirePositional(ctx.args, 0, 'path');
  assertMaxPositionals(ctx.args, 1, `${nodeId}/evidence add`);
  const store = requireStore(ctx);

  const kindFlag = ctx.args.strings.get('kind');
  const summaryFlag = ctx.args.strings.get('summary');

  const entry =
    kindFlag === undefined && summaryFlag === undefined && rawSpec.includes(':')
      ? parseEvidenceSpec(rawSpec)
      : (() => {
          const relPath = parseRelWorkspacePath(rawSpec);
          const kind =
            kindFlag !== undefined ? parseEvidenceKindArg(kindFlag) : inferEvidenceKind(relPath);
          const summary = parseNonEmptyString(
            summaryFlag ?? path.posix.basename(relPath),
            'summary',
          );
          return { path: relPath, kind, summary };
        })();

  const res = await mutateEvidence({
    store,
    id: nodeId,
    action: 'add',
    path: entry.path,
    kind: entry.kind,
    summary: entry.summary,
  });

  return {
    text: formatReceipt({
      okLine: `curated ${entry.path} (${entry.kind}) on ${nodeId}`,
      receipts: res.receipts,
    }),
    json: { nodeId, entry, changed: res.changed, evidence: res.evidence },
  };
}

export async function runEvidenceRm(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  const relPath = requirePositional(ctx.args, 0, 'path');
  assertMaxPositionals(ctx.args, 1, `${nodeId}/evidence rm`);
  const store = requireStore(ctx);
  const res = await mutateEvidence({ store, id: nodeId, action: 'rm', path: relPath });
  return {
    text: formatReceipt({ okLine: `removed evidence ${relPath} from ${nodeId}`, receipts: res.receipts }),
    json: { nodeId, path: relPath, changed: res.changed, evidence: res.evidence },
  };
}
