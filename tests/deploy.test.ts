import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { access, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { main } from '../src/cli.js';
import { writeLock } from '../src/lock.js';
import { deploy, selectFiles } from '../src/deploy.js';
import { discover } from '../src/descriptors.js';

async function fixture() {
  const root = await mkdtemp(join(tmpdir(), 'toolkit-deploy-root-'));
  const cache = await mkdtemp(join(tmpdir(), 'toolkit-deploy-cache-'));
  const target = join(await mkdtemp(join(tmpdir(), 'toolkit-deploy-target-')), 'drive');
  const destination = 'ISO/Windows/Windows11.iso';
  const bytes = Buffer.from('small image v1');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  await mkdir(join(root, 'drive', 'ISO', 'Windows'), { recursive: true });
  await mkdir(join(root, 'drive', 'Tools', 'Scripts'), { recursive: true });
  await mkdir(join(cache, 'artifacts'), { recursive: true });
  await writeFile(join(root, 'drive', `${destination}.json`), JSON.stringify({ name: 'Windows 11', source: { provider: 'manual' }, profiles: ['essential', 'full'] }));
  await writeFile(join(root, 'drive', 'ISO', 'Other.iso.json'), JSON.stringify({ name: 'Other', source: { provider: 'manual' }, profiles: ['full'] }));
  await writeFile(join(root, 'drive', 'Tools', 'Scripts', 'tool.ps1'), 'script fixture');
  await writeFile(join(root, 'drive', 'Tools', 'Scripts', 'packages.local.json'), 'private fixture');
  await writeFile(join(root, 'drive', destination), 'ignored placeholder');
  await writeFile(join(cache, 'artifacts', sha256), bytes);
  await writeLock(join(root, 'toolkit.lock.json'), { [destination]: { filename: 'upstream.iso', version: '1', sha256, sizeBytes: bytes.length } });
  return { root, cache, target, destination, bytes, sha256, cleanup: async () => { await rm(root, { recursive: true, force: true }); await rm(cache, { recursive: true, force: true }); await rm(join(target, '..'), { recursive: true, force: true }); } };
}

test('plan and build select an explicit profile and omit local config and descriptors', async () => {
  const f = await fixture();
  try {
    const plan: string[] = [];
    assert.equal(await main(['plan', '--profile', 'essential', '--cache', f.cache], { root: f.root, output: line => plan.push(line) }), 0);
    assert.match(plan.join('\n'), /Windows11\.iso/);
    assert.doesNotMatch(plan.join('\n'), /Other\.iso|packages\.local/);
    assert.equal(await main(['build', '--output', f.target, '--cache', f.cache, '--profile', 'essential', '--dry-run'], { root: f.root, output: () => {} }), 0);
    await assert.rejects(access(f.target));
    assert.equal(await main(['build', '--output', f.target, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} }), 0);
    assert.deepEqual(await readFile(join(f.target, f.destination)), f.bytes);
    assert.equal(await readFile(join(f.target, 'Tools', 'Scripts', 'tool.ps1'), 'utf8'), 'script fixture');
    await assert.rejects(access(join(f.target, 'Tools', 'Scripts', 'packages.local.json')));
    await assert.rejects(access(join(f.target, `${f.destination}.json`)));
    const state = JSON.parse(await readFile(join(f.target, '.toolkit', 'installed.json'), 'utf8'));
    assert.equal(state.profile, 'essential');
    assert.equal(state.files[f.destination].sha256, f.sha256);
    assert.equal(await main(['verify', '--target', f.target], { root: f.root, output: () => {} }), 0);
    const localOutput = join(f.root, 'build', 'ventoy');
    assert.equal(await main(['build', '--output', localOutput, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} }), 0);
    assert.deepEqual(await readFile(join(localOutput, f.destination)), f.bytes);
    assert.equal(await main(['verify', '--target', localOutput, '--cache', f.cache], { root: f.root, output: () => {} }), 0);
  } finally { await f.cleanup(); }
});

test('sync preserves unrelated files and refuses changed managed files or untracked conflicts', async () => {
  const f = await fixture();
  try {
    await main(['build', '--output', f.target, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} });
    await writeFile(join(f.target, 'notes.txt'), 'keep me');
    const next = Buffer.from('small image v2');
    const nextHash = createHash('sha256').update(next).digest('hex');
    await writeFile(join(f.cache, 'artifacts', nextHash), next);
    await writeLock(join(f.root, 'toolkit.lock.json'), { [f.destination]: { filename: 'upstream-v2.iso', version: '2', sha256: nextHash, sizeBytes: next.length } });
    await writeFile(join(f.target, f.destination), 'user changed this');
    await assert.rejects(main(['sync', '--target', f.target, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} }), /conflict/);
    assert.equal(await readFile(join(f.target, f.destination), 'utf8'), 'user changed this');
    await writeFile(join(f.target, f.destination), f.bytes);
    assert.equal(await main(['sync', '--target', f.target, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} }), 0);
    assert.deepEqual(await readFile(join(f.target, f.destination)), next);
    assert.equal(await readFile(join(f.target, 'notes.txt'), 'utf8'), 'keep me');
    const state = JSON.parse(await readFile(join(f.target, '.toolkit', 'installed.json'), 'utf8'));
    assert.equal(state.files[f.destination].version, '2');
    await writeFile(join(f.root, 'drive', 'Tools', 'Scripts', 'new.ps1'), 'desired');
    await writeFile(join(f.target, 'Tools', 'Scripts', 'new.ps1'), 'unmanaged');
    await assert.rejects(main(['sync', '--target', f.target, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} }), /conflict/);
  } finally { await f.cleanup(); }
});

test('verify reports missing or modified installed files and sync rejects symlink destinations', async () => {
  const f = await fixture();
  try {
    await main(['build', '--output', f.target, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} });
    await rm(join(f.target, f.destination));
    assert.equal(await main(['verify', '--target', f.target], { root: f.root, output: () => {} }), 1);
    if (process.platform !== 'win32') {
      await symlink(join(f.cache, 'artifacts', f.sha256), join(f.target, f.destination));
      await assert.rejects(main(['sync', '--target', f.target, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} }), /symlink/);
      await rm(join(f.target, f.destination));
    }
    await writeFile(join(f.target, f.destination), 'tampered');
    assert.equal(await main(['verify', '--target', f.target], { root: f.root, output: () => {} }), 1);
  } finally { await f.cleanup(); }
});

test('failed staged copy keeps the old image and installed state', async () => {
  const f = await fixture();
  try {
    await main(['build', '--output', f.target, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} });
    const oldState = await readFile(join(f.target, '.toolkit', 'installed.json'));
    const next = Buffer.from('small image v2');
    const nextHash = createHash('sha256').update(next).digest('hex');
    await writeFile(join(f.cache, 'artifacts', nextHash), next);
    const nextLock = { [f.destination]: { filename: 'new.iso', version: '2', sha256: nextHash, sizeBytes: next.length } };
    const selected = await selectFiles(f.root, f.cache, await discover(join(f.root, 'drive')), nextLock, 'essential');
    await writeFile(join(f.cache, 'artifacts', nextHash), 'tampered source');
    await assert.rejects(deploy(f.root, f.cache, f.target, 'sync', selected, 'essential'), /staged checksum mismatch/);
    assert.deepEqual(await readFile(join(f.target, f.destination)), f.bytes);
    assert.deepEqual(await readFile(join(f.target, '.toolkit', 'installed.json')), oldState);
  } finally { await f.cleanup(); }
});

test('plan labels estimated sizes and rejects reserved state paths in source tree', async () => {
  const f = await fixture();
  try {
    await writeFile(join(f.root, 'drive', 'ISO', 'Other.iso.json'), JSON.stringify({ name: 'Other', source: { provider: 'manual' }, profiles: ['full'], estimatedSizeBytes: 4096 }));
    const lines: string[] = [];
    assert.equal(await main(['plan', '--profile', 'full', '--cache', f.cache], { root: f.root, output: line => lines.push(line) }), 1);
    assert.match(lines.join('\n'), /Other\.iso.*4096 bytes \(estimate\)/);
    assert.match(lines.join('\n'), /estimated extra: 4096 bytes; uncertain: 1/);
    await mkdir(join(f.root, 'drive', '.Toolkit'));
    await writeFile(join(f.root, 'drive', '.Toolkit', 'installed.json'), '{}');
    await assert.rejects(main(['plan', '--cache', f.cache], { root: f.root, output: () => {} }), /unsafe drive path/);
  } finally { await f.cleanup(); }
});

test('build and sync generate profile-specific Ventoy config without changing its source', async () => {
  const f = await fixture();
  try {
    await mkdir(join(f.root, 'drive', 'ventoy'), { recursive: true });
    await mkdir(join(f.root, 'drive', 'ventoy', 'injection'), { recursive: true });
    await writeFile(join(f.root, 'drive', 'ventoy', 'injection', 'drivers.zip'), 'driver archive fixture');
    await writeFile(join(f.root, 'drive', 'ventoy', 'injection', 'other.7z'), 'other driver archive fixture');
    const base = '{"control":[{"VTOY_DEFAULT_MENU_MODE":"1"}]}';
    await writeFile(join(f.root, 'drive', 'ventoy', 'ventoy.json'), base);
    await writeFile(join(f.root, 'drive', `${f.destination}.json`), JSON.stringify({ name: 'Windows 11', source: { provider: 'manual' }, profiles: ['essential', 'full'], ventoy: { alias: 'Windows 11', injection: '/ventoy/injection/drivers.zip' } }));
    await writeFile(join(f.root, 'drive', 'ISO', 'Other.iso.json'), JSON.stringify({ name: 'Other', source: { provider: 'manual' }, profiles: ['full'], ventoy: { alias: 'Other', injection: '/ventoy/injection/other.7z' } }));
    const other = Buffer.from('other image');
    const otherHash = createHash('sha256').update(other).digest('hex');
    await writeFile(join(f.cache, 'artifacts', otherHash), other);
    await writeLock(join(f.root, 'toolkit.lock.json'), {
      [f.destination]: { filename: 'upstream.iso', version: '1', sha256: f.sha256, sizeBytes: f.bytes.length },
      'ISO/Other.iso': { filename: 'other.iso', version: '1', sha256: otherHash, sizeBytes: other.length }
    });
    await main(['build', '--output', f.target, '--cache', f.cache, '--profile', 'essential'], { root: f.root, output: () => {} });
    let config = JSON.parse(await readFile(join(f.target, 'ventoy', 'ventoy.json'), 'utf8'));
    assert.deepEqual(config.menu_alias, [{ image: `/${f.destination}`, alias: 'Windows 11' }]);
    assert.deepEqual(config.injection, [{ image: `/${f.destination}`, archive: '/ventoy/injection/drivers.zip' }]);
    assert.equal(await readFile(join(f.target, 'ventoy', 'injection', 'drivers.zip'), 'utf8'), 'driver archive fixture');
    await assert.rejects(access(join(f.target, 'ventoy', 'injection', 'other.7z')));
    assert.equal(await readFile(join(f.root, 'drive', 'ventoy', 'ventoy.json'), 'utf8'), base);
    await main(['sync', '--target', f.target, '--cache', f.cache, '--profile', 'full'], { root: f.root, output: () => {} });
    config = JSON.parse(await readFile(join(f.target, 'ventoy', 'ventoy.json'), 'utf8'));
    assert.equal(config.menu_alias.length, 2);
    assert.equal(await readFile(join(f.target, 'ventoy', 'injection', 'other.7z'), 'utf8'), 'other driver archive fixture');
    assert.equal(await main(['verify', '--target', f.target, '--cache', f.cache], { root: f.root, output: () => {} }), 0);
  } finally { await f.cleanup(); }
});
