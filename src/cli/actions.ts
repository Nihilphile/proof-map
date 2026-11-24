import fs from 'node:fs/promises';
import path from 'node:path';
import { isClaimNode } from '../domain/index-graph.js';
import { validateGraphInvariants } from '../domain/invariants.js';
import {
  findNearestProvedSpecializations,
  findPathsBetween,
  findSiblingDeadEnds,
  projectL0Brief,
  projectL1Brief,
  projectViewerGraph,
} from '../domain/projection.js';
import { propagateGraph } from '../domain/propagate.js';
import {
  type FactRef,
  NODE_KINDS,
  type NodeId,
  ProofMapError,
  compareNodeId,
  parseClaimId,
  parseGoalId,
  parseNodeId,
  parseNonEmptyString,
} from '../domain/types.js';
import {
  type OnCommitHook,
  applyBatchPatch,
  createNode,
  editNode,
  mutateEdge,
  reconcileWorkspace,
  removeNode,
  resolveNode,
} from '../engine/operations.js';
import { WorkspaceStore, initWorkspaceDir, parseFactRef } from '../storage/index.js';
import { writeOfflineViewerHtml } from '../viewer/index.js';
import {
  type ParsedActionArgs,
  type ParsedResource,
  parseAddKindArg,
  parseBridgeArg,
  parseDirectionArg,
  parseEvidenceSpec,
  parseStatusArg,
} from './args.js';
import {
  formatL0Brief,
  formatL1Brief,
  formatNodeShow,
  formatPaths,
  formatReceipt,
  formatValidationReport,
} from './format.js';

export interface ActionOutput {
  readonly text: string;
  readonly json: unknown;
  readonly exitCode?: number;
}

export interface ActionContext {
  readonly store?: WorkspaceStore;
  readonly cwd: string;
  readonly args: ParsedActionArgs;
  readonly resource: ParsedResource;
}

export function requireStore(ctx: ActionContext): WorkspaceStore {
  if (!ctx.store) {
    throw new ProofMapError(
      'E_WORKSPACE_NOT_FOUND',
      `No proof-map workspace found from '${ctx.cwd}'.`,
      { hint: 'Run `proof-map . init` or pass `-C <dir>` pointing inside a workspace.' },
    );
  }
  return ctx.store;
}

export function requirePositional(args: ParsedActionArgs, index: number, label: string): string {
  const value = args.positionals[index];
  if (value === undefined || value.trim().length === 0) {
    throw new ProofMapError('E_USAGE', `Missing required argument <${label}>.`);
  }
  return value;
}

export function assertMaxPositionals(args: ParsedActionArgs, max: number, label: string): void {
  if (args.positionals.length > max) {
    throw new ProofMapError(
      'E_USAGE',
      `Unexpected extra argument '${args.positionals[max]}' for '${label}'.`,
    );
  }
}

export async function readStdinText(): Promise<string> {
  const chunks: Buffer[] = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === 'string' ? Buffer.from(chunk, 'utf8') : chunk);
  }
  return Buffer.concat(chunks).toString('utf8');
}

export async function readOptionText(args: {
  readonly parsed: ParsedActionArgs;
  readonly inlineKey: string;
  readonly fileKey: string;
  readonly cwd: string;
}): Promise<string | undefined> {
  const inline = args.parsed.strings.get(args.inlineKey);
  const fileRef = args.parsed.strings.get(args.fileKey);
  if (inline !== undefined && fileRef !== undefined) {
    throw new ProofMapError(
      'E_USAGE',
      `Cannot specify both --${args.inlineKey} and --${args.fileKey}.`,
    );
  }
  if (inline !== undefined) return inline;
  if (fileRef === undefined) return undefined;
  if (fileRef === '-') return readStdinText();
  const fullPath = path.resolve(args.cwd, fileRef);
  return fs.readFile(fullPath, 'utf8');
}

export function parseFactsOption(parsed: ParsedActionArgs, key = 'facts'): readonly FactRef[] {
  return (parsed.lists.get(key) ?? []).map(parseFactRef);
}

export function parseNodeIdsOption(parsed: ParsedActionArgs, key: string): readonly NodeId[] {
  return (parsed.lists.get(key) ?? []).map(parseNodeId);
}

export function makeAutoBuildHook(
  store: WorkspaceStore,
  noBuild: boolean,
): OnCommitHook | undefined {
  if (noBuild) return undefined;
  return async ({ graph, prop, filesByNode }) => {
    const viewerGraph = projectViewerGraph({ graph, prop, filesByNode });
    await writeOfflineViewerHtml({ graph: viewerGraph, rootDir: store.rootDir });
  };
}

export async function runInit(ctx: ActionContext): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, '. init');
  const targetDir = ctx.args.global.cwd !== undefined ? path.resolve(ctx.args.global.cwd) : ctx.cwd;
  const name = ctx.args.strings.get('name');
  const goalStmt = ctx.args.strings.get('goal');
  const goalId = ctx.args.strings.get('goal-id');

  const initRes = await initWorkspaceDir({
    rootDir: targetDir,
    ...(name !== undefined ? { name } : {}),
  });

  let rootGoalId = initRes.config.rootGoal;
  if (goalStmt !== undefined) {
    const store = new WorkspaceStore({ rootDir: initRes.rootDir });
    const { graph } = await store.loadGraph();
    if (graph.config.rootGoal === undefined || goalId !== undefined) {
      const created = await createNode({
        store,
        kind: 'goal',
        statement: goalStmt,
        ...(goalId !== undefined ? { preferredId: goalId } : {}),
      });
      if (graph.config.rootGoal === undefined) {
        const nextRootGoal = parseGoalId(created.nodeId);
        await store.transact({
          validate: (candidate) => validateGraphInvariants({ graph: candidate }),
          run: async (tx) => ({
            patches: [],
            configUpdate: { ...tx.graph.config, rootGoal: nextRootGoal },
            result: undefined,
          }),
        });
        rootGoalId = nextRootGoal;
      }
    }
  }

  const suffix = rootGoalId !== undefined ? ` (root goal: ${rootGoalId})` : '';
  const verb = initRes.created ? 'initialized' : 'verified existing';
  return {
    text: formatReceipt({
      okLine: `${verb} workspace '${initRes.config.name}' at ${initRes.rootDir}${suffix}`,
      nextHint: 'proof-map . brief',
    }),
    json: {
      rootDir: initRes.rootDir,
      config: { ...initRes.config, ...(rootGoalId !== undefined ? { rootGoal: rootGoalId } : {}) },
      created: initRes.created,
      ...(rootGoalId !== undefined ? { rootGoalId } : {}),
    },
  };
}

export async function runRootBrief(ctx: ActionContext): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, '. brief');
  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const focusRaw = ctx.args.strings.get('focus');
  const focusId = focusRaw !== undefined ? parseNodeId(focusRaw) : undefined;
  const brief = projectL0Brief({
    graph,
    prop,
    ...(focusId !== undefined ? { focusId } : {}),
  });
  return {
    text: formatL0Brief({ brief, graph, prop }),
    json: brief,
  };
}

export async function runRootList(ctx: ActionContext): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, '. list');
  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const prop = propagateGraph(graph);

  const kindFilter = ctx.args.strings.get('kind');
  if (kindFilter !== undefined && !NODE_KINDS.some((k) => k === kindFilter)) {
    throw new ProofMapError(
      'E_INVALID_INPUT',
      `Invalid kind '${kindFilter}': expected one of ${NODE_KINDS.join(', ')}.`,
    );
  }
  const statusRaw = ctx.args.strings.get('status');
  const statusFilter = statusRaw !== undefined ? parseStatusArg(statusRaw) : undefined;

  const items: {
    readonly id: NodeId;
    readonly kind: string;
    readonly directStatus: string;
    readonly effectiveStatus: string;
    readonly statement: string;
  }[] = [];

  for (const id of [...graph.nodes.keys()].sort(compareNodeId)) {
    const node = graph.nodes.get(id);
    const state = prop.states.get(id);
    if (!node || !state) continue;
    if (kindFilter !== undefined && node.kind !== kindFilter) continue;
    if (statusFilter !== undefined && state.effectiveStatus !== statusFilter) continue;
    items.push({
      id: node.id,
      kind: node.kind,
      directStatus: node.direct.status,
      effectiveStatus: state.effectiveStatus,
      statement: node.statement,
    });
  }

  const text =
    items.length === 0
      ? '(no matching nodes)'
      : items.map((n) => `${n.id} [${n.kind} | ${n.effectiveStatus}] ${n.statement}`).join('\n');
  return { text, json: { nodes: items } };
}

export async function runRootAdd(ctx: ActionContext): Promise<ActionOutput> {
  const kind = parseAddKindArg(requirePositional(ctx.args, 0, 'kind'));
  const statement = requirePositional(ctx.args, 1, 'statement');
  assertMaxPositionals(ctx.args, 2, '. add');
  const store = requireStore(ctx);

  const preferredId = ctx.args.strings.get('id');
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

  const specTarget = ctx.args.strings.get('specializes');
  const delta = ctx.args.strings.get('delta');
  const exact = ctx.args.booleans.has('exact');
  const specializes =
    specTarget !== undefined
      ? [
          {
            target: parseClaimId(specTarget),
            exact,
            delta: parseNonEmptyString(delta ?? '', 'delta'),
          },
        ]
      : undefined;

  const equivPeer = ctx.args.strings.get('equiv');
  const bridge = parseBridgeArg(ctx.args.strings.get('bridge'));
  const equiv = equivPeer !== undefined ? [{ peer: parseClaimId(equivPeer), bridge }] : undefined;

  const res = await createNode({
    store,
    kind,
    statement,
    ...(preferredId !== undefined ? { preferredId } : {}),
    ...(status !== undefined ? { status } : {}),
    ...(outcome !== undefined ? { outcome } : {}),
    ...(body !== undefined ? { body } : {}),
    facts,
    informedBy,
    ...(specializes !== undefined ? { specializes } : {}),
    ...(equiv !== undefined ? { equiv } : {}),
  });

  if (ctx.args.booleans.has('root')) {
    if (kind !== 'goal') {
      throw new ProofMapError('E_KIND_MISMATCH', "Flag '--root' can only be used when adding a 'goal'.");
    }
    const goalId = parseGoalId(res.nodeId);
    await store.transact({
      validate: (candidate) => validateGraphInvariants({ graph: candidate }),
      run: async (tx) => ({
        patches: [],
        configUpdate: { ...tx.graph.config, rootGoal: goalId },
        result: undefined,
      }),
    });
  }

  return {
    text: formatReceipt({
      okLine: `created ${res.nodeId} (${kind}) at ${res.graph.config.nodesDir}/${res.nodeId}`,
      receipts: res.receipts,
      nextHint: `proof-map ${res.nodeId} brief`,
    }),
    json: {
      nodeId: res.nodeId,
      kind,
      dir: res.dir,
      receipts: res.receipts,
    },
  };
}

export async function runPath(ctx: ActionContext): Promise<ActionOutput> {
  const first = requirePositional(ctx.args, 0, 'FROM..TO');
  let fromRaw: string;
  let toRaw: string;
  if (first.includes('..')) {
    assertMaxPositionals(ctx.args, 1, '. path');
    const parts = first.split('..');
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new ProofMapError('E_USAGE', `Invalid path range '${first}': expected '<FROM>..<TO>'.`);
    }
    fromRaw = parts[0];
    toRaw = parts[1];
  } else {
    fromRaw = first;
    toRaw = requirePositional(ctx.args, 1, 'TO');
    assertMaxPositionals(ctx.args, 2, '. path');
  }

  const maxRaw = ctx.args.strings.get('max');
  let maxPaths: number | undefined;
  if (maxRaw !== undefined) {
    const parsedMax = Number.parseInt(maxRaw, 10);
    if (!Number.isSafeInteger(parsedMax) || parsedMax < 1) {
      throw new ProofMapError('E_INVALID_INPUT', `Invalid --max value '${maxRaw}': expected a positive integer.`);
    }
    maxPaths = parsedMax;
  }

  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const from = parseNodeId(fromRaw);
  const to = parseNodeId(toRaw);
  const paths = findPathsBetween({
    graph,
    from,
    to,
    ...(maxPaths !== undefined ? { maxPaths } : {}),
  });

  return {
    text: formatPaths({ from, to, paths }),
    json: { from, to, paths },
  };
}

export async function runValidate(ctx: ActionContext): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, '. validate');
  const store = requireStore(ctx);
  const { graph, filesByNode } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const checkDiskEvidence = ctx.args.booleans.has('check-files');
  const errors = validateGraphInvariants({
    graph,
    propagation: prop,
    checkDiskEvidence,
    filesByNode,
  });

  return {
    text: formatValidationReport({ nodeCount: graph.nodes.size, errors }),
    json: { ok: errors.length === 0, nodeCount: graph.nodes.size, errors },
    exitCode: errors.length === 0 ? 0 : 1,
  };
}

export async function runReconcile(ctx: ActionContext): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, '. reconcile');
  const store = requireStore(ctx);
  const checkDiskEvidence = ctx.args.booleans.has('check-files');
  const onCommit = makeAutoBuildHook(store, ctx.args.global.noBuild);
  const res = await reconcileWorkspace({
    store,
    checkDiskEvidence,
    ...(onCommit !== undefined ? { onCommit } : {}),
  });

  const report = formatValidationReport({ nodeCount: res.nodeCount, errors: res.errors });
  const canonNote =
    res.canonicalizedEquivs.length > 0
      ? `\nCANONICALIZED EQUIV: ${res.canonicalizedEquivs.map((c) => `${c.movedFrom}->${c.ownerId}<->${c.peerId}`).join(', ')}`
      : '';
  return {
    text: `${report}${canonNote}`,
    json: {
      ok: res.errors.length === 0,
      nodeCount: res.nodeCount,
      canonicalizedEquivs: res.canonicalizedEquivs,
      errors: res.errors,
      rebuiltHtml: !ctx.args.global.noBuild,
    },
    exitCode: res.errors.length === 0 ? 0 : 1,
  };
}

export async function runApply(ctx: ActionContext): Promise<ActionOutput> {
  const fromFlag = ctx.args.strings.get('file');
  const fromPos = ctx.args.positionals[0];
  if (fromFlag !== undefined && fromPos !== undefined) {
    throw new ProofMapError('E_USAGE', 'Provide either a positional patch path or --file, not both.');
  }
  assertMaxPositionals(ctx.args, 1, '. apply');
  const source = fromFlag ?? fromPos;
  if (source === undefined) {
    throw new ProofMapError('E_USAGE', 'Missing patch file path (or "-" for stdin).', {
      hint: "Run 'proof-map . apply patch.yaml' or pipe YAML to 'proof-map . apply -'.",
    });
  }

  const store = requireStore(ctx);
  const patchYaml = source === '-' ? await readStdinText() : await fs.readFile(path.resolve(ctx.cwd, source), 'utf8');
  const onCommit = makeAutoBuildHook(store, ctx.args.global.noBuild);
  const res = await applyBatchPatch({
    store,
    patchYaml,
    ...(onCommit !== undefined ? { onCommit } : {}),
  });

  return {
    text: formatReceipt({
      okLine: `applied patch (created: ${res.createdIds.length}, updated: ${res.updatedIds.length})`,
      receipts: res.receipts,
    }),
    json: {
      createdIds: res.createdIds,
      updatedIds: res.updatedIds,
      canonicalizedEquivs: res.canonicalizedEquivs,
      receipts: res.receipts,
      rebuiltHtml: !ctx.args.global.noBuild,
    },
  };
}

export async function runBuild(ctx: ActionContext): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, '. build');
  const store = requireStore(ctx);
  const { graph, filesByNode } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const direction = parseDirectionArg(ctx.args.strings.get('direction'));
  const outRaw = ctx.args.strings.get('out');
  const outputPath = outRaw !== undefined ? path.resolve(ctx.cwd, outRaw) : undefined;

  const viewerGraph = projectViewerGraph({ graph, prop, filesByNode });
  const written = await writeOfflineViewerHtml({
    graph: viewerGraph,
    rootDir: store.rootDir,
    ...(outputPath !== undefined ? { outputPath } : {}),
    ...(direction !== undefined ? { direction } : {}),
  });

  return {
    text: formatReceipt({ okLine: `built viewer at ${written.outputPath} (${written.bytes} bytes)` }),
    json: {
      outputPath: written.outputPath,
      bytes: written.bytes,
      nodeCount: viewerGraph.nodes.length,
      edgeCount: viewerGraph.edges.length,
    },
  };
}

export async function runNodeBrief(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${nodeId} brief`);
  const store = requireStore(ctx);
  const { graph, filesByNode } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const brief = projectL1Brief({ id: nodeId, graph, prop, filesByNode });
  const steppingStones = isClaimNode(brief.node)
    ? findNearestProvedSpecializations({ claimId: brief.node.id, graph, prop })
    : [];
  const siblingDeadEnds = findSiblingDeadEnds({ id: nodeId, graph, prop });

  return {
    text: formatL1Brief({ brief, graph, prop, steppingStones, siblingDeadEnds }),
    json: { ...brief, steppingStones, siblingDeadEnds },
  };
}

export async function runNodeShow(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${nodeId} show`);
  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const node = graph.nodes.get(nodeId);
  if (!node) {
    throw new ProofMapError('E_NOT_FOUND', `Node '${nodeId}' not found in workspace.`);
  }
  const prop = propagateGraph(graph);
  const effectiveState = prop.states.get(nodeId);
  if (!effectiveState) {
    throw new ProofMapError('E_INTERNAL', `Missing propagation state for '${nodeId}'.`);
  }
  return {
    text: formatNodeShow({ node, effectiveState, nodesDir: graph.config.nodesDir }),
    json: { node, effectiveState, dir: `${graph.config.nodesDir}/${nodeId}` },
  };
}

export async function runNodeResolve(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  const status = parseStatusArg(requirePositional(ctx.args, 0, 'status'));
  assertMaxPositionals(ctx.args, 1, `${nodeId} resolve`);
  const store = requireStore(ctx);
  const outcome = ctx.args.strings.get('outcome');
  const evidence = (ctx.args.lists.get('evidence') ?? []).map(parseEvidenceSpec);
  const onCommit = makeAutoBuildHook(store, ctx.args.global.noBuild);

  const res = await resolveNode({
    store,
    id: nodeId,
    status,
    ...(outcome !== undefined ? { outcome } : {}),
    ...(evidence.length > 0 ? { evidence } : {}),
    ...(onCommit !== undefined ? { onCommit } : {}),
  });

  return {
    text: formatReceipt({
      okLine: `${nodeId}: ${res.beforeStatus} -> ${res.afterStatus}`,
      receipts: res.receipts,
    }),
    json: {
      nodeId: res.nodeId,
      beforeStatus: res.beforeStatus,
      afterStatus: res.afterStatus,
      receipts: res.receipts,
      rebuiltHtml: !ctx.args.global.noBuild,
    },
  };
}

export async function runNodeEdit(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${nodeId} edit`);
  const store = requireStore(ctx);
  const statement = ctx.args.strings.get('statement');
  const body = await readOptionText({
    parsed: ctx.args,
    inlineKey: 'body',
    fileKey: 'body-file',
    cwd: ctx.cwd,
  });
  const appendBody = await readOptionText({
    parsed: ctx.args,
    inlineKey: 'append',
    fileKey: 'append-file',
    cwd: ctx.cwd,
  });
  const addFacts = ctx.args.lists.get('add-fact') ?? [];
  const rmFacts = ctx.args.lists.get('rm-fact') ?? [];

  if (
    statement === undefined &&
    body === undefined &&
    appendBody === undefined &&
    addFacts.length === 0 &&
    rmFacts.length === 0
  ) {
    throw new ProofMapError(
      'E_USAGE',
      `No edits specified for '${nodeId}'.`,
      { hint: 'Pass --statement, --body/--body-file, --append/--append-file, --add-fact, or --rm-fact.' },
    );
  }

  let latestReceipts: readonly { readonly nodeId: NodeId; readonly summary: string }[] = [];
  if (statement !== undefined || body !== undefined || appendBody !== undefined) {
    const edited = await editNode({
      store,
      id: nodeId,
      ...(statement !== undefined ? { statement } : {}),
      ...(body !== undefined ? { body } : {}),
      ...(appendBody !== undefined ? { appendBody } : {}),
    });
    latestReceipts = edited.receipts;
  }

  for (const ref of addFacts) {
    await mutateEdge({ store, sourceId: nodeId, edgeKind: 'uses-fact', action: 'add', targetId: ref });
  }
  for (const ref of rmFacts) {
    await mutateEdge({ store, sourceId: nodeId, edgeKind: 'uses-fact', action: 'rm', targetId: ref });
  }

  return {
    text: formatReceipt({ okLine: `updated ${nodeId}`, receipts: latestReceipts }),
    json: { nodeId, receipts: latestReceipts },
  };
}

export async function runNodeRemove(ctx: ActionContext, nodeId: NodeId): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${nodeId} rm`);
  const store = requireStore(ctx);
  const res = await removeNode({ store, id: nodeId });
  return {
    text: formatReceipt({ okLine: `removed ${res.removedId}`, receipts: res.receipts }),
    json: { removedId: res.removedId, receipts: res.receipts },
  };
}

export async function runSectionShow(
  ctx: ActionContext,
  nodeId: NodeId,
  slug: string,
): Promise<ActionOutput> {
  assertMaxPositionals(ctx.args, 0, `${nodeId}#${slug} show`);
  const store = requireStore(ctx);
  const { graph } = await store.loadGraph();
  const node = graph.nodes.get(nodeId);
  if (!node) {
    throw new ProofMapError('E_NOT_FOUND', `Node '${nodeId}' not found in workspace.`);
  }
  const section = node.sections.find((s) => s.slug === slug);
  if (!section) {
    const available = node.sections.map((s) => `#${s.slug}`).join(', ');
    throw new ProofMapError(
      'E_NOT_FOUND',
      `Section '#${slug}' not found on node '${nodeId}'.`,
      {
        hint:
          available.length > 0
            ? `Available sections on ${nodeId}: ${available}.`
            : `Node '${nodeId}' has no markdown sections.`,
      },
    );
  }
  const text = `SECTION: ${nodeId}#${section.slug} (${section.heading})\n\n${section.body}`;
  return {
    text: text.trimEnd(),
    json: {
      nodeId,
      slug: section.slug,
      heading: section.heading,
      level: section.level,
      body: section.body,
    },
  };
}
