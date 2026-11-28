import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { buildProofGraph, isAttemptNode, isClaimNode, isFactNode } from '../src/domain/index-graph.js';
import {
  type AttemptNode,
  DEFAULT_NODES_DIR,
  type ExperimentNode,
  type FactNode,
  type GoalNode,
  type LemmaNode,
  ProofMapError,
  type ProofNode,
  canonicalEquivOwner,
  compareNodeId,
  parseAttemptId,
  parseExperimentId,
  parseFactId,
  parseGoalId,
  parseLemmaId,
  parseNonEmptyString,
  parseRelWorkspacePath,
  parseSectionSlug,
} from '../src/domain/types.js';
import { parseConfigYaml, parseNodeMarkdown, serializeNodeMarkdown } from '../src/storage/codec.js';
import {
  WorkspaceStore,
  discoverWorkspaceRoot,
  initWorkspaceDir,
  parseFactRef,
  parseMarkdownSections,
  scanNodeWorkspaceFiles,
} from '../src/storage/index.js';

async function makeTempDir(t: test.TestContext): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'proof-map-test-'));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('round-trips all 5 node kinds through codec and WorkspaceStore', async (t) => {
  const rootDir = await makeTempDir(t);
  await initWorkspaceDir({ rootDir, name: 'spectral-gap' });
  const store = new WorkspaceStore({ rootDir });

  const goalId = parseGoalId('G1');
  const lemmaId = parseLemmaId('L1');
  const lemma2Id = parseLemmaId('L2');
  const attemptId = parseAttemptId('A1');
  const expId = parseExperimentId('E1');
  const factId = parseFactId('F1');

  const factBody = [
    '## Upper Bounds {#bounds}',
    '',
    'For all $n \\ge 1$, $\\lambda_2(G_n) \\le c / n$.',
    '',
    '### Sharpness',
    '',
    'Tight up to constant factors.',
  ].join('\n');

  const goal: GoalNode = {
    kind: 'goal',
    id: goalId,
    statement: parseNonEmptyString('Prove spectral gap lower bound for all d-regular expanders.'),
    direct: { status: 'active' },
    body: '## Strategy {#strategy}\n\nReduce via Cheeger inequality.',
    sections: parseMarkdownSections('## Strategy {#strategy}\n\nReduce via Cheeger inequality.'),
    facts: [{ factId, section: parseSectionSlug('bounds') }],
    informedBy: [expId],
    evidence: [],
    specializes: [],
    ownedEquiv: [{ peer: lemma2Id, bridge: { kind: 'open' } }],
  };

  const lemma1: LemmaNode = {
    kind: 'lemma',
    id: lemmaId,
    statement: parseNonEmptyString('Conductance bound holds for bipartite graphs.'),
    direct: { status: 'conditional', outcome: parseNonEmptyString('Holds assuming F1#bounds.') },
    body: '',
    sections: [],
    facts: [{ factId }],
    informedBy: [],
    evidence: [],
    specializes: [
      {
        target: goalId,
        exact: true,
        delta: parseNonEmptyString('Restricts graph class to bipartite d-regular graphs.'),
      },
    ],
    ownedEquiv: [{ peer: lemma2Id, bridge: { kind: 'node', nodeId: attemptId } }],
  };

  const lemma2: LemmaNode = {
    kind: 'lemma',
    id: lemma2Id,
    statement: parseNonEmptyString('Equivalent Rayleigh quotient formulation.'),
    direct: { status: 'open' },
    body: 'Notes on Rayleigh quotient.',
    sections: [],
    facts: [],
    informedBy: [],
    evidence: [],
    specializes: [],
    ownedEquiv: [],
  };

  const attempt: AttemptNode = {
    kind: 'attempt',
    id: attemptId,
    statement: parseNonEmptyString('Prove G1 from L1 and L2 via spectral decomposition.'),
    direct: {
      status: 'proved',
      outcome: parseNonEmptyString('Completed algebraic derivation verified symbolically.'),
    },
    body: '## Derivation {#derivation}\n\nApply Courant-Fischer.',
    sections: parseMarkdownSections('## Derivation {#derivation}\n\nApply Courant-Fischer.'),
    facts: [{ factId, section: parseSectionSlug('bounds') }],
    informedBy: [expId],
    evidence: [
      {
        path: parseRelWorkspacePath('scripts/verify.py'),
        kind: 'script',
        summary: parseNonEmptyString('Symbolic check of Rayleigh inequality.'),
      },
    ],
    supersedes: [expId],
    target: goalId,
    needs: [lemmaId, lemma2Id],
  };

  const experiment: ExperimentNode = {
    kind: 'experiment',
    id: expId,
    statement: parseNonEmptyString('Sweep random 3-regular graphs up to n=2000.'),
    direct: {
      status: 'abandoned',
      outcome: parseNonEmptyString('Superseded by symbolic proof A1.'),
    },
    body: 'Ran 50 seeds.',
    sections: [],
    facts: [],
    informedBy: [],
    evidence: [
      {
        path: parseRelWorkspacePath('plots/gap.png'),
        kind: 'plot',
        summary: parseNonEmptyString('Empirical gap versus graph size.'),
      },
    ],
  };

  const fact: FactNode = {
    kind: 'fact',
    id: factId,
    statement: parseNonEmptyString('Alon-Boppana theorem for d-regular graphs.'),
    direct: {
      status: 'proved',
      outcome: parseNonEmptyString('Classical theorem (Nilli 1991).'),
    },
    body: factBody,
    sections: parseMarkdownSections(factBody),
    facts: [],
    informedBy: [],
    evidence: [],
  };

  const allNodes: readonly ProofNode[] = [goal, lemma1, lemma2, attempt, experiment, fact];

  for (const node of allNodes) {
    const serialized = serializeNodeMarkdown(node);
    const parsed = parseNodeMarkdown({ idFromDir: node.id, raw: serialized });
    assert.deepEqual(parsed, node, `codec round-trip mismatch for ${node.kind} ${node.id}`);
  }

  await store.transact({
    validate: () => [],
    run: async (ctx) => ({
      patches: allNodes.map((node) => ({ node })),
      configUpdate: { ...ctx.graph.config, rootGoal: goalId },
      result: allNodes.length,
    }),
  });

  const { graph } = await store.loadGraph();
  assert.equal(graph.config.rootGoal, goalId);
  assert.equal(graph.nodes.size, 6);
  for (const node of allNodes) {
    assert.deepEqual(graph.nodes.get(node.id), node, `store round-trip mismatch for ${node.id}`);
  }

  assert.deepEqual(graph.attemptsByClaim.get(goalId), [attemptId]);
  assert.deepEqual(graph.consumersByClaim.get(lemmaId), [attemptId]);
  assert.deepEqual(graph.consumersByClaim.get(lemma2Id), [attemptId]);
  assert.equal(graph.specializesIn.get(goalId)?.length, 1);
  assert.equal(graph.specializesIn.get(goalId)?.[0]?.child, lemmaId);
  assert.equal(graph.specializesIn.get(goalId)?.[0]?.exact, true);
  assert.deepEqual(graph.informsIn.get(expId), [attemptId, goalId]);
  assert.deepEqual(graph.factConsumers.get(factId), [attemptId, goalId, lemmaId]);

  const l2Equiv = graph.equivAdjacency.get(lemma2Id);
  assert.equal(l2Equiv?.length, 2);
  assert.equal(l2Equiv?.[0]?.peer, goalId);
  assert.equal(l2Equiv?.[0]?.owner, goalId);
  assert.equal(l2Equiv?.[1]?.peer, lemmaId);
  assert.equal(l2Equiv?.[1]?.owner, lemmaId);

  assert.equal(isClaimNode(goal), true);
  assert.equal(isAttemptNode(attempt), true);
  assert.equal(isFactNode(fact), true);
  assert.equal(isClaimNode(fact), false);
});

test('rejects terminal status without outcome and invalid evidence paths at boundary', () => {
  const missingOutcomeMd = [
    '---',
    'id: L1',
    'kind: lemma',
    'statement: Some claim',
    'status: proved',
    '---',
    '',
  ].join('\n');

  assert.throws(
    () => parseNodeMarkdown({ idFromDir: 'L1', raw: missingOutcomeMd }),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_MISSING_OUTCOME',
  );

  const traversalEvidenceMd = [
    '---',
    'id: E1',
    'kind: experiment',
    'statement: Bad path test',
    'status: open',
    'evidence:',
    '  - path: ../escape.py',
    '    kind: script',
    '    summary: Escapes node workspace',
    '---',
    '',
  ].join('\n');

  assert.throws(
    () => parseNodeMarkdown({ idFromDir: 'E1', raw: traversalEvidenceMd }),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_INVALID_PATH',
  );

  for (const badPath of ['../escape.py', 'a/../b.py', '/etc/passwd', 'C:\\Windows\\win.ini', '']) {
    assert.throws(
      () => parseRelWorkspacePath(badPath),
      (err: unknown) => err instanceof ProofMapError && err.code === 'E_INVALID_PATH',
      `expected path '${badPath}' to be rejected`,
    );
  }

  assert.equal(parseRelWorkspacePath('scripts\\check.py'), 'scripts/check.py');

  const mismatchedIdMd = [
    '---',
    'id: L2',
    'kind: lemma',
    'statement: Mismatched id',
    'status: open',
    '---',
    '',
  ].join('\n');

  assert.throws(
    () => parseNodeMarkdown({ idFromDir: 'L1', raw: mismatchedIdMd }),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_NODE_ID_MISMATCH',
  );

  const misplacedFieldMd = [
    '---',
    'id: F1',
    'kind: fact',
    'statement: Fact with attempt target',
    'status: open',
    'target: G1',
    '---',
    '',
  ].join('\n');

  assert.throws(
    () => parseNodeMarkdown({ idFromDir: 'F1', raw: misplacedFieldMd }),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_INVALID_NODE_FRONTMATTER',
  );
});

test('parses Markdown sections with explicit anchors, ignores fenced code blocks, and rejects duplicate explicit slugs', () => {
  const md = [
    '# Title ignored (H1)',
    '',
    '## Heading {#bounds}',
    '',
    'Upper bound paragraph.',
    '',
    '```python',
    '# fake comment',
    '## Not a heading {#fake}',
    'print("ok")',
    '```',
    '',
    '### Plain Fallback Heading',
    '',
    'Subsection content.',
    '',
    '## 非ASCII标题无锚点',
    '',
    'Skipped heading content.',
    '',
    '## 非ASCII标题带锚点 {#cjk-explicit}',
    '',
    'Explicit CJK section content.',
  ].join('\n');

  const sections = parseMarkdownSections(md);
  assert.deepEqual(
    sections.map((s) => ({ slug: s.slug, heading: s.heading, level: s.level })),
    [
      { slug: 'bounds', heading: 'Heading', level: 2 },
      { slug: 'plain-fallback-heading', heading: 'Plain Fallback Heading', level: 3 },
      { slug: 'cjk-explicit', heading: '非ASCII标题带锚点', level: 2 },
    ],
  );
  assert.equal(sections[0]?.body.includes('## Not a heading {#fake}'), true);
  assert.equal(sections[1]?.body, 'Subsection content.');
  assert.equal(sections[2]?.body, 'Explicit CJK section content.');

  const duplicateMd = [
    '## First {#sec}',
    '',
    'One.',
    '',
    '### Second {#sec}',
    '',
    'Two.',
  ].join('\n');

  assert.throws(
    () => parseMarkdownSections(duplicateMd),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_DUPLICATE_SECTION',
  );

  assert.deepEqual(parseFactRef('F1'), { factId: parseFactId('F1') });
  assert.deepEqual(parseFactRef('F1#bounds'), {
    factId: parseFactId('F1'),
    section: parseSectionSlug('bounds'),
  });
  assert.throws(
    () => parseFactRef('F1#'),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_INVALID_FACT_REF',
  );
});

test('compareNodeId is a deterministic strict total order and canonicalEquivOwner orders canonically', () => {
  const ids = ['L10', 'L2', 'G1', 'L1', 'L1A', 'L_10', 'L_2', 'LA', 'L'];
  const sorted = [...ids].sort(compareNodeId);
  assert.deepEqual(sorted, ['G1', 'L', 'L1', 'L2', 'L10', 'L1A', 'L_2', 'L_10', 'LA']);

  for (let i = 0; i < sorted.length; i += 1) {
    for (let j = i + 1; j < sorted.length; j += 1) {
      const a = sorted[i];
      const b = sorted[j];
      assert.ok(a !== undefined && b !== undefined);
      assert.equal(compareNodeId(a, b) < 0, true, `expected ${a} < ${b}`);
      assert.equal(compareNodeId(b, a) > 0, true, `expected ${b} > ${a}`);
    }
  }

  const l2 = parseLemmaId('L2');
  const l10 = parseLemmaId('L10');
  assert.deepEqual(canonicalEquivOwner(l10, l2), [l2, l10]);
  assert.deepEqual(canonicalEquivOwner(l2, l10), [l2, l10]);

  const g = buildProofGraph({
    rootDir: '/tmp/fake',
    config: { name: 'order', nodesDir: DEFAULT_NODES_DIR },
    nodes: [
      {
        kind: 'lemma',
        id: l10,
        statement: parseNonEmptyString('L10'),
        direct: { status: 'open' },
        body: '',
        sections: [],
        facts: [],
        informedBy: [],
        evidence: [],
        specializes: [],
        ownedEquiv: [],
      },
      {
        kind: 'lemma',
        id: l2,
        statement: parseNonEmptyString('L2'),
        direct: { status: 'open' },
        body: '',
        sections: [],
        facts: [],
        informedBy: [],
        evidence: [],
        specializes: [],
        ownedEquiv: [],
      },
    ],
  });
  assert.deepEqual([...g.nodes.keys()], [l2, l10]);
});

test('concurrent allocateNodeDir produces L1..L10 with zero collisions and rejects duplicate preferredId', async (t) => {
  const rootDir = await makeTempDir(t);
  await initWorkspaceDir({ rootDir, name: 'concurrency' });
  const store = new WorkspaceStore({ rootDir });

  const results = await Promise.all(
    Array.from({ length: 10 }, () => store.allocateNodeDir({ kind: 'lemma' })),
  );

  const ids = results.map((r) => r.id).sort(compareNodeId);
  assert.deepEqual(ids, ['L1', 'L2', 'L3', 'L4', 'L5', 'L6', 'L7', 'L8', 'L9', 'L10']);

  const diskDirs = (await fs.readdir(path.join(rootDir, '.proof-map', 'nodes'))).sort(compareNodeId);
  assert.deepEqual(diskDirs, ids);

  await assert.rejects(
    () => store.allocateNodeDir({ kind: 'lemma', preferredId: 'L1' }),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_ID_EXISTS',
  );
});

test('WorkspaceStore.transact rolls back newly allocated dirs and leaves existing node.md untouched on invariant error', async (t) => {
  const rootDir = await makeTempDir(t);
  await initWorkspaceDir({ rootDir, name: 'rollback-test' });
  const store = new WorkspaceStore({ rootDir });

  const { result: l1Id } = await store.transact({
    validate: () => [],
    run: async (ctx) => {
      const { id } = await ctx.allocateId({ kind: 'lemma' });
      const node: LemmaNode = {
        kind: 'lemma',
        id,
        statement: parseNonEmptyString('Initial lemma statement'),
        direct: { status: 'open' },
        body: 'Original body.',
        sections: [],
        facts: [],
        informedBy: [],
        evidence: [],
        specializes: [],
        ownedEquiv: [],
      };
      return { patches: [{ node }], result: id };
    },
  });

  const l1MdPath = path.join(rootDir, '.proof-map', 'nodes', l1Id, 'node.md');
  const beforeBytes = await fs.readFile(l1MdPath, 'utf8');
  let allocatedNewDir = '';

  await assert.rejects(
    () =>
      store.transact({
        validate: () => [
          {
            kind: 'self-edge',
            nodeId: l1Id,
            field: 'specializes',
            message: 'Simulated invariant violation',
          },
        ],
        run: async (ctx) => {
          const allocated = await ctx.allocateId({ kind: 'lemma' });
          allocatedNewDir = allocated.dir;

          const existing = ctx.graph.nodes.get(l1Id);
          assert.ok(existing && existing.kind === 'lemma');

          const mutatedExisting: LemmaNode = {
            ...existing,
            statement: parseNonEmptyString('Mutated statement that must not persist'),
          };
          const newLemma: LemmaNode = {
            kind: 'lemma',
            id: allocated.id,
            statement: parseNonEmptyString('New lemma that must be rolled back'),
            direct: { status: 'open' },
            body: '',
            sections: [],
            facts: [],
            informedBy: [],
            evidence: [],
            specializes: [],
            ownedEquiv: [],
          };
          return { patches: [{ node: mutatedExisting }, { node: newLemma }], result: allocated.id };
        },
      }),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_INVARIANT_VIOLATION',
  );

  assert.notEqual(allocatedNewDir, '');
  await assert.rejects(() => fs.stat(allocatedNewDir));

  const afterBytes = await fs.readFile(l1MdPath, 'utf8');
  assert.equal(afterBytes, beforeBytes, 'existing node.md must remain untouched after rollback');

  const staleLockDir = path.join(rootDir, '.proof-map', '.lock');
  await fs.mkdir(staleLockDir, { recursive: true });
  await fs.writeFile(
    path.join(staleLockDir, 'owner.json'),
    JSON.stringify({ pid: 999_999_999, createdAt: Date.now() }),
    'utf8',
  );

  await store.transact({
    validate: () => [],
    run: async (ctx) => {
      const { id } = await ctx.allocateId({ kind: 'fact' });
      const fact: FactNode = {
        kind: 'fact',
        id,
        statement: parseNonEmptyString('Recovered after stale lock'),
        direct: { status: 'open' },
        body: '',
        sections: [],
        facts: [],
        informedBy: [],
        evidence: [],
      };
      return { patches: [{ node: fact }], result: id };
    },
  });

  const { graph } = await store.loadGraph();
  assert.equal(graph.nodes.size, 2);
});

test('discovers workspace root upward from nested node subdirectory and via -C override', async (t) => {
  const rootDir = await makeTempDir(t);
  const firstInit = await initWorkspaceDir({ rootDir, name: 'discovery-demo' });
  assert.equal(firstInit.created, true);

  const secondInit = await initWorkspaceDir({ rootDir, name: 'ignored-new-name' });
  assert.equal(secondInit.created, false);
  assert.equal(secondInit.config.name, 'discovery-demo');

  const nestedDir = path.join(rootDir, '.proof-map', 'nodes', 'L2', 'scripts');
  await fs.mkdir(nestedDir, { recursive: true });

  const discoveredUpward = await discoverWorkspaceRoot({ startDir: nestedDir });
  assert.equal(discoveredUpward, rootDir);

  const discoveredOverride = await discoverWorkspaceRoot({
    cwdOverride: path.join(rootDir, '.proof-map', 'nodes', 'L2'),
    startDir: os.tmpdir(),
  });
  assert.equal(discoveredOverride, rootDir);

  const isolatedDir = await makeTempDir(t);
  await assert.rejects(
    () => discoverWorkspaceRoot({ startDir: isolatedDir }),
    (err: unknown) => err instanceof ProofMapError && err.code === 'E_WORKSPACE_NOT_FOUND',
  );
});

test('scanNodeWorkspaceFiles ignores __pycache__, separates curated vs untracked, and caps overflow', async (t) => {
  const nodeDir = await makeTempDir(t);

  await fs.writeFile(path.join(nodeDir, 'node.md'), '---\nid: L1\n---\n', 'utf8');
  await fs.mkdir(path.join(nodeDir, 'scripts'), { recursive: true });
  await fs.mkdir(path.join(nodeDir, '__pycache__'), { recursive: true });
  await fs.mkdir(path.join(nodeDir, '.venv', 'bin'), { recursive: true });
  await fs.mkdir(path.join(nodeDir, 'notes'), { recursive: true });

  await fs.writeFile(path.join(nodeDir, 'scripts', 'check.py'), 'x = 1\ny = 2\n', 'utf8');
  await fs.writeFile(path.join(nodeDir, '__pycache__', 'check.cpython-312.pyc'), Buffer.from([0, 1, 2]));
  await fs.writeFile(path.join(nodeDir, '.venv', 'bin', 'python'), 'fake', 'utf8');
  await fs.writeFile(path.join(nodeDir, '.DS_Store'), 'junk', 'utf8');

  await fs.writeFile(path.join(nodeDir, 'notes', 'a.txt'), 'line 1\nline 2\nline 3', 'utf8');
  await fs.writeFile(path.join(nodeDir, 'notes', 'b.bin'), Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x00, 0x01]));
  await fs.writeFile(path.join(nodeDir, 'notes', 'c.txt'), 'single line\n', 'utf8');

  const manifest = await scanNodeWorkspaceFiles({
    nodeDir,
    evidence: [
      {
        path: parseRelWorkspacePath('scripts/check.py'),
        kind: 'script',
        summary: parseNonEmptyString('Checks the inequality numerically.'),
      },
      {
        path: parseRelWorkspacePath('plots/missing.png'),
        kind: 'plot',
        summary: parseNonEmptyString('Not generated yet.'),
      },
    ],
    maxUntracked: 2,
  });

  assert.equal(manifest.curated.length, 2);
  assert.equal(manifest.curated[0]?.path, 'scripts/check.py');
  assert.equal(manifest.curated[0]?.exists, true);
  assert.equal(manifest.curated[0]?.lineCount, 2);
  assert.equal(manifest.curated[0]?.sizeBytes, 12);

  assert.equal(manifest.curated[1]?.path, 'plots/missing.png');
  assert.equal(manifest.curated[1]?.exists, false);
  assert.equal(manifest.curated[1]?.lineCount, undefined);

  assert.equal(manifest.untracked.length, 2);
  assert.equal(manifest.hiddenCount, 1);
  assert.deepEqual(
    manifest.untracked.map((f) => f.path),
    ['notes/a.txt', 'notes/b.bin'],
  );
  assert.equal(manifest.untracked[0]?.lineCount, 3);
  assert.equal(manifest.untracked[1]?.lineCount, undefined);
});

test('WorkspaceStore.transact serializes concurrent writes, supports deletes, and handles CRLF node.md', async (t) => {
  const rootDir = await makeTempDir(t);
  await initWorkspaceDir({ rootDir, name: 'lock-and-delete' });
  const store = new WorkspaceStore({ rootDir });

  const created = await Promise.all(
    Array.from({ length: 5 }, (_, idx) =>
      store.transact({
        validate: () => [],
        run: async (ctx) => {
          const { id } = await ctx.allocateId({ kind: 'experiment' });
          const node: ExperimentNode = {
            kind: 'experiment',
            id,
            statement: parseNonEmptyString(`Experiment #${idx}`),
            direct: { status: 'open' },
            body: `Run ${idx}`,
            sections: [],
            facts: [],
            informedBy: [],
            evidence: [],
          };
          return { patches: [{ node }], result: id };
        },
      }),
    ),
  );

  const createdIds = created.map((c) => c.result).sort(compareNodeId);
  assert.deepEqual(createdIds, ['E1', 'E2', 'E3', 'E4', 'E5']);

  const targetToDelete = createdIds[2];
  assert.ok(targetToDelete !== undefined);

  await store.transact({
    validate: () => [],
    run: async () => ({
      patches: [],
      deletes: [targetToDelete],
      result: undefined,
    }),
  });

  await assert.rejects(() => fs.stat(path.join(rootDir, '.proof-map', 'nodes', targetToDelete)));

  const crlfDir = path.join(rootDir, '.proof-map', 'nodes', 'G1');
  await fs.mkdir(crlfDir, { recursive: true });
  await fs.writeFile(
    path.join(crlfDir, 'node.md'),
    '---\r\nid: G1\r\nkind: goal\r\nstatement: CRLF goal\r\nstatus: open\r\n---\r\n\r\n## Notes {#notes}\r\n\r\nWindows line endings.\r\n',
    'utf8',
  );

  const { graph } = await store.loadGraph();
  assert.equal(graph.nodes.size, 5);
  assert.equal(graph.nodes.has(targetToDelete), false);
  const g1 = graph.nodes.get(parseGoalId('G1'));
  assert.ok(g1 && g1.kind === 'goal');
  assert.equal(g1.sections.length, 1);
  assert.equal(g1.sections[0]?.slug, 'notes');
  assert.equal(g1.sections[0]?.body, 'Windows line endings.');
});

test('uses .proof-map/nodes by default and preserves custom nodes_dir: nodes workspaces', async (t) => {
  assert.equal(parseConfigYaml('name: omitted-nodes-dir\n').nodesDir, '.proof-map/nodes');

  const defaultRoot = await makeTempDir(t);
  const initDefault = await initWorkspaceDir({ rootDir: defaultRoot, name: 'default-layout' });
  assert.equal(initDefault.config.nodesDir, '.proof-map/nodes');
  assert.equal((await fs.stat(path.join(defaultRoot, '.proof-map', 'nodes'))).isDirectory(), true);

  const rootDir = await makeTempDir(t);
  await fs.mkdir(path.join(rootDir, '.proof-map'), { recursive: true });
  await fs.writeFile(
    path.join(rootDir, '.proof-map', 'config.yaml'),
    'name: legacy-nodes\nnodes_dir: nodes\n',
    'utf8',
  );
  await fs.mkdir(path.join(rootDir, 'nodes', 'G1'), { recursive: true });
  await fs.writeFile(
    path.join(rootDir, 'nodes', 'G1', 'node.md'),
    '---\nid: G1\nkind: goal\nstatement: Legacy goal\nstatus: open\n---\n',
    'utf8',
  );

  const store = new WorkspaceStore({ rootDir });
  const initial = await store.loadGraph();
  assert.equal(initial.graph.config.nodesDir, 'nodes');
  assert.equal(initial.graph.nodes.has(parseGoalId('G1')), true);

  const allocated = await store.allocateNodeDir({ kind: 'lemma' });
  assert.equal(allocated.id, 'L1');
  assert.equal(allocated.dir, path.join(rootDir, 'nodes', 'L1'));

  const { result: l2Id } = await store.transact({
    validate: () => [],
    run: async (ctx) => {
      const { id } = await ctx.allocateId({ kind: 'lemma' });
      const node: LemmaNode = {
        kind: 'lemma',
        id,
        statement: parseNonEmptyString('Transacted lemma in custom nodes_dir'),
        direct: { status: 'open' },
        body: '',
        sections: [],
        facts: [],
        informedBy: [],
        evidence: [],
        specializes: [],
        ownedEquiv: [],
      };
      return { patches: [{ node }], result: id };
    },
  });

  assert.equal(l2Id, 'L2');
  assert.equal((await fs.stat(path.join(rootDir, 'nodes', 'L2', 'node.md'))).isFile(), true);
  await assert.rejects(() => fs.stat(path.join(rootDir, '.proof-map', 'nodes')));

  const reloaded = await store.loadGraph();
  assert.equal(reloaded.graph.nodes.size, 2);
  assert.equal(reloaded.graph.nodes.get(parseLemmaId('L2'))?.statement, 'Transacted lemma in custom nodes_dir');
});
