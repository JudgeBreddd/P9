// The PowerShell that reaches a P9 on a Windows machine over ssh (apps/desktop/remote-windows.mjs), run by the real cmd.exe and
// Windows PowerShell as Windows' ssh server runs it, against a real named pipe with P9's own lock on it. The link itself is in
// link-over-ssh.test.mjs, with a stand-in for the other machine. Skips off Windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { powershell, READ, RELAY, START } from '../apps/desktop/remote-windows.mjs';
import { READ as UNIX_READ } from '../apps/desktop/remote.mjs';
import { lockPipe } from '../apps/server/windows.mjs';
import { root } from './helpers.mjs';

const skip = process.platform !== 'win32' && 'Windows only';
// Windows' ssh server hands the command to its login shell: cmd /c unless set otherwise.
const cmd = (command, env = {}) => spawn('cmd.exe', ['/d', '/c', command], { windowsVerbatimArguments: true, windowsHide: true, env: { ...process.env, ...env } });
const run = (child) => new Promise((resolve) => {
  let out = '', err = '';
  child.stdout.on('data', (d) => { out += d; }); child.stderr.on('data', (d) => { err += d; });
  child.stdin.end();
  child.once('close', (code) => resolve({ code, out: out.replaceAll('\r', ''), err }));
});

test('Windows: the read a Unix shell gets fails in cmd and in PowerShell, with a code that is not ssh\'s own', { skip, timeout: 120_000 }, async () => {
  const atCmd = await run(cmd(UNIX_READ));
  const atPowershell = await run(spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', UNIX_READ], { windowsHide: true }));
  for (const [shell, { code, out }] of [['cmd', atCmd], ['PowerShell', atPowershell]]) assert.ok((code & 255) !== 255 && (code & 255) !== 0, `${shell} ended with ${code}: ${out}`);
});

test('Windows: the read gives the credentials of the P9 there, and only says Windows when there is none', { skip, timeout: 120_000 }, async () => {
  const local = await mkdtemp(path.join(os.tmpdir(), 'p9-win-'));
  assert.equal((await run(cmd(powershell(READ), { LOCALAPPDATA: local }))).out.trim(), 'P9_WINDOWS');
  await mkdir(path.join(local, 'P9', 'runtime'), { recursive: true });
  const saved = JSON.stringify({ socketPath: '\\\\.\\pipe\\p9-foundation-0123456789abcdef0123', cookie: 'c', csrf: 's' });
  await writeFile(path.join(local, 'P9', 'runtime', 'desktop.json'), saved);
  const { out } = await run(cmd(powershell(READ), { LOCALAPPDATA: local }));
  assert.equal(out.trimEnd(), 'P9_WINDOWS\n' + saved);
});

// Not on a person's own machine, where it would start their P9.
test('Windows: with no P9 installed there is none to start', { skip: skip || !process.env.CI && 'CI only', timeout: 120_000 }, async () => {
  assert.equal((await run(cmd(powershell(START)))).out.trim(), 'P9_START none');
});

test('Windows: the relay carries requests to the locked pipe and back whole, and ends with the pipe', { skip, timeout: 180_000 }, async (t) => {
  const name = 'p9-foundation-' + randomBytes(10).toString('hex'), pipe = '\\\\.\\pipe\\' + name, big = randomBytes(300_000);
  const server = http.createServer((req, res) => {
    const got = [];
    req.on('data', (d) => got.push(d)).on('end', () => res.end(req.url === '/echo' ? Buffer.concat(got) : 'ok'));
  });
  await new Promise((resolve) => server.listen(pipe, resolve));
  t.after(() => { server.close(); server.closeAllConnections(); });
  lockPipe({ host: path.join(root, 'scripts', 'windows-host.ps1'), pipe, env: process.env });
  const through = async (head, body = Buffer.alloc(0)) => {
    const child = cmd(powershell(RELAY(name))), out = [];
    let err = ''; child.stderr.on('data', (d) => { err += d; });
    child.stdout.on('data', (d) => out.push(d));
    child.stdin.on('error', () => {});
    // stdin stays open, as ssh's does: the answer's end is what ends the relay.
    child.stdin.write(Buffer.concat([Buffer.from(head + '\r\nhost: p9.local\r\nconnection: close\r\ncontent-length: ' + body.length + '\r\n\r\n'), body]));
    const code = await new Promise((resolve) => child.once('close', resolve));
    const all = Buffer.concat(out), at = all.indexOf('\r\n\r\n');
    assert.equal(code, 0, err);
    return { head: all.subarray(0, at).toString(), body: all.subarray(at + 4) };
  };
  const health = await through('GET /health HTTP/1.1');
  assert.match(health.head, /^HTTP\/1\.1 200/);
  const echo = await through('POST /echo HTTP/1.1', big);
  assert.match(echo.head, /content-length: 300000/i);
  assert.ok(echo.body.equals(big), `${echo.body.length} bytes came back, not the ones sent`);
  // No such pipe: it ends, and says nothing on stdout.
  const none = await run(cmd(powershell(RELAY('p9-foundation-' + '0'.repeat(20)))));
  assert.ok(none.code !== 0 && none.out === '', JSON.stringify(none));
});
