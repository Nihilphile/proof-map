import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { validateGraphInvariants } from '../src/domain/invariants.js';
import {
  findNearestProvedSpecializations,
  findPathsBetween,
  findSiblingDeadEnds,
  projectL0Brief,
  projectL1Brief,
  projectViewerGraph,
} from '../src/domain/projection.js';
import { propagateGraph } from '../src/domain/propagate.js';
import {
  type GraphInvariantError,
  ProofMapError,
  compareNodeId,
  parseClaimId,
  parseFactId,
  parseGoalId,
  parseLemmaId,
  parseNodeId,
  parseNonEmptyString,
  parseSectionSlug,
} from '../src/domain/types.js';
import {
  applyBatchPatch,
  createNode,
  editNode,
  mutateEdge,
  mutateEvidence,
  reconcileWorkspace,
  removeNode,
  resolveNode,
  setEquivBridge,
  tryAttempt,
} from '../src/engine/operations.js';
import { WorkspaceStore, initWorkspaceDir } from '../src/storage/index.js';

async function makeTempStore(t: test.TestContext, name = 'engine-test'): Promise<{
  readonly rootDir: string;
  readonly store: WorkspaceStore;
}> {
  const rootDir = await fs.mkdtemp(path.join(os.tmpdir(), 'proof-map-engine-'));
  t.after(async () => {
    await fs.rm(rootDir, { recursive: true, force: true });
  });
  await initWorkspaceDir({ rootDir, name });
  return { rootDir, store: new WorkspaceStore({ rootDir }) };
}

function getInvariantErrors(err: unknown): readonly GraphInvariantError[] {
  assert.ok(err instanceof ProofMapError, 'expected ProofMapError');
  assert.equal(err.code, 'E_INVARIANT_VIOLATION');
  assert.ok(Array.isArray(err.details), 'expected invariant error array in details');
  return err.details as readonly GraphInvariantError[];
}

test('1. compound tryAttempt creates attempt + new lemma alongside existing lemma, readiness transitions, and proved propagation receipts', async (t) => {
  const { store } = await makeTempStore(t, 'compound-attempt');

  let commitCalls = 0;
  let lastCommittedNodeCount = 0;
  const onCommit = async (args: { readonly graph: { readonly nodes: ReadonlyMap<unknown, unknown> } }): Promise<void> => {
    commitCalls += 1;
    lastCommittedNodeCount = args.graph.nodes.size;
  };

  const g1 = await createNode({
    store,
    kind: 'goal',
    preferredId: 'G1',
    statement: 'Main spectral gap lower bound holds.',
    onCommit,
  });
  const l1 = await createNode({
    store,
    kind: 'lemma',
    preferredId: 'L1',
    statement: 'Shared Cheeger conductance inequality.',
    onCommit,
  });

  const attemptRes = await tryAttempt({
    store,
    targetClaim: g1.nodeId,
    preferredId: 'A1',
    strategy: 'Combine Cheeger inequality L1 with degree concentration L2.',
    needs: [l1.nodeId],
    newLemmas: [{ preferredId: 'L2', statement: 'Degree concentration holds with high probability.' }],
    onCommit,
  });

  assert.equal(attemptRes.attemptId, 'A1');
  assert.deepEqual(attemptRes.createdLemmaIds, ['L2']);
  assert.equal(attemptRes.prop.states.get(attemptRes.attemptId)?.readiness, 'waiting');
  assert.deepEqual(attemptRes.prop.states.get(attemptRes.attemptId)?.blockingNeeds, ['L1', 'L2']);

  const afterL1 = await resolveNode({
    store,
    id: l1.nodeId,
    status: 'proved',
    outcome: 'Follows from standard Cheeger bound.',
    onCommit,
  });
  assert.equal(afterL1.beforeStatus, 'open');
  assert.equal(afterL1.afterStatus, 'proved');
  assert.equal(afterL1.prop.states.get(attemptRes.attemptId)?.readiness, 'waiting');
  assert.deepEqual(afterL1.prop.states.get(attemptRes.attemptId)?.blockingNeeds, ['L2']);

  const afterL2 = await resolveNode({
    store,
    id: 'L2',
    status: 'proved',
    outcome: 'Chernoff bound gives concentration.',
    onCommit,
  });
  assert.equal(afterL2.prop.states.get(attemptRes.attemptId)?.readiness, 'ready');
  assert.deepEqual(afterL2.prop.states.get(attemptRes.attemptId)?.blockingNeeds, []);
  assert.equal(
    afterL2.receipts.some((r) => r.nodeId === 'A1' && r.summary.includes('ready')),
    true,
    'expected readiness receipt for A1 once all needs are proved',
  );

  const afterA1 = await resolveNode({
    store,
    id: attemptRes.attemptId,
    status: 'proved',
    outcome: 'Combined L1 and L2 cleanly.',
    onCommit,
  });
  assert.equal(afterA1.prop.states.get(g1.nodeId)?.effectiveStatus, 'proved');
  assert.deepEqual(afterA1.prop.states.get(g1.nodeId)?.origin, {
    kind: 'attempt-proved',
    attemptId: attemptRes.attemptId,
  });
  assert.equal(
    afterA1.receipts.some((r) => r.nodeId === 'G1' && r.summary.includes('proved') && r.summary.includes('A1')),
    true,
    'expected proved propagation receipt for G1 via A1',
  );
  assert.equal(commitCalls, 6);
  assert.equal(lastCommittedNodeCount, 4);
});

test('2. shared lemma refutation cascades abandoned to all consuming attempts while leaving target claims open', async (t) => {
  const { store } = await makeTempStore(t, 'refutation-cascade');

  await createNode({ store, kind: 'goal', preferredId: 'G1', statement: 'Primary goal G1.' });
  await createNode({ store, kind: 'goal', preferredId: 'Q1', statement: 'Secondary goal Q1.' });
  await createNode({ store, kind: 'lemma', preferredId: 'L2', statement: 'Shared optimistic bound.' });

  await tryAttempt({
    store,
    targetClaim: 'G1',
    preferredId: 'A2',
    strategy: 'Prove G1 via L2.',
    needs: ['L2'],
  });
  await tryAttempt({
    store,
    targetClaim: 'Q1',
    preferredId: 'A3',
    strategy: 'Prove Q1 via L2.',
    needs: ['L2'],
  });

  await assert.rejects(
    () => resolveNode({ store, id: 'L2', status: 'refuted' }),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_MISSING_OUTCOME',
  );

  const res = await resolveNode({
    store,
    id: 'L2',
    status: 'refuted',
    outcome: 'Counterexample at n = 4 violates the bound.',
  });

  assert.equal(res.prop.states.get(parseNodeId('A2'))?.effectiveStatus, 'abandoned');
  assert.deepEqual(res.prop.states.get(parseNodeId('A2'))?.origin, {
    kind: 'needs-refuted',
    claimId: parseClaimId('L2'),
  });
  assert.equal(res.prop.states.get(parseNodeId('A2'))?.readiness, 'closed');

  assert.equal(res.prop.states.get(parseNodeId('A3'))?.effectiveStatus, 'abandoned');
  assert.deepEqual(res.prop.states.get(parseNodeId('A3'))?.origin, {
    kind: 'needs-refuted',
    claimId: parseClaimId('L2'),
  });
  assert.equal(res.prop.states.get(parseNodeId('A3'))?.readiness, 'closed');

  assert.equal(res.prop.states.get(parseNodeId('G1'))?.effectiveStatus, 'open');
  assert.equal(res.prop.states.get(parseNodeId('Q1'))?.effectiveStatus, 'open');

  assert.deepEqual(
    res.receipts.map((r) => r.nodeId),
    ['A2', 'A3'],
    'both consuming attempts must emit abandonment receipts',
  );
  assert.equal(res.receipts.every((r) => r.summary.includes('abandoned') && r.summary.includes('L2')), true);
});

test('3. unverified equiv propagates conditional; proving bridge and calling setEquivBridge upgrades to proved', async (t) => {
  const { store } = await makeTempStore(t, 'equiv-bridge');

  await createNode({ store, kind: 'goal', preferredId: 'G1', statement: 'Original formulation G1.' });
  await createNode({ store, kind: 'lemma', preferredId: 'Q1', statement: 'Dual formulation Q1.' });
  await createNode({ store, kind: 'lemma', preferredId: 'B1', statement: 'Equivalence bridge between G1 and Q1.' });

  await mutateEdge({
    store,
    sourceId: 'Q1',
    edgeKind: 'equiv',
    action: 'add',
    targetId: 'G1',
    bridge: { kind: 'open' },
  });

  const { graph: afterEdge } = await store.loadGraph();
  const g1Node = afterEdge.nodes.get(parseGoalId('G1'));
  const q1Node = afterEdge.nodes.get(parseLemmaId('Q1'));
  assert.ok(g1Node && g1Node.kind === 'goal');
  assert.ok(q1Node && q1Node.kind === 'lemma');
  assert.equal(g1Node.ownedEquiv.length, 1, 'canonical owner G1 must store the equiv edge');
  assert.equal(g1Node.ownedEquiv[0]?.peer, 'Q1');
  assert.equal(q1Node.ownedEquiv.length, 0, 'non-canonical peer Q1 must not duplicate the equiv edge');

  const provedQ1 = await resolveNode({
    store,
    id: 'Q1',
    status: 'proved',
    outcome: 'Direct proof in dual coordinates.',
  });
  assert.equal(provedQ1.prop.states.get(parseNodeId('G1'))?.effectiveStatus, 'conditional');
  assert.deepEqual(provedQ1.prop.states.get(parseNodeId('G1'))?.origin, {
    kind: 'equiv-unverified',
    peerId: parseClaimId('Q1'),
  });
  assert.equal(
    provedQ1.receipts.some((r) => r.nodeId === 'G1' && r.summary.includes('conditional')),
    true,
  );

  await resolveNode({
    store,
    id: 'B1',
    status: 'proved',
    outcome: 'Bijection verified between primal and dual spaces.',
  });

  const bridged = await setEquivBridge({
    store,
    claimA: 'Q1',
    claimB: 'G1',
    bridge: { kind: 'node', nodeId: parseNodeId('B1') },
  });

  assert.equal(bridged.ownerId, 'G1');
  assert.equal(bridged.peerId, 'Q1');
  assert.equal(bridged.prop.states.get(parseNodeId('G1'))?.effectiveStatus, 'proved');
  assert.deepEqual(bridged.prop.states.get(parseNodeId('G1'))?.origin, {
    kind: 'equiv-verified',
    peerId: parseClaimId('Q1'),
    bridgeNodeId: parseNodeId('B1'),
  });
  assert.equal(
    bridged.receipts.some((r) => r.nodeId === 'G1' && r.summary.includes('proved') && r.summary.includes('B1')),
    true,
  );
});

test('4. contracted equiv circular proof is rejected atomically with reduces-to-cycle and zero stray directories', async (t) => {
  const { rootDir, store } = await makeTempStore(t, 'equiv-cycle');

  await createNode({ store, kind: 'goal', preferredId: 'G1', statement: 'Claim G1.' });
  await createNode({ store, kind: 'lemma', preferredId: 'Q1', statement: 'Equivalent claim Q1.' });
  await mutateEdge({
    store,
    sourceId: 'G1',
    edgeKind: 'equiv',
    action: 'add',
    targetId: 'Q1',
    bridge: { kind: 'open' },
  });

  const dirsBefore = (await fs.readdir(path.join(rootDir, '.proof-map', 'nodes'))).sort(compareNodeId);
  assert.deepEqual(dirsBefore, ['G1', 'Q1']);

  let caught: unknown;
  try {
    await tryAttempt({
      store,
      targetClaim: 'Q1',
      preferredId: 'A1',
      strategy: 'Circular proof of Q1 assuming G1.',
      needs: ['G1'],
      newLemmas: [{ preferredId: 'L9', statement: 'Must be rolled back with A1.' }],
    });
  } catch (err) {
    caught = err;
  }

  const errors = getInvariantErrors(caught);
  assert.equal(
    errors.some((e) => e.kind === 'reduces-to-cycle'),
    true,
    'expected reduces-to-cycle invariant error across equiv class',
  );

  const dirsAfter = (await fs.readdir(path.join(rootDir, '.proof-map', 'nodes'))).sort(compareNodeId);
  assert.deepEqual(dirsAfter, ['G1', 'Q1'], 'failed tryAttempt must leave zero stray node directories');

  await createNode({ store, kind: 'lemma', preferredId: 'L1', statement: 'Intermediate lemma.' });
  await tryAttempt({
    store,
    targetClaim: 'Q1',
    preferredId: 'A2',
    strategy: 'Reduce Q1 to L1.',
    needs: ['L1'],
  });

  let multiHopCaught: unknown;
  try {
    await tryAttempt({
      store,
      targetClaim: 'L1',
      preferredId: 'A3',
      strategy: 'Reduce L1 back to G1 (closing contracted cycle).',
      needs: ['G1'],
    });
  } catch (err) {
    multiHopCaught = err;
  }
  const multiHopErrors = getInvariantErrors(multiHopCaught);
  assert.equal(
    multiHopErrors.some((e) => e.kind === 'reduces-to-cycle'),
    true,
    'expected multi-hop reduces-to-cycle across contracted equiv class',
  );
  const dirsAfterMulti = (await fs.readdir(path.join(rootDir, '.proof-map', 'nodes'))).sort(compareNodeId);
  assert.deepEqual(dirsAfterMulti, ['A2', 'G1', 'L1', 'Q1']);
});

test('5. exact specialization refutation propagates to parent and kills consuming attempts; approx specialization does not', async (t) => {
  const { store } = await makeTempStore(t, 'specializes-exact-vs-approx');

  await createNode({ store, kind: 'goal', preferredId: 'G1', statement: 'General bound for all graphs.' });
  await createNode({ store, kind: 'goal', preferredId: 'G2', statement: 'Parent theorem needing G1.' });
  await createNode({
    store,
    kind: 'lemma',
    preferredId: 'S1',
    statement: 'Approximation with heuristic smoothing.',
    specializes: [
      {
        target: parseClaimId('G1'),
        exact: false,
        delta: parseNonEmptyString('Drops higher-order error terms.'),
      },
    ],
  });
  await createNode({
    store,
    kind: 'lemma',
    preferredId: 'S2',
    statement: 'Exact special case for 3-regular graphs.',
    specializes: [
      {
        target: parseClaimId('G1'),
        exact: true,
        delta: parseNonEmptyString('Restricts general bound to d = 3.'),
      },
    ],
  });
  await tryAttempt({
    store,
    targetClaim: 'G2',
    preferredId: 'A1',
    strategy: 'Deduce G2 from G1.',
    needs: ['G1'],
  });

  const approxRes = await resolveNode({
    store,
    id: 'S1',
    status: 'refuted',
    outcome: 'Heuristic smoothing diverges for sparse graphs.',
  });
  assert.equal(approxRes.prop.states.get(parseNodeId('G1'))?.effectiveStatus, 'open');
  assert.equal(approxRes.prop.states.get(parseNodeId('A1'))?.effectiveStatus, 'open');
  assert.equal(approxRes.receipts.length, 0);

  const exactRes = await resolveNode({
    store,
    id: 'S2',
    status: 'refuted',
    outcome: 'Petersen graph is an explicit counterexample for d = 3.',
  });
  assert.equal(exactRes.prop.states.get(parseNodeId('G1'))?.effectiveStatus, 'refuted');
  assert.deepEqual(exactRes.prop.states.get(parseNodeId('G1'))?.origin, {
    kind: 'specializes-exact-refuted',
    childId: parseClaimId('S2'),
  });
  assert.equal(exactRes.prop.states.get(parseNodeId('A1'))?.effectiveStatus, 'abandoned');
  assert.deepEqual(exactRes.prop.states.get(parseNodeId('A1'))?.origin, {
    kind: 'needs-refuted',
    claimId: parseClaimId('G1'),
  });
  assert.deepEqual(
    exactRes.receipts.map((r) => r.nodeId),
    ['A1', 'G1'],
  );

  let cycleErr: unknown;
  try {
    await mutateEdge({
      store,
      sourceId: 'G1',
      edgeKind: 'specializes',
      action: 'add',
      targetId: 'S2',
      exact: false,
      delta: 'Would form a specializes cycle.',
    });
  } catch (err) {
    cycleErr = err;
  }
  assert.equal(
    getInvariantErrors(cycleErr).some((e) => e.kind === 'specializes-cycle'),
    true,
  );
});

test('6. epistemic conflict rejects proving a claim while exact specialization refutes it, and rejects proved attempt with refuted need', async (t) => {
  const { store } = await makeTempStore(t, 'epistemic-conflict');

  await createNode({
    store,
    kind: 'goal',
    preferredId: 'G1',
    statement: 'Claim directly proved.',
    status: 'proved',
    outcome: 'Direct proof established.',
  });
  await createNode({
    store,
    kind: 'lemma',
    preferredId: 'S1',
    statement: 'Exact special case of G1.',
    specializes: [
      {
        target: parseClaimId('G1'),
        exact: true,
        delta: parseNonEmptyString('Restricts domain to even n.'),
      },
    ],
  });

  let conflictErr: unknown;
  try {
    await resolveNode({
      store,
      id: 'S1',
      status: 'refuted',
      outcome: 'Counterexample at n = 2.',
    });
  } catch (err) {
    conflictErr = err;
  }

  const errors = getInvariantErrors(conflictErr);
  assert.equal(
    errors.some((e) => e.kind === 'epistemic-conflict' && e.conflict.nodeId === 'G1'),
    true,
    'expected epistemic-conflict on G1',
  );

  const { graph: afterReject } = await store.loadGraph();
  assert.equal(
    afterReject.nodes.get(parseNodeId('S1'))?.direct.status,
    'open',
    'rejected transaction must leave S1 untouched on disk',
  );

  await createNode({ store, kind: 'goal', preferredId: 'G2', statement: 'Second goal.' });
  await createNode({ store, kind: 'lemma', preferredId: 'L1', statement: 'Prerequisite lemma.' });
  await tryAttempt({
    store,
    targetClaim: 'G2',
    preferredId: 'A1',
    strategy: 'Prove G2 from L1.',
    needs: ['L1'],
  });
  await resolveNode({
    store,
    id: 'A1',
    status: 'proved',
    outcome: 'Proof completed using L1.',
  });

  let attemptConflictErr: unknown;
  try {
    await resolveNode({
      store,
      id: 'L1',
      status: 'refuted',
      outcome: 'L1 turned out false.',
    });
  } catch (err) {
    attemptConflictErr = err;
  }
  assert.equal(
    getInvariantErrors(attemptConflictErr).some(
      (e) => e.kind === 'epistemic-conflict' && e.conflict.nodeId === 'A1',
    ),
    true,
    'expected epistemic-conflict on proved attempt A1 when its need is refuted',
  );
});

test('7. idempotent applyBatchPatch, L0/L1 projections, bottleneck sorting, nearest specializations, sibling dead ends, paths, and viewer graph', async (t) => {
  const { store } = await makeTempStore(t, 'projections-and-batch');

  const patchYaml = [
    'root_goal: G1',
    'nodes:',
    '  - id: F1',
    '    kind: fact',
    '    statement: Classical spectral facts.',
    '    status: proved',
    '    outcome: Textbook reference.',
    '    body: |',
    '      ## Upper Bounds {#bounds}',
    '',
    '      Second eigenvalue satisfies lambda_2 <= 2 sqrt(d - 1).',
    '  - id: E1',
    '    kind: experiment',
    '    statement: Numerical sweep of small expanders.',
    '    status: proved',
    '    outcome: Matches asymptotic prediction.',
    '  - id: G1',
    '    kind: goal',
    '    statement: Main expander bound.',
    '    facts:',
    '      - F1#bounds',
    '    informed_by:',
    '      - E1',
    '  - id: Q1',
    '    kind: goal',
    '    statement: Equivalent dual expander bound.',
    '    equiv:',
    '      - peer: G1',
    '        bridge: open',
    '  - id: L1',
    '    kind: lemma',
    '    statement: Single-consumer lemma.',
    '  - id: L2',
    '    kind: lemma',
    '    statement: Shared bottleneck lemma.',
    '  - id: L3',
    '    kind: lemma',
    '    statement: Already proved helper lemma.',
    '    status: proved',
    '    outcome: Elementary induction.',
    '  - id: S1',
    '    kind: lemma',
    '    statement: Intermediate specialization of G1.',
    '    specializes:',
    '      - target: G1',
    '        exact: true',
    '        delta: Restrict to bipartite graphs.',
    '  - id: S2',
    '    kind: lemma',
    '    statement: Proved 2-hop specialization.',
    '    status: proved',
    '    outcome: Explicit construction for d = 3.',
    '    specializes:',
    '      - target: S1',
    '        exact: true',
    '        delta: Fix degree d = 3.',
    '  - id: S3',
    '    kind: lemma',
    '    statement: Proved 1-hop approximate specialization.',
    '    status: proved',
    '    outcome: Asymptotic estimate.',
    '    specializes:',
    '      - target: G1',
    '        exact: false',
    '        delta: Large-n limit only.',
    '  - id: A1',
    '    kind: attempt',
    '    statement: Prove G1 from L1.',
    '    target: G1',
    '    needs: [L1]',
    '  - id: A2',
    '    kind: attempt',
    '    statement: Prove G1 from L2.',
    '    target: G1',
    '    needs: [L2]',
    '  - id: A3',
    '    kind: attempt',
    '    statement: Prove Q1 from L2.',
    '    target: Q1',
    '    needs: [L2]',
    '  - id: A4',
    '    kind: attempt',
    '    statement: Ready attempt using proved L3.',
    '    target: L1',
    '    needs: [L3]',
    '  - id: A5',
    '    kind: attempt',
    '    statement: Failed spectral trace attempt on G1.',
    '    status: refuted',
    '    outcome: Trace inequality loses a factor of 2.',
    '    target: G1',
    '    needs: []',
  ].join('\n');

  const firstRun = await applyBatchPatch({ store, patchYaml });
  assert.equal(firstRun.createdIds.length, 15);
  assert.equal(firstRun.updatedIds.length, 0);
  assert.equal(firstRun.canonicalizedEquivs.length, 1);
  assert.equal(firstRun.canonicalizedEquivs[0]?.ownerId, 'G1');
  assert.equal(firstRun.canonicalizedEquivs[0]?.movedFrom, 'Q1');
  assert.equal(firstRun.graph.config.rootGoal, 'G1');

  const secondRun = await applyBatchPatch({ store, patchYaml });
  assert.deepEqual(secondRun.createdIds, [], 'second applyBatchPatch must create zero nodes');
  assert.deepEqual(secondRun.updatedIds, [], 'second applyBatchPatch must update zero nodes');
  assert.deepEqual(secondRun.receipts, [], 'second applyBatchPatch must emit zero receipts');
  assert.deepEqual(secondRun.graph.nodes, firstRun.graph.nodes);

  const { graph, filesByNode } = await store.loadGraph();
  const prop = propagateGraph(graph);

  const l0 = projectL0Brief({ graph, prop });
  assert.equal(l0.rootGoal, 'G1');
  assert.equal(l0.totalNodes, 15);
  assert.deepEqual(
    l0.readyAttempts.map((a) => a.id),
    ['A4'],
  );
  const l2Rank = l0.activeFrontier.findIndex((n) => n.id === 'L2');
  const l1Rank = l0.activeFrontier.findIndex((n) => n.id === 'L1');
  assert.ok(l2Rank >= 0 && l1Rank >= 0, 'both L2 and L1 must be in activeFrontier');
  assert.equal(
    l2Rank < l1Rank,
    true,
    `bottleneck L2 (2 live attempts) must rank before L1 (1 live attempt); got L2@${l2Rank}, L1@${l1Rank}`,
  );

  const l0FocusedL1 = projectL0Brief({ graph, prop, focusId: parseNodeId('L1') });
  assert.deepEqual(
    l0FocusedL1.nodes.map((n) => n.id),
    ['A4', 'L1', 'L3'],
    'focusId on L1 must scope to L1 proof cone without pulling in G1 or Q1',
  );

  const l1BriefG1 = projectL1Brief({ id: parseNodeId('G1'), graph, prop, filesByNode });
  assert.equal(l1BriefG1.factRefs.length, 1);
  assert.equal(l1BriefG1.factRefs[0]?.factId, 'F1');
  assert.equal(l1BriefG1.factRefs[0]?.section, 'bounds');
  assert.equal(
    l1BriefG1.factRefs[0]?.excerpt?.includes('lambda_2 <= 2 sqrt(d - 1)'),
    true,
  );
  assert.deepEqual(
    l1BriefG1.informedBy.map((n) => n.id),
    ['E1'],
  );
  assert.deepEqual(
    l1BriefG1.equivPeers.map((e) => e.peer),
    ['Q1'],
  );

  const nearestSpecs = findNearestProvedSpecializations({
    claimId: parseClaimId('G1'),
    graph,
    prop,
  });
  assert.deepEqual(
    nearestSpecs.map((m) => ({ claimId: m.claimId, hops: m.hops, exact: m.exact })),
    [
      { claimId: 'S3', hops: 1, exact: false },
      { claimId: 'S2', hops: 2, exact: true },
    ],
  );
  assert.equal(nearestSpecs[1]?.deltaPath.length, 2);

  const deadEndsForA1 = findSiblingDeadEnds({ id: parseNodeId('A1'), graph, prop });
  assert.deepEqual(
    deadEndsForA1.map((d) => ({ attemptId: d.attemptId, targetId: d.targetId, status: d.status })),
    [{ attemptId: 'A5', targetId: 'G1', status: 'refuted' }],
  );

  const deadEndsForL1 = findSiblingDeadEnds({ id: parseNodeId('L1'), graph, prop });
  assert.equal(
    deadEndsForL1.some((d) => d.attemptId === 'A5' && d.targetId === 'G1'),
    true,
  );

  const pathsG1ToQ1 = findPathsBetween({
    graph,
    from: parseNodeId('G1'),
    to: parseNodeId('Q1'),
    maxPaths: 5,
  });
  assert.ok(pathsG1ToQ1.length >= 2, 'expected direct equiv path and shared-lemma path between G1 and Q1');
  assert.deepEqual(pathsG1ToQ1[0], [
    { nodeId: 'G1' },
    { nodeId: 'Q1', via: 'equiv' },
  ]);
  assert.equal(
    pathsG1ToQ1.some((p) => p.some((step) => step.nodeId === 'L2')),
    true,
    'expected path through shared bottleneck lemma L2',
  );

  const viewer = projectViewerGraph({
    graph,
    prop,
    filesByNode,
    generatedAt: '2026-01-01T00:00:00.000Z',
  });
  assert.equal(viewer.nodes.length, 15);
  assert.equal(viewer.generatedAt, '2026-01-01T00:00:00.000Z');
  const equivEdge = viewer.edges.find((e) => e.kind === 'equiv');
  assert.ok(equivEdge);
  assert.equal(equivEdge.source, 'G1');
  assert.equal(equivEdge.target, 'Q1');
  assert.equal(equivEdge.verified, false);
});

test('8. editNode, removeNode reference guard, mutateEdge, mutateEvidence, disk evidence check, and reconcileWorkspace', async (t) => {
  const { rootDir, store } = await makeTempStore(t, 'crud-and-reconcile');

  await createNode({
    store,
    kind: 'fact',
    preferredId: 'F1',
    statement: 'Reference fact.',
    body: '## Key Lemma {#key}\n\nImportant constant C = 2.',
  });
  await createNode({
    store,
    kind: 'goal',
    preferredId: 'G1',
    statement: 'Initial goal statement.',
    facts: [{ factId: parseFactId('F1'), section: parseSectionSlug('key') }],
  });
  await createNode({
    store,
    kind: 'lemma',
    preferredId: 'Q1',
    statement: 'Second claim.',
  });

  let missingSectionErr: unknown;
  try {
    await editNode({
      store,
      id: 'F1',
      body: '## Renamed Section {#renamed}\n\nOld anchor removed.',
    });
  } catch (err) {
    missingSectionErr = err;
  }
  assert.equal(
    getInvariantErrors(missingSectionErr).some(
      (e) => e.kind === 'missing-section' && e.factId === 'F1' && e.section === 'key',
    ),
    true,
  );

  const edited = await editNode({
    store,
    id: 'G1',
    statement: 'Updated goal statement.',
    appendBody: 'Appended derivation note.',
  });
  assert.equal(edited.node.statement, 'Updated goal statement.');
  assert.equal(edited.node.body, 'Appended derivation note.');

  await assert.rejects(
    () => removeNode({ store, id: 'F1' }),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_NODE_REFERENCED',
  );

  await mutateEdge({
    store,
    sourceId: 'G1',
    edgeKind: 'uses-fact',
    action: 'rm',
    targetId: 'F1#key',
  });
  await removeNode({ store, id: 'F1' });
  await assert.rejects(() => fs.stat(path.join(rootDir, '.proof-map', 'nodes', 'F1')));

  const addedEv = await mutateEvidence({
    store,
    id: 'G1',
    action: 'add',
    path: 'scripts/check.py',
    kind: 'script',
    summary: 'Verifies edge cases.',
  });
  assert.equal(addedEv.changed, true);
  assert.equal(addedEv.evidence.length, 1);

  const { graph: gWithEv, filesByNode: filesWithMissing } = await store.loadGraph();
  const diskErrors = validateGraphInvariants({
    graph: gWithEv,
    checkDiskEvidence: true,
    filesByNode: filesWithMissing,
  });
  assert.equal(
    diskErrors.some((e) => e.kind === 'missing-evidence-file' && e.path === 'scripts/check.py'),
    true,
  );

  await fs.mkdir(path.join(rootDir, '.proof-map', 'nodes', 'G1', 'scripts'), { recursive: true });
  await fs.writeFile(path.join(rootDir, '.proof-map', 'nodes', 'G1', 'scripts', 'check.py'), 'print("ok")\n', 'utf8');

  const removedEv = await mutateEvidence({
    store,
    id: 'G1',
    action: 'rm',
    path: 'scripts/check.py',
  });
  assert.equal(removedEv.changed, true);
  assert.equal(removedEv.evidence.length, 0);

  const q1MdPath = path.join(rootDir, '.proof-map', 'nodes', 'Q1', 'node.md');
  await fs.writeFile(
    q1MdPath,
    [
      '---',
      'id: Q1',
      'kind: lemma',
      'statement: Second claim.',
      'status: open',
      'equiv:',
      '  - peer: G1',
      '    bridge: open',
      '---',
      '',
    ].join('\n'),
    'utf8',
  );

  const { graph: dirtyGraph } = await store.loadGraph();
  const dirtyErrors = validateGraphInvariants({ graph: dirtyGraph });
  assert.equal(
    dirtyErrors.some((e) => e.kind === 'split-equiv-owner' && e.nodeId === 'Q1' && e.expectedOwner === 'G1'),
    true,
  );

  const reconciled = await reconcileWorkspace({ store });
  assert.equal(reconciled.nodeCount, 2);
  assert.equal(reconciled.errors.length, 0);
  assert.deepEqual(reconciled.canonicalizedEquivs, [
    { ownerId: 'G1', peerId: 'Q1', movedFrom: 'Q1' },
  ]);

  const reconciledAgain = await reconcileWorkspace({ store });
  assert.equal(reconciledAgain.canonicalizedEquivs.length, 0);
  assert.equal(reconciledAgain.errors.length, 0);

  const g1AfterReconcile = reconciledAgain.graph.nodes.get(parseGoalId('G1'));
  assert.ok(g1AfterReconcile && g1AfterReconcile.kind === 'goal');
  assert.equal(g1AfterReconcile.ownedEquiv.length, 1);
  assert.equal(g1AfterReconcile.ownedEquiv[0]?.peer, 'Q1');
});

test('9. projectViewerGraph populates goalScopes per goal with shared facts/lemmas and excludes other-goal nodes', async (t) => {
  const { store } = await makeTempStore(t, 'multi-goal-scopes');

  const patchYaml = [
    'root_goal: G1',
    'nodes:',
    '  - id: F1',
    '    kind: fact',
    '    statement: Shared foundational inequality.',
    '    status: proved',
    '    outcome: Textbook bound.',
    '  - id: L1',
    '    kind: lemma',
    '    statement: Shared intermediate lemma.',
    '    facts: [F1]',
    '  - id: G1',
    '    kind: goal',
    '    statement: First main theorem.',
    '  - id: L2',
    '    kind: lemma',
    '    statement: Lemma used only by G1.',
    '  - id: E1',
    '    kind: experiment',
    '    statement: Numerical check for G1 attempt.',
    '    status: proved',
    '    outcome: Verified numerically.',
    '  - id: A1',
    '    kind: attempt',
    '    statement: Prove G1 from shared L1 and G1-only L2.',
    '    target: G1',
    '    needs: [L1, L2]',
    '    informed_by: [E1]',
    '  - id: G2',
    '    kind: goal',
    '    statement: Second independent theorem.',
    '  - id: L3',
    '    kind: lemma',
    '    statement: Lemma used only by G2.',
    '  - id: A2',
    '    kind: attempt',
    '    statement: Prove G2 from shared L1 and G2-only L3.',
    '    target: G2',
    '    needs: [L1, L3]',
    '  - id: L9',
    '    kind: lemma',
    '    statement: Unrelated detached lemma.',
  ].join('\n');

  await applyBatchPatch({ store, patchYaml });
  const { graph, filesByNode } = await store.loadGraph();
  const prop = propagateGraph(graph);
  const viewer = projectViewerGraph({
    graph,
    prop,
    filesByNode,
    generatedAt: '2026-11-28T00:00:00.000Z',
  });

  assert.ok(viewer.goalScopes !== undefined, 'expected goalScopes when goals exist');
  assert.deepEqual(Object.keys(viewer.goalScopes), ['G1', 'G2']);
  assert.deepEqual(
    viewer.goalScopes['G1'],
    ['A1', 'E1', 'F1', 'G1', 'L1', 'L2'],
    'G1 scope must include G1 proof cone + shared fact/lemma and exclude G2-only and detached nodes',
  );
  assert.deepEqual(
    viewer.goalScopes['G2'],
    ['A2', 'F1', 'G2', 'L1', 'L3'],
    'G2 scope must include G2 proof cone + shared fact/lemma and exclude G1-only and detached nodes',
  );

  const { store: noGoalStore } = await makeTempStore(t, 'no-goal-scopes');
  await createNode({
    store: noGoalStore,
    kind: 'lemma',
    preferredId: 'L1',
    statement: 'Standalone lemma without any goals.',
  });
  const { graph: noGoalGraph, filesByNode: noGoalFiles } = await noGoalStore.loadGraph();
  const noGoalViewer = projectViewerGraph({
    graph: noGoalGraph,
    prop: propagateGraph(noGoalGraph),
    filesByNode: noGoalFiles,
  });
  assert.equal(noGoalViewer.goalScopes, undefined);
});
