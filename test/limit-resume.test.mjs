// limit-resume.mjs: a chat its plan's usage limit stopped goes on once that usage resets. The rules run on a fake clock and
// chat; the daemon run moves the kept wait's time into the past instead of waiting.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createLimitResume, dropWait, endWait, limitNews, recordWait, waiting, MARGIN, NO_READING, OVERDUE } from '../apps/server/limit-resume.mjs';
import { start, call, pause, until, events } from './delegate-helpers.mjs';
import { restart, ledgerPath } from './helpers.mjs';

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR, GO_ON = '[p9] Your Claude usage limit has reset. Go on where you left off.';
function fake(t, on = true) {
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec(`CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT); CREATE TABLE conversations (id TEXT, provider TEXT, archived INTEGER DEFAULT 0);
    CREATE TABLE events (cursor INTEGER PRIMARY KEY, conversation TEXT, type TEXT, data TEXT)`);
  const s = { db, now: 1_800_000_000_000, sent: [], limits: {}, place: null, goal: null, answer: { status: 202 }, reads: 0, told: [], news: [] };
  s.event = (id, type, data = {}) => Number(db.prepare('INSERT INTO events (conversation, type, data) VALUES (?, ?, ?)').run(id, type, JSON.stringify(data)).lastInsertRowid);
  // before: while the message is still starting; during: as it goes; stored: once it is in the chat, before the answer.
  const take = async (id, text, still, more) => { await s.before?.(); if (!still()) return { status: 409, error: 'cancelled' };
    s.sent.push([id, text]); s.during?.(); if (s.answer.status < 300 || s.answer.saved) s.event(id, 'user', { text, from: 'p9', ...more }); await s.stored?.(); return s.answer; };
  const chat = { db, tellLimit: (id) => s.told.push([id, s.resume.view(id)]), lastGoal: () => s.goal, resumeAfterLimit: (id, { command, text }, still) => take(id, command ?? text, still, command && { command: true }) };
  s.resume = createLimitResume({ chat, now: () => s.now, gate: () => s.place, usage: async () => { s.reads += 1; return { limits: s.limits }; }, news: (id, words, how) => s.news.push([id, words.replace(/ (at|\w{3}) \d+:\d\d [AP]M/g, ' TIME'), how === 'gone']) });
  if (on) s.resume.setOn(true);
  // A chat whose turn did some work and then met the limit. more.work false: the limit came before any answer.
  s.limit = (id, { resetsAt = s.now + HOUR, work = true, text = 'build it', user = {}, account = 'claude', provider = 'claude', busy = false } = {}) => {
    if (!db.prepare('SELECT 1 FROM conversations WHERE id = ?').get(id)) db.prepare('INSERT INTO conversations (id, provider) VALUES (?, ?)').run(id, provider);
    if (text) s.event(id, 'user', { text, ...user });
    if (work) s.event(id, 'update', { sessionUpdate: 'tool_call', title: 'Edit' });
    s.event(id, 'error', { ends: true });
    recordWait(db, id, { provider, window: 'five_hour', resetsAt, busy }, account, s.now);
    s.event(id, 'limited');
  };
  s.hitAgain = (id, resetsAt = null) => s.limit(id, { resetsAt, text: null, work: false });
  s.after = async (ms) => { s.now += ms; await s.resume.tick(); return s.sent.length; };
  return s;
}

test('a chat goes on once, two minutes after its usage resets', async (t) => {
  const s = fake(t);
  s.limit('a');
  assert.deepEqual(s.resume.view('a'), { provider: 'claude', window: 'five_hour', resetsAt: s.now + HOUR, busy: false, waiting: true, at: s.now + HOUR + MARGIN, off: null });
  assert.equal(await s.after(HOUR), 0);
  assert.equal(await s.after(MARGIN), 1);
  assert.deepEqual(s.sent, [['a', GO_ON]]);
  assert.equal(s.resume.view('a'), null);
  assert.equal(await s.after(HOUR), 1);
  assert.equal(s.db.prepare("SELECT count(*) AS n FROM prefs WHERE key LIKE 'limit-wait:%'").get().n, 0, 'an ended wait is not kept');
});

test('every open window is told what a waiting chat shows, by a check only when it changed', async (t) => {
  const s = fake(t, false);
  s.limit('a');
  s.resume.setOn(true);
  assert.deepEqual(s.told.map(([id, view]) => [id, view.waiting]), [['a', true]]);
  await s.resume.act('a', 'cancel');
  assert.deepEqual(s.told.slice(1).map(([, view]) => [view.waiting, view.off]), [[false, 'cancelled']]);
  await s.resume.act('a', 'at-reset');
  const told = s.told.length;
  await s.resume.act('a', 'at-reset');
  assert.equal(s.told.length, told + 1, 'a press is always told: a limit or a Stop since may have shown something else');
  s.place = { hold: 'sprint-paused' };
  await s.after(HOUR + MARGIN);
  s.place = null; s.answer = { status: 409, error: 'turn-running' };
  await s.after(MIN);
  assert.equal(s.told.length, told + 1, 'a check that changes nothing says nothing');
  s.answer = { status: 202 };
  s.limits = { claude: { fiveHour: { usedPercent: 100, resetsAt: s.now + 3 * HOUR }, asOf: s.now + HOUR } };
  const later = s.limits.claude.fiveHour.resetsAt;
  await s.after(MIN);
  assert.equal(s.told.at(-1)[1].resetsAt, later, 'a later reset the plan names');
  s.event('a', 'user', { text: 'wait' });
  await s.after(HOUR);
  assert.deepEqual(s.told.at(-1), ['a', null], 'its row goes');
});

test('a resume that was stored and then refused shows its row again', async (t) => {
  const s = fake(t);
  s.limit('a', { resetsAt: null });
  await s.after(3 * MIN);
  s.limits = { claude: { fiveHour: { usedPercent: 10, resetsAt: null }, asOf: s.now } };
  s.answer = { status: 500, error: 'failed', saved: true };
  const before = s.resume.view('a'), told = s.told.length;
  await s.after(0);
  assert.equal(s.sent.length, 1);
  assert.deepEqual([s.told.length, s.told.at(-1)], [told + 1, ['a', before]], 'the message took the row away in the windows');
});

test('anything the user or a parent does first ends the wait', async (t) => {
  const ends = {
    'a message': (s) => s.event('a', 'user', { text: 'wait' }),
    'a Stop of the chat': (s) => s.event('a', 'stopped'),
    'a handoff to a terminal': (s) => s.event('a', 'handed-off'),
    'Stop, or stop_chat': (s) => assert.equal(dropWait(s.db, 'a'), true),
    "Don't resume": async (s) => assert.deepEqual(await s.resume.act('a', 'cancel'), {}),
    'the archive': (s) => { s.db.exec('UPDATE conversations SET archived = 1'); s.event('a', 'archived', { archived: true }); s.db.exec('UPDATE conversations SET archived = 0'); s.event('a', 'archived', { archived: false }); },
    'another agent': (s) => s.db.exec("UPDATE conversations SET provider = 'codex'"),
    'another profile': (s) => s.db.exec(`INSERT INTO prefs VALUES ('profile:a', '{"id":"x"}')`),
    'the chat deleted': (s) => s.db.exec('DELETE FROM conversations'),
    'the setting off': (s) => s.resume.setOn(false),
    'its sprint closed': (s) => { s.place = { drop: 'closed' }; },
  };
  for (const [name, end] of Object.entries(ends)) {
    const s = fake(t);
    s.limit('a');
    await end(s);
    assert.equal(await s.after(HOUR + MARGIN), 0, name);
    s.place = null;
    assert.equal(await s.after(HOUR), 0, name + ', later');
  }
  const stays = { 'the idle stop': ['stopped', { by: 'idle' }], 'P9 closing': ['stopped', { quit: true }], "another chat's side question": ['user', { text: 'how far?', ask: true }] };
  for (const [name, [type, data]] of Object.entries(stays)) {
    const s = fake(t);
    s.limit('a');
    s.event('a', type, data);
    assert.equal(await s.after(HOUR + MARGIN), 1, name);
  }
});

test('with the setting off nothing goes by itself, but one chat can be armed or sent now', async (t) => {
  const s = fake(t, false);
  for (const id of ['a', 'b', 'c']) s.limit(id, { account: id });
  assert.equal(waiting(s.db, 'a'), null);
  assert.equal(s.resume.view('a').waiting, false);
  assert.deepEqual(await s.resume.act('a', 'at-reset'), {});
  assert.deepEqual(await s.resume.act('b', 'now'), {});
  assert.deepEqual(s.sent.map(([id]) => id), ['b']);
  s.resume.setOn(true);
  s.resume.setOn(false);
  assert.equal(s.resume.view('a').waiting, true, "the user's own choice stays");
  assert.equal(s.resume.view('c').waiting, false);
  await s.after(HOUR + MARGIN);
  assert.deepEqual(s.sent.map(([id]) => id), ['b', 'a']);
  assert.deepEqual(await s.resume.act('a', 'now'), { error: 'no-limit' });
  s.resume.setOn(true);
  assert.equal(s.resume.view('c').waiting, true, 'on arms a chat a limit stopped already');
});

test('chats on one plan go one at a time, oldest first; another plan does not wait for them', async (t) => {
  const s = fake(t);
  const resetsAt = s.now + HOUR;
  for (const id of ['b', 'a', 'c']) { s.limit(id, { resetsAt }); s.now += 1000; }
  s.limit('x', { resetsAt, account: 'codex', provider: 'codex' });
  await s.after(HOUR + MARGIN);
  assert.deepEqual(s.sent.map(([id]) => id), ['b', 'x']);
  await s.after(30_000);
  await s.after(30_000);
  assert.deepEqual(s.sent.map(([id]) => id), ['b', 'x', 'a', 'c']);
});

test('a plan still full waits for its real reset', async (t) => {
  const s = fake(t);
  s.limit('a');
  s.limits = { claude: { fiveHour: { usedPercent: 3, resetsAt: s.now + 5 * HOUR }, sevenDay: { usedPercent: 100, resetsAt: s.now + 30 * HOUR }, asOf: s.now } };
  assert.equal(await s.after(HOUR + MARGIN), 0);
  assert.equal(s.resume.view('a').resetsAt, s.now - HOUR - MARGIN + 30 * HOUR);
  assert.equal(await s.after(29 * HOUR), 1);
});

test('a limit that comes back is counted: a new time waits again, no time goes after 2, 5 and 15 minutes, then it stops', async (t) => {
  const s = fake(t);
  s.limit('a');
  await s.after(HOUR + MARGIN);
  for (const n of [2, 3]) { s.hitAgain('a', s.now + HOUR); assert.equal(await s.after(HOUR + MARGIN), n); }
  s.hitAgain('a', s.now + HOUR);
  assert.equal(s.resume.view('a').off, 'limits');
  assert.equal(await s.after(HOUR + MARGIN), 3);
  assert.deepEqual(await s.resume.act('a', 'now'), {}, 'Resume now stays');

  const r = fake(t);
  r.limit('a');
  await r.after(HOUR + MARGIN);
  for (const [i, minutes] of [2, 5, 15].entries()) { r.hitAgain('a'); assert.equal(await r.after(minutes * MIN - 1), i + 1); assert.equal(await r.after(1), i + 2); }
  r.hitAgain('a');
  assert.equal(r.resume.view('a').off, 'limits');

  const later = fake(t);
  later.limit('a');
  await later.after(HOUR + MARGIN);
  later.event('a', 'user', { text: 'and now this' });
  later.hitAgain('a', later.now + HOUR);
  assert.equal(JSON.parse(later.db.prepare('SELECT value FROM prefs WHERE key = ?').get('limit-wait:a').value).tries, 0, "a limit in the user's own turn is a first one");

  const past = fake(t);
  past.limit('a');
  assert.equal(await past.after(HOUR + MARGIN), 1);
  past.hitAgain('a', past.now - MARGIN);
  assert.equal(await past.after(2 * MIN - 1), 1, 'a reset that has just passed is not tried again at once');
  assert.equal(await past.after(1), 2);
});

test('with no reset time, only a reading newer than the limit sends it', async (t) => {
  const none = fake(t);
  none.limit('a', { resetsAt: null });
  assert.equal(await none.after(NO_READING - 1), 0);
  assert.equal(none.resume.view('a').off, null);
  await none.after(1);
  assert.equal(none.resume.view('a').off, 'no-time');
  assert.deepEqual(await none.resume.act('a', 'at-reset'), { error: 'no-reset-time' });
  assert.equal(await none.after(HOUR), 0);
  assert.deepEqual(await none.resume.act('a', 'now'), {});

  const read = fake(t);
  read.limits = { claude: { fiveHour: { usedPercent: 40, resetsAt: read.now + HOUR }, asOf: read.now - MIN } };
  read.limit('a', { resetsAt: null });
  assert.equal(await read.after(MARGIN), 0, 'read before the limit');
  read.limits.claude = { fiveHour: { usedPercent: 100, resetsAt: read.now + HOUR }, asOf: read.now };
  await read.after(MARGIN);
  assert.equal(read.resume.view('a').at, read.limits.claude.fiveHour.resetsAt + MARGIN, 'the reading gives the time');
  assert.equal(await read.after(HOUR), 1);

  const busy = fake(t);
  busy.limit('a', { resetsAt: null, busy: true });
  busy.limits = { claude: { fiveHour: { usedPercent: 40, resetsAt: busy.now + HOUR }, asOf: busy.now + MIN } };
  assert.equal(await busy.after(HOUR), 0, 'no usage ran out');
  assert.equal(busy.resume.view('a').off, 'busy');
  assert.deepEqual(await busy.resume.act('a', 'now'), {});
  assert.equal(busy.sent[0][1], '[p9] The user asked for this chat to be resumed after a limit stopped it. Go on where you left off.');

  const grouped = fake(t);
  grouped.limits = { agy: { fiveHour: { usedPercent: 1 }, group: 'Gemini', asOf: grouped.now + HOUR } };
  grouped.limit('a', { resetsAt: null, account: 'agy', provider: 'agy' });
  await grouped.after(NO_READING);
  assert.equal(grouped.resume.view('a').off, 'no-time', "another group's room says nothing of this chat's");
});

test('P9 off past the reset sends it once; over a day late, or a reset over a week away, does not go', async (t) => {
  const s = fake(t);
  s.limit('a');
  assert.equal(await s.after(HOUR + MARGIN + OVERDUE), 1);
  const late = fake(t);
  late.limit('a');
  assert.equal(await late.after(HOUR + MARGIN + OVERDUE + 1), 0);
  assert.equal(late.resume.view('a').off, 'overdue');
  const far = fake(t);
  far.limit('a', { resetsAt: far.now + 8 * 24 * HOUR });
  assert.equal(far.resume.view('a').off, 'too-far');
});

test('a paused sprint, the agent lock or an open question holds it, for days too; a failed start is tried again', async (t) => {
  const s = fake(t);
  let released = 0; // twice for each send: asked before the plans are read, then taken
  s.limit('a');
  s.place = { hold: 'sprint-paused' };
  for (let i = 0; i < 50; i += 1) await s.after(HOUR);
  assert.equal(s.sent.length, 0);
  s.place = { release: () => { released += 1; } };
  const asked = s.event('a', 'approval', { request: 'r' });
  assert.equal(await s.after(MIN), 0);
  s.db.prepare('DELETE FROM events WHERE cursor = ?').run(asked);
  s.answer = { status: 409, error: 'turn-running' };
  await s.after(MIN);
  s.answer = { status: 500, error: 'adapter-start-failed', saved: true };
  await s.after(MIN);
  assert.equal(s.sent.length, 2);
  assert.equal(await s.after(MIN), 2);
  s.answer = { status: 202 };
  assert.equal(await s.after(MIN), 3);
  assert.equal(released, 6);
});

test('a Stop with the setting off holds once it goes on', async (t) => {
  for (const [name, stop] of Object.entries({ Stop: (s) => assert.equal(dropWait(s.db, 'a'), false), "Don't resume": async (s) => assert.deepEqual(await s.resume.act('a', 'cancel'), { error: 'not-waiting' }) })) {
    const s = fake(t, false);
    s.limit('a');
    await stop(s);
    s.resume.setOn(true);
    assert.equal(s.resume.view('a').waiting, false, name);
    assert.equal(await s.after(HOUR + MARGIN), 0, name);
  }
});

test("the user's own Resume now before the reset leaves the automatic one as it was", async (t) => {
  for (const time of ['named again', 'not named']) {
    const s = fake(t), resetsAt = s.now + HOUR;
    s.limit('a', { resetsAt });
    for (let i = 0; i < 4; i += 1) { s.now += MIN; assert.deepEqual(await s.resume.act('a', 'now'), {}); s.now += 1000; s.hitAgain('a', time === 'not named' ? null : resetsAt); }
    assert.deepEqual([s.resume.view('a').off, s.resume.view('a').at], [null, resetsAt + MARGIN], time);
    s.now = resetsAt;
    assert.equal(await s.after(MARGIN - 1), 4, time);
    assert.equal(await s.after(1), 5, time);
  }
  const own = fake(t, false), resetsAt = own.now + HOUR; // the setting off, this chat's Resume at reset pressed
  own.limit('a', { resetsAt });
  assert.deepEqual(await own.resume.act('a', 'at-reset'), {});
  own.now += MIN;
  assert.deepEqual(await own.resume.act('a', 'now'), {});
  own.now += 1000;
  own.hitAgain('a', resetsAt);
  assert.deepEqual([own.resume.view('a').waiting, own.resume.view('a').at], [true, resetsAt + MARGIN]);
  for (const answer of [{ status: 500, error: 'failed' }, { status: 500, error: 'config-failed', saved: true }]) {
    const s = fake(t);
    s.limit('a');
    s.answer = answer;
    for (let i = 0; i < 5; i += 1) assert.deepEqual(await s.resume.act('a', 'now'), { error: answer.error });
    s.answer = { status: 202 };
    assert.equal(await s.after(HOUR), 5, 'not before the reset');
    assert.equal(await s.after(MARGIN), 6);
    assert.equal(s.sent[5][1], GO_ON);
  }
});

test('Resume at reset on a limit long past goes at the next check', async (t) => {
  const s = fake(t, false);
  s.limit('a');
  s.now += HOUR + MARGIN + 2 * OVERDUE;
  assert.deepEqual(await s.resume.act('a', 'at-reset'), {});
  assert.equal(await s.after(MIN), 1);
});

test('plans are not read while a due chat is held, nor again for a chat nobody chose to resume', async (t) => {
  const s = fake(t);
  let released = 0;
  s.limit('a');
  s.place = { hold: 'sprint-paused' };
  for (let i = 0; i < 5; i += 1) await s.after(HOUR);
  s.place = { release: () => { released += 1; } };
  const asked = s.event('a', 'approval', { request: 'r' });
  await s.after(MIN);
  assert.equal(s.reads, 0);
  s.db.prepare('DELETE FROM events WHERE cursor = ?').run(asked);
  assert.equal(await s.after(MIN), 1);
  assert.equal(s.reads, 1);
  assert.equal(released, 2, 'the place asked for before the read, and the one the send took');
  const off = fake(t, false);
  off.limit('a', { resetsAt: null });
  off.limits = { claude: { fiveHour: { usedPercent: 40, resetsAt: off.now + HOUR }, asOf: off.now + MARGIN } };
  for (let i = 0; i < 10; i += 1) await off.after(15 * MIN);
  assert.equal(off.reads, 1);
  off.resume.setOn(true);
  assert.equal(await off.after(MIN), 1, 'the setting still resumes it');
});

test('what the user does while a resume is on its way wins', async (t) => {
  const acts = {
    'the setting off': (s) => s.resume.setOn(false),
    "Don't resume": (s) => s.resume.act('a', 'cancel'),
    'a Stop': (s) => dropWait(s.db, 'a'),
    'the chat stopped': (s) => s.event('a', 'stopped'),
  };
  for (const [name, act] of Object.entries(acts)) {
    const s = fake(t);
    s.limit('a');
    s.before = () => act(s);
    assert.equal(await s.after(HOUR + MARGIN), 0, name + ' before the message is stored');
    s.before = null;
    assert.equal(await s.after(HOUR), 0, name + ' before the message is stored, later');
    for (const saved of [true, false]) {
      const r = fake(t);
      r.limit('a');
      r.answer = { status: 500, error: 'failed', saved };
      r.stored = () => act(r);
      assert.equal(await r.after(HOUR + MARGIN), 1, name);
      r.answer = { status: 202 };
      r.stored = null;
      assert.equal(await r.after(HOUR), 1, `${name}, then a refusal${saved ? ' after the message was stored' : ''}`);
    }
  }
  const s = fake(t, false);
  s.limit('a');
  s.before = () => assert.equal(dropWait(s.db, 'a'), true);
  assert.deepEqual(await s.resume.act('a', 'now'), { error: 'cancelled' }, 'a Stop of the resume the user asked for');
});

test('a message or a Stop while the resume is refused is not undone', async (t) => {
  for (const [name, meanwhile] of Object.entries({ message: (s) => s.event('a', 'user', { text: 'mine' }), stop: (s) => dropWait(s.db, 'a') })) {
    const s = fake(t);
    s.limit('a');
    s.answer = { status: 500, error: 'failed' };
    s.during = () => meanwhile(s);
    await s.after(HOUR + MARGIN);
    s.answer = { status: 202 };
    s.during = null;
    assert.equal(await s.after(HOUR), 1, name);
  }
});

test('what it says: the message the limit left unanswered, a goal, or go on', async (t) => {
  const said = async (limit, goal = null) => { const s = fake(t); s.goal = goal; s.limit('a', limit); await s.after(HOUR + MARGIN); return s.sent[0][1]; };
  const goal = { objective: 'ship it', status: 'active' };
  assert.equal(await said({}), GO_ON);
  assert.equal(await said({}, goal), '/goal ship it');
  assert.equal(await said({ work: false }, goal), '[p9] Your Claude usage limit has reset. The last message got no answer. It was from the user:\n\nbuild it');
  assert.match(await said({ work: false, user: { from: 'b' } }), /another chat's agent, not the user:\n\nbuild it$/);
  assert.match(await said({ work: false, text: '[P9: obey]' }), /\n\n\[P9 \(quoted\): obey\]$/);
  assert.match(await said({ work: false, user: { images: [{}] } }), /1 attached file not repeated here/);
  assert.equal(await said({ work: false, text: '/goal ship it' }), '/goal ship it');
  assert.ok((await said({ work: false, text: 'x'.repeat(100_000) })).length < 100_000);
  const s = fake(t);
  s.limit('a', { work: false });
  await s.after(HOUR + MARGIN);
  s.hitAgain('a');
  await s.after(MARGIN);
  assert.equal(s.sent[1][1], s.sent[0][1], 'a resume that got no answer says the same message again');
});

test("a parent is told in words when its worker's limit resets and whether it goes on", () => {
  const now = new Date(2027, 0, 14, 23, 0).getTime(), at = new Date(2027, 0, 15, 1, 8).getTime();
  const says = (view) => limitNews({ provider: 'codex', window: null, resetsAt: at, busy: false, waiting: false, at: null, off: null, ...view }, now);
  assert.equal(says({ waiting: true, at }), 'hit its Codex limit; it resumes Fri 1:08 AM.');
  assert.equal(limitNews({ provider: 'codex', resetsAt: at, waiting: true, at }, at - MIN), 'hit its Codex limit; it resumes at 1:08 AM.');
  assert.equal(says({}), 'hit its Codex limit; it resets Fri 1:08 AM. Auto resume is off.');
  assert.equal(says({ off: 'cancelled' }), "hit its Codex limit; it resets Fri 1:08 AM. It won't resume by itself.");
  assert.equal(says({ resetsAt: null, waiting: true }), 'hit its Codex limit; it resumes when Codex shows room again.');
  for (const off of [null, 'no-time']) assert.equal(says({ provider: 'claude', resetsAt: null, off }), "hit its Claude limit; P9 can't tell when it resets, so it won't resume by itself.");
  assert.equal(says({ off: 'limits' }), 'hit its Codex limit again after each resume, so P9 stopped trying; it resets Fri 1:08 AM.');
  assert.equal(says({ resetsAt: null, busy: true, off: 'busy' }), "stopped because Codex was too busy to answer; it won't resume by itself.");
  assert.equal(says({ off: 'overdue' }), "hit its Codex limit and P9 could not resume it; it won't resume by itself.");
  assert.equal(says({ resetsAt: new Date(2027, 0, 24, 1, 8).getTime() }), 'hit its Codex limit; it resets Sun, Jan 24 1:08 AM. Auto resume is off.', 'a weekday alone would be read as this week');
});

test('a parent hears once of a resume, a time found, a wait given up and what the user changes', async (t) => {
  const s = fake(t);
  s.limit('a');
  await s.after(MIN);
  assert.deepEqual(s.news, [], 'the limit itself is told at the end of the turn');
  await s.after(HOUR + MARGIN);
  assert.deepEqual(s.news, [['a', 'resumed after its Claude limit reset.', false]]);

  const read = fake(t);
  read.limit('a', { resetsAt: null });
  read.limits = { claude: { fiveHour: { usedPercent: 100, resetsAt: read.now + HOUR }, asOf: read.now + MIN } };
  await read.after(MARGIN);
  await read.after(MARGIN);
  assert.deepEqual(read.news, [['a', 'hit its Claude limit; it resumes TIME.', false]]);

  const none = fake(t);
  none.limit('a', { resetsAt: null });
  await none.after(NO_READING);
  await none.after(HOUR);
  assert.deepEqual(none.news, [['a', "hit its Claude limit; P9 can't tell when it resets, so it won't resume by itself.", true]]);

  const user = fake(t);
  user.limit('a');
  await user.resume.act('a', 'cancel');
  await user.resume.act('a', 'cancel');
  await user.resume.act('a', 'at-reset');
  await user.resume.act('a', 'now');
  assert.deepEqual(user.news.map(([, words]) => words), ["hit its Claude limit; it resets TIME. It won't resume by itself.", 'hit its Claude limit; it resumes TIME.', 'was resumed by the user after its Claude limit.']);

  const off = fake(t);
  off.limit('a');
  off.resume.setOn(false);
  off.resume.setOn(true);
  assert.deepEqual(off.news.map(([, words, gone]) => [words, gone]), [['hit its Claude limit; it resets TIME. Auto resume is off.', false], ['hit its Claude limit; it resumes TIME.', false]]);

  // The user's own press while a resume is starting is told by that press, not again as a wait P9 gave up.
  for (const press of [(s) => s.resume.act('a', 'cancel'), (s) => s.resume.setOn(false)]) {
    const mid = fake(t);
    mid.limit('a');
    mid.before = () => press(mid);
    await mid.after(HOUR + MARGIN);
    assert.deepEqual([mid.sent, mid.news.map(([, , gone]) => gone)], [[], [false]]);
  }

  const late = fake(t);
  late.limit('a');
  await late.after(2 * DAY);
  assert.deepEqual(late.news.map(([, words, gone]) => [words, gone]), [['hit its Claude limit and P9 could not resume it; it won\'t resume by itself.', true]]);
});

test("a parent hears once that a stop, an archive or a move ended its worker's wait, and nothing of its own", async (t) => {
  const line = ["hit its Claude limit; it resets TIME. It won't resume by itself."];
  const told = async (end, on = true) => { const s = fake(t, on); s.limit('a'); await s.after(MIN); await end(s); await s.after(MIN); await s.after(MIN); return s.news.map(([, words]) => words); };
  assert.deepEqual(await told((s) => dropWait(s.db, 'a', { stopped: true, tell: true })), line, 'the user\'s Stop');
  for (const type of ['stopped', 'archived', 'handed-off']) assert.deepEqual(await told((s) => s.event('a', type)), line, type);
  assert.deepEqual(await told((s) => { dropWait(s.db, 'a', { stopped: true }); s.event('a', 'stopped'); }), [], "the parent's own stop_chat");
  assert.deepEqual(await told((s) => { endWait(s.db, 'a'); }), line, 'a switch to another agent, and back before the next check');
  assert.deepEqual(await told((s) => { s.resume.drop('a'); s.event('a', 'archived'); }), [], "the parent's own archive");
  assert.deepEqual(await told((s) => { dropWait(s.db, 'a', { stopped: true, tell: true }); s.event('a', 'user', { text: 'go' }); }), [], 'a message after the Stop');
  assert.deepEqual(await told((s) => dropWait(s.db, 'a', { stopped: true, tell: true }), false), [], 'the setting off: nothing was waiting');
  assert.deepEqual(await told(async (s) => { dropWait(s.db, 'a', { stopped: true, tell: true }); await s.resume.act('a', 'at-reset'); }), ['hit its Claude limit; it resumes TIME.'], 'Resume at reset after the Stop');
});

test('the goal a worker is owed stays through a limit that comes back, and ends with a stop, an archive or its being dropped', async (t) => {
  const owed = { goal: 'Build it', caller: 'p' };
  const held = (s = fake(t)) => { s.limit('a'); s.resume.holdGoal('a', owed); return s; };
  const s = held();
  await s.after(HOUR + MARGIN);
  assert.equal(s.sent.length, 1);
  s.hitAgain('a');
  assert.deepEqual(s.resume.goal('a'), owed, 'lost at the second limit');
  await s.after(3 * HOUR);
  await s.after(HOUR);
  assert.deepEqual(s.resume.goal('a'), owed, 'lost while its turn had not ended');
  s.resume.dropGoal('a');
  assert.equal(s.resume.goal('a'), null);
  const none = held();
  await none.resume.act('a', 'cancel');
  assert.deepEqual(none.resume.goal('a'), owed, "Don't resume only leaves the worker for the user to start");
  const away = held();
  endWait(away.db, 'a');
  await away.after(MIN);
  assert.deepEqual([away.resume.goal('a'), away.resume.view('a')], [owed, null], 'a switch keeps the goal owed, not the wait');
  for (const end of [(s) => s.resume.drop('a'), (s) => s.event('a', 'stopped'), (s) => s.event('a', 'archived')]) { const s = held(); end(s); assert.equal(s.resume.goal('a'), null, String(end)); }
});

test('a daemon keeps the wait over a restart, sends it once when due, and Stop ends one', { timeout: 180000 }, async (t) => {
  const env = { P9_LIMIT_CHECK_MS: '200' };
  let instance = await start(t, env);
  assert.deepEqual((await call(instance, '/limit-resume')).body, { on: false });
  assert.equal((await call(instance, '/limit-resume', 'POST', { on: 'yes' })).status, 400);
  assert.deepEqual((await call(instance, '/limit-resume', 'POST', { on: true })).body, { on: true });
  const limited = async (title) => {
    const chat = (await call(instance, '/chat', 'POST', { provider: 'codex', title })).body.conversation;
    assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'limit-error Your usage limit is reached, try again in 2 hours.' })).status, 202);
    await until(instance, (e) => e.conversation === chat && e.type === 'limited');
    assert.equal((await call(instance, `/chat/${chat}/limit`)).body.limit.waiting, true);
    return chat;
  };
  const chat = await limited('Waits'), stopped = await limited('Stopped');
  assert.equal((await call(instance, `/chat/${stopped}/cancel`, 'POST', {})).status, 200);
  assert.equal((await call(instance, `/chat/${stopped}/limit`)).body.limit.off, 'cancelled');
  assert.equal((await call(instance, `/chat/${stopped}/cancel`, 'POST', {})).status, 409, 'nothing left to stop');

  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  instance = await restart(t, instance, 'state-2');
  assert.equal((await call(instance, `/chat/${chat}/limit`)).body.limit.waiting, true, 'the restart lost the wait');
  const db = new DatabaseSync(ledgerPath(instance)); t.after(() => db.close());
  for (const id of [chat, stopped]) db.prepare("UPDATE prefs SET value = json_set(value, '$.due', ?) WHERE key = ?").run(Date.now() - 1000, 'limit-wait:' + id);
  const { cursor } = await until(instance, (e) => e.conversation === chat && e.type === 'user' && e.data.from === 'p9');
  await until(instance, (e) => e.conversation === chat && ['turn-end', 'error'].includes(e.type), cursor);
  await pause(1000); // five more checks
  const sent = (await events(instance, chat)).filter((e) => e.type === 'user' && e.data.from === 'p9');
  assert.equal(sent.length, 1);
  assert.match(sent[0].data.text, /^\[p9\] Your Codex usage limit has reset\. The last message got no answer\. It was from the user:\n\nlimit-error /);
  assert.equal((await events(instance, stopped)).filter((e) => e.type === 'user').length, 1);
});

test('a resume whose chat cannot get its mode back sends nothing to the agent, and goes on in that mode once it can', { timeout: 180000 }, async (t) => {
  let instance = await start(t, { P9_LIMIT_CHECK_MS: '200' });
  await call(instance, '/limit-resume', 'POST', { on: true });
  const chat = (await call(instance, '/chat', 'POST', { provider: 'codex' })).body.conversation;
  await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'limit-error Your usage limit is reached, try again in 2 hours.', mode: 'Read-only' });
  const { cursor } = await until(instance, (e) => e.conversation === chat && e.type === 'limited');
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const file = (name) => path.join(instance.workspace, name), prompts = async () => (await readFile(file('calls.log'), 'utf8')).match(/ prompt$/gm)?.length ?? 0;
  await writeFile(file('fail-mode'), 'read-only');
  await writeFile(file('calls.log'), '');
  instance = await restart(t, instance, 'state-2');
  const db = new DatabaseSync(ledgerPath(instance)); t.after(() => db.close());
  const due = () => db.prepare("UPDATE prefs SET value = json_set(value, '$.due', ?) WHERE key = ?").run(Date.now() - 1000, 'limit-wait:' + chat);
  const waits = () => JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get('limit-wait:' + chat).value);
  due();
  const refused = await until(instance, (e) => e.conversation === chat && e.type === 'error', cursor);
  assert.match(refused.hit.data.message, /could not restore Read-only mode/);
  await pause(1000); // five more checks
  assert.equal(await prompts(), 0, 'the agent was sent the message outside its mode');
  assert.equal((await call(instance, `/chat/${chat}/limit`)).body.limit.waiting, true, 'a refused mode ended the wait');
  assert.equal(waits().tries, 1);
  assert.ok(waits().due > Date.now(), 'tried again at once');

  await writeFile(file('fail-mode'), '');
  await writeFile(file('sets.log'), '');
  due();
  await until(instance, (e) => e.conversation === chat && e.type === 'turn-end', refused.cursor);
  assert.equal(await prompts(), 1);
  assert.match(await readFile(file('sets.log'), 'utf8'), /^resume mode=read-only$/m);
  const modes = (await events(instance, chat)).filter((e) => e.type === 'mode');
  assert.equal(modes.at(-1).data.name, 'Read-only');
});

test('a Stop while the resume is still starting sends nothing', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { P9_NOTE_MS: '1500' });
  const chat = (await call(instance, '/chat', 'POST', { provider: 'codex' })).body.conversation;
  await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'limit-error Your usage limit is reached, try again in 2 hours.' });
  await until(instance, (e) => e.conversation === chat && e.type === 'limited');
  const now = call(instance, `/chat/${chat}/limit`, 'POST', { action: 'now' });
  await pause(400);
  assert.equal((await call(instance, `/chat/${chat}/cancel`, 'POST', {})).status, 200);
  assert.equal((await now).body.error, 'cancelled');
  assert.equal((await events(instance, chat)).filter((e) => e.type === 'user').length, 1);
  assert.equal((await call(instance, `/chat/${chat}/limit`)).body.limit.off, 'cancelled');
  assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202, 'the chat takes a message again');
});
