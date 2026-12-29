import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { writeFile, readFile, readdir, mkdir, chmod, unlink, symlink, rename, truncate, utimes, rm, stat, mkdtemp, realpath } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { existsSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { execFileSync, spawnSync } from 'node:child_process';
import { once } from 'node:events';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';
import { tmpdir } from 'node:os';
import { daemon, restart, http, authenticated, root } from './helpers.mjs';
import { daemonRequest } from '../apps/server/daemon-client.mjs';
import { formSpec, PATH_NOTE, ASKS_NOTE } from '../apps/server/chat.mjs';
import { linkOrCopy } from '../apps/server/pieces.mjs';
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
import { zElicitationSchema } from '../node_modules/@agentclientprotocol/sdk/dist/v1/unstable/schema/zod.gen.js';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const userBus = process.env.XDG_RUNTIME_DIR && existsSync(path.join(process.env.XDG_RUNTIME_DIR, 'systemd', 'private'))
  && spawnSync('systemctl', ['--user', 'show-environment'], { timeout: 1000, stdio: 'ignore' }).status === 0;
const start = (t, env = {}) => daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake], env }));
const call = (instance, route, method = 'GET', body, headers = {}) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...headers },
  body: body === undefined ? undefined : JSON.stringify(body) });
const json = async (promise) => { const result = await promise; return { ...result, body: JSON.parse(result.text) }; };
async function create(instance, provider = 'claude') {
  const result = await json(call(instance, '/chat', 'POST', { provider }));
  assert.equal(result.status, 201, result.text);
  return result.body.conversation;
}
// Long-polls the event log until one event matches; returns it with everything seen so far.
async function until(instance, match, after = 0) {
  const seen = [];
  for (let i = 0; i < 40; i += 1) {
    const { body } = await json(call(instance, `/chat/events?after=${after}&wait=2000`));
    seen.push(...body.events);
    after = body.cursor;
    const hit = body.events.find(match);
    // O278 (d): the hit's own cursor, not the batch's: an event after the hit in the same batch (its turn-end, on a
    // loaded runner) is then found by the next until() instead of skipped for good. end is the batch's: a watch for
    // something that must NOT come starts there, with seen holding the rest of the batch (#611 r1).
    if (hit) return { hit, seen, cursor: hit.cursor, end: after };
  }
  throw new Error('event-timeout: ' + JSON.stringify(seen.slice(-5)));
}
// O335: the daemon may store a reply's pieces as one event or several (each run of up to 250 ms is one), so these compare
// each reply's whole text: [messageId, text] per run of events under one id.
const replies = (events) => events.reduce((out, event) => { const last = out.at(-1), id = event.data.messageId, text = event.data.content.text;
  if (last && last[0] === id) last[1] += text; else out.push([id, text]); return out; }, []);
const said = (conversation, prefix) => (event) => event.conversation === conversation && event.type === 'update'
  && event.data.sessionUpdate === 'agent_message_chunk' && event.data.content.text?.startsWith(prefix); // a piece that is not text has none
const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };

// Each test has its own daemon and mostly waits on it, so they run side by side. (Not indented: the suite is most of the file.)
describe('chat', { concurrency: 4 }, () => {
test('a turn streams through the event log; reconnecting from any cursor gives the rest once, across a restart', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' })).status, 202);
  // #618 (O12 piece 3): a turn end publishes the chat's folder event just after it, so the log can hold one event past the
  // turn-end the test waited for (main went red on that race). The test checks the turn's own events, up to that turn-end.
  const { seen: batch, cursor: ended } = await until(instance, (event) => event.type === 'turn-end');
  const seen = batch.filter((event) => event.cursor <= ended);
  assert.deepEqual(seen.map((event) => event.type).filter((type) => type !== 'update' && type !== 'uncapped'), ['created', 'user', 'connected', 'config', 'mode', 'turn-end']); // MC-3: a prompt naming no mode says the one it runs in
  assert.ok(seen.some(said(id, 'echo:hello')));
  const cursors = seen.map((event) => event.cursor);
  assert.deepEqual(cursors, [...new Set(cursors)].sort((a, b) => a - b));
  const middle = cursors[Math.floor(cursors.length / 2)];
  const tail = (await json(call(instance, `/chat/events?after=${middle}`))).body.events.filter((event) => event.cursor <= ended);
  assert.deepEqual(tail.map((event) => event.cursor), cursors.filter((cursor) => cursor > middle));
  // History is durable: a fresh daemon on the same home serves the same cursors, then resumes the adapter session.
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  assert.deepEqual((await json(call(second, '/chat/events?after=0'))).body.events.map((event) => event.cursor).slice(0, cursors.length), cursors);
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'again' })).status, 202);
  const resumed = await until(second, (event) => event.type === 'turn-end', cursors.at(-1));
  assert.ok(resumed.seen.some((event) => event.type === 'resumed'));
  assert.ok(resumed.seen.some(said(id, 'echo:again')));
  console.log(`PASS chat events: ${cursors.length} events, reconnect from cursor ${middle} gave ${tail.length}, none twice; restart kept history and resumed`);
});

// O12 piece 3 (#617 r2): a folder read and a turn end publish through one ordered step, the first snapshot included, so
// whatever a window was shown is in the ledger and a later change is told to every window; a read answers with that event.
test('O12: a folder read and a turn end publish the same folder events, the first one included', async (t) => {
  const instance = await start(t);
  const repo = path.join(instance.workspace, 'o12'), plain = path.join(instance.workspace, 'o12-plain');
  await mkdir(repo, { recursive: true }); await mkdir(plain, { recursive: true });
  const git = (...args) => execFileSync('git', args, { cwd: repo });
  git('init', '-q', '-b', 'o12-a');
  const chat = async (folder) => { const made = await json(call(instance, '/chat', 'POST', { provider: 'claude', folder })); assert.equal(made.status, 201, made.text); return made.body.conversation; };
  const id = await chat('o12'), flat = await chat('o12-plain');
  const read = async (inst, which = id) => json(call(inst, `/chat/${which}/folder`));
  const events = async (inst, which) => (await json(call(inst, `/chat/events?after=0&only=${which}`))).body.events.filter((event) => event.type === 'folder');
  const settled = async (inst, which, want, pick = (event) => event.data.branch) => {
    let got;
    for (let i = 0; i < 40; i += 1) {
      got = (await events(inst, which)).map(pick);
      if (JSON.stringify(got) === JSON.stringify(want)) return;
      await new Promise((resolve) => setTimeout(resolve, 250));
    }
    assert.deepEqual(got, want);
  };
  // #620 r1 #3 (O293): to the turn's own end, so a folder event its end publishes is in before any check below reads.
  const turn = async (inst, text, which = id) => {
    assert.equal((await call(inst, `/chat/${which}/prompt`, 'POST', { text })).status, 202);
    const echo = await until(inst, said(which, 'echo:' + text));
    await until(inst, (event) => event.conversation === which && event.type === 'turn-end', echo.cursor);
  };
  const first = await read(instance);
  assert.equal(first.body.branch, 'o12-a');
  await settled(instance, id, ['o12-a']); // the first window's read is the first snapshot
  assert.equal(first.body.cursor, (await events(instance, id)).at(-1).cursor, 'a read answers with the event it is');
  git('symbolic-ref', 'HEAD', 'refs/heads/o12-b');
  assert.equal((await read(instance)).body.branch, 'o12-b'); // a second window, opened while idle after a switch
  await settled(instance, id, ['o12-a', 'o12-b']); // ...is told to the first window too
  git('symbolic-ref', 'HEAD', 'refs/heads/o12-a');
  await turn(instance, 'one'); // switched back during a turn: the second window shows o12-b and needs it
  await settled(instance, id, ['o12-a', 'o12-b', 'o12-a']);
  await turn(instance, 'two');
  // Nothing changed: no event. A read goes through the same ordered step, so it answers after the turn end's publish ran (#618 r1 #4).
  assert.equal((await read(instance)).body.branch, 'o12-a');
  assert.deepEqual((await events(instance, id)).map((event) => event.data.branch), ['o12-a', 'o12-b', 'o12-a'], 'nothing changed: no event');
  instance.child.kill('SIGTERM'); await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  git('symbolic-ref', 'HEAD', 'refs/heads/o12-c');
  await turn(second, 'three'); // the first turn after a restart, no window reading again
  await settled(second, id, ['o12-a', 'o12-b', 'o12-a', 'o12-c']);
  // A plain folder: its first turn end records it (no branch), and its going away is told before any window reads it.
  await turn(second, 'flat', flat);
  await settled(second, flat, [plain], (event) => event.data.folder);
  await rename(plain, plain + '-gone');
  await turn(second, 'gone', flat);
  await settled(second, flat, [plain, null], (event) => event.data.folder);
  const gone = await read(second, flat);
  assert.equal(gone.status, 404); assert.equal(gone.body.error, 'folder-unavailable');
  assert.equal(gone.body.cursor, (await events(second, flat)).at(-1).cursor, 'a folder that is gone answers with its event');
  console.log('PASS O12 folder events: reads and turn ends published one ordered list per chat, the first snapshot included');
});

// #618 r1: a folder probe that answers after the chat was deleted writes nothing back and answers no folder.
test('O12: a folder read whose chat is deleted during the probe writes no folder event', { skip: process.platform === 'win32' && 'a shell-script git' }, async (t) => {
  const bin = path.join(process.env.TMPDIR || '/tmp', 'p9-o12-bin-' + randomUUID()), hold = path.join(bin, 'hold'), real = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
  await mkdir(bin, { recursive: true }); t.after(() => rm(bin, { recursive: true, force: true }));
  // ponytail: a git that waits while the hold file is there; only the branch probe is held, every other git runs.
  await writeFile(path.join(bin, 'git'), `#!/bin/sh\ncase "$*" in *symbolic-ref*) while [ -e '${hold}' ]; do touch '${hold}.seen'; sleep 0.1; done;; esac\nexec '${real}' "$@"\n`);
  await chmod(path.join(bin, 'git'), 0o755);
  const instance = await start(t, { PATH: bin + ':' + process.env.PATH });
  await mkdir(path.join(instance.workspace, 'o12-del'), { recursive: true });
  const made = await json(call(instance, '/chat', 'POST', { provider: 'claude', folder: 'o12-del' }));
  assert.equal(made.status, 201, made.text); const id = made.body.conversation;
  await writeFile(hold, '');
  const reading = json(call(instance, `/chat/${id}/folder`));
  for (let i = 0; i < 100 && !existsSync(hold + '.seen'); i += 1) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(existsSync(hold + '.seen'), 'the read is in its probe');
  assert.equal((await call(instance, `/chat/${id}/delete`, 'POST', {})).status, 200);
  await unlink(hold);
  const read = await reading;
  assert.equal(read.status, 404, read.text);
  await new Promise((resolve) => setTimeout(resolve, 500)); // a publish queued by the delete's own Stop has run too
  const mine = (await json(call(instance, `/chat/events?after=0`))).body.events.filter((event) => event.conversation === id).map((event) => event.type);
  assert.deepEqual(mine.slice(mine.indexOf('deleted')), ['deleted'], mine.join(','));
  console.log('PASS O12 deleted during a folder probe: no folder event after deleted, the read answered 404');
});

test('a reply the agent sends a second time in one piece is recorded once', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'twice' });
  const { seen } = await until(instance, (event) => event.type === 'turn-end');
  const long = 'x'.repeat(150), tail = 'y'.repeat(150);
  // The three whole copies are gone. Kept: a reply said in one piece and said again ('end'), a short piece that equals
  // an earlier reply ('alpha'), and a reply that repeats itself while it streams.
  assert.deepEqual(replies(seen.filter(said(id, ''))),
    [['m1', 'one two'], ['m2', long + tail], ['r1', long + tail + 'more'], ['r2', long + tail], ['m3', 'end'], ['m4', 'end'], ['m5', 'alpha'], ['m6', 'so alpha'], ['m7', long + tail + long + tail], ['m8', 'short']]);
  // The chat takes its next message as before.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode' });
  const next = await until(instance, said(id, 'mode:'));
  assert.ok(next.hit);
});

// DUP-1 (c): the copy arrives after the turn-end, under the reply's own id and under a new one: neither is recorded.
test('a reply the agent sends again after its turn ended is recorded once', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'twice late' });
  const end = await until(instance, (event) => event.conversation === id && event.type === 'turn-end');
  await new Promise((resolve) => setTimeout(resolve, 1000));
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode' });
  const next = await until(instance, said(id, 'mode:'), end.cursor);
  const long = 'p'.repeat(150), tail = 'q'.repeat(150);
  assert.deepEqual(replies(end.seen.filter(said(id, ''))), [['L1', long + tail]]);
  assert.deepEqual(next.seen.filter(said(id, '')).map((event) => event.data.content.text).filter((text) => !text.startsWith('mode:')), [], 'a copy after the turn-end was recorded');
});

// DUP-1 (a)/(b): a reply sent again whole under a new id, however short, right after it streamed in the same turn, is
// recorded once, whether it comes after the turn-end or before it. Only the adapter's copy (the result's uuid) is taken:
// the same words once more under S2 are a reply of their own, and so are words said again at once under a new id of the
// reply's own kind (review 2: "All checks passed." streamed, then a final reply that opens with it), and so is the
// next prompt's output under a uuid saying the same at once (review 3: a command's own result, after its reply quoted it),
// and so is another agent's reply under a uuid (review 7: the rule is the Claude adapter's).
test('a short reply the adapter sends again is recorded once; the same words said again as a reply are kept', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const ids = (events) => replies(events.filter(said(id, '')));
  let from = 0;
  for (const mode of ['twice short', 'twice early']) {
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: mode });
    const end = await until(instance, said(id, 'twice: end'), from);
    assert.deepEqual(ids(end.seen), [['S1', 'Done, merged.'], ['S2', 'Done, merged.'], ['M', 'twice: end']], mode + ': the copy was recorded, or S2 was not');
    from = end.cursor;
  }
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'said again' });
  const again = await until(instance, said(id, 'twice: end'), from);
  assert.deepEqual(ids(again.seen), [['S1', 'Done, merged.'], ['R1', 'Done, merged.'], ['M2', 'twice: end']], 'a reply that said the same words at once was taken for a copy');
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'command result' });
  const result = await until(instance, said(id, 'twice: end'), again.cursor);
  assert.equal(ids(result.seen).map(([, text]) => text).join(''), 'Done, merged.twice: end', 'the next prompt\'s own output was taken for a copy of the reply before it');
  // Review 7: the uuid rule is only the Claude adapter's; another agent's reply under a uuid with the same words is kept.
  const codex = await create(instance, 'codex');
  await call(instance, `/chat/${codex}/prompt`, 'POST', { text: 'twice short' });
  const other = await until(instance, said(codex, 'twice: end'));
  assert.equal(other.seen.filter(said(codex, '')).map((event) => event.data.content.text).join(''), 'Done, merged.Done, merged.Done, merged.twice: end', 'another agent\'s uuid reply was taken for a copy');
});

// phone-1: "No, keep planning" on Claude's plan approval ended the turn as an internal error on the phone and the
// desktop. The decline ends the turn as cancelled; an approve followed by the same failure still shows it.
test('declining the plan ends the turn as cancelled, not as an error', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  let after = 0;
  for (const optionId of ['reject', 'exit-plan-bypass']) {
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'plan decline' });
    const { hit: approval, cursor } = await until(instance, (event) => event.conversation === id && event.type === 'approval', after);
    assert.equal(approval.data.toolCall.kind, 'switch_mode');
    assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: approval.data.request, answer: { optionId } })).status, 200);
    const end = await until(instance, (event) => event.conversation === id && (event.type === 'turn-end' || event.type === 'error'), cursor);
    if (optionId === 'reject') assert.deepEqual([end.hit.type, end.hit.data.stopReason], ['turn-end', 'cancelled'], JSON.stringify(end.hit));
    else assert.match(end.hit.type === 'error' ? end.hit.data.message : JSON.stringify(end.hit), /^Internal error: \[ede_diagnostic\]/);
    after = end.cursor;
  }
  // Another ask open in that turn is cancelled in the agent too, so the agent never waits on an answer nobody can give.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'plan decline second' });
  const both = await until(instance, (event) => event.conversation === id && event.type === 'approval' && event.data.toolCall.kind === 'switch_mode', after);
  assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: both.hit.data.request, answer: { optionId: 'reject' } })).status, 200);
  const ended = await until(instance, (event) => event.conversation === id && event.type === 'turn-end', both.cursor);
  assert.equal(ended.hit.data.stopReason, 'cancelled');
  await until(instance, said(id, 'second:cancelled'), both.cursor);
});

// O255 round 2: the user's Stop wins over a send-now. A bolt pressed after Stop (the turn still ending, or ended) is refused
// and the message goes back to the box with the rest (unheld cancelled); it never starts a turn of its own after the Stop.
test('O255: a send-now after Stop is refused, and the Stop hands the message back instead of sending it', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'slow' });
  const { cursor } = await until(instance, said(id, 'working'));
  const held = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'after the stop', when: 'queue' }));
  assert.ok(held.body.held, held.text);
  assert.equal((await call(instance, `/chat/${id}/cancel`, 'POST', {})).status, 200);
  const now = await json(call(instance, `/chat/${id}/unhold`, 'POST', { held: held.body.held, now: true }));
  assert.equal(now.status, 409, now.text);
  const back = await until(instance, (e) => e.conversation === id && e.type === 'unheld' && e.data.id === held.body.held, cursor);
  assert.equal(back.hit.data.why, 'cancelled');
  const late = await json(call(instance, `/chat/events?after=${back.end}&wait=1500`));
  assert.ok(!late.body.events.some((e) => back.seen.some((s) => s.cursor === e.cursor)), 'the watch re-read the poll it came from');
  assert.ok(![...back.seen, ...late.body.events].some((e) => e.conversation === id && e.type === 'user' && e.data.text === 'after the stop'), 'sent after the Stop');
  console.log('PASS O255 stop beats now: bolt after Stop 409, the message handed back cancelled, never sent');
});

// O255 round 2: Interrupt during a run nobody prompted (bg-run's resumed tool call) stops that run first, as it stops a
// prompted turn; before, the message went into the agent while that run went on.
test('O255: Interrupt during an unprompted run stops the run, then sends', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'bg-run' });
  const { cursor } = await until(instance, (e) => e.conversation === id && e.type === 'update' && e.data.toolCallId === 'resume-1' && e.data.status === 'in_progress');
  const sent = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'right now', when: 'now' }));
  assert.equal(sent.status, 202, sent.text);
  const user = await until(instance, (e) => e.conversation === id && e.type === 'user' && e.data.text === 'right now', cursor);
  assert.ok(user.seen.some((e) => e.conversation === id && e.type === 'turn-end' && e.data.unprompted && e.data.stopReason === 'cancelled'), 'the unprompted run was not stopped first: ' + JSON.stringify(user.seen.map((e) => e.type)));
  console.log('PASS O255 interrupt unprompted: the run ended cancelled before the message went');
});

// #540 review 10: Interrupt sent while the previous prompt is still starting (its model being set: the chat reads as in a
// turn, but no turn runs yet) waits first in line and goes at that turn's end; it used to be refused turn-running and come back.
test('O267: Interrupt while the previous prompt is still setting its model waits for that turn, then goes once', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  assert.equal((await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'warm up' }))).status, 202);
  const warm = await until(instance, (e) => e.conversation === id && e.type === 'turn-end');
  await writeFile(path.join(instance.workspace, 'slow-config'), '');
  const first = json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'first, on opus', model: 'opus' }));
  const started = Date.now();
  while (!existsSync(path.join(instance.workspace, 'config-started'))) { assert.ok(Date.now() - started < 10000, 'the model set never started'); await new Promise((r) => setTimeout(r, 50)); }
  const now = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'right after', when: 'now' }));
  assert.equal(now.status, 202, now.text);
  assert.ok(now.body.held, 'held for the starting turn\'s end: ' + now.text);
  assert.equal((await first).status, 202, 'the first prompt still ran');
  await unlink(path.join(instance.workspace, 'slow-config'));
  // O278 (d): let the held turn end first, so one poll gets its user event and its turn-end together (as on a loaded
  // runner); the next until() must still find that turn-end.
  const ended = (es) => { const u = es.findIndex((e) => e.type === 'user' && e.data.text === 'right after'); return u >= 0 && es.slice(u).some((e) => e.type === 'turn-end'); };
  for (const end = Date.now() + 30000; !ended((await json(call(instance, `/chat/events?after=${warm.cursor}&only=${id}`))).body.events); await new Promise((r) => setTimeout(r, 100))) assert.ok(Date.now() < end, 'the held turn never ended');
  const user = await until(instance, (e) => e.conversation === id && e.type === 'user' && e.data.text === 'right after', warm.cursor);
  assert.ok(ended(user.seen.filter((e) => e.conversation === id)), 'the held turn\'s end came in the same poll as its user event');
  const texts = user.seen.filter((e) => e.conversation === id && e.type === 'user').map((e) => e.data.text);
  assert.deepEqual(texts.slice(-2), ['first, on opus', 'right after'], 'after the turn it waited for: ' + JSON.stringify(texts));
  // Review 11: its own turn, after the first one's end (not steered into it).
  const mine = user.seen.filter((e) => e.conversation === id), at = (f) => mine.findIndex(f);
  const firstEnd = at((e) => e.type === 'turn-end'), after = at((e) => e.type === 'user' && e.data.text === 'right after');
  assert.ok(firstEnd >= 0 && firstEnd < after, 'the first turn ended before it: ' + JSON.stringify(mine.map((e) => e.type)));
  assert.ok(!user.hit.data.steered, 'went as its own prompt, not steered');
  const late = await json(call(instance, `/chat/events?after=${user.end}&wait=1500`));
  // #611 r1: the watch waits for new events; one that re-reads the poll's own tail answers at once and watches nothing.
  assert.ok(!late.body.events.some((e) => user.seen.some((s) => s.cursor === e.cursor)), 'the sent-once watch re-read the poll it came from');
  assert.equal([...user.seen, ...late.body.events].filter((e) => e.conversation === id && e.type === 'user' && e.data.text === 'right after').length, 1, 'sent once');
  const done = await until(instance, (e) => e.conversation === id && e.type === 'turn-end', user.cursor);

  // Review 11: a start that then fails (the setting is refused) is that turn's end for the Interrupt: it goes at once,
  // not after the chat's next turn, and before a later message.
  await unlink(path.join(instance.workspace, 'config-started'));
  await writeFile(path.join(instance.workspace, 'slow-config'), '');
  await writeFile(path.join(instance.workspace, 'fail-config'), '');
  const doomed = json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'second, on haiku', model: 'haiku' }));
  const begun = Date.now();
  while (!existsSync(path.join(instance.workspace, 'config-started'))) { assert.ok(Date.now() - begun < 10000, 'the second set never started'); await new Promise((r) => setTimeout(r, 50)); }
  const cut = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'cut in after a failed start', when: 'now' }));
  assert.equal(cut.status, 202, cut.text);
  assert.ok(cut.body.held, cut.text);
  const failed = await doomed;
  assert.equal(failed.status, 500, 'the second start failed: ' + failed.text);
  await unlink(path.join(instance.workspace, 'fail-config'));
  await unlink(path.join(instance.workspace, 'slow-config'));
  const went = await until(instance, (e) => e.conversation === id && e.type === 'user' && e.data.text === 'cut in after a failed start', done.cursor);
  const users = went.seen.filter((e) => e.conversation === id && e.type === 'user').map((e) => e.data.text);
  assert.deepEqual(users, ['second, on haiku', 'cut in after a failed start'], 'the failed one (its user event comes before its settings), then the Interrupt: ' + JSON.stringify(users));
  // Review 12: and it ran: the agent answered it and its turn ended (its user event is written before the adapter's settings).
  const ran = await until(instance, (e) => e.conversation === id && e.type === 'turn-end', went.cursor);
  assert.ok([...went.seen, ...ran.seen].some((e) => e.conversation === id && e.type === 'update' && String(e.data?.content?.text).startsWith('echo:') && e.data.content.text.includes('cut in after a failed start')), 'the agent answered the Interrupt');
  console.log('PASS O267 interrupt while starting: held 202, sent once after the starting turn, and at once when that start fails');
});

// O183: a plan can also be declined by message (a message sent while the approval is open cancels it, chat.mjs
// decline()); it must end the same way as the reject option, not as the raw plan diagnostic.
// O185: which receipt the decline message gets is the agent's timing, not a promise: the fake ends its turn the moment
// the approval is resolved (as the real adapter's plan diagnostic does), so the steering is either taken into the
// still-running turn (202 steered) or arrives past that turn's end and is held for the next prompt (202 held; O255, it
// was 409 turn-running, seen twice on CI). Both receipts are correct only if the approval was declined, the turn ended cancelled, and the message is not
// lost. The fake's gate files force each interleaving, so both run on purpose; the first pass takes the natural race.
test('declining the plan by message ends the turn as cancelled, not as an error', async (t) => {
  const instance = await start(t);
  for (const gate of [null, 'plan-decline-waits-for-steer', 'plan-decline-ends-first']) {
    if (gate) await writeFile(path.join(instance.workspace, gate), '');
    const id = await create(instance);
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'plan decline' });
    const { hit: approval, cursor } = await until(instance, (event) => event.conversation === id && event.type === 'approval');
    assert.equal(approval.data.toolCall.kind, 'switch_mode');
    const sent = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'not this plan' }));
    if (gate) assert.deepEqual([sent.status, !!sent.body.steered], [202, gate === 'plan-decline-waits-for-steer'], gate + ': ' + sent.text); // the gate forces its interleaving
    const end = await until(instance, (event) => event.conversation === id && (event.type === 'turn-end' || event.type === 'error'), cursor);
    assert.ok(end.seen.some((event) => event.type === 'answered' && event.data.answer?.outcome?.outcome === 'cancelled'), 'declined, not answered: ' + JSON.stringify(end.seen.filter((event) => event.type === 'answered')));
    assert.deepEqual([end.hit.type, end.hit.data.stopReason], ['turn-end', 'cancelled'], JSON.stringify(end.hit));
    if (sent.body.steered) {
      // Steered into the still-running turn, and the agent got it inside that turn.
      assert.ok(end.seen.some(said(id, 'got:not this plan')), 'the decline message was delivered into the turn: ' + JSON.stringify(end.seen));
    } else {
      // The turn had just ended (the decline's cancel ends it): O255, the daemon holds it (202 held) and sends it as the next
      // prompt, ahead of anything else waiting, so it is not lost and is not handed back by the cancelled end.
      assert.ok(sent.body.held, sent.text);
      const done = await until(instance, (event) => event.conversation === id && event.type === 'turn-end'
        && event.data.stopReason === 'end_turn', cursor); // from the approval: on a slow runner the whole next turn can come in the cancelled end's batch
      assert.ok(done.seen.some(said(id, 'echo:not this plan')), 'the decline message reached the agent as the next prompt: '
        + JSON.stringify(done.seen.filter((event) => event.conversation === id)));
    }
    if (gate) await unlink(path.join(instance.workspace, gate));
  }
});

// A subagent's asked tool call can end with no answer while the parent keeps working: the approval is withdrawn as an MCP
// one is (an answered cancelled event), on every agent, so the chat stops saying it needs you; another call ending withdraws nothing.
test('an approval or question whose tool call ended unanswered is withdrawn, on Claude and Codex', async (t) => {
  const instance = await start(t);
  let after = 0;
  for (const [provider, status, kind] of [['claude', 'failed', 'approval'], ['codex', 'completed', 'approval'], ['claude', 'failed', 'question']]) {
    const id = await create(instance, provider);
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: kind === 'question' ? 'question ends' : 'permission ends ' + status });
    const { hit: open, cursor } = await until(instance, (event) => event.type === kind && event.conversation === id, after);
    const shut = await until(instance, (event) => event.type === 'answered' && event.conversation === id, cursor);
    assert.deepEqual([shut.hit.data.request, shut.hit.data.answer], [open.data.request, { outcome: { outcome: 'cancelled' } }], provider);
    const ended = shut.seen.findIndex((event) => event.data?.toolCallId === 'call-end' && event.data.status === status);
    assert.ok(ended >= 0 && ended < shut.seen.indexOf(shut.hit), 'withdrawn after its own call ended, not the other one: ' + provider);
    const end = await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, cursor);
    assert.ok(end.seen.some(said(id, kind === 'question' ? 'question:cancel' : 'permission:cancelled')), 'the agent got the cancel: ' + provider + ' ' + kind);
    assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: open.data.request, answer: kind === 'question' ? { action: 'accept', content: { colour: 'red' } } : { optionId: 'allow' } })).status, 404, 'nothing left to answer');
    after = end.cursor;
  }
});

test('approvals and questions are answered only with options and fields the agent offered', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'permission' });
  const { hit: approval, cursor } = await until(instance, (event) => event.type === 'approval');
  assert.deepEqual(approval.data.options.map((option) => option.optionId), ['allow', 'reject']);
  assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: approval.data.request, answer: { optionId: 'always' } })).status, 400);
  assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: randomUUID(), answer: { optionId: 'allow' } })).status, 404);
  assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: approval.data.request, answer: { optionId: 'allow' } })).status, 200);
  const done = await until(instance, (event) => event.type === 'turn-end', cursor);
  assert.ok(done.seen.some(said(id, 'permission:allow')));
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'ask' });
  const { hit: question, cursor: asked } = await until(instance, (event) => event.type === 'question', done.cursor);
  assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: question.data.request, answer: { action: 'accept', content: { shell: 'rm' } } })).status, 400);
  assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: question.data.request, answer: { action: 'accept', content: { colour: 'red' } } })).status, 200);
  const answered = await until(instance, (event) => event.type === 'turn-end', asked);
  assert.ok(answered.seen.some(said(id, 'ask:{"action":"accept","content":{"colour":"red"}}')));
  // One turn at a time: a prompt mid-turn goes into it (steered, like Claude Code); cancel ends it with the adapter's own stop reason.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'slow' });
  await until(instance, said(id, 'working'), answered.cursor);
  const steered = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'second' }));
  assert.deepEqual([steered.status, steered.body.steered], [202, true]);
  await until(instance, said(id, 'got:second'), answered.cursor);
  assert.equal((await call(instance, `/chat/${id}/cancel`, 'POST')).status, 200);
  const cancelled = await until(instance, (event) => event.type === 'turn-end', answered.cursor);
  assert.equal(cancelled.hit.data.stopReason, 'cancelled');
  // Codex starts in Auto review, Codex's own default (contracts.md rule 2); the fake starts 'unset', so the daemon set it.
  const codex = await create(instance, 'codex');
  await call(instance, `/chat/${codex}/prompt`, 'POST', { text: 'mode' });
  assert.ok((await until(instance, said(codex, 'mode:'), cancelled.cursor)).hit.data.content.text === 'mode:agent');
  console.log('PASS chat answers: unknown option 400, unknown request 404, unknown field 400; allow and colour reached the agent; busy 409; cancel; codex agent (Auto review)');
});

// A failed prompt's error line ends its asks on every screen, so the agent's wait on them ends too (cancelled, as
// a stop does), for Claude and Codex alike; the daemon then holds no open ask for the chat.
test('O406: a prompt that fails with an approval open answers that approval cancelled', async (t) => {
  const instance = await start(t);
  const log = path.join(instance.workspace, 'permission-fail.log');
  let at = 0;
  for (const [n, provider] of ['claude', 'codex'].entries()) {
    const id = await create(instance, provider);
    await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'permission fail' });
    const { hit: approval } = await until(instance, (event) => event.conversation === id && event.type === 'approval', at);
    at = (await until(instance, (event) => event.conversation === id && event.type === 'error', at)).cursor;
    let answers = [];
    for (let i = 0; i < 50 && answers.length <= n; i += 1) {
      answers = existsSync(log) ? readFileSync(log, 'utf8').trim().split('\n') : [];
      if (answers.length <= n) await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.deepEqual(answers, Array(n + 1).fill('cancelled'), provider + ': the agent still waits on the approval');
    assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: approval.data.request, answer: { optionId: 'allow' } })).status, 404, provider);
    assert.equal((await json(call(instance, '/chat'))).body.conversations.find((c) => c.id === id).waiting, false, provider);
  }
  console.log('PASS O406: a failed prompt answered its open approval cancelled, Claude and Codex; no open ask left');
});

// O133: a model or effort picked and sent mid-turn is not steered into the turn (which keeps its model): the message
// waits for the turn's end and goes as the next prompt, on the picked model and effort, with a config event.
test('O133: a message that picks another model and effort mid-turn waits for the turn end, then runs on them', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tools 1' });
  const { cursor } = await until(instance, (event) => event.conversation === id && event.type === 'update' && event.data.sessionUpdate === 'tool_call');
  const sent = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'config', model: 'haiku', config: { effort: 'high' } }));
  assert.deepEqual([sent.status, sent.body.when], [202, 'queue'], sent.text);
  const reply = await until(instance, said(id, 'config:'), cursor);
  assert.match(reply.hit.data.content.text, /model=haiku,effort=high/, reply.hit.data.content.text);
  const config = reply.seen.filter((e) => e.conversation === id && e.type === 'config').at(-1);
  assert.equal(config?.data.model.current, 'haiku', 'no config event says haiku');
  assert.equal(config.data.pickers.find((p) => p.id === 'effort').current, 'high');
  // A message that picks what the chat already runs is steered as before.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tools 1' });
  const again = await until(instance, (event) => event.conversation === id && event.type === 'update' && event.data.sessionUpdate === 'tool_call', reply.cursor);
  const same = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'same', model: 'haiku', config: { effort: 'high' } }));
  assert.equal(same.body.when ?? (same.body.steered && 'steered'), 'steer', same.text);
  await until(instance, said(id, 'got:same'), again.cursor);
  console.log('PASS O133 mid-turn pick: ' + JSON.stringify({ first: sent.body.when, reply: reply.hit.data.content.text, same: same.body.when }));
});

// O133 mode half: a mode picked and sent mid-turn was steered in and dropped (steer() sends only the text), so the turn
// and the next steps ran in the old mode with no mode event. It waits for the turn's end like a model pick, and the next
// prompt sets it first; a message in the chat's own mode is steered as before.
test('O133 mode: a message that picks another mode mid-turn waits for the turn end, then runs in it', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Manual' });
  const first = await until(instance, said(id, 'mode:'));
  assert.equal(first.hit.data.content.text, 'mode:default');
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tools 1', mode: 'Manual' });
  const { cursor } = await until(instance, (event) => event.conversation === id && event.type === 'update' && event.data.sessionUpdate === 'tool_call', first.cursor);
  const sent = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Plan' }));
  assert.deepEqual([sent.status, sent.body.when], [202, 'queue'], sent.text);
  const reply = await until(instance, said(id, 'mode:'), cursor);
  assert.equal(reply.hit.data.content.text, 'mode:plan', 'the next turn runs in Plan');
  const mode = reply.seen.filter((e) => e.conversation === id && e.type === 'mode').at(-1);
  assert.equal(mode?.data.name, 'Plan', 'no mode event says Plan');
  // A message in the mode the chat already runs is steered as before.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tools 1', mode: 'Plan' });
  const again = await until(instance, (event) => event.conversation === id && event.type === 'update' && event.data.sessionUpdate === 'tool_call', reply.cursor);
  const same = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'same', mode: 'Plan' }));
  assert.equal(same.body.when ?? (same.body.steered && 'steered'), 'steer', same.text);
  await until(instance, said(id, 'got:same'), again.cursor);
  console.log('PASS O133 mode mid-turn pick: ' + JSON.stringify({ first: sent.body.when, reply: reply.hit.data.content.text, same: same.body.when }));
});

// #257 FIX1 (Reviewer on cf3bd33): a repick that replaces a held steer still waits for the turn's end; queued messages
// with different picks are not joined into one prompt that keeps only the last one's.
test('O133 FIX1: a repick replacing a held steer waits and applies; queued messages with different picks keep every pick, in order', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const tool = (after) => until(instance, (event) => event.conversation === id && event.type === 'update' && event.data.sessionUpdate === 'tool_call', after);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tools 1' });
  const first = await tool(0);
  const held = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'plain' }));
  assert.equal(held.body.when, 'steer', held.text);
  const replaced = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'config', model: 'haiku', config: { effort: 'high' }, replaces: held.body.held }));
  assert.deepEqual([replaced.body.when, replaced.body.replaced], ['queue', held.body.held], replaced.text);
  const one = await until(instance, said(id, 'config:'), first.cursor);
  assert.match(one.hit.data.content.text, /model=haiku,effort=high/, one.hit.data.content.text);
  // Three queued: a (opus) and b (effort low) agree and join; c (model haiku) differs from a's opus, so it is its own prompt.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tools 1' });
  const second = await tool(one.cursor);
  for (const body of [{ text: 'a', model: 'opus' }, { text: 'b', config: { effort: 'low' } }, { text: 'config', model: 'haiku' }])
    assert.equal((await json(call(instance, `/chat/${id}/prompt`, 'POST', { ...body, when: 'queue' }))).body.when, 'queue');
  const two = await until(instance, said(id, 'config:'), second.cursor);
  const mine = two.seen.filter((e) => e.conversation === id);
  assert.deepEqual(mine.filter((e) => e.type === 'user').map((e) => e.data.text), ['a\n\nb', 'config'], 'joined or reordered wrong');
  const configs = mine.filter((e) => e.type === 'config').map((e) => e.data.model.current + '/' + e.data.pickers.find((p) => p.id === 'effort').current);
  assert.ok(configs.includes('opus/low'), 'the joined prompt did not run on opus/low: ' + configs);
  assert.match(two.hit.data.content.text, /model=haiku,effort=low/, two.hit.data.content.text);
  console.log('PASS O133 FIX1: ' + JSON.stringify({ replaced: replaced.body.when, configs, last: two.hit.data.content.text }));
});

// contracts.md rule 2 for Claude (O51): claude-agent-acp 0.104.1 starts a session in auto, which approves on its own.
// A prompt that names no mode (the phone, the API) must still run in Manual, on a new chat and on a resumed one.
// The fake starts every process 'unset', so only the daemon setting the mode makes this pass.
test('a Claude chat starts and resumes in Manual when a prompt names no mode', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode' });
  const fresh = await until(instance, said(id, 'mode:'));
  assert.equal(fresh.hit.data.content.text, 'mode:default', 'new chat');
  await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, fresh.cursor - 1);
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  await call(second, `/chat/${id}/prompt`, 'POST', { text: 'mode' });
  assert.equal((await until(second, said(id, 'mode:'))).hit.data.content.text, 'mode:default', 'resumed chat');
  console.log('PASS claude mode-less prompts run in Manual, new and resumed');
});

// Threat model row 15's Required cases 1-2 (desktop side; case 3's phone half is in phone.test.mjs).
test('agent lock: no-write mode for new and running sessions, permission requests rejected by the daemon, kept across a restart', async (t) => {
  const instance = await start(t);
  const lock = (body) => json(call(instance, '/agent-lock', 'POST', body));
  assert.deepEqual((await json(call(instance, '/agent-lock'))).body.on, false);
  for (const bad of [{}, { on: 'yes' }, { on: true, extra: 1 }, [true]]) assert.equal((await lock(bad)).status, 400, JSON.stringify(bad));
  const before = await create(instance, 'codex');
  await call(instance, `/chat/${before}/prompt`, 'POST', { text: 'mode' });
  let at = (await until(instance, said(before, 'mode:agent'))).cursor;
  // An approval already waiting when the lock turns on is rejected, not left for the user.
  const waiting = await create(instance);
  await call(instance, `/chat/${waiting}/prompt`, 'POST', { text: 'permission' });
  at = (await until(instance, (event) => event.type === 'approval' && event.conversation === waiting, at)).cursor;
  // O267b: a change sent with a rev that is no longer the last one changes nothing (a put-back after a newer change),
  // on both settings; a rev not a string is refused.
  const { rev } = (await json(call(instance, '/agent-lock'))).body;
  assert.equal((await lock({ on: true, rev: 1 })).status, 400);
  assert.deepEqual((await lock({ on: true, rev: 'stale' })).body, { on: false, rev }, 'a stale rev left the lock');
  const shield = (body) => json(call(instance, '/file-protection', 'POST', body)), was = (await json(call(instance, '/file-protection'))).body;
  assert.deepEqual([(await shield({ on: !was.on, rev: 'stale' })).body, (await shield({ on: was.on, rev: 1 })).status], [was, 400], 'a stale rev left protection');
  const moved = (await shield({ on: was.on, rev: was.rev })).body;
  assert.ok(moved.on === was.on && moved.rev !== was.rev, 'the last rev makes the change and gives a new one');
  // Rounds 2 and 3: on and off at once, the second landing while the first switches live sessions. Both replies give the
  // lock as the daemon has it now; only the last write's carries its rev, the other's is null (changed after, not to put back).
  // O273: the settings are held 300 ms each while the two go, so the first is still switching when the second lands; with
  // instant settings the first could finish before the second arrived, and both replies kept their rev (the CI flake).
  await writeFile(path.join(instance.workspace, 'slow-config'), '300');
  const both = (await Promise.all([lock({ on: true, rev }), lock({ on: false })])).map((r) => r.body), now = (await json(call(instance, '/agent-lock'))).body;
  await unlink(path.join(instance.workspace, 'slow-config'));
  assert.deepEqual(both.map((b) => b.on), [now.on, now.on], 'a reply showed a lock the daemon no longer has: ' + JSON.stringify(both));
  assert.deepEqual(both.map((b) => b.rev === null).sort(), [false, true], 'not exactly one reply superseded: ' + JSON.stringify(both));
  assert.equal(both.find((b) => b.rev !== null).rev, now.rev, 'the last write\'s reply has the live rev');
  assert.equal((await lock({ on: true })).body.on, true);
  at = (await until(instance, said(waiting, 'permission:reject'), at)).cursor;
  await call(instance, `/chat/${before}/prompt`, 'POST', { text: 'mode' });
  const switched = await until(instance, said(before, 'mode:'), at);
  assert.equal(switched.hit.data.content.text, 'mode:read-only');
  at = switched.cursor;
  const after = await create(instance);
  await call(instance, `/chat/${after}/prompt`, 'POST', { text: 'mode' });
  const planned = await until(instance, said(after, 'mode:'), at);
  assert.equal(planned.hit.data.content.text, 'mode:plan');
  await until(instance, (event) => event.type === 'turn-end' && event.conversation === after, at);
  await call(instance, `/chat/${after}/prompt`, 'POST', { text: 'permission' });
  const rejected = await until(instance, said(after, 'permission:'), planned.cursor);
  assert.equal(rejected.hit.data.content.text, 'permission:reject');
  assert.ok(!rejected.seen.some((event) => event.type === 'approval' && event.conversation === after), 'a locked request reached the screen');
  assert.ok(rejected.seen.some((event) => event.type === 'lock-rejected' && event.conversation === after));
  // A restart keeps the lock.
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  assert.deepEqual((await json(call(second, '/agent-lock'))).body.on, true);
  const fresh = await create(second);
  await call(second, `/chat/${fresh}/prompt`, 'POST', { text: 'mode' });
  let cursor = (await until(second, said(fresh, 'mode:plan'))).cursor;
  await until(second, (event) => event.type === 'turn-end' && event.conversation === fresh, cursor - 1);
  // Off again: the normal mode comes back and a request reaches the screen.
  assert.deepEqual((await json(call(second, '/agent-lock', 'POST', { on: false }))).body.on, false);
  await call(second, `/chat/${fresh}/prompt`, 'POST', { text: 'mode' });
  cursor = (await until(second, said(fresh, 'mode:default'), cursor)).cursor;
  await until(second, (event) => event.type === 'turn-end' && event.conversation === fresh, cursor - 1);
  await call(second, `/chat/${fresh}/prompt`, 'POST', { text: 'permission' });
  await until(second, (event) => event.type === 'approval' && event.conversation === fresh, cursor);
  console.log('PASS agent lock: bad bodies 400; running codex read-only, new claude plan, waiting and new approvals rejected unseen; kept across restart; off restores default and approvals');
});

// Bypass permissions still drew a card for a Monitor call Claude Code asked about with no reason given; a reason (a hook's,
// a safety check's) still asks, and so does another tool's safety check with no reason (one that could not finish).
test('in Claude bypass the Monitor safety check with no reason is answered Yes; another tool, a rule, a reason, Codex full access or any lower mode still asks', async (t) => {
  const instance = await start(t);
  const claude = await create(instance), codex = await create(instance, 'codex');
  const reason = { jetbrains: { air: { permission: { description: 'Reason: the hook asks before a force push' } } } };
  let at = 0;
  // 'auto' when P9 answered Yes alone, 'asked' when a card reached the user (answered No here).
  const perm = async (id, mode, toolCall) => {
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'perm-json ' + JSON.stringify(toolCall), mode })).status, 202, mode);
    const hit = await until(instance, (e) => e.conversation === id && (e.type === 'approval' || e.type === 'auto-allowed'), at);
    if (hit.hit.type === 'approval') assert.equal((await call(instance, `/chat/${id}/answer`, 'POST', { request: hit.hit.data.request, answer: { optionId: 'reject' } })).status, 200);
    const said = await until(instance, (e) => e.conversation === id && e.type === 'update' && e.data.content?.text?.startsWith('permission:'), hit.cursor - 1);
    at = (await until(instance, (e) => e.type === 'turn-end' && e.conversation === id, said.cursor - 1)).cursor;
    assert.equal(said.hit.data.content.text, hit.hit.type === 'approval' ? 'permission:reject' : 'permission:allow-once');
    return hit.hit.type === 'approval' ? 'asked' : 'auto';
  };
  const monitor = { title: 'Monitor', kind: 'other', rawInput: { description: 'CI done-states', command: 'gh pr checks 1' } };
  assert.equal(await perm(claude, 'Bypass permissions', monitor), 'asked', 'no _meta.claudeCode (the patch gone): asks');
  assert.equal(await perm(claude, 'Bypass permissions', { ...monitor, requestMeta: reason }), 'asked', 'a reason still asks');
  // Why Claude Code asked, from the patched adapter (_meta.claudeCode). A real Monitor ask in Bypass carries
  // decisionReasonType 'safetyCheck' and no reason text, and is answered; a user's own ask rule or a hook's ask never is.
  const why = (claudeCode, extra) => ({ ...monitor, requestMeta: { claudeCode, ...extra } });
  assert.equal(await perm(claude, 'Bypass permissions', why({ decisionReasonType: 'safetyCheck', toolName: 'Monitor' })), 'auto', "Monitor's real ask: answered Yes");
  // A safety check that could not finish comes in the same shape for any tool: only Monitor's is answered.
  assert.equal(await perm(claude, 'Bypass permissions', why({ decisionReasonType: 'safetyCheck', toolName: 'Bash' })), 'asked', "another tool's safety check still asks");
  assert.equal(await perm(claude, 'Bypass permissions', why({ decisionReasonType: 'safetyCheck' })), 'asked', 'a safety check naming no tool still asks');
  assert.equal(await perm(claude, 'Bypass permissions', why({ decisionReasonType: 'rule' })), 'asked', 'an ask rule still asks');
  assert.equal(await perm(claude, 'Bypass permissions', why({ decisionReasonType: 'hook' })), 'asked', "a hook's ask still asks");
  // The installed adapter really carries the patch: without it every ask above would come with no _meta.
  const adapter = readFileSync(new URL('./v1/acp-agent.js', import.meta.resolve('@agentclientprotocol/claude-agent-acp')), 'utf8');
  assert.ok(adapter.includes('claudeCode: { decisionReasonType, matchedAskRule, toolName }'), 'claude-agent-acp is installed with patches/ applied');
  assert.equal(await perm(claude, 'Bypass permissions', why({ decisionReasonType: 'safetyCheck', toolName: 'Monitor', matchedAskRule: { source: 'userSettings', toolName: 'Bash', ruleContent: 'rm:*' } })), 'asked', 'a matched ask rule still asks');
  assert.equal(await perm(claude, 'Bypass permissions', why({ decisionReasonType: 'safetyCheck', toolName: 'Monitor' }, reason)), 'asked', 'a safety check with a reason still asks');
  // Codex's Full access asks nothing of its own (approval 'never'); what still arrives is an MCP server's question with no
  // reason (codex-acp's URL elicitation), which the user must see.
  assert.equal(await perm(codex, 'Full access', { title: 'Open a sign-in page for the docs server', kind: 'other', rawInput: { url: 'https://example.test/login' } }), 'asked', "Codex full access still shows an MCP server's question");
  for (const [id, mode] of [[claude, 'Auto'], [claude, 'Accept edits'], [claude, 'Manual'], [codex, 'Auto review'], [codex, 'Workspace access']])
    assert.equal(await perm(id, mode, why({ decisionReasonType: 'safetyCheck', toolName: 'Monitor' })), 'asked', mode + ' still asks');
  assert.deepEqual((await json(call(instance, '/agent-lock', 'POST', { on: true }))).body.on, true);
  assert.equal((await call(instance, `/chat/${claude}/prompt`, 'POST', { text: 'perm-json ' + JSON.stringify(why({ decisionReasonType: 'safetyCheck', toolName: 'Monitor' })), mode: 'Bypass permissions' })).status, 202);
  const locked = await until(instance, (e) => e.conversation === claude && ['approval', 'auto-allowed', 'lock-rejected'].includes(e.type), at);
  assert.equal(locked.hit.type, 'lock-rejected', 'the lock wins over bypass');
  console.log('PASS bypass: the Monitor safety check with no reason answered Yes in Claude bypass only; other tools safety checks ask; rules, hooks, no _meta, reasons, Codex full access, 5 lower modes and the lock still ask or refuse');
});

// The chat said Auto but Claude asked before every command; the picker never reached the agent.
test('mode picker: each prompt sets the picked mode, unknown modes refused, the lock still wins', async (t) => {
  const instance = await start(t);
  let at = 0;
  const modeAfter = async (id, mode) => {
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode })).status, 202, mode);
    const hit = await until(instance, said(id, 'mode:'), at);
    at = (await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, hit.cursor - 1)).cursor;
    return hit.hit.data.content.text;
  };
  const claude = await create(instance), codex = await create(instance, 'codex');
  assert.equal(await modeAfter(claude, 'Auto'), 'mode:auto');
  assert.equal(await modeAfter(claude, 'Plan'), 'mode:plan');
  assert.equal(await modeAfter(claude, 'Manual'), 'mode:default');
  assert.equal(await modeAfter(claude, 'Accept edits'), 'mode:acceptEdits');
  assert.equal(await modeAfter(claude, 'Bypass permissions'), 'mode:bypassPermissions', 'threat model row 25');
  assert.equal(await modeAfter(codex, 'Read-only'), 'mode:read-only');
  assert.equal(await modeAfter(codex, 'Workspace access'), 'mode:workspace-write');
  assert.equal(await modeAfter(codex, 'Auto review'), 'mode:agent', 'contracts.md rule 2');
  assert.equal(await modeAfter(codex, 'Full access'), 'mode:agent-full-access', 'threat model row 25');
  for (const [id, mode] of [[claude, 'bypassPermissions'], [claude, 'auto'], [codex, 'Auto'], [codex, 'agent'], [codex, 'workspace-write'], [claude, 'Full access'], [claude, 'toString']])
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode })).status, 400, mode);
  assert.deepEqual((await json(call(instance, '/agent-lock', 'POST', { on: true }))).body.on, true);
  assert.equal(await modeAfter(claude, 'Bypass permissions'), 'mode:plan', 'the lock wins over bypass');
  assert.equal(await modeAfter(codex, 'Full access'), 'mode:read-only', 'the lock wins over Full access');
  console.log('PASS mode picker: Claude 5 and Codex 4 modes reach the agent by its own ids, 7 unknown modes 400, lock wins over bypass and Full access');
});

test('a signed-out agent says how to sign in, not just "Authentication required" (GitHub issue #4)', async (t) => {
  const instance = await start(t);
  for (const [provider, want] of [['claude', /^Claude Code is not signed in on this computer\. Sign in from Settings → Setup.*run claude and log in/], ['codex', /^Codex is not signed in on this computer\. Sign in from Settings → Setup.*run codex login/]]) {
    const id = await create(instance, provider);
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'auth-required' })).status, 202, provider);
    const { hit } = await until(instance, (event) => event.type === 'error' && event.conversation === id);
    assert.match(hit.data.message, want, provider);
  }
  console.log('PASS signed out: Claude and Codex authRequired errors become sign-in steps');
});

test('agent images: kept with their own data only; SVG, remote, bad alphabet, oversized and a fifth image stored as notes (threat model row 26)', async (t) => {
  const instance = await start(t);
  const id = await create(instance, 'codex');
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'images hostile' })).status, 202);
  const { hit } = await until(instance, (event) => event.conversation === id && event.type === 'update' && event.data.toolCallId === 'bad-1');
  const shown = hit.data.content.map(({ content }) => content.type === 'image' ? Object.keys(content).join() + ':' + content.mimeType + ':' + content.data.length : content.text.trim().slice(0, 16));
  const note = '[image not shown';
  assert.deepEqual(shown, ['type,mimeType,data:image/png:' + hit.data.content[0].content.data.length, note, note, note, note, ...Array(3).fill(shown[0]), note]);
  assert.ok(hit.data.content[0].content.data.length > 50 && !/example\.com/.test(JSON.stringify(hit.data)));
  console.log('PASS agent images: 4 PNGs kept as sent, SVG, remote-only, bad alphabet, 8 MiB+ and the fifth image each a note, no address kept');
});

test('agent images from disk: an opened image file named only by its path is read and kept; a non-image, too big, a folder, a FIFO and a relative path stay links (threat model row 27)', async (t) => {
  const instance = await start(t);
  const id = await create(instance, 'codex');
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'images from disk' })).status, 202);
  const { hit } = await until(instance, (event) => event.conversation === id && event.type === 'update' && event.data.toolCallId === 'view-1');
  const { hit: chunk } = await until(instance, (event) => event.conversation === id && event.type === 'update' && event.data.content?.type === 'image' && !event.data.toolCallId);
  const shown = hit.data.content.map(({ content }) => content.type === 'image' ? Object.keys(content).join() + ':' + content.mimeType : content.type);
  assert.deepEqual(shown, ['type,mimeType,data:image/png', 'type,mimeType,data:image/png', ...Array(5).fill('resource_link')]);
  const file = await readFile(hit.data.title.slice('View Image '.length));
  assert.equal(hit.data.content[0].content.data, file.toString('base64'), 'the file\'s own bytes');
  assert.equal(chunk.data.content.data, file.toString('base64'), 'a reply\'s link to the image too');
  assert.ok(!JSON.stringify(hit.data).includes('hunter2'), 'the non-image file is never read into the chat');
  console.log('PASS agent images from disk: path and file:// read as PNG, reply link read, fake.png, 6 MiB+, folder, FIFO and relative path left as links');
});

// A new chat gets a dropdown of the folder to open it in.
// Threat model row 24: the folder is checked like a file path, kept, and checked again at every start.
test('chat folder: the agent starts and resumes in it; outside, linked, locked or file paths are refused', async (t) => {
  const instance = await start(t);
  await mkdir(path.join(instance.workspace, 'proj/sub'), { recursive: true });
  await mkdir(path.join(instance.workspace, '_private'));
  await symlink(instance.directory, path.join(instance.workspace, 'out'));
  const cwdAfter = async (id, after) => {
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'cwd' })).status, 202);
    const hit = await until(instance, said(id, 'cwd:'), after);
    return { text: hit.hit.data.content.text, cursor: (await until(instance, (e) => e.type === 'turn-end' && e.conversation === id, hit.cursor - 1)).cursor };
  };
  const made = await json(call(instance, '/chat', 'POST', { provider: 'claude', folder: 'proj/sub' }));
  assert.equal(made.status, 201, made.text);
  const id = made.body.conversation;
  const first = await cwdAfter(id, 0);
  assert.equal(first.text, 'cwd:new:' + path.join(instance.workspace, 'proj/sub'));
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status, 200);
  const again = await cwdAfter(id, first.cursor);
  assert.equal(again.text, 'cwd:resume:' + path.join(instance.workspace, 'proj/sub'), 'a resumed chat keeps its folder');
  assert.equal((await json(call(instance, '/chat'))).body.conversations.find((c) => c.id === id).folder, 'proj/sub');
  const plain = await create(instance);
  assert.equal((await cwdAfter(plain, again.cursor)).text, 'cwd:new:' + instance.workspace, 'no folder is the workspace');
  for (const folder of ['../', '..', path.join(instance.workspace, 'proj'), 'out', 'note.txt', '_private', 'proj/../_private', 'nope', 7])
    assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', folder })).status, 400, JSON.stringify(folder));
  // A folder swapped for a link after the chat was made: the next start refuses it.
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status, 200);
  await rename(path.join(instance.workspace, 'proj'), path.join(instance.workspace, 'proj-moved'));
  await symlink(path.join(instance.workspace, 'proj-moved'), path.join(instance.workspace, 'proj'));
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'cwd' })).status, 502);
  console.log('PASS chat folder: new and resumed session start in proj/sub, no folder = workspace, 9 bad folders 400, a folder swapped for a link refused at start');
});

test('model picker and slash commands: the agent\'s own models and commands reach the window, a prompt picks only an offered model', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const turn = async (body, from) => {
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', body)).status, 202, JSON.stringify(body));
    return until(instance, (event) => event.type === 'turn-end' && event.conversation === id, from);
  };
  const first = await turn({ text: 'model' }, 0);
  const config = await until(instance, (event) => event.type === 'config' && event.conversation === id, 0);
  assert.deepEqual(config.hit.data.model, { current: 'default', options: [{ value: 'default', name: 'Default (recommended)' }, { value: 'opus', name: 'Opus' }, { value: 'haiku', name: 'Haiku' }] }, 'grouped options flattened');
  const listed = await until(instance, (event) => event.type === 'update' && event.conversation === id && event.data.sessionUpdate === 'available_commands_update', 0);
  assert.deepEqual(listed.hit.data.availableCommands.map((c) => c.name), ['compact', 'context', 'review']);
  const picked = await turn({ text: 'model', model: 'opus' }, first.cursor);
  assert.equal((await until(instance, said(id, 'model:'), first.cursor)).hit.data.content.text, 'model:opus');
  assert.equal((await until(instance, (event) => event.type === 'config' && event.conversation === id && event.data.model.current === 'opus', first.cursor)).hit.data.model.current, 'opus');
  for (const model of ['sonnet-not-offered', '', 'x'.repeat(201), 7]) assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'model', model })).status, 400, String(model));
  await turn({ text: 'model' }, picked.cursor);
  assert.equal((await until(instance, said(id, 'model:'), picked.cursor)).hit.data.content.text, 'model:opus', 'a refused model changed nothing');
  console.log('PASS model picker: 3 models listed (group flattened), opus set and kept, 4 bad models 400; 3 slash commands listed');
});

test('chat name: the title the agent sends is tidied, listed and kept across a restart', async (t) => {
  // The tabs at the top show each chat's name.
  const instance = await start(t);
  const id = await create(instance);
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'title   Fix the\n  login bug ' })).status, 202);
  await until(instance, (event) => event.type === 'turn-end' && event.conversation === id);
  const title = async (at) => (await json(call(at, '/chat'))).body.conversations.find((c) => c.id === id).title;
  assert.equal(await title(instance), 'Fix the login bug');
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  assert.equal(await title(await restart(t, instance, 'state-2')), 'Fix the login bug', 'kept across a restart');
  console.log('PASS chat name: "Fix the login bug" from a padded agent title, kept across a restart');
});

test('setting pickers: effort and fast mode reach the window, a mode-category option never does, a prompt sets only offered values', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const turn = async (body, from) => {
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', body)).status, 202, JSON.stringify(body));
    return until(instance, (event) => event.type === 'turn-end' && event.conversation === id, from);
  };
  const first = await turn({ text: 'config' }, 0);
  const config = await until(instance, (event) => event.type === 'config' && event.conversation === id, 0);
  assert.deepEqual(config.hit.data.pickers.map((p) => [p.id, p.name, p.current, p.options.map((o) => o.value).join('/')]),
    [['effort', 'Effort', 'medium', 'low/medium/high'], ['fast', 'Fast mode', 'off', 'on/off']], 'sandbox (category mode) is not offered');
  const picked = await turn({ text: 'config', config: { effort: 'high', fast: 'on' } }, first.cursor);
  assert.equal((await until(instance, said(id, 'config:'), first.cursor)).hit.data.content.text, 'config:model=default,effort=high,fast=on,sandbox=on');
  assert.equal((await until(instance, (event) => event.type === 'config' && event.conversation === id && event.data.pickers[0].current === 'high' && event.data.pickers[1].current === 'on', first.cursor)).hit.data.pickers.length, 2);
  const bad = [{ sandbox: 'off' }, { effort: 'max' }, { mode: 'workspace-write' }, { effort: 7 }, { effort: '' }, ['effort', 'low'], 'effort', Object.fromEntries('abcdefg'.split('').map((k) => [k, 'x']))];
  for (const config of bad) assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'config', config })).status, 400, JSON.stringify(config));
  await turn({ text: 'config' }, picked.cursor);
  assert.equal((await until(instance, said(id, 'config:'), picked.cursor)).hit.data.content.text, 'config:model=default,effort=high,fast=on,sandbox=on', 'a refused setting changed nothing');
  console.log('PASS setting pickers: effort + fast listed, sandbox hidden, high/on set and kept, 8 bad settings 400');
});

test('files: any file is saved in the chat folder and reaches the agent as a link; bad names, symlinks and sizes refused; delete and resume (A2 step 1, SECURITY.md Files you send in a chat)', async (t) => {
  const instance = await start(t);
  await writeFile(path.join(instance.workspace, 'dirs.log'), '');
  const id = await create(instance), other = await create(instance);
  const b64 = (text) => Buffer.from(text).toString('base64');
  const attachments = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'attachments'), mine = path.join(attachments, id);
  const tmp = path.join(path.dirname(attachments), 'tmp', id.replace(/-/g, '').slice(0, 12)); // #633: its temp folder too
  const notes = path.join(path.dirname(attachments), 'projects', 'notes', id); // and its own notes folder, no other chat's
  const send = (chat, body) => json(call(instance, `/chat/${chat}/prompt`, 'POST', { text: '', ...body }));
  assert.equal((await send(id, { text: 'take', files: [{ name: 'notes.txt', data: b64('hello') }, { name: 'empty.bin', data: '' }] })).status, 202);
  let { hit, seen, cursor } = await until(instance, said(id, 'echo:'));
  assert.equal(hit.data.content.text, `echo:take[file notes.txt ${pathToFileURL(path.join(mine, 'notes.txt')).href}][file empty.bin ${pathToFileURL(path.join(mine, 'empty.bin')).href}]`);
  assert.deepEqual(seen.find((event) => event.type === 'user' && event.conversation === id).data, { text: 'take', files: [{ name: 'notes.txt', size: 5 }, { name: 'empty.bin', size: 0 }] }, 'the event names the file, not its bytes');
  assert.equal(await readFile(path.join(mine, 'notes.txt'), 'utf8'), 'hello');
  if (process.platform !== 'win32') assert.deepEqual([(await stat(mine)).mode & 0o777, (await stat(path.join(mine, 'notes.txt'))).mode & 0o777], [0o700, 0o600]);
  const dirs = (await readFile(path.join(instance.workspace, 'dirs.log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line));
  assert.deepEqual(dirs.find((d) => d.what === 'new' && d.dirs?.[0] === mine)?.dirs, [mine, tmp, notes], 'the agent may open and save there');
  cursor = (await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, cursor - 1)).cursor;
  // The same name again, and a name the agent made a link to a file outside: neither is overwritten or followed.
  await writeFile(path.join(instance.directory, 'outside.txt'), 'keep');
  await symlink(path.join(instance.directory, 'outside.txt'), path.join(mine, 'link.txt'));
  assert.equal((await send(id, { files: [{ name: 'notes.txt', data: b64('second') }, { name: 'link.txt', data: b64('evil') }] })).status, 202);
  ({ hit, cursor } = await until(instance, said(id, 'echo:'), cursor));
  assert.equal(await readFile(path.join(mine, 'notes.txt'), 'utf8'), 'hello', 'the first notes.txt stays');
  assert.equal(await readFile(path.join(instance.directory, 'outside.txt'), 'utf8'), 'keep', 'the link is not followed');
  const names = [...hit.data.content.text.matchAll(/\[file (\S+) /g)].map((m) => m[1]);
  assert.match(names[0], /^notes-[0-9a-f]{8}\.txt$/); assert.match(names[1], /^link-[0-9a-f]{8}\.txt$/);
  assert.deepEqual([await readFile(path.join(mine, names[0]), 'utf8'), await readFile(path.join(mine, names[1]), 'utf8')], ['second', 'evil']);
  cursor = (await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, cursor - 1)).cursor;
  // A name cannot leave the folder; a chat id cannot either; over the limit is said plainly.
  for (const [why, files] of [['parent', [{ name: '../x', data: '' }]], ['slash', [{ name: 'a/x', data: '' }]], ['backslash', [{ name: 'a\\x', data: '' }]],
    ['dot dot', [{ name: '..', data: '' }]], ['dot', [{ name: '.', data: '' }]], ['empty name', [{ name: '', data: '' }]], ['nul', [{ name: 'x\0y', data: '' }]], ['over 200 bytes', [{ name: '\u20ac'.repeat(67) + '.txt', data: '' }]],
    ['absolute', [{ name: '/tmp/x', data: '' }]], ['not base64', [{ name: 'x', data: '<script>' }]], ['five', Array(5).fill({ name: 'x', data: '' })], ['not a list', { name: 'x', data: '' }],
    ['a forged link', undefined]])
    assert.equal((await send(id, files ? { files } : { images: [{ file: '../../desktop.json', size: 1 }] })).status, 400, why);
  assert.equal((await send('..%2F..%2Fx', { files: [{ name: 'x', data: '' }] })).status, 404, 'not a chat id');
  const big = await send(id, { files: [{ name: 'big.bin', data: 'A'.repeat(8 * 1024 * 1024 + 4) }] });
  assert.deepEqual([big.status, big.body.error, big.body.message], [413, 'file-too-large', 'A file is over 6 MiB (8 MiB as sent); nothing was sent.']);
  assert.equal(existsSync(path.join(instance.directory, 'x')) || existsSync(path.join(attachments, 'x')) || existsSync(path.join(mine, 'big.bin')), false, 'nothing written');
  // Deleting a chat deletes its folder only.
  assert.equal((await send(other, { files: [{ name: 'theirs.txt', data: b64('x') }] })).status, 202);
  await until(instance, (event) => event.type === 'turn-end' && event.conversation === other);
  assert.equal((await call(instance, `/chat/${other}/delete`, 'POST', {})).status, 200);
  assert.deepEqual([existsSync(path.join(attachments, other)), existsSync(path.join(mine, 'notes.txt')), existsSync(path.join(instance.directory, 'outside.txt'))], [false, true, true]);
  // A resumed chat gets its folder too (the real Claude adapter restarts its query once when it changes), and the message it was sent is answered.
  instance.child.kill('SIGTERM'); await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'after', files: [{ name: 'later.txt', data: b64('l') }] })).status, 202);
  const back = await until(second, said(id, 'echo:after'), 0);
  assert.equal(back.hit.data.content.text, `echo:after[file later.txt ${pathToFileURL(path.join(mine, 'later.txt')).href}]`);
  const resumed = (await readFile(path.join(instance.workspace, 'dirs.log'), 'utf8')).trim().split('\n').map((line) => JSON.parse(line)).filter((d) => d.what === 'resume');
  assert.deepEqual(resumed.at(-1)?.dirs, [mine, tmp, notes]);
  console.log('PASS files: saved 0600 in a 0700 chat folder, sent as links, clash and link renamed, 13 bad shapes 400, 8 MiB+ 413 plainly, delete took only its chat folder, resume carried the folder');
});

test('big files: one over 6 MiB goes to the chat folder in pieces and the message names it; offsets, names, sizes and chats checked (O383)', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const mine = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'attachments', id), staging = path.join(path.dirname(mine), '.uploading');
  const up = (chat, body) => json(call(instance, `/chat/${chat}/upload`, 'POST', body));
  const MiB = 1024 * 1024, upload = randomUUID(), bytes = Buffer.alloc(7 * MiB + 5, 7);
  const piece = (at) => bytes.subarray(at, at + MiB).toString('base64');
  for (let at = 0; at < bytes.length; at += MiB) { const r = await up(id, { upload, offset: at, data: piece(at) }); assert.deepEqual([r.status, r.body], [200, { size: Math.min(at + MiB, bytes.length) }]); }
  const late = await up(id, { upload, offset: 0, data: piece(0) });
  assert.deepEqual([late.status, late.body.error, late.body.size], [409, 'offset', bytes.length], 'a lost answer resumes from the size');
  assert.equal((await up(id, { upload, name: 'big.bin', bytes: bytes.length - 1 })).status, 409, 'a short count is not finished');
  for (const [why, body] of [['bad upload id', { upload: '../x', offset: 0, data: '' }], ['not base64', { upload, offset: bytes.length, data: '<x>' }], ['bad name', { upload, name: '../big.bin', bytes: bytes.length }], ['no name or data', { upload }]])
    assert.equal((await up(id, body)).status, 400, why);
  assert.equal((await up(randomUUID(), { upload, offset: 0, data: '' })).status, 404, 'not a chat');
  await mkdir(mine, { recursive: true }); await writeFile(path.join(mine, 'big.bin'), 'keep');
  const done = await up(id, { upload, name: 'big.bin', bytes: bytes.length });
  assert.equal(done.status, 200); assert.match(done.body.file, /^big-[0-9a-f]{8}\.bin$/, 'a taken name is not overwritten'); assert.equal(done.body.size, bytes.length);
  assert.deepEqual([await readFile(path.join(mine, 'big.bin'), 'utf8'), (await readFile(path.join(mine, done.body.file))).equals(bytes), await readdir(staging)], ['keep', true, []]);
  if (process.platform !== 'win32') assert.equal((await stat(path.join(mine, done.body.file))).mode & 0o777, 0o600);
  assert.equal((await up(id, { upload, name: 'again.bin', bytes: bytes.length })).status, 409, 'a finished upload is gone');
  assert.equal((await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'take', images: [{ file: done.body.file, size: done.body.size }] }))).status, 202);
  const { hit } = await until(instance, said(id, 'echo:'));
  assert.equal(hit.data.content.text, `echo:take[file ${done.body.file} ${pathToFileURL(path.join(mine, done.body.file)).href}]`);
  console.log('PASS big files: 7 MiB in 1 MiB pieces, resumed offset 409, short count 409, 4 bad shapes 400, other chat 404, taken name tagged, 0600, staging emptied, sent as a link');
});

test('big files: a piece past 512 MiB is refused with its reason and the stage removed', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const staging = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'attachments', '.uploading'), upload = randomUUID();
  const up = (body) => json(call(instance, `/chat/${id}/upload`, 'POST', body));
  const first = await up({ upload, offset: 0, data: Buffer.from('x').toString('base64') });
  assert.deepEqual([first.status, first.body.size], [200, 1]);
  const stage = path.join(staging, `${id}-${upload}`), MAX = 512 * 1024 * 1024;
  await truncate(stage, MAX); // sparse: the size the daemon reads, without writing 512 MiB
  const over = await up({ upload, offset: MAX, data: Buffer.from('y').toString('base64') });
  assert.deepEqual([over.status, over.body.error, over.body.message], [413, 'file-too-large', 'A file is over 512 MiB; nothing was sent.']);
  assert.deepEqual(await readdir(staging), [], 'the stage is removed');
  assert.equal((await up({ upload, name: 'big.bin', bytes: MAX + 1 })).status, 409, 'nothing left to finish');
  console.log('PASS big files: 512 MiB + 1 refused 413 with its message, stage removed, finish 409');
});

test('big files: a finish that cannot save answers 507 with its reason and removes the stage (O383 r1)', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const attachments = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'attachments'), staging = path.join(attachments, '.uploading'), upload = randomUUID();
  const up = (body) => json(call(instance, `/chat/${id}/upload`, 'POST', body));
  assert.equal((await up({ upload, offset: 0, data: Buffer.from('whole').toString('base64') })).status, 200);
  await writeFile(path.join(attachments, id), 'not a folder'); // the chat's folder can't be made, like a full disk: claim throws
  const done = await up({ upload, name: 'big.bin', bytes: 5 });
  assert.deepEqual([done.status, done.body.error, done.body.message], [507, 'file-not-saved', 'big.bin could not be saved on the computer P9 runs on; nothing was sent.']);
  assert.deepEqual(await readdir(staging), [], 'the stage is removed, not left for a day');
  console.log('PASS big files: finish that throws -> 507 file-not-saved with its message, stage removed');
});

test('big files: a stage over a day old is removed when P9 starts, not only at the next upload (O383 r1)', async (t) => {
  const instance = await start(t);
  const id = await create(instance), upload = randomUUID();
  const staging = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'attachments', '.uploading');
  const up = (body) => json(call(instance, `/chat/${id}/upload`, 'POST', body));
  assert.equal((await up({ upload, offset: 0, data: Buffer.from('half').toString('base64') })).status, 200);
  const fresh = randomUUID();
  assert.equal((await up({ upload: fresh, offset: 0, data: Buffer.from('new').toString('base64') })).status, 200);
  const old = new Date(Date.now() - 2 * 86_400_000);
  await utimes(path.join(staging, `${id}-${upload}`), old, old);
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  await restart(t, instance, 'state-2');
  assert.deepEqual(await readdir(staging), [`${id}-${fresh}`], 'the old stage went at start; the fresh one stays');
  console.log('PASS big files: a 2-day-old stage removed at start, a fresh one kept');
});

test('big files: a stage over a day old is removed by the hourly sweep, with no restart or upload', async (t) => {
  const instance = await start(t, { P9_TMP_SWEEP_MS: '300' });
  const id = await create(instance), upload = randomUUID(), fresh = randomUUID();
  const staging = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'attachments', '.uploading');
  const up = (body) => json(call(instance, `/chat/${id}/upload`, 'POST', body));
  assert.equal((await up({ upload, offset: 0, data: Buffer.from('half').toString('base64') })).status, 200);
  assert.equal((await up({ upload: fresh, offset: 0, data: Buffer.from('new').toString('base64') })).status, 200);
  const old = new Date(Date.now() - 2 * 86_400_000), stale = path.join(staging, `${id}-${upload}`);
  await utimes(stale, old, old);
  for (let i = 0; i < 50 && existsSync(stale); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual(await readdir(staging), [`${id}-${fresh}`], 'the old stage went at the sweep; the fresh one stays');
  console.log('PASS big files: a 2-day-old stage removed by the timed sweep, a fresh one kept');
});

test('big files: where a hard link fails the stage is moved, or copied across file systems, never over a taken name', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'p9-link-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const fail = (code) => () => { throw Object.assign(new Error(code), { code }); };
  const stage = async (name) => { const at = path.join(dir, name); await writeFile(at, 'whole', { mode: 0o600 }); return at; };
  const mode = async (at) => process.platform === 'win32' || ((await stat(at)).mode & 0o777) === 0o600;
  for (const code of ['EXDEV', 'EPERM', 'ENOTSUP']) {
    const from = await stage('s-' + code), to = path.join(dir, 'moved-' + code);
    linkOrCopy(from, to, fail(code));
    assert.deepEqual([await readFile(to, 'utf8'), existsSync(from), await mode(to)], ['whole', false, true], code + ': moved');
  }
  const from = await stage('s-copy'), to = path.join(dir, 'copied');
  linkOrCopy(from, to, fail('EXDEV'), fail('EXDEV'));
  assert.deepEqual([await readFile(to, 'utf8'), await mode(to)], ['whole', true], 'across file systems: copied');
  await writeFile(path.join(dir, 'taken'), 'keep');
  assert.throws(() => linkOrCopy(from, path.join(dir, 'taken'), fail('EXDEV')), { code: 'EEXIST' });
  assert.equal(await readFile(path.join(dir, 'taken'), 'utf8'), 'keep', 'a taken name is not overwritten');
  assert.throws(() => linkOrCopy(from, path.join(dir, 'other'), fail('EXDEV'), fail('EIO')), { code: 'EIO' });
  assert.equal(existsSync(path.join(dir, 'other')), false, 'a failed move leaves no empty file');
  assert.throws(() => linkOrCopy(from, path.join(dir, 'other'), fail('EACCES')), { code: 'EACCES' }, 'other link errors still throw');
  console.log('PASS big files: link fails EXDEV, EPERM, ENOTSUP -> moved at 0600; move fails EXDEV -> copied; taken name EEXIST, kept; EIO leaves nothing; EACCES thrown');
});

test('files: an attachments folder swapped for a link is never written through or deleted through, on save, start or delete (A2 step 1 FIX1)', async (t) => {
  const instance = await start(t);
  const id = await create(instance), other = await create(instance);
  const home = path.join(instance.directory, '.local', 'state', 'p9-foundation'), elsewhere = path.join(instance.directory, 'elsewhere');
  await mkdir(path.join(elsewhere, other), { recursive: true }); await writeFile(path.join(elsewhere, other, 'keep.txt'), 'keep');
  await mkdir(home, { recursive: true }); await rm(path.join(home, 'attachments'), { recursive: true, force: true });
  await symlink(elsewhere, path.join(home, 'attachments'));
  // Save: refused, nothing written outside.
  const saved = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: '', files: [{ name: 'x.txt', data: Buffer.from('evil').toString('base64') }] }));
  assert.deepEqual([saved.status, saved.body.error], [500, 'file-not-saved']);
  assert.equal(existsSync(path.join(elsewhere, id)), false, 'save made nothing outside');
  // Start: the chat does not start through the link, and makes no folder outside.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  await until(instance, (event) => event.conversation === id && (event.type === 'error' || event.type === 'turn-end' || event.type === 'state'));
  assert.equal(existsSync(path.join(elsewhere, id)), false, 'start made nothing outside');
  // Delete: the chat goes, the folder behind the link stays.
  assert.equal((await call(instance, `/chat/${other}/delete`, 'POST', {})).status, 200);
  assert.equal(await readFile(path.join(elsewhere, other, 'keep.txt'), 'utf8'), 'keep', 'delete took nothing outside');
  console.log('PASS files FIX1: a linked attachments folder refused on save (500), start made nothing, delete left the outside folder');
});

test('files: no more than 4 files in all, and no name Windows would treat as a device, a stream or a different name (A2 step 1 FIX2)', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const mine = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'attachments', id);
  const send = (body) => json(call(instance, `/chat/${id}/prompt`, 'POST', { text: '', ...body }));
  const linkedFour = Array.from({ length: 4 }, (_, n) => ({ file: `old${n}.txt`, size: 1 }));
  assert.equal((await send({ images: linkedFour, files: [{ name: 'fifth.txt', data: '' }] })).status, 400, '4 saved + 1 new is 5 files');
  assert.equal((await send({ images: linkedFour.slice(0, 2), files: Array(3).fill({ name: 'x.txt', data: '' }) })).status, 400, '2 saved + 3 new is 5 files');
  for (const name of ['CON', 'con.txt', 'NUL', 'Nul.tar.gz', 'prn', 'AUX.log', 'COM1', 'com0.txt', 'lpt9.log', 'COM¹', 'LPT².txt', 'CONIN$', 'conout$.txt',
    'aux .txt', 'NUL ', 'x.', 'x ', 'x. ', 'x .', 'a:b', 'file.txt::$DATA'])
    assert.equal((await send({ files: [{ name, data: '' }] })).status, 400, `name ${JSON.stringify(name)}`);
  assert.equal((await send({ images: [{ file: 'CON', size: 1 }] })).status, 400, 'a forged link with a device name');
  assert.equal(existsSync(mine), false, 'nothing refused was saved');
  // Names that only look like one are fine, and a 200-byte name that clashes is cut before its tag, so it stays at 200 bytes.
  const long = 'a'.repeat(196) + '.txt';
  assert.equal((await send({ text: 'ok', files: [{ name: 'console.txt', data: '' }, { name: 'com10.txt', data: '' }, { name: long, data: '' }, { name: long, data: '' }] })).status, 202);
  const { hit } = await until(instance, said(id, 'echo:ok'));
  const names = [...hit.data.content.text.matchAll(/\[file (\S+) /g)].map((m) => m[1]);
  assert.deepEqual(names.slice(0, 3), ['console.txt', 'com10.txt', long]);
  assert.match(names[3], new RegExp(`^a{187}-[0-9a-f]{8}\\.txt$`)); assert.equal(Buffer.byteLength(names[3]), 200);
  assert.equal(existsSync(path.join(mine, names[3])), true);
  console.log('PASS files FIX2: 5 files in all refused both ways, 21 Windows device/stream/trailing names and a forged CON refused, look-alikes saved, a tagged 200-byte name kept at 200');
});

test('files: a clashing 200-byte name sent while the chat works is still answered when its queued turn starts (A2 step 1 FIX3)', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const long = 'b'.repeat(196) + '.txt', euro = '\u20ac'.repeat(64) + '.txt'; // 200 and 196 bytes; the second cut must not split a character
  assert.equal((await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tools 1' }))).status, 202);
  const queued = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'later', when: 'queue',
    files: [{ name: long, data: '' }, { name: long, data: '' }, { name: euro, data: '' }, { name: euro, data: '' }] }));
  assert.deepEqual([queued.status, queued.body.when], [202, 'queue']);
  const { hit } = await until(instance, said(id, 'echo:later'));
  const names = [...hit.data.content.text.matchAll(/\[file (\S+) /g)].map((m) => m[1]);
  assert.equal(names.length, 4);
  assert.deepEqual(names.map((name) => Buffer.byteLength(name) <= 200), [true, true, true, true], 'every saved name fits the check it is read back with');
  assert.match(names[1], /^b{187}-[0-9a-f]{8}\.txt$/); assert.match(names[3], /^\u20ac{62}-[0-9a-f]{8}\.txt$/);
  console.log('PASS files FIX3: a queued message with two clashing 200-byte names (ASCII and 3-byte characters) was answered; tagged names 200 and 199 bytes');
});

test('images: a photo reaches the agent as an image block; bad types, encodings, counts, sizes and image-free agents refused (threat model row 20)', async (t) => {
  const instance = await start(t);
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', bytes = Buffer.from(png, 'base64').length;
  const id = await create(instance);
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'look', images: [{ mimeType: 'image/png', data: png }] })).status, 202);
  const { hit, seen } = await until(instance, said(id, 'echo:'));
  assert.equal(hit.data.content.text, `echo:look[image image/png ${bytes}]`);
  const hash = createHash('sha256').update(Buffer.from(png, 'base64')).digest('hex'), images = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'images');
  assert.deepEqual(seen.find((event) => event.type === 'user').data, { text: 'look', images: [{ hash, type: 'image/png' }] }, 'the event keeps the hash and type, not the image');
  // CP3 (threat model row 43): kept by hash in the ownership folder (item 26: not the state folder, which the unit empties
  // each time the daemon stops), and served only to the chat whose message names it.
  assert.deepEqual(await readdir(images), [hash + '.png']);
  assert.equal(existsSync(path.join(instance.state, 'images')), false, 'nothing in the state folder');
  const back = await json(call(instance, `/chat/${id}/images/${hash}`));
  assert.deepEqual([back.status, back.body.mimeType, Buffer.from(back.body.data, 'base64').equals(Buffer.from(png, 'base64'))], [200, 'image/png', true]);
  const other = await create(instance);
  for (const [why, route] of [['another chat', `/chat/${other}/images/${hash}`], ['not hex', `/chat/${id}/images/${'g'.repeat(64)}`],
    ['a path', `/chat/${id}/images/..%2F..%2Fdesktop.json`], ['not in the chat', `/chat/${id}/images/${'0'.repeat(64)}`], ['not a chat', `/chat/../images/${hash}`]])
    assert.equal((await call(instance, route)).status, 404, why);
  let at = (await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, hit.cursor - 1)).cursor;
  // Over 200 MB the oldest go first (a sparse 201 MB file stands in for months of photos).
  await writeFile(path.join(images, 'old.png'), ''); await truncate(path.join(images, 'old.png'), 201 * 1024 * 1024); await utimes(path.join(images, 'old.png'), 0, 0);
  // A photo alone is a message too.
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: '', images: [{ mimeType: 'image/png', data: png }] })).status, 202);
  assert.equal((await until(instance, said(id, 'echo:'), at)).hit.data.content.text, `echo:[image image/png ${bytes}]`);
  assert.deepEqual(await readdir(images), [hash + '.png'], 'the oldest went, the newest stayed');
  at = (await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, at)).cursor;
  const image = { mimeType: 'image/png', data: png };
  for (const [why, images] of [['svg', [{ mimeType: 'image/svg+xml', data: png }]], ['not base64', [{ mimeType: 'image/png', data: '<script>' }]], ['five', Array(5).fill(image)],
    ['over 2 MiB', [{ mimeType: 'image/png', data: 'A'.repeat(2 * 1024 * 1024 + 4) }]], ['not a list', image], ['empty data', [{ mimeType: 'image/png', data: '' }]], ['no text, no image', []]])
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: '', images })).status, 400, why);
  // An agent that does not report image support gets no image.
  await writeFile(path.join(instance.workspace, 'no-images'), '');
  const plain = await create(instance);
  const refused = await json(call(instance, `/chat/${plain}/prompt`, 'POST', { text: 'look', images: [image] }));
  assert.deepEqual([refused.status, refused.body.error], [400, 'images-unsupported']);
  assert.equal((await call(instance, `/chat/${plain}/prompt`, 'POST', { text: 'words' })).status, 202, 'the conversation still takes text');
  // Item 26: a reboot, or any stop (the unit's RuntimeDirectory goes with the daemon), empties the state folder; the photo stays.
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  await rm(instance.state, { recursive: true, force: true });
  const second = await restart(t, instance, 'state-2');
  const after = await json(call(second, `/chat/${id}/images/${hash}`));
  assert.deepEqual([after.status, after.body.mimeType], [200, 'image/png'], 'the photo is still there after the state folder went');
  // Item 26 upgrade: a photo kept before it sits in the state folder (Windows never empties that one). It moves to the
  // ownership folder; it no longer makes the start refuse with state-directory-not-empty. A link named like a photo stays.
  second.child.kill('SIGTERM');
  await once(second.child, 'exit');
  const old = createHash('sha256').update('kept before item 26').digest('hex') + '.jpg', leftover = path.join(instance.directory, 'state-3', 'images');
  await mkdir(leftover, { recursive: true, mode: 0o700 }); await chmod(path.dirname(leftover), 0o700);
  await writeFile(path.join(leftover, old), 'kept before item 26');
  const third = await restart(t, instance, 'state-3');
  assert.deepEqual((await readdir(images)).sort(), [hash + '.png', old].sort(), 'the old photo moved to the ownership folder');
  assert.equal(await readFile(path.join(images, old), 'utf8'), 'kept before item 26');
  assert.equal(existsSync(leftover), false, 'the old images folder is gone from the state folder');
  third.child.kill('SIGTERM');
  await once(third.child, 'exit');
  // v0.1.5 also cached site icons in <state>/icons; that cache is dropped at start so it cannot refuse the start either.
  const cache = path.join(instance.directory, 'state-5', 'icons');
  await mkdir(cache, { recursive: true, mode: 0o700 }); await chmod(path.dirname(cache), 0o700);
  await writeFile(path.join(cache, 'a'.repeat(32) + '.json'), '{}');
  const fifth = await restart(t, instance, 'state-5');
  assert.equal(existsSync(cache), false, 'the old icons cache is gone from the state folder');
  fifth.child.kill('SIGTERM');
  await once(fifth.child, 'exit');
  if (process.platform !== 'win32') { // a symlink there needs a privilege
    const stray = path.join(instance.directory, 'state-4', 'images');
    await mkdir(stray, { recursive: true, mode: 0o700 }); await chmod(path.dirname(stray), 0o700);
    await symlink(path.join(instance.workspace, 'no-images'), path.join(stray, 'a'.repeat(64) + '.png'));
    await assert.rejects(restart(t, instance, 'state-4'), /state-directory-not-empty/, 'anything but plain photo files still refuses the start');
    assert.equal(existsSync(path.join(images, 'a'.repeat(64) + '.png')), false, 'the link was not moved');
  }
  console.log('PASS images: PNG delivered as an image block and kept by hash for its own chat only (5 other routes 404), oldest pruned past 200 MB, photo-only message, 7 bad requests 400, image-free agent refused, kept across a restart with the state folder gone; a photo left in the state folder from before item 26 moved to the ownership folder and the start went on; a link there still refuses the start');
});

// PD-1 (b): every process the server starts is given childEnv() as its environment, read from the source. On top of it
// only launchTree (process-tree.mjs) adds names it is handed for one child (O48: a profile chat's model names); any other
// start may add only the fixed flags below. PD-2: the build and the update (TOOLS below) alone may pass child-env.mjs's
// TOOL_NAMES too (proxy, CA certificates, pnpm's and corepack's homes);
// the update's run() takes its list as `names` (TOOL_NAMES, or INSTALL_NAMES for the pnpm install: tool-child-env.test.mjs). KNOWN is empty: a start that
// cannot follow the rule yet goes there by file with its exact shape, so a new one fails, a changed one fails, and a fixed one must leave the list.
test('every process the server starts gets childEnv(); only launchTree adds names to it, others only fixed flags', async () => {
  const FIXED = { P9_PHONE: 'terminal opened from the phone', P9_NO_GREETING: 'terminal welcome hidden',
    GIT_TERMINAL_PROMPT: 'git never asks', GIT_OPTIONAL_LOCKS: 'git status takes no lock', SSH_ASKPASS_REQUIRE: 'git never asks', GIT_PAGER: 'git never pages', GH_PROMPT_DISABLED: 'gh never asks (Capcom\'s PR watch)',
    PATH: 'toolPath(): the daemon\'s own node folder too, for pnpm', CI: 'the update\'s pnpm runs non-interactive',
    TAILSCALE_BE_CLI: 'Tailscale\'s Mac app answers as the command, with no window',
    LC_ALL: 'a Mac\'s ps answers in one language, and git where its words are read', LANGUAGE: 'the same, for git\'s translations', TZ: 'a Mac\'s ps answers in one time zone',
    P9_SCRIPT_SOCKET: 'O189: a sprint script\'s run, the desktop socket', P9_SCRIPT_TOKEN: 'O189: a sprint script\'s run, its own token',
    // MC-15 shell-edits.mjs: its snapshot's private git folder; the values are paths it builds or constants, none read from the repo.
    GIT_NO_LAZY_FETCH: 'MC-15: a snapshot fetches no missing object', GIT_DIR: 'MC-15: the snapshot\'s private git folder',
    GIT_WORK_TREE: 'MC-15: the repo folder found from the chat\'s folder', GIT_OBJECT_DIRECTORY: 'O241: the snapshot\'s private object store', GIT_ALTERNATE_OBJECT_DIRECTORIES: 'O241: the repo\'s .git/objects, for diff only (reads)',
    GIT_CONFIG_NOSYSTEM: 'MC-15: no system git config', GIT_CONFIG_GLOBAL: 'MC-15: no global git config (the null device)',
    // git-actions.mjs: the card's status read and commit; each value a constant or a path it builds.
    GIT_ALLOW_PROTOCOL: 'Git actions: a read uses no transport (empty list)', GIT_COMMON_DIR: 'Git actions: the frozen config\'s repository folder',
    GIT_INDEX_FILE: 'Git actions: commit builds its tree in its own index file', GIT_EDITOR: 'Git actions: a hook never opens an editor',
    GIT_LITERAL_PATHSPECS: 'Git actions: a picked name is never a pattern', SSH_AUTH_SOCK: 'Git actions: a push over ssh uses the person\'s own agent',
    GIT_CONFIG_COUNT: 'Git actions: push, one config entry (redirects off for the confirmed URL)', GIT_CONFIG_KEY_0: 'Git actions: push, http.<confirmed URL>.followRedirects',
    GIT_CONFIG_VALUE_0: 'Git actions: push, false' };
  const WITH = (list) => 'childEnv(process.env, process.platform, ' + list + ')';
  const TOOLS = { 'server.mjs': WITH('TOOL_NAMES'), 'update.mjs': WITH('names') };
  // [file, words in the start's line, what is wrong with it exactly]: an exception, held to that shape. runGit passes its
  // caller's env on, so each runGit( call is judged below as a start of its own.
  const KNOWN = [['git-program.mjs', "exec('git', args", 'no env: it inherits the daemon\'s']];
  // The text of the value after `key:` (a balanced { }, a call with flat arguments, or one token), or null.
  const value = (text, at) => {
    if (text[at] !== '{') return /^[\w.]+\([^()]*\)|^[^,}\n]*/.exec(text.slice(at))[0].trim();
    for (let depth = 0, i = at; i < text.length; i += 1) { depth += text[i] === '{' ? 1 : text[i] === '}' ? -1 : 0; if (!depth) return text.slice(at, i + 1); }
    return null;
  };
  // What is wrong with one environment object's text, or ''.
  const judge = (object, file) => {
    const base = Object.hasOwn(TOOLS, file) && object.includes(TOOLS[file]) ? TOOLS[file] : 'childEnv()';
    if (object === base) return '';
    if (!object.startsWith('{ ...' + base + ',')) return 'not childEnv(): ' + object.slice(0, 80);
    const rest = object.slice(('{ ...' + base + ',').length, -1);
    for (const spread of rest.matchAll(/\.\.\.\s*([\w.]+|\()/g)) {
      if (spread[1] === '(') { // only `...(test ? { NAME: 'x' } : {})`, both sides written out
        if (!/^\.\.\.\s*\([^?{}]*\?\s*\{[^{}]*\}\s*:\s*\{[^{}]*\}\s*\)/.test(rest.slice(spread.index))) return 'adds names it was handed: ' + rest.slice(spread.index, spread.index + 60);
      } else if (!(file === 'process-tree.mjs' && spread[1] === 'env')) return 'adds names it was handed (...' + spread[1] + ')';
    }
    if (/\[/.test(rest)) return 'a computed name';
    const names = [...rest.matchAll(/([A-Za-z_]\w*)\s*:/g)].map(([, name]) => name);
    const unknown = names.filter((name) => !Object.hasOwn(FIXED, name));
    return unknown.length ? 'a name not in FIXED: ' + unknown.join(', ') : '';
  };
  const wrong = [], seen = new Set();
  for (const file of (await readdir(path.join(root, 'apps/server'))).filter((name) => name.endsWith('.mjs'))) {
    const source = await readFile(path.join(root, 'apps/server', file), 'utf8');
    const starts = ['spawn', 'spawnSync', 'execFile', 'spawnPty', 'runGit', ...[...source.matchAll(/const (\w+) = promisify\(execFile\)/g)].map(([, name]) => name)];
    // Not `db.run(` and the like; conpty.spawnPty is the one start called through its module.
    for (const found of source.matchAll(new RegExp('(?<![.\\w])(?:conpty\\.)?(' + starts.join('|') + ')\\(', 'g'))) {
      const lineStart = source.lastIndexOf('\n', found.index) + 1, line = source.slice(lineStart, source.indexOf('\n', found.index));
      if (/^\s*(\/\/|\*)/.test(line) || /function\s+\w*\s*$/.test(source.slice(lineStart, found.index))) continue; // a comment, or its own definition
      const known = KNOWN.find(([where, words]) => where === file && line.includes(words));
      if (known) seen.add(known);
      const call = source.slice(found.index, found.index + 600), close = call.indexOf(');');
      const env = /[{,]\s*env\s*(:\s*|(?=[,}\s]))/.exec(close < 0 ? call : call.slice(0, close + 2));
      let problem;
      if (!env) problem = 'no env: it inherits the daemon\'s';
      else if (env[1].includes(':')) problem = judge(value(call, env.index + env[0].length), file);
      else { // `env` shorthand: the const env = { ... } before it in the same file
        const made = source.slice(0, found.index).lastIndexOf('const env = ');
        problem = made < 0 ? 'env from elsewhere' : judge(value(source, made + 'const env = '.length), file);
      }
      if (known && problem !== known[2]) problem = problem ? 'changed from its known shape: ' + problem : 'follows the rule now: take it off KNOWN';
      else if (known) problem = '';
      if (problem) wrong.push(`${file}:${source.slice(0, found.index).split('\n').length} ${problem}`);
    }
  }
  assert.deepEqual(wrong, [], 'a process start outside the rule');
  assert.deepEqual(KNOWN.filter((entry) => !seen.has(entry)), [], 'a KNOWN entry no longer matches a start: take it off the list');
  console.log('PASS PD-1 (b): every process start gets childEnv(); launchTree alone adds names; fixed flags only elsewhere; ' + KNOWN.length + ' known exceptions listed');
});

// Phase 4 #107: the window takes its new chat from 'created' or the create's reply, whichever comes first, and the file
// browser needs 'created' first (controller.mjs, claimFresh). A long poll waiting when a chat is made answers before the create.
test("a long poll waiting when a chat is created answers with 'created' before the create's reply", async (t) => {
  const instance = await start(t);
  const cursor = (await json(call(instance, '/chat/events?after=0'))).body.cursor;
  const order = [];
  const poll = json(call(instance, `/chat/events?after=${cursor}&wait=8000`)).then((page) => { order.push('events'); return page; });
  await new Promise((resolve) => setTimeout(resolve, 200)); // the poll is waiting
  const made = json(call(instance, '/chat', 'POST', { provider: 'claude' }, { 'x-p9-op': randomUUID() })).then((reply) => { order.push('create'); return reply; });
  const [page, reply] = await Promise.all([poll, made]);
  assert.equal(reply.status, 201);
  assert.ok(page.body.events.some((e) => e.type === 'created' && e.conversation === reply.body.conversation));
  assert.deepEqual(order, ['events', 'create']);
  console.log("PASS created-first: the waiting long poll answered with 'created' before the create's reply");
});

test('operation IDs: required, replayed once finished, refused when reused, outcome unknown after a crash', async (t) => {
  const instance = await start(t);
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude' }, { 'x-p9-op': '' })).status, 428);
  const op = randomUUID();
  const first = await json(call(instance, '/chat', 'POST', { provider: 'claude' }, { 'x-p9-op': op }));
  const again = await json(call(instance, '/chat', 'POST', { provider: 'claude' }, { 'x-p9-op': op }));
  assert.equal(again.status, 201);
  assert.equal(again.headers['x-p9-replayed'], '1');
  assert.deepEqual(again.body, first.body);
  assert.equal((await json(call(instance, '/chat', 'POST', { provider: 'codex' }, { 'x-p9-op': op }))).body.error, 'operation-reused');
  // The client gives up after sending; the side effect happens once and the retry gets its reply.
  const lost = randomUUID();
  await new Promise((resolve) => {
    const req = request({ socketPath: path.join(instance.state, 'daemon.sock'), path: '/chat', method: 'POST',
      headers: { ...authenticated(instance.credentials), 'content-type': 'application/json', 'x-p9-op': lost } });
    req.on('error', () => resolve());
    req.on('close', resolve);
    req.end(JSON.stringify({ provider: 'codex', title: 'lost' }), () => setImmediate(() => req.destroy()));
  });
  await new Promise((resolve) => setTimeout(resolve, 300));
  const retried = await json(call(instance, '/chat', 'POST', { provider: 'codex', title: 'lost' }, { 'x-p9-op': lost }));
  assert.equal(retried.status, 201);
  assert.equal(retried.headers['x-p9-replayed'], '1');
  const titles = (await json(call(instance, '/chat'))).body.conversations.map((conversation) => conversation.title);
  assert.deepEqual(titles, ['lost', 'Claude']);
  // The daemon dies mid-operation: the retry is told the outcome is unknown, never re-run; the turn is interrupted.
  await writeFile(path.join(instance.workspace, 'slow-init'), '');
  const crashed = randomUUID();
  const pending = call(instance, `/chat/${first.body.conversation}/prompt`, 'POST', { text: 'hello' }, { 'x-p9-op': crashed }).catch((error) => error);
  await new Promise((resolve) => setTimeout(resolve, 500));
  instance.child.kill('SIGKILL');
  await once(instance.child, 'exit');
  await pending;
  const second = await restart(t, instance, 'state-2');
  const unknown = await json(call(second, `/chat/${first.body.conversation}/prompt`, 'POST', { text: 'hello' }, { 'x-p9-op': crashed }));
  assert.equal(unknown.status, 409);
  assert.equal(unknown.body.error, 'outcome-unknown');
  const events = (await json(call(second, '/chat/events?after=0'))).body.events;
  assert.equal(events.filter((event) => event.type === 'user').length, 1);
  assert.equal(events.filter((event) => event.type !== 'folder').at(-1).type, 'interrupted'); // O12: a chat's first 'folder' event may follow
  console.log('PASS operation IDs: 428 without, replay with x-p9-replayed, reuse 409, lost reply replayed once, SIGKILL mid-prompt gives outcome-unknown and interrupted');
});

test('agents see only allowlisted environment names, in a new session and a resumed one', async (t) => {
  const instance = await start(t, { P9_SENTINEL_TOKEN: 'sentinel', OPENAI_API_KEY: 'sentinel', LANG: 'C.UTF-8' });
  const id = await create(instance, 'codex');
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'env' });
  const first = await until(instance, said(id, 'env:'));
  const fresh = first.hit.data.content.text.slice(4).split(',');
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status, 200);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'env' });
  const resumed = await until(instance, said(id, 'env:'), first.cursor);
  assert.ok(resumed.seen.some((event) => event.type === 'resumed'));
  for (const names of [fresh, resumed.hit.data.content.text.slice(4).split(',')]) {
    assert.ok(names.includes('LANG') && names.includes('PATH'), names.join(','));
    assert.ok(!names.includes('P9_SENTINEL_TOKEN') && !names.includes('OPENAI_API_KEY') && !names.includes('P9_TEST_HOME'), names.join(','));
  }
  // Every process the server starts goes through childEnv: the static check is the test after this one.
  // Locale names pass by category, not by pattern.
  const { childEnv } = await import('../apps/server/child-env.mjs');
  assert.deepEqual(Object.keys(childEnv({ LC_TIME: 'C', LC_ALL: 'C', LC_SECRET_TOKEN: 'sentinel' })), ['LC_TIME', 'LC_ALL']);
  // A unit without a PATH line still finds tmux in ~/.local/bin, once, after the system directories.
  assert.equal(childEnv({ HOME: '/h', PATH: '/usr/bin' }, 'linux').PATH, '/usr/bin:/h/.local/bin:/h/.local/share/p9/bin');
  assert.equal(childEnv({ HOME: '/h', PATH: '/h/.local/bin:/usr/bin' }, 'linux').PATH, '/h/.local/bin:/usr/bin:/h/.local/share/p9/bin');
  assert.equal(childEnv({ HOME: '/h', PATH: '/usr/bin' }, 'darwin').PATH, '/usr/bin:/h/.local/bin:/h/.local/share/p9/bin');
  console.log(`PASS child env: agent saw ${fresh.length} names (no sentinel, no API key), same after resume`);
});

});

// These run one after another: some of them stop agents in the machine's own user service manager, look at every P9 unit
// there or time a stop. The others are quick and stay here to keep the file's order.
test('Stop ends everything the session started, setsid children included, inside 5 s', { skip: !userBus && 'no systemd user bus' }, async (t) => {
  const instance = await start(t, { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS });
  const units = () => execFileSync('systemctl', ['--user', 'list-units', '--plain', '--no-legend', 'p9-chat-*'], { encoding: 'utf8' });
  const before = new Set(units().split('\n').map((row) => row.split(' ')[0]));
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'detach' });
  const pid = Number((await until(instance, said(id, 'detach:'))).hit.data.content.text.slice(7));
  assert.ok(alive(pid), 'setsid child running');
  // Only this daemon's scopes count: the live daemon, or another test file's daemon in parallel, may start its own at the
  // same time. A scope is p9-chat-<instance>-<uuid>.scope (process-tree.mjs); the setsid child sits in this chat's.
  const scope = /(p9-chat-.+-)[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.scope$/m.exec(readFileSync(`/proc/${pid}/cgroup`, 'utf8'));
  assert.ok(scope, 'the chat runs in its own scope');
  const ours = () => units().split('\n').filter((row) => / loaded active/.test(row)).map((row) => row.split(' ')[0])
    .filter((name) => !before.has(name) && name.startsWith(scope[1]));
  assert.ok(ours().length > 0, 'systemd lists the chat scope as active');
  const began = Date.now();
  const stopped = await json(call(instance, `/chat/${id}/stop`, 'POST'));
  const took = Date.now() - began;
  assert.equal(stopped.body.result, 'stopped');
  assert.ok(took < 5000, `stop took ${took} ms`);
  assert.ok(!alive(pid), 'setsid child survived Stop');
  assert.deepEqual(ours(), [], 'a scope this chat started is still active');
  console.log(`PASS stop: scope stopped in ${took} ms, setsid child ${pid} gone`);
});

test('form answers must fit the offered schema: enum, required, integer range, multi-select options', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'ask-strict' });
  const { hit: question, cursor } = await until(instance, (event) => event.type === 'question');
  const answer = (content) => call(instance, `/chat/${id}/answer`, 'POST', { request: question.data.request, answer: { action: 'accept', content } });
  // The daemon's form is what the UI renders: optional choices are marked optional, pattern and format are hints only.
  const fields = Object.fromEntries(question.data.form.fields.map((field) => [field.key, field]));
  assert.deepEqual([fields.colour.kind, fields.colour.required, fields.size.kind, fields.size.required, fields.extras.kind, fields.extras.min], ['choice', true, 'choice', false, 'multi', 1]);
  assert.match(fields.code.hint, /pattern/);
  for (const content of [{ colour: 'run-anyway', count: 1 }, { colour: 'red' }, { colour: 'red', count: 2.5 }, { colour: 'red', count: 9 },
    { colour: 'red', count: '2' }, { colour: 'red', count: 2, tags: ['c'] }, { colour: 'red', count: 2, tags: 'a' }, { colour: 'red', count: 2, tags: ['a', 'a'] },
    { colour: 'red', count: 2, size: 'm' }, { colour: 'red', count: 2, extras: [] }, { colour: 'red', count: 2, other: 'x' }])
    assert.equal((await answer(content)).status, 400, JSON.stringify(content));
  // A catastrophic pattern (^(a+)+$ on 32 a's and a !) is never run, so the answer returns at once; the agent checks it.
  const began = Date.now();
  const content = { colour: 'blue', count: 2, tags: [], code: 'a'.repeat(32) + '!', mail: 'not-an-address' };
  assert.equal((await answer(content)).status, 200);
  const took = Date.now() - began;
  assert.ok(took < 1000, `answer took ${took} ms`);
  const done = await until(instance, (event) => event.type === 'turn-end', cursor);
  assert.ok(done.seen.some(said(id, 'ask:' + JSON.stringify({ action: 'accept', content }))));
  console.log(`PASS form answers: unoffered enum, missing required, non-integer, out of range, string number, unknown or repeated tag, unoffered optional choice, empty minItems array, unknown field all 400; optional fields left out; agent pattern not run (${took} ms); the answer reached the agent unchanged`);
});

test('the form compiler refuses every schema outside its profile', () => {
  const form = (properties, extra = {}) => formSpec({ type: 'object', properties, ...extra });
  const name = { type: 'string' };
  assert.ok(form({ name }), 'baseline compiles');
  // ACP's types make null the same as absent for required, metadata and limits.
  // Every nullable or metadata field ACP allows, parsed by the pinned SDK first, as it arrives in production.
  const meta = { _meta: null };
  const acp = zElicitationSchema.parse({ type: 'object', required: null, title: null, description: null, ...meta, properties: {
    name: { type: 'string', title: null, description: null, pattern: null, format: null, minLength: null, maxLength: null, default: null, enum: null, ...meta },
    pick: { type: 'string', oneOf: [{ const: 'a', title: 'A', description: null, ...meta }], ...meta },
    tags: { type: 'array', minItems: null, maxItems: null, default: null, items: { anyOf: [{ const: 'x', title: 'X', description: 'an x', _meta: {} }], ...meta }, ...meta },
    plain: { type: 'array', items: { type: 'string', enum: ['p'], ...meta } },
    n: { type: 'number', minimum: null, maximum: null, default: null, ...meta }, ok: { type: 'boolean', default: null, ...meta } } });
  assert.equal(formSpec(acp)?.fields.length, 6, 'ACP-valid nullable schema compiles');
  // Length bounds beside choices: only the choices inside them are offered.
  const bounded = formSpec(zElicitationSchema.parse({ type: 'object', properties: { colour: { type: 'string', enum: ['red', 'blue', 'green'], minLength: 3, maxLength: 4 } } }));
  assert.deepEqual(bounded?.fields[0].options, [['red', 'red'], ['blue', 'blue']]);
  // enum and oneOf together offer the values in both, with oneOf's titles; lengths count code points.
  const both = formSpec(zElicitationSchema.parse({ type: 'object', properties: { colour: { type: 'string', enum: ['red', 'blue'], oneOf: [{ const: 'red', title: 'Red' }, { const: 'green', title: 'Green' }] },
    icon: { type: 'string', enum: ['💙'], minLength: 1, maxLength: 1 } } }));
  assert.deepEqual(both?.fields.map((f) => f.options), [[['red', 'Red']], [['💙', '💙']]]);
  // A multi-select may offer '' (its checkboxes are indexed); a single choice may not.
  assert.deepEqual(formSpec(zElicitationSchema.parse({ type: 'object', required: ['t'], properties: { t: { type: 'array', minItems: 1, items: { type: 'string', enum: [''] } } } }))?.fields[0].options, [['', '']]);
  const refused = {
    'root minProperties': form({ name }, { minProperties: 1 }), 'root additionalProperties': form({ name }, { additionalProperties: false }),
    'required not array': form({ name }, { required: 'name' }), 'required unknown key': form({ name }, { required: ['other'] }),
    'required repeated': form({ name }, { required: ['name', 'name'] }), 'negative minLength': form({ name: { type: 'string', minLength: -1 } }),
    'fractional minItems': form({ t: { type: 'array', minItems: 1.5, items: { enum: ['a'] } } }), 'reversed range': form({ n: { type: 'integer', minimum: 5, maximum: 1 } }),
    'reversed length': form({ name: { type: 'string', minLength: 3, maxLength: 1 } }), 'enum not array': form({ c: { type: 'string', enum: 'a' } }),
    'empty enum': form({ c: { type: 'string', enum: [] } }), 'enum and oneOf share nothing': form({ c: { type: 'string', enum: ['a'], oneOf: [{ const: 'b', title: 'B' }] } }),
    'number enum': form({ c: { type: 'number', enum: [1, 2] } }), 'minLength on number': form({ n: { type: 'number', minLength: 1 } }),
    'non-string title': form({ name: { type: 'string', title: 5 } }), 'nested object': form({ o: { type: 'object', properties: {} } }),
    'unknown key': form({ name: { type: 'string', $ref: '#/x' } }), 'repeated choice': form({ c: { type: 'string', enum: ['a', 'a'] } }),
    'root title number': form({ name }, { title: 5 }), 'no choice inside bounds': form({ c: { type: 'string', enum: ['a'], minLength: 2 } }),
    'empty-string enum': form({ c: { type: 'string', enum: ['', 'auto'] } }), 'empty-string const': form({ c: { type: 'string', oneOf: [{ const: '' }] } }),
  };
  const compiled = Object.entries(refused).filter(([, spec]) => spec !== null).map(([label]) => label);
  assert.deepEqual(compiled, []);
  console.log(`PASS form compiler: ${Object.keys(refused).length} out-of-profile schemas all refused`);
});

test('a form P9 cannot render faithfully offers only Decline', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'ask-object' });
  const { hit: question, cursor } = await until(instance, (event) => event.type === 'question');
  assert.equal(question.data.form, null);
  const answer = (value) => call(instance, `/chat/${id}/answer`, 'POST', { request: question.data.request, answer: value });
  assert.equal((await answer({ action: 'accept', content: { name: 'x' } })).status, 400);
  assert.equal((await answer({ action: 'decline' })).status, 200);
  const done = await until(instance, (event) => event.type === 'turn-end', cursor);
  assert.ok(done.seen.some(said(id, 'ask:{"action":"decline"}')));
  console.log('PASS unsupported form: nested object gives no form; accept 400, decline reached the agent');
});

test('Stop refuses a prompt sent while it runs, so no replacement adapter outlives it', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  const { cursor } = await until(instance, (event) => event.type === 'turn-end');
  await writeFile(path.join(instance.workspace, 'slow-close'), '');
  const stopping = json(call(instance, `/chat/${id}/stop`, 'POST'));
  await new Promise((resolve) => setTimeout(resolve, 100));
  // A second Stop (its own operation ID) must not mark the row stopped while the first still cleans up.
  const second = json(call(instance, `/chat/${id}/stop`, 'POST'));
  await new Promise((resolve) => setTimeout(resolve, 200));
  const during = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'again' }));
  assert.equal(during.status, 409);
  assert.equal(during.body.error, 'stopping');
  assert.equal((await stopping).body.result, 'stopped');
  assert.equal((await second).body.result, 'stopped');
  await new Promise((resolve) => setTimeout(resolve, 300));
  const after = (await json(call(instance, `/chat/events?after=${cursor}`))).body.events.map((event) => event.type).filter((type) => type !== 'folder'); // O12: its first 'folder' event
  assert.deepEqual(after, ['stopped'], after.join(','));
  assert.equal((await json(call(instance, '/chat'))).body.conversations[0].state, 'stopped');
  console.log('PASS stop race: a second Stop shared the first; prompt during Stop got 409 stopping; one stopped event; no replacement adapter');
});

test('Stop during a slow adapter start ends it; the waiting prompt gets 409 and the conversation reopens', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await writeFile(path.join(instance.workspace, 'slow-init'), '');
  const prompting = json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' }));
  await new Promise((resolve) => setTimeout(resolve, 300));
  const stopped = await json(call(instance, `/chat/${id}/stop`, 'POST'));
  assert.equal(stopped.body.result, 'stopped');
  const prompted = await prompting;
  assert.equal(prompted.status, 409);
  assert.equal(prompted.body.error, 'stopping');
  const events = (await json(call(instance, '/chat/events?after=0'))).body.events.filter((event) => event.conversation === id).map((event) => event.type);
  assert.ok(!events.includes('connected'), events.join(','));
  assert.equal(events.filter((type) => type === 'stopped').length, 1, 'PD-1 (d): Stop owns a start it stopped; one stopped event: ' + events.join(','));
  await unlink(path.join(instance.workspace, 'slow-init'));
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' })).status, 202);
  await until(instance, said(id, 'echo:hello'));
  console.log('PASS stop mid-start: Stop stopped the starting adapter; waiting prompt 409 stopping; never connected; next prompt ran');
});

test('a failed scope query makes Stop report cleanup-failed, never stopped', async (t) => {
  const instance = await daemon(t, undefined, false, async ({ directory }) => {
    const bin = path.join(directory, 'bin'), runtime = path.join(directory, 'runtime');
    await mkdir(bin);
    await mkdir(runtime, { mode: 0o700 });
    await writeFile(path.join(runtime, 'bus'), '');
    await mkdir(path.join(runtime, 'systemd')); await writeFile(path.join(runtime, 'systemd', 'private'), ''); // the user manager's socket
    // systemd-run runs the command unscoped (its arguments kept beside it); systemctl fails with no output, as with a dead user bus.
    await writeFile(path.join(bin, 'systemd-run'), '#!/bin/sh\necho "$*" >> "$0.args"\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n');
    await writeFile(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
    await chmod(path.join(bin, 'systemd-run'), 0o755);
    await chmod(path.join(bin, 'systemctl'), 0o755);
    return { args: ['--acp-override', fake], path: `${bin}:${process.env.PATH}`, env: { XDG_RUNTIME_DIR: runtime } };
  });
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  const { cursor } = await until(instance, (event) => event.type === 'turn-end');
  // The chat's scope carries its own throttle at 3/4 of its hard cap, so its file cache is dropped there, not in the
  // daemon's slice.
  const scope = (await readFile(path.join(instance.directory, 'bin', 'systemd-run.args'), 'utf8')).split('\n').find((l) => l.includes('--scope'));
  assert.match(scope, /-p MemoryMax=4294967296 -p MemoryHigh=3221225472 /);
  const stopped = await json(call(instance, `/chat/${id}/stop`, 'POST'));
  assert.equal(stopped.status, 500);
  assert.equal(stopped.body.result, 'cleanup-failed');
  // The row keeps the real outcome: a new prompt is refused and no second adapter starts beside the unconfirmed one.
  assert.equal((await json(call(instance, '/chat'))).body.conversations[0].state, 'cleanup-failed');
  const again = await json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' }));
  assert.equal(again.status, 409);
  assert.equal(again.body.error, 'cleanup-failed');
  // A later Stop retries the same adapter; it still cannot confirm, so the conversation stays closed.
  assert.equal((await json(call(instance, `/chat/${id}/stop`, 'POST'))).body.result, 'cleanup-failed');
  const after = (await json(call(instance, `/chat/events?after=${cursor}`))).body.events.map((event) => event.type);
  assert.ok(!after.includes('connected') && !after.includes('user'), after.join(','));
  console.log('PASS scope query failure: Stop answered 500 cleanup-failed; row cleanup-failed; prompt 409 with no new adapter; retry still refused');
});

// #542 round 4 (O267b): a Stop that ends cleanup-failed while a prompt reads its project note leaves that prompt nothing to
// start on: it is refused with the real outcome, and no second adapter starts beside the one P9 could not confirm ended.
test('a Stop that ends cleanup-failed while a prompt reads its project note refuses that prompt', async (t) => {
  const instance = await daemon(t, undefined, false, async ({ directory }) => {
    const bin = path.join(directory, 'bin'), runtime = path.join(directory, 'runtime');
    await mkdir(bin);
    await mkdir(runtime, { mode: 0o700 });
    await writeFile(path.join(runtime, 'bus'), '');
    await mkdir(path.join(runtime, 'systemd')); await writeFile(path.join(runtime, 'systemd', 'private'), ''); // the user manager's socket
    await writeFile(path.join(bin, 'systemd-run'), '#!/bin/sh\nwhile [ "$1" != "--" ]; do shift; done\nshift\nexec "$@"\n');
    await writeFile(path.join(bin, 'systemctl'), '#!/bin/sh\nexit 1\n');
    await chmod(path.join(bin, 'systemd-run'), 0o755);
    await chmod(path.join(bin, 'systemctl'), 0o755);
    return { args: ['--acp-override', fake], path: `${bin}:${process.env.PATH}`, env: { XDG_RUNTIME_DIR: runtime, P9_NOTE_MS: '3000' } };
  });
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  const { cursor } = await until(instance, (event) => event.type === 'turn-end');
  const waiting = json(call(instance, `/chat/${id}/prompt`, 'POST', { text: 'during the stop' })); // reads its note for 3 s
  await new Promise((resolve) => setTimeout(resolve, 800));
  const stopped = await json(call(instance, `/chat/${id}/stop`, 'POST'));
  assert.equal(stopped.body.result, 'cleanup-failed', JSON.stringify(stopped));
  const late = await waiting;
  assert.deepEqual([late.status, late.body.error], [409, 'cleanup-failed'], JSON.stringify(late));
  const after = (await json(call(instance, `/chat/events?after=${cursor}`))).body.events.map((event) => event.type);
  assert.ok(!after.includes('connected') && !after.includes('user'), after.join(','));
  console.log('PASS #542 round 4: the prompt waiting on its note got 409 cleanup-failed; no new adapter, no user event');
});

test('operation IDs older than a week are refused after a restart, never run again', async (t) => {
  const instance = await start(t);
  const op = randomUUID();
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude' }, { 'x-p9-op': op })).status, 201);
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 });
  db.prepare('UPDATE operations SET at = ? WHERE id = ?').run(Date.now() - 8 * 24 * 3600 * 1000, op);
  db.close();
  const second = await restart(t, instance, 'state-2');
  const retried = await json(call(second, '/chat', 'POST', { provider: 'claude' }, { 'x-p9-op': op }));
  assert.equal(retried.status, 409);
  assert.equal(retried.body.error, 'operation-expired');
  assert.equal((await json(call(second, '/chat'))).body.conversations.length, 1);
  console.log('PASS operation expiry: an 8-day-old ID got 409 operation-expired after restart; still one conversation');
});

test('O816: "Archive unused chats after" keeps a chat whose agent left a job running', { skip: !userBus && 'no systemd user bus' }, async (t) => {
  const instance = await start(t, { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS });
  const ids = [await create(instance), await create(instance)];
  for (const [i, text] of ['leave-job', 'hello'].entries()) {
    await call(instance, `/chat/${ids[i]}/prompt`, 'POST', { text });
    await until(instance, (e) => e.conversation === ids[i] && e.type === 'turn-end');
  }
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  for (const id of ids) { db.prepare('UPDATE events SET at = at - ? WHERE conversation = ?').run(100 * 3600_000, id); db.prepare('UPDATE conversations SET created = created - ? WHERE id = ?').run(100 * 3600_000, id); }
  await call(instance, '/auto-archive', 'POST', { hours: 48 });
  assert.deepEqual(ids.map((id) => db.prepare('SELECT archived FROM conversations WHERE id = ?').get(id).archived), [0, 1], 'the job holds its chat; the other goes');
});

test('daemon shutdown with a long poll open stops the agent scope and exits cleanly inside 2 s', { skip: !userBus && 'no systemd user bus' }, async (t) => {
  const instance = await start(t, { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS });
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'detach' });
  const pid = Number((await until(instance, said(id, 'detach:'))).hit.data.content.text.slice(7));
  await until(instance, (event) => event.type === 'turn-end');
  const latest = (await json(call(instance, '/chat/events?after=0'))).body.cursor;
  const poll = call(instance, `/chat/events?after=${latest}&wait=8000`).catch((error) => error);
  await new Promise((resolve) => setTimeout(resolve, 200));
  const began = Date.now();
  instance.child.kill('SIGTERM');
  const [code] = await once(instance.child, 'exit');
  const took = Date.now() - began;
  await poll;
  assert.equal(code, 0);
  assert.ok(took < 2000, `shutdown took ${took} ms`);
  assert.ok(!alive(pid), 'setsid child survived shutdown');
  console.log(`PASS shutdown: exit 0 in ${took} ms with a long poll open; setsid child ${pid} gone`);
});

test('a long poll open at shutdown is answered saying P9 is going down, so a screen can say it is restarting', async (t) => {
  const instance = await start(t);
  const latest = (await json(call(instance, '/chat/events?after=0'))).body.cursor;
  const poll = json(call(instance, `/chat/events?after=${latest}&wait=8000`));
  await new Promise((resolve) => setTimeout(resolve, 200));
  instance.child.kill('SIGTERM');
  const page = await poll;
  assert.deepEqual([page.status, page.body.closing], [200, true], JSON.stringify(page.body));
  await once(instance.child, 'exit');
});

// A window asks again as soon as it is answered (live-store.mjs), on the connection it kept, also after a closing
// answer. That second poll held the stop until the 10 s forced exit. Asked here through the window's own client; a failed
// poll waits a second, as the window does. Returns every answer, and end() to stop asking.
function asksAgain(instance, after) {
  const answers = []; let on = true;
  const done = (async () => {
    while (on) {
      const r = await daemonRequest(instance.state, 'GET', `/chat/events?after=${after}&wait=8000`).catch((error) => ({ error }));
      answers.push(r); after = r.body?.cursor ?? after;
      if (r.error && on) await new Promise((resolve) => setTimeout(resolve, 1000));
    }
  })();
  return { answers, closing: () => answers.filter((r) => r.body?.closing).length, end: () => { on = false; return done; } };
}

test('a stop with windows that ask again at once exits 0 well before the forced exit, and each is told P9 is going down', async (t) => {
  const instance = await start(t);
  const latest = (await json(call(instance, '/chat/events?after=0'))).body.cursor;
  const windows = [asksAgain(instance, latest), asksAgain(instance, latest)];
  await new Promise((resolve) => setTimeout(resolve, 300));
  const began = Date.now();
  instance.child.kill('SIGTERM');
  const [code] = await once(instance.child, 'exit'), took = Date.now() - began;
  await Promise.all(windows.map((w) => w.end()));
  assert.equal(code, 0, `a clean stop, not the forced one (${took} ms)`);
  assert.ok(took < 5000, `the stop took ${took} ms`);
  for (const w of windows) assert.ok(w.closing() >= 1, 'told that P9 is going down');
});

test('a stop that waits for its agent still does, and a window that asks again meanwhile does not go round and round', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello' });
  await until(instance, (event) => event.type === 'turn-end');
  await writeFile(path.join(instance.workspace, 'slow-close'), ''); // the agent takes 2 s to close its session
  const latest = (await json(call(instance, '/chat/events?after=0'))).body.cursor;
  const window = asksAgain(instance, latest);
  await new Promise((resolve) => setTimeout(resolve, 300));
  const began = Date.now(), before = window.answers.length;
  instance.child.kill('SIGTERM');
  const [code] = await once(instance.child, 'exit'), took = Date.now() - began;
  const asked = window.answers.length - before;
  await window.end();
  assert.equal(code, 0, `a clean stop, not the forced one (${took} ms)`);
  assert.ok(took >= 1500, `the stop did not wait for its agent: ${took} ms`);
  assert.ok(window.closing() >= 1, 'told that P9 is going down');
  assert.ok(asked <= 4 + took / 1000, `the window asked ${asked} times in ${took} ms`);
});

// A daemon killed outright with a setsid child still running in its agent's scope.
async function crashed(t) {
  const instance = await start(t, { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS });
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'detach' });
  const pid = Number((await until(instance, said(id, 'detach:'))).hit.data.content.text.slice(7));
  await until(instance, (event) => event.type === 'turn-end');
  instance.child.kill('SIGKILL');
  await once(instance.child, 'exit');
  assert.ok(alive(pid), 'setsid child should outlive a SIGKILLed daemon');
  return { instance, id, pid };
}
const chatUnits = () => execFileSync('systemctl', ['--user', 'list-units', '--plain', '--no-legend', 'p9-chat-*'], { encoding: 'utf8' }).trim();

test('after a crash, a Stop and a prompt sent during startup recovery never leave an adapter behind a stopped row', { skip: !userBus && 'no systemd user bus' }, async (t) => {
  const { instance, id, pid } = await crashed(t);
  const second = await restart(t, instance, 'state-2');
  const [stopped, prompted] = await Promise.all([json(call(second, `/chat/${id}/stop`, 'POST')), json(call(second, `/chat/${id}/prompt`, 'POST', { text: 'hello' }))]);
  assert.equal(stopped.body.result, 'stopped');
  assert.ok(!alive(pid), 'setsid child survived recovery');
  await new Promise((resolve) => setTimeout(resolve, 500));
  const state = (await json(call(second, '/chat'))).body.conversations[0].state;
  // Either order is fine; what must never happen is a stopped row with an adapter scope still running.
  if (state === 'stopped') assert.equal(chatUnits(), '', 'row stopped but a chat scope runs');
  else assert.equal(prompted.status, 202, `state ${state} with prompt ${prompted.status}`);
  console.log(`PASS recovery race: Stop stopped, crashed daemon's child ${pid} gone; prompt ${prompted.status}; final state ${state} consistent`);
});

test('after a crash, shutdown during startup recovery waits for the sweep', { skip: !userBus && 'no systemd user bus' }, async (t) => {
  const { instance, pid } = await crashed(t);
  const second = await restart(t, instance, 'state-2');
  second.child.kill('SIGTERM');
  const [code, signal] = await once(second.child, 'exit');
  assert.equal(code, 0, `daemon exit signal ${signal}`);
  assert.ok(!alive(pid), 'setsid child survived a shutdown during recovery');
  console.log(`PASS shutdown during recovery: exit 0; crashed daemon's child ${pid} gone`);
});

test('daemon shutdown during a slow Stop waits for that Stop, so its setsid child is gone at exit', { skip: !userBus && 'no systemd user bus' }, async (t) => {
  const instance = await start(t, { XDG_RUNTIME_DIR: process.env.XDG_RUNTIME_DIR, DBUS_SESSION_BUS_ADDRESS: process.env.DBUS_SESSION_BUS_ADDRESS });
  const id = await create(instance);
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'detach' });
  const pid = Number((await until(instance, said(id, 'detach:'))).hit.data.content.text.slice(7));
  await until(instance, (event) => event.type === 'turn-end');
  await writeFile(path.join(instance.workspace, 'slow-close'), '');
  // The Stop takes the session out of the live map at once and then waits on session/close.
  const stopping = call(instance, `/chat/${id}/stop`, 'POST').catch((error) => error);
  await new Promise((resolve) => setTimeout(resolve, 150));
  instance.child.kill('SIGTERM');
  const [code] = await once(instance.child, 'exit');
  await stopping;
  assert.equal(code, 0);
  assert.ok(!alive(pid), 'setsid child survived a shutdown during Stop');
  console.log(`PASS shutdown during Stop: exit 0 after the Stop's cleanup; setsid child ${pid} gone`);
});

describe('chat, continued', { concurrency: 4 }, () => {
test('an adapter that never answers the handshake fails its start and cannot hold Stop All', async (t) => {
  const instance = await start(t);
  const id = await create(instance, 'claude');
  await writeFile(path.join(instance.workspace, 'hang-init'), '');
  const began = Date.now();
  const slow = (route, body) => json(http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method: 'POST', timeout: 60_000,
    headers: { ...authenticated(instance.credentials), 'content-type': 'application/json' }, body: JSON.stringify(body) }));
  const prompt = slow(`/chat/${id}/prompt`, { text: 'hello' });
  await new Promise((resolve) => setTimeout(resolve, 500));
  const stop = slow('/stop-all', {});
  assert.equal((await prompt).status, 502);
  assert.equal((await stop).status, 200);
  assert.ok(Date.now() - began < 55_000, 'start held the barrier past its limit');
  const mine = (await json(call(instance, '/chat/events?after=0'))).body.events.filter((event) => event.conversation === id && event.type !== 'folder').map((event) => event.type); // O12: its first 'folder' event
  assert.deepEqual(mine.slice(mine.lastIndexOf('error') + 1), ['stopped'], 'PD-1 (d): a start that timed out says the chat stopped: ' + mine.join(','));
  console.log('PASS hung adapter handshake: start refused 502 after the limit, Stop All finished');
});

// Chats are listed most recently used first, and the tab's x stops a chat, idle too, in every window.
for (const provider of ['claude', 'codex']) {
  test(`chat list (${provider}): most recently used first, with sent; a close stops an idle chat, is logged and does not move it`, async (t) => {
    const instance = await start(t);
    const older = await create(instance, provider);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const unsent = await create(instance, provider);
    await new Promise((resolve) => setTimeout(resolve, 5));
    const newer = await create(instance, provider);
    assert.equal((await call(instance, `/chat/${older}/prompt`, 'POST', { text: 'hello' })).status, 202);
    const { cursor } = await until(instance, (event) => event.conversation === older && event.type === 'turn-end');
    const list = async () => (await json(call(instance, '/chat'))).body.conversations;
    let chats = await list();
    assert.deepEqual(chats.map((c) => c.id), [older, newer, unsent]);
    assert.deepEqual(chats.map((c) => c.sent), [true, false, false]);
    assert.equal(chats[2].used, chats[2].created);
    assert.ok(chats[0].used > chats[1].used);
    // close is true or absent; the x stops an idle chat and a used one, and the log says it was closed.
    assert.equal((await call(instance, `/chat/${unsent}/stop`, 'POST', { close: 'yes' })).status, 400);
    assert.equal((await call(instance, `/chat/${unsent}/stop`, 'POST', { close: true })).status, 200);
    assert.equal((await call(instance, `/chat/${older}/stop`, 'POST', { close: true })).status, 200);
    await until(instance, (event) => event.conversation === older && event.type === 'closed', cursor);
    // The in-chat Stop sends no body and writes no closed event.
    assert.equal((await call(instance, `/chat/${newer}/stop`, 'POST')).status, 200);
    const events = (await json(call(instance, `/chat/events?after=${cursor}`))).body.events;
    assert.deepEqual(events.filter((event) => event.type === 'closed').map((event) => event.conversation).sort(), [older, unsent].sort());
    chats = await list();
    assert.deepEqual(chats.map((c) => [c.id, c.state]), [[older, 'stopped'], [newer, 'stopped'], [unsent, 'stopped']]);
    console.log(`PASS chat list ${provider}: used first, sent flagged, close stops idle and used chats without moving them`);
  });
}

// O787: the owner approves an exact outside folder, independently of File protection.
test('U4: an approved outside folder works with File protection on', async (t) => {
  const instance = await start(t);
  const outside = path.join(instance.directory, 'elsewhere');
  await mkdir(outside);
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', folder: outside })).status, 400, 'an unconfirmed folder is refused');
  assert.equal(JSON.parse((await call(instance, '/file-protection', 'POST', { on: false })).text).on, false);
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', folder: outside })).status, 400, 'turning off File protection supplies no approval');
  await call(instance, '/file-protection', 'POST', { on: true });
  // The picker's walk (click in and out of folders): '' is the workspace, '..' is its parent, folders only.
  await writeFile(path.join(instance.directory, 'loose.txt'), 'x');
  const home = await json(call(instance, '/files/folders?path='));
  assert.equal(home.body.path, home.body.workspace);
  const up = await json(call(instance, '/files/folders?' + new URLSearchParams({ path: home.body.parent })));
  assert.equal(up.status, 200, up.text);
  assert.ok(up.body.dirs.some((e) => e.name === 'elsewhere' && e.path === path.join(up.body.path, 'elsewhere')), up.text);
  assert.ok(!up.body.dirs.some((e) => e.name === 'loose.txt'), 'folders only');
  // Review 3 L8: P9's own folders beside the workspace (state, recovery) are not listed, and are not walked into.
  assert.deepEqual(['workspace', 'state', 'recovery'].map((name) => up.body.dirs.some((e) => e.name === name)), [true, false, false], up.text);
  assert.deepEqual([(await call(instance, '/files/folders?' + new URLSearchParams({ path: instance.state }))).status], [403], 'state is not walked');
  for (const [bad, status] of [['relative/x', 400], [path.join(instance.directory, 'missing'), 404]])
    assert.equal((await call(instance, '/files/folders?' + new URLSearchParams({ path: bad }))).status, status, bad);
  for (const folder of [path.join(instance.directory, 'missing'), path.join(instance.directory, 'workspace', 'note.txt'), instance.state]) {
    const r = await json(call(instance, '/chat', 'POST', { provider: 'claude', folder }));
    assert.deepEqual([r.status, r.body.error], [400, 'folder-unavailable'], folder); // the window's folder advice keys on this code
  }
  assert.equal((await json(call(instance, '/chat', 'POST', { provider: 'claude', folder: 7 }))).body.error, 'request-refused', 'a malformed folder is not folder advice');
  // The check and approval accept a trailing slash as the same exact folder.
  const replaces = await create(instance);
  const place = { path: outside + '/', chat: replaces };
  const checked = await json(call(instance, '/chat-folder', 'POST', { ...place, check: true }));
  assert.equal(checked.status, 200, checked.text);
  assert.equal(checked.body.folder, await realpath(outside));
  assert.equal(checked.body.bypass, false);
  assert.equal((await call(instance, '/chat-folder', 'POST', { ...place, token: checked.body.token })).status, 200);
  const made = await json(call(instance, '/chat', 'POST', { provider: 'claude', folder: checked.body.folder, replaces }));
  assert.equal(made.status, 201, made.text);
  const id = made.body.conversation;
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'cwd' })).status, 202);
  const hit = await until(instance, said(id, 'cwd:'));
  assert.equal(hit.hit.data.content.text, 'cwd:new:' + outside);
  await until(instance, (e) => e.type === 'turn-end' && e.conversation === id, hit.cursor - 1);
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status, 200);
  await call(instance, '/file-protection', 'POST', { on: false });
  await call(instance, '/file-protection', 'POST', { on: true });
  const after = (await json(call(instance, '/chat/events?after=0'))).body.cursor;
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'cwd' })).status, 202, 'the saved consent survives changing File protection');
  const resumed = await until(instance, said(id, 'cwd:'), after);
  assert.equal(resumed.hit.data.content.text, 'cwd:resume:' + outside);
});

// O32: a chat on a model, effort and mode other than the agent's own defaults is resumed on them after a restart (the Claude
// adapter starts a resumed session on the computer's default model; the fake starts every new process on its defaults too).
test('resume: a chat keeps its model, effort and mode across a daemon restart', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const turn = async (at, body, from) => {
    assert.equal((await call(at, `/chat/${id}/prompt`, 'POST', body)).status, 202, JSON.stringify(body));
    return until(at, (event) => event.type === 'turn-end' && event.conversation === id, from);
  };
  const first = await turn(instance, { text: 'config', model: 'opus', config: { effort: 'high' }, mode: 'Plan' }, 0);
  assert.equal((await until(instance, said(id, 'config:'), 0)).hit.data.content.text, 'config:model=opus,effort=high,fast=off,sandbox=on');
  await turn(instance, { text: 'mode' }, first.cursor);
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  const resumed = await turn(second, { text: 'config' }, 0);
  assert.equal((await until(second, (e) => said(id, 'config:')(e) && e.cursor > first.cursor, 0)).hit.data.content.text, 'config:model=opus,effort=high,fast=off,sandbox=on', 'model and effort put back');
  const back = (await until(second, (e) => e.type === 'resumed' && e.conversation === id, 0)).hit;
  assert.equal(back.data.model, 'Opus', 'the resumed event names the model the session is on');
  assert.equal(back.data.restoreNotice, undefined, 'no notice when all settings were restored');
  const config = (await until(second, (e) => e.type === 'config' && e.conversation === id && e.cursor > back.cursor, back.cursor - 1)).hit;
  assert.deepEqual([config.data.model.current, config.data.pickers.find((p) => p.id === 'effort').current], ['opus', 'high'], 'one config after the resume, with what it is on');
  await turn(second, { text: 'mode' }, resumed.cursor);
  assert.equal((await until(second, (e) => said(id, 'mode:')(e) && e.cursor > resumed.cursor, resumed.cursor)).hit.data.content.text, 'mode:plan', 'mode put back');
  console.log('PASS resume: opus, high effort and Plan kept across a daemon restart; resumed names Opus');
});

// O130 (P9 changes a model only when the user or the parent chat means to): a helper
// agent's settings (claude-agent-acp sends them as the chat's, ledger 596371/596374) never become the chat's model. The
// night this was found, a Haiku web-fetch helper made a resume start the chat on Haiku.
test('O130: a helper agent\'s model never becomes the chat\'s, live or after a resume', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const turn = async (at, body, from) => {
    assert.equal((await call(at, `/chat/${id}/prompt`, 'POST', body)).status, 202, JSON.stringify(body));
    return until(at, (event) => event.type === 'turn-end' && event.conversation === id, from);
  };
  const first = await turn(instance, { text: 'config', model: 'opus', config: { effort: 'high' } }, 0);
  const helped = await turn(instance, { text: 'helper' }, first.cursor);
  assert.ok(helped.seen.some(said(id, 'helper done')), 'the helper ran');
  assert.ok(helped.seen.some((e) => e.type === 'update' && e.conversation === id && e.data.sessionUpdate === 'config_option_update'), 'the helper\'s settings came');
  assert.deepEqual(helped.seen.filter((e) => e.type === 'config' && e.conversation === id).map((e) => e.data.model.current), [], 'a helper\'s settings were sent as the chat\'s');
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-o130');
  await turn(second, { text: 'config' }, 0);
  assert.equal((await until(second, (e) => said(id, 'config:')(e) && e.cursor > helped.cursor, 0)).hit.data.content.text, 'config:model=opus,effort=high,fast=off,sandbox=on', 'the resume put back a helper\'s model');
  console.log('PASS O130: a helper\'s Haiku sent no config; the resume is on opus, high');
});

// MC-3: P9 starts a Claude session in Manual quietly, and a prompt in the mode the session already has sets nothing, so a chat
// could run with no mode event at all and the pill showed the window's own start mode. Now the session says its mode once per
// run: at the first prompt that set none, or at a resume of a chat with no mode on record. Not again on the next prompt.
test('MC-3: a chat with no mode set says the mode it runs in, once, and again after a resume with none on record', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  const modes = async (after = 0) => (await json(call(instance, `/chat/events?after=${after}`))).body.events.filter((e) => e.conversation === id && e.type === 'mode');
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode' })).status, 202);
  const first = await until(instance, said(id, 'mode:'));
  assert.equal(first.hit.data.content.text, 'mode:default');
  assert.deepEqual(first.seen.filter((e) => e.conversation === id && e.type === 'mode').map((e) => e.data.name), ['Manual'], 'the first prompt told Manual');
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Manual' })).status, 202);
  const next = await until(instance, said(id, 'mode:'), first.cursor);
  assert.equal((await modes()).length, 1, 'a second prompt in the same mode told it again');
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 });
  db.prepare("DELETE FROM events WHERE conversation = ? AND type = 'mode'").run(id); // a chat from before P9 told its mode
  db.close();
  const second = await restart(t, instance, 'state-mc3');
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'mode' })).status, 202);
  const back = await until(second, said(id, 'mode:'), next.cursor);
  assert.deepEqual(back.seen.filter((e) => e.conversation === id && e.type === 'mode').map((e) => e.data.name), ['Manual'], 'the resume told Manual once');
  console.log('PASS MC-3: first prompt told Manual once, the next did not repeat it, a resume with no mode on record told it once');
});

// O134: config events a helper wrote before O130 are still in old ledgers (four chats, e.g. 66468657 cursor 596370: Haiku, one
// model listed, no pickers). A resume skips them and puts back the chat's own model; the stored event is left as it is.
test('O134: a stored helper config event is skipped on resume; the chat comes back on its own model', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'config', model: 'opus', config: { effort: 'high' } })).status, 202);
  const first = await until(instance, (e) => e.type === 'turn-end' && e.conversation === id, 0);
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 });
  const helper = JSON.stringify({ model: { current: 'haiku', options: [{ value: 'haiku', name: 'Haiku' }] }, pickers: [] });
  const planted = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(id, 'config', helper, Date.now()).lastInsertRowid;
  db.close();
  const second = await restart(t, instance, 'state-o134');
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'config' })).status, 202);
  await until(second, (e) => e.type === 'turn-end' && e.conversation === id && e.cursor > first.cursor, 0);
  assert.equal((await until(second, (e) => said(id, 'config:')(e) && e.cursor > first.cursor, 0)).hit.data.content.text, 'config:model=opus,effort=high,fast=off,sandbox=on', 'the resume carried the helper\'s model');
  const check = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { readOnly: true });
  assert.equal(check.prepare('SELECT data FROM events WHERE cursor = ?').get(planted)?.data, helper, 'the stored helper event was changed');
  check.close();
  console.log('PASS O134: a planted helper Haiku config was skipped; the resume is on opus, high; the event is unchanged');
});

// O134 FIX1 (Reviewer on aaebd46): a chat's own one-model config (a shorter list at a later start, O130) has its pickers and is
// the chat's: after a longer list, a resume still puts back the effort it saved.
test('O134 FIX1: a chat\'s own one-model config after a longer list is kept on resume', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'config', model: 'opus', config: { effort: 'high' } })).status, 202);
  const first = await until(instance, (e) => e.type === 'turn-end' && e.conversation === id, 0);
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 });
  const effort = { id: 'effort', name: 'Effort', current: 'low', category: 'thought_level', options: ['low', 'medium', 'high'].map((value) => ({ value, name: value })) };
  db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(id, 'config', JSON.stringify({ model: { current: 'opus', options: [{ value: 'opus', name: 'Opus' }] }, pickers: [effort] }), Date.now());
  db.close();
  const second = await restart(t, instance, 'state-o134-own');
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'config' })).status, 202);
  await until(second, (e) => e.type === 'turn-end' && e.conversation === id && e.cursor > first.cursor, 0);
  assert.equal((await until(second, (e) => said(id, 'config:')(e) && e.cursor > first.cursor, 0)).hit.data.content.text, 'config:model=opus,effort=low,fast=off,sandbox=on', 'the chat\'s own one-model config was skipped');
  console.log('PASS O134 FIX1: the chat\'s own one-model config with low effort was kept; the resume is on opus, low');
});

// O134 gauge: list_chats reads a chat's model from its newest config event (chat.mjs gauge) and skips a helper's the way
// a resume does: one model listed, no pickers, in a chat that lists more. A chat's own one-model config has its pickers and
// is still the model shown. Planted while the daemon runs, before anything has read either chat's gauge.
test('O134 gauge: list_chats skips a stored helper config and still shows a chat\'s own one-model config', async (t) => {
  const instance = await start(t);
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  await call(instance, '/file-protection', 'POST', { on: false });
  const lead = await create(instance);
  assert.equal((await call(instance, `/chat/${lead}/prompt`, 'POST', { text: 'mcp', mode: 'Auto' })).status, 202);
  const [entry] = JSON.parse((await until(instance, said(lead, 'mcp:'))).hit.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  const tool = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  const helped = (await tool('open_chat', { text: 'hello', title: 'Helped' })).chat;
  const own = (await tool('open_chat', { text: 'hello', title: 'Own' })).chat;
  for (const id of [helped, own]) await until(instance, (e) => e.type === 'turn-end' && e.conversation === id);
  const events = (await json(call(instance, '/chat/events?after=0'))).body.events;
  const reported = events.filter((e) => e.conversation === helped && e.type === 'config').at(-1)?.data;
  assert.ok(reported?.model?.options?.length > 1 && reported.model.current !== 'haiku', 'the worker\'s own config: ' + JSON.stringify(reported));
  const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 });
  const plant = (id, data) => db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(id, 'config', JSON.stringify(data), Date.now());
  plant(helped, { model: { current: 'haiku', options: [{ value: 'haiku', name: 'Haiku' }] }, pickers: [] });
  const effort = { id: 'effort', name: 'Effort', current: 'low', category: 'thought_level', options: ['low', 'high'].map((value) => ({ value, name: value })) };
  plant(own, { model: { current: 'sonnet', options: [{ value: 'sonnet', name: 'Sonnet' }] }, pickers: [effort] });
  db.close();
  const listed = (await tool('list_chats')).chats;
  const model = (id) => listed.find((c) => c.id === id)?.model;
  assert.equal(model(helped), reported.model.current, 'list_chats showed a helper\'s model');
  assert.equal(model(own), 'sonnet', 'list_chats skipped the chat\'s own one-model config');
  console.log(`PASS O134 gauge: a planted helper Haiku config was skipped (${model(helped)}); the chat's own one-model config shows (sonnet)`);
});

// O39: the adapter is started with the chat's own model named, so a resume never leaves that model: P9 sets no model on it.
test('resume: the agent starts on the chat\'s own model, so P9 sets no model after it', async (t) => {
  const instance = await start(t);
  const id = await create(instance);
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'config', model: 'opus' })).status, 202);
  const first = await until(instance, (e) => e.type === 'turn-end' && e.conversation === id, 0);
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  await writeFile(path.join(instance.workspace, 'sets.log'), '');
  const second = await restart(t, instance, 'state-o39');
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'config' })).status, 202);
  await until(second, (e) => e.type === 'turn-end' && e.conversation === id && e.cursor > first.cursor, 0);
  assert.equal((await until(second, (e) => said(id, 'config:')(e) && e.cursor > first.cursor, 0)).hit.data.content.text.split(',')[0], 'config:model=opus', 'still on the chat\'s model');
  const sets = (await readFile(path.join(instance.workspace, 'sets.log'), 'utf8')).split('\n').filter(Boolean);
  assert.ok(sets.some((line) => line.startsWith('resume mode=')), 'the log saw the resume: ' + JSON.stringify(sets));
  assert.deepEqual(sets.filter((line) => line.includes(' model=')), [], 'P9 set a model on the resumed session');
  assert.equal((await until(second, (e) => e.type === 'resumed' && e.conversation === id, 0)).hit.data.restoreNotice, undefined);
  console.log('PASS resume: the agent started on opus; P9 set no model');
});

test('resume reports settings the agent refused without sending a notice in the prompt', { timeout: 120000 }, async (t) => {
  const first = await start(t);
  const id = await create(first);
  assert.equal((await call(first, `/chat/${id}/prompt`, 'POST', { text: 'config', model: 'opus', config: { effort: 'high' } })).status, 202);
  const done = await until(first, (e) => e.type === 'turn-end' && e.conversation === id);
  await writeFile(path.join(first.workspace, 'refuse-resume-settings'), '');
  first.child.kill('SIGTERM');
  await once(first.child, 'exit');
  const second = await restart(t, first, 'state-refused');
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'hello' })).status, 202);
  const result = await until(second, (e) => e.type === 'turn-end' && e.conversation === id, done.cursor);
  const resume = result.seen.find((e) => e.type === 'resumed');
  // O39: the model is no longer put back by a setting the agent can refuse; the adapter starts the resume on it.
  assert.deepEqual(resume.data.restoreNotice, ['Effort: Medium']);
  assert.ok(result.seen.some(said(id, 'echo:hello')), 'agent received only the original prompt');
});

for (const { provider, name, pick, value, text, result, choose, chosen } of [
  { provider: 'claude', name: 'Plan', pick: { mode: 'Plan' }, value: 'plan', text: 'mode', result: 'mode:plan', choose: { mode: 'Manual' }, chosen: 'mode:default' },
  { provider: 'claude', name: 'Auto', pick: { mode: 'Auto' }, value: 'auto', text: 'mode', result: 'mode:auto', choose: { mode: 'Manual' }, chosen: 'mode:default' },
  { provider: 'codex', name: 'Read-only', pick: { mode: 'Read-only' }, value: 'read-only', text: 'mode', result: 'mode:read-only', choose: { mode: 'Workspace access' }, chosen: 'mode:workspace-write' },
  { provider: 'codex', name: 'Plan', pick: { config: { collaboration_mode: 'plan' } }, value: 'plan', text: 'config', result: 'collaboration_mode=plan', choose: { config: { collaboration_mode: 'default' } }, chosen: 'collaboration_mode=default' },
]) for (const { how, file } of [{ how: 'refuses', file: 'fail-mode' }, { how: 'answers with another mode than', file: 'ignore-mode' }]) {
  if (value === 'auto' && file === 'fail-mode') continue; // goes on in Manual: "Auto turned off", below
  test(`resume stops before sending when ${provider} ${how} the saved ${name} mode`, async (t) => {
    const first = await start(t);
    const id = await create(first, provider);
    const send = (instance, body = {}) => call(instance, `/chat/${id}/prompt`, 'POST', { text, ...body });
    assert.equal((await send(first, pick)).status, 202);
    const done = await until(first, (e) => e.type === 'turn-end' && e.conversation === id);
    assert.ok(done.seen.some((e) => said(id, '')(e) && e.data.content.text.includes(result)));
    const refusal = path.join(first.workspace, file), calls = path.join(first.workspace, 'calls.log');
    await writeFile(refusal, value);
    await writeFile(calls, '');
    await writeFile(path.join(first.workspace, 'report-resume-settings'), '');
    first.child.kill('SIGTERM');
    await once(first.child, 'exit');
    const second = await restart(t, first, 'state-refused-mode');
    const reply = await send(second);
    assert.equal(reply.status, 502, reply.text);
    const { hit } = await until(second, (e) => e.type === 'error' && e.conversation === id, done.cursor);
    assert.match(hit.data.message, new RegExp(`could not restore ${name} mode.*send.*again`, 'i'));
    assert.doesNotMatch(await readFile(calls, 'utf8'), / prompt$/m);
    assert.equal((await send(second)).status, 502, 'the retry must still enforce the saved mode');
    assert.equal((await send(second, choose)).status, 202, 'the newly selected mode should work while the old mode is refused');
    await until(second, (e) => said(id, '')(e) && e.data.content.text.includes(chosen), hit.cursor);
  });
}

// Claude's adapter runs Accept edits where Auto is asked for on a model without Auto. A chat that worked that way comes back
// in Accept edits after a restart, whichever way it lost Auto, and whether or not the next message asks for Auto.
const NO_AUTO = { restartIn: async (t, first, state) => { first.child.kill('SIGTERM'); await once(first.child, 'exit'); return restart(t, first, state); },
  send: async (instance, id, body, after) => {
    const reply = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', ...body });
    assert.equal(reply.status, 202, reply.text);
    return until(instance, (e) => e.type === 'turn-end' && e.conversation === id, after);
  },
  ran: (id, seen) => seen.filter(said(id, 'mode:')).at(-1)?.data.content.text,
  told: (id, seen) => seen.filter((e) => e.type === 'mode' && e.conversation === id).at(-1)?.data };
for (const { how, turns } of [
  { how: 'asked for Auto on a model without it', turns: [{ model: 'plain' }, { mode: 'Auto' }] },
  { how: 'asked for Auto and that model in its first message', turns: [{ mode: 'Auto', model: 'plain' }] },
  { how: 'left Auto by moving to that model', turns: [{ mode: 'Auto' }, { model: 'plain' }] },
]) for (const again of [{}, { mode: 'Auto' }]) {
  test(`resume: a chat that ${how} is not stuck${again.mode ? ' when the next message asks for Auto' : ''}`, async (t) => {
    const first = await start(t);
    await writeFile(path.join(first.workspace, 'no-auto-on'), 'plain');
    await writeFile(path.join(first.workspace, 'models.json'), JSON.stringify([{ value: 'default', name: 'Default' }, { value: 'plain', name: 'Plain' }]));
    const id = await create(first);
    let after = 0, seen = [];
    for (const body of turns) { const done = await NO_AUTO.send(first, id, body, after); after = done.end; seen.push(...done.seen); }
    assert.equal(NO_AUTO.ran(id, seen), 'mode:acceptEdits', 'the stand-in did not fall back');
    const saved = NO_AUTO.told(id, seen);
    assert.deepEqual([saved.mode, saved.name, saved.asked], ['acceptEdits', 'Accept edits', 'Auto'], 'the chat does not say the mode the agent runs in');
    const second = await NO_AUTO.restartIn(t, first, 'state-no-auto');
    assert.equal(NO_AUTO.ran(id, (await NO_AUTO.send(second, id, again, after)).seen), 'mode:acceptEdits');
  });
}

test('prompt: Auto picked together with a model that can run it runs in Auto, from a model that cannot', async (t) => {
  const instance = await start(t);
  await writeFile(path.join(instance.workspace, 'no-auto-on'), 'plain');
  await writeFile(path.join(instance.workspace, 'models.json'), JSON.stringify([{ value: 'default', name: 'Default' }, { value: 'plain', name: 'Plain' }]));
  const id = await create(instance);
  const on = await NO_AUTO.send(instance, id, { model: 'plain', mode: 'Auto' }, 0);
  assert.equal(NO_AUTO.ran(id, on.seen), 'mode:acceptEdits');
  const back = await NO_AUTO.send(instance, id, { model: 'default', mode: 'Auto' }, on.end);
  assert.equal(NO_AUTO.ran(id, back.seen), 'mode:auto');
  assert.equal(NO_AUTO.told(id, back.seen).name, 'Auto');
});

test('resume: a chat with Auto saved though its model cannot run it goes on in Accept edits, and that is saved', async (t) => {
  const first = await start(t);
  const id = await create(first);
  const done = await NO_AUTO.send(first, id, { mode: 'Auto' }, 0);
  assert.equal(NO_AUTO.told(id, done.seen).mode, 'auto');
  await writeFile(path.join(first.workspace, 'no-auto-on'), 'default');
  const second = await NO_AUTO.restartIn(t, first, 'state-wrong-auto');
  const back = await NO_AUTO.send(second, id, {}, done.end);
  assert.equal(NO_AUTO.ran(id, back.seen), 'mode:acceptEdits');
  assert.deepEqual([NO_AUTO.told(id, back.seen).name, back.seen.find((e) => e.type === 'resumed').data.restoreNotice], ['Accept edits', ['Mode: Accept edits']]);
});

for (const { name, asked, run } of [{ name: 'Auto', asked: 'auto', run: 'bypassPermissions' }, { name: 'Auto', asked: 'auto', run: 'plan' }, { name: 'Plan', asked: 'plan', run: 'acceptEdits' }]) {
  test(`resume stops before sending when claude runs ${run} for the saved ${name} mode`, async (t) => {
    const first = await start(t);
    const id = await create(first);
    const done = await NO_AUTO.send(first, id, { mode: name }, 0);
    await writeFile(path.join(first.workspace, 'other-mode'), `${asked}=${run}`);
    await writeFile(path.join(first.workspace, 'calls.log'), '');
    const second = await NO_AUTO.restartIn(t, first, 'state-other-mode');
    const reply = await call(second, `/chat/${id}/prompt`, 'POST', { text: 'mode' });
    assert.equal(reply.status, 502, reply.text);
    const { hit } = await until(second, (e) => e.type === 'error' && e.conversation === id, done.end);
    assert.match(hit.data.message, new RegExp(`could not restore ${name} mode`));
    assert.doesNotMatch(await readFile(path.join(first.workspace, 'calls.log'), 'utf8'), / prompt$/m);
  });
}

// Auto turned off in Claude's own settings: the agent refuses it at every start, so a chat saved in Auto goes on in Manual,
// says so, and stays there, also when the message that resumes it asks for Auto (the window's pick, still on Auto).
for (const { again, says = '' } of [{ again: {} }, { again: {}, says: 'Invalid Mode' }, { again: { mode: 'Auto' } }, { again: { mode: 'Auto', model: 'plain' } }]) {
  test(`resume: a chat saved in Auto goes on in Manual once Auto is turned off${says && ` (${says})`}, sent with ${JSON.stringify(again)}`, async (t) => {
    const first = await start(t);
    await writeFile(path.join(first.workspace, 'models.json'), JSON.stringify([{ value: 'default', name: 'Default' }, { value: 'plain', name: 'Plain' }]));
    const id = await create(first);
    const done = await NO_AUTO.send(first, id, { mode: 'Auto' }, 0);
    assert.equal(NO_AUTO.ran(id, done.seen), 'mode:auto');
    await writeFile(path.join(first.workspace, 'auto-off'), says);
    const second = await NO_AUTO.restartIn(t, first, 'state-auto-off');
    const back = await NO_AUTO.send(second, id, again, done.end);
    assert.equal(NO_AUTO.ran(id, back.seen), 'mode:default');
    const told = NO_AUTO.told(id, back.seen);
    assert.deepEqual([told.mode, told.name], ['default', 'Manual']);
    assert.equal(back.seen.some((e) => e.type === 'mode' && e.data.name === 'Manual' && e.data.asked === 'Auto'), again.mode === 'Auto', 'the window keeps its pick of Auto');
    assert.ok(back.seen.find((e) => e.type === 'resumed').data.restoreNotice.includes('Mode: Auto (now Manual)'), 'the chat does not say Auto was not restored');
    const pick = await call(second, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Auto' });
    assert.equal(pick.status, 500, 'a new pick of Auto is refused, not run in another mode');
    const third = await NO_AUTO.restartIn(t, second, 'state-auto-off-2');
    assert.equal(NO_AUTO.ran(id, (await NO_AUTO.send(third, id, {}, back.end)).seen), 'mode:default');
  });
}

// The messages waiting at that restart asked for the mode the chat was in, Auto, so they go on in Manual with it. Only they do:
// one the user sends after it with Auto picked is refused, one that asked for Plan keeps Plan, and they keep Manual over one
// more restart.
for (const then of ['nothing more', 'a new pick of Auto', 'one more restart']) {
  test(`Auto turned off: the messages waiting at the restart go in order, in Manual (then ${then})`, async (t) => {
    const first = await start(t), id = await create(first);
    const send = (instance, text, mode = 'Auto') => json(call(instance, `/chat/${id}/prompt`, 'POST', { text, mode, when: 'queue' }));
    assert.equal((await send(first, 'slow')).status, 202);
    const { cursor } = await until(first, said(id, 'working'));
    const waiting = [];
    for (const text of [then === 'nothing more' ? 'mode' : 'gate', 'mode']) waiting.push((await send(first, text)).body.held);
    if (then === 'nothing more') waiting.push((await send(first, 'mode', 'Plan')).body.held);
    assert.ok(waiting.every(Boolean), 'the messages wait');
    await writeFile(path.join(first.workspace, 'auto-off'), '');
    let now = await NO_AUTO.restartIn(t, first, 'state-auto-off-waiting');
    let picked;
    if (then !== 'nothing more') {
      await until(now, said(id, 'gating'), cursor);
      await until(now, (e) => e.type === 'held' && e.conversation === id && e.data.again, cursor); // the second waits again
      if (then === 'a new pick of Auto') picked = (await send(now, 'mode')).body.held;
      else now = await NO_AUTO.restartIn(t, now, 'state-auto-off-waiting-2');
      await writeFile(path.join(first.workspace, 'go'), '');
    }
    const gone = (e, held) => e.conversation === id && (e.type === 'user' ? e.data.held?.includes(held) : e.type === 'unheld' && e.data.id === held);
    const back = (e) => e.conversation === id && e.type === 'unheld' && waiting.includes(e.data.id);
    const last = await until(now, (e) => back(e) || gone(e, waiting.at(-1)), cursor);
    const { hit, seen } = back(last.hit) ? last : await until(now, (e) => back(e) || (e.conversation === id && e.type === 'turn-end' && e.cursor > last.hit.cursor), cursor);
    assert.equal(hit.type, 'turn-end', `a waiting message was handed back: ${JSON.stringify(hit.data)}`);
    const order = waiting.map((held) => seen.findIndex((e) => gone(e, held)));
    assert.deepEqual(order, [...order].sort((a, b) => a - b), 'out of order');
    assert.deepEqual(seen.filter(said(id, 'mode:')).map((e) => e.data.content.text), then === 'nothing more' ? ['mode:default', 'mode:default', 'mode:plan'] : ['mode:default']);
    assert.equal(seen.some((e) => e.type === 'mode' && e.conversation === id && e.data.mode === 'auto'), false, 'Auto was used after the restart');
    if (!picked) return;
    const end = await until(now, (e) => e.conversation === id && e.type === 'unheld' && e.data.id === picked, cursor);
    assert.equal(end.hit.data.why, 'mode-failed', 'a new pick of Auto is refused, not run in another mode');
  });
}

test('Auto turned off: a resuming message that was not sent leaves nothing behind for the next pick of Auto', async (t) => {
  const first = await start(t);
  const id = await create(first);
  await NO_AUTO.send(first, id, { mode: 'Auto' }, 0);
  await writeFile(path.join(first.workspace, 'auto-off'), '');
  const second = await NO_AUTO.restartIn(t, first, 'state-auto-off-unsent');
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Auto', model: 'gone' })).status, 400);
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Auto' })).status, 500, 'a new pick of Auto is refused, not run in another mode');
});

for (const { how, saved, pick, off } of [{ how: 'the agent ends instead of answering', saved: 'Auto', pick: {}, off: 'exit' }, { how: 'the Claude session behind the agent has ended', saved: 'Auto', pick: {}, off: 'ended' }, { how: 'Auto is only picked now', saved: 'Accept edits', pick: { mode: 'Auto' }, off: '' }]) {
  test(`resume with Auto turned off still stops before sending when ${how}`, async (t) => {
    const first = await start(t);
    const id = await create(first);
    const done = await NO_AUTO.send(first, id, { mode: saved }, 0);
    await writeFile(path.join(first.workspace, 'auto-off'), off);
    await writeFile(path.join(first.workspace, 'calls.log'), '');
    const second = await NO_AUTO.restartIn(t, first, 'state-auto-off-stop');
    const reply = await call(second, `/chat/${id}/prompt`, 'POST', { text: 'mode', ...pick });
    assert.equal(reply.status, 502, reply.text);
    const { seen } = await until(second, (e) => e.type === 'error' && e.conversation === id, done.end);
    assert.equal(NO_AUTO.told(id, seen), undefined, 'a stopped start changed the saved mode');
    assert.doesNotMatch(await readFile(path.join(first.workspace, 'calls.log'), 'utf8'), / prompt$/m);
  });
}

// A start goes on only when the agent names the mode asked for. A new chat asks for the agent's start mode, and a resume
// asks for it first too. Another picked mode, once the agent confirms it, starts the chat. agy is not proven to name a mode
// it was set to (UNPROVEN, agents.mjs), so an answer of its that names none has its own test below.
const START_MODES = [
  { provider: 'claude', name: 'Manual', asked: 'default', run: 'acceptEdits', pick: 'Plan', picked: 'plan' },
  { provider: 'codex', name: 'Auto review', asked: 'agent', run: 'agent-full-access', pick: 'Read-only', picked: 'read-only' },
  { provider: 'agy', name: 'Default', asked: 'default', run: 'accept-edits', pick: 'Plan', picked: 'plan' },
];
for (const { provider, name, asked, run, pick, picked } of START_MODES) for (const { how, file, holds } of [
  { how: 'answers with another mode', file: 'other-mode', holds: `${asked}=${run}` }, { how: 'names no mode', file: 'quiet-config', holds: '' },
].filter((c) => provider !== 'agy' || c.file === 'other-mode')) for (const resumed of [false, true]) {
  test(`${resumed ? 'resume' : 'new chat'}: the start stops before sending when ${provider} ${how} for its start mode`, async (t) => {
    let instance = await start(t), after = 0;
    const dir = instance.workspace, id = await create(instance, provider), plain = { text: 'mode' };
    if (resumed) {
      const done = await NO_AUTO.send(instance, id, { mode: name }, 0);
      assert.equal(NO_AUTO.ran(id, done.seen), 'mode:' + asked);
      after = done.end;
      instance = await NO_AUTO.restartIn(t, instance, 'state-start-mode');
    }
    await writeFile(path.join(dir, file), holds);
    await writeFile(path.join(dir, 'calls.log'), '');
    const reply = await call(instance, `/chat/${id}/prompt`, 'POST', plain);
    assert.equal(reply.status, 502, reply.text);
    const { hit } = await until(instance, (e) => e.type === 'error' && e.conversation === id, after);
    assert.match(hit.data.message, new RegExp(`could not restore ${name} mode.*Nothing was sent.*choose another mode`));
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', plain)).status, 502, 'the retry must ask for the mode again');
    if (file === 'other-mode') {
      const next = await until(instance, (e) => e.type === 'error' && e.conversation === id && e.cursor > hit.cursor, hit.cursor);
      const calls = await readFile(path.join(dir, 'calls.log'), 'utf8');
      assert.doesNotMatch(calls, / prompt$/m);
      // The first start's session never had a turn, and Claude cannot resume such a one.
      if (!resumed) assert.equal(calls.match(/ new$/gm)?.length, 2, 'the retry did not start its own session: ' + calls);
      assert.equal(NO_AUTO.ran(id, (await NO_AUTO.send(instance, id, { mode: pick }, next.hit.cursor)).seen), 'mode:' + picked, 'another mode did not start the chat');
    } else {
      assert.doesNotMatch(await readFile(path.join(dir, 'calls.log'), 'utf8'), / prompt$/m);
      await unlink(path.join(dir, file));
      assert.equal(NO_AUTO.ran(id, (await NO_AUTO.send(instance, id, {}, hit.cursor)).seen), 'mode:' + asked, 'a retry the agent confirms did not start the chat');
    }
  });
}

// The mode picked with a chat's first message is a start too: a narrower one named in its place stops it as well.
for (const { provider, name, asked, run } of [
  { provider: 'claude', name: 'Accept edits', asked: 'acceptEdits', run: 'default' },
  { provider: 'codex', name: 'Full access', asked: 'agent-full-access', run: 'agent' },
  { provider: 'agy', name: 'Accept edits', asked: 'accept-edits', run: 'default' },
]) test(`new chat: the start stops before sending when ${provider} answers with another mode than the one picked`, async (t) => {
  const instance = await start(t), dir = instance.workspace, id = await create(instance, provider);
  await writeFile(path.join(dir, 'other-mode'), `${asked}=${run}`);
  await writeFile(path.join(dir, 'calls.log'), '');
  for (const again of [false, true]) assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: name })).status, 502, again ? 'the retry' : 'the first message');
  const { hit } = await until(instance, (e) => e.type === 'error' && e.conversation === id, 0);
  assert.match(hit.data.message, new RegExp(`could not restore ${name} mode.*Nothing was sent`));
  assert.doesNotMatch(await readFile(path.join(dir, 'calls.log'), 'utf8'), / prompt$/m);
  await unlink(path.join(dir, 'other-mode'));
  const done = await NO_AUTO.send(instance, id, { mode: name }, hit.cursor);
  assert.equal(NO_AUTO.ran(id, done.seen), 'mode:' + asked);
  assert.equal(NO_AUTO.told(id, done.seen).name, name);
});

test('new chat: Auto picked with a model that has it is asked for on that model, not on a default without it', async (t) => {
  const instance = await start(t), dir = instance.workspace, id = await create(instance);
  await writeFile(path.join(dir, 'no-auto-on'), 'default');
  await writeFile(path.join(dir, 'models.json'), JSON.stringify([{ value: 'default', name: 'Default' }, { value: 'plain', name: 'Plain' }]));
  await writeFile(path.join(dir, 'sets.log'), '');
  const { seen } = await NO_AUTO.send(instance, id, { mode: 'Auto', model: 'plain' }, 0);
  assert.equal(NO_AUTO.ran(id, seen), 'mode:auto');
  assert.deepEqual((await readFile(path.join(dir, 'sets.log'), 'utf8')).split('\n').filter((l) => / mode=| model=/.test(l)), ['new model=plain', 'new mode=auto']);
});

test('resume: an agent signed out when its mode is set says so, not that the mode failed', async (t) => {
  const first = await start(t), id = await create(first);
  const done = await NO_AUTO.send(first, id, { mode: 'Plan' }, 0);
  await writeFile(path.join(first.workspace, 'mode-signed-out'), '');
  const second = await NO_AUTO.restartIn(t, first, 'state-mode-signed-out');
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'mode' })).status, 502);
  const { hit } = await until(second, (e) => e.type === 'error' && e.conversation === id, done.end);
  assert.match(hit.data.message, /sign/i);
  assert.doesNotMatch(hit.data.message, /could not restore/);
});

test('new chat: a stopped Codex start closes its session in the process another chat shares', async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake, '--acp-share', 'codex'] }));
  const dir = instance.workspace, other = await create(instance, 'codex'), id = await create(instance, 'codex');
  const { end } = await NO_AUTO.send(instance, other, {}, 0);
  await writeFile(path.join(dir, 'other-mode'), 'agent=read-only');
  await writeFile(path.join(dir, 'closes.log'), '');
  for (let n = 0; n < 2; n += 1) assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode' })).status, 502);
  const closed = (await readFile(path.join(dir, 'closes.log'), 'utf8')).split('\n').filter(Boolean);
  assert.equal(closed.length, 2, 'a stopped start left its session open');
  assert.equal(new Set(closed).size, 2);
  await unlink(path.join(dir, 'other-mode'));
  await NO_AUTO.send(instance, other, {}, end);
});

for (const resumed of [false, true]) test(`${resumed ? 'resume' : 'new chat'}: agy naming no mode starts the chat, but never in its no-write mode`, async (t) => {
  let instance = await start(t), after = 0;
  const dir = instance.workspace, id = await create(instance, 'agy'), plan = await create(instance, 'agy');
  if (resumed) {
    await NO_AUTO.send(instance, id, { mode: 'Accept edits' }, 0);
    after = (await NO_AUTO.send(instance, plan, { mode: 'Plan' }, 0)).end;
    instance = await NO_AUTO.restartIn(t, instance, 'state-agy-quiet');
  }
  await writeFile(path.join(dir, 'quiet-config'), '');
  const done = await NO_AUTO.send(instance, id, {}, after);
  assert.equal(NO_AUTO.ran(id, done.seen), resumed ? 'mode:accept-edits' : 'mode:default');
  await writeFile(path.join(dir, 'calls.log'), '');
  const reply = await call(instance, `/chat/${plan}/prompt`, 'POST', { text: 'mode', ...(!resumed && { mode: 'Plan' }) });
  assert.equal(reply.status, 502, reply.text);
  assert.doesNotMatch(await readFile(path.join(dir, 'calls.log'), 'utf8'), / prompt$/m);
});

// O32, Codex: resume first sets Codex's own safe mode (contracts.md rule 2), which is a mode event too; the chat still goes
// back to the mode it was last in, not that one.
test('resume: a Codex chat goes back to its own mode, not the one resume sets first', async (t) => {
  const instance = await start(t);
  const id = await create(instance, 'codex');
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Read-only' })).status, 202);
  const before = await until(instance, said(id, 'mode:'), 0);
  assert.equal(before.hit.data.content.text, 'mode:read-only');
  await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, 0);
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  assert.equal((await call(second, `/chat/${id}/prompt`, 'POST', { text: 'mode' })).status, 202);
  const { hit, seen } = await until(second, (e) => said(id, 'mode:')(e) && e.cursor > before.hit.cursor, 0);
  assert.equal(hit.data.content.text, 'mode:read-only', 'the chat\'s own mode, after the safe one');
  assert.equal(seen.filter((e) => e.type === 'mode' && e.conversation === id).at(-1).data.name, 'Read-only', 'the last mode event is the chat\'s');
  console.log('PASS resume (Codex): back in Read-only after the safe mode resume sets first');
});

// Threat model row 25: a chat last in Full access comes back in it after a restart, even for a message that sends no mode
// (the phone's 'As set'); one resumed while the agent lock is on runs read-only, the lock's mode.
test('resume: a chat last in Full access comes back in it for a message with no mode, and the lock still wins', async (t) => {
  const instance = await start(t);
  const loose = await create(instance, 'codex'), held = await create(instance, 'codex');
  let after = 0;
  for (const id of [loose, held]) {
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'mode', mode: 'Full access' })).status, 202);
    after = (await until(instance, said(id, 'mode:agent-full-access'), after)).hit.cursor;
    await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, after - 1);
  }
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  assert.equal((await call(second, `/chat/${loose}/prompt`, 'POST', { text: 'mode' })).status, 202);
  const back = (await until(second, (e) => said(loose, 'mode:')(e) && e.cursor > after, 0)).hit;
  assert.equal(back.data.content.text, 'mode:agent-full-access', 'a message with no mode runs in the chat\'s own Full access');
  await until(second, (event) => event.type === 'turn-end' && event.conversation === loose, back.cursor - 1);
  assert.deepEqual((await json(call(second, '/agent-lock', 'POST', { on: true }))).body.on, true);
  assert.equal((await call(second, `/chat/${held}/prompt`, 'POST', { text: 'mode' })).status, 202);
  const { hit: locked, seen } = await until(second, (e) => said(held, 'mode:')(e) && e.cursor > back.cursor, 0);
  assert.equal(locked.data.content.text, 'mode:read-only', 'the lock wins over the Full access a resume puts back');
  assert.ok(!seen.some((e) => e.type === 'mode' && e.conversation === held && e.cursor > back.cursor && e.data.mode === 'agent-full-access'), 'resume set Full access under the lock, if only until the prompt');
  const resumed = seen.find((e) => e.type === 'resumed' && e.conversation === held && e.cursor > back.cursor);
  assert.ok(resumed, 'the held chat resumed');
  assert.deepEqual((resumed.data.restoreNotice ?? []).filter((line) => line.startsWith('Mode:')), [], 'the lock\'s own mode was reported as a setting that could not be restored');
  console.log('PASS resume: Full access comes back for a message with no mode; with the lock on, read-only and no "could not restore" for the mode');
});

// #633: every chat gets its own temp folder in P9's ownership folder, as TMPDIR and through the connection's systemPrompt
// (or, for an agent that takes none, a note in its first prompt). It outlives a stop and goes with an archive or a delete.
test('#633 each chat gets its own temp folder, told through systemPrompt or its first prompt, kept across a stop, removed on archive (its agent stopped), on delete, or at the next start once archived', async (t) => {
  const instance = await start(t);
  const root = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'tmp');
  const probe = async (id, after = 0) => { await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tmp' }); const r = await until(instance, said(id, 'tmp:'), after); return { ...JSON.parse(r.hit.data.content.text.slice(4)), cursor: r.cursor, seen: r.seen }; };
  const id = await create(instance, 'claude');
  const first = await probe(id);
  const dir = path.join(root, id.replace(/-/g, '').slice(0, 12));
  assert.equal(first.tmpdir, dir); assert.equal(first.temp, dir);
  assert.ok(first.system.includes(dir) && first.system.includes('never in /tmp'), first.system);
  assert.equal(first.note, 'none'); // told through the connection, so not in the prompt
  assert.ok((await stat(dir)).isDirectory());
  assert.ok(path.relative(path.dirname(root), dir).length <= 16, 'short, so a socket under it fits 108 bytes: ' + dir); // tmp/ + 12
  await writeFile(path.join(dir, 'work.txt'), 'in progress');
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST')).status, 200);
  const again = await probe(id, first.cursor);
  assert.ok(again.seen.some((event) => event.type === 'resumed'));
  assert.equal(again.tmpdir, dir); assert.ok(again.system.includes(dir), 'told again on resume');
  assert.equal(await readFile(path.join(dir, 'work.txt'), 'utf8'), 'in progress'); // a stop keeps the work
  // Archived (#646): its idle agent stops and the folder goes with it. Brought back, a message gets a fresh one.
  assert.equal((await call(instance, `/chat/${id}/archive`, 'POST', { archived: true })).status, 200);
  for (let i = 0; i < 50 && existsSync(dir); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.equal(existsSync(dir), false, 'archiving an idle chat frees its folder');
  assert.equal((await call(instance, `/chat/${id}/archive`, 'POST', { archived: false })).status, 200);
  const back = await probe(id, again.cursor);
  assert.equal(back.tmpdir, dir); assert.ok(existsSync(dir), 'a fresh folder after unarchive');
  await writeFile(path.join(dir, 'work.txt'), 'in progress');
  // An agent that takes no systemPrompt is told once, in its first prompt after each start.
  await writeFile(path.join(instance.workspace, 'no-system-prompt'), '');
  const other = await create(instance, 'claude');
  const told = await probe(other, again.cursor);
  const otherDir = path.join(root, other.replace(/-/g, '').slice(0, 12));
  assert.equal(told.system, 'none'); assert.ok(told.note.includes(otherDir), told.note);
  const next = await probe(other, told.cursor);
  assert.equal(next.note, 'none');
  assert.ok(existsSync(otherDir));
  assert.equal((await call(instance, `/chat/${other}/stop`, 'POST')).status, 200);
  assert.equal((await call(instance, `/chat/${other}/archive`, 'POST', { archived: true })).status, 200);
  assert.ok(existsSync(otherDir), 'an archived chat keeps its folder');
  const third = await create(instance, 'claude'), thirdDir = path.join(root, third.replace(/-/g, '').slice(0, 12));
  await probe(third, next.cursor);
  assert.ok(existsSync(thirdDir));
  assert.equal((await call(instance, `/chat/${third}/stop`, 'POST')).status, 200);
  assert.equal((await call(instance, `/chat/${third}/delete`, 'POST', {})).status, 200);
  for (let i = 0; i < 50 && existsSync(thirdDir); i += 1) await new Promise((r) => setTimeout(r, 100)); // removed in the background
  assert.equal(existsSync(thirdDir), false, 'removed on delete');
  // At the next start, archived chats' folders and folders of chats that are gone are removed; an open chat's stays.
  assert.equal((await call(instance, `/chat/${id}/archive`, 'POST', { archived: false })).status, 200);
  const stray = path.join(root, 'aaaaaaaaaaaa'); await mkdir(stray);
  const half = path.join(root, '.gone-bbbbbbbbbbbb-12345678'); await mkdir(half); // a remove cut short by a crash
  instance.child.kill('SIGTERM'); await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  assert.ok(second);
  for (let i = 0; i < 50 && (existsSync(otherDir) || existsSync(stray) || existsSync(half)); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([existsSync(otherDir), existsSync(stray), existsSync(half), await readFile(path.join(dir, 'work.txt'), 'utf8')], [false, false, false, 'in progress'], 'archived, gone and half-removed folders removed at start; open kept');
  console.log('PASS #633 temp folder per chat: TMPDIR, systemPrompt or first-prompt note, kept across a stop, freed on archive and fresh after, removed on delete, archived and leftover folders removed at the next start');
});

// Clickable paths: the one-time note asks every agent to write a path whole, so P9 can link it. Told once per start, with
// the temp folder: through systemPrompt, or in the first prompt for an agent that takes none; never again in a later turn.
test('the once-per-chat note asks the agent for whole paths and to put questions that can wait in ask_user, once, in the first prompt only', async (t) => {
  const instance = await start(t);
  const probe = async (id, after = 0) => { await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tmp' }); const r = await until(instance, said(id, 'tmp:'), after); return { ...JSON.parse(r.hit.data.content.text.slice(4)), cursor: r.cursor }; };
  // The Asks note rides with it: once, wherever the path note goes.
  const count = (text) => { const n = text.split(PATH_NOTE).length - 1; assert.equal(text.split(ASKS_NOTE).length - 1, n, text); return n; };
  const claude = await create(instance, 'claude');
  const viaSystem = await probe(claude);
  assert.equal(count(viaSystem.system), 1, viaSystem.system);
  assert.equal(viaSystem.note, 'none');
  await writeFile(path.join(instance.workspace, 'no-system-prompt'), '');
  const codex = await create(instance, 'codex');
  const first = await probe(codex, viaSystem.cursor);
  assert.equal(first.system, 'none');
  assert.equal(count(first.note), 1, first.note);
  const later = await probe(codex, first.cursor);
  assert.equal(later.note, 'none', 'a later turn does not add it again');
  console.log('PASS whole-path note: once through systemPrompt, once in the first prompt, not in a later turn');
});

test('#633 a chat moved to another machine has its temp folder removed at the next sweep', async (t) => {
  const instance = await start(t, { P9_TMP_SWEEP_MS: '300' });
  const root = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'tmp');
  const id = await create(instance, 'claude'), dir = path.join(root, id.replace(/-/g, '').slice(0, 12));
  const kept = await create(instance, 'claude'), keptDir = path.join(root, kept.replace(/-/g, '').slice(0, 12));
  for (const c of [id, kept]) { await call(instance, `/chat/${c}/prompt`, 'POST', { text: 'tmp' }); await until(instance, (event) => event.type === 'turn-end' && event.conversation === c); }
  for (const c of [id, kept]) assert.equal((await call(instance, `/chat/${c}/stop`, 'POST', {})).status, 200);
  assert.ok(existsSync(dir) && existsSync(keptDir));
  // The move's last step (move.mjs, once the other machine took it) marks the chat moved; it is never archived.
  const db = new DatabaseSync(path.join(instance.directory, '.local/state/p9-foundation/p9.db'), { timeout: 5000 });
  db.prepare("UPDATE conversations SET state = 'moved' WHERE id = ?").run(id); db.close();
  for (let i = 0; i < 50 && existsSync(dir); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([existsSync(dir), existsSync(keptDir)], [false, true], 'the moved chat\'s folder removed; a stopped open chat\'s kept');
  console.log('PASS #633 moved: a chat moved away loses its temp folder at the next sweep; a stopped open chat keeps its own');
});

test('#633 an archived chat\'s temp folder is removed once its agent stops (#646: at its turn\'s end), never while it works; a message after gets a fresh one', async (t) => {
  const instance = await start(t, { P9_TMP_SWEEP_MS: '300' });
  const root = path.join(instance.directory, '.local', 'state', 'p9-foundation', 'tmp');
  const id = await create(instance, 'claude'), dir = path.join(root, id.replace(/-/g, '').slice(0, 12));
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tmp' });
  const first = await until(instance, (event) => event.type === 'turn-end' && event.conversation === id);
  assert.ok(existsSync(dir));
  // Archived mid-turn: the turn runs on and keeps its folder through five sweeps; at its end the agent stops and the folder goes.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'gate' });
  const gated = await until(instance, (event) => event.type === 'update' && event.conversation === id, first.cursor);
  assert.equal((await call(instance, `/chat/${id}/archive`, 'POST', { archived: true })).status, 200);
  await new Promise((r) => setTimeout(r, 1500));
  assert.ok(existsSync(dir), 'kept while its agent works');
  await writeFile(path.join(instance.workspace, 'go'), '');
  const ended = await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, gated.cursor);
  await unlink(path.join(instance.workspace, 'go'));
  for (let i = 0; i < 50 && existsSync(dir); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.equal(existsSync(dir), false, 'removed once the archived chat\'s agent stopped');
  // A message to the archived chat after gets a fresh folder, never one being removed under it.
  await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tmp' });
  await until(instance, (event) => event.type === 'turn-end' && event.conversation === id, ended.cursor);
  assert.ok(existsSync(dir), 'a fresh folder for the resumed chat');
  for (let i = 0; i < 50 && (await readdir(root)).some((n) => n.startsWith('.gone-')); i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual((await readdir(root)).filter((n) => n.startsWith('.gone-')), [], 'the renamed folder is removed');
  console.log('PASS #633 archived: the folder kept while the agent worked, removed when it stopped at its turn end, and a message after got a fresh one');
});
});
