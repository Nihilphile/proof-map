import { randomUUID } from 'node:crypto';
import fs from 'node:fs/promises';
import path from 'node:path';
import {
  type AttemptReadiness,
  type ClaimId,
  EPISTEMIC_STATUSES,
  type EpistemicConflict,
  type EpistemicStatus,
  type EvidenceKind,
  type GoalId,
  NODE_KINDS,
  type NodeId,
  type NodeKind,
  type PropagationOrigin,
  type SectionSlug,
  type UntrackedWorkspaceFile,
  type ViewerEdge,
  type ViewerEdgeKind,
  type ViewerGraph,
  type ViewerNode,
  compareNodeId,
} from '../domain/types.js';
import { VIEWER_CLIENT_JS, VIEWER_CSS } from './client-assets.js';
import {
  type LayoutDirection,
  type LayoutEdge,
  type LayoutNode,
  type LayoutPoint,
  layoutViewerGraph,
  shouldShowReadinessOnCard,
} from './layout.js';
import { escapeHtml, loadInlinedKatexCss, renderInlineMath, renderMathMarkdown } from './math-markdown.js';

const MAX_INLINE_IMAGE_BYTES = 512 * 1024;
const IMAGE_MIME_BY_EXT: Readonly<Record<string, string>> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
};

const ALL_EDGE_KINDS: readonly ViewerEdgeKind[] = [
  'attempts',
  'needs',
  'specializes',
  'equiv',
  'informed-by',
  'uses-fact',
];

const EDGE_LEGEND_META: Readonly<Record<ViewerEdgeKind, { readonly label: string; readonly colorVar: string; readonly dash?: string }>> = {
  attempts: { label: 'attempts', colorVar: 'var(--edge-attempts)' },
  needs: { label: 'needs', colorVar: 'var(--edge-needs)' },
  specializes: { label: 'specializes', colorVar: 'var(--edge-specializes)', dash: '6 3' },
  equiv: { label: 'equiv', colorVar: 'var(--edge-equiv)', dash: '3 3' },
  'informed-by': { label: 'informed-by', colorVar: 'var(--edge-informed-by)', dash: '2 4' },
  'uses-fact': { label: 'uses-fact', colorVar: 'var(--edge-uses-fact)', dash: '7 3 2 3' },
};

export interface RenderOfflineViewerOptions {
  readonly graph: ViewerGraph;
  readonly direction?: LayoutDirection;
  readonly rootDir?: string;
}

export interface WriteOfflineViewerOptions {
  readonly graph: ViewerGraph;
  readonly rootDir: string;
  readonly outputPath?: string;
  readonly direction?: LayoutDirection;
}

export interface WriteOfflineViewerResult {
  readonly outputPath: string;
  readonly bytes: number;
}

interface EmbeddedCuratedFile {
  readonly path: string;
  readonly kind: EvidenceKind;
  readonly summary: string;
  readonly exists: boolean;
  readonly lineCount?: number;
  readonly sizeBytes?: number;
  readonly imageDataUri?: string;
}

interface EmbeddedSection {
  readonly slug: SectionSlug;
  readonly heading: string;
  readonly level: number;
  readonly bodyHtml: string;
}

interface EmbeddedNode {
  readonly id: NodeId;
  readonly kind: NodeKind;
  readonly statement: string;
  readonly statementHtml: string;
  readonly directStatus: EpistemicStatus;
  readonly effectiveStatus: EpistemicStatus;
  readonly outcome?: string;
  readonly outcomeHtml?: string;
  readonly readiness?: AttemptReadiness;
  readonly origin: PropagationOrigin;
  readonly originLabel: string;
  readonly blockingNeeds: readonly ClaimId[];
  readonly bodyHtml: string;
  readonly sections: readonly EmbeddedSection[];
  readonly workspaceRelDir: string;
  readonly curatedFiles: readonly EmbeddedCuratedFile[];
  readonly untrackedFiles: readonly UntrackedWorkspaceFile[];
  readonly hiddenFilesCount: number;
  readonly searchText: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly isolated: boolean;
}

interface ViewerPayload {
  readonly workspaceName: string;
  readonly rootGoal?: GoalId;
  readonly generatedAt: string;
  readonly canvasWidth: number;
  readonly canvasHeight: number;
  readonly nodes: readonly EmbeddedNode[];
  readonly edges: readonly ViewerEdge[];
  readonly conflicts: readonly EpistemicConflict[];
  readonly goalScopes: Readonly<Record<string, readonly NodeId[]>>;
}

function appendToAdjacency(map: Map<NodeId, NodeId[]>, key: NodeId, value: NodeId): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.push(value);
  } else {
    map.set(key, [value]);
  }
}

function deriveGoalScopesFallback(graph: ViewerGraph): Readonly<Record<string, readonly NodeId[]>> {
  const goalNodes = graph.nodes
    .filter((node) => node.kind === 'goal')
    .sort((a, b) => compareNodeId(a.id, b.id));
  if (goalNodes.length === 0) {
    return {};
  }

  const nodeById = new Map<NodeId, ViewerNode>(graph.nodes.map((node) => [node.id, node]));
  const attemptsByClaim = new Map<NodeId, NodeId[]>();
  const needsByAttempt = new Map<NodeId, NodeId[]>();
  const specializesIn = new Map<NodeId, NodeId[]>();
  const equivNeighbors = new Map<NodeId, NodeId[]>();
  const factsByNode = new Map<NodeId, NodeId[]>();
  const informedByNode = new Map<NodeId, NodeId[]>();

  for (const edge of graph.edges) {
    switch (edge.kind) {
      case 'attempts':
        appendToAdjacency(attemptsByClaim, edge.target, edge.source);
        break;
      case 'needs':
        appendToAdjacency(needsByAttempt, edge.source, edge.target);
        break;
      case 'specializes':
        appendToAdjacency(specializesIn, edge.target, edge.source);
        break;
      case 'equiv':
        appendToAdjacency(equivNeighbors, edge.source, edge.target);
        appendToAdjacency(equivNeighbors, edge.target, edge.source);
        if (edge.label !== undefined && edge.label.startsWith('bridge: ')) {
          const bridgeRaw = edge.label.slice('bridge: '.length).trim();
          const bridgeNode = graph.nodes.find((n) => n.id === bridgeRaw);
          if (bridgeNode !== undefined) {
            appendToAdjacency(equivNeighbors, edge.source, bridgeNode.id);
            appendToAdjacency(equivNeighbors, edge.target, bridgeNode.id);
          }
        }
        break;
      case 'uses-fact':
        appendToAdjacency(factsByNode, edge.source, edge.target);
        break;
      case 'informed-by':
        appendToAdjacency(informedByNode, edge.source, edge.target);
        break;
      default: {
        const _exhaustive: never = edge.kind;
        void _exhaustive;
      }
    }
  }

  const scopes: Record<string, readonly NodeId[]> = {};
  for (const goal of goalNodes) {
    const included = new Set<NodeId>();
    const expanded = new Set<NodeId>();
    const queue: NodeId[] = [];

    const includeOnly = (id: NodeId): void => {
      if (nodeById.has(id)) {
        included.add(id);
      }
    };
    const enqueue = (id: NodeId): void => {
      if (!nodeById.has(id)) return;
      included.add(id);
      if (!expanded.has(id)) {
        expanded.add(id);
        queue.push(id);
      }
    };

    enqueue(goal.id);
    for (let head = 0; head < queue.length; head += 1) {
      const currId = queue[head];
      if (currId === undefined) break;
      const node = nodeById.get(currId);
      if (node === undefined) continue;

      for (const factId of factsByNode.get(currId) ?? []) {
        includeOnly(factId);
      }
      for (const srcId of informedByNode.get(currId) ?? []) {
        includeOnly(srcId);
      }

      if (node.kind === 'goal' || node.kind === 'lemma') {
        for (const attemptId of attemptsByClaim.get(currId) ?? []) {
          enqueue(attemptId);
        }
        for (const childId of specializesIn.get(currId) ?? []) {
          enqueue(childId);
        }
        for (const peerId of equivNeighbors.get(currId) ?? []) {
          enqueue(peerId);
        }
      } else if (node.kind === 'attempt') {
        for (const needId of needsByAttempt.get(currId) ?? []) {
          enqueue(needId);
        }
      }
    }

    scopes[goal.id] = [...included].sort(compareNodeId);
  }

  return scopes;
}

function renderGoalSwitcher(nodes: readonly ViewerNode[]): string {
  const goalNodes = nodes
    .filter((node) => node.kind === 'goal')
    .sort((a, b) => compareNodeId(a.id, b.id));
  if (goalNodes.length === 0) {
    return '';
  }
  const goalButtons = goalNodes
    .map(
      (goal) =>
        `<button class="chip goal-chip" type="button" data-goal-scope="${escapeHtml(goal.id)}" title="${escapeHtml(goal.statement)}" aria-pressed="false"><span class="goal-dot status-${goal.effectiveStatus}" aria-hidden="true"></span>${escapeHtml(goal.id)}</button>`,
    )
    .join('');
  return `<div class="filter-group" id="pm-goal-switcher" role="group" aria-label="Goal scope"><span class="goal-switcher-label">Goal</span><button class="chip goal-chip is-active" type="button" data-goal-scope="all" aria-pressed="true">All</button>${goalButtons}</div>`;
}

function formatPropagationOrigin(origin: PropagationOrigin): string {
  switch (origin.kind) {
    case 'direct':
      return 'direct';
    case 'attempt-proved':
      return `proved via attempt ${origin.attemptId}`;
    case 'needs-refuted':
      return `refuted dependency ${origin.claimId}`;
    case 'equiv-verified':
      return `verified equiv with ${origin.peerId} (bridge ${origin.bridgeNodeId})`;
    case 'equiv-unverified':
      return `unverified equiv with ${origin.peerId}`;
    case 'specializes-exact-refuted':
      return `exact specialization ${origin.childId} refuted`;
    default: {
      const _exhaustive: never = origin;
      return _exhaustive;
    }
  }
}

export function escapeJsonForHtmlScript(value: unknown): string {
  return JSON.stringify(value)
    .replaceAll('<', '\\u003c')
    .replaceAll('>', '\\u003e')
    .replaceAll('&', '\\u0026')
    .replaceAll('\u2028', '\\u2028')
    .replaceAll('\u2029', '\\u2029');
}

async function tryInlineCuratedImage(args: {
  readonly rootDir: string;
  readonly workspaceRelDir: string;
  readonly relPath: string;
}): Promise<string | undefined> {
  const ext = path.extname(args.relPath).toLowerCase();
  const mime = IMAGE_MIME_BY_EXT[ext];
  if (mime === undefined) {
    return undefined;
  }
  const resolvedRoot = path.resolve(args.rootDir);
  const candidate = path.resolve(resolvedRoot, args.workspaceRelDir, ...args.relPath.split('/'));
  const relToRoot = path.relative(resolvedRoot, candidate);
  if (relToRoot.startsWith('..') || path.isAbsolute(relToRoot)) {
    return undefined;
  }
  try {
    const stat = await fs.stat(candidate);
    if (!stat.isFile() || stat.size === 0 || stat.size > MAX_INLINE_IMAGE_BYTES) {
      return undefined;
    }
    const bytes = await fs.readFile(candidate);
    return `data:${mime};base64,${bytes.toString('base64')}`;
  } catch {
    return undefined;
  }
}

async function buildEmbeddedNode(args: {
  readonly node: ViewerNode;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly isolated: boolean;
  readonly rootDir?: string;
}): Promise<EmbeddedNode> {
  const { node, rootDir } = args;
  const curatedFiles = await Promise.all(
    node.files.curated.map(async (entry): Promise<EmbeddedCuratedFile> => {
      const imageDataUri =
        rootDir !== undefined && entry.exists
          ? await tryInlineCuratedImage({
              rootDir,
              workspaceRelDir: node.workspaceRelDir,
              relPath: entry.path,
            })
          : undefined;
      return {
        path: entry.path,
        kind: entry.kind,
        summary: entry.summary,
        exists: entry.exists,
        ...(entry.lineCount !== undefined ? { lineCount: entry.lineCount } : {}),
        ...(entry.sizeBytes !== undefined ? { sizeBytes: entry.sizeBytes } : {}),
        ...(imageDataUri !== undefined ? { imageDataUri } : {}),
      };
    }),
  );

  const sections: EmbeddedSection[] = node.sections.map((sec) => ({
    slug: sec.slug,
    heading: sec.heading,
    level: sec.level,
    bodyHtml: renderMathMarkdown(sec.body),
  }));

  const searchText = [
    node.id,
    node.kind,
    node.directStatus,
    node.effectiveStatus,
    node.statement,
    node.outcome ?? '',
    node.bodyMarkdown,
    ...node.sections.map((s) => `${s.slug} ${s.heading}`),
  ]
    .join(' ')
    .toLowerCase();

  return {
    id: node.id,
    kind: node.kind,
    statement: node.statement,
    statementHtml: renderInlineMath(node.statement),
    directStatus: node.directStatus,
    effectiveStatus: node.effectiveStatus,
    ...(node.outcome !== undefined ? { outcome: node.outcome, outcomeHtml: renderInlineMath(node.outcome) } : {}),
    ...(node.readiness !== undefined ? { readiness: node.readiness } : {}),
    origin: node.origin,
    originLabel: formatPropagationOrigin(node.origin),
    blockingNeeds: node.blockingNeeds,
    bodyHtml: renderMathMarkdown(node.bodyMarkdown),
    sections,
    workspaceRelDir: node.workspaceRelDir,
    curatedFiles,
    untrackedFiles: node.files.untracked,
    hiddenFilesCount: node.files.hiddenCount,
    searchText,
    x: args.x,
    y: args.y,
    width: args.width,
    height: args.height,
    isolated: args.isolated,
  };
}

type PortSide = 'left' | 'right' | 'top' | 'bottom';

interface EdgePortAssignment {
  readonly outSide: PortSide;
  readonly inSide: PortSide;
  readonly sameAxisBand: boolean;
}

function roundSvgCoord(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

function determinePortSides(
  sourceNode: LayoutNode,
  targetNode: LayoutNode,
  direction: LayoutDirection,
): EdgePortAssignment {
  const scx = sourceNode.x + sourceNode.width / 2;
  const scy = sourceNode.y + sourceNode.height / 2;
  const tcx = targetNode.x + targetNode.width / 2;
  const tcy = targetNode.y + targetNode.height / 2;

  if (direction === 'RIGHT') {
    if (targetNode.x >= sourceNode.x + sourceNode.width - 4) {
      return { outSide: 'right', inSide: 'left', sameAxisBand: false };
    }
    if (sourceNode.x >= targetNode.x + targetNode.width - 4) {
      return { outSide: 'left', inSide: 'right', sameAxisBand: false };
    }
    if (targetNode.y >= sourceNode.y + sourceNode.height - 4) {
      return { outSide: 'bottom', inSide: 'top', sameAxisBand: true };
    }
    if (sourceNode.y >= targetNode.y + targetNode.height - 4) {
      return { outSide: 'top', inSide: 'bottom', sameAxisBand: true };
    }
    return tcx >= scx
      ? { outSide: 'right', inSide: 'left', sameAxisBand: false }
      : { outSide: 'left', inSide: 'right', sameAxisBand: false };
  }

  if (targetNode.y >= sourceNode.y + sourceNode.height - 4) {
    return { outSide: 'bottom', inSide: 'top', sameAxisBand: false };
  }
  if (sourceNode.y >= targetNode.y + targetNode.height - 4) {
    return { outSide: 'top', inSide: 'bottom', sameAxisBand: false };
  }
  if (targetNode.x >= sourceNode.x + sourceNode.width - 4) {
    return { outSide: 'right', inSide: 'left', sameAxisBand: true };
  }
  if (sourceNode.x >= targetNode.x + targetNode.width - 4) {
    return { outSide: 'left', inSide: 'right', sameAxisBand: true };
  }
  return tcy >= scy
    ? { outSide: 'bottom', inSide: 'top', sameAxisBand: false }
    : { outSide: 'top', inSide: 'bottom', sameAxisBand: false };
}

function computePortAnchor(node: LayoutNode, side: PortSide, rawOffset: number): LayoutPoint {
  const isVerticalSide = side === 'left' || side === 'right';
  const sideLen = isVerticalSide ? node.height : node.width;
  const maxOffset = sideLen * 0.28;
  const clamped = Math.max(-maxOffset, Math.min(maxOffset, rawOffset));
  switch (side) {
    case 'left':
      return { x: roundSvgCoord(node.x), y: roundSvgCoord(node.y + node.height / 2 + clamped) };
    case 'right':
      return {
        x: roundSvgCoord(node.x + node.width),
        y: roundSvgCoord(node.y + node.height / 2 + clamped),
      };
    case 'top':
      return { x: roundSvgCoord(node.x + node.width / 2 + clamped), y: roundSvgCoord(node.y) };
    case 'bottom':
      return {
        x: roundSvgCoord(node.x + node.width / 2 + clamped),
        y: roundSvgCoord(node.y + node.height),
      };
    default: {
      const _exhaustive: never = side;
      return _exhaustive;
    }
  }
}

function perpendicularDistanceToSegment(point: LayoutPoint, start: LayoutPoint, end: LayoutPoint): number {
  const dx = end.x - start.x;
  const dy = end.y - start.y;
  const segLen = Math.hypot(dx, dy);
  if (segLen < 1e-6) {
    return Math.hypot(point.x - start.x, point.y - start.y);
  }
  return Math.abs(dy * point.x - dx * point.y + end.x * start.y - end.y * start.x) / segLen;
}

function computePolylineMidpointPoint(points: readonly LayoutPoint[]): LayoutPoint {
  const first = points[0];
  if (first === undefined) return { x: 0, y: 0 };
  if (points.length === 1) return first;

  const segLengths: number[] = [];
  let total = 0;
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a === undefined || b === undefined) continue;
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    segLengths.push(len);
    total += len;
  }
  if (total <= 0) return first;

  const target = total / 2;
  let acc = 0;
  for (let i = 0; i < segLengths.length; i += 1) {
    const len = segLengths[i] ?? 0;
    const a = points[i];
    const b = points[i + 1];
    if (a === undefined || b === undefined) continue;
    if (acc + len >= target && len > 0) {
      const ratio = (target - acc) / len;
      return {
        x: roundSvgCoord(a.x + (b.x - a.x) * ratio),
        y: roundSvgCoord(a.y + (b.y - a.y) * ratio),
      };
    }
    acc += len;
  }
  return points[points.length - 1] ?? first;
}

function simplifyWaypoints(rawPoints: readonly LayoutPoint[]): readonly LayoutPoint[] {
  const deduped: LayoutPoint[] = [];
  for (const pt of rawPoints) {
    const prev = deduped[deduped.length - 1];
    if (prev !== undefined && Math.hypot(pt.x - prev.x, pt.y - prev.y) < 0.5) {
      continue;
    }
    deduped.push({ x: roundSvgCoord(pt.x), y: roundSvgCoord(pt.y) });
  }
  const first = deduped[0];
  const last = deduped[deduped.length - 1];
  if (first === undefined || last === undefined || deduped.length <= 2) return deduped;

  const clean: LayoutPoint[] = [first];
  for (let i = 1; i < deduped.length - 1; i += 1) {
    const prev = clean[clean.length - 1];
    const curr = deduped[i];
    const next = deduped[i + 1];
    if (prev === undefined || curr === undefined || next === undefined) continue;
    const v1x = curr.x - prev.x;
    const v1y = curr.y - prev.y;
    const v2x = next.x - curr.x;
    const v2y = next.y - curr.y;
    const cross = Math.abs(v1x * v2y - v1y * v2x);
    const dot = v1x * v2x + v1y * v2y;
    const denom = Math.hypot(v1x, v1y) * Math.hypot(v2x, v2y);
    if (denom > 0 && cross / denom < 0.01 && dot > 0) {
      continue;
    }
    clean.push(curr);
  }
  clean.push(last);
  return clean;
}

function shouldUseRoundedElkPath(args: {
  readonly elkPoints: readonly LayoutPoint[];
  readonly start: LayoutPoint;
  readonly end: LayoutPoint;
  readonly assignment: EdgePortAssignment;
  readonly direction: LayoutDirection;
}): boolean {
  const { elkPoints, start, end, assignment, direction } = args;
  if (elkPoints.length < 3) return false;

  const interior = elkPoints.slice(1, -1);
  let maxPerpDist = 0;
  for (const pt of interior) {
    const dist = perpendicularDistanceToSegment(pt, start, end);
    if (dist > maxPerpDist) maxPerpDist = dist;
  }
  if (maxPerpDist <= 24) return false;

  const minX = Math.min(start.x, end.x) - 18;
  const maxX = Math.max(start.x, end.x) + 18;
  const minY = Math.min(start.y, end.y) - 18;
  const maxY = Math.max(start.y, end.y) + 18;
  const detoursOutside = interior.some(
    (pt) => pt.x < minX || pt.x > maxX || pt.y < minY || pt.y > maxY,
  );

  const primaryGap = direction === 'RIGHT' ? Math.abs(end.x - start.x) : Math.abs(end.y - start.y);
  const skipsLayer = !assignment.sameAxisBand && primaryGap > (direction === 'RIGHT' ? 220 : 150);

  return elkPoints.length >= 5 || detoursOutside || skipsLayer;
}

function buildRoundedWaypointPath(args: {
  readonly start: LayoutPoint;
  readonly end: LayoutPoint;
  readonly elkPoints: readonly LayoutPoint[];
  readonly outSide: PortSide;
  readonly inSide: PortSide;
}): { readonly d: string; readonly labelPoint: LayoutPoint } | undefined {
  const { start, end, elkPoints, outSide, inSide } = args;
  const elkStart = elkPoints[0];
  const elkEnd = elkPoints[elkPoints.length - 1];
  if (elkStart === undefined || elkEnd === undefined) return undefined;

  const interior = elkPoints.slice(1, -1).map((pt) => ({ x: pt.x, y: pt.y }));
  const first = interior[0];
  if (first === undefined) return undefined;

  const second = interior[1];
  if (outSide === 'left' || outSide === 'right') {
    if (Math.abs(first.y - elkStart.y) < 1 && (second === undefined || Math.abs(second.x - first.x) < 1)) {
      interior[0] = { x: first.x, y: start.y };
    }
  } else if (Math.abs(first.x - elkStart.x) < 1 && (second === undefined || Math.abs(second.y - first.y) < 1)) {
    interior[0] = { x: start.x, y: first.y };
  }

  const lastIdx = interior.length - 1;
  const last = interior[lastIdx];
  const prev = interior[lastIdx - 1];
  if (last !== undefined) {
    if (inSide === 'left' || inSide === 'right') {
      if (Math.abs(last.y - elkEnd.y) < 1 && (prev === undefined || Math.abs(prev.x - last.x) < 1)) {
        interior[lastIdx] = { x: last.x, y: end.y };
      }
    } else if (Math.abs(last.x - elkEnd.x) < 1 && (prev === undefined || Math.abs(prev.y - last.y) < 1)) {
      interior[lastIdx] = { x: end.x, y: last.y };
    }
  }

  const pts = simplifyWaypoints([start, ...interior, end]);
  const firstPt = pts[0];
  const endPt = pts[pts.length - 1];
  if (firstPt === undefined || endPt === undefined || pts.length < 3) return undefined;

  const commands: string[] = [`M ${firstPt.x} ${firstPt.y}`];
  const sampledForLabel: LayoutPoint[] = [firstPt];

  for (let i = 1; i < pts.length - 1; i += 1) {
    const pPrev = pts[i - 1];
    const pCurr = pts[i];
    const pNext = pts[i + 1];
    if (pPrev === undefined || pCurr === undefined || pNext === undefined) continue;
    const len1 = Math.hypot(pCurr.x - pPrev.x, pCurr.y - pPrev.y);
    const len2 = Math.hypot(pNext.x - pCurr.x, pNext.y - pCurr.y);
    const radius = Math.min(20, len1 * 0.45, len2 * 0.45);
    if (radius < 1) {
      commands.push(`L ${pCurr.x} ${pCurr.y}`);
      sampledForLabel.push(pCurr);
      continue;
    }
    const ax = roundSvgCoord(pCurr.x - ((pCurr.x - pPrev.x) / len1) * radius);
    const ay = roundSvgCoord(pCurr.y - ((pCurr.y - pPrev.y) / len1) * radius);
    const bx = roundSvgCoord(pCurr.x + ((pNext.x - pCurr.x) / len2) * radius);
    const by = roundSvgCoord(pCurr.y + ((pNext.y - pCurr.y) / len2) * radius);
    commands.push(`L ${ax} ${ay} Q ${pCurr.x} ${pCurr.y} ${bx} ${by}`);
    sampledForLabel.push(
      { x: ax, y: ay },
      {
        x: roundSvgCoord(0.25 * ax + 0.5 * pCurr.x + 0.25 * bx),
        y: roundSvgCoord(0.25 * ay + 0.5 * pCurr.y + 0.25 * by),
      },
      { x: bx, y: by },
    );
  }

  commands.push(`L ${endPt.x} ${endPt.y}`);
  sampledForLabel.push(endPt);

  return {
    d: commands.join(' '),
    labelPoint: computePolylineMidpointPoint(sampledForLabel),
  };
}

export function buildSmoothEdgePath(args: {
  readonly edge: LayoutEdge;
  readonly sourceNode: LayoutNode;
  readonly targetNode: LayoutNode;
  readonly direction: LayoutDirection;
  readonly portOffsetOut: number;
  readonly portOffsetIn: number;
}): { readonly d: string; readonly labelPoint: LayoutPoint } {
  const { edge, sourceNode, targetNode, direction, portOffsetOut, portOffsetIn } = args;
  const assignment = determinePortSides(sourceNode, targetNode, direction);
  const start = computePortAnchor(sourceNode, assignment.outSide, portOffsetOut);
  const end = computePortAnchor(targetNode, assignment.inSide, portOffsetIn);

  if (
    shouldUseRoundedElkPath({
      elkPoints: edge.points,
      start,
      end,
      assignment,
      direction,
    })
  ) {
    const rounded = buildRoundedWaypointPath({
      start,
      end,
      elkPoints: edge.points,
      outSide: assignment.outSide,
      inSide: assignment.inSide,
    });
    if (rounded !== undefined) {
      return rounded;
    }
  }

  const horizontalPorts =
    (assignment.outSide === 'left' || assignment.outSide === 'right') &&
    (assignment.inSide === 'left' || assignment.inSide === 'right');

  let cx1: number;
  let cy1: number;
  let cx2: number;
  let cy2: number;

  if (horizontalPorts) {
    const dx = Math.abs(end.x - start.x);
    const handle = Math.max(44, Math.min(180, dx * 0.48));
    const dirOut = assignment.outSide === 'right' ? 1 : -1;
    const dirIn = assignment.inSide === 'left' ? -1 : 1;
    const bow =
      assignment.sameAxisBand && Math.abs(end.y - start.y) < 24
        ? Math.max(22, Math.min(48, dx * 0.25))
        : 0;
    cx1 = roundSvgCoord(start.x + dirOut * handle);
    cy1 = roundSvgCoord(start.y - bow);
    cx2 = roundSvgCoord(end.x + dirIn * handle);
    cy2 = roundSvgCoord(end.y - bow);
  } else {
    const dy = Math.abs(end.y - start.y);
    const handle = Math.max(44, Math.min(180, dy * 0.48));
    const dirOut = assignment.outSide === 'bottom' ? 1 : -1;
    const dirIn = assignment.inSide === 'top' ? -1 : 1;
    const bow =
      assignment.sameAxisBand && Math.abs(end.x - start.x) < 24
        ? Math.max(22, Math.min(48, dy * 0.25))
        : 0;
    cx1 = roundSvgCoord(start.x + bow);
    cy1 = roundSvgCoord(start.y + dirOut * handle);
    cx2 = roundSvgCoord(end.x + bow);
    cy2 = roundSvgCoord(end.y + dirIn * handle);
  }

  const labelPoint: LayoutPoint = {
    x: roundSvgCoord(0.125 * start.x + 0.375 * cx1 + 0.375 * cx2 + 0.125 * end.x),
    y: roundSvgCoord(0.125 * start.y + 0.375 * cy1 + 0.375 * cy2 + 0.125 * end.y),
  };

  return {
    d: `M ${start.x} ${start.y} C ${cx1} ${cy1}, ${cx2} ${cy2}, ${end.x} ${end.y}`,
    labelPoint,
  };
}

interface PortAttachment {
  readonly edgeId: string;
  readonly isOut: boolean;
  readonly peerCoord: number;
}

function computeEdgePortOffsets(args: {
  readonly edges: readonly LayoutEdge[];
  readonly layoutNodeById: ReadonlyMap<NodeId, LayoutNode>;
  readonly direction: LayoutDirection;
}): {
  readonly outByEdgeId: ReadonlyMap<string, number>;
  readonly inByEdgeId: ReadonlyMap<string, number>;
} {
  const buckets = new Map<string, { readonly node: LayoutNode; readonly side: PortSide; readonly items: PortAttachment[] }>();

  const pushAttachment = (node: LayoutNode, side: PortSide, item: PortAttachment): void => {
    const key = `${node.id}:${side}`;
    const existing = buckets.get(key);
    if (existing !== undefined) {
      existing.items.push(item);
    } else {
      buckets.set(key, { node, side, items: [item] });
    }
  };

  for (const edge of args.edges) {
    const sourceNode = args.layoutNodeById.get(edge.source);
    const targetNode = args.layoutNodeById.get(edge.target);
    if (sourceNode === undefined || targetNode === undefined) continue;
    const { outSide, inSide } = determinePortSides(sourceNode, targetNode, args.direction);
    const targetPeerCoord =
      outSide === 'left' || outSide === 'right'
        ? targetNode.y + targetNode.height / 2
        : targetNode.x + targetNode.width / 2;
    const sourcePeerCoord =
      inSide === 'left' || inSide === 'right'
        ? sourceNode.y + sourceNode.height / 2
        : sourceNode.x + sourceNode.width / 2;

    pushAttachment(sourceNode, outSide, { edgeId: edge.id, isOut: true, peerCoord: targetPeerCoord });
    pushAttachment(targetNode, inSide, { edgeId: edge.id, isOut: false, peerCoord: sourcePeerCoord });
  }

  const outByEdgeId = new Map<string, number>();
  const inByEdgeId = new Map<string, number>();

  for (const bucket of buckets.values()) {
    const count = bucket.items.length;
    if (count <= 1) {
      const only = bucket.items[0];
      if (only !== undefined) {
        (only.isOut ? outByEdgeId : inByEdgeId).set(only.edgeId, 0);
      }
      continue;
    }

    bucket.items.sort((a, b) => {
      if (a.peerCoord !== b.peerCoord) return a.peerCoord - b.peerCoord;
      if (a.edgeId < b.edgeId) return -1;
      if (a.edgeId > b.edgeId) return 1;
      return 0;
    });

    const sideLen =
      bucket.side === 'left' || bucket.side === 'right' ? bucket.node.height : bucket.node.width;
    const maxSpan = sideLen * 0.56;
    const step = Math.min(18, maxSpan / (count - 1));
    for (let i = 0; i < count; i += 1) {
      const item = bucket.items[i];
      if (item === undefined) continue;
      const offset = roundSvgCoord((i - (count - 1) / 2) * step);
      (item.isOut ? outByEdgeId : inByEdgeId).set(item.edgeId, offset);
    }
  }

  return { outByEdgeId, inByEdgeId };
}

function resolveEdgeLabel(edge: ViewerEdge): string | undefined {
  if (edge.label !== undefined && edge.label.trim().length > 0) {
    return edge.label;
  }
  if (edge.kind === 'uses-fact' && edge.section !== undefined) {
    return `#${edge.section}`;
  }
  if (edge.kind === 'specializes') {
    return edge.exact === true ? 'exact' : 'approx';
  }
  if (edge.kind === 'equiv') {
    return edge.verified === true ? 'equiv' : 'equiv?';
  }
  return undefined;
}

function renderSvgMarkers(): string {
  return ALL_EDGE_KINDS.map((kind) => {
    const color = EDGE_LEGEND_META[kind].colorVar;
    return `<marker id="arrow-${kind}" viewBox="0 0 10 10" refX="8.5" refY="5" markerWidth="6.5" markerHeight="6.5" orient="auto-start-reverse"><path d="M 1 1.5 L 9 5 L 1 8.5 z" fill="${color}"/></marker>`;
  }).join('');
}

function renderSvgEdge(args: {
  readonly layoutEdge: LayoutEdge;
  readonly edge: ViewerEdge;
  readonly sourceNode: LayoutNode;
  readonly targetNode: LayoutNode;
  readonly direction: LayoutDirection;
  readonly portOffsetOut: number;
  readonly portOffsetIn: number;
}): string {
  const { layoutEdge, edge, sourceNode, targetNode, direction, portOffsetOut, portOffsetIn } = args;
  const smooth = buildSmoothEdgePath({
    edge: layoutEdge,
    sourceNode,
    targetNode,
    direction,
    portOffsetOut,
    portOffsetIn,
  });
  const exactAttr = edge.exact !== undefined ? ` data-exact="${String(edge.exact)}"` : '';
  const verifiedAttr = edge.verified !== undefined ? ` data-verified="${String(edge.verified)}"` : '';
  const startMarker = edge.kind === 'equiv' ? ` marker-start="url(#arrow-equiv)"` : '';
  const label = resolveEdgeLabel(edge);
  const labelSvg =
    label !== undefined
      ? `<text class="edge-label" x="${smooth.labelPoint.x}" y="${smooth.labelPoint.y}">${escapeHtml(label)}</text>`
      : '';
  return `<g class="edge edge-${edge.kind}" data-edge-id="${escapeHtml(edge.id)}" data-edge-kind="${edge.kind}" data-source="${escapeHtml(edge.source)}" data-target="${escapeHtml(edge.target)}"${exactAttr}${verifiedAttr}><path class="edge-path" d="${smooth.d}" marker-end="url(#arrow-${edge.kind})"${startMarker}/>${labelSvg}</g>`;
}

function renderNodeCard(node: EmbeddedNode, isConflicted: boolean): string {
  const conflictClass = isConflicted ? ' has-conflict' : '';
  const statusTitle =
    node.directStatus !== node.effectiveStatus
      ? ` title="direct: ${escapeHtml(node.directStatus)} -> effective: ${escapeHtml(node.effectiveStatus)}"`
      : '';
  const footParts: string[] = [];
  if (node.readiness !== undefined && shouldShowReadinessOnCard(node)) {
    footParts.push(`<span class="readiness-pill">${escapeHtml(node.readiness)}</span>`);
  }
  if (node.blockingNeeds.length > 0) {
    footParts.push(`<span class="node-blocking">blocked: ${escapeHtml(node.blockingNeeds.join(', '))}</span>`);
  }
  if (isConflicted) {
    footParts.push('<span class="status-pill status-refuted">conflict</span>');
  }
  const footHtml = footParts.length > 0 ? `<div class="node-foot">${footParts.join('')}</div>` : '';

  return [
    `<article class="node-card kind-${node.kind} node-kind-${node.kind} status-${node.effectiveStatus} node-status-${node.effectiveStatus}${conflictClass}" data-node-id="${escapeHtml(node.id)}" data-kind="${node.kind}" data-status="${node.effectiveStatus}" data-direct-status="${node.directStatus}" tabindex="0" style="left:${node.x}px;top:${node.y}px;width:${node.width}px;min-height:${node.height}px">`,
    `<div class="node-head"><span class="node-id">${escapeHtml(node.id)}</span><span class="kind-badge">${node.kind}</span><span class="status-pill status-${node.effectiveStatus}"${statusTitle}>${node.effectiveStatus}</span></div>`,
    `<div class="node-statement">${node.statementHtml}</div>`,
    footHtml,
    '</article>',
  ].join('');
}

function renderLegend(): string {
  const rows = ALL_EDGE_KINDS.map((kind) => {
    const meta = EDGE_LEGEND_META[kind];
    const dashAttr = meta.dash !== undefined ? ` stroke-dasharray="${meta.dash}"` : '';
    return `<div class="legend-row"><svg width="32" height="10" aria-hidden="true"><line x1="1" y1="5" x2="31" y2="5" stroke="${meta.colorVar}" stroke-width="2.2"${dashAttr}/></svg><span>${meta.label}</span></div>`;
  }).join('');
  return `<aside class="legend" id="pm-legend"><div class="legend-title">Edge Legend</div>${rows}</aside>`;
}

function renderConflictBanner(conflicts: readonly EpistemicConflict[]): string {
  if (conflicts.length === 0) {
    return '';
  }
  const items = conflicts
    .map((c) => {
      const a = formatPropagationOrigin(c.sources[0]);
      const b = formatPropagationOrigin(c.sources[1]);
      return `<button class="conflict-jump" data-jump-node="${escapeHtml(c.nodeId)}">${escapeHtml(c.nodeId)}</button><span>(${escapeHtml(a)} vs ${escapeHtml(b)})</span>`;
    })
    .join(' ');
  return `<div class="conflict-banner" role="alert"><strong>Epistemic conflict (${conflicts.length}):</strong> ${items}</div>`;
}

export async function renderOfflineViewerHtml(args: RenderOfflineViewerOptions): Promise<string> {
  const [layout, katexCss] = await Promise.all([
    layoutViewerGraph({
      graph: args.graph,
      ...(args.direction !== undefined ? { direction: args.direction } : {}),
    }),
    loadInlinedKatexCss(),
  ]);

  const nodeById = new Map(args.graph.nodes.map((n) => [n.id, n]));
  const edgeById = new Map(args.graph.edges.map((e) => [e.id, e]));
  const conflictIds = new Set(args.graph.conflicts.map((c) => c.nodeId));

  const embeddedNodes = await Promise.all(
    layout.nodes.map((ln) => {
      const node = nodeById.get(ln.id);
      if (node === undefined) {
        return undefined;
      }
      return buildEmbeddedNode({
        node,
        x: ln.x,
        y: ln.y,
        width: ln.width,
        height: ln.height,
        isolated: ln.isolated,
        ...(args.rootDir !== undefined ? { rootDir: args.rootDir } : {}),
      });
    }),
  );
  const nodes = embeddedNodes.filter((n): n is EmbeddedNode => n !== undefined);

  const isolatedSvg =
    layout.isolatedGroup !== undefined
      ? `<g class="isolated-group"><rect x="${layout.isolatedGroup.x}" y="${layout.isolatedGroup.y}" width="${layout.isolatedGroup.width}" height="${layout.isolatedGroup.height}"/><text x="${layout.isolatedGroup.x + 14}" y="${layout.isolatedGroup.y + 24}">${escapeHtml(layout.isolatedGroup.label)}</text></g>`
      : '';

  const layoutNodeById = new Map<NodeId, LayoutNode>(layout.nodes.map((ln) => [ln.id, ln]));
  const portOffsets = computeEdgePortOffsets({
    edges: layout.edges,
    layoutNodeById,
    direction: layout.direction,
  });

  const edgesSvg = layout.edges
    .map((le) => {
      const edge = edgeById.get(le.id);
      const sourceNode = layoutNodeById.get(le.source);
      const targetNode = layoutNodeById.get(le.target);
      if (edge === undefined || sourceNode === undefined || targetNode === undefined) {
        return '';
      }
      return renderSvgEdge({
        layoutEdge: le,
        edge,
        sourceNode,
        targetNode,
        direction: layout.direction,
        portOffsetOut: portOffsets.outByEdgeId.get(le.id) ?? 0,
        portOffsetIn: portOffsets.inByEdgeId.get(le.id) ?? 0,
      });
    })
    .join('');

  const cardsHtml =
    nodes.length > 0
      ? nodes.map((n) => renderNodeCard(n, conflictIds.has(n.id))).join('')
      : '<div class="empty-state">No proof nodes in this workspace yet.</div>';

  const goalScopes = args.graph.goalScopes ?? deriveGoalScopesFallback(args.graph);

  const payload: ViewerPayload = {
    workspaceName: args.graph.workspaceName,
    ...(args.graph.rootGoal !== undefined ? { rootGoal: args.graph.rootGoal } : {}),
    generatedAt: args.graph.generatedAt,
    canvasWidth: layout.width,
    canvasHeight: layout.height,
    nodes,
    edges: args.graph.edges,
    conflicts: args.graph.conflicts,
    goalScopes,
  };

  const kindChips = NODE_KINDS.map((k) => `<button class="chip" data-filter-kind="${k}">${k}</button>`).join('');
  const statusChips = EPISTEMIC_STATUSES.map(
    (s) => `<button class="chip" data-filter-status="${s}">${s}</button>`,
  ).join('');
  const rootGoalPill =
    args.graph.rootGoal !== undefined
      ? `<button class="meta-pill" data-jump-node="${escapeHtml(args.graph.rootGoal)}">root: ${escapeHtml(args.graph.rootGoal)}</button>`
      : '';
  const goalSwitcherHtml = renderGoalSwitcher(args.graph.nodes);

  return [
    '<!DOCTYPE html>',
    '<html lang="en" data-theme="dark">',
    '<head>',
    '<meta charset="utf-8">',
    '<meta name="viewport" content="width=device-width, initial-scale=1">',
    `<title>${escapeHtml(args.graph.workspaceName)} - Proof Map</title>`,
    `<style id="katex-css">${katexCss}</style>`,
    `<style id="viewer-css">${VIEWER_CSS}</style>`,
    '</head>',
    '<body>',
    '<div class="app">',
    `<header class="topbar"><div class="brand"><span>${escapeHtml(args.graph.workspaceName)}</span><span class="meta-pill">${nodes.length} nodes · ${args.graph.edges.length} edges</span>${rootGoalPill}</div>${goalSwitcherHtml}<input id="pm-search" class="search-input" type="search" placeholder="Search id, statement, notes..." aria-label="Search nodes"><button id="pm-fit" class="btn" type="button">Fit</button><button id="pm-reset" class="btn" type="button">Reset</button><button id="pm-legend-toggle" class="btn" type="button">Legend</button><button id="pm-theme-toggle" class="btn" type="button">Theme</button></header>`,
    `<div class="filterbar"><div class="filter-group">${kindChips}</div><div class="filter-sep"></div><div class="filter-group">${statusChips}</div></div>`,
    renderConflictBanner(args.graph.conflicts),
    '<main class="stage" id="pm-stage">',
    `<div class="viewport" id="pm-viewport">`,
    `<svg class="edges-layer" width="${layout.width}" height="${layout.height}" viewBox="0 0 ${layout.width} ${layout.height}"><defs>${renderSvgMarkers()}</defs>${isolatedSvg}${edgesSvg}</svg>`,
    `<div class="nodes-layer" style="width:${layout.width}px;height:${layout.height}px">${cardsHtml}</div>`,
    '</div>',
    renderLegend(),
    '<aside class="drawer" id="pm-drawer" aria-hidden="true"><div class="drawer-head"><div id="pm-drawer-title"></div><button id="pm-drawer-close" class="btn drawer-close" type="button">Close</button></div><div class="drawer-body" id="pm-drawer-body"></div></aside>',
    '</main>',
    '</div>',
    `<script id="proof-map-data" type="application/json">${escapeJsonForHtmlScript(payload)}</script>`,
    `<script>${VIEWER_CLIENT_JS}</script>`,
    '</body>',
    '</html>',
  ].join('\n');
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const { code } = err;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

export async function writeOfflineViewerHtml(args: WriteOfflineViewerOptions): Promise<WriteOfflineViewerResult> {
  const targetPath = args.outputPath ?? path.join(args.rootDir, '.proof-map', 'generated', 'index.html');
  const html = await renderOfflineViewerHtml({
    graph: args.graph,
    rootDir: args.rootDir,
    ...(args.direction !== undefined ? { direction: args.direction } : {}),
  });
  const bytes = Buffer.from(html, 'utf8');
  const dir = path.dirname(targetPath);
  await fs.mkdir(dir, { recursive: true });

  const tmpPath = path.join(dir, `.proof-map-viewer-${process.pid}-${randomUUID()}.tmp`);
  await fs.writeFile(tmpPath, bytes);
  try {
    for (let attempt = 0; ; attempt += 1) {
      try {
        await fs.rename(tmpPath, targetPath);
        break;
      } catch (err) {
        const code = getErrnoCode(err);
        if (attempt < 3 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
          await new Promise((resolve) => setTimeout(resolve, 15 * (attempt + 1)));
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }

  return {
    outputPath: targetPath,
    bytes: bytes.byteLength,
  };
}
