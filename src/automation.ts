import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { discover } from './descriptors.js';
import { readLock } from './lock.js';

export interface ToolkitResult { code: number; output: string }
export type ToolkitRunner = (args: string[]) => Promise<ToolkitResult>;
export type CommandRunner = (file: string, args: string[]) => Promise<string>;
interface UpdateResult { status: 'created' | 'pending' | 'unchanged'; url?: string; changed?: string[]; notificationError?: string }
interface UpdateOptions {
  base: string;
  command: CommandRunner;
  toolkit: ToolkitRunner;
  notify?: (text: string) => Promise<void>;
  now?: Date;
}

export function meaningfulUpdates(results: { destination: string; status: string }[]): string[] {
  const meaningful = new Set(['previously-unresolved', 'version-changed', 'refreshed-image', 'upstream-image-changed', 'metadata-changed', 'checksum-available']);
  return results.filter(result => meaningful.has(result.status)).map(result => result.destination);
}

function parseReport(output: string): { destination: string; status: string }[] {
  const report: unknown = JSON.parse(output);
  if (!Array.isArray(report) || !report.every(item => item && typeof item === 'object' && typeof item.destination === 'string' && typeof item.status === 'string')) {
    throw new Error('invalid check-updates JSON report');
  }
  return report;
}

export async function runScheduledUpdate(options: UpdateOptions): Promise<UpdateResult> {
  const { base, command, toolkit, notify } = options;
  let lockTouched = false;
  let branchCreated = false;
  try {
    if ((await command('git', ['status', '--porcelain'])).trim()) throw new Error('automation requires a clean checkout');
    if ((await command('git', ['branch', '--show-current'])).trim() !== base) throw new Error(`automation must run on base branch ${base}`);
    await command('git', ['pull', '--ff-only', 'origin', base]);
    const head = (await command('git', ['rev-parse', 'HEAD'])).trim();
    const remote = (await command('git', ['rev-parse', `origin/${base}`])).trim();
    if (!head || head !== remote) throw new Error(`local ${base} differs from origin/${base}`);
    const existing: unknown = JSON.parse(await command('gh', ['pr', 'list', '--state', 'open', '--base', base, '--json', 'headRefName', '--limit', '100']));
    if (!Array.isArray(existing)) throw new Error('invalid gh pr list output');
    if (existing.some(item => item && typeof item === 'object' && typeof item.headRefName === 'string' && item.headRefName.startsWith('codex/ventoy-update-'))) {
      return { status: 'pending' };
    }
    lockTouched = true;
    const result = await toolkit(['check-updates', '--write-lock', '--report', 'json']);
    const report = parseReport(result.output);
    const changed = meaningfulUpdates(report);
    if (result.code !== 0 && !changed.length) {
      const unavailable = report.filter(item => item.status === 'source-unavailable').map(item => item.destination);
      throw new Error(unavailable.length ? `metadata provider unavailable: ${unavailable.join(', ')}` : `metadata check failed with exit code ${result.code}`);
    }
    const diff = await command('git', ['diff', '--name-only', '--', 'toolkit.lock.json']);
    if (!changed.length || !diff.split('\n').includes('toolkit.lock.json')) {
      await command('git', ['restore', '--', 'toolkit.lock.json']);
      lockTouched = false;
      return { status: 'unchanged' };
    }
    const branch = `codex/ventoy-update-${(options.now || new Date()).toISOString().replace(/[-:]/g, '').replace(/\.\d{3}/, '')}`;
    await command('git', ['switch', '-c', branch]);
    branchCreated = true;
    await command('git', ['add', '--', 'toolkit.lock.json']);
    await command('git', ['commit', '-m', `Update Ventoy artifact lock (${changed.length})`]);
    await command('git', ['push', 'origin', branch]);
    const directory = await mkdtemp(join(tmpdir(), 'ventoy-update-pr-'));
    let url: string;
    try {
      const body = join(directory, 'body.md');
      await writeFile(body, `## Upstream changes\n\n${changed.map(destination => `- \`${destination}\``).join('\n')}\n\nMetadata-only update. Review the lock diff before merging. Cached ISOs and USB drives are unchanged.${result.code ? '\n\nSome providers were unavailable; their previous lock entries were retained.' : ''}\n`);
      url = (await command('gh', ['pr', 'create', '--base', base, '--head', branch, '--title', `Update Ventoy artifact lock (${changed.length})`, '--body-file', body])).trim();
    } finally { await rm(directory, { recursive: true, force: true }); }
    await command('git', ['switch', base]);
    branchCreated = false;
    lockTouched = false;
    let notificationError: string | undefined;
    if (notify) { try { await notify(`Ventoy update PR: ${url}`); } catch (error) { notificationError = String(error); } }
    return { status: 'created', url, changed, ...(notificationError && { notificationError }) };
  } catch (error) {
    if (branchCreated) { try { await command('git', ['switch', base]); } catch { /* keep the original failure */ } }
    if (lockTouched) { try { await command('git', ['restore', '--', 'toolkit.lock.json']); } catch { /* keep the original failure */ } }
    if (notify) {
      try { await notify('Ventoy update job failed; inspect the service journal.'); } catch { /* preserve the original failure */ }
    }
    throw error;
  }
}

export async function refreshCache(root: string, cache: string, profile: string | undefined, toolkit: ToolkitRunner): Promise<{ downloaded: string[]; skipped: string[]; failed: string[] }> {
  const artifacts = await discover(join(root, 'drive'));
  const lock = await readLock(join(root, 'toolkit.lock.json'));
  const downloaded: string[] = [];
  const skipped: string[] = [];
  const failed: string[] = [];
  for (const item of artifacts) {
    if (profile && !item.descriptor.profiles?.includes(profile)) continue;
    if (item.descriptor.source.provider === 'manual' || !lock[item.destination]?.sha256) { skipped.push(item.destination); continue; }
    try {
      const result = await toolkit(['download', item.destination, '--cache', cache]);
      (result.code === 0 ? downloaded : failed).push(item.destination);
    } catch { failed.push(item.destination); }
  }
  return { downloaded, skipped, failed };
}
