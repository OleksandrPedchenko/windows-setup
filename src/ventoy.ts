import { lstat, readFile, realpath } from 'node:fs/promises';
import { basename, join } from 'node:path';
import type { Artifact } from './descriptors.js';
import { isWithin } from './paths.js';

type JsonObject = Record<string, unknown>;

function object(value: unknown, field: string): JsonObject {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error(`${field} must be an object`);
  return value as JsonObject;
}

function entries(config: JsonObject, key: string): JsonObject[] {
  if (config[key] === undefined) return [];
  if (!Array.isArray(config[key])) throw new Error(`${key} must be an array`);
  return config[key].map((entry: unknown) => object(entry, key));
}

function append(config: JsonObject, key: string, field: string, entry: JsonObject): void {
  const current = entries(config, key);
  if (current.some(item => typeof item[field] === 'string' && String(item[field]).toLowerCase() === String(entry[field]).toLowerCase())) {
    throw new Error(`duplicate ${key} ${field}: ${entry[field]}`);
  }
  config[key] = [...current, entry];
}

async function requireDriveFile(root: string, path: string): Promise<void> {
  const drive = await realpath(join(root, 'drive'));
  const candidate = join(drive, path.slice(1));
  let actual: string;
  try { actual = await realpath(candidate); }
  catch { throw new Error(`missing Ventoy referenced file: ${path}`); }
  if (!isWithin(drive, actual)) throw new Error(`Ventoy reference escapes drive/: ${path}`);
  if (!(await lstat(candidate)).isFile()) throw new Error(`Ventoy reference is not a regular file: ${path}`);
}

export async function generateVentoyConfig(root: string, selected: Artifact[]): Promise<string | undefined> {
  const source = join(root, 'drive', 'ventoy', 'ventoy.json');
  let raw: string;
  try { raw = await readFile(source, 'utf8'); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      if (selected.some(item => item.descriptor.ventoy && Object.keys(item.descriptor.ventoy).length)) throw new Error('Ventoy metadata requires drive/ventoy/ventoy.json');
      return undefined;
    }
    throw error;
  }
  const config = object(JSON.parse(raw), 'ventoy.json');
  for (const key of ['control', 'menu_alias', 'menu_class', 'auto_install', 'injection']) entries(config, key);
  if (config.menu_tip !== undefined) entries(object(config.menu_tip, 'menu_tip'), 'tips');
  for (const item of selected) {
    const metadata = item.descriptor.ventoy;
    if (!metadata) continue;
    const image = `/${item.destination}`;
    if (metadata.alias) append(config, 'menu_alias', 'image', { image, alias: metadata.alias });
    if (metadata.class) append(config, 'menu_class', 'key', { key: basename(item.destination), class: metadata.class });
    if (metadata.tip) {
      const tips = config.menu_tip === undefined ? {} : object(config.menu_tip, 'menu_tip');
      append(tips, 'tips', 'image', { image, tip: metadata.tip });
      config.menu_tip = tips;
    }
    if (metadata.autoInstall) {
      await requireDriveFile(root, metadata.autoInstall);
      append(config, 'auto_install', 'image', { image, template: metadata.autoInstall });
    }
    if (metadata.injection) {
      await requireDriveFile(root, metadata.injection);
      append(config, 'injection', 'image', { image, archive: metadata.injection });
    }
  }
  return `${JSON.stringify(config, null, 2)}\n`;
}
