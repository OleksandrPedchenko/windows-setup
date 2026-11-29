import { createHash, randomUUID } from 'node:crypto';
import { copyFile, lstat, mkdir, readFile, readdir, rename, rm, stat, statfs, writeFile, realpath } from 'node:fs/promises';
import { constants } from 'node:fs';
import { basename, dirname, join, parse, relative, resolve, sep } from 'node:path';
import { fileHash } from './cache.js';
import type { Artifact } from './descriptors.js';
import type { Lock, LockEntry } from './lock.js';
import { canonicalPath, isWithin } from './paths.js';
import { generateVentoyConfig } from './ventoy.js';

export type Profile = 'essential' | 'standard' | 'full';
export interface SelectedFile {
  destination: string;
  source?: string;
  content?: string;
  sha256?: string;
  sizeBytes?: number;
  estimatedBytes?: number;
  sizeIsEstimate?: boolean;
  version?: string;
  kind: 'artifact' | 'ordinary';
  issue?: string;
}
export interface Selection {
  files: SelectedFile[];
  knownBytes: number;
  estimatedBytes: number;
  uncertain: string[];
  missing: string[];
}
export interface Action { destination: string; status: 'add' | 'update' | 'unchanged' | 'conflict'; reason?: string; sizeBytes: number }
interface InstalledEntry { sha256: string; version?: string }
interface InstalledState { schemaVersion: 1; profile?: Profile; lastSynced: string; files: Record<string, InstalledEntry> }
const hashPattern = /^[a-f\d]{64}$/i;
const safePart = /^[^<>:"|?*\\/\x00-\x1f.][^<>:"|?*\\/\x00-\x1f]*$/;

function safeRelative(path: string): boolean {
  return !!path && !path.startsWith('/') && !/^\.toolkit(?:\/|$)/i.test(path) && path.split('/').every(part => safePart.test(part) && part !== '..' && !/[. ]$/.test(part) && !/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part));
}

async function optionalStat(path: string) {
  try { return await lstat(path); }
  catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return undefined; throw error; }
}

async function collectOrdinary(drive: string, descriptorPaths: Set<string>, artifactPaths: Set<string>, selectedArchives: Set<string>, knownArchives: Set<string>): Promise<SelectedFile[]> {
  const files: SelectedFile[] = [];
  async function visit(dir: string): Promise<void> {
    for (const entry of await readdir(dir, { withFileTypes: true })) {
      if (entry.name === '.DS_Store' || entry.name.toLowerCase() === 'packages.local.json') continue;
      const path = join(dir, entry.name);
      const destination = relative(drive, path).split(sep).join('/');
      if (!safeRelative(destination)) throw new Error(`unsafe drive path: ${destination}`);
      if (entry.isSymbolicLink()) throw new Error(`symlink under drive/: ${destination}`);
      if (entry.isDirectory()) { if (entry.name.toLowerCase() !== 'downloads') await visit(path); continue; }
      if (!entry.isFile()) throw new Error(`unsupported drive entry: ${destination}`);
      if (descriptorPaths.has(destination) || artifactPaths.has(destination) || destination === 'ventoy/ventoy.json') continue;
      if (knownArchives.has(destination) && !selectedArchives.has(destination)) continue;
      if (/\.(iso|img|exe|zip|msi|7z|tar\.(?:gz|bz2|xz|lzma))$/i.test(destination) && !selectedArchives.has(destination)) {
        throw new Error(`unmanaged binary under drive/: ${destination}`);
      }
      const info = await stat(path);
      files.push({ destination, source: path, sha256: await fileHash(path), sizeBytes: info.size, kind: 'ordinary' });
    }
  }
  await visit(drive);
  return files;
}

export async function selectFiles(root: string, cache: string, artifacts: Artifact[], lock: Lock, profile?: Profile): Promise<Selection> {
  const descriptorPaths = new Set(artifacts.map(item => `${item.destination}.json`));
  const artifactPaths = new Set(artifacts.map(item => item.destination));
  const selectedArtifacts = artifacts.filter(item => !profile || item.descriptor.profiles?.includes(profile));
  const archivePath = (item: Artifact) => item.descriptor.ventoy?.injection?.slice(1);
  const knownArchives = new Set(artifacts.map(archivePath).filter((path): path is string => !!path));
  const selectedArchives = new Set(selectedArtifacts.map(archivePath).filter((path): path is string => !!path));
  const files = await collectOrdinary(join(root, 'drive'), descriptorPaths, artifactPaths, selectedArchives, knownArchives);
  const config = await generateVentoyConfig(root, selectedArtifacts);
  if (config !== undefined) files.push({ destination: 'ventoy/ventoy.json', content: config, sha256: createHash('sha256').update(config).digest('hex'), sizeBytes: Buffer.byteLength(config), kind: 'ordinary' });
  for (const item of selectedArtifacts) {
    const locked = lock[item.destination];
    const selected: SelectedFile = { destination: item.destination, kind: 'artifact', ...(locked?.version && { version: locked.version }) };
    selected.estimatedBytes = locked?.sizeBytes || item.descriptor.estimatedSizeBytes;
    selected.sizeIsEstimate = !locked?.sizeBytes && !!item.descriptor.estimatedSizeBytes;
    if (!locked?.sha256) selected.issue = 'no locked SHA-256';
    else {
      const source = join(cache, 'artifacts', locked.sha256);
      const info = await optionalStat(source);
      if (!info?.isFile()) selected.issue = 'missing verified cache file';
      else if (locked.sizeBytes && info.size !== locked.sizeBytes) selected.issue = 'cached size mismatch';
      else if (await fileHash(source) !== locked.sha256) selected.issue = 'cached checksum mismatch';
      else { selected.source = source; selected.sha256 = locked.sha256; selected.sizeBytes = info.size; selected.sizeIsEstimate = false; }
    }
    files.push(selected);
  }
  files.sort((a, b) => a.destination.localeCompare(b.destination, 'en'));
  const destinations = new Set<string>();
  for (const file of files) {
    const key = file.destination.toLowerCase();
    if (destinations.has(key)) throw new Error(`case-insensitive destination collision: ${file.destination}`);
    destinations.add(key);
  }
  const uncertain = files.filter(file => file.sizeIsEstimate || (file.estimatedBytes === undefined && file.sizeBytes === undefined)).map(file => file.destination);
  const missing = files.filter(file => file.issue).map(file => `${file.destination}: ${file.issue}`);
  const knownBytes = files.reduce((sum, file) => sum + (file.sizeIsEstimate ? 0 : file.sizeBytes ?? file.estimatedBytes ?? 0), 0);
  const estimatedBytes = files.reduce((sum, file) => sum + (file.sizeIsEstimate ? file.estimatedBytes ?? 0 : 0), 0);
  return { files, knownBytes, estimatedBytes, uncertain, missing };
}

function validateState(raw: unknown): InstalledState {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) throw new Error('invalid installed state');
  const value = raw as Record<string, unknown>;
  if (value.schemaVersion !== 1 || typeof value.lastSynced !== 'string' || !value.files || typeof value.files !== 'object' || Array.isArray(value.files)) throw new Error('invalid installed state');
  if (value.profile !== undefined && !['essential', 'standard', 'full'].includes(String(value.profile))) throw new Error('invalid installed profile');
  const files: Record<string, InstalledEntry> = Object.create(null);
  for (const [path, entry] of Object.entries(value.files)) {
    if (!safeRelative(path) || !entry || typeof entry !== 'object' || Array.isArray(entry)) throw new Error(`invalid installed path: ${path}`);
    const record = entry as Record<string, unknown>;
    if (typeof record.sha256 !== 'string' || !hashPattern.test(record.sha256) || (record.version !== undefined && typeof record.version !== 'string')) throw new Error(`invalid installed entry: ${path}`);
    files[path] = { sha256: record.sha256.toLowerCase(), ...(record.version && { version: record.version as string }) };
  }
  return { schemaVersion: 1, ...(value.profile !== undefined ? { profile: value.profile as Profile } : {}), lastSynced: value.lastSynced, files };
}

async function safeTargetPath(target: string, destination: string): Promise<string> {
  if (destination !== '.toolkit/installed.json' && !safeRelative(destination)) throw new Error(`unsafe destination: ${destination}`);
  let current = target;
  const parts = destination.split('/');
  for (let i = 0; i < parts.length; i++) {
    current = join(current, parts[i]);
    const info = await optionalStat(current);
    if (info?.isSymbolicLink()) throw new Error(`symlink in target path: ${destination}`);
    if (info && i < parts.length - 1 && !info.isDirectory()) throw new Error(`non-directory in target path: ${destination}`);
  }
  return current;
}

async function readState(target: string): Promise<InstalledState> {
  const path = await safeTargetPath(target, '.toolkit/installed.json');
  try { return validateState(JSON.parse(await readFile(path, 'utf8'))); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { schemaVersion: 1, lastSynced: '', files: Object.create(null) };
    throw error;
  }
}

export async function validateTarget(root: string, cache: string, target: string, mode: 'build' | 'sync' | 'verify'): Promise<void> {
  const raw = resolve(target);
  if (raw === parse(raw).root) throw new Error('filesystem root is not a valid target');
  const targetInfo = await optionalStat(raw);
  if (targetInfo && !targetInfo.isDirectory()) throw new Error('target must be a directory, not a symlink or file');
  if (!targetInfo && mode !== 'build') throw new Error('target directory does not exist');
  const actual = await canonicalPath(raw);
  const repo = await realpath(root);
  const drive = join(repo, 'drive');
  const cachePath = await canonicalPath(cache);
  if (isWithin(actual, repo) || isWithin(drive, actual) || (mode === 'sync' && isWithin(repo, actual)) || isWithin(cachePath, actual) || isWithin(actual, cachePath)) {
    throw new Error('unsafe target path');
  }
}

export async function targetFreeBytes(target: string): Promise<number> {
  let current = resolve(target);
  for (;;) {
    try { const info = await statfs(current); return Number(info.bavail) * Number(info.bsize); }
    catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const parent = dirname(current);
      if (parent === current) throw error;
      current = parent;
    }
  }
}

export async function deploy(root: string, cache: string, target: string, mode: 'build' | 'sync', selection: Selection, profile?: Profile, dryRun = false): Promise<{ actions: Action[]; requiredBytes: number; freeBytes: number }> {
  await validateTarget(root, cache, target, mode);
  const state = await readState(target);
  const actions: Action[] = [];
  for (const file of selection.files) {
    const path = await safeTargetPath(target, file.destination);
    const info = await optionalStat(path);
    if (file.issue || !file.sha256 || (!file.source && file.content === undefined)) { actions.push({ destination: file.destination, status: 'conflict', reason: file.issue || 'missing source', sizeBytes: 0 }); continue; }
    if (!info) { actions.push({ destination: file.destination, status: 'add', sizeBytes: file.sizeBytes! }); continue; }
    if (!info.isFile()) { actions.push({ destination: file.destination, status: 'conflict', reason: 'destination is not a regular file', sizeBytes: 0 }); continue; }
    const actual = await fileHash(path);
    if (actual === file.sha256) actions.push({ destination: file.destination, status: 'unchanged', sizeBytes: 0 });
    else if (Object.hasOwn(state.files, file.destination) && state.files[file.destination].sha256 === actual) actions.push({ destination: file.destination, status: 'update', sizeBytes: file.sizeBytes! });
    else actions.push({ destination: file.destination, status: 'conflict', reason: 'unmanaged or modified destination', sizeBytes: 0 });
  }
  const requiredBytes = 65536 + actions.reduce((sum, action) => sum + (action.status === 'add' || action.status === 'update' ? action.sizeBytes : 0), 0);
  const freeBytes = await targetFreeBytes(target);
  if (dryRun) return { actions, requiredBytes, freeBytes };
  const conflicts = actions.filter(action => action.status === 'conflict');
  if (conflicts.length) throw new Error(`deployment conflict: ${conflicts.map(item => `${item.destination} (${item.reason})`).join(', ')}`);
  if (requiredBytes > freeBytes) throw new Error(`insufficient free space: need ${requiredBytes} bytes, have ${freeBytes} bytes; free space before retrying`);
  await mkdir(target, { recursive: true });
  for (const action of actions) {
    if (action.status !== 'add' && action.status !== 'update') continue;
    const file = selection.files.find(item => item.destination === action.destination)!;
    const path = await safeTargetPath(target, action.destination);
    await mkdir(dirname(path), { recursive: true });
    await safeTargetPath(target, action.destination);
    const temporary = join(dirname(path), `.${basename(path)}.${randomUUID()}.part`);
    try {
      if (file.content !== undefined) await writeFile(temporary, file.content, { flag: 'wx' });
      else await copyFile(file.source!, temporary, constants.COPYFILE_EXCL);
      if ((await stat(temporary)).size !== file.sizeBytes || await fileHash(temporary) !== file.sha256) throw new Error(`staged checksum mismatch: ${action.destination}`);
      const current = await optionalStat(path);
      if (action.status === 'add' ? !!current : !current?.isFile() || await fileHash(path) !== state.files[action.destination]?.sha256) {
        throw new Error(`destination changed while staging: ${action.destination}`);
      }
      await rename(temporary, path);
    } finally { await rm(temporary, { force: true }); }
  }
  const files: Record<string, InstalledEntry> = Object.assign(Object.create(null), state.files);
  for (const file of selection.files) files[file.destination] = { sha256: file.sha256!, ...(file.version && { version: file.version }) };
  const next: InstalledState = { schemaVersion: 1, ...(profile && { profile }), lastSynced: new Date().toISOString(), files };
  const statePath = await safeTargetPath(target, '.toolkit/installed.json');
  await mkdir(dirname(statePath), { recursive: true });
  const temporary = `${statePath}.${randomUUID()}.tmp`;
  try { await writeFile(temporary, `${JSON.stringify(next, null, 2)}\n`, { flag: 'wx' }); await rename(temporary, statePath); }
  finally { await rm(temporary, { force: true }); }
  return { actions, requiredBytes, freeBytes };
}

export async function verifyTarget(root: string, cache: string, target: string): Promise<Action[]> {
  await validateTarget(root, cache, target, 'verify');
  const state = await readState(target);
  if (!state.lastSynced) throw new Error('target has no installed state');
  const actions: Action[] = [];
  for (const [destination, installed] of Object.entries(state.files)) {
    const path = await safeTargetPath(target, destination);
    const info = await optionalStat(path);
    if (!info?.isFile()) actions.push({ destination, status: 'conflict', reason: 'missing installed file', sizeBytes: 0 });
    else if (await fileHash(path) !== installed.sha256) actions.push({ destination, status: 'conflict', reason: 'installed checksum mismatch', sizeBytes: info.size });
    else actions.push({ destination, status: 'unchanged', sizeBytes: info.size });
  }
  return actions;
}
