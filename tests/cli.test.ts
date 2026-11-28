import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);
const CLI_BIN = path.resolve(import.meta.dirname, '..', 'src', 'cli', 'main.js');

interface CliRunResult {
  readonly code: number;
  readonly stdout: string;
  readonly stderr: string;
}

async function runCliSubprocess(
  args: readonly string[],
  options: { readonly cwd: string },
): Promise<CliRunResult> {
  try {
    const { stdout, stderr } = await execFileAsync(process.execPath, [CLI_BIN, ...args], {
      cwd: options.cwd,
      maxBuffer: 10 * 1024 * 1024,
    });
    return { code: 0, stdout, stderr };
  } catch (err) {
    const e = err as {
      readonly code?: number | string;
      readonly stdout?: string;
      readonly stderr?: string;
    };
    return {
      code: typeof e.code === 'number' ? e.code : 1,
      stdout: e.stdout ?? '',
      stderr: e.stderr ?? '',
    };
  }
}

async function makeTempDir(t: test.TestContext, prefix: string): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), prefix));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

test('1. nonlinear stability E2E workflow: init, fact sections, attempts, specializes, equiv, L0/L1 briefs, propagation cascade, slash stripping, and upward discovery', async (t) => {
  const rootDir = await makeTempDir(t, 'proof-map-cli-stability-');

  const initRes = await runCliSubprocess(
    ['.','init', '--name', 'stability', '--goal', 'Global asymptotic stability of nonlinear oscillator for $0 < \\varepsilon < 1/4$.'],
    { cwd: rootDir },
  );
  assert.equal(initRes.code, 0, initRes.stderr);
  assert.match(initRes.stdout, /OK initialized workspace 'stability'/);
  assert.match(initRes.stdout, /root goal: G1/);

  const factBody = [
    '## Bounds {#bounds}',
    'Parameter range $0 < \\varepsilon < 1/4$ and initial ball $|x_0| \\le 1$.',
    '',
    '## Energy {#energy}',
    'Unperturbed energy $E(x) = \\frac{1}{2}|x|^2$.',
  ].join('\n');
  const factRes = await runCliSubprocess(
    ['.', 'add', 'fact', 'Standing oscillator assumptions.', '--body', factBody],
    { cwd: rootDir },
  );
  assert.equal(factRes.code, 0, factRes.stderr);
  assert.match(factRes.stdout, /created F1 \(fact\)/);

  const sectionRes = await runCliSubprocess(['F1#bounds', 'show'], { cwd: rootDir });
  assert.equal(sectionRes.code, 0, sectionRes.stderr);
  assert.match(sectionRes.stdout, /SECTION: F1#bounds/);
  assert.match(sectionRes.stdout, /0 < \\varepsilon < 1\/4/);
  assert.doesNotMatch(sectionRes.stdout, /Unperturbed energy/);

  const l1Res = await runCliSubprocess(
    ['.', 'add', 'lemma', 'Linear damping gives exponential decay for $E_0$.', '--status', 'proved', '--outcome', 'Standard spectral gap bound.'],
    { cwd: rootDir },
  );
  assert.equal(l1Res.code, 0, l1Res.stderr);

  const l2Res = await runCliSubprocess(
    ['.', 'add', 'lemma', 'Uniform quadratic Lyapunov coercivity holds on $|x| \\le 1$.', '--facts', 'F1#bounds'],
    { cwd: rootDir },
  );
  assert.equal(l2Res.code, 0, l2Res.stderr);

  const a1Res = await runCliSubprocess(
    ['G1/attempts', 'add', 'Direct Gronwall comparison on raw trajectories', '--needs', 'L1'],
    { cwd: rootDir },
  );
  assert.equal(a1Res.code, 0, a1Res.stderr);

  const a1Dead = await runCliSubprocess(
    ['A1', 'resolve', 'abandoned', '--outcome', 'Exponential Gronwall factor blows up as t -> infinity.', '--no-build'],
    { cwd: rootDir },
  );
  assert.equal(a1Dead.code, 0, a1Dead.stderr);

  const a2Res = await runCliSubprocess(
    [
      'G1/attempts',
      'add',
      'Energy-Lyapunov contraction route',
      '--needs',
      'L1,L2',
      '--new',
      'L3:Nonlinear remainder decays as $O(t^{-2})$.',
    ],
    { cwd: rootDir },
  );
  assert.equal(a2Res.code, 0, a2Res.stderr);
  assert.match(a2Res.stdout, /created attempt A2 -> G1 \(new lemmas: L3\)/);

  const l2StepRes = await runCliSubprocess(
    [
      'L2/specializes',
      'add',
      '--new',
      'L4:Quadratic Lyapunov coercivity in the small-amplitude limit.',
      '--exact',
      '--delta',
      'Drop cubic cross-term for $|x| \\ll 1$',
      '--status',
      'proved',
      '--outcome',
      'Hessian is strictly positive definite near the origin.',
    ],
    { cwd: rootDir },
  );
  assert.equal(l2StepRes.code, 0, l2StepRes.stderr);

  const g1SpecRes = await runCliSubprocess(
    [
      'G1/specializes',
      'add',
      '--new',
      'L5:Linearized 2D oscillator stability.',
      '--exact',
      '--delta',
      'Drop quadratic nonlinearity',
    ],
    { cwd: rootDir },
  );
  assert.equal(g1SpecRes.code, 0, g1SpecRes.stderr);

  const g1EquivRes = await runCliSubprocess(
    ['G1/equiv', 'add', '--new', 'Q1:Dual spectral-gap stability formulation.', '--bridge', 'open'],
    { cwd: rootDir },
  );
  assert.equal(g1EquivRes.code, 0, g1EquivRes.stderr);
  assert.match(g1EquivRes.stdout, /created Q1 equiv G1 \(bridge: open\)/);

  const a3Res = await runCliSubprocess(
    ['Q1/attempts', 'add', 'Dual spectral-gap coercivity route', '--needs', 'L2'],
    { cwd: rootDir },
  );
  assert.equal(a3Res.code, 0, a3Res.stderr);

  const l2Dir = path.join(rootDir, '.proof-map', 'nodes', 'L2');
  await fs.writeFile(path.join(l2Dir, 'check_coercivity.py'), 'print("grid sweep ok")\n', 'utf8');
  await fs.writeFile(path.join(l2Dir, 'scratch.txt'), 'temp notes\n', 'utf8');
  const evRes = await runCliSubprocess(
    ['L2/evidence', 'add', 'check_coercivity.py', '--kind', 'script', '--summary', 'Grid sweep over eps <= 0.25'],
    { cwd: rootDir },
  );
  assert.equal(evRes.code, 0, evRes.stderr);

  const rootBrief = await runCliSubprocess(['.', 'brief'], { cwd: rootDir });
  assert.equal(rootBrief.code, 0, rootBrief.stderr);
  assert.match(rootBrief.stdout, /MAP: stability \| root: G1 \[open\]/);
  assert.match(rootBrief.stdout, /GOAL/);
  assert.match(rootBrief.stdout, /FRONTIER/);
  assert.match(rootBrief.stdout, /EQUIV G1 <-> Q1 \[bridge: open\]/);
  assert.match(rootBrief.stdout, /PROVED \/ FACTS/);
  assert.match(rootBrief.stdout, /PITFALLS/);

  const slashBrief = await runCliSubprocess(['/', 'brief'], { cwd: rootDir });
  assert.equal(slashBrief.code, 0, slashBrief.stderr);
  assert.equal(slashBrief.stdout, rootBrief.stdout);

  const attemptsDot = await runCliSubprocess(['G1/attempts', 'list'], { cwd: rootDir });
  const attemptsSlash = await runCliSubprocess(['/G1/attempts', 'list'], { cwd: rootDir });
  assert.equal(attemptsSlash.code, 0, attemptsSlash.stderr);
  assert.equal(attemptsSlash.stdout, attemptsDot.stdout);

  const l2Brief = await runCliSubprocess(['L2', 'brief'], { cwd: rootDir });
  assert.equal(l2Brief.code, 0, l2Brief.stderr);
  assert.match(l2Brief.stdout, /WAITING ON L2/);
  assert.match(l2Brief.stdout, /A2 -> G1/);
  assert.match(l2Brief.stdout, /A3 -> Q1/);
  assert.match(l2Brief.stdout, /STEPPING STONE/);
  assert.match(l2Brief.stdout, /L4 \[proved \| exact \| 1 hop\]/);
  assert.match(l2Brief.stdout, /DEAD ENDS NEARBY/);
  assert.match(l2Brief.stdout, /A1 -> G1 \[abandoned\]/);
  assert.match(l2Brief.stdout, /PREMISES/);
  assert.match(l2Brief.stdout, /F1#bounds/);
  assert.match(l2Brief.stdout, /FILES/);
  assert.match(l2Brief.stdout, /\[curated\] check_coercivity\.py/);
  assert.match(l2Brief.stdout, /\[untracked\] scratch\.txt/);

  const nestedBrief = await runCliSubprocess(['L2', 'brief'], { cwd: l2Dir });
  assert.equal(nestedBrief.code, 0, nestedBrief.stderr);
  assert.equal(nestedBrief.stdout, l2Brief.stdout);

  const pathRes = await runCliSubprocess(['.', 'path', 'G1..L2'], { cwd: rootDir });
  assert.equal(pathRes.code, 0, pathRes.stderr);
  assert.match(pathRes.stdout, /G1 --attempts--> A2 --needs--> L2/);

  const g1Describe = await runCliSubprocess(['G1', 'describe'], { cwd: rootDir });
  assert.equal(g1Describe.code, 0, g1Describe.stderr);
  assert.match(g1Describe.stdout, /G1\/attempts/);
  assert.match(g1Describe.stdout, /G1\/specializes/);
  assert.match(g1Describe.stdout, /G1\/equiv/);
  assert.match(g1Describe.stdout, /G1\/informed-by/);
  assert.match(g1Describe.stdout, /G1\/evidence/);
  assert.doesNotMatch(g1Describe.stdout, /G1\/needs/);

  const a1Describe = await runCliSubprocess(['A1', 'describe'], { cwd: rootDir });
  assert.equal(a1Describe.code, 0, a1Describe.stderr);
  assert.match(a1Describe.stdout, /A1\/needs/);
  assert.match(a1Describe.stdout, /A1\/informed-by/);
  assert.match(a1Describe.stdout, /A1\/evidence/);
  assert.doesNotMatch(a1Describe.stdout, /A1\/attempts/);
  assert.doesNotMatch(a1Describe.stdout, /A1\/specializes/);
  assert.doesNotMatch(a1Describe.stdout, /A1\/equiv/);

  const illegalSub = await runCliSubprocess(['A1/attempts', 'list'], { cwd: rootDir });
  assert.equal(illegalSub.code, 2);
  assert.match(illegalSub.stderr, /ERROR \[E_KIND_MISMATCH\]/);
  assert.match(illegalSub.stderr, /HINT:/);

  const resolveRes = await runCliSubprocess(
    ['L2', 'resolve', 'refuted', '--outcome', 'Counterexample at eps = 0.2 violates coercivity.'],
    { cwd: rootDir },
  );
  assert.equal(resolveRes.code, 0, resolveRes.stderr);
  assert.match(resolveRes.stdout, /PROPAGATED:/);
  assert.match(resolveRes.stdout, /A2/);
  assert.match(resolveRes.stdout, /A3/);
  assert.match(resolveRes.stdout, /abandoned/);

  const htmlPath = path.join(rootDir, '.proof-map', 'generated', 'index.html');
  const autoHtml = await fs.readFile(htmlPath, 'utf8');
  assert.match(autoHtml, /data:font\/woff2;base64,/);

  const briefJsonRes = await runCliSubprocess(['.', 'brief', '--json'], { cwd: rootDir });
  assert.equal(briefJsonRes.code, 0, briefJsonRes.stderr);
  const briefJson = JSON.parse(briefJsonRes.stdout) as {
    readonly workspaceName: string;
    readonly rootGoal: string;
    readonly totalNodes: number;
  };
  assert.equal(briefJson.workspaceName, 'stability');
  assert.equal(briefJson.rootGoal, 'G1');
  assert.ok(briefJson.totalNodes >= 10);
});

test('2. contracted equiv circular reduction exits non-zero with reduces-to-cycle and leaves zero stray dirs', async (t) => {
  const rootDir = await makeTempDir(t, 'proof-map-cli-cycle-');

  await runCliSubprocess(['.', 'init', '--name', 'cycle-check', '--goal', 'Main theorem G1.'], { cwd: rootDir });
  await runCliSubprocess(['G1/equiv', 'add', '--new', 'Q1:Equivalent dual Q1.', '--bridge', 'open'], { cwd: rootDir });
  await runCliSubprocess(['G1/attempts', 'add', 'Reduce G1 to L1', '--new', 'L1:Helper lemma L1.'], { cwd: rootDir });

  const nodesBefore = (await fs.readdir(path.join(rootDir, '.proof-map', 'nodes'))).sort();

  const cycleRes = await runCliSubprocess(
    ['L1/attempts', 'add', 'Circular proof via Q1', '--needs', 'Q1', '--new', 'L99:Should roll back.'],
    { cwd: rootDir },
  );
  assert.equal(cycleRes.code, 1);
  assert.match(cycleRes.stderr, /ERROR \[E_INVARIANT_VIOLATION\]/);
  assert.match(cycleRes.stderr, /reduces-to-cycle/);

  const nodesAfter = (await fs.readdir(path.join(rootDir, '.proof-map', 'nodes'))).sort();
  assert.deepEqual(nodesAfter, nodesBefore, 'failed transaction must leave zero stray node dirs');
});

test('3. apply idempotency, build offline HTML, --no-build, reconcile, and workspace-less describe', async (t) => {
  const emptyDir = await makeTempDir(t, 'proof-map-cli-empty-');
  const helpRes = await runCliSubprocess(['.', 'describe'], { cwd: emptyDir });
  assert.equal(helpRes.code, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /RESOURCE: \. \(workspace root\)/);

  const rootDir = await makeTempDir(t, 'proof-map-cli-apply-');
  await runCliSubprocess(['.', 'init', '--name', 'batch-demo'], { cwd: rootDir });

  const patchPath = path.join(rootDir, 'patch.yaml');
  const patchYaml = [
    'root_goal: G1',
    'nodes:',
    '  - id: G1',
    '    kind: goal',
    '    statement: "Prove $x^2 \\\\ge 0$ for all real $x$."',
    '  - id: L1',
    '    kind: lemma',
    '    statement: "Square of any real number is non-negative."',
    '    status: proved',
    '    outcome: "Ordered field axiom."',
    '  - id: A1',
    '    kind: attempt',
    '    statement: "Invoke L1 directly."',
    '    target: G1',
    '    needs: [L1]',
  ].join('\n');
  await fs.writeFile(patchPath, patchYaml, 'utf8');

  const apply1 = await runCliSubprocess(['.', 'apply', patchPath, '--json'], { cwd: rootDir });
  assert.equal(apply1.code, 0, apply1.stderr);
  const parsed1 = JSON.parse(apply1.stdout) as {
    readonly createdIds: readonly string[];
    readonly updatedIds: readonly string[];
    readonly rebuiltHtml: boolean;
  };
  assert.deepEqual(parsed1.createdIds, ['A1', 'G1', 'L1']);
  assert.deepEqual(parsed1.updatedIds, []);
  assert.equal(parsed1.rebuiltHtml, true);

  const apply2 = await runCliSubprocess(['.', 'apply', patchPath, '--json'], { cwd: rootDir });
  assert.equal(apply2.code, 0, apply2.stderr);
  const parsed2 = JSON.parse(apply2.stdout) as {
    readonly createdIds: readonly string[];
    readonly updatedIds: readonly string[];
  };
  assert.deepEqual(parsed2.createdIds, []);
  assert.deepEqual(parsed2.updatedIds, []);

  const htmlPath = path.join(rootDir, '.proof-map', 'generated', 'index.html');
  await fs.rm(htmlPath, { force: true });

  const noBuildRes = await runCliSubprocess(['A1', 'resolve', 'active', '--no-build'], { cwd: rootDir });
  assert.equal(noBuildRes.code, 0, noBuildRes.stderr);
  await assert.rejects(() => fs.stat(htmlPath), 'resolve --no-build must not rebuild index.html');

  const buildRes = await runCliSubprocess(['.', 'build', '--direction', 'RIGHT'], { cwd: rootDir });
  assert.equal(buildRes.code, 0, buildRes.stderr);
  assert.match(buildRes.stdout, /OK built viewer/);
  const html = await fs.readFile(htmlPath, 'utf8');
  assert.match(html, /data:font\/woff2;base64,/);
  assert.match(html, /batch-demo/);

  const valRes = await runCliSubprocess(['.', 'validate', '--check-files', '--json'], { cwd: rootDir });
  assert.equal(valRes.code, 0, valRes.stderr);
  const valJson = JSON.parse(valRes.stdout) as { readonly ok: boolean; readonly nodeCount: number };
  assert.equal(valJson.ok, true);
  assert.equal(valJson.nodeCount, 3);
});
