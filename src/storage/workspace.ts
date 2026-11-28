import { randomUUID } from 'node:crypto';
import type { Dirent } from 'node:fs';
import fs from 'node:fs/promises';
import path from 'node:path';
import { z } from 'zod';
import { buildProofGraph } from '../domain/index-graph.js';
import {
  type CuratedEvidenceFile,
  DEFAULT_NODES_DIR,
  type EvidenceEntry,
  type GraphInvariantError,
  NODE_KIND_PREFIX,
  type NodeId,
  type NodeIdForKind,
  type NodeKind,
  type ProofGraph,
  ProofMapError,
  type ProofNode,
  type TwoTierFilesManifest,
  type UntrackedWorkspaceFile,
  type WorkspaceConfig,
  compareNodeId,
  parseNodeIdForKind,
  parseRelWorkspacePath,
} from '../domain/types.js';
import {
  parseConfigYaml,
  parseNodeMarkdown,
  serializeConfigYaml,
  serializeNodeMarkdown,
} from './codec.js';
import { parseMarkdownSections } from './sections.js';

const META_DIR_NAME = '.proof-map';
const CONFIG_FILE_NAME = 'config.yaml';
const GENERATED_DIR_NAME = 'generated';
const LOCK_DIR_NAME = '.lock';
const LOCK_OWNER_FILE = 'owner.json';
const NODE_MD_FILE = 'node.md';
const TMP_FILE_PREFIX = '.proof-map-tmp-';

const MAX_LINE_COUNT_BYTES = 256 * 1024;
const DEFAULT_MAX_UNTRACKED = 50;
const LOCK_TIMEOUT_MS = 10_000;
const STALE_LOCK_MS = 30_000;
const ORPHAN_LOCK_GRACE_MS = 2_000;

const IGNORED_TREE_NAMES = new Set([
  '__pycache__',
  '.venv',
  'node_modules',
  '.git',
  '.DS_Store',
]);

export interface NodePatch {
  readonly node: ProofNode;
}

export interface TransactContext {
  readonly graph: ProofGraph;
  readonly filesByNode: ReadonlyMap<NodeId, TwoTierFilesManifest>;
  allocateId<K extends NodeKind>(args: {
    readonly kind: K;
    readonly preferredId?: string;
  }): Promise<{ readonly id: NodeIdForKind<K>; readonly dir: string }>;
}

function getErrnoCode(err: unknown): string | undefined {
  if (typeof err === 'object' && err !== null && 'code' in err) {
    const { code } = err;
    return typeof code === 'string' ? code : undefined;
  }
  return undefined;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => {
    setTimeout(resolve, ms);
  });
}

function isProcessAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) {
    return false;
  }
  try {
    process.kill(pid, 0);
    return true;
  } catch (err) {
    return getErrnoCode(err) === 'EPERM';
  }
}

async function writeFileAtomic(filePath: string, content: string | Buffer): Promise<void> {
  const dir = path.dirname(filePath);
  const base = path.basename(filePath);
  const tmpPath = path.join(dir, `${TMP_FILE_PREFIX}${base}-${process.pid}-${randomUUID()}`);

  await fs.writeFile(tmpPath, content);
  try {
    let attempt = 0;
    while (true) {
      try {
        await fs.rename(tmpPath, filePath);
        return;
      } catch (err) {
        const code = getErrnoCode(err);
        // Windows Defender / search indexer can briefly lock target files during atomic replace.
        if (attempt < 3 && (code === 'EPERM' || code === 'EBUSY' || code === 'EACCES')) {
          attempt += 1;
          await sleep(15 * attempt);
          continue;
        }
        throw err;
      }
    }
  } catch (err) {
    await fs.rm(tmpPath, { force: true }).catch(() => undefined);
    throw err;
  }
}

async function isRegularFile(filePath: string): Promise<boolean> {
  try {
    const st = await fs.stat(filePath);
    return st.isFile();
  } catch {
    return false;
  }
}

export async function discoverWorkspaceRoot(args?: {
  readonly cwdOverride?: string;
  readonly startDir?: string;
}): Promise<string> {
  let current = path.resolve(args?.cwdOverride ?? args?.startDir ?? process.cwd());

  while (true) {
    const candidateConfig = path.join(current, META_DIR_NAME, CONFIG_FILE_NAME);
    if (await isRegularFile(candidateConfig)) {
      return current;
    }
    const parent = path.dirname(current);
    if (parent === current) {
      throw new ProofMapError(
        'E_WORKSPACE_NOT_FOUND',
        `No proof-map workspace found from '${args?.cwdOverride ?? args?.startDir ?? process.cwd()}'.`,
        { hint: 'Run `proof-map init` or pass `-C <dir>` pointing inside a workspace.' },
      );
    }
    current = parent;
  }
}

export async function initWorkspaceDir(args: {
  readonly rootDir: string;
  readonly name?: string;
}): Promise<{
  readonly rootDir: string;
  readonly config: WorkspaceConfig;
  readonly created: boolean;
}> {
  const rootDir = path.resolve(args.rootDir);
  const metaDir = path.join(rootDir, META_DIR_NAME);
  const generatedDir = path.join(metaDir, GENERATED_DIR_NAME);
  const configPath = path.join(metaDir, CONFIG_FILE_NAME);

  await fs.mkdir(generatedDir, { recursive: true });

  if (await isRegularFile(configPath)) {
    const raw = await fs.readFile(configPath, 'utf8');
    const config = parseConfigYaml(raw);
    await fs.mkdir(path.join(rootDir, config.nodesDir), { recursive: true });
    return { rootDir, config, created: false };
  }

  const trimmedName = args.name?.trim();
  const name =
    trimmedName !== undefined && trimmedName.length > 0
      ? trimmedName
      : path.basename(rootDir) || 'proof-map';

  const config: WorkspaceConfig = {
    name,
    nodesDir: DEFAULT_NODES_DIR,
  };

  await fs.mkdir(path.join(rootDir, config.nodesDir), { recursive: true });
  await writeFileAtomic(configPath, serializeConfigYaml(config));

  return { rootDir, config, created: true };
}

async function computeTextLineCount(filePath: string, sizeBytes: number): Promise<number | undefined> {
  if (sizeBytes > MAX_LINE_COUNT_BYTES) {
    return undefined;
  }
  const buf = await fs.readFile(filePath);
  if (buf.length === 0) {
    return 0;
  }
  const probeLen = Math.min(buf.length, 8192);
  for (let i = 0; i < probeLen; i += 1) {
    if (buf[i] === 0) {
      return undefined;
    }
  }
  let lines = 0;
  for (let i = 0; i < buf.length; i += 1) {
    if (buf[i] === 0x0a) {
      lines += 1;
    }
  }
  if (buf[buf.length - 1] !== 0x0a) {
    lines += 1;
  }
  return lines;
}

export async function scanNodeWorkspaceFiles(args: {
  readonly nodeDir: string;
  readonly evidence: readonly EvidenceEntry[];
  readonly maxUntracked?: number;
}): Promise<TwoTierFilesManifest> {
  const maxUntracked = args.maxUntracked ?? DEFAULT_MAX_UNTRACKED;
  const curatedPaths = new Set<string>();
  const curated: CuratedEvidenceFile[] = [];

  for (const entry of args.evidence) {
    curatedPaths.add(entry.path);
    const fullPath = path.join(args.nodeDir, ...entry.path.split('/'));
    try {
      const st = await fs.stat(fullPath);
      if (st.isFile()) {
        const lineCount = await computeTextLineCount(fullPath, st.size);
        curated.push({
          ...entry,
          exists: true,
          sizeBytes: st.size,
          ...(lineCount !== undefined ? { lineCount } : {}),
        });
      } else {
        curated.push({ ...entry, exists: false });
      }
    } catch {
      curated.push({ ...entry, exists: false });
    }
  }

  const untrackedAll: UntrackedWorkspaceFile[] = [];

  async function walk(currentDir: string, relPrefix: string): Promise<void> {
    let entries: Dirent[];
    try {
      entries = await fs.readdir(currentDir, { withFileTypes: true });
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') {
        return;
      }
      throw err;
    }

    for (const entry of entries) {
      const name = entry.name;
      if (IGNORED_TREE_NAMES.has(name) || name.startsWith(TMP_FILE_PREFIX)) {
        continue;
      }
      if (relPrefix.length === 0 && name === NODE_MD_FILE) {
        continue;
      }

      const fullPath = path.join(currentDir, name);
      const relPosix = relPrefix.length === 0 ? name : `${relPrefix}/${name}`;

      if (entry.isDirectory()) {
        await walk(fullPath, relPosix);
      } else if (entry.isFile()) {
        const relPath = parseRelWorkspacePath(relPosix);
        if (curatedPaths.has(relPath)) {
          continue;
        }
        const st = await fs.stat(fullPath);
        const lineCount = await computeTextLineCount(fullPath, st.size);
        untrackedAll.push({
          path: relPath,
          sizeBytes: st.size,
          ...(lineCount !== undefined ? { lineCount } : {}),
        });
      }
    }
  }

  await walk(args.nodeDir, '');

  untrackedAll.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
  const visible = untrackedAll.slice(0, maxUntracked);
  const hiddenCount = Math.max(0, untrackedAll.length - visible.length);

  return {
    curated,
    untracked: visible,
    hiddenCount,
  };
}

const lockOwnerSchema = z.object({
  pid: z.number().int().positive(),
  createdAt: z.number().finite(),
});

type LockOwnerRecord = z.infer<typeof lockOwnerSchema>;

function parseLockOwner(raw: string): LockOwnerRecord | undefined {
  try {
    const parsed: unknown = JSON.parse(raw);
    const result = lockOwnerSchema.safeParse(parsed);
    return result.success ? result.data : undefined;
  } catch {
    return undefined;
  }
}

export class WorkspaceStore {
  readonly rootDir: string;

  constructor(args: { readonly rootDir: string }) {
    this.rootDir = path.resolve(args.rootDir);
  }

  private get metaDir(): string {
    return path.join(this.rootDir, META_DIR_NAME);
  }

  private get configPath(): string {
    return path.join(this.metaDir, CONFIG_FILE_NAME);
  }

  private get lockDir(): string {
    return path.join(this.metaDir, LOCK_DIR_NAME);
  }

  private async readConfig(): Promise<WorkspaceConfig> {
    let raw: string;
    try {
      raw = await fs.readFile(this.configPath, 'utf8');
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') {
        throw new ProofMapError(
          'E_WORKSPACE_NOT_FOUND',
          `Workspace config not found at '${this.configPath}'.`,
          { hint: 'Run `proof-map init` first.' },
        );
      }
      throw err;
    }
    return parseConfigYaml(raw);
  }

  private async resolveNodesDir(): Promise<string> {
    if (await isRegularFile(this.configPath)) {
      const config = await this.readConfig();
      return path.join(this.rootDir, config.nodesDir);
    }
    return path.join(this.rootDir, DEFAULT_NODES_DIR);
  }

  async loadGraph(): Promise<{
    readonly graph: ProofGraph;
    readonly filesByNode: ReadonlyMap<NodeId, TwoTierFilesManifest>;
  }> {
    const config = await this.readConfig();
    const nodesDir = path.join(this.rootDir, config.nodesDir);
    const nodes: ProofNode[] = [];

    let entries: Dirent[];
    try {
      entries = await fs.readdir(nodesDir, { withFileTypes: true });
    } catch (err) {
      if (getErrnoCode(err) === 'ENOENT') {
        entries = [];
      } else {
        throw err;
      }
    }

    for (const entry of entries) {
      if (!entry.isDirectory() || entry.name.startsWith('.')) {
        continue;
      }
      const nodeMdPath = path.join(nodesDir, entry.name, NODE_MD_FILE);
      if (!(await isRegularFile(nodeMdPath))) {
        continue;
      }
      const raw = await fs.readFile(nodeMdPath, 'utf8');
      nodes.push(parseNodeMarkdown({ idFromDir: entry.name, raw }));
    }

    const graph = buildProofGraph({
      rootDir: this.rootDir,
      config,
      nodes,
    });

    const filesByNode = await this.scanAllNodeFiles(graph, nodesDir);
    return { graph, filesByNode };
  }

  private async scanAllNodeFiles(
    graph: ProofGraph,
    nodesDir: string,
  ): Promise<ReadonlyMap<NodeId, TwoTierFilesManifest>> {
    const sortedIds = [...graph.nodes.keys()].sort(compareNodeId);
    const manifests = await Promise.all(
      sortedIds.map(async (nodeId) => {
        const node = graph.nodes.get(nodeId);
        const manifest = await scanNodeWorkspaceFiles({
          nodeDir: path.join(nodesDir, nodeId),
          evidence: node?.evidence ?? [],
        });
        return [nodeId, manifest] as const;
      }),
    );
    return new Map(manifests);
  }

  async allocateNodeDir<K extends NodeKind>(args: {
    readonly kind: K;
    readonly preferredId?: string;
  }): Promise<{ readonly id: NodeIdForKind<K>; readonly dir: string }> {
    const nodesDir = await this.resolveNodesDir();
    await fs.mkdir(nodesDir, { recursive: true });

    if (args.preferredId !== undefined) {
      const id = parseNodeIdForKind(args.kind, args.preferredId);
      const dir = path.join(nodesDir, id);
      try {
        await fs.mkdir(dir);
        return { id, dir };
      } catch (err) {
        if (getErrnoCode(err) === 'EEXIST') {
          throw new ProofMapError(
            'E_ID_EXISTS',
            `Node directory already exists for id '${id}'.`,
            { hint: 'Choose a different --id or omit --id for automatic allocation.' },
          );
        }
        throw err;
      }
    }

    const prefix = NODE_KIND_PREFIX[args.kind];
    const prefixRe = new RegExp(`^${prefix}(\\d+)$`);
    let maxExisting = 0;

    try {
      const entries = await fs.readdir(nodesDir);
      for (const name of entries) {
        const match = prefixRe.exec(name);
        if (match && match[1] !== undefined) {
          const parsed = Number.parseInt(match[1], 10);
          if (Number.isSafeInteger(parsed) && parsed > maxExisting) {
            maxExisting = parsed;
          }
        }
      }
    } catch (err) {
      if (getErrnoCode(err) !== 'ENOENT') {
        throw err;
      }
    }

    let nextNum = maxExisting + 1;
    while (true) {
      const candidateName = `${prefix}${nextNum}`;
      const id = parseNodeIdForKind(args.kind, candidateName);
      const dir = path.join(nodesDir, id);
      try {
        await fs.mkdir(dir);
        return { id, dir };
      } catch (err) {
        if (getErrnoCode(err) === 'EEXIST') {
          nextNum += 1;
          continue;
        }
        throw err;
      }
    }
  }

  private async isLockStale(): Promise<boolean> {
    const ownerPath = path.join(this.lockDir, LOCK_OWNER_FILE);
    try {
      const raw = await fs.readFile(ownerPath, 'utf8');
      const owner = parseLockOwner(raw);
      if (!owner) {
        const st = await fs.stat(this.lockDir);
        return Date.now() - st.mtimeMs > ORPHAN_LOCK_GRACE_MS;
      }
      if (Date.now() - owner.createdAt > STALE_LOCK_MS) {
        return true;
      }
      return !isProcessAlive(owner.pid);
    } catch (err) {
      const code = getErrnoCode(err);
      if (code === 'ENOENT') {
        try {
          const st = await fs.stat(this.lockDir);
          return Date.now() - st.mtimeMs > ORPHAN_LOCK_GRACE_MS;
        } catch {
          return false;
        }
      }
      return false;
    }
  }

  private async acquireLock(): Promise<void> {
    await fs.mkdir(this.metaDir, { recursive: true });
    const deadline = Date.now() + LOCK_TIMEOUT_MS;
    let backoffMs = 15;

    while (true) {
      try {
        await fs.mkdir(this.lockDir);
        const ownerPayload = JSON.stringify({ pid: process.pid, createdAt: Date.now() });
        await fs.writeFile(path.join(this.lockDir, LOCK_OWNER_FILE), ownerPayload, 'utf8');
        return;
      } catch (err) {
        if (getErrnoCode(err) !== 'EEXIST') {
          throw err;
        }

        if (await this.isLockStale()) {
          await fs.rm(this.lockDir, { recursive: true, force: true }).catch(() => undefined);
          continue;
        }

        if (Date.now() >= deadline) {
          throw new ProofMapError(
            'E_LOCK_TIMEOUT',
            `Timed out waiting for workspace lock at '${this.lockDir}'.`,
            { hint: 'Another proof-map command may still be running; retry or inspect .proof-map/.lock.' },
          );
        }

        const jitter = Math.floor(Math.random() * 15);
        await sleep(backoffMs + jitter);
        backoffMs = Math.min(100, Math.round(backoffMs * 1.5));
      }
    }
  }

  private async releaseLock(): Promise<void> {
    await fs.rm(this.lockDir, { recursive: true, force: true }).catch(() => undefined);
  }

  async transact<T>(args: {
    readonly validate: (candidate: ProofGraph) => readonly GraphInvariantError[];
    readonly run: (ctx: TransactContext) => Promise<{
      readonly patches: readonly NodePatch[];
      readonly deletes?: readonly NodeId[];
      readonly configUpdate?: WorkspaceConfig;
      readonly result: T;
    }>;
  }): Promise<{
    readonly graph: ProofGraph;
    readonly filesByNode: ReadonlyMap<NodeId, TwoTierFilesManifest>;
    readonly result: T;
  }> {
    await this.acquireLock();
    const allocatedDirs = new Set<string>();
    const createdDirsDuringCommit = new Set<string>();
    const backedUpFiles = new Map<string, Buffer | undefined>();
    const movedDeletedDirs: { readonly originalDir: string; readonly backupDir: string }[] = [];
    const trashRoot = path.join(this.metaDir, `.tx-trash-${process.pid}-${randomUUID()}`);

    try {
      const { graph: currentGraph, filesByNode: currentFiles } = await this.loadGraph();

      const ctx: TransactContext = {
        graph: currentGraph,
        filesByNode: currentFiles,
        allocateId: async (allocArgs) => {
          const allocated = await this.allocateNodeDir(allocArgs);
          allocatedDirs.add(allocated.dir);
          return allocated;
        },
      };

      const { patches, deletes = [], configUpdate, result } = await args.run(ctx);

      const nextNodes = new Map<NodeId, ProofNode>(currentGraph.nodes);
      for (const delId of deletes) {
        nextNodes.delete(delId);
      }

      const normalizedPatches: ProofNode[] = patches.map((patch) => ({
        ...patch.node,
        sections: parseMarkdownSections(patch.node.body),
      }));

      for (const node of normalizedPatches) {
        nextNodes.set(node.id, node);
      }

      const nextConfig = configUpdate ?? currentGraph.config;
      const candidate = buildProofGraph({
        rootDir: this.rootDir,
        config: nextConfig,
        nodes: [...nextNodes.values()],
      });

      const invariantErrors = args.validate(candidate);
      if (invariantErrors.length > 0) {
        throw new ProofMapError(
          'E_INVARIANT_VIOLATION',
          `Transaction rejected by ${invariantErrors.length} graph invariant error(s): ${invariantErrors.map((e) => e.message).join('; ')}`,
          { details: invariantErrors },
        );
      }

      const nodesDir = path.join(this.rootDir, nextConfig.nodesDir);
      await fs.mkdir(nodesDir, { recursive: true });

      for (const node of normalizedPatches) {
        const nodeDir = path.join(nodesDir, node.id);
        const nodeMdPath = path.join(nodeDir, NODE_MD_FILE);

        if (!allocatedDirs.has(nodeDir)) {
          try {
            await fs.mkdir(nodeDir);
            createdDirsDuringCommit.add(nodeDir);
          } catch (err) {
            if (getErrnoCode(err) !== 'EEXIST') {
              throw err;
            }
          }
        }

        if (!backedUpFiles.has(nodeMdPath)) {
          try {
            backedUpFiles.set(nodeMdPath, await fs.readFile(nodeMdPath));
          } catch (err) {
            if (getErrnoCode(err) === 'ENOENT') {
              backedUpFiles.set(nodeMdPath, undefined);
            } else {
              throw err;
            }
          }
        }

        await writeFileAtomic(nodeMdPath, serializeNodeMarkdown(node));
      }

      if (configUpdate !== undefined) {
        if (!backedUpFiles.has(this.configPath)) {
          backedUpFiles.set(this.configPath, await fs.readFile(this.configPath));
        }
        await writeFileAtomic(this.configPath, serializeConfigYaml(configUpdate));
      }

      if (deletes.length > 0) {
        const prevNodesDir = path.join(this.rootDir, currentGraph.config.nodesDir);
        await fs.mkdir(trashRoot, { recursive: true });
        for (const delId of deletes) {
          const targetDir = path.join(prevNodesDir, delId);
          const backupDir = path.join(trashRoot, delId);
          try {
            await fs.rename(targetDir, backupDir);
            movedDeletedDirs.push({ originalDir: targetDir, backupDir });
          } catch (err) {
            if (getErrnoCode(err) !== 'ENOENT') {
              throw err;
            }
          }
        }
        await fs.rm(trashRoot, { recursive: true, force: true });
      }

      const filesByNode = await this.scanAllNodeFiles(candidate, nodesDir);
      return { graph: candidate, filesByNode, result };
    } catch (err) {
      for (const [filePath, previousBytes] of backedUpFiles.entries()) {
        if (previousBytes === undefined) {
          await fs.rm(filePath, { force: true }).catch(() => undefined);
        } else {
          await writeFileAtomic(filePath, previousBytes).catch(() => undefined);
        }
      }

      for (const moved of movedDeletedDirs.reverse()) {
        await fs.rename(moved.backupDir, moved.originalDir).catch(() => undefined);
      }
      await fs.rm(trashRoot, { recursive: true, force: true }).catch(() => undefined);

      for (const dir of createdDirsDuringCommit) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }
      for (const dir of allocatedDirs) {
        await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
      }

      throw err;
    } finally {
      await this.releaseLock();
    }
  }
}
