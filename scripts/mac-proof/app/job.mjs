// The background half: a LaunchAgent runs this with the app's own binary, as P9's service would run. It writes what it
// could read, never what was in it.
import { execFile } from 'node:child_process';
import { access, readdir, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const timed = async (fn) => { const at = Date.now(); const result = await fn().then(() => 'ok', (error) => String(error.code ?? error.message)); return { result, ms: Date.now() - at }; };
const security = (...args) => () => new Promise((resolve, reject) => execFile('/usr/bin/security', ['find-generic-password', ...args],
  { timeout: 90_000 }, (error) => (error ? reject(Object.assign(new Error('security'), { code: 'exit ' + error.code })) : resolve())));
const has = (...parts) => access(path.join(os.homedir(), ...parts)).then(() => true, () => false);
const out = {
  documents: await timed(() => readdir(path.join(os.homedir(), 'Documents'))),
  testLogin: await timed(security('-s', 'P9 Mac Test', '-w')),
  claudeLoginInKeychain: (await timed(security('-s', 'Claude Code-credentials'))).result === 'ok',
  claudeLoginFile: await has('.claude', '.credentials.json'),
  codexLoginFile: await has('.codex', 'auth.json'),
};
if (out.claudeLoginInKeychain) out.claudeLogin = await timed(security('-s', 'Claude Code-credentials', '-w'));
await writeFile(process.argv[2], JSON.stringify(out));
