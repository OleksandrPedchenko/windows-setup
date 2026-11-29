import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseHirenPage } from '../src/hiren.js';
import { resolveMetadata } from '../src/providers.js';
import { main } from '../src/cli.js';
import { writeLock } from '../src/lock.js';

const hash = '8c4c670c9c84d6c4b5a9c32e0aa5a55d8c23de851d259207d54679ea774c2498';
const page = `<span>Hiren's BootCD PE x64 (v1.0.8) - ISO Content</span><table>
<tr><td><strong>Filename</strong></td><td><a href="https://www.hirensbootcd.org/files/HBCD_PE_x64.iso">HBCD_PE_x64.iso</a></td></tr>
<tr><td><strong>Filesize</strong></td><td>3.06 GB (3291686912 bytes)</td></tr>
<tr><td><strong>ISO SHA-256</strong></td><td>${hash}</td></tr></table>`;

test('Hiren page resolves official ISO metadata without downloading it', async () => {
  const expected = { filename: 'HBCD_PE_x64.iso', version: '1.0.8', sha256: hash, sizeBytes: 3291686912, downloadUrl: 'https://www.hirensbootcd.org/files/HBCD_PE_x64.iso' };
  assert.deepEqual(parseHirenPage(page), expected);
  const requests: string[] = [];
  const actual = await resolveMetadata({ name: 'Hiren', source: { provider: 'hiren' } }, async input => {
    requests.push(String(input));
    return new Response(page);
  });
  assert.deepEqual(actual, expected);
  assert.deepEqual(requests, ['https://www.hirensbootcd.org/download/']);
});

test('Hiren parser refuses missing hash, mismatched link, and changed page format', () => {
  assert.throws(() => parseHirenPage(page.replace(hash, '0'.repeat(63))), /SHA-256/);
  assert.throws(() => parseHirenPage(page.replace('https://www.hirensbootcd.org/files/HBCD_PE_x64.iso', 'https://other.example/HBCD_PE_x64.iso')), /official ISO link/);
  assert.throws(() => parseHirenPage(page.replace('v1.0.8', 'release unknown')), /version/);
});

test('Hiren parser follows a newer version and checksum on the official page', () => {
  const nextHash = 'a'.repeat(64);
  const next = page.replace('v1.0.8', 'v1.0.9').replace(hash, nextHash);
  assert.equal(parseHirenPage(next).version, '1.0.9');
  assert.equal(parseHirenPage(next).sha256, nextHash);
});

test('Hiren ISO downloads from an HTTPS mirror only after publisher checksum validation', async () => {
  const root = await mkdtemp(join(tmpdir(), 'hiren-root-'));
  const cache = await mkdtemp(join(tmpdir(), 'hiren-cache-'));
  const destination = 'ISO/Recovery/HirensBootCD.iso';
  const bytes = Buffer.from('small Hiren ISO fixture');
  const checksum = createHash('sha256').update(bytes).digest('hex');
  const fixturePage = page.replace(hash, checksum).replace('3291686912', String(bytes.length));
  const requests: string[] = [];
  try {
    await mkdir(join(root, 'drive', 'ISO', 'Recovery'), { recursive: true });
    await writeFile(join(root, 'drive', `${destination}.json`), JSON.stringify({ name: 'Hiren', source: { provider: 'hiren' } }));
    await writeLock(join(root, 'toolkit.lock.json'), { [destination]: { filename: 'HBCD_PE_x64.iso', version: '1.0.8', sha256: checksum, sizeBytes: bytes.length } });
    const fetcher: typeof fetch = async input => {
      const url = String(input);
      requests.push(url);
      if (url.endsWith('/download/')) return new Response(fixturePage);
      if (url.endsWith('/files/HBCD_PE_x64.iso')) return new Response(null, { status: 302, headers: { location: 'https://mirror.example/HBCD_PE_x64.iso' } });
      if (url === 'https://mirror.example/HBCD_PE_x64.iso') return new Response(bytes, { headers: { 'content-length': String(bytes.length) } });
      throw new Error(`unexpected request: ${url}`);
    };
    assert.equal(await main(['download', destination, '--cache', cache], { root, fetcher, output: () => {} }), 0);
    assert.deepEqual(await readFile(join(cache, 'artifacts', checksum)), bytes);
    assert.deepEqual(requests, ['https://www.hirensbootcd.org/download/', 'https://www.hirensbootcd.org/files/HBCD_PE_x64.iso', 'https://mirror.example/HBCD_PE_x64.iso']);
  } finally { await rm(root, { recursive: true, force: true }); await rm(cache, { recursive: true, force: true }); }
});
