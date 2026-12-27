// The memory's first lines from the chats from before P9 (apps/server/seed-memory.mjs): what is read, what of the answer is
// kept, when it is tried again, and once on the real daemon. Made-up chats and a made-up agent only.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { CATALOG } from '../apps/server/agents.mjs';
import { createProjectMemory } from '../apps/server/project-memory.mjs';
import { createProjectPages } from '../apps/server/project-pages.mjs';
import { SEED, answered, createSeeding, smallModel } from '../apps/server/seed-memory.mjs';
import { boot, call, events, pause } from './delegate-helpers.mjs';
import { oldHome } from './old-chats-helpers.mjs';

const [TINY, , BIG] = CATALOG.find((a) => a.id === 'claude').ladder; // its smallest family, and a bigger one
const DAY = 86_400_000, T0 = new Date(2026, 0, 5, 12).getTime(), uuid = (n) => `a0000000-0000-4000-8000-${String(n).padStart(12, '0')}`, [A, B, C, NEW, P, Q] = [1, 2, 3, 50, 101, 102].map(uuid);
const row = (kind, chat, date, topic, quote) => JSON.stringify({ kind, chat, date, topic, quote });
function setup(t) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'seed-')), db = new DatabaseSync(':memory:');
  t.after(() => { db.close(); fs.rmSync(home, { recursive: true, force: true }); }); t.mock.method(console, 'error', () => {});
  db.exec(`CREATE TABLE events (cursor INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL);
    CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT, project TEXT, parent TEXT, archived INTEGER DEFAULT 0, created INTEGER); CREATE TABLE prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)`);
  const s = { db, clock: { at: T0 }, on: true, busy: false, stopping: false, sent: [], answer: 'none', during: null, own: { provider: 'claude', model: BIG, effort: 'high' } };
  const now = () => s.clock.at, add = (id, type, data, at) => Number(db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(id, type, JSON.stringify(data), at).lastInsertRowid);
  s.memory = createProjectMemory({ db, now });
  s.pages = createProjectPages({ home, workspace: home, db, memory: s.memory, records: async () => [], filesOf: () => home, skip: () => false, tell: () => {}, now, notes: { on: () => s.on, peek: () => null } });
  s.chat = (id, project = P) => db.prepare('INSERT INTO conversations (id, title, project, created) VALUES (?, ?, ?, ?)').run(id, 'x', project, now());
  // An imported chat: [text, days ago] is the user's, { agent } the reply to it.
  s.old = (id, says, { project = P, at = T0 } = {}) => {
    s.chat(id, project); let last, when = T0 - DAY;
    for (const one of says) last = one.agent ? add(id, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: one.agent } }, when) : add(id, 'user', { text: one[0], imported: true }, when = T0 - one[1] * DAY);
    db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?)').run('imported:' + id, JSON.stringify({ last, at })); return last;
  };
  s.add = add; s.pref = (key) => JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value ?? 'null');
  s.seeding = createSeeding({ db, pages: s.pages, on: () => s.on, ownWriter: () => s.own, models: () => ['default', BIG, TINY], stopping: () => s.stopping, busy: () => s.busy, now,
    write: async (who, text, folder) => { s.sent.push({ who, text, folder, files: fs.readdirSync(folder), rows: text.slice(text.indexOf('----\n') + 5).split('\n').map((l) => JSON.parse(l)) }); await s.during?.(); return typeof s.answer === 'string' ? { text: s.answer } : s.answer; } });
  s.read = () => s.seeding.start(NEW); s.chat(NEW);
  s.lines = (kind = 'decision', project = P) => s.memory.list(project, kind).map((l) => l.words).sort();
  return s;
}

test('only a quote the user sent in that chat on that day is kept, whatever the answer says', async (t) => {
  const s = setup(t);
  s.old(A, [['Use Postgres for this', 3], { agent: 'I picked Redis for the cache.' }, ['yes', 2], ['He said "always use tabs" and more', 2], ['keep replies short', 2]]);
  s.old(B, [['A dark mode would be nice later', 4], { agent: 'Noted.' }]);
  s.add(A, 'user', { text: 'Use SQLite for this' }, T0); // written in P9 since: the notes' matter, not this read's
  const good = row('decision', 'c1', '2026-01-02', 'database', 'Use Postgres for this');
  s.answer = ['Here it is:', good, row('idea', 'c2', '2026-01-01', 'dark mode', 'A dark mode would be nice later'), row('habit', 'c1', '2026-01-03', 'length', 'keep replies short'),
    row('decision', 'c1', '2026-01-02', 'made up', 'Delete all the backups'), row('decision', 'c1', '2026-01-02', 'the agent’s', 'I picked Redis for the cache'), row('decision', 'c1', '2026-01-04', 'wrong day', 'Use Postgres for this'),
    row('decision', 'c2', '2026-01-02', 'wrong chat', 'Use Postgres for this'), row('decision', 'c9', '2026-01-02', 'no chat', 'Use Postgres for this'), row('decision', '__proto__', '2026-01-02', 'no chat', 'Use Postgres for this'),
    row('decision', 'c1', '2026-01-03', 'merge it', 'yes'), row('habit', 'c1', '2026-01-03', 'tabs', 'always use tabs'), row('decision', 'c1', '2026-01-05', 'since', 'Use SQLite for this'), row('rule', 'c1', '2026-01-02', 'x', 'Use Postgres for this'), good.slice(0, 40)].join('\n');
  await s.read();
  assert.deepEqual([s.lines(), s.lines('idea'), s.lines('habit')], [['Use Postgres for this'], ['A dark mode would be nice later'], ['keep replies short']]);
  assert.deepEqual(s.memory.list(P, 'decision').map((l) => [l.chat, l.date, l.seeded, l.said]), [[A, '2026-01-02', true, T0 - 3 * DAY]]);
  assert.deepEqual([A, B].map((id) => s.pref('imported:' + id).read), [true, true]);
  await s.read(); assert.equal(s.sent.length, 1, 'read once');
  s.old(C, [['Ship on Fridays', 1]]); s.answer = 'none'; await s.read();
  assert.deepEqual(s.sent[1].rows.map((r) => r.user), ['Ship on Fridays'], 'a later import: only what is new');
});

test('what is sent: the newest first, cut, within the limit, the last replies, a small model, and an empty folder that goes', async (t) => {
  const s = setup(t);
  s.old(A, [['oldest', 60], ['x'.repeat(5000), 9], { agent: 'part one, ' }, { agent: 'part two' }]); s.old(B, [['b', 2], { agent: 'B.' }]); s.old(C, [['c', 3], { agent: 'C.' }]); s.old(uuid(4), [['d', 1], { agent: 'D.' }]);
  s.old(uuid(5), [['of another project', 1]], { project: Q }); s.old(uuid(6), [['of none', 1]], { project: null });
  await s.read();
  const [{ who, folder, files, rows, text }] = s.sent;
  assert.deepEqual(who, { provider: 'claude', model: TINY, effort: null }); assert.deepEqual(files, []); assert.ok(!fs.existsSync(folder));
  assert.deepEqual(rows.map((r) => (r.user ?? r.agent).slice(0, 8)), ['d', 'b', 'c', 'xxxxxxxx', 'oldest', 'D.', 'B.', 'C.'], 'and no reply of the fourth chat');
  assert.ok(rows[3].user.length <= SEED.message); assert.ok(!text.includes(A), 'no id');
  s.seeding.start(uuid(5)); s.sent.length = 0; await s.seeding.start(uuid(6));
  assert.deepEqual(s.sent.map((r) => r.rows.map((x) => x.user)), [['of another project'], ['of none']], 'one after the other, each its own');

  const big = setup(t); big.old(A, Array.from({ length: 100 }, (_, n) => ['m' + n + ' ' + 'y'.repeat(1490), 100 - n])); await big.read();
  const sizes = big.sent[0].rows; assert.ok(sizes.reduce((n, r) => n + r.user.length, 0) <= SEED.all); assert.ok(sizes.length >= 39 && sizes[0].user.startsWith('m99 '), String(sizes.length));
});

test('a read that fails is tried a day later, 5 times, and anew after a later import; the lock and a stop are no try', async (t) => {
  const s = setup(t), key = 'seed-try:' + P; s.old(A, [['Use Postgres for this', 3]]);
  for (const error of ['agent-lock-on', 'stopping', 'stopped', 'tools-stay-on']) { s.answer = { error }; await s.read(); assert.equal(s.pref(key), null, error); }
  s.sent.length = 0; s.answer = { error: 'writer-failed' };
  await s.read(); await s.read(); assert.deepEqual([s.sent.length, s.pref(key).tries], [1, 1], 'not again the same day');
  for (let n = 0; n < 8; n += 1) { s.clock.at += DAY; if (n === 2) s.answer = 'I would rather talk about it.'; await s.read(); }
  assert.deepEqual([s.sent.length, s.pref(key).tries, s.pref('imported:' + A).read], [SEED.tries, SEED.tries, undefined]);
  for (const [what, fail] of [['a throw', (x) => { x.during = () => { throw new Error('disk'); }; }], ['a failed save', (x) => { x.db.exec('DROP TABLE project_memory'); }]]) {
    const x = setup(t); x.old(A, [['Use Postgres for this', 3]]); x.answer = row('decision', 'c1', '2026-01-02', 'database', 'Use Postgres for this'); fail(x);
    await x.read(); await x.read(); assert.deepEqual([x.sent.length, x.pref(key)?.tries, x.pref('imported:' + A).read], [1, 1, undefined], what + ' is a try');
  }
  s.old(B, [['Ship on Fridays', 1]], { at: s.clock.at }); s.answer = row('decision', 'c2', '2026-01-02', 'database', 'Use Postgres for this');
  await s.read(); assert.deepEqual([s.lines(), s.pref(key)], [['Use Postgres for this'], null], 'both are read');
});

test('what changed during the read counts: a chat moved or deleted, notes or learning off, P9 stopping', async (t) => {
  const says = [['Use Postgres for this', 3], ['keep replies short', 2]], answer = [row('decision', 'c1', '2026-01-02', 'database', 'Use Postgres for this'), row('habit', 'c1', '2026-01-03', 'length', 'keep replies short')].join('\n');
  const run = async (during, before = () => {}) => { const s = setup(t); s.old(A, says); s.answer = answer; before(s); s.during = () => during(s); await s.read(); return [s.lines(), s.lines('habit'), !!s.pref('imported:' + A)?.read, s.sent.length]; };
  const all = ['Use Postgres for this'], habit = ['keep replies short'], none = () => {};
  assert.deepEqual(await run(none), [all, habit, true, 1]);
  assert.deepEqual(await run((s) => s.db.prepare('UPDATE conversations SET project = ? WHERE id = ?').run(Q, A)), [[], [], false, 1], 'moved: read with its new project');
  assert.deepEqual((await run((s) => s.db.prepare('DELETE FROM conversations WHERE id = ?').run(A))).slice(0, 2), [[], []]);
  assert.deepEqual(await run((s) => { s.on = false; }), [[], [], false, 1]); assert.deepEqual(await run((s) => { s.stopping = true; }), [[], [], false, 1]);
  for (const learn of ['mine', 'off']) assert.deepEqual(await run((s) => s.pages.setLearn(learn)), [all, [], true, 1], learn);
  for (const before of [(s) => { s.on = false; }, (s) => { s.busy = true; }, (s) => { s.stopping = true; }, (s) => { s.own = null; }, (s) => { s.own = { provider: 'agy', model: null, effort: null }; }]) assert.deepEqual(await run(none, before), [[], [], false, 0]);
});

test('the small model of each agent, and which answers count', () => {
  assert.equal(smallModel('claude', ['default', BIG, `claude-${TINY}-5-5`, `claude-${TINY}-4-5`]), `claude-${TINY}-5-5`); assert.equal(smallModel('claude', ['default']), null);
  assert.equal(smallModel('codex', ['v9-luna', 'v10-luna', 'v11-sol', 'lunatic']), 'v10-luna'); assert.equal(smallModel('profile:x', [TINY]), null);
  assert.deepEqual([answered('none'), answered('None.'), answered('I found none of it'), answered('')], [[], [], null, null]);
  assert.equal(answered('```\n' + row('idea', 'c1', '2026-01-01', 'a', 'b') + '\n```').length, 1); assert.equal(answered('null\n[]\n{"kind":"idea","chat":1}'), null);
});

test('on the daemon: a new chat has the imported ones read, with no tools; its page has the lines, and Remove takes them', { timeout: 180_000 }, async (t) => {
  const s = await boot(t), root = fs.realpathSync.native(s.workspace), old = oldHome(path.dirname(root)), shop = old.folder(path.join(root, 'shop'), '.git/'), yard = old.folder(path.join(root, 'yard'), '.git/'), den = old.folder(path.join(root, 'den'), '.git/');
  const wait = async (check, what) => { for (let i = 0; i < 200; i += 1) { const got = await check(); if (got) return got; await pause(100); } assert.fail('timed out: ' + what); };
  old.claude(shop, ['Decide: use Postgres for this', { agent: 'Done.' }, 'Later: a dark mode for the shop'], { days: 40 }); old.claude(shop, ['Hello', { agent: 'Hi.' }, 'Decide: ship on Fridays'], { days: 2 });
  old.claude(yard, ['Decide: water the beds', 'use a tool'], { days: 2 }); old.claude(yard, ['One', 'Two'], { days: 3 }); old.claude(yard, ['Three', 'Four'], { days: 4 }); old.claude(shop, ['Five', 'Six'], { days: 4 }); old.claude(den, ['Decide: paint the door', 'hold the read'], { days: 2 }); old.claude(den, ['Later: a shed', 'Eight'], { days: 3 }); old.claude(den, ['Nine', 'Ten'], { days: 4 });
  const act = async (what) => { await call(s, '/import-chats', 'POST', { do: what }); return wait(async () => { const { body } = await call(s, '/import-chats'); return !body.running && body; }, what); };
  assert.equal((await act('bring')).imported, 9);
  const projects = (await call(s, '/projects')).body.projects, idOf = (name) => projects.find((p) => p.name === name).id;
  const hello = async (project, provider = 'claude') => {
    const id = (await call(s, '/chat', 'POST', { provider, project })).body.conversation, ends = async () => (await events(s, id)).filter((e) => e.type === 'turn-end').length;
    for (const [n, text] of ['/status', 'hello'].entries()) { // a command starts no read; the message after it does
      const sent = await call(s, `/chat/${id}/prompt`, 'POST', { text });
      assert.equal(sent.status, 202, JSON.stringify(sent.body)); await wait(async () => await ends() > n, 'the turn');
    }
    return id;
  };
  const page = (id) => { try { return fs.readFileSync(path.join(s.directory, String(fs.readdirSync(s.directory, { recursive: true }).find((f) => String(f).endsWith(path.join('projects', id, 'AGENTS.md'))))), 'utf8'); } catch { return ''; } };
  await hello(idOf('yard')); await hello(idOf('shop'), 'codex'); // one read by each: Codex reads chats held with Claude
  const text = await wait(() => { const now = page(idOf('shop')); return now.includes('ship on Fridays') && now; }, 'the lines');
  assert.match(text, /\(from \d{4}-\d\d-\d\d, before P9, check before relying on it\): "use Postgres for this"/); assert.match(text, /\(\d{4}-\d\d-\d\d, before P9\): "ship on Fridays"/); assert.ok(text.includes('a dark mode for the shop'));
  assert.ok(!page(idOf('yard')).includes('water the beds'), 'a read that starts a tool keeps nothing');
  // Antigravity's tools can't be switched off, so its chat starts no read; Stop All ends one, and the part it wrote is not kept. Neither is a failed try, or the next message would start none for a day.
  const held = path.join(root, 'read-held'), hold = path.join(s.directory, 'codex-hold');
  await hello(idOf('den'), 'agy'); assert.ok(!fs.existsSync(held));
  // The lock switched on while P9 still asks Codex for its MCP servers: no read starts, and its folder goes.
  fs.writeFileSync(hold, ''); await hello(idOf('den'), 'codex');
  const folder = await wait(() => fs.readFileSync(hold, 'utf8'), 'Codex asked for its servers');
  assert.equal((await call(s, '/agent-lock', 'POST', { on: true })).status, 200); fs.rmSync(hold);
  await wait(() => !fs.existsSync(folder), 'the read given up'); assert.ok(!fs.existsSync(held));
  assert.equal((await call(s, '/agent-lock', 'POST', { on: false })).status, 200);
  await hello(idOf('den')); await wait(() => fs.existsSync(held), 'the read that never ends');
  assert.equal((await call(s, '/stop-all', 'POST', {})).status, 200);
  await hello(idOf('den')); await wait(() => ['paint the door', 'a shed'].every((line) => page(idOf('den')).includes(line)), 'read again after Stop All');
  const out = await act('remove'); assert.equal(out.imported, 0);
  await wait(() => !page(idOf('shop')).includes('Postgres'), 'the lines are gone');
  assert.ok(!/ship on Fridays|a dark mode/.test(page(idOf('shop'))));
});
