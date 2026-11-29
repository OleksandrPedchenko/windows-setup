import assert from 'node:assert/strict';
import { access, mkdtemp, mkdir, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import { main } from '../src/cli.js';
import { readLock, writeLock } from '../src/lock.js';

test('provider outage reports failure and preserves its locked entry', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toolkit-cli-'));
  const destination = 'ISO/Recovery/Example.iso';
  const old = { filename: 'example-1.iso', version: '1', sha256: 'a'.repeat(64) };
  try {
    await mkdir(join(root, 'drive', 'ISO', 'Recovery'), { recursive: true });
    await writeFile(join(root, 'drive', `${destination}.json`), JSON.stringify({ name: 'Example', source: { provider: 'github-release', repository: 'example/example', release: 'latest', assetPattern: '^example.*\\.iso$' } }));
    await writeLock(join(root, 'toolkit.lock.json'), { [destination]: old });
    const lines: string[] = [];
    const status = await main(['check-updates', '--write-lock'], { root, output: line => lines.push(line), fetcher: async () => new Response('unavailable', { status: 503 }) });
    assert.equal(status, 1);
    assert.deepEqual((await readLock(join(root, 'toolkit.lock.json')))[destination], old);
    assert.match(lines.join('\n'), /source-unavailable/);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('update check is read-only by default', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toolkit-cli-'));
  try {
    await mkdir(join(root, 'drive', 'ISO'), { recursive: true });
    await writeFile(join(root, 'drive', 'ISO', 'Example.iso.json'), JSON.stringify({ name: 'Example', source: { provider: 'direct', url: 'https://example.org/Example.iso', version: '1' } }));
    assert.equal(await main(['check-updates'], { root, output: () => {} }), 0);
    await assert.rejects(access(join(root, 'toolkit.lock.json')));
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('human update reports show changed checksum and size', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toolkit-cli-'));
  const destination = 'ISO/Example.iso';
  try {
    await mkdir(join(root, 'drive', 'ISO'), { recursive: true });
    await writeFile(join(root, 'drive', `${destination}.json`), JSON.stringify({ name: 'Example', source: { provider: 'direct', url: 'https://example.org/Example.iso', version: '1', sha256: 'b'.repeat(64), sizeBytes: 20 } }));
    await writeLock(join(root, 'toolkit.lock.json'), { [destination]: { filename: 'Example.iso', version: '1', sha256: 'a'.repeat(64), sizeBytes: 10 } });
    for (const args of [['check-updates'], ['check-updates', '--report', 'markdown']]) {
      const lines: string[] = [];
      assert.equal(await main(args, { root, output: line => lines.push(line) }), 0);
      const report = lines.join('\n');
      assert.match(report, /refreshed-image/);
      assert.match(report, /a{64}/);
      assert.match(report, /b{64}/);
      assert.match(report, /10/);
      assert.match(report, /20/);
    }
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('write-lock preserves uncertain prior identity when metadata has no checksum', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toolkit-cli-'));
  try {
    await mkdir(join(root, 'drive', 'ISO'), { recursive: true });
    await writeFile(join(root, 'drive', 'ISO', 'Example.iso.json'), JSON.stringify({ name: 'Example', source: { provider: 'direct', url: 'https://example.org/Example.iso', version: '1', sizeBytes: 123 } }));
    const previous = { filename: 'Example.iso', version: '1' };
    await writeLock(join(root, 'toolkit.lock.json'), { 'ISO/Example.iso': previous });
    const lines: string[] = [];
    assert.equal(await main(['check-updates', '--write-lock', '--report', 'json'], { root, output: line => lines.push(line) }), 0);
    assert.equal(JSON.parse(lines.join(''))[0].status, 'identity-unknown');
    assert.deepEqual((await readLock(join(root, 'toolkit.lock.json')))['ISO/Example.iso'], previous);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('write-lock excludes uncertain metadata while recording a meaningful change', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toolkit-cli-'));
  try {
    await mkdir(join(root, 'drive', 'ISO'), { recursive: true });
    await writeFile(join(root, 'drive', 'ISO', 'Changed.iso.json'), JSON.stringify({ name: 'Changed', source: { provider: 'direct', url: 'https://example.org/Changed.iso', version: '2' } }));
    await writeFile(join(root, 'drive', 'ISO', 'Uncertain.iso.json'), JSON.stringify({ name: 'Uncertain', source: { provider: 'direct', url: 'https://example.org/Uncertain.iso', version: '1', sizeBytes: 200 } }));
    const uncertain = { filename: 'Uncertain.iso', version: '1' };
    await writeLock(join(root, 'toolkit.lock.json'), {
      'ISO/Changed.iso': { filename: 'Changed.iso', version: '1' },
      'ISO/Uncertain.iso': uncertain
    });
    assert.equal(await main(['check-updates', '--write-lock'], { root, output: () => {} }), 0);
    const lock = await readLock(join(root, 'toolkit.lock.json'));
    assert.equal(lock['ISO/Changed.iso'].version, '2');
    assert.deepEqual(lock['ISO/Uncertain.iso'], uncertain);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('write-lock records a new checksum and an upstream rename with identical bytes', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toolkit-cli-'));
  const hash = 'a'.repeat(64);
  try {
    await mkdir(join(root, 'drive', 'ISO'), { recursive: true });
    await writeFile(join(root, 'drive', 'ISO', 'NewHash.iso.json'), JSON.stringify({ name: 'New hash', source: { provider: 'direct', url: 'https://example.org/NewHash.iso', version: '1', sha256: hash } }));
    await writeFile(join(root, 'drive', 'ISO', 'Rename.iso.json'), JSON.stringify({ name: 'Rename', source: { provider: 'direct', url: 'https://example.org/new-name.iso', version: '1', sha256: hash } }));
    await writeLock(join(root, 'toolkit.lock.json'), {
      'ISO/NewHash.iso': { filename: 'NewHash.iso', version: '1' },
      'ISO/Rename.iso': { filename: 'old-name.iso', version: '1', sha256: hash }
    });
    const lines: string[] = [];
    assert.equal(await main(['check-updates', '--write-lock', '--report', 'json'], { root, output: line => lines.push(line) }), 0);
    const statuses = JSON.parse(lines.join('')).map((item: { status: string }) => item.status);
    assert.deepEqual(statuses, ['checksum-available', 'metadata-changed']);
    const lock = await readLock(join(root, 'toolkit.lock.json'));
    assert.equal(lock['ISO/NewHash.iso'].sha256, hash);
    assert.equal(lock['ISO/Rename.iso'].filename, 'new-name.iso');
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('locked direct artifact downloads to cache without writing into drive', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toolkit-cli-'));
  const cache = await mkdtemp(join(tmpdir(), 'toolkit-cache-'));
  const destination = 'ISO/Example.iso';
  const bytes = Buffer.from('fixture ISO');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  try {
    await mkdir(join(root, 'drive', 'ISO'), { recursive: true });
    await writeFile(join(root, 'drive', `${destination}.json`), JSON.stringify({ name: 'Example', source: { provider: 'direct', url: 'https://example.org/Example.iso', version: '1', sha256, sizeBytes: bytes.length } }));
    await writeLock(join(root, 'toolkit.lock.json'), { [destination]: { filename: 'Example.iso', version: '1', sha256, sizeBytes: bytes.length } });
    const lines: string[] = [];
    await assert.rejects(main(['download', destination, '--cache', join(root, 'cache')], { root, fetcher: async () => new Response(bytes) }), /outside the repository/);
    const status = await main(['download', destination, '--cache', cache], { root, output: line => lines.push(line), fetcher: async () => new Response(bytes) });
    assert.equal(status, 0);
    assert.match(lines.join('\n'), /expected SHA-256 verified/);
    await assert.rejects(access(join(root, 'drive', destination)));
    await writeFile(join(root, 'drive', `${destination}.json`), JSON.stringify({ name: 'Example', source: { provider: 'direct', url: 'https://example.org/Example.iso', version: '2', sha256, sizeBytes: bytes.length } }));
    await assert.rejects(main(['download', destination, '--cache', cache], { root, fetcher: async () => new Response(bytes) }), /differs from the lock/);
  } finally { await rm(root, { recursive: true, force: true }); await rm(cache, { recursive: true, force: true }); }
});

test('import uses the locked checksum without a network request', async () => {
  const root = await mkdtemp(join(tmpdir(), 'toolkit-cli-'));
  const cache = await mkdtemp(join(tmpdir(), 'toolkit-cache-'));
  const source = join(root, 'local.iso');
  const destination = 'ISO/Windows/Windows11.iso';
  const bytes = Buffer.from('local Windows ISO fixture');
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  try {
    await mkdir(join(root, 'drive', 'ISO', 'Windows'), { recursive: true });
    await writeFile(join(root, 'drive', `${destination}.json`), JSON.stringify({ name: 'Windows 11', source: { provider: 'manual' } }));
    await writeFile(source, bytes);
    await writeLock(join(root, 'toolkit.lock.json'), { [destination]: { filename: 'Windows11.iso', sha256, sizeBytes: bytes.length } });
    const lines: string[] = [];
    await assert.rejects(main(['import', destination, source, '--cache', join(root, 'cache')], { root }), /outside the repository/);
    const linkedCache = join(cache, 'linked-cache');
    await symlink(root, linkedCache, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(main(['import', destination, source, '--cache', linkedCache], { root }), /outside the repository/);
    await assert.rejects(access(join(root, 'artifacts')));
    const linkedArtifacts = join(cache, 'artifacts');
    await symlink(root, linkedArtifacts, process.platform === 'win32' ? 'junction' : 'dir');
    await assert.rejects(main(['import', destination, source, '--cache', cache], { root }), /outside the repository/);
    await rm(linkedArtifacts);
    assert.equal(await main(['import', destination, source, '--cache', cache], { root, output: line => lines.push(line), fetcher: async () => { throw new Error('network used'); } }), 0);
    assert.match(lines.join('\n'), /expected SHA-256 verified/);
    await assert.rejects(access(join(root, 'drive', destination)));
    await writeLock(join(root, 'toolkit.lock.json'), {});
    await assert.rejects(main(['import', destination, source, '--cache', cache], { root }), /no lock entry/);
  } finally { await rm(root, { recursive: true, force: true }); await rm(cache, { recursive: true, force: true }); }
});
