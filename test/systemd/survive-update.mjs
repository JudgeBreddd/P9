// Agents survive a server update, and only an update: the end-to-end check on a real systemd user manager.
// CI and the dev space have no user manager, so this is run by hand on a Linux machine that has one, whenever a change
// touches scripts/chat-holder.mjs, apps/server/holders.mjs, the holder parts of chat.mjs (reattach, detach, shutdown),
// process-tree.mjs launchTree, update.mjs or scripts/update-swap.mjs. How and why: test/systemd/README.md.
//
//   node test/systemd/survive-update.mjs            (all of it, about 3 minutes)
//   node test/systemd/survive-update.mjs crash      (only the checks whose name has "crash")
//
// Throwaway daemons in throwaway homes with the stand-in agent (test/fake-acp-agent.mjs). Their scopes are named after
// their own instance, so a P9 already running on this machine is never touched. "What the agent started" is a setsid
// sleeper the agent leaves behind ("detach"): it must die with the agent every time the agent should.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { existsSync, readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import path from 'node:path';
import { daemon, restart, root, http, authenticated } from '../helpers.mjs';

const RUNTIME = process.env.XDG_RUNTIME_DIR;
if (!(RUNTIME && existsSync(path.join(RUNTIME, 'systemd', 'private'))
  && spawnSync('systemctl', ['--user', 'show-environment'], { timeout: 2000, stdio: 'ignore' }).status === 0)) {
  console.error('survive-update: needs a systemd user manager (XDG_RUNTIME_DIR/systemd/private); nothing ran.');
  process.exit(2);
}
const only = process.argv[2];
// The process-kill safety test: a red here is an agent that outlives P9 when it must not, or dies when it must not.
process.on('exit', (code) => {
  if (code) console.error('\nsurvive-update FAILED. This test may never be quarantined (AGENTS.md section 9): rerun the failed check once; '
    + 'red again means fix it now, before anything that touches these files merges.');
});
const check = (name, fn) => test(name, { skip: !!only && !name.includes(only) && 'not picked' }, fn);
const fake = path.join(root, 'test/fake-acp-agent.mjs');
const bus = { XDG_RUNTIME_DIR: RUNTIME, ...(process.env.DBUS_SESSION_BUS_ADDRESS && { DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS }) };

const start = (t, { env = {}, args = [] } = {}) => daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake, ...args], env: { ...bus, INVOCATION_ID: 'e2e', ...env } })); // INVOCATION_ID: run as a service, as the server is
const again = (t, instance, name) => restart(t, instance, name);
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (p) => { const r = await p; return { ...r, body: JSON.parse(r.text) }; };
const wait = (ms) => new Promise((r) => setTimeout(r, ms));
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
const until = async (fn, ms = 10_000) => { for (const end = Date.now() + ms; Date.now() < end; await wait(100)) if (await fn()) return true; return !!(await fn()); };
const active = (unit) => spawnSync('systemctl', ['--user', 'is-active', unit + '.scope'], { encoding: 'utf8' }).stdout.trim() === 'active';
const scopeOf = (pid) => /(p9-chat-[0-9a-f]{8}-[0-9a-f-]{36})\.scope$/m.exec(readFileSync(`/proc/${pid}/cgroup`, 'utf8'))?.[1];
const holders = (unit) => path.join(RUNTIME, 'p9-holders', /^p9-chat-([0-9a-f]{8})-/.exec(unit)[1]);
// What update.mjs does just before its swap (chat.holders.grant()).
const grant = (unit, ms) => { mkdirSync(holders(unit), { recursive: true }); writeFileSync(path.join(holders(unit), 'pass.json'), JSON.stringify({ deadline: Date.now() + ms })); };
// What the swap does when it is done (update-swap.mjs done()).
const revoke = (unit) => { try { execFileSync('rm', ['-f', path.join(holders(unit), 'pass.json')]); } catch {} };
const stopDaemon = async (instance, signal) => {
  const exited = new Promise((r) => instance.child.exitCode !== null ? r() : instance.child.once('exit', r));
  instance.child.kill(signal);
  await exited;
};

async function events(instance, match, after = 0, ms = 20_000) {
  const seen = [];
  for (const end = Date.now() + ms; Date.now() < end;) {
    const { body } = await json(call(instance, `/chat/events?after=${after}&wait=2000`));
    seen.push(...body.events);
    after = body.cursor;
    const hit = body.events.find(match);
    if (hit) return { hit, seen, cursor: after };
  }
  throw new Error('event-timeout: ' + JSON.stringify(seen.slice(-5).map((e) => [e.type, e.data?.content?.text ?? e.data?.reason])));
}
const text = (id, prefix) => (e) => e.conversation === id && e.type === 'update' && e.data.sessionUpdate === 'agent_message_chunk' && e.data.content.text?.startsWith(prefix);
async function say(instance, id, words, prefix, after = 0) {
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: words })).status, 202);
  const { hit, cursor } = await events(instance, text(id, prefix), after);
  await events(instance, (e) => e.conversation === id && e.type === 'turn-end', after);
  return { said: hit.data.content.text, cursor };
}
async function chat(instance) {
  const r = await json(call(instance, '/chat', 'POST', { provider: 'claude' }));
  assert.equal(r.status, 201, r.text);
  return r.body.conversation;
}
// A chat with a goal set and a sleeper the agent left running; returns its scope and the sleeper's pid.
async function busy(instance) {
  const id = await chat(instance);
  await say(instance, id, '/goal ship the holder', 'goal sent');
  const pid = Number((await say(instance, id, 'detach', 'detach:')).said.slice(7));
  assert.ok(alive(pid), 'the sleeper runs');
  const unit = scopeOf(pid);
  assert.ok(unit && active(unit), 'the chat runs in its own scope');
  return { id, pid, unit };
}
async function gone({ pid, unit }, ms = 10_000, why = '') {
  assert.ok(await until(() => !alive(pid), ms), `the sleeper the agent started is still running ${why}`);
  assert.ok(await until(() => !active(unit), 5000), `the chat's scope is still active ${why}`);
}

check('an update keeps the agent: same process, goal kept, its sleeper kept; at its first idle point it stops and starts again on this version with its goal; Stop then ends it all', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  grant(c.unit, 120_000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGTERM');
  assert.ok(alive(c.pid) && active(c.unit), 'kept through the daemon going down');
  const second = await again(t, first, 'state-2');
  // The same agent process answers: the goal is only in its memory (a resumed new process would say "none").
  const goal = await say(second, c.id, '/goal', 'goal:');
  assert.equal(goal.said, 'goal: ship the holder');
  // A kept agent runs the old version: it stops at its first idle point (idle-stop.mjs), with everything it started.
  await gone(c, 10_000, "at the kept chat's first idle point");
  revoke(c.unit);
  // The stop dropped the goal its agent held: P9 starts this version's agent with it at once (chat.mjs comeBack).
  const back = await events(second, (e) => e.conversation === c.id && e.type === 'user' && e.data.text === '/goal ship the holder', goal.cursor);
  const sent = await events(second, text(c.id, 'goal sent'), back.cursor);
  await events(second, (e) => e.conversation === c.id && e.type === 'turn-end', back.cursor); // back: its turn end can come in the same poll as the reply
  assert.equal((await say(second, c.id, '/goal', 'goal:', sent.cursor)).said, 'goal: ship the holder', 'the new agent does not have the goal');
  // That agent runs in a new scope. after: the first P9's 'detach:' reply is still in the log.
  const pid2 = Number((await say(second, c.id, 'detach', 'detach:', sent.cursor)).said.slice(7));
  const unit2 = scopeOf(pid2);
  assert.ok(unit2 && unit2 !== c.unit && active(unit2), 'the new turn runs in a new scope');
  assert.equal((await json(call(second, `/chat/${c.id}/stop`, 'POST'))).body.result, 'stopped');
  await gone({ pid: pid2, unit: unit2 }, 5000, 'after Stop');
});

check('an update in the middle of a turn: the turn finishes on the new P9, and at its end the chat starts again on this version with its goal', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  const folder = (await say(first, c.id, 'cwd', 'cwd:')).said.replace(/^cwd:(new|resume):/, '');
  assert.equal((await call(first, `/chat/${c.id}/prompt`, 'POST', { text: 'late gate' })).status, 202);
  assert.ok(await until(() => existsSync(path.join(folder, 'late-waiting'))), 'the turn runs');
  grant(c.unit, 120_000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGTERM');
  assert.ok(alive(c.pid) && active(c.unit), 'kept through the daemon going down mid-turn');
  const second = await again(t, first, 'state-2');
  const mark = (await json(call(second, '/chat/events?after=0'))).body.cursor;
  writeFileSync(path.join(folder, 'late-go'), ''); // the turn ends only now, on the new P9
  await events(second, text(c.id, 'late reply'), mark);
  await events(second, (e) => e.conversation === c.id && e.type === 'turn-end', mark);
  await gone(c, 10_000, "at the kept chat's turn end");
  revoke(c.unit);
  const back = await events(second, (e) => e.conversation === c.id && e.type === 'user' && e.data.text === '/goal ship the holder', mark);
  await events(second, text(c.id, 'goal sent'), back.cursor);
  await events(second, (e) => e.conversation === c.id && e.type === 'turn-end', back.cursor);
  assert.equal((await say(second, c.id, '/goal', 'goal:', back.cursor)).said, 'goal: ship the holder', 'the chat came back without its goal');
  assert.equal((await json(call(second, `/chat/${c.id}/stop`, 'POST'))).body.result, 'stopped');
});

check('an update in the middle of an approval: the new P9 asks it again and the turn finishes with the answer', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  assert.equal((await call(first, `/chat/${c.id}/prompt`, 'POST', { text: 'permission' })).status, 202);
  const asked = await events(first, (e) => e.type === 'approval' && e.conversation === c.id);
  // The event log outlives the daemon: the new P9's ask comes after everything the first one wrote.
  const { body: { cursor: last } } = await json(call(first, `/chat/events?after=${asked.cursor}`));
  grant(c.unit, 120_000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGTERM');
  const second = await again(t, first, 'state-2');
  const { hit, cursor, seen } = await events(second, (e) => e.type === 'approval' && e.conversation === c.id, last);
  assert.notEqual(hit.data.request, asked.hit.data.request, 'asked again under a new request');
  console.log('# after the update: ' + seen.map((e) => e.type).join(', '));
  assert.equal((await call(second, `/chat/${c.id}/answer`, 'POST', { request: hit.data.request, answer: { optionId: 'allow' } })).status, 200);
  const done = await events(second, (e) => e.type === 'turn-end' && e.conversation === c.id, cursor);
  // In order: the agent's last words before the turn's end, so a parent reading the reply at turn-end gets all of it.
  assert.ok(done.seen.some(text(c.id, 'permission:allow')), 'the old turn\'s last reply came before its end');
  revoke(c.unit);
});

check('a pooled agent (one process, two chats) is kept and both chats answer after the update', async (t) => {
  const first = await start(t, { args: ['--acp-share', 'claude'] });
  const a = await busy(first), b = await busy(first);
  assert.equal(a.unit, b.unit, 'both chats share one scope');
  grant(a.unit, 120_000);
  t.after(() => revoke(a.unit));
  await stopDaemon(first, 'SIGTERM');
  const second = await again(t, first, 'state-2');
  assert.equal((await say(second, a.id, '/goal', 'goal:')).said, 'goal: ship the holder');
  assert.equal((await say(second, b.id, '/goal', 'goal:')).said, 'goal: ship the holder');
  revoke(a.unit);
  await stopDaemon(second, 'SIGTERM');
  await gone(a, 10_000, 'after a plain stop of the new P9');
});

// The ways P9 goes down that must stop the agents, as before this change.
check('a plain restart (no pass) stops the agent and what it started', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  await stopDaemon(first, 'SIGTERM');
  await gone(c);
});

check('a crash (SIGKILL, no pass) stops the agent and what it started', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  await stopDaemon(first, 'SIGKILL');
  await gone(c);
});

check('a crash during the update window (pass valid, no manifest): the next P9 stops the agent at start', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  grant(c.unit, 120_000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGKILL');
  assert.ok(alive(c.pid), 'held while the pass holds');
  await again(t, first, 'state-2');
  await gone(c, 10_000, 'after the next P9 started with nothing to take back');
});

check('the new P9 never comes back (a failed swap, a restart loop): the agent stops at the deadline', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  grant(c.unit, 6000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGTERM');
  assert.ok(alive(c.pid), 'held before the deadline');
  await gone(c, 15_000, 'after the deadline');
});

check('the new P9 takes the agents back and then crashes: the agent stops at the deadline', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  grant(c.unit, 12_000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGTERM');
  const second = await again(t, first, 'state-2');
  await say(second, c.id, '/goal', 'goal:');
  await stopDaemon(second, 'SIGKILL');
  assert.ok(alive(c.pid), 'held again while the pass holds');
  await gone(c, 20_000, 'after the deadline');
});

check('Stop All (the emergency stop) on a kept agent stops it and what it started', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  grant(c.unit, 120_000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGTERM');
  const second = await again(t, first, 'state-2');
  await say(second, c.id, '/goal', 'goal:');
  // Stop All during the window too: the pass is still there, and it must not matter.
  const r = await json(call(second, '/stop-all', 'POST'));
  assert.equal(r.body.components.chat, 'stopped', r.text);
  await gone(c, 5000, 'after Stop All');
});

check('a held agent while P9 is down: stopping its scopes from the shell (the doctor line) stops it all', async (t) => {
  const first = await start(t);
  const c = await busy(first);
  grant(c.unit, 120_000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGTERM');
  assert.ok(alive(c.pid));
  // p9 doctor prints "systemctl --user stop p9.slice"; here only this instance's scopes, so a P9 running on this machine
  // keeps its own chats.
  execFileSync('systemctl', ['--user', 'stop', c.unit + '.scope']);
  await gone(c, 5000, 'after systemctl stop');
});

check('holders off (P9_NO_HOLDER, as on a machine with no user manager): a pass changes nothing, the agent stops', async (t) => {
  const first = await start(t, { env: { P9_NO_HOLDER: '1' } });
  const c = await busy(first);
  grant(c.unit, 120_000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGTERM');
  await gone(c, 10_000, 'with holders off');
});

check('a desktop (not run as a service, so never updated this way): no holder, a pass changes nothing, the agent stops', async (t) => {
  const first = await start(t, { env: { INVOCATION_ID: '' } });
  const c = await busy(first);
  const holder = (() => { try { return execFileSync('pgrep', ['-f', `[c]hat-holder.mjs .*${c.unit.replace(/\.scope$/, '')}`], { encoding: 'utf8' }).trim(); } catch { return ''; } })();
  assert.equal(holder, '', 'no holder process for this chat');
  grant(c.unit, 120_000);
  t.after(() => revoke(c.unit));
  await stopDaemon(first, 'SIGTERM');
  await gone(c, 10_000, 'on a desktop');
});

check('no user manager at all (no XDG_RUNTIME_DIR, a container): the chat runs with no scope and stops on a restart', async (t) => {
  const first = await start(t, { env: { XDG_RUNTIME_DIR: '', DBUS_SESSION_BUS_ADDRESS: '' } });
  const id = await chat(first);
  const pid = Number((await say(first, id, 'detach', 'detach:')).said.slice(7));
  // The sleeper is in whatever scope ran this script (a P9 chat's, say), never one of its own.
  assert.equal(scopeOf(pid), scopeOf(process.pid), 'no scope of its own without a user manager');
  await stopDaemon(first, 'SIGTERM');
  // The setsid sleeper left the agent's process group: with no scope, nothing can find it. That is how P9 was before
  // this change on such a machine; here it is only recorded, never failed on.
  console.log(`# no user manager: the sleeper ${alive(pid) ? 'outlived' : 'died with'} the agent (as before this change)`);
  try { process.kill(pid, 'SIGKILL'); } catch {}
});
