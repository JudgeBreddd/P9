// The second part of next-live.test.mjs: one file ran past CI's per-file time limit. The third part is
// next-live-3.test.mjs, the fourth next-live-4.test.mjs. Same fixtures and bridge, from next-live-shared.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { createLiveStore, quoteContext, nearestAt } from '../apps/web/src/next/live-store.mjs';
import { changeName } from '../apps/web/src/next/live-card.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { publicAgents } from '../apps/server/agents.mjs';
import { MAX_TEXT, quoted, modes } from '../apps/web/src/helpers.mjs';
import { storeContract } from './next-store-contract.mjs';
import { A, B, C, atOnce, HISTORY, LIST, LONG, N0, T0, bridge, chunk, ev, fadesWhole, jump, mine, openDist, opened, putAway, root, sends, sticksOut, swapBridge, until, waitFor } from './next-live-shared.mjs';

test('live store: during an agent change the old chat stays open and the new one stays out of the list until the box has moved', async (t) => {
  const E = 'chat-s6';
  let answer; const held = new Promise(r => { answer = r; });
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }], deleted: () => held });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); answer({ status: 200, body: {} }); b.push(); });
  const moved = []; store.onReplaced((old, id) => { moved.push([old, id]); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await waitFor(() => b.calls.some(([a]) => a === 'deleteChat'), 'the delete asked');
  // The daemon's own events come before its answer: the new chat (with its title) and the old one's delete.
  b.push(ev(30, N0, 'created', { provider: 'other', folder: '/w', title: 'Its title' }), ev(31, E, 'deleted', {})); await b.polled(31);
  let s = store.getState();
  assert.deepEqual([s.activeChatId, s.chats.map(c => c.id)], [E, [E]], 'the old chat stays open; the new one is not in the list yet');
  answer({ status: 200, body: {} });
  s = await until(store, s => s.activeChatId === N0);
  assert.deepEqual(moved, [[E, N0]]);
  assert.deepEqual(s.chats.map(c => [c.id, c.title]), [[N0, 'Its title']], 'the old chat is gone; the new has the daemon\'s title');
});

// The unused-chats check archives an empty chat too. One that was stopped is hidden from the list: Archived must list it, in an open window too, and the list once it is brought back.
test('live store: a stopped chat never sent to is left out of the list, unless it was ever archived', async (t) => {
  const chat = (id, o) => ({ id, provider: 'codex', title: id, folder: '/w', created: T0, used: T0, said: T0, sent: false, state: 'stopped', archived: false, ...o });
  const b = swapBridge({ list: [chat('used', { sent: true, state: 'idle', said: T0 + 1 }), chat('empty'), chat('put-away', { archived: true, wasArchived: true }), chat('back', { wasArchived: true })] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  const s = await until(store, s => s.activeChatId === 'used' && s.chats.length > 1);
  assert.deepEqual(s.chats.map(c => [c.id, !!c.archived]).sort(), [['back', false], ['put-away', true], ['used', false]]);
  b.push(ev(30, 'empty', 'archived', { archived: true, auto: { hours: 48, at: T0 } })); await b.polled(30);
  assert.equal(store.getState().chats.find(c => c.id === 'empty')?.archived, true, 'archived while the window is open: not in Archived');
});

test('live store: a stopped chat never sent to is listed once the page says its box holds something; a chat P9 no longer has is not', async (t) => {
  const chat = (id, o) => ({ id, provider: 'codex', title: id, folder: '/w', created: T0, used: T0, said: T0, sent: false, state: 'stopped', archived: false, ...o });
  const b = swapBridge({ list: [chat('used', { sent: true, state: 'idle', said: T0 + 1 }), chat('worded'), chat('empty')] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === 'used');
  assert.deepEqual([store.keepListed('worded'), store.keepListed('gone')], [true, false]);
  assert.deepEqual(store.getState().chats.map(c => c.id).sort(), ['used', 'worded']);
});

test('live store: deleting a chat ends its open queued-message edits, so an update no longer names them', async (t) => {
  const E = 'chat-s8', F = 'chat-s9', chat = id => ({ id, provider: 'codex', title: id, folder: '/w', created: T0, used: T0, state: 'idle' });
  const b = swapBridge({ list: [chat(E), chat(F)] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  const { activeChatId: open } = await until(store, s => s.chats.length === 2 && s.chats.find(c => c.id === s.activeChatId)?.loading === false);
  const other = open === E ? F : E;
  b.push(ev(40, open, 'held', { id: 'h1', text: 'old words', when: 'queue' }), ev(41, other, 'held', { id: 'h2', text: 'old words', when: 'queue' })); await b.polled(41);
  for (const [id, held] of [[open, 'h1'], [other, 'h2']]) { store.editHeld(id, held, 'old words'); store.editText(held, 'new words'); }
  b.push(ev(42, other, 'deleted', {})); await b.polled(42);
  assert.equal(store.heldEdit('h1')?.text, 'new words', 'the open chat\'s edit stays');
  assert.equal(store.heldEdit('h2'), null, 'the deleted chat\'s edit is gone');
  store.editHeld(open, 'h1', null);
  assert.equal(store.editsLeft(), false, 'nothing left to name');
});

test('live store: an agent change whose delete answer never came still moves the box; the old chat stays listed until its delete is seen', async (t) => {
  const E = 'chat-s7';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }], deleted: () => ({ status: 503, body: { error: 'daemon-unavailable' } }) });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  const moved = []; store.onReplaced((old, id) => { moved.push([old, id]); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  let s = await until(store, s => s.activeChatId === N0);
  assert.deepEqual(moved, [[E, N0]]);
  assert.deepEqual([...new Set(b.calls.filter(([a]) => a === 'deleteChat').map(([, x]) => x.id))], [E], 'the new chat is kept (the old one\'s delete is retried as any unanswered call is)');
  assert.deepEqual(s.chats.map(c => c.id).sort(), [E, N0].sort());
  b.push(ev(40, E, 'deleted', {})); await b.polled(40);
  s = store.getState();
  assert.deepEqual([s.activeChatId, s.chats.map(c => c.id)], [N0, [N0]]);
});

test('live store: a star on another agent\'s row stars it under that agent, also when both agents list that model ID', async (t) => {
  const E = 'chat-s8';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }], also: [{ value: 'm', name: 'M' }, { value: 'q', name: 'M (Other)' }, { value: 'r', name: 'M (Other)' }, { value: 's', name: 'X ' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.models.some(m => m.id === 'other\nm'));
  const rows = () => store.getState().models.map(m => [m.agentId, m.id, !!m.favorite]);
  assert.deepEqual(rows().filter(([, id]) => id.endsWith('m')).map(([a, id]) => [a, id]), [['codex', 'm'], ['other', 'other\nm']], 'only the chat\'s own row has its model\'s bare ID');
  const names = store.getState().models.map(m => m.name);
  assert.deepEqual(names, ['M', 'X', 'Y', 'M (Other)', 'M (Other) (Other)', 'M (Other) (Other 2)', 'X (Other)'], 'the keyboard tells the rows apart by name, spaces at the ends aside (the menu trims them)');
  assert.equal(new Set(names.map(n => n.trim())).size, names.length);
  store.toggleFavoriteModel('other\nm');
  assert.deepEqual(rows().filter(r => r[2]).map(([a, id]) => [a, id]), [['other', 'other\nm']]);
  store.toggleFavoriteModel('other\nm'); store.toggleFavoriteModel('m');
  assert.deepEqual(rows().filter(r => r[2]).map(([a, id]) => [a, id]), [['codex', 'm']]);
  store.toggleFavoriteModel('m');
  store.setModelConfig({ modelId: 'other\nm', agentId: 'other' });
  await until(store, s => s.activeChatId === N0);
  assert.equal(b.calls.find(([a]) => a === 'create')[1].provider, 'other');
  assert.equal(store.getState().modelConfig.modelId, 'm', 'the replacement is on the model picked, by its bare ID');
});

test('live store: an agent change whose delete ends outcome-unknown at the call\'s deadline still moves the box and keeps the new chat', async (t) => {
  const E = 'chat-s10', real = Date.now;
  // The daemon is still on the delete when the call's deadline passes: the clock jumps, so the call gives up at once.
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }],
    deleted: () => { Date.now = () => real() + 120000; return { status: 409, body: { error: 'outcome-unknown' } }; } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { Date.now = real; store.stop(); b.push(); });
  const moved = []; store.onReplaced((old, id) => { moved.push([old, id]); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  let s = await until(store, s => s.activeChatId === N0);
  Date.now = real;
  assert.deepEqual(moved, [[E, N0]]);
  assert.deepEqual([...new Set(b.calls.filter(([a]) => a === 'deleteChat').map(([, x]) => x.id))], [E], 'the new chat is kept');
  assert.deepEqual(s.chats.map(c => c.id).sort(), [E, N0].sort());
  b.push(ev(50, E, 'deleted', {})); await b.polled(50);
  assert.deepEqual(store.getState().chats.map(c => c.id), [N0]);
});

test('live store: an empty profile chat whose model left the profile still offers the profile\'s models', async (t) => {
  const P = 'chat-s9', pr = { id: 'pr2', name: 'Router', model: 'old' };
  const b = swapBridge({ list: [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0, state: 'idle', profile: pr }], profiles: [{ id: 'pr2', name: 'Router', models: ['new'] }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === P && mine(s).length === 2);
  assert.deepEqual([mine(store.getState()).map(m => m.id), store.getState().modelConfig.modelId], [['old', 'new'], 'old']);
  store.setModelConfig({ modelId: 'new', agentId: 'profile:pr2' });
  await until(store, s => s.activeChatId === N0);
  assert.equal(b.calls.find(([a]) => a === 'create')[1].model, 'new');
});

test('live store: an empty chat outside a project starts again in a picked folder; a refused pick says so, an agent on the server picks in the page\'s server picker; a project or started chat has no folder button', async (t) => {
  const E = 'chat-f1', P = 'chat-f2', S = 'chat-f3';
  const list = [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0 + 9000, state: 'idle' },
    { id: P, provider: 'codex', title: 'In a project', folder: '/a', project: 'p1', created: T0, used: T0 + 5000, state: 'idle' },
    { id: S, provider: 'codex', title: 'Started', folder: '/w', created: T0, used: T0, state: 'idle' }];
  const b = swapBridge({ list, codexAlso: [{ value: 'n', name: 'N' }], history: [ev(1, S, 'user', { text: 'hi' }), ev(2, S, 'turn-end', { stopReason: 'end_turn' })] });
  const answers = [null, undefined, { remote: true }, '/w', { remote: true }]; let asked = 0;
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000, undefined, undefined, async (...a) => (assert.deepEqual(a, ['chat', E]), asked++, answers.shift())).start();
  const onServer = [undefined, '/elsewhere']; let serverAsked = 0;
  const off = store.onPickRemote(async () => (serverAsked++, onServer.shift()));
  t.after(() => { off(); store.stop(); b.push(); });
  const chat = id => store.getState().chats.find(c => c.id === id);
  await until(store, s => s.activeChatId === E && chat(E).loading === false);
  assert.equal(chat(E).folderPick, true);
  await store.pickFolder(E);
  assert.match(chat(E).pickNote, /P9 cannot start a chat in that folder/, 'refused by the window: its words');
  await store.pickFolder(E);
  assert.ok(!/Choose a folder/.test(chat(E).pickNote ?? ''), 'a cancelled pick clears the last refusal');
  await store.pickFolder(E);
  assert.equal(serverAsked, 1, 'an agent on the server: the page\'s server picker is asked');
  assert.ok(!chat(E).pickNote, 'its Cancel says nothing and makes nothing');
  await until(store, s => s.models.some(m => /(^|\n)n$/.test(m.id))); store.setModelConfig({ modelId: 'n' });
  await store.pickFolder(E);
  assert.ok(!b.calls.some(([a]) => a === 'create'), 'nothing made for either, nor for the folder it is already in');
  await store.pickFolder(E);
  assert.equal(serverAsked, 2, 'the server folder picked is where the new chat starts');
  await until(store, s => s.activeChatId === N0 && !s.chats.some(c => c.id === E));
  const made = b.calls.find(([a]) => a === 'create')[1], del = b.calls.find(([a]) => a === 'deleteChat')[1];
  assert.deepEqual([made.provider, made.folder, made.project, del.id, del.empty], ['codex', '/elsewhere', undefined, E, true]);
  assert.equal(await store.sendMessage(N0, 'First'), null);
  assert.equal(sends(b).at(-1).model, 'n', 'the box\'s pick goes along');
  store.selectChat(P); await until(store, s => s.activeChatId === P && chat(P).loading === false);
  assert.equal(chat(P).folderPick, false, 'a project chat keeps its project\'s folder');
  store.selectChat(S); await until(store, s => s.activeChatId === S && chat(S).loading === false);
  assert.equal(chat(S).folderPick, false, 'a started chat keeps its folder');
  await store.pickFolder(P); await store.pickFolder(S);
  assert.equal(asked, 5, 'no picker for either');
});

test('live store: a chat\'s git repository folder: picked in the window, sent to the daemon, kept on the chat; a refusal says so; cleared sends null; a cancel sends nothing; one set elsewhere arrives as an event', async (t) => {
  const R = 'chat-r1', list = [{ id: R, provider: 'codex', title: 'Repo', folder: '/w', created: T0, used: T0, state: 'idle' }];
  const answers = ['/code/app', undefined, null, '/code/app', '/gone'], kinds = []; let asked = 0;
  const b = bridge({ list, history: [], act: (a, body) => a === 'repoChat' && (body.folder === '/gone' ? { status: 409, body: { error: 'folder-unavailable' } } : { status: 200, body: { folder: body.folder } }) });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000, undefined, undefined, async (kind) => (asked++, kinds.push(kind), answers.shift())).start();
  t.after(() => { store.stop(); b.push(); });
  const chat = () => store.getState().chats.find(c => c.id === R), sent = () => b.calls.filter(([a]) => a === 'repoChat').map(([, x]) => x.folder);
  await until(store, s => s.activeChatId === R && chat().loading === false);
  assert.equal(chat().repo ?? null, null);
  await store.pickRepo(R);
  assert.deepEqual([chat().repo, sent()], ['/code/app', ['/code/app']]);
  await store.pickRepo(R); // cancelled
  await store.pickRepo(R); // refused by the window's folder rules
  assert.match(chat().pickNote, /P9 cannot use that folder for git/);
  assert.deepEqual(sent(), ['/code/app'], 'a cancel and a refusal by the window send nothing');
  await store.pickRepo(R); // the same folder again
  assert.deepEqual(sent(), ['/code/app'], 'the folder it already has sends nothing');
  assert.ok(!chat().pickNote, 'a new pick clears the last refusal');
  await store.pickRepo(R); // refused by the daemon
  assert.match(chat().pickNote, /P9 cannot use that folder for git/);
  assert.equal(chat().repo, '/code/app', 'a refused folder changes nothing');
  await store.pickRepo(R, true);
  assert.deepEqual([chat().repo, sent().at(-1), asked], [null, null, 5], 'cleared: no picker, null sent');
  assert.deepEqual([...new Set(kinds)], ['repo'], 'the window\'s picker is asked for a git repository folder, not a new chat\'s');
  b.push(ev(40, R, 'repo', { folder: '/other' })); await b.polled(40); // set from another window
  await until(store, () => chat().repo === '/other');
});

// An agent change on an empty project chat makes the new chat where the old one was: its folder, the workspace (''), or for
// a daemon marker folder the project alone (the daemon finds the folder again).
for (const [title, E, folder, want, why] of [
  ['keeps the chat\'s own folder as well as its project', 'chat-s11', '/a', { project: 'p1', folder: '/a' }, 'the new chat starts where the old one was, in its project'],
  ['in the workspace itself keeps that folder', 'chat-s14', '', { project: 'p1', folder: '' }, 'an empty folder is the workspace, not the project\'s start folder'],
  ['whose folder is a daemon marker sends the project alone', 'chat-s13', ':project-files', { project: 'p1' }, 'the daemon finds the marked folder again from the project'],
]) test(`live store: an agent change on an empty ${folder === ':project-files' ? 'chat' : 'project chat'} ${title}`, async (t) => {
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder, project: 'p1', created: T0, used: T0, state: 'idle' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual({ project: made.project, ...('folder' in made && { folder: made.folder }) }, want, why);
});

test('live store: a profile list that failed at start is read again, so an empty profile chat still offers its models', async (t) => {
  const P = 'chat-s12', pr = { id: 'pr3', name: 'Router', model: 'a' };
  let asked = 0;
  const b = swapBridge({ list: [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0, state: 'idle', profile: pr }],
    profiles: () => asked++ ? { status: 200, body: { profiles: [{ id: 'pr3', name: 'Router', models: ['a', 'b'] }] } } : { status: 500, body: { error: 'daemon-unavailable' } } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === P && mine(s).length === 2);
  assert.deepEqual(mine(store.getState()).map(m => m.id), ['a', 'b']);
  assert.ok(asked >= 2, 'the list was read again after the failed read');
});

test('live store: a profile read that ends outcome-unknown at the call\'s deadline is read again', async (t) => {
  const P = 'chat-s15', pr = { id: 'pr4', name: 'Router', model: 'a' }, real = Date.now;
  let asked = 0;
  // The first read's deadline passes (the clock jumps, so the call gives up at once); the next read answers.
  const b = swapBridge({ list: [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0, state: 'idle', profile: pr }],
    profiles: () => asked++ ? (Date.now = real, { status: 200, body: { profiles: [{ id: 'pr4', name: 'Router', models: ['a', 'b'] }] } })
      : (Date.now = () => real() + 120000, { status: 409, body: { error: 'outcome-unknown' } }) });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { Date.now = real; store.stop(); b.push(); });
  await until(store, s => s.activeChatId === P && mine(s).length === 2);
  assert.deepEqual(mine(store.getState()).map(m => m.id), ['a', 'b']);
  assert.ok(asked >= 2, 'the list was read again after the read that got no answer');
});

test('live store: a New chats save in Settings reaches this page\'s own store, never a linked machine\'s', (t) => {
  const was = globalThis.addEventListener, heard = (peer) => {
    const names = []; globalThis.addEventListener = (n) => names.push(n);
    createLiveStore(createSeededFakeStore(), async () => ({ status: 200, body: {} }), 5000, undefined, undefined, undefined, peer).start().stop();
    return names.includes('p9-new-chat-defaults');
  };
  t.after(() => { globalThis.addEventListener = was; });
  assert.deepEqual([heard(false), heard(true)], [true, false]);
});

test('every action the live store asks the bridge for is one the desktop lets /next ask', async () => {
  const src = await readFile(new URL('../apps/web/src/next/live-store.mjs', import.meta.url), 'utf8');
  const main = await readFile(new URL('../apps/desktop/main.mjs', import.meta.url), 'utf8');
  const asked = [...new Set([...src.matchAll(/\b(?:call|liveCall)\([^)]{0,20}'([a-z][a-zA-Z]*)'/g)].map(m => m[1]))];
  const { NEXT_ACTIONS: allowed } = await import('../apps/desktop/chat-routes.mjs');
  assert.ok(asked.length >= 7, 'the store\'s actions were found: ' + asked);
  assert.deepEqual(asked.filter(a => !allowed.includes(a)), [], 'the desktop refuses these from /next');
  // The pages call the bridge themselves too (Settings): every p9().chat("x") in a /next page is one the desktop lets through.
  const dir = new URL('../apps/web/src/next/', import.meta.url);
  let pages = ''; for (const f of await readdir(dir)) if (/\.tsx?$/.test(f)) pages += await readFile(new URL(f, dir), 'utf8');
  // call("x") and act("x", …): a page's own liveCall over the bridge (sprint-scripts.tsx); p9().chat("x") and
  // (window as any).p9.chat("x"): the bridge itself; chat("x") and chat?.("x"): the bridge or the phone's own (ownChat, ownCall).
  const fromPages = [...new Set([...pages.matchAll(/\b(?:chat|call|ownCall|act)(?:\?\.)?\(\s*["']([a-z][a-zA-Z]*)["']/g)].map(m => m[1]))];
  assert.ok(['notices', 'delegation', 'saveScript', 'notes', 'sprintFile', 'startSprint', 'pauseSprint', 'resumeSprint', 'standingMerge', 'agentTerminal', 'adminTerminal', 'devices', 'deviceApprove', 'deviceRemove', 'machineLink'].every(a => fromPages.includes(a)), 'the pages\' actions were found: ' + fromPages);
  assert.deepEqual(fromPages.filter(a => !allowed.includes(a)), [], 'the desktop refuses these from /next pages');
  assert.match(main, /action === 'newChatDefaults' && Object\.keys\(payload\)\.some\(k => k !== 'op' && k !== 'set'\)/, 'from /next the New chats defaults are read and saved one field at a time (set), never moved (onlyEmpty)');
});

// Every desktop call a /next page makes must reach a handler that checks its sender is the loaded page (fromPage, or
// PAGE_URL by hand): one with no such check takes a call from any frame. The mocked page tests never go through main's handlers.
test('every desktop call a /next page makes reaches a handler that checks it comes from the loaded /next page', async () => {
  // main.mjs and the handlers split out of it (pets-ipc.mjs and the other *-ipc.mjs files).
  const desk = new URL('../apps/desktop/', import.meta.url);
  const main = (await Promise.all(['main.mjs', ...(await readdir(desk)).filter(f => f.endsWith('-ipc.mjs'))].map(f => readFile(new URL(f, desk), 'utf8')))).join('\n');
  const preload = await readFile(new URL('../apps/desktop/preload.cjs', import.meta.url), 'utf8');
  const dir = new URL('../apps/web/src/next/', import.meta.url);
  let pages = ''; for (const f of await readdir(dir)) if (/\.tsx?$/.test(f)) pages += await readFile(new URL(f, dir), 'utf8');
  const used = [...new Set([...pages.matchAll(/\bp9(?:\(\))?\??\.([a-zA-Z]+)\??\.?\(/g)].map(m => m[1]))]; // p9().x( and a kept p9.x(
  assert.ok(['remotes', 'remoteKeepSetting', 'sshKeySetting', 'chat', 'remoteState'].every(f => used.includes(f)), 'the pages\' calls were found: ' + used);
  let checked = 0;
  const open = used.filter(fn => {
    const ch = new RegExp('\\b' + fn + ':[^\\n]*?ipcRenderer\\.invoke\\(\'(p9:[a-z-]+)\'').exec(preload)?.[1];
    const at = ch ? main.indexOf(`ipcMain.handle('${ch}'`) : -1;
    if (at < 0) return false;
    checked += 1;
    const next = main.indexOf('ipcMain.handle(', at + 10);
    let body = main.slice(at, next < 0 ? undefined : next);
    // A handler made by a shared factory (ipcMain.handle('p9:x', service(false))) is checked in that factory's body.
    const made = new RegExp(`ipcMain\\.handle\\('${ch}', (\\w+)\\(`).exec(body)?.[1], def = made ? main.indexOf(`const ${made} = `) : -1;
    if (def >= 0) body = main.slice(def, main.indexOf('ipcMain.handle(', def));
    return !/fromPage\(event\)|senderFrame\.url !== PAGE_URL/.test(body);
  });
  assert.ok(checked >= 5, 'the handlers were found: ' + checked);
  assert.deepEqual(open, [], 'these take a call from any frame');
  // The folder picker takes a kind from the loaded page (Settings, Bento page, Pick) and nothing from any other.
  const pick = main.slice(main.indexOf("ipcMain.handle('p9:pick-folder'"), main.indexOf("ipcMain.handle('p9:pick-folder'") + 900);
  assert.match(pick, /senderFrame\.url !== PAGE_URL\s*\|\| args\.length !== \(\['chat', 'repo'\]\.includes\(args\[0\]\) \? 2 : args\.length && 1\) \|\| \(args\.length && !Object\.hasOwn\(PICKS, args\[0\]\)\)/, 'chat and Git root picks carry their chat ID and come from /next');
  assert.doesNotMatch(main, /APP_URL|fromApp\(/, 'no old screen address is left');
});

test('every Mission action /next and its Bento board ask the bridge for is one the desktop lets /next ask', async () => {
  // With /next the window's page the old screen never loads, so an action missing here is refused and reads as "no answer from P9".
  const web = new URL('../apps/web/src/', import.meta.url);
  let src = await readFile(new URL('k9-board.mjs', web), 'utf8');
  for (const dir of ['next/', 'k9/']) for (const f of await readdir(new URL(dir, web), { recursive: true })) if (/\.(tsx?|mjs)$/.test(f)) src += await readFile(new URL(dir + f, web), 'utf8');
  const asked = [...new Set([...src.matchAll(/(?:\bmission\??\.?\(|\bmission\(\)\(|\bask\()\s*["']([a-z][a-zA-Z]*)["']\s*[,)]/g)].map(m => m[1]))];
  const { NEXT_MISSION: allowed } = await import('../apps/desktop/chat-routes.mjs');
  assert.ok(['overview', 'answer', 'card', 'checklist', 'data', 'board', 'run'].every(a => asked.includes(a)), 'the waiting folder\'s and the board\'s actions were found: ' + asked);
  // Files builds its project actions by joining ("project" + List/Read/Image), so the scan cannot see them.
  asked.push('projectList', 'projectRead', 'projectImage');
  assert.deepEqual(asked.filter(a => !allowed.includes(a)), [], 'the desktop refuses these from /next');
});

test('/next: a new Antigravity chat shows the inherited effort and lets the user change it', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(() => {
    const model = { value: 'gemini', name: 'Gemini' };
    const lists = { agy: { state: 'ok', at: 1, def: { model: model.value, pickers: { thought_level: 'high' } },
      model: { current: model.value, options: [model] },
      pickers: [{ id: 'thought_level', name: 'Effort', category: 'thought_level', current: 'high',
        options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] }] } };
    window.p9 = { chat: async (action, body) => {
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'agy', name: 'Antigravity', effortDefaultFrom: 'claude', modes: [] }] } };
      if (action === 'list') return { status: 200, body: { conversations: [], lists } };
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'newChatDefaults') return { status: 200, body: { claude: { effort: 'medium' }, agy: {} } };
      if (action === 'create') return { status: 201, body: { conversation: 'new-agy' } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 0 } };
      if (action === 'prompt') { window.sentEffort = body.config?.thought_level; return { status: 202, body: {} }; }
      return new Promise(() => {});
    } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  await page.locator('[data-slot="model-menu-trigger"]').click();
  const medium = page.getByRole('button', { name: 'Medium (Default)', exact: true });
  await medium.waitFor();
  assert.equal(await medium.getAttribute('aria-pressed'), 'true');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT agy-inherited-effort ' + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
  await page.getByRole('button', { name: 'High', exact: true }).click();
  assert.equal(await medium.getAttribute('aria-pressed'), 'false');
  await page.keyboard.press('Escape');
  const box = page.getByRole('textbox', { name: 'Message composer' });
  await box.fill('Use High for this chat');
  await box.press('Enter');
  await page.waitForFunction(() => window.sentEffort === 'high');
});

// The names come from the daemon's own catalog, so an agent added there is checked here too; provider profiles follow them.
test('/next on a phone: every agent and provider profile in the model menu can be reached and picked, the last one too', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const agents = publicAgents().agents;
  const more = ['OpenRouter', 'Z.ai GLM', 'Kimi', 'DeepSeek', 'Ollama Cloud', 'A provider profile with quite a long name', 'Last Provider'].map((name, i) => ({ id: 'p' + i, name, models: ['model-' + i] }));
  for (const [label, profiles] of [['agents', []], ['agents-and-profiles', more]]) {
    const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
    const page = await context.newPage();
    await page.addInitScript(({ agents, profiles }) => {
      let made = 0;
      const lists = Object.fromEntries(agents.map((a) => [a.id, { state: 'ok', at: 1, def: { model: 'm-' + a.id, pickers: {} }, model: { current: 'm-' + a.id, options: [{ value: 'm-' + a.id, name: a.name + ' model' }] }, pickers: [] }]));
      window.p9 = { chat: async (action, body) => {
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'profiles') return { status: 200, body: { profiles } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') return { status: 201, body: { conversation: 'new-chat-' + ++made } };
        if (action === 'quickNote') return { status: 404, body: {} };
        if (action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 0 } };
        return new Promise(() => {});
      } };
    }, { agents, profiles });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    await page.getByRole('button', { name: 'Open threads sidebar' }).tap();
    await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: /^New chat/ }).tap();
    await page.locator('[data-slot="model-menu-trigger"]').tap();
    const rail = page.locator('[data-slot="model-agent-rail"]');
    const names = [...agents, ...profiles].map((a) => a.short || a.name); // the menu's own naming
    await rail.getByRole('button', { name: names.at(-1), exact: true }).waitFor({ timeout: 10000 });
    await page.waitForTimeout(400); // the menu's opening move
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT phone-${label} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
    assert.deepEqual((await rail.locator('button').allInnerTexts()).slice(1).map((x) => x.trim()).sort(), [...names].sort(), `${label}: every name is in the row`);
    // Nothing runs off the side: the row wraps, and what is below the fold comes up with a scroll.
    assert.equal(await rail.evaluate((el) => el.scrollWidth <= el.clientWidth), true, `${label}: the row wraps inside the menu`);
    for (const name of names) {
      const b = rail.getByRole('button', { name, exact: true });
      await b.scrollIntoViewIfNeeded();
      const hit = await b.evaluate((el) => { const r = el.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2);
        return el.contains(at) && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; });
      assert.equal(hit, true, `${label}: ${name} is on screen with nothing over it`);
      await b.tap();
      await rail.locator('button[aria-pressed="true"]').getByText(name, { exact: true }).waitFor({ timeout: 5000 }).catch(() => {});
      assert.equal(await b.getAttribute('aria-pressed'), 'true', `${label}: a tap picks ${name}`);
      // The tap moves the empty chat there; the next one is taken once it has.
      await page.getByText('Changing over', { exact: false }).first().waitFor({ state: 'detached', timeout: 5000 });
    }
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT phone-${label}-last ` + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
    // The models under the row are still there to pick.
    const row = page.locator('[data-slot="model-menu-popover"] [data-slot="command-item"]').first();
    await row.scrollIntoViewIfNeeded();
    assert.equal(await row.isVisible(), true, `${label}: the last one's models are listed`);
    await context.close();
  }
});

// The name that looks selected in an empty chat's menu is where its next message goes: agent, provider profile and back.
test('/next: a click on an agent\'s or a provider profile\'s name moves an empty chat there, and the message goes to the one shown', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const to = { Claude: ['claude', null], Codex: ['codex', null], Router: ['claude', 'pr1'] };
  await atOnce([['desktop', 1440], ['phone', 390]].flatMap((size) => [['Codex'], ['Router'], ['Codex', 'Router', 'Claude'], ['Router', 'Codex']].map((x) => [...size, x])), async ([label, width, path]) => {
    const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, ...(phone && { hasTouch: true, isMobile: true }) });
    const page = await context.newPage(), at = `${label}, ${path.join(' then ')}`;
    await page.addInitScript(() => {
      window.calls = []; let made = 0;
      const list = (id, name) => ({ state: 'ok', at: 1, model: { current: id, options: [{ value: id, name }] }, pickers: [] });
      window.p9 = { chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }, { id: 'codex', name: 'Codex', modes: [] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [{ id: 'pr1', name: 'Router', models: ['router-large', 'router-small'] }] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: { claude: list('deep', 'Deep'), codex: list('wide', 'Wide') } } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') return { status: 201, body: { conversation: 'chat-' + ++made } };
        if (action === 'quickNote') return { status: 404, body: {} };
        if (action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'prompt') return { status: 202, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 0 } };
        return new Promise(() => {});
      } };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    if (phone) await page.getByRole('button', { name: 'Open threads sidebar' }).tap();
    await (phone ? page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: /^New chat/ }) : page.getByRole('button', { name: 'New chat', exact: true }).first()).click();
    const box = page.getByRole('textbox', { name: 'Message composer' }), rail = page.locator('[data-slot="model-agent-rail"]');
    // The names are in the menu once the chat is there; only then type, as the box before it is not the chat's.
    const names = async () => { await page.locator('[data-slot="model-menu-trigger"]').click(); await rail.getByRole('button', { name: 'Router', exact: true }).waitFor({ timeout: 10000 }); };
    await names();
    await page.keyboard.press('Escape');
    await rail.waitFor({ state: 'detached' });
    await box.fill('Hello from the box');
    await names();
    await page.waitForTimeout(400); // the menu's opening move
    for (const [i, name] of path.entries()) {
      const b = rail.getByRole('button', { name, exact: true });
      assert.equal(await b.count(), 1, `${at}: ${name} is in the menu`);
      const place = await b.boundingBox();
      await b.click();
      await page.waitForFunction((n) => window.calls.filter(([a]) => a === 'deleteChat').length === n, i + 1, { timeout: 5000 }).catch(() => {});
      await page.waitForTimeout(500);
      assert.equal(await b.getAttribute('aria-pressed'), 'true', `${at}: ${name} is the one shown`);
      assert.deepEqual([(await b.boundingBox()).x, (await rail.locator('button').allInnerTexts()).slice(1).map((x) => x.trim())], [place.x, ['Claude', 'Codex', 'Router']], `${at}: no name moves under the pointer, and a profile chat lists the agents too`);
      if (path.length === 1 && name === 'Router' && !process.env.GITHUB_ACTIONS) console.log(`P9_SHOT profile-menu-${label} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
    }
    await page.keyboard.press('Escape');
    assert.equal(await box.inputValue(), 'Hello from the box', `${at}: the message came along`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.waitForFunction(() => window.calls.some(([a]) => a === 'prompt'));
    const went = await page.evaluate(() => { const of = (x) => window.calls.filter(([a]) => a === x).map(([, b]) => b), made = of('create'); return of('prompt').map((p) => made[p.id.slice(5) - 1]).map((c) => [c.provider, c.profile ?? null]); });
    assert.deepEqual(went, [to[path.at(-1)]], `${at}: the message goes to ${path.at(-1)}`);
    await context.close();
  });
});

// While the change is out the chat shown is still the old one, which is then deleted: a Reasoning, Speed or Permission pick would be lost with it.
test('/next: while an empty chat changes over to another agent, the menu hides the old agent\'s Reasoning, Speed and Permission', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  for (const [label, width] of [['desktop', 1440], ['phone', 390]]) {
    const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, ...(phone && { hasTouch: true, isMobile: true }) });
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.calls = []; let made = 0;
      const o = (...v) => v.map((x) => ({ value: x.toLowerCase(), name: x }));
      const list = (model, efforts, speeds) => ({ state: 'ok', at: 1, model: { current: model.toLowerCase(), options: o(model) }, pickers: [
        { id: 'effort', name: 'Effort', category: 'thought_level', current: efforts[0].toLowerCase(), options: o(...efforts) },
        { id: 'fast', name: 'Fast', category: 'model_config', current: speeds[0].toLowerCase(), options: o(...speeds) }] });
      window.p9 = { chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [{ name: 'Careful', tier: 1 }] }, { id: 'codex', name: 'Codex', modes: [{ name: 'Watchful', tier: 1 }] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: { claude: list('Deep', ['Low', 'Huge'], ['Calm', 'Quick']), codex: list('Wide', ['Tiny', 'Vast'], ['Steady', 'Rapid']) } } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') {
          if (made && !(await new Promise((r) => { window.answer = r; }))) return { status: 409, body: { error: 'refused' } };
          return { status: 201, body: { conversation: 'chat-' + ++made } };
        }
        if (action === 'quickNote') return { status: 404, body: {} };
        if (action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 0 } };
        return new Promise(() => {});
      } };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    if (phone) await page.getByRole('button', { name: 'Open threads sidebar' }).tap();
    await (phone ? page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: /^New chat/ }) : page.getByRole('button', { name: 'New chat', exact: true }).first()).click();
    const menu = page.locator('[data-slot="model-menu-popover"]'), codex = page.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Codex', exact: true });
    const shot = async (n) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT swap-controls-${label}-${n} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
    const shown = async (...names) => { const text = await menu.innerText(), mode = await menu.locator('[data-slot="permissions-trigger"]').isVisible(); return names.filter((n) => n === 'Mode' ? mode : text.includes(n)); };
    const old = ['Low', 'Huge', 'Calm', 'Quick'], fresh = ['Tiny', 'Vast', 'Steady', 'Rapid'];
    await page.locator('[data-slot="model-menu-trigger"]').click();
    await codex.waitFor({ timeout: 10000 });
    await page.waitForTimeout(400); // the menu's opening move
    assert.deepEqual(await shown(...old, ...fresh, 'Mode'), [...old, 'Mode'], `${label}: the chat's own agent's controls are in the menu`);
    const modes = menu.locator('[data-slot="permissions-panel"]');
    await menu.locator('[data-slot="permissions-trigger"]').click();
    await modes.waitFor();
    await page.waitForTimeout(400); // the panel's opening move
    const at = await codex.boundingBox();
    // Refused: the chat stays, and so do its controls.
    for (const taken of [false, true]) {
      await codex.click();
      await page.waitForFunction(() => window.answer);
      await page.waitForTimeout(300);
      await shot(`out-${taken}`);
      assert.deepEqual(await shown(...old, ...fresh, 'Mode'), [], `${label}: none of them while the change is out`);
      assert.equal(await modes.isVisible(), false, `${label}: nor the open Permission panel`);
      assert.deepEqual(await codex.boundingBox(), at, `${label}: and no name moves under the pointer`);
      assert.equal(await codex.getAttribute('aria-pressed'), 'true', `${label}: the menu still says where the chat is going`);
      await page.evaluate((yes) => { const go = window.answer; window.answer = null; go(yes); }, taken);
      await menu.getByText(taken ? 'Vast' : 'Huge').first().waitFor({ timeout: 5000 });
      await menu.locator('[data-slot="permissions-trigger"]').waitFor({ timeout: 5000 }); // its own fade shows it a frame after the new agent's rows
      assert.deepEqual(await shown(...old, ...fresh, 'Mode'), [...(taken ? fresh : old), 'Mode'], `${label}: ${taken ? 'then the new agent\'s' : 'a refused change brings them back'}`);
      assert.equal(await modes.isVisible(), true, `${label}: the panel is open again too`);
    }
    await shot('after');
    await context.close();
  }
});

// The names keep one order, so with many of them the chat's own can sit below the menu's edge.
test('/next: the model menu opens with the chat\'s own agent in view, however long the list', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  for (const [label, width] of [['desktop', 1440], ['phone', 390]]) {
    const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, ...(phone && { hasTouch: true, isMobile: true }) });
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.calls = []; let made = 0;
      const agents = Array.from({ length: 16 }, (_, i) => ({ id: 'agent' + (i + 1), name: 'Agent ' + (i + 1), modes: [] }));
      window.p9 = { chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') return { status: 201, body: { conversation: 'chat-' + ++made } };
        if (action === 'quickNote') return { status: 404, body: {} };
        if (action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 0 } };
        return new Promise(() => {});
      } };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    if (phone) await page.getByRole('button', { name: 'Open threads sidebar' }).tap();
    await (phone ? page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: /^New chat/ }) : page.getByRole('button', { name: 'New chat', exact: true }).first()).click();
    const last = page.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Agent 16', exact: true }), menu = page.locator('[data-slot="model-menu-popover"]');
    await page.locator('[data-slot="model-menu-trigger"]').click();
    await last.click();
    await page.waitForFunction(() => window.calls.some(([a]) => a === 'deleteChat'));
    await page.keyboard.press('Escape');
    await menu.waitFor({ state: 'detached' });
    await page.locator('[data-slot="model-menu-trigger"]').click();
    await last.waitFor();
    await page.waitForTimeout(500); // the menu's opening move
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT own-name-${label} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
    const [n, m, f] = [await last.boundingBox(), await menu.boundingBox(), await menu.getByRole('combobox', { name: 'Search models' }).boundingBox()];
    assert.equal(await last.getAttribute('aria-pressed'), 'true', `${label}: the chat is on the last agent`);
    assert.ok(n.y >= m.y && n.y + n.height <= m.y + m.height, `${label}: its name is inside the menu (${n.y}-${n.y + n.height} in ${m.y}-${m.y + m.height})`);
    assert.ok(f.y >= m.y && f.y + f.height <= m.y + m.height, `${label}: and the models stay in view beside it`);
    assert.equal(await page.evaluate(() => document.scrollingElement.scrollTop), 0, `${label}: the page did not scroll`);
    await context.close();
  }
});

// An agent whose models P9 has not read has no model to pick, so the click on its name is the pick: the empty chat moves to it.
test('/next: an agent with no model list yet can be clicked in an empty chat: it stays selected, the menu says why, and nothing is sent to the old agent', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  for (const [label, width] of [['desktop', 1440], ['phone', 390]]) {
    const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, ...(phone && { hasTouch: true, isMobile: true }) });
    const page = await context.newPage();
    await page.addInitScript(() => {
      window.calls = []; let made = 0;
      window.p9 = { chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }, { id: 'codex', name: 'Codex', modes: [] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: { claude: { state: 'ok', at: 1, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }] }, pickers: [] } } } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') {
          if (made && !(await new Promise((r) => { window.answer = r; }))) return { status: 409, body: { error: 'refused' } };
          return { status: 201, body: { conversation: 'chat-' + ++made } };
        }
        if (action === 'quickNote') return { status: 404, body: {} };
        if (action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'prompt') return { status: 202, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 0 } };
        if (action === 'events') return new Promise((r) => { window.push = (events) => r({ status: 200, body: { events, cursor: 9 } }); });
        return new Promise(() => {});
      } };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.evaluate(() => document.documentElement.classList.add('dark'));
    if (phone) await page.getByRole('button', { name: 'Open threads sidebar' }).tap();
    await (phone ? page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: /^New chat/ }) : page.getByRole('button', { name: 'New chat', exact: true }).first()).click();
    const box = page.getByRole('textbox', { name: 'Message composer' }), menu = page.locator('[data-slot="model-menu-popover"]'), rail = page.locator('[data-slot="model-agent-rail"]');
    const agent = (name) => rail.getByRole('button', { name, exact: true }), pressed = async (name) => (await agent(name).getAttribute('aria-pressed')) === 'true';
    const shot = async (n) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT unread-${label}-${n} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
    const creates = () => page.evaluate(() => window.calls.filter(([a]) => a === 'create').map(([, b]) => b.provider));
    await page.locator('[data-slot="model-menu-trigger"]').click();
    await agent('Codex').waitFor({ timeout: 10000 });
    assert.equal(await pressed('Claude'), true, `${label}: the menu opens on the chat's own agent`);
    // Refused: the chat is still the old agent's, so the menu goes back to it.
    await agent('Codex').click();
    await page.waitForFunction(() => window.answer);
    assert.deepEqual([await pressed('Codex'), await pressed('Claude')], [true, false], `${label}: the clicked agent is selected while the change is out`);
    await page.evaluate(() => { const go = window.answer; window.answer = null; go(false); });
    await rail.locator('button[aria-pressed="true"]', { hasText: 'Claude' }).waitFor({ timeout: 5000 });
    assert.equal(await pressed('Codex'), false, `${label}: a refused change does not leave the new agent looking selected`);
    // Taken: a message sent while the change is out waits, then goes to the new agent only.
    await page.keyboard.press('Escape');
    await box.fill('Hello from the box');
    await page.locator('[data-slot="model-menu-trigger"]').click();
    await agent('Codex').click();
    await page.waitForFunction(() => window.answer);
    await menu.getByText("Codex's models are not listed yet.", { exact: false }).waitFor({ timeout: 5000 });
    // A click back to the old agent now is too late to be taken, so it must not look taken.
    await agent('Claude').click();
    assert.deepEqual([await pressed('Codex'), await pressed('Claude')], [true, false], `${label}: a click while the change is out does not move the selection`);
    await page.keyboard.press('Escape');
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => window.calls.filter(([a]) => a === 'prompt').length), 0, `${label}: nothing is sent while the change is out`);
    assert.equal(await box.inputValue(), 'Hello from the box', `${label}: the message waits in the box`);
    await page.locator('[data-slot="model-menu-trigger"]').click();
    const take = async (n) => {
      await page.waitForFunction(() => window.answer);
      await page.evaluate(() => { const go = window.answer; window.answer = null; go(true); });
      await page.waitForFunction((n) => window.calls.filter(([a]) => a === 'deleteChat').length === n, n);
      await page.waitForTimeout(500);
    };
    await take(1);
    assert.deepEqual([await pressed('Codex'), await pressed('Claude')], [true, false], `${label}: the clicked agent stays selected`);
    assert.equal(await menu.getByText("Codex's models are not listed yet.", { exact: false }).isVisible(), true, `${label}: the menu says why there is nothing to pick`);
    assert.equal(await menu.getByText('Deep', { exact: false }).count(), 0, `${label}: the old agent's models are not under the new one`);
    await shot('selected');
    // Back by name: the chat moves back too, so the name that looks selected is the one a message goes to.
    await agent('Claude').click();
    await take(2);
    assert.deepEqual([await pressed('Codex'), await pressed('Claude')], [false, true], `${label}: the old agent can be clicked again`);
    assert.equal(await menu.getByText('Deep', { exact: false }).count() > 0, true, `${label}: with its models`);
    // Clicked back while the change is out, which is not taken: the chat is Codex's, also in the menu once its models are read.
    await agent('Codex').click();
    await page.waitForFunction(() => window.answer);
    await agent('Claude').click();
    await take(3);
    await page.evaluate(() => window.push([{ cursor: 9, conversation: 'chat-4', type: 'config', at: Date.now(), data: { model: { current: 'fresh', options: [{ value: 'fresh', name: 'Fresh' }] }, pickers: [] } }]));
    await menu.getByText('Fresh', { exact: false }).first().waitFor({ timeout: 5000 });
    assert.deepEqual([await pressed('Codex'), await pressed('Claude')], [true, false], `${label}: its models arriving do not move the menu to the agent of an earlier click`);
    await page.keyboard.press('Escape');
    assert.equal(await box.inputValue(), 'Hello from the box', `${label}: the message came along`);
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.waitForFunction(() => window.calls.some(([a]) => a === 'prompt'));
    assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'prompt').map(([, b]) => b.id)), ['chat-4'], `${label}: the message goes to the new chat only`);
    assert.deepEqual((await creates()).slice(1), ['codex', 'codex', 'claude', 'codex'], `${label}: which is the last clicked agent's`);
    await context.close();
  }
});

test('/next draws live chats when the window has the bridge', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  // The bridge in the page: the same answers, and a long-poll that answers with nothing new once its wait is up, as the
  // daemon does. One that never answered put "Cannot reach P9" over the notices waited for below, 20 s in.
  await page.addInitScript(({ LIST, HISTORY }) => {
    // Row 100: a dropped File typed inode/directory stands for a folder (a page cannot make a real folder entry).
    DataTransferItem.prototype.webkitGetAsEntry = function () { return { isDirectory: this.getAsFile()?.type === 'inode/directory' }; };
    window.p9 = { droppedFolder: async f => f.name === 'slow' ? new Promise(r => { window.__slow = () => r({ path: '/data/slow', name: 'slow' }); }) : f.name === 'gone' ? { error: 'missing' } : { path: '/data/' + f.name, name: f.name }, chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: { claude: { state: 'ok', at: 1, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] }, pickers: [] }, codex: { state: 'ok', at: 1, model: { current: 'gone', options: [{ value: 'fresh', name: 'Fresh' }] }, pickers: [] } } } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [{ name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }, { id: 'codex', name: 'Codex', modes: [] }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') { await new Promise(r => setTimeout(r, body.wait)); return { status: 200, body: { events: [], cursor: body.after } }; }
      if (action === 'prompt' && !body.text.startsWith('refuse') && !body.files?.some(f => f.name.startsWith('refuse'))) return { status: 202, body: {} };
      if (action === 'prompt') { await new Promise(r => (window.__holds ||= []).push(r)); return { status: 409, body: { error: 'turn-running' } }; }
      if (action === 'create') return { status: 201, body: { conversation: 'chat-new' } };
      if (action === 'quickNote') return { status: 200, body: { text: '', rev: 0 } };
      if (action === 'deleteChat') { if (!window.__delOnce) { window.__delOnce = 1; await new Promise(r => (window.__delHolds ||= []).push(r)); } return { status: 503, body: { error: 'daemon-unavailable' } }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY: [...HISTORY, { ...ev(2, B, 'config', { model: { current: 'gone', options: [{ value: 'gone', name: 'gone' }] } }), at: 0 }] }); // Old chat reported gone before Codex's newer list
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 }).catch(async e => { throw new Error(`${e.message}\npage errors: ${errors.join(' | ')}\nstatus: ${await page.locator('[data-slot="live-status"]').allInnerTexts()}\nbridge: ${await page.evaluate(() => Object.keys(window.p9 || {}).join())}\ncalls: ${await page.evaluate(() => JSON.stringify(window.__calls || []).slice(0, 800))}`); });
  for (const text of ['Read the deploy log', 'Reading it now.', 'Ran 2 steps', 'Turn ended: refusal', 'Deploy check', 'Old chat'])
    assert.ok(await page.getByText(text, { exact: true }).first().isVisible(), `shows ${text}`);
  assert.equal(await page.getByText('Recorded in the in-memory fake controller', { exact: false }).count(), 0, 'no fake chat is drawn');
  // The model menu shows the agent's live models (no fake ones, no Effort or Permission it does not have); a pick goes with the send.
  const trigger = page.locator('[data-slot="model-menu-trigger"]');
  assert.equal((await trigger.innerText()).trim(), 'Model', 'the chat has not reported a model: none is named');
  await trigger.click();
  const pop = page.locator('[data-slot="model-menu-popover"]');
  await pop.getByText('Quick', { exact: true }).waitFor();
  assert.equal(await pop.getByText('Model Large', { exact: false }).count(), 0, 'no fake model');
  assert.equal(await pop.locator('[data-effort]').count(), 0, 'no Effort the agent does not offer');
  await pop.getByText('Quick', { exact: true }).click();
  await page.locator('[data-slot="model-menu-note"]').getByText('Quick pending: it applies with your next message.').waitFor();
  await page.keyboard.press('Escape');
  assert.equal((await trigger.innerText()).trim(), 'Quick');
  // The Permission control is the agent's modes (PR 4a2); a loosened one asks first, in red, and Cancel keeps the mode.
  await trigger.click();
  await pop.locator('[data-slot="permissions-trigger"]').click();
  const panel = pop.locator('[data-slot="permissions-panel"]');
  assert.deepEqual(await panel.locator('[title]').evaluateAll(b => b.map(x => x.title)), ['Ask', 'Free']);
  await panel.locator('[title="Free"]').click();
  const askDlg = page.locator('[data-slot="mode-ask"]');
  await askDlg.waitFor();
  assert.equal(await askDlg.locator('h2').innerText(), 'Turn on Free for Claude?');
  assert.match(await askDlg.innerText(), /acts without asking first/);
  await askDlg.getByRole('button', { name: 'Cancel', exact: true }).click();
  await askDlg.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-mode:claude')), null, 'Cancel picks nothing');
  // "Turn on, don't show again" picks it and sets the old dialog's key, which Settings' warning switch clears.
  // Open the menu again if the dialog shut it; the Permission panel keeps its open state, so open it only if it is shut.
  if (!await pop.isVisible()) await trigger.click();
  const permBtn = pop.locator('[data-slot="permissions-trigger"]');
  if (await permBtn.getAttribute('aria-expanded') !== 'true') await permBtn.click();
  await panel.locator('[title="Free"]').click();
  await askDlg.getByRole('button', { name: "Turn on, don't show again" }).click();
  await askDlg.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => [localStorage.getItem('p9-mode-ok:Free'), localStorage.getItem('p9-mode:claude')]), ['1', 'Free']);
  if (await pop.isVisible()) await page.keyboard.press('Escape');
  // Enter sends through the bridge and clears the box; a refused send comes back into it with the reason above.
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), prompts = () => page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').map(c => c[1].text));
  await box.fill('send me');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  assert.equal(await box.inputValue(), '');
  assert.deepEqual(await prompts(), ['send me']);
  assert.equal(await page.evaluate(() => window.__calls.find(c => c[0] === 'prompt')[1].model), 'quick', 'the pick went with it');
  assert.equal(await page.getByText('Recorded in the in-memory fake controller', { exact: false }).count(), 0, 'no fake reply');
  // Two refused sends come back in the order sent, ahead of what was typed since.
  await box.fill('refuse a');
  await box.press('Enter');
  await box.fill('refuse b');
  await box.press('Enter');
  const refuseNext = async () => { await page.waitForFunction(() => window.__holds?.length); await page.evaluate(() => window.__holds.shift()()); };
  const boxHas = text => page.waitForFunction(t => document.querySelector('[data-slot="chat-dock"] textarea').value.includes(t), text);
  await page.waitForFunction(() => window.__holds?.length);
  await box.fill('new');
  await refuseNext();
  await page.getByText('Not sent: the agent is busy; it is back in the box.').waitFor();
  await refuseNext();
  await boxHas('refuse b');
  assert.equal(await box.inputValue(), 'refuse a\nrefuse b\nnew');
  assert.deepEqual(await prompts(), ['send me', 'refuse a', 'refuse b']);
  // The user goes on typing on a line that came back; the next one back never splits it.
  await box.fill('refuse c');
  await box.press('Enter');
  await box.fill('refuse d');
  await box.press('Enter');
  await refuseNext();
  await boxHas('refuse c');
  await box.fill((await box.inputValue()) + ' after review');
  await refuseNext();
  await boxHas('refuse d');
  assert.equal(await box.inputValue(), 'refuse c after review\nrefuse d');
  // PR 3b: paste, drop and the paperclip attach; the chips go with the send (files alone send), a refused send hands its
  // file back, and a fifth file is refused with the old screen's words.
  await box.fill('');
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const chipNames = () => page.locator('[data-slot="attach-chip"]').allInnerTexts().then(a => a.map(x => x.trim()));
  const put = (kind, files) => page.evaluate(({ kind, files }) => {
    const dt = new DataTransfer();
    for (const f of files) dt.items.add(new File([f.png ? Uint8Array.from(atob(f.png), c => c.charCodeAt(0)) : f.text], f.name, { type: f.type }));
    const at = kind === 'paste' ? document.querySelector('[data-slot="chat-dock"] textarea') : document.querySelector('[data-slot="chat-main"]');
    at.dispatchEvent(kind === 'paste' ? new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
  }, { kind, files });
  await put('paste', [{ name: 'notes.txt', type: 'text/plain', text: 'hi' }]);
  await put('drop', [{ name: 'dot.png', type: 'image/png', png: PNG }]);
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'more.md', mimeType: 'text/markdown', buffer: Buffer.from('# more') });
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 3);
  assert.deepEqual(await chipNames(), ['notes.txt', 'dot.png', 'more.md']);
  await page.getByRole('button', { name: 'Remove more.md' }).click();
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'prompt').length === 6);
  const last = () => page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').at(-1)[1]);
  const sent = await last();
  assert.equal(sent.text, '', 'files alone send');
  assert.deepEqual(sent.files.map(f => [f.name, atob(f.data)]), [['notes.txt', 'hi']]);
  assert.equal(sent.images.length, 1);
  assert.match(sent.images[0].mimeType, /^image\//);
  assert.deepEqual(await chipNames(), [], 'the chips went with it');
  await put('paste', [{ name: 'keep.txt', type: 'text/plain', text: 'k' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await box.fill('refuse e');
  await box.press('Enter');
  await refuseNext();
  await boxHas('refuse e');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  assert.deepEqual(await chipNames(), ['keep.txt'], 'the refused file came back');
  // Two refused sends with files: the files come back in the order sent, as the text does, ahead of one
  // attached since.
  await box.fill('refuse f');
  await box.press('Enter');
  await put('paste', [{ name: 'g.txt', type: 'text/plain', text: 'g' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await box.fill('refuse g');
  await box.press('Enter');
  await put('paste', [{ name: 'since.txt', type: 'text/plain', text: 's' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await refuseNext();
  await refuseNext();
  await boxHas('refuse g');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 3);
  assert.equal(await box.inputValue(), 'refuse f\nrefuse g');
  assert.deepEqual(await chipNames(), ['keep.txt', 'g.txt', 'since.txt']);
  for (const n of ['g.txt', 'since.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  // A returned file the user removed no longer counts, so the next one comes back ahead of a file
  // attached since, as its text does.
  await box.fill('refuse h');
  await box.press('Enter');
  await put('paste', [{ name: 'h2.txt', type: 'text/plain', text: 'h' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await box.fill('refuse i');
  await box.press('Enter');
  await refuseNext();
  await boxHas('refuse h');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await page.getByRole('button', { name: 'Remove keep.txt' }).click();
  await put('paste', [{ name: 'new.txt', type: 'text/plain', text: 'n' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await refuseNext();
  await boxHas('refuse i');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 2);
  assert.equal(await box.inputValue(), 'refuse h\nrefuse i');
  assert.deepEqual(await chipNames(), ['h2.txt', 'new.txt']);
  for (const n of ['h2.txt', 'new.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  // Two refused messages of files alone come back in the order sent (no text marks where they go).
  await box.fill('');
  for (const n of ['refuse1.txt', 'refuse2.txt']) {
    await put('paste', [{ name: n, type: 'text/plain', text: n }]);
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 0);
  }
  await refuseNext();
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await refuseNext();
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 2);
  assert.deepEqual(await chipNames(), ['refuse1.txt', 'refuse2.txt']);
  for (const n of ['refuse1.txt', 'refuse2.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  // Row 98: two refused sends of three pictures each. The box takes the first; the second would make it six pictures, over
  // the four one message may carry, so it waits whole and comes into the box once the box is sent.
  const dots = n => [1, 2, 3].map(i => ({ name: `${n}${i}.png`, type: 'image/png', png: PNG }));
  for (const n of ['l', 'm']) {
    await put('drop', dots(n));
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 3);
    await box.fill('refuse ' + n);
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 0);
  }
  await refuseNext();
  await boxHas('refuse l');
  await refuseNext();
  await page.getByText('1 more handed-back message waits. It goes in the box after this one is sent.').waitFor();
  assert.equal(await box.inputValue(), 'refuse l');
  assert.deepEqual(await chipNames(), ['l1.png', 'l2.png', 'l3.png']);
  await box.fill('sent l');
  await box.press('Enter');
  await boxHas('refuse m');
  assert.deepEqual(await chipNames(), ['m1.png', 'm2.png', 'm3.png'], 'the waiting one came in whole');
  assert.equal(await page.getByText('more handed-back message').count(), 0);
  assert.equal((await last()).images.length, 3, 'the box went with its own three');
  for (const n of ['m1.png', 'm2.png', 'm3.png']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  await box.fill('');
  // A refused send over a limit on its own comes back into the empty box to be cut, never out of reach.
  const BIG = 'refuse ' + 'y'.repeat(100_000); // the bridge here refuses only what starts 'refuse'
  await box.fill(BIG);
  await box.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === '');
  await refuseNext();
  await page.waitForFunction(n => document.querySelector('[data-slot="chat-dock"] textarea').value.length === n, BIG.length);
  assert.equal(await page.locator('[data-slot="waiting-status"]').count(), 0, 'it came back, it does not wait');
  // A box emptied by hand takes the next waiting one at once (nothing waits behind a box that cannot be sent).
  await box.fill('');
  for (const n of ['n', 'o']) {
    await put('drop', dots(n));
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 3);
    await box.fill('refuse ' + n);
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 0);
  }
  await refuseNext();
  await boxHas('refuse n');
  await refuseNext();
  await page.locator('[data-slot="waiting-status"]').waitFor();
  for (const n of ['n1.png', 'n2.png', 'n3.png']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  await box.fill('');
  await boxHas('refuse o');
  assert.deepEqual(await chipNames(), ['o1.png', 'o2.png', 'o3.png']);
  for (const n of ['o1.png', 'o2.png', 'o3.png']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  await box.fill('');
  // The user edits a returned message so it no longer starts the box; the next one back puts its text
  // and its file first together, never its text first and its file second.
  for (const n of ['j', 'k']) {
    await put('paste', [{ name: n + '.txt', type: 'text/plain', text: n }]);
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
    await box.fill('refuse ' + n);
    await box.press('Enter');
    await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 0);
  }
  await refuseNext();
  await boxHas('refuse j');
  await box.fill('changed j');
  await refuseNext();
  await boxHas('refuse k');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 2);
  assert.equal(await box.inputValue(), 'refuse k\nchanged j');
  assert.deepEqual(await chipNames(), ['k.txt', 'j.txt']);
  for (const n of ['j.txt', 'k.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  await box.fill('');
  await put('paste', [{ name: 'keep.txt', type: 'text/plain', text: 'k' }]);
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await put('paste', ['a', 'b', 'c', 'd'].map(n => ({ name: n + '.txt', type: 'text/plain', text: n })));
  await page.getByText('Not attached: Four files a message at most.').waitFor();
  assert.deepEqual(await chipNames(), ['keep.txt', 'a.txt', 'b.txt', 'c.txt']);
  // A big text paste that cannot attach (four files already) goes in as text where it was pasted; Ctrl+Shift+V keeps
  // a big paste as text (the page leaves the paste to the browser).
  const LONG = 'x'.repeat(6000);
  const pasteText = (text, plainKey = false) => page.evaluate(({ text, plainKey }) => {
    const ta = document.querySelector('[data-slot="chat-dock"] textarea'), dt = new DataTransfer();
    dt.setData('text/plain', text);
    if (plainKey) ta.dispatchEvent(new KeyboardEvent('keydown', { key: 'V', code: 'KeyV', ctrlKey: true, shiftKey: true, bubbles: true }));
    return ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, { text, plainKey });
  await box.fill('ab');
  await box.evaluate(ta => ta.setSelectionRange(1, 1));
  assert.equal(await pasteText(LONG), false, 'a big paste is taken to attach');
  await boxHas('a' + LONG + 'b');
  assert.deepEqual(await chipNames(), ['keep.txt', 'a.txt', 'b.txt', 'c.txt'], 'the four files stay');
  assert.equal(await pasteText(LONG, true), true, 'Ctrl+Shift+V leaves it to paste as text');
  for (const n of ['keep.txt', 'a.txt', 'b.txt', 'c.txt']) await page.getByRole('button', { name: 'Remove ' + n }).click();
  // A send while a file still reads is refused, so the text never leaves without it.
  await page.evaluate(() => {
    const read = FileReader.prototype.readAsDataURL, held = new Promise(r => { window.__release = r; });
    FileReader.prototype.readAsDataURL = function (blob) { held.then(() => read.call(this, blob)); };
  });
  await box.fill('see the log');
  await put('paste', [{ name: 'slow.txt', type: 'text/plain', text: 'slow' }]);
  await page.getByText('Adding…', { exact: true }).waitFor(); // said 300 ms into a read, over what Send said before it
  const before = await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').length);
  await box.press('Enter');
  await page.getByText('Still adding a file or folder. Send again in a moment.').waitFor();
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').length), before, 'nothing sent while it reads');
  assert.equal(await box.inputValue(), 'see the log', 'the text stays in the box');
  await page.evaluate(() => window.__release());
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="attach-chip"]').length === 1);
  await box.press('Enter');
  // Sends go one at a time and this page's prompts wait to be refused: let the older ones go until this one is asked.
  await page.waitForFunction(() => { (window.__holds || []).splice(0).forEach(r => r()); return window.__calls.some(c => c[0] === 'prompt' && c[1].text === 'see the log'); }, null, { polling: 50 });
  const withFile = await page.evaluate(() => window.__calls.find(c => c[0] === 'prompt' && c[1].text === 'see the log')[1]);
  assert.equal(withFile.text, 'see the log');
  assert.deepEqual(withFile.files.map(f => [f.name, atob(f.data)]), [['slow.txt', 'slow']], 'the text and the file go together');
  // The rail picked on one chat does not empty another agent's menu; a model the agent no longer lists is named as it is.
  await trigger.click();
  await pop.getByRole('button', { name: 'Claude', exact: true }).click();
  await page.keyboard.press('Escape');
  await page.getByText('Old chat', { exact: true }).first().click();
  await page.waitForFunction(() => document.querySelector('[data-slot="model-menu-trigger"]')?.innerText.trim() === 'gone');
  await trigger.click();
  // Old chat has no message, so a click on a name would move it: its menu opens on its own agent, whatever rail was picked before.
  await pop.getByText('Fresh', { exact: true }).waitFor();
  assert.equal(await pop.locator('[data-slot="model-menu-note"]').innerText(), 'This chat was on gone, which Codex no longer lists. Pick one of these.');
  // The click on another agent's name replaces the chat, and a model picked while it changes over is the new chat's; a file chosen in a picker opened while it changes over lands in the
  // new chat's box.
  await pop.getByRole('button', { name: 'Claude', exact: true }).click();
  await pop.getByText('Deep', { exact: true }).click();
  await page.waitForFunction(() => window.__delHolds?.length === 1);
  await page.keyboard.press('Escape');
  const [late] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await page.evaluate(() => window.__delHolds.splice(0).forEach(r => r()));
  await page.waitForFunction(() => document.querySelector('[data-slot="model-menu-trigger"]')?.innerText.trim() === 'Deep');
  await late.setFiles({ name: 'late.md', mimeType: 'text/markdown', buffer: Buffer.from('# late') });
  await page.getByText('late.md', { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(await page.locator('[data-slot="attach-chip"]').allInnerTexts().then(a => a.map(x => x.trim())), ['late.md']);
  // Ctrl Tab goes back to the chat shown before the replaced one, not to the replaced one.
  await page.keyboard.press('Control+Tab');
  await page.locator('[data-slot="sidebar-thread-card"][data-active="true"]', { hasText: 'Deploy check' }).waitFor({ timeout: 5000 });
  // The delete never got through, so Old chat is still listed: a file added there once it is opened again stays there.
  await page.getByText('Old chat', { exact: true }).first().click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="attach-chip"]'));
  const [back] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await back.setFiles({ name: 'old.md', mimeType: 'text/markdown', buffer: Buffer.from('# old') });
  await page.getByText('old.md', { exact: true }).waitFor({ timeout: 5000 });
  assert.deepEqual(await page.locator('[data-slot="attach-chip"]').allInnerTexts().then(a => a.map(x => x.trim())), ['old.md']);
  // Row 100: a dropped folder goes in the box as its path line, a file dropped with it is still attached, a refused one
  // says why, and the line goes with the send.
  await box.fill('look here');
  await put('drop', [{ name: 'proj', type: 'inode/directory', text: '' }, { name: 'note.txt', type: 'text/plain', text: 'n' }]);
  await boxHas('Folder: /data/proj');
  await page.getByText('note.txt', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(await box.inputValue(), 'look here\nFolder: /data/proj');
  await put('drop', [{ name: 'gone', type: 'inode/directory', text: '' }]);
  await page.getByText('Not added: that folder is not there any more.').waitFor();
  assert.equal(await box.inputValue(), 'look here\nFolder: /data/proj', 'a refused folder adds nothing');
  // A folder that goes in clears the old folder refusal; one over the text cap is refused, like a quote.
  await put('drop', [{ name: 'docs', type: 'inode/directory', text: '' }]);
  await boxHas('Folder: /data/docs');
  await page.getByText('Not added: that folder is not there any more.').waitFor({ state: 'detached' });
  const full = 'x'.repeat(MAX_TEXT - 5);
  await box.fill(full);
  await put('drop', [{ name: 'proj', type: 'inode/directory', text: '' }]);
  await page.getByText(/^Not added: with what is in the box, it would be over the/).waitFor();
  assert.equal(await box.inputValue(), full, 'a folder over the cap adds nothing');
  await box.fill('look here');
  // Typing clears what the box said, as on the old screen.
  await page.getByText(/^Not added: with what is in the box, it would be over the/).waitFor({ state: 'detached', timeout: 3000 });
  await put('drop', [{ name: 'docs', type: 'inode/directory', text: '' }]);
  await boxHas('look here\nFolder: /data/docs');
  await page.getByText(/^Not added: with what is in the box, it would be over the/).waitFor({ state: 'detached' });
  await box.fill('look here\nFolder: /data/proj');
  // A send made while a folder's path is still being looked up waits for it, like a file still being read.
  const folderSends = (await prompts()).length;
  await put('drop', [{ name: 'slow', type: 'inode/directory', text: '' }]);
  await page.waitForFunction(() => window.__slow);
  await box.press('Enter');
  await page.getByText('Still adding a file or folder. Send again in a moment.').waitFor();
  assert.equal((await prompts()).length, folderSends, 'nothing sent while the folder is looked up');
  await page.evaluate(() => window.__slow());
  await boxHas('Folder: /data/slow');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt' && c[1].text === 'look here\nFolder: /data/proj\nFolder: /data/slow'));
  assert.deepEqual(errors, []);
});

test('quote context: the sentence around a pick, the nearest match, and the line it sends', () => {
  const f = 'First one here. The second has the pick inside it, see. Third comes after.\nA new line.';
  const at = (w) => f.indexOf(w);
  assert.deepEqual(quoteContext(f, at('the pick'), 8), { before: 'The second has ', after: ' inside it, see.' });
  // A pick that starts or ends a sentence takes the whole one next to it on that side.
  assert.deepEqual(quoteContext(f, at('Third'), 5), { before: 'The second has the pick inside it, see. ', after: ' comes after.' });
  assert.deepEqual(quoteContext(f, at('see.'), 4), { before: 'The second has the pick inside it, ', after: ' Third comes after.' });
  assert.deepEqual(quoteContext(f, 0, f.length), {}, 'the whole reply has no context');
  assert.equal(quoteContext('x'.repeat(900) + 'pick', 900, 4).before.length, 300, 'a side is at most 300 characters');
  assert.equal(nearestAt('ab ab ab', 'ab', 4), 3);
  assert.equal(nearestAt('ab ab ab', 'ab', 7), 6);
  assert.equal(nearestAt('changed', 'gone', 0), -1);
  assert.equal(quoted([{ text: 'the pick', before: 'The second has ', after: ' inside it.', comment: 'why?' }], 'go'), '> the pick\n\nIn context: The second has [quoted part] inside it.\n\nwhy?\n\ngo');
  assert.equal(quoted([{ text: 'all of it', comment: '' }], 'go'), '> all of it\n\ngo', 'a quote with no context sends as before');
});

// A reply is drawn as Markdown (helpers.mjs mdReply, as the old screen draws it): bold, a list, a table, a coloured code
// block with Copy, a link that opens through main with its host shown, and raw HTML as text. A pick across the bold word
// reads as drawn ("Here is bold text."), not as the separate pieces the page holds.
test('/next live: a reply is drawn as Markdown; a pick across a bold word quotes the words as they read', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const reply = 'Here is **bold** text.\n\n- one\n- two\n\n| a | b |\n|---|---|\n| 1 | 2 |\n\n```js\nconst x = 1\n```\n\nSee [the docs](https://example.com/docs) <img src=x onerror="window.__pwned=1">\n\n```py\n' + Array.from({ length: 30 }, (_, i) => `n${i} = ${i}`).join('\n') + '\n```';
  const history = [ev(1, A, 'user', { text: 'Show me' }), chunk(2, A, reply), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ LIST, history }) => {
    Object.defineProperty(navigator, 'clipboard', { value: { writeText: async (s) => { (window.__copied ||= []).push(s); },
      write: async ([it]) => { (window.__copied ||= []).push(await (await it.getType('text/plain')).text()); window.__html = await (await it.getType('text/html')).text(); } } });
    window.p9 = {
      openLink: async (url) => { (window.__opened ||= []).push(url); },
      chat: async (action, body) => {
        (window.__calls ||= []).push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'prompt') return { status: 202, body: {} };
        return new Promise(() => {});
      },
    };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const md = page.locator('[data-reply] [data-md]');
  await md.locator('strong').waitFor({ timeout: 15000 });
  assert.equal(await md.locator('strong').innerText(), 'bold');
  assert.deepEqual(await md.locator('li').allInnerTexts(), ['one', 'two']);
  assert.deepEqual(await md.locator('td').allInnerTexts(), ['1', '2']);
  // Each fence is a Code Block, coloured by Shiki with the look's own colours (next.css --shiki-*).
  const blocks = md.locator('[data-slot="code-block"]'), cb = blocks.first();
  await cb.locator('span[style*="--shiki-token"]').first().waitFor({ timeout: 10000 });
  assert.equal(await blocks.count(), 2);
  assert.equal(await md.locator('a.link').getAttribute('href'), 'https://example.com/docs');
  assert.equal(await md.locator('.link-host').innerText(), '(example.com)');
  assert.equal(await page.locator('[data-reply] img').count(), 0, 'raw HTML is not drawn');
  assert.match(await md.innerText(), /<img src=x onerror=/);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT markdown ' + (await page.locator('[data-reply]').screenshot()).toString('base64'));
  // Copy copies the block and says so; the link asks first, showing the whole address, then opens through main.
  // Copy copies the plain text and, for rich text, the same lines with their colours written in.
  await cb.locator('[data-slot="code-block-copy-button"]').click();
  await page.waitForFunction(() => window.__copied?.length, null, { timeout: 5000 }).catch(() => {});
  assert.equal(await page.evaluate(() => window.__copied?.length), 1, 'one copy: ' + JSON.stringify(errors));
  assert.equal(await page.evaluate(() => window.__copied[0]), 'const x = 1');
  const html = await page.evaluate(() => window.__html);
  assert.match(html, /^<pre[^>]*>.*<span style="color: [a-z]+\(/s, 'the colours go with it');
  assert.doesNotMatch(html, /var\(/, 'as colours, not the page\'s variables');
  await cb.locator('[data-slot="code-block-copy-button"][aria-label="Copied"]').waitFor();
  // A copy the browser refuses says so, with why, as the old button did.
  await page.evaluate(() => { navigator.clipboard.write = navigator.clipboard.writeText = async () => { throw new Error('denied'); }; });
  await cb.locator('[data-slot="code-block-copy-button"]').click();
  assert.equal(await cb.locator('[data-slot="code-block-copy-button"][aria-label="Copy failed"]').getAttribute('title'), 'denied');
  // The language is picked from a list: Plain text draws it uncoloured, JavaScript colours it again.
  await cb.getByRole('button', { name: 'Language: JavaScript' }).click();
  await page.getByRole('menuitemradio', { name: 'Plain text' }).click();
  await cb.getByRole('button', { name: 'Language: Plain text' }).waitFor();
  assert.equal(await cb.locator('span[style*="--shiki-token"]').count(), 0);
  await cb.getByRole('button', { name: 'Language: Plain text' }).click();
  await page.getByRole('menuitemradio', { name: 'JavaScript' }).click();
  await cb.locator('span[style*="--shiki-token"]').first().waitFor({ timeout: 5000 });
  // A long block starts folded with Show more; the short one has none.
  const long = blocks.nth(1), more = long.getByRole('button', { name: 'Show more' });
  assert.equal(await cb.getByRole('button', { name: 'Show more' }).count(), 0);
  const folded = await long.locator('[data-slot="code-block-content"]').evaluate((pre) => pre.clientHeight);
  await more.click();
  await long.getByRole('button', { name: 'Show less' }).waitFor();
  assert.ok(await long.locator('[data-slot="code-block-content"]').evaluate((pre, h) => pre.clientHeight > h + 100, folded), 'Show more opens it to its full height');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT code-blocks ' + (await page.locator('[data-reply]').screenshot()).toString('base64'));
  const ask = page.locator('[data-slot="link-ask"]');
  await md.locator('a.link').click();
  await ask.getByText('https://example.com/docs', { exact: true }).waitFor();
  await ask.getByRole('button', { name: 'Cancel' }).click();
  await ask.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.__opened?.length ?? 0), 0, 'Cancel opens nothing');
  await md.locator('a.link').click();
  await ask.getByRole('button', { name: "Open, don't ask again" }).click();
  await page.waitForFunction(() => window.__opened?.length === 1);
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-link-ok')), '1');
  await md.locator('a.link').click();
  await page.waitForFunction(() => window.__opened?.length === 2);
  assert.equal(await ask.count(), 0, 'no question once told not to ask');
  assert.deepEqual(await page.evaluate(() => window.__opened), ['https://example.com/docs', 'https://example.com/docs']);
  // A pick from "Here" to "text." spans three text nodes; the chip and the sent quote read it as one sentence.
  await page.evaluate(() => {
    // Picked words are in sight (the page drops a pick scrolled out of the thread); Show more above can scroll it away.
    const el = document.querySelector('[data-reply]'), w = document.createTreeWalker(el.querySelector('p'), NodeFilter.SHOW_TEXT), nodes = [];
    el.querySelector('p').scrollIntoView({ block: 'center' });
    for (let n = w.nextNode(); n; n = w.nextNode()) nodes.push(n);
    const r = document.createRange(); r.setStart(nodes[0], 0); r.setEnd(nodes.at(-1), nodes.at(-1).data.length);
    getSelection().removeAllRanges(); getSelection().addRange(r);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('[data-slot="comment-pop"]').click();
  const boxIn = page.locator('[data-slot="quote-box"] textarea');
  await boxIn.fill('why bold?');
  await boxIn.press('Enter');
  await page.locator('[data-slot="quote-chip"]').first().waitFor();
  assert.equal((await page.locator('[data-slot="quote-chip"]').innerText()).trim(), '“Here is bold text.” · why bold?');
  await page.getByTitle('Show the quoted reply').click();
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('p9-quote-flash') ?? []].map(r => r.toString()).join()), 'Here is bold text.', 'the flash covers the words as drawn');
  // A pick across two lines of a Code Block quotes them as two lines.
  await page.evaluate(() => {
    const el = document.querySelector('[data-reply]'), lines = el.querySelectorAll('[data-slot="code-block"]')[1].querySelectorAll('[data-slot="code-block-line-content"]');
    lines[0].scrollIntoView({ block: 'center' });
    const r = document.createRange(); r.setStart(lines[0], 0); r.setEnd(lines[1], lines[1].childNodes.length);
    getSelection().removeAllRanges(); getSelection().addRange(r);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('[data-slot="comment-pop"]').click();
  await boxIn.fill('two lines');
  await boxIn.press('Enter');
  await page.locator('[data-slot="quote-chip"]').nth(1).waitFor();
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('go');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  const said = await page.evaluate(() => window.__calls.find(c => c[0] === 'prompt')[1].text);
  assert.match(said, /^> Here is bold text\.\n\n/);
  assert.match(said, /n0 = 0\n(> )?n1 = 1/, 'the code lines stay two lines: ' + said);
  assert.equal(await page.evaluate(() => window.__pwned), undefined);
  assert.deepEqual(errors, []);
});

// A long line in a reply's code wraps from the start; the button turns it off and on again, and Copy gives the text as
// written, with no line breaks from the wrapping. One huge line starts folded, so it does not fill the thread.
// Code under a numbered step, drawn without the button, wraps too.
test('/next live: a long code line wraps by default on desktop and phone, Wrap lines turns it off, and Copy adds no line breaks', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const code = `curl -X POST https://example.com/api/orders -H "Content-Type: application/json" -d '{"items":[{"sku":"mug-blue","count":2},{"sku":"plate-white","count":4}]}'\n  echo ${'x'.repeat(200)}`;
  const mugs = JSON.stringify(Array(900).fill('mug')), step = 'pnpm exec tool --name ' + 'long-value '.repeat(20) + 'y'.repeat(150);
  const history = [ev(1, A, 'user', { text: 'Show me' }), chunk(2, A, 'Send the order:\n\n```sh\n' + code + '\n```\n\n```json\n' + mugs + '\n```\n\n1. Run this:\n\n   ```sh\n   ' + step + '\n   ```'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  for (const [say, viewport] of [['desktop', { width: 1100, height: 700 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(({ LIST, history }) => {
      Object.defineProperty(navigator, 'clipboard', { value: { write: async ([it]) => { window.__copied = await (await it.getType('text/plain')).text(); } } });
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter((e) => body.only.includes(e.conversation)), cursor: 3 } };
        return new Promise(() => {});
      } };
    }, { LIST, history });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const md = page.locator('[data-reply] [data-md]'), fits = (pre) => pre.evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth);
    const block = md.locator('[data-slot="code-block"]').first(), huge = md.locator('[data-slot="code-block"]').nth(1), pre = block.locator('[data-slot="code-block-content"]'), wrap = block.getByRole('button', { name: 'Wrap lines' });
    await block.locator('span[style*="--shiki-token"]').first().waitFor({ timeout: 15000 });
    assert.equal(await wrap.getAttribute('aria-pressed'), 'true');
    assert.ok(await fits(pre), `${say}: a long line wraps`);
    if (!process.env.GITHUB_ACTIONS) for (const look of ['dark', 'light']) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), look === 'dark');
      await page.waitForTimeout(500); // the colours fade over
      console.log(`P9_SHOT code-wrap-${say}-${look} ` + (await page.screenshot()).toString('base64'));
    }
    await block.locator('[data-slot="code-block-copy-button"]').click();
    await block.locator('[data-slot="code-block-copy-button"][aria-label="Copied"]').waitFor();
    assert.equal(await page.evaluate(() => window.__copied), code, `${say}: Copy gives the text as written`);
    await wrap.click();
    assert.equal(await wrap.getAttribute('aria-pressed'), 'false');
    assert.ok(!await fits(pre), `${say}: with the button off, the line scrolls sideways`);
    await wrap.click();
    assert.ok(await fits(pre), `${say}: and wraps again`);
    assert.equal(await block.getByRole('button', { name: 'Show more' }).count(), 0, `${say}: a short block has no Show more`);
    const more = huge.getByRole('button', { name: 'Show more' }), tall = () => huge.locator('[data-slot="code-block-content"]').evaluate((el) => el.clientHeight);
    await more.waitFor();
    assert.ok(await tall() <= 400, `${say}: one huge line starts folded`);
    await huge.locator('[data-slot="code-block-copy-button"]').click();
    await huge.locator('[data-slot="code-block-copy-button"][aria-label="Copied"]').waitFor();
    assert.equal(await page.evaluate(() => window.__copied), mugs, `${say}: Copy on a folded block takes all of it`);
    const listed = md.locator('li pre'), copy = md.locator('li [data-copycode]');
    assert.ok(await fits(listed), `${say}: code under a numbered step wraps`);
    const [button, words] = [await copy.boundingBox(), await listed.locator('code').boundingBox()];
    assert.ok(button.y + button.height <= words.y + 1, `${say}: its Copy button covers no text`);
    if (!process.env.GITHUB_ACTIONS) for (const look of ['dark', 'light']) {
      await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), look === 'dark');
      await listed.scrollIntoViewIfNeeded();
      await page.waitForTimeout(500);
      console.log(`P9_SHOT code-list-${say}-${look} ` + (await page.screenshot()).toString('base64'));
    }
    await more.click();
    assert.ok(await tall() > 600, `${say}: Show more opens it`);
    await huge.getByRole('button', { name: 'Wrap lines' }).click();
    assert.equal(await huge.getByRole('button', { name: /^Show/ }).count(), 0, `${say}: unwrapped it is one row, with nothing to fold`);
    assert.deepEqual(errors, []);
    await page.close();
  }
});

// A block that grows past the fold while its reply streams in stops at the folded height: it never gets shorter. Opened,
// it stays open as more arrives. A finished one is drawn folded from the start, and a new width counts its rows again.
test('/next live: a streaming code block never gets shorter as it folds, stays open once opened, and a finished one does not flash', { timeout: 150000 }, async (t) => {
  const { server, browser } = await openDist(t);
  await atOnce([['desktop', { width: 1100, height: 700 }], ['phone', { width: 390, height: 844 }]].flatMap((size) => ['one long line', 'many short lines'].map((kind) => [...size, kind])), async ([say, viewport, kind]) => {
    const is = `${say}, ${kind}`, piece = kind === 'one long line' ? '"mug",'.repeat(10) : 'const a = 1;\n', count = 40;
    const page = await browser.newPage({ viewport });
    const errors = []; page.on('pageerror', (e) => errors.push(e.message));
    await page.addInitScript(({ LIST, A, piece, count, close, first }) => {
      Object.defineProperty(navigator, 'clipboard', { value: { write: async ([it]) => { window.__copied = await (await it.getType('text/plain')).text(); } } });
      // Every height the first block has on screen, one per change; the second load gets the same reply, finished.
      window.heights = [];
      const watch = () => { const b = document.querySelector('[data-reply] [data-slot="code-block"]'), h = b && Math.round(b.getBoundingClientRect().height); if (h && h !== window.heights.at(-1)) window.heights.push(h); requestAnimationFrame(watch); };
      requestAnimationFrame(watch);
      const whole = location.search.includes('whole'), id = first[1].data.messageId;
      const ev = (cursor, data, type = 'update') => ({ cursor, conversation: A, type, at: Date.now(), data });
      const part = (cursor, text) => ev(cursor, { ...first[1].data, content: { type: 'text', text } });
      const history = whole ? [first[0], part(2, first[1].data.content.text + piece.repeat(count) + close), ev(3, { stopReason: 'end_turn' }, 'turn-end')] : first;
      let sent = 0; window.upTo = 30;
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter((e) => body.only.includes(e.conversation)), cursor: 999 } };
        if (action === 'events' && !whole) {
          await new Promise((r) => setTimeout(r, 60));
          if (sent >= window.upTo) { window.sent = sent; return { status: 200, body: { events: [], cursor: body.after } }; }
          sent++;
          const events = [part(999 + sent, piece)];
          if (sent === count) events.push(part(1000 + sent, close), ev(1001 + sent, { stopReason: 'end_turn' }, 'turn-end'));
          return { status: 200, body: { events, cursor: events.at(-1).cursor } };
        }
        return new Promise(() => {});
      } };
    }, { LIST, A, piece, count, close: piece.endsWith('\n') ? '```' : '\n```', first: [ev(1, A, 'user', { text: 'Show me' }), chunk(2, A, 'Here it is:\n\n```js\n')] });
    const url = `http://127.0.0.1:${server.address().port}/next/`;
    await page.goto(url);
    const block = page.locator('[data-reply] [data-slot="code-block"]').first(), tall = () => block.evaluate((el) => Math.round(el.getBoundingClientRect().height));
    const drops = async () => (await page.evaluate(() => window.heights)).filter((h, i, all) => i && h < all[i - 1] - 1);
    await page.waitForFunction(() => window.sent === 30, null, { timeout: 20000 });
    console.log(`P9_HEIGHTS ${is}: ` + JSON.stringify(await page.evaluate(() => window.heights)));
    assert.deepEqual(await drops(), [], `${is}: the block never gets shorter while it streams`);
    const folded = await tall(), more = block.getByRole('button', { name: 'Show more' });
    // On the desktop the long line is still short of the fold here; the finished one below is past it.
    const folds = await more.count() > 0;
    if (folds) { await more.click(); assert.ok(await tall() > folded, `${is}: Show more opens it mid-stream`); }
    await page.evaluate(() => { window.upTo = 40; });
    await page.waitForFunction(() => window.sent === 40, null, { timeout: 20000 });
    await block.locator('span[style*="--shiki-token"]').first().waitFor({ timeout: 15000 });
    assert.deepEqual(await drops(), [], `${is}: nor when the reply ends`);
    if (folds) assert.equal(await block.getByRole('button', { name: 'Show less' }).count(), 1, `${is}: opened, it stays open while text arrives and when the reply ends`);

    await page.goto(url + '?whole');
    await more.waitFor({ timeout: 15000 });
    await block.locator('span[style*="--shiki-token"]').first().waitFor({ timeout: 15000 });
    const seen = await page.evaluate(() => window.heights);
    assert.equal(seen.length, 1, `${is}: a finished block is drawn folded at once (${seen})`);
    const shots = async (name) => {
      if (!process.env.GITHUB_ACTIONS) for (const theme of ['dark', 'light']) {
        await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), theme === 'dark');
        await page.waitForTimeout(500);
        console.log(`P9_SHOT ${name}-${theme} ` + (await page.screenshot()).toString('base64'));
      }
    };
    if (say === 'desktop') await shots(`fold-desktop-${kind.split(' ')[0]}`); // before the Copy click, which scrolls up to the button
    await block.locator('[data-slot="code-block-copy-button"]').click();
    await block.locator('[data-slot="code-block-copy-button"][aria-label="Copied"]').waitFor();
    assert.equal(await page.evaluate(() => window.__copied), piece.repeat(count).replace(/\n$/, ''), `${is}: Copy on the folded block takes all of it`);
    if (say === 'phone' && kind === 'one long line') {
      for (const [name, height] of [['fold-phone', 844], ['fold-phone-keyboard', 508]]) {
        await page.setViewportSize({ width: 390, height });
        await shots(name);
      }
      await page.setViewportSize({ width: 1900, height: 900 });
      await more.waitFor({ state: 'detached', timeout: 5000 }).catch(() => {});
      const rows = await block.locator('code').evaluate((el) => Math.round(el.offsetHeight / parseFloat(getComputedStyle(el).lineHeight)));
      assert.equal(await more.count() > 0, rows > 16, `a wider window counts the rows again (${rows})`);
      await page.setViewportSize({ width: 390, height: 844 });
      await more.waitFor({ timeout: 5000 });
    }
    assert.deepEqual(errors, []);
    await page.close();
  });
});

test('/next quotes a reply or the part selected, with a comment, and sends it as quoted lines', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const into = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (o) { if (this.dataset?.reply) (window.__jumps ||= []).push(this.textContent); return into.call(this, o); };
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'prompt' && body.text.includes('hold')) return (window.__gate ||= new Promise(r => { window.__open = r; })).then(() => ({ status: 409, body: { error: 'turn-running' } }));
      if (action === 'prompt') return body.text.includes('refuse') ? { status: 409, body: { error: 'turn-running' } } : { status: 202, body: {} };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY: [...HISTORY, ev(9, A, 'approval', { request: 'r1', toolCall: { title: 'Edit a.ts', content: [{ type: 'diff', path: 'a.ts', oldText: 'old', newText: 'new' }] }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] })] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  // An approval's text goes once it is answered, so it offers no Quote and no Comment over a selection.
  await page.getByText('+ new').first().waitFor();
  assert.equal(await page.getByRole('button', { name: 'Quote this reply' }).count(), 2, 'the two replies only');
  assert.equal(await page.locator('[data-reply]').evaluateAll(a => a.filter(e => e.textContent.includes('+ new')).length), 0);
  const chips = () => page.locator('[data-slot="quote-chip"]').allInnerTexts().then(a => a.map(x => x.trim()));
  const boxIn = page.locator('[data-slot="quote-box"] textarea');
  // A closed box fades out before it leaves the page; the next one opens only after, so the box is always one.
  const gone = () => page.waitForFunction(() => !document.querySelector('[data-slot="quote-box"]'));
  // Add, Save, Cancel and Esc hand the cursor back to the message box, to type on.
  const focusIn = () => page.evaluate(() => document.activeElement === document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]'));
  // Quote on a whole reply: the box opens, Enter adds the chip with its comment.
  await page.getByRole('button', { name: 'Quote this reply' }).first().click();
  await boxIn.fill('why?');
  await boxIn.press('Enter');
  await gone();
  await page.locator('[data-slot="quote-chip"]').first().waitFor();
  assert.deepEqual(await chips(), ['“Reading it now.” · why?']);
  assert.equal(await focusIn(), true, 'after Add the cursor is back in the message box');
  // Part of a reply selected: a Comment button over it, which opens the same box; Esc closes it adding nothing.
  const pick = () => page.evaluate(() => {
    const el = document.querySelector('[data-reply]'), node = document.createTreeWalker(el, NodeFilter.SHOW_TEXT).nextNode(), r = document.createRange();
    r.setStart(node, 0); r.setEnd(node, 7); getSelection().removeAllRanges(); getSelection().addRange(r);
    el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await pick();
  await page.locator('[data-slot="comment-pop"]').click();
  await boxIn.fill('dropped');
  await boxIn.press('Escape');
  await gone();
  assert.equal(await focusIn(), true, 'after Esc the cursor is back in the message box');
  assert.equal(await page.locator('[data-slot="comment-pop"]').count(), 0, 'the button goes with the box');
  assert.equal((await chips()).length, 1, 'Esc adds nothing');
  await pick();
  await page.locator('[data-slot="comment-pop"]').click();
  await boxIn.fill('this word');
  await boxIn.press('Enter');
  await gone();
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="quote-chip"]').length === 2);
  assert.deepEqual(await chips(), ['“Reading it now.” · why?', '“Reading” · this word']);
  // The pencil edits a chip's comment; its text jumps to the reply; x removes it.
  await page.getByRole('button', { name: 'Edit the comment' }).first().click();
  assert.equal(await boxIn.inputValue(), 'why?');
  await boxIn.fill('why now?');
  await page.locator('[data-slot="quote-box"]').getByRole('button', { name: 'Save', exact: true }).click();
  await gone();
  await page.waitForFunction(() => document.querySelector('[data-slot="quote-chip"]')?.innerText.includes('why now?'));
  assert.equal(await focusIn(), true, 'after Save the cursor is back in the message box');
  await page.getByTitle('Show the quoted reply').first().click();
  assert.deepEqual(await page.evaluate(() => window.__jumps || []), ['Reading it now.'], 'the chip scrolls to its reply');
  await page.getByRole('button', { name: 'Remove quote' }).nth(1).click();
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?']);
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  const prompts = () => page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').map(c => c[1].text));
  // Clicking away keeps what was typed, for a new quote and for an edit.
  await page.getByRole('button', { name: 'Quote this reply' }).nth(1).click();
  await boxIn.fill('kept');
  await box.click();
  await gone();
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?', '“Live commit is 4b33af2a.” · kept']);
  await page.getByRole('button', { name: 'Edit the comment' }).nth(1).click();
  await boxIn.fill('kept again');
  await box.click();
  await gone();
  assert.equal((await chips())[1], '“Live commit is 4b33af2a.” · kept again');
  await page.getByRole('button', { name: 'Remove quote' }).nth(1).click();
  // Save checks the one-message limit as Add does: the box stays open and the chip keeps its comment.
  await box.fill('x'.repeat(99960));
  await page.getByRole('button', { name: 'Edit the comment' }).first().click();
  await boxIn.fill('y'.repeat(100));
  await boxIn.press('Enter');
  await page.getByText('Not saved: with what is in the box', { exact: false }).waitFor();
  assert.equal(await boxIn.count(), 1, 'the box stays open');
  await boxIn.press('Escape');
  await gone();
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?']);
  // A slash command goes alone; its quotes stay in the box.
  await box.fill('/goal status');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  assert.deepEqual(await prompts(), ['/goal status']);
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?'], 'the quote waits for the next message');
  // A refused send gives back its words as typed and its quotes as chips.
  await box.fill('refuse this');
  await box.press('Enter');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="quote-chip"]').length === 1 && window.__calls.filter(c => c[0] === 'prompt').length === 2);
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'refuse this');
  assert.equal((await prompts())[1], '> Reading it now.\n\nwhy now?\n\nrefuse this');
  assert.deepEqual(await chips(), ['“Reading it now.” · why now?']);
  // Sent as '> ' lines, then the comment, then what was typed; the chips clear.
  await box.fill('go on');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'prompt').length === 3);
  assert.equal((await prompts())[2], '> Reading it now.\n\nwhy now?\n\ngo on');
  assert.deepEqual(await chips(), [], 'the chips went with the message');
  // A part picked out of a reply carries the sentence around it as context; its chip flashes that part in the reply.
  // A scroll while the words are still in sight (the follow after a send) keeps the Comment button over them.
  await pick();
  await page.locator('[data-slot="comment-pop"]').waitFor();
  await page.locator('[data-slot="thread-scroll"]').evaluate(el => el.dispatchEvent(new Event('scroll')));
  await page.waitForTimeout(100);
  assert.equal(await page.locator('[data-slot="comment-pop"]').count(), 1, 'a scroll that leaves the words in sight keeps the Comment button');
  await page.locator('[data-slot="comment-pop"]').click();
  await boxIn.fill('this one');
  await boxIn.press('Enter');
  await gone();
  await page.getByTitle('Show the quoted reply').first().click();
  assert.equal(await page.evaluate(() => [...CSS.highlights.get('p9-quote-flash') ?? []].map(r => r.toString()).join()), 'Reading', 'the picked part flashes');
  await page.waitForFunction(() => !CSS.highlights.has('p9-quote-flash'), null, { timeout: 3000 });
  await box.fill('and');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'prompt').length === 4);
  assert.equal((await prompts())[3], '> Reading\n\nIn context: [quoted part] it now.\n\nthis one\n\nand');
  // Two quoted sends refused late, while a newer chip of the same reply is being edited: the words come back in order,
  // the chips in send order ahead of the newer one, and the open pencil still saves the chip it was opened on.
  const quote = async (n, c) => { await page.getByRole('button', { name: 'Quote this reply' }).nth(n).click(); await boxIn.fill(c); await boxIn.press('Enter'); await gone(); };
  await quote(0, 'a');
  await box.fill('hold one');
  await box.press('Enter');
  await quote(1, 'b');
  await box.fill('hold two');
  await box.press('Enter');
  await page.waitForFunction(() => window.__open);
  await quote(0, 'c');
  await page.getByRole('button', { name: 'Edit the comment' }).first().click();
  await boxIn.fill('c2');
  await page.evaluate(() => window.__open());
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'hold one\nhold two');
  assert.deepEqual(await chips(), ['“Reading it now.” · a', '“Live commit is 4b33af2a.” · b', '“Reading it now.” · c']);
  await boxIn.press('Enter');
  await gone();
  assert.deepEqual(await chips(), ['“Reading it now.” · a', '“Live commit is 4b33af2a.” · b', '“Reading it now.” · c2'], 'the edit lands on its own chip');
  // A long comment cuts the chip's words, never its pencil: a real click on it opens the comment.
  const long = 'a much longer comment that runs past the width of a chip';
  await quote(1, long);
  const fits = await page.evaluate(() => {
    const chip = [...document.querySelectorAll('[data-slot="quote-chip"]')].at(-1);
    const pen = chip.querySelector('[aria-label="Edit the comment"]').getBoundingClientRect();
    const box = chip.getBoundingClientRect();
    return pen.width > 0 && pen.left >= box.left && pen.right <= box.right;
  });
  assert.ok(fits, 'the whole pencil sits inside its chip');
  await page.getByRole('button', { name: 'Edit the comment' }).last().click({ timeout: 3000 });
  assert.equal(await boxIn.inputValue(), long);
  await boxIn.press('Escape');
  await gone();
  assert.deepEqual(errors, []);
});

test('/next live: Hide steps hides the tool calls and is kept; the newest artifact opens once at turn end, not over an open one, and its view steps between versions; a worker\'s approval shows under its title', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const W = '44444444-4444-4444-8444-444444444444';
  const live = [...LIST.map(c => (c.id === A ? { ...c, state: 'running' } : c)), { id: W, provider: 'codex', title: 'Worker one', folder: '/w', project: 'p1', created: T0, used: T0, state: 'turn', waiting: true, parent: A }];
  // The last reply before the page opened holds an artifact.
  // An approval reads exactly as sent: two spaces inside a quoted argument stay two, and each line is its own.
  const SPACED = 'Run a command in this chat\'s folder.\nCommand: ' + JSON.stringify('cp "two  spaces.txt" "/tmp/out  dir/"') + '\nFolder: "/tmp"';
  const history = [...HISTORY.slice(0, -1), ev(7, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n\n```html artifact panel Old page\n<p>old</p>\n```\n' }, messageId: 'm2' }), HISTORY.at(-1), ev(9, W, 'approval', { request: 'r7', toolCall: { title: SPACED }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] })];
  await page.addInitScript(({ LIST, HISTORY }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); HISTORY.push(...e); wake?.(); }; // a chat read again has what was sent
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST: live, HISTORY: history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const step = page.locator('[data-slot="step-group"]').first();
  await step.waitFor({ timeout: 15000 });
  // The worker's open approval, drawn in the chat that started it.
  await page.getByText('Asked by the worker “Worker one”. Your answer goes to it.', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await page.getByText('Worker needs approval', { exact: true }).count(), 1);
  assert.equal(await page.locator('[data-msg$=":ask:r7"] p.whitespace-pre-wrap').first().innerText(), SPACED, 'the approval does not read exactly as sent');
  assert.equal(await page.getByText('Sending a message declines this', { exact: false }).count(), 0, 'a send here does not decline the worker\'s ask');
  // The card's Waiting on you (the old card's sprint asks): the worker's open ask, how long it has waited, and a press goes to it.
  const waiting = page.locator('[data-slot="workspace-worker-asks"]');
  assert.match((await waiting.innerText()).replace(/\s+/g, ' '), /^Waiting on you Approval Worker one: .+ waited \S/i);
  // Scrolled to the top first, with the ask out of view, so the press is what brings it back.
  const inView = () => page.evaluate(() => { const r = document.querySelector('[data-msg$=":ask:r7"]')?.getBoundingClientRect(), v = document.querySelector('[data-slot="chat-main"] .next-gutter-stable')?.getBoundingClientRect(); return !!r && !!v && r.top >= v.top && r.bottom <= v.bottom; });
  // The thread here is shorter than the window: a tall space above it makes it scroll.
  // Then the reader scrolls up to the top: a view still at the end follows its scroller as it grows.
  await page.evaluate(() => new Promise((ok) => { document.querySelector('[data-slot="chat-main"] .next-gutter-stable').style.paddingTop = '2000px'; requestAnimationFrame(() => requestAnimationFrame(ok)); }));
  await page.evaluate(() => { const el = document.querySelector('[data-slot="chat-main"] .next-gutter-stable'); el.scrollTop = 0; el.dispatchEvent(new Event('scroll')); });
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-main"] .next-gutter-stable').scrollTop === 0);
  assert.equal(await inView(), false, 'the ask is out of view before the press');
  await waiting.getByRole('button').click();
  await page.waitForFunction(() => { const r = document.querySelector('[data-msg$=":ask:r7"]')?.getBoundingClientRect(), v = document.querySelector('[data-slot="chat-main"] .next-gutter-stable')?.getBoundingClientRect(); return !!r && !!v && r.top >= v.top && r.bottom <= v.bottom; });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-ask ' + (await page.screenshot()).toString('base64'));
  await page.evaluate(() => { document.querySelector('[data-slot="chat-main"] .next-gutter-stable').style.paddingTop = ''; });
  await page.getByRole('button', { name: 'Hide steps' }).click();
  await step.waitFor({ state: 'detached' });
  assert.equal(await page.getByText('Reading it now.', { exact: true }).count(), 1, 'the replies stay');
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-hide-steps')), '1', 'kept under the old screen\'s key');
  await page.reload();
  await page.getByRole('button', { name: 'Show steps' }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="step-group"]').count(), 0, 'still hidden after a reload');
  await page.getByRole('button', { name: 'Show steps' }).click();
  await step.waitFor();
  // A turn of the chat on screen ends: its newest artifact opens by itself.
  const view = page.locator('[data-slot="artifact-view"]'), frame = page.frameLocator('[data-slot="artifact-view"] iframe');
  const turn = async (n, src) => {
    await page.evaluate(([n, src]) => window.push({ cursor: n, conversation: '11111111-1111-4111-8111-111111111111', type: 'update', at: Date.now(),
      data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact panel Demo page\n<p>' + src + '</p>\n```\n' }, messageId: 'v' + n } }), [n, src]);
    // The box's Stop: this chat's own turn runs (the header's Stop all shows for the running worker already).
    await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ timeout: 10000 });
    assert.equal(await view.count(), 0, 'nothing opens while the turn runs');
    await page.evaluate(n => window.push({ cursor: n + 1, conversation: '11111111-1111-4111-8111-111111111111', type: 'turn-end', at: Date.now(), data: { stopReason: 'end_turn' } }), n);
    await view.waitFor({ timeout: 10000 });
  };
  // A turn that ends with the view open or nothing new.
  const ends = async (n, text) => {
    await page.evaluate(([n, text]) => window.push({ cursor: n, conversation: '11111111-1111-4111-8111-111111111111', type: 'update', at: Date.now(),
      data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text }, messageId: 'v' + n } }), [n, text]);
    // The chat's row says Working while its own turn runs (the box, with its Stop, is behind the open view).
    const stop = page.getByText(/^Working/);
    await stop.waitFor({ timeout: 10000 });
    await page.evaluate(n => window.push({ cursor: n + 1, conversation: '11111111-1111-4111-8111-111111111111', type: 'turn-end', at: Date.now(), data: { stopReason: 'end_turn' } }), n);
    await stop.waitFor({ state: 'detached', timeout: 10000 });
  };
  // A turn the agent starts with nothing new opens nothing: the artifact from before the page opened counts as seen.
  await ends(15, 'Nothing new.');
  await page.getByText('Nothing new.', { exact: true }).waitFor();
  assert.equal(await view.count(), 0, 'the artifact from before the page opened does not open');
  // The side cards closed (as in a window under 1400 px): an artifact still gets its tab.
  const cards = page.getByRole('button', { name: 'Toggle side cards' });
  if (await cards.getAttribute('aria-pressed') === 'true') await cards.click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Toggle side cards"]')?.getAttribute('aria-pressed') === 'false', null, { timeout: 3000 });
  await turn(20, 'one');
  await frame.getByText('one', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await view.getByRole('heading').innerText(), 'Demo page', 'one version has no version count');
  await putAway(page, 'artifact-view');
  await turn(30, 'two');
  await frame.getByText('two', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await view.getByRole('heading').innerText(), 'Demo page · version 2 of 2');
  assert.equal(await view.getByRole('button', { name: 'Newer version' }).count(), 0, 'the newest has no Newer');
  await view.getByRole('button', { name: 'Older version' }).click();
  await frame.getByText('one', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await view.getByRole('heading').innerText(), 'Demo page · version 1 of 2');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT versions ' + (await page.screenshot()).toString('base64'));
  await view.getByRole('button', { name: 'Newer version' }).click();
  await frame.getByText('two', { exact: true }).waitFor({ timeout: 15000 });
  // Full screen fills the window, over its tab; pressed again it is back in the tab, and the chat is not covered.
  const full = page.locator('[data-slot="artifact-view"][data-full]'), tab = page.locator('[data-slot="side-view"] [data-slot="artifact-view"]');
  await tab.getByRole('button', { name: 'Full screen' }).click();
  await full.waitFor();
  await page.waitForFunction(() => { const r = document.querySelector('[data-slot="artifact-view"][data-full]').getBoundingClientRect(); return r.width >= innerWidth - 2 && r.height >= innerHeight - 2; }, null, { timeout: 3000 })
    .catch(async () => assert.fail(`full screen fills the window: ${JSON.stringify(await full.boundingBox())} in ${JSON.stringify(page.viewportSize())}`));
  await full.getByRole('button', { name: 'Full screen' }).click();
  await full.waitFor({ state: 'detached' });
  await frame.getByText('two', { exact: true }).waitFor({ timeout: 15000 });
  await page.locator('[data-slot="chat-dock"] textarea').first().click({ timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT artifact-tab ' + (await page.screenshot()).toString('base64'));
  // A turn ending with the view open on the same title, nothing typed: the new version takes the view.
  await ends(40, 'Here:\n\n```html artifact panel Demo page\n<p>three</p>\n```\n');
  await view.getByRole('heading', { name: 'Demo page · version 3 of 3' }).waitFor({ timeout: 10000 });
  await frame.getByText('three', { exact: true }).waitFor();
  // Another one arriving while a tab is read opens behind it, with a dot, until it is looked at.
  await ends(44, 'Here:\n\n```html artifact pinned Board\n<p>board</p>\n```\n');
  const board = page.getByRole('tab', { name: /^Board/ });
  await board.locator('[data-slot="tab-fresh"]').waitFor({ timeout: 10000 });
  assert.match(await view.getByRole('heading').innerText(), /^Demo page/, 'the tab being read stays in front');
  await board.click();
  await frame.getByText('board', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="tab-fresh"]').count(), 0, 'looked at: no dot');
  await putAway(page, 'artifact-view');
  // A turn with no user message and no new artifact (one the agent started) opens nothing again.
  await ends(50, 'All done.');
  await page.getByText('All done.', { exact: true }).waitFor();
  assert.equal(await view.count(), 0, 'an artifact already seen does not open again');
  // A turn that ends while another chat is open: its artifact waits as a chip, and the chat's next turn with nothing new
  // does not open it later.
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await page.evaluate(() => window.push({ cursor: 60, conversation: '11111111-1111-4111-8111-111111111111', type: 'update', at: Date.now(),
    data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Away:\n\n```html artifact panel Away page\n<p>away</p>\n```\n' }, messageId: 'v60' } }));
  await page.evaluate(() => window.push({ cursor: 61, conversation: '11111111-1111-4111-8111-111111111111', type: 'turn-end', at: Date.now(), data: { stopReason: 'end_turn' } }));
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).getByText(/^Working/).waitFor({ state: 'detached', timeout: 10000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await page.getByText('Away page', { exact: true }).waitFor({ timeout: 10000 }); // its chip
  assert.equal(await view.count(), 0, 'coming back to the chat opens nothing');
  await ends(70, 'Later.');
  await page.getByText(/Later\.$/).waitFor();
  assert.equal(await view.count(), 0, 'an artifact from a turn that ended off screen does not open at a later turn end');
  // The fence's mode word picks how a new artifact opens: pinned and panel in a tab, full over the window.
  await ends(80, 'Pinned:\n\n```html artifact pinned Pinned one\n<p>kept</p>\n```\n');
  await frame.getByText('kept', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await page.getByRole('dialog').count(), 0, 'pinned opens no dialog over the chat');
  await putAway(page, 'artifact-view');
  await ends(90, 'Full:\n\n```html artifact full Full one\n<p>wide</p>\n```\n');
  await full.waitFor({ timeout: 10000 });
  await frame.getByText('wide', { exact: true }).waitFor({ timeout: 15000 });
  await putAway(page, 'artifact-view');
  await ends(100, 'Plain:\n\n```html artifact Plain one\n<p>plain</p>\n```\n');
  // No mode word: a visual reply, drawn in the reply itself; nothing opens over the chat or beside it.
  await page.locator('[data-slot="visual"]').frameLocator('iframe').getByText('plain', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await view.count(), 0, 'no mode word: no window and no tab');
  await ends(110, 'Panel:\n\n```html artifact panel Panel one\n<p>panel</p>\n```\n');
  await tab.waitFor({ timeout: 10000 });
  await putAway(page, 'artifact-view');
  // Its chip opens it again in its own tab.
  await page.getByRole('button', { name: 'Open the artifact Pinned one' }).first().click();
  await frame.getByText('kept', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await page.getByRole('tab', { name: /^Pinned one/ }).getAttribute('aria-selected'), 'true');
  assert.deepEqual(errors, []);
});

test('/next Changes: a name under a Windows folder drops the folder; a Linux backslash stays in the name', () => {
  assert.equal(changeName('C:\\w\\src\\a.ts', 'C:\\w'), 'src/a.ts');
  assert.equal(changeName('/w/src/a\\b.ts', '/w/'), 'src/a\\b.ts');
  assert.equal(changeName('/else/x.ts', '/w'), '/else/x.ts');
});

test('/next live: Open plan on a plan approval and Open beside the plan bar show the plan as Markdown, a finished entry struck', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const HISTORY = [ev(1, A, 'user', { text: 'Plan the fix' }),
    ev(2, A, 'update', { sessionUpdate: 'plan', entries: [{ status: 'completed', content: 'Find the bug' }, { status: 'in_progress', content: 'Fix the bug' }] }),
    // The plan's tool step, as the adapter sends it with the ask: it keeps Open plan once the ask is answered.
    ev(3, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'pm', title: 'Ready to code?', kind: 'switch_mode', status: 'pending', content: [{ type: 'content', content: { type: 'text', text: '# The fix\n\n1. Patch the parser' } }] }),
    ev(4, A, 'approval', { request: 'r1', toolCall: { title: 'Ready to code?', kind: 'switch_mode', content: [{ type: 'content', content: { type: 'text', text: '# The fix\n\n1. Patch the parser' } }] },
      options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }, { optionId: 'no', name: 'No', kind: 'reject_once' }] })];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Ready to code?', { exact: true }).first().waitFor({ timeout: 15000 });
  const view = page.locator('[data-slot="artifact-view"]'), frame = page.frameLocator('[data-slot="artifact-view"] iframe');
  const openPlan = page.getByRole('button', { name: 'Open plan', exact: true });
  assert.equal(await openPlan.count(), 2, 'the tool step and the approval card each open the plan; the plan bar has it inside');
  await page.locator('[data-slot="step-open-plan"]').click();
  await view.waitFor();
  assert.equal(await view.getByRole('heading', { name: 'Plan' }).count(), 1);
  await frame.getByRole('heading', { name: 'The fix' }).waitFor({ timeout: 15000 });
  await frame.getByText('Patch the parser', { exact: true }).waitFor();
  await putAway(page, 'artifact-view');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT plan-bar ' + (await page.screenshot()).toString('base64'));
  await page.locator('[data-slot="goal-bar"]').getByRole('button').first().click();
  await page.getByTitle('Open the plan to comment on it').click();
  await view.waitFor();
  await frame.locator('s', { hasText: 'Find the bug' }).waitFor({ timeout: 15000 });
  assert.equal(await frame.locator('s').count(), 1, 'only the finished entry is struck');
  await frame.getByText('(in progress)', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT plan-view ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
});

test('/next live: a full-screen artifact keeps its size while it fades out, and its title shows whole letters', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const art = ev(9, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact panel Shipping page\n<p>x</p>\n```\n' }, messageId: 'm3' });
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => action === 'list' ? { status: 200, body: { conversations: LIST, lists: {} } }
      : action === 'events' && body.only ? { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } }
      : new Promise(() => {}) };
  }, { LIST, HISTORY: [...HISTORY, art] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Artifacts (1)' }).click();
  const shot = async name => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  const view = page.locator('[data-slot="artifact-view"]'), row = page.locator('[data-slot="artifacts-panel"]').getByRole('button', { name: 'Shipping page HTML', exact: true });
  const full = page.locator('[data-slot="artifact-view"][data-full]');
  // A new size is slid to, so it is read once the slide has ended.
  const size = () => view.last().evaluate(async e => { e.offsetWidth; await Promise.all(e.getAnimations().filter(a => a instanceof CSSTransition).map(a => a.finished.catch(() => {}))); return [e.offsetWidth, e.offsetHeight]; });
  const ended = () => page.evaluate(() => Promise.all([...document.querySelectorAll('[data-slot="artifact-view"]')].at(-1).getAnimations().map(a => a.finished)));
  const title = async (what) => {
    const [text, line] = await view.last().getByRole('heading', { name: 'Shipping page' }).evaluate(e => [e.scrollHeight, e.clientHeight]);
    assert.ok(text <= line, `${what}: the title's letters are ${text} px high in a line of ${line} px`);
  };
  const tab = page.locator('[data-slot="side-view"] [data-slot="artifact-view"]');
  await row.click();
  await tab.waitFor();
  await shot('artifact-title-tab');
  await title('in a tab');
  for (const [what, leave] of [['Escape', () => page.keyboard.press('Escape')], ['Full screen', () => full.getByRole('button', { name: 'Full screen', exact: true }).click()]]) {
    await tab.getByRole('button', { name: 'Full screen', exact: true }).click();
    await full.waitFor();
    await ended();
    assert.deepEqual(await size(), [1440, 900], what + ': full screen');
    if (what === 'Escape') { await shot('artifact-title-full'); await title('full screen'); }
    // The fade out held still, so its size can be read.
    const held = await page.addStyleTag({ content: '[data-slot="artifact-view"][data-closed] { animation-duration: 60s !important; }' });
    await leave();
    await page.waitForFunction(() => document.querySelector('[data-slot="artifact-view"][data-closed]')?.getAnimations().length);
    assert.deepEqual(await size(), [1440, 900], what + ': it keeps the whole screen while it fades');
    await held.evaluate(el => { document.querySelector('[data-slot="artifact-view"][data-closed]').getAnimations().forEach(a => a.finish()); el.remove(); });
    await full.waitFor({ state: 'detached' });
    assert.equal(await tab.isVisible(), true, what + ': back in its tab');
  }
  // With no room for the panel it is a window, from full screen too.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open the artifact Shipping page' }).click();
  await view.waitFor();
  await size();
  const left = (await view.boundingBox()).x;
  assert.ok(left >= 0, 'the window is inside the phone-sized screen: ' + left);
  await title('on a phone-sized window');
  await shot('artifact-title-phone');
  assert.deepEqual(errors, []);
});

test('/next live: a chat starts with no sample chips; an artifact opens in its frame from its chip or its row, which add no chip', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const art = ev(9, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact panel Demo page\n<p>x</p>\n```\n' }, messageId: 'm3' });
  const react = ev(10, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n```jsx artifact panel Counter\nexport default function Counter() { return <p>drawn by react</p> }\n```\nThat is all.' }, messageId: 'm3' });
  // The chat's edit calls, for the Changes tab: a.ts written twice, gone.ts once, a relative name once, one outside the workspace.
  const edit = (n, id, p, oldText, newText) => ev(n, A, 'update', { sessionUpdate: 'tool_call', toolCallId: id, title: 'Edit ' + p, kind: 'edit', status: 'completed', content: [{ type: 'diff', path: p, oldText, newText }] });
  const edits = [edit(11, 'c1', '/w/src/a.ts', 'one\ntwo', 'one\nTWO'), edit(12, 'c2', '/w/src/gone.ts', 'x', 'y'), edit(13, 'c3', '/w/src/a.ts', 'one\nTWO', 'ONE\nTWO\nthree'), edit(14, 'c4', 'rel.md', 'a', 'b'), edit(15, 'c5', '/else/x.ts', 'p', 'q')];
  const fake = [({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'setup') return { status: 200, body: { workspace: '/w', writable: true, claude: true, claudeCli: true, tmux: null } };
      // Create PR is sent 'idle'; the first is refused as the daemon does while a turn runs.
      if (action === 'prompt' && body.when === 'idle' && !window.__prOk) { window.__prOk = true; return { status: 409, body: { error: 'turn-running' } }; }
      if (action === 'prompt') return { status: 202, body: {} };
      return new Promise(() => {});
    }, openInDev: async (p, line) => { (window.__dev ||= []).push([p, line]); return { ok: !p.endsWith('gone.ts') }; },
    devOpenChat: async (id) => { (window.__dev ||= []).push(['chat', id]); return { error: 'root-refused' }; } };
  }, { LIST, HISTORY: [...HISTORY, art, react, ...edits] }];
  await page.addInitScript(...fake);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  // Every chip in the box has a remove button.
  const chipsIn = () => page.locator('[data-slot="chat-dock"]').getByRole('button', { name: /^Remove/ }).count();
  assert.equal(await chipsIn(), 0, 'a live chat starts with no sample chips');
  await page.getByRole('button', { name: 'Artifacts (2)' }).click();
  assert.equal(await page.getByText('```html', { exact: false }).count(), 0, 'the block is not shown as raw text');
  const view = page.locator('[data-slot="artifact-view"]');
  // Drawn means the frame's own page took the artifact and showed it (a wrong page or runtime address leaves it empty).
  const opens = async (what, title = 'Demo page', shows = 'x') => {
    await view.waitFor();
    assert.equal(await view.getByRole('heading', { name: title }).count(), 1, what + ': titled');
    assert.equal(await view.locator('iframe').getAttribute('sandbox'), 'allow-scripts', what + ': in the sandboxed frame');
    await page.frameLocator('[data-slot="artifact-view"] iframe').getByText(shows, { exact: true }).waitFor({ timeout: 15000 });
    assert.equal(await view.getByRole('alert').count(), 0, what + ': no error under it');
    await putAway(page, 'artifact-view');
  };
  await page.getByRole('button', { name: 'Open the artifact Demo page' }).click();
  await opens('its chip in the reply');
  const row = page.locator('[data-slot="artifacts-panel"]').getByRole('button', { name: 'Demo page HTML', exact: true });
  await row.click();
  await opens('its panel row');
  // In a window its buttons stay in place while it opens: a press that starts as it opens and ends once it is open still counts.
  await page.setViewportSize({ width: 820, height: 900 });
  const slow = await page.addStyleTag({ content: '[data-slot="artifact-view"] { animation-duration: 60s !important; }' });
  await page.getByRole('button', { name: 'Open the artifact Demo page' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="artifact-view"]')?.getAnimations().length);
  const at = await view.getByRole('button', { name: 'Close', exact: true }).boundingBox();
  await page.mouse.move(at.x + at.width / 2, at.y + at.height / 2);
  await page.mouse.down();
  await slow.evaluate((el) => { document.querySelector('[data-slot="artifact-view"]').getAnimations().forEach((a) => a.finish()); el.remove(); });
  await page.mouse.up();
  await view.waitFor({ state: 'detached', timeout: 10000 });
  await page.setViewportSize({ width: 1440, height: 900 });
  await row.waitFor();
  // From the row or its chip a tab has no Back to list; put away, the Artifacts panel is as it was.
  await row.click();
  await view.waitFor();
  assert.equal(await view.getByRole('button', { name: 'Back to list' }).count(), 0, 'in a tab: no Back to list');
  await putAway(page, 'artifact-view');
  await row.waitFor();
  await page.getByRole('button', { name: 'Open the artifact Demo page' }).click();
  await view.waitFor();
  assert.equal(await view.getByRole('button', { name: 'Back to list' }).count(), 0, 'from its chip: no Back to list');
  await putAway(page, 'artifact-view');
  await page.getByRole('button', { name: 'Open the artifact Counter' }).click();
  await opens('a React one, its runtimes read through the frame page', 'Counter', 'drawn by react');
  assert.equal(await chipsIn(), 0, 'opening it put no chip in the box');
  if (await view.count()) await putAway(page, 'artifact-view');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('look at this');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  assert.deepEqual(await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').map(c => c[1].text)), ['look at this'], 'only the typed words go');
  assert.equal(await page.getByText('Demo page', { exact: true }).count(), 2, 'no chip of it in the box, only its chip in the reply and its row');
  // A pick across the artifact chips quotes the reply's words only, not a chip's label, and its quote chip flashes it.
  // (No Escape here: in the box it would stop the running turn.)
  await page.evaluate(() => {
    const el = [...document.querySelectorAll('[data-reply]')].find(e => e.textContent.includes('That is all.')), w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT), ns = [];
    for (let n = w.nextNode(); n; n = w.nextNode()) ns.push(n);
    const r = document.createRange(), last = ns.findLast(n => n.data.includes('That is all.'));
    r.setStart(ns.find(n => n.data.includes('Here:')), 0); r.setEnd(last, last.data.indexOf('That') + 4);
    getSelection().removeAllRanges(); getSelection().addRange(r); el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  await page.locator('[data-slot="comment-pop"]').click();
  await page.locator('[data-slot="quote-box"] textarea').fill('both');
  await page.locator('[data-slot="quote-box"] textarea').press('Enter');
  const qchip = page.locator('[data-slot="quote-chip"]');
  await qchip.waitFor();
  const said = await qchip.innerText();
  assert.ok(said.includes('Here:') && !/Demo page|Counter|HTML/.test(said), 'the quote has no chip label: ' + said);
  await page.getByTitle('Show the quoted reply').click();
  const lit = await page.evaluate(() => [...CSS.highlights.get('p9-quote-flash') ?? []].map(r => r.toString()).join());
  assert.ok(lit.startsWith('Here:') && lit.endsWith('That'), 'the pick flashes: ' + JSON.stringify(lit));
  await page.locator('[data-slot="chat-dock"] textarea').first().fill('quoted');
  await page.locator('[data-slot="chat-dock"] textarea').first().press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'prompt').length === 2);
  assert.match(await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt')[1][1].text), /^> Here:\n> \n> That\n/, 'the parts a blank line apart, as the reply reads');
  assert.deepEqual(errors, []);
  // The Changes tab (the old screen's chat files list): one row per file the edit calls wrote, newest write first, with what
  // they did and the lines added and removed. A row opens the file's writes as one read-only diff.
  const shot = async name => { await page.waitForTimeout(300); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  const panel = page.locator('[data-slot="artifacts-panel"]');
  if (!(await panel.count())) await page.getByRole('button', { name: 'Artifacts (2)' }).click();
  await panel.getByRole('tab', { name: /^Changes/ }).click();
  const list = page.locator('[data-slot="changes-list"]');
  const rows = (await list.locator('[data-slot="panel-row"]').allInnerTexts()).map(r => r.replace(/\s+/g, ' ').trim());
  console.log('NOTE changes rows: ' + JSON.stringify(rows));
  assert.equal(rows.length, 4, 'one row per file');
  assert.ok(rows[0].includes('x.ts') && rows[1].includes('rel.md') && rows[2].includes('a.ts') && rows[3].includes('gone.ts'), 'newest write first: ' + JSON.stringify(rows));
  assert.ok(rows[2].includes('Edited ×2'), 'a.ts says it was written twice: ' + rows[2]);
  await shot('next-chat-changes');
  await list.locator('[data-slot="panel-row"]').nth(2).click();
  await view.waitFor();
  await page.frameLocator('[data-slot="artifact-view"] iframe').getByText(/Edit 2 of 2/).waitFor({ timeout: 15000 });
  await shot('next-chat-change-diff');
  await putAway(page, 'artifact-view');
  if (!(await list.count())) { await page.getByRole('button', { name: 'Artifacts (2)' }).click(); await panel.getByRole('tab', { name: /^Changes/ }).click(); }
  // Open in Dev only on an absolute path; it asks the desktop for the newest write's first changed line.
  const fileRow = name => list.locator(':scope > div').filter({ has: page.locator('[data-slot="panel-row"]', { hasText: name }) });
  assert.equal(await fileRow('rel.md').getByRole('button', { name: 'Open in Dev' }).count(), 0, 'a relative path has no Open in Dev');
  assert.equal(await fileRow('x.ts').getByRole('button', { name: 'Open in Dev' }).count(), 0, 'nor one outside the workspace /setup reports');
  assert.equal(await fileRow('rel.md').getByRole('button', { name: 'Copy path' }).count(), 1);
  // Send to chat puts the path in the box as a chip.
  await fileRow('rel.md').getByRole('button', { name: 'Send to chat' }).click();
  await page.locator('[data-slot="quote-chip"]', { hasText: 'rel.md' }).waitFor();
  await page.getByRole('button', { name: /^Remove/ }).last().click();
  // Create PR waits while the chat works (here the turn sent above), as the old screen's did.
  if (!(await list.count())) { await page.getByRole('button', { name: 'Artifacts (2)' }).click(); await panel.getByRole('tab', { name: /^Changes/ }).click(); }
  const prBtn = list.getByRole('button', { name: 'Create PR' });
  assert.ok(await prBtn.isDisabled(), 'no Create PR mid-turn');
  assert.equal(await prBtn.getAttribute('title'), 'The chat is working. Create PR when it is done.');
  // Once the turn has ended it asks this chat's agent, in a message of its own, with the list as JSON.
  const idle = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await idle.addInitScript(fake[0], { LIST, HISTORY: [...fake[1].HISTORY, ev(16, A, 'turn-end', { stopReason: 'end_turn' })] });
  await idle.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await idle.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  await idle.getByRole('button', { name: 'Artifacts (2)' }).click();
  await idle.locator('[data-slot="artifacts-panel"]').getByRole('tab', { name: /^Changes/ }).click();
  // A refusal is said once, under the list, in the old screen's words; nothing goes back in the box.
  await idle.locator('[data-slot="changes-list"]').getByRole('button', { name: 'Create PR' }).click();
  await idle.getByText('Not sent: the chat is working. Press Create PR when it is done.', { exact: true }).waitFor();
  assert.equal(await idle.getByText(/Not sent/).count(), 1, 'one line says it');
  assert.equal(await idle.locator('[data-slot="chat-dock"] textarea').first().inputValue(), '', 'the box is left alone');
  await idle.locator('[data-slot="changes-list"]').getByRole('button', { name: 'Create PR' }).click();
  await idle.waitForFunction(() => window.__calls.filter(c => c[0] === 'prompt').length === 2);
  const [sent, pr] = await idle.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').map(c => c[1]).slice(-1).flatMap(b => [b.when, b.text]));
  assert.equal(sent, 'idle', 'only an idle chat is asked');
  assert.ok(pr.startsWith('Create a pull request for the files this chat changed') && ['rel.md', '/w/src/a.ts', '/w/src/gone.ts'].every(p => pr.includes(JSON.stringify(p))), pr);
  await idle.close();
  // A refused open says so on its button and stays in Chat; an opened one goes to Dev.
  await fileRow('gone.ts').getByRole('button', { name: 'Open in Dev' }).click();
  await fileRow('gone.ts').getByRole('button', { name: 'Could not open' }).waitFor();
  await fileRow('a.ts').getByRole('button', { name: 'Open in Dev' }).click();
  await page.waitForFunction(() => window.__dev?.length === 2);
  const asked = await page.evaluate(() => window.__dev);
  assert.deepEqual(asked.map(a => a[0]), ['/w/src/gone.ts', '/w/src/a.ts']);
  assert.ok(asked[1][1] >= 1, 'a line from 1: ' + JSON.stringify(asked));
  await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]', { hasText: /^Dev$/ }).waitFor({ timeout: 5000 });
  await page.locator('[data-slot="focus-switcher"] button', { hasText: /^Chat$/ }).click();
  // The Workspace card's Open in Dev asks the desktop to open this chat's folder there; a refusal is said, and Chat stays.
  await page.locator('[data-slot="workspace-open-dev"]').click();
  await page.getByText("Dev Focus did not open this chat's folder: this folder is protected. Choose a project folder", { exact: false }).waitFor();
  assert.deepEqual((await page.evaluate(() => window.__dev))[2], ['chat', A]);
  await shot('next-workspace-dev-refused');
});

test('/next live: a sent picture opens full size, and Esc, a click on it or a click beside it closes it', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const EVS = [...HISTORY, ev(9, A, 'user', { text: 'Look at this', images: [{ hash: 'pic1', mimeType: 'image/png' }] })];
  await page.addInitScript(({ LIST, EVS, PNG }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: EVS.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'image' && body.hash === 'pic1') return { status: 200, body: { data: PNG, mimeType: 'image/png' } };
      return new Promise(() => {});
    } };
  }, { LIST, EVS, PNG });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Look at this', { exact: true }).waitFor({ timeout: 15000 });
  const thumb = page.getByRole('button', { name: 'Show the picture full size' });
  const view = page.locator('[data-slot="picture-view"]');
  const big = view.getByRole('img', { name: 'Sent picture, full size' });
  await thumb.click();
  await big.waitFor();
  assert.equal(await big.getAttribute('src'), 'data:image/png;base64,' + PNG, 'the same picture, full size');
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await thumb.click();
  await big.click();
  await view.waitFor({ state: 'detached' });
  // Hold the opening frame while the press starts, then let the viewer finish opening before release.
  await page.addStyleTag({ content: '[data-slot="picture-view"][data-open] { animation-play-state: paused !important; }' });
  await thumb.click();
  await big.waitFor();
  await page.mouse.move(10, 450);
  await page.mouse.down();
  await view.evaluate(el => el.getAnimations().forEach(animation => animation.finish()));
  // It fades out at full size too: hold the closing frame and read the size it ends at.
  await page.addStyleTag({ content: '[data-slot="picture-view"][data-closed] { animation-play-state: paused !important; }' });
  await page.mouse.up();
  const closing = page.locator('[data-slot="picture-view"][data-closed]');
  await closing.waitFor();
  assert.equal(await closing.evaluate(el => { el.getAnimations().forEach(a => { a.currentTime = a.effect.getComputedTiming().endTime - 1; }); return Math.round(el.getBoundingClientRect().width); }), await page.evaluate(() => innerWidth));
  await closing.evaluate(el => el.getAnimations().forEach(animation => animation.finish()));
  await view.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next live: a sent picture far above the view is read only when scrolled near it', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  // The picture, then 80 messages after it: thousands of pixels above the view, which opens at the newest.
  const EVS = [...HISTORY, ev(9, A, 'user', { text: 'Look at this', images: [{ hash: 'far', mimeType: 'image/png' }] }),
    ...Array.from({ length: 80 }, (_, i) => ev(10 + i, A, 'user', { text: 'Filler ' + i }))];
  await page.addInitScript(({ LIST, EVS, PNG }) => {
    window.reads = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 90 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: EVS.filter(e => body.only.includes(e.conversation)), cursor: 90 } };
      if (action === 'image') { window.reads.push(body.hash); return { status: 200, body: { data: PNG, mimeType: 'image/png' } }; }
      return new Promise(() => {});
    } };
  }, { LIST, EVS, PNG });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Filler 79', { exact: true }).waitFor({ timeout: 15000 });
  await page.waitForTimeout(1000);
  assert.deepEqual(await page.evaluate(() => window.reads), [], 'not read while far from the view');
  assert.equal(await page.locator('[data-picture-far]').count(), 1, 'a picture tag holds its place');
  await page.getByText('Look at this', { exact: true }).scrollIntoViewIfNeeded();
  await page.getByRole('button', { name: 'Show the picture full size' }).waitFor({ timeout: 10000 });
  assert.deepEqual(await page.evaluate(() => window.reads), ['far'], 'read once, when near');
  assert.deepEqual(errors, []);
});

test('/next live: a picture opens centred on desktop and phone; arrows and swipes step through the chat\'s pictures, and a pinched one pans instead', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  // A wide picture, a tall one, and a wide one in a later message: pictures far bigger than the screen.
  const WIDE = 'iVBORw0KGgoAAAANSUhEUgAABkAAAAPoAQMAAAC8taDAAAAAA1BMVEUAAACnej3aAAAA2UlEQVR42u3BMQEAAADCoPVP7W8GoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAgDcRVQABr+DkXQAAAABJRU5ErkJggg==';
  const TALL = 'iVBORw0KGgoAAAANSUhEUgAAA4QAAAV4AQMAAADCAIEgAAAAA1BMVEUAAACnej3aAAAAsklEQVR42u3BMQEAAADCoPVPbQ0PoAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAADg1wBvjgABVQIx+QAAAABJRU5ErkJggg==';
  const PICS = { a: WIDE, b: TALL, c: WIDE };
  const EVS = [...HISTORY,
    ev(9, A, 'user', { text: 'Look at these', images: [{ hash: 'a', mimeType: 'image/png' }, { hash: 'b', mimeType: 'image/png' }] }),
    ev(10, A, 'user', { text: 'And this one', images: [{ hash: 'c', mimeType: 'image/png' }] })];
  const src = { a: 'data:image/png;base64,' + WIDE, b: 'data:image/png;base64,' + TALL };
  const open = async (width, height, touch) => {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
    const page = await ctx.newPage();
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, EVS, PICS }) => {
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 10 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: EVS.filter(e => body.only.includes(e.conversation)), cursor: 10 } };
        if (action === 'image' && PICS[body.hash]) return { status: 200, body: { data: PICS[body.hash], mimeType: 'image/png' } };
        return new Promise(() => {});
      } };
    }, { LIST, EVS, PICS });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('And this one', { exact: true }).waitFor({ timeout: 15000 });
    await page.waitForFunction(() => [...document.querySelectorAll('img[alt="Sent picture"]')].filter(i => i.complete && i.naturalWidth > 0).length === 3, null, { timeout: 15000 });
    return { page, ctx, errors, big: page.locator('[data-slot="picture-view"] img') };
  };
  // Centred: the picture's middle is the screen's middle, and all of it is on the screen.
  const centred = async (page, big, what) => {
    const b = await big.boundingBox(), v = page.viewportSize();
    assert.ok(Math.abs(b.x + b.width / 2 - v.width / 2) < 2 && Math.abs(b.y + b.height / 2 - v.height / 2) < 2, `${what}: centred, ${JSON.stringify(b)}`);
    assert.ok(b.x >= 0 && b.y >= 0 && b.x + b.width <= v.width && b.y + b.height <= v.height, `${what}: all on the screen, ${JSON.stringify(b)}`);
  };
  // A step redraws after the key or touch is taken: wait for it rather than read once.
  const shows = (page, s, what) => page.waitForFunction(s => document.querySelector('[data-slot="picture-view"] img')?.getAttribute('src') === s, s, { timeout: 5000 }).catch(() => assert.fail(what));
  const desk = await open(1440, 900, false);
  await desk.page.getByRole('button', { name: 'Show the picture full size' }).first().click();
  await desk.big.waitFor();
  await centred(desk.page, desk.big, 'desktop, wide');
  assert.equal(await desk.big.getAttribute('src'), src.a);
  await desk.page.keyboard.press('ArrowRight');
  await shows(desk.page, src.b, 'the right arrow goes to the next picture');
  await centred(desk.page, desk.big, 'desktop, tall');
  await desk.page.keyboard.press('ArrowRight');
  await desk.page.getByRole('dialog').getByText('Sent picture, 3 of 3').waitFor({ state: 'attached', timeout: 5000 });
  await desk.page.keyboard.press('ArrowRight');
  assert.equal(await desk.page.getByRole('dialog').getByText('Sent picture, 3 of 3').count(), 1, 'on to the later message\'s picture, and no further');
  await desk.page.keyboard.press('ArrowLeft');
  await shows(desk.page, src.b, 'the left arrow goes back');
  await desk.page.keyboard.press('Alt+ArrowLeft');
  await desk.page.waitForTimeout(200);
  assert.equal(await desk.big.getAttribute('src'), src.b, 'an arrow with a modifier is left to the browser');
  // A mouse drag sideways steps too, and the click that ends it does not close the viewer.
  const box = await desk.big.boundingBox();
  await desk.page.mouse.move(box.x + box.width * 0.8, box.y + box.height / 2);
  await desk.page.mouse.down();
  for (const f of [0.6, 0.4, 0.2]) await desk.page.mouse.move(box.x + box.width * f, box.y + box.height / 2);
  await desk.page.mouse.up();
  await desk.page.getByRole('dialog').getByText('Sent picture, 3 of 3').waitFor({ state: 'attached', timeout: 5000 });
  await desk.page.waitForTimeout(300);
  assert.equal(await desk.page.locator('[data-slot="picture-view"][data-open]').count(), 1, 'still open after a drag');
  await desk.page.keyboard.press('Escape');
  await desk.page.locator('[data-slot="picture-view"]').waitFor({ state: 'detached' });
  // A later picture opens as itself.
  await desk.page.getByRole('button', { name: 'Show the picture full size' }).nth(1).click();
  await shows(desk.page, src.b, 'the second thumbnail opens the second picture');
  await desk.page.keyboard.press('Escape');
  await desk.page.locator('[data-slot="picture-view"]').waitFor({ state: 'detached' });
  assert.deepEqual(desk.errors, []);
  await desk.ctx.close();

  const phone = await open(390, 844, true);
  const cdp = await phone.ctx.newCDPSession(phone.page);
  const touch = async (steps) => {
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: steps[0] });
    for (const p of steps.slice(1)) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: p });
    await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] });
  };
  const swipe = (from, to, y = 422) => touch([0, 0.25, 0.5, 0.75, 1].map(f => [{ x: from + (to - from) * f, y, id: 1 }]));
  await phone.page.getByRole('button', { name: 'Show the picture full size' }).first().tap();
  await phone.big.waitFor();
  await centred(phone.page, phone.big, 'phone, wide');
  // A swipe on the dark space above the wide picture counts too.
  await swipe(320, 80, 150);
  await shows(phone.page, src.b, 'a swipe left goes to the next picture');
  await centred(phone.page, phone.big, 'phone, tall');
  await swipe(80, 320);
  await shows(phone.page, src.a, 'a swipe right goes back');
  // Two fingers apart zoom in; one finger then pans the zoomed picture and does not switch to the next.
  await touch([10, 40, 70, 100].map(d => [{ x: 195 - d, y: 422, id: 1 }, { x: 195 + d, y: 422, id: 2 }]));
  assert.ok(Number(await phone.big.getAttribute('data-zoom')) > 2, 'pinched: zoomed in');
  // A tap on a zoomed picture is part of looking at it, not a close.
  await touch([[{ x: 195, y: 422, id: 1 }]]);
  await phone.page.waitForTimeout(500);
  assert.equal(await phone.page.locator('[data-slot="picture-view"][data-open]').count(), 1, 'a tap on a zoomed picture leaves it open');
  const was = await phone.big.boundingBox();
  await swipe(320, 80);
  assert.equal(await phone.big.getAttribute('src'), src.a, 'a zoomed picture is not switched by a swipe');
  assert.ok((await phone.big.boundingBox()).x < was.x - 100, 'it pans with the finger instead');
  for (let k = 0; k < 4; k++) await swipe(380, 10);
  const far = await phone.big.boundingBox();
  assert.ok(far.x <= 195 && far.x + far.width >= 195, `panned as far as it goes, it still covers the middle: ${JSON.stringify(far)}`);
  await phone.page.locator('[data-slot="picture-view"]').waitFor();
  assert.deepEqual(phone.errors, []);
});

// The chat row's ⋯ menu: each item asks the daemon's route the old screen asks, applies the answer, and says a refusal.
test('/next live: the agent\'s /command list above the box filters, fills in on Tab, Enter or a click, and a filled command sends alone', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const D = '44444444-4444-4444-8444-444444444444';
  const CMDS = [ev(0, A, 'update', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Shrink the chat' }, { name: 'review', description: 'Review a PR' }, { name: 'pr-comments', description: 'Read PR comments' }] }), ...HISTORY];
  await page.addInitScript(({ LIST, CMDS }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: CMDS.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      return new Promise(() => {});
    } };
  }, { LIST: [...LIST, { id: D, provider: 'claude', title: 'Fresh chat', folder: '/w', project: null, created: T0, used: T0 + 1000, state: 'idle' }], CMDS });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const box = page.getByLabel('Message composer');
  const list = page.locator('[data-slot="slash-list"]');
  const shown = () => list.getByRole('button').evaluateAll(els => els.map(e => e.querySelector('b').textContent));
  const marked = () => list.locator('[aria-current="true"] b').textContent();
  await box.fill('/');
  await list.waitFor();
  assert.deepEqual(await shown(), ['/compact', '/review', '/pr-comments'], 'the agent\'s own list, in its order');
  await box.fill('/r');
  assert.deepEqual(await shown(), ['/review', '/pr-comments'], 'a name starting with it first, then one holding it');
  assert.equal(await marked(), '/review');
  await box.press('Tab');
  assert.equal(await box.inputValue(), '/review ', 'Tab fills in the marked command');
  await list.waitFor({ state: 'detached' });
  await box.fill('/pr-c');
  await box.press('Enter');
  assert.equal(await box.inputValue(), '/pr-comments ', 'Enter fills it in first');
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').length), 0, 'nothing sent yet');
  await box.press('Enter');
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt' && c[1].text === '/pr-comments'));
  await box.fill('/co');
  await list.getByRole('button', { name: /^\/compact/ }).click();
  assert.equal(await box.inputValue(), '/compact ', 'a click fills it in');
  assert.equal(await box.evaluate(el => el === document.activeElement), true, 'the box keeps the focus');
  for (const text of ['/zz', 'see /r', '/r x']) { await box.fill(text); assert.equal(await list.count(), 0, `no list for "${text}"`); }
  await box.fill('/');
  assert.equal(await list.getByRole('button').first().getAttribute('tabindex'), '-1', 'the rows take no focus: the keys stay in the box');
  // A chat of the same agent that has not sent its own list gets the last one its agent sent.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Fresh chat' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea'));
  await box.fill('/');
  await list.waitFor();
  assert.deepEqual(await shown(), ['/compact', '/review', '/pr-comments'], 'the agent\'s last list');
  assert.deepEqual(errors, []);
});

test('/next live: the clock beside the paperclip schedules the box\'s text with the old card\'s checks and calls, and lists, pauses and removes the chat\'s schedules', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const AG = '55555555-5555-4555-8555-555555555555', MINE = '66666666-6666-4666-8666-666666666666', soon = new Date(Date.now() + 7200000).toISOString();
  const SCHEDS = [{ id: AG, text: 'Check the deploy log', by: 'agent', paused: false, chat: A, nextRun: soon, everyMinutes: 60 },
    { id: MINE, text: 'Summarise the day', by: 'you', paused: true, chat: A, nextRun: soon }];
  await page.addInitScript(({ LIST, HISTORY, SCHEDS }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [{ name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }] } };
      if (action === 'schedules' && window.schedFail) return { status: 503, body: { error: 'daemon-unavailable' } };
      if (action === 'schedules') return { status: 200, body: { schedules: SCHEDS } };
      if (action === 'saveSchedule' || action === 'removeSchedule') return { status: 200, body: {} };
      if (action === 'jobs') return { status: 200, body: body.job ? {} : { jobs: window.JOBS || [] } };
      if (action === 'allSchedules') return { status: 200, body: { schedules: [] } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY, SCHEDS });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  // op: liveCall's one operation ID per write, not part of what the old card sends.
  const calls = a => page.evaluate(x => window.__calls.filter(c => c[0] === x).map(({ 1: { op, ...b } }) => b), a);
  const box = page.getByLabel('Message composer'), dlg = page.locator('[data-slot="schedule-dialog"]'), alert = dlg.locator('form [role="alert"]');
  // The clock sits in the box's own row; nothing above the box (Steer, Queue, Interrupt) is part of it.
  await box.fill('Check the deploy again');
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
  await dlg.waitFor();
  assert.equal(await dlg.locator('textarea[name="text"]').inputValue(), 'Check the deploy again', 'the form starts from the box');
  await dlg.locator('[data-slot="schedule-row"]').nth(1).waitFor();
  assert.match(await dlg.locator('[data-slot="schedule-row"]').nth(0).innerText(), /every hour · next .* · set by its agent/);
  assert.match(await dlg.locator('[data-slot="schedule-row"]').nth(1).innerText(), /Paused/);
  assert.equal(await dlg.locator('[data-slot="schedule-row"]').nth(0).getByRole('button', { name: 'Edit' }).count(), 0, 'an agent\'s schedule is not edited, only paused or removed');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT schedule-desktop ' + (await page.screenshot()).toString('base64'));
  // The old card's checks, nothing sent while one refuses.
  const pad = n => String(n).padStart(2, '0'), at = d => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}T${pad(d.getHours())}:${pad(d.getMinutes())}`;
  await dlg.locator('input[name="at"]').fill(at(new Date(Date.now() - 3600000)));
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  assert.equal(await alert.innerText(), 'Pick a time still to come.');
  await dlg.locator('textarea[name="text"]').fill('  ');
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  assert.equal(await alert.innerText(), 'Write the prompt it sends.');
  await dlg.getByRole('button', { name: 'Repeat' }).click();
  await dlg.locator('textarea[name="text"]').fill('Check the deploy again');
  await dlg.locator('input[name="every"]').fill('0');
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  assert.equal(await alert.innerText(), 'Every: whole minutes, 1 to 10080.');
  assert.deepEqual(await calls('saveSchedule'), [], 'a refused form sent nothing');
  // Once at a time to come: the old card's body; the box is emptied.
  await dlg.getByRole('button', { name: 'Once' }).click();
  const later = new Date(Date.now() + 3 * 3600000); later.setSeconds(0, 0);
  await dlg.locator('input[name="at"]').fill(at(later));
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual(await calls('saveSchedule'), [{ id: A, schedule: { text: 'Check the deploy again', at: later.toISOString() } }]);
  assert.equal(await box.inputValue(), '', 'the scheduled text left the box');
  await page.getByText(/^Scheduled: once · /).first().waitFor(); // the dialog closed, so a notice says it went in
  // The list's Pause and Remove are the old card's calls.
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
  const first = dlg.locator('[data-slot="schedule-row"]').nth(0);
  await first.getByRole('button', { name: 'Pause' }).click();
  await first.getByRole('button', { name: 'Remove' }).click();
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'removeSchedule'));
  assert.deepEqual((await calls('saveSchedule')).at(-1), { id: A, schedule: { id: AG, by: 'agent', paused: true } });
  assert.deepEqual(await calls('removeSchedule'), [{ id: A, schedule: AG, by: 'agent' }]);
  // Removing the row being edited drops its Edit form, so Save cannot aim at a schedule that is gone.
  const mine = dlg.locator('[data-slot="schedule-row"]').nth(1);
  await mine.getByRole('button', { name: 'Edit' }).click();
  await dlg.getByText('Edit scheduled prompt').waitFor();
  await mine.getByRole('button', { name: 'Remove' }).click();
  await dlg.getByText('Schedule a prompt', { exact: true }).waitFor();
  // Repeat: every N minutes, no time.
  await dlg.locator('textarea[name="text"]').fill('Ping');
  await dlg.getByRole('button', { name: 'Repeat' }).click();
  await dlg.locator('input[name="every"]').fill('30');
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual((await calls('saveSchedule')).at(-1), { id: A, schedule: { text: 'Ping', every: 30 } });
  // A new chat each time carries start, the agent and the mode picked; Your default leaves the mode out.
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
  await dlg.locator('textarea[name="text"]').fill('Nightly check');
  await dlg.getByRole('button', { name: 'Repeat' }).click();
  await dlg.getByRole('button', { name: 'A new chat each time' }).click();
  await dlg.getByText(/starts a new chat in this chat's project/).waitFor();
  const agentId = await dlg.getByRole('group', { name: 'Agent' }).getByRole('button', { pressed: true }).innerText();
  assert.equal(await dlg.getByRole('group', { name: 'Mode' }).getByRole('button', { name: 'Your default', pressed: true }).count(), 1, 'the mode does not start on Your default');
  const modeBtn = dlg.getByRole('group', { name: 'Mode' }).getByRole('button').nth(1), modeName = await modeBtn.innerText();
  await modeBtn.click();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT schedule-new-chat ' + (await page.screenshot()).toString('base64'));
  await dlg.getByRole('button', { name: 'Schedule', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.equal(agentId, 'Claude', 'the agent does not start on the one New chat would pick');
  assert.deepEqual((await calls('saveSchedule')).at(-1), { id: A, schedule: { text: 'Nightly check', start: { provider: 'claude', mode: modeName }, every: 60 } });
  // A scheduled job, on the Library page: New job sets the project, time, repeat, agent and permissions, and saves them all
  // with the job. The page itself is next-library.test.mjs's.
  await page.locator('[data-slot="sidebar-footer-library"]').click();
  await page.locator('#ltab-schedules').click();
  await page.locator('[data-slot="library-empty"]').waitFor();
  const jobs = page.locator('[data-slot="jobs"]'), row = page.locator('[data-slot="library-row"][data-kind="job"]');
  await page.locator('[data-slot="library-new"]').click();
  await jobs.locator('textarea[name="text"]').fill('Morning digest');
  await jobs.getByRole('button', { name: 'Every day' }).click();
  await jobs.getByRole('button', { name: 'Permissions' }).click();
  await page.getByRole('menuitemradio', { name: 'Free' }).click();
  await jobs.getByRole('note').waitFor();
  assert.equal(await jobs.count(), 1, 'picking from a menu closed the form');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT jobs-form ' + (await page.screenshot()).toString('base64'));
  await page.evaluate(() => { window.JOBS = [{ id: 'j1', text: 'Morning digest', paused: false, nextRun: new Date(Date.now() + 3600000).toISOString(), everyMinutes: 1440, start: { provider: 'claude', project: 'p1', mode: 'Free' } }]; });
  await jobs.getByRole('button', { name: 'Add', exact: true }).click();
  await jobs.waitFor({ state: 'detached' });
  const job = (await calls('jobs')).filter((c) => c.job).at(-1).job;
  assert.deepEqual([job.text, job.every, job.start], ['Morning digest', 1440, { provider: 'claude', project: 'p1', mode: 'Free' }], JSON.stringify(job));
  assert.ok(Date.parse(job.at) > Date.now(), job.at);
  await row.getByText(/every day · next /).waitFor();
  // An edit that leaves the time alone sends none, so the daemon keeps the job's next run.
  await row.getByRole('button', { name: 'Edit: Morning digest' }).click();
  await jobs.locator('textarea[name="text"]').fill('Evening digest');
  await jobs.getByRole('button', { name: 'Save', exact: true }).click();
  await jobs.waitFor({ state: 'detached' });
  const edited = (await calls('jobs')).filter((c) => c.job).at(-1).job;
  assert.deepEqual([edited.id, edited.text, 'at' in edited], ['j1', 'Evening digest', false], JSON.stringify(edited));
  await page.getByRole('button', { name: 'Done', exact: true }).click();
  await page.locator('[data-page="library"]').waitFor({ state: 'detached' });
  // The foot's button sits where the phone's toasts stack; a pointer left there holds them open over the box.
  await page.mouse.move(700, 100);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
  await dlg.locator('[data-slot="schedule-row"]').nth(1).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT schedule-phone ' + (await page.screenshot()).toString('base64'));
  // A read that fails keeps the last list and says it may be out of date; a first read that fails says so instead of looking empty.
  const stale = dlg.getByText("Couldn't read the scheduled prompts; the list may be out of date.");
  assert.equal(await stale.count(), 0);
  await page.evaluate(() => { window.schedFail = true; });
  await dlg.locator('[data-slot="schedule-row"]').nth(0).getByRole('button', { name: 'Pause' }).click();
  await stale.waitFor();
  assert.equal(await dlg.locator('[data-slot="schedule-row"]').count(), 2, 'the last list stays');
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
  await stale.waitFor();
  assert.equal(await dlg.locator('[data-slot="schedule-row"]').count(), 0);
  assert.deepEqual(errors.filter(e => !/503/.test(e)), []);
});

test('/next live: the Schedule a prompt dialog fits the window with a long prompt in its list, the title wrapped, nothing cut off on the right', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const soon = new Date(Date.now() + 7200000).toISOString(), LONG = 'Check-the-deploy-log-on-every-server-and-say-which-one-is-behind-'.repeat(4) + 'then stop';
  const SCHEDS = [{ id: '55555555-5555-4555-8555-555555555555', text: LONG, by: 'agent', paused: false, chat: A, nextRun: soon, everyMinutes: 60, last: soon + ' ' + LONG }];
  for (const [width, height] of [[1440, 900], [390, 844]]) {
    const page = await browser.newPage({ viewport: { width, height } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, SCHEDS }) => {
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
        if (action === 'schedules') return { status: 200, body: { schedules: SCHEDS } };
        return new Promise(() => {});
      } };
    }, { LIST, HISTORY, SCHEDS });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    await page.getByLabel('Message composer').fill(LONG);
    await page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Schedule a prompt' }).click();
    const dlg = page.locator('[data-slot="schedule-dialog"]'), row = dlg.locator('[data-slot="schedule-row"]');
    await row.waitFor();
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
    assert.deepEqual(await sticksOut(page, '[data-slot="schedule-dialog"]'), [], `nothing sticks out at ${width}`);
    const title = row.locator('b');
    assert.ok((await title.evaluate(e => e.getBoundingClientRect().height / parseFloat(getComputedStyle(e).lineHeight))) > 1.5, 'the long title wraps onto more lines');
    for (const name of ['Pause', 'Remove']) assert.ok(await row.getByRole('button', { name }).isVisible());
    if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT schedule-long-${width} ` + (await page.screenshot()).toString('base64'));
    assert.deepEqual(errors, []);
    await page.close();
  }
});

test('/next live: the chat row menu pins, renames, moves with Undo, archives with Undo, opens to questions and deletes after its confirm', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.addInitScript(({ AGENTS, LIST, HISTORY }) => {
    window.__refuse = new Set();
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (window.__refuse.has(action)) return { status: 409, body: { error: 'chat-busy' } };
      if (action === 'renameChat') return { status: 200, body: { title: body.title } };
      if (action === 'pinChat' || action === 'askableChat') return { status: 200, body: { on: body.on } };
      if (['moveChat', 'archiveChat', 'deleteChat'].includes(action)) return { status: 200, body: {} };
      if (action === 'handoff') return window.__handoff;
      if (action === 'agents') return { status: 200, body: AGENTS }; // the catalog's handOff names who has the item
      return new Promise(() => {});
    }, terminalOpen: async () => null, terminalClose: () => {}, terminal: async () => ({ status: 503 }) }; // the hand-off dialog's terminal: it never connects, and asks for the list after a second
  }, { AGENTS: publicAgents(), LIST: [...LIST, { id: 'chat-mv', provider: 'claude', title: 'Moved away', folder: '/w', project: null, created: T0 - 1e7, used: T0 - 1e7, state: 'moved', session: 's2' }], HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const sent = async (action, n = 1) => { await page.waitForFunction(([a, k]) => window.__calls.filter(c => c[0] === a).length >= k, [action, n]); const { op, ...b } = await page.evaluate(a => window.__calls.filter(c => c[0] === a).at(-1)[1], action); assert.ok(op, action + ' carries an operation ID'); return b; };
  const rows = () => page.locator('[data-slot="sidebar-thread-card"]').evaluateAll(els => els.map(e => e.querySelector('[data-slot="thread-title"]')?.textContent));
  const menu = async (title, item) => { await page.locator('[data-slot="sidebar-thread"]', { hasText: title }).hover(); await page.getByRole('button', { name: 'More for ' + title }).click(); await page.getByRole('menuitem', { name: item, exact: true }).click(); };
  const note = () => page.locator('[data-slot="row-note"]');
  assert.deepEqual((await rows()).slice(0, 2), ['Deploy check', 'Old chat'], 'newest first before a pin');

  await menu('Old chat', 'Pin');
  assert.deepEqual(await sent('pinChat'), { id: B, on: true });
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-thread-card"] [data-slot="thread-pinned"]'));
  assert.deepEqual((await rows()).slice(0, 2), ['Old chat', 'Deploy check'], 'a pinned chat goes first');

  await menu('Old chat', 'Rename…');
  const name = page.locator('[data-slot="rename-chat"] input');
  assert.equal(await name.inputValue(), 'Old chat');
  await name.fill('Release notes');
  await fadesWhole(page, 'rename-chat', () => name.press('Enter'));
  assert.deepEqual(await sent('renameChat'), { id: B, title: 'Release notes' });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Release notes' }).waitFor();

  await menu('Release notes', 'P9 · Event Horizon');
  assert.deepEqual(await sent('moveChat'), { id: B, project: 'p1' });
  await note().getByText('Moved to P9 · Event Horizon').waitFor();
  await note().getByRole('button', { name: 'Undo' }).click();
  assert.deepEqual(await sent('moveChat', 2), { id: B, project: null }, 'Undo puts it back where it was');

  await menu('Deploy check', 'Archive');
  assert.deepEqual(await sent('archiveChat'), { id: A, archived: true });
  await note().getByText('Archived Deploy check').waitFor();
  // Ctrl Tab does not go back to an archived chat.
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Release notes' }).click();
  await page.locator('[data-slot="sidebar-thread-card"][data-active="true"]', { hasText: 'Release notes' }).waitFor();
  await page.keyboard.press('Control+Tab');
  await page.waitForTimeout(300);
  assert.equal(await page.locator('[data-slot="sidebar-thread-card"][data-active="true"]').innerText().then(x => x.includes('Release notes')), true, 'still on Release notes');
  await note().getByRole('button', { name: 'Undo' }).click();
  assert.deepEqual(await sent('archiveChat', 2), { id: A, archived: false });

  await menu('Deploy check', 'Open to questions');
  assert.deepEqual(await sent('askableChat'), { id: A, on: true });
  await note().getByText('Deploy check is open to questions from other chats in its project. It answers them read-only.').waitFor();
  await menu('Deploy check', 'Close to questions');
  assert.deepEqual(await sent('askableChat', 2), { id: A, on: false });
  await note().getByText('Deploy check no longer takes questions from other chats.').waitFor();
  // Archived, then brought back from the Archived list's own row menu.
  await menu('Deploy check', 'Archive');
  await sent('archiveChat', 3);
  const shelf = page.locator('[data-slot="sidebar-archived-group"]');
  await shelf.getByRole('button', { name: /^Archived/ }).click();
  await shelf.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).waitFor();
  await menu('Deploy check', 'Unarchive');
  assert.deepEqual(await sent('archiveChat', 4), { id: A, archived: false });
  await shelf.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).waitFor({ state: 'detached' });

  // Hand off to Remote Control: only a Claude chat's menu has it. No terminal: the command to run by hand; else its terminal opens.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Release notes' }).hover();
  await page.getByRole('button', { name: 'More for Release notes' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: 'Hand off to Remote Control' }).count(), 0, 'a Codex chat cannot be handed off');
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Moved away' }).hover();
  await page.getByRole('button', { name: 'More for Moved away' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).waitFor();
  assert.equal(await page.getByRole('menuitem', { name: 'Hand off to Remote Control' }).count(), 0, 'a chat moved to another machine cannot be handed off here');
  await page.keyboard.press('Escape');
  await page.getByRole('menu').waitFor({ state: 'detached' });
  await page.evaluate(() => { window.__handoff = { status: 503, body: { error: 'terminal-unavailable', command: 'claude --resume s --remote-control' } }; });
  await menu('Deploy check', 'Hand off to Remote Control');
  await page.getByRole('menu').waitFor({ state: 'detached', timeout: 3000 });
  assert.deepEqual(await sent('handoff'), { id: A });
  await note().getByText('The terminal did not open. Run this in a terminal in the chat\'s folder to go on: claude --resume s --remote-control').waitFor();
  await page.evaluate(() => { window.__handoff = { status: 409, body: { error: 'handoff-unavailable' } }; });
  await menu('Deploy check', 'Hand off to Remote Control');
  await page.getByRole('menu').waitFor({ state: 'detached', timeout: 3000 });
  await note().getByText('This chat cannot be handed off: it needs a Claude session that has started.').waitFor();
  await page.evaluate(() => { window.__handoff = { status: 500, body: { error: 'stop-failed', result: 'x' } }; });
  await menu('Deploy check', 'Hand off to Remote Control');
  await page.getByRole('menu').waitFor({ state: 'detached', timeout: 3000 });
  await note().getByText('The chat did not stop, so it was not handed off. Try again in a moment.').waitFor();
  await page.evaluate(() => { window.__handoff = { status: 200, body: { session: 's', terminal: 'p9-t1' } }; });
  await menu('Deploy check', 'Hand off to Remote Control');
  await page.getByRole('menu').waitFor({ state: 'detached', timeout: 3000 });
  const out = page.locator('[data-slot="macro-output-view"]');
  await out.getByText('Deploy check stopped here. Press Enter in the terminal to go on in Claude Code Remote Control (claude.ai or the Claude app).').waitFor();
  assert.equal(await out.getByRole('heading').innerText(), 'Hand off to Remote Control');
  // The terminal keeps Escape and Tab: from it, F6 reaches its X by keyboard, and Enter closes the dialog.
  const typed = out.locator('.xterm-helper-textarea');
  await typed.waitFor({ state: 'attached' });
  await typed.focus();
  await page.keyboard.press('F6');
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), 'Hide the terminal');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT handoff-dialog ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Enter');
  await out.waitFor({ state: 'detached' });
  assert.equal(await page.getByRole('menu').count(), 0, 'no menu left open after the hand-off dialog');

  await page.evaluate(() => window.__refuse.add('pinChat'));
  await menu('Deploy check', 'Pin');
  await note().getByText('That did not work (chat-busy).').waitFor();
  assert.equal(await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).locator('[data-slot="thread-pinned"]').count(), 0, 'a refused pin shows no pin');
  await page.getByRole('menu').waitFor({ state: 'detached', timeout: 3000 }); // its menu is gone before the next opens (two Delete… items, once)

  await menu('Release notes', 'Delete…');
  const ask = page.locator('[data-slot="delete-chat"]');
  await ask.getByText('Delete “Release notes”?').waitFor();
  assert.match(await ask.textContent(), /its files and what it spent stay\. This can't be undone\./);
  await ask.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'deleteChat').length), 0, 'Cancel deletes nothing');
  await menu('Release notes', 'Delete…');
  const go = ask.getByRole('button', { name: 'Delete chat' }), at = await go.boundingBox();
  await fadesWhole(page, 'delete-chat', () => go.click(), async () => {
    await page.mouse.click(at.x + at.width / 2, at.y + at.height / 2);
    await page.keyboard.press('Enter');
  });
  assert.deepEqual(await sent('deleteChat'), { id: B }, 'a full delete, not only an empty chat');
  assert.equal(await page.evaluate(() => window.__calls.filter(c => c[0] === 'deleteChat').length), 1, 'a second press while it fades deletes nothing more');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Release notes' }).waitFor({ state: 'detached' });

  // At phone width the menu is in the modal Chats drawer: an action closes it so the note's Undo can be pressed.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).click();
  const drawer = page.getByRole('dialog');
  // The panel runs about the screen's height (844) with a short list, not only as tall as its rows (about 300).
  // Read once the drawer's open animation has settled (it scales in from 95%).
  await page.waitForFunction(() => document.querySelector('[role="dialog"] [data-slot="next-sidebar-surface"]')?.getBoundingClientRect().height >= 780, null, { timeout: 3000 });
  await drawer.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).hover();
  await drawer.getByRole('button', { name: 'More for Deploy check' }).click();
  await page.getByRole('menuitem', { name: 'Archive', exact: true }).click();
  assert.deepEqual(await sent('archiveChat', 3), { id: A, archived: true });
  await drawer.waitFor({ state: 'detached' });
  await note().getByRole('button', { name: 'Undo' }).click({ timeout: 3000 });
  assert.deepEqual(await sent('archiveChat', 4), { id: A, archived: false }, 'Undo is reachable on a phone');
  assert.deepEqual(errors, []);
});

// The desktop window's chat calls were taken only from the shell's own address, so /next in the app got
// ipc-sender-refused. A source checkout started with P9_NEXT=1 opens /next with a working bridge to a real daemon and
// draws a real chat's transcript; since PR 3 it also sends and answers (prompt, answer). A packaged build ignores the switch.
test('/next in the desktop app reads the real daemon when started with P9_NEXT=1', { timeout: 120000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { daemon, http, authenticated } = await import('./helpers.mjs');
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const os = await import('node:os');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }));
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then(r => ({ ...r, body: JSON.parse(r.text) }));
  // A real chat with one finished turn: the fake agent answers echo:<text>.
  const created = await call('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation;
  assert.equal((await call(`/chat/${id}/prompt`, 'POST', { text: 'hello from next' })).status, 202);
  for (let after = 0, ended = false, end = Date.now() + 30000; !ended; ) {
    assert.ok(Date.now() < end, 'the seeded turn ends');
    const r = await call(`/chat/events?after=${after}&wait=2000`);
    ended = r.body.events.some(e => e.conversation === id && e.type === 'turn-end'); after = r.body.cursor;
  }
  const open = async (extra, kept) => {
    // One cleanup, registered before launch (a launch that fails leaves no profile behind): the app is closed, killed if
    // it has not exited in 15 s, and only then its profile removed (node runs t.after hooks in the order they were added).
    // kept: an earlier launch's folder, opened again with its profile, to read its settings file at startup.
    const dir = kept ?? await mkdtemp(path.join(os.tmpdir(), 'p9-next-'));
    opened.push(dir);
    let app, proc; // proc is kept at launch: an app that already quit has none to ask for
    const within = (p, ms) => { let timer; return Promise.race([p, new Promise(r => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer)); };
    t.after(async () => {
      if (app) await within(app.close().catch(() => {}), 15000);
      if (proc && proc.exitCode === null && proc.signalCode === null) { const gone = new Promise(r => proc.once('exit', r)); proc.kill('SIGKILL'); await within(gone, 5000); }
      await rm(dir, { recursive: true, force: true });
    });
    // No editor on any machine (the nightly's runner installs one): Dev shows main's editor-failed page, which this test reads.
    const env = { ...process.env, P9_NEXT: '1', P9_EDITOR_HOST: path.join(dir, 'no-editor'), ...extra }; delete env.ELECTRON_RUN_AS_NODE;
    if (!extra.P9_NEXT) delete env.P9_NEXT;
    app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(dir, 'profile')], env, timeout: 20000 });
    proc = app.process(); launched.push(proc); apps.push(app);
    return app.firstWindow();
  };
  const opened = [], launched = [], apps = [];
  const page = await open({ P9_NEXT: '1', P9_OPEN_URL: 'true' });
  await page.getByText('echo:hello from next', { exact: true }).waitFor({ timeout: 30000 }).catch(async e => { throw new Error(`${e.message}\nurl: ${page.url()}\ntext: ${(await page.locator('body').innerText().catch(x => x.message)).slice(0, 600)}`); });
  assert.equal(page.url(), 'p9://app/next/index.html');
  assert.ok(await page.getByText('hello from next', { exact: true }).first().isVisible(), 'the user message is drawn');
  assert.deepEqual(await page.locator('[data-slot="live-status"]').allInnerTexts(), []);
  // Row 181: the status bar asks main for the daemon's state, and main answers /next as it does the old screen.
  await page.locator('[data-slot="daemon-status"]', { hasText: /^Daemon connected$/ }).waitFor({ timeout: 15000 });
  // The Usage page's Tokens and Cost read the history through main, which answers /next as it does the old screen.
  assert.equal(await page.evaluate(() => window.p9.usageTurns(7).then(() => 'answered', e => e.message)), 'answered', 'usageTurns is not refused on /next');
  // Main passes only a days count that is one of the route's ranges; anything else is refused before the daemon is asked.
  for (const bad of [[5], ['7'], [null], []]) {
    const refused = await page.evaluate((args) => window.p9.usageTurns(...args).then(() => 'answered', (e) => String(e.message)), bad);
    assert.match(refused, /ipc-sender-refused/, 'refused: ' + JSON.stringify(bad));
  }
  // A message typed in /next's box goes to the real agent and its answer is drawn (PR 3); starting chats is not wired yet.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('second from next');
  await box.press('Enter');
  await page.getByText('echo:second from next', { exact: true }).waitFor({ timeout: 30000 });
  // An approval from the real agent, answered by a click in /next.
  await box.fill('permission');
  await box.press('Enter');
  await page.getByRole('button', { name: 'Allow', exact: true }).click({ timeout: 30000 });
  await page.getByText('permission:allow', { exact: true }).waitFor({ timeout: 30000 });
  // A pasted picture goes to the real agent through the desktop bridge and is drawn back from the daemon's copy (PR 3b).
  await box.fill('with a picture');
  await page.evaluate(png => {
    const dt = new DataTransfer();
    dt.items.add(new File([Uint8Array.from(atob(png), c => c.charCodeAt(0))], 'dot.png', { type: 'image/png' }));
    document.querySelector('[data-slot="chat-dock"] textarea').dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }));
  }, 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==');
  await page.locator('[data-slot="attach-chip"]').first().waitFor();
  await box.press('Enter');
  await page.getByText(/^echo:with a picture\[image image\/png \d+\]$/).waitFor({ timeout: 30000 });
  assert.deepEqual([await box.inputValue(), await page.locator('[data-slot="attach-chip"]').count()], ['', 0], 'the send empties the box and its chips');
  await page.waitForFunction(() => [...document.querySelectorAll('img[alt="Sent picture"]')].some(i => i.complete && i.naturalWidth > 0), null, { timeout: 30000 });
  // Row 100: the folder bridge reads a path only off a File the system gave; one the page made has none, and a file is not a folder.
  assert.deepEqual(await page.evaluate(() => window.p9.droppedFolder(new File(['x'], 'made'))), { error: 'no-path' });
  const dropDir = await mkdtemp(path.join(os.tmpdir(), 'p9-drop-'));
  t.after(() => rm(dropDir, { recursive: true, force: true }));
  await writeFile(path.join(dropDir, 'a.txt'), 'x');
  await page.evaluate(() => { const i = document.createElement('input'); i.type = 'file'; i.id = 'row100'; i.hidden = true; document.body.append(i); });
  await page.setInputFiles('#row100', path.join(dropDir, 'a.txt'));
  assert.deepEqual(await page.evaluate(() => window.p9.droppedFolder(document.getElementById('row100').files[0])), { error: 'not-folder' }, 'the real path reached main');
  assert.equal(await page.evaluate(() => window.p9.chat('starter', {}).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'refused', 'what /next does not wire is refused');
  assert.equal(await page.evaluate(() => window.p9.chat('macros', { id: 'none' }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'the card\'s macro read goes through');
  for (const act of ['saveMacro', 'deleteMacro']) assert.equal(await page.evaluate(a => window.p9.chat(a, { id: 'none' }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message), act), 'answered', `the macro form's ${act} goes through`);
  assert.equal(await page.evaluate(() => window.p9.usage().then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'the card\'s plan windows read goes through');
  assert.equal(await page.evaluate(() => window.p9.chat('deleteChat', { id: '11111111-1111-4111-8111-111111111111' }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'a full delete from /next reaches the daemon (the page asks first)');
  assert.equal(await page.evaluate(() => window.p9.chat('gitAct', { id: '11111111-1111-4111-8111-111111111111', act: { action: 'pull', root: '/srv/w', branch: 'main', head: null } }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'the git row\'s actions go through (row 177a)');
  assert.equal(await page.evaluate(() => window.p9.chat('gitPr', { id: '11111111-1111-4111-8111-111111111111' }).then(() => 'answered', e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message)), 'answered', 'the branch PR read goes through');
  assert.deepEqual(await page.evaluate(() => window.p9.openLink('https://github.com/o/r/pull/7').catch(e => e.message)), { opened: true }, 'View PR opens its link from /next');
  // Remote mode's asks answer /next (here with nothing waiting), and so does Settings → Remote Connect's keep pick.
  const said = (f, arg) => page.evaluate(f, arg).then(r => r, e => /ipc-sender-refused/.test(e.message) ? 'refused' : e.message);
  assert.deepEqual(await said(() => window.p9.sshAnswer(null)), { error: 'nothing-asked' });
  assert.deepEqual(await said(() => window.p9.remoteKeep(true, false)), { error: 'not-connected' });
  assert.deepEqual(await said(() => window.p9.remoteKeepSetting('box', null)), { keep: {} }, 'the keep pick reaches main from /next');
  assert.deepEqual(await said(() => window.p9.preview({ url: null })), { ok: true }, 'the preview reaches main from /next (row 176c)');
  assert.equal(typeof (await said(() => window.p9.chat('devices', {}).then(r => r.status))), 'number', 'Remote Connect\'s Devices list reaches the daemon from /next');
  // The server folder picker's walk reaches main from /next, and so do the waiting folder's queue and answers;
  // the rest of mission and Setup's picks do not.
  assert.equal(typeof (await said(() => window.p9.mission('folders', { path: '' }).then(r => r.status))), 'number', 'the walk reaches main');
  assert.equal(typeof (await said(() => window.p9.mission('list', { path: '' }).then(r => r.status))), 'number', 'so does its workspace walk, with a switch on (review #878 r2)');
  assert.equal(typeof (await said(() => window.p9.mission('overview').then(r => r.status))), 'number', 'the waiting folder\'s queue reaches main');
  assert.equal(typeof (await said(() => window.p9.mission('answer', { name: 'x.md', hash: 'h', answer: 'a' }).then(r => r.status))), 'number', 'so does an answer');
  // The Files panel's browse, read, image and save reach main from /next too; the daemon's own checks answer them.
  for (const [act, body] of [['projectList', { project: '44444444-4444-4444-8444-444444444444', path: '' }], ['read', { path: 'x.md' }],
    ['projectRead', { project: '44444444-4444-4444-8444-444444444444', path: 'x.md' }], ['image', { path: 'x.png' }],
    ['projectImage', { project: '44444444-4444-4444-8444-444444444444', path: 'x.png' }], ['save', { path: 'x.md', hash: 'h', content: 'a' }]])
    assert.equal(typeof (await said(([a, b]) => window.p9.mission(a, b).then(r => r.status), [act, body])), 'number', `the Files panel's ${act} reaches main`);
  // Its New file, New folder, rename, delete, Run and New scratch file reach main too (each body here is one main refuses by shape, so nothing is made).
  for (const act of ['fileMake', 'fileRename', 'fileRemove', 'fileRun', 'scratch'])
    assert.equal(await said(a => window.p9.mission(a, { path: 'x.md', extra: 1 }).then(r => r.status), act), 400, `the Files panel's ${act} reaches main`);
  // The Bento board's run reaches main too (an unknown id, so the daemon runs nothing); the old Mission screen's actions, gone from main, are refused.
  assert.equal(typeof (await said(() => window.p9.mission('run', { id: 'no-such-button' }).then(r => r.status))), 'number', 'the board\'s run reaches main');
  for (const act of ['deleteSpace', 'space', 'editState']) assert.equal(await said(a => window.p9.mission(a, {}), act), 'refused', `${act} is refused`);
  // Settings → Bento's Pick reaches main's dialog from /next (stubbed: a real one would wait for a click), and a cancel is undefined.
  await apps[0].evaluate(({ dialog }) => { dialog.showOpenDialog = async (w, o) => { globalThis.pickAsked = o.title; return { canceled: true, filePaths: [] }; }; });
  assert.equal(await said(() => window.p9.pickFolder('setup-folder')), undefined);
  assert.equal(await apps[0].evaluate(() => globalThis.pickAsked), 'Choose the folder');
  // Settings on /next: the saved settings (read, and saved back whole), the terminal welcome message and the Usage tabs
  // switch reach main; so do the terminals, for Dev Focus's terminal drawer.
  const kept = await said(() => window.p9.getSettings());
  assert.equal(typeof kept.zoom, 'number', 'the saved settings reach /next');
  assert.deepEqual(await page.evaluate(s => window.p9.setSettings(s), kept), kept, 'and save back whole');
  assert.equal(typeof (await said(() => window.p9.terminal('greeting', {}).then(r => r.status))), 'number', 'the welcome message setting reaches main');
  assert.equal(typeof (await said(() => window.p9.terminal('list').then(r => r.status))), 'number', 'Dev Focus\'s terminal drawer lists the shells through main');
  assert.equal(typeof (await said(() => window.p9.telemetryTab(true).then(r => r.status))), 'number', 'so does the Usage tabs switch');
  assert.equal(typeof (await said(() => window.p9.updates().then(r => r.state))), 'string', 'the Updates row reads the updater');
  // Security settings: the agent lock (read, and a write that changes nothing) and File protection reach main from /next.
  assert.equal(typeof (await said(() => window.p9.chat('lock', {}).then(r => r.status))), 'number', 'Security settings read the agent lock');
  assert.equal(typeof (await said(() => window.p9.chat('setLock', { on: false }).then(r => r.status))), 'number', 'and set it');
  assert.equal(typeof (await said(() => window.p9.fileProtection().then(r => r.status))), 'number', 'and read File protection');
  assert.equal(typeof (await said(() => window.p9.chat('delegation', {}).then(r => r.status))), 'number', 'Delegation reads the workers\' settings');
  // Dev Focus: main lays the editor view over the pane's area (kept clear of the floating cards); with no editor (P9_EDITOR_HOST above), the
  // view shows main's editor-failed page. The still answers /next, and leaving Dev takes the view down.
  await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click();
  await page.locator('[data-slot="dev-area"]').waitFor();
  const devView = () => apps[0].evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0], v = w.contentView.children.find(c => c.webContents?.getURL().startsWith('p9://dev/'));
    return v ? { ...v.getBounds(), visible: v.getVisible(), zoom: w.webContents.getZoomFactor() } : null; });
  let view = null;
  for (const end = Date.now() + 15000; !(view = await devView())?.visible; ) { assert.ok(Date.now() < end, 'the Dev view is shown: ' + JSON.stringify(view)); await new Promise(r => setTimeout(r, 200)); }
  const want = await page.evaluate(() => {
    const r = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), cards = document.querySelector('[data-slot="right-panel-column"]')?.getBoundingClientRect();
    const right = cards?.width && cards.left < r.right ? Math.min(r.right, cards.left - 8) : r.right;
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(right - r.x), height: Math.round(r.height) };
  });
  for (const k of ['x', 'y', 'width', 'height']) assert.ok(Math.abs(view[k] - Math.round(want[k] * view.zoom)) <= 1, `the view lies over the pane (${k}): ${JSON.stringify({ view, want })}`);
  const viewText = () => apps[0].evaluate(({ BrowserWindow }) => BrowserWindow.getAllWindows()[0].contentView.children.find(c => c.webContents?.getURL().startsWith('p9://dev/')).webContents.executeJavaScript('document.body?.innerText ?? ""'));
  for (let text = '', end = Date.now() + 15000; !/Dev Focus/.test(text = await viewText()); ) { assert.ok(Date.now() < end, 'the editor-failed page is drawn in the view: ' + text.slice(0, 300)); await new Promise(r => setTimeout(r, 200)); }
  assert.equal(await said(() => window.p9.devStill().then(r => r === null || r.startsWith('data:image/jpeg') ? 'answered' : r)), 'answered', 'the still answers /next');
  await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Chat' }).click();
  for (const end = Date.now() + 5000; (view = await devView())?.visible; ) { assert.ok(Date.now() < end, 'leaving Dev takes the view down'); await new Promise(r => setTimeout(r, 100)); }
  // The installed app opens /next as well; a settings file an older app saved with its old-screen switch (nextChat) still
  // loads, and the next save drops the switch.
  const installed = await open({ P9_PACKAGED: '1' });
  await installed.getByText('echo:hello from next', { exact: true }).waitFor({ timeout: 30000 });
  assert.equal(installed.url(), 'p9://app/next/index.html', 'the installed app starts on /next');
  const dir = opened.at(-1), file = path.join(dir, 'profile', 'p9-settings.json');
  const saved = await installed.evaluate(() => window.p9.getSettings());
  await apps.at(-1).close();
  await writeFile(file, JSON.stringify({ ...saved, zoom: 1.25, nextChat: true }));
  const again = await open({ P9_PACKAGED: '1' }, dir);
  await again.getByText('echo:hello from next', { exact: true }).waitFor({ timeout: 30000 });
  const loaded = await again.evaluate(() => window.p9.getSettings());
  assert.equal(loaded.zoom, 1.25, 'the older file loads');
  assert.equal('nextChat' in loaded, false);
  await again.evaluate(s => window.p9.setSettings(s), loaded);
  assert.equal('nextChat' in JSON.parse(await readFile(file, 'utf8')), false, 'the next save drops it');
});

// Transcript replay: a stored chat's shape (test/fixtures/replay/codex-short.json, scrubbed by scripts/export-chat.mjs
// from a real Codex chat: 4 turns cut to 80 updates each, with tools, thoughts, terminal output and a picture) played by
// test/ledger-replay-agent.mjs through a real daemon and /next in the desktop app, each later turn typed in the box,
// waits over 300 ms cut. The page logs no error (a font the build inlined as data: was blocked by the app's font-src
// 'self' until fonts shipped as files), answers within 1 s while a turn streams, and shows no live-status line.
// The replay fixture is scrubbed (scripts/export-chat.mjs): outside the fields that name a shape, no string holds a
// letter other than x or a digit other than 0, and no MCP tool name (it names the user's own servers) is left.
test('/next live: the replay fixture holds no words, only their shape', async () => {
  const keep = new Set(['sessionUpdate', 'kind', 'status', 'type', 'mimeType', 'toolName', 'stopReason', 'toolCallId', 'messageId', 'role', 'priority', 'provider']);
  const left = [];
  const words = (v) => /[\p{L}\p{N}]/u.test(v.replace(/[x0]/g, ''));
  // A key is a plain field name or scrubbed like a value; data is the one-pixel picture, only inside an image.
  const walk = (v, key, image) => {
    if (typeof v === 'string') { if (v.startsWith('mcp__') || (!keep.has(key) && !(key === 'data' && image) && words(v))) left.push(`${key}: ${v.slice(0, 40)}`); }
    else if (Array.isArray(v)) v.forEach(item => walk(item, key));
    else if (v && typeof v === 'object') for (const [k, item] of Object.entries(v)) { if (!/^\w+$/.test(k) && words(k)) left.push(`key ${k.slice(0, 40)}`); walk(item, k, v.type === 'image') }
  };
  walk(JSON.parse(await readFile(path.join(root, 'test/fixtures/replay/codex-short.json'), 'utf8')));
  assert.deepEqual(left, []);
});

test('/next live: a stored chat replayed through the desktop app draws every turn with no page error', { timeout: 180000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { daemon, http: ask, authenticated } = await import('./helpers.mjs');
  const { mkdtemp, rm, writeFile } = await import('node:fs/promises');
  const os = await import('node:os');
  const chat = JSON.parse(await readFile(path.join(root, 'test/fixtures/replay/codex-short.json'), 'utf8'));
  const instance = await daemon(t, undefined, false, async paths => {
    const launcher = path.join(paths.directory, 'replay-agent.mjs');
    await writeFile(launcher, `process.env.P9_REPLAY_FIXTURE = 'codex-short'; process.env.P9_REPLAY_SPEED = '4';\nawait import(${JSON.stringify(new URL('./ledger-replay-agent.mjs', import.meta.url).href)});\n`);
    return { args: ['--acp-override', launcher] };
  });
  const call = (route, method = 'GET', body) => ask({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then(r => ({ ...r, body: JSON.parse(r.text) }));
  let after = 0;
  const seen = [];
  const ended = async id => {
    for (let end = Date.now() + 60000; ; ) {
      assert.ok(Date.now() < end, `the turn ends; events: ${seen.slice(-10).join(' | ')}`);
      const r = await call(`/chat/events?after=${after}&wait=2000`);
      after = r.body.cursor;
      for (const e of r.body.events) if (e.type !== 'update') seen.push(e.type);
      if (r.body.events.some(e => e.conversation === id && e.type === 'turn-end')) return;
    }
  };
  const created = await call('/chat', 'POST', { provider: 'codex' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation;
  assert.equal((await call(`/chat/${id}/prompt`, 'POST', { text: chat.turns[0].user })).status, 202);
  await ended(id);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-replay-'));
  let app;
  const within = (p, ms) => { let timer; return Promise.race([p, new Promise(r => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer)); };
  t.after(async () => {
    const proc = app?.process();
    if (app) await within(app.close().catch(() => {}), 15000);
    if (proc && proc.exitCode === null && proc.signalCode === null) { const gone = new Promise(r => proc.once('exit', r)); proc.kill('SIGKILL'); await within(gone, 5000); }
    await rm(dir, { recursive: true, force: true });
  });
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(dir, 'profile')], env, timeout: 20000 });
  const page = await app.firstWindow();
  const errors = [];
  page.on('pageerror', e => errors.push('pageerror: ' + e.message));
  page.on('console', m => { if (m.type() === 'error') errors.push('console: ' + m.text().slice(0, 300)); });
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.waitFor({ timeout: 30000 });
  // The box shows before the stored chat is open; Enter typed then is dropped. Wait for its first turn in the thread
  // (the chat's title has the same text).
  const thread = page.locator('[data-slot="thread-column"]');
  await thread.getByText(chat.turns[0].user, { exact: true }).first().waitFor({ timeout: 30000 });
  let slowest = 0;
  for (const turn of chat.turns.slice(1)) {
    await box.fill(turn.user);
    await box.press('Enter');
    await thread.getByText(turn.user, { exact: true }).first().waitFor({ timeout: 10000 }).catch(async () => assert.fail(`Typed turn never drawn; box: ${(await box.inputValue()).slice(0, 40)}; page errors: ${errors.join(' | ')}; events: ${seen.slice(-10).join(' | ')}`));
    let done = false;
    const end = ended(id).finally(() => { done = true; });
    while (!done) {
      const t0 = Date.now(); await page.evaluate(() => document.body.childElementCount); slowest = Math.max(slowest, Date.now() - t0);
      await new Promise(r => setTimeout(r, 250));
    }
    await end;
  }
  // The box's Stop turns back into Send once the turn has ended (the page hears the end on its own stream).
  await page.getByRole('button', { name: 'Stop', exact: true }).waitFor({ state: 'detached', timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT replay ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
  assert.ok(slowest < 1000, `the page answered within 1 s while a turn streamed (slowest ${slowest} ms)`);
  assert.equal(await page.getByText(chat.turns.at(-1).user, { exact: true }).count() > 0, true, 'the last typed turn is drawn');
  assert.deepEqual(await page.locator('[data-slot="live-status"]').allInnerTexts(), []);
});

// The daemon's answers for the contract: its agents, a create (201, then its 'created' event), and a prompt (taken, then its
// 'user' event). Also New chat's own rules: the agent last sent to, no project for All projects, a refusal in the old words.
test('store contract: a live store keeps what every /next store promises the page; New chat makes a daemon chat', async (t) => {
  const D = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555';
  let next = 20, made = [D, E], refuse = false;
  // The agent last sent to is kept where the browser keeps it (node has no localStorage): a Map in its place for this test.
  const kept = new Map(), was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) } });
  t.after(() => { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; });
  const b = bridge({ act: (action, body) => {
    if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] } };
    if (action === 'create') {
      if (refuse) return { status: 409, body: { error: 'project-archived' } };
      const id = made.shift(); b.push(ev(next++, id, 'created', { provider: body.provider, ...(body.project && { project: body.project }), folder: '/w' }));
      return { status: 201, body: { conversation: id } };
    }
    if (action === 'prompt') { b.push(ev(next++, body.id, 'user', { text: body.text })); return { status: 200, body: {} }; }
    return null;
  } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await storeContract(store, { until: fn => until(store, fn) });
  const created = b.calls.filter(([a]) => a === 'create').map(([, x]) => x);
  assert.deepEqual(created.map(x => [x.provider, x.project]), [['claude', 'p1']], 'the first New chat: the first agent, in the project asked for');
  // The send to D was on claude; a send to B (codex) makes codex the agent last sent to.
  store.selectChat(B); await until(store, s => s.activeChatId === B && !s.chats.find(c => c.id === B).loading);
  await store.sendMessage(B, 'to codex');
  await until(store, s => s.chats.find(c => c.id === B)?.messages.some(m => m.text === 'to codex'));
  await store.addChat({ projectId: null });
  const s = await until(store, s => s.activeChatId === E);
  assert.deepEqual(b.calls.filter(([a]) => a === 'create').map(([, x]) => [x.provider, x.project]).at(-1), ['codex', undefined], 'All projects: no project, the agent last sent to');
  assert.equal(s.chats.find(c => c.id === E).projectId, null);
  assert.equal(kept.get('p9-agent-last'), 'codex', 'kept under the old screen\'s key');
  // Two clicks while one is out make one chat; a refusal says why where the daemon's word goes, until a chat is opened.
  refuse = true; const n = b.calls.filter(([a]) => a === 'create').length;
  const one = store.addChat({ projectId: 'p1' }), two = store.addChat({ projectId: 'p1' });
  assert.equal(await two, null); await one;
  assert.equal(b.calls.filter(([a]) => a === 'create').length, n + 1, 'a second click while one is out makes nothing');
  assert.equal((await until(store, s => s.live.error)).live.error, 'This project is archived. Unarchive it before starting a chat.', 'a refused New chat says why, in the old screen\'s words');
  store.selectChat(A);
  await until(store, s => s.activeChatId === A && !s.live.error);
});

test('New chat on a live chat: a press while connecting waits, saved defaults, a gone project, a missing folder, a late create', async (t) => {
  const D = '66666666-6666-4666-8666-666666666666', E = '77777777-7777-4777-8777-777777777777', F = '88888888-8888-4888-8888-888888888888', G = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
  const kept = new Map(), was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)) } });
  t.after(() => { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; });
  const at = Date.now(), effort = { id: 'effort', name: 'Effort', category: 'thought_level', current: 'medium', options: [{ value: 'medium', name: 'Medium' }, { value: 'high', name: 'High' }] };
  let next = 20, made = [D, E, F], hold = null, refuse = null, noDefaults = false;
  const b = bridge({ lists: () => ({ claude: { state: 'ok', at, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] }, pickers: [effort] } }),
    act: async (action, body) => {
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] } };
      if (action === 'newChatDefaults') return noDefaults ? { status: 500, body: { error: 'down' } } : { status: 200, body: { claude: { model: 'quick', effort: 'high' }, codex: {} } };
      if (action === 'create') {
        if (refuse) return { status: 400, body: { error: refuse } };
        // The daemon sends 'created' (with the create's op) before it answers.
        const id = made.shift(); b.push(ev(next++, id, 'created', { provider: body.provider, ...(body.project && { project: body.project }), folder: '/w', op: body.op }));
        if (hold) await hold;
        return { status: 201, body: { conversation: id } };
      }
      if (action === 'prompt') { b.push(ev(next++, body.id, 'user', { text: body.text })); return { status: 200, body: {} }; }
      return null;
    } });
  const creates = () => b.calls.filter(([a]) => a === 'create').map(([, x]) => x);
  // A press before the daemon answered is kept, said, and made once it answers (one chat, in the project asked).
  b.fail.add('list');
  let release; hold = new Promise(r => { release = r; });
  t.after(() => release());
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  // Pressed twice while connecting (nothing seemed to happen): the newer press is kept, and one chat is made. A Send with no
  // chat open (join), before or after those presses, goes to that chat.
  const sendBefore = store.addChat({ projectId: 'p1', join: true });
  const first = store.addChat({ projectId: 'p1' }), early = store.addChat({ projectId: 'p1' });
  const sendAfter = store.addChat({ projectId: null, join: true });
  assert.equal(await first, null, 'the first press gives way to the second');
  assert.equal(store.getState().live.error, 'Connecting to the P9 daemon. Your new chat opens once it answers.', 'the wait is said');
  await waitFor(() => b.calls.some(([a]) => a === 'list'), 'the first list read');
  assert.equal(creates().length, 0, 'nothing is made before the daemon answers');
  b.fail.delete('list');
  // Its row is in (from 'created') before the create is answered: a send made then carries the saved New chats model and effort.
  await until(store, s => s.chats.some(c => c.id === D));
  await store.sendMessage(D, 'first words');
  const sent = b.calls.find(([a, x]) => a === 'prompt' && x.id === D)[1];
  assert.deepEqual([sent.model, sent.config?.effort], ['quick', 'high'], 'the saved defaults go with the first send');
  release(); hold = null;
  assert.equal(await early, D, 'the kept press makes its chat once the daemon answers');
  assert.deepEqual([await sendBefore, await sendAfter], [D, D], 'a Send waits for that chat too');
  assert.deepEqual(creates().map(x => [x.provider, x.project]), [['claude', 'p1']]);
  assert.equal((await until(store, s => s.activeChatId === D && !s.live.error)).activeChatId, D);
  // A create answered after a send to another agent does not undo that send's agent.
  hold = new Promise(r => { release = r; });
  const late = store.addChat({ projectId: null });
  await waitFor(() => creates().length === 2, 'the second create');
  store.selectChat(B); await until(store, s => s.activeChatId === B && !s.chats.find(c => c.id === B).loading);
  await store.sendMessage(B, 'to codex');
  assert.equal(kept.get('p9-agent-last'), 'codex');
  release(); hold = null;
  assert.equal(await late, E);
  assert.equal(kept.get('p9-agent-last'), 'codex', 'the late create left the agent last sent to');
  // A project gone from the list still goes to the daemon, which refuses it; the words say so.
  refuse = 'request-refused';
  assert.equal(await store.addChat({ projectId: 'gone' }), null);
  assert.equal(creates().at(-1).project, 'gone', 'never made without its project');
  assert.equal(store.getState().live.error, 'This project is gone from P9. Pick a project in the list again.');
  refuse = 'folder-unavailable';
  assert.equal(await store.addChat({ projectId: 'p1' }), null);
  assert.equal(store.getState().live.error, 'This project\'s folder is not there now. Check where the project points before starting a chat in it.');
  // A defaults read that fails keeps the last good one.
  refuse = null; noDefaults = true; kept.set('p9-agent-last', 'claude');
  assert.equal(await store.addChat({ projectId: null }), F);
  await store.sendMessage(F, 'more words');
  const sentF = b.calls.find(([a, x]) => a === 'prompt' && x.id === F)[1];
  assert.deepEqual([sentF.model, sentF.config?.effort], ['quick', 'high'], 'the last good defaults are kept through a failed read');
  // A chat asked for by name (Bento's Omakase) is made on that agent, not the last one sent to, with its title,
  // and takes the saved defaults; an agent P9 does not offer makes nothing.
  noDefaults = false; made.push(G); kept.set('p9-agent-last', 'codex');
  assert.equal(await store.addChat({ agent: 'claude', title: 'Omakase: my PRs' }), G);
  assert.deepEqual([creates().at(-1).provider, creates().at(-1).title], ['claude', 'Omakase: my PRs']);
  await store.sendMessage(G, 'build it');
  const sentG = b.calls.find(([a, x]) => a === 'prompt' && x.id === G)[1];
  assert.deepEqual([sentG.model, sentG.config?.effort], ['quick', 'high'], 'a chat asked for by name takes the saved defaults');
  const n = creates().length;
  assert.equal(await store.addChat({ agent: 'gemini' }), null);
  assert.equal(creates().length, n, 'an agent P9 does not offer makes nothing');
});

// Bento's approved sends (Waiting's Save and start a chat) start the chat in the mode asked, not the one New chats start
// in; the agent's last pick on this device stays as it was.
test('New chat with a mode: its first send carries that mode, and the agent\'s last pick is untouched', async (t) => {
  const H = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd', loose = publicAgents().agents.find(a => a.id === 'claude').modes.find(m => m.tier === 4).name;
  const kept = new Map([['p9-mode:claude', 'Default']]), was = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: k => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, String(v)), removeItem: k => kept.delete(k) } });
  t.after(() => { if (was) Object.defineProperty(globalThis, 'localStorage', was); else delete globalThis.localStorage; });
  const at = Date.now(); let next = 20;
  const b = bridge({ lists: () => ({ claude: { state: 'ok', at, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }] }, pickers: [] } }),
    act: async (action, body) => {
      if (action === 'agents') return { status: 200, body: { agents: publicAgents().agents.filter(a => a.id === 'claude') } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'create') { b.push(ev(next++, H, 'created', { provider: body.provider, folder: '/w', op: body.op })); return { status: 201, body: { conversation: H } }; }
      if (action === 'prompt') { b.push(ev(next++, body.id, 'user', { text: body.text })); return { status: 200, body: {} }; }
      return null;
    } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await waitFor(() => modes.claude?.includes(loose), 'the catalog\'s modes');
  assert.equal(await store.addChat({ agent: 'claude', title: 'Waiting: home', mode: loose }), H);
  await store.sendMessage(H, 'go');
  assert.equal(b.calls.find(([a, x]) => a === 'prompt' && x.id === H)[1].mode, loose, 'the send runs in the mode asked');
  assert.equal(kept.get('p9-mode:claude'), 'Default', 'the last mode picked for new chats is not changed');
});

test('New chat beside an agent change: its row shows while the change is out, and a late answer does not bring back a chat the change deleted', async (t) => {
  const D = '66666666-6666-4666-8666-666666666666', S = '99999999-9999-4999-8999-999999999999', R = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa', N = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb', at = Date.now();
  // plan: the creates' chats in order, each with a promise its answer waits on (the 'created' event goes first).
  let next = 20; const plan = [], held = [];
  const hold = id => { let go; const p = new Promise(r => { go = r; }); held.push(go); plan.push({ id, p }); return go; };
  const b = bridge({ lists: () => ({ claude: { state: 'ok', at, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }] }, pickers: [] }, codex: { state: 'ok', at, model: { current: 'fresh', options: [{ value: 'fresh', name: 'Fresh' }] }, pickers: [] } }),
    act: async (action, body) => {
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'deleteChat') { b.push(ev(next++, body.id, 'deleted')); return { status: 200, body: {} }; }
      if (action === 'create') {
        const { id, p } = plan.shift();
        b.push(ev(next++, id, 'created', { provider: body.provider, folder: '/w', op: body.op }));
        await p; return { status: 201, body: { conversation: id } };
      }
      return null;
    } });
  t.after(() => held.forEach(go => go()));
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId);
  // New chat's row comes in and is opened before the create is answered; an agent change replaces it (its own create answered at once).
  const lateD = hold(D);
  const madeD = store.addChat({ projectId: null });
  await until(store, s => s.chats.some(c => c.id === D));
  store.selectChat(D);
  await until(store, s => s.activeChatId === D && s.agents.length === 2);
  hold(S)();
  store.setModelConfig({ modelId: 'codex\nfresh', agentId: 'codex' });
  await until(store, s => s.activeChatId === S && !s.chats.some(c => c.id === D));
  lateD();
  assert.equal(await madeD, null, 'the late answer opens nothing');
  let st = store.getState();
  assert.equal(st.activeChatId, S);
  assert.ok(!st.chats.some(c => c.id === D), 'the deleted chat does not come back');
  // An agent change on the empty chat S, its create held: New chat's own row shows and is opened meanwhile.
  const swap = hold(R);
  store.setModelConfig({ modelId: 'claude\ndeep', agentId: 'claude' });
  await waitFor(() => b.calls.filter(([a]) => a === 'create').length === 3, 'the change\'s create');
  hold(N)();
  assert.equal(await store.addChat({ projectId: null }), N);
  st = store.getState();
  assert.equal(st.activeChatId, N, 'New chat opens its chat while the change is out');
  assert.ok(st.chats.some(c => c.id === N), 'its row is in the list');
  swap();
  await until(store, s => s.chats.some(c => c.id === R));
});

test('/next live: comments on an artifact: picked text, several comments, sent as one message to its chat; kept on reopen, cleared by Cancel or another artifact', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const art = ev(9, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact panel Demo page\n<p>the big title</p>\n```\n\n```html artifact panel Other\n<p>y</p>\n```\n' }, messageId: 'm3' });
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'prompt') return { status: 202, body: {} };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY: [...HISTORY, art] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const view = page.locator('[data-slot="artifact-view"]'), notes = view.locator('[data-slot="artifact-notes"]');
  const comment = view.getByRole('textbox', { name: 'Comment' }), items = notes.locator('li');
  const send = n => view.getByRole('button', { name: n > 1 ? `Send ${n} comments` : 'Send comments' });
  const open = async name => {
    await page.getByRole('button', { name: `Open the artifact ${name}` }).click();
    await view.waitFor();
    await page.frameLocator('[data-slot="artifact-view"] iframe').locator('p').waitFor({ timeout: 15000 });
  };
  const close = () => putAway(page, 'artifact-view');
  await open('Demo page');
  assert.equal(await send(1).isDisabled(), true, 'nothing to send yet');
  // A pick in the frame (its page tells the window what is selected) shows above the comment box.
  const frame = page.frames().find(f => f !== page.mainFrame() && f.url().includes('/frame/'));
  await frame.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('p')); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await view.locator('[data-slot="artifact-pick"]').getByText('the big title', { exact: true }).waitFor({ timeout: 5000 });
  await comment.fill('make it bigger');
  await comment.press('Enter');
  await items.first().waitFor();
  assert.equal(await view.locator('[data-slot="artifact-pick"]').count(), 0, 'the pick goes with its comment');
  assert.equal(await comment.inputValue(), '', 'the box clears');
  await comment.fill('and blue');
  await view.getByRole('button', { name: 'Add comment' }).click();
  await comment.fill('drop this one');
  await comment.press('Enter');
  assert.equal(await items.count(), 3);
  await items.nth(2).getByRole('button', { name: 'Remove this comment' }).click();
  assert.deepEqual(await items.locator('p').allTextContents(), ['make it bigger', 'and blue']);
  await frame.evaluate(() => { const r = document.createRange(); r.selectNodeContents(document.querySelector('p')); getSelection().removeAllRanges(); getSelection().addRange(r); });
  await view.locator('[data-slot="artifact-pick"]').waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT artifact-comments ' + (await view.screenshot({ type: 'png' })).toString('base64'));
  // Closed and opened again (from its panel row): the comments are still there.
  await close();
  await page.getByRole('button', { name: 'Artifacts (2)' }).click();
  await page.locator('[data-slot="artifacts-panel"]').getByRole('button', { name: 'Demo page HTML', exact: true }).click();
  await view.waitFor();
  assert.equal(await items.count(), 2, 'kept while the dialog was closed');
  await send(2).click();
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'prompt'));
  const prompts = await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').map(c => c[1]));
  assert.deepEqual(prompts.map(b => [b.id, b.text]), [[A, 'Comments on "Demo page":\n\n> the big title\n\nmake it bigger\n\nand blue']], 'one message to the artifact\'s chat, each comment under its quote');
  await items.first().waitFor({ state: 'detached' });
  assert.equal(await send(1).isDisabled(), true, 'sent: the list clears');
  assert.equal(await view.getByRole('status').filter({ hasText: 'Sent to the chat.' }).count(), 1, 'and it says the comments went');
  // Cancel clears; another artifact starts with none.
  await comment.fill('one more');
  await comment.press('Enter');
  // Over what one message holds: not sent, the comments stay, and it says why.
  for (let i = 0; i < 26; i++) { await comment.fill('w'.repeat(4000)); await comment.press('Enter'); }
  await send(27).click();
  await view.getByRole('alert').getByText(/^Not sent: over the 100,000 characters/).waitFor();
  assert.equal(await items.count(), 27, 'nothing dropped');
  await view.getByRole('button', { name: 'Cancel' }).click();
  assert.equal(await items.count(), 0, 'Cancel clears them');
  await comment.fill('not this one');
  await comment.press('Enter');
  await close();
  await open('Other');
  assert.equal(await items.count(), 0, 'another artifact has its own (empty) list');
  await close();
  assert.equal(await page.locator('[data-slot="chat-dock"] textarea').first().inputValue(), '', 'the chat\'s own box is untouched');
  assert.equal((await page.evaluate(() => window.__calls.filter(c => c[0] === 'prompt').length)), 1, 'nothing else was sent');
  assert.deepEqual(errors, []);
});

test('/next saved drafts: Ctrl+S saves the box aside, the menu takes one back or deletes it, on the old screen\'s list', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.addInitScript(({ LIST, HISTORY }) => {
    // One saved by the old screen, in its shape: words, a quote's text and comment, no reply link.
    localStorage.setItem('p9-drafts', JSON.stringify([{ id: 'old1', text: 'from the old screen', at: Date.now() - 120000, quotes: [{ text: 'Some quoted', comment: 'note', file: 'a.ts' }] }]));
    const into = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function (o) { if (this.dataset?.reply) (window.__jumps ||= []).push(this.textContent); return into.call(this, o); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), btn = page.locator('[data-slot="drafts-button"]');
  const chips = () => page.locator('[data-slot="quote-chip"]').allInnerTexts().then(a => a.map(x => x.trim()));
  const stored = () => page.evaluate(() => JSON.parse(localStorage.getItem('p9-drafts')).map(d => [d.text, (d.quotes || []).map(q => q.text + '|' + q.comment)]));
  const rows = () => page.locator('.drafts-menu .draft-take').allInnerTexts();
  assert.equal((await btn.innerText()).trim(), 'Drafts 1', 'the old screen\'s draft counts');
  // Words and a quote chip saved aside with Ctrl+S: the box empties, the list grows, newest first.
  await page.getByRole('button', { name: 'Quote this reply' }).first().click();
  await page.locator('[data-slot="quote-box"] textarea').fill('why?');
  await page.locator('[data-slot="quote-box"] textarea').press('Enter');
  await page.waitForFunction(() => !document.querySelector('[data-slot="quote-box"]'));
  await box.fill('first draft');
  await box.press('Control+s');
  await page.waitForFunction(() => document.querySelector('[data-slot="drafts-button"]')?.textContent.trim() === 'Drafts 2');
  assert.equal(await box.inputValue(), '');
  assert.deepEqual(await chips(), []);
  assert.deepEqual(await stored(), [['first draft', ['Reading it now.|why?']], ['from the old screen', ['Some quoted|note']]]);
  // The menu's code loads when it is opened: a load that fails says so, and the next press loads it.
  await page.route(/\/drafts[^/]*\.js/, r => r.abort(), { times: 1 });
  await box.press('Control+s');
  await page.getByText('Could not load the saved drafts. Try again.', { exact: true }).waitFor();
  assert.ok(errors.splice(0).every(e => e.includes('Failed to load resource')), 'nothing but the failed load is logged');
  // Ctrl+S in the empty box opens the menu; the one picked comes back with its chip, which still finds its reply.
  await box.press('Control+s');
  await page.locator('.drafts-menu .draft-take:focus').waitFor(); // the keyboard goes into the menu, and Esc puts it back in the box
  await page.keyboard.press('Escape');
  assert.equal(await page.locator('.drafts-menu').count(), 0);
  assert.ok(await box.evaluate(e => e === document.activeElement), 'Esc goes back to the box');
  await box.press('Control+s');
  await page.locator('.drafts-menu').waitFor();
  const r = await rows();
  assert.equal(r.length, 2);
  assert.match(r[0], /^1 quote · first draft/);
  const [m, b] = await Promise.all([page.locator('.drafts-menu').boundingBox(), btn.boundingBox()]);
  assert.ok(Math.abs(m.x - b.x) < 2 && m.y + m.height <= b.y, 'the menu opens above Drafts, starting at it');
  await page.locator('.drafts-menu .draft-take').first().click();
  assert.equal(await page.locator('.drafts-menu').count(), 0, 'the menu closes');
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'first draft');
  assert.deepEqual(await chips(), ['“Reading it now.” · why?']);
  assert.equal((await btn.innerText()).trim(), 'Drafts 1');
  await page.getByTitle('Show the quoted reply').first().click();
  assert.deepEqual(await page.evaluate(() => window.__jumps || []), ['Reading it now.'], 'the chip keeps its reply');
  // The old screen's draft taken from the Drafts button: the box's own words and quote go on the list in the same write.
  await btn.click();
  await page.locator('.drafts-menu .draft-take').first().click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'from the old screen');
  assert.deepEqual(await chips(), ['“Some quoted” · note']);
  assert.deepEqual(await stored(), [['first draft', ['Reading it now.|why?']]]);
  await page.getByTitle('Show the quoted reply').first().click();
  await page.getByText('The quoted reply is not on screen.', { exact: false }).waitFor();
  // x deletes: the list is empty, the menu and the button go.
  await btn.click();
  await page.locator('.drafts-menu .draft-del').click();
  await page.waitForFunction(() => !document.querySelector('.drafts-menu') && !document.querySelector('[data-slot="drafts-button"]'));
  assert.deepEqual(await stored(), []);
  // Saved again from here, the old screen's file chip keeps its file; then taken back for the next step.
  await box.press('Control+s');
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === '');
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('p9-drafts'))[0].quotes[0].file), 'a.ts');
  await box.press('Control+s');
  await page.locator('.drafts-menu .draft-take').first().click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-dock"] textarea').value === 'from the old screen');
  assert.deepEqual(await stored(), []);
  // A full store changes nothing and says so.
  await page.evaluate(() => { Storage.prototype.setItem = () => { throw new Error('full'); }; });
  await box.press('Control+s');
  await page.getByText('The window storage is full, so the draft stays in the box.', { exact: true }).waitFor();
  assert.equal(await box.inputValue(), 'from the old screen');
  assert.deepEqual(await chips(), ['“Some quoted” · note']);
  assert.deepEqual(errors, []);
});

// Continue on phone: the old screen's dialog (phone-link.mjs) from the chat's title row: the QR and the link on the daemon's
// remote address, or how to turn remote logins on when it has none.
test('/next Continue on phone: the QR and link for this chat, or how to turn remote logins on', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const history = [ev(1, A, 'user', { text: 'Show me' }), chunk(2, A, 'Done.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ LIST, history }) => {
    window.__origin = 'https://box.tail1.ts.net';
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'missionFiles') return { status: 200, body: { remoteOrigin: window.__origin } };
        return new Promise(() => {});
      },
    };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const dlg = page.locator('[data-slot="phone-link"]');
  // The dialog's code fails to load once: it says so, and Try again loads it afresh.
  let asked = 0;
  await page.route(/phone-link[^/]*\.js/, r => (asked++ ? r.continue() : r.abort()));
  await page.locator('[data-slot="phone-button"]').click();
  await dlg.getByText('Cannot show the phone link right now.', { exact: false }).waitFor();
  await dlg.getByRole('button', { name: 'Try again' }).click();
  await dlg.locator('[data-phone-link]').waitFor();
  assert.equal(asked, 2, 'the code was asked for again');
  await dlg.getByText('Continue on phone', { exact: true }).waitFor();
  assert.equal(await dlg.locator('[data-phone-link]').inputValue(), `https://box.tail1.ts.net/next/#chat=${A}`);
  assert.equal(await dlg.locator('.qr svg').count(), 1, 'the QR is drawn here');
  assert.ok((await dlg.locator('.qr').boundingBox()).width > 100, 'the QR has its size');
  await dlg.getByRole('button', { name: 'Close' }).click();
  await dlg.waitFor({ state: 'detached' });
  // No remote address: how to turn remote logins on, and no link.
  await page.evaluate(() => { window.__origin = ''; });
  await page.locator('[data-slot="phone-button"]').click();
  await dlg.getByText('Remote logins are off on this computer.', { exact: false }).waitFor();
  assert.equal(await dlg.locator('[data-phone-link]').count(), 0);
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual(errors, ['console: Failed to load resource: net::ERR_FAILED'], 'only the load the test failed');
});

// The same dialog in the real desktop app on a daemon with remote logins on: the desktop lets /next read the remote
// address, so the link is this daemon's own, not "Remote logins are off".
test('/next Continue on phone in the desktop app shows the daemon\'s remote address', { timeout: 120000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { remoteDaemon } = await import('./helpers.mjs');
  const { mkdtemp, rm } = await import('node:fs/promises');
  const os = await import('node:os');
  const instance = await remoteDaemon(t, { setup: async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }) });
  const created = await instance.desk('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation;
  assert.equal((await instance.desk(`/chat/${id}/prompt`, 'POST', { text: 'hello phone' })).status, 202);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-next-phone-'));
  const env = { ...process.env, P9_NEXT: '1', P9_OPEN_URL: 'true' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(dir, 'profile')], env, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close().catch(() => {}), new Promise(r => setTimeout(r, 15000))]); proc.kill('SIGKILL'); await rm(dir, { recursive: true, force: true }); });
  const page = await app.firstWindow();
  await page.getByText('echo:hello phone', { exact: true }).waitFor({ timeout: 30000 });
  await page.locator('[data-slot="phone-button"]').click();
  const dlg = page.locator('[data-slot="phone-link"]');
  await dlg.locator('[data-phone-link]').waitFor({ timeout: 10000 }).catch(async e => { throw new Error(`${e.message}\ndialog: ${await dlg.innerText().catch(x => x.message)}`); });
  assert.equal(await dlg.locator('[data-phone-link]').inputValue(), `${instance.origin}/next/#chat=${id}`);
});

test('/next status bar: chats live, the running count, the daemon or remote line in the old words, and Disconnect', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const errors = [];
  const open = async (status, down = false) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, HISTORY, status, down }) => {
      // getStatus answers whatever window.__status holds when asked; every ask is counted.
      window.__status = status; window.__asks = 0; window.__off = 0; window.__down = down;
      window.p9 = {
        getStatus: async () => { window.__asks++; return window.__status; },
        serverOff: async () => { window.__off++; },
        chat: async (action, body) => {
          if (action === 'list' && window.__down) return { status: 503, body: { error: 'daemon-unavailable' } };
          if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
      };
    }, { LIST, HISTORY, status, down });
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    if (!down) await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    return page;
  };
  const line = page => page.locator('[data-slot="daemon-status"]');
  const bar = page => page.locator('[data-slot="status-bar"]');

  // This computer, the daemon not installed: the old bar's words and hover text; asked again every 5 s until it answers.
  let page = await open({ status: 'unavailable', reason: 'task-missing' });
  await line(page).getByText('Daemon not installed: reinstall P9', { exact: true }).waitFor();
  assert.match(await line(page).getAttribute('title'), /^No P9 Foundation task, and P9 could not add it/);
  assert.match(await bar(page).innerText(), /Chat live\s+0 running/);
  assert.equal(await page.getByRole('button', { name: 'Disconnect' }).count(), 0);
  await page.evaluate(() => { window.__status = { status: 'ok' }; });
  await jump(page, 5000);
  await line(page).getByText('Daemon connected', { exact: true }).waitFor({ timeout: 8000 });
  const asked = await page.evaluate(() => window.__asks);
  // A sent message runs: the count follows the live list.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('go'); await box.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="run-count"]')?.textContent === '1 running');
  await jump(page, 5500);
  assert.equal(await page.evaluate(() => window.__asks), asked, 'connected on this computer: not asked again');
  await page.close();

  // A remote with no chats here yet: the connecting reason, then Connected with Disconnect; a failed poll after that keeps the line.
  page = await open({ status: 'unavailable', mode: 'server', host: 'box', error: 'server-connecting' }, true);
  await line(page).getByText('Opening the ssh tunnel and waiting for P9 there to answer.', { exact: true }).waitFor();
  assert.match(await line(page).getAttribute('title'), /^Remote mode: chats, Mission Control and the terminal run on box\./);
  await page.evaluate(() => { window.__down = false; window.__status = { status: 'ok', mode: 'server', host: 'box', background: true }; });
  await line(page).getByText('Connected to box', { exact: true }).waitFor({ timeout: 3000 });
  const off = page.getByRole('button', { name: 'Disconnect' });
  assert.equal(await off.getAttribute('title'), 'Back to this computer, and turns P9 off on box.');
  const before = await page.evaluate(() => window.__asks);
  await page.evaluate(() => { window.__status = { status: 'unavailable', mode: 'server', host: 'box', error: 'server-dropped' }; });
  await jump(page, 5000);
  await page.waitForFunction(n => window.__asks > n, before, { timeout: 8000 });
  assert.equal(await line(page).innerText(), 'Connected to box', 'a slow poll keeps the line');
  await off.click();
  assert.equal(await page.evaluate(() => window.__off), 1);
  assert.equal(await off.isDisabled(), true);
  await page.close();
  assert.deepEqual(errors, []);
});

// A chat whose turn ended with background work still going runs: Stop all shows in its header and the status line counts
// it, for Claude and Codex alike; a chat with nothing left running is not counted.
test('/next desktop: a chat idle after its turn with a background task counts as running and offers Stop session in its side bar menu, Claude and Codex, as does a lead chat whose worker runs; a refused stop of a chat not open says so in the bell; no Stop all in the header', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const D = '44444444-4444-4444-8444-444444444444', E = '55555555-5555-4555-8555-555555555555', F = '66666666-6666-4666-8666-666666666666', G = '77777777-7777-4777-8777-777777777777';
  const list = [{ ...LIST[0], tasks: 1 }, LIST[1],
    { id: D, provider: 'codex', title: 'Codex watcher', folder: '/w', project: 'p1', created: T0, used: T0 + 7000, state: 'idle', tasks: 1 },
    { id: E, provider: 'codex', title: 'Codex quiet', folder: '/w', project: 'p1', created: T0, used: T0 + 6000, state: 'idle' },
    // An idle lead chat, not open, whose worker still runs a turn.
    { id: F, provider: 'codex', title: 'Codex lead', folder: '/w', project: 'p1', created: T0, used: T0 + 5000, state: 'idle' },
    { id: G, provider: 'codex', title: 'Lead worker', folder: '/w', project: 'p1', created: T0, used: T0 + 5000, state: 'turn', parent: F }];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.addInitScript(({ list, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'stop') (window.__stops ||= []).push(body.id);
      if (action === 'stop') return { status: 500, body: { error: 'stop-failed' } };
      return new Promise(() => {});
    } };
  }, { list, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const count = page.locator('[data-slot="run-count"]'), halt = page.locator('[data-slot="chat-halt"]');
  assert.equal(await count.innerText(), '3 running', 'the Claude chat, the Codex chat with a background task and the worker; not the quiet, the lead or the stopped one');
  assert.equal(await page.getByRole('button', { name: 'Stop all', exact: true }).count(), 0, 'no Stop all in the header or the top bar');
  const shot = async name => { await page.waitForTimeout(300); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  const offers = async (title) => {
    await page.locator('[data-slot="sidebar-thread"]', { hasText: title }).hover();
    await page.getByRole('button', { name: 'More for ' + title }).click();
    await page.locator('[data-slot="thread-menu"]').waitFor();
    const n = await halt.count(); if (n) assert.equal(await halt.innerText(), 'Stop session');
    if (title === LIST[0].title) await shot('stop-session-menu-1440');
    await page.keyboard.press('Escape'); await page.locator('[data-slot="thread-menu"]').waitFor({ state: 'detached' });
    return n;
  };
  assert.equal(await offers(LIST[0].title), 1, 'the running Claude chat');
  assert.equal(await offers('Codex watcher'), 1, 'the idle Codex chat with a background task');
  assert.equal(await offers('Codex quiet'), 0, 'nothing runs in the quiet one');
  assert.equal(await offers('Codex lead'), 1, 'the lead chat, not open, whose worker runs');
  // The daemon refuses the stop of a chat that is not open: its message box is not on screen, so the bell says it.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Codex watcher' }).hover();
  await page.getByRole('button', { name: 'More for Codex watcher' }).click();
  await halt.click();
  await page.locator('[data-slot="toast"]', { hasText: 'Codex chat “Codex watcher” was not stopped (stop-failed).' }).first().waitFor();
  // Stop session on the lead chat, not open, asks the daemon to stop the lead itself (its stop ends the workers).
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Codex lead' }).hover();
  await page.getByRole('button', { name: 'More for Codex lead' }).click();
  await halt.click();
  await page.waitForFunction(n => window.__stops?.length === n, 2);
  assert.equal((await page.evaluate(() => window.__stops))[1], F, 'the stop goes to the lead chat');
  assert.equal(await count.innerText(), '3 running');
  assert.deepEqual(errors, []);
});

// Remote mode on /next: the old screen's connecting layer and asks, drawn from the status bar's getStatus poll. Each
// password goes to main once and its field is empty when its window opens again; the chunk loads only in remote mode.
// A /next page whose desktop bridge answers with the status a test sets, for the two remote connect tests.
async function remotePages(t) {
  const { server, browser } = await openDist(t);
  const errors = [];
  const open = async (status, down = false, hold = false) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const scripts = [];
    page.on('request', q => q.url().endsWith('.js') && scripts.push(q.url()));
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, HISTORY, status, down, hold }) => {
      // Every bridge call is kept in order; sshKey answers what window.__key holds.
      window.__status = status; window.__calls = []; window.__key = { ok: true }; window.__up = 0; window.__down = false; window.__hold = false; window.__held = [];
      addEventListener('p9:remote-up', () => window.__up++);
      // server() with no arguments is the Workspace card reading the machine, not a connect: kept out of the calls.
      const call = (name) => async (...args) => { if (name !== 'server' || args.length) window.__calls.push([name, ...args]); return name === 'sshKey' ? window.__key : { ok: true }; };
      window.p9 = {
        // A fresh object each answer, as over IPC; window.__hold keeps every answer out until the test lets them go.
        getStatus: () => window.__hold ? new Promise(r => window.__held.push(() => r({ ...window.__status }))) : window.__status ? Promise.resolve({ ...window.__status }) : Promise.reject(new Error('no answer')),
        server: call('server'), sshAnswer: call('sshAnswer'), remoteAdmin: call('remoteAdmin'), remoteKeep: call('remoteKeep'), sshKey: call('sshKey'),
        chat: async (action, body) => {
          if (action === 'list' && window.__down) return { status: 503, body: { error: 'daemon-unavailable' } };
          if (action === 'list') { window.__read ??= performance.now(); return { status: 200, body: { conversations: LIST, lists: {} } }; }
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
      };
      window.__down = down; window.__hold = hold;
    }, { LIST, HISTORY, status, down, hold });
    await page.clock.install();
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    if (!down) await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    return { page, scripts };
  };
  // The window asks for the status every 5 s while connected, every 1 s until then: the next ask is now.
  const set = async (page, s) => { await page.evaluate(s => { window.__status = s; }, s); await jump(page, 5000); };
  const calls = page => page.evaluate(() => window.__calls);
  const box = { mode: 'server', host: 'box' };
  return { errors, open, set, calls, box };
}

test('/next remote connect over loaded chats: a late status opens no layer, a typed key chooses nothing, a login that stopped shows', { timeout: 90000 }, async (t) => {
  const { errors, open, set, calls, box } = await remotePages(t);
  // The remote's chats are in while a status asked before the tunnel was up still says connecting: no layer over them, and
  // typing goes on. The layer used to open there with its one button focused, so a typed space went back to this computer.
  let { page, scripts } = await open({ status: 'unavailable', ...box, error: 'server-connecting' }, false, true);
  const draft = page.locator('[data-slot="chat-dock"] textarea');
  await draft.click(); await page.keyboard.type('A long');
  await page.evaluate(() => { window.__hold = false; for (const go of window.__held.splice(0)) go(); });
  for (const word of ['draft', 'that', 'must', 'survive']) { await page.waitForTimeout(500); await page.keyboard.type(' ' + word); }
  assert.deepEqual(await calls(page), [], 'typing does not leave the remote');
  assert.equal(await page.locator('[data-slot="connecting"]').count(), 0, 'no layer over loaded chats');
  assert.equal(await draft.inputValue(), 'A long draft that must survive');
  await page.locator('[data-slot="daemon-status"]').getByText('Connected to box', { exact: true }).waitFor({ timeout: 5000 });
  assert.equal(scripts.filter(u => /remote-connect/.test(u)).length, 1, 'the status got through');
  // Main counts itself connected only at the first ok, so the machine is read again then, not when the chats came in.
  assert.equal(await page.evaluate(() => window.__up), 0, 'no p9:remote-up before the first ok');
  // Its question opens over the draft being typed: it takes the keyboard itself, so a typed key answers nothing.
  await set(page, { status: 'ok', ...box, background: true, ask: true });
  const asked = page.locator('[data-slot="keep-ask"]');
  await asked.getByText('How should P9 run on box?', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__up), 1, 'p9:remote-up at the first ok');
  await page.waitForFunction(() => document.activeElement?.closest('[data-slot="keep-ask"]'), null, { timeout: 5000 });
  await page.keyboard.press('Space'); await page.keyboard.press('Enter');
  assert.deepEqual(await calls(page), [], 'a typed key chooses nothing');
  await asked.getByRole('button', { name: 'Temporary' }).click();
  await asked.waitFor({ state: 'detached' });
  // A login main stopped on (it waits for Try again) opens the layer though this remote was shown connected.
  await set(page, { status: 'unavailable', ...box, error: 'ssh-host-key-changed' });
  await page.locator('[data-slot="connecting"]').getByRole('button', { name: 'Try again' }).waitFor({ timeout: 8000 });
  await page.locator('[data-slot="daemon-status"]').getByText('The remote\'s ssh host key has changed, so P9 will not connect or ask for a password.', { exact: true }).waitFor();
  await set(page, { status: 'unavailable', ...box, error: 'ssh-missing' });
  await page.locator('[data-slot="connecting"]').getByText(/^This computer has no ssh program/).waitFor();
  await page.locator('[data-slot="connecting"]').getByRole('button', { name: 'Try again' }).waitFor();
  await page.close();

  // The first status ask fails: the next answer still says which machine this window is on, so its loaded chats count.
  ({ page } = await open(null));
  await set(page, { status: 'unavailable', ...box, error: 'server-connecting' });
  await page.locator('[data-slot="daemon-status"]').getByText('Connected to box', { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await page.locator('[data-slot="connecting"]').count(), 0);
  await page.close();

  // Switching to another remote: the chats still here are the old machine's, so the layer opens for the new one.
  ({ page } = await open({ status: 'ok', ...box }));
  await page.locator('[data-slot="daemon-status"]').getByText('Connected to box', { exact: true }).waitFor();
  await set(page, { status: 'unavailable', mode: 'server', host: 'other', error: 'server-connecting' });
  await page.locator('[data-slot="connecting"]').getByText('Connecting to other', { exact: true }).waitFor({ timeout: 8000 });
  assert.equal(await page.getByText('Connected to other', { exact: true }).count(), 0);
  await page.close();
  assert.deepEqual(errors, []);
});

test('/next remote connect: the connecting layer, the ssh and admin password windows, the window after connecting and the Keep note', { timeout: 90000 }, async (t) => {
  const { errors, open, set, calls, box } = await remotePages(t);

  // This computer: the remote chunk is never fetched.
  let { page, scripts } = await open({ status: 'ok' });
  await page.locator('[data-slot="daemon-status"]').getByText('Daemon connected', { exact: true }).waitFor();
  assert.equal(scripts.filter(u => /remote-connect/.test(u)).length, 0, 'no remote chunk on this computer');
  await page.close();

  // Connecting, with no chats yet: the layer, its title and the old words; Use this computer instead goes back.
  ({ page, scripts } = await open({ status: 'unavailable', ...box, error: 'server-connecting' }, true));
  const layer = page.locator('[data-slot="connecting"]');
  await layer.getByText('Connecting to box', { exact: true }).waitFor();
  await layer.getByText('Opening the ssh tunnel and waiting for P9 there to answer.', { exact: true }).waitFor();
  assert.equal(await layer.locator('svg.bh').count(), 1, 'the black hole');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-connecting ' + (await page.screenshot()).toString('base64')); }
  assert.equal(scripts.filter(u => /remote-connect/.test(u)).length, 1, 'the remote chunk loads in remote mode');
  // The layer takes the keyboard, not its button: a key typed as it opens presses nothing. Tab still reaches the button.
  await page.waitForFunction(() => document.activeElement?.dataset.slot === 'connecting', null, { timeout: 5000 });
  await page.keyboard.press('Space'); await page.keyboard.press('Enter');
  assert.deepEqual(await calls(page), [], 'a typed key does not go back to this computer');
  await page.keyboard.press('Tab');
  assert.equal(await page.evaluate(() => document.activeElement?.textContent), 'Use this computer instead');
  await layer.getByRole('button', { name: 'Use this computer instead' }).click();
  assert.deepEqual(await calls(page), [['server', null]]);

  // The ssh password: Enter sends what was typed, once; the same ask is not opened again.
  await set(page, { status: 'unavailable', ...box, error: 'ssh-login-needed', sshAsk: { id: 1, prompt: 'me@box password:' } });
  const ssh = page.locator('[data-slot="ssh-ask"]');
  await ssh.getByText('Password for box', { exact: true }).waitFor();
  await ssh.getByText('No ssh key works for box, so ssh needs your password to log in.', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-ssh ' + (await page.screenshot()).toString('base64')); }
  const sshField = ssh.getByLabel('me@box password');
  await sshField.fill('hunter2'); await sshField.press('Enter');
  await ssh.waitFor({ state: 'detached' });
  for (let i = 0; i < 2; i++) await jump(page, 1100);
  assert.equal(await ssh.count(), 0, 'one window for one ask');
  // A wrong password asks again with an empty field and says so; Esc sends null (the login stops).
  await set(page, { status: 'unavailable', ...box, error: 'ssh-login-needed', sshAsk: { id: 2, prompt: 'me@box password:', again: true } });
  await ssh.getByRole('alert').getByText('That password did not work. Check it and try again.', { exact: true }).waitFor();
  assert.equal(await ssh.getByLabel('me@box password').inputValue(), '', 'the field is empty');
  await page.keyboard.press('Escape');
  await ssh.waitFor({ state: 'detached' });
  assert.deepEqual((await calls(page)).slice(1), [['sshAnswer', 'hunter2'], ['sshAnswer', null]]);

  // Cancelled: Try again starts over.
  await set(page, { status: 'unavailable', ...box, error: 'ssh-cancelled' });
  await layer.getByText('Connecting stopped before the password was typed. Press Try again when you are ready.', { exact: true }).waitFor();
  await layer.getByRole('button', { name: 'Try again' }).click();
  assert.deepEqual((await calls(page)).at(-1), ['server', 'box']);
  // Main stops waiting for a password (the login timed out): its window goes without an answer, and the layer with Try
  // again is back.
  await set(page, { status: 'unavailable', ...box, error: 'ssh-login-needed', sshAsk: { id: 3, prompt: 'me@box password:' } });
  await ssh.getByText('Password for box', { exact: true }).waitFor();
  const answered = (await calls(page)).length;
  await set(page, { status: 'unavailable', ...box, error: 'ssh-failed' });
  await ssh.waitFor({ state: 'detached' });
  await layer.getByRole('button', { name: 'Try again' }).waitFor();
  assert.equal((await calls(page)).length, answered, 'no answer goes to main');

  // The install's admin step: the window opens once with what is missing and the command; the password goes once.
  await set(page, { status: 'unavailable', ...box, error: 'server-no-p9', install: { phase: 'admin', need: ['git: to fetch P9'], command: 'sudo apt-get install -y git', started: 1 } });
  const admin = page.locator('[data-slot="admin-ask"]');
  await admin.getByText('P9 needs a few tools on box', { exact: true }).waitFor();
  assert.equal(await admin.locator('pre').innerText(), 'sudo apt-get install -y git');
  assert.match(await admin.locator('li').innerText(), /^git\s*to fetch P9$/);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-admin ' + (await page.screenshot()).toString('base64')); }
  await admin.getByLabel('Admin password for your account on box').fill('s3cret');
  await admin.getByRole('button', { name: 'Install' }).click();
  await admin.waitFor({ state: 'detached' });
  await jump(page, 1100);
  assert.equal(await admin.count(), 0, 'the same stop opens it once');
  assert.deepEqual((await calls(page)).filter(c => c[0] === 'remoteAdmin'), [['remoteAdmin', 's3cret']]);
  // Continue opens it again, empty.
  await layer.getByRole('button', { name: 'Continue' }).click();
  assert.equal(await admin.getByLabel('Admin password for your account on box').inputValue(), '');
  await admin.getByRole('button', { name: 'Cancel' }).click();
  await admin.waitFor({ state: 'detached' });
  assert.equal((await calls(page)).filter(c => c[0] === 'remoteAdmin').length, 1, 'Cancel sends nothing');

  // Installing: the step and the time so far; a failed install shows its last lines and Try again.
  await set(page, { status: 'unavailable', ...box, error: 'server-no-p9', install: { phase: 'running', line: 'P9_INSTALL x\nFetching Node', started: await page.evaluate(() => Date.now()) - 60000 } });
  await layer.locator('[data-slot="conn-progress"]').getByText('Fetching Node', { exact: true }).waitFor();
  assert.match(await layer.locator('[data-slot="conn-progress"]').innerText(), /1:0\d/);
  await set(page, { status: 'unavailable', ...box, error: 'server-no-p9', install: { phase: 'failed', error: 'install-failed', tail: 'P9_INSTALL y\nnpm ERR! boom', started: 1 } });
  await layer.locator('[data-slot="conn-log"]').getByText('npm ERR! boom', { exact: true }).waitFor();
  assert.equal(await layer.getByRole('button', { name: 'Try again' }).count(), 1);

  // Connected after a password login, first time on a slim Temporary P9: one window asks both.
  await page.evaluate(() => { window.__key = { error: 'key-not-accepted' }; });
  await set(page, { status: 'ok', ...box, background: true, slim: true, ask: true, keyOffer: { id: 1 } });
  await layer.waitFor({ state: 'detached' });
  const keep = page.locator('[data-slot="keep-ask"]');
  await keep.getByText('How should P9 run on box?', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__up), 1, 'p9:remote-up once, on the first answer');
  assert.equal(await keep.getByText(/AI agents/).count(), 0, 'no agents download question: the remote runs its own installed programs');
  assert.equal(await keep.getByRole('checkbox', { name: 'Log in without a password next time' }).isChecked(), false, 'unticked by default');
  await keep.getByRole('checkbox', { name: 'Log in without a password next time' }).click();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-keep ' + (await page.screenshot()).toString('base64')); }
  await keep.getByRole('button', { name: 'Always on' }).click();
  await keep.waitFor({ state: 'detached' });
  // The key was refused: the Keep note says so (for 30 s).
  const note = page.locator('[data-slot="keep-note"]');
  await note.getByText("box did not accept P9's key, so P9 asks for your password there next time", { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-note ' + (await page.screenshot()).toString('base64')); }
  const after = (await calls(page)).filter(c => ['remoteKeep', 'sshKey'].includes(c[0])).map(c => JSON.stringify(c)).sort();
  assert.deepEqual(after, [['remoteKeep', true, false], ['sshKey', true, false]].map(c => JSON.stringify(c)).sort());
  await jump(page, 5500);
  assert.equal(await keep.count(), 0, 'asked once');
  // After connecting, a remote that stops answering (slow or gone) brings no layer back over the work: the chat store retries.
  await set(page, { status: 'unavailable', ...box, error: 'server-unreachable' });
  for (let i = 0; i < 2; i++) await jump(page, 1100);
  assert.equal(await layer.count(), 0, 'no layer after connecting');
  await page.close();
  // Each question on its own: the key offer alone, then Temporary or Always on alone.
  ({ page } = await open({ status: 'ok', ...box, background: true, keyOffer: { id: 2 } }));
  const keyOnly = page.locator('[data-slot="keep-ask"]');
  await keyOnly.getByText('Connected to box', { exact: true }).waitFor();
  await keyOnly.getByRole('button', { name: 'Done' }).click();
  await keyOnly.waitFor({ state: 'detached' });
  assert.deepEqual((await calls(page)).filter(c => c[0] === 'sshKey'), [['sshKey', false, true]], 'left unticked, Done writes no key');
  await page.close();
  ({ page } = await open({ status: 'ok', ...box, background: true, ask: true }));
  const keepOnly = page.locator('[data-slot="keep-ask"]');
  await keepOnly.getByText('How should P9 run on box?', { exact: true }).waitFor();
  assert.equal(await keepOnly.getByRole('checkbox', { name: 'Log in without a password next time' }).count(), 0);
  await keepOnly.getByRole('button', { name: 'Temporary' }).click();
  await keepOnly.waitFor({ state: 'detached' });
  await page.close();

  // The Keep note: temporary there, Make it always on; refused, the admin window for it.
  ({ page } = await open({ status: 'ok', ...box, background: true, slim: true }));
  const note2 = page.locator('[data-slot="keep-note"]');
  await note2.getByText('P9 on box is temporary (no Mission Control): it stops when you disconnect', { exact: true }).waitFor();
  await page.evaluate(() => { window.__hold = true; });
  await note2.getByRole('button', { name: 'Make it always on' }).click();
  assert.deepEqual((await calls(page)).at(-1), ['remoteKeep', true, false]);
  await page.waitForTimeout(400);
  assert.equal(await note2.getByRole('button').count(), 0, 'no second press while the new status is on its way');
  await page.evaluate(() => { window.__hold = false; window.__held.splice(0).forEach(f => f()); });
  await note2.getByRole('button', { name: 'Make it always on' }).waitFor({ timeout: 3000 }); // main's answer changed nothing: the button comes back
  await set(page, { status: 'ok', ...box, background: true, keeping: { action: 'keep', phase: 'refused', command: 'loginctl enable-linger me' } });
  await note2.getByRole('button', { name: 'Use admin password' }).click({ timeout: 8000 });
  const admin2 = page.locator('[data-slot="admin-ask"]');
  await admin2.getByText('Make P9 always on for box', { exact: true }).waitFor();
  assert.equal(await admin2.locator('pre').innerText(), 'loginctl enable-linger me');
  await admin2.getByLabel('Admin password for your account on box').fill('pw2');
  await admin2.getByLabel('Admin password for your account on box').press('Enter');
  await admin2.waitFor({ state: 'detached' });
  assert.deepEqual((await calls(page)).at(-1), ['remoteAdmin', 'pw2']);
  await page.close();

  // The chat store's retry: a failed list read waits 2 s, unless the remote first answers meanwhile.
  ({ page } = await open({ status: 'unavailable', ...box, error: 'server-connecting' }, true));
  await page.getByText('Opening the ssh tunnel and waiting for P9 there to answer.', { exact: true }).waitFor();
  await page.waitForTimeout(300);
  await page.evaluate(() => { window.__down = false; window.__t = performance.now(); dispatchEvent(new Event('p9:remote-up')); });
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 5000 });
  const waited = await page.evaluate(() => window.__read - window.__t); // to the read itself: drawing the chat takes its own time
  assert.ok(waited < 1200, 'the list read went at once, not after its 2 s pause: ' + Math.round(waited) + ' ms');
  await page.close();
  assert.deepEqual(errors, []);
});

// Send to remote on /next: the button beside Phone, the Send files ask for the chat's folder, the press's notice, main's
// move events drawn as the chat falling into the black hole, "Open it on <host>?" and "Finish the move?" after a reload.
// The chunk loads only on first use.
test('/next send to remote: the button, the files ask, the move drawn with Cancel, Open it on the remote, refusals with Open Settings at a limit\'s Send files box, and Finish the move', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const errors = [];
  const D = '44444444-4444-4444-8444-444444444444';
  const plan = { id: '55555555-5555-4555-8555-555555555555', host: 'box', folder: 'proj', kind: 'conflict', asked: 2, deletes: 1, send: 3, sendBytes: 3 * 1048576, same: 10,
    syncthing: { laptop: [], server: [] }, summary: { laptopNewer: 1, serverNewer: 1 }, list: [{ path: 'a.txt', text: 'newer here' }], deleteList: ['gone.txt'] };
  // after: the chat a reload must open (the mark "Open it" leaves); late: the chat list's first read fails, as on a remote
  // whose list comes after this window loads. sky: the hole's sky is drawn. This browser has no graphics card, so the
  // processors draw it and every press waits behind it (45 s over this test): only the part that looks at the sky has it.
  const open = async (list, { after = null, late = false, sky = false } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark", reducedMotion: sky ? 'no-preference' : 'reduce' });
    const scripts = [];
    page.on('request', q => q.url().endsWith('.js') && scripts.push(q.url()));
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, HISTORY, A, plan, after, late }) => {
      if (after) localStorage.setItem('p9-after-move', JSON.stringify({ id: after }));
      window.__late = late;
      // Every bridge call is kept in order; window.__plan and window.__sent are the next answers; window.__move is main's events.
      window.__calls = []; window.__plan = plan; window.__sent = { status: 200, body: {} }; window.__move = null;
      const keep = (name, answer) => async (...args) => { window.__calls.push([name, ...args]); return answer(...args); };
      window.p9 = {
        getStatus: async () => ({ status: 'ok' }),
        getSettings: async () => window.__settings ??= { zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true },
        setSettings: keep('setSettings', s => (window.__settings = s)),
        server: keep('server', (...a) => a.length ? { ok: true } : { host: null, last: 'box' }),
        xferPlan: keep('xferPlan', () => window.__plan), xferFolders: keep('xferFolders', (kind, at) => window.__folders(kind, at)), sendToServer: keep('sendToServer', () => window.__sent), cancelMove: keep('cancelMove', () => ({ ok: true })),
        onMove: (fn) => { window.__move = fn; },
        chat: async (action, body) => {
          if (action === 'list') return window.__late ? (window.__late = false, { status: 503, body: { error: 'server-connecting' } }) : { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          // A was connected (a session) before its history.
          if (action === 'events' && body.only) return { status: 200, body: { events: [{ cursor: 0, conversation: A, type: 'connected', at: 0, data: { session: 's1' } }, ...HISTORY].filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          if (action === 'moveState') return { status: 200, body: { state: 'moving', to: null } }; // over ssh: no machine it goes to
          return new Promise(() => {});
        },
      };
    }, { LIST: list, HISTORY, A, plan, after, late });
    if (!sky) await page.clock.install();
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    if (!late) await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    return { page, scripts };
  };
  const calls = (page, name) => page.evaluate(n => window.__calls.filter(c => c[0] === n).map(c => c.slice(1)), name);
  const move = (page, m) => page.evaluate(m => window.__move(m), m);
  const chunk = scripts => scripts.filter(u => /\/move\.[^/]*\.js$/.test(u)).length;

  let { page, scripts } = await open(LIST);
  const btn = page.locator('[data-slot="send-remote"]');
  await btn.waitFor();
  assert.match(await btn.getAttribute('title'), /^Move this chat to box and carry on there/);
  assert.equal(chunk(scripts), 0, 'the move chunk waits for its first use');

  // A plan that asks: the files that differ and the delete, one choice for all; Keep the remote's with the delete ticked.
  await btn.click();
  const ask = page.locator('[data-slot="xfer-ask"]');
  await ask.getByText('Files changed on both sides', { exact: true }).waitFor();
  assert.equal(chunk(scripts), 1);
  assert.ok(await ask.getByText('proj on box: 3 files to send (3.0 MiB). The chat moves once they are there.', { exact: true }).isVisible());
  assert.ok(await ask.getByText('gone.txt', { exact: true }).isVisible());
  // While the ask is open the press's notice is under the chat and the button is off.
  await page.getByText(/^Moving this chat to box\. This takes about 30 seconds/).waitFor();
  assert.equal(await btn.isDisabled(), true);
  assert.match(await btn.getAttribute('title'), /^Moving this chat to the remote$/);
  // The ask is a modal, so the box behind it is found by its slot, not its role.
  const composer = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  assert.equal(await composer.isDisabled(), true, 'the message box is off from the press');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT move-files-ask ' + (await page.screenshot()).toString('base64'));
  await ask.getByRole('checkbox', { name: /Delete on the remote too/ }).click();
  await ask.getByRole('button', { name: 'Keep the remote\'s' }).click();
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'sendToServer'));
  assert.deepEqual(await calls(page, 'sendToServer'), [[A, plan.id, 'server', true]]);
  assert.deepEqual(await calls(page, 'xferPlan'), [['/w', undefined, A]], 'the plan belongs to the chat being moved');
  // main answered: the notice goes and the button is back.
  await page.getByText(/^Moving this chat to box\./).waitFor({ state: 'detached' });
  assert.equal(await btn.isDisabled(), false);
  assert.equal(await composer.isDisabled(), false, 'and the message box');

  // main's events: the chat falls into the hole with the bar; Cancel only while it can still stop.
  await move(page, { id: A, phase: 'uploading', host: 'box', percent: 40, bytes: { sent: 1048576, total: 2621440 } });
  const fx = page.locator('[data-slot="move-fx"]');
  await fx.getByText('Sending the files and the chat to box', { exact: true }).waitFor();
  assert.ok(await fx.getByText('40%', { exact: true }).isVisible());
  assert.ok(await fx.getByText('· 1.0 MB of 2.5 MB', { exact: true }).isVisible());
  assert.equal(await fx.getByRole('progressbar').getAttribute('aria-valuenow'), '40');
  await page.locator('[data-slot="chat-main"][data-pulled]').waitFor({ state: 'attached' });
  await fx.getByRole('button', { name: 'Cancel' }).click();
  assert.deepEqual(await calls(page, 'cancelMove'), [[A]]);
  await move(page, { id: A, phase: 'landing', host: 'box', percent: 90 });
  await fx.getByText('box is setting it up…', { exact: true }).waitFor();
  assert.equal(await fx.getByRole('button', { name: 'Cancel' }).count(), 0);
  // Another chat's event during this move is not drawn.
  await move(page, { id: B, phase: 'uploading', host: 'box', percent: 5 });
  assert.ok(await fx.getByText('90%', { exact: true }).isVisible());
  // Another chat shown: the hole is not drawn over it; back on the moving chat, it is again.
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await fx.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-slot="chat-main"][data-pulled]').count(), 0);
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await fx.getByText('90%', { exact: true }).waitFor();
  await page.locator('[data-slot="chat-main"][data-pulled]').waitFor({ state: 'attached' });

  // Landed: Open it on box?, Don't show again kept with Open it; main switches the window.
  await move(page, { id: A, phase: 'done', host: 'box', percent: 100, protectedSkipped: 2 });
  const after = page.locator('[data-slot="move-ask"]');
  await after.getByText('Open it on box?', { exact: true }).waitFor();
  assert.match(await after.locator('[data-slot="dialog-description"]').innerText(), /2 protected files skipped/);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-move-protected-done ' + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
  await after.getByRole('checkbox', { name: 'Don\'t show again' }).click();
  await after.getByRole('button', { name: 'Open it' }).click();
  await page.waitForFunction(() => window.__calls.some(c => c[0] === 'server' && c.length === 2));
  assert.deepEqual((await calls(page, 'server')).filter(c => c.length), [['box']]);
  assert.deepEqual(await page.evaluate(() => [localStorage.getItem('p9-after-move-ask'), localStorage.getItem('p9-after-move')]), ['open', JSON.stringify({ id: A })]);

  // Refusals: the plan's own words under the chat; a limit in its window.
  await page.evaluate(() => { localStorage.clear(); window.__plan = { error: 'pick-folder', message: 'The remote has no folder /w.' }; });
  await move(page, { id: A, phase: 'failed', host: 'box' });
  await fx.waitFor({ state: 'hidden' });
  assert.equal(await page.locator('[data-slot="chat-main"][data-pulled]').count(), 0);
  // A chat whose folder the remote lacks: the server folder picker first. With a switch on, the workspace walk.
  const pick = page.locator('[data-slot="remote-folders"]'), ws = '/srv/w';
  await page.evaluate(() => { window.__folders = async (kind, at) => kind === 'folders' ? { status: 403, body: { error: 'unrestricted-only' } }
    : { status: 200, body: { entries: [{ name: 'notes.txt' }, { name: 'app', dir: true }] } }; });
  await btn.click();
  await pick.getByText('Choose where the chat goes on the remote', { exact: true }).waitFor();
  await pick.getByText('The remote has no folder /w.', { exact: true }).waitFor(); // the plan's words win over the walk's reason, as on the old screen
  assert.deepEqual(await pick.locator('[data-fdir]').allTextContents(), ['app'], 'folders only');
  assert.equal(await pick.locator('[data-slot="folder-at"]').textContent(), 'Lands in: Workspace');
  const planned = (await calls(page, 'xferPlan')).length;
  await pick.getByRole('button', { name: 'Cancel' }).click();
  await pick.waitFor({ state: 'hidden' });
  assert.equal((await calls(page, 'xferPlan')).length, planned, 'Cancel: no second plan, nothing sent');
  assert.equal(await page.getByText(/Not sent to the remote/).count(), 0);
  // Unrestricted: the whole server from the workspace; a double click opens, Select makes the plan again with the folder.
  await page.evaluate(ws => { window.__folders = async (kind, at) => at === '' || at === ws ? { status: 200, body: { workspace: ws, path: ws, parent: '/srv', dirs: [{ path: ws + '/app', name: 'app' }] } }
    : { status: 200, body: { workspace: ws, path: at, parent: ws, dirs: [] } }; }, ws);
  await btn.click();
  await pick.locator('[data-fdir="/srv/w/app"]').dblclick();
  await pick.getByText('No folders here.', { exact: true }).waitFor();
  assert.equal(await pick.locator('[data-slot="folder-at"]').textContent(), 'Lands in: /srv/w/app');
  await page.evaluate(() => { window.__plan = { error: 'pick-folder', chooseAgain: true, message: 'Choose a narrower folder on the remote.' }; });
  await pick.getByRole('button', { name: 'Select' }).click();
  await pick.getByText('Choose a narrower folder on the remote.', { exact: true }).waitFor();
  await pick.locator('[data-fdir="/srv/w/app"]').dblclick();
  await pick.getByText('No folders here.', { exact: true }).waitFor();
  await page.evaluate(() => { window.__plan = { error: 'pick-folder', message: 'The remote has no folder /w.' }; });
  await pick.getByRole('button', { name: 'Select' }).click();
  await page.getByText('Not sent to the remote: The remote has no folder /w.', { exact: true }).waitFor();
  // A send that failed gives the message box back (the note is drawn a moment before the press's finally lets it go).
  await page.waitForFunction(() => !document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]').disabled, null, { timeout: 5000 });
  assert.deepEqual((await calls(page, 'xferPlan')).at(-1), ['/w', '/srv/w/app', A], 'the new plan binds the chat to the destination picked');
  await page.evaluate(p => { window.__plan = { ...p, asked: 0, deletes: 0 }; window.__sent = { status: 413, body: { error: 'limit', message: 'One file is over the 64 GiB limit.' } }; }, plan);
  await btn.click();
  await page.locator('[data-slot="xfer-ask"]').getByText('One file is over the 64 GiB limit.', { exact: true }).waitFor();
  assert.deepEqual((await calls(page, 'sendToServer')).at(-1), [A, plan.id, null, false], 'a plan with nothing to ask sends at once');
  assert.equal(await page.locator('[data-slot="xfer-ask"]').getByRole('button', { name: 'Open Settings' }).count(), 0, 'a refusal naming no setting has only Close');
  await page.locator('[data-slot="xfer-ask"]').getByRole('button', { name: 'Close' }).click();
  // A refusal naming its limit: Open Settings goes to Remote Connect's Send files with that limit's box focused.
  await page.evaluate(() => { window.__sent = { status: 413, body: { error: 'limit', setting: 'fileMiB', message: 'One file is over the 512 MiB limit. Change it in Settings, Largest file to send.' } }; });
  await btn.click();
  await page.locator('[data-slot="xfer-ask"]').getByRole('button', { name: 'Open Settings' }).click();
  const sw = page.locator('[data-slot="settings-window"]'), largest = sw.getByRole('spinbutton', { name: 'Largest file to send' });
  await page.waitForFunction(() => document.activeElement?.id === 'xfer-fileMiB', null, { timeout: 15000 });
  assert.equal(await sw.locator('nav').getByRole('button', { name: 'Remote Connect', exact: true }).getAttribute('aria-pressed'), 'true');
  assert.deepEqual(await sw.locator('[data-slot="settings-send-files"]').getByRole('spinbutton').evaluateAll(els => els.map(e => [e.getAttribute('aria-label'), e.value])),
    [['Largest file to send', '512'], ['Most files in one send', '20000'], ['Most data in one send', '4']]);
  assert.ok(await sw.getByText('MiB, 1 to 65,536', { exact: true }).isVisible());
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT send-files ' + (await page.screenshot()).toString('base64')); }
  // A typed value saves on Enter, the rest of the settings kept; out of range goes to the nearest end; not a number puts it back.
  const saved = async () => (await calls(page, 'setSettings')).map(([s]) => s.xfer);
  await largest.fill('1024'); await largest.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'setSettings').length === 1);
  assert.equal((await calls(page, 'setSettings'))[0][0].nextChat, true);
  await largest.fill('999999'); await largest.press('Enter');
  await page.waitForFunction(() => window.__calls.filter(c => c[0] === 'setSettings').length === 2);
  assert.equal(await largest.inputValue(), '65536');
  const most = sw.getByRole('spinbutton', { name: 'Most data in one send' });
  await most.fill(''); await most.press('Tab');
  assert.equal(await most.inputValue(), '4');
  await most.fill('4'); await most.press('Enter');
  assert.deepEqual(await saved(), [{ fileMiB: 1024, files: 20000, sendGiB: 4 }, { fileMiB: 65536, files: 20000, sendGiB: 4 }], 'an unchanged or emptied value saves nothing');
  await page.close();

  // A reload that left a chat moving: no move event in 6 s, so Finish the move? (Not now keeps it).
  ({ page, scripts } = await open([...LIST, { id: D, provider: 'claude', title: 'Half moved', folder: '/w', project: null, created: T0, used: T0 + 100, state: 'moving' },
    { id: 'e5555555-5555-4555-8555-555555555555', provider: 'claude', title: 'Gone away', folder: '/w', project: null, created: T0, used: T0 + 90, state: 'moved' }]));
  const finish = page.locator('[data-slot="move-ask"]');
  await jump(page, 6000);
  await finish.getByText('Finish the move?', { exact: true }).waitFor({ timeout: 10000 });
  assert.ok(await finish.getByText('"Half moved" was moving to box when the window closed.', { exact: false }).isVisible());
  await finish.getByRole('button', { name: 'Not now' }).click();
  await finish.waitFor({ state: 'hidden' });
  assert.deepEqual(await calls(page, 'sendToServer'), []);
  // A chat moving or moved is frozen here, with the old screen's words: the box takes nothing and says where it went.
  const box = page.getByRole('textbox', { name: 'Message composer' }), label = page.locator('[data-slot="away-label"]');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Half moved' }).click();
  await label.getByText('Moving to the remote…', { exact: true }).waitFor();
  assert.equal(await box.isDisabled(), true);
  assert.equal(await box.getAttribute('placeholder'), 'Moving to the remote…');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Gone away' }).click();
  await label.getByText('Moved to the remote', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-slot="chat-state"]').count(), 0, 'a moved chat says where it went, not Stopped');
  assert.equal(await box.isDisabled(), true);
  assert.equal(await box.getAttribute('placeholder'), 'This chat carries on at the remote: open it there (the title-bar badge switches to it)');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await label.waitFor({ state: 'detached' });
  assert.equal(await box.isDisabled(), false);
  await page.close();

  // After Open it: the window reloads on the remote, whose chat list comes 2 s later; the moved chat still opens then.
  ({ page } = await open(LIST, { after: B, late: true }));
  await page.locator('[data-slot="sidebar-thread-card"][data-active="true"]', { hasText: 'Old chat' }).waitFor({ timeout: 10000 });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-after-move')), null, 'the mark is used once');
  await page.close();

  // The sky: drawn while the moving chat is shown, not while another chat is, and again back on it.
  ({ page } = await open(LIST, { sky: true }));
  await page.evaluate(() => { window.__drawn = 0; const p = WebGLRenderingContext.prototype, draw = p.drawArrays; p.drawArrays = function (...a) { window.__drawn++; return draw.apply(this, a); }; });
  const drawn = () => page.evaluate(() => window.__drawn), more = async () => { const n = await drawn(); await page.waitForFunction(n => window.__drawn > n, n, { timeout: 15000 }); };
  // The move's file loads with the first press; its plan never answers, so only main's events draw.
  await page.evaluate(() => { window.p9.xferPlan = () => new Promise(() => {}); });
  await page.locator('[data-slot="send-remote"]').click();
  await page.waitForFunction(() => document.querySelector('#moveSky'));
  await move(page, { id: A, phase: 'uploading', host: 'box', percent: 40, bytes: { sent: 1048576, total: 2621440 } });
  await more();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(1600); console.log('P9_SHOT move-fx ' + (await page.screenshot()).toString('base64')); }
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await page.locator('[data-slot="move-fx"]').waitFor({ state: 'hidden' });
  const hidden = await drawn();
  await page.waitForTimeout(1000);
  assert.equal(await drawn(), hidden, 'nothing is drawn behind another chat');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await more();
  // The move ends while the sky is drawn: the hole goes, and the drawing with it.
  await move(page, { id: A, phase: 'failed', host: 'box' });
  await page.locator('[data-slot="move-fx"]').waitFor({ state: 'hidden' });
  const ended = await drawn();
  await page.waitForTimeout(1000);
  assert.equal(await drawn(), ended, 'nothing is drawn once the move has ended');
  await page.close();
  assert.deepEqual(errors, []);
});

// /next's git actions go through the live store, one at a time per chat; the answer's status replaces the shown
// one and the folder is read again; no answer reads as daemon-unavailable (git-card.mjs send).
test('live store: a git action runs one at a time, its answer\'s status shows, and the folder is read again', async (t) => {
  const ST = { root: '/w', branch: 'next/x', head: 'abc1234', ahead: 0, behind: 0, files: [{ path: 'a', xy: ' M' }] };
  let release, answer = null;
  const b = bridge({ act: (action) => action === 'gitAct' ? new Promise((r, no) => { release = () => answer ? r(answer) : no(new Error('gone')); }) : ({
    macros: { status: 200, body: { macros: [] } }, macroRuns: { status: 200, body: { runs: [] } },
    chatFolder: { status: 200, body: { folder: '/w', branch: 'next/x', cursor: 8 } },
    gitStatus: { status: 200, body: ST },
  })[action] || null });
  const acts = () => b.calls.filter(([a]) => a === 'gitAct').length;
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.git?.st?.branch === 'next/x');
  assert.deepEqual(s.git, { st: ST, run: null, pr: null });
  const act = { action: 'push', root: '/w', branch: 'next/x', head: 'abc1234' };
  const first = store.gitAct(act, 'Pushing…');
  s = await until(store, s => s.git.run === 'Pushing…');
  assert.equal(await store.gitAct(act, 'Pushing…'), null, 'a second action while one is out sends nothing');
  const reads = b.calls.filter(([a]) => a === 'gitStatus').length;
  await waitFor(() => acts() === 1, 'the action reached the bridge');
  answer = { status: 200, body: { ref: 'next/x', remote: 'origin', tracked: true, git: { ...ST, files: [], ahead: 0, head: 'def5678' } } };
  release();
  assert.equal((await first).body.ref, 'next/x', 'the daemon\'s answer comes back to the card');
  s = await until(store, s => s.git.run === null && s.git.st.head === 'def5678');
  assert.deepEqual(b.calls.filter(([a]) => a === 'gitAct').map(([, x]) => [x.id, x.act]), [[A, act]], 'one action, on the open chat');
  await waitFor(() => b.calls.filter(([a]) => a === 'gitStatus').length > reads, 'the folder is read again after the action');
  answer = null; // the bridge threw: no answer at all
  const lost = store.gitAct(act, 'Pushing…');
  await waitFor(() => acts() === 2, 'the second action reached the bridge'); release();
  assert.deepEqual(await lost, { status: 503, body: { error: 'daemon-unavailable' } });
});

// The branch's PR on a live chat: read with the status, again when the menu opens and after a merge; View PR gives the
// link only when GitHub's new answer names the same PR on the same branch; the sidebar row carries its mark.
test('live store: the branch PR is read with the status and again when asked, View PR checks the answer, the sidebar gets its mark', async (t) => {
  const ST = { root: '/w', branch: 'next/x', head: 'abc1234', remote: 'origin', upBranch: 'next/x', ahead: 0, behind: 0, files: [] };
  const U = 'https://github.com/o/r/pull/7';
  const PR = n => ({ root: '/w', remote: 'origin', branch: 'next/x', local: 'next/x', head: 'abc1234', gh: 'ok',
    pr: { number: n, title: 'T', url: n === 7 ? U : 'https://github.com/o/r/pull/' + n, isDraft: false, checksWord: '2 passed',
      detail: { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', checks: 'SUCCESS', methods: ['squash'], base: 'main', headOid: 'abc1234' } } });
  let prAnswer = { status: 200, body: PR(7) };
  const b = bridge({ act: (action) => ({
    macros: { status: 200, body: { macros: [] } }, macroRuns: { status: 200, body: { runs: [] } },
    chatFolder: { status: 200, body: { folder: '/w', branch: 'next/x', cursor: 8 } },
    gitStatus: { status: 200, body: ST }, gitPr: prAnswer,
    gitAct: { status: 200, body: { merged: true, number: 7, repo: 'o/r' } },
  })[action] || null });
  const reads = () => b.calls.filter(([a]) => a === 'gitPr').length;
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.git?.pr?.pr?.number === 7);
  assert.deepEqual(b.calls.filter(([a]) => a === 'gitPr').map(([, x]) => x.id), [A], 'one PR read, for the open chat');
  s = await until(store, s => s.chats.find(c => c.id === A)?.pr);
  assert.deepEqual(s.chats.find(c => c.id === A).pr, { number: 7, url: U, state: 'OPEN', draft: false, checks: 'SUCCESS', tone: 'green', title: '#7 T' }, 'the sidebar row\'s mark');
  const n = reads(); store.gitPr();
  await waitFor(() => reads() > n, 'the menu opening reads the PR again');
  assert.deepEqual(await store.viewPr(), { url: U });
  // GitHub now names another PR for the branch: nothing opens.
  prAnswer = { status: 200, body: PR(9) };
  assert.deepEqual(await store.viewPr(), { why: 'The pull request changed while GitHub answered: it is now #9. Nothing was opened; look again.' });
  // The checkout moved while GitHub answered: nothing opens, and no PR shows until the status is read again.
  prAnswer = { status: 409, body: { error: 'branch-moved' } };
  assert.deepEqual(await store.viewPr(), { why: 'The branch changed while GitHub answered. Nothing was opened; look again.' });
  prAnswer = { status: 200, body: PR(7) };
  s = await until(store, s => s.git?.pr?.pr?.number === 7);
  const m = reads();
  await store.gitAct({ action: 'merge', root: '/w', branch: 'next/x', number: 7, prHead: 'abc1234', confirm: 'm1' }, 'Merging…');
  await waitFor(() => reads() > m, 'a merge reads the PR again');
  // GitHub gave no answer: the menu says so instead of a PR.
  prAnswer = { status: 503, body: { error: 'daemon-unavailable' } };
  store.gitPr();
  s = await until(store, s => s.git?.pr?.gh === 'error');
  assert.equal(s.git.pr.pr, null);
});

// The Workspace card's git row on a live chat: Commit opens the dialog (ticks, message, the default branch on its
// button), a refused commit says why under the row and reopens with what was typed, Push asks first and sends the
// confirmation, Pull from the menu; each answer's words are git-state.mjs's.
test('/next: the git row commits, pushes after its confirmation and pulls, and says each answer', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 0, stamp: 's1', files: [{ path: 'a.txt', xy: ' M' }, { path: 'b.txt', xy: '??' }] };
    let cur = ST, n = 0;
    window.sent = []; window.reads = 0;
    // A file changed elsewhere (an agent's turn) while the commit form is open.
    window.grow = () => { cur = { ...cur, stamp: 's2', files: [...cur.files, { path: 'c.txt', xy: '??' }] }; };
    // The daemon's answers to each git action, in order.
    const ANSWERS = [
      () => ({ status: 409, body: { error: 'step-failed', step: 'hook', output: 'lint failed' } }),
      () => ({ status: 200, body: { git: (cur = { ...ST, files: [], ahead: 1, head: 'def5678' }) } }),
      () => ({ status: 409, body: { error: 'confirm-push', ref: 'main', remote: 'origin', label: 'git@example.com:o/r.git', isDefault: true, token: 't1' } }),
      () => ({ status: 200, body: { ref: 'main', remote: 'origin', tracked: true, git: (cur = { ...cur, ahead: 0 }) } }),
      () => ({ status: 200, body: { upToDate: true, git: cur } }),
    ];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') { window.reads++; return { status: 200, body: cur }; }
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') { window.sent.push(body.act); return ANSWERS[n++](); }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.clock.install();
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const go = page.locator('[data-slot="git-go"]'), said = page.locator('[data-slot="toast-title"]');
  await go.filter({ hasText: 'Commit' }).waitFor({ timeout: 15000 });
  const sent = () => page.evaluate(() => window.sent);
  await go.click();
  const dlg = page.locator('[data-slot="git-commit"]');
  await dlg.getByText('the default branch').waitFor();
  const ok = dlg.locator('[data-slot="git-commit-ok"]');
  assert.equal(await ok.textContent(), 'Commit to main', 'the button names the default branch');
  await ok.click();
  await dlg.getByRole('alert').filter({ hasText: 'Write a commit message.' }).waitFor();
  await dlg.locator('label', { hasText: 'b.txt' }).getByRole('checkbox').click();
  await dlg.locator('textarea').fill('Fix the thing');
  await ok.click();
  await said.filter({ hasText: 'A commit hook refused it: lint failed' }).waitFor();
  // A notice bottom right, as the old card's toast: its level and kind, held while the pointer is on it, gone 6 s after it leaves.
  const notice = page.locator('[data-slot="toast"]', { hasText: 'A commit hook refused it' });
  assert.deepEqual([await notice.getAttribute('data-type'), await notice.locator('[data-slot="toast-description"]').textContent()], ['warning', 'git']);
  const at = await notice.boundingBox(), vp = page.viewportSize();
  assert.ok(at.x + at.width > vp.width - 40 && at.y + at.height > vp.height - 40, 'bottom right: ' + JSON.stringify(at));
  assert.deepEqual((await sent())[0], { action: 'commit', root: '/w', branch: 'main', head: 'abc1234', stamp: 's1', message: 'Fix the thing', files: ['a.txt'], confirmDefault: true });
  await go.click();
  assert.equal(await dlg.locator('textarea').inputValue(), 'Fix the thing', 'a refused commit reopens with its message');
  // Over an open dialog, as the old toasts rise above one: the pointer reaches it (hover fails on a covered element).
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT notice ' + (await page.screenshot()).toString('base64')); } // after the dialog's own fade-in
  await notice.hover({ timeout: 3000 });
  await jump(page, 6500);
  await page.waitForTimeout(1000); // one that timed out has faded and gone by now
  assert.equal(await notice.count(), 1, 'hovering holds it past its 6 s');
  await page.mouse.move(5, 5);
  await jump(page, 9000);
  await notice.waitFor({ state: 'detached', timeout: 9000 });
  assert.equal(await dlg.locator('label', { hasText: 'b.txt' }).getByRole('checkbox').getAttribute('aria-checked'), 'false', 'and its ticks');
  // The status read again while the form is open (here on the window's focus) changes nothing it commits.
  const reads = await page.evaluate(() => window.reads);
  await page.evaluate(() => { window.grow(); window.dispatchEvent(new Event('focus')); });
  await page.waitForFunction(r => window.reads > r, reads);
  await page.waitForTimeout(200);
  assert.equal(await dlg.locator('label', { hasText: 'c.txt' }).count(), 0, 'a file changed after the form opened is not in it');
  await dlg.locator('input[name="nb"]').fill('feat/x');
  assert.equal(await ok.textContent(), 'Commit on feat/x', 'a new branch names it instead');
  await dlg.locator('input[name="nb"]').fill('');
  await ok.click();
  await said.filter({ hasText: /^Committed$/ }).waitFor();
  assert.deepEqual((await sent())[1], { action: 'commit', root: '/w', branch: 'main', head: 'abc1234', stamp: 's1', message: 'Fix the thing', files: ['a.txt'], confirmDefault: true },
    'the files, head and stamp as the form opened on them, so the daemon refuses a commit whose staging changed since');
  await go.filter({ hasText: 'Push' }).click();
  const ask = page.locator('[data-slot="git-push-ask"]');
  await ask.getByText('is the default branch of').waitFor();
  assert.ok((await ask.textContent()).includes('git@example.com:o/r.git'), 'the push names where it goes');
  await ask.getByRole('button', { name: 'Push to main' }).click();
  await said.filter({ hasText: 'Pushed to main on origin' }).waitFor();
  assert.deepEqual((await sent()).slice(2).map(a => [a.action, a.confirm]), [['push', undefined], ['push', 't1']], 'the push is sent again with the confirmation');
  await go.filter({ hasText: 'Up to date' }).waitFor();
  assert.ok(await go.isDisabled(), 'nothing to push');
  await page.locator('[data-slot="git-menu"]').click();
  await page.locator('[data-git-item="pull"]').click();
  await said.filter({ hasText: 'Already up to date with main\'s upstream.' }).waitFor();
  assert.deepEqual((await sent())[4], { action: 'pull', root: '/w', branch: 'main', head: 'def5678' });
  assert.deepEqual(errors, []);
});

// Words typed while no chat is picked, when a chat opens by itself or the page is loaded again: they are always in the box
// shown, after a draft that chat already had, and nothing is sent. The daemon here is a fake one kept over a reload.
async function noChatPicked(browser, server) {
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } }), page = await context.newPage();
  await page.addInitScript(() => {
    window.sent = []; window.asked = 0; let cursor = 0, poll = null, ready; const out = [];
    const kept = (k, d) => JSON.parse(sessionStorage.getItem(k) ?? d);
    const flush = () => { if (poll && out.length) { poll({ status: 200, body: { events: out.splice(0), cursor } }); poll = null; } };
    window.say = (conversation, title) => { out.push({ cursor: ++cursor, conversation, type: 'created', data: { provider: 'claude', title }, at: Date.now() }); flush(); };
    window.give = () => ready(); // the held chat list is answered
    const held = kept('hold', 'false') ? new Promise((r) => { ready = r; }) : null;
    window.p9 = { chat: async (action, body) => {
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'profiles') return { status: 200, body: { profiles: [] } };
      if (action === 'list') { window.asked++; await held; return { status: 200, body: { conversations: kept('chats', '[]'), lists: {} } }; }
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'create') { window.made = body; await new Promise((r) => { window.answer = r; }); return { status: 201, body: { conversation: 'new-1' } }; }
      if (action === 'prompt') { window.sent.push(body); return { status: 202, body: {} }; }
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor } };
      if (action === 'events') return new Promise((r) => { poll = r; flush(); });
      return new Promise(() => {});
    } };
  });
  const box = page.getByRole('textbox', { name: 'Message composer' });
  const has = async (want, why) => {
    await page.waitForFunction((w) => document.querySelector('textarea[aria-label="Message composer"]')?.value === w, want, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(300); // and it stays
    assert.equal(await box.inputValue(), want, why);
    assert.deepEqual(await page.evaluate(() => window.sent), [], `${why}: nothing is sent`);
  };
  const shot = async (n) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${n} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
  return { page, box, has, shot,
    // The next load's chats, and whether its list waits for give().
    set: (chats, hold = false) => page.evaluate(([c, h]) => { sessionStorage.setItem('chats', JSON.stringify(c)); sessionStorage.setItem('hold', String(h)); }, [chats, hold]),
    load: () => page.goto(`http://127.0.0.1:${server.address().port}/next/`) };
}
const LAST = { id: 'last-1', provider: 'claude', title: 'Last chat', created: 1 };

test('/next: words typed with no chats in the list are back after a reload', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const { page, box, has, shot, set, load } = await noChatPicked(browser, server);
  await load();
  await page.getByText('Chat live').waitFor();
  await box.fill('Typed with no chat.');
  await page.waitForTimeout(900); // kept a moment after the last key
  await page.reload();
  await has('Typed with no chat.', 'no chats after the reload');
  await page.reload();
  await has('Typed with no chat.', 'and after a second one');
  await shot('words-back-after-reload');
  await set([LAST]);
  await page.reload();
  await has('Typed with no chat.', 'a chat opens by itself: they are in its box');
  assert.equal(await page.getByText('Last chat', { exact: true }).count() > 0, true);
  await page.waitForTimeout(600);
  await page.reload();
  await has('Typed with no chat.', 'they are that chat\'s now, once');
});

test('/next: words typed while the first chat list loads are in the box of the chat that opens', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const { page, box, has, shot, set, load } = await noChatPicked(browser, server);
  await load();
  await set([LAST], true);
  const loadHeld = async () => { await page.reload(); await page.waitForFunction(() => window.asked > 0); await box.click(); };
  await loadHeld();
  await box.pressSequentially('While it loads');
  await box.press('Enter'); // starts no chat: these words are for the one about to open
  await page.evaluate(() => window.give());
  await page.getByText('Chat live').waitFor();
  await box.pressSequentially(', and on.'); // the cursor stayed behind them
  await has('While it loads, and on.', 'the chat opened with an empty box');
  assert.equal(await page.evaluate(() => window.made), undefined, 'Enter while the list loads makes no chat');
  await page.waitForTimeout(600);
  // That chat has a draft now: the next words come after it.
  await loadHeld();
  await box.pressSequentially('More words');
  await page.evaluate(() => window.give());
  await page.getByText('Chat live').waitFor();
  await box.pressSequentially('.');
  await has('While it loads, and on.\nMore words.', 'the chat had a draft: both are kept, the draft first');
  await shot('words-after-draft');
  await box.fill('');
  await page.waitForTimeout(600);
  // New chat pressed before the list came: the words are the new chat's, not the one's shown until it opens.
  await loadHeld();
  await box.pressSequentially('For the new one');
  await page.getByRole('button', { name: /^New chat/ }).first().click();
  await page.evaluate(() => window.give());
  await page.waitForFunction(() => window.answer);
  await has('For the new one', 'they stay in view while it is made');
  await box.pressSequentially(', and on');
  await page.evaluate(() => window.answer());
  await has('For the new one, and on', 'New chat takes them');
  await page.getByText('Last chat', { exact: true }).first().click();
  await has('', 'and the other chat\'s box stays empty');
});

test('/next: a chat that came in by itself stays open, with the words typed in its box, when another comes in', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const { page, box, has, shot, load } = await noChatPicked(browser, server);
  await load();
  await page.getByText('Chat live').waitFor();
  await page.evaluate(() => window.say('other-1', 'First one'));
  await page.getByText('First one', { exact: true }).first().waitFor();
  await page.waitForTimeout(200);
  await box.fill('Typed in the first one');
  await page.evaluate(() => window.say('other-2', 'Second one'));
  await page.getByText('Second one', { exact: true }).first().waitFor();
  await has('Typed in the first one', 'the page stays on it');
  await shot('words-second-chat-came');
  await page.getByText('Second one', { exact: true }).first().click();
  await has('', 'the second one has its own box');
  await page.getByText('First one', { exact: true }).first().click();
  await has('Typed in the first one', 'and they are the first one\'s');
});

test('/next: with a linked machine off, words typed with no chat open wait for New chat, and a chat shown by itself stays', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const { page, box, has, load } = await noChatPicked(browser, server);
  await page.addInitScript(() => {
    localStorage.setItem('p9-machines', JSON.stringify([{ id: 'laptop', address: 'https://laptop.tailnet.ts.net', name: 'Work Laptop', kind: 'laptop', icon: 'laptop' }]));
    window.p9.machineChat = async () => ({ status: 503, body: { error: 'unreachable' } });
  });
  await load();
  await page.getByText('Chat live').waitFor();
  await page.evaluate(() => window.say('other-1', 'First one'));
  await page.getByText('First one', { exact: true }).first().waitFor();
  await page.waitForTimeout(200);
  await box.fill('Typed in the first one');
  await page.evaluate(() => window.say('other-2', 'Second one'));
  await page.getByText('Second one', { exact: true }).first().waitFor();
  await has('Typed in the first one', 'the page stays on it');
  await page.evaluate(() => sessionStorage.setItem('chats', '[]'));
  await box.fill('');
  await page.waitForTimeout(600);
  await page.reload();
  await page.getByText('Chat live').waitFor();
  await box.fill('For a new chat');
  await page.waitForTimeout(200);
  await page.evaluate(() => window.say('other-1', 'First one'));
  await page.getByText('First one', { exact: true }).first().click();
  await has('', 'a chat picked keeps its own box');
  await page.getByRole('button', { name: /^New chat/ }).first().click();
  await page.waitForFunction(() => window.answer);
  await page.evaluate(() => window.answer());
  await has('For a new chat', 'New chat takes them');
});

// The box with no chat open is the new chat's once it opens: words typed before or after New chat is pressed stay in it.
test('/next: words typed with no chat open go along to the new chat, however late it opens, and stay when it cannot start', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  await atOnce([['desktop', 1440], ['phone', 390]].flatMap((size) => ['typed', 'refused', 'another chat', 'its own row', 'made elsewhere'].map((x) => [...size, x])), async ([label, width, way]) => {
    const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, ...(phone && { hasTouch: true, isMobile: true }) });
    const page = await context.newPage(), at = `${label}, ${way}`;
    await page.addInitScript(() => {
      window.calls = []; window.seen = []; let cursor = 0, poll = null; const out = [];
      const flush = () => { if (poll && out.length) { poll({ status: 200, body: { events: out.splice(0), cursor } }); poll = null; } };
      window.say = (conversation, type, data) => { out.push({ cursor: ++cursor, conversation, type, data, at: Date.now() }); flush(); };
      const look = () => { const v = document.querySelector('textarea[aria-label="Message composer"]')?.value; if (v !== undefined && v !== window.seen.at(-1)) window.seen.push(v); requestAnimationFrame(look); };
      requestAnimationFrame(look);
      window.p9 = { chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'list') return { status: 200, body: { conversations: window.others ?? [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') return new Promise((r) => { window.answer = r; });
        if (action === 'quickNote') return { status: 404, body: {} };
        if (action === 'prompt') return { status: 202, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor } };
        if (action === 'events') return new Promise((r) => { poll = r; flush(); });
        return new Promise(() => {});
      } };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const box = page.getByRole('textbox', { name: 'Message composer' }), chats = phone ? page.getByRole('dialog', { name: 'Chats' }) : page;
    const list = async () => { if (phone) await page.getByRole('button', { name: 'Open threads sidebar' }).tap(); };
    const press = async (n) => {
      await list();
      await chats.getByRole('button', { name: /^New chat/ }).first().click();
      await page.waitForFunction((n) => window.calls.filter(([a]) => a === 'create').length === n, n);
    };
    const open = async (title, words = '') => { await list(); await chats.getByText(title, { exact: true }).first().click(); await page.waitForFunction((w) => document.querySelector('textarea[aria-label="Message composer"]')?.value === w, words); };
    const made = () => page.evaluate(() => window.answer({ status: 201, body: { conversation: 'new-1' } }));
    if (way === 'made elsewhere') { // another window's chat comes in: the words stay where they are typed until a chat is picked
      await box.fill('x');
      await page.evaluate(() => { window.others = [{ id: 'other-1', provider: 'claude', title: 'Other chat', created: Date.now() }]; });
      await page.evaluate(() => window.say('other-1', 'created', { provider: 'claude', title: 'Other chat' }));
      await page.waitForTimeout(500);
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT words-stay-${label} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
      assert.equal(await box.inputValue(), 'x', `${at}: the words stay when another window's chat comes in`);
      if (!phone) { // the list's refresh button reads everything again
        await page.getByRole('button', { name: 'Reload chats', exact: true }).click();
        await page.waitForFunction(() => window.calls.filter(([a]) => a === 'list').length > 1);
        await page.waitForTimeout(300);
        assert.equal(await box.inputValue(), 'x', `${at}: the words stay when the list is read again`);
      }
      await box.fill('');
      await page.waitForTimeout(200);
    }
    await box.fill('Before.');
    await press(1);
    await box.click();
    await box.press('End');
    await box.pressSequentially(' After.');
    let want = 'Before. After.';
    if (way === 'refused') {
      await page.evaluate(() => window.answer({ status: 409, body: { error: 'refused' } }));
      await page.waitForTimeout(500);
      assert.equal(await box.inputValue(), want, `${at}: the words stay when the chat cannot start`);
      await press(2);
    }
    if (way === 'another chat') {
      await page.evaluate(() => window.say('other-1', 'created', { provider: 'claude', title: 'Other chat' }));
      await page.waitForTimeout(300);
      assert.equal(await box.inputValue(), want, `${at}: the words stay until it is picked`);
      await open('Other chat');
    }
    if (way === 'typed' || way === 'its own row') { // the daemon's usual order: the row is there before the create is answered
      await page.evaluate(async (key) => {
        window.say('new-1', 'created', { ...window.calls.find(([a]) => a === 'create')[1], title: 'Early row' });
        if (key) { for (let i = 0; i < 50; i++) await null; document.execCommand('insertText', false, key); } // pressed after the row came in, before the page drew it
      }, way === 'typed' ? '!' : '');
      if (way === 'typed') want += '!';
      if (way === 'its own row') { await open('Early row', want); await box.click(); await box.press('End'); }
      await box.pressSequentially(' More.');
      want += ' More.';
    }
    await page.waitForFunction((w) => window.seen.at(-1) === w, way === 'another chat' ? '' : want, { timeout: 10000 }) // the last letter is drawn
      .catch(async () => assert.equal(await box.inputValue(), want, `${at}: a letter was lost`));
    const from = await page.evaluate(() => window.seen.length);
    await made();
    await page.waitForTimeout(700);
    assert.equal(await box.inputValue(), want, `${at}: the new chat's box has the words`);
    if (way !== 'another chat') {
      assert.deepEqual(await page.evaluate(() => window.seen.slice(window.seen.indexOf('Before.')).filter((v) => !v.startsWith('Before.'))), [], `${at}: the box was never without the words`);
      assert.deepEqual(await page.evaluate((n) => window.seen.slice(n), from), [], `${at}: the box did not change as the chat opened`);
      await box.pressSequentially(' On.'); // the cursor stayed where it was
      want += ' On.';
    }
    await page.getByRole('button', { name: 'Send', exact: true }).click();
    await page.waitForFunction(() => window.calls.some(([a]) => a === 'prompt'));
    assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'prompt').map(([, b]) => [b.id, b.text])), [['new-1', want]], `${at}: they are sent to the new chat, once`);
    if (way === 'another chat' || way === 'made elsewhere') { await open('Other chat'); assert.equal(await box.inputValue(), '', `${at}: the other chat's box stayed empty`); }
    await context.close();
  });
});

// The page draws the store once a frame, and the box moves to its new chat as the daemon answers. The frame is held here as the
// answer comes, right behind other news: the chat is drawn with its words at once, and a key pressed then joins them.
test('/next: a chat that takes the box is drawn with its words in one step, and a key or a word being composed at that moment is kept', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  await atOnce([['desktop', 1440], ['phone', 390]].flatMap((size) => ['a key', 'a word being composed', 'a first send', 'another agent', 'another agent, composed', 'its event first', 'its event first, composed'].map((x) => [...size, x])), async ([label, width, way]) => {
    const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, ...(phone && { hasTouch: true, isMobile: true }) });
    const page = await context.newPage(), at = `${label}, ${way}`, composed = way.endsWith('composed'), event = way.startsWith('its event'), swap = way.startsWith('another agent');
    await page.addInitScript(() => {
      window.calls = []; let cursor = 0, poll = null; const out = [];
      const flush = () => { if (poll && out.length) { poll({ status: 200, body: { events: out.splice(0), cursor } }); poll = null; } };
      window.say = (conversation, type, data) => { out.push({ cursor: ++cursor, conversation, type, data, at: Date.now() }); flush(); };
      window.hold = () => { const real = window.requestAnimationFrame, held = []; window.requestAnimationFrame = (f) => held.push(f); window.release = () => { window.requestAnimationFrame = real; for (const f of held) f(performance.now()); }; };
      const lists = Object.fromEntries(['claude', 'codex'].map((id) => [id, { state: 'ok', at: 1, model: { current: 'wide', options: [{ value: 'wide', name: 'Wide' }] }, pickers: [] }]));
      window.p9 = { chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }, { id: 'codex', name: 'Codex', modes: [] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'newChatDefaults' || action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'create') return new Promise((r) => { window.op = body.op; window.answer = (id) => { window.answer = null; r({ status: 201, body: { conversation: id } }); }; });
        if (action === 'quickNote') return { status: 404, body: {} };
        if (action === 'prompt') return { status: 202, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor } };
        if (action === 'events') return new Promise((r) => { poll = r; flush(); });
        return new Promise(() => {});
      } };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const box = page.getByRole('textbox', { name: 'Message composer' }), send = page.getByRole('button', { name: 'Send', exact: true }), id = swap ? 'new-2' : 'new-1';
    const newChat = async () => {
      if (phone) await page.getByRole('button', { name: 'Open threads sidebar' }).tap();
      await (phone ? page.getByRole('dialog', { name: 'Chats' }) : page).getByRole('button', { name: /^New chat/ }).first().click();
      await page.waitForFunction(() => window.answer);
    };
    if (swap) { await newChat(); await page.evaluate(() => window.answer('new-1')); await page.locator('[data-thread-chat="new-1"]').waitFor({ state: 'attached' }); }
    await box.fill('Before.');
    if (way === 'a first send') { await send.click(); await page.waitForFunction(() => window.answer); } else if (!swap) await newChat(); else {
      await page.locator('[data-slot="model-menu-trigger"]').click();
      await page.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Codex', exact: true }).click();
      await page.waitForFunction(() => window.answer);
      await page.keyboard.press('Escape');
      await page.locator('[data-slot="model-menu-popover"]').waitFor({ state: 'detached' });
    }
    if (phone) await page.getByRole('dialog', { name: 'Chats' }).waitFor({ state: 'detached' });
    await box.click(); await box.press('End');
    const cdp = await context.newCDPSession(page), compose = (text) => cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length });
    if (composed) await compose(' ni');
    await page.evaluate(async ([id, event]) => {
      window.hold(); window.say('other-1', 'created', { provider: 'claude', title: 'Other chat' });
      await new Promise((r) => setTimeout(r, 50));
      window.say('other-1', 'title', { title: 'Other name' });
      if (event) window.say(id, 'created', { provider: 'claude', op: window.op }); else window.answer(id);
      await new Promise((r) => setTimeout(r, 300));
    }, [id, event]);
    // No frame comes, so it is looked for by the clock; never there: the check below says what is.
    if (way !== 'a first send') await page.waitForFunction((id) => document.querySelector(`[data-thread-chat="${id}"]`), id, { polling: 50, timeout: 5000 }).catch(() => {});
    const now = () => page.evaluate(() => [document.querySelector('textarea[aria-label="Message composer"]').value, document.querySelector('[data-thread-chat]')?.dataset.threadChat ?? null]);
    if (way !== 'a first send') assert.deepEqual(await now(), [composed ? 'Before. ni' : 'Before.', id], `${at}: the chat and its words are drawn together`);
    if (composed) { await compose(' nihao'); await cdp.send('Input.insertText', { text: ' nihao' }); } else await page.keyboard.type('!');
    const want = way === 'a first send' ? '!' : composed ? 'Before. nihao' : 'Before.!';
    if (event) await page.evaluate((id) => window.answer(id), id);
    await page.evaluate(() => window.release());
    await page.locator(`[data-thread-chat="${id}"]`).waitFor({ state: 'attached' }); await page.waitForTimeout(300);
    assert.deepEqual(await now(), [want, id], `${at}: what was typed is kept`);
    if (way !== 'a first send') await send.click();
    await page.waitForFunction(() => window.calls.some(([a]) => a === 'prompt'));
    assert.deepEqual(await page.evaluate(() => window.calls.filter(([a]) => a === 'prompt').map(([, b]) => [b.id, b.text])), [[id, way === 'a first send' ? 'Before.' : want]], `${at}: sent once, to that chat`);
    await context.close();
  });
});

// Send with no chat open starts one and sends the words to it, once. The daemon answers as the test tells it to.
test('/next: Send with no chat open starts a chat and sends the words once; when it cannot start they stay and it says why', { timeout: 180000 }, async (t) => {
  const { server, browser } = await openDist(t);
  await atOnce([['desktop', 1440], ['phone', 390]].flatMap(([label, width]) => ['answer', 'row first', 'typed on', 'changed', 'twice', 'refused', ...(width === 1440 ? ['read again', 'out already', 'machine gone'] : [])].map((way) => [label, width, way])), async ([label, width, way]) => {
    const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, ...(phone && { hasTouch: true, isMobile: true }) });
    const page = await context.newPage(), at = `${label}, ${way}`;
    await page.addInitScript(() => {
      window.calls = []; let cursor = 0, poll = null; const out = [];
      const flush = () => { if (poll && out.length) { poll({ status: 200, body: { events: out.splice(0), cursor } }); poll = null; } };
      window.say = (conversation, type, data) => { out.push({ cursor: ++cursor, conversation, type, data, at: Date.now() }); flush(); };
      window.p9 = { chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'list') return { status: 200, body: { conversations: window.rows ?? [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') return new Promise((r) => { window.answer = r; });
        if (action === 'quickNote') return { status: 404, body: {} };
        if (action === 'prompt') return { status: 202, body: {} };
        if (action === 'events' && body.only?.includes('new-1')) await window.held;
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor } };
        if (action === 'events') return new Promise((r) => { poll = r; flush(); });
        return new Promise(() => {});
      } };
    });
    // A linked machine picked for new chats, which is gone (too old now) at the next check, 30 s on.
    if (way === 'machine gone') {
      await page.clock.install();
      await page.addInitScript(() => {
        localStorage.setItem('p9-machines', JSON.stringify([{ id: 'laptop', address: 'https://laptop.tailnet.ts.net', name: 'Work Laptop', kind: 'laptop', icon: 'laptop' }]));
        localStorage.setItem('p9-machine-pick', 'laptop');
        window.p9.machineChat = async (_, action, body) => {
          if (action === 'machine') return window.gone ? { status: 404, body: {} } : { status: 200, body: { id: 'laptop', name: 'Work Laptop', kind: 'laptop', icon: 'laptop', version: '0.2.0', protocol: 1 } };
          if (action === 'create') { window.calls.push(['create', body]); return new Promise((r) => { window.answerFar = r; }); }
          if (action === 'events' && !body.only) return new Promise(() => {});
          return ['agents', 'list', 'events', 'projects', 'profiles', 'newChatDefaults'].includes(action) ? window.p9.chat(action, body) : new Promise(() => {});
        };
      });
    }
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const box = page.getByRole('textbox', { name: 'Message composer' }), send = page.getByRole('button', { name: 'Send', exact: true });
    const starting = page.getByText('Starting a chat for your message…'), newChat = page.getByRole('button', { name: /^New chat/ }).first();
    await page.getByText('Loading chats…').waitFor({ state: 'detached' });
    if (way === 'machine gone') await page.waitForFunction(() => window.calls.filter(([a]) => a === 'list').length > 1);
    await page.waitForTimeout(300);
    if (way === 'out already') { await newChat.click(); await page.waitForFunction(() => window.answer); }
    const count = (a) => page.evaluate((a) => window.calls.filter(([b]) => b === a).length, a);
    const sent = () => page.evaluate(() => window.calls.filter(([a]) => a === 'prompt').map(([, b]) => [b.id, b.text]));
    const shot = async (n) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${n}-${label} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
    const making = (n) => page.waitForFunction((n) => window.calls.filter(([a]) => a === 'create').length === n, n, { timeout: 5000 })
      .catch(async () => assert.equal(await count('create'), n, `${at}: Send starts a chat`));
    const made = () => page.evaluate(() => window.answer({ status: 201, body: { conversation: 'new-1' } }));
    await box.fill('Hello there');
    if (phone) await send.tap(); else await box.press('Enter');
    await making(1);
    await starting.first().waitFor();
    assert.equal(await box.inputValue(), 'Hello there', `${at}: the words are in the box until the chat is there`);
    assert.deepEqual(await sent(), [], `${at}: nothing is sent before the chat is there`);
    let left = '', want = [['new-1', 'Hello there']];
    if (way === 'twice') { await send.click(); await send.click(); }
    if (way === 'row first') { await page.evaluate(() => window.say('new-1', 'created', { ...window.calls.find(([a]) => a === 'create')[1], title: 'New chat' })); await page.waitForTimeout(300); }
    if (way === 'typed on' || way === 'read again') { await box.click(); await box.press('End'); await box.pressSequentially(' and more'); left = 'and more'; assert.equal(await starting.count(), 1, `${at}: it still says a chat is starting`); }
    // The list read again brings the chat in before its create is answered: its words wait until it is read.
    if (way === 'read again') {
      await page.evaluate(() => { window.rows = [{ id: 'new-1', provider: 'claude', title: 'Row read again', created: 1 }]; window.held = new Promise((r) => { window.letGo = r; }); });
      await page.getByRole('button', { name: 'Reload chats', exact: true }).click();
      await page.getByText('Row read again', { exact: true }).first().waitFor();
      await made();
      await page.waitForTimeout(500);
      assert.deepEqual(await sent(), [], `${at}: nothing is sent to a chat not read yet`);
      assert.equal(await box.inputValue(), 'Hello there and more', `${at}: no word is lost`);
      await page.evaluate(() => window.letGo());
    }
    // That machine goes before it answers: Send is over, says so, and a later New chat sends nothing.
    if (way === 'machine gone') {
      await page.evaluate(() => { window.gone = true; });
      await page.clock.fastForward(31000);
      await page.waitForTimeout(300);
      await page.evaluate(() => window.answerFar({ status: 201, body: { conversation: 'far-1' } }));
      await page.getByText('Could not start the chat: The P9 on Work Laptop is too old. Update it.').first().waitFor({ timeout: 5000 });
      assert.equal(await box.inputValue(), 'Hello there', `${at}: the words stay`);
      await newChat.click();
      await page.waitForFunction(() => window.answer);
      left = 'Hello there'; want = [];
    }
    if (way === 'changed') { await box.fill('Something else'); left = 'Something else'; want = []; }
    if (way === 'refused') {
      await page.evaluate(() => window.answer({ status: 500, body: { detail: 'The disk is full' } }));
      await page.getByText('The disk is full').last().waitFor();
      await shot('send-no-chat-refused');
      assert.equal(await box.inputValue(), 'Hello there', `${at}: the words stay`);
      assert.equal(await starting.count(), 0, `${at}: it no longer says a chat is starting`);
      assert.deepEqual(await sent(), [], `${at}: nothing is sent`);
      await send.click(); // and Send tries again
      await making(2);
    }
    if (way !== 'read again') await made();
    if (want.length) await page.waitForFunction(() => window.calls.some(([a]) => a === 'prompt'), null, { timeout: 5000 }).catch(() => {});
    await page.waitForTimeout(500); // and not a second time
    assert.deepEqual(await sent(), want, `${at}: what is sent`);
    assert.equal(await box.inputValue(), left, `${at}: what is left in the box`);
    assert.equal(await count('create'), way === 'refused' || way === 'machine gone' ? 2 : 1, `${at}: one chat`);
    if (way === 'answer') await shot('send-no-chat-sent');
    await context.close();
  });
});
