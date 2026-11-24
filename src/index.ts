export * from './domain/types.js';
export { buildProofGraph, isAttemptNode, isClaimNode, isFactNode } from './domain/index-graph.js';
export { validateGraphInvariants } from './domain/invariants.js';
export { diffPropagation, propagateGraph } from './domain/propagate.js';
export {
  type PathStep,
  type ProvedSpecializationMatch,
  type SiblingDeadEnd,
  findNearestProvedSpecializations,
  findPathsBetween,
  findSiblingDeadEnds,
  projectL0Brief,
  projectL1Brief,
  projectViewerGraph,
} from './domain/projection.js';
export {
  parseConfigYaml,
  parseNodeMarkdown,
  serializeConfigYaml,
  serializeNodeMarkdown,
} from './storage/codec.js';
export {
  type NodePatch,
  type TransactContext,
  WorkspaceStore,
  discoverWorkspaceRoot,
  initWorkspaceDir,
  parseFactRef,
  parseMarkdownSections,
  scanNodeWorkspaceFiles,
} from './storage/index.js';
export {
  type CanonicalizedEquivRecord,
  type MutableEdgeKind,
  type OnCommitHook,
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
} from './engine/operations.js';
export {
  type IsolatedGroupBox,
  type LayoutDirection,
  type LayoutEdge,
  type LayoutNode,
  type LayoutPoint,
  type LayoutResult,
  type RenderOfflineViewerOptions,
  type WriteOfflineViewerOptions,
  type WriteOfflineViewerResult,
  layoutViewerGraph,
  loadInlinedKatexCss,
  renderInlineMath,
  renderMathMarkdown,
  renderOfflineViewerHtml,
  writeOfflineViewerHtml,
} from './viewer/index.js';
export {
  type FlagSpec,
  type GlobalOptions,
  type ParsedCommandHead,
  type ParsedResource,
  SUBRESOURCE_NAMES,
  type SubResourceName,
  formatResourcePath,
  parseCommandHead,
  parseResourcePath,
} from './cli/args.js';
export { RESOURCE_REGISTRY, dispatchCommand } from './cli/registry.js';
export { classifyExitCode, runCli } from './cli/main.js';
