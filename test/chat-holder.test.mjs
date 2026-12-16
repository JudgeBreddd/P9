// Agents survive a server update and only an update (scripts/chat-holder.mjs, apps/server/holders.mjs). The safety half:
// with no pass, an expired one, or a pass that runs out with nobody back, the holder stops the agent and what the agent
// started. The other half: under a pass, a new P9 reattaches, is asked the open approval again, and its ids do not mix
// with the old P9's. Real holder processes with a stand-in agent; no systemd scope (the process group is the fallback stop).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { heldChild, createHolders, HOLDER_FLAGS } from '../apps/server/holders.mjs';

const HOLDER = fileURLToPath(new URL('../scripts/chat-holder.mjs', import.meta.url));
// The stand-in agent: starts a child of its own (a tool's process), answers initialize, and on a prompt asks one approval
// and ends the turn with the answer it got. It writes the child's pid first, so the test can see it stop.
const AGENT = `
import { spawn } from 'node:child_process';
const tool = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' });
const send = (m) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\\n');
send({ method: 'tool/pid', params: { pid: tool.pid } });
let rest = '', prompt = null;
process.stdin.on('data', (d) => { rest += d; for (let i; (i = rest.indexOf('\\n')) >= 0;) { const m = JSON.parse(rest.slice(0, i)); rest = rest.slice(i + 1);
  if (m.method === 'initialize') send({ id: m.id, result: { protocolVersion: 1 } });
  else if (m.method === 'session/prompt') { prompt = m.id; send({ id: 'perm-1', method: 'session/request_permission', params: { options: [{ kind: 'allow_once', optionId: 'yes' }] } }); }
  else if (!m.method && m.id === 'perm-1') send({ id: prompt, result: { stopReason: 'end_turn', answered: m.result.outcome.optionId } });
} });
`;

const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 5000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await fn()) return true; return false; };
const reader = (stream) => {
  const got = [], waiters = [];
  let rest = '';
  stream.setEncoding('utf8');
  stream.on('data', (d) => { rest += d; for (let i; (i = rest.indexOf('\n')) >= 0;) { got.push(JSON.parse(rest.slice(0, i))); rest = rest.slice(i + 1); } waiters.splice(0).forEach((w) => w()); });
  const next = async (match, ms = 5000) => {
    for (const end = Date.now() + ms; Date.now() < end;) {
      const i = got.findIndex(match);
      if (i >= 0) return got.splice(i, 1)[0];
      await new Promise((r) => { waiters.push(r); setTimeout(r, 100); });
    }
    throw new Error('no message matched');
  };
  return { next };
};

async function start(t, { pass } = {}) {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-holder-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const agent = path.join(dir, 'agent.mjs'), sock = path.join(dir, 'h.sock'), passFile = path.join(dir, 'pass.json');
  await writeFile(agent, AGENT);
  if (pass !== undefined) await writeFile(passFile, JSON.stringify({ deadline: Date.now() + pass }));
  const holder = spawn(process.execPath, [...HOLDER_FLAGS, HOLDER, '--socket', sock, '--pass', passFile, '--', process.execPath, agent], { stdio: ['pipe', 'pipe', 'pipe'] });
  let err = '';
  holder.stderr.setEncoding('utf8').on('data', (d) => { err += d; });
  const exited = new Promise((r) => holder.once('exit', (code) => r(code)));
  t.after(() => { try { holder.kill('SIGKILL'); } catch {} });
  const out = reader(holder.stdout);
  const tool = (await out.next((m) => m.method === 'tool/pid')).params.pid;
  t.after(() => { try { process.kill(tool, 'SIGKILL'); } catch {} });
  const send = (m) => holder.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const waiting = () => until(() => err.includes('waiting up to'));
  return { holder, out, send, tool, sock, passFile, exited, waiting };
}

test('the holder stops its agent and what the agent started when P9 goes away with no pass', async (t) => {
  const h = await start(t);
  h.send({ id: 0, method: 'initialize', params: {} });
  assert.deepEqual((await h.out.next((m) => m.id === 0)).result, { protocolVersion: 1 });
  assert.ok(alive(h.tool));
  h.holder.stdin.end();
  await h.exited;
  assert.ok(await until(() => !alive(h.tool)), 'the agent\'s own child was stopped');
});

test('the holder stops its agent when P9 goes away and the pass has run out', async (t) => {
  const h = await start(t, { pass: -1000 });
  h.holder.stdin.end();
  await h.exited;
  assert.ok(await until(() => !alive(h.tool)));
});

test('under a pass that runs out with no P9 back, the holder stops its agent', async (t) => {
  const h = await start(t, { pass: 1500 });
  h.holder.stdin.end();
  await new Promise((r) => setTimeout(r, 700));
  assert.ok(alive(h.tool), 'kept while the pass holds');
  assert.equal(h.holder.exitCode, null);
  await h.exited;
  assert.ok(await until(() => !alive(h.tool)));
});

test('under a pass a new P9 reattaches: asked the open approval again, its ids kept apart from the old P9\'s', async (t) => {
  const h = await start(t, { pass: 60_000 });
  h.send({ id: 0, method: 'initialize', params: {} });
  await h.out.next((m) => m.id === 0);
  h.send({ id: 1, method: 'session/prompt', params: {} });
  await h.out.next((m) => m.id === 'perm-1'); // the old P9 saw the approval and left without answering it
  h.holder.stdin.end();
  assert.ok(await h.waiting());
  const socket = await new Promise((resolve, reject) => { const s = net.connect(h.sock, () => resolve(s)); s.once('error', reject); });
  const child = heldChild(socket, 1000);
  const out = reader(child.stdout);
  const send = (m) => child.stdin.write(JSON.stringify({ jsonrpc: '2.0', ...m }) + '\n');
  const ask = await out.next((m) => m.id === 'perm-1');
  assert.equal(ask.method, 'session/request_permission', 'the unanswered approval is asked again');
  // The new P9's own ids start at 0 again; they go out above the offset and come back down.
  send({ id: 0, method: 'initialize', params: {} });
  assert.deepEqual((await out.next((m) => m.id === 0)).result, { protocolVersion: 1 });
  // Its answer reaches the agent; the old P9's prompt (id 1) answers below the offset, so the SDK never sees it as an
  // answer: it comes as P9's own notification, in its place in the stream.
  send({ id: 'perm-1', result: { outcome: { outcome: 'selected', optionId: 'yes' } } });
  const old = await out.next((m) => m.method === '_p9/old_answer');
  assert.equal(old.id, undefined, 'a notification, not an answer');
  assert.deepEqual(old.params.result, { stopReason: 'end_turn', answered: 'yes' });
  assert.equal(old.params.id, 1);
  // The update is over (the swap removed the pass): this P9 leaving now stops the agent at once.
  await rm(h.passFile);
  socket.destroy();
  await h.exited;
  assert.ok(await until(() => !alive(h.tool)));
});

test('under a pass, an approval the old P9 already answered is not asked again after a reattach', async (t) => {
  const h = await start(t, { pass: 60_000 });
  h.send({ id: 1, method: 'session/prompt', params: {} });
  await h.out.next((m) => m.id === 'perm-1');
  h.send({ id: 'perm-1', result: { outcome: { outcome: 'selected', optionId: 'yes' } } });
  assert.deepEqual((await h.out.next((m) => m.id === 1)).result, { stopReason: 'end_turn', answered: 'yes' });
  h.holder.stdin.end();
  assert.ok(await h.waiting());
  const socket = await new Promise((resolve, reject) => { const s = net.connect(h.sock, () => resolve(s)); s.once('error', reject); });
  const child = heldChild(socket, 1000);
  const out = reader(child.stdout);
  child.stdin.write(JSON.stringify({ jsonrpc: '2.0', id: 0, method: 'initialize', params: {} }) + '\n');
  await out.next((m) => m.id === 0); // anything asked again is written before this answer
  await assert.rejects(out.next((m) => m.id === 'perm-1', 300), /no message matched/, 'an answered approval was asked again');
  await rm(h.passFile);
  socket.destroy();
  await h.exited;
});

test('a reattached connection that closes ends as an exit, so the chat\'s own stop path runs', async (t) => {
  const h = await start(t, { pass: 60_000 });
  h.holder.stdin.end();
  assert.ok(await h.waiting());
  const socket = await new Promise((resolve, reject) => { const s = net.connect(h.sock, () => resolve(s)); s.once('error', reject); });
  const child = heldChild(socket);
  const exit = new Promise((r) => child.once('exit', (code) => r(code)));
  // Stopping the agent (P9's Stop) ends the holder, which closes the socket.
  process.kill(h.holder.pid, 'SIGTERM');
  assert.equal(await exit, 1);
  assert.equal(child.exitCode, 1);
  assert.ok(await until(() => !alive(h.tool)), 'the agent went with its holder');
});

test('P9 starts each holder with the flags the tests above run it with (--lite-mode)', async (t) => {
  const runtime = await mkdtemp(path.join(os.tmpdir(), 'p9-holder-argv-'));
  t.after(() => rm(runtime, { recursive: true, force: true }));
  const argv = createHolders('test', { runtime, enabled: true }).argv('11111111-1111-4111-8111-111111111111', ['agent']);
  assert.deepEqual(argv.slice(0, 3), [process.execPath, '--lite-mode', HOLDER]);
  assert.equal(argv.at(-1), 'agent');
});
