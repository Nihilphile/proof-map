import elkModule, { type ElkEdgeSection, type ElkExtendedEdge, type ElkNode } from 'elkjs';
import {
  type NodeId,
  type NodeKind,
  type ViewerEdge,
  type ViewerEdgeKind,
  type ViewerGraph,
  type ViewerNode,
  compareNodeId,
} from '../domain/types.js';

export type LayoutDirection = 'DOWN' | 'RIGHT';

export interface LayoutPoint {
  readonly x: number;
  readonly y: number;
}

export interface LayoutNode {
  readonly id: NodeId;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly isolated: boolean;
}

export interface LayoutEdge {
  readonly id: string;
  readonly kind: ViewerEdgeKind;
  readonly source: NodeId;
  readonly target: NodeId;
  readonly points: readonly LayoutPoint[];
  readonly labelPoint: LayoutPoint;
}

export interface IsolatedGroupBox {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly label: string;
  readonly count: number;
}

export interface LayoutResult {
  readonly direction: LayoutDirection;
  readonly width: number;
  readonly height: number;
  readonly nodes: readonly LayoutNode[];
  readonly edges: readonly LayoutEdge[];
  readonly isolatedGroup?: IsolatedGroupBox;
}

interface CardDimensions {
  readonly width: number;
  readonly height: number;
}

interface NodeSizeSpec {
  readonly width: number;
  readonly minHeight: number;
  readonly maxHeight: number;
  readonly charsPerLine: number;
}

const NODE_SIZE_SPEC: Readonly<Record<NodeKind, NodeSizeSpec>> = {
  goal: { width: 300, minHeight: 112, maxHeight: 184, charsPerLine: 34 },
  lemma: { width: 288, minHeight: 106, maxHeight: 176, charsPerLine: 33 },
  fact: { width: 280, minHeight: 100, maxHeight: 168, charsPerLine: 32 },
  experiment: { width: 268, minHeight: 100, maxHeight: 164, charsPerLine: 30 },
  attempt: { width: 248, minHeight: 94, maxHeight: 156, charsPerLine: 27 },
};

const CANVAS_PADDING = 36;
const ISOLATED_GROUP_GAP = 48;
const ISOLATED_PAD_X = 24;
const ISOLATED_PAD_TOP = 44;
const ISOLATED_PAD_BOTTOM = 24;
const ISOLATED_CELL_GAP_X = 28;
const ISOLATED_CELL_GAP_Y = 24;

function compareStrings(a: string, b: string): number {
  if (a < b) return -1;
  if (a > b) return 1;
  return 0;
}

function estimateStatementVisualLength(statement: string): number {
  const withoutMacroBackslashes = statement.replace(/\\[A-Za-z]+/g, 'XX');
  return withoutMacroBackslashes.replace(/\s+/g, ' ').trim().length;
}

function computeNodeCardSize(node: ViewerNode): CardDimensions {
  const spec = NODE_SIZE_SPEC[node.kind];
  const visualLen = estimateStatementVisualLength(node.statement);
  const estimatedLines = Math.max(1, Math.min(4, Math.ceil(visualLen / spec.charsPerLine)));
  const chromeHeight = 62;
  const textHeight = estimatedLines * 19;
  const extraFooter =
    (node.outcome !== undefined && node.outcome.trim().length > 0 ? 18 : 0) +
    (node.blockingNeeds.length > 0 ? 16 : 0);
  const rawHeight = chromeHeight + textHeight + extraFooter;
  const height = Math.max(spec.minHeight, Math.min(spec.maxHeight, rawHeight));
  return { width: spec.width, height };
}

function roundCoord(value: number): number {
  return Number.isFinite(value) ? Math.round(value * 100) / 100 : 0;
}

function dedupeConsecutivePoints(points: readonly LayoutPoint[]): readonly LayoutPoint[] {
  const result: LayoutPoint[] = [];
  for (const pt of points) {
    const prev = result[result.length - 1];
    if (prev !== undefined && prev.x === pt.x && prev.y === pt.y) {
      continue;
    }
    result.push(pt);
  }
  return result;
}

function extractPointsFromSections(sections: readonly ElkEdgeSection[] | undefined): readonly LayoutPoint[] {
  if (sections === undefined || sections.length === 0) {
    return [];
  }
  const raw: LayoutPoint[] = [];
  for (const section of sections) {
    raw.push({ x: roundCoord(section.startPoint.x), y: roundCoord(section.startPoint.y) });
    if (section.bendPoints !== undefined) {
      for (const bend of section.bendPoints) {
        raw.push({ x: roundCoord(bend.x), y: roundCoord(bend.y) });
      }
    }
    raw.push({ x: roundCoord(section.endPoint.x), y: roundCoord(section.endPoint.y) });
  }
  return dedupeConsecutivePoints(raw);
}

function computeFallbackPoints(source: LayoutNode, target: LayoutNode): readonly LayoutPoint[] {
  const sx = roundCoord(source.x + source.width / 2);
  const sy = roundCoord(source.y + source.height / 2);
  const tx = roundCoord(target.x + target.width / 2);
  const ty = roundCoord(target.y + target.height / 2);
  return [
    { x: sx, y: sy },
    { x: tx, y: ty },
  ];
}

function computePolylineMidpoint(points: readonly LayoutPoint[]): LayoutPoint {
  const first = points[0];
  if (first === undefined) {
    return { x: 0, y: 0 };
  }
  if (points.length === 1) {
    return first;
  }

  let totalLength = 0;
  const segmentLengths: number[] = [];
  for (let i = 0; i < points.length - 1; i += 1) {
    const a = points[i];
    const b = points[i + 1];
    if (a === undefined || b === undefined) {
      continue;
    }
    const len = Math.hypot(b.x - a.x, b.y - a.y);
    segmentLengths.push(len);
    totalLength += len;
  }

  if (totalLength === 0) {
    return first;
  }

  const targetDist = totalLength / 2;
  let accumulated = 0;
  for (let i = 0; i < segmentLengths.length; i += 1) {
    const segLen = segmentLengths[i] ?? 0;
    const a = points[i];
    const b = points[i + 1];
    if (a === undefined || b === undefined) {
      continue;
    }
    if (accumulated + segLen >= targetDist && segLen > 0) {
      const ratio = (targetDist - accumulated) / segLen;
      return {
        x: roundCoord(a.x + (b.x - a.x) * ratio),
        y: roundCoord(a.y + (b.y - a.y) * ratio),
      };
    }
    accumulated += segLen;
  }

  return points[points.length - 1] ?? first;
}

function layoutIsolatedNodes(args: {
  readonly nodes: readonly ViewerNode[];
  readonly startY: number;
  readonly dimensionsById: ReadonlyMap<NodeId, CardDimensions>;
}): {
  readonly layoutNodes: readonly LayoutNode[];
  readonly group: IsolatedGroupBox;
} {
  const { nodes, startY, dimensionsById } = args;
  const count = nodes.length;
  const cols = count <= 1 ? 1 : Math.min(count, Math.max(2, Math.min(4, Math.ceil(Math.sqrt(count)))));
  const rows = Math.ceil(count / cols);

  const colWidths = new Array<number>(cols).fill(0);
  const rowHeights = new Array<number>(rows).fill(0);

  for (let idx = 0; idx < count; idx += 1) {
    const node = nodes[idx];
    if (node === undefined) continue;
    const dims = dimensionsById.get(node.id) ?? computeNodeCardSize(node);
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    colWidths[col] = Math.max(colWidths[col] ?? 0, dims.width);
    rowHeights[row] = Math.max(rowHeights[row] ?? 0, dims.height);
  }

  const colOffsets: number[] = [];
  let cursorX = CANVAS_PADDING + ISOLATED_PAD_X;
  for (let col = 0; col < cols; col += 1) {
    colOffsets.push(cursorX);
    cursorX += (colWidths[col] ?? 0) + ISOLATED_CELL_GAP_X;
  }

  const rowOffsets: number[] = [];
  let cursorY = startY + ISOLATED_PAD_TOP;
  for (let row = 0; row < rows; row += 1) {
    rowOffsets.push(cursorY);
    cursorY += (rowHeights[row] ?? 0) + ISOLATED_CELL_GAP_Y;
  }

  const layoutNodes: LayoutNode[] = [];
  for (let idx = 0; idx < count; idx += 1) {
    const node = nodes[idx];
    if (node === undefined) continue;
    const dims = dimensionsById.get(node.id) ?? computeNodeCardSize(node);
    const col = idx % cols;
    const row = Math.floor(idx / cols);
    const colWidth = colWidths[col] ?? dims.width;
    const cellX = (colOffsets[col] ?? CANVAS_PADDING + ISOLATED_PAD_X) + Math.floor((colWidth - dims.width) / 2);
    const cellY = rowOffsets[row] ?? startY + ISOLATED_PAD_TOP;
    layoutNodes.push({
      id: node.id,
      x: roundCoord(cellX),
      y: roundCoord(cellY),
      width: dims.width,
      height: dims.height,
      isolated: true,
    });
  }

  const innerWidth =
    colWidths.reduce((sum, w) => sum + w, 0) + Math.max(0, cols - 1) * ISOLATED_CELL_GAP_X;
  const innerHeight =
    rowHeights.reduce((sum, h) => sum + h, 0) + Math.max(0, rows - 1) * ISOLATED_CELL_GAP_Y;

  const groupWidth = Math.max(240, innerWidth + ISOLATED_PAD_X * 2);
  const groupHeight = innerHeight + ISOLATED_PAD_TOP + ISOLATED_PAD_BOTTOM;

  return {
    layoutNodes,
    group: {
      x: CANVAS_PADDING,
      y: roundCoord(startY),
      width: roundCoord(groupWidth),
      height: roundCoord(groupHeight),
      label: count === 1 ? 'Isolated Node (1)' : `Isolated Nodes (${count})`,
      count,
    },
  };
}

export async function layoutViewerGraph(args: {
  readonly graph: ViewerGraph;
  readonly direction?: LayoutDirection;
}): Promise<LayoutResult> {
  const direction: LayoutDirection = args.direction ?? 'DOWN';
  const sortedNodes = [...args.graph.nodes].sort((a, b) => compareNodeId(a.id, b.id));

  if (sortedNodes.length === 0) {
    return {
      direction,
      width: 0,
      height: 0,
      nodes: [],
      edges: [],
    };
  }

  const nodeById = new Map<string, ViewerNode>();
  const dimensionsById = new Map<NodeId, CardDimensions>();
  for (const node of sortedNodes) {
    nodeById.set(node.id, node);
    dimensionsById.set(node.id, computeNodeCardSize(node));
  }

  const validEdges = [...args.graph.edges]
    .filter((edge) => nodeById.has(edge.source) && nodeById.has(edge.target) && edge.source !== edge.target)
    .sort((a, b) => compareStrings(a.id, b.id));

  const connectedIds = new Set<NodeId>();
  for (const edge of validEdges) {
    connectedIds.add(edge.source);
    connectedIds.add(edge.target);
  }

  const connectedNodes = sortedNodes.filter((node) => connectedIds.has(node.id));
  const isolatedNodes = sortedNodes.filter((node) => !connectedIds.has(node.id));

  const layoutNodesById = new Map<NodeId, LayoutNode>();
  const layoutEdges: LayoutEdge[] = [];
  let connectedWidth = 0;
  let connectedHeight = 0;

  if (connectedNodes.length > 0) {
    const elk = new elkModule.default();
    const elkEdgeToViewerEdge = new Map<string, ViewerEdge>();
    const elkEdges: ElkExtendedEdge[] = validEdges.map((edge, idx) => {
      const elkEdgeId = `elk-edge-${idx}`;
      elkEdgeToViewerEdge.set(elkEdgeId, edge);
      return {
        id: elkEdgeId,
        sources: [edge.source],
        targets: [edge.target],
      };
    });

    const elkChildren: ElkNode[] = connectedNodes.map((node) => {
      const dims = dimensionsById.get(node.id) ?? computeNodeCardSize(node);
      return {
        id: node.id,
        width: dims.width,
        height: dims.height,
      };
    });

    const elkGraph = {
      id: 'proof-map-root',
      layoutOptions: {
        'elk.algorithm': 'layered',
        'elk.direction': direction,
        'elk.edgeRouting': 'ORTHOGONAL',
        'elk.randomSeed': '23',
        'elk.layered.cycleBreaking.strategy': 'GREEDY',
        'elk.layered.crossingMinimization.strategy': 'LAYER_SWEEP',
        'elk.layered.nodePlacement.strategy': 'BRANDES_KOEPF',
        'elk.spacing.nodeNode': '42',
        'elk.layered.spacing.nodeNodeBetweenLayers': '68',
        'elk.spacing.edgeNode': '24',
        'elk.spacing.edgeEdge': '18',
        'elk.padding': `[top=${CANVAS_PADDING},left=${CANVAS_PADDING},bottom=${CANVAS_PADDING},right=${CANVAS_PADDING}]`,
      },
      children: elkChildren,
      edges: elkEdges,
    };

    const laidOut: ElkNode = await elk.layout(elkGraph);

    for (const child of laidOut.children ?? []) {
      const viewerNode = nodeById.get(child.id);
      if (viewerNode === undefined) continue;
      const fallbackDims = dimensionsById.get(viewerNode.id) ?? computeNodeCardSize(viewerNode);
      const x = roundCoord(child.x ?? CANVAS_PADDING);
      const y = roundCoord(child.y ?? CANVAS_PADDING);
      const width = roundCoord(child.width ?? fallbackDims.width);
      const height = roundCoord(child.height ?? fallbackDims.height);
      layoutNodesById.set(viewerNode.id, {
        id: viewerNode.id,
        x,
        y,
        width,
        height,
        isolated: false,
      });
      connectedWidth = Math.max(connectedWidth, x + width + CANVAS_PADDING);
      connectedHeight = Math.max(connectedHeight, y + height + CANVAS_PADDING);
    }

    if (laidOut.width !== undefined && Number.isFinite(laidOut.width)) {
      connectedWidth = Math.max(connectedWidth, roundCoord(laidOut.width));
    }
    if (laidOut.height !== undefined && Number.isFinite(laidOut.height)) {
      connectedHeight = Math.max(connectedHeight, roundCoord(laidOut.height));
    }

    const routedEdges = laidOut.edges ?? [];
    for (const elkEdge of routedEdges) {
      const viewerEdge = elkEdgeToViewerEdge.get(elkEdge.id);
      if (viewerEdge === undefined) continue;
      const sourceLayout = layoutNodesById.get(viewerEdge.source);
      const targetLayout = layoutNodesById.get(viewerEdge.target);
      if (sourceLayout === undefined || targetLayout === undefined) continue;

      const extracted = extractPointsFromSections(elkEdge.sections);
      const points = extracted.length >= 2 ? extracted : computeFallbackPoints(sourceLayout, targetLayout);
      const labelPoint = computePolylineMidpoint(points);

      for (const pt of points) {
        connectedWidth = Math.max(connectedWidth, roundCoord(pt.x + CANVAS_PADDING));
        connectedHeight = Math.max(connectedHeight, roundCoord(pt.y + CANVAS_PADDING));
      }

      layoutEdges.push({
        id: viewerEdge.id,
        kind: viewerEdge.kind,
        source: viewerEdge.source,
        target: viewerEdge.target,
        points,
        labelPoint,
      });
    }
  }

  let isolatedGroup: IsolatedGroupBox | undefined;
  let totalWidth = connectedWidth;
  let totalHeight = connectedHeight;

  if (isolatedNodes.length > 0) {
    const startY = connectedNodes.length > 0 ? connectedHeight + ISOLATED_GROUP_GAP : CANVAS_PADDING;
    const isolatedResult = layoutIsolatedNodes({
      nodes: isolatedNodes,
      startY,
      dimensionsById,
    });
    for (const node of isolatedResult.layoutNodes) {
      layoutNodesById.set(node.id, node);
    }
    isolatedGroup = isolatedResult.group;
    totalWidth = Math.max(totalWidth, roundCoord(isolatedGroup.x + isolatedGroup.width + CANVAS_PADDING));
    totalHeight = Math.max(totalHeight, roundCoord(isolatedGroup.y + isolatedGroup.height + CANVAS_PADDING));
  }

  const orderedLayoutNodes = sortedNodes
    .map((node) => layoutNodesById.get(node.id))
    .filter((node): node is LayoutNode => node !== undefined);

  const result: LayoutResult = {
    direction,
    width: roundCoord(totalWidth),
    height: roundCoord(totalHeight),
    nodes: orderedLayoutNodes,
    edges: layoutEdges,
    ...(isolatedGroup !== undefined ? { isolatedGroup } : {}),
  };
  return result;
}
