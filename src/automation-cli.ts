import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { main as toolkitMain } from './cli.js';
import { refreshCache, runScheduledUpdate, type ToolkitRunner } from './automation.js';
import { defaultCacheRoot } from './cache.js';

const root = fileURLToPath(new URL('../../', import.meta.url));

function command(file: string, args: string[]): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn(file, args, { cwd: root, shell: false });
    let stdout = '';
    child.stdout.on('data', chunk => { stdout += String(chunk); });
    child.stderr.on('data', () => {});
    child.on('error', reject);
    child.on('close', code => code === 0 ? resolve(stdout) : reject(new Error(`${file} ${args.slice(0, 2).join(' ')} failed (${code})`)));
  });
}

const toolkit: ToolkitRunner = async args => {
  const lines: string[] = [];
  const code = await toolkitMain(args, { root, output: line => lines.push(line) });
  return { code, output: lines.join('\n') };
};

async function telegram(text: string): Promise<void> {
  const token = process.env.VENTOY_TELEGRAM_BOT_TOKEN;
  const chat = process.env.VENTOY_TELEGRAM_CHAT_ID;
  if (!token && !chat) return;
  if (!token || !chat) throw new Error('set both VENTOY_TELEGRAM_BOT_TOKEN and VENTOY_TELEGRAM_CHAT_ID');
  let response: Response;
  try {
    response = await fetch(`https://api.telegram.org/bot${token}/sendMessage`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ chat_id: chat, text }),
      signal: AbortSignal.timeout(15000)
    });
  } catch { throw new Error('Telegram request failed'); }
  if (!response.ok) throw new Error(`Telegram returned HTTP ${response.status}`);
  const payload: unknown = await response.json().catch(() => undefined);
  if (!payload || typeof payload !== 'object' || !('ok' in payload) || payload.ok !== true) throw new Error('Telegram did not accept the message');
}

async function run(args: string[]): Promise<void> {
  const [job, ...rest] = args;
  if (job === 'update') {
    let base = 'main';
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--base' && rest[i + 1]) base = rest[++i];
      else throw new Error(`unknown update option: ${rest[i]}`);
    }
    if (!/^[A-Za-z\d][A-Za-z\d._/-]*$/.test(base) || base.includes('..') || base.endsWith('/')) throw new Error('invalid base branch');
    const result = await runScheduledUpdate({ base, command, toolkit, notify: telegram });
    console.log(result.status === 'created' ? `Created ${result.url}` : result.status === 'pending' ? 'An automation PR is already open' : 'No meaningful upstream changes');
    if (result.notificationError) console.error(`Notification failed: ${result.notificationError}`);
  } else if (job === 'cache') {
    let cache = defaultCacheRoot();
    let profile: string | undefined;
    for (let i = 0; i < rest.length; i++) {
      if (rest[i] === '--cache' && rest[i + 1]) cache = rest[++i];
      else if (rest[i] === '--profile' && rest[i + 1] && ['essential', 'standard', 'full'].includes(rest[i + 1])) profile = rest[++i];
      else throw new Error(`unknown cache option: ${rest[i]}`);
    }
    const result = await refreshCache(root, cache, profile, toolkit);
    console.log(`Cached: ${result.downloaded.length}; skipped: ${result.skipped.length}; failed: ${result.failed.length}`);
    for (const destination of result.failed) console.error(`Failed: ${destination}`);
    if (result.failed.length) process.exitCode = 1;
  } else throw new Error('usage: npm run automation -- <update [--base BRANCH]|cache [--profile NAME] [--cache PATH]>');
}

run(process.argv.slice(2)).catch(error => { console.error(String(error)); process.exitCode = 1; });
