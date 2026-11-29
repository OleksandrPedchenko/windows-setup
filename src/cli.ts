import { join, resolve } from 'node:path';
import { realpath } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { downloadToCache, defaultCacheRoot, importToCache } from './cache.js';
import { discover } from './descriptors.js';
import { compare, readLock, writeLock, type LockEntry } from './lock.js';
import { ManualSourceError, resolveDownloadUrl, resolveMetadata, type ResolvedArtifact } from './providers.js';
import { canonicalPath, isWithin } from './paths.js';
import { deploy, selectFiles, targetFreeBytes, validateTarget, verifyTarget, type Profile } from './deploy.js';
import { generateVentoyConfig } from './ventoy.js';

interface Options {
  root?: string;
  output?: (line: string) => void;
  fetcher?: typeof fetch;
}

interface CheckResult {
  destination: string;
  status: string;
  previous?: LockEntry;
  current?: LockEntry;
  error?: string;
}

const repositoryRoot = fileURLToPath(new URL('../../', import.meta.url));

function lockEntry(value: ResolvedArtifact): LockEntry {
  return { filename: value.filename, ...(value.version && { version: value.version }), ...(value.sha256 && { sha256: value.sha256 }), ...(value.sizeBytes && { sizeBytes: value.sizeBytes }) };
}

function describe(entry?: LockEntry): string {
  if (!entry) return '-';
  return [`version=${entry.version || '?'}`, `file=${entry.filename}`, `sha256=${entry.sha256 || '?'}`, `size=${entry.sizeBytes === undefined ? '?' : `${entry.sizeBytes} bytes`}`].join(', ');
}

function cell(value: string): string {
  return value.replaceAll('|', '\\|').replaceAll('\n', ' ');
}

function assertExternalCache(root: string, cache: string): void {
  if (isWithin(root, cache)) throw new Error('cache must be outside the repository');
}

async function validateCache(root: string, cache: string): Promise<void> {
  assertExternalCache(resolve(root), resolve(cache));
  const canonicalRoot = await realpath(root);
  for (const path of [cache, join(cache, 'artifacts'), join(cache, 'temporary'), join(cache, 'index.json')]) {
    assertExternalCache(canonicalRoot, await canonicalPath(path));
  }
}

export async function main(args: string[], options: Options = {}): Promise<number> {
  const root = options.root || repositoryRoot;
  const output = options.output || console.log;
  const fetcher = options.fetcher || fetch;
  const [command, ...rest] = args;
  if (!command || !['list', 'validate', 'check-updates', 'download', 'import', 'plan', 'build', 'sync', 'verify'].includes(command)) throw new Error('usage: toolkit <list|validate|check-updates|download|import|plan|build|sync|verify>');
  const artifacts = await discover(join(root, 'drive'));
  if (command === 'list' || command === 'validate') {
    if (rest.length) throw new Error(`${command} accepts no arguments`);
    if (command === 'validate') { await generateVentoyConfig(root, artifacts); output(`Valid: ${artifacts.length} descriptors and Ventoy configuration`); }
    else for (const item of artifacts) output(`${item.destination}\t${item.descriptor.name}\t${item.descriptor.source.provider}`);
    return 0;
  }
  const lockPath = join(root, 'toolkit.lock.json');
  const lock = await readLock(lockPath);
  if (command === 'check-updates') {
    let write = false;
    let report: 'text' | 'json' | 'markdown' = 'text';
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--write-lock') write = true;
      else if (rest[i] === '--report' && ['json', 'markdown'].includes(rest[i + 1])) report = rest[++i] as 'json' | 'markdown';
      else throw new Error(`unknown option: ${rest[i]}`);
    }
    const next: Record<string, LockEntry> = {};
    const results: CheckResult[] = [];
    for (const artifact of artifacts) {
      const previous = lock[artifact.destination];
      try {
        const current = lockEntry(await resolveMetadata(artifact.descriptor, fetcher));
        const status = compare(previous, current);
        next[artifact.destination] = (status === 'identity-unknown' || status === 'up-to-date') && previous ? previous : current;
        results.push({ destination: artifact.destination, status, ...(previous && { previous }), current });
      } catch (error) {
        if (previous) next[artifact.destination] = previous;
        results.push({ destination: artifact.destination, status: error instanceof ManualSourceError ? 'manual-check-required' : 'source-unavailable', ...(previous && { previous }), error: error instanceof ManualSourceError ? 'manual download required' : String(error) });
      }
    }
    if (write) await writeLock(lockPath, next);
    if (report === 'json') output(JSON.stringify(results, null, 2));
    else if (report === 'markdown') {
      output('| Destination | Status | Previous | Current | Error |\n|---|---|---|---|---|');
      for (const result of results) output(`| ${cell(result.destination)} | ${result.status} | ${cell(describe(result.previous))} | ${cell(describe(result.current))} | ${cell(result.error || '-')} |`);
    } else for (const result of results) output(`${result.status}\t${result.destination}\told: ${describe(result.previous)}\tnew: ${describe(result.current)}${result.error ? `\terror: ${result.error}` : ''}`);
    return results.some(result => result.status === 'source-unavailable') ? 1 : 0;
  }
  if (['plan', 'build', 'sync', 'verify'].includes(command)) {
    let cache = defaultCacheRoot();
    let target: string | undefined;
    let profile: Profile | undefined;
    let dryRun = false;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--cache' && rest[i + 1]) cache = rest[++i];
      else if ((rest[i] === '--target' || rest[i] === '--output') && rest[i + 1]) {
        if (target || (command === 'build' ? rest[i] !== '--output' : rest[i] !== '--target')) throw new Error(`invalid target option: ${rest[i]}`);
        target = rest[++i];
      } else if (rest[i] === '--profile' && rest[i + 1]) {
        const value = rest[++i];
        if (!['essential', 'standard', 'full'].includes(value)) throw new Error(`unknown profile: ${value}`);
        profile = value as Profile;
      } else if (rest[i] === '--dry-run' && (command === 'build' || command === 'sync')) dryRun = true;
      else throw new Error(`unknown option: ${rest[i]}`);
    }
    if (command === 'verify') {
      if (!target || profile || dryRun) throw new Error('usage: toolkit verify --target PATH');
      const results = await verifyTarget(root, cache, resolve(target));
      for (const result of results) output(`${result.status === 'unchanged' ? 'ok' : result.reason}\t${result.destination}`);
      return results.some(result => result.status === 'conflict') ? 1 : 0;
    }
    if (command !== 'plan' && !target) throw new Error(command === 'build' ? 'usage: toolkit build --output PATH [--profile NAME] [--cache PATH] [--dry-run]' : 'usage: toolkit sync --target PATH [--profile NAME] [--cache PATH] [--dry-run]');
    await validateCache(root, cache);
    const selection = await selectFiles(root, cache, artifacts, lock, profile);
    if (command === 'plan') {
      for (const file of selection.files) output(`${file.issue ? 'missing' : file.kind === 'ordinary' ? 'source' : 'cached'}\t${file.destination}\t${file.version || '-'}\t${file.sizeBytes ?? file.estimatedBytes ?? '?'} bytes${file.sizeIsEstimate ? ' (estimate)' : ''}${file.issue ? `\t${file.issue}` : ''}`);
      output(`Known size: ${selection.knownBytes} bytes; estimated extra: ${selection.estimatedBytes} bytes; uncertain: ${selection.uncertain.length}; missing: ${selection.missing.length}`);
      if (target) { await validateTarget(root, cache, resolve(target), 'verify'); output(`Target free: ${await targetFreeBytes(target)} bytes`); }
      return selection.missing.length ? 1 : 0;
    }
    const result = await deploy(root, cache, resolve(target!), command as 'build' | 'sync', selection, profile, dryRun);
    for (const action of result.actions) output(`${action.status}\t${action.destination}${action.reason ? `\t${action.reason}` : ''}`);
    output(`Staging including state reserve: ${result.requiredBytes} bytes; free: ${result.freeBytes} bytes${dryRun ? '; dry run' : ''}`);
    return result.actions.some(action => action.status === 'conflict') ? 1 : 0;
  }
  const positionals: string[] = [];
  let cache = defaultCacheRoot();
  for (let i = 0; i < rest.length; i++) {
    if (rest[i] === '--cache' && rest[i + 1]) cache = rest[++i];
    else if (!rest[i].startsWith('--')) positionals.push(rest[i]);
    else throw new Error(`unknown argument: ${rest[i]}`);
  }
  const [destination, sourcePath] = positionals;
  if (!destination || positionals.length !== (command === 'import' ? 2 : 1)) throw new Error(command === 'import'
    ? 'usage: toolkit import <destination> <file> [--cache PATH]'
    : 'usage: toolkit download <destination> [--cache PATH]');
  await validateCache(root, cache);
  const selected = artifacts.find(item => item.destination === destination);
  if (!selected) throw new Error(`unknown artifact: ${destination}`);
  const locked = lock[destination];
  if (!locked) throw new Error(`no lock entry for ${destination}; run check-updates --write-lock first`);
  if (command === 'import') {
    const saved = await importToCache(destination, resolve(sourcePath), locked, cache, (received, total) => {
      output(`${(received / 1048576).toFixed(1)} MiB / ${(total / 1048576).toFixed(1)} MiB`);
    });
    output(`${saved.reused ? 'Cached' : 'Imported'} ${destination}: ${saved.path} (expected SHA-256 verified)`);
    return 0;
  }
  const current = await resolveMetadata(selected.descriptor, fetcher);
  if (['filename', 'version', 'sha256', 'sizeBytes'].some(key => locked[key as keyof LockEntry] !== current[key as keyof ResolvedArtifact])) {
    throw new Error(`${destination} differs from the lock; run check-updates before downloading`);
  }
  current.downloadUrl ||= await resolveDownloadUrl(selected.descriptor, fetcher);
  const saved = await downloadToCache(destination, current, cache, fetcher, (received, total) => {
    output(`${(received / 1048576).toFixed(1)} MiB${total ? ` / ${(total / 1048576).toFixed(1)} MiB` : ''}`);
  });
  output(`${saved.reused ? 'Cached' : 'Downloaded'} ${destination}: ${saved.path} (${saved.verifiedAgainstUpstream ? 'expected SHA-256 verified' : 'local SHA-256 only; upstream integrity unverified'})`);
  return 0;
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).then(code => { process.exitCode = code; }).catch(error => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}
