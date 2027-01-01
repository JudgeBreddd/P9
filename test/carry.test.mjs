// Send to server from a page (SECURITY.md § Send to server): a signed-in page carries a chat between two linked machines,
// piece by piece (apps/web/src/next/carry.mjs). Two real daemons, and never two live copies whatever is lost on the way.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { appendFile, copyFile, mkdir, readFile, readdir, truncate, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { chromium } from '@playwright/test';
import { enrollDevice, ledgerPath, passkeyDevice, remoteDaemon, remoteSession, root } from './helpers.mjs';
import { agent } from './delegate-helpers.mjs';
import { sticksOut } from './next-live-shared.mjs';
import { moveRoutes as routes } from '../apps/desktop/move-routes.mjs';
import { carry, keepHere } from '../apps/web/src/next/carry.mjs';

const skip = process.platform === 'win32' ? 'the passkey browser and the stand-in transcripts are Unix here; the move is the same code' : false;
const setup = async ({ workspace }) => {
  for (const marker of ['uuid-sessions', 'claude-home']) await writeFile(path.join(workspace, marker), '');
  return { args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
};
const until = async (check, what, ms = 20000) => { for (const end = Date.now() + ms; !(await check());) { assert.ok(Date.now() < end, 'timed out: ' + what); await new Promise((r) => setTimeout(r, 100)); } };
const listed = async (server, id) => (await server.desk('/chat')).body.conversations.find((c) => c.id === id);
const events = async (server, id) => (await server.desk('/chat/events?after=0&only=' + id)).body.events;
const said = async (server, id) => (await events(server, id)).filter((e) => e.type === 'update' && e.data.sessionUpdate === 'agent_message_chunk').map((e) => e.data.content.text);
async function turn(server, id, text) {
  const ends = async () => (await events(server, id)).filter((e) => e.type === 'turn-end').length, before = await ends();
  const sent = await server.desk(`/chat/${id}/prompt`, 'POST', { text });
  assert.equal(sent.status, 202, sent.text);
  await until(async () => await ends() > before, text + ' answered');
}
async function newChat(server, ...texts) {
  const made = await server.desk('/chat', 'POST', { provider: 'claude' });
  for (const text of texts) await turn(server, made.body.conversation, text);
  return made.body.conversation;
}
async function transcript(server, id) {
  const { session } = (await events(server, id)).find((e) => e.type === 'connected').data, projects = path.join(server.directory, '.claude', 'projects');
  for (const folder of await readdir(projects).catch(() => [])) if ((await readdir(path.join(projects, folder))).includes(session + '.jsonl')) return path.join(projects, folder, session + '.jsonl');
  return null;
}

// Two machines and one phone signed in to both. call.lose(action, reply) stands between the phone and that machine:
// it gets the real request, and says what comes back instead of the answer (undefined: the answer).
async function pair(t) {
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const side = async (name) => {
    const server = await remoteDaemon(t, { setup });
    await server.desk('/machine', 'POST', { name, kind: 'server' });
    const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone-' + randomUUID().slice(0, 5)));
    const call = async (action, body) => {
      const [method, route, sent] = routes[action](body), send = () => server.remote(route, { method, session, body: sent }).then((r) => ({ status: r.status, body: r.body ?? {} }));
      call.log.push(action);
      return call.between ? call.between(action, send, body) : send();
    };
    call.log = [];
    return { ...server, session, call, machine: { id: (await server.desk('/machine')).body.id, name } };
  };
  const here = await side('Home Server'), there = await side('Studio Rig');
  const move = (id, more = {}) => carry({ from: here.call, to: there.call, id, target: there.machine, pause: 20, syncWait: 300, ...more });
  const keep = async (id) => keepHere({ from: here.call, to: there.call, id, move: (await here.call('moveState', { id })).body.move, name: there.machine.name, pause: 20 });
  // The one thing that must hold at every stop: at most one of the two can run a turn.
  const live = async (id) => [here, there].reduce(async (n, side) => await n + Number(!['moving', 'moved', undefined].includes((await listed(side, id))?.state)), 0);
  return { browser, here, there, move, keep, live };
}
const LOST = { status: 503, body: { error: 'daemon-unavailable', unsure: true } };

describe('a phone carries a chat', { concurrency: 2 }, () => {
test('a moved chat keeps only the approved destination folder', { skip, timeout: 60000 }, async (t) => {
  const { here, there, move, live } = await pair(t);
  const folder = path.join(here.directory, 'shared');
  await mkdir(folder);
  const empty = (await here.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const preview = await here.desk('/chat-folder', 'POST', { path: folder, chat: empty, check: true });
  assert.equal(preview.status, 200, preview.text);
  const grant = await here.desk('/chat-folder', 'POST', { path: folder, chat: empty, token: preview.body.token });
  assert.equal(grant.status, 200, grant.text);
  const made = await here.desk('/chat', 'POST', { provider: 'claude', folder, replaces: empty });
  assert.equal(made.status, 201, made.text);
  const id = made.body.conversation;
  await turn(here, id, 'hello');
  assert.equal((await move(id, { confirmFolder: async () => false })).kept, true);
  assert.equal(await live(id), 1);
  assert.equal(await listed(there, id), undefined);

  const moved = await move(id, { confirmFolder: async (target) => {
    assert.equal(target.folder, folder);
    return true;
  } });
  assert.deepEqual(moved, { moved: true });
  assert.equal(await live(id), 1);
  assert.equal((await listed(there, id)).folder, folder);
  await turn(there, id, 'recall');
});


test('a phone carries a chat to another machine though every first answer is lost, and it goes on there', { skip, timeout: 120000 }, async (t) => {
  const { here, there, move, live } = await pair(t);
  const id = await newChat(here, 'hello');
  // More than one piece of each, so the offsets are walked.
  await appendFile(await transcript(here, id), (JSON.stringify({ type: 'pad', text: 'x'.repeat(1000) }) + '\n').repeat(6000));
  const bytes = (await here.call('moveState', { id })).body.bytes;
  assert.ok(bytes > 6_000_000, 'the size shown before the chat is paused: ' + bytes);
  for (const { call } of [here, there]) {
    const lost = new Set();
    call.between = async (action, send, body) => {
      const key = action + (body.offset ?? '') + (body.kind ?? '') + (body.check ?? ''), answer = await send();
      return lost.has(key) ? answer : (lost.add(key), LOST);
    };
  }
  const phases = [];
  let last = 0;
  assert.deepEqual(await move(id, { tell: (phase, sent, total) => { if (phases.at(-1) !== phase) phases.push(phase); if (phase === 'sending') { assert.ok(sent >= last && sent <= total); last = sent; } } }), { moved: true });
  assert.deepEqual(phases, ['checking', 'stopping', 'sending', 'landing']);
  assert.equal((await listed(here, id)).state, 'moved');
  assert.equal(await live(id), 1);
  assert.equal(await readFile(await transcript(here, id), 'utf8'), await readFile(await transcript(there, id), 'utf8'), 'the history is there byte for byte');
  const moved = (await events(here, id)).filter((e) => ['moving', 'moved', 'move-failed'].includes(e.type));
  assert.deepEqual(moved.map((e) => [e.type, e.data.host, e.data.machine]), [['moving', 'Studio Rig', there.machine.id], ['moved', 'Studio Rig', there.machine.id]]);
  for (const { call } of [here, there]) call.between = null;
  await turn(there, id, 'recall');
  assert.ok((await said(there, id)).some((text) => text.startsWith('recall:hello') && text.endsWith('+note')), JSON.stringify(await said(there, id)));
  assert.equal((await here.desk(`/chat/${id}/prompt`, 'POST', { text: 'hello' })).status, 409, 'the copy left behind takes no message');
  // A chat cannot go back: the copy left behind there is not the chat.
  const back = await carry({ from: there.call, to: here.call, id, target: here.machine, pause: 20 });
  assert.equal(back.refused, true);
  assert.match(back.message, /came here from Home Server, and a chat cannot go back/);
  assert.equal(await live(id), 1);
});

test('a move the page cannot finish pauses the chat, and any page continues it or keeps it', { skip, timeout: 120000 }, async (t) => {
  const { here, there, move, keep, live } = await pair(t);
  const id = await newChat(here, 'hello');
  // The other machine goes dark while pieces are on their way.
  let dark = (action) => action === 'movePut';
  there.call.between = (action, send) => (dark(action) ? LOST : send());
  const paused = await move(id);
  assert.equal(paused.paused, true, JSON.stringify(paused));
  assert.equal(await live(id), 0);
  const state = (await here.call('moveState', { id })).body;
  assert.deepEqual([state.state, state.to], ['moving', { machineId: there.machine.id, name: 'Studio Rig' }]);
  assert.equal((await here.desk(`/chat/${id}/prompt`, 'POST', { text: 'hello' })).status, 409, 'a paused chat takes no message');
  // Keep it here needs that machine's word, and the daemon asks for it whatever the page says.
  dark = () => true;
  assert.match((await keep(id)).message, /Studio Rig must be on and answer/);
  const forced = await here.call('moveDone', { id, move: state.move, ok: false });
  assert.deepEqual([forced.status, forced.body.error], [409, 'may-be-there']);
  assert.equal((await here.call('moveDone', { id, move: randomUUID(), ok: false, dead: true })).status, 409, 'another move\'s id');
  const elsewhere = await here.call('moveAway', { id, to: { machineId: randomUUID(), name: 'Garage Box' } });
  assert.deepEqual([elsewhere.status, elsewhere.body.error], [409, 'moving-elsewhere']);
  assert.equal(await live(id), 0);
  // It lands, but no answer ever says so: still paused, and Keep it here finds it landed and finishes the move.
  let sent = false;
  dark = () => false;
  there.call.between = async (action, send, body) => { if (action === 'moveLand' && !body.check) sent = true; const r = await send(); return sent ? LOST : r; };
  assert.equal((await move(id)).paused, true);
  assert.equal((await listed(here, id)).state, 'moving');
  assert.equal((await listed(there, id)).state, 'stopped');
  there.call.between = null;
  assert.deepEqual(await keep(id), { moved: true });
  assert.deepEqual([(await listed(here, id)).state, await live(id)], ['moved', 1]);

  // The same with Continue.
  const second = await newChat(here, 'hello');
  there.call.between = (action, send) => (action === 'movePut' ? LOST : send());
  assert.equal((await move(second)).paused, true);
  there.call.between = null;
  assert.deepEqual(await move(second), { moved: true });
  assert.equal(await live(second), 1);
});

test('Keep it here ends the move for good: a page that wakes later cannot land a second copy', { skip, timeout: 120000 }, async (t) => {
  const { here, there, move, live } = await pair(t);
  const id = await newChat(here, 'hello');
  // A sleeping page's own requests, sent again after the chat was kept.
  const late = [];
  there.call.between = (action, send, body) => { if (action === 'movePut' || action === 'moveLand' && !body.check) late.push([action, send]); return send(); };
  const stop = new AbortController();
  const cancelled = await move(id, { signal: stop.signal, tell: (phase) => { if (phase === 'landing') stop.abort(); } });
  assert.deepEqual(cancelled, { kept: true, message: 'You cancelled the move. The chat stays here.' });
  assert.equal(await live(id), 1);
  assert.ok(late.length >= 2, 'pieces went out before the cancel');
  for (const [action, send] of late) { const r = await send(); assert.deepEqual([action, r.status, r.body.error], [action, 409, 'move-ended']); }
  assert.equal(await listed(there, id), undefined);
  // It runs on here, and the agent is told once what happened to it.
  await turn(here, id, 'recall');
  assert.match((await said(here, id)).at(-1), /^recall:hello/);
  // Kept, it may be sent again: a new move, with a new id.
  there.call.between = null;
  assert.deepEqual(await move(id), { moved: true });
  assert.equal(await live(id), 1);
});

test('a chat that cannot go is refused before it is paused, and missing files are named', { skip, timeout: 120000 }, async (t) => {
  const { here, there, move, live } = await pair(t);
  const id = await newChat(here, 'hello', 'edit moved-notes.md');
  const missing = await move(id);
  assert.equal(missing.kept, true, JSON.stringify(missing));
  assert.match(missing.message, /^Studio Rig does not have the latest copy of moved-notes\.md\. /);
  assert.ok(!there.call.log.includes('movePut'), 'nothing was sent');
  assert.equal((await listed(here, id)).state, 'stopped');
  // They arrive while the page waits, and it goes on by itself.
  let looks = 0;
  there.call.between = async (action, send, body) => { if (body.check && ++looks === 2) await copyFile(path.join(here.workspace, 'moved-notes.md'), path.join(there.workspace, 'moved-notes.md')); return send(); };
  assert.deepEqual(await move(id, { syncWait: 20000 }), { moved: true });
  assert.ok(looks >= 2);
  there.call.between = null;

  const busy = await newChat(here, 'hello');
  await here.desk(`/chat/${busy}/prompt`, 'POST', { text: 'slow' });
  await until(async () => (await said(here, busy)).includes('working'), 'the slow turn');
  const refused = await move(busy);
  assert.equal(refused.refused, true);
  assert.match(refused.message, /Finish or stop the turn first/);
  assert.equal((await listed(here, busy)).state, 'turn', 'the turn runs on');
  await here.desk(`/chat/${busy}/cancel`, 'POST');
  // A chat in a project whose files P9 keeps: those files do not travel, so it is told that before anything is paused.
  const project = (await here.desk('/projects', 'POST', { name: 'Notes', work: { kind: 'p9' } })).body.project.id;
  const kept = (await here.desk('/chat', 'POST', { provider: 'claude', project })).body.conversation;
  await turn(here, kept, 'hello');
  const stays = await move(kept);
  assert.equal(stays.refused, true, JSON.stringify(stays));
  assert.match(stays.message, /files P9 keeps on this computer/);
  assert.doesNotMatch(stays.message, /project-files/);
  assert.ok(!(await events(here, kept)).some((e) => ['stopped', 'moving'].includes(e.type)), 'it was stopped or paused');
  // The same for a worker in a worktree P9 made for it.
  const repo = path.join(here.workspace, 'repo'), git = (...args) => execFileSync('git', ['-c', 'user.name=t', '-c', 'user.email=t@example.com', ...args], { cwd: repo });
  await mkdir(repo); git('init', '-q', '-b', 'main'); git('commit', '-q', '--allow-empty', '-m', 'a');
  await here.desk('/delegation', 'POST', { start: 'agent' });
  const lead = await agent(t, here, { mode: 'Auto' }), worker = await lead.tool('open_chat', { text: 'hello', folder: 'repo', worktree: true, key: 'item-1' });
  assert.ok(worker.chat, JSON.stringify(worker));
  await lead.done(worker.chat);
  assert.equal((await listed(here, worker.chat)).folder, ':worker-folder');
  const own = await move(worker.chat);
  assert.equal(own.refused, true, JSON.stringify(own));
  assert.match(own.message, /works in its own worktree on this computer/);
  assert.ok(!(await events(here, worker.chat)).some((e) => ['stopped', 'moving'].includes(e.type)), 'the worker was stopped or paused');
  // A machine that never answers, or is too old to know the question: nothing is paused.
  const plain = await newChat(here, 'hello');
  for (const [answer, says] of [[LOST, /Could not reach Studio Rig/], [{ status: 404, body: {} }, /Update P9 on Studio Rig/], [{ status: 401, body: {} }, /did not let this page in/]]) {
    there.call.between = () => answer;
    const r = await move(plain);
    assert.equal(r.refused, true);
    assert.match(r.message, says);
    assert.equal((await listed(here, plain)).state === 'moving', false);
  }
  assert.equal(await live(plain), 1);
});

test('what another machine says counts only for this move, and a chat gone on from there never comes back', { skip, timeout: 120000 }, async (t) => {
  const { here, there, move, keep } = await pair(t);
  // It lands there, no answer says so, and it goes on from there to a third machine. Both buttons then finish the move.
  for (const finish of [keep, move]) {
    const id = await newChat(here, 'hello');
    let landed = false;
    there.call.between = async (action, send, body) => { if (action === 'moveLand' && !body.check) landed = true; const r = await send(); return landed ? LOST : r; };
    assert.equal((await move(id)).paused, true);
    there.call.between = null;
    const on = await there.call('moveAway', { id, to: { machineId: randomUUID(), name: 'Garage Box' } });
    assert.equal((await there.call('moveDone', { id, move: on.body.move, ok: true })).status, 200);
    assert.deepEqual(await finish(id), { moved: true });
    assert.equal((await listed(here, id)).state, 'moved');
    // What it left on the machine in the middle cannot be deleted, so that machine always knows the move.
    const middle = await there.desk(`/chat/${id}/delete`, 'POST', {});
    assert.deepEqual([middle.status, middle.body.error], [409, 'moved']);
  }

  // Paused on its way to one machine, sent to another from a dialog left open: that one's word ends nothing.
  const id = await newChat(here, 'hello');
  there.call.between = (action, send) => (action === 'movePut' ? LOST : send());
  assert.equal((await move(id)).paused, true);
  const asked = [], third = async (action) => { asked.push(action); return { status: 200, body: { state: 'moved' } }; };
  const other = await carry({ from: here.call, to: third, id, target: { id: randomUUID(), name: 'Garage Box' }, pause: 20 });
  assert.match(other.message, /on its way to Studio Rig/);
  assert.deepEqual([asked, (await listed(here, id)).state], [[], 'moving']);
  // Continued, it lands; deleted there, it leaves no record of the move.
  there.call.between = null;
  assert.deepEqual(await move(id), { moved: true });
  const records = () => { const db = new DatabaseSync(ledgerPath(there), { readOnly: true }); try { return db.prepare("SELECT COUNT(*) AS n FROM prefs WHERE key IN ('move:' || ?, 'move-landed:' || ?)").get(id, id).n; } finally { db.close(); } };
  assert.equal(records(), 1);
  const gone = await there.desk(`/chat/${id}/delete`, 'POST', {});
  assert.equal(gone.status, 200, gone.text);
  assert.equal(records(), 0);

  // A move the desktop started over ssh is not a page's to settle.
  const ssh = await newChat(here, 'hello');
  assert.equal((await here.desk(`/chat/${ssh}/send-away`, 'POST', {})).status, 200);
  const settle = { ok: false, host: 'server' }, page = await here.remote(`/chat/${ssh}/moved`, { method: 'POST', session: here.session, body: settle });
  assert.deepEqual([page.status, page.body.error, (await listed(here, ssh)).state], [409, 'other-move', 'moving']);
  assert.equal((await here.desk(`/chat/${ssh}/moved`, 'POST', settle)).status, 200);
});

test('a slow link gets smaller pieces, other pages see the move is held, and Cancel does not wait for a machine that hangs', { skip, timeout: 120000 }, async (t) => {
  const { here, there, move } = await pair(t);
  const id = await newChat(here, 'hello');
  await appendFile(await transcript(here, id), (JSON.stringify({ type: 'pad', text: 'x'.repeat(1000) }) + '\n').repeat(2000));
  // A machine that cuts every request over 400 KB, as its time limit does on a slow upload: a page it serves reads the bare
  // 408, another page gets no answer. One piece takes 7 s.
  let quiet = null, most = 0, cuts = 0;
  there.call.between = async (action, send, body) => {
    if (action !== 'movePut') return send();
    if (body.data.length > 400_000) return cuts++ ? LOST : { status: 408, body: {} };
    most = Math.max(most, body.data.length);
    if (quiet === null) { await new Promise((r) => setTimeout(r, 7000)); quiet = (await here.call('moveState', { id })).body.quiet; }
    return send();
  };
  assert.deepEqual(await move(id), { moved: true });
  assert.equal(cuts, 2, 'cut both ways');
  assert.ok(most > 200_000, 'no smaller than it had to be: ' + most);
  assert.ok(quiet < 5000, 'heard of while a slow piece was out: ' + quiet);

  const hung = await newChat(here, 'hello'), stop = new AbortController();
  there.call.between = () => new Promise(() => {});
  setTimeout(() => stop.abort(), 300);
  assert.deepEqual(await move(hung, { signal: stop.signal }), { refused: true, message: 'You cancelled the move. The chat stays here.' });
  assert.equal((await listed(here, hung)).state === 'moving', false);

  // The machine it is on could not stage it (a full disk): the chat is paused by then, so it is said as paused.
  there.call.between = null;
  here.call.between = async (action, send) => { const r = await send(); return action === 'moveAway' ? { status: 500, body: { error: 'move-stage-failed' } } : r; };
  assert.equal((await move(hung)).paused, true);

  // Another page keeps the chat while a long history is still being read: the first page's move has ended, and no disk is blamed.
  const long = await newChat(here, 'hello');
  await truncate(await transcript(here, long), 400 * 1024 * 1024);
  let away;
  here.call.between = async (action, send) => {
    if (action !== 'moveAway') return send();
    let answered = false;
    const sent = send().then((r) => { answered = true; return r; });
    let at;
    do at = (await here.desk(`/chat/${long}/move`)).body; while (at.state !== 'moving');
    assert.equal((await here.desk(`/chat/${long}/moved`, 'POST', { ok: false, dead: true, move: at.move })).status, 200);
    assert.equal(answered, false, 'kept while it was still being read');
    return away = await sent;
  };
  assert.deepEqual(await move(long), { ended: true });
  assert.deepEqual([away.status, away.body.error, (await listed(here, long)).state], [409, 'not-moving', 'stopped']);
});

const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot({ type: 'png' })).toString('base64')); };
const both = async (page, name) => { for (const look of ['light', 'dark']) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark'); await page.waitForTimeout(400); await shot(page, `${name}-${look}`); } };

test('at 390 px a phone sends a chat to a linked machine: cancelled, paused, continued, then open there', { skip, timeout: 180000 }, async (t) => {
  const { browser, here, there } = await pair(t);
  const asked = await here.desk('/machines/links/request', 'POST', { origin: there.origin });
  assert.equal((await there.desk(`/machines/links/requests/${asked.body.requestId}/approve`, 'POST')).status, 200);
  assert.equal((await here.desk('/machines/links/complete', 'POST', { requestId: asked.body.requestId })).status, 200);
  const id = await newChat(here, 'hello');
  await here.desk(`/chat/${id}/rename`, 'POST', { title: 'Plan the garden' });
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addCookies([{ name: 'p9s', value: here.session.token, url: here.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript((csrf) => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); sessionStorage.setItem('p9-csrf', csrf); }, here.session.csrf);
  // Every test machine is one host name on another port, and cookies ignore ports, so the browser cannot hold a session for
  // both. This stands in for its cookie jar: the page's own requests, its real Origin, and the session its pass got it.
  let token = '', dark = false, hold = null;
  await context.route(there.origin + '/**', async (r) => {
    const q = r.request(), url = new URL(q.url()), at = url.pathname + url.search, sent = q.headers();
    if (dark) return r.abort();
    if (hold && url.pathname.endsWith('/part')) await hold;
    const answer = await there.remote(at, { method: q.method(), body: q.postDataJSON() ?? undefined, ...(token && { session: { token, csrf: sent['x-p9-csrf'] ?? '' } }),
      headers: { origin: here.origin, ...(sent['x-p9-op'] && { 'x-p9-op': sent['x-p9-op'] }) } }).catch(() => null);
    if (!answer) return r.abort().catch(() => {});
    if (url.pathname === '/auth/pass') token = remoteSession(answer).token ?? token; // no new cookie: a browser keeps its own
    const cors = Object.fromEntries(Object.entries(answer.headers).filter(([name]) => name.startsWith('access-control-') || name === 'content-type'));
    await r.fulfill({ status: answer.status, headers: cors, body: answer.text }).catch(() => {});
  });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(here.origin + '/next/#chat=' + id);
  await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
  const openDialog = async (title = 'Plan the garden') => {
    await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
    const row = page.locator('[data-slot="sidebar-thread"]', { hasText: title });
    await row.locator('[data-slot="thread-machine"]').waitFor({ timeout: 20000 }); // the other machine is connected
    await row.click({ button: 'right' });
    await page.locator('[data-slot="chat-carry"]').click();
    await dialog.waitFor().catch(async (error) => { await shot(page, 'phone-carry-no-dialog'); throw new Error('page errors: ' + JSON.stringify(errors), { cause: error }); });
  };
  const dialog = page.locator('[data-slot="carry-dialog"]'), strip = page.locator('[data-slot="carry-strip"]'), send = dialog.locator('[data-slot="carry-send"]');
  await openDialog();
  await dialog.getByText(/^".*" stops here and carries on there\. About \d+ KB goes through this phone: keep P9 open and the screen on/).waitFor();
  assert.deepEqual(await sticksOut(page, '[data-slot="carry-dialog"]'), [], 'the dialog fits 390 px');
  await both(page, 'phone-carry-dialog');

  // Cancelled while it is being sent: the chat stays here.
  let letGo; hold = new Promise((r) => { letGo = r; });
  await send.click();
  await strip.getByText(/^Sending to Studio Rig: /).waitFor({ timeout: 20000 });
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(await sticksOut(page, '[data-slot="carry-strip"]'), [], 'the strip fits 390 px');
  await both(page, 'phone-carry-sending');
  await strip.getByRole('button', { name: 'Cancel' }).click();
  letGo(); hold = null;
  await until(async () => (await listed(here, id)).state === 'stopped', 'the chat back here');
  await strip.waitFor({ state: 'detached' });
  assert.equal(await listed(there, id), undefined);

  // Lost half way: paused, and this page (or any other) can go on with it.
  hold = new Promise((r) => { letGo = r; });
  await openDialog();
  await send.click();
  await strip.getByText(/^Sending to Studio Rig: /).waitFor({ timeout: 20000 });
  dark = true; letGo(); hold = null;
  await page.reload();
  await strip.getByText('Move paused').waitFor({ timeout: 40000 });
  await both(page, 'phone-carry-paused');
  assert.deepEqual(await sticksOut(page, '[data-slot="carry-strip"]'), [], 'the paused strip fits 390 px');
  dark = false;
  await page.reload();
  await strip.getByText('Move paused').waitFor({ timeout: 40000 });
  await strip.getByRole('button', { name: 'Continue' }).click({ timeout: 30000 });
  await until(async () => (await listed(here, id)).state === 'moved', 'the move');
  // One row, and the open chat is now the one on the other machine: what is typed goes there.
  await strip.waitFor({ state: 'detached' });
  const box = page.getByRole('textbox', { name: 'Message composer' });
  await until(async () => await box.isEnabled().catch(() => false), 'the box of the chat that moved').catch(async (error) => { throw new Error('the box says ' + await box.getAttribute('placeholder') + '; there: ' + JSON.stringify(await listed(there, id)) + '; page errors: ' + JSON.stringify(errors), { cause: error }); });
  await box.fill('recall');
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Send', exact: true }).tap();
  await until(async () => (await said(there, id)).some((text) => text.startsWith('recall:hello')), 'the answer from the other machine');
  await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click();
  assert.equal(await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Plan the garden' }).count(), 1, 'one row for the chat');
  await both(page, 'phone-carry-moved');
  assert.deepEqual(errors, []);

  // The linked move can review a wide destination but cannot choose a different landing path.
  const empty = (await here.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const pick = { path: '/', chat: empty };
  const checked = await here.desk('/chat-folder', 'POST', { ...pick, check: true });
  assert.equal(checked.status, 200, checked.text);
  const grant = await here.desk('/chat-folder', 'POST', { ...pick, token: checked.body.token });
  assert.equal(grant.status, 200, grant.text);
  const wide = await here.desk('/chat', 'POST', { provider: 'claude', folder: '/', replaces: empty });
  assert.equal(wide.status, 201, wide.text);
  const wideId = wide.body.conversation;
  await turn(here, wideId, 'wide check');
  await here.desk(`/chat/${wideId}/rename`, 'POST', { title: 'Wide warning example' });
  // The previous scenario ended on the other machine's chat. Reload so this view starts on the source again.
  await page.goto(here.origin + '/next/#chat=' + wideId);
  await page.reload();
  await openDialog('Wide warning example');
  await send.click();
  const warning = page.locator('[data-slot="move-folder-review"]');
  await warning.getByRole('heading', { name: /^Open all of \/ on .+\?$/ }).waitFor({ timeout: 20000 });
  await warning.getByText(/The agent works in this whole drive.*keys and saved logins/).waitFor();
  assert.equal(await warning.getByRole('button', { name: 'Open whole drive', exact: true }).count(), 1);
  assert.equal(await warning.getByRole('button', { name: 'Cancel', exact: true }).evaluate(el => el === document.activeElement), true);
  assert.deepEqual(await sticksOut(page, '[data-slot="move-folder-review"]'), []);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await shot(page, 'o787-linked-wide-phone-dark');
  await page.setViewportSize({ width: 1280, height: 800 });
  await shot(page, 'o787-linked-wide-desktop-dark');
  await warning.getByRole('button', { name: 'Choose a folder instead', exact: true }).click();
  await page.getByText('The chat stays here. Use Send to remote on desktop to choose a different destination folder.').first().waitFor();
  assert.equal((await listed(here, wideId)).state, 'stopped');
  assert.equal(await listed(there, wideId), undefined);
});
});
