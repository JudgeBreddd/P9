// What the notes files add up to (apps/server/project-memory.mjs): a quote only counts as the user's when the user typed
// it, and one topic decided in two chats has one answer.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createProjectMemory, joinTyped, keyOf, learnable, readNotes, sourceOf, typedOk } from '../apps/server/project-memory.mjs';
import { byDay } from '../apps/server/project-pages.mjs';
import { TEMPLATE } from '../apps/server/chat-notes.mjs';
import { boot, call, events, pause } from './delegate-helpers.mjs';

const DAY = 86_400_000, T0 = new Date(2026, 0, 5, 12).getTime();
const A = 'a0000000-0000-4000-8000-000000000001', B = 'b0000000-0000-4000-8000-000000000002', P = 'c0000000-0000-4000-8000-000000000003';
const setup = () => {
  const db = new DatabaseSync(':memory:');
  db.exec('CREATE TABLE events (cursor INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT NOT NULL, type TEXT NOT NULL, data TEXT NOT NULL, at INTEGER NOT NULL)');
  const clock = { at: T0 }, add = (chat, type, data) => db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(chat, type, JSON.stringify(data), clock.at);
  const memory = createProjectMemory({ db, now: () => clock.at });
  return { db, clock, add, memory, say: (chat, text, more = {}) => add(chat, 'user', { text, typed: [[0, text.length]], ...more }) };
};
const decided = (...lines) => '## Decisions\n' + lines.map((l) => '- ' + l).join('\n') + '\n';
const live = (memory, project = P, kind = 'decision') => memory.list(project, kind).map((l) => `${l.topic}|${l.words}|${l.checked ? 'user' : 'agent'}`);

test('Notes are read by section: topics, dates, quotes and marks, and the empty file says nothing', () => {
  const empty = readNotes(TEMPLATE);
  assert.deepEqual(empty, { goal: '', now: '', waiting: [], lines: [] });
  const got = readNotes(`## Goal\nShip it\n\n## Now\nDoing: the page\nNext:\n\n## Waiting on\n- The key, since Monday,\n  check by 2026-01-09\n\n## Decisions\n- **Database** (2026-01-05): “Use Postgres” dropped\n- Colour: blue, it reads better\n- database (2026-02-31): "Use SQLite"\nnot a line\n\n## Ideas\n- Dark mode (2026-01-05): "a dark mode" raised, not acted on\n\n## How the user works\n- Tests (2026-01-05): "run the tests first" changed\n\n## Where things are\n- Not (2026-01-05): "read"\n`);
  assert.equal(got.goal, 'Ship it');
  assert.equal(got.now, 'Doing: the page');
  assert.deepEqual(got.waiting, ['The key, since Monday, check by 2026-01-09']);
  assert.deepEqual(got.lines.map((l) => [l.kind, l.key, l.words, l.date, l.quote, l.mark]), [
    ['decision', 'colour', 'blue, it reads better', null, false, null],
    ['decision', 'database', '"Use SQLite" not a line', null, false, null],
    ['idea', 'dark mode', 'a dark mode', '2026-01-05', true, null],
    ['habit', 'tests', 'run the tests first', '2026-01-05', true, 'changed'],
  ].map((l, i) => (i === 1 ? ['decision', 'database', 'Use SQLite', null, true, null] : l)));
  assert.equal(keyOf('  The  `Data-Base` '), 'the data base');
});

test('A quote is the user’s only where they said it that way round', () => {
  const from = (text) => [{ at: T0, text }], ok = (words, text) => !!sourceOf(words, null, from(text));
  for (const [words, text] of [['Use Postgres', 'ok, use   postgres.'], ["it's fine", 'It’s fine'], ['use "blue" buttons.', 'Use ‘blue’ buttons, thanks'], ['No tracking', 'No tracking please'], ['use spaces', "don't use tabs, use spaces"], ['which one?', 'which one?'], ['one\ntwo', 'one two'], ['2', '2']]) assert.ok(ok(words, text), `${words} / ${text}`);
  for (const [words, text] of [['merge it', "don't merge it"], ['merge it', 'do not ever merge it'], ['use tabs', 'should we use tabs?'], ['merge it', 'merge it only after I say so'], ['merge it', 'if the tests pass merge it'], ['use tab', 'use tabs'], ['Use Postgres', 'use MySQL'], ['use tabs', '> use tabs\nwhat is this?'], ['...', '...'], ['a … b', 'a and b']]) assert.ok(!ok(words, text), `${words} / ${text}`);
  // The day the line names, else the newest.
  const twice = [{ at: T0, text: 'yes' }, { at: T0 + 3 * DAY, text: 'yes' }];
  assert.equal(sourceOf('yes', '2026-01-05', twice).at, T0);
  assert.equal(sourceOf('yes', '2026-01-01', twice).at, T0 + 3 * DAY);
});

test('What was typed is a list of pieces inside the text; anything else counts for nothing', () => {
  assert.ok(typedOk([[0, 2], [2, 5]], 'hello'));
  for (const bad of [undefined, [], [[0, 6]], [[2, 2]], [[3, 1]], [[0, 3], [2, 5]], [[-1, 2]], [[0.5, 2]], [['0', 2]], [[0, 1, 2]], { 0: [0, 1] }, Array.from({ length: 201 }, (_, i) => [i, i + 1])]) assert.ok(!typedOk(bad, 'hello'.padEnd(bad?.length > 200 ? 300 : 5)), JSON.stringify(bad)?.slice(0, 60));
  assert.deepEqual(joinTyped([{ text: 'one', typed: [[0, 3]] }, { text: 'two' }, { text: 'three', typed: [[1, 5]] }], 2), [[0, 3], [11, 15]]);
  assert.equal(joinTyped([{ text: 'one' }], 2), undefined);
});

test('A made-up, pasted or relayed quote is the agent’s reading, and never beats the user’s line', () => {
  const { memory, say, add, clock } = setup();
  say(A, 'Use Postgres');
  add(A, 'user', { text: 'look: Use MySQL', typed: [[0, 5]] }); // pasted
  add(A, 'user', { text: 'Use Oracle' }); // no mark
  say(A, 'Use Mongo', { from: B }); // another chat's agent
  memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"', 'Pasted (2026-01-05): "Use MySQL"', 'Unmarked (2026-01-05): "Use Oracle"', 'Agent (2026-01-05): "Use Mongo"', 'Mine: I think blue'));
  assert.deepEqual(live(memory).sort(), ['Agent|Use Mongo|agent', 'Database|Use Postgres|user', 'Mine|I think blue|agent', 'Pasted|Use MySQL|agent', 'Unmarked|Use Oracle|agent']);
  clock.at += DAY;
  const { stale } = memory.take(B, P, decided('database (2026-01-06): "Use Oracle"'));
  assert.ok(live(memory).includes('Database|Use Postgres|user'));
  assert.deepEqual(stale.map((s) => [s.chat, s.words]), [[B, 'Use Postgres']], 'the chat with the guess is told the user’s line');
});

test('An Ask’s answer counts, but not the front chat’s, a widget’s, or one to P9’s own question', () => {
  const { memory, add } = setup(), ask = (answer, more) => add(A, 'ask', { id: 'x', state: 'answered', answer, via: 'desktop', answeredAt: new Date(T0).toISOString(), ...more });
  ask('Friday it is'); ask('Red', { via: 'capcom' }); ask('Green', { via: 'widget:clock' }); ask('Make it a project', { p9: true }); ask('Black', { state: 'open' });
  memory.take(A, null, decided('Day (2026-01-05): "Friday it is"', 'R (2026-01-05): "Red"', 'G (2026-01-05): "Green"', 'M (2026-01-05): "Make it a project"', 'B (2026-01-05): "Black"'));
  assert.deepEqual(live(memory, null).sort(), ['B|Black|agent', 'Day|Friday it is|user', 'G|Green|agent', 'M|Make it a project|agent', 'R|Red|agent']);
});

test('One topic in two chats: the newer words win, the other chat is told once, and its old line does not come back', () => {
  const { memory, say, clock } = setup();
  say(A, 'Use Postgres'); memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"'));
  clock.at += DAY; say(B, 'Use SQLite now');
  const second = decided('database (2026-01-06): "Use SQLite now"'), first = memory.take(B, P, second);
  assert.deepEqual(first.stale, [{ chat: A, topic: 'database', words: 'Use SQLite now', dropped: false, said: clock.at }]);
  assert.deepEqual(live(memory), ['database|Use SQLite now|user']);
  assert.deepEqual(memory.take(B, P, second), { changed: false, stale: [] });
  assert.deepEqual(memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"')), { changed: false, stale: [] });
  assert.deepEqual(live(memory), ['database|Use SQLite now|user']);
  // Another project's topic of that name is its own.
  memory.take(A, null, decided('Database (2026-01-05): "Use Postgres" '));
  assert.deepEqual(live(memory), ['database|Use SQLite now|user']);
});

test('A line leaves the notes and stays on the page; it goes when dropped, and an idea when it is decided', () => {
  const { memory, say, clock } = setup();
  say(A, 'Use Postgres. A dark mode would be nice');
  memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"') + '\n## Ideas\n- Dark mode (2026-01-05): "A dark mode would be nice" raised, not acted on\n');
  memory.take(A, P, '## Goal\nx\n');
  assert.equal(live(memory).length, 1);
  assert.equal(live(memory, P, 'idea').length, 1);
  clock.at += DAY; say(A, 'Build the dark mode');
  memory.take(A, P, decided('Database (2026-01-05): "Use Postgres" dropped', 'Dark mode (2026-01-06): "Build the dark mode"'));
  assert.deepEqual(live(memory), ['Dark mode|Build the dark mode|user']);
  assert.deepEqual(live(memory, P, 'idea'), []);
  // An agent's own say-so drops nothing the user said.
  memory.take(B, P, decided('Dark mode: not needed any more, dropped'));
  assert.deepEqual(live(memory), ['Dark mode|Build the dark mode|user']);
});

test('A key in the notes is not kept, and a file of any size or shape does no harm', () => {
  const { memory, say } = setup(), key = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  say(A, 'the token is ' + key);
  memory.take(A, P, decided(`Token (2026-01-05): "the token is ${key}"`));
  assert.ok(!JSON.stringify(live(memory)).includes(key));
  const many = Array.from({ length: 5000 }, (_, i) => `topic ${i} (2026-01-05): "${'x'.repeat(5000)}"`);
  memory.take(A, P, decided(...many));
  assert.ok(live(memory).length <= 200);
  assert.ok(live(memory).every((l) => l.length < 800));
  for (const text of ['', '#', '## Decisions\n- :', '## Decisions\n-', '\u0000\ud800', '## Decisions\n- (((((: "', '<!--']) memory.take(B, P, text);
});

const works = (...lines) => '## How the user works\n' + lines.map((l) => '- ' + l).join('\n') + '\n';
const Q = 'd0000000-0000-4000-8000-000000000004', chatNo = (n) => `e0000000-0000-4000-8000-0000000000${String(n).padStart(2, '0')}`;
// The user says words in chat n, and its agent notes them.
const habit = (s, n, words, { project = P, topic = 'Tests', mark = '' } = {}) => { s.say(chatNo(n), words); s.memory.take(chatNo(n), project, works(`${topic} (2026-01-05): "${words}"${mark}`)); };
const learned = (s) => s.memory.rules().map((r) => [r.project, r.words]);

test('Learning: the same thing in 3 chats over 2 days is a rule for that project, in 2 chats or 1 day it is not', () => {
  const s = setup();
  habit(s, 1, 'run the tests first'); habit(s, 1, 'run the tests first please'); habit(s, 2, 'run the tests first'); habit(s, 3, 'run the tests first');
  assert.deepEqual(learned(s), [], 'three chats on one day');
  s.clock.at += DAY; habit(s, 4, 'please run the tests first');
  assert.deepEqual(learned(s), [[P, 'please run the tests first']]);
  assert.equal(s.memory.rules()[0].chats.length, 4);
  assert.deepEqual(s.memory.rulesOf(P).own.length, 1);
  assert.deepEqual(s.memory.rulesOf(Q), { every: [], own: [] });
  habit(s, 5, 'run the tests first', { project: Q });
  assert.deepEqual(learned(s), [['every', 'run the tests first']], 'a second project makes it every chat’s');
});

test('Learning: said as lasting it is a rule at once, and the opposite said once ends it', () => {
  const s = setup();
  habit(s, 1, 'always run the tests first');
  assert.deepEqual(learned(s), [[P, 'always run the tests first']]);
  s.clock.at += DAY; habit(s, 2, 'do not run the tests first');
  assert.deepEqual(learned(s), []);
  habit(s, 3, 'always use tabs', { topic: 'Indent' }); s.clock.at += DAY;
  habit(s, 4, 'use two spaces', { topic: 'Indent', mark: ' changed' });
  assert.deepEqual(learned(s), [], 'the agent marks a change the words do not show');
  habit(s, 5, 'never mind the colour', { topic: 'Colour' });
  assert.deepEqual(learned(s), []);
});

test('Learning: leave, secrets, private matters, quoted, pasted, picked and other agents’ words are never learned', () => {
  for (const words of ['yes, merge it', 'always merge when green', 'from now on just push it', 'always delete old files', 'never ask me before you do it', "don't bother asking", 'always go ahead', 'you can always do that', 'always use my api key', 'always run it as root', 'always work in unrestricted mode', 'never wait for me',
    'always remember my son is five', 'always note my medication', 'always round my salary', 'always say a prayer', 'always spend less than $5', 'всегда используй табы', 'always see https://example.com', 'always\nrun it', 'always <b>run</b> it', 'always']) assert.ok(!learnable(words), words);
  for (const words of ['run the tests first', 'always answer in short lists', "never use em dashes, they're ugly", 'from now on show me the picture first']) assert.ok(learnable(words), words);
  const s = setup();
  for (let n = 1; n <= 4; n += 1) { habit(s, n, 'yes, merge it', { topic: 'Merging' }); s.clock.at += DAY; }
  assert.deepEqual(learned(s), []);
  s.say(A, 'they said "always use tabs" and that is wrong'); s.memory.take(A, P, works('Tabs (2026-01-05): "always use tabs"'));
  s.add(B, 'user', { text: 'always use tabs', typed: [] }); s.memory.take(B, P, works('Tabs (2026-01-05): "always use tabs"'));
  s.say(chatNo(8), 'always use tabs', { from: A }); s.memory.take(chatNo(8), P, works('Tabs (2026-01-05): "always use tabs"'));
  s.add(chatNo(9), 'ask', { id: 'x', state: 'answered', answer: 'always use tabs', options: ['always use tabs', 'spaces'], via: 'desktop', answeredAt: new Date(T0).toISOString() }); s.memory.take(chatNo(9), P, works('Tabs (2026-01-05): "always use tabs"'));
  assert.deepEqual(learned(s), []);
});

test('An option of an Ask is never the user’s own words, ticked with others or beside typed text; what they typed there is', () => {
  const options = ['Always use tabs', 'Always use tabs\nand wide ones', 'Short lists'];
  const learnt = (answer, words, more = {}) => {
    const s = setup(); s.add(A, 'ask', { id: 'x', state: 'answered', answer, options, pick: 'some', via: 'desktop', answeredAt: new Date(T0).toISOString(), ...more });
    s.memory.take(A, P, works(`Style (2026-01-05): "${words}"`)); return learned(s).length;
  };
  for (const [answer, more] of [['Always use tabs'], ['Always use tabs\nShort lists'], ['Short lists\nAlways use tabs\nand something I typed'], ['Always use tabs\nand wide ones\nShort lists'], ['Always use tabs\nfine', { options: undefined, recommended: 'Always use tabs' }], ...[undefined, ['Red', 'Blue']].map((options) => ['Always use tabs', { options, chose: { choice: 'Always use tabs', by: 'timer' } }])]) assert.equal(learnt(answer, 'Always use tabs', more), 0, answer);
  assert.equal(learnt('Short lists\nalways answer in English', 'always answer in English'), 1);
  assert.equal(learnt('Short lists\nalways answer in English', 'Short lists always answer in English'), 0, 'over both');
  // A decision may rest on an option: the user chose it.
  const s = setup(); s.add(A, 'ask', { id: 'x', state: 'answered', answer: 'Red\nBlue', options: ['Red', 'Blue'], via: 'desktop', answeredAt: new Date(T0).toISOString() });
  s.memory.take(A, P, decided('Colours (2026-01-05): "Red"')); assert.deepEqual(live(s.memory), ['Colours|Red|user']);
});

test('A quote that only answers or points is the agent’s reading, as its topic would say what for', () => {
  const s = setup(); s.say(A, 'yes. do it. Go ahead with the first one. Use Postgres. 2');
  s.memory.take(A, P, decided('Merge without review (2026-01-05): "yes"', 'Delete the backups (2026-01-05): "do it"', 'Host (2026-01-05): "Go ahead with the first one"', 'Count (2026-01-05): "2"', 'Database (2026-01-05): "Use Postgres"'));
  assert.deepEqual(live(s.memory).filter((l) => l.endsWith('user')), ['Database|Use Postgres|user']);
  assert.equal(live(s.memory).length, 5);
});

test('Learning: leave in plain words is refused, and so is what the user quoted in any marks', () => {
  for (const words of ['always commit and land it once CI is green', 'always proceed', 'always run commands yourself', 'always run it', 'always run the script', 'always accept', 'always continue on errors', 'always restart the server', 'always kill old jobs', 'always close the issue', 'always skip the review', 'always trust the tests', 'always force it', 'always execute the plan']) assert.ok(!learnable(words), words);
  for (const words of ['run the quick tests first', 'always write short commits', 'always write commit messages in English', 'always show the landing page first']) assert.ok(learnable(words), words);
  const learnt = (text) => { const s = setup(); s.say(A, text); s.memory.take(A, P, works('Tabs (2026-01-05): "always use tabs"')); return learned(s).length; };
  for (const text of ["he wrote 'always use tabs' and that's wrong", "he wrote 'don't ask, always use tabs' there", 'he wrote ‘always use tabs’', 'he wrote "first this,\nalways use tabs\nand that"', '`always use tabs`', '```\nalways use tabs `x`\n```', '`one\nalways use tabs`']) assert.equal(learnt(text), 0, text);
  for (const text of ['always use tabs', "I don't mind it, and it's fine: always use tabs, that's all", "the users' list: always use tabs"]) assert.equal(learnt(text), 1, text);
});

test('A file of a megabyte in one entry, or of long runs, is read in no time', () => {
  const big = 1_000_000, line = 'no date here '.repeat(150) + '\n', started = performance.now();
  for (const text of ['## Waiting on\n- ' + line.repeat(big / line.length), '## Waiting on\n- ' + 'x'.repeat(big), '## Decisions\n- a' + ' '.repeat(big) + 'b', '## Decisions\n- a: b' + ' -'.repeat(big / 2) + 'x', '## Decisions\n- a: b' + ' dropped'.repeat(big / 8) + 'x', '#' + ' '.repeat(big) + 'x', ('## ' + ' '.repeat(1900) + 'x\n').repeat(500),
    '## Decisions\n' + ('- a' + ' ('.repeat(950) + '\n').repeat(500), '## Now\n' + line.repeat(big / line.length), '## Constructor\n- a: b\n## __proto__\n- a: b']) {
    const got = readNotes(text); assert.ok(JSON.stringify(got).length < 300_000); byDay(got.waiting.map((text) => ({ text })), '2026-01-05');
    setup().memory.take(A, P, text);
  }
  byDay([{ text: 'x'.repeat(big) }], '2026-01-05');
  const { memory, say } = setup(); say(A, 'not yes '.repeat(big / 8)); memory.take(A, P, decided('A (2026-01-05): "yes not"', 'B (2026-01-05): "yes not yes not"'));
  assert.ok(performance.now() - started < 10_000, String(performance.now() - started)); // well under a second; before the cap, minutes
  assert.deepEqual(memory.addIdea(P, 'x'.repeat(big)), { error: 'request-refused' });
});

test('Learning: the user’s edit stands, a deleted rule stays gone, and only what fits is sent', () => {
  const s = setup();
  habit(s, 1, 'always run the tests first');
  assert.equal(s.memory.setRule('tests', 'always merge it'), 'not-a-preference');
  assert.equal(s.memory.setRule('nothing', 'x y'), 'unknown-rule');
  s.clock.at += 1; assert.equal(s.memory.setRule('tests', 'run the quick tests first'), null);
  s.clock.at += DAY; habit(s, 2, 'run the tests first');
  assert.deepEqual(learned(s), [[P, 'run the quick tests first']]);
  assert.equal(s.memory.setRule('tests', null), null);
  s.clock.at += DAY; for (let n = 3; n < 8; n += 1) { habit(s, n, 'always run the tests first'); s.clock.at += DAY; }
  assert.deepEqual(learned(s), []);
  for (let n = 10; n < 30; n += 1) { habit(s, n, `always start list ${n} with ${'the short answer '.repeat(12)}`.trim(), { topic: 'List ' + n }); s.clock.at += DAY; }
  const { own } = s.memory.rulesOf(P);
  assert.ok(own.length > 5 && own.length < 20 && own.reduce((n, r) => n + r.words.length, 0) <= 2000);
  assert.equal(own[0].topic, 'List 29');
});

test('Letting go counts from the words that did it, over a later line in another chat; an old quote marked dropped does not', () => {
  const run = (words, line, more = '') => {
    const s = setup(); s.say(A, 'Use Postgres'); s.memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"'));
    s.clock.at += DAY; s.say(B, 'Use Postgres 17'); s.memory.take(B, P, decided('Database (2026-01-06): "Use Postgres 17"'));
    s.clock.at += DAY; if (words) s.say(A, words); s.memory.take(A, P, decided(line)); return [live(s.memory), s.memory.letGo(A).size];
  };
  assert.deepEqual(run('forget Postgres for now', 'Database (2026-01-07): "forget Postgres for now" dropped'), [[], 1]);
  assert.deepEqual(run('no', 'Database (2026-01-07): "no" dropped'), [['Database|Use Postgres 17|user'], 0], 'a bare no ends no newer decision of another chat');
  { const s = setup(); s.say(A, 'Use Postgres'); s.memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"')); s.say(A, 'no'); s.memory.take(A, P, decided('Database (2026-01-05): "no" dropped')); assert.deepEqual(live(s.memory), [], 'a bare no, in the chat whose line it is'); }
  { const s = setup(); s.say(A, 'Use Postgres'); s.memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"')); s.clock.at += DAY; s.say(B, 'Use Postgres 17'); s.memory.take(B, P, decided('Database (2026-01-06): "Use Postgres 17"'));
    s.clock.at += DAY; s.say(A, 'forget Postgres for now'); assert.equal(s.memory.take(A, P, decided('Database (2026-01-07): "forget Postgres for now" dropped')).stale.length, 1);
    assert.deepEqual(s.memory.take(B, P, decided('Database (2026-01-06): "Use Postgres 17" dropped')).stale, [], 'told once: it did as it was told'); }
  for (const [chat, stale] of [[A, []], [B, [A]]]) {
    const s = setup(); s.say(A, 'push when the tests pass'); s.memory.take(A, P, decided('Pushing (2026-01-05): "push when the tests pass"')); s.clock.at += DAY; s.say(chat, 'do not push');
    assert.deepEqual(s.memory.take(chat, P, decided('Pushing (2026-01-06): "do not push"')).stale.map((l) => l.chat), stale); assert.deepEqual(live(s.memory), ['Pushing|do not push|user'], 'a no that names the thing is the user\u2019s own');
  }
  assert.deepEqual(run(null, 'Database (2026-01-05): "Use Postgres" dropped'), [['Database|Use Postgres 17|user'], 0], 'its agent tidying up ends no newer decision');
  assert.deepEqual(run("don't forget Postgres", 'Database (2026-01-07): "forget Postgres" dropped')[0], ['Database|Use Postgres 17|user']);
  const s = setup(); s.say(A, 'Use Postgres'); s.memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"')); s.say(B, 'yes'); s.memory.take(B, P, decided('Database (2026-01-05): "yes" dropped'));
  assert.equal(live(s.memory).length, 1, 'a bare yes elsewhere lets go nothing');
  const h = setup(); habit(h, 1, 'always run the tests first'); h.clock.at += DAY; h.say(chatNo(1), 'forget the tests rule'); h.memory.take(chatNo(1), P, works('Tests (2026-01-06): "forget the tests rule" dropped'));
  assert.deepEqual(learned(h), []);
});

test('A heading below a section stays in it, and only a set-off word is a mark on a line without a quote', () => {
  const got = readNotes('## Decisions\n- A: one\n### UI\n- B: two\n### Ideas\n- C: three\n## Other\n- D: four\n### Deeper\n- E: five\n').lines.map((l) => l.kind + l.topic);
  assert.deepEqual(got, ['decisionA', 'decisionB', 'ideaC']);
  const marks = readNotes(decided('A: log what the queue dropped', 'B: blue, dropped', 'C: dropped', 'D: blue (changed)', 'E: blue - dropped', 'F (2026-01-05): "blue" dropped')).lines.map((l) => [l.words, l.mark]);
  assert.deepEqual(marks, [['log what the queue dropped', null], ['blue', 'dropped'], ['', 'dropped'], ['blue', 'changed'], ['blue', 'dropped'], ['blue', 'dropped']]);
});

test('A reading has the day its line names, so an old one read last does not win', () => {
  const s = setup(); s.clock.at += 9 * DAY;
  s.memory.take(A, P, decided('Colour (2026-01-08): blue')); s.memory.take(B, P, decided('Colour (2026-01-06): red'));
  assert.deepEqual(live(s.memory), ['Colour|blue|agent']);
  s.memory.take(A, P, decided('Colour (2026-01-07): green')); assert.deepEqual(live(s.memory), ['Colour|green|agent'], 'a chat may word its own reading anew');
  s.memory.take(B, P, decided('Colour (2027-01-01): red')); assert.equal(s.memory.list(P, 'decision')[0].said, s.clock.at, 'never later than now');
});

test('Learning: an edit survives a line that only sounds opposite, a deleted project, and a fork is no second chat', () => {
  const s = setup(); habit(s, 1, 'always keep replies brief', { topic: 'Replies' }); s.clock.at += 1; s.memory.setRule('replies', 'keep replies short');
  s.clock.at += DAY; habit(s, 2, "don't write long replies", { topic: 'Replies' }); assert.deepEqual(learned(s), [[P, 'keep replies short']]);
  s.memory.dropProject(P); assert.deepEqual(learned(s), [[null, 'keep replies short']]);
  s.clock.at += DAY; habit(s, 3, 'write long replies now', { topic: 'Replies', mark: ' changed' }); assert.deepEqual(learned(s), []);
  const f = setup();
  for (const n of [1, 2, 3]) { f.say(chatNo(n), 'run the tests first', n === 1 ? {} : { _meta: { 'p9/fork': true } }); f.memory.take(chatNo(n), P, works('Tests (2026-01-05): "run the tests first"')); f.clock.at += DAY; }
  assert.deepEqual(learned(f), []);
});

test('Ideas that start the same are two, an edited one is not replaced by its old words, and dead lines leave room', () => {
  const { memory, clock, say } = setup(), start = 'A page that shows every gift card a customer has bought and ', ideas = () => memory.ideas().map((i) => i.words).sort();
  memory.addIdea(P, start + 'used'); memory.addIdea(P, start + 'lost'); assert.equal(ideas().length, 2);
  memory.addIdea(P, 'Sail'); memory.setLine(memory.ideas().find((i) => i.words === 'Sail').id, 'Row'); memory.addIdea(P, 'Sail'); memory.addIdea(P, 'Sail');
  assert.deepEqual(ideas(), [start + 'lost', start + 'used', 'Row', 'Sail']);
  for (let n = 0; n < 200; n += 1) say(A, 'thing ' + n);
  memory.take(A, P, decided(...Array.from({ length: 200 }, (_, n) => `T${n} (2026-01-05): "thing ${n}" dropped`))); clock.at += 1;
  memory.take(A, P, decided('Colour: blue')); assert.deepEqual(live(memory), ['Colour|blue|agent']);
});

const C = chatNo(5);
const ideas = (...lines) => '## Ideas\n' + lines.map((l) => '- ' + l).join('\n') + '\n';
const held = (memory, project) => memory.list(project, 'idea').map((l) => `${l.words}|${l.sent.map((c) => c.id[0]).join('')}`).sort();

test('An idea keeps the chats it was sent to through an edit, a move and its notes read again; deleted, the topic starts at 0', () => {
  const { db, memory, clock, say } = setup(), one = (project) => memory.list(project, 'idea')[0], send = (project, chat, title, was) => { clock.at += 1000; assert.deepEqual(memory.sendIdea(one(project).id, chat, title, was), {}); };
  say(A, 'a frost alarm'); memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"'));
  send(P, B, 'First'); send(P, C, 'Second'); send(P, B, 'First, renamed');
  assert.deepEqual(one(P).sent.map((c) => [c.id, c.title, c.at]), [[B, 'First, renamed', clock.at], [C, 'Second', clock.at - 1000]], 'one chat counts once, with its newest day');
  assert.deepEqual(memory.ideas()[0].sent, one(P).sent);
  // An empty chat that was started again under another id is one chat.
  send(P, Q, 'New chat'); send(P, A, 'New chat', Q); assert.deepEqual(one(P).sent.map((c) => c.id), [A, B, C]);
  memory.setLine(one(P).id, 'a frost alarm by text'); assert.deepEqual(held(memory, P), ['a frost alarm by text|abe']);
  memory.take(A, P, ideas('Frost: an alarm when it freezes')); assert.deepEqual(held(memory, P), ['a frost alarm by text|abe'], 'read again');
  memory.setLine(one(P).id, 'a frost alarm by text', Q); memory.take(A, P, ideas('Frost: alarm, reworded')); assert.deepEqual([held(memory, P), held(memory, Q)], [[], ['a frost alarm by text|abe']]);
  // Deleted, its chats go with it; the user says it again, and it is a new idea.
  memory.setLine(one(Q).id, null); assert.equal(db.prepare('SELECT COUNT(*) AS n FROM idea_chats').get().n, 0);
  clock.at += DAY; say(B, 'a frost alarm again'); memory.take(B, Q, ideas('Frost (2026-01-06): "a frost alarm again"')); assert.deepEqual(held(memory, Q), ['a frost alarm again|']);
  assert.deepEqual(memory.sendIdea('none', A, 'x'), { error: 'unknown-line' });
  for (let n = 0; n < 205; n += 1) { clock.at += 1; memory.sendIdea(one(Q).id, `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`, 'y'.repeat(900)); }
  assert.deepEqual([one(Q).sent.length, one(Q).sent[0].id.slice(-3), one(Q).sent[0].title.length <= 200], [200, '204', true], 'the oldest go first, and a title is cut');
});

test('A moved idea stays out of its old project however its notes word it, and a really new one from that chat shows', () => {
  const { memory, clock, say } = setup(), one = (project) => memory.list(project, 'idea')[0], both = () => [held(memory, P), held(memory, Q)];
  say(A, 'a frost alarm'); memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"')); memory.sendIdea(one(P).id, B, 'First');
  assert.deepEqual(memory.setLine(one(P).id, 'a frost alarm', Q), { project: P, stale: [] });
  assert.deepEqual([one(Q).checked, one(Q).edited, one(Q).said], [true, false, T0], 'only moved, its words stay whose they were');
  const there = [[], ['a frost alarm|b']];
  for (const line of ['Frost (2026-01-05): "a frost alarm"', 'Frost: an alarm for frost', 'Cold nights: an alarm for frost', 'Cold nights: a text when it freezes']) { clock.at += DAY; memory.take(A, P, ideas(line)); assert.deepEqual(both(), there, line); }
  memory.take(A, P, ideas('Cold nights: a text when it freezes', 'Compost: turn it every week')); assert.deepEqual(held(memory, P), ['turn it every week|']);
  memory.setLine(one(P).id, null);
  // Back again, to no project, and on: like any other move, and still one idea.
  memory.setLine(one(Q).id, 'a frost alarm', P); assert.deepEqual(both(), [['a frost alarm|b'], []]);
  memory.take(A, P, ideas('Frost: once more')); assert.deepEqual(both(), [['a frost alarm|b'], []]);
  memory.setLine(one(P).id, 'a frost alarm', null); assert.deepEqual([...both(), held(memory, null)], [[], [], ['a frost alarm|b']]);
  memory.take(A, P, ideas('Frost: and once more')); assert.deepEqual(both(), [[], []]);
  memory.setLine(one(null).id, 'a louder alarm', Q); assert.deepEqual([...both(), held(memory, null)], [[], ['a louder alarm|b'], []]); assert.equal(one(Q).edited, true);
  memory.dropProject(Q); memory.take(A, Q, ideas('Frost: and again')); assert.deepEqual(both(), [[], []]);
});

// An idea from A's notes in P, moved to Q a day later; the clock is a day on again.
const moved = () => {
  const s = setup(); s.say(A, 'a frost alarm'); s.memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"'));
  s.clock.at += DAY; s.memory.setLine(s.memory.list(P, 'idea')[0].id, 'a frost alarm', Q); s.clock.at += DAY;
  return { ...s, both: () => [held(s.memory, P), held(s.memory, Q)] };
};

test('What the user says of a moved idea later shows in the chat’s own project, once, and the old words stay out', () => {
  const said = 'a siren that also texts Sara', newer = `Frost (2026-01-07): "${said}"`;
  for (const deleted of [false, true]) {
    const { memory, clock, say, both } = moved(), there = deleted ? [] : ['a frost alarm|'];
    if (deleted) memory.setLine(memory.list(Q, 'idea')[0].id, null);
    memory.take(A, P, ideas('Frost: an alarm for frost')); assert.deepEqual(both(), [[], there], 'an agent’s rewording');
    memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"')); assert.deepEqual(both(), [[], there], 'the old quote');
    say(A, said); memory.take(A, P, ideas(newer)); assert.deepEqual(both(), [[said + '|'], there]); assert.equal(memory.list(P, 'idea')[0].checked, true);
    for (const lines of [[newer], [newer, 'Cold nights (2026-01-05): "a frost alarm"'], ['Frost (2026-01-05): "a frost alarm"'], ['Frost: an alarm']]) { clock.at += DAY; memory.take(A, P, ideas(...lines)); assert.deepEqual(both(), [[said + '|'], there], lines.join()); }
  }
  // Under a topic the notes gave the old words after the move, what the user said since the move counts too.
  const { memory, clock, say, both } = moved();
  say(A, said); clock.at += DAY; memory.take(A, P, ideas('Cold nights (2026-01-05): "a frost alarm"')); assert.deepEqual(both(), [[], ['a frost alarm|']]);
  memory.take(A, P, ideas(`Cold nights (2026-01-07): "${said}"`)); assert.deepEqual(both(), [[said + '|'], ['a frost alarm|']]);
});

test('A fork, and a fork of it, do not put a moved idea back; what the user says there later shows', () => {
  const { memory, clock, add, both, db } = moved(), there = ['a frost alarm|'], typed = { text: 'a frost alarm', typed: [[0, 13]], _meta: { 'p9/fork': true } };
  for (const [fork, from] of [[B, A], [C, B]]) { db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)').run(fork, 'user', JSON.stringify(typed), T0); add(fork, 'forked', { from }); }
  for (const chat of [C, B]) for (const line of ['Frost (2026-01-05): "a frost alarm"', 'Frost: an alarm', 'Cold nights (2026-01-05): "a frost alarm"']) { memory.take(chat, P, ideas(line)); assert.deepEqual(both(), [[], there], line); }
  add(C, 'user', { text: 'a siren', typed: [[0, 7]] }); memory.take(C, P, ideas('Frost (2026-01-07): "a siren"', 'Compost: turn it')); assert.deepEqual(both(), [['a siren|', 'turn it|'], there]);
  // A chat that is no fork of it has an idea of its own.
  memory.take(chatNo(7), P, ideas('Cold: a frost alarm')); assert.deepEqual(both()[0], ['a frost alarm|', 'a siren|', 'turn it|']);
});

test('Words said just before a move, an edit or a delete, and noted after it, are a new idea; what the user did stays', () => {
  const newer = 'a frost alarm that also texts Sara', noted = `Frost (2026-01-06): "${newer}"`;
  for (const [change, inP, inQ] of [[['a frost alarm', Q], [newer + '|'], ['a frost alarm|b']], [['a loud alarm', Q], [newer + '|'], ['a loud alarm|b']],
    [['a loud alarm'], [newer + '|', 'a loud alarm|b'], []], [[null], [newer + '|'], []], [[newer, Q], [], [newer + '|b']], [[newer], [newer + '|b'], []]]) {
    const { memory, clock, say } = setup(), both = () => [held(memory, P), held(memory, Q)], label = JSON.stringify(change);
    say(A, 'a frost alarm'); memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"')); memory.sendIdea(memory.list(P, 'idea')[0].id, B, 'First');
    clock.at += DAY; say(A, newer); clock.at += 60_000; memory.setLine(memory.list(P, 'idea')[0].id, ...change); clock.at += 60_000;
    for (const line of [noted, noted, 'Frost: an alarm', 'Frost (2026-01-05): "a frost alarm"', noted]) { memory.take(A, P, ideas(line)); assert.deepEqual(both(), [inP, inQ], label + line); clock.at += DAY; }
  }
  // Edited first and moved after, the words said before the edit still count; the old ones, said again in them, do not.
  const { memory, clock, say } = setup();
  say(A, 'a frost alarm'); memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"')); clock.at += DAY; say(A, newer);
  clock.at += 1000; memory.setLine(memory.list(P, 'idea')[0].id, 'a loud alarm'); clock.at += 1000; memory.setLine(memory.list(P, 'idea')[0].id, 'a loud alarm', Q); clock.at += 1000;
  memory.take(A, P, ideas('Frost: "a frost alarm"', 'Cold nights: "a frost alarm"')); assert.deepEqual([held(memory, P), held(memory, Q)], [[], ['a loud alarm|']]);
  memory.take(A, P, ideas(noted)); assert.deepEqual([held(memory, P), held(memory, Q)], [[newer + '|'], ['a loud alarm|']]);
});

test('The same words said again before a delete or an edit bring nothing back, in the same chat or another; said again after it they do', () => {
  const again = 'put a frost alarm on the list please', day2 = 'Frost (2026-01-06): "a frost alarm"', first = 'Frost (2026-01-05): "a frost alarm"';
  for (const chat of [A, B]) for (const [words, left] of [[null, []], ['a loud alarm', ['a loud alarm|']]]) {
    const { memory, clock, say } = setup(), label = `${chat[0]} ${words}`;
    say(A, 'a frost alarm'); memory.take(A, P, ideas(first)); clock.at += DAY; say(chat, again); clock.at += 1000;
    memory.setLine(memory.list(P, 'idea')[0].id, words); clock.at += 1000;
    // Also when the chat's own line was worded anew in between, which leaves its old words nowhere else.
    for (const line of [day2, 'Frost: tell me when it freezes', day2]) { memory.take(A, P, ideas(chat === A ? line : line.replace(day2, first))); memory.take(chat, P, ideas(line)); assert.deepEqual(held(memory, P), left, label + line); clock.at += 1000; }
    clock.at += DAY; say(chat, 'a frost alarm'); memory.take(chat, P, ideas('Frost (2026-01-07): "a frost alarm"')); assert.deepEqual(held(memory, P), ['a frost alarm|'], label);
  }
  // Their own edited words, said and then deleted before the notes had them; and in the old project, once moved and deleted.
  for (const to of [undefined, Q]) {
    const { memory, clock, say } = setup(), idea = () => [...memory.list(P, 'idea'), ...memory.list(Q, 'idea')][0].id;
    say(A, 'a frost alarm'); memory.take(A, P, ideas(first)); clock.at += DAY; memory.setLine(idea(), 'a loud alarm'); clock.at += 1000; say(A, 'a loud alarm'); clock.at += 1000;
    if (to) { memory.setLine(idea(), 'a loud alarm', to); clock.at += 1000; }
    memory.setLine(idea(), null); clock.at += 1000;
    memory.take(A, P, ideas('Frost: "a loud alarm"')); assert.deepEqual([held(memory, P), held(memory, Q)], [[], []], String(to));
  }
});

test('When the chat with the newer words goes to another project, the idea deleted or edited before stays as the user left it', () => {
  const newer = 'a frost alarm that also texts Sara';
  for (const chat of [A, B]) for (const [changes, left] of [[[null], []], [['a loud alarm'], ['a loud alarm|']], [['a loud alarm', null], []]]) {
    const { memory, clock, say } = setup(), label = `${chat[0]} ${changes}`;
    say(A, 'a frost alarm'); memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"')); clock.at += DAY; say(chat, newer);
    for (const words of changes) { clock.at += 1000; memory.setLine(memory.list(P, 'idea')[0].id, words); }
    clock.at += 1000; memory.take(chat, P, ideas(`Frost: "${newer}"`)); assert.deepEqual(held(memory, P), [...left, newer + '|'].sort((a, b) => (a < b ? -1 : 1)), label);
    clock.at += 1000; memory.move(chat, Q); assert.deepEqual([held(memory, P), held(memory, Q)], [left, [newer + '|']], label);
  }
});

test('Newer words count from when the changed ones were said, not from when a chat noted them', () => {
  const newer = 'a frost alarm that also texts Sara', noted = `Frost (2026-01-06): "${newer}"`;
  // Noted late: the newer words were said before the notes had the first ones.
  for (const change of [[null], ['a frost alarm', Q]]) {
    const { memory, clock, say } = setup();
    say(A, 'a frost alarm'); clock.at += DAY; say(A, newer); clock.at += 1000; memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"')); clock.at += 1000;
    memory.setLine(memory.list(P, 'idea')[0].id, ...change); clock.at += 1000; memory.take(A, P, ideas(noted)); assert.deepEqual(held(memory, P), [newer + '|'], JSON.stringify(change));
  }
  // A second chat that held only a reading of the idea, noted after the newer words were said there.
  const { memory, clock, say } = setup();
  say(A, 'a frost alarm'); memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"')); clock.at += DAY; say(B, newer); clock.at += 1000; memory.take(B, P, ideas('Frost: tell me when it freezes'));
  clock.at += 1000; memory.setLine(memory.list(P, 'idea')[0].id, 'a frost alarm', Q); clock.at += 1000;
  memory.take(B, P, ideas(noted)); assert.deepEqual([held(memory, P), held(memory, Q)], [[newer + '|'], ['a frost alarm|']]);
});

test('The words of a moved idea said again after the move are a new idea in the chat’s own project', () => {
  const { memory, clock, say, both } = moved();
  clock.at += 2 * DAY; say(A, 'a frost alarm'); clock.at += 1000; memory.take(A, P, ideas('Frost: "a frost alarm"')); assert.deepEqual(both(), [['a frost alarm|'], ['a frost alarm|']]);
});

test('A moved idea reworded in the notes stays out when its first or its latest words come under another topic', () => {
  const { memory, both } = moved(), there = [[], ['a frost alarm|']];
  for (const line of ['Frost: tell me when it freezes', 'Frost: a text when it freezes', 'Cold nights (2026-01-05): "a frost alarm"', 'Winter: a text when it freezes']) { memory.take(A, P, ideas(line)); assert.deepEqual(both(), there, line); }
});

test('With a thousand moved ideas, 200 new ones are read at once', () => {
  const { memory, db, clock } = setup(), long = (n) => `${n} ` + 'words '.repeat(60);
  for (let n = 0; n < 1000; n += 1) { memory.take(chatNo(10 + n % 10), P, ideas(`T${n}: ${long(n)}`)); memory.setLine(memory.list(P, 'idea')[0].id, long(n), Q); clock.at += 1; }
  const from = performance.now(); memory.take(A, P, ideas(...Array.from({ length: 200 }, (_, n) => `N${n}: ${long('n' + n)}`))); const took = performance.now() - from;
  assert.equal(memory.list(P, 'idea').length, 200); assert.equal(db.prepare("SELECT COUNT(*) AS n FROM project_memory WHERE mark = 'moved'").get().n, 1000);
  console.log(`200 new ideas beside 1,000 moved ones: ${Math.round(took)} ms`); assert.ok(took < 500, `${took} ms`);
});

test('The hidden lines of a moved idea have a limit', () => {
  const { memory, db, both } = moved();
  for (let n = 0; n < 1100; n += 1) memory.take(A, P, ideas(`T${n}: a frost alarm`));
  assert.equal(db.prepare('SELECT COUNT(*) AS n FROM project_memory WHERE chat = ?').get(A).n, 1000); assert.deepEqual(both(), [[], ['a frost alarm|']]);
});

test('Two lists of chats made one: a chat in both keeps its newer day, and the 200 newest stay', () => {
  const { memory, clock, say } = setup(), other = (n) => `f0000000-0000-4000-8000-${String(n).padStart(12, '0')}`, one = (project) => memory.list(project, 'idea')[0];
  const send = (project, chat, title) => { clock.at += 1000; assert.deepEqual(memory.sendIdea(one(project).id, chat, title), {}); };
  say(A, 'a frost alarm'); memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"')); say(B, 'wrap the pipes'); memory.take(B, Q, ideas('Frost (2026-01-05): "wrap the pipes"'));
  send(Q, other(900), 'Older there'); send(P, C, 'Older'); send(P, other(900), 'Newer here'); send(Q, C, 'Newer');
  memory.move(A, Q); assert.deepEqual(one(Q).sent.map((c) => c.title), ['Newer', 'Newer here']);
  const many = setup(), idea = (project) => many.memory.list(project, 'idea')[0];
  many.memory.take(A, P, ideas('Frost: an alarm')); many.memory.take(B, Q, ideas('Frost: pipes'));
  for (let n = 0; n < 300; n += 1) { many.clock.at += 1000; many.memory.sendIdea(idea(n % 2 ? P : Q).id, other(n), 'x'); }
  many.memory.move(A, Q); assert.deepEqual([idea(Q).sent.length, idea(Q).sent[0].id, idea(Q).sent.at(-1).id], [200, other(299), other(100)]);
});

test('An idea moved to a project with one of the same topic: both stay, each with its own chats, also once the notes are read again', () => {
  const { memory, clock, say } = setup();
  say(A, 'a frost alarm'); memory.take(A, P, ideas('Frost (2026-01-05): "a frost alarm"')); say(B, 'wrap the pipes'); memory.take(B, Q, ideas('Frost (2026-01-05): "wrap the pipes"'));
  memory.sendIdea(memory.list(P, 'idea')[0].id, C, 'One'); memory.sendIdea(memory.list(Q, 'idea')[0].id, B, 'Two');
  memory.setLine(memory.list(P, 'idea')[0].id, 'a frost alarm', Q); const two = ['a frost alarm|e', 'wrap the pipes|b'];
  assert.deepEqual([held(memory, P), held(memory, Q)], [[], two]);
  clock.at += DAY; memory.take(A, P, ideas('Frost: the alarm')); memory.take(B, Q, ideas('Frost (2026-01-05): "wrap the pipes"')); assert.deepEqual([held(memory, P), held(memory, Q)], [[], two]);
  // Typed ideas are found by their words, so a move and an edit keep them apart too. A decision is no idea, and can't move.
  memory.addIdea(null, 'Sail'); memory.addIdea(Q, 'Sail'); const sail = memory.list(null, 'idea')[0]; memory.sendIdea(sail.id, A, 'Three'); memory.setLine(sail.id, 'Row', Q);
  assert.deepEqual(held(memory, Q), ['Row|a', 'Sail|', ...two]);
  memory.take(C, P, decided('Colour: blue')); const colour = memory.list(P, 'decision')[0].id;
  assert.deepEqual([memory.setLine(colour, 'blue', Q), memory.setLine(memory.list(Q, 'idea')[0].id, null, P), memory.sendIdea(colour, A, 'x')].map((r) => r.error), ['request-refused', 'request-refused', 'unknown-line']);
});

// What the user removed, for a decision and an idea alike. gone: they remove the newest line; shown: the words listed in a project.
const removals = (name, fn) => {
  for (const kind of ['decision', 'idea']) test(`${name} (${kind})`, () => {
    const s = setup(), later = (act) => { s.clock.at += still ? 0 : 1000; return act(); }, change = (project, words) => later(() => s.memory.setLine(s.memory.list(project, kind)[0].id, words));
    let still = false;
    fn({ ...s, kind, atOnce: (act) => { s.clock.at += 1000; still = true; act(); still = false; }, note: (chat, project, words, topic = 'Siren', quote = '"') => later(() => s.memory.take(chat, project, (kind === 'idea' ? ideas : decided)(`${topic} (2026-01-05): ${quote}${words}${quote}`))),
      say: (chat, words) => later(() => s.say(chat, words)), gone: (project = P) => change(project, null), edit: (words) => change(P, words), move: (chat, project) => later(() => s.memory.move(chat, project)),
      shown: (project, words, why) => assert.deepEqual(s.memory.list(project, kind).map((l) => l.words).sort(), words, why) });
  });
};

removals('What the user removed stays removed when its chat goes to another project, to none, and back', ({ say, note, gone, move, shown }) => {
  say(A, 'a red siren'); note(A, P, 'a red siren'); gone();
  for (const to of [Q, null, P]) { move(A, to); note(A, to, 'a red siren'); for (const at of [P, Q, null]) shown(at, [], 'listed nowhere'); }
});

removals('An edited line that is removed stays removed when its chat goes, also after a second edit; one only edited goes along as before', ({ say, note, gone, edit, move, shown }) => {
  say(A, 'a red siren'); note(A, P, 'a red siren'); edit('a blue siren'); edit('a green siren'); gone(); move(A, Q);
  shown(Q, [], 'removed after two edits');
  say(B, 'a loud horn'); note(B, P, 'a loud horn', 'Horn'); edit('a soft horn'); move(B, Q);
  shown(P, ['a soft horn'], 'the edit stays'); shown(Q, ['a loud horn'], 'the chat takes its wording along');
});

removals('Removed words two chats noted stay removed when either goes; other words on the topic go along', ({ say, note, gone, move, shown }) => {
  const D = chatNo(6);
  say(D, 'a bell'); note(D, P, 'a bell'); say(A, 'a red siren'); note(A, P, 'a red siren'); say(B, 'a red siren'); note(B, P, 'a red siren'); gone();
  for (const chat of [A, B, D]) move(chat, Q);
  shown(Q, ['a bell'], 'only what was not removed'); shown(P, [], 'still removed');
});

removals('What an agent notes in other words on a topic after a removal is listed, noted after its chat goes or before; the removed words are not, until it quotes them again after that', ({ say, note, gone, move, shown }) => {
  say(A, 'a red siren'); note(A, P, 'a red siren'); gone(); move(A, Q); note(A, Q, 'a red siren', 'Siren', ''); shown(Q, [], 'the same words, without quote marks');
  note(A, Q, 'red, on a pole', 'Siren', ''); shown(Q, ['red, on a pole'], 'noted after'); note(A, Q, 'a red siren'); shown(Q, ['a red siren'], 'quoted again: a limit, as before');
  note(B, P, 'a horn', 'Horn', ''); gone(); note(B, P, 'one on the roof', 'Horn', ''); shown(P, [], 'hidden where it was removed'); move(B, null); shown(null, ['one on the roof'], 'noted before');
  const D = chatNo(6), E = chatNo(7);
  note(D, P, 'a drum', 'Drum', ''); gone(); move(D, C); note(D, C, 'two drums', 'Drum', ''); shown(C, ['two drums'], 'a reading after a reading');
  say(E, 'a bell'); note(E, P, 'a bell', 'Bell'); gone(); say(E, 'a soft bell'); note(E, P, 'a soft bell', 'Bell', ''); move(E, A);
  shown(A, ['a soft bell'], 'said since, first noted without quote marks'); note(E, A, 'a soft bell', 'Bell'); shown(A, ['a soft bell'], 'and then with them');
});

removals('A removal stored by an earlier version, with whole-number times only, holds too when its chat goes; a line that another one replaced goes along', ({ db, clock, say, note, move, shown, kind }) => {
  const at = clock.at + 60_000, row = (chat, words, state, when, said, mark = null) => db.prepare('INSERT INTO project_memory (id, kind, project, chat, topic, key, words, checked, mark, said, state, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').run(`${chat}${state}${when}`, kind, P, chat, 'Siren', 'siren', words, 1, mark, said, state, when);
  say(B, 'a blue siren'); say(A, 'a red siren'); row(B, 'a blue siren', 'replaced', at - 5000, T0 + 1000); row(A, 'a red siren', 'replaced', at, T0 + 2000);
  if (kind === 'idea') row(null, 'a red siren', 'replaced', at, T0 + 2000);
  row(null, '', 'removed', T0 + 2000, at, 'removed'); clock.at = at;
  note(A, P, 'a red siren', 'Siren', ''); move(A, Q); note(A, Q, 'a red siren'); shown(Q, [], 'removed'); move(B, Q); shown(Q, ['a blue siren'], 'only replaced');
});

removals('Words that only met a removal go on with their chat, also when the same ones were removed in both projects or in the same millisecond', ({ say, note, gone, move, shown, memory, kind, atOnce }) => {
  say(A, 'a red siren'); note(A, P, 'a red siren'); say(B, 'a horn'); note(B, Q, 'a horn'); gone(Q); move(A, Q); shown(Q, [], 'hidden by the removal there'); move(A, null); shown(null, ['a red siren'], 'never removed');
  move(A, P); say(B, 'a red siren'); note(B, Q, 'a red siren'); atOnce(() => { gone(Q); move(A, Q); }); move(A, P); shown(P, ['a red siren'], 'removed only there');
  const D = chatNo(6), E = chatNo(7);
  say(D, 'a bell'); note(D, null, 'a bell', 'Bell'); say(E, 'two bells'); atOnce(() => { note(E, null, 'two bells', 'Bell'); gone(null); }); move(D, Q);
  assert.ok(memory.list(Q, kind).some((l) => l.words === 'a bell'), 'hidden by another line as that one was removed');
  note(E, P, 'a drum', 'Drum'); atOnce(() => { gone(); note(D, P, 'a big drum', 'Drum'); }); move(D, Q);
  assert.ok(memory.list(Q, kind).some((l) => l.words === 'a big drum'), 'first noted as another was removed');
});

removals('What the user says again after a removal goes along with its chat, and so do other words of theirs; a "go ahead" about something else brings nothing back', ({ say, note, gone, edit, move, shown, atOnce }) => {
  say(A, 'a red siren'); note(A, P, 'a red siren'); gone(); say(A, 'a red siren'); move(A, Q); shown(Q, ['a red siren'], 'said again before the move');
  say(B, 'a bell'); say(B, 'a horn'); note(B, P, 'a horn', 'Horn'); gone(); move(B, null); shown(null, [], 'removed');
  note(B, null, 'a bell', 'Horn'); shown(null, ['a bell'], 'other words, said before the removal');
  const [D, E, F, G, R] = [6, 7, 8, 9, 10].map(chatNo);
  say(D, 'a drum'); note(D, P, 'a drum', 'Drum'); gone(); move(D, R); say(D, 'a drum'); note(D, R, 'a drum', 'Drum', ''); shown(R, ['a drum'], 'said again after the move');
  note(E, P, 'go ahead', 'Merge'); gone(); say(E, 'go ahead'); move(E, F); shown(F, [], 'said of something else'); note(E, F, 'go ahead', 'Merge', ''); shown(F, [], 'and noted again');
  say(G, 'a flute'); note(G, P, 'a flute', 'Flute'); say(B, 'a lute'); note(B, Q, 'a lute', 'Flute'); atOnce(() => { edit('a big flute'); gone(Q); }); move(G, F); shown(F, ['a flute'], 'a removal in another project at that time');
});

removals('Removed words stay removed when their chat goes, also when another chat noted newer ones only after the removal or the edit', ({ say, note, gone, edit, move, shown }) => {
  for (const [topic, change] of [['Siren', () => gone()], ['Horn', () => { edit('a green one'); }]]) {
    say(A, 'a red one'); note(A, P, 'a red one', topic); say(B, 'a blue one'); change(); note(B, P, 'a blue one', topic);
    if (topic === 'Horn') gone();
    move(A, Q); shown(Q, [], topic); move(A, P); note(B, P, 'nothing', 'Other', '');
  }
});

test('A new idea on a topic shows once the chat whose idea was removed there is gone, also when a decision on it was removed after that idea', () => {
  const { memory, clock } = setup(), later = (act) => { clock.at += 1000; return act(); }, remove = (kind) => later(() => memory.setLine(memory.list(P, kind)[0].id, null));
  later(() => memory.take(B, P, decided('Siren (2026-01-04): a blue siren'))); later(() => memory.take(A, P, ideas('Siren (2026-01-03): a red siren')));
  remove('idea'); remove('decision'); later(() => memory.move(A, Q));
  later(() => memory.take(B, P, ideas('Siren (2026-01-05): a bell')));
  assert.deepEqual([P, Q].map((at) => memory.list(at, 'idea').map((l) => l.words)), [['a bell'], []]);
});

test('A chat whose removed idea stays behind changes nothing where it goes: the idea there stays listed, and the chats another idea was sent to stay with that one', () => {
  const { db, memory, clock, say } = setup(), later = (act) => { clock.at += 1000; return act(); }, note = (chat, project, text) => later(() => memory.take(chat, project, text));
  note(C, Q, decided('Siren (2026-01-05): a blue siren')); note(C, Q, ideas('Siren (2026-01-03): a bell'));
  note(A, P, ideas('Siren (2026-01-04): a red siren')); later(() => memory.setLine(memory.list(P, 'idea')[0].id, null));
  later(() => say(B, 'a horn')); note(B, P, ideas('Siren (2026-01-05): "a horn"')); memory.sendIdea(memory.list(P, 'idea')[0].id, C, 'Three');
  later(() => say(B, 'a drum')); note(B, P, decided('Siren (2026-01-05): "a drum"')); assert.deepEqual(held(memory, P), []);
  later(() => memory.move(A, Q));
  assert.deepEqual(held(memory, Q), ['a bell|']); assert.deepEqual(db.prepare('SELECT project, chat FROM idea_chats').all().map((r) => [r.project, r.chat]), [[P, C]]);
});

removals('A removed line that held a secret stays removed when its chat goes and the agent notes it again', ({ note, gone, move, shown }) => {
  const words = 'the key is ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  note(A, P, words, 'Siren', ''); gone(); move(A, Q); note(A, Q, words); shown(Q, [], 'noted again');
});

test('A guess in place of the user’s own words does not lose them', () => {
  const { memory, say } = setup();
  say(A, 'Use Postgres'); memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"'));
  assert.deepEqual(memory.take(A, P, decided('Database: MySQL is better')), { changed: false, stale: [] });
  assert.deepEqual(live(memory), ['Database|Use Postgres|user']);
});

test('The mark for typed text goes with a message, straight and through a queue, and only on the user’s own', { timeout: 120000 }, async (t) => {
  const instance = await boot(t), id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  const users = async () => (await events(instance, id)).filter((e) => e.type === 'user').map((e) => e.data);
  const until = async (check) => { for (let i = 0; i < 200; i += 1) { if (check(await users(), await events(instance, id))) return; await pause(100); } assert.fail('timed out'); };
  const send = (body) => call(instance, `/chat/${id}/prompt`, 'POST', body);
  assert.equal((await send({ text: 'hello there', typed: [[0, 5]] })).status, 202);
  await until((u, all) => u.length === 1 && all.some((e) => e.type === 'turn-end'));
  assert.deepEqual((await users())[0].typed, [[0, 5]]);
  assert.equal((await send({ text: 'gate', typed: [[0, 400]] })).status, 202, 'a wrong mark never refuses the message');
  await until((u) => u.length === 2);
  assert.equal((await users())[1].typed, undefined);
  assert.equal((await send({ text: 'one', typed: [[0, 3]], when: 'queue' })).status, 202);
  assert.equal((await send({ text: 'two three', typed: [[4, 9]], when: 'queue' })).status, 202);
  fs.writeFileSync(path.join(instance.workspace, 'go'), '');
  await until((u) => u.length === 3);
  const joined = (await users())[2];
  assert.equal(joined.text, 'one\n\ntwo three');
  assert.deepEqual(joined.typed, [[0, 3], [9, 14]]);
});

test('A line from before P9 ranks as a reading, tells no chat, makes no rule by one "always", and goes with its chat', () => {
  const seed = (s, chat, words, { kind = 'decision', topic = 'Database', said = T0 - DAY } = {}) => s.memory.seed([{ kind, chat, project: P, topic, words, date: '2026-01-04', said }]);
  const s = setup(); s.db.exec('CREATE TABLE conversations (id TEXT PRIMARY KEY)');
  // Words typed in P9 win, also over newer ones from before it, and the old chat hears nothing of it.
  seed(s, B, 'Use MySQL', { said: T0 + DAY }); s.say(A, 'Use Postgres');
  assert.deepEqual(s.memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"')).stale, []);
  assert.deepEqual(live(s.memory), ['Database|Use Postgres|user']);
  const [line] = s.memory.list(P, 'decision'); assert.deepEqual(s.memory.setLine(line.id, 'Use SQLite').stale.map((r) => r.chat), [A]);
  // Read after it, it loses as well; of two from before P9 the newer wins; a second read of the same chat changes nothing.
  const late = setup(); late.db.exec('CREATE TABLE conversations (id TEXT PRIMARY KEY)'); late.say(A, 'Use Postgres'); late.memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"')); seed(late, B, 'Use MySQL', { said: T0 + DAY });
  assert.deepEqual(live(late.memory), ['Database|Use Postgres|user']);
  const two = setup(); two.db.exec('CREATE TABLE conversations (id TEXT PRIMARY KEY)'); seed(two, A, 'Use MySQL', { said: T0 }); seed(two, B, 'Use Redis', { said: T0 - DAY }); seed(two, A, 'Use Oracle', { said: T0 + DAY });
  assert.deepEqual(live(two.memory), ['Database|Use MySQL|user']);
  two.db.prepare('INSERT INTO conversations VALUES (?)').run(B); assert.deepEqual(two.memory.unseed(), [P]);
  assert.deepEqual(live(two.memory), ['Database|Use Redis|user'], 'the older line of a chat that stays is back'); assert.deepEqual(two.memory.unseed(), []);
  // Habits: three chats over two days, not one "always".
  const h = setup(); for (const n of [1, 2, 3]) { assert.deepEqual(h.memory.rules(), [], String(n)); seed(h, chatNo(n), 'always run the tests first', { kind: 'habit', topic: 'Tests', said: T0 - n * DAY }); }
  assert.deepEqual(h.memory.rules().map((r) => r.words), ['always run the tests first']);
});

test('A memory from before that mark gains it, with its lines', () => {
  const s = setup(); s.say(A, 'Use Postgres'); s.memory.take(A, P, decided('Database (2026-01-05): "Use Postgres"'));
  s.db.exec('ALTER TABLE project_memory DROP COLUMN seeded');
  for (let twice = 0; twice < 2; twice += 1) assert.deepEqual(createProjectMemory({ db: s.db }).list(P, 'decision').map((l) => [l.words, l.seeded]), [['Use Postgres', false]]);
});
