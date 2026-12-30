// What the two Server mode test files share (remote.test.mjs, remote-2.test.mjs): the staged remote, its stand-in ssh and the
// waits. Importing it makes every window here the new screen.
import { chmod, mkdir, mkdtemp, readFile, stat, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { root } from './helpers.mjs';
// Every window here is the new screen (/next): main opens it in a source checkout when P9_NEXT is 1.
process.env.P9_NEXT = '1';
const skip = process.platform === 'win32' ? 'Unix sockets and sh; Windows OpenSSH is checked on a Windows desktop' : false;
// p9:server answers, then reloads the window on the next tick (main.mjs), so the reload can land before evaluate's answer
// comes back. Wait for that load; a lost answer is only ever the navigation's (anything else still fails).
async function switchServer(page, host) {
  const loaded = page.waitForEvent('load', { timeout: 20000 });
  await page.evaluate((h) => window.p9.server(h), host).catch((e) => { if (/Execution context was destroyed/.test(e.message)) return; loaded.catch(() => {}); throw e; });
  await loaded;
}
const mode = async file => (await stat(file)).mode & 0o777;
// Once the window's forward is up, main's clock moves on by ms: P9's own wait for an answer there (15 s a try, 30 s a start) is over.
const waitedOut = async (app, s, ms) => {
  for (const end = Date.now() + 20000; Date.now() < end && !(await s.calls()).some((c) => c.argv.includes('-L')); await new Promise((resolve) => setTimeout(resolve, 100)));
  await app.evaluate((_, ms) => { const now = Date.now; Date.now = () => now() + ms; }, ms);
};
// A line for a stand-in script: wait there until the test writes this file, a minute at most, so a failed test leaves no
// script running that the test file then waits on.
const holdFor = file => 'held=0; while [ ! -e ' + JSON.stringify(file) + ' ] && [ $held -lt 600 ]; do sleep 0.1; held=$((held+1)); done';

// server: this side's view of the server's $XDG_RUNTIME_DIR, its p9-foundation a link to the daemon's state folder.
// local: this machine's runtime folder. ssh: a wrapper that runs the stand-in; log: one line per ssh call.
async function stage(instance) {
  const directory = await mkdtemp(path.join(os.tmpdir(), 'p9-remote-'));
  const server = path.join(directory, 'server'), local = path.join(directory, 'local'), log = path.join(directory, 'ssh.log');
  await mkdir(server); await mkdir(local, { mode: 0o700 });
  if (instance) await symlink(instance.state, path.join(server, 'p9-foundation'));
  const ssh = path.join(directory, 'ssh'), q = s => "'" + s + "'";
  await writeFile(ssh, '#!/bin/sh\nFAKE_RUNTIME=' + q(server) + ' FAKE_SSH_LOG=' + q(log) + ' exec ' + q(process.execPath) + ' ' + q(path.join(root, 'test/fake-ssh.mjs')) + ' "$@"\n');
  await chmod(ssh, 0o755);
  const calls = () => readFile(log, 'utf8').then(text => text.trim().split('\n').map(line => JSON.parse(line)), () => []);
  return { directory, server, local, log, ssh, calls };
}

// A window under 1400 px at start opens /next with the side cards closed (the workspace card, Files): the header button opens them.
const cardsOn = async (page) => { const cards = page.getByRole('button', { name: 'Toggle side cards' }); if (await cards.getAttribute('aria-pressed') !== 'true') await cards.click(); };
// A screenshot: saved under P9_EVIDENCE, else printed into the log (the dev space keeps no files).
const evidence = async (page, name) => {
  const png = await page.screenshot();
  if (process.env.P9_EVIDENCE) { await mkdir(process.env.P9_EVIDENCE, { recursive: true }); await writeFile(path.join(process.env.P9_EVIDENCE, name + '.png'), png); }
  else if (process.env.CI !== 'true') console.log('P9_SHOT ' + name + ' ' + png.toString('base64'));
};

export { skip, switchServer, mode, waitedOut, holdFor, stage, cardsOn, evidence };
