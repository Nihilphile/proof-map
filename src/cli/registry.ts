import { isClaimNode } from '../domain/index-graph.js';
import {
  CLAIM_KINDS,
  DEFAULT_NODES_DIR,
  NODE_KINDS,
  type NodeId,
  type NodeKind,
  ProofMapError,
  type ProofNode,
  type SectionSlug,
} from '../domain/types.js';
import type { WorkspaceStore } from '../storage/index.js';
import {
  type ActionContext,
  type ActionOutput,
  requireStore,
  runApply,
  runBuild,
  runInit,
  runNodeBrief,
  runNodeEdit,
  runNodeRemove,
  runNodeResolve,
  runNodeShow,
  runPath,
  runReconcile,
  runRootAdd,
  runRootBrief,
  runRootList,
  runSectionShow,
  runValidate,
} from './actions.js';
import {
  type FlagSpec,
  type ParsedCommandHead,
  SUBRESOURCE_NAMES,
  type SubResourceName,
  formatResourcePath,
  parseActionArgs,
} from './args.js';
import {
  type DescribeActionEntry,
  type DescribeSubResourceEntry,
  formatDescribe,
} from './format.js';
import {
  runAttemptsAdd,
  runAttemptsList,
  runEquivAdd,
  runEquivBridge,
  runEquivList,
  runEquivRm,
  runEvidenceAdd,
  runEvidenceList,
  runEvidenceRm,
  runInformedByAdd,
  runInformedByList,
  runInformedByRm,
  runNeedsAdd,
  runNeedsList,
  runNeedsRm,
  runSpecializesAdd,
  runSpecializesList,
  runSpecializesRm,
} from './subresource-actions.js';

export interface RegistryActionDef<TTarget> {
  readonly name: string;
  readonly usage: string;
  readonly summary: string;
  readonly flags: readonly FlagSpec[];
  readonly run: (ctx: ActionContext, target: TTarget) => Promise<ActionOutput>;
}

export interface SubResourceDef {
  readonly name: SubResourceName;
  readonly allowedKinds: readonly NodeKind[];
  readonly summary: string;
  readonly actions: readonly RegistryActionDef<ProofNode>[];
}

const F_BODY: readonly FlagSpec[] = [
  { name: 'body', kind: 'string', valueHint: '<md>', description: 'Inline markdown body' },
  { name: 'body-file', kind: 'string', valueHint: '<path|->', description: 'Read markdown body from file or stdin' },
];

const F_REFS: readonly FlagSpec[] = [
  { name: 'facts', kind: 'csv-list', valueHint: '<F#sec,...>', description: 'Attach uses-fact references' },
  { name: 'informed-by', kind: 'csv-list', valueHint: '<ID,...>', description: 'Attach informed-by references' },
];

const ROOT_ACTIONS: readonly RegistryActionDef<undefined>[] = [
  {
    name: 'init',
    usage: 'init [--name <name>] [--goal <statement>] [--goal-id <ID>]',
    summary: 'Initialize a proof-map workspace in the target directory.',
    flags: [
      { name: 'name', kind: 'string', valueHint: '<name>', description: 'Workspace name' },
      { name: 'goal', kind: 'string', valueHint: '<stmt>', description: 'Create initial root goal node' },
      { name: 'goal-id', kind: 'string', valueHint: '<ID>', description: 'Preferred ID for initial root goal' },
    ],
    run: (ctx) => runInit(ctx),
  },
  {
    name: 'brief',
    usage: 'brief [--focus <ID>]',
    summary: 'Print L0 workspace overview (goals, active frontier, proved/facts, pitfalls).',
    flags: [{ name: 'focus', kind: 'string', valueHint: '<ID>', description: 'Restrict overview to subgraph around <ID>' }],
    run: (ctx) => runRootBrief(ctx),
  },
  {
    name: 'list',
    usage: 'list [--kind <kind>] [--status <status>]',
    summary: 'List workspace nodes with effective status.',
    flags: [
      { name: 'kind', kind: 'string', valueHint: '<kind>', description: 'Filter by node kind' },
      { name: 'status', kind: 'string', valueHint: '<status>', description: 'Filter by effective status' },
    ],
    run: (ctx) => runRootList(ctx),
  },
  {
    name: 'add',
    usage: 'add <goal|lemma|fact|experiment> <statement>',
    summary: `Create a new node and its flat directory under ${DEFAULT_NODES_DIR}/<ID>/.`,
    flags: [
      { name: 'id', kind: 'string', valueHint: '<ID>', description: 'Preferred node ID' },
      { name: 'status', kind: 'string', valueHint: '<status>', description: 'Initial epistemic status' },
      { name: 'outcome', kind: 'string', valueHint: '<text>', description: 'Outcome note (required for terminal status)' },
      ...F_BODY,
      ...F_REFS,
      { name: 'specializes', kind: 'string', valueHint: '<ID>', description: 'Parent claim this claim specializes' },
      { name: 'delta', kind: 'string', valueHint: '<text>', description: 'Delta description for --specializes' },
      { name: 'exact', kind: 'boolean', description: 'Mark --specializes edge exact' },
      { name: 'equiv', kind: 'string', valueHint: '<ID>', description: 'Peer claim for equiv edge' },
      { name: 'bridge', kind: 'string', valueHint: '<open|ID>', description: 'Bridge node for --equiv (default open)' },
      { name: 'root', kind: 'boolean', description: 'Set new goal as workspace root_goal' },
    ],
    run: (ctx) => runRootAdd(ctx),
  },
  {
    name: 'path',
    usage: 'path <FROM>..<TO> [--max <N>]',
    summary: 'Find graph paths between two nodes.',
    flags: [{ name: 'max', kind: 'string', valueHint: '<N>', description: 'Maximum paths to return (default 5)' }],
    run: (ctx) => runPath(ctx),
  },
  {
    name: 'validate',
    usage: 'validate [--check-files]',
    summary: 'Check all graph invariants and epistemic consistency.',
    flags: [{ name: 'check-files', kind: 'boolean', description: 'Verify curated evidence files exist on disk' }],
    run: (ctx) => runValidate(ctx),
  },
  {
    name: 'reconcile',
    usage: 'reconcile [--check-files]',
    summary: 'Canonicalize equiv ownership, validate invariants, and rebuild viewer HTML.',
    flags: [{ name: 'check-files', kind: 'boolean', description: 'Verify curated evidence files exist on disk' }],
    run: (ctx) => runReconcile(ctx),
  },
  {
    name: 'apply',
    usage: 'apply <file.yaml|->',
    summary: 'Apply an idempotent YAML batch patch and rebuild viewer HTML.',
    flags: [{ name: 'file', kind: 'string', valueHint: '<path|->', description: 'YAML patch file or - for stdin' }],
    run: (ctx) => runApply(ctx),
  },
  {
    name: 'build',
    usage: 'build [--out <path>] [--direction <DOWN|RIGHT>]',
    summary: 'Build standalone offline KaTeX + ELK HTML viewer.',
    flags: [
      { name: 'out', kind: 'string', valueHint: '<path>', description: 'Custom output HTML path' },
      { name: 'direction', kind: 'string', valueHint: '<DOWN|RIGHT>', description: 'ELK layout direction' },
    ],
    run: (ctx) => runBuild(ctx),
  },
];

const NODE_ACTIONS: readonly RegistryActionDef<NodeId>[] = [
  {
    name: 'brief',
    usage: 'brief',
    summary: 'Print L1 neighborhood brief (consumers, stepping stones, dead ends, premises, files).',
    flags: [],
    run: (ctx, id) => runNodeBrief(ctx, id),
  },
  {
    name: 'show',
    usage: 'show',
    summary: 'Print full node.md source with effective status header.',
    flags: [],
    run: (ctx, id) => runNodeShow(ctx, id),
  },
  {
    name: 'resolve',
    usage: 'resolve <status> [--outcome <text>] [--evidence <path[:kind[:summary]]>]',
    summary: 'Set node status, propagate effects, and rebuild viewer HTML.',
    flags: [
      { name: 'outcome', kind: 'string', valueHint: '<text>', description: 'Concise outcome (required for proved/refuted/abandoned)' },
      { name: 'evidence', kind: 'string-list', valueHint: '<spec>', description: 'Attach curated evidence file (repeatable)' },
    ],
    run: (ctx, id) => runNodeResolve(ctx, id),
  },
  {
    name: 'edit',
    usage: 'edit [--statement <text>] [--body <md>] [--append <md>]',
    summary: 'Edit node statement, markdown body, or fact references.',
    flags: [
      { name: 'statement', kind: 'string', valueHint: '<text>', description: 'Replace node statement' },
      ...F_BODY,
      { name: 'append', kind: 'string', valueHint: '<md>', description: 'Append markdown to body' },
      { name: 'append-file', kind: 'string', valueHint: '<path|->', description: 'Append markdown from file or stdin' },
      { name: 'add-fact', kind: 'csv-list', valueHint: '<F#sec,...>', description: 'Add uses-fact references' },
      { name: 'rm-fact', kind: 'csv-list', valueHint: '<F#sec,...>', description: 'Remove uses-fact references' },
    ],
    run: (ctx, id) => runNodeEdit(ctx, id),
  },
  {
    name: 'rm',
    usage: 'rm',
    summary: 'Remove node if no other nodes reference it.',
    flags: [],
    run: (ctx, id) => runNodeRemove(ctx, id),
  },
];

const SECTION_ACTIONS: readonly RegistryActionDef<{ readonly nodeId: NodeId; readonly slug: SectionSlug }>[] = [
  {
    name: 'show',
    usage: 'show',
    summary: 'Print the selected markdown section body.',
    flags: [],
    run: (ctx, target) => runSectionShow(ctx, target.nodeId, target.slug),
  },
];

function asClaimNode(node: ProofNode): ProofNode & { readonly kind: 'goal' | 'lemma' } {
  if (!isClaimNode(node)) {
    throw new ProofMapError('E_KIND_MISMATCH', `Node '${node.id}' is '${node.kind}', expected 'goal' or 'lemma'.`);
  }
  return node;
}

const SUBRESOURCE_TABLE: Readonly<Record<SubResourceName, SubResourceDef>> = {
  attempts: {
    name: 'attempts',
    allowedKinds: CLAIM_KINDS,
    summary: 'Proof attempts targeting this claim',
    actions: [
      {
        name: 'list',
        usage: 'list',
        summary: 'List attempts targeting this claim.',
        flags: [],
        run: (ctx, node) => runAttemptsList(ctx, asClaimNode(node).id),
      },
      {
        name: 'add',
        usage: 'add <strategy> [--needs <ID,...>] [--new <[ID:]stmt>]',
        summary: 'Create an attempt (and optional inline lemmas) targeting this claim.',
        flags: [
          { name: 'id', kind: 'string', valueHint: '<ID>', description: 'Preferred attempt ID' },
          { name: 'needs', kind: 'csv-list', valueHint: '<ID,...>', description: 'Existing required claims' },
          { name: 'new', kind: 'string-list', valueHint: '<[ID:]stmt>', description: 'Create and require a new lemma (repeatable)' },
          ...F_REFS,
          ...F_BODY,
        ],
        run: (ctx, node) => runAttemptsAdd(ctx, asClaimNode(node).id),
      },
    ],
  },
  specializes: {
    name: 'specializes',
    allowedKinds: CLAIM_KINDS,
    summary: 'Narrower claims specializing this claim',
    actions: [
      {
        name: 'list',
        usage: 'list',
        summary: 'List specializations of this claim and parents it specializes.',
        flags: [],
        run: (ctx, node) => runSpecializesList(ctx, asClaimNode(node).id),
      },
      {
        name: 'add',
        usage: 'add [<CHILD_ID> | --new <[ID:]stmt>] --delta <text> [--exact]',
        summary: 'Link an existing claim or create a lemma specializing this claim.',
        flags: [
          { name: 'new', kind: 'string', valueHint: '<[ID:]stmt>', description: 'Create a new lemma specializing this claim' },
          { name: 'id', kind: 'string', valueHint: '<ID>', description: 'Preferred ID when using --new' },
          { name: 'delta', kind: 'string', valueHint: '<text>', description: 'Required difference between general and special case' },
          { name: 'exact', kind: 'boolean', description: 'Refuting child also refutes this claim' },
          { name: 'status', kind: 'string', valueHint: '<status>', description: 'Initial status when using --new' },
          { name: 'outcome', kind: 'string', valueHint: '<text>', description: 'Outcome when using --new with terminal status' },
          ...F_REFS,
          ...F_BODY,
        ],
        run: (ctx, node) => runSpecializesAdd(ctx, asClaimNode(node).id),
      },
      {
        name: 'rm',
        usage: 'rm <CHILD_ID>',
        summary: 'Remove a specializes edge from <CHILD_ID> to this claim.',
        flags: [],
        run: (ctx, node) => runSpecializesRm(ctx, asClaimNode(node).id),
      },
    ],
  },
  equiv: {
    name: 'equiv',
    allowedKinds: CLAIM_KINDS,
    summary: 'Equivalent claim formulations and bridges',
    actions: [
      {
        name: 'list',
        usage: 'list',
        summary: 'List equivalent peer claims and bridge status.',
        flags: [],
        run: (ctx, node) => runEquivList(ctx, asClaimNode(node).id),
      },
      {
        name: 'add',
        usage: 'add [<PEER_ID> | --new <[ID:]stmt>] [--bridge <open|ID>]',
        summary: 'Link an equivalent peer claim or create a new equivalent lemma.',
        flags: [
          { name: 'new', kind: 'string', valueHint: '<[ID:]stmt>', description: 'Create a new lemma equivalent to this claim' },
          { name: 'id', kind: 'string', valueHint: '<ID>', description: 'Preferred ID when using --new' },
          { name: 'bridge', kind: 'string', valueHint: '<open|ID>', description: 'Equivalence bridge node or open (default open)' },
          ...F_REFS,
          ...F_BODY,
        ],
        run: (ctx, node) => runEquivAdd(ctx, asClaimNode(node).id),
      },
      {
        name: 'bridge',
        usage: 'bridge <PEER_ID> <open|BRIDGE_ID>',
        summary: 'Set or clear the bridge node for an existing equiv pair.',
        flags: [],
        run: (ctx, node) => runEquivBridge(ctx, asClaimNode(node).id),
      },
      {
        name: 'rm',
        usage: 'rm <PEER_ID>',
        summary: 'Remove equivalence edge with <PEER_ID>.',
        flags: [],
        run: (ctx, node) => runEquivRm(ctx, asClaimNode(node).id),
      },
    ],
  },
  needs: {
    name: 'needs',
    allowedKinds: ['attempt'],
    summary: 'Required claims for this attempt',
    actions: [
      {
        name: 'list',
        usage: 'list',
        summary: 'List claims required by this attempt.',
        flags: [],
        run: (ctx, node) => runNeedsList(ctx, node.id),
      },
      {
        name: 'add',
        usage: 'add <CLAIM_ID>',
        summary: 'Add a required claim to this attempt.',
        flags: [],
        run: (ctx, node) => runNeedsAdd(ctx, node.id),
      },
      {
        name: 'rm',
        usage: 'rm <CLAIM_ID>',
        summary: 'Remove a required claim from this attempt.',
        flags: [],
        run: (ctx, node) => runNeedsRm(ctx, node.id),
      },
    ],
  },
  'informed-by': {
    name: 'informed-by',
    allowedKinds: NODE_KINDS,
    summary: 'Non-logical inspiration or reference nodes',
    actions: [
      {
        name: 'list',
        usage: 'list',
        summary: 'List nodes referenced via informed-by.',
        flags: [],
        run: (ctx, node) => runInformedByList(ctx, node.id),
      },
      {
        name: 'add',
        usage: 'add <NODE_ID>',
        summary: 'Add an informed-by reference.',
        flags: [],
        run: (ctx, node) => runInformedByAdd(ctx, node.id),
      },
      {
        name: 'rm',
        usage: 'rm <NODE_ID>',
        summary: 'Remove an informed-by reference.',
        flags: [],
        run: (ctx, node) => runInformedByRm(ctx, node.id),
      },
    ],
  },
  evidence: {
    name: 'evidence',
    allowedKinds: NODE_KINDS,
    summary: 'Curated evidence and untracked workspace files',
    actions: [
      {
        name: 'list',
        usage: 'list',
        summary: `List curated evidence and untracked files in ${DEFAULT_NODES_DIR}/<ID>/.`,
        flags: [],
        run: (ctx, node) => runEvidenceList(ctx, node.id),
      },
      {
        name: 'add',
        usage: 'add <path> [--kind <kind>] [--summary <text>]',
        summary: 'Curate a workspace file as node evidence.',
        flags: [
          { name: 'kind', kind: 'string', valueHint: '<script|plot|data|log|artifact>', description: 'Evidence kind (inferred from extension if omitted)' },
          { name: 'summary', kind: 'string', valueHint: '<text>', description: 'Short summary of what the artifact proves or shows' },
        ],
        run: (ctx, node) => runEvidenceAdd(ctx, node.id),
      },
      {
        name: 'rm',
        usage: 'rm <path>',
        summary: 'Remove a curated evidence entry (keeps file on disk).',
        flags: [],
        run: (ctx, node) => runEvidenceRm(ctx, node.id),
      },
    ],
  },
};

export const RESOURCE_REGISTRY = {
  root: ROOT_ACTIONS,
  node: NODE_ACTIONS,
  section: SECTION_ACTIONS,
  subresources: SUBRESOURCE_TABLE,
} as const;

function toDescribeActions(defs: readonly { readonly usage: string; readonly summary: string; readonly flags: readonly FlagSpec[] }[]): readonly DescribeActionEntry[] {
  return [
    ...defs.map((d) => ({ usage: d.usage, summary: d.summary, flags: d.flags })),
    { usage: 'describe', summary: 'Show actions and sub-resources for this resource.', flags: [] },
  ];
}

function hasHelpFlagBeforeDashDash(tokens: readonly string[]): boolean {
  for (const token of tokens) {
    if (token === '--') return false;
    if (token === '-h' || token === '--help') return true;
  }
  return false;
}

async function loadRequiredNode(store: WorkspaceStore, nodeId: NodeId): Promise<ProofNode> {
  const { graph } = await store.loadGraph();
  const node = graph.nodes.get(nodeId);
  if (!node) {
    throw new ProofMapError('E_NOT_FOUND', `Node '${nodeId}' not found in workspace.`);
  }
  return node;
}

function assertSubResourceAllowed(node: ProofNode, subDef: SubResourceDef): void {
  if (!subDef.allowedKinds.includes(node.kind)) {
    throw new ProofMapError(
      'E_KIND_MISMATCH',
      `Sub-resource '${subDef.name}' is not available on '${node.kind}' node '${node.id}'.`,
      { hint: `Run 'proof-map ${node.id} describe' to list valid sub-resources for '${node.kind}' nodes.` },
    );
  }
}

export async function dispatchCommand(args: {
  readonly head: ParsedCommandHead;
  readonly cwd: string;
  readonly store?: WorkspaceStore;
}): Promise<ActionOutput> {
  const { head, cwd, store } = args;
  const effectiveAction =
    head.global.help || hasHelpFlagBeforeDashDash(head.rest) ? 'describe' : head.action;
  const resPath = formatResourcePath(head.resource);

  switch (head.resource.kind) {
    case 'root': {
      if (effectiveAction === 'describe') {
        const actions = toDescribeActions(RESOURCE_REGISTRY.root);
        const subResources: DescribeSubResourceEntry[] = [
          { path: '<ID>', summary: 'Inspect, resolve, edit, or remove a node' },
          { path: '<ID>#<slug>', summary: 'Read a markdown section on a fact or node' },
          { path: '<ID>/<subresource>', summary: 'Manage attempts, specializes, equiv, needs, informed-by, or evidence' },
        ];
        const notes = ['GLOBAL FLAGS: -C <dir>  --json  --no-build  (leading / on resource paths is optional)'];
        return {
          text: formatDescribe({ title: 'RESOURCE: . (workspace root)', usagePrefix: 'proof-map .', actions, subResources, notes }),
          json: { resource: '.', actions, subResources, globalFlags: ['-C', '--json', '--no-build'] },
        };
      }
      const def = RESOURCE_REGISTRY.root.find((a) => a.name === effectiveAction);
      if (!def) {
        throw new ProofMapError('E_UNKNOWN_ACTION', `Unknown action '${effectiveAction}' on '.'.`, {
          hint: "Run 'proof-map . describe' to list root actions.",
        });
      }
      const parsed = parseActionArgs({ tokens: head.rest, specs: def.flags, baseGlobal: head.global, actionLabel: `. ${def.name}` });
      return def.run({ ...(store !== undefined ? { store } : {}), cwd, args: parsed, resource: head.resource }, undefined);
    }

    case 'node': {
      const { nodeId } = head.resource;
      const activeStore = requireStore({ ...(store !== undefined ? { store } : {}), cwd, args: parseActionArgs({ tokens: [], specs: [], baseGlobal: head.global, actionLabel: resPath }), resource: head.resource });
      if (effectiveAction === 'describe') {
        const node = await loadRequiredNode(activeStore, nodeId);
        const actions = toDescribeActions(RESOURCE_REGISTRY.node);
        const subResources: DescribeSubResourceEntry[] = SUBRESOURCE_NAMES.map((n) => RESOURCE_REGISTRY.subresources[n])
          .filter((sub) => sub.allowedKinds.includes(node.kind))
          .map((sub) => ({ path: `${nodeId}/${sub.name}`, summary: sub.summary }));
        for (const sec of node.sections) {
          subResources.push({ path: `${nodeId}#${sec.slug}`, summary: `Section: ${sec.heading}` });
        }
        if (node.kind === 'fact' && node.sections.length === 0) {
          subResources.push({ path: `${nodeId}#<section>`, summary: 'Read a markdown section once defined in node.md' });
        }
        return {
          text: formatDescribe({ title: `RESOURCE: ${nodeId} (${node.kind})`, usagePrefix: `proof-map ${nodeId}`, actions, subResources }),
          json: { resource: nodeId, nodeKind: node.kind, actions, subResources },
        };
      }
      const def = RESOURCE_REGISTRY.node.find((a) => a.name === effectiveAction);
      if (!def) {
        throw new ProofMapError('E_UNKNOWN_ACTION', `Unknown action '${effectiveAction}' on '${nodeId}'.`, {
          hint: `Run 'proof-map ${nodeId} describe' to list node actions.`,
        });
      }
      const parsed = parseActionArgs({ tokens: head.rest, specs: def.flags, baseGlobal: head.global, actionLabel: `${nodeId} ${def.name}` });
      return def.run({ store: activeStore, cwd, args: parsed, resource: head.resource }, nodeId);
    }

    case 'section': {
      const { nodeId, slug } = head.resource;
      const activeStore = requireStore({ ...(store !== undefined ? { store } : {}), cwd, args: parseActionArgs({ tokens: [], specs: [], baseGlobal: head.global, actionLabel: resPath }), resource: head.resource });
      if (effectiveAction === 'describe') {
        const node = await loadRequiredNode(activeStore, nodeId);
        const actions = toDescribeActions(RESOURCE_REGISTRY.section);
        return {
          text: formatDescribe({ title: `RESOURCE: ${nodeId}#${slug} (${node.kind} section)`, usagePrefix: `proof-map ${nodeId}#${slug}`, actions }),
          json: { resource: resPath, nodeKind: node.kind, actions },
        };
      }
      const def = RESOURCE_REGISTRY.section.find((a) => a.name === effectiveAction);
      if (!def) {
        throw new ProofMapError('E_UNKNOWN_ACTION', `Unknown action '${effectiveAction}' on '${resPath}'.`, {
          hint: `Run 'proof-map ${resPath} describe' to list section actions.`,
        });
      }
      const parsed = parseActionArgs({ tokens: head.rest, specs: def.flags, baseGlobal: head.global, actionLabel: `${resPath} ${def.name}` });
      return def.run({ store: activeStore, cwd, args: parsed, resource: head.resource }, { nodeId, slug });
    }

    case 'subresource': {
      const { nodeId, subresource } = head.resource;
      const activeStore = requireStore({ ...(store !== undefined ? { store } : {}), cwd, args: parseActionArgs({ tokens: [], specs: [], baseGlobal: head.global, actionLabel: resPath }), resource: head.resource });
      const node = await loadRequiredNode(activeStore, nodeId);
      const subDef = RESOURCE_REGISTRY.subresources[subresource];
      assertSubResourceAllowed(node, subDef);

      if (effectiveAction === 'describe') {
        const actions = toDescribeActions(subDef.actions);
        return {
          text: formatDescribe({ title: `RESOURCE: ${resPath} (${node.kind} / ${subDef.name})`, usagePrefix: `proof-map ${resPath}`, actions }),
          json: { resource: resPath, nodeKind: node.kind, subresource: subDef.name, actions },
        };
      }
      const def = subDef.actions.find((a) => a.name === effectiveAction);
      if (!def) {
        throw new ProofMapError('E_UNKNOWN_ACTION', `Unknown action '${effectiveAction}' on '${resPath}'.`, {
          hint: `Run 'proof-map ${resPath} describe' to list valid actions.`,
        });
      }
      const parsed = parseActionArgs({ tokens: head.rest, specs: def.flags, baseGlobal: head.global, actionLabel: `${resPath} ${def.name}` });
      return def.run({ store: activeStore, cwd, args: parsed, resource: head.resource }, node);
    }

    default: {
      const _exhaustive: never = head.resource;
      return _exhaustive;
    }
  }
}
