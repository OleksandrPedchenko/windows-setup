import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { meaningfulUpdates, runScheduledUpdate, refreshCache } from '../src/automation.js';
import { writeLock } from '../src/lock.js';

test('only meaningful upstream changes qualify for an update PR', () => {
  const results = [
    { destination: 'ISO/new.iso', status: 'previously-unresolved' },
    { destination: 'ISO/new-version.iso', status: 'version-changed' },
    { destination: 'ISO/refreshed.iso', status: 'refreshed-image' },
    { destination: 'ISO/renamed.iso', status: 'upstream-image-changed' },
    { destination: 'ISO/metadata.iso', status: 'metadata-changed' },
    { destination: 'ISO/verified.iso', status: 'checksum-available' },
    { destination: 'ISO/unknown.iso', status: 'identity-unknown' },
    { destination: 'ISO/old.iso', status: 'up-to-date' },
    { destination: 'ISO/failure.iso', status: 'source-unavailable' }
  ];
  assert.deepEqual(meaningfulUpdates(results), ['ISO/new.iso', 'ISO/new-version.iso', 'ISO/refreshed.iso', 'ISO/renamed.iso', 'ISO/metadata.iso', 'ISO/verified.iso']);
});

test('scheduled job creates one PR for meaningful lock changes without downloading', async () => {
  const calls: string[] = [];
  const notices: string[] = [];
  const command = async (file: string, args: string[]) => {
    calls.push(`${file} ${args.join(' ')}`);
    if (file === 'git' && args[0] === 'status') return '';
    if (file === 'git' && args[0] === 'branch' && args[1] === '--show-current') return 'main\n';
    if (file === 'git' && args[0] === 'rev-parse') return 'same-commit\n';
    if (file === 'git' && args[0] === 'diff') return 'toolkit.lock.json\n';
    if (file === 'gh' && args[0] === 'pr' && args[1] === 'list') return '[]';
    if (file === 'gh' && args[0] === 'pr' && args[1] === 'create') return 'https://github.com/example/repo/pull/7\n';
    return '';
  };
  const toolkit = async (args: string[]) => {
    assert.deepEqual(args, ['check-updates', '--write-lock', '--report', 'json']);
    return { code: 0, output: JSON.stringify([{ destination: 'ISO/example.iso', status: 'version-changed' }]) };
  };
  const result = await runScheduledUpdate({ base: 'main', command, toolkit, notify: async text => { notices.push(text); }, now: new Date('2026-11-29T12:00:00Z') });
  assert.equal(result.status, 'created');
  assert.equal(result.url, 'https://github.com/example/repo/pull/7');
  assert.ok(calls.some(call => call.startsWith('git push origin codex/ventoy-update-20261129T120000Z')));
  assert.ok(calls.some(call => call.startsWith('gh pr create --base main --head codex/ventoy-update-20261129T120000Z')));
  assert.equal(calls.some(call => call.includes('download')), false);
  assert.match(notices.join('\n'), /pull\/7/);
});

test('scheduled job rejects a local base branch ahead of origin', async () => {
  const calls: string[] = [];
  const command = async (file: string, args: string[]) => {
    calls.push(`${file} ${args.join(' ')}`);
    if (file === 'git' && args[0] === 'status') return '';
    if (file === 'git' && args[0] === 'branch') return 'main\n';
    if (file === 'git' && args[0] === 'rev-parse') return args[1] === 'HEAD' ? 'local-ahead\n' : 'origin-main\n';
    return '';
  };
  await assert.rejects(runScheduledUpdate({ base: 'main', command, toolkit: async () => { throw new Error('must not check metadata'); } }), /differs from origin/);
  assert.equal(calls.some(call => call.startsWith('gh pr create')), false);
});

test('a Telegram failure does not turn a created PR into a failed job', async () => {
  const command = async (file: string, args: string[]) => {
    if (file === 'git' && args[0] === 'status') return '';
    if (file === 'git' && args[0] === 'branch') return 'main\n';
    if (file === 'git' && args[0] === 'rev-parse') return 'same-commit\n';
    if (file === 'git' && args[0] === 'diff') return 'toolkit.lock.json\n';
    if (file === 'gh' && args[1] === 'list') return '[]';
    if (file === 'gh' && args[1] === 'create') return 'https://github.com/example/repo/pull/8\n';
    return '';
  };
  const result = await runScheduledUpdate({ base: 'main', command, toolkit: async () => ({ code: 0, output: JSON.stringify([{ destination: 'ISO/example.iso', status: 'version-changed' }]) }), notify: async () => { throw new Error('Telegram unavailable'); } });
  assert.equal(result.status, 'created');
  assert.equal(result.url, 'https://github.com/example/repo/pull/8');
  assert.match(result.notificationError || '', /Telegram unavailable/);
});

test('scheduled job skips pending PRs and restores a lock with no meaningful changes', async () => {
  const calls: string[] = [];
  let pending = true;
  const command = async (file: string, args: string[]) => {
    calls.push(`${file} ${args.join(' ')}`);
    if (file === 'git' && args[0] === 'status') return '';
    if (file === 'git' && args[0] === 'branch') return 'main\n';
    if (file === 'git' && args[0] === 'rev-parse') return 'same-commit\n';
    if (file === 'gh' && args[0] === 'pr' && args[1] === 'list') return JSON.stringify(pending ? [{ headRefName: 'codex/ventoy-update-old' }] : []);
    return '';
  };
  const toolkit = async () => ({ code: 0, output: JSON.stringify([{ destination: 'ISO/example.iso', status: 'identity-unknown' }]) });
  assert.equal((await runScheduledUpdate({ base: 'main', command, toolkit })).status, 'pending');
  assert.equal(calls.some(call => call.includes('check-updates')), false);
  pending = false;
  assert.equal((await runScheduledUpdate({ base: 'main', command, toolkit })).status, 'unchanged');
  assert.ok(calls.includes('git restore -- toolkit.lock.json'));
  assert.equal(calls.some(call => call.startsWith('gh pr create')), false);
});

test('scheduled job returns to base and reports a failed PR creation', async () => {
  const calls: string[] = [];
  const notices: string[] = [];
  const command = async (file: string, args: string[]) => {
    calls.push(`${file} ${args.join(' ')}`);
    if (file === 'git' && args[0] === 'status') return '';
    if (file === 'git' && args[0] === 'branch') return 'main\n';
    if (file === 'git' && args[0] === 'rev-parse') return 'same-commit\n';
    if (file === 'git' && args[0] === 'diff') return 'toolkit.lock.json\n';
    if (file === 'gh' && args[1] === 'list') return '[]';
    if (file === 'gh' && args[1] === 'create') throw new Error('GitHub unavailable');
    return '';
  };
  const toolkit = async () => ({ code: 0, output: JSON.stringify([{ destination: 'ISO/example.iso', status: 'version-changed' }]) });
  await assert.rejects(runScheduledUpdate({ base: 'main', command, toolkit, notify: async text => { notices.push(text); } }), /GitHub unavailable/);
  assert.ok(calls.includes('git switch main'));
  assert.ok(calls.includes('git restore -- toolkit.lock.json'));
  assert.match(notices.join('\n'), /failed/);
});

test('provider outages without updates fail the scheduled job visibly', async () => {
  const calls: string[] = [];
  const notices: string[] = [];
  const command = async (file: string, args: string[]) => {
    calls.push(`${file} ${args.join(' ')}`);
    if (file === 'git' && args[0] === 'status') return '';
    if (file === 'git' && args[0] === 'branch') return 'main\n';
    if (file === 'git' && args[0] === 'rev-parse') return 'same-commit\n';
    if (file === 'gh' && args[1] === 'list') return '[]';
    return '';
  };
  const toolkit = async () => ({ code: 1, output: JSON.stringify([{ destination: 'ISO/example.iso', status: 'source-unavailable' }]) });
  await assert.rejects(runScheduledUpdate({ base: 'main', command, toolkit, notify: async text => { notices.push(text); } }), /provider unavailable/);
  assert.ok(calls.includes('git restore -- toolkit.lock.json'));
  assert.match(notices.join('\n'), /failed/);
});

test('cache refresh selects locked hashed nonmanual artifacts and reports failures', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ventoy-automation-'));
  try {
    await mkdir(join(root, 'drive', 'ISO'), { recursive: true });
    const direct = (name: string, profiles: string[]) => JSON.stringify({ name, source: { provider: 'direct', url: `https://example.org/${name}.iso` }, profiles });
    await writeFile(join(root, 'drive', 'ISO', 'Essential.iso.json'), direct('Essential', ['essential']));
    await writeFile(join(root, 'drive', 'ISO', 'Full.iso.json'), direct('Full', ['full']));
    await writeFile(join(root, 'drive', 'ISO', 'Manual.iso.json'), JSON.stringify({ name: 'Manual', source: { provider: 'manual' }, profiles: ['essential'] }));
    await writeLock(join(root, 'toolkit.lock.json'), {
      'ISO/Essential.iso': { filename: 'Essential.iso', sha256: 'a'.repeat(64) },
      'ISO/Full.iso': { filename: 'Full.iso', sha256: 'b'.repeat(64) },
      'ISO/Manual.iso': { filename: 'Manual.iso', sha256: 'c'.repeat(64) }
    });
    const calls: string[][] = [];
    const result = await refreshCache(root, '/persistent/cache', 'essential', async args => { calls.push(args); return { code: 1, output: 'upstream unavailable' }; });
    assert.deepEqual(calls, [['download', 'ISO/Essential.iso', '--cache', '/persistent/cache']]);
    assert.deepEqual(result.failed, ['ISO/Essential.iso']);
    assert.deepEqual(result.skipped.sort(), ['ISO/Manual.iso']);
  } finally { await rm(root, { recursive: true, force: true }); }
});
