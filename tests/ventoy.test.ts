import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { parseDescriptor, type Artifact } from '../src/descriptors.js';
import { generateVentoyConfig } from '../src/ventoy.js';

const descriptor = (ventoy: Record<string, unknown>) => parseDescriptor({ name: 'Windows 11', source: { provider: 'manual' }, ventoy });

test('descriptor accepts opt-in Ventoy references and rejects unsafe paths', () => {
  assert.deepEqual(descriptor({ autoInstall: '/ventoy/script/win11.xml', injection: '/ventoy/injection/drivers.zip' }).ventoy,
    { autoInstall: '/ventoy/script/win11.xml', injection: '/ventoy/injection/drivers.zip' });
  assert.throws(() => descriptor({ autoInstall: '/ventoy/../private.xml' }), /ventoy.autoInstall/);
  assert.throws(() => descriptor({ injection: '/ISO/drivers.zip' }), /ventoy.injection/);
  assert.throws(() => descriptor({ injection: '/ventoy/injection/drivers.tgz' }), /ventoy.injection/);
});

test('generated config contains selected images and preserves manual sections', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ventoy-config-'));
  try {
    await mkdir(join(root, 'drive', 'ventoy', 'script'), { recursive: true });
    await mkdir(join(root, 'drive', 'ventoy', 'injection'), { recursive: true });
    await writeFile(join(root, 'drive', 'ventoy', 'script', 'win11.xml'), '<unattend/>');
    await writeFile(join(root, 'drive', 'ventoy', 'injection', 'drivers.zip'), 'fixture');
    const base = { control: [{ VTOY_DEFAULT_MENU_MODE: '1' }], theme: { file: '/ventoy/theme/toolkit.txt' }, menu_alias: [{ image: '/ISO/custom.iso', alias: 'Custom' }], menu_tip: { left: '10%', tips: [{ image: '/ISO/custom.iso', tip: 'Own tip' }] }, persistence: [{ image: '/ISO/persist.iso', backend: '/persist.dat' }] };
    const path = join(root, 'drive', 'ventoy', 'ventoy.json');
    await writeFile(path, JSON.stringify(base));
    const selected: Artifact[] = [{ destination: 'ISO/Windows/Windows11.iso', descriptor: descriptor({ alias: 'Windows 11', class: 'windows', tip: 'Install Windows', autoInstall: '/ventoy/script/win11.xml', injection: '/ventoy/injection/drivers.zip' }) }];
    const config = JSON.parse((await generateVentoyConfig(root, selected))!);
    assert.deepEqual(config.control, base.control);
    assert.deepEqual(config.theme, base.theme);
    assert.deepEqual(config.persistence, base.persistence);
    assert.deepEqual(config.menu_alias, [...base.menu_alias, { image: '/ISO/Windows/Windows11.iso', alias: 'Windows 11' }]);
    assert.deepEqual(config.menu_class, [{ key: 'Windows11.iso', class: 'windows' }]);
    assert.deepEqual(config.menu_tip, { left: '10%', tips: [...base.menu_tip.tips, { image: '/ISO/Windows/Windows11.iso', tip: 'Install Windows' }] });
    assert.deepEqual(config.auto_install, [{ image: '/ISO/Windows/Windows11.iso', template: '/ventoy/script/win11.xml' }]);
    assert.deepEqual(config.injection, [{ image: '/ISO/Windows/Windows11.iso', archive: '/ventoy/injection/drivers.zip' }]);
    assert.equal((await readFile(path, 'utf8')), JSON.stringify(base));
    const empty = JSON.parse((await generateVentoyConfig(root, []))!);
    assert.deepEqual(empty.menu_alias, base.menu_alias);
    assert.equal(empty.menu_class, undefined);
    assert.equal(empty.auto_install, undefined);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('generator rejects conflicts and missing referenced files', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ventoy-config-'));
  try {
    await mkdir(join(root, 'drive', 'ventoy'), { recursive: true });
    const path = join(root, 'drive', 'ventoy', 'ventoy.json');
    const item: Artifact = { destination: 'ISO/Windows/Windows11.iso', descriptor: descriptor({ alias: 'Windows 11' }) };
    await writeFile(path, JSON.stringify({ menu_alias: [{ image: '/ISO/Windows/Windows11.iso', alias: 'Manual' }] }));
    await assert.rejects(generateVentoyConfig(root, [item]), /duplicate menu_alias/);
    await writeFile(path, '{}');
    await assert.rejects(generateVentoyConfig(root, [{ ...item, descriptor: descriptor({ autoInstall: '/ventoy/script/missing.xml' }) }]), /missing.*win|missing.*xml|not a regular file/i);
  } finally { await rm(root, { recursive: true, force: true }); }
});

test('Ventoy metadata requires a base config and invalid plugin arrays are rejected', async () => {
  const root = await mkdtemp(join(tmpdir(), 'ventoy-config-'));
  try {
    await mkdir(join(root, 'drive', 'ventoy'), { recursive: true });
    const item: Artifact = { destination: 'ISO/Windows/Windows11.iso', descriptor: descriptor({ alias: 'Windows 11' }) };
    await assert.rejects(generateVentoyConfig(root, [item]), /requires drive\/ventoy\/ventoy.json/);
    await writeFile(join(root, 'drive', 'ventoy', 'ventoy.json'), '{"control":{}}');
    await assert.rejects(generateVentoyConfig(root, [item]), /control must be an array/);
  } finally { await rm(root, { recursive: true, force: true }); }
});
