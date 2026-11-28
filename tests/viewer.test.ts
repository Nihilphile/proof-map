import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import vm from 'node:vm';
import {
  type EpistemicConflict,
  type ViewerEdge,
  type ViewerEdgeKind,
  type ViewerGraph,
  type ViewerNode,
  parseAttemptId,
  parseExperimentId,
  parseFactId,
  parseGoalId,
  parseLemmaId,
  parseNonEmptyString,
  parseRelWorkspacePath,
  parseSectionSlug,
} from '../src/domain/types.js';
import {
  layoutViewerGraph,
  loadInlinedKatexCss,
  renderInlineMath,
  renderMathMarkdown,
  renderOfflineViewerHtml,
  writeOfflineViewerHtml,
} from '../src/viewer/index.js';

const ONE_PIXEL_PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+X2dIAAAAASUVORK5CYII=';

async function makeTempDir(t: test.TestContext): Promise<string> {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'proof-map-viewer-test-'));
  t.after(async () => {
    await fs.rm(dir, { recursive: true, force: true });
  });
  return dir;
}

function makeRichViewerGraph(options?: {
  readonly includeConflict?: boolean;
  readonly statementOverride?: string;
}): ViewerGraph {
  const g1 = parseGoalId('G1');
  const l1 = parseLemmaId('L1');
  const l2 = parseLemmaId('L2');
  const a1 = parseAttemptId('A1');
  const e1 = parseExperimentId('E1');
  const f1 = parseFactId('F1');
  const lIso = parseLemmaId('L9');
  const secBounds = parseSectionSlug('bounds');

  const emptyFiles = { curated: [], untracked: [], hiddenCount: 0 } as const;

  const nodes: ViewerNode[] = [
    {
      id: g1,
      kind: 'goal',
      statement: options?.statementOverride ?? 'Prove $\\lambda_2(G_n) \\le c / n$ for all expanders.',
      directStatus: 'active',
      effectiveStatus: 'conditional',
      origin: { kind: 'equiv-unverified', peerId: l2 },
      blockingNeeds: [l1],
      bodyMarkdown: '## Plan {#plan}\n\nWe target $$\\sum_{i=1}^n x_i^2 \\ge \\gamma.$$',
      sections: [{ slug: parseSectionSlug('plan'), heading: 'Plan', level: 2, body: 'We target $$\\sum_{i=1}^n x_i^2 \\ge \\gamma.$$' }],
      files: emptyFiles,
      workspaceRelDir: '.proof-map/nodes/G1',
    },
    {
      id: l1,
      kind: 'lemma',
      statement: 'Cheeger bound holds with $\\alpha > 0$.',
      directStatus: 'open',
      effectiveStatus: 'open',
      origin: { kind: 'direct' },
      blockingNeeds: [],
      bodyMarkdown: 'Uses spectral decomposition.',
      sections: [],
      files: emptyFiles,
      workspaceRelDir: '.proof-map/nodes/L1',
    },
    {
      id: l2,
      kind: 'lemma',
      statement: 'Equivalent dual conductance formulation.',
      directStatus: 'proved',
      effectiveStatus: 'proved',
      outcome: 'Closed via duality.',
      origin: { kind: 'direct' },
      blockingNeeds: [],
      bodyMarkdown: '',
      sections: [],
      files: emptyFiles,
      workspaceRelDir: '.proof-map/nodes/L2',
    },
    {
      id: a1,
      kind: 'attempt',
      statement: 'Reduce $G_1$ to $L_1$ using Cheeger.',
      directStatus: 'active',
      effectiveStatus: 'active',
      readiness: 'waiting',
      origin: { kind: 'direct' },
      blockingNeeds: [l1],
      bodyMarkdown: 'Waiting on $L_1$.',
      sections: [],
      files: emptyFiles,
      workspaceRelDir: '.proof-map/nodes/A1',
    },
    {
      id: e1,
      kind: 'experiment',
      statement: 'Numerical check up to $n = 200$.',
      directStatus: 'proved',
      effectiveStatus: 'proved',
      outcome: 'Residual $< 10^{-8}$.',
      origin: { kind: 'direct' },
      blockingNeeds: [],
      bodyMarkdown: 'Computed eigenvalues in Python.',
      sections: [],
      files: {
        curated: [
          {
            path: parseRelWorkspacePath('plot.png'),
            kind: 'plot',
            summary: parseNonEmptyString('Spectral residual plot'),
            exists: true,
            sizeBytes: 68,
          },
        ],
        untracked: [{ path: parseRelWorkspacePath('notes.txt'), sizeBytes: 42, lineCount: 2 }],
        hiddenCount: 1,
      },
      workspaceRelDir: '.proof-map/nodes/E1',
    },
    {
      id: f1,
      kind: 'fact',
      statement: 'Alon-Milman theorem.',
      directStatus: 'proved',
      effectiveStatus: 'proved',
      outcome: 'Standard textbook reference.',
      origin: { kind: 'direct' },
      blockingNeeds: [],
      bodyMarkdown: '## Bounds {#bounds}\n\nStandard spectral gap bound.',
      sections: [{ slug: secBounds, heading: 'Bounds', level: 2, body: 'Standard spectral gap bound.' }],
      files: emptyFiles,
      workspaceRelDir: '.proof-map/nodes/F1',
    },
    {
      id: lIso,
      kind: 'lemma',
      statement: 'Detached side remark on $k$-regular trees.',
      directStatus: 'open',
      effectiveStatus: 'open',
      origin: { kind: 'direct' },
      blockingNeeds: [],
      bodyMarkdown: '',
      sections: [],
      files: emptyFiles,
      workspaceRelDir: '.proof-map/nodes/L9',
    },
  ];

  const edges: ViewerEdge[] = [
    { id: 'e-attempts', kind: 'attempts', source: a1, target: g1 },
    { id: 'e-needs', kind: 'needs', source: a1, target: l1 },
    { id: 'e-specializes', kind: 'specializes', source: l1, target: g1, exact: true, label: 'd-regular' },
    { id: 'e-equiv', kind: 'equiv', source: g1, target: l2, verified: false },
    { id: 'e-informed', kind: 'informed-by', source: a1, target: e1 },
    { id: 'e-fact', kind: 'uses-fact', source: l1, target: f1, section: secBounds },
  ];

  const conflicts: EpistemicConflict[] =
    options?.includeConflict === true
      ? [
          {
            nodeId: g1,
            kind: 'proved-and-refuted',
            sources: [
              { kind: 'attempt-proved', attemptId: a1 },
              { kind: 'specializes-exact-refuted', childId: l1 },
            ],
          },
        ]
      : [];

  return {
    workspaceName: 'spectral-gap',
    rootGoal: g1,
    generatedAt: '2026-11-24T00:00:00.000Z',
    nodes,
    edges,
    conflicts,
  };
}

test('layoutViewerGraph handles empty graph, connected nodes, and isolated group', async () => {
  const empty = await layoutViewerGraph({
    graph: {
      workspaceName: 'empty',
      generatedAt: '2026-11-24T00:00:00.000Z',
      nodes: [],
      edges: [],
      conflicts: [],
    },
  });
  assert.equal(empty.width, 0);
  assert.equal(empty.height, 0);
  assert.equal(empty.nodes.length, 0);
  assert.equal(empty.edges.length, 0);
  assert.equal(empty.isolatedGroup, undefined);

  const graph = makeRichViewerGraph();
  const layout = await layoutViewerGraph({ graph });

  assert.equal(layout.nodes.length, graph.nodes.length);
  assert.equal(layout.edges.length, graph.edges.length);
  assert.ok(layout.width > 0 && layout.height > 0);
  assert.ok(layout.isolatedGroup !== undefined, 'isolated node should create an isolatedGroup');
  assert.equal(layout.isolatedGroup.count, 1);

  const isolatedNodes = layout.nodes.filter((n) => n.isolated);
  const connectedNodes = layout.nodes.filter((n) => !n.isolated);
  assert.deepEqual(
    isolatedNodes.map((n) => n.id),
    ['L9'],
  );
  assert.equal(connectedNodes.length, 6);

  const isoNode = isolatedNodes[0];
  assert.ok(isoNode !== undefined);
  assert.ok(isoNode.x >= layout.isolatedGroup.x);
  assert.ok(isoNode.y >= layout.isolatedGroup.y);

  for (const edge of layout.edges) {
    assert.ok(edge.points.length >= 2, `edge ${edge.id} must have >= 2 routed points`);
    assert.ok(Number.isFinite(edge.labelPoint.x) && Number.isFinite(edge.labelPoint.y));
  }
});

test('renderInlineMath and renderMathMarkdown render KaTeX, protect code, and escape XSS', () => {
  const inlineOut = renderInlineMath('Bound $x^2 + 1$ with `$not_math$` and <script>alert(1)</script>');
  assert.match(inlineOut, /class="katex"/);
  assert.match(inlineOut, /<code>\$not_math\$<\/code>/);
  assert.doesNotMatch(inlineOut, /<script>/i);
  assert.match(inlineOut, /&lt;script&gt;alert\(1\)&lt;\/script&gt;/);

  const md = [
    '## Main Claim {#claim}',
    '',
    'Inline $\\alpha + \\beta$ and inline code `$\\gamma$` and escaped \\$5.',
    '',
    '$$\\int_0^1 x^2 \\, dx = \\frac{1}{3}$$',
    '',
    '```tex',
    '$fenced_math_not_rendered$',
    '$$also_protected$$',
    '```',
    '',
    '<script>alert("xss")</script>',
    '',
    'Inline <img src=x onerror=alert(1)> and [bad](javascript:alert(1)).',
  ].join('\n');

  const mdOut = renderMathMarkdown(md);
  assert.match(mdOut, /class="katex"/);
  assert.match(mdOut, /class="katex-display"/);
  assert.match(mdOut, /data-section="claim"/);
  assert.match(mdOut, /\$fenced_math_not_rendered\$/);
  assert.match(mdOut, /\$\$also_protected\$\$/);
  assert.match(mdOut, /<code>\$\\gamma\$<\/code>/);
  assert.doesNotMatch(mdOut, /<script>/i);
  assert.doesNotMatch(mdOut, /<img\b[^>]*onerror=/i);
  assert.doesNotMatch(mdOut, /href="javascript:/i);
});

test('renderOfflineViewerHtml produces self-contained offline HTML with all 6 edge kinds and safe JSON', async (t) => {
  const rootDir = await makeTempDir(t);
  const plotPath = path.join(rootDir, '.proof-map', 'nodes', 'E1', 'plot.png');
  await fs.mkdir(path.dirname(plotPath), { recursive: true });
  await fs.writeFile(plotPath, Buffer.from(ONE_PIXEL_PNG_BASE64, 'base64'));

  const xssStatement = 'Prove $x > 0$ even with </script><script>alert(1)</script> inside.';
  const graph = makeRichViewerGraph({
    includeConflict: true,
    statementOverride: xssStatement,
  });

  const css = await loadInlinedKatexCss();
  assert.match(css, /data:font\/woff2;base64,/);
  assert.doesNotMatch(css, /url\(fonts\//);

  const html = await renderOfflineViewerHtml({ graph, rootDir });

  assert.match(html, /data:font\/woff2;base64,/);
  assert.doesNotMatch(html, /url\(fonts\//);
  assert.doesNotMatch(html, /<script[^>]+src=/i);
  assert.doesNotMatch(html, /<link[^>]+href=/i);
  assert.doesNotMatch(html, /(?:src|href)=["']https?:\/\//i);
  assert.doesNotMatch(html, /url\(\s*["']?https?:\/\//i);
  assert.match(html, /class="katex"/);
  assert.match(html, /class="conflict-banner"/);

  const expectedEdgeKinds: readonly ViewerEdgeKind[] = [
    'attempts',
    'needs',
    'specializes',
    'equiv',
    'informed-by',
    'uses-fact',
  ];
  for (const kind of expectedEdgeKinds) {
    assert.ok(html.includes(`data-edge-kind="${kind}"`), `missing SVG edge kind ${kind}`);
  }

  const dataMatch = /<script id="proof-map-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(dataMatch?.[1] !== undefined, 'embedded JSON script block must exist');
  assert.doesNotMatch(dataMatch[1], /<\/script>/i);

  const parsed: unknown = JSON.parse(dataMatch[1]);
  assert.ok(typeof parsed === 'object' && parsed !== null && 'nodes' in parsed && Array.isArray(parsed.nodes));
  const rawNodes: unknown[] = parsed.nodes;
  const g1 = rawNodes.find((n): n is Record<string, unknown> => typeof n === 'object' && n !== null && 'id' in n && n.id === 'G1');
  assert.equal(g1?.['statement'], xssStatement);

  const e1 = rawNodes.find((n): n is Record<string, unknown> => typeof n === 'object' && n !== null && 'id' in n && n.id === 'E1');
  const curated = Array.isArray(e1?.['curatedFiles']) ? e1['curatedFiles'] : [];
  const firstCurated = curated[0];
  assert.ok(
    typeof firstCurated === 'object' &&
      firstCurated !== null &&
      'imageDataUri' in firstCurated &&
      typeof firstCurated.imageDataUri === 'string' &&
      firstCurated.imageDataUri.startsWith('data:image/png;base64,'),
    'small curated PNG should be inlined as base64 data URI',
  );

  const clientScriptMatch = /<script>([\s\S]*?)<\/script>\s*<\/body>/.exec(html);
  assert.ok(clientScriptMatch?.[1] !== undefined, 'inline client script must exist');
  assert.doesNotThrow(() => new vm.Script(clientScriptMatch[1] ?? ''), 'client JS must parse without syntax errors');
});

test('renderOfflineViewerHtml renders goal switcher, embeds fallback and explicit goalScopes, and omits switcher without goals', async () => {
  const graph = makeRichViewerGraph();
  const html = await renderOfflineViewerHtml({ graph });

  assert.match(html, /id="pm-goal-switcher"/);
  assert.match(html, /data-goal-scope="all"/);
  assert.match(html, /data-goal-scope="G1"/);
  assert.match(html, /class="goal-dot status-conditional"/);
  assert.ok(
    html.includes(`title="${graph.nodes[0]?.statement ?? ''}"`),
    'goal button should include plain statement text in title tooltip',
  );

  const dataMatch = /<script id="proof-map-data" type="application\/json">([\s\S]*?)<\/script>/.exec(html);
  assert.ok(dataMatch?.[1] !== undefined, 'embedded JSON script block must exist');
  const parsed: unknown = JSON.parse(dataMatch[1]);
  assert.ok(
    typeof parsed === 'object' &&
      parsed !== null &&
      'goalScopes' in parsed &&
      typeof parsed.goalScopes === 'object' &&
      parsed.goalScopes !== null,
    'payload must embed goalScopes',
  );
  assert.deepEqual(parsed.goalScopes, {
    G1: ['A1', 'E1', 'F1', 'G1', 'L1', 'L2'],
  });

  const clientScriptMatch = /<script>([\s\S]*?)<\/script>\s*<\/body>/.exec(html);
  assert.ok(clientScriptMatch?.[1] !== undefined, 'inline client script must exist');
  assert.doesNotThrow(() => new vm.Script(clientScriptMatch[1] ?? ''), 'client JS must parse without syntax errors');

  const g2 = parseGoalId('G2');
  const multiGoalGraph: ViewerGraph = {
    ...graph,
    nodes: [
      ...graph.nodes,
      {
        id: g2,
        kind: 'goal',
        statement: 'Second target goal.',
        directStatus: 'proved',
        effectiveStatus: 'proved',
        outcome: 'Direct proof.',
        origin: { kind: 'direct' },
        blockingNeeds: [],
        bodyMarkdown: '',
        sections: [],
        files: { curated: [], untracked: [], hiddenCount: 0 },
        workspaceRelDir: '.proof-map/nodes/G2',
      },
    ],
    goalScopes: {
      G1: [parseGoalId('G1'), parseAttemptId('A1'), parseLemmaId('L1')],
      G2: [g2],
    },
  };
  const multiHtml = await renderOfflineViewerHtml({ graph: multiGoalGraph });
  assert.match(multiHtml, /data-goal-scope="all"/);
  assert.match(multiHtml, /data-goal-scope="G1"/);
  assert.match(multiHtml, /data-goal-scope="G2"/);
  assert.match(multiHtml, /class="goal-dot status-proved"/);
  const multiDataMatch = /<script id="proof-map-data" type="application\/json">([\s\S]*?)<\/script>/.exec(multiHtml);
  assert.ok(multiDataMatch?.[1] !== undefined);
  const multiParsed: unknown = JSON.parse(multiDataMatch[1]);
  assert.ok(
    typeof multiParsed === 'object' &&
      multiParsed !== null &&
      'goalScopes' in multiParsed &&
      typeof multiParsed.goalScopes === 'object' &&
      multiParsed.goalScopes !== null,
  );
  assert.deepEqual(multiParsed.goalScopes, {
    G1: ['G1', 'A1', 'L1'],
    G2: ['G2'],
  });

  const noGoalHtml = await renderOfflineViewerHtml({
    graph: {
      workspaceName: 'no-goals',
      generatedAt: '2026-11-28T00:00:00.000Z',
      nodes: graph.nodes.filter((n) => n.kind !== 'goal'),
      edges: [],
      conflicts: [],
    },
  });
  assert.doesNotMatch(noGoalHtml, /id="pm-goal-switcher"/);
  assert.doesNotMatch(noGoalHtml, /data-goal-scope=/);
});

test('writeOfflineViewerHtml writes .proof-map/generated/index.html atomically with accurate byte size', async (t) => {
  const rootDir = await makeTempDir(t);
  const graph = makeRichViewerGraph();

  const result = await writeOfflineViewerHtml({ graph, rootDir });
  const expectedPath = path.join(rootDir, '.proof-map', 'generated', 'index.html');

  assert.equal(result.outputPath, expectedPath);
  const stat = await fs.stat(expectedPath);
  assert.equal(result.bytes, stat.size);
  assert.ok(result.bytes > 200_000, 'inlined KaTeX woff2 HTML should be > 200 KB');

  const written = await fs.readFile(expectedPath, 'utf8');
  assert.match(written, /^<!DOCTYPE html>/);
  assert.match(written, /data:font\/woff2;base64,/);
  assert.doesNotMatch(written, /url\(fonts\//);
  assert.doesNotMatch(written, /class="conflict-banner"/);

  const entries = await fs.readdir(path.dirname(expectedPath));
  assert.deepEqual(entries, ['index.html']);
});
