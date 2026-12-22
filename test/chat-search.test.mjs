// O200: the panel's search also finds a chat by what was said in it (GET /chat/search, chat.search()), from the ledger P9
// already keeps: prompts and the agent's reply chunks, a reply joined before matching. Each result carries a snippet.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { mkdtemp, rm } from 'node:fs/promises';
import { openLedger } from '../apps/server/ledger.mjs';
import { createChat } from '../apps/server/chat.mjs';
import { createLifecycle } from '../apps/server/lifecycle.mjs';

const id = (n) => '00000000-0000-4000-8000-' + String(n).padStart(12, '0');
const setup = async (t, file = ':memory:') => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-chat-search-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const ledger = openLedger(file === ':memory:' ? file : path.join(dir, file));
  const chat = createChat({ ledger, workspace: dir, adapterOverride: path.join(import.meta.dirname, 'fake-acp-agent.mjs'),
    instance: 'search-' + process.pid, lifecycle: createLifecycle() });
  t.after(() => chat.shutdown());
  const db = ledger.db, event = db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)');
  const conversation = db.prepare('INSERT INTO conversations (id, provider, title, state, created) VALUES (?, ?, ?, ?, ?)');
  const add = (c, type, data) => event.run(c, type, JSON.stringify(data), Date.now());
  return { db, chat, add, chatOf: (n, title = 'Chat ' + n, provider = 'claude') => conversation.run(id(n), provider, title, 'idle', Date.now()),
    user: (c, text) => add(c, 'user', { text }), say: (c, text) => add(c, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }) };
};
const found = (result) => Object.fromEntries((result.matches ?? []).map((m) => [m.chat, m.snippet]));

test('O200 search: a word split across two reply chunks still finds the chat, with a snippet that shows it', async (t) => {
  const { chat, chatOf, user, say } = await setup(t);
  chatOf(1); chatOf(2);
  user(id(1), 'what should we bake'); say(id(1), 'A pine'); say(id(1), 'apple tart, I think.');
  user(id(2), 'what should we bake'); say(id(2), 'Bread.');
  const result = await chat.search('Pineapple');
  assert.equal(result.status, 200);
  const hits = found(result);
  assert.deepEqual(Object.keys(hits), [id(1)]);
  assert.match(hits[id(1)], /pineapple tart/i);
});

test('O200 search: a word only in a prompt finds the chat, whatever its case', async (t) => {
  const { chat, chatOf, user, say } = await setup(t);
  chatOf(1);
  user(id(1), 'Fix the Zanzibar build please'); say(id(1), 'Done.');
  assert.match(found(await chat.search('zanzibar'))[id(1)] ?? '', /Zanzibar build/);
});

test('O200 search: a word across the 64 KB cut of a long reply still matches', async (t) => {
  const { chat, chatOf, user, say } = await setup(t);
  chatOf(1);
  user(id(1), 'go'); say(id(1), 'a'.repeat(65537) + ' kum'); say(id(1), 'quat jam');
  assert.ok(found(await chat.search('kumquat'))[id(1)], 'the word that straddles the cut');
});

test('chat search hits: a word across the 64 KB cut keeps the lines after it, and counts once', async (t) => {
  const { chat, chatOf, user, say, add } = await setup(t);
  chatOf(1);
  user(id(1), 'go'); say(id(1), 'go kum'); say(id(1), 'quat jam tastes sweet\n' + 'b'.repeat(65537)); add(id(1), 'turn-end', {});
  const r = await chat.search('kumquat');
  assert.equal(r.hits.length, 1);
  assert.match(r.hits[0].text, /kumquat jam tastes sweet/);
  assert.equal((await chat.search('jam')).hits.length, 1, 'a word in what the next part keeps counts once');
});

test('O200 search: the end of a reply and the next prompt are not joined into one match', async (t) => {
  const { chat, chatOf, user, say } = await setup(t);
  chatOf(1);
  user(id(1), 'one'); say(id(1), 'pine'); user(id(1), 'apple');
  assert.deepEqual(found(await chat.search('pineapple')), {});
});

test('chat search: the words in any order find the chat, read through the index and without it; the whole phrase is still marked whole', async (t) => {
  for (const file of [':memory:', 'ledger.db']) {
    const { chat, chatOf, user, say, add } = await setup(t, file);
    chatOf(1, 'Scheduled Jobs'); chatOf(2); chatOf(3);
    user(id(1), "Bento's Waiting should start the chat in the agent's loosest mode, so no permissions prompt stops it"); say(id(1), 'Done.'); add(id(1), 'turn-end', {});
    user(id(2), 'Bento only'); say(id(2), 'The agent only, and permissions in another message'); add(id(2), 'turn-end', {});
    user(id(3), 'check BENTO AGENT PERMISSIONS'); add(id(3), 'turn-end', {});
    const result = await chat.search('bento agent permissions');
    assert.deepEqual(Object.keys(found(result)).sort(), [id(1), id(3)], file + ': every word in one message, any order and case; words spread over two messages are not one match');
    const any = result.hits.find((h) => h.chat === id(1)), whole = result.hits.find((h) => h.chat === id(3));
    assert.equal(any.text.slice(any.at, any.at + any.n), 'permissions', file + ': the hit is at its longest word');
    assert.equal(whole.text.slice(whole.at, whole.at + whole.n), 'BENTO AGENT PERMISSIONS', file + ': said whole, the phrase is the hit');
    assert.deepEqual(Object.keys(found(await chat.search('permissions  bento'))).sort(), [id(1), id(3)], file + ': the words reversed, two spaces between');
    assert.deepEqual(Object.keys(found(await chat.search('x bento'))).sort(), [id(1), id(2), id(3)], file + ': a one-letter word is left out');
  }
});

test('O200 search: an empty, one-letter or over-long query is refused', async (t) => {
  const { chat } = await setup(t);
  for (const q of [undefined, '', ' a ', 'x'.repeat(201)]) assert.equal((await chat.search(q)).status, 400, JSON.stringify(q));
});

test('chat search hits: every match, newest first, Claude and Codex, each with the event it starts in, who said it and two lines either side', async (t) => {
  const { chat, chatOf, user, say, add } = await setup(t);
  chatOf(1); chatOf(2, 'Chat 2', 'codex');
  const asked = user(id(1), 'where is the wombat').lastInsertRowid;
  const first = say(id(1), 'line one\nline two\nline three\nThe Wom').lastInsertRowid;
  say(id(1), 'bat sleeps here\nline five\nline six\nline seven'); add(id(1), 'turn-end', {});
  const codex = user(id(2), 'a wombat for codex').lastInsertRowid;
  const r = await chat.search('wombat');
  assert.equal(r.status, 200);
  assert.deepEqual(r.hits.map((h) => [h.chat, h.cursor, h.who]), [[id(2), Number(codex), 'you'], [id(1), Number(first), 'agent'], [id(1), Number(asked), 'you']]);
  const reply = r.hits[1];
  assert.equal(reply.text, '…line two\nline three\nThe Wombat sleeps here\nline five\nline six…', 'two lines either side, cut marked');
  assert.equal(reply.text.slice(reply.at, reply.at + 6), 'Wombat');
  assert.equal(r.hits[0].text.slice(r.hits[0].at, r.hits[0].at + 6), 'wombat');
  assert.equal(r.more, undefined);
  assert.deepEqual(Object.keys(found(r)).sort(), [id(1), id(2)], 'the panel keeps one line per chat');
});

test('chat search hits: at most 5 a chat and 50 in all, more says some were left out; a long line is cut around the words', async (t) => {
  const { chat, chatOf, user } = await setup(t);
  chatOf(1); for (let k = 0; k < 8; k++) user(id(1), 'otter ' + k);
  for (let n = 2; n <= 70; n++) { chatOf(n); user(id(n), 'x'.repeat(1000) + ' otter ' + 'y'.repeat(1000)); }
  const r = await chat.search('otter');
  assert.equal(r.hits.length, 50);
  assert.equal(r.more, true);
  assert.equal((await chat.search('otter 7')).hits.length, 1);
  const own = (await setup(t)); own.chatOf(1); for (let k = 0; k < 8; k++) own.user(id(1), 'otter ' + k);
  const one = await own.chat.search('otter');
  assert.deepEqual(one.hits.map((h) => h.text), ['otter 7', 'otter 6', 'otter 5', 'otter 4', 'otter 3'], 'the newest 5 of one chat');
  assert.equal(one.more, true);
  const long = r.hits.find((h) => h.chat === id(70));
  assert.ok(long.text.length < 700 && long.text.startsWith('…') && long.text.endsWith('…'), long.text.length);
  assert.equal(long.text.slice(long.at, long.at + 5), 'otter');
});

test('chat search: a long history is read in pages and lets the daemon do other work between them', async (t) => {
  const { db, chat, chatOf, user } = await setup(t);
  chatOf(1);
  db.exec('BEGIN'); for (let k = 0; k < 5000; k++) user(id(1), 'prompt ' + k); db.exec('COMMIT');
  let ticked = false;
  setImmediate(() => { ticked = true; });
  const r = await chat.search('prompt 4999');
  assert.ok(ticked, 'something else ran during the search');
  assert.equal(r.hits[0].text, 'prompt 4999');
});

test('chat search hits: one chat saying the words hundreds of times leaves room for every other chat that says them', async (t) => {
  const { chat, chatOf, user, say, add } = await setup(t);
  for (let n = 2; n <= 10; n++) { chatOf(n); user(id(n), 'an otter in chat ' + n); }
  chatOf(1); user(id(1), 'print the log');
  say(id(1), Array.from({ length: 600 }, (_, k) => 'otter ' + k).join('\n')); add(id(1), 'turn-end', {});
  const r = await chat.search('otter');
  assert.deepEqual([...new Set(r.hits.map((h) => h.chat))].sort(), Array.from({ length: 10 }, (_, k) => id(k + 1)).sort(), 'every chat that said it');
  const mine = r.hits.filter((h) => h.chat === id(1)).map((h) => h.text.slice(h.at).split('\n')[0]);
  assert.deepEqual(mine, ['otter 599', 'otter 598', 'otter 597', 'otter 596', 'otter 595'], 'the newest 5 of the long reply');
  assert.equal(r.more, true);
});

test('chat search: a newer search stops an older one still reading, so typing does not pile scans up', async (t) => {
  const { db, chat, chatOf, user } = await setup(t);
  chatOf(1);
  db.exec('BEGIN'); for (let k = 0; k < 5000; k++) user(id(1), 'prompt ' + k); db.exec('COMMIT');
  const older = chat.search('prom'), newer = chat.search('prompt 4999');
  const [a, b] = await Promise.all([older, newer]);
  assert.equal(a.partial, true, 'the older search stopped');
  assert.equal(b.partial, undefined);
  assert.equal(b.hits[0].text, 'prompt 4999');
});

test('chat search hits: a message another chat or P9 sent is named by its sender, and a warning is not a hit', async (t) => {
  const { chat, chatOf, add, say } = await setup(t);
  chatOf(1); chatOf(2, 'Lead');
  add(id(1), 'user', { text: 'check the quokka build', from: id(2), fromTitle: 'Lead' });
  add(id(1), 'user', { text: 'a quokka note', info: true, from: 'p9' });
  say(id(1), 'Warning: quokka limits'); add(id(1), 'turn-end', {});
  const r = await chat.search('quokka');
  assert.deepEqual(r.hits.map((h) => [h.text, h.who, h.from, h.fromTitle]), [['a quokka note', 'you', 'p9', undefined], ['check the quokka build', 'you', id(2), 'Lead']]);
});

test('O200 search timed: 36 chats over 200 MB, a word said once in the last chat', { timeout: 300000 }, async (t) => {
  const { db, chat, add, chatOf, user, say } = await setup(t, 'ledger.db');
  const words = 'The build passed on the second try after the cache was cleared and the test ran again on the server '.split(' ');
  db.exec('BEGIN');
  for (let c = 1; c <= 36; c++) {
    chatOf(c);
    for (let n = 0; n < 230; n++) {
      user(id(c), 'Prompt ' + n);
      for (let k = 0; k < 3; k++) add(id(c), 'update', { sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read', content: [{ type: 'text', text: 'x'.repeat(8000) }] });
      for (const word of words) say(id(c), word + ' ');
      add(id(c), 'turn-end', {});
    }
  }
  say(id(36), 'the quoll lives in Tasmania');
  db.exec('COMMIT');
  const times = [];
  let result;
  for (let k = 0; k < 3; k++) { const start = performance.now(); result = await chat.search('quoll'); times.push(Math.round(performance.now() - start)); }
  console.log('O200 search ms (36 chats, 230 turns each, 3 runs): ' + times.join(' '));
  assert.deepEqual(Object.keys(found(result)), [id(36)]);
});

test('O200 FIX1 search: replies of separate turns with no prompt between are not joined into one match', async (t) => {
  const { chat, chatOf, user, say, add } = await setup(t);
  const ends = ['turn-end', 'interrupted', 'exited', 'stopped', 'closed', 'error'];
  ends.forEach((type, n) => { chatOf(n + 1); user(id(n + 1), 'what fruit'); say(id(n + 1), 'A pine'); add(id(n + 1), type, {}); say(id(n + 1), 'apple, later.'); });
  chatOf(9); user(id(9), 'and you'); say(id(9), 'A pine'); add(id(9), 'turn-end', {}); say(id(9), 'cone'); say(id(9), 'pineapple in one reply');
  assert.deepEqual(Object.keys(found(await chat.search('pineapple'))), [id(9)], 'a word across a turn boundary is not a match');
  assert.equal(Object.keys(found(await chat.search('apple, later'))).length, ends.length, 'the reply after the boundary is still searched');
});

// The top search shows only the newest answer (Q, R, Q and a cleared box): next-live's top search test.
test('#1250 item 6: search reads through the index: a reply still open, events written behind its back, a deleted chat leaves no trigrams', async (t) => {
  const { db, chat, chatOf, user, say, add } = await setup(t, 'ledger.db');
  chatOf(1); chatOf(2);
  user(id(1), 'tell me about the numbat'); say(id(1), 'The numbat eats ter'); say(id(1), 'mites.'); add(id(1), 'turn-end', {});
  user(id(2), 'and the bilby'); say(id(2), 'A bilby digs'); // open: no end yet
  assert.deepEqual(Object.keys(found(await chat.search('termites'))), [id(1)], 'a word across two chunks, through the index');
  assert.deepEqual(Object.keys(found(await chat.search('bilby digs'))), [id(2)], 'the open reply is read too');
  say(id(2), ' burrows'); add(id(2), 'turn-end', {});
  assert.match(found(await chat.search('digs burrows'))[id(2)] ?? '', /digs burrows/, 'the closed reply joined whole');
  user(id(2), 'great job 👍👍'); add(id(2), 'turn-end', {});
  assert.deepEqual(Object.keys(found(await chat.search('👍👍'))), [id(2)], 'two emoji are 4 UTF-16 units but 2 characters: too short for a trigram, so scanned');
  user(id(2), 'a quokka grins'); // written after the last search: the index has not seen it
  const warm = await chat.search('', { warm: true });
  assert.deepEqual([warm.status, warm.hits], [200, []], 'a click on the box searches nothing');
  const quick = await chat.search('quokka', { quick: true });
  assert.equal(quick.status, 200);
  assert.ok(quick.partial || Object.keys(found(quick)).join() === id(2), 'a quick search finds it, or says it is partial when the catch-up took over its moment');
  assert.deepEqual(Object.keys(found(await chat.search('quokka'))), [id(2)], 'the full search after it finds it');
  assert.ok(db.prepare('SELECT cursor FROM search_state').get().cursor > 0, 'the index caught up');
  assert.equal(db.prepare("SELECT count(*) AS n FROM search_sayings WHERE conversation = ?").get(id(1)).n, 2);
  db.prepare("UPDATE events SET conversation = '', type = 'deleted-cursor', data = '{}', at = 0 WHERE conversation = ?").run(id(1));
  db.prepare('DELETE FROM conversations WHERE id = ?').run(id(1));
  assert.deepEqual(found(await chat.search('numbat')), {}, 'a hit is read back from the ledger, so blanked events are never a result');
});

test('#1250 item 6: ledger remove() takes a chat out of the search index', async () => {
  const { openLedger } = await import('../apps/server/ledger.mjs');
  const ledger = openLedger(':memory:');
  ledger.db.prepare("INSERT INTO conversations (id, provider, title, state, created) VALUES ('c', 'claude', 't', 'idle', 0)").run();
  // Another chat's sayings in the same fts5 segment (one write, as the indexer's pages are), so the delete leaves a
  // tombstone; a segment whose every row goes is dropped whole instead.
  ledger.db.prepare("INSERT INTO conversations (id, provider, title, state, created) VALUES ('d', 'claude', 't', 'idle', 0)").run();
  ledger.db.exec('BEGIN');
  for (const [chat, words] of [['c', 'secret wombat words'], ['d', 'a quoll saying'], ['c', 'more wombat talk'], ['d', 'another quoll']]) {
    const row = Number(ledger.db.prepare('INSERT INTO search_sayings (conversation, lo, hi) VALUES (?, 1, 1)').run(chat).lastInsertRowid);
    ledger.db.prepare('INSERT INTO search_text (rowid, text) VALUES (?, ?)').run(row, words);
  }
  ledger.db.exec('COMMIT');
  ledger.remove('c');
  // A tombstone's rowid (above 2^53) was left as the last insert rowid, and the next run() threw.
  assert.doesNotThrow(() => ledger.db.prepare("UPDATE conversations SET title = title WHERE id = 'none'").run());
  assert.equal(ledger.db.prepare("SELECT count(*) AS n FROM search_text WHERE search_text MATCH '\"wombat\"'").get().n, 0);
  assert.equal(ledger.db.prepare("SELECT count(*) AS n FROM search_text WHERE search_text MATCH '\"quoll\"'").get().n, 2, 'the other chat keeps its words');
  assert.equal(ledger.db.prepare('SELECT count(*) AS n FROM search_sayings').get().n, 2);
});
