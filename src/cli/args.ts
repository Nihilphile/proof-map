import path from 'node:path';
import {
  EPISTEMIC_STATUSES,
  EVIDENCE_KINDS,
  type EpistemicStatus,
  type EquivBridge,
  type EvidenceEntry,
  type EvidenceKind,
  NODE_ID_PATTERN,
  type NodeId,
  ProofMapError,
  type SectionSlug,
  parseNodeId,
  parseNonEmptyString,
  parseRelWorkspacePath,
  parseSectionSlug,
} from '../domain/types.js';
import type { LayoutDirection } from '../viewer/index.js';

export const SUBRESOURCE_NAMES = [
  'attempts',
  'specializes',
  'equiv',
  'needs',
  'informed-by',
  'evidence',
] as const;

export type SubResourceName = (typeof SUBRESOURCE_NAMES)[number];

const SUBRESOURCE_SET: ReadonlySet<string> = new Set(SUBRESOURCE_NAMES);

export function isSubResourceName(raw: string): raw is SubResourceName {
  return SUBRESOURCE_SET.has(raw);
}

export type ParsedResource =
  | { readonly kind: 'root' }
  | { readonly kind: 'node'; readonly nodeId: NodeId }
  | { readonly kind: 'section'; readonly nodeId: NodeId; readonly slug: SectionSlug }
  | {
      readonly kind: 'subresource';
      readonly nodeId: NodeId;
      readonly subresource: SubResourceName;
    };

export type FlagKind = 'boolean' | 'string' | 'string-list' | 'csv-list';

export interface FlagSpec {
  readonly name: string;
  readonly kind: FlagKind;
  readonly valueHint?: string;
  readonly description: string;
}

export interface GlobalOptions {
  readonly cwd?: string;
  readonly json: boolean;
  readonly noBuild: boolean;
  readonly help: boolean;
}

export interface ParsedCommandHead {
  readonly resource: ParsedResource;
  readonly action: string;
  readonly rest: readonly string[];
  readonly global: GlobalOptions;
}

export interface ParsedActionArgs {
  readonly positionals: readonly string[];
  readonly booleans: ReadonlySet<string>;
  readonly strings: ReadonlyMap<string, string>;
  readonly lists: ReadonlyMap<string, readonly string[]>;
  readonly global: GlobalOptions;
}

export function formatResourcePath(resource: ParsedResource): string {
  switch (resource.kind) {
    case 'root':
      return '.';
    case 'node':
      return resource.nodeId;
    case 'section':
      return `${resource.nodeId}#${resource.slug}`;
    case 'subresource':
      return `${resource.nodeId}/${resource.subresource}`;
    default: {
      const _exhaustive: never = resource;
      return _exhaustive;
    }
  }
}

export function parseResourcePath(raw: string): ParsedResource {
  const withoutLeading = raw.startsWith('/') ? raw.slice(1) : raw;
  const normalized =
    withoutLeading.length > 1 && withoutLeading.endsWith('/')
      ? withoutLeading.slice(0, -1)
      : withoutLeading;

  if (normalized.length === 0 || normalized === '.') {
    return { kind: 'root' };
  }

  if (normalized.includes('/')) {
    const parts = normalized.split('/');
    if (parts.length !== 2) {
      throw new ProofMapError(
        'E_UNKNOWN_RESOURCE',
        `Invalid resource path '${raw}': expected '<ID>/<subresource>'.`,
        { hint: "Run 'proof-map . describe' to inspect valid resource paths." },
      );
    }
    const rawId = parts[0] ?? '';
    const rawSub = parts[1] ?? '';
    if (rawId.includes('#') || rawSub.includes('#')) {
      throw new ProofMapError(
        'E_UNKNOWN_RESOURCE',
        `Invalid resource path '${raw}': section selectors '#' cannot combine with sub-resources.`,
      );
    }
    const nodeId = parseNodeId(rawId);
    if (!isSubResourceName(rawSub)) {
      throw new ProofMapError(
        'E_UNKNOWN_RESOURCE',
        `Unknown sub-resource '${rawSub}' on node '${nodeId}'.`,
        { hint: `Run 'proof-map ${nodeId} describe' to list valid sub-resources.` },
      );
    }
    return { kind: 'subresource', nodeId, subresource: rawSub };
  }

  if (normalized.includes('#')) {
    const parts = normalized.split('#');
    if (parts.length !== 2) {
      throw new ProofMapError(
        'E_INVALID_SECTION_SLUG',
        `Invalid section selector '${raw}': expected '<ID>#<slug>'.`,
      );
    }
    const nodeId = parseNodeId(parts[0] ?? '');
    const slug = parseSectionSlug(parts[1] ?? '');
    return { kind: 'section', nodeId, slug };
  }

  return { kind: 'node', nodeId: parseNodeId(normalized) };
}

function consumeGlobalFlag(
  argv: readonly string[],
  index: number,
  state: { cwd?: string; json: boolean; noBuild: boolean; help: boolean },
): number | undefined {
  const token = argv[index];
  if (token === undefined) return undefined;

  if (token === '--json') {
    state.json = true;
    return index + 1;
  }
  if (token === '--no-build') {
    state.noBuild = true;
    return index + 1;
  }
  if (token === '-h' || token === '--help') {
    state.help = true;
    return index + 1;
  }
  if (token === '-C') {
    const next = argv[index + 1];
    if (next === undefined) {
      throw new ProofMapError('E_USAGE', "Option '-C' requires a directory argument.");
    }
    state.cwd = next;
    return index + 2;
  }
  if (token.startsWith('-C=')) {
    const value = token.slice(3);
    if (value.length === 0) {
      throw new ProofMapError('E_USAGE', "Option '-C' requires a non-empty directory argument.");
    }
    state.cwd = value;
    return index + 1;
  }

  return undefined;
}

export function parseCommandHead(argv: readonly string[]): ParsedCommandHead {
  const state: { cwd?: string; json: boolean; noBuild: boolean; help: boolean } = {
    json: false,
    noBuild: false,
    help: false,
  };

  let resourceRaw: string | undefined;
  let actionRaw: string | undefined;
  let index = 0;

  while (index < argv.length) {
    const consumed = consumeGlobalFlag(argv, index, state);
    if (consumed !== undefined) {
      index = consumed;
      continue;
    }

    const token = argv[index];
    if (token === undefined) break;

    if (token === '--') {
      index += 1;
      break;
    }

    if (token.startsWith('-') && token !== '-') {
      throw new ProofMapError('E_UNKNOWN_FLAG', `Unknown global option '${token}'.`, {
        hint: "Run 'proof-map . describe' to see valid options and commands.",
      });
    }

    if (resourceRaw === undefined) {
      resourceRaw = token;
      index += 1;
      if (resourceRaw === 'help') {
        const nextToken = argv[index];
        if (nextToken !== undefined && !nextToken.startsWith('-')) {
          return {
            resource: parseResourcePath(nextToken),
            action: 'describe',
            rest: argv.slice(index + 1),
            global: toGlobalOptions(state),
          };
        }
        return {
          resource: { kind: 'root' },
          action: 'describe',
          rest: argv.slice(index),
          global: toGlobalOptions(state),
        };
      }
      continue;
    }

    actionRaw = token;
    index += 1;
    break;
  }

  if (resourceRaw === undefined) {
    return {
      resource: { kind: 'root' },
      action: 'describe',
      rest: [],
      global: toGlobalOptions(state),
    };
  }

  const resource = parseResourcePath(resourceRaw);

  if (actionRaw === undefined) {
    if (state.help) {
      return {
        resource,
        action: 'describe',
        rest: argv.slice(index),
        global: toGlobalOptions(state),
      };
    }
    throw new ProofMapError(
      'E_USAGE',
      `Missing action for resource '${formatResourcePath(resource)}'.`,
      { hint: `Run 'proof-map ${formatResourcePath(resource)} describe' to list available actions.` },
    );
  }

  return {
    resource,
    action: actionRaw,
    rest: argv.slice(index),
    global: toGlobalOptions(state),
  };
}

function toGlobalOptions(state: {
  cwd?: string;
  json: boolean;
  noBuild: boolean;
  help: boolean;
}): GlobalOptions {
  return {
    ...(state.cwd !== undefined ? { cwd: state.cwd } : {}),
    json: state.json,
    noBuild: state.noBuild,
    help: state.help,
  };
}

function appendList(map: Map<string, string[]>, key: string, values: readonly string[]): void {
  const existing = map.get(key);
  if (existing !== undefined) {
    existing.push(...values);
  } else {
    map.set(key, [...values]);
  }
}

export function parseActionArgs(args: {
  readonly tokens: readonly string[];
  readonly specs: readonly FlagSpec[];
  readonly baseGlobal: GlobalOptions;
  readonly actionLabel: string;
}): ParsedActionArgs {
  const specByName = new Map<string, FlagSpec>(args.specs.map((spec) => [spec.name, spec]));
  const state: { cwd?: string; json: boolean; noBuild: boolean; help: boolean } = {
    ...(args.baseGlobal.cwd !== undefined ? { cwd: args.baseGlobal.cwd } : {}),
    json: args.baseGlobal.json,
    noBuild: args.baseGlobal.noBuild,
    help: args.baseGlobal.help,
  };

  const positionals: string[] = [];
  const booleans = new Set<string>();
  const strings = new Map<string, string>();
  const lists = new Map<string, string[]>();

  let afterDoubleDash = false;
  let index = 0;

  while (index < args.tokens.length) {
    const token = args.tokens[index];
    if (token === undefined) break;

    if (afterDoubleDash) {
      positionals.push(token);
      index += 1;
      continue;
    }

    if (token === '--') {
      afterDoubleDash = true;
      index += 1;
      continue;
    }

    const globalNext = consumeGlobalFlag(args.tokens, index, state);
    if (globalNext !== undefined) {
      index = globalNext;
      continue;
    }

    if (token === '-' || !token.startsWith('-')) {
      positionals.push(token);
      index += 1;
      continue;
    }

    if (!token.startsWith('--')) {
      throw new ProofMapError(
        'E_UNKNOWN_FLAG',
        `Unknown option '${token}' for '${args.actionLabel}'.`,
        { hint: 'Use long options (e.g., --id, --outcome) or -C <dir>.' },
      );
    }

    const eqIdx = token.indexOf('=');
    const flagName = eqIdx >= 0 ? token.slice(2, eqIdx) : token.slice(2);
    const inlineValue = eqIdx >= 0 ? token.slice(eqIdx + 1) : undefined;
    const spec = specByName.get(flagName);

    if (!spec) {
      throw new ProofMapError(
        'E_UNKNOWN_FLAG',
        `Unknown option '--${flagName}' for '${args.actionLabel}'.`,
        { hint: "Run '<resource> describe' to inspect supported flags." },
      );
    }

    if (spec.kind === 'boolean') {
      if (inlineValue !== undefined) {
        throw new ProofMapError(
          'E_USAGE',
          `Flag '--${flagName}' does not accept a value.`,
        );
      }
      booleans.add(flagName);
      index += 1;
      continue;
    }

    let value: string;
    if (inlineValue !== undefined) {
      value = inlineValue;
      index += 1;
    } else {
      const next = args.tokens[index + 1];
      if (next === undefined) {
        throw new ProofMapError(
          'E_USAGE',
          `Option '--${flagName}' requires a value.`,
        );
      }
      value = next;
      index += 2;
    }

    if (spec.kind === 'string') {
      strings.set(flagName, value);
    } else if (spec.kind === 'string-list') {
      appendList(lists, flagName, [value]);
    } else if (spec.kind === 'csv-list') {
      const items = value
        .split(',')
        .map((part) => part.trim())
        .filter((part) => part.length > 0);
      if (items.length === 0) {
        throw new ProofMapError(
          'E_USAGE',
          `Option '--${flagName}' requires at least one non-empty item.`,
        );
      }
      appendList(lists, flagName, items);
    }
  }

  return {
    positionals,
    booleans,
    strings,
    lists,
    global: toGlobalOptions(state),
  };
}

export const ADDABLE_NODE_KINDS = ['goal', 'lemma', 'fact', 'experiment'] as const;
export type AddableNodeKind = (typeof ADDABLE_NODE_KINDS)[number];

export function parseStatusArg(raw: string): EpistemicStatus {
  const match = EPISTEMIC_STATUSES.find((s) => s === raw);
  if (match === undefined) {
    throw new ProofMapError(
      'E_INVALID_STATUS',
      `Invalid status '${raw}': expected one of ${EPISTEMIC_STATUSES.join(', ')}.`,
    );
  }
  return match;
}

export function parseAddKindArg(raw: string): AddableNodeKind {
  if (raw === 'attempt') {
    throw new ProofMapError(
      'E_INVALID_INPUT',
      "Cannot create an 'attempt' via '. add'.",
      { hint: 'Use \'<CLAIM>/attempts add "<strategy>"\' to add an attempt.' },
    );
  }
  const match = ADDABLE_NODE_KINDS.find((k) => k === raw);
  if (match === undefined) {
    throw new ProofMapError(
      'E_INVALID_INPUT',
      `Invalid node kind '${raw}': expected one of ${ADDABLE_NODE_KINDS.join(', ')}.`,
    );
  }
  return match;
}

export function parseEvidenceKindArg(raw: string): EvidenceKind {
  const match = EVIDENCE_KINDS.find((k) => k === raw);
  if (match === undefined) {
    throw new ProofMapError(
      'E_INVALID_INPUT',
      `Invalid evidence kind '${raw}': expected one of ${EVIDENCE_KINDS.join(', ')}.`,
    );
  }
  return match;
}

export function inferEvidenceKind(relPath: string): EvidenceKind {
  const ext = path.posix.extname(relPath).toLowerCase();
  switch (ext) {
    case '.py':
    case '.ts':
    case '.js':
    case '.mjs':
    case '.sh':
    case '.ps1':
    case '.m':
    case '.jl':
    case '.r':
      return 'script';
    case '.png':
    case '.jpg':
    case '.jpeg':
    case '.svg':
    case '.pdf':
    case '.webp':
    case '.gif':
      return 'plot';
    case '.csv':
    case '.tsv':
    case '.json':
    case '.jsonl':
    case '.parquet':
    case '.npy':
    case '.npz':
    case '.yaml':
    case '.yml':
      return 'data';
    case '.log':
    case '.txt':
    case '.out':
      return 'log';
    default:
      return 'artifact';
  }
}

export function parseEvidenceSpec(raw: string): EvidenceEntry {
  const firstColon = raw.indexOf(':');
  if (firstColon === -1) {
    const relPath = parseRelWorkspacePath(raw);
    return {
      path: relPath,
      kind: inferEvidenceKind(relPath),
      summary: parseNonEmptyString(path.posix.basename(relPath), 'evidence.summary'),
    };
  }

  const relPath = parseRelWorkspacePath(raw.slice(0, firstColon));
  const rest = raw.slice(firstColon + 1);
  const secondColon = rest.indexOf(':');
  if (secondColon === -1) {
    const kind = parseEvidenceKindArg(rest.trim());
    return {
      path: relPath,
      kind,
      summary: parseNonEmptyString(path.posix.basename(relPath), 'evidence.summary'),
    };
  }

  const kind = parseEvidenceKindArg(rest.slice(0, secondColon).trim());
  const summary = parseNonEmptyString(rest.slice(secondColon + 1), 'evidence.summary');
  return { path: relPath, kind, summary };
}

export function parseNewLemmaSpec(raw: string): {
  readonly preferredId?: string;
  readonly statement: string;
} {
  const colonIdx = raw.indexOf(':');
  if (colonIdx > 0) {
    const maybeId = raw.slice(0, colonIdx);
    const maybeStmt = raw.slice(colonIdx + 1).trim();
    if (NODE_ID_PATTERN.test(maybeId) && maybeStmt.length > 0) {
      return { preferredId: maybeId, statement: maybeStmt };
    }
  }
  return { statement: parseNonEmptyString(raw, 'new lemma statement') };
}

export function parseBridgeArg(raw: string | undefined): EquivBridge {
  if (raw === undefined || raw.trim() === 'open') {
    return { kind: 'open' };
  }
  return { kind: 'node', nodeId: parseNodeId(raw.trim()) };
}

export function parseDirectionArg(raw: string | undefined): LayoutDirection | undefined {
  if (raw === undefined) return undefined;
  const upper = raw.trim().toUpperCase();
  if (upper === 'DOWN' || upper === 'RIGHT') {
    return upper;
  }
  throw new ProofMapError(
    'E_INVALID_INPUT',
    `Invalid layout direction '${raw}': expected DOWN or RIGHT.`,
  );
}
