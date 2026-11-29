import type { ResolvedArtifact } from './providers.js';

function plain(html: string): string {
  return html.replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim();
}

function field(html: string, label: string): string {
  const values: string[] = [];
  for (const row of html.matchAll(/<tr\b[^>]*>([\s\S]*?)<\/tr>/gi)) {
    const cells = [...row[1].matchAll(/<td\b[^>]*>([\s\S]*?)<\/td>/gi)];
    if (cells.length === 2 && plain(cells[0][1]) === label) values.push(cells[1][1]);
  }
  if (values.length !== 1) throw new Error(`Hiren page missing or ambiguous ${label}`);
  return values[0];
}

export function parseHirenPage(html: string): ResolvedArtifact {
  const version = /BootCD PE x64\s*\(v(\d+(?:\.\d+)+)\)/i.exec(plain(html))?.[1];
  if (!version) throw new Error('Hiren page has no recognizable version');

  const filenameCell = field(html, 'Filename');
  const link = /<a\b[^>]*href\s*=\s*["']([^"']+)["'][^>]*>([\s\S]*?)<\/a>/i.exec(filenameCell);
  if (!link) throw new Error('Hiren page has no official ISO link');
  const url = new URL(link[1]);
  const filename = plain(link[2]);
  if (url.protocol !== 'https:' || url.hostname !== 'www.hirensbootcd.org' || url.username || url.password ||
      url.pathname !== `/files/${filename}` || !/^HBCD_PE_x64(?:[_-][A-Za-z\d.-]+)?\.iso$/i.test(filename)) {
    throw new Error('Hiren page has no official ISO link');
  }

  const size = /\((\d+) bytes\)/i.exec(plain(field(html, 'Filesize')))?.[1];
  if (!size || !Number.isSafeInteger(Number(size)) || Number(size) <= 0) throw new Error('Hiren page has no valid ISO size');
  const sha256 = plain(field(html, 'ISO SHA-256'));
  if (!/^[a-f\d]{64}$/i.test(sha256)) throw new Error('Hiren page has no valid SHA-256');
  return { filename, version, sha256: sha256.toLowerCase(), sizeBytes: Number(size), downloadUrl: url.href };
}
