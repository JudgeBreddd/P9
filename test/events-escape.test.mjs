// A process an agent started that leaves its group (setsid) outlives the group's signals at a Stop: the service ends it by
// pid and names it in an `escaped` line (chat and the program's name, never its path). Only a chat with no scope
// (Linux without a user manager, a Mac) can leave one; a scope or a job ends it, and then no line is written.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { authenticated, daemon, http, ledgerPath, root, userBus } from './helpers.mjs';
import { descendants, endTree, stillAlive } from '../apps/server/process-tree.mjs';

const blackBox = (instance) => path.join(path.dirname(ledgerPath(instance)), 'p9-events.jsonl');
const read = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const bus = Object.keys(userBus()).length === 2;

// Starts a daemon with the fake agent, runs "detach" in a new chat (a setsid sleeper on Linux, a detached node on
// Windows) and stops the chat. Returns the chat, the leftover's pid and the black box's lines for that chat.
async function detachThenStop(t, env) {
  const fake = path.join(root, 'test/fake-acp-agent.mjs');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake], env }));
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const created = await call('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const chat = JSON.parse(created.text).conversation;
  assert.equal((await call(`/chat/${chat}/prompt`, 'POST', { text: 'detach' })).status, 202);
  let pid = 0;
  for (let after = 0, end = Date.now() + 20000; !pid && Date.now() < end;) {
    const body = JSON.parse((await call(`/chat/events?after=${after}&wait=2000`)).text);
    after = body.cursor;
    const hit = body.events.find((event) => event.conversation === chat && event.data?.content?.text?.startsWith('detach:'));
    if (hit) pid = Number(hit.data.content.text.slice(7));
  }
  assert.ok(pid > 0 && alive(pid), 'the agent started its child');
  t.after(() => { try { process.kill(pid, 'SIGKILL'); } catch {} });
  assert.equal((await call(`/chat/${chat}/stop`, 'POST')).status, 200);
  await new Promise((resolve) => setTimeout(resolve, 1000));
  return { chat, pid, lines: (await read(blackBox(instance))).filter((event) => event.chat === chat) };
}

test('escape: a child that left the group of a chat with no scope is ended by the Stop and named by its program, not its path', { skip: process.platform === 'win32' && 'a job ends the tree there' }, async (t) => {
  // No user bus in the daemon's environment: the chat runs without a scope, as on a Linux with no user manager.
  const { chat, pid, lines } = await detachThenStop(t, {});
  assert.ok(!alive(pid), 'the setsid child ended with the Stop');
  const escaped = lines.filter((event) => event.kind === 'escaped');
  assert.equal(escaped.length, 1, JSON.stringify(lines));
  assert.deepEqual({ proc: escaped[0].proc, chat: escaped[0].chat, exe: escaped[0].exe }, { proc: 'agent', chat, exe: 'sleep' });
  assert.ok(!JSON.stringify(escaped[0]).includes('/'), 'no path: ' + JSON.stringify(escaped[0]));
  console.log(`PASS escape: setsid child ${pid} left the group, was ended by the Stop and named ${escaped[0].exe}`);
});

test('escape: a chat in a scope or a job leaves nothing behind its Stop, and no escaped line', { skip: !(process.platform === 'win32' || (process.platform === 'linux' && bus)) && 'no scope or job here' }, async (t) => {
  const { pid, lines } = await detachThenStop(t, userBus());
  assert.ok(!alive(pid), 'the scope or job ended the child');
  assert.deepEqual(lines.filter((event) => event.kind === 'escaped'), []);
  console.log(`PASS escape control: child ${pid} ended with the chat; no escaped line`);
});

// Linux reads /proc, a Mac runs ps; Linux has a ps too, so the Mac's way is checked on both.
for (const platform of process.platform === 'linux' ? ['linux', 'darwin'] : ['darwin']) test(`escape: descendants lists a tree with each start time and program; stillAlive drops an ended or reused pid (${platform === 'linux' ? '/proc' : 'ps'})`,
  { skip: process.platform === 'win32' && 'a job ends the tree there' }, async (t) => {
  const shell = spawn('sh', ['-c', 'sleep 30 & wait'], { stdio: 'ignore' });
  t.after(() => shell.kill('SIGKILL'));
  let tree = [];
  for (let i = 0; i < 40 && !tree.some((entry) => entry.name === 'sleep'); i++) { await new Promise((r) => setTimeout(r, 50)); tree = descendants(shell.pid, platform); }
  const sleeper = tree.find((entry) => entry.name === 'sleep');
  assert.ok(sleeper && sleeper.start, JSON.stringify(tree));
  assert.deepEqual(descendants(process.pid, platform).filter((entry) => entry.pid === sleeper.pid).length, 1, 'found from further up too');
  assert.deepEqual(stillAlive([sleeper, { ...sleeper, start: '1' }], platform), [sleeper], 'a pid with another start time is not the one listed');
  process.kill(sleeper.pid, 'SIGKILL');
  for (let i = 0; i < 40 && stillAlive([sleeper], platform).length; i++) await new Promise((r) => setTimeout(r, 50));
  assert.deepEqual(stillAlive([sleeper], platform), []);
});

test('escape: a tree that could not be listed is a Stop that is not confirmed, and only its own group is signalled', { skip: process.platform === 'win32' && 'a job ends the tree there' }, async () => {
  const child = spawn('sleep', ['30'], { stdio: 'ignore', detached: true });
  await new Promise((resolve) => child.once('spawn', resolve));
  const tree = { child };
  assert.equal(await endTree(tree, null), 'cleanup-failed');
  assert.equal(child.signalCode, 'SIGTERM');
  assert.deepEqual(tree.escaped, []);
});
