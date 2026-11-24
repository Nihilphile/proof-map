#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { ProofMapError } from '../domain/types.js';
import { WorkspaceStore, discoverWorkspaceRoot } from '../storage/index.js';
import { type GlobalOptions, type ParsedCommandHead, parseCommandHead } from './args.js';
import { formatError } from './format.js';
import { dispatchCommand } from './registry.js';

const USAGE_ERROR_CODES: ReadonlySet<string> = new Set([
  'E_USAGE',
  'E_UNKNOWN_FLAG',
  'E_UNKNOWN_ACTION',
  'E_UNKNOWN_RESOURCE',
  'E_INVALID_INPUT',
  'E_INVALID_ID',
  'E_INVALID_STATUS',
  'E_INVALID_SECTION_SLUG',
  'E_INVALID_FACT_REF',
  'E_INVALID_PATH',
  'E_MISSING_OUTCOME',
  'E_KIND_MISMATCH',
]);

function scanTrailingGlobalOptions(head: ParsedCommandHead): GlobalOptions {
  let cwd = head.global.cwd;
  let json = head.global.json;
  let noBuild = head.global.noBuild;
  let help = head.global.help;

  for (let i = 0; i < head.rest.length; i += 1) {
    const token = head.rest[i];
    if (token === undefined || token === '--') break;
    if (token === '--json') json = true;
    else if (token === '--no-build') noBuild = true;
    else if (token === '-h' || token === '--help') help = true;
    else if (token === '-C') {
      const next = head.rest[i + 1];
      if (next === undefined) {
        throw new ProofMapError('E_USAGE', "Option '-C' requires a directory argument.");
      }
      cwd = next;
      i += 1;
    } else if (token.startsWith('-C=')) {
      const value = token.slice(3);
      if (value.length === 0) {
        throw new ProofMapError('E_USAGE', "Option '-C' requires a non-empty directory argument.");
      }
      cwd = value;
    }
  }

  return {
    ...(cwd !== undefined ? { cwd } : {}),
    json,
    noBuild,
    help,
  };
}

function needsWorkspace(head: ParsedCommandHead, global: GlobalOptions): boolean {
  if (head.resource.kind !== 'root') return true;
  if (head.action === 'init') return false;
  if (head.action === 'describe' || global.help) return false;
  return true;
}

export function classifyExitCode(err: unknown): number {
  if (err instanceof ProofMapError && USAGE_ERROR_CODES.has(err.code)) {
    return 2;
  }
  return 1;
}

export async function runCli(argv: readonly string[], cwd = process.cwd()): Promise<number> {
  try {
    const parsedHead = parseCommandHead(argv);
    const effectiveGlobal = scanTrailingGlobalOptions(parsedHead);
    const head: ParsedCommandHead = { ...parsedHead, global: effectiveGlobal };

    let store: WorkspaceStore | undefined;
    if (needsWorkspace(head, effectiveGlobal)) {
      const rootDir = await discoverWorkspaceRoot({
        ...(effectiveGlobal.cwd !== undefined ? { cwdOverride: effectiveGlobal.cwd } : {}),
        startDir: cwd,
      });
      store = new WorkspaceStore({ rootDir });
    }

    const output = await dispatchCommand({
      head,
      cwd,
      ...(store !== undefined ? { store } : {}),
    });

    const rendered = effectiveGlobal.json
      ? JSON.stringify(output.json, null, 2)
      : output.text;
    process.stdout.write(`${rendered}\n`);
    return output.exitCode ?? 0;
  } catch (err) {
    process.stderr.write(`${formatError(err)}\n`);
    return classifyExitCode(err);
  }
}

function isDirectEntry(): boolean {
  const entry = process.argv[1];
  if (!entry) return false;
  try {
    const a = path.resolve(fs.realpathSync(entry));
    const b = path.resolve(fs.realpathSync(fileURLToPath(import.meta.url)));
    return process.platform === 'win32' ? a.toLowerCase() === b.toLowerCase() : a === b;
  } catch {
    return false;
  }
}

if (isDirectEntry()) {
  const code = await runCli(process.argv.slice(2));
  process.exitCode = code;
}
