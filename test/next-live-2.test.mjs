// The second half of next-live.test.mjs (split: the one file ran past CI's 600 s per-file limit).
// Same fixtures and bridge, from next-live-shared.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from '@playwright/test';
import { createLiveStore, toMessages, ago, quoteContext, nearestAt } from '../apps/web/src/next/live-store.mjs';
import { liveCard, changeName } from '../apps/web/src/next/live-card.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { publicAgents, CATALOG } from '../apps/server/agents.mjs';
import { lastModels, lastPickers, listsAt } from '../apps/web/src/model-lists.mjs';
import { TAIL_MAX, canonKey } from '../packages/protocol/index.mjs';
import { MAX_TEXT, quoted } from '../apps/web/src/helpers.mjs';
import { storeContract } from './next-store-contract.mjs';
import { A, B, C, HISTORY, LIST, LONG, MIME, N0, N1, T0, bridge, chunk, distDir, ev, mine, opened, root, sends, sticksOut, swapBridge, until, waitFor } from './next-live-shared.mjs';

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
  await until(store, s => s.activeChatId === P && s.models.length === 2);
  assert.deepEqual([store.getState().models.map(m => m.id), store.getState().modelConfig.modelId], [['old', 'new'], 'old']);
  store.setModelConfig({ modelId: 'new', agentId: 'claude' });
  await until(store, s => s.activeChatId === N0);
  assert.equal(b.calls.find(([a]) => a === 'create')[1].model, 'new');
});

test('live store: an agent change on an empty project chat keeps the chat\'s own folder as well as its project', async (t) => {
  const E = 'chat-s11';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/a', project: 'p1', created: T0, used: T0, state: 'idle' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.project, made.folder], ['p1', '/a'], 'the new chat starts where the old one was, in its project');
});

test('live store: an empty chat outside a project starts again in a picked folder; a refused pick says so, an agent on the server picks in the page\'s server picker; a project or started chat has no folder button', async (t) => {
  const E = 'chat-f1', P = 'chat-f2', S = 'chat-f3';
  const list = [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0 + 9000, state: 'idle' },
    { id: P, provider: 'codex', title: 'In a project', folder: '/a', project: 'p1', created: T0, used: T0 + 5000, state: 'idle' },
    { id: S, provider: 'codex', title: 'Started', folder: '/w', created: T0, used: T0, state: 'idle' }];
  const b = swapBridge({ list, codexAlso: [{ value: 'n', name: 'N' }], history: [ev(1, S, 'user', { text: 'hi' }), ev(2, S, 'turn-end', { stopReason: 'end_turn' })] });
  const answers = [null, undefined, { remote: true }, '/w', { remote: true }]; let asked = 0;
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000, undefined, undefined, async () => (asked++, answers.shift())).start();
  const onServer = [undefined, '/elsewhere']; let serverAsked = 0;
  const off = store.onPickRemote(async () => (serverAsked++, onServer.shift()));
  t.after(() => { off(); store.stop(); b.push(); });
  const chat = id => store.getState().chats.find(c => c.id === id);
  await until(store, s => s.activeChatId === E && chat(E).loading === false);
  assert.equal(chat(E).folderPick, true);
  await store.pickFolder(E);
  assert.match(chat(E).pickNote, /Choose a folder inside the workspace/, 'refused by the window: its words');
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

test('live store: an agent change on an empty project chat in the workspace itself keeps that folder', async (t) => {
  const E = 'chat-s14';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '', project: 'p1', created: T0, used: T0, state: 'idle' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.project, made.folder], ['p1', ''], 'an empty folder is the workspace, not the project\'s start folder');
});

test('live store: an agent change on an empty chat whose folder is a daemon marker sends the project alone', async (t) => {
  const E = 'chat-s13';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: ':project-files', project: 'p1', created: T0, used: T0, state: 'idle' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2);
  store.setModelConfig({ modelId: 'x', agentId: 'other' });
  await until(store, s => s.activeChatId === N0);
  const made = b.calls.find(([a]) => a === 'create')[1];
  assert.deepEqual([made.project, 'folder' in made], ['p1', false], 'the daemon finds the marked folder again from the project');
});

test('live store: a profile list that failed at start is read again, so an empty profile chat still offers its models', async (t) => {
  const P = 'chat-s12', pr = { id: 'pr3', name: 'Router', model: 'a' };
  let asked = 0;
  const b = swapBridge({ list: [{ id: P, provider: 'claude', title: 'Profile', folder: '/w', created: T0, used: T0, state: 'idle', profile: pr }],
    profiles: () => asked++ ? { status: 200, body: { profiles: [{ id: 'pr3', name: 'Router', models: ['a', 'b'] }] } } : { status: 500, body: { error: 'daemon-unavailable' } } });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.activeChatId === P && s.models.length === 2);
  assert.deepEqual(store.getState().models.map(m => m.id), ['a', 'b']);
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
  await until(store, s => s.activeChatId === P && s.models.length === 2);
  assert.deepEqual(store.getState().models.map(m => m.id), ['a', 'b']);
  assert.ok(asked >= 2, 'the list was read again after the read that got no answer');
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
  // (window as any).p9.chat("x"): the bridge itself.
  const fromPages = [...new Set([...pages.matchAll(/\b(?:p9(?:\(\))?\??\.chat\??\.?|call|act)\(\s*["']([a-z][a-zA-Z]*)["']/g)].map(m => m[1]))];
  assert.ok(['notices', 'delegation', 'saveScript', 'notes', 'sprintFile', 'startSprint', 'pauseSprint', 'resumeSprint', 'standingMerge', 'agentTerminal', 'adminTerminal'].every(a => fromPages.includes(a)), 'the pages\' actions were found: ' + fromPages);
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
  const pick = main.slice(main.indexOf("ipcMain.handle('p9:pick-folder'"), main.indexOf("ipcMain.handle('p9:pick-folder'") + 600);
  assert.match(pick, /senderFrame\.url !== PAGE_URL\s*\|\| args\.length > 1 \|\| \(args\.length && !Object\.hasOwn\(PICKS, args\[0\]\)\)/, 'a pick with a kind is taken from /next');
  assert.doesNotMatch(main, /APP_URL|fromApp\(/, 'no old screen address is left');
});

test('every Mission action /next and its Bento board ask the bridge for is one the desktop lets /next ask', async () => {
  // With /next the window's page the old screen never loads, so an action missing here is refused and reads as "no answer from P9".
  const web = new URL('../apps/web/src/', import.meta.url);
  let src = await readFile(new URL('k9-board.mjs', web), 'utf8');
  for (const dir of ['next/', 'k9/']) for (const f of await readdir(new URL(dir, web), { recursive: true })) if (/\.(tsx?|mjs)$/.test(f)) src += await readFile(new URL(dir + f, web), 'utf8');
  const asked = [...new Set([...src.matchAll(/(?:\bmission\??\.?\(|\bmission\(\)\(|\bask\()\s*["']([a-z][a-zA-Z]*)["']\s*[,)]/g)].map(m => m[1]))];
  const { NEXT_MISSION: allowed } = await import('../apps/desktop/chat-routes.mjs');
  assert.ok(['overview', 'answer', 'sprintCopies', 'sprintPreview', 'sprintClose', 'sprintApply', 'card', 'checklist', 'data', 'board', 'run'].every(a => asked.includes(a)), 'the waiting folder\'s, Folder sprints\' and the board\'s actions were found: ' + asked);
  // Files builds its project actions by joining ("project" + List/Read/Image), so the scan cannot see them.
  asked.push('projectList', 'projectRead', 'projectImage');
  assert.deepEqual(asked.filter(a => !allowed.includes(a)), [], 'the desktop refuses these from /next');
});

test('/next draws live chats when the window has the bridge', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  // The bridge in the page: the same answers, the long-poll never answering.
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
      if (action === 'prompt' && !body.text.startsWith('refuse') && !body.files?.some(f => f.name.startsWith('refuse'))) return { status: 202, body: {} };
      if (action === 'prompt') { await new Promise(r => (window.__holds ||= []).push(r)); return { status: 409, body: { error: 'turn-running' } }; }
      if (action === 'create') return { status: 201, body: { conversation: 'chat-new' } };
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
  // Old chat has no message, so it may change agent: the Claude rail still picked lists Claude's models, and its own rail its own.
  await pop.getByText('Quick', { exact: true }).waitFor();
  await pop.getByRole('button', { name: 'Codex', exact: true }).click();
  await pop.getByText('Fresh', { exact: true }).waitFor();
  assert.equal(await pop.locator('[data-slot="model-menu-note"]').innerText(), 'This chat was on gone, which Codex no longer lists. Pick one of these.');
  // Picking another agent's model replaces the chat; a file chosen in a picker opened while it changes over lands in the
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
  assert.equal(quoted([{ text: 'the pick', before: 'The second has ', after: ' inside it.', comment: 'why?' }], 'go'), '> the pick\n\nContext: "The second has [quoted part] inside it."\n\nwhy?\n\ngo');
  assert.equal(quoted([{ text: 'all of it', comment: '' }], 'go'), '> all of it\n\ngo', 'a quote with no context sends as before');
});

// A reply is drawn as Markdown (helpers.mjs mdReply, as the old screen draws it): bold, a list, a table, a coloured code
// block with Copy, a link that opens through main with its host shown, and raw HTML as text. A pick across the bold word
// reads as drawn ("Here is bold text."), not as the separate pieces the page holds.
test('/next live: a reply is drawn as Markdown; a pick across a bold word quotes the words as they read', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  // Wrap: a wide line scrolls sideways until Wrap lines is on, then wraps.
  const content = cb.locator('[data-slot="code-block-content"]');
  await content.evaluate((pre) => pre.querySelector('[data-slot="code-block-line-content"]').append(' ' + 'x'.repeat(600)));
  assert.ok(await content.evaluate((pre) => pre.scrollWidth > pre.clientWidth), 'a wide line scrolls');
  await cb.getByRole('button', { name: 'Wrap lines' }).click();
  assert.equal(await cb.getByRole('button', { name: 'Wrap lines' }).getAttribute('aria-pressed'), 'true');
  await page.waitForFunction(() => { const pre = document.querySelector('[data-reply] [data-slot="code-block-content"]'); return pre.scrollWidth <= pre.clientWidth; });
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

test('/next quotes a reply or the part selected, with a comment, and sends it as quoted lines', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  assert.equal((await prompts())[3], '> Reading\n\nContext: "[quoted part] it now."\n\nthis one\n\nand');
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const W = '44444444-4444-4444-8444-444444444444';
  const live = [...LIST.map(c => (c.id === A ? { ...c, state: 'running' } : c)), { id: W, provider: 'codex', title: 'Worker one', folder: '/w', project: 'p1', created: T0, used: T0, state: 'turn', waiting: true, parent: A }];
  // The last reply before the page opened holds an artifact.
  // An approval reads exactly as sent: two spaces inside a quoted argument stay two, and each line is its own.
  const SPACED = 'Run a command in this chat\'s folder.\nCommand: ' + JSON.stringify('cp "two  spaces.txt" "/tmp/out  dir/"') + '\nFolder: "/tmp"';
  const history = [...HISTORY.slice(0, -1), ev(7, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n\n```html artifact Old page\n<p>old</p>\n```\n' }, messageId: 'm2' }), HISTORY.at(-1), ev(9, W, 'approval', { request: 'r7', toolCall: { title: SPACED }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] })];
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
      data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact Demo page\n<p>' + src + '</p>\n```\n' }, messageId: 'v' + n } }), [n, src]);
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
  // The side cards closed (as in a window under 1400 px): Pin below opens them, so the pinned artifact shows.
  const cards = page.getByRole('button', { name: 'Toggle side cards' });
  if (await cards.getAttribute('aria-pressed') === 'true') await cards.click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Toggle side cards"]')?.getAttribute('aria-pressed') === 'false', null, { timeout: 3000 });
  await turn(20, 'one');
  await frame.getByText('one', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await view.getByRole('heading').innerText(), 'Demo page', 'one version has no version count');
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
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
  // Full screen fills the window; Pin keeps it beside its chat with no dialog over the chat; Pin again puts it back.
  await view.getByRole('button', { name: 'Full screen' }).click();
  await page.locator('[data-slot="artifact-view"][data-full]').waitFor();
  await page.waitForFunction(() => { const r = document.querySelector('[data-slot="artifact-view"]').getBoundingClientRect(); return r.width >= innerWidth - 2 && r.height >= innerHeight - 2; }, null, { timeout: 3000 })
    .catch(async () => assert.fail(`full screen fills the window: ${JSON.stringify(await view.boundingBox())} in ${JSON.stringify(page.viewportSize())}`));
  await view.getByRole('button', { name: 'Full screen' }).click();
  await page.locator('[data-slot="artifact-view"]:not([data-full])').waitFor();
  await view.getByRole('button', { name: 'Pin' }).click();
  const pinned = page.locator('[data-slot="artifact-pinned"]');
  await pinned.waitFor({ timeout: 5000 });
  await page.frameLocator('[data-slot="artifact-pinned"] iframe').getByText('two', { exact: true }).waitFor({ timeout: 15000 });
  await view.waitFor({ state: 'detached' });
  await page.locator('[data-slot="chat-dock"] textarea').first().click({ timeout: 5000 }); // the chat is not covered
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT pinned ' + (await page.screenshot()).toString('base64'));
  await pinned.getByRole('button', { name: 'Pin' }).click();
  await pinned.waitFor({ state: 'detached' });
  await frame.getByText('two', { exact: true }).waitFor({ timeout: 15000 });
  // A turn ending with the view open on the same title, nothing typed: the new version takes the view.
  await ends(40, 'Here:\n\n```html artifact Demo page\n<p>three</p>\n```\n');
  await view.getByRole('heading', { name: 'Demo page · version 3 of 3' }).waitFor({ timeout: 10000 });
  await frame.getByText('three', { exact: true }).waitFor();
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  // A turn with no user message and no new artifact (one the agent started) opens nothing again.
  await ends(50, 'All done.');
  await page.getByText('All done.', { exact: true }).waitFor();
  assert.equal(await view.count(), 0, 'an artifact already seen does not open again');
  // A turn that ends while another chat is open: its artifact waits as a chip, and the chat's next turn with nothing new
  // does not open it later.
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await page.evaluate(() => window.push({ cursor: 60, conversation: '11111111-1111-4111-8111-111111111111', type: 'update', at: Date.now(),
    data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Away:\n\n```html artifact Away page\n<p>away</p>\n```\n' }, messageId: 'v60' } }));
  await page.evaluate(() => window.push({ cursor: 61, conversation: '11111111-1111-4111-8111-111111111111', type: 'turn-end', at: Date.now(), data: { stopReason: 'end_turn' } }));
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).getByText(/^Working/).waitFor({ state: 'detached', timeout: 10000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await page.getByText('Away page', { exact: true }).waitFor({ timeout: 10000 }); // its chip
  assert.equal(await view.count(), 0, 'coming back to the chat opens nothing');
  await ends(70, 'Later.');
  await page.getByText(/Later\.$/).waitFor();
  assert.equal(await view.count(), 0, 'an artifact from a turn that ended off screen does not open at a later turn end');
  // The fence's mode word picks how a new artifact opens: pinned beside its chat (the side cards open for it), full, or the panel.
  if (await cards.getAttribute('aria-pressed') === 'true') await cards.click();
  await page.waitForFunction(() => document.querySelector('[aria-label="Toggle side cards"]')?.getAttribute('aria-pressed') === 'false', null, { timeout: 3000 });
  await ends(80, 'Pinned:\n\n```html artifact pinned Pinned one\n<p>kept</p>\n```\n');
  await page.frameLocator('[data-slot="artifact-pinned"] iframe').getByText('kept', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await view.count(), 0, 'pinned opens no dialog over the chat');
  assert.equal(await cards.getAttribute('aria-pressed'), 'true', 'the side cards opened for it');
  await pinned.getByRole('button', { name: 'Pin', exact: true }).click();
  await view.waitFor();
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await ends(90, 'Full:\n\n```html artifact full Full one\n<p>wide</p>\n```\n');
  await page.locator('[data-slot="artifact-view"][data-full]').waitFor({ timeout: 10000 });
  await frame.getByText('wide', { exact: true }).waitFor({ timeout: 15000 });
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await ends(100, 'Plain:\n\n```html artifact Plain one\n<p>plain</p>\n```\n');
  await page.locator('[data-slot="artifact-view"]:not([data-full])').waitFor({ timeout: 10000 });
  assert.equal(await pinned.count(), 0, 'no mode word: the panel, not pinned');
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  // Its chip opens it again in its own mode.
  await page.getByRole('button', { name: 'Open the artifact Pinned one' }).first().click();
  await page.frameLocator('[data-slot="artifact-pinned"] iframe').getByText('kept', { exact: true }).waitFor({ timeout: 15000 });
  assert.equal(await view.count(), 0);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT fence-pinned ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
});

test('/next Changes: a name under a Windows folder drops the folder; a Linux backslash stays in the name', () => {
  assert.equal(changeName('C:\\w\\src\\a.ts', 'C:\\w'), 'src/a.ts');
  assert.equal(changeName('/w/src/a\\b.ts', '/w/'), 'src/a\\b.ts');
  assert.equal(changeName('/else/x.ts', '/w'), '/else/x.ts');
});

test('/next live: Open plan on a plan approval and Open beside the plan bar show the plan as Markdown, a finished entry struck', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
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

test('/next live: a chat starts with no sample chips; an artifact opens in its frame from its chip or its row, which add no chip', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const art = ev(9, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact Demo page\n<p>x</p>\n```\n' }, messageId: 'm3' });
  const react = ev(10, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: '\n```jsx artifact Counter\nexport default function Counter() { return <p>drawn by react</p> }\n```\nThat is all.' }, messageId: 'm3' });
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
    await page.keyboard.press('Escape');
    await view.waitFor({ state: 'detached' });
  };
  await page.getByRole('button', { name: 'Open the artifact Demo page' }).click();
  await opens('its chip in the reply');
  const row = page.locator('[data-slot="artifacts-panel"]').getByRole('button', { name: 'Demo page HTML', exact: true });
  await row.click();
  await opens('its panel row');
  // Opened from the row, Back to list closes it onto the Artifacts panel; opened from its chip, there is no Back to list.
  await row.click();
  await view.getByRole('button', { name: 'Back to list' }).click();
  await view.waitFor({ state: 'detached' });
  await row.waitFor();
  await page.getByRole('button', { name: 'Open the artifact Demo page' }).click();
  await view.waitFor();
  assert.equal(await view.getByRole('button', { name: 'Back to list' }).count(), 0, 'from its chip: no Back to list');
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Open the artifact Counter' }).click();
  await opens('a React one, its runtimes read through the frame page', 'Counter', 'drawn by react');
  assert.equal(await chipsIn(), 0, 'opening it put no chip in the box');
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
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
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
  await page.getByText("Dev Focus did not open this chat's folder: it holds the workspace", { exact: false }).waitFor();
  assert.deepEqual((await page.evaluate(() => window.__dev))[2], ['chat', A]);
  await shot('next-workspace-dev-refused');
});

test('/next live: a sent picture opens full size, and Esc, a click on it or a click beside it closes it', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  await thumb.click();
  await big.waitFor();
  await page.mouse.click(10, 450);
  await view.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next live: a sent picture far above the view is read only when scrolled near it', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
      if (action === 'schedules' && window.schedFail) return { status: 503, body: { error: 'daemon-unavailable' } };
      if (action === 'schedules') return { status: 200, body: { schedules: SCHEDS } };
      if (action === 'saveSchedule' || action === 'removeSchedule') return { status: 200, body: {} };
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
    }, terminalOpen: async () => null, terminalClose: () => {} }; // the hand-off dialog's terminal, when it loads before Escape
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
  await name.press('Enter');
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
  await ask.getByRole('button', { name: 'Delete chat' }).click();
  assert.deepEqual(await sent('deleteChat'), { id: B }, 'a full delete, not only an empty chat');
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
  assert.deepEqual(await said(() => window.p9.preview({ url: null })), { ok: true }, 'the Preview panel reaches main from /next (row 176c)');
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
  // Its New file, New folder, rename and delete reach main too (each body here is one main refuses by shape, so nothing is made).
  for (const act of ['fileMake', 'fileRename', 'fileRemove'])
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
    await writeFile(launcher, `process.env.P9_REPLAY_FIXTURE = 'codex-short';\nawait import(${JSON.stringify(new URL('./ledger-replay-agent.mjs', import.meta.url).href)});\n`);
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
  // Pressed twice while connecting (nothing seemed to happen): the newer press is kept, and one chat is made.
  const first = store.addChat({ projectId: 'p1' }), early = store.addChat({ projectId: 'p1' });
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const art = ev(9, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Here:\n\n```html artifact Demo page\n<p>the big title</p>\n```\n\n```html artifact Other\n<p>y</p>\n```\n' }, messageId: 'm3' });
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
  const close = async () => { await view.getByRole('heading').focus(); await page.keyboard.press('Escape'); await view.waitFor({ state: 'detached' }); };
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  // Ctrl+S in the empty box opens the menu; the one picked comes back with its chip, which still finds its reply.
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const open = async (status) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, HISTORY, status }) => {
      // getStatus answers whatever window.__status holds when asked; every ask is counted.
      window.__status = status; window.__asks = 0; window.__off = 0;
      window.p9 = {
        getStatus: async () => { window.__asks++; return window.__status; },
        serverOff: async () => { window.__off++; },
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
      };
    }, { LIST, HISTORY, status });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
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
  await line(page).getByText('Daemon connected', { exact: true }).waitFor({ timeout: 8000 });
  const asked = await page.evaluate(() => window.__asks);
  // A sent message runs: the count follows the live list.
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('go'); await box.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="run-count"]')?.textContent === '1 running');
  await page.waitForTimeout(5500);
  assert.equal(await page.evaluate(() => window.__asks), asked, 'connected on this computer: not asked again');
  await page.close();

  // A remote: the connecting reason, then Connected with Disconnect; a failed poll after that keeps the line.
  page = await open({ status: 'unavailable', mode: 'server', host: 'box', error: 'server-connecting' });
  await line(page).getByText('Opening the ssh tunnel and waiting for P9 there to answer.', { exact: true }).waitFor();
  assert.match(await line(page).getAttribute('title'), /^Remote mode: chats, Mission Control and the terminal run on box\./);
  await page.evaluate(() => { window.__status = { status: 'ok', mode: 'server', host: 'box', background: true }; });
  await line(page).getByText('Connected to box', { exact: true }).waitFor({ timeout: 3000 });
  const off = page.getByRole('button', { name: 'Disconnect' });
  assert.equal(await off.getAttribute('title'), 'Back to this computer, and turns P9 off on box.');
  const before = await page.evaluate(() => window.__asks);
  await page.evaluate(() => { window.__status = { status: 'unavailable', mode: 'server', host: 'box', error: 'server-dropped' }; });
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
test('/next remote connect: the connecting layer, the ssh and admin password windows, the window after connecting and the Keep note', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const open = async (status, down = false) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const scripts = [];
    page.on('request', q => q.url().endsWith('.js') && scripts.push(q.url()));
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ LIST, HISTORY, status, down }) => {
      // Every bridge call is kept in order; sshKey answers what window.__key holds.
      window.__status = status; window.__calls = []; window.__key = { ok: true }; window.__up = 0; window.__down = false; window.__hold = false; window.__held = [];
      addEventListener('p9:remote-up', () => window.__up++);
      // server() with no arguments is the Workspace card reading the machine, not a connect: kept out of the calls.
      const call = (name) => async (...args) => { if (name !== 'server' || args.length) window.__calls.push([name, ...args]); return name === 'sshKey' ? window.__key : { ok: true }; };
      window.p9 = {
        // A fresh object each answer, as over IPC; window.__hold keeps every answer out until the test lets them go.
        getStatus: () => window.__hold ? new Promise(r => window.__held.push(() => r({ ...window.__status }))) : Promise.resolve({ ...window.__status }),
        server: call('server'), sshAnswer: call('sshAnswer'), remoteAdmin: call('remoteAdmin'), remoteKeep: call('remoteKeep'), sshKey: call('sshKey'), remoteAgents: call('remoteAgents'),
        chat: async (action, body) => {
          if (action === 'list' && window.__down) return { status: 503, body: { error: 'daemon-unavailable' } };
          if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
      };
      window.__down = down;
    }, { LIST, HISTORY, status, down });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    if (!down) await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
    return { page, scripts };
  };
  const set = (page, s) => page.evaluate(s => { window.__status = s; }, s);
  const calls = page => page.evaluate(() => window.__calls);
  const box = { mode: 'server', host: 'box' };

  // This computer: the remote chunk is never fetched.
  let { page, scripts } = await open({ status: 'ok' });
  await page.locator('[data-slot="daemon-status"]').getByText('Daemon connected', { exact: true }).waitFor();
  assert.equal(scripts.filter(u => /remote-connect/.test(u)).length, 0, 'no remote chunk on this computer');
  await page.close();

  // Connecting: the layer, its title and the old words; Use this computer instead goes back.
  ({ page, scripts } = await open({ status: 'unavailable', ...box, error: 'server-connecting' }));
  const layer = page.locator('[data-slot="connecting"]');
  await layer.getByText('Connecting to box', { exact: true }).waitFor();
  await layer.getByText('Opening the ssh tunnel and waiting for P9 there to answer.', { exact: true }).waitFor();
  assert.equal(await layer.locator('svg.bh').count(), 1, 'the black hole');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-connecting ' + (await page.screenshot()).toString('base64')); }
  assert.equal(scripts.filter(u => /remote-connect/.test(u)).length, 1, 'the remote chunk loads in remote mode');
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
  await page.waitForTimeout(2500);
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
  await page.waitForTimeout(1500);
  assert.equal(await admin.count(), 0, 'the same stop opens it once');
  assert.deepEqual((await calls(page)).filter(c => c[0] === 'remoteAdmin'), [['remoteAdmin', 's3cret']]);
  // Continue opens it again, empty.
  await layer.getByRole('button', { name: 'Continue' }).click();
  assert.equal(await admin.getByLabel('Admin password for your account on box').inputValue(), '');
  await admin.getByRole('button', { name: 'Cancel' }).click();
  await admin.waitFor({ state: 'detached' });
  assert.equal((await calls(page)).filter(c => c[0] === 'remoteAdmin').length, 1, 'Cancel sends nothing');

  // Installing: the step and the time so far; a failed install shows its last lines and Try again.
  await set(page, { status: 'unavailable', ...box, error: 'server-no-p9', install: { phase: 'running', line: 'P9_INSTALL x\nFetching Node', started: Date.now() - 65000 } });
  await layer.locator('[data-slot="conn-progress"]').getByText('Fetching Node', { exact: true }).waitFor();
  assert.match(await layer.locator('[data-slot="conn-progress"]').innerText(), /1:0\d/);
  await set(page, { status: 'unavailable', ...box, error: 'server-no-p9', install: { phase: 'failed', error: 'install-failed', tail: 'P9_INSTALL y\nnpm ERR! boom', started: 1 } });
  await layer.locator('[data-slot="conn-log"]').getByText('npm ERR! boom', { exact: true }).waitFor();
  assert.equal(await layer.getByRole('button', { name: 'Try again' }).count(), 1);

  // Connected after a password login, first time on a slim Temporary P9: one window asks all three.
  await page.evaluate(() => { window.__key = { error: 'key-not-accepted' }; });
  await set(page, { status: 'ok', ...box, background: true, slim: true, ask: true, keyOffer: { id: 1 }, agentsAsk: ['claude'],
    agentsCan: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }, { id: 'later', name: 'Later' }] });
  await layer.waitFor({ state: 'detached' });
  const keep = page.locator('[data-slot="keep-ask"]');
  await keep.getByText('How should P9 run on box?', { exact: true }).waitFor();
  assert.equal(await page.evaluate(() => window.__up), 1, 'p9:remote-up once, on the first answer');
  assert.equal(await keep.getByRole('checkbox', { name: 'Claude' }).isChecked(), true);
  assert.equal(await keep.getByRole('checkbox', { name: 'Codex' }).isChecked(), false);
  // Every downloadable agent main names gets a box, a third catalog agent included.
  assert.equal(await keep.getByRole('checkbox', { name: 'Later' }).isChecked(), false);
  assert.equal(await keep.getByRole('checkbox', { name: 'Log in without a password next time' }).isChecked(), false, 'unticked by default');
  await keep.getByRole('checkbox', { name: 'Log in without a password next time' }).click();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-keep ' + (await page.screenshot()).toString('base64')); }
  await keep.getByRole('button', { name: 'Always on' }).click();
  await keep.waitFor({ state: 'detached' });
  // The key was refused: the Keep note says so (for 30 s).
  const note = page.locator('[data-slot="keep-note"]');
  await note.getByText("box did not accept P9's key, so P9 asks for your password there next time", { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT remote-note ' + (await page.screenshot()).toString('base64')); }
  const after = (await calls(page)).filter(c => ['remoteAgents', 'remoteKeep', 'sshKey'].includes(c[0])).map(c => JSON.stringify(c)).sort();
  assert.deepEqual(after, [['remoteAgents', ['claude']], ['remoteKeep', true, false], ['sshKey', true, false]].map(c => JSON.stringify(c)).sort());
  await page.waitForTimeout(5500);
  assert.equal(await keep.count(), 0, 'asked once');
  // After connecting, a remote that stops answering (slow or gone) brings no layer back over the work: the chat store retries.
  await set(page, { status: 'unavailable', ...box, error: 'server-unreachable' });
  await page.waitForTimeout(3000);
  assert.equal(await layer.count(), 0, 'no layer after connecting');
  await page.close();
  // Each question on its own (a full P9 asks no agents): the key offer alone, then Temporary or Always on alone.
  ({ page } = await open({ status: 'ok', ...box, background: true, keyOffer: { id: 2 } }));
  const keyOnly = page.locator('[data-slot="keep-ask"]');
  await keyOnly.getByText('Connected to box', { exact: true }).waitFor();
  assert.equal(await keyOnly.getByText('AI agents to download there:').count(), 0);
  await keyOnly.getByRole('button', { name: 'Done' }).click();
  await keyOnly.waitFor({ state: 'detached' });
  assert.deepEqual((await calls(page)).filter(c => c[0] === 'sshKey'), [['sshKey', false, true]], 'left unticked, Done writes no key');
  await page.close();
  ({ page } = await open({ status: 'ok', ...box, background: true, ask: true }));
  const keepOnly = page.locator('[data-slot="keep-ask"]');
  await keepOnly.getByText('How should P9 run on box?', { exact: true }).waitFor();
  assert.equal(await keepOnly.getByRole('checkbox', { name: 'Log in without a password next time' }).count(), 0);
  assert.equal(await keepOnly.getByText('AI agents to download there:').count(), 0);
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
  const waited = await page.evaluate(() => performance.now() - window.__t);
  assert.ok(waited < 1200, 'the list read went at once, not after its 2 s pause: ' + Math.round(waited) + ' ms');
  await page.close();
  assert.deepEqual(errors, []);
});

// Send to remote on /next: the button beside Phone, the Send files ask for the chat's folder, the press's notice, main's
// move events drawn as the chat falling into the black hole, "Open it on <host>?" and "Finish the move?" after a reload.
// The chunk loads only on first use.
test('/next send to remote: the button, the files ask, the move drawn with Cancel, Open it on the remote, refusals with Open Settings at a limit\'s Send files box, and Finish the move', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const D = '44444444-4444-4444-8444-444444444444';
  const plan = { id: '55555555-5555-4555-8555-555555555555', host: 'box', folder: 'proj', kind: 'conflict', asked: 2, deletes: 1, send: 3, sendBytes: 3 * 1048576, same: 10,
    syncthing: { laptop: [], server: [] }, summary: { laptopNewer: 1, serverNewer: 1 }, list: [{ path: 'a.txt', text: 'newer here' }], deleteList: ['gone.txt'] };
  // after: the chat a reload must open (the mark "Open it" leaves); late: the chat list's first read fails, as on a remote
  // whose list comes after this window loads.
  const open = async (list, { after = null, late = false } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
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
          return new Promise(() => {});
        },
      };
    }, { LIST: list, HISTORY, A, plan, after, late });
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
  assert.deepEqual(await calls(page, 'xferPlan'), [['/w']]);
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
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(1600); console.log('P9_SHOT move-fx ' + (await page.screenshot()).toString('base64')); }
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
  await move(page, { id: A, phase: 'done', host: 'box', percent: 100 });
  const after = page.locator('[data-slot="move-ask"]');
  await after.getByText('Open it on box?', { exact: true }).waitFor();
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
  await pick.getByRole('button', { name: 'Select' }).click();
  await page.getByText('Not sent to the remote: The remote has no folder /w.', { exact: true }).waitFor();
  // A send that failed gives the message box back (the note is drawn a moment before the press's finally lets it go).
  await page.waitForFunction(() => !document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]').disabled, null, { timeout: 5000 });
  assert.deepEqual((await calls(page, 'xferPlan')).at(-1).slice(1), ['/srv/w/app'], 'the plan again, to the folder picked');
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
  assert.deepEqual(s.chats.find(c => c.id === A).pr, { number: 7, url: U, state: 'OPEN', draft: false, checks: 'SUCCESS', title: '#7 T' }, 'the sidebar row\'s mark');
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
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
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
  await page.waitForTimeout(6500);
  assert.equal(await notice.count(), 1, 'hovering holds it past its 6 s');
  await page.mouse.move(5, 5);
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

// An idle chat whose PR checks are running: the 30 s re-read of the PR changes nothing on screen while GitHub answers
// the same thing. The row stays, the cards under it do not move, and the thread is not touched and keeps its place.
test('/next: an idle chat stays still while its running PR checks are read again', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const LONG = [{ ...LIST[0], used: T0 + 200000 }];
  const LONG_HISTORY = Array.from({ length: 30 }, (_, i) => [ev(3 * i + 1, A, 'user', { text: 'Question ' + i }),
    ev(3 * i + 2, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Answer ${i}: ` + 'some words to read '.repeat(30) }, messageId: 'm' + i }),
    ev(3 * i + 3, A, 'turn-end', { stopReason: 'end_turn' })]).flat();
  // Desktop, then the phone (the card is not on the phone's chat screen; its thread must stay still all the same).
  for (const [name, viewport] of [['desk', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]]) {
    const page = await browser.newPage({ viewport });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.clock.install();
    await page.addInitScript(({ LIST, HISTORY }) => {
      const ST = { root: '/w', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x', ahead: 0, behind: 0, stamp: 's1', files: [] };
      const pr = { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Add the thing', isDraft: false, checksWord: '3 running', detail: { state: 'OPEN', isDraft: false, mergeable: 'MERGEABLE', checks: 'PENDING', methods: ['squash'], base: 'main', headOid: 'abc1234' } };
      // Each PR read waits for the test to answer it, as GitHub takes its time.
      window.prReads = 0; window.prAnswers = [];
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 90 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 90 } };
        if (action === 'events') return new Promise(r => setTimeout(() => r({ status: 200, body: { events: [], cursor: 90 } }), body.wait));
        if (action === 'gitStatus') return { status: 200, body: ST };
        if (action === 'gitPr') { window.prReads++; return new Promise(r => window.prAnswers.push(() => r({ status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr } }))); }
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'feat/x', cursor: 90 } };
        return new Promise(() => {});
      } };
    }, { LIST: LONG, HISTORY: LONG_HISTORY });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const answer = () => page.evaluate(() => window.prAnswers.splice(0).forEach(f => f()));
    await page.waitForFunction(() => window.prReads === 1);
    await answer();
    const row = page.locator('[data-slot="git-pr"]');
    if (name === 'desk') await row.filter({ hasText: '3 running' }).waitFor();
    await page.getByText('Answer 29:').waitFor();
    await page.locator('[data-slot="thread-scroll"]').evaluate(e => { e.scrollTop = Math.round((e.scrollHeight - e.clientHeight) / 2); });
    const watch = () => page.evaluate(() => {
      const thread = document.querySelector('[data-slot="thread-scroll"]'), card = document.querySelector('[data-slot="git-actions"]');
      window.seen = { thread: 0, row: 0, top: thread.scrollTop };
      new MutationObserver(l => { window.seen.thread += l.length; }).observe(thread, { subtree: true, childList: true, attributes: true, characterData: true });
      if (card) new MutationObserver(l => { window.seen.row += l.filter(m => [...m.removedNodes].some(n => n.dataset?.slot === 'git-pr')).length; }).observe(card, { childList: true });
    });
    await watch();
    // The re-read's timer fires: one read goes out, and while GitHub has not answered the row should still be there.
    await page.clock.runFor(30001);
    await page.waitForFunction(() => window.prReads === 2);
    await page.waitForTimeout(100);
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-jump-' + name + '-during-reread ' + (await page.screenshot({ type: 'png' })).toString('base64'));
    const during = await row.count();
    await answer();
    await page.waitForTimeout(100);
    const seen = await page.evaluate(() => ({ ...window.seen, now: document.querySelector('[data-slot="thread-scroll"]').scrollTop }));
    // The row is on the desktop's card only; the phone's chat screen has no card.
    assert.deepEqual({ ...seen, during }, { thread: 0, row: 0, top: seen.top, now: seen.top, during: name === 'desk' ? 1 : 0 }, name + ': the row stayed while its checks were read again, nothing in the thread changed, and the reader is where they were');
    assert.deepEqual(errors, []);
    await page.close();
  }
});

// The Workspace card's PR row on a live chat: Ready on a draft, Fix puts the failing checks in the chat's box, Merge
// asks first and sends the confirmation, View PR opens the link GitHub gave again, Open PR's dialog starts from the
// commit and refuses no title; the sidebar row carries #N.
test('/next: the PR row readies, fixes into the box, merges after its ask, views and opens a PR', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x',
      ahead: 0, behind: 0, stamp: 's1', files: [] };
    const D = { state: 'OPEN', isDraft: true, mergeable: 'MERGEABLE', checks: 'SUCCESS', methods: ['squash'], base: 'main', headOid: 'abc1234' };
    // The branch's PR as GitHub has it; the test changes it between steps.
    window.setPr = (detail) => { window.pr = detail && { number: 7, url: 'https://github.com/o/r/pull/7', title: 'Add the thing', isDraft: detail.isDraft, checksWord: detail.checks === 'FAILURE' ? '1 failing' : '2 passed', detail: { ...D, ...detail } }; };
    window.setPr({});
    window.sent = []; window.opened = [];
    let n = 0;
    const ANSWERS = [
      () => ({ status: 200, body: { number: 7, repo: 'o/r' } }),
      () => ({ status: 409, body: { error: 'confirm-merge', number: 7, title: 'Add the thing', base: 'main', repo: 'o/r', prHead: 'abc1234', method: 'squash', token: 'm1' } }),
      () => ({ status: 200, body: { merged: true, number: 7, repo: 'o/r' } }),
      () => ({ status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'From the commit', text: 'Its body', token: 'p1' } }),
      () => ({ status: 200, body: { source: 'o/r', branch: 'feat/x', pr: { number: 8, repo: 'o/r', isDraft: true } } }),
      () => ({ status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'S'.repeat(300), text: 'Its body', token: 'p2' } }),
      () => ({ status: 502, body: { error: 'gh-down' } }),
      () => ({ status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'From the commit', text: 'Its body', token: 'p3' } }),
      () => ({ status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/y', base: 'o/r', baseBranch: 'main', subject: 'Other branch', text: 'Its body', token: 'p4' } }),
    ];
    window.p9 = { openLink: async (u) => { window.opened.push(u); return { opened: true }; }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'gitPr') return { status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr: window.pr } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'feat/x', cursor: 8 } };
      if (action === 'gitAct') { window.sent.push(body.act); return ANSWERS[n++](); }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = page.locator('[data-slot="git-pr"]'), prGo = row.locator('[data-slot="git-pr-go"]'), said = page.locator('[data-slot="toast-title"]');
  const sent = () => page.evaluate(() => window.sent);
  const menu = async () => { await page.locator('[data-slot="git-menu"]').click(); await page.locator('[data-git-item="view-pr"]').waitFor(); };
  await prGo.filter({ hasText: 'Ready' }).waitFor({ timeout: 15000 });
  assert.equal(await row.locator('b').textContent(), '#7');
  assert.equal(await row.locator('b').getAttribute('title'), '#7 Add the thing');
  assert.equal(await page.locator('[data-slot="thread-pr"]').textContent(), '#7', 'the sidebar row carries the PR number');
  // Ready: the PR is no longer a draft, and its checks now fail.
  await page.evaluate(() => window.setPr({ isDraft: false, checks: 'FAILURE', failing: [{ name: 'lint', url: 'https://ci.example/1' }] }));
  await prGo.click();
  await said.filter({ hasText: 'Pull request #7 is ready for review.' }).waitFor();
  assert.deepEqual((await sent())[0], { action: 'ready', root: '/w', branch: 'feat/x', number: 7, prHead: 'abc1234' });
  // Fix: the task goes into the chat's box, nothing is sent.
  await prGo.filter({ hasText: 'Fix' }).click();
  const box = page.locator('[data-slot="chat-dock"] textarea[aria-label="Message composer"]');
  await page.waitForFunction(() => /failing checks/.test(document.querySelector('[data-slot="chat-dock"] textarea[aria-label="Message composer"]')?.value));
  assert.equal(await box.inputValue(), 'Pull request #7 (Add the thing) has failing checks:\n- lint https://ci.example/1\nFind why each fails, fix it, and push.');
  assert.equal((await sent()).length, 1, 'Fix sends nothing');
  // The checks pass now: opening the menu reads the PR again; View PR opens the link GitHub gave.
  await page.evaluate(() => window.setPr({ isDraft: false }));
  await menu();
  await page.locator('[data-git-item="view-pr"]', { hasText: 'View PR #7' }).click();
  await page.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(await page.evaluate(() => window.opened), ['https://github.com/o/r/pull/7']);
  // Merge asks first, naming the method, PR, base, repository and commit, then sends the confirmation.
  await prGo.filter({ hasText: 'Squash and merge' }).click();
  const ask = page.locator('[data-slot="git-merge-ask"]');
  await ask.getByText('Squash and merge #7?').waitFor();
  assert.match(await ask.textContent(), /Add the thing goes into main on o\/r, at commit abc1234/);
  await page.evaluate(() => window.setPr(null));
  await ask.getByRole('button', { name: 'Squash and merge' }).click();
  await said.filter({ hasText: 'Merged pull request #7 on o/r.' }).waitFor();
  assert.deepEqual((await sent()).slice(1).map(a => [a.action, a.number, a.prHead, a.confirm]), [['merge', 7, 'abc1234', undefined], ['merge', 7, 'abc1234', 'm1']]);
  await row.waitFor({ state: 'detached' });
  // Open PR: the dialog starts from the commit, refuses no title, and sends what was typed with the confirmation.
  await menu();
  await page.locator('[data-git-item="open-pr"]:not([data-disabled])').click();
  const dlg = page.locator('[data-slot="git-open-pr"]');
  await dlg.getByText('feat/x').first().waitFor();
  assert.equal(await dlg.locator('input[name="title"]').inputValue(), 'From the commit');
  assert.equal(await dlg.locator('textarea[name="body"]').inputValue(), 'Its body');
  await dlg.locator('input[name="title"]').fill('');
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await dlg.getByRole('alert').filter({ hasText: 'Write a title.' }).waitFor();
  await dlg.locator('input[name="title"]').fill('The new PR');
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await said.filter({ hasText: 'Opened pull request #8 on o/r as a draft. View PR opens it.' }).waitFor();
  assert.deepEqual((await sent()).slice(3), [{ action: 'open-pr', root: '/w', branch: 'feat/x', head: 'abc1234' },
    { action: 'open-pr', root: '/w', branch: 'feat/x', head: 'abc1234', confirm: 'p1', title: 'The new PR', body: 'Its body', draft: true }]);
  // A commit subject past GitHub's 256 is said in the dialog (the field's limit holds only typing), not sent.
  const openPr = async () => { await menu(); await page.locator('[data-git-item="open-pr"]:not([data-disabled])').click(); await dlg.waitFor(); };
  await openPr();
  assert.equal((await dlg.locator('input[name="title"]').inputValue()).length, 300);
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await dlg.getByRole('alert').filter({ hasText: 'The title is 300 characters; shorten it to 256.' }).waitFor();
  assert.equal((await sent()).length, 6, 'a long title is not sent');
  // A failed open keeps what was typed, for its own branch only.
  await dlg.locator('input[name="title"]').fill('Kept title');
  await dlg.getByRole('checkbox').click();
  await dlg.locator('[data-slot="git-open-pr-ok"]').click();
  await said.filter({ hasText: 'Git action failed (gh-down).' }).waitFor();
  await openPr();
  assert.equal(await dlg.locator('input[name="title"]').inputValue(), 'Kept title', 'the same branch reopens with what was typed');
  assert.equal(await dlg.getByRole('checkbox').getAttribute('aria-checked'), 'false', 'and with the draft box as it was left');
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await openPr();
  assert.equal(await dlg.locator('input[name="title"]').inputValue(), 'Other branch', 'another branch starts from its own commit');
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

// Write it in /next's commit and Open PR dialogs: the ticked files go to the writer, its text fills an empty message (and
// never one typed while it wrote), the button is off while the message has text, no ticked file says so and sends
// nothing, a refusal says the old toast's words in the dialog, and the PR's title and body fill only if untouched.
test('/next: Write it drafts the commit message and the PR text, and never replaces what was typed', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'feat/x', isDefault: false, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/feat/x', upRemote: 'origin', upBranch: 'feat/x',
      ahead: 1, behind: 0, stamp: 's1', files: [{ path: 'a.txt', xy: ' M' }, { path: 'b.txt', xy: '??' }] };
    window.sent = [];
    // Each Write it waits for the test's answer (window.release), so the test can type while it writes.
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'gitPr') return { status: 200, body: { root: '/w', remote: 'origin', branch: 'feat/x', local: 'feat/x', head: 'abc1234', gh: 'ok', pr: null } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'feat/x', cursor: 8 } };
      if (action === 'gitAct') {
        window.sent.push(body.act);
        if (body.act.action === 'open-pr') return { status: 409, body: { error: 'confirm-pr', source: 'o/r', branch: 'feat/x', base: 'o/r', baseBranch: 'main', subject: 'From the commit', text: 'Its body', token: 'p1' } };
        return new Promise(r => { window.release = r; });
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const sent = () => page.evaluate(() => window.sent);
  // Waits for the Write it the page sent, then answers it; each answer is used once.
  const release = async (answer) => { await page.waitForFunction(() => window.release); await page.evaluate(a => { const r = window.release; window.release = null; r(a); }, answer); };
  const go = page.locator('[data-slot="git-go"]');
  await go.filter({ hasText: 'Commit' }).waitFor({ timeout: 15000 });
  await go.click();
  const dlg = page.locator('[data-slot="git-commit"]'), msg = dlg.locator('textarea'), write = dlg.locator('[data-slot="git-write"]');
  await write.waitFor();
  await dlg.locator('label', { hasText: 'b.txt' }).getByRole('checkbox').click();
  await write.click();
  await write.filter({ hasText: 'Writing…' }).waitFor();
  assert.ok(await write.isDisabled(), 'off while it writes');
  assert.deepEqual((await sent())[0], { action: 'write', kind: 'commit', files: ['a.txt'] }, 'only the ticked files');
  await release({ status: 200, body: { message: 'Drafted message' } });
  await page.waitForFunction(() => document.querySelector('[data-slot="git-commit"] textarea')?.value === 'Drafted message');
  await write.filter({ hasText: 'Write it' }).waitFor();
  assert.ok(await write.isDisabled(), 'off while the message has text');
  // Typed while it wrote: the answer fills nothing.
  await msg.fill('');
  await write.click();
  await msg.fill('Mine');
  await release({ status: 200, body: { message: 'Second draft' } });
  await write.filter({ hasText: 'Write it' }).waitFor();
  assert.equal(await msg.inputValue(), 'Mine', 'what was typed meanwhile wins');
  // A refusal says why in the dialog.
  await msg.fill('');
  await write.click();
  // The daemon refuses with 409 (a 503 is no answer, which the call asks once more).
  await release({ status: 409, body: { error: 'agent-lock-on' } });
  await dlg.getByRole('alert').filter({ hasText: 'The agent lock is on, so no agent starts. Write it yourself, or turn the lock off.' }).waitFor();
  assert.equal(await msg.inputValue(), '');
  // No ticked file: said, nothing sent.
  await dlg.locator('label', { hasText: 'a.txt' }).getByRole('checkbox').click();
  await write.click();
  await dlg.getByRole('alert').filter({ hasText: 'Pick at least one file.' }).waitFor();
  assert.equal((await sent()).length, 3, 'nothing sent with no file ticked');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  // Open PR: Write it sends the base and fills the untouched title and body.
  await page.locator('[data-slot="git-menu"]').click();
  await page.locator('[data-git-item="open-pr"]:not([data-disabled])').click();
  const pr = page.locator('[data-slot="git-open-pr"]'), pw = pr.locator('[data-slot="git-write"]');
  await pw.waitFor();
  await pw.click();
  assert.deepEqual((await sent()).at(-1), { action: 'write', kind: 'pr', base: 'o/r', baseBranch: 'main' });
  await release({ status: 200, body: { title: 'Drafted title', body: 'Drafted body' } });
  await page.waitForFunction(() => document.querySelector('[data-slot="git-open-pr"] input[name="title"]')?.value === 'Drafted title');
  assert.equal(await pr.locator('textarea[name="body"]').inputValue(), 'Drafted body');
  // The title changed while it wrote: neither field is filled.
  await pw.click();
  await pr.locator('input[name="title"]').fill('My title');
  await release({ status: 200, body: { title: 'Other', body: 'Other body' } });
  await pw.filter({ hasText: 'Write it' }).waitFor();
  assert.equal(await pr.locator('input[name="title"]').inputValue(), 'My title');
  assert.equal(await pr.locator('textarea[name="body"]').inputValue(), 'Drafted body', 'what was typed meanwhile wins');
  assert.deepEqual(errors, []);
});

test('live store: the macro form saves, edits and deletes in the open chat\'s project, the card takes each answer at once, a refusal and no answer are said', async (t) => {
  const M1 = '44444444-4444-4444-8444-444444444444', M2 = '55555555-5555-4555-8555-555555555555';
  let list = [{ id: M1, rev: 'r1', name: 'Run tests', kind: 'command', command: 'pnpm t' }], next = [];
  const b = bridge({ act: (a, body) => a === 'macros' ? body.id === 'p1' && { status: 200, body: { macros: list } }
    : a === 'macroRuns' ? { status: 200, body: { runs: [] } }
    : a === 'saveMacro' || a === 'deleteMacro' ? (async x => {
      // The daemon keeps what it saved, so the card's next read of the list has it.
      const r = await (typeof x === 'function' ? x() : x), m = r.body?.macro;
      if (r.status === 200) list = a === 'deleteMacro' ? list.filter(y => y.id !== body.macro) : [...list.filter(y => y.id !== m.id), m].sort((p, q) => (p.id > q.id) - (p.id < q.id));
      return r;
    })(next.shift()) : null });
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.macros.length === 1);
  assert.deepEqual(store.macroProject(), { id: 'p1', name: 'P9 · Event Horizon', macros: list }, 'the open chat\'s project and its macros');
  const noOp = ({ op, ...x }) => x, sent = a => b.calls.filter(([x]) => x === a).map(([, y]) => noOp(y));
  // A new one: no rev; the card shows it before the list is read again.
  const made = { id: M2, rev: 'r9', name: 'Lint', kind: 'command', command: 'pnpm lint' };
  next.push({ status: 200, body: { macro: made, released: [] } });
  let r = await store.saveMacro('p1', M2, undefined, { name: 'Lint', kind: 'command', command: 'pnpm lint' });
  assert.equal(r.status, 200);
  assert.deepEqual(sent('saveMacro'), [{ id: 'p1', macro: M2, fields: { name: 'Lint', kind: 'command', command: 'pnpm lint' } }], 'a new macro is sent with no rev');
  assert.deepEqual(store.getState().macros.map(m => m.title), ['Run tests', 'Lint'], 'the saved macro is on the card at once');
  // An edit: the rev as it opened, and the card row takes the new rev (so Save and run runs what was saved).
  next.push({ status: 200, body: { macro: { ...list[0], rev: 'r2', name: 'Run all tests' } } });
  await store.saveMacro('p1', M1, 'r1', { name: 'Run all tests', kind: 'command', command: 'pnpm t' });
  assert.deepEqual(sent('saveMacro')[1], { id: 'p1', macro: M1, rev: 'r1', fields: { name: 'Run all tests', kind: 'command', command: 'pnpm t' } });
  assert.deepEqual(store.macroProject().macros.map(m => [m.name, m.rev]), [['Run all tests', 'r2'], ['Lint', 'r9']]);
  // A refusal comes back as the daemon said it, and changes nothing.
  next.push({ status: 409, body: { error: 'key-taken' } });
  r = await store.saveMacro('p1', M2, 'r9', { name: 'Lint', kind: 'command', command: 'pnpm lint', key: 'Alt+R' });
  assert.deepEqual(r, { status: 409, body: { error: 'key-taken' } });
  assert.equal(store.macroProject().macros.length, 2);
  // Delete: its rev; the row goes at once.
  next.push({ status: 200, body: {} });
  await store.deleteMacro('p1', M2, 'r9');
  assert.deepEqual(sent('deleteMacro'), [{ id: 'p1', macro: M2, rev: 'r9' }]);
  assert.deepEqual(store.getState().macros.map(m => m.title), ['Run all tests'], 'the deleted macro left the card');
  // No answer from the daemon: daemon-unavailable, nothing changed.
  next.push(() => Promise.reject(new Error('gone')));
  r = await store.saveMacro('p1', M1, 'r2', { name: 'X', kind: 'command', command: 'x' });
  assert.deepEqual(r, { status: 503, body: { error: 'daemon-unavailable' } }, 'no answer reads as the daemon not answering');
  assert.deepEqual(store.macroProject().macros.map(m => m.name), ['Run all tests']);
  // The list is read again after a save (a save can take a role from another macro).
  await waitFor(() => b.calls.filter(([a]) => a === 'macros').length >= 2, 'the list read again after a save');
});

test('/next: the macro form adds, refuses a taken key, edits, and deletes after its ask, sending the fields typed', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let list = [{ id: '44444444-4444-4444-8444-444444444444', rev: 'r1', name: 'Run tests', kind: 'command', command: 'pnpm t', key: 'Alt+R', settle: true }];
    window.sent = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'saveMacro') {
        const { op, ...b } = body; window.sent.push(['saveMacro', b]);
        const m = { ...b.fields, id: b.macro, rev: 'r' + (window.sent.length + 1) };
        const released = b.fields.settle ? list.filter(x => x.settle && x.id !== b.macro).map(x => ({ name: x.name, roles: ['settle'] })) : [];
        list = [...list.filter(x => x.id !== b.macro).map(x => b.fields.settle ? { ...x, settle: undefined } : x), m];
        return { status: 200, body: { macro: m, released } };
      }
      if (action === 'deleteMacro') { const { op, ...b } = body; window.sent.push(['deleteMacro', b]); list = list.filter(x => x.id !== b.macro); return { status: 200, body: {} }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const sent = () => page.evaluate(() => window.sent);
  await page.locator('[data-macro-id]').first().waitFor({ timeout: 15000 });
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dlg = page.locator('[data-slot="macro-form"]'), err = dlg.locator('[data-slot="macro-form-err"]');
  await dlg.getByText('Add macro').waitFor();
  await dlg.getByText('A command or prompt for every chat in').waitFor();
  // Save with nothing typed: the first rule, nothing sent.
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await err.textContent(), 'Give it a name.');
  await dlg.locator('[name="name"]').fill('Lint');
  // A long command in a short window: the form stays inside the window and Save can be reached.
  await page.setViewportSize({ width: 1440, height: 480 });
  await dlg.locator('[name="body"]').fill(Array.from({ length: 80 }, (_, i) => 'echo ' + i).join('\n'));
  const fits = await dlg.boundingBox();
  assert.ok(fits.y >= 0 && fits.y + fits.height <= 480, `the form fits the window (${fits.y}+${fits.height})`);
  const save = dlg.getByRole('button', { name: 'Save', exact: true });
  await save.scrollIntoViewIfNeeded();
  const at = await save.boundingBox();
  assert.ok(at.y >= 0 && at.y + at.height <= 480, 'Save is on screen');
  await page.setViewportSize({ width: 1440, height: 900 });
  await dlg.locator('[name="body"]').fill('pnpm lint');
  // A key P9 keeps, then one another macro has: each refused under the form, nothing sent.
  const key = dlg.locator('[name="key"]');
  await key.focus(); await page.keyboard.press('Control+KeyS');
  assert.equal(await key.inputValue(), 'Ctrl+S', 'the key box takes the press');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await err.textContent(), 'Ctrl S is P9\'s key for “Save (the editor, and a chat box\'s drafts)”. Pick another key.');
  await key.focus(); await page.keyboard.press('Alt+KeyR');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  assert.equal(await err.textContent(), '“Run tests” already uses Alt+R. Pick another key.');
  await key.focus(); await page.keyboard.press('Backspace');
  assert.equal(await key.inputValue(), '', 'Backspace clears it');
  // Run when the chat settles: the note names the macro it takes the role from.
  await dlg.locator('label', { hasText: 'Run when the chat settles' }).locator('[role="checkbox"], input[type="checkbox"]').first().click();
  assert.equal(await dlg.locator('[data-slot="macro-roles"]').textContent(), 'Saving this: “Run tests” stops running when the chat settles.');
  assert.deepEqual(await sent(), [], 'no refused form was sent');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  const [[a1, s1]] = await sent();
  assert.equal(a1, 'saveMacro');
  assert.match(s1.macro, /^[0-9a-f-]{36}$/, 'a new id');
  assert.deepEqual(s1, { id: 'p1', macro: s1.macro, fields: { name: 'Lint', kind: 'command', command: 'pnpm lint', settle: true } }, 'exactly the fields typed, no rev for a new one');
  const took = page.locator('[data-slot="toast"]', { hasText: '“Run tests” stops running when the chat settles.' });
  await took.waitFor();
  assert.equal(await took.locator('[data-slot="toast-description"]').textContent(), 'macro', 'the role it took is said in a notice');
  await page.locator(`[data-macro-id="${s1.macro}"]`).waitFor();
  // Edit it: the form opens on what was saved, and sends the rev it opened on.
  await page.locator(`[data-macro-id="${s1.macro}"]`).hover();
  await page.getByRole('button', { name: 'Edit Lint', exact: true }).click();
  await dlg.getByText('Edit macro').waitFor();
  assert.equal(await dlg.locator('[name="name"]').inputValue(), 'Lint');
  assert.equal(await dlg.locator('[name="body"]').inputValue(), 'pnpm lint');
  await dlg.locator('[name="name"]').fill('Lint all');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual((await sent())[1], ['saveMacro', { id: 'p1', macro: s1.macro, rev: 'r2', fields: { name: 'Lint all', kind: 'command', command: 'pnpm lint', settle: true } }]);
  await page.getByRole('button', { name: 'Edit Lint all', exact: true }).waitFor({ state: 'attached' });
  // Delete asks first; Keep it keeps it; Delete macro sends its rev and the row goes.
  await page.locator(`[data-macro-id="${s1.macro}"]`).hover();
  await page.getByRole('button', { name: 'Edit Lint all', exact: true }).click();
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await dlg.getByText('Delete “Lint all”? It goes from every chat in this project.').waitFor();
  await dlg.getByRole('button', { name: 'Keep it', exact: true }).click();
  assert.equal((await sent()).length, 2, 'Keep it sends nothing');
  await dlg.getByRole('button', { name: 'Delete', exact: true }).click();
  await dlg.getByRole('button', { name: 'Delete macro', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.deepEqual((await sent())[2], ['deleteMacro', { id: 'p1', macro: s1.macro, rev: 'r3' }]);
  await page.locator(`[data-macro-id="${s1.macro}"]`).waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: a project with no macros adds its first from the card, and a chat outside a project has no New', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let list = [];
    window.sent = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'saveMacro') {
        const { op, ...b } = body; window.sent.push(b);
        const m = { ...b.fields, id: b.macro, rev: 'r1' }; list = [m];
        return { status: 200, body: { macro: m, released: [] } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const card = page.locator('[data-slot="macro-card"]'), newBtn = card.getByRole('button', { name: 'New', exact: true });
  // The project's chat with no macros yet: the card's Macros heading and its New, no rows.
  await newBtn.waitFor({ timeout: 15000 });
  assert.equal(await card.locator('[data-macro-id]').count(), 0, 'no macros yet');
  await newBtn.click();
  const dlg = page.locator('[data-slot="macro-form"]');
  await dlg.getByText('Add macro').waitFor();
  await dlg.locator('[name="name"]').fill('Lint');
  await dlg.locator('[name="body"]').fill('pnpm lint');
  await dlg.getByRole('button', { name: 'Save', exact: true }).click();
  await dlg.waitFor({ state: 'detached' });
  const [s1] = await page.evaluate(() => window.sent);
  assert.deepEqual(s1, { id: 'p1', macro: s1.macro, fields: { name: 'Lint', kind: 'command', command: 'pnpm lint' } }, 'the first macro is saved in the chat\'s project');
  await card.locator(`[data-macro-id="${s1.macro}"]`).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-first-macro ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  // A chat outside any project: macros belong to a project, so there is no New to press.
  await page.getByText('Old chat', { exact: true }).click();
  await newBtn.waitFor({ state: 'detached', timeout: 10000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await newBtn.waitFor();
  assert.deepEqual(errors, []);
});

test('/next: a 100001-character paste shows too long and Save stays off; a row\'s Output shows a finished run\'s output and opens a running one\'s terminal', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const shot = async (name, el = page) => { const png = await el.screenshot({ animations: 'disabled' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-py', rev: 'r1', name: 'Eras', kind: 'command', command: '#!/usr/bin/env python3\nprint("era 1")' }, { id: 'm-watch', rev: 'r1', name: 'Watch', kind: 'command', command: 'sleep 60' }];
    const runs = [{ id: 'r-py', macro: 'm-py', state: 'exited', code: 0, started: Date.now() - 5000, tail: 'era 1: 12 PRs\nera 2: 30 PRs' },
      { id: 'r-watch', macro: 'm-watch', state: 'running', started: Date.now() - 1000 }];
    window.sent = []; window.term = [];
    window.p9 = {
      // The desktop's terminal relay: the run's terminal opens, gets a lease and one line of output.
      terminal: async (action) => { window.term.push(action); return { status: 200, body: { terminals: [] } }; },
      terminalOpen: async (id) => { window.term.push('open ' + id); setTimeout(() => { window.relay('s1', { open: true }); window.relay('s1', { text: '{"lease":"0123456789abcdef"}' }); window.relay('s1', { bytes: new TextEncoder().encode('watching: 3 of 9 done\r\n').buffer }); }, 50); return 's1'; },
      terminalSend: () => {}, terminalClose: (serial) => window.term.push('close ' + serial),
      onTerminal: (cb) => { window.relay = cb; },
      chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'saveMacro' || action === 'macroOutput') { const { op, ...b } = body; window.sent.push([action, b]); }
      if (action === 'macroOutput') return { status: 201, body: { terminal: 't-watch' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const sent = () => page.evaluate(() => window.sent);
  await page.locator('[data-macro-id="m-py"]').waitFor({ timeout: 15000 });
  // A finished run: Output shows the lines the daemon kept, with how it ended; nothing is asked of the daemon.
  await page.locator('[data-macro-id="m-py"]').hover();
  await page.getByRole('button', { name: 'Output of Eras', exact: true }).click();
  const view = page.locator('[data-slot="macro-output-view"]');
  await view.getByText('Finished · exit 0. The last lines of its output:').waitFor();
  assert.equal(await view.locator('[data-slot="macro-output-tail"]').textContent(), 'era 1: 12 PRs\nera 2: 30 PRs');
  await shot('macro-output-finished');
  await page.keyboard.press('Escape');
  await view.waitFor({ state: 'detached' });
  // A running one: Output asks for the run's own terminal and shows it.
  await page.locator('[data-macro-id="m-watch"]').hover();
  await page.getByRole('button', { name: 'Output of Watch', exact: true }).click();
  await view.getByText('Running. Its own terminal, live:').waitFor();
  assert.deepEqual((await sent()).filter(([a]) => a === 'macroOutput'), [['macroOutput', { id: LIST[0].id, macro: 'm-watch', run: 'r-watch' }]]);
  await view.getByText('watching: 3 of 9 done').waitFor();
  assert.deepEqual(await page.evaluate(() => window.term), ['open t-watch'], 'the run\'s own terminal opens, no other is picked or made');
  await shot('macro-output-running');
  // Escape goes to the terminal (a program may want it): the terminal's own Hide (the only X) shuts the view and its link.
  assert.equal(await view.locator('[data-slot="dialog-close"]').count(), 0, 'one X, not two');
  await view.getByRole('button', { name: 'Hide the terminal', exact: true }).click();
  await view.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.term), ['open t-watch', 'close s1'], 'closing the view lets go of the terminal');
  // A pasted script over the limit is kept whole, the box says so, and neither Save sends anything.
  await page.getByRole('button', { name: 'New', exact: true }).click();
  const dlg = page.locator('[data-slot="macro-form"]');
  await dlg.locator('[name="name"]').fill('Huge');
  const huge = '#!/usr/bin/env python3\n' + 'x'.repeat(100001 - 23);
  await dlg.locator('[name="body"]').fill(huge);
  assert.equal((await dlg.locator('[name="body"]').inputValue()).length, 100001, 'nothing cut');
  assert.equal(await dlg.locator('[data-slot="macro-too-long"]').textContent(), 'too long, 100000 max (100001 now)');
  for (const name of ['Save', 'Save and run']) assert.equal(await dlg.getByRole('button', { name, exact: true }).isDisabled(), true, name + ' is off');
  await shot('macro-form-too-long', dlg);
  await dlg.locator('[name="body"]').press('End');
  await dlg.locator('[name="body"]').press('Backspace');
  await dlg.locator('[data-slot="macro-too-long"]').waitFor({ state: 'detached' });
  assert.equal(await dlg.getByRole('button', { name: 'Save', exact: true }).isDisabled(), false, 'at the limit it can save');
  assert.deepEqual((await sent()).filter(([a]) => a === 'saveMacro'), [], 'nothing over the limit was sent');
  // The phone: the same Output, fitting its width.
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.reload();
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();
  await page.getByRole('button', { name: 'Output of Eras', exact: true }).click();
  await view.locator('[data-slot="macro-output-tail"]').waitFor();
  const box = await view.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390, `the view fits the narrow window (${box.x}+${box.width})`);
  await shot('macro-output-narrow');
  assert.deepEqual(errors, []);
});

test('/next: a macro with inputs asks for them before it runs; Cancel runs nothing, Run sends them in order', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-ship', rev: 'r1', name: 'Ship', kind: 'command', command: 'ship $1 $2', args: ['PR number', { label: 'Row', choices: ['G2', 'G3'] }] }];
    window.sent = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'runMacro') { const { op, ...b } = body; window.sent.push(b); return { status: 201, body: { run: { id: 'r1', macro: 'm-ship', state: 'running', started: Date.now() } } }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = page.locator('[data-macro-id="m-ship"] button').first(), dlg = page.locator('[data-slot="macro-inputs"]');
  await row.waitFor({ timeout: 15000 });
  await row.click();
  await dlg.getByText('Run Ship').waitFor();
  assert.equal(await dlg.getByRole('textbox', { name: 'PR number' }).count(), 1, 'a box for a plain input');
  const pick = dlg.getByRole('group', { name: 'Row' });
  assert.deepEqual(await pick.getByRole('radio').allTextContents().catch(() => []).then(x => x.length ? x : pick.locator('button').allTextContents()), ['G2', 'G3'], 'an input with choices is a pick of them');
  await dlg.getByRole('button', { name: 'Cancel' }).click();
  await dlg.waitFor({ state: 'detached' });
  await new Promise(r => setTimeout(r, 100));
  assert.deepEqual(await page.evaluate(() => window.sent), [], 'Cancel runs nothing');
  await row.click();
  await dlg.locator('[name="i0"]').fill('912');
  await pick.getByText('G3', { exact: true }).click();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT macro-inputs ' + (await page.screenshot()).toString('base64')); }
  await dlg.locator('[name="i0"]').press('Enter');
  await dlg.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.sent.length === 1);
  const [b] = await page.evaluate(() => window.sent);
  assert.match(b.id, /^[0-9a-f-]{36}$/, 'the open chat');
  assert.deepEqual({ ...b, id: undefined }, { id: undefined, macro: 'm-ship', rev: 'r1', trigger: 'click', inputs: ['912', 'G3'] }, 'Run (or Enter) sends the inputs in order with the run');
  await page.locator('[data-macro-id="m-ship"][data-running="true"]').waitFor();
  assert.deepEqual(errors, []);
});

// /next's macro keys and goal line (the old card's macroKeys and pcGoal): a macro's key is shown on its row and runs it
// on the open chat as a key run; the goal line shows the saved text, Enter saves, a refused save says why and keeps the
// text, Escape puts the saved text back.
test('/next: a macro\'s key runs it on the open chat; the goal line saves on Enter, says a refused save, Escape puts it back', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-lint', rev: 'r1', name: 'Lint', kind: 'command', command: 'pnpm lint', key: 'Alt+Shift+L' }];
    window.sent = []; window.goals = []; window.goalIds = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: list } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [], goal: 'Ship 0.2' } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
      if (action === 'goalLine') { window.goals.push(body.text); window.goalIds.push(body.id); return body.text.includes('\t') ? { status: 400, body: { error: 'goal-refused' } } : { status: 200, body: { goal: body.text } }; }
      if (action === 'runMacro') { const { op, ...b } = body; window.sent.push(b); return { status: 201, body: { run: { id: 'r1', macro: b.macro, state: 'running', started: Date.now() } } }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = page.locator('[data-macro-id="m-lint"]');
  await row.waitFor({ timeout: 15000 });
  assert.match(await row.innerText(), /Alt Shift L/, 'the row shows the macro\'s key');
  const goal = page.getByRole('textbox', { name: 'Goal' });
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Ship 0.2');
  assert.equal(await goal.getAttribute('title'), 'Only you see this; it is never sent to the agent');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT macro-goal-line ' + (await page.screenshot()).toString('base64')); }
  // L175: the card's right-click list switches the Goal line off; a set goal still shows it, an empty one hides it.
  await page.locator('[data-slot="workspace-panel"]').click({ button: 'right', position: { x: 40, y: 20 } });
  const sections = page.locator('[data-slot="card-sections-menu"]');
  await sections.getByRole('menuitemcheckbox', { name: 'Goal line', exact: true }).click();
  await page.keyboard.press('Escape');
  if (await sections.isVisible()) await page.keyboard.press('Escape');
  await page.waitForTimeout(200);
  assert.equal(await goal.isVisible(), true, 'off, but a goal is set: still shown');
  await goal.fill('');
  await goal.press('Enter');
  await page.locator('[data-slot="goal-line"]').waitFor({ state: 'detached', timeout: 5000 });
  assert.equal(await row.isVisible(), true, 'Macros stay with the Goal line off');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT macro-goal-off ' + (await page.screenshot()).toString('base64'));
  await page.locator('[data-slot="workspace-panel"]').click({ button: 'right', position: { x: 40, y: 20 } });
  await sections.getByRole('menuitemcheckbox', { name: 'Goal line', exact: true }).click();
  await page.keyboard.press('Escape');
  if (await sections.isVisible()) await page.keyboard.press('Escape');
  await goal.fill('Ship 0.2');
  await goal.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Ship 0.2');
  await page.evaluate(() => { window.goals = []; window.goalIds = []; });
  // A page over the chat (Usage) takes the key, nothing focused; with the page gone the same key runs it.
  const usage = page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true });
  await usage.click();
  await page.locator('[data-page="usage"]').waitFor({ timeout: 3000 });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press('Alt+Shift+L');
  await page.waitForTimeout(150);
  assert.equal((await page.evaluate(() => window.sent)).length, 0, 'no run with Usage over the chat');
  await usage.click();
  await page.locator('[data-page="usage"]').waitFor({ state: 'detached', timeout: 3000 });
  await page.evaluate(() => document.activeElement?.blur());
  // AltGr (its Ctrl+Alt types a character) runs no macro: the same keys with AltGraph held, on the body as a real key is.
  const press = (altGraph) => page.evaluate((altGraph) => document.body.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'L', code: 'KeyL', altKey: true, shiftKey: true, modifierAltGraph: altGraph, bubbles: true, cancelable: true })), altGraph);
  await press(true);
  await page.waitForTimeout(150);
  assert.equal((await page.evaluate(() => window.sent)).length, 0, 'AltGr ran the macro');
  // A held key's repeats run nothing; the same key without AltGraph is the macro's key.
  const ev = altGraph => ({ code: 'KeyL', altKey: true, shiftKey: true, getModifierState: m => altGraph && m === 'AltGraph' });
  assert.deepEqual([canonKey(ev(false)), canonKey(ev(true)), canonKey({ ...ev(false), repeat: true })], ['Alt+Shift+L', null, null]);
  // The control: the same event without AltGraph runs it, once (so the AltGr check above was not a key that never runs).
  await press(false);
  await page.waitForFunction(() => window.sent.length === 1);
  await page.waitForTimeout(150);
  assert.equal((await page.evaluate(() => window.sent)).length, 1, 'the key without AltGraph ran the macro once');
  const [b] = await page.evaluate(() => window.sent);
  assert.deepEqual({ macro: b.macro, trigger: b.trigger }, { macro: 'm-lint', trigger: 'key' }, 'the key runs the macro on the open chat as a key run');
  await row.and(page.locator('[data-running="true"]')).waitFor();
  await goal.fill('Ship 0.3');
  await goal.press('Enter');
  await page.waitForFunction(() => window.goals.length === 1);
  assert.deepEqual(await page.evaluate(() => window.goals), ['Ship 0.3'], 'Enter saves the typed text');
  assert.equal(await goal.evaluate(e => document.activeElement === e), false, 'Enter leaves the box');
  await goal.evaluate(e => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(e, 'Ship\t0.4'); e.dispatchEvent(new Event('input', { bubbles: true })); });
  await goal.press('Enter');
  await page.getByText(/The goal line was not saved: it has a character P9 does not keep/).waitFor();
  assert.equal(await goal.inputValue(), 'Ship\t0.4', 'a refused save keeps the text in the box');
  await goal.fill('Something else');
  await goal.press('Escape');
  assert.equal(await goal.inputValue(), 'Ship 0.3', 'Escape puts back the saved text');
  assert.equal((await page.evaluate(() => window.goals)).length, 2, 'Escape saves nothing');
  // The key does nothing in a dialog (Ctrl K) or in another box (the goal line), as the old one ran only in the chat's pane.
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).waitFor();
  await page.keyboard.press('Alt+Shift+L');
  await page.keyboard.press('Escape');
  await goal.focus();
  await page.keyboard.press('Alt+Shift+L');
  await page.waitForTimeout(150);
  assert.equal((await page.evaluate(() => window.sent)).length, 1, 'no run from a dialog or another box');
  // A draft belongs to its chat: leaving the box for another chat saves it on the chat it was typed in, and the other
  // chat's box shows its own text.
  const first = b.id;
  await goal.fill('Draft for this chat');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click();
  await page.waitForFunction(() => window.goals.length === 3);
  assert.deepEqual(await page.evaluate(() => [window.goals[2], window.goalIds[2]]), ['Draft for this chat', first], 'saved on the chat it was typed in');
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Ship 0.2');
  // A refused draft stays on its chat: another chat and back finds it in the box, not the saved text.
  await goal.focus();
  await goal.evaluate(e => { const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set; set.call(e, 'Ship\t0.5'); e.dispatchEvent(new Event('input', { bubbles: true })); });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).click();
  await page.waitForFunction(() => window.goals.at(-1) === 'Ship\t0.5');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-line"] input')?.value === 'Ship\t0.5', null, { timeout: 5000 });
  assert.deepEqual(errors, []);
});

// /next's agent goal line (the old screen's data-goal, server setGoal): not met yet with the agent's checks and its last
// check, Set again and Clear while active; another state shows instead, without Set again; a refused press says why.
test('/next: the agent\'s goal shows its checks and last check, Set again and Clear go to the agent, and a refusal is said', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const goals = { [LIST[0].id]: { objective: 'ship the goal line', status: 'active', iterations: 2, lastReason: 'one test still fails' }, [LIST[1].id]: { objective: 'tidy up', status: 'paused' } };
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.acts = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'goal') { window.acts.push(body); return body.action === 'set' ? { status: 200, body: {} } : { status: 409, body: { error: 'turn-running' } }; }
      return new Promise(() => {});
    } };
  }, { LIST: LIST.map(c => ({ ...c, goal: goals[c.id] })), HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const line = page.locator('[data-slot="agent-goal"]');
  await line.waitFor({ timeout: 15000 });
  assert.equal(await line.locator('[data-slot="goal-state"]').innerText(), 'not met yet · 2 checks');
  assert.equal(await line.locator('[data-slot="goal-state"]').getAttribute('title'), 'Last check: one test still fails');
  assert.deepEqual(await line.getByRole('button').evaluateAll(bs => bs.map(b => b.title)), ["A restart drops the agent's goal: send it to the agent again", 'Clear the goal, here and in the agent']);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT next-agent-goal ' + (await page.screenshot()).toString('base64')); }
  await line.getByRole('button', { name: 'Set again' }).click();
  await line.getByRole('button', { name: 'Clear the goal' }).click();
  await page.getByText('Goal not cleared (turn-running)').waitFor({ timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.acts.map(({ id, action }) => ({ id, action }))), [{ id: LIST[0].id, action: 'set' }, { id: LIST[0].id, action: 'clear' }], 'each press goes to the agent for the open chat');
  // A later press that works takes the refusal away.
  await line.getByRole('button', { name: 'Set again' }).click();
  await page.getByText('Goal not cleared (turn-running)').waitFor({ state: 'detached', timeout: 5000 });
  // On a phone's width the state and buttons go under the bar rather than squeeze it.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.waitForFunction(() => { const b = document.querySelector('[data-slot="goal-bar"]').getBoundingClientRect(), g = document.querySelector('[data-slot="agent-goal"]').getBoundingClientRect(); return g.top >= b.bottom; });
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT next-agent-goal-narrow ' + (await page.screenshot()).toString('base64')); }
  await page.setViewportSize({ width: 1440, height: 900 });
  // A paused goal shows its state, with Clear only.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="goal-state"]')?.textContent === 'paused');
  assert.deepEqual(await line.getByRole('button').evaluateAll(bs => bs.map(b => b.getAttribute('aria-label') ?? b.textContent)), ['Clear the goal']);
  assert.deepEqual(errors, []);
});

// /next's chats list, as the old panel's rows: an unread or failed mark, Stop on a row whose turn runs, more than three
// workers folded under a Show N workers row, project jumps in Ctrl K and the top bar's who-is-working line.
test('/next: rows show unread and failed marks and a Stop, big worker families fold, Ctrl K jumps to projects, the top bar says who works', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const W = [1, 2, 3, 4, 5].map(n => `7777777${n}-7777-4777-8777-777777777777`);
  const list = [{ ...LIST[0], state: 'turn', turnAt: T0 }, ...LIST.slice(1),
    ...W.map((id, i) => ({ id, provider: 'codex', title: `Worker ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: 'stopped', parent: LIST[0].id })),
    // A lead whose four workers include a pinned one: that group stays open too, right under its lead.
    { id: '55555550-5555-4555-8555-555555555555', provider: 'claude', title: 'Pinned lead', folder: '/w', project: 'p1', created: T0, used: T0 - 50, state: 'stopped' },
    ...[1, 2, 3, 4].map(n => ({ id: `5555555${n}-5555-4555-8555-555555555555`, provider: 'codex', title: `Runner ${n}`, folder: '/w', project: 'p1', created: T0, used: T0 - 50 - n, state: 'stopped', parent: '55555550-5555-4555-8555-555555555555', ...(n === 3 && { pinned: true }) })),
    // Old chat's four workers, one waiting on you: that group stays open.
    ...[1, 2, 3, 4].map(n => ({ id: `6666666${n}-6666-4666-8666-666666666666`, provider: 'codex', title: `Helper ${n}`, folder: '/w', project: 'p1', created: T0, used: T0 - 9 - n, state: 'stopped', parent: LIST[1].id, ...(n === 1 && { state: 'idle', waiting: true }) })),
    // Past the cut: a lead whose first worker is running (the whole family shows, lead first), then a plain chat (cut).
    { id: '44444440-4444-4444-8444-444444444444', provider: 'claude', title: 'Late lead', folder: '/w', project: null, created: T0 - 9.1e6, used: T0 - 9.1e6, state: 'stopped' },
    ...[1, 2].map(n => ({ id: `4444444${n}-4444-4444-8444-444444444444`, provider: 'codex', title: `Late ${n}`, folder: '/w', project: null, created: T0 - 9.1e6, used: T0 - 9.1e6 - n, state: n === 1 ? 'turn' : 'stopped', turnAt: T0, parent: '44444440-4444-4444-8444-444444444444' })),
    { id: '33333330-3333-4333-8333-333333333333', provider: 'claude', title: 'Plain old chat', folder: '/w', project: null, created: T0 - 9.2e6, used: T0 - 9.2e6, state: 'stopped' }];
  await page.addInitScript(({ LIST, HISTORY, unseen }) => {
    localStorage.setItem('p9-unseen', JSON.stringify(unseen));
    window.acts = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'cancel') { window.acts.push([action, body.id]); return { status: 200, body: {} }; }
      return new Promise(() => {});
    } };
  }, { LIST: list, HISTORY: HISTORY.slice(0, -1), unseen: { [LIST[1].id]: 'failed', [W[0]]: 'done', '66666661-6666-4666-8666-666666666666': 'failed' } }); // A's turn has not ended
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const row = name => page.locator('[data-slot="sidebar-thread"]', { has: page.locator('[data-slot="thread-title"]', { hasText: new RegExp(`^${name}$`) }) });
  await row('Old chat').locator('[data-slot="thread-unseen"]').waitFor({ timeout: 15000 });
  assert.equal(await row('Old chat').locator('[data-slot="thread-unseen"]').getAttribute('aria-label'), 'Failed');
  // The top bar: one waits on you, which outranks the one working.
  const ind = page.locator('[data-slot="agent-ind"]');
  await ind.waitFor();
  assert.deepEqual([await ind.getAttribute('data-state'), await ind.innerText()], ['waiting', 'An agent waits on you']);
  // A group holding a chat that waits on you stays open, and its button says why instead of folding it.
  const held = row('Old chat').locator('[data-slot="thread-workers"]');
  assert.deepEqual([await held.innerText(), await held.getAttribute('aria-disabled'), await held.getAttribute('title')],
    ['Hide 4 workers', 'true', 'Stays open: a worker here is on screen, pinned or waiting on you']);
  await held.dispatchEvent('click'); // a press does nothing (Playwright will not press an aria-disabled button)
  // The list shows 10 rows, then Show N more; a group the cut falls in shows whole, the cut comes after it.
  assert.equal(await row('Helper 4').count(), 1, 'still open');
  const titles0 = await page.locator('[data-slot="sidebar-thread"] [data-slot="thread-title"]').allInnerTexts();
  assert.deepEqual(titles0.slice(-8), ['Old chat', 'Helper 1', 'Helper 2', 'Helper 3', 'Helper 4', 'Late lead', 'Late 1', 'Late 2'], titles0.join(' | '));
  assert.match(await page.locator('[data-slot="sidebar-show-more"]').innerText(), /\b1\b/, 'the plain chat past the cut is not the one left under it');
  assert.equal(await row('Helper 1').locator('[data-slot="thread-unseen"]').count(), 0, 'no mark while it waits on you');
  // A pinned worker holds its group open the same way, and is listed first in its group under its lead, not on its own at the top.
  const pinnedFold = row('Pinned lead').locator('[data-slot="thread-workers"]');
  assert.deepEqual([await pinnedFold.innerText(), await pinnedFold.getAttribute('aria-disabled')], ['Hide 4 workers', 'true']);
  const titles = await page.locator('[data-slot="sidebar-thread"] [data-slot="thread-title"]').allInnerTexts();
  assert.deepEqual(titles.slice(titles.indexOf('Pinned lead'), titles.indexOf('Pinned lead') + 5), ['Pinned lead', 'Runner 3', 'Runner 1', 'Runner 2', 'Runner 4'], titles.join(' | '));
  // Five workers start folded under the chat that started them.
  const fold = row('Deploy check').locator('[data-slot="thread-workers"]');
  assert.equal(await fold.innerText(), 'Show 5 workers');
  assert.equal(await row('Worker 1').count(), 0, 'folded away');
  await fold.click();
  await row('Worker 5').waitFor();
  assert.equal(await fold.innerText(), 'Hide 5 workers');
  assert.equal(await row('Worker 1').locator('[data-slot="thread-unseen"]').getAttribute('aria-label'), 'Finished, not read yet');
  if (!process.env.GITHUB_ACTIONS) { await row('Deploy check').hover(); await page.waitForTimeout(300); console.log('P9_SHOT next-chats-list ' + (await page.screenshot()).toString('base64')); }
  // Stop on the running row stops that chat.
  const stop = row('Deploy check').locator('[data-slot="thread-stop"]');
  assert.equal(await stop.getAttribute('aria-label'), 'Stop Deploy check');
  await stop.click();
  await page.waitForFunction(() => window.acts.length === 1);
  assert.deepEqual(await page.evaluate(() => window.acts), [['cancel', LIST[0].id]]);
  assert.equal(await row('Old chat').locator('[data-slot="thread-stop"]').count(), 0, 'no Stop where no turn runs');
  await fold.click();
  await row('Worker 1').waitFor({ state: 'detached' });
  // Ctrl K: a typed name finds the project too, and it opens its page.
  const box = page.getByRole('combobox', { name: 'Search commands and chats' });
  await page.keyboard.press('Control+KeyK');
  await box.fill('event');
  const proj = page.locator('[data-slot="command-item"]', { has: page.locator('span.truncate', { hasText: /^P9 · Event Horizon$/ }) });
  assert.equal(await proj.locator('[data-slot="command-shortcut"]').innerText(), 'Project');
  await proj.click();
  await page.locator('[data-slot="project-page"]').waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+KeyK');
  await box.waitFor();
  assert.deepEqual(await page.locator('[data-slot="command-shortcut"]').allInnerTexts().then(h => h.filter(x => x === 'Project')), [], 'no project rows with nothing typed');
  assert.deepEqual(errors, []);
});

// /next's Preview panel. Open preview on run and a row's Open preview button open it; it asks the desktop's
// view (window.p9.preview, a stand-in here; the real view is test/macro-preview.test.mjs) to lie over its area, steps the
// view aside while a dialog is open, says the old refusal words, and ends the view when closed.
test('/next: the Preview panel places the desktop view over its area, hides it under a dialog or a toast that slides in, says why it was refused, ends it on close', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const list = [{ id: 'm-serve', rev: 'r1', name: 'Serve', kind: 'command', command: 'pnpm dev', url: 'http://127.0.0.1:5173/', openPreview: true },
      { id: 'm-docs', rev: 'r1', name: 'Docs', kind: 'command', command: 'pnpm docs', url: 'http://localhost:9000/' },
      { id: 'm-lint', rev: 'r1', name: 'Lint', kind: 'command', command: 'pnpm lint' }];
    window.asks = [];
    window.p9 = { preview: async (p) => { window.asks.push(p); return p.url?.includes(':9000') ? { error: 'preview-port-refused' } : { ok: true }; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: list } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
        if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
        if (action === 'runMacro') return { status: 201, body: { run: { id: 'r1', macro: body.macro, state: 'running', started: Date.now() } } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const panel = page.locator('[data-slot="preview-panel"]'), area = panel.locator('[data-slot="preview-area"]');
  const last = () => page.evaluate(() => window.asks.at(-1));
  await page.locator('[data-macro-id="m-lint"]').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-macro-id="m-lint"] [data-slot="macro-preview"]').count(), 0, 'a macro with no preview address has no Open preview');
  // Open preview on run: the run starts, then the panel opens and the view is asked to load over the area.
  await page.locator('[data-macro-id="m-serve"] button').first().click();
  await panel.getByText('Preview · Serve').waitFor();
  await page.waitForFunction(() => window.asks.some(a => a.visible && a.reload));
  const box = await area.boundingBox(), first = await page.evaluate(() => window.asks.find(a => a.visible));
  assert.deepEqual(first, { visible: true, url: 'http://127.0.0.1:5173/', x: Math.round(box.x), y: Math.round(box.y), width: Math.round(box.width), height: Math.round(box.height), reload: true }, 'the view lies exactly over the area and loads the page');
  assert.ok(box.height >= 300, 'tall enough to read a page: ' + box.height);
  assert.ok(first.y + first.height <= 900 && first.x + first.width <= 1440, 'the view stays inside the window: ' + JSON.stringify(first));
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT preview-panel ' + (await page.screenshot()).toString('base64')); }
  // A dialog over the page: the view steps aside, and comes back (without loading again) once it closes.
  await page.locator('[data-macro-id="m-serve"] [data-slot="macro-edit"]').click();
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  assert.equal((await last()).reload, undefined, 'coming back only places the view');
  // A toast that slides in over the view changes nothing on the page as it lands, so the view steps aside when its
  // animation or transition ends, and comes back once the toast goes.
  for (const how of ['animation', 'transition']) {
    await page.evaluate(({ how, b }) => {
      const s = document.createElement('style'); s.id = 'slide-css';
      s.textContent = '@keyframes slide-in { from { transform: translateY(2000px) } to { transform: none } }';
      const t = document.createElement('div'); t.dataset.slot = 'toast'; t.id = 'slider';
      t.style.cssText = `position:fixed;left:${b.x + 20}px;top:${b.y + 20}px;width:120px;height:40px;transform:translateY(2000px)`;
      if (how === 'animation') t.style.animation = 'slide-in 300ms 150ms both';
      else t.style.transition = 'transform 300ms';
      document.head.append(s); document.body.append(t);
      if (how === 'transition') setTimeout(() => { t.style.transform = 'none'; }, 150);
      else t.style.transform = 'none';
    }, { how, b: box });
    await page.waitForFunction(() => window.asks.at(-1)?.visible === false, null, { timeout: 4000 }).catch(() => assert.fail(how + ': the view steps aside once the toast lands over it'));
    await page.evaluate(() => { document.getElementById('slider').remove(); document.getElementById('slide-css').remove(); });
    await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  }
  const loads = () => page.evaluate(() => window.asks.filter(a => a.url === 'http://127.0.0.1:5173/' && a.reload).length);
  assert.equal(await loads(), 1);
  await page.locator('[data-macro-id="m-serve"] [data-slot="macro-preview"]').click();
  await page.waitForFunction(() => window.asks.filter(a => a.url === 'http://127.0.0.1:5173/' && a.reload).length === 2);
  assert.equal(await loads(), 2, 'opening the same page again loads it again');
  // A row's Open preview: another address loads; the desktop's refusal shows the old screen's words and hides the view.
  await page.locator('[data-macro-id="m-docs"] [data-slot="macro-preview"]').click();
  await panel.getByText('Preview · Docs').waitFor();
  await area.getByText("The server only opens a saved macro's preview address. Save the macro's preview URL, then Reload.").waitFor();
  assert.ok(await page.evaluate(() => window.asks.some(a => a.url === 'http://localhost:9000/' && a.reload)), 'the new address is loaded');
  assert.equal((await last()).visible, false, 'a refused page leaves no view over the panel');
  // Closing the panel ends the view.
  await panel.getByRole('button', { name: 'Close Preview · Docs' }).click();
  await panel.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.url === null);
  assert.deepEqual(errors, []);
});

// A reply long enough to scroll the thread.
test('/next: Dev Focus lays the editor view over its area, steps aside under a dialog, stills it under a menu, goes files-only beside the chat, docks a terminal', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.asks = []; window.term = []; window.files = { tabs: 1, list: 260, rest: 48 };
    const still = 'data:image/svg+xml,' + encodeURIComponent('<svg xmlns="http://www.w3.org/2000/svg" width="8" height="8"><rect width="8" height="8" fill="gray"/></svg>');
    window.p9 = {
      devView: async (a) => { window.asks.push(a); return { ok: true, files: window.files }; },
      devStill: async () => { window.stills = (window.stills || 0) + 1; return still; },
      onDevFiles: (cb) => { window.sayFiles = (f) => { window.files = f; cb(f); }; },
      onFocus: (cb) => { window.focusKey = cb; },
      onToChat: (cb) => { window.toChat = cb; },
      openLink: async () => true,
      terminal: async (action) => { window.term.push(action); return action === 'list' ? { status: 200, body: { terminals: [{ id: 'old', state: 'exited' }] } } : { status: 201, body: { terminal: 'tm1' } }; },
      terminalOpen: async (id) => { window.term.push('open ' + id); setTimeout(() => { window.relay('s1', { open: true }); window.relay('s1', { text: '{"lease":"0123456789abcdef"}' }); }, 50); return 's1'; },
      terminalSend: () => {}, terminalClose: (serial) => window.term.push('close ' + serial),
      onTerminal: (cb) => { window.relay = cb; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
        if (action === 'gitStatus') return { status: 200, body: { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main', ahead: 0, behind: 1, stamp: 's1', files: [] } };
        if (action === 'archiveChat' || action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY: LONG });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).waitFor({ timeout: 15000 });
  const pane = page.locator('[data-slot="dev-focus"]'), area = page.locator('[data-slot="dev-area"]');
  const last = () => page.evaluate(() => window.asks.at(-1));
  // Where the view should be: over the area.
  const want = () => page.evaluate(() => {
    const r = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect();
    return { x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height) };
  });
  await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click();
  // Dev opens with the chats sidebar closed; its button opens it there (the menu below is on a sidebar row).
  await page.getByRole('button', { name: 'Chats sidebar', pressed: false }).click();
  await page.locator('[data-slot="next-sidebar-surface"]').waitFor();
  await page.getByRole('button', { name: 'Toggle side cards' }).click(); // the cards too, closed in Dev at first
  await pane.waitFor();
  await page.waitForFunction(() => window.asks.some(a => a.visible));
  // The side cards float beside the editor, as in Chat, and the view keeps clear of their column.
  const column = page.locator('[data-slot="right-panel-column"]');
  if (!(await column.count())) await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await column.waitFor();
  assert.equal(await page.locator('[data-slot="chat-main"]').isVisible(), false, 'the chat is off beside the editor until turned on');
  assert.equal(await page.locator('[data-slot="chat-dock"]').count(), 0);
  const placed = await want();
  assert.ok(placed.width > 600 && placed.height > 600, 'the editor gets the stage: ' + JSON.stringify(placed));
  await page.waitForFunction((w) => { const a = window.asks.at(-1); return a.visible && a.x === w.x && a.y === w.y && a.width === w.width && a.height === w.height; }, placed);
  assert.equal((await last()).only, false, 'a tab is open: the whole editor');
  // The cards float over the stage's right edge; the pane (its buttons, the view) keeps clear of them.
  const card = await column.locator('[data-slot="panel-header"]').first().boundingBox();
  assert.ok(placed.x + placed.width <= card.x - 8, 'the view ends left of the cards: ' + JSON.stringify([placed, card]));
  const buttons = await pane.getByRole('button', { name: 'Terminal' }).boundingBox();
  assert.ok(buttons.x + buttons.width <= card.x, 'the pane\'s buttons are not under the cards');
  // A notice is not a dialog: the editor stays, or a still takes its place where the notice reaches over it; never a blank.
  const asked = await page.evaluate(() => window.asks.length);
  await column.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' }).click();
  await page.locator('[data-slot="toast"]').waitFor();
  await page.waitForTimeout(700); // its entry animation
  const reachesIt = await page.evaluate(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), p = document.querySelector('[data-slot="toast"]').getBoundingClientRect(); return p.right > a.left && p.left < a.right && p.bottom > a.top && p.top < a.bottom; });
  if (reachesIt) await page.locator('[data-slot="dev-still"]').waitFor();
  else assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => a.visible), asked), 'a notice beside the editor leaves it up');
  await page.locator('[data-slot="toast-close"]').click();
  await page.locator('[data-slot="toast"]').waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true && !document.querySelector('[data-slot="dev-still"]'));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-focus ' + (await page.screenshot()).toString('base64'));
  // A dialog over the page: the view steps aside, and comes back once it closes.
  await page.keyboard.press('Control+k');
  await page.locator('[role="dialog"]').first().waitFor();
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  // A menu reaching over it: a still of the editor takes the view's place while it is open.
  const thread = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' });
  await thread.hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  const menu = page.getByRole('menu');
  await menu.waitFor();
  const menuBox = await menu.boundingBox();
  if (menuBox.x + menuBox.width > placed.x) {
    await page.locator('[data-slot="dev-still"]').waitFor();
    await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
    const stillBox = await page.locator('[data-slot="dev-still"]').boundingBox();
    assert.deepEqual([stillBox.x, stillBox.y, stillBox.width, stillBox.height].map(Math.round), [placed.x, placed.y, placed.width, placed.height], 'the still lies where the view was');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
    await page.locator('[data-slot="dev-still"]').waitFor({ state: 'detached' });
    assert.equal((await last()).focus, false, 'shown again, the view leaves the keys with the page');
    assert.equal((await page.evaluate(() => window.asks.find(a => a.visible))).focus, undefined, 'shown first, the editor takes the keys');
  } else assert.fail('the row menu should reach over the editor: ' + JSON.stringify(menuBox));
  // A dialog opened from that menu: the menu goes as the dialog comes, and the view stays aside under it.
  await thread.hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  await page.locator('[data-slot="dev-still"]').waitFor();
  const renaming = await page.evaluate(() => window.asks.length);
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await page.getByRole('dialog', { name: 'Rename chat' }).waitFor();
  await page.waitForTimeout(300);
  assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => !a.visible), renaming), 'the editor never comes up over the dialog');
  assert.equal((await last()).visible, false);
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true);
  // A still that comes back after its menu closed is dropped: the editor is shown, not a stale picture.
  await page.evaluate(() => { const was = window.p9.devStill; window.p9.devStill = () => new Promise(r => setTimeout(() => r(was()), 300)); });
  await thread.hover();
  await page.getByRole('button', { name: 'More for Deploy check' }).click();
  await menu.waitFor();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });
  const closed = await page.evaluate(() => window.asks.length);
  await page.waitForTimeout(600);
  assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => a.visible), closed), 'the late still does not take the editor down');
  assert.equal(await page.locator('[data-slot="dev-still"]').count(), 0);
  // A chat's row note (Archived, with its Undo) reaching over the editor takes the still, as a notice does. The cards are
  // closed here, so the editor reaches the stage's right edge, where the note is.
  await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await column.waitFor({ state: 'detached' });
  const oldRow = page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' });
  await oldRow.hover();
  await page.getByRole('button', { name: 'More for Old chat' }).click();
  await page.getByRole('menuitem', { name: 'Archive' }).click();
  const note = page.locator('[data-slot="row-note"]');
  await note.waitFor();
  await menu.waitFor({ state: 'detached' });
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.ok(await page.evaluate(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), p = document.querySelector('[data-slot="row-note"]').getBoundingClientRect(); return p.right > a.left && p.left < a.right && p.bottom > a.top && p.top < a.bottom; }), 'the note reaches over the editor');
  await page.locator('[data-slot="dev-still"]').waitFor({ timeout: 3000 });
  assert.equal((await last()).visible, false, 'the editor steps aside for the note');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-row-note ' + (await page.screenshot()).toString('base64'));
  await note.getByRole('button', { name: 'Undo' }).click();
  await note.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true && !document.querySelector('[data-slot="dev-still"]'));
  // With the chat off, whatever goes to the chat column turns Chat beside on, so it is seen: the editor's Send to chat
  // (a file chip in the box; the thread at its newest line, as it was left in Chat), a footer page, a chat picked.
  const chatMain = page.locator('[data-slot="chat-main"]'), chatOff = async () => { await pane.getByRole('button', { name: 'Chat beside the editor' }).click(); await chatMain.waitFor({ state: 'hidden' }); };
  await page.evaluate(() => window.toChat({ path: '/w/src/a.ts', lines: '2-3', text: 'const a = 1\nconst b = 2' }));
  await chatMain.waitFor();
  const chip = page.locator('[data-slot="quote-chip"]');
  await chip.waitFor();
  assert.match(await chip.innerText(), /a\.ts:2-3/);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-to-chat ' + (await page.screenshot()).toString('base64'));
  assert.ok(await page.evaluate(() => { const s = document.querySelector('[data-slot="thread-scroll"]'); return s.scrollHeight > s.clientHeight + 200; }), 'the thread is long enough to scroll');
  await page.waitForFunction(() => { const s = document.querySelector('[data-slot="thread-scroll"]'); return s.scrollHeight - s.scrollTop - s.clientHeight < 4; }, null, { timeout: 3000 });
  await chip.getByRole('button', { name: 'Remove quote' }).click();
  await chatOff();
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  await page.locator('[data-page="usage"]').waitFor({ timeout: 3000 });
  assert.ok(await chatMain.isVisible(), 'Usage beside the editor');
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  await chatOff();
  await oldRow.click();
  await chatMain.waitFor({ timeout: 3000 });
  await chatOff();
  // The open chat deleted: the store opens another, but nobody asked for the chat, so it stays off.
  await oldRow.hover();
  await page.getByRole('button', { name: 'More for Old chat' }).click();
  await page.getByRole('menuitem', { name: 'Delete…' }).click();
  await page.getByRole('button', { name: 'Delete chat' }).click();
  await note.waitFor();
  await oldRow.waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  assert.equal(await chatMain.isVisible(), false, 'deleting the open chat leaves the chat off');
  await thread.click();
  await chatMain.waitFor({ timeout: 3000 });
  await chatOff();
  // Chat beside, no tab open: files-only, as wide as the icon strip and the file list; the chat takes the rest.
  await pane.getByRole('button', { name: 'Chat beside the editor' }).click();
  await page.locator('[data-slot="chat-main"]').waitFor();
  await page.locator('[data-slot="chat-dock"]').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('eh-dan-chat:dev')), 'on', 'the switch is kept where the old screen kept it');
  // Swap puts the chat on the editor's left, kept under the old screen's side-panel edge key, and the view follows the pane.
  const swap = pane.getByRole('button', { name: 'Swap the editor and the chat' });
  const sides = () => page.evaluate(() => { const c = document.querySelector('[data-slot="chat-main"]').getBoundingClientRect(), d = document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect(); return c.right <= d.left + 1 ? 'chat left' : d.right <= c.left + 1 ? 'chat right' : 'overlap'; });
  const viewOnArea = () => page.waitForFunction(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), l = window.asks.at(-1); return l?.visible === true && Math.abs(l.x - Math.round(a.x)) <= 1 && Math.abs(l.width - Math.round(a.width)) <= 1; }, null, { timeout: 3000 });
  assert.equal(await sides(), 'chat right');
  await swap.click();
  await page.waitForFunction(() => localStorage.getItem('eh-side-edge:dev') === 'left');
  assert.equal(await sides(), 'chat left');
  // The delete's note sits at the window's bottom right, now over the editor: the view steps aside until it goes.
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false, null, { timeout: 3000 });
  await note.waitFor({ state: 'detached', timeout: 8000 });
  await viewOnArea();
  // The grip moves to the editor's chat side, and widening it is a move to the left.
  const gripEl = pane.locator('[data-slot="dev-grip"]');
  assert.ok(Math.abs((await gripEl.boundingBox()).x + 4 - (await pane.boundingBox()).x) <= 2, 'the grip is on the editor\'s left edge');
  const narrow = (await pane.boundingBox()).width;
  await gripEl.focus();
  await page.keyboard.press('ArrowLeft');
  await page.waitForFunction((w) => document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect().width > w, narrow, { timeout: 3000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-chat-left ' + (await page.screenshot()).toString('base64'));
  await swap.click();
  await page.waitForFunction(() => localStorage.getItem('eh-side-edge:dev') === 'right');
  assert.equal(await sides(), 'chat right');
  await viewOnArea();
  // Beside the chat the cards are the drawer again, closed until asked for: they never float over the chat.
  assert.equal(await column.count(), 0, 'chat beside: no floating cards column');
  await page.evaluate(() => window.sayFiles({ tabs: 0, list: 260, rest: 48 }));
  await page.waitForFunction(() => window.asks.at(-1)?.only === true);
  assert.equal(Math.round((await pane.boundingBox()).width), 308, 'files-only is the icon strip plus the file list');
  await pane.locator('[data-slot="dev-tab"]', { hasText: 'Files' }).waitFor();
  // The file list hidden leaves the strip; shown again, its width comes back.
  await page.evaluate(() => window.sayFiles({ tabs: 0, list: 0, rest: 48 }));
  await page.waitForFunction(() => Math.round(document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect().width) === 48);
  await page.evaluate(() => window.sayFiles({ tabs: 0, list: 260, rest: 48 }));
  await page.waitForFunction(() => Math.round(document.querySelector('[data-slot="dev-focus"]').getBoundingClientRect().width) === 308);
  // The grip widens the file list, never under its narrowest.
  const grip = await pane.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 200); await page.mouse.down(); await page.mouse.move(grip.x + 100, grip.y + 200, { steps: 4 }); await page.mouse.up();
  assert.ok(Math.abs((await pane.boundingBox()).width - 404) <= 6, 'dragged wider: ' + (await pane.boundingBox()).width);
  const grip2 = await pane.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip2.x + grip2.width / 2, grip2.y + 200); await page.mouse.down(); await page.mouse.move(grip2.x - 400, grip2.y + 200, { steps: 4 }); await page.mouse.up();
  assert.equal(Math.round((await pane.boundingBox()).width), 48 + 170, 'the file list keeps its narrowest width');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-files-only ' + (await page.screenshot()).toString('base64'));
  // A tab opened: the split, half the stage each.
  const hides = () => page.evaluate(() => window.asks.filter(a => !a.visible).length), hid = await hides();
  await page.evaluate(() => window.sayFiles({ tabs: 1, list: 260, rest: 48 }));
  await page.waitForFunction(() => window.asks.at(-1)?.only === false);
  assert.equal(await hides(), hid, 'leaving files-only moves the view without taking it down');
  await pane.locator('[data-slot="dev-tab"]', { hasText: 'Editor' }).waitFor();
  // The chat's Model menu is a popover, not a dialog: the editor stays, or a still where it reaches over it; never a blank.
  const shownNow = await page.evaluate(() => window.asks.length);
  await page.locator('[data-slot="model-menu-trigger"]').click();
  const pop = page.locator('[data-slot="model-menu-popover"]');
  await pop.waitFor();
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const reaches = await page.evaluate(() => { const a = document.querySelector('[data-slot="dev-area"]').getBoundingClientRect(), p = document.querySelector('[data-slot="model-menu-popover"]').getBoundingClientRect(); return p.right > a.left && p.left < a.right && p.bottom > a.top && p.top < a.bottom; });
  if (reaches) await page.locator('[data-slot="dev-still"]').waitFor();
  else assert.ok(await page.evaluate((n) => window.asks.slice(n).every(a => a.visible), shownNow), 'a popover beside the editor leaves it up');
  await page.keyboard.press('Escape');
  await pop.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === true && !document.querySelector('[data-slot="dev-still"]'));
  // The terminal docks under the editor: the newest running shell, or a new one; the view moves up for it.
  const before = (await last()).height;
  await pane.getByRole('button', { name: 'Terminal' }).click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.term), ['list', 'create', 'open tm1'], 'no running shell: a new one is made and opened');
  await page.waitForFunction((h) => window.asks.at(-1)?.visible && window.asks.at(-1).height < h - 150, before);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-terminal ' + (await page.screenshot()).toString('base64'));
  // The chat off again: the cards float beside the editor once more, and the view keeps clear of them.
  await pane.getByRole('button', { name: 'Chat beside the editor' }).click();
  await page.locator('[data-slot="chat-main"]').waitFor({ state: 'hidden' });
  if (!(await column.count())) await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await column.waitFor();
  const alone = await want(), card2 = await column.locator('[data-slot="panel-header"]').first().boundingBox();
  assert.ok(alone.x + alone.width <= card2.x - 8, 'chat off: the editor ends left of the cards: ' + JSON.stringify([alone, card2]));
  // Ctrl or Alt 1 typed inside the editor comes back as a focus: Chat, and the view goes.
  await page.evaluate(() => window.focusKey('chat'));
  await pane.waitFor({ state: 'detached' });
  await page.waitForFunction(() => window.asks.at(-1)?.visible === false);
  assert.ok((await page.evaluate(() => window.term)).includes('close s1'), 'leaving Dev closes the terminal socket');
  // Chat has its own terminal: the footer's Terminal floats it over the chat, its bar moves it, Dock puts it under the chat.
  const dock = page.locator('[data-slot="dev-terminal"]');
  assert.equal(await dock.count(), 0, "Dev's terminal stays in Dev");
  await page.locator('[data-sidebar="footer"], [data-slot="sidebar-footer"]').getByRole('button', { name: 'Terminal' }).click();
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  assert.equal(await dock.getAttribute('data-float'), 'true', 'Chat floats its terminal first');
  const at = await dock.boundingBox(), bar = await dock.getByText('Shell', { exact: true }).boundingBox();
  await page.mouse.move(bar.x + 4, bar.y + 4); await page.mouse.down(); await page.mouse.move(bar.x - 196, bar.y - 96, { steps: 4 }); await page.mouse.up();
  const moved = await dock.boundingBox();
  assert.ok(Math.abs(moved.x - (at.x - 200)) < 3 && Math.abs(moved.y - (at.y - 100)) < 3, 'the bar drags it: ' + JSON.stringify([at, moved]));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-terminal-float ' + (await page.screenshot()).toString('base64'));
  // Sized from its corner (the browser writes the width inline), then docked: the dock is full width again.
  await dock.evaluate((el) => { el.style.width = '400px'; });
  await dock.getByRole('button', { name: 'Dock the terminal' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="dev-terminal"]')?.dataset.float);
  const docked = await dock.boundingBox(), main = await page.locator('[data-slot="chat-main"]').boundingBox();
  assert.ok(docked.y >= main.y + main.height - 2 && docked.width > 600, 'docked under the chat: ' + JSON.stringify([main, docked]));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-terminal-docked ' + (await page.screenshot()).toString('base64'));
  // Ctrl ` hides it and shows it again, docked as left; Bento keeps its own (none open yet).
  await page.keyboard.press('Control+Backquote');
  await dock.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+Backquote');
  await page.locator('[data-slot="dev-terminal-state"]', { hasText: 'Connected' }).waitFor();
  assert.equal(await dock.getAttribute('data-float'), null, 'shown again, still docked');
  const bar2 = page.locator('[data-slot="focus-switcher"]');
  await bar2.locator('button', { hasText: /^Bento$/ }).click();
  await dock.waitFor({ state: 'detached' });
  await bar2.locator('button', { hasText: /^Chat$/ }).click();
  await dock.waitFor();
  // On Chat the Dev pane is not mounted; main naming Dev (p9 edit, p9 diff) still opens it.
  await page.evaluate(() => window.focusKey('dev'));
  await pane.waitFor();
  await bar2.locator('button[aria-pressed="true"]', { hasText: /^Dev$/ }).waitFor();
  assert.deepEqual(errors, []);
});

test('/next: Dev closes and opens the chats sidebar (button and Ctrl B), drags the editor/chat divider, keeps both over a reload', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    // The chat beside the editor is on, as a returning user left it: the pane opens with the split on its first render.
    localStorage.setItem('eh-dan-chat:dev', 'on');
    window.p9 = {
      devView: async () => ({ ok: true, files: { tabs: 1, list: 260, rest: 48 } }),
      devStill: async () => null,
      onDevFiles: () => {}, onFocus: () => {}, onToChat: () => {},
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  const open = async () => {
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Deploy check' }).or(page.locator('[data-slot="dev-focus"]')).or(page.getByRole('button', { name: 'Chats sidebar', pressed: false })).first().waitFor({ timeout: 15000 });
    if (!(await page.locator('[data-slot="dev-focus"]').count())) await page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name: 'Dev' }).click();
    await page.locator('[data-slot="chat-main"]').waitFor();
    await page.locator('[data-slot="dev-grip"]').waitFor();
  };
  await open();
  const pane = page.locator('[data-slot="dev-focus"]'), chat = page.locator('[data-slot="chat-main"]'), bar = page.locator('[data-slot="next-sidebar-surface"]');
  const widths = async () => ({ editor: Math.round((await pane.boundingBox()).width), chat: Math.round((await chat.boundingBox()).width) });
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const toggle = page.getByRole('button', { name: 'Chats sidebar' });
  // Moving to Dev closes the sidebar; its button opens it there.
  await page.getByRole('button', { name: 'Chats sidebar', pressed: false }).waitFor();
  await toggle.click();
  await bar.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true');
  const start = await widths();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-sidebar-open ' + (await page.screenshot()).toString('base64'));
  // Closed: the sidebar goes and the editor and the chat share its room.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await settle();
  const shut = await widths();
  assert.ok(shut.editor > start.editor + 50 && shut.chat > start.chat + 50, 'the editor and the chat widen: ' + JSON.stringify([start, shut]));
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-sidebar-closed ' + (await page.screenshot()).toString('base64'));
  // Opened again: back as it was.
  await toggle.click();
  await bar.waitFor();
  await settle();
  assert.deepEqual(await widths(), start, 'reopened, the widths are back');
  // The divider drags: the editor widens by the drag and the chat narrows by as much.
  const grip = await page.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip.x + grip.width / 2, grip.y + 300); await page.mouse.down(); await page.mouse.move(grip.x + grip.width / 2 + 120, grip.y + 300, { steps: 4 }); await page.mouse.up();
  await settle();
  const dragged = await widths();
  assert.ok(Math.abs(dragged.editor - start.editor - 120) <= 4 && Math.abs(start.chat - dragged.chat - 120) <= 4, 'dragged 120 right: ' + JSON.stringify([start, dragged]));
  // By keyboard: an arrow on the focused divider steps it.
  await page.locator('[data-slot="dev-grip"]').focus();
  await page.keyboard.press('ArrowLeft');
  await settle();
  assert.ok(Math.abs((await widths()).editor - (dragged.editor - 24)) <= 2, 'ArrowLeft steps it back 24');
  // Never under the chat's narrowest: a drag far right stops short of the stage's edge.
  const grip2 = await page.locator('[data-slot="dev-grip"]').boundingBox();
  await page.mouse.move(grip2.x + grip2.width / 2, grip2.y + 300); await page.mouse.down(); await page.mouse.move(1430, grip2.y + 300, { steps: 4 }); await page.mouse.up();
  await settle();
  assert.ok((await widths()).chat >= 270, 'the chat keeps its narrowest: ' + JSON.stringify(await widths()));
  await page.locator('[data-slot="dev-grip"]').focus();
  for (let i = 0; i < 12; i++) await page.keyboard.press('ArrowLeft');
  // Ctrl B closes it too (from the page, not the terminal).
  await page.locator('[data-slot="dev-tab"]').click();
  await page.keyboard.press('Control+b');
  await bar.waitFor({ state: 'detached' });
  await settle();
  const before = await widths();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT dev-sidebar-dragged ' + (await page.screenshot()).toString('base64'));
  // A reload keeps both: the sidebar closed and the editor's share of the stage.
  await open();
  await settle();
  assert.equal(await bar.count(), 0, 'the sidebar stays closed over a reload');
  const after = await widths();
  assert.ok(Math.abs(after.editor - before.editor) <= 2 && Math.abs(after.chat - before.chat) <= 2, 'the split is kept: ' + JSON.stringify([before, after]));
  await toggle.click();
  await bar.waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-next-sidebar')), 'on');
  assert.deepEqual(errors, []);
});

test('/next: Dev\'s docked terminal grows from its grip, stops at 120 px and at 70% of the window, and steps 24 px by key', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    // A desktop window with a terminal: it opens and stays empty; the grip is the dock's either way.
    window.p9 = {
      devView: async () => ({ ok: true, files: { tabs: 1, list: 260, rest: 48 } }), devStill: async () => null,
      onDevFiles: () => {}, onFocus: () => {}, onToChat: () => {},
      terminal: async (action) => (action === 'list' ? { status: 200, body: { terminals: [] } } : { status: 201, body: { terminal: 'tm1' } }),
      terminalOpen: async () => { setTimeout(() => window.relay?.('s1', { open: true }), 50); return 's1'; },
      terminalSend: () => {}, terminalClose: () => {}, onTerminal: (cb) => { window.relay = cb; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
        if (action === 'gitStatus') return { status: 200, body: { branch: 'main', ahead: 0, behind: 0, files: [] } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="focus-switcher"] button', { hasText: /^Dev$/ }).click({ timeout: 15000 });
  const pane = page.locator('[data-slot="dev-focus"]');
  await pane.waitFor({ timeout: 15000 });
  await pane.getByRole('button', { name: 'Terminal' }).click();
  const dock = page.locator('[data-slot="dev-terminal"]'), grip = dock.getByRole('separator', { name: /Resize terminal/ });
  await grip.waitFor();
  const height = async () => Math.round((await dock.boundingBox()).height);
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const pull = async (dy) => {
    const g = await grip.boundingBox(), x = g.x + 40, y = g.y + g.height / 2;
    await page.mouse.move(x, y); await page.mouse.down(); await page.mouse.move(x, y + dy, { steps: 6 }); await page.mouse.up(); await settle();
  };
  const h0 = await height();
  await pull(-100);
  assert.ok(Math.abs(await height() - (h0 + 100)) <= 2, `the dock grew 100 px: ${h0} → ${await height()}`);
  await pull(2000);
  assert.equal(await height(), 120, 'and stops at 120 px');
  await pull(-2000);
  assert.equal(await height(), Math.round(900 * 0.7), 'and at 70% of the window');
  await grip.focus(); await page.keyboard.press('ArrowDown'); await settle();
  assert.equal(await height(), Math.round(900 * 0.7) - 24, 'ArrowDown shrinks it 24 px');
  await page.keyboard.press('ArrowUp'); await settle();
  assert.equal(await height(), Math.round(900 * 0.7), 'ArrowUp grows it back');
  assert.deepEqual(errors, []);
});

test('/next: Chat closes its chats sidebar too (button, Ctrl B from the message box), one state with Dev, kept over a reload', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = {
      devView: async () => ({ ok: true, files: { tabs: 1, list: 260, rest: 48 } }),
      devStill: async () => null,
      onDevFiles: () => {}, onFocus: () => {}, onToChat: () => {},
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        return new Promise(() => {});
      } };
  }, { LIST, HISTORY });
  const focusTo = (name) => page.getByRole('group', { name: 'Focus mode' }).getByRole('button', { name }).click();
  const open = async () => {
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-slot="chat-main"]').waitFor({ timeout: 15000 });
  };
  await open();
  const chat = page.locator('[data-slot="chat-main"]'), bar = page.locator('[data-slot="next-sidebar-surface"]');
  const toggle = page.getByRole('button', { name: 'Chats sidebar' }), box = page.getByRole('textbox', { name: 'Message composer' });
  const settle = () => page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  const wide = async () => Math.round((await chat.boundingBox()).width);
  await bar.waitFor();
  assert.equal(await toggle.getAttribute('aria-pressed'), 'true', 'Chat focus has the sidebar button, pressed while open');
  await settle();
  const start = await wide();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-sidebar-open ' + (await page.screenshot()).toString('base64'));
  // The button closes it: the chat takes its room.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await settle();
  assert.ok((await wide()) > start + 100, 'the chat widens: ' + JSON.stringify([start, await wide()]));
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT chat-sidebar-closed ' + (await page.screenshot()).toString('base64'));
  // Ctrl B opens it, typed in the message box, which keeps what was typed.
  await box.click();
  await box.fill('half a thought');
  await page.keyboard.press('Control+b');
  await bar.waitFor();
  await settle();
  assert.equal(await wide(), start, 'reopened, the chat is back to its width');
  assert.equal(await box.inputValue(), 'half a thought');
  // Closed in Chat is closed in Dev, and opened in Dev is open in Chat.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await focusTo('Dev');
  await page.locator('[data-slot="dev-focus"]').waitFor();
  assert.equal(await bar.count(), 0, 'closed in Chat, closed in Dev');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  await toggle.click();
  await bar.waitFor();
  await focusTo('Chat');
  await page.locator('[data-slot="dev-focus"]').waitFor({ state: 'detached' });
  assert.equal(await bar.count(), 1, 'opened in Dev, open in Chat');
  // A reload keeps it closed.
  await toggle.click();
  await bar.waitFor({ state: 'detached' });
  await open();
  await settle();
  assert.equal(await bar.count(), 0, 'the sidebar stays closed over a reload');
  assert.equal(await toggle.getAttribute('aria-pressed'), 'false');
  assert.deepEqual(errors, []);
});

test('/next: the chats are one list, pinned first, then the newest message; a turn starting or ending moves nothing', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const P = '44444444-4444-4444-8444-444444444444', X = '55555555-5555-4555-8555-555555555555', Y = '66666666-6666-4666-8666-666666666666';
  const list = [
    { id: P, provider: 'claude', title: 'Pinned chat', folder: '/w', project: 'p1', created: T0 - 9e6, used: T0 - 9e6, said: T0 - 9e6, state: 'idle', pinned: true },
    { id: X, provider: 'codex', title: 'Older message', folder: '/w', project: 'p1', created: T0 - 9000, used: T0 - 1000, said: T0 - 5000, raised: T0 - 1000, state: 'idle' },
    { id: Y, provider: 'claude', title: 'Newer message', folder: '/w', project: 'p1', created: T0 - 9000, used: T0 - 2000, said: T0 - 2000, state: 'idle' },
  ];
  const projects = Array.from({ length: 12 }, (_, i) => ({ id: 'p' + (i + 1), name: 'Project ' + (i + 1), folder: '/w' + i }));
  await page.addInitScript(({ list, projects }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      return new Promise(() => {});
    } };
  }, { list, projects });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const titles = () => page.locator('[data-slot="sidebar-nav"] [data-slot="thread-title"]').allInnerTexts();
  const rowOf = title => page.locator('[data-slot="sidebar-thread-card"]', { hasText: title });
  await rowOf('Older message').waitFor({ timeout: 15000 });
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer message', 'Older message'], 'pinned first, then the newer message; a later turn end does not count');
  assert.equal(await page.locator('[data-slot="sidebar-nav"]').getByText(/^(Working|Settled)$/).count(), 0, 'no Working or Settled sections');
  // Another chat's message starts a turn in the older chat: its row shows Working in its place.
  await page.evaluate(e => window.push(...e), [ev(9, X, 'user', { text: 'from the lead', from: Y, fromTitle: 'Newer message' })]);
  await rowOf('Older message').getByText(/^Working/).waitFor();
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer message', 'Older message'], 'a turn starting moves nothing');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT one-list-working ' + (await page.screenshot()).toString('base64'));
  await page.evaluate(e => window.push(...e), [ev(10, X, 'turn-end', { stopReason: 'end_turn' })]);
  await rowOf('Older message').getByText(/^Working/).waitFor({ state: 'detached' });
  assert.deepEqual(await titles(), ['Pinned chat', 'Newer message', 'Older message'], 'a turn ending moves nothing');
  // The user's own message moves it up, under the pinned chat.
  await page.evaluate(e => window.push(...e), [ev(11, X, 'user', { text: 'my own message' })]);
  await page.waitForFunction(() => [...document.querySelectorAll('[data-slot="sidebar-nav"] [data-slot="thread-title"]')].map(e => e.textContent).join() === 'Pinned chat,Older message,Newer message');
  assert.deepEqual(errors, []);
});

test('/next: the projects menu shows all 12 projects in a tall window and scrolls only once it would pass the bottom of a short one', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const projects = Array.from({ length: 12 }, (_, i) => ({ id: 'p' + (i + 1), name: 'Project ' + (i + 1), folder: '/w' + i }));
  await page.addInitScript(({ LIST, projects }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      return new Promise(() => {});
    } };
  }, { LIST, projects });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const list = page.locator('[data-slot="project-switcher-popover"] [data-slot="command-list"]');
  // Measured once the menu's open animation (a slide and a zoom) has finished.
  const measure = () => list.evaluate(async e => {
    const pop = e.closest('[data-slot="project-switcher-popover"]'), frame = () => new Promise(r => requestAnimationFrame(r));
    for (let last = NaN; ; last = e.getBoundingClientRect().bottom) {
      await frame();
      if (!pop.getAnimations({ subtree: true }).some(a => a.playState === 'running') && e.getBoundingClientRect().bottom === last) break;
    }
    return { scroll: e.scrollHeight, client: e.clientHeight, bottom: e.getBoundingClientRect().bottom };
  });
  // A tall window: every project shows, no scrollbar, inside the window.
  await page.getByRole('button', { name: 'Switch project' }).click({ timeout: 15000 });
  await page.getByRole('option', { name: 'Project 12', exact: true }).waitFor();
  let box = await measure();
  assert.ok(box.scroll <= box.client + 1, 'all 12 projects show without a scrollbar: ' + JSON.stringify(box));
  assert.ok(box.bottom <= 900, 'inside the window: ' + JSON.stringify(box));
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT one-list-projects ' + (await page.screenshot()).toString('base64')); }
  // A short window: the list scrolls and still ends inside the window, and the last project is reachable.
  await page.keyboard.press('Escape');
  await page.setViewportSize({ width: 1440, height: 400 });
  await page.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name: 'Project 1', exact: true }).waitFor();
  box = await measure();
  assert.ok(box.scroll > box.client, 'the list scrolls: ' + JSON.stringify(box));
  assert.ok(box.bottom <= 400, 'it ends inside the window: ' + JSON.stringify(box));
  await page.getByRole('option', { name: 'Project 12', exact: true }).scrollIntoViewIfNeeded();
  assert.ok(await page.getByRole('option', { name: 'Project 12', exact: true }).isVisible(), 'the last project is reached by scrolling');
  assert.deepEqual(errors, []);
});

test('live store: a turn that ends off screen leaves its unseen mark until the chat is on screen, an error marks it failed', async (t) => {
  const b = bridge();
  const store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  let s = await until(store, s => s.activeChatId === A && s.chats.find(c => c.id === A)?.messages.length);
  const mark = (s, id) => s.chats.find(c => c.id === id).unseen;
  assert.equal(mark(s, B), null, 'no mark before any turn ends');
  b.push(ev(9, B, 'turn-end', { stopReason: 'end_turn' }), ev(10, A, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => mark(s, B) === 'done');
  assert.equal(mark(s, A), null, 'the open chat in Chat focus is seen as its turn ends');
  store.setFocus('dev');
  b.push(ev(11, A, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => mark(s, A) === 'done');
  store.setFocus('chat');
  s = await until(store, s => mark(s, A) === null);
  assert.equal(mark(s, B), 'done', 'back in Chat focus, only the open chat is seen');
  store.selectChat(B);
  s = await until(store, s => mark(s, B) === null);
  b.push(ev(12, A, 'error', { message: 'agent crashed' }));
  s = await until(store, s => mark(s, A) === 'failed');
  // The turn-end after the error keeps failed (it outranks done); B's later mark shows A's turn-end was read first.
  store.setFocus('dev');
  b.push(ev(13, A, 'turn-end', { stopReason: 'end_turn' }), ev(14, B, 'turn-end', { stopReason: 'end_turn' }));
  s = await until(store, s => mark(s, B) === 'done');
  assert.equal(mark(s, A), 'failed', 'a turn-end does not wipe the failed mark');
});

test('/next: the bell counts what waits, Ctrl+Shift+N opens the Notification Center, a notice waits there until dismissed, a row opens its chat', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const D = '44444444-4444-4444-8444-444444444444', errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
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
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST: [...LIST, { id: D, provider: 'codex', title: 'Lint run', folder: '/w', project: null, created: T0, used: T0 + 7000, state: 'idle' }], HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]');
  const pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  assert.equal(await bell.getAttribute('aria-label'), 'Notification Center', 'nothing counted yet');
  await page.keyboard.press('Control+Shift+KeyN');
  await center.getByText('Nothing waiting on you.').waitFor();
  await page.keyboard.press('Control+Shift+KeyN');
  await center.waitFor({ state: 'detached' });
  // B finishes off screen; D fails off screen; A (open) asks for an approval; a refused pull's notice (not done) is kept.
  await page.evaluate(e => window.push(...e), [ev(9, B, 'turn-end', { stopReason: 'end_turn' }),
    ev(10, A, 'approval', { request: 'r9', toolCall: { title: 'Run tests' }, options: [{ optionId: 'y', name: 'Allow', kind: 'allow_once' }] }),
    ev(11, D, 'error', { message: 'agent crashed' }), ev(12, D, 'turn-end', { stopReason: 'end_turn' })]);
  await page.locator('[data-slot="bell"][aria-label="Notification Center (3)"]').waitFor();
  await pull.click();
  await page.locator('[data-slot="toast"][data-type="warning"]').waitFor();
  await page.locator('[data-slot="bell"][aria-label="Notification Center (4)"]').waitFor();
  assert.match(await bell.getAttribute('title'), /^Notification Center \(4\) · Ctrl Shift N$/);
  await bell.click();
  const chats = center.locator('[data-slot="center-chat"]'), kept = center.locator('[data-slot="center-notice"]');
  await kept.waitFor();
  assert.deepEqual(await chats.allInnerTexts(), ['Claude needs you\nDeploy check', 'Codex failed\nLint run', 'Codex finished\nOld chat'], 'chats that need you first, then failed, then finished ones');
  assert.equal(await kept.getAttribute('data-level'), 'warn');
  assert.match(await kept.innerText(), /\ngit · just now$/, 'the notice keeps its kind, and when it was said');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT center ' + (await page.screenshot()).toString('base64')); }
  await kept.getByRole('button', { name: 'Dismiss' }).click();
  await kept.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center (3)"]').waitFor();
  await chats.filter({ hasText: 'Codex finished' }).click();
  await center.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center (2)"]').waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next: P9\'s own events are notices kept in the bell: a chat it stopped for idle time or memory, near its memory limit, restarting, not answering and back up', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The live poll as the daemon answers it: its boot on every reply; window.push(events, extra) adds one reply's fields
  // (closing, memory), window.boot is the daemon now running, window.fail(n) refuses the next n polls.
  await page.addInitScript(({ LIST, HISTORY }) => {
    let queue = [], extra = null, fail = 0, wake = null;
    window.boot = 1;
    window.push = (e = [], x = {}) => { queue.push(...e); extra = x; wake?.(); };
    window.fail = n => { fail = n; wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!fail && !queue.length && !extra) await new Promise(r => { wake = r; });
        if (fail) { fail -= 1; return { status: 503, body: { error: 'daemon-unavailable' } }; }
        const events = queue.splice(0), x = extra; extra = null;
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)), boot: window.boot, ...x } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  const toast = text => page.locator('[data-slot="toast"]', { hasText: text }).first().waitFor();
  // A Claude chat stopped for idle time, a Codex one for memory, an archived one (done with: nothing said), and the memory notice.
  const MEM = { at: Date.now(), kind: 'memory', level: 'warn', txt: 'P9 is near its memory limit: it uses 6.6 GB of its 8.0 GB memory cap.' };
  await page.evaluate(([e, x]) => window.push(e, x), [[ev(9, A, 'stopped', { result: 'stopped', by: 'idle', minutes: 61 }),
    ev(10, B, 'stopped', { result: 'stopped', by: 'memory' }), ev(11, C, 'stopped', { result: 'stopped', by: 'idle', minutes: 61 }),
    // A macro's end: finished and failed, each said once and kept.
    ev(12, A, 'macro', { run: { id: 'r1', macro: 'm1', name: 'Build', state: 'failed', code: 2 } }), ev(13, A, 'macro', { run: { id: 'r2', macro: 'm2', name: 'Lint', state: 'exited' } })], { health: { working: MEM } }]);
  await toast('Claude chat “Deploy check” stopped after 61 minutes unused');
  await toast('Codex chat “Old chat” stopped to free memory');
  await toast('P9 is near its memory limit');
  await toast('Build failed with exit code 2');
  await toast('Lint finished');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT notices-stopped ' + (await page.screenshot()).toString('base64')); }
  // Going down: said once, and the failed polls after it say nothing more; the new daemon's first reply says it is back.
  await page.evaluate(() => window.push([], { closing: true }));
  await toast('P9 is restarting or shutting down');
  await page.evaluate(() => { window.boot = 2; window.fail(3); window.push([]); });
  await toast('P9 restarted and is back up.');
  // Not answering with no word first (a crash): said on the second failed poll, then back on the same daemon.
  await page.evaluate(() => window.fail(3));
  await toast('P9 stopped answering');
  await page.evaluate(() => window.push([]));
  await toast('P9 is answering again.');
  const center = page.locator('[data-slot="notification-center"]'), kept = center.locator('[data-slot="center-notice"]');
  await page.locator('[data-slot="bell"]').click();
  await kept.first().waitFor();
  // L88: P9 down, closing and back are one reading: the newest replaces the one before, so the bell keeps only where it is now.
  assert.deepEqual((await kept.allInnerTexts()).sort(), [
    'Claude chat “Deploy check” stopped after 61 minutes unused, to free its agent. A message resumes it.\nchat stopped · just now',
    'Codex chat “Old chat” stopped to free memory: P9 is near its memory limit. A message resumes it.\nchat stopped · just now',
    MEM.txt + '\nmemory · just now',
    'Build failed with exit code 2\nmacro · just now',
    'Lint finished\nmacro · just now',
    'P9 is answering again.\nP9 · just now'].sort(), 'each said once and kept in the bell, P9\'s own state only as it is now; the archived chat says nothing');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT notices-center ' + (await page.screenshot()).toString('base64')); }
  assert.deepEqual(errors, []);
});

test('/next: P9\'s health readings are notices said once each way: total memory at the cap, P9 answering slowly, and back to normal; a back notice the window never heard go wrong says nothing; P9\'s own failures too', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The live poll as the daemon answers it: window.health rides on every reply, as the daemon's does; window.poll() answers once more.
  await page.addInitScript(({ LIST, HISTORY }) => {
    let wake = null, more = 0;
    window.health = { working: { at: 1, kind: 'memory', level: 'ok', txt: 'P9\'s memory in use is back under its limit: 1.0 GB of 8.0 GB.' } };
    window.poll = () => { more += 1; wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!more) await new Promise(r => { wake = r; });
        more -= 1;
        return { status: 200, body: { events: [], cursor: body.after, boot: 1, health: window.health } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  const toasts = page.locator('[data-slot="toast"]'), toast = text => toasts.filter({ hasText: text }).first().waitFor();
  const NOW = Date.now(), MIN = 60000;
  const TOTAL = { at: NOW - 3 * MIN, restart: true, kind: 'memory', level: 'warn', txt: 'P9\'s total memory is at its limit: 8.1 GB of 8.1 GB, 5.0 GB of it file cache the system can free. P9 slows down while it frees it. If P9 feels slow, stop chats you are not using or restart P9 (Settings > Maintenance > Restart daemon).' };
  const SLOW = { at: NOW - 2 * MIN, restart: true, kind: 'P9', level: 'warn', txt: 'P9 is answering slowly: it fell up to 5.2 s behind. Screens and chats lag. Stop chats you are not using; if it goes on, restart P9 (Settings > Maintenance > Restart daemon).' };
  const FAILED = { at: NOW - 2 * MIN, restart: true, kind: 'P9', level: 'bad', txt: 'P9 could not save part of a chat (database or disk is full), so chat history may have gaps. Check the disk has free space, then restart P9 (Settings > Maintenance > Restart daemon).' };
  // The stale back notice on the first replies: this window never heard memory go wrong, so nothing is said.
  await page.evaluate(() => { window.poll(); window.poll(); });
  await page.waitForTimeout(500);
  assert.equal(await toasts.count(), 0, 'a back notice alone says nothing');
  // Both go wrong; three more replies carry the same notices: each is said once.
  // A failure P9 only logged (failures.mjs: a chat event not saved) rides the same way, said once.
  await page.evaluate(([a, b, c]) => { window.health = { ...window.health, total: a, loop: b, ledger: c }; window.poll(); window.poll(); window.poll(); }, [TOTAL, SLOW, FAILED]);
  await toast('P9\'s total memory is at its limit');
  await toast('P9 is answering slowly');
  await toast('P9 could not save part of a chat');
  await page.waitForTimeout(500);
  assert.deepEqual([await toasts.filter({ hasText: 'total memory is at' }).count(), await toasts.filter({ hasText: 'answering slowly' }).count(), await toasts.filter({ hasText: 'could not save' }).count()], [1, 1, 1], 'once each, not on every reply');
  if (!process.env.GITHUB_ACTIONS) {
    console.log('P9_SHOT health-desktop ' + (await page.screenshot()).toString('base64'));
    await page.setViewportSize({ width: 390, height: 844 });
    await page.waitForTimeout(400);
    console.log('P9_SHOT health-phone ' + (await page.screenshot()).toString('base64'));
    await page.setViewportSize({ width: 1440, height: 900 });
  }
  // Back to normal: once each.
  await page.evaluate(() => { window.health = { ...window.health, total: { at: Date.now(), kind: 'memory', level: 'ok', txt: 'P9\'s total memory is back under its limit: 3.9 GB of 8.1 GB.' }, loop: { at: Date.now() + 1, kind: 'P9', level: 'ok', txt: 'P9 is answering at normal speed again.' } }; window.poll(); window.poll(); });
  await toast('P9\'s total memory is back under its limit');
  await toast('P9 is answering at normal speed again.');
  const kept = page.locator('[data-slot="notification-center"] [data-slot="center-notice"]');
  await page.locator('[data-slot="bell"]').click();
  await kept.first().waitFor();
  // A reading's return replaces its warning in the bell; each row says how long ago it happened.
  assert.deepEqual((await kept.allInnerTexts()).sort(), [FAILED.txt + '\nP9 · 2m ago',
    'P9\'s total memory is back under its limit: 3.9 GB of 8.1 GB.\nmemory · just now', 'P9 is answering at normal speed again.\nP9 · just now'].sort(), 'each kept once in the bell, the newer of one reading replacing the older; the stale back notice is not');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT bell-times-center ' + (await page.screenshot()).toString('base64')); }
  // A notice that asks for a restart opens with its time and a Restart P9 button, which runs Settings' restart.
  await page.evaluate(() => { window.restarts = 0; window.p9.restartService = async () => (window.restarts += 1, { restarted: true }); });
  await kept.filter({ hasText: 'could not save' }).locator('[data-slot="center-notice-open"]').click();
  const win = page.locator('[data-slot="alert-window"]');
  assert.match(await win.locator('[data-slot="alert-when"]').innerText(), /\(2m ago\)$/);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT bell-restart-window ' + (await page.screenshot()).toString('base64')); }
  await win.getByRole('button', { name: 'Restart P9' }).click();
  await toast('P9 restarted.');
  assert.equal(await page.evaluate(() => window.restarts), 1);
  // A back notice asks for nothing: no Restart P9 in its window.
  await page.locator('[data-slot="bell"]').click();
  await kept.filter({ hasText: 'normal speed again' }).locator('[data-slot="center-notice-open"]').click();
  await win.getByText('just now').waitFor();
  assert.equal(await win.getByRole('button', { name: 'Restart P9' }).count(), 0);
    assert.deepEqual(errors, []);
});

test('/next: a notice opens its one-notice window from its toast or its row in the center; Back and Dismiss return to the center', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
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
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]'), win = page.locator('[data-slot="alert-window"]');
  const pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  await pull.click();
  const toast = page.locator('[data-slot="toast"][data-type="warning"]');
  await toast.locator('[data-slot="toast-action"]', { hasText: 'Open' }).click();
  await win.waitFor();
  assert.equal(await win.getByRole('heading').innerText(), 'git', 'the kind is the title');
  assert.equal(await win.getAttribute('data-level'), 'warn');
  await win.getByText('The pull step failed: not possible to fast-forward').waitFor();
  assert.equal(await win.getByRole('button', { name: 'Back' }).count(), 0, 'opened from its toast: nothing to go back to');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT alert ' + (await page.screenshot()).toString('base64')); }
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center (1)"]').waitFor(); // closing is not dismissing
  await bell.click();
  await center.locator('[data-slot="center-notice-open"]').click();
  await center.waitFor({ state: 'detached' });
  await win.getByRole('button', { name: 'Back' }).click();
  await win.waitFor({ state: 'detached' });
  await center.locator('[data-slot="center-notice-open"]').click();
  await win.getByRole('button', { name: 'Dismiss' }).click();
  await win.waitFor({ state: 'detached' });
  await center.getByText('Nothing waiting on you.').waitFor();
  assert.equal(await bell.getAttribute('aria-label'), 'Notification Center', 'dismissed from its window, it leaves the center');
  assert.deepEqual(errors, []);
});

test('/next: a press on the toast stack does not close an open dialog', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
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
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const center = page.locator('[data-slot="notification-center"]'), pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  await pull.click();
  const toast = page.locator('[data-slot="toast"][data-type="warning"]');
  await toast.waitFor();
  await page.locator('[data-slot="bell"]').click(); // the dialog opens after the toast is up
  await center.waitFor();
  await page.waitForTimeout(300);
  await toast.locator('[data-slot="toast-close"]').click({ force: true });
  await toast.waitFor({ state: 'detached' });
  await page.waitForTimeout(400); // a close would have started by now
  assert.equal(await center.count(), 1, 'the center stays open');
  assert.equal(await center.getAttribute('data-closed'), null, 'and is not closing');
  assert.deepEqual(errors, []);
});

test('/next: a toast raised before Settings opened is on top of it, and a plain click on its Open opens its notice', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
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
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  // A notice raised, then Settings opened over it: the toast is still what a
  // person's click at its middle hits, and a plain click on its Open (no force) opens its notice over Settings.
  const pull = page.locator('[data-slot="git-go"]').filter({ hasText: 'Pull' });
  await pull.waitFor({ timeout: 15000 });
  await pull.click();
  const toast = page.locator('[data-slot="toast"][data-type="warning"]');
  await toast.waitFor();
  const title = (await toast.locator('[data-slot="toast-title"]').textContent()).trim();
  await toast.hover();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.waitFor({ timeout: 15000 });
  await page.waitForTimeout(400); // the window's fade-in done, so the hit test reads the screen as drawn
  await toast.hover(); // opening Settings moved the pointer off it: hover again so its timer holds until the click
  assert.equal(await toast.evaluate((el) => { const r = el.getBoundingClientRect(); return el.contains(document.elementFromPoint(r.x + r.width / 2, r.y + r.height / 2)); }), true, 'the toast is on top of Settings');
  await toast.locator('[data-slot="toast-action"]', { hasText: 'Open' }).click({ timeout: 5000 });
  const notice = page.locator('[data-slot="alert-window"]');
  await notice.waitFor({ timeout: 5000 });
  assert.ok((await notice.textContent()).includes(title), 'its notice opens: ' + title);
  assert.deepEqual(errors, []);
});

test('/next: Ctrl+K opens the command list: its commands with their keys, then the open chats; typing narrows it, Enter runs the row', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  const box = page.getByRole('combobox', { name: 'Search commands and chats' }), rows = page.locator('[data-slot="command-item"]');
  const labels = async () => (await rows.locator('span.truncate').allInnerTexts());
  await page.keyboard.press('Control+KeyK');
  await box.waitFor();
  const all = await labels();
  assert.deepEqual(all.slice(0, 12), ['Notification Center', 'Chats sidebar', 'Chat Focus', 'Dev Focus', 'Bento', 'Settings', 'Usage', 'Stop all sessions', 'Toggle files pane', 'Browse files', 'Toggle chat split', 'Reload window'],
    'the commands first (each focus mode, as none is switched off); of Maintenance only Reload window, as the page has no desktop calls');
  assert.deepEqual(all.slice(12).sort(), ['Deploy check', 'Old chat'], 'then the open chats, no archived one, no Anymouse and no New chat rows before the agents answer');
  assert.equal(await rows.first().locator('[data-slot="command-shortcut"]').innerText(), 'Ctrl Shift N', 'a command shows its key');
  assert.ok(!all.includes('Command list'), 'Ctrl+K itself is not a row');
  await box.fill('old');
  await page.waitForFunction(() => document.querySelectorAll('[data-slot="command-item"]').length === 1);
  assert.match(await rows.first().innerText(), /Old chat[\s\S]*No project · /, 'a chat row says where it lives and when');
  if (!process.env.GITHUB_ACTIONS) { await box.fill(''); await page.waitForTimeout(500); console.log('P9_SHOT commands ' + (await page.screenshot()).toString('base64')); await box.fill('old'); }
  await page.keyboard.press('Enter');
  await box.waitFor({ state: 'detached' });
  await page.locator('[data-active="true"]').filter({ hasText: 'Old chat' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+KeyK');
  await box.fill('zzz');
  await page.getByText('Nothing matches.').waitFor();
  await box.fill('settings');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="settings-window"]').waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="settings-window"]').waitFor({ state: 'detached' });
  await page.keyboard.press('Control+KeyK');
  await box.waitFor();
  await page.keyboard.press('Control+KeyK');
  await box.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+KeyK');
  await box.fill('notification');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="notification-center"]').waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape');
  // Toggle files pane: Files counts as open only while the side cards show it.
  const files = page.locator('[data-slot="files-panel"]'), filesRow = async () => { await page.keyboard.press('Control+KeyK'); await box.fill('files pane'); await page.keyboard.press('Enter'); await box.waitFor({ state: 'detached' }); };
  // Browse files, before Files was ever opened (its code still loading): Files opens with its search box ready to type in.
  await page.keyboard.press('Control+KeyK'); await box.fill('browse files'); await page.keyboard.press('Enter');
  await files.waitFor({ timeout: 5000 });
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Search files', null, { timeout: 5000 });
  await filesRow();
  await files.waitFor({ state: 'hidden' });
  await filesRow();
  await files.waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Toggle side cards' }).click();
  await files.waitFor({ state: 'hidden' });
  await filesRow();
  await files.waitFor({ timeout: 5000 });
  await filesRow();
  await files.waitFor({ state: 'hidden' });
  // Toggle chat split: the other chat opens in a right pane, and the row closes it again.
  const right = page.locator('[data-slot="split-pane"] [data-slot="chat-main"]'), splitRow = async () => { await page.keyboard.press('Control+KeyK'); await box.fill('chat split'); await page.keyboard.press('Enter'); await box.waitFor({ state: 'detached' }); };
  await splitRow();
  await right.waitFor({ timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT commands-split ' + (await page.screenshot()).toString('base64')); }
  await splitRow();
  await right.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: Ctrl+K starts a chat on each agent, runs this chat\'s macros and the Maintenance fixes; Stop all sessions opens Settings at Sessions, whose Stop all asks once, stops every session and keeps Persistent', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.calls = []; window.modes = []; window.restarts = 0; window.stopAnswer = { status: 409, body: { error: 'stop-all-running' } };
    window.p9 = {
      lifecycle: async (action, body) => { window.modes.push([action, body]); return { ok: true }; },
      restartService: async () => { window.restarts++; return { restarted: true }; },
      chat: async (action, body) => {
        window.calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude Code', short: 'Claude', modes: [] }, { id: 'codex', name: 'Codex CLI', short: 'Codex', modes: [] }] } };
        if (action === 'macros') return { status: 200, body: { macros: body.id === 'p1' ? [{ id: 'm1', rev: 1, name: 'Run tests', kind: 'command', command: 'pnpm t' }] : [] } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
        if (action === 'runMacro') return { status: 201, body: { run: { id: 'r1', macro: 'm1', state: 'running', started: Date.now() } } };
        if (action === 'newChatDefaults') return { status: 200, body: {} };
        if (action === 'create') return { status: 500, body: { error: 'test-stops-here' } };
        if (action === 'stopAll') return window.stopAnswer;
        return new Promise(() => {});
      },
    };
  }, { LIST, HISTORY: [...HISTORY, ev(9, A, 'restart-request', { reason: 'a new MCP tool' })] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.modes.length === 1);
  assert.deepEqual(await page.evaluate(() => window.modes), [['mode', { persistent: true }]], 'the desktop is told the mode at the start: Persistent when never chosen');
  const box = page.getByRole('combobox', { name: 'Search commands and chats' }), rows = page.locator('[data-slot="command-item"]');
  const run = async (q, label) => {
    await page.keyboard.press('Control+KeyK'); await box.fill(q);
    const row = rows.filter({ hasText: label }); await row.first().waitFor({ timeout: 5000 });
    return row;
  };
  // The chat's macros come with its card's read; the agents with GET /agents.
  await (await run('deploy', 'Deploy check')).first().click();
  // An agent's restart request: its notice has Restart P9 (pressed below, after Ctrl K's own restart).
  const asked = page.locator('[data-slot="chat-notice"]', { hasText: 'The agent asks you to restart P9: a new MCP tool' });
  await asked.waitFor({ timeout: 5000 });
  const macro = await run('run tests', 'Run tests');
  assert.equal(await macro.locator('[data-slot="command-shortcut"]').innerText(), 'Macro', 'a macro row says it is one');
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'runMacro'));
  assert.deepEqual(await page.evaluate(() => { const { op, ...b } = window.calls.find(([a]) => a === 'runMacro')[1]; return b; }),
    { id: '11111111-1111-4111-8111-111111111111', macro: 'm1', rev: 1, trigger: 'click' }, 'the row runs the macro as the card\'s Run does');
  await page.keyboard.press('Control+KeyK'); await box.fill('new');
  await rows.filter({ hasText: 'New Codex chat' }).waitFor({ timeout: 5000 });
  assert.deepEqual(await rows.locator('span.truncate').allInnerTexts(), ['New Claude chat', 'New Codex chat'], 'a New chat row for each agent this computer has');
  await rows.filter({ hasText: 'New Codex chat' }).click();
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'create'));
  assert.equal(await page.evaluate(() => window.calls.find(([a]) => a === 'create')[1].provider), 'codex', 'it starts on that agent');
  assert.equal(await page.evaluate(() => window.calls.find(([a]) => a === 'create')[1].project), undefined, 'All projects is picked: no project, as New chat');
  await (await run('restart', 'Restart daemon')).first().click();
  await page.waitForFunction(() => window.restarts === 1);
  await page.locator('[data-slot="toast"]').filter({ hasText: 'P9 restarted.' }).waitFor({ timeout: 5000 });
  await asked.getByRole('button', { name: 'Restart P9' }).click();
  await page.waitForFunction(() => window.restarts === 2);
  // Sessions in Settings → General, from Ctrl K; no Stop all button in the top bar.
  assert.equal(await page.getByRole('button', { name: 'Stop all', exact: true }).count(), 0, 'no Stop all in the top bar');
  const dlg = page.locator('[data-slot="settings-window"] [data-slot="session-controls"]');
  await (await run('stop all', 'Stop all sessions')).first().click();
  await dlg.waitFor();
  await page.waitForTimeout(200);
  assert.ok(await dlg.evaluate(el => { const a = el.getBoundingClientRect(), b = el.closest('section').getBoundingClientRect(); return a.top >= b.top - 1 && a.top < b.bottom; }), 'Sessions is scrolled into view');
  for (const c of ['Close Window', 'Quit UI', 'Stop session']) await dlg.getByText(c, { exact: true }).waitFor();
  await dlg.getByText('Persistent is the default.').waitFor();
  await dlg.getByRole('checkbox', { name: 'Persistent' }).click();
  await dlg.getByText('Dies with app is on.').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.modes.at(-1), localStorage.getItem('p9-session-mode')]), [['mode', { persistent: false }], 'dies-with-app'],
    'Persistent off is kept under the old screen\'s key and told to the desktop');
  await dlg.getByRole('button', { name: 'Stop all', exact: true }).click();
  await dlg.getByText('Stop every agent, script and terminal P9 started?').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT session-controls ' + (await page.screenshot()).toString('base64')); }
  await dlg.getByRole('button', { name: 'Keep running' }).click();
  assert.equal(await page.evaluate(() => window.calls.some(([a]) => a === 'stopAll')), false, 'Keep running stops nothing');
  await dlg.getByRole('button', { name: 'Stop all', exact: true }).click();
  await dlg.getByRole('button', { name: 'Stop sessions' }).click();
  await page.waitForFunction(() => window.calls.some(([a]) => a === 'stopAll'));
  await page.locator('[data-slot="toast"]').filter({ hasText: 'Stop all did not finish (stop-all-running).' }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' });
  // Again from Ctrl K; an answered Stop all says nothing more, and the choice stays.
  await page.evaluate(() => { window.stopAnswer = { status: 200, body: { ok: true } }; });
  await (await run('stop all', 'Stop all sessions')).first().click();
  await dlg.getByText('Dies with app is on.').waitFor();
  await dlg.getByRole('button', { name: 'Stop all', exact: true }).click();
  await dlg.getByRole('button', { name: 'Stop sessions' }).click();
  await page.waitForFunction(() => window.calls.filter(([a]) => a === 'stopAll').length === 2);
  await page.keyboard.press('Escape'); await dlg.waitFor({ state: 'detached' });
  // No desktop lifecycle (a phone or browser): no Persistent switch.
  await page.evaluate(() => { delete window.p9.lifecycle; });
  await (await run('stop all', 'Stop all sessions')).first().click();
  await dlg.waitFor();
  assert.equal(await dlg.getByRole('checkbox', { name: 'Persistent' }).count(), 0, 'no Persistent box where nothing can hold the mode');
  assert.deepEqual(errors, []);
});

test('/next: the Git rows in Ctrl+K: only the ones the branch allows; a row opens the side cards and runs as the Git card\'s menu does', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // 1280: the side cards start closed, so a row has to open them.
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 0, stamp: 's1', files: [{ path: 'a.txt', xy: ' M' }] };
    let cur = ST, n = 0;
    window.sent = []; window.reads = 0;
    const ANSWERS = [
      () => ({ status: 200, body: { git: (cur = { ...ST, files: [], ahead: 1, head: 'def5678' }) } }),
      () => ({ status: 409, body: { error: 'confirm-push', ref: 'main', remote: 'origin', label: 'git@example.com:o/r.git', isDefault: true, token: 't1' } }),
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
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.reads > 0, null, { timeout: 15000 });
  const box = page.getByRole('combobox', { name: 'Search commands and chats' }), rows = page.locator('[data-slot="command-item"]');
  const gitRows = async () => { if (!(await box.isVisible())) await page.keyboard.press('Control+KeyK'); await box.waitFor({ timeout: 5000 }).catch(() => { throw new Error('no list; page errors: ' + JSON.stringify(errors)); }); await box.fill('git:'); await page.waitForTimeout(200); return rows.locator('span.truncate').allInnerTexts(); };
  // Wait for the rows (the status read and git-state.mjs both arrive after the page).
  let first = [];
  for (let i = 0; i < 20 && !first.length; i++) { first = await gitRows(); if (!first.length) { await page.keyboard.press('Escape'); await box.waitFor({ state: 'detached' }); await page.waitForTimeout(250); } }
  assert.ok(first.includes('Git: Commit…') && first.includes('Git: Pull'), 'Commit and Pull with a changed file: ' + JSON.stringify(first));
  assert.ok(!first.includes('Git: Push'), 'no Push row when everything is pushed');
  assert.equal(await rows.first().locator('[data-slot="command-shortcut"]').innerText(), 'Git', 'a Git row says Git');
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 0, 'the side cards are closed at 1280');
  await box.fill('git: commit');
  await page.keyboard.press('Enter');
  const dlg = page.locator('[data-slot="git-commit"]');
  await dlg.waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-slot="right-panel-column"]').count(), 1, 'the row opened the side cards');
  await dlg.locator('textarea').fill('From the list');
  await dlg.locator('[data-slot="git-commit-ok"]').click();
  await dlg.waitFor({ state: 'detached', timeout: 5000 });
  assert.equal((await page.evaluate(() => window.sent))[0].message, 'From the list', 'the commit the card sends');
  const after = await gitRows();
  assert.ok(after.includes('Git: Push') && !after.includes('Git: Commit…'), 'Push once a commit waits, no Commit with nothing changed: ' + JSON.stringify(after));
  await box.fill('git: push');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="git-push-ask"]').waitFor({ timeout: 5000 });
  assert.equal((await page.evaluate(() => window.sent))[1].action, 'push', 'the push asks first, as from the card');
  assert.deepEqual(errors, []);
});

test('/next: the waiting folder in the bell: new items need you, old ones wait, the review window saves and skips', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const ST = { root: '/w', branch: 'main', isDefault: true, defaultBranch: 'main', head: 'abc1234', remote: 'origin', upstream: 'origin/main', upRemote: 'origin', upBranch: 'main',
      ahead: 0, behind: 1, stamp: 's1', files: [] };
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); wake?.(); };
    let waits = [{ name: 'old.md', title: 'Pick a port', project: '', age: '2 d', hash: 'h0', content: 'Q1: which port?\nA.' }];
    window.setQueue = q => { waits = q; };
    window.answers = []; let refuse = 1;
    window.p9 = { waits: () => waits, mission: async (action, body) => {
      if (action === 'overview') return { status: 200, body: { waiting: '/w/_inbox', queue: waits } };
      if (action === 'answer') { window.answers.push(body); if (refuse-- > 0) return { status: 409, body: { error: 'changed' } }; waits = waits.filter(q => q.name !== body.name); return { status: 200, body: {} }; }
      return new Promise(() => {});
    }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      if (action === 'gitStatus') return { status: 200, body: ST };
      if (action === 'macros') return { status: 200, body: { macros: [] } };
      if (action === 'macroRuns') return { status: 200, body: { runs: [] } };
      if (action === 'chatFolder') return { status: 200, body: { folder: '/w', branch: 'main', cursor: 8 } };
      if (action === 'gitAct') return { status: 409, body: { error: 'step-failed', step: 'pull', output: 'not possible to fast-forward' } };
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const bell = page.locator('[data-slot="bell"]'), center = page.locator('[data-slot="notification-center"]'), win = page.locator('[data-slot="review-window"]');
  await page.locator('[data-slot="bell"][aria-label="Notification Center (1)"]').waitFor({ timeout: 15000 }); // there at the first read: quiet
  await page.evaluate(() => window.setQueue([{ name: 'old.md', title: 'Pick a port', project: '', age: '2 d', hash: 'h0', content: 'Q1: which port?\nA.' },
    { name: 'new.md', title: 'Ship it?', project: 'p9', age: '1 m', hash: 'h1', content: 'Q1: ship tonight?\nA.' }]));
  await bell.click();
  const rows = center.locator('[data-slot="center-waiting"]');
  await rows.nth(1).waitFor();
  assert.deepEqual(await rows.allInnerTexts(), ['1 item needs you\n_inbox/ · p9', '1 item in _inbox/\nwaiting'], 'new first, then the old count');
  assert.equal(await bell.getAttribute('aria-label'), 'Notification Center (2)');
  await rows.first().click();
  await win.waitFor();
  assert.match(await win.locator('h2').innerText(), /^2 of 2 · p9$/);
  assert.equal(await win.locator('[data-slot="review-file"]').innerText(), 'Q1: ship tonight?\nA.');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT review ' + (await page.screenshot()).toString('base64')); }
  const toast = page.locator('[data-slot="toast"]');
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: 'Write an answer first.' }).waitFor();
  await win.locator('[data-slot="review-answer"]').fill('yes\n  tonight');
  // An item arriving before the open one, on the reload after a refused save, does not move the window or lose the answer.
  await page.evaluate(() => window.setQueue([{ name: 'a.md', title: 'First?', project: '', age: '0 m', hash: 'ha', content: 'Q1: first?\nA.' }, ...window.p9.waits()]));
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: '_inbox/new.md changed on disk since you opened it' }).waitFor();
  await win.locator('h2').filter({ hasText: /^3 of 3 · p9$/ }).waitFor();
  assert.equal(await win.locator('[data-slot="review-answer"]').inputValue(), 'yes\n  tonight');
  await win.locator('[data-slot="review-save"]').click();
  await toast.filter({ hasText: 'Answer saved to _inbox/new.md' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.answers.at(-1)), { name: 'new.md', hash: 'h1', answer: 'yes tonight' }, 'lines joined, as the old answer');
  await win.locator('h2').filter({ hasText: /^2 of 2$/ }).waitFor(); // it moves on to what is left
  await win.locator('[data-slot="review-skip"]').click();
  await win.waitFor({ state: 'detached' });
  await bell.click();
  await rows.filter({ hasText: '1 item in _inbox/' }).click();
  await win.locator('[data-slot="review-row"]').first().waitFor();
  assert.match(await win.locator('h2').innerText(), /^2 items need you$/);
  await win.getByRole('button', { name: 'Back' }).click();
  await center.waitFor();
  // Saving the last item ends the window; an item arriving later reaches only the bell.
  await page.evaluate(() => window.setQueue([{ name: 'z.md', title: 'Last?', project: '', age: '0 m', hash: 'hz', content: 'Q1: last?\nA.' }]));
  await page.keyboard.press('Escape');
  await center.waitFor({ state: 'detached' });
  await bell.click();
  await rows.filter({ hasText: '1 item needs you' }).click();
  await win.locator('h2').filter({ hasText: /^1 of 1$/ }).waitFor();
  await win.locator('[data-slot="review-answer"]').fill('done');
  await win.locator('[data-slot="review-save"]').click();
  await win.waitFor({ state: 'detached' });
  await page.evaluate(() => window.setQueue([{ name: 'y.md', title: 'Later', project: '', age: '0 m', hash: 'hy', content: 'Q1: later?\nA.' }]));
  await bell.click();
  await rows.filter({ hasText: '1 item needs you' }).waitFor();
  assert.equal(await win.count(), 0, 'the review window stays closed');
  assert.deepEqual(errors, []);
});

// A DUWOP theme from Settings → General → Theme repaints /next in its colours, stays after a reload, and its colours go to the
// Dev Focus editor (window.p9.look); P9 puts P9's own back. A saved theme P9 does not offer loads as P9.
test('/next: Settings → General → Theme repaints the page in a DUWOP theme\'s colours, keeps it after a reload, sends the colours to the editor; P9 goes back', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript((LIST) => {
    if (!sessionStorage.getItem('seeded')) { localStorage.setItem('p9-next-theme', 'not-a-theme'); sessionStorage.setItem('seeded', '1'); }
    window.looks = [];
    window.p9 = {
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
      setSettings: async s => s,
      look: async look => { window.looks.push(look); return { ok: true }; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  }, LIST);
  const look = () => page.evaluate(() => [document.documentElement.dataset.theme ?? '', getComputedStyle(document.body).backgroundColor, window.looks.at(-1)]);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]'), pick = win.getByRole('button', { name: 'Theme' });
  await pick.waitFor({ timeout: 15000 });
  const [theme0, bg0, sent0] = await look();
  assert.deepEqual([theme0, bg0, sent0?.theme], ['', 'rgb(0, 0, 0)', ''], 'a saved theme P9 does not offer loads as P9, and P9\'s colours go to the editor');
  assert.equal(sent0.colors.background, '#000000ff');
  assert.equal(await pick.innerText(), 'P9');
  await pick.click();
  await page.getByRole('menuitemradio').first().waitFor();
  const names = await page.getByRole('menuitemradio').allInnerTexts();
  for (const name of ['P9', 'Duskwood', 'Midnight', 'Event Horizon Azure']) assert.ok(names.includes(name), name + ' in ' + names);
  assert.ok(!names.includes('Daylight') && !names.includes('Linen'), 'no light-only theme: ' + names);
  await page.getByRole('menuitemradio', { name: 'Midnight' }).click();
  await page.waitForFunction(() => document.documentElement.dataset.theme === 'midnight');
  const [, bg1, sent1] = await look();
  assert.notEqual(bg1, bg0, 'the page takes the theme\'s background');
  assert.equal(sent1.theme, 'midnight');
  assert.notEqual(sent1.colors.background, '#000000ff', 'the editor gets the theme\'s colours');
  assert.equal(await page.evaluate(() => getComputedStyle(document.documentElement).fontFamily), await page.evaluate(() => getComputedStyle(document.body).fontFamily), 'the font stays P9\'s');
  assert.match(await page.evaluate(() => getComputedStyle(document.body).fontFamily), /Inter Variable/);
  await page.keyboard.press('Escape');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT theme-midnight ' + (await page.screenshot()).toString('base64')); }
  await page.reload();
  await page.locator('[data-slot="sidebar-nav"], nav').first().waitFor({ timeout: 15000 });
  const [theme2, bg2, sent2] = await look();
  assert.deepEqual([theme2, bg2, sent2?.theme], ['midnight', bg1, 'midnight'], 'kept after a reload, and sent to the editor at start');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await pick.click();
  await page.getByRole('menuitemradio', { name: 'P9' }).click();
  await page.waitForFunction(() => !document.documentElement.dataset.theme);
  const [, bg3, sent3] = await look();
  assert.deepEqual([bg3, sent3.theme, sent3.colors.background], ['rgb(0, 0, 0)', '', '#000000ff']);
  assert.deepEqual(errors, []);
});

test('/next: the Settings window has the old six pages (Bento for Mission), General\'s rows and each focus mode\'s switch; each saves through the bridge, and Your name reaches the waiting item', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript((LIST) => {
    let saved = { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true };
    const waits = [{ name: 'new.md', title: 'Ship it?', project: 'p9', age: '1 m', hash: 'h1', content: 'Q1: ship tonight?\nA.' }];
    window.calls = []; window.release = null;
    window.p9 = {
      getSettings: async () => saved,
      // Slow, so two quick zoom clicks are both asked before the first save is back.
      setSettings: async s => { window.calls.push(['save', s]); await new Promise(r => setTimeout(r, 150)); saved = s; return s; },
      terminal: async (action, body) => { window.calls.push(['terminal', action, body]); return { status: 200, body: { show: body.show ?? true } }; },
      usage: async () => ({ status: 200, body: { limits: [], telemetryTab: true } }),
      telemetryTab: async show => { window.calls.push(['tab', show]); await new Promise(r => { window.release = r; }); return { status: 200, body: { show } }; },
      openLink: async url => { window.calls.push(['link', url]); return { opened: true }; },
      openDocs: async (...a) => { window.calls.push(['docs', ...a]); return { opened: true }; },
      mission: async action => action === 'overview' ? { status: 200, body: { waiting: '/w/_inbox', queue: waits } } : new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        if (action === 'missionFiles') return { status: 200, body: { settings: { primary: '/w/p9', page_schemes: ['obsidian'] } } };
        if (action === 'saveMissionFiles') { window.calls.push(['files', body]); return body.waiting === 'bad' ? { status: 400, body: { error: 'x', detail: 'not a folder' } } : { status: 200, body: { settings: { primary: '/w/p9', page_schemes: ['obsidian'], ...body } } }; }
        return new Promise(() => {});
      },
      pickFolder: async kind => { window.calls.push(['pick', kind]); return '/w/space.json'; },
    };
  }, LIST);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]');
  await win.waitFor({ timeout: 15000 });
  assert.deepEqual(await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button').allInnerTexts(),
    ['General', 'Chat Focus', 'Dev Focus', 'Git', 'Bento', 'Remote Connect']);
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(800); console.log('P9_SHOT settings ' + (await page.screenshot()).toString('base64')); }
  // One size on every page, and the body scrolls only up and down with the shared pill, its bar beside the words.
  const body = win.locator('section[aria-label="General"]');
  assert.deepEqual(await body.evaluate(e => [e.scrollWidth <= e.clientWidth, e.classList.contains('next-scroll'), getComputedStyle(e).overflowX, getComputedStyle(e).scrollbarGutter]), [true, true, 'hidden', 'stable']);
  // Measured once the open animation is over (CI skips the screenshot wait, so it would catch the window mid-zoom).
  const size = async () => { await win.evaluate(e => Promise.allSettled(e.getAnimations({ subtree: true }).map(a => a.finished))); const b = await win.boundingBox(); return [Math.round(b.width), Math.round(b.height)]; };
  const general = await size();
  assert.ok(general[0] >= 880 && general[1] >= 660, 'bigger than before (672 wide, as tall as the page): ' + general);
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Dev Focus' }).click();
  await win.getByRole('checkbox', { name: 'Dev Focus' }).waitFor();
  assert.deepEqual(await size(), general, 'a short page keeps the same size');
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'General' }).click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  const calls = () => page.evaluate(() => window.calls);
  // Two quick zoom steps: the second builds on the first, and each save sends the whole object (the New Chat switch too).
  await win.getByTitle('Zoom in').click(); await win.getByTitle('Zoom in').click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '120%' }).waitFor();
  const saves = (await calls()).filter(c => c[0] === 'save').map(c => c[1]);
  assert.deepEqual(saves.map(s => s.zoom), [1.1, 1.2]);
  assert.equal(saves[1].nextChat, true, 'the fields this window does not draw are sent back');
  await win.getByRole('button', { name: 'Reset' }).click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  // Your name: control characters out, trimmed, 40 at most, saved when the field is left. Leaving it by a Zoom click
  // sends the zoom save before the name save is back: it carries the new name, so neither undoes the other.
  await win.locator('[data-slot="settings-name"]').fill('  Sam\u0007 ');
  await win.getByTitle('Zoom in').click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '110%' }).waitFor();
  assert.deepEqual((await calls()).filter(c => c[0] === 'save').slice(-2).map(c => [c[1].name, c[1].zoom]), [['Sam', 1], ['Sam', 1.1]]);
  await win.getByRole('button', { name: 'Reset' }).click();
  await win.locator('[data-slot="zoom-value"]').filter({ hasText: '100%' }).waitFor();
  // The zoom keys, as the old screen's: the window has no menu to answer them.
  for (const [key, shown] of [['Control+Equal', '110%'], ['Control+Equal', '120%'], ['Control+Minus', '110%'], ['Control+Digit0', '100%']]) {
    await page.keyboard.press(key);
    await win.locator('[data-slot="zoom-value"]').filter({ hasText: shown }).waitFor();
  }
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Dev Focus' }).click();
  // A focus turned off is skipped by its key.
  const devOn = win.getByRole('checkbox', { name: 'Dev Focus' });
  await devOn.click();
  while (await devOn.isChecked()) await page.waitForTimeout(50);
  await page.keyboard.press('Control+Digit2');
  await page.waitForTimeout(300);
  assert.notEqual((await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]').innerText()).trim(), 'Dev', 'Ctrl 2 skips Dev while it is off');
  await devOn.click();
  while (!(await devOn.isChecked())) await page.waitForTimeout(50);
  await win.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'General' }).click();
  await win.getByRole('checkbox', { name: 'Show the shell\'s welcome message in terminals' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'terminal' && c[2].show === false));
  // The Usage tabs switch: off until the daemon answers (one change at a time).
  const tabs = win.getByRole('checkbox', { name: 'Show Tokens and Cost in Usage' });
  await tabs.click();
  await page.waitForFunction(() => window.release);
  assert.equal(await tabs.isDisabled(), true, 'one change at a time');
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => { const b = document.querySelector('[role="checkbox"][aria-label="Show Tokens and Cost in Usage"]');
    return b && !b.hasAttribute('data-disabled') && b.getAttribute('aria-checked') === 'false'; });
  await win.getByRole('button', { name: 'P9 docs on GitHub' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'docs'));
  const all = await calls();
  assert.deepEqual(all.find(c => c[0] === 'docs'), ['docs'], 'the desktop picks the docs address');
  assert.equal(await win.getByRole('button', { name: 'Back to the old screen' }).count(), 0, '/next is the only screen');
  // Each focus mode's switch is on its page; one switched off leaves the top bar. Bento stands for Mission: an older
  // file with Mission on and no Bento shows it on, and its switch sets both.
  const nav = win.getByRole('navigation', { name: 'Settings pages' }), bar = page.locator('[data-slot="focus-switcher"]');
  assert.deepEqual(await bar.locator('button').allInnerTexts(), ['Chat', 'Dev', 'Bento']); // behind the window: aria-hidden, so no roles
  await nav.getByRole('button', { name: 'Dev Focus' }).click();
  await win.getByRole('checkbox', { name: 'Dev Focus' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].focus.dev === false));
  await bar.locator('button[title^="Dev"]').waitFor({ state: 'detached' });
  await nav.getByRole('button', { name: 'Bento' }).click();
  const bento = win.getByRole('checkbox', { name: 'Bento' });
  assert.equal(await bento.getAttribute('aria-checked'), 'true', 'Mission on, no Bento key: Bento shows on');
  await bento.click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].focus.bento === false && c[1].focus.mission === false));
  await bar.locator('button[title="Bento"]').waitFor({ state: 'detached' });
  // Chat is the last one on: its switch stays on.
  await nav.getByRole('button', { name: 'Chat Focus' }).click();
  assert.equal(await win.getByRole('checkbox', { name: 'Chat Focus' }).isDisabled(), true, 'the last focus on stays on');
  // Bento's files: the old Mission Control files rows, with their saved values, a Pick button, and the daemon's refusal under a row.
  await nav.getByRole('button', { name: 'Bento' }).click();
  const files = win.locator('[data-slot="bento-files"]');
  assert.equal(await files.getByRole('textbox', { name: 'Main project folder (optional)' }).inputValue(), '/w/p9');
  assert.equal(await files.getByRole('textbox', { name: /^Extra link types/ }).inputValue(), 'obsidian');
  await files.getByRole('button', { name: 'Pick Extra sections file (optional)' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'files' && c[1].space === '/w/space.json'));
  assert.deepEqual((await calls()).find(c => c[0] === 'pick'), ['pick', 'setup-file']);
  await files.locator('input[value="/w/space.json"]').waitFor();
  const waiting = files.getByRole('textbox', { name: 'Folder of items waiting on you (optional)' });
  await waiting.fill('bad'); await waiting.press('Enter');
  await files.getByText('Not saved: not a folder').waitFor();
  assert.equal(await waiting.getAttribute('aria-invalid'), 'true');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT settings-bento ' + (await page.screenshot()).toString('base64'));
  // Put back as saved: the refusal goes.
  await waiting.fill(''); await waiting.press('Enter');
  await files.getByText('Not saved: not a folder').waitFor({ state: 'detached' });
  assert.equal(await win.getByText('Nothing to set here in this window.').count(), 0);
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // Your name reaches the waiting folder's item, as the old "needs" label.
  await page.locator('[data-slot="bell"]').click();
  await page.locator('[data-slot="center-waiting"]').filter({ hasText: '1 item in _inbox/' }).click();
  await page.locator('[data-slot="review-row"]').click();
  await page.locator('[data-slot="review-window"]').getByText('needs Sam · 1 m').waitFor();
  await page.keyboard.press('Escape');
  // Chat switched off moves the window to Dev once; a chat opened after that (here from the command list) still shows.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await nav.getByRole('button', { name: 'Dev Focus' }).click();
  await win.getByRole('checkbox', { name: 'Dev Focus' }).click();
  await nav.getByRole('button', { name: 'Chat Focus' }).click();
  await win.getByRole('checkbox', { name: 'Chat Focus' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].focus.chat === false && c[1].focus.dev === true));
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  await page.locator('[data-slot="focus-switcher"] button[title^="Dev"][aria-pressed="true"]').waitFor();
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('old');
  await page.locator('[data-slot="command-item"]').filter({ hasText: 'Old chat' }).click();
  await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]').waitFor({ state: 'detached' });
  await page.waitForTimeout(500);
  assert.equal(await page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]').count(), 0, 'the chat stays shown, no bounce back to Dev');
  assert.deepEqual(errors, []);
});

test('/next: pets are off by default; Settings → General → Pets turns them on in Claude and Codex chats and off again', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const chunks = []; page.on('request', r => { if (r.url().endsWith('.js')) chunks.push(r.url()); });
  const list = [{ ...LIST[0] }, { id: B, provider: 'codex', title: 'Codex chat', folder: '/w', project: 'p1', created: T0, used: T0 + 4000, state: 'idle' }];
  await page.addInitScript(([list, history]) => {
    // A fresh install's pets: every focus off, the bundled System pet picked; Codex has its own. Claude's pick in Chat
    // Focus names a pet folder that is gone (deleted, or removed under an older release).
    const look = (codex, claude = null) => ({ on: false, size: 64, claude, codex, system: 'skipper', top: null, pane: null });
    let saved = { zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: { chat: look('boba', 'gone-pet'), dev: look(null), mission: look(null) }, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true };
    window.calls = [];
    const pets = [{ name: 'skipper', displayName: 'Skipper' }, { name: 'boba', displayName: 'Boba' }];
    // An 8 x 9 sheet of 192 x 208 frames, one colour per pet.
    const sheet = async colour => { const c = new OffscreenCanvas(8 * 192, 9 * 208), g = c.getContext('2d'); g.fillStyle = colour; g.fillRect(0, 0, c.width, c.height); return URL.createObjectURL(await c.convertToBlob()); };
    window.p9 = {
      getSettings: async () => saved,
      setSettings: async s => { window.calls.push(['save', s]); saved = s; return s; },
      listPets: async () => ({ pets: [...pets], importable: 0 }),
      installPets: async cmd => { window.calls.push(['install', cmd]); pets.push({ name: 'pixel', displayName: 'Pixel' }); return { added: [{ name: 'pixel' }], refused: [] }; },
      loadPet: async name => { window.calls.push(['loadPet', name]); if (name === 'gone-pet') throw new Error('no such pet'); return { sprite: await sheet(name === 'boba' ? 'tan' : 'teal'), displayName: name }; },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9', folder: '/w' }] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }] } };
        if (action === 'events' && body.only) { const events = history.filter(e => body.only.includes(e.conversation)); return { status: 200, body: { events, cursor: 8 } }; }
        return new Promise(() => {});
      },
    };
  }, [list, HISTORY]);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const pet = page.locator('[data-slot="chat-main"] [data-slot="chat-pet"]');
  await page.locator('[data-slot="composer"]').first().waitFor();
  await page.getByText('Live commit is 4b33af2a.').waitFor();
  await page.waitForTimeout(500);
  assert.equal(await pet.count(), 0, 'no pet in a chat by default');
  assert.deepEqual((await page.evaluate(() => window.calls)).filter(c => c[0] === 'loadPet'), [], 'no sheet loaded at startup');
  assert.ok(!chunks.some(u => /\/pets[-.]/.test(u)), 'the pet chunk is not loaded at startup: ' + chunks.filter(u => /pets/.test(u)));
  // Turned on in Settings → General → Pets: Chat Focus's Show switch.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]'), group = win.locator('[data-slot="settings-pets"]');
  await group.getByRole('figure', { name: 'Boba' }).waitFor({ timeout: 15000 });
  assert.equal(await group.getByRole('button', { name: 'Chat Focus' }).getAttribute('aria-pressed'), 'true');
  const show = group.getByRole('checkbox', { name: 'Show pets in Chat Focus' });
  assert.equal(await show.getAttribute('aria-checked'), 'false');
  assert.deepEqual(await Promise.all(['System pet', 'Codex pet'].map(n => group.getByRole('button', { name: n, exact: true }).getAttribute('data-value'))), ['skipper', 'boba']);
  // The missing pick cannot be listed, so the picker shows what the chat will: System's pet.
  const claudePick = group.getByRole('button', { name: 'Claude pet', exact: true });
  assert.deepEqual([await claudePick.getAttribute('data-value'), (await claudePick.textContent()).trim()], ['', 'Same as System']);
  // The Install button installs the pasted command, and the new pet joins the library.
  await group.getByRole('textbox', { name: 'Pet install command' }).fill('npx petdex@latest install pixel');
  await group.getByRole('button', { name: 'Install', exact: true }).click();
  await group.getByRole('figure', { name: 'Pixel' }).waitFor({ timeout: 5000 });
  assert.deepEqual((await page.evaluate(() => window.calls)).filter(c => c[0] === 'install'), [['install', 'npx petdex@latest install pixel']]);
  await show.scrollIntoViewIfNeeded();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(600); console.log('P9_SHOT pets-settings ' + (await page.screenshot()).toString('base64')); }
  await show.click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'save' && c[1].pet.chat.on === true));
  const saved = (await page.evaluate(() => window.calls)).filter(c => c[0] === 'save').at(-1)[1];
  assert.deepEqual([saved.pet.chat.on, saved.pet.chat.codex, saved.pet.chat.claude, saved.pet.dev.on, saved.zoom], [true, 'boba', 'gone-pet', false, 1], 'one focus changes; the rest is sent back as it was');
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  // The Claude chat shows System's pet, beside its message box.
  await pet.waitFor({ timeout: 10000 });
  assert.equal(await pet.getAttribute('data-pet-name'), 'skipper');
  assert.ok((await page.evaluate(() => window.calls)).some(c => c[0] === 'loadPet' && c[1] === 'gone-pet'), 'the chat tried Claude\'s own pick first');
  const [cv, box] = await Promise.all([pet.boundingBox(), page.locator('[data-slot="chat-main"] [data-slot="composer"]').boundingBox()]);
  assert.ok(cv.width > 0 && cv.height === 64 && cv.y < box.y + box.height, 'drawn at its size, by the message box: ' + JSON.stringify([cv, box]));
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT pets-claude-chat ' + (await page.screenshot()).toString('base64')); }
  // Dragged, it keeps its place beside the message box when the box moves (here a narrower window), and the spot is saved.
  const composer = page.locator('[data-slot="chat-main"] [data-slot="chat-dock"] [data-slot="composer"]');
  const from = async () => { const p = await pet.boundingBox(), b = await composer.boundingBox(); return [p.x + p.width / 2 - b.x, p.y + p.height / 2 - b.y, b.x]; };
  const [p0, b0] = [await pet.boundingBox(), await composer.boundingBox()];
  await page.mouse.move(p0.x + p0.width / 2, p0.y + p0.height / 2); await page.mouse.down();
  await page.mouse.move(b0.x + 60, b0.y - 40, { steps: 5 }); await page.mouse.up();
  await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('p9-pet-spots') || '{}')).some(s => Array.isArray(s.box)));
  await page.waitForTimeout(300);
  const before = await from();
  assert.ok(Math.abs(before[0] - 60) <= 2 && Math.abs(before[1] + 40) <= 2, 'dropped where let go: ' + JSON.stringify(before));
  const vp = page.viewportSize();
  await page.setViewportSize({ width: vp.width - 200, height: vp.height });
  await page.waitForTimeout(400);
  const after = await from();
  assert.notEqual(after[2], before[2], 'the narrower window moved the message box');
  assert.ok(Math.abs(after[0] - before[0]) <= 2 && Math.abs(after[1] - before[1]) <= 2, 'the pet moved with the box: ' + JSON.stringify({ before, after }));
  await page.setViewportSize(vp);
  // The Codex chat shows Codex's own pet.
  await page.locator('[data-slot="sidebar-thread-card"]').filter({ hasText: 'Codex chat' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="chat-main"] [data-slot="chat-pet"]')?.dataset.petName === 'boba');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT pets-codex-chat ' + (await page.screenshot()).toString('base64')); }
  // Turned off again: the pet is gone.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await show.click();
  await page.waitForFunction(() => window.calls.filter(c => c[0] === 'save').at(-1)[1].pet.chat.on === false);
  await page.keyboard.press('Escape');
  await win.waitFor({ state: 'detached' });
  await pet.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: Settings → General has the Maintenance group: Updates and Nightly through the updater, the fixes with the old toasts', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  // updater: this window's updater is on; source: a source checkout (Rebuild shows).
  const open = async ({ updater, source }) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ updater, source }) => {
      window.calls = []; window.release = null;
      let u = { state: 'idle', current: '0.1.9', nightly: false };
      window.p9 = {
        source, version: '0.1.9',
        getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
        setSettings: async s => s,
        terminal: async () => ({ status: 200, body: { show: true } }),
        usage: async () => ({ status: 200, body: { limits: [], telemetryTab: true } }),
        openUpdates: async () => { window.calls.push(['openUpdates']); return { opened: true }; },
        restartService: async () => { window.calls.push(['restart']); return { restarted: true }; },
        repairService: async () => { window.calls.push(['repair']); return { error: 'dev-task-missing' }; },
        rebuild: async () => { window.calls.push(['rebuild']); await new Promise(r => { window.release = r; }); return { error: 'build-failed', detail: 'pnpm build exited 1' }; },
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
      // A check runs, and the next read finds a downloaded release.
      if (updater) window.p9.updates = async a => {
        window.calls.push(['updates', a ?? null]);
        if (a?.check) u = { ...u, state: 'checking' };
        else if (a?.nightly !== undefined) u = { ...u, nightly: a.nightly };
        else if (a?.install) return u;
        else if (u.state === 'checking') u = { ...u, state: 'ready', available: '0.2.0' };
        return u;
      };
    }, { updater, source });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    const win = page.locator('[data-slot="settings-maintenance"]');
    await win.waitFor({ timeout: 15000 });
    return { page, win, errors, calls: () => page.evaluate(() => window.calls) };
  };
  const { page, win, errors, calls } = await open({ updater: true, source: true });
  const toast = page.locator('[data-slot="toast"]');
  await win.getByText('You have P9 0.1.9. You have the newest P9.').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await win.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); console.log('P9_SHOT maintenance ' + (await page.screenshot()).toString('base64')); }
  assert.deepEqual(await win.getByRole('button').allInnerTexts(), ['Check now', 'Reload', 'Restart', 'Repair', 'Rebuild'], 'no Refresh Mission: /next has no Mission');
  // Check now: checking (the button off), then the 2 s re-read finds the download, and Restart to update installs it.
  await win.getByRole('button', { name: 'Check now' }).click();
  await win.getByText('Checking for a newer P9…').waitFor();
  assert.equal(await win.getByRole('button', { name: 'Check now' }).isDisabled(), true);
  await win.getByRole('button', { name: 'Restart to update' }).click({ timeout: 5000 });
  await win.getByText('P9 0.2.0 is downloaded.', { exact: false }).waitFor();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'updates' && c[1]?.install));
  const nightly = win.getByRole('checkbox', { name: 'Nightly builds' });
  await nightly.click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'updates' && c[1]?.nightly === true));
  await page.waitForFunction(() => document.querySelector('[role="checkbox"][aria-label="Nightly builds"]')?.getAttribute('aria-checked') === 'true');
  // Restart: the old words. Repair: a dev window's missing task, as cause and fix.
  await win.getByRole('button', { name: 'Restart', exact: true }).click();
  await toast.filter({ hasText: 'P9 restarted.' }).waitFor();
  await win.getByRole('button', { name: 'Repair', exact: true }).click();
  await toast.filter({ hasText: 'This window runs on a second (dev) P9' }).waitFor();
  // Rebuild: Rebuilding… while the build runs, then the failure with its detail. Clicked as an element, not a point: the
  // Restart and Repair toasts can still sit over the window's bottom-right corner on a loaded run.
  await win.getByRole('button', { name: 'Rebuild', exact: true }).dispatchEvent('click');
  await win.getByRole('button', { name: 'Rebuilding…' }).waitFor();
  assert.equal(await win.getByRole('button', { name: 'Rebuilding…' }).isDisabled(), true);
  await page.evaluate(() => window.release());
  await toast.filter({ hasText: 'Could not rebuild P9 (build-failed: pnpm build exited 1)' }).waitFor();
  await win.getByRole('button', { name: 'Rebuild', exact: true }).waitFor();
  // Reload loads the page again.
  await Promise.all([page.waitForEvent('load'), win.getByRole('button', { name: 'Reload', exact: true }).click()]);
  assert.deepEqual(errors, []);
  // No updater, not a source checkout: the off line says how to update, Check now opens the releases page, no Nightly or Rebuild.
  const off = await open({ updater: false, source: false });
  await off.win.getByText("Automatic updates are off. Check now opens GitHub's newest release in your browser", { exact: false }).waitFor();
  assert.deepEqual(await off.win.getByRole('button').allInnerTexts(), ['Check now', 'Reload', 'Restart', 'Repair']);
  assert.equal(await off.win.getByRole('checkbox', { name: 'Nightly builds' }).count(), 0);
  await off.win.getByRole('button', { name: 'Check now' }).click();
  await off.page.waitForFunction(() => window.calls.some(c => c[0] === 'openUpdates'));
  assert.deepEqual(off.errors, []);
});

test('/next: Settings → General has the Security settings: the lock and File protection through the daemon, Unrestricted mode as one change', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let lock = false, prot = true;
    const agents = [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }, { name: 'Wide open', tier: 4 }] }];
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      openLink: async () => ({ opened: true }),
      mission: async () => new Promise(() => {}),
      // A write answers the setting as it now is, with its rev; window.refuse makes File protection refuse.
      fileProtection: async (...a) => {
        if (!a.length) return { status: 200, body: { on: prot } };
        window.calls.push(['protect', ...a]);
        if (window.refuse) return { status: 403, body: { error: 'refused' } };
        prot = a[0]; return { status: 200, body: { on: prot, rev: 'p' + window.calls.length } };
      },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'lock') return { status: 200, body: { on: lock } };
        if (action === 'setLock') { window.calls.push(['lock', body]); lock = body.on; return { status: 200, body: { on: lock, rev: 'l' + window.calls.length } }; }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-security"]');
  await win.waitFor({ timeout: 15000 });
  const box = name => win.getByRole('checkbox', { name, exact: true });
  const state = name => page.evaluate(n => { const b = document.querySelector(`[data-slot="settings-security"] [role="checkbox"][aria-label="${n}"]`);
    return b && (b.hasAttribute('data-disabled') ? 'off-limits' : b.getAttribute('aria-checked')); }, name);
  const settled = (name, want) => page.waitForFunction(([n, w]) => { const b = document.querySelector(`[data-slot="settings-security"] [role="checkbox"][aria-label="${n}"]`);
    return b && !b.hasAttribute('data-disabled') && b.getAttribute('aria-checked') === w; }, [name, want]);
  const [LOCK, PROT, WARN, LINKS, FREE] = ['Agent lock', 'File protection', 'Warn before Full access and Bypass permissions', 'Ask before opening agent links', 'Unrestricted mode'];
  // Read from the daemon: the lock off, protection on; the device's warnings and link question on; Unrestricted off.
  await settled(LOCK, 'false'); await settled(PROT, 'true'); await settled(LINKS, 'true');
  // Unrestricted and the warnings wait for the agents' modes, then open.
  await settled(WARN, 'true'); await settled(FREE, 'false');
  if (!process.env.GITHUB_ACTIONS) { await win.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); console.log('P9_SHOT security ' + (await page.screenshot()).toString('base64')); }
  // One switch: the lock goes to the daemon and shows its answer.
  await box(LOCK).click();
  await settled(LOCK, 'true');
  await box(LOCK).click();
  await settled(LOCK, 'false');
  // Unrestricted on: File protection off (the lock is already off), then the device's part: no warnings, new chats loosest.
  await box(FREE).click();
  await settled(FREE, 'true');
  assert.deepEqual([await state(PROT), await state(WARN)], ['false', 'false']);
  await win.getByText('Off: the editor, here and on your phone, can open and change any file, including secrets and .git.').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-mode-default:claude')), 'Wide open');
  // Off puts the defaults back, the link question too.
  await box(LINKS).click();
  await settled(LINKS, 'false');
  await box(FREE).click();
  await settled(FREE, 'false');
  assert.deepEqual([await state(PROT), await state(WARN), await state(LINKS), await state(LOCK)], ['true', 'true', 'true', 'false'], 'the lock stays off');
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-mode-default:claude')), null);
  // A refusal changes nothing and says why.
  await page.evaluate(() => { window.refuse = true; });
  await box(FREE).click();
  await page.locator('[data-slot="toast"]').filter({ hasText: 'Unrestricted mode: Not changed: refused.' }).waitFor();
  await settled(FREE, 'false');
  assert.deepEqual(await page.evaluate(() => window.calls), [['lock', { on: true }], ['lock', { on: false }], ['protect', false], ['protect', true], ['protect', false]]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Git sets who writes a commit message and how, through the daemon', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let set = { provider: null, model: null, effort: null, style: '' };
    const agents = [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }, { id: 'codex', name: 'Codex', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }];
    const lists = { claude: { state: 'ok', at: 1, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] },
      pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'profiles') return { status: 200, body: { profiles: [{ id: 'cloud', name: 'Cloud', models: ['m1', 'm2'] }] } };
        if (action === 'gitWriter') {
          if (!Object.keys(body).length) return { status: 200, body: set };
          window.calls.push(body);
          if (window.refuse) return { status: 400, body: { error: 'request-refused' } };
          set = body; return { status: 200, body: set };
        }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Git', exact: true }).click();
  const g = page.locator('[data-slot="settings-git"]');
  await g.waitFor({ timeout: 15000 });
  const pick = name => g.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, w]) => { const b = document.querySelector(`[data-slot="settings-git"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === w; }, [name, want]);
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allTextContents(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }); return all; };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // Read from the daemon: the chat's own agent, no model or effort to pick.
  await settled('Git writer agent', '');
  await g.getByText('The chat\'s own agent: the agent, model and effort the chat is on.').waitFor();
  assert.deepEqual(await options('Git writer agent'), ['The chat\'s own agent', 'Claude', 'Codex', 'Cloud']);
  assert.equal(await pick('Git writer model').count(), 0, 'no model until a provider is picked');
  // A provider: its models and efforts as its chats reported them, none set; the note names it.
  await choose('Git writer agent', 'Claude'); await settled('Git writer model', '');
  await g.getByText('Claude, for every chat\'s Write it.').waitFor();
  assert.deepEqual(await options('Git writer model'), ['Not set', 'Deep', 'Quick']);
  assert.deepEqual(await options('Git writer effort'), ['Not set', 'High', 'Low']);
  await choose('Git writer model', 'Quick'); await settled('Git writer model', 'quick');
  await choose('Git writer effort', 'Low'); await settled('Git writer effort', 'low');
  // A profile starts on its first model; Codex has reported none, so it says to start a Codex chat first.
  await choose('Git writer agent', 'Cloud'); await settled('Git writer model', 'm1');
  await choose('Git writer agent', 'Codex'); await settled('Git writer agent', 'codex');
  await g.getByText('Start one Codex chat first: its models and efforts are listed here after that.').waitFor();
  // The style is saved on leaving the box.
  const box = g.getByRole('textbox', { name: 'How to write it' });
  await box.fill('Conventional commits'); await box.blur();
  await page.waitForFunction(() => window.calls.length === 6);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT settings-git ' + (await page.screenshot()).toString('base64')); }
  // A refusal keeps what P9 has, keeps the words typed and says so; back to the chat's own agent clears model and effort.
  await page.evaluate(() => { window.refuse = true; });
  await box.fill('Something else'); await box.blur();
  await g.getByText('Not saved: P9 did not take it. Try again in a moment.').waitFor();
  assert.equal(await box.inputValue(), 'Something else');
  await page.evaluate(() => { window.refuse = false; });
  await choose('Git writer agent', 'The chat\'s own agent'); await settled('Git writer agent', '');
  assert.equal(await g.getByText('Not saved: P9 did not take it. Try again in a moment.').count(), 0);
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { provider: 'claude', model: null, effort: null, style: '' },
    { provider: 'claude', model: 'quick', effort: null, style: '' },
    { provider: 'claude', model: 'quick', effort: 'low', style: '' },
    { provider: 'profile:cloud', model: 'm1', effort: null, style: '' },
    { provider: 'codex', model: null, effort: null, style: '' },
    { provider: 'codex', model: null, effort: null, style: 'Conventional commits' },
    { provider: 'codex', model: null, effort: null, style: 'Something else' },
    { provider: null, model: null, effort: null, style: 'Conventional commits' },
  ]);
  assert.deepEqual(errors, []);
});

// The old screen's Remote group (settings-view.mjs serverRow, openOnRow) on /next's Remote Connect page.
test('/next: Settings → Remote Connect lists the remotes with Connect, Remove, the keep pick and Offer a P9 key again; Add remote, Open P9 on and Use this computer', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  // host: the remote this window works on (null: this computer), as main's p9:server answers with no args.
  const open = async host => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(host => {
      window.calls = []; window.refuse = false;
      let info = { host, last: 'box', connected: true, error: null, hosts: ['devbox'], remotes: ['box'], keep: { box: true }, noKey: ['box'], openOn: null };
      const keep = (name, answer) => async (...a) => { window.calls.push([name, ...a]); return answer(...a); };
      window.p9 = {
        version: '0.1.9',
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
        setSettings: async s => s,
        xferPlan: async () => ({}),
        server: keep('server', (...a) => a.length ? { ok: true } : info),
        remotes: keep('remotes', (action, h) => {
          if (window.refuse) throw new Error('refused');
          if (action === 'open-on') { info = { ...info, openOn: h }; return { remotes: info.remotes, openOn: h }; }
          info = { ...info, remotes: action === 'add' ? [...info.remotes, h] : info.remotes.filter(x => x !== h) };
          return { remotes: info.remotes };
        }),
        remoteKeepSetting: keep('remoteKeepSetting', (h, c) => { const k = { ...info.keep }; if (c === null) delete k[h]; else k[h] = c; info = { ...info, keep: k }; return { keep: k }; }),
        sshKeySetting: keep('sshKeySetting', h => { info = { ...info, noKey: info.noKey.filter(x => x !== h) }; return { noKey: info.noKey }; }),
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [] } };
          if (action === 'profiles') return { status: 200, body: { profiles: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
    }, host);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
    const g = page.locator('[data-slot="settings-remote"]');
    await g.waitFor({ timeout: 15000 });
    return { page, g };
  };
  const { page, g } = await open(null);
  const calls = () => page.evaluate(() => window.calls.filter(c => !(c[0] === 'server' && c.length === 1)));
  const settled = (name, want) => page.waitForFunction(([n, w]) => document.querySelector(`[data-slot="settings-remote"] button[aria-label="${n}"]`)?.dataset.value === w, [name, want]);
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await g.getByRole('button', { name, exact: true }).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // On this computer: the added remote first, then ~/.ssh/config's; only the added one can be removed; no Use this computer.
  await g.getByText('This window works on this computer. Connect to a remote to work on its P9 over ssh.').waitFor();
  await g.getByText('Added here', { exact: true }).waitFor(); await g.getByText('From ~/.ssh/config', { exact: true }).waitFor();
  assert.equal(await g.getByRole('button', { name: 'Remove box' }).count(), 1);
  assert.equal(await g.getByRole('button', { name: 'Remove devbox' }).count(), 0);
  assert.equal(await g.getByRole('button', { name: 'Use this computer' }).count(), 0);
  await page.locator('[data-slot="settings-send-files"]').waitFor(); // Send files stays below it
  // The keep pick: what P9 on the remote does when you disconnect.
  await settled('P9 on box when you disconnect', 'keep');
  await choose('P9 on box when you disconnect', 'Temporary'); await settled('P9 on box when you disconnect', 'stop');
  await choose('P9 on box when you disconnect', 'Ask'); await settled('P9 on box when you disconnect', '');
  // Offer a P9 key again, only for a remote that said Don't ask again; it goes once main takes it.
  await g.getByRole('button', { name: 'Offer a P9 key again' }).click();
  await g.getByRole('button', { name: 'Offer a P9 key again' }).waitFor({ state: 'detached' });
  await g.getByText('P9 offers its key at your next password login', { exact: false }).waitFor();
  // Open P9 on: where it was last until picked; a refusal says so and keeps what main has.
  await settled('Open P9 on', 'last');
  await choose('Open P9 on', 'box'); await settled('Open P9 on', 'box');
  await page.evaluate(() => { window.refuse = true; });
  await choose('Open P9 on', 'This computer');
  await g.getByRole('alert').filter({ hasText: 'Not saved. P9 will open where it did before.' }).waitFor();
  await settled('Open P9 on', 'box');
  await page.evaluate(() => { window.refuse = false; });
  // Add remote: the old screen's rule first (nothing sent), then a good name is added and the box empties.
  const name = g.getByLabel('Remote to add');
  await name.fill('bad name!'); await g.getByRole('button', { name: 'Add remote' }).click();
  await g.getByRole('alert').filter({ hasText: 'A remote is a Host name from ~/.ssh/config or user@address' }).waitFor();
  await name.fill('  me@10.0.0.2 '); await g.getByRole('button', { name: 'Add remote' }).click();
  await g.getByRole('button', { name: 'Remove me@10.0.0.2' }).waitFor();
  assert.equal(await name.inputValue(), '');
  assert.equal(await g.getByRole('alert').count(), 0, 'a save clears the last refusal');
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); console.log('P9_SHOT settings-remote ' + (await page.screenshot()).toString('base64')); }
  await g.getByRole('button', { name: 'Remove box' }).click();
  await g.getByText('Added here', { exact: true }).waitFor(); // only me@10.0.0.2 is still added here
  await g.getByRole('button', { name: 'Remove box' }).waitFor({ state: 'detached' });
  await g.getByRole('button', { name: 'Connect to devbox' }).click();
  assert.deepEqual(await calls(), [
    ['remoteKeepSetting', 'box', false], ['remoteKeepSetting', 'box', null], ['sshKeySetting', 'box'], ['remotes', 'open-on', 'box'], ['remotes', 'open-on', ''],
    ['remotes', 'add', 'me@10.0.0.2'], ['remotes', 'remove', 'box'], ['server', 'devbox'],
  ]);
  // On a remote: that row says Connected instead of Connect, it cannot be removed, and Use this computer goes back.
  const on = await open('box');
  await on.g.getByText('This window works on box. Chats there keep running when you switch or quit.').waitFor();
  await on.g.getByText('Connected', { exact: true }).waitFor();
  assert.equal(await on.g.getByRole('button', { name: 'Connect to box' }).count(), 0);
  assert.equal(await on.g.getByRole('button', { name: 'Remove box' }).count(), 0);
  await on.g.getByRole('button', { name: 'Use this computer' }).click();
  assert.deepEqual(await on.page.evaluate(() => window.calls.at(-1)), ['server', null]);
  assert.deepEqual(errors, []);
});

// The Workspace card's machine line: this computer by its hostname (main's p9:server self), a remote by its host, each by
// the name chosen in Settings → Remote Connect; a click opens the old screen's server menu (controller.mjs renderServerMenu).
test('/next: the Workspace card names the machine from its hostname, a name set in Remote Connect shows after a reload, and the line opens the server menu, solid and inside the card', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  // host: the remote this window works on (null: this computer). The names live in localStorage, as main keeps them over a reload.
  const open = async (host, context) => {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(host => {
      window.calls = [];
      const names = () => JSON.parse(localStorage.getItem('test-names') || '{}');
      const keep = (name, answer) => async (...a) => { window.calls.push([name, ...a]); return answer(...a); };
      window.up = !host; // the remote's connection: still connecting when the page first reads it
      window.p9 = {
        version: '0.1.9',
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
        setSettings: async s => s,
        server: keep('server', (...a) => a.length ? { ok: true } : { host, last: null, connected: window.up, error: null, hosts: ['devbox', 'constructor'], remotes: ['box'], keep: {}, noKey: [], openOn: null, self: 'stub-host', names: names() }),
        serverOff: keep('serverOff', () => ({ ok: true })),
        // A saved remote is asked whether P9 runs there; the one in use, whether this window reaches it (a slim Temporary P9).
        remoteState: h => new Promise(r => setTimeout(r, 400, h === 'box' ? 'no-p9' : 'unreachable')),
        ...(host && { getStatus: async () => ({ status: 'ok', mode: 'server', host, slim: true }) }),
        remoteAgents: keep('remoteAgents', () => ({ ok: true })),
        remotes: keep('remotes', (action, h, v) => {
          if (action !== 'name') return { remotes: ['box'] };
          const n = names(); if (v) n[h] = v; else delete n[h];
          localStorage.setItem('test-names', JSON.stringify(n));
          return { names: n };
        }),
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [] } };
          if (action === 'profiles') return { status: 200, body: { profiles: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
    }, host);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    return page;
  };
  const line = page => page.locator('[data-slot="workspace-panel"] [data-slot="workspace-server"]');
  const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); } };
  // This computer, by the hostname main reads from the system; never the sample store's label.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let page = await open(null, context);
  await line(page).filter({ hasText: 'This computer (stub-host)' }).waitFor({ timeout: 15000 });
  assert.equal(await page.getByText('home-server').count(), 0);
  // The line opens the server menu: this computer in use, the remotes to connect to, Add a machine; no Disconnect here.
  await line(page).click();
  const menu = page.getByRole('menu');
  await menu.getByRole('menuitem', { name: 'This computer (stub-host)' }).waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
  await shot(page, 'server-menu-local');
  // Solid, so the card's buttons do not show through it, and inside the window and the card at the right edge.
  const box = await page.locator('[data-slot="dropdown-menu-content"]').evaluate((el) => {
    const bg = getComputedStyle(el).backgroundColor, r = el.getBoundingClientRect();
    const alpha = /\/\s*([\d.]+)%?\s*\)$/.exec(bg)?.[1] ?? /^rgba\(.*,\s*([\d.]+)\)$/.exec(bg)?.[1] ?? '1';
    return { bg, alpha: Number(alpha), right: r.right, width: innerWidth, card: document.querySelector('[data-slot="workspace-panel"]').getBoundingClientRect().right };
  });
  assert.equal(box.alpha, 1, 'menu background ' + box.bg);
  assert.ok(box.right <= box.width && box.right <= box.card, JSON.stringify(box));
  // Each saved or last-used machine is checked as the menu opens (the old menu's dots); the others are not asked about.
  await menu.getByRole('menuitem', { name: /^box\s*P9 not running$/ }).waitFor();
  assert.equal(await menu.locator('[data-slot="server-dot"][data-s="warn"]').count(), 1);
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), ['This computer (stub-host)\nIn use', 'box\nP9 not running', 'devbox', 'constructor', 'Add a machine…'], 'a host named as an object key is still its own name');
  await menu.getByRole('menuitem', { name: 'devbox' }).click();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c.length > 1)), [['server', 'devbox']]);
  // Settings → Remote Connect: a name for this computer and one for box; after a reload the card and the menu use them.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
  const g = page.locator('[data-slot="settings-remote"]');
  await g.getByLabel('Name for this computer').fill('Desk');
  await g.getByLabel('Name for this computer').press('Enter');
  await g.getByLabel('Name for box').fill('Garage server');
  await g.getByLabel('Name for box').press('Tab');
  await g.getByText('Garage server', { exact: true }).waitFor();
  await line(page).filter({ hasText: 'This computer (Desk)' }).waitFor(); // the card follows at once, too
  await shot(page, 'settings-names');
  page = await open('box', context);
  await line(page).filter({ hasText: 'Garage server' }).waitFor({ timeout: 15000 });
  // Read while still connecting: the dot is off until the remote comes up, then on without opening the menu.
  const dot = page.locator('[data-slot="workspace-panel"] .rounded-full').first();
  assert.equal(await dot.evaluate(el => el.classList.contains('bg-success')), false);
  await page.evaluate(() => { window.up = true; dispatchEvent(new Event('p9:remote-up')); });
  await page.waitForFunction(() => document.querySelector('[data-slot="workspace-panel"] .rounded-full')?.classList.contains('bg-success'), null, { timeout: 5000 });
  await shot(page, 'card-remote');
  // On a remote: its row is in use, This computer goes back, and Disconnect turns P9 there off.
  await line(page).click();
  await page.getByRole('menu').getByRole('menuitem', { name: /^Garage server\s*Connected$/ }).waitFor();
  await shot(page, 'server-menu-remote');
  assert.deepEqual(await page.getByRole('menu').getByRole('menuitem').allInnerTexts(),
    ['This computer (Desk)', 'Garage server\nConnected', 'devbox', 'constructor', 'AI agents on Garage server…', 'Disconnect and turn off P9 on Garage server', 'Add a machine…']);
  // Which agents to download there, asked again (the after-connect window opens on main's next status).
  await page.getByRole('menu').getByRole('menuitem', { name: 'AI agents on Garage server…' }).click();
  await page.waitForFunction(() => window.calls.some(c => c[0] === 'remoteAgents' && c[1] === null));
  await line(page).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'This computer (Desk)' }).click();
  await line(page).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Disconnect and turn off P9 on Garage server' }).click();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c.length > 1 || c[0] === 'serverOff')), [['remoteAgents', null], ['server', null], ['serverOff']]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Remote Connect lists the phones asking and signed in, with Approve, Refuse and Remove, a phone that asks while open, and Try again when the list fails', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  // host: the remote this window works on (null: this computer). window.devStatus: what the daemon's /devices answers.
  const open = async (host, status) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(([host, status]) => {
      window.calls = []; window.devStatus = status; window.fail = false;
      const soon = Date.now() + 10 * 60000, day = Date.UTC(2026, 11, 1);
      window.enrollments = [{ id: 'e1', name: 'Pixel', state: 'pending', code: '4821', expires: soon }, { id: 'e2', name: 'iPad', state: 'approved', code: '1111', expires: soon }];
      window.devices = [{ id: 'd1', name: 'Fold', state: 'active', created: day }, { id: 'd2', name: 'Old phone', state: 'revoked', created: day }, { id: 'd3', name: 'Tab', state: 'locked', created: day }];
      window.p9 = {
        version: '0.1.9',
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
        setSettings: async s => s,
        server: async () => ({ host, last: null, connected: true, error: null, hosts: [], remotes: [], keep: {}, noKey: [], openOn: null }),
        remotes: async () => ({ remotes: [] }),
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'devices') return window.devStatus === 200 ? { status: 200, body: { devices: window.devices, enrollments: window.enrollments } } : { status: window.devStatus, body: {} };
          if (action.startsWith('device')) {
            window.calls.push([action, body]);
            if (window.fail) return { status: 409, body: {} };
            if (action === 'deviceApprove') window.enrollments = window.enrollments.map(e => e.id === body.id ? { ...e, state: 'approved' } : e);
            if (action === 'deviceRefuse') window.enrollments = window.enrollments.filter(e => e.id !== body.id);
            if (action === 'deviceRemove') window.devices = window.devices.map(d => d.id === body.id ? { ...d, state: 'revoked' } : d);
            return { status: 200, body: {} };
          }
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [] } };
          if (action === 'profiles') return { status: 200, body: { profiles: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
    }, [host, status]);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
    const g = page.locator('[data-slot="settings-devices"]');
    await g.waitFor({ timeout: 15000 });
    return { page, g };
  };
  const { page, g } = await open(null, 200);
  // Waiting for approval: a pending ask shows its code with Approve and Refuse; an approved one only Refuse.
  await g.getByText('Waiting for approval', { exact: true }).waitFor();
  await g.getByText(/^Code 4821 · asks until .+\. Approve only if the phone shows this code\.$/).waitFor();
  await g.getByText(/^Approved: waiting for the phone to finish, until /).waitFor();
  assert.equal(await g.getByRole('button', { name: 'Approve iPad' }).count(), 0);
  // Signed in: a revoked device is not listed; a locked one says so.
  await g.getByText('Signed in', { exact: true }).waitFor();
  await g.getByText('Fold', { exact: true }).waitFor();
  await g.getByText(/^Locked · Added /).waitFor();
  assert.equal(await g.getByText('Old phone').count(), 0);
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); console.log('P9_SHOT settings-devices ' + (await page.screenshot()).toString('base64')); }
  // Approve: the list is asked again, so Pixel now waits for the phone.
  await g.getByRole('button', { name: 'Approve Pixel' }).click();
  await g.getByRole('button', { name: 'Approve Pixel' }).waitFor({ state: 'detached' });
  // A refused press says so above a fresh list; the next good press clears it.
  await page.evaluate(() => { window.fail = true; });
  await g.getByRole('button', { name: 'Refuse iPad' }).click();
  await g.getByRole('alert').filter({ hasText: 'Not done for iPad: P9 did not take it (it may have lapsed or been answered already). The list below is fresh.' }).waitFor();
  await page.evaluate(() => { window.fail = false; });
  await g.getByRole('button', { name: 'Refuse iPad' }).click();
  await g.getByRole('button', { name: 'Refuse iPad' }).waitFor({ state: 'detached' });
  assert.equal(await g.getByRole('alert').count(), 0);
  // Remove asks first: No sends nothing, Yes signs it out.
  page.once('dialog', d => { assert.match(d.message(), /^Remove Fold\? It is signed out at once/); d.dismiss(); });
  await g.getByRole('button', { name: 'Remove Fold' }).click();
  await page.waitForTimeout(300);
  page.once('dialog', d => d.accept());
  await g.getByRole('button', { name: 'Remove Fold' }).click();
  await g.getByRole('button', { name: 'Remove Fold' }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ['deviceApprove', { id: 'e1' }], ['deviceRefuse', { id: 'e2' }], ['deviceRefuse', { id: 'e2' }], ['deviceRemove', { id: 'd1' }],
  ]);
  // A phone that asks while the page is open shows without a press.
  await page.evaluate(() => { window.enrollments = [...window.enrollments, { id: 'e3', name: 'Watch', state: 'pending', code: '9090', expires: Date.now() + 60000 }]; });
  await g.getByRole('button', { name: 'Approve Watch' }).waitFor({ timeout: 8000 });
  // The daemon does not answer: the list goes, and Try again brings it back.
  await page.evaluate(() => { window.devStatus = 500; });
  await g.getByRole('button', { name: 'Refresh' }).click();
  await g.getByRole('alert').filter({ hasText: 'this P9 did not answer, so the devices are not shown. Try again in a moment.' }).waitFor();
  assert.equal(await g.getByText('Signed in', { exact: true }).count(), 0);
  await page.evaluate(() => { window.devStatus = 200; });
  await g.getByRole('button', { name: 'Try again' }).click();
  await g.getByRole('button', { name: 'Approve Watch' }).waitFor();
  // No phones yet, then phone access off, named by the P9 it is on.
  await page.evaluate(() => { window.enrollments = []; window.devices = []; });
  await g.getByRole('button', { name: 'Refresh' }).click();
  await g.getByText("No phones yet. Open this P9's phone link on the phone; its request shows here.").waitFor();
  const off = await open('box', 404);
  await off.g.getByText('Phone access is off on P9 on box, so no phone can ask.').waitFor();
  assert.deepEqual(errors, []);
});

test('/next: Anymouse in the top bar sends an idea, a bug or a gripe, counts to 50,000, offers GitHub in the browser when the token is refused, and keeps or clears the note as the old screen does', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => errors.push(e.message));
  // window.amAnswers: what the desktop answers each send, in turn.
  await page.addInitScript(() => {
    window.notes = []; window.amAnswers = [];
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
      setSettings: async s => s,
      server: async () => ({ host: null, last: null, connected: true, error: null, hosts: [], remotes: [], keep: {}, noKey: [], openOn: null }),
      remotes: async () => ({ remotes: [] }),
      mission: async () => new Promise(() => {}),
      anymouse: async (note) => { window.notes.push(note); return window.amAnswers.shift(); },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  const top = page.locator('header.next-topbar');
  const box = page.locator('[data-slot="anymouse"]'), text = box.getByRole('textbox', { name: 'Your note' });
  const send = box.getByRole('button', { name: 'Send', exact: true }), web = box.getByRole('button', { name: 'Open on GitHub' });
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  await box.getByText('An idea, a bug or a gripe. It becomes an issue on P9\'s GitHub.', { exact: false }).waitFor();
  await box.getByText('0 / 50,000', { exact: true }).waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.equal(await box.getByRole('radio', { name: 'Idea' }).getAttribute('aria-checked'), 'true');
  // Kind and count: Bug is picked; over 50,000 the count says how many too many, the text stays and Send waits.
  await box.getByRole('radio', { name: 'Bug' }).click();
  assert.equal(await box.getByRole('radio', { name: 'Bug' }).getAttribute('aria-checked'), 'true');
  await text.fill('x'.repeat(50002));
  await box.getByText('50,002 / 50,000: 2 too many. Your text is kept; shorten it to send.', { exact: true }).waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.equal(await text.getAttribute('aria-invalid'), 'true');
  await text.fill('The bell forgets the last chat');
  await box.getByText('30 / 50,000', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT anymouse ' + (await page.screenshot()).toString('base64')); }
  // GitHub refuses the token: the error shows with Open on GitHub, and the note stays.
  await page.evaluate(() => { window.amAnswers = [{ status: 502, body: { error: 'GitHub refused P9\'s token.', refused: true } }]; });
  await send.click();
  await box.getByRole('status').filter({ hasText: 'GitHub refused P9\'s token.' }).waitFor();
  assert.equal(await text.inputValue(), 'The bell forgets the last chat');
  // The browser way, cut: GitHub got only the start, so the box stays open with the note to paste from.
  await page.evaluate(() => { window.amAnswers = [{ status: 200, body: { opened: true, cut: true, kept: 7000, total: 9000 } }]; });
  await web.click();
  await box.getByRole('status').filter({ hasText: 'Opened GitHub in your browser: finish the issue there. Your note is still here to copy. It was too long for a link, so GitHub got only the start (the first 7,000 of 9,000 characters); paste the rest from here.' }).waitFor();
  assert.equal(await text.inputValue(), 'The bell forgets the last chat');
  assert.equal(await web.count(), 0, 'Open on GitHub shows only after a refusal, as on the old screen');
  // The browser way, whole: the box closes; the next open starts empty, as GitHub has it all.
  await page.evaluate(() => { window.amAnswers = [{ status: 502, body: { error: 'GitHub refused P9\'s token.', refused: true } }, { status: 200, body: { opened: true } }]; });
  await send.click();
  await web.click();
  await box.waitFor({ state: 'detached' });
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  await box.getByText('0 / 50,000', { exact: true }).waitFor();
  assert.equal(await web.count(), 0);
  // Ctrl+K has it too, with the desktop: the row opens the same box.
  await box.getByRole('button', { name: 'Close', exact: true }).first().click();
  await box.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('Anymouse');
  await page.keyboard.press('Enter');
  await box.getByText('0 / 50,000', { exact: true }).waitFor();
  // Filed by the token: the box empties and names the issue. Closed, a typed note stays for the next open.
  await text.fill('Gripe: too many clicks');
  await box.getByRole('radio', { name: 'Gripe' }).click();
  await page.evaluate(() => { window.amAnswers = [{ status: 200, body: { number: 42 } }]; });
  await send.click();
  await box.getByRole('status').filter({ hasText: 'Sent as issue #42. Thanks.' }).waitFor();
  assert.equal(await text.inputValue(), '');
  await text.fill('half a thought');
  await box.getByRole('button', { name: 'Close', exact: true }).first().click();
  await box.waitFor({ state: 'detached' });
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  assert.equal(await text.inputValue(), 'half a thought');
  assert.deepEqual(await page.evaluate(() => window.notes.map(n => [n.kind, n.text, n.browser ?? false, typeof n.page])), [
    ['bug', 'The bell forgets the last chat', false, 'string'], ['bug', 'The bell forgets the last chat', true, 'string'],
    ['bug', 'The bell forgets the last chat', false, 'string'], ['bug', 'The bell forgets the last chat', true, 'string'], ['gripe', 'Gripe: too many clicks', false, 'string'],
  ]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus sets Notices, Archive unused chats and Stop idle chats through the daemon', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let notices = { ready: 'message', approval: 'message', question: 'message', compacting: 'note', ended: 'note', sprint: 'message' };
    let archive = { hours: 0, choices: [0, 24, 72, 168, 336] }, idle = { minutes: 0, choices: [0, 30, 60, 240, 1440] };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (['notices', 'autoArchive', 'idleStop'].includes(action) && Object.keys(body).length) {
          window.calls.push([action, body]);
          if (window.refuse) return { status: 400, body: { error: 'request-refused' } };
        }
        if (action === 'notices') { if (body.set) notices = { ...notices, ...body.set }; return { status: 200, body: notices }; }
        if (action === 'autoArchive') { if ('hours' in body) archive = { ...archive, hours: body.hours, archived: 3 }; return { status: 200, body: archive }; }
        if (action === 'idleStop') { if ('minutes' in body) idle = { ...idle, minutes: body.minutes, stopped: 1 }; return { status: 200, body: idle }; }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const w = page.locator('[data-slot="settings-window"]');
  await w.locator('[data-slot="settings-notices"]').waitFor({ timeout: 15000 });
  const pick = name => w.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, v]) => { const b = document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === v; }, [name, want]);
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allTextContents(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }); return all; };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // Read from the daemon: each notice's kind, and the hours and minutes with the choices P9 names.
  await settled('Ready report', 'message'); await settled('Compacting', 'note');
  await settled('Archive unused chats after', '0'); await settled('Stop idle chats after', '0');
  assert.deepEqual(await options('Turn ended'), ['Note', 'Message']);
  assert.deepEqual(await options('Archive unused chats after'), ['Never', '24 hours', '72 hours', '7 days', '14 days']);
  assert.deepEqual(await options('Stop idle chats after'), ['Never', '30 minutes', '60 minutes', '4 hours', '1 day']);
  // A change saves only that kind; a save that archives or stops chats says how many.
  await choose('Ready report', 'Note'); await settled('Ready report', 'note');
  await choose('Archive unused chats after', '7 days'); await settled('Archive unused chats after', '168');
  await w.getByText('Archived 3 chats unused for 7 days. They are on the Archived page.').waitFor();
  await choose('Stop idle chats after', '4 hours'); await settled('Stop idle chats after', '240');
  await w.getByText('Stopped 1 idle chat. A message starts one again.').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT settings-chat ' + (await page.screenshot()).toString('base64')); }
  // A refusal keeps what P9 has and says so.
  await page.evaluate(() => { window.refuse = true; });
  await choose('Sprint paused or resumed', 'Note');
  await w.getByRole('alert').filter({ hasText: 'Not saved: P9 did not take it. Try again in a moment.' }).waitFor();
  await settled('Sprint paused or resumed', 'message');
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ['notices', { set: { ready: 'note' } }], ['autoArchive', { hours: 168 }], ['idleStop', { minutes: 240 }], ['notices', { set: { sprint: 'note' } }],
  ]);
  assert.deepEqual(errors, []);
});

test('/next: an agent name, mode or id with markup in it shows as text in the chat pane and in Settings, and an id outside a-z 0-9 - is not taken', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const lists = { twelfth: { state: 'ok', at: 1, model: { options: [{ value: 'm', name: 'M' }] }, pickers: [] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [{ id: '44444444-4444-4444-8444-444444444444', provider: 'twelfth', title: 'Markup chat', folder: '/w', project: null, created: 1, used: 2, state: 'idle' }], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'twelfth', name: 'Twelfth agent', short: '<b data-x>Cl"</b>', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }, { name: '<i data-x>Go</i>', tier: 9 }] },
          { id: 'x" data-x="1', name: 'Odd', short: 'Odd', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'newChatDefaults') return { status: 200, body: { rev: 0 } };
        if (['autoArchive', 'idleStop', 'notices'].includes(action)) return { status: 404, body: {} };
        if (action === 'events' && body.only?.length) return { status: 200, body: { events: [
          { cursor: 1, conversation: body.only[0], type: 'user', at: 1000, data: { text: 'Hello' } },
          { cursor: 2, conversation: body.only[0], type: 'update', at: 2000, data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Plain reply.' }, messageId: 'r1' } },
          { cursor: 3, conversation: body.only[0], type: 'turn-end', at: 3000, data: { stopReason: 'end_turn' } }], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  // The chat pane: the agent's name heads its reply as text.
  await page.getByText('Markup chat', { exact: true }).first().click();
  await page.getByText('Plain reply.', { exact: true }).waitFor({ timeout: 15000 });
  assert.ok((await page.locator('[data-slot="chat-main"]').textContent()).includes('<b data-x>Cl"</b>'), 'the name shows as its text in the chat pane');
  assert.equal(await page.locator('[data-x]').count(), 0, 'no element or attribute from the name in the chat pane');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const w = page.locator('[data-slot="settings-window"]');
  await w.locator('[data-slot="settings-starts"]').waitFor({ timeout: 15000 });
  const bad = '<b data-x>Cl"</b>';
  await w.getByText(bad, { exact: true }).waitFor();
  await w.getByRole('button', { name: 'Default mode for ' + bad, exact: true }).click();
  await page.getByRole('menuitemradio').first().waitFor();
  const modes = (await page.getByRole('menuitemradio').allInnerTexts()).map((x) => x.trim());
  assert.ok(modes.includes('<i data-x>Go</i>'), 'the mode shows as its text: ' + JSON.stringify(modes));
  assert.equal(await page.locator('[data-x]').count(), 0, 'no element or attribute from the name, mode or id');
  await page.keyboard.press('Escape');
  assert.equal(await w.getByText('Odd', { exact: true }).count(), 0, 'the agent with an odd id is not listed');
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus sets each agent\'s New chats start in mode, model and effort, a loosened mode asking first', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let starts = { twelfth: {}, rev: 0 };
    const lists = { twelfth: { state: 'ok', at: 1, def: { model: 'deep', pickers: { effort: 'low' } },
      model: { options: [{ value: 'quick', name: 'Quick' }, { value: 'deep', name: 'Deep (default)' }] },
      pickers: [{ id: 'effort', category: 'thought_level', name: 'Effort', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'twelfth', name: 'Twelfth agent', short: 'Twelfth', first: 'Ask', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'newChatDefaults') {
          if (!body.set) return { status: 200, body: starts };
          window.calls.push(body);
          if (window.refuse) return { status: 400, body: { error: 'request-refused' } };
          for (const [a, f] of Object.entries(body.set)) starts = { ...starts, [a]: { ...starts[a], ...f }, rev: starts.rev + 1 };
          return { status: 200, body: starts };
        }
        if (['autoArchive', 'idleStop', 'notices'].includes(action)) return { status: 404, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const w = page.locator('[data-slot="settings-window"]');
  await w.locator('[data-slot="settings-starts"]').waitFor({ timeout: 15000 });
  const pick = name => w.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, v]) => { const b = document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === v; }, [name, want]);
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allInnerTexts(); await page.keyboard.press('Escape'); return all.map(s => s.trim()); };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  const stored = () => page.evaluate(() => [localStorage.getItem('p9-mode-default:twelfth'), localStorage.getItem('p9-mode-ok:Free')]);
  // The agent by its catalog name; its modes, models and efforts as P9 lists them, the agent's own default named.
  await w.getByText('Twelfth', { exact: true }).waitFor();
  await settled('Default mode for Twelfth', ''); await settled('Default model for Twelfth', ''); await settled('Default effort for Twelfth', '');
  assert.deepEqual(await options('Default mode for Twelfth'), ['Last mode picked', 'Look', 'Ask', 'Free']);
  assert.deepEqual(await options('Default model for Twelfth'), ["Agent's default", 'Quick', 'Deep (default)']);
  assert.deepEqual(await options('Default effort for Twelfth'), ["Agent's default (Low)", 'Low', 'High']);
  // Model and effort save one field each through the daemon; the mode is this computer's and is sent too.
  await choose('Default model for Twelfth', 'Quick'); await settled('Default model for Twelfth', 'quick');
  await choose('Default effort for Twelfth', 'High'); await settled('Default effort for Twelfth', 'high');
  await choose('Default mode for Twelfth', 'Ask'); await settled('Default mode for Twelfth', 'Ask');
  assert.deepEqual(await stored(), ['Ask', null]);
  // A loosened mode asks first, in red: Cancel keeps the mode; Turn on, don't show again starts new chats in it.
  await choose('Default mode for Twelfth', 'Free');
  const askDlg = page.locator('[data-slot="starts-ask"]');
  await askDlg.getByText('Turn on Free for Twelfth?').waitFor();
  await askDlg.getByText('Twelfth acts without asking first', { exact: false }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT settings-starts-ask ' + (await page.screenshot()).toString('base64')); }
  await askDlg.getByRole('button', { name: 'Cancel', exact: true }).click();
  await askDlg.waitFor({ state: 'detached' });
  await settled('Default mode for Twelfth', 'Ask');
  assert.equal(await w.count(), 1, 'Cancel closed only the question, not Settings');
  await choose('Default mode for Twelfth', 'Free');
  await askDlg.getByRole('button', { name: "Turn on, don't show again", exact: true }).click();
  await settled('Default mode for Twelfth', 'Free');
  assert.deepEqual(await stored(), ['Free', '1']);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT settings-starts ' + (await page.screenshot()).toString('base64')); }
  // A refusal keeps what P9 has and says so.
  await page.evaluate(() => { window.refuse = true; });
  await choose('Default model for Twelfth', 'Deep (default)');
  await w.getByRole('alert').filter({ hasText: 'Not saved: P9 did not take it. Try again in a moment.' }).waitFor();
  await settled('Default model for Twelfth', 'quick');
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { set: { twelfth: { model: 'quick' } } }, { set: { twelfth: { effort: 'high' } } }, { set: { twelfth: { mode: 'Ask' } } },
    { set: { twelfth: { mode: 'Free' } } }, { set: { twelfth: { model: 'deep' } } },
  ]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus has Provider profiles: add, edit and remove, the key or a key command, the not-encrypted warning', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.saves = []; window.removes = []; window.links = []; window.reads = 0; window.refuse = false;
    // The daemon's list, as GET /profiles answers it (no key, only what kind is saved).
    let list = [{ id: '11111111-1111-4111-8111-111111111111', name: 'Cloud', baseUrl: 'https://cloud.example/api', models: ['m1', 'm2'], secret: 'key' }];
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      openLink: async href => { window.links.push(href); },
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [] } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }] } };
        if (action === 'profiles') { window.reads++; return { status: 200, body: { profiles: list } }; }
        if (action === 'profileSave') {
          window.saves.push(body);
          if (window.refuse) return { status: 400, body: { error: 'bad-profile' } };
          const { key, command, ...p } = body, was = list.find(x => x.id === p.id);
          const secret = key ? 'key' : command ? 'command' : was?.secret ?? 'none';
          list = was ? list.map(x => x.id === p.id ? { ...x, ...p, secret } : x) : [...list, { ...p, id: '22222222-2222-4222-8222-222222222222', secret }];
          return { status: 200, body: { ok: true } };
        }
        if (action === 'profileRemove') { window.removes.push(body); list = list.filter(x => x.id !== body.id); return { status: 200, body: { ok: true } }; }
        if (action === 'notices' || action === 'autoArchive' || action === 'idleStop') return new Promise(() => {});
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForFunction(() => window.reads >= 1);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"]').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const g = page.locator('[data-slot="profiles"]');
  await g.waitFor({ timeout: 15000 });
  // The saved profile: its address, models and what kind of key, never the key.
  await g.getByText('https://cloud.example/api · m1, m2 · Key saved').waitFor();
  const reads = await page.evaluate(() => window.reads);
  // Add: the address links open outside, a plain http address warns in red, and a refusal keeps the form with the reason.
  await g.getByRole('button', { name: 'Add a profile' }).click();
  const form = page.locator('[data-slot="profile-form"]');
  await form.getByRole('link', { name: 'ollama.com' }).click();
  assert.deepEqual(await page.evaluate(() => window.links), ['https://ollama.com/']);
  await form.getByText('openrouter.ai').locator('xpath=..').getByText('(not checked with P9)').waitFor();
  await form.getByLabel('Name', { exact: true }).fill('Home box');
  await form.getByLabel('Base URL').fill('http://10.0.0.5:11434');
  await form.getByText('Not encrypted: anyone on the network path can read the chat and the key.').waitFor();
  await form.getByLabel('Models').fill('llama3\n\n  qwen2  ');
  await form.getByLabel('Or a command that prints the key').fill('  pass show home  ');
  if (!process.env.GITHUB_ACTIONS) { await form.scrollIntoViewIfNeeded(); await page.waitForTimeout(500); console.log('P9_SHOT profiles-form ' + (await page.screenshot()).toString('base64')); }
  await page.evaluate(() => { window.refuse = true; });
  await form.getByRole('button', { name: 'Save' }).click();
  await form.getByText(/^Not saved\. It needs a name/).waitFor();
  await page.evaluate(() => { window.refuse = false; });
  await form.getByRole('button', { name: 'Save' }).click();
  await form.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.saves.at(-1)), { name: 'Home box', baseUrl: 'http://10.0.0.5:11434', models: ['llama3', 'qwen2'], command: 'pass show home' });
  // The live store read its profiles again, and the list is that read.
  await g.getByText('http://10.0.0.5:11434 (not encrypted) · llama3, qwen2 · Key from a command').waitFor();
  assert.ok(await page.evaluate(() => window.reads) > reads, 'the profiles were read again after the save');
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(500); console.log('P9_SHOT profiles ' + (await page.screenshot()).toString('base64')); }
  // Edit: the form is filled, the key is never shown, and a new address with a saved key asks for the key again.
  await g.getByRole('button', { name: 'Edit' }).first().click();
  assert.equal(await form.getByLabel('Name', { exact: true }).inputValue(), 'Cloud');
  assert.equal(await form.getByLabel('Models').inputValue(), 'm1\nm2');
  assert.equal(await form.getByLabel('Key', { exact: true }).inputValue(), '');
  await form.getByText('Empty keeps what is saved, unless the base URL changes: then type it again.', { exact: false }).waitFor();
  const n = await page.evaluate(() => window.saves.length);
  await form.getByLabel('Base URL').fill('https://other.example/api');
  await form.getByRole('button', { name: 'Save' }).click();
  await form.getByText('The base URL changed, so the saved key is not sent to the new address.', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => window.saves.length), n, 'nothing sent without the key');
  await form.getByLabel('Key', { exact: true }).fill('sk-new');
  await form.getByRole('button', { name: 'Save' }).click();
  await form.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.saves.at(-1)), { id: '11111111-1111-4111-8111-111111111111', name: 'Cloud', baseUrl: 'https://other.example/api', models: ['m1', 'm2'], key: 'sk-new' });
  await g.getByText('https://other.example/api · m1, m2 · Key saved').waitFor();
  assert.equal((await page.content()).includes('sk-new'), false, 'the page holds no key after Save');
  // Cancel sends nothing; Remove sends the id and the row goes.
  await g.getByRole('button', { name: 'Edit' }).first().click();
  await form.getByRole('button', { name: 'Cancel' }).click();
  await form.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.saves.length), n + 1);
  await g.getByRole('button', { name: 'Remove' }).first().click();
  await g.getByText('https://other.example/api', { exact: false }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.removes), [{ id: '11111111-1111-4111-8111-111111111111' }]);
  await g.getByText('Home box').waitFor();
  assert.deepEqual(errors, []);
});

test('/next: Settings → General has Delegation and Sprints: each worker\'s provider, model and effort through the daemon', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let set = { start: 'ask', max: 2, workers: [{ agent: '', model: '', effort: '' }, { agent: 'codex', model: 'old', effort: '' }] };
    const agents = [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }, { id: 'codex', name: 'Codex', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }];
    // Claude's chats have reported their models and efforts; Codex's have not.
    const lists = { claude: { state: 'ok', at: 1, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] },
      pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'profiles') return { status: 200, body: { profiles: [{ id: 'cloud', name: 'Cloud', models: ['m1', 'm2'] }] } };
        if (action === 'delegation') {
          if (!Object.keys(body).length) return { status: 200, body: set };
          window.calls.push(body);
          if (window.refuse) return { status: 400, body: { error: 'refused' } };
          set = body; return { status: 200, body: set };
        }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  // The agents and profiles are read before Settings opens, as a window open for a while has them.
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const g = page.locator('[data-slot="settings-delegation"]');
  await g.waitFor({ timeout: 15000 });
  const pick = name => g.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, w]) => { const b = document.querySelector(`[data-slot="settings-delegation"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === w; }, [name, want]);
  // A pick's menu: its choices, or one chosen by its name.
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allTextContents(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }); return all; };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // Read from the daemon: Ask me first, 2 workers; Worker 2's saved model is still shown though Codex lists none yet.
  await settled('Who may start workers', 'ask'); await settled('Workers per chat', '2');
  await settled('Worker 1 agent', ''); await settled('Worker 2 model', 'old');
  assert.deepEqual(await options('Worker 1 agent'), ['The parent chat\'s', 'Claude', 'Codex', 'Cloud']);
  assert.equal(await pick('Worker 1 model').count(), 0, 'no model until a provider is picked');
  await g.getByText('Start one Codex chat first: its models and efforts are listed here after that.').waitFor();
  await page.locator('[data-slot="settings-sprints"]').getByText('A branch per worker').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); console.log('P9_SHOT delegation ' + (await page.screenshot()).toString('base64')); }
  // A provider: its models and efforts as its chats reported them; a new provider starts with none set.
  await choose('Worker 1 agent', 'Claude');
  await settled('Worker 1 model', '');
  assert.deepEqual(await options('Worker 1 model'), ['Not set', 'Deep', 'Quick']);
  assert.deepEqual(await options('Worker 1 effort'), ['Not set', 'High', 'Low']);
  await choose('Worker 1 model', 'Quick'); await settled('Worker 1 model', 'quick');
  await choose('Worker 1 effort', 'Low'); await settled('Worker 1 effort', 'low');
  // A profile starts on its first model, with its own model list and Claude's efforts.
  await choose('Worker 1 agent', 'Cloud');
  await settled('Worker 1 model', 'm1'); await settled('Worker 1 effort', '');
  assert.deepEqual(await options('Worker 1 model'), ['Not set', 'm1', 'm2']);
  // More workers: one more row, unset; who may start them.
  await choose('Workers per chat', '3'); await settled('Worker 3 agent', '');
  await choose('Who may start workers', 'Agent decides'); await settled('Who may start workers', 'agent');
  // A refusal keeps what P9 has and says so.
  await page.evaluate(() => { window.refuse = true; });
  await choose('Workers per chat', '1');
  await g.getByText('Not saved: P9 did not take it. Try again in a moment.').waitFor();
  await settled('Workers per chat', '3');
  const blank = { agent: '', model: '', effort: '' }, cloud = { agent: 'profile:cloud', model: 'm1', effort: '' }, codex = { agent: 'codex', model: 'old', effort: '' };
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { start: 'ask', max: 2, workers: [{ agent: 'claude', model: '', effort: '' }, codex] },
    { start: 'ask', max: 2, workers: [{ agent: 'claude', model: 'quick', effort: '' }, codex] },
    { start: 'ask', max: 2, workers: [{ agent: 'claude', model: 'quick', effort: 'low' }, codex] },
    { start: 'ask', max: 2, workers: [cloud, codex] },
    { start: 'ask', max: 3, workers: [cloud, codex, blank] },
    { start: 'agent', max: 3, workers: [cloud, codex, blank] },
    { start: 'agent', max: 1, workers: [cloud] },
  ]);
  assert.deepEqual(errors, []);
});

test('live store: the cards an agent pinned, a card replaced by its id, taken down by unpin, and worker reports left out', async (t) => {
  const R = 'ready-' + B;
  const b = bridge({ history: [...HISTORY, ev(9, A, 'card', { id: 'status', kind: 'note', text: 'Deploying' }), ev(10, A, 'card', { id: R, kind: 'report', text: 'Done' })] });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const cards = () => store.getState().chats.find(c => c.id === A).cards;
  await until(store, s => s.chats.find(c => c.id === A).cards.length === 1);
  assert.deepEqual(cards(), [{ id: 'status', kind: 'note', text: 'Deploying' }], 'the pinned card, not the worker report');
  b.push(ev(11, A, 'card', { id: 'status', kind: 'note', text: 'Deployed' }), ev(12, A, 'card', { id: 'risks', kind: 'list', text: '- none' }));
  await until(store, s => s.chats.find(c => c.id === A).cards.length === 2);
  assert.deepEqual(cards().map(c => [c.id, c.text]), [['status', 'Deployed'], ['risks', '- none']], 'the same id replaced in its place, a new one after it');
  b.push(ev(13, A, 'unpin', { id: 'status' }));
  await until(store, s => s.chats.find(c => c.id === A).cards.length === 1);
  assert.deepEqual(cards().map(c => c.id), ['risks'], 'unpin takes it down');
});

test('/next: the cards an agent pinned show above the composer, with their id and kind, Markdown drawn and HTML as text', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = [...HISTORY,
    ev(9, A, 'card', { id: 'status', kind: 'note', text: 'Deploy is **green**. <b>raw</b> ![chart](https://x.test/c.png)' }),
    ev(10, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'Worker done' }),
    ev(11, A, 'card', { id: 'risks', kind: 'list', text: '- none left\n- one watched' })];
  await page.addInitScript(({ LIST, history }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 11 } };
      if (action === 'events' && body.only) {
        const more = Array.from({ length: +(sessionStorage.getItem('more') ?? 0) }, (_, i) => ({ ...history[0], cursor: 20 + i, type: 'card', data: { id: 'n' + i, kind: 'note', text: 'line\n'.repeat(6) } }));
        return { status: 200, body: { events: [...history, ...more].filter(e => body.only.includes(e.conversation)), cursor: 11 } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  const card = page.locator('[data-slot="pinned-card"]');
  await card.first().waitFor();
  assert.deepEqual(await card.evaluateAll(e => e.map(x => x.dataset.card)), ['status', 'risks'], 'the pinned cards in order; the worker report is not one');
  assert.equal(await card.first().locator('div').first().textContent(), 'status · note');
  assert.equal(await card.first().locator('strong').textContent(), 'green', 'Markdown drawn');
  assert.match(await card.first().textContent(), /<b>raw<\/b>/, 'HTML shown as text');
  assert.equal(await card.first().locator('img, b').count(), 0, 'no picture and no raw tag drawn');
  assert.deepEqual(await card.nth(1).locator('li').allTextContents(), ['none left', 'one watched']);
  const box = await page.getByRole('textbox', { name: 'Message composer' }).boundingBox(), last = await card.last().boundingBox();
  assert.ok(last.y + last.height <= box.y, 'above the composer');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT pinned-cards ' + (await page.screenshot()).toString('base64'));
  // Many long cards: the stack stops at its height and scrolls, so the thread above keeps its room.
  await page.evaluate(() => sessionStorage.setItem('more', '8'));
  await page.reload();
  await card.nth(9).waitFor({ state: 'attached' });
  const stack = await page.locator('[data-slot="pinned-cards"]').evaluate(e => ({ h: e.clientHeight, sh: e.scrollHeight, vh: innerHeight }));
  assert.ok(stack.h <= stack.vh * 0.35 + 1 && stack.sh > stack.h, 'capped at about a third of the window, the rest scrolls: ' + JSON.stringify(stack));
  assert.deepEqual(errors, []);
});

test('live store: the newest worker report shows above the composer, its line left out of the chat until it is closed, and an archived worker\'s never', async (t) => {
  const b = bridge({ history: [...HISTORY, ev(9, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'B is done' })] });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const chat = () => store.getState().chats.find(c => c.id === A);
  const lines = () => chat().messages.filter(m => m.author === 'Worker report').map(m => m.text);
  await until(store, s => s.chats.find(c => c.id === A).report);
  assert.deepEqual(({ ...chat().report, key: typeof chat().report.key }), { key: 'string', text: 'B is done', worker: 'Old chat' }, 'the report and its worker');
  assert.ok(!lines().includes('B is done'), 'not also a line in the chat');
  store.closeReport(A);
  assert.equal(chat().report, null, 'closed');
  assert.ok(lines().includes('B is done'), 'it stays in the chat as its line');
  b.push(ev(10, A, 'card', { id: 'ready-' + C, kind: 'report', text: 'C is done' }));
  await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.author === 'Worker report' && m.text === 'C is done'));
  assert.equal(chat().report, null, 'an archived worker\'s report is not shown, and the closed one stays closed');
  b.push(ev(11, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'B is done' })); await b.polled(11);
  assert.equal(chat().report, null, 'the closed report sent again unchanged is not new: it stays closed');
  b.push(ev(13, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'B again: done twice' }));
  await until(store, s => s.chats.find(c => c.id === A).report?.text === 'B again: done twice');
  assert.ok(!lines().includes('B again: done twice'), 'a new report from the same worker shows again');
  // Archived while its report shows: the report leaves, and its line is back in the chat.
  b.push(ev(14, B, 'archived', { archived: true }));
  await until(store, s => s.chats.find(c => c.id === A).report === null);
  assert.ok(lines().includes('B again: done twice'), 'the archived worker\'s report is a line in the chat');
});

test('/next: the worker report shows folded to its title above the composer, slides up and down, and its x closes it for good', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = [...HISTORY, ev(9, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'Shipped **4b33af2a**.\n- tests green' })];
  await page.addInitScript(({ LIST, history }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      return new Promise(() => {});
    } };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const composer = page.getByRole('textbox', { name: 'Message composer' });
  await composer.waitFor({ timeout: 15000 });
  const rep = page.locator('[data-slot="worker-report"]');
  const title = rep.getByRole('button', { name: 'Worker report · Old chat' });
  await title.waitFor();
  assert.equal(await title.getAttribute('aria-expanded'), 'false');
  assert.equal(await rep.locator('[data-md]').count(), 0, 'folded: only its title');
  assert.equal(await page.getByText('Shipped').count(), 0, 'not also a line in the chat');
  const box = await composer.boundingBox(), r = await rep.boundingBox();
  assert.ok(r.y + r.height <= box.y, 'above the composer');
  await title.click();
  assert.equal(await rep.locator('strong').textContent(), '4b33af2a', 'slid up: the report as Markdown');
  assert.deepEqual(await rep.locator('li').allTextContents(), ['tests green']);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-report ' + (await page.screenshot()).toString('base64'));
  await title.click();
  assert.equal(await rep.locator('[data-md]').count(), 0, 'slid down again');
  await rep.getByRole('button', { name: 'Close the worker report' }).click();
  await rep.waitFor({ state: 'detached' });
  const kept = page.locator('[data-md]', { hasText: 'Shipped 4b33af2a.' });
  await kept.waitFor();
  assert.equal(await kept.locator('strong').textContent(), '4b33af2a', 'closed, it stays in the chat, drawn as Markdown');
  assert.equal(await page.getByText('Worker report', { exact: true }).count(), 1, 'under its own name');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-report-kept ' + (await page.screenshot()).toString('base64'));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('p9-reports-closed')).length), 1, 'kept under the old screen\'s key');
  await page.reload();
  await composer.waitFor({ timeout: 15000 });
  await kept.waitFor();
  assert.equal(await rep.count(), 0, 'still closed after a reload');
  assert.deepEqual(errors, []);
});

test('/next: on a phone, a chat another chat started sits right under it, and a family with a running chat keeps its place', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // Each child is newer than its parent, so by age alone it would be listed above it.
  const id = n => `${n}${n}${n}${n}${n}${n}${n}${n}-0000-4000-8000-000000000000`, at = (n, s) => ({ created: T0 + s, used: T0 + s });
  const list = [
    { id: id(1), provider: 'claude', title: 'Lead', folder: '/w', project: 'p1', state: 'idle', ...at(1, 1000) },
    { id: id(2), provider: 'claude', title: 'Worker one', folder: '/w', project: 'p1', state: 'idle', parent: id(1), ...at(2, 5000) },
    { id: id(3), provider: 'codex', title: 'Helper of one', folder: '/w', project: 'p1', state: 'idle', parent: id(2), ...at(3, 9000) },
    { id: id(4), provider: 'claude', title: 'Sprint', folder: '/w', project: 'p1', state: 'idle', ...at(4, 2000) },
    { id: id(5), provider: 'claude', title: 'Sprint worker', folder: '/w', project: 'p1', state: 'turn', parent: id(4), ...at(5, 8000) },
    { id: id(6), provider: 'claude', title: 'Gone lead', folder: '/w', project: 'p1', state: 'idle', archived: true, ...at(6, 500) },
    { id: id(7), provider: 'claude', title: 'Left on its own', folder: '/w', project: 'p1', state: 'idle', parent: id(6), ...at(7, 7000) },
  ];
  await page.addInitScript(list => {
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 0 } };
        return new Promise(() => {});
      },
    };
  }, list);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 15000 });
  await page.locator('[data-slot="sidebar-thread-card"]').first().waitFor({ timeout: 15000 });
  const rows = slot => page.evaluate(s => [...document.querySelectorAll(`[data-slot="${s}"] [data-slot="sidebar-thread"]`)]
    .map(r => [r.querySelector('[data-slot="sidebar-thread-card"]').textContent.match(/Lead|Worker one|Helper of one|Sprint worker|Sprint|Left on its own/)[0], Number(r.dataset.depth ?? 0)]), slot);
  // One list, newest family head first: a child under its parent, a grandchild under that; a chat whose parent is
  // archived stands on its own; the running worker does not lift its family.
  const all = await rows('sidebar-chats');
  assert.deepEqual(all, [['Left on its own', 0], ['Sprint', 0], ['Sprint worker', 1], ['Lead', 0], ['Worker one', 1], ['Helper of one', 2]]);
  const lead = all.findIndex(([n]) => n === 'Lead');
  // Indented on screen, one step each.
  const left = await page.evaluate(() => [...document.querySelectorAll('[data-slot="sidebar-chats"] [data-slot="sidebar-thread"]')].map(r => Math.round(r.getBoundingClientRect().left)));
  const steps = [left[lead + 1] - left[lead], left[lead + 2] - left[lead + 1]];
  assert.ok(steps.every(s => s >= 11 && s <= 13), `one 12 px step in for each level (${steps})`);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-family ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
});

test('/next: a worker chat has Notes, its notes file read again each time it opens, with the old words for no file and a failed read', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const history = [ev(1, A, 'user', { text: 'Build it' }), chunk(2, A, 'Done.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  const list = LIST.map(c => c.id === A ? { ...c, title: 'Builder', parent: B } : c);
  await page.addInitScript(({ list, history }) => {
    window.__notes = { status: 200, body: { text: '## Now\n- doing: the header\n\n## Log\n- 04:10 tests green' } }; window.__asked = [];
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'notes') { window.__asked.push(body.id); if (window.__notes === 'throw') throw new Error('gone'); return window.__notes; }
        return new Promise(() => {});
      },
    };
  }, { list, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const btn = page.locator('[data-slot="notes-button"]'), dlg = page.locator('[data-slot="worker-notes"]'), text = dlg.locator('[data-notes-text]');
  assert.equal(await btn.getAttribute('title'), "This worker's notes file, read-only");
  await btn.click();
  await dlg.getByText('Notes · Builder', { exact: true }).waitFor();
  await page.waitForFunction(() => document.querySelector('[data-notes-text]')?.textContent.includes('tests green'));
  assert.equal(await text.textContent(), '## Now\n- doing: the header\n\n## Log\n- 04:10 tests green', 'the file as it is, read-only text');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-notes ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  // Read again on each open: the file changed, then is gone, then the read fails.
  for (const [answer, want] of [[{ status: 200, body: { text: '## Now\n- doing: the dialog' } }, '## Now\n- doing: the dialog'],
    [{ status: 200, body: { text: '' } }, '(empty)'], [{ status: 404, body: { error: 'no-notes' } }, 'This worker has no notes file yet.'],
    [{ status: 500, body: { error: 'EACCES' } }, 'The notes could not be read.'], ['throw', 'The notes could not be read.']]) {
    await page.evaluate((a) => { window.__notes = a; }, answer);
    await btn.click();
    await page.waitForFunction((w) => document.querySelector('[data-notes-text]')?.textContent === w, want);
    await dlg.getByRole('button', { name: 'Close' }).click();
    await dlg.waitFor({ state: 'detached' });
  }
  assert.deepEqual(await page.evaluate(() => window.__asked), [A, A, A, A, A, A], 'one read per open, for this chat');
  // A chat with no parent has no Notes.
  await page.getByText('Old chat', { exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="notes-button"]'));
  assert.deepEqual(errors, []);
});


// The live Files panel: the Current project's tree (a linked project by its folder, a P9 project by its id), search, the
// Workspace scope kept, and a file in the modal editor: save, the changed-on-disk choices, a refused save's words, Discard,
// an image and a project's own file read-only. The page reads only through window.p9.mission.
test('/next: the live Files panel browses the project, opens a file in the editor, saves, handles a disk change, shows an image and a read-only project file', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const P3 = '44444444-4444-4444-8444-444444444444';
  const list = LIST.map(c => c.id === B ? { ...c, project: P3 } : c);
  await page.addInitScript(({ list, history, P3 }) => {
    window.__saves = []; window.__answers = [];
    window.__disk = { 'proj/README.md': { content: '# Hi\nline two\n', hash: 'h1' }, 'proj/src/a.txt': { content: 'aaa', hash: 'a1' }, 'proj/src/b.py': { content: 'x = 1\n'.repeat(20), hash: 'b1' }, 'top.md': { content: 'top', hash: 't1' } };
    const L = { 'list:proj': [{ name: 'src', dir: true }, { name: 'README.md', dir: false }, { name: 'logo.png', dir: false }, { name: 'fake.png', dir: false }],
      'list:proj/src': [{ name: 'a.txt', dir: false }, { name: 'b.py', dir: false }], 'list:': [{ name: 'proj', dir: true }, { name: 'top.md', dir: false }], 'projectList:': [{ name: 'plan.md', dir: false }] };
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'linked', folder: 'proj' } }, { id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'list' || action === 'projectList') { const e = L[action + ':' + body.path]; return e ? { status: 200, body: { entries: e } } : { status: 404, body: { error: 'ENOENT' } }; }
        if (action === 'read') return window.__disk[body.path] ? { status: 200, body: window.__disk[body.path] } : { status: 404, body: { error: 'not-found' } };
        if (action === 'projectRead') return body.project === P3 && body.path === 'plan.md' ? { status: 200, body: { content: 'the plan', hash: 'p1' } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'image' && body.path === 'proj/fake.png') return { status: 415, body: { error: 'not-an-image' } };
        if (action === 'image') return { status: 200, body: { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' } };
        if (action === 'save') { window.__saves.push(body); const a = window.__answers.shift(); return a === 'hold' ? new Promise(r => { window.__release = r; }) : a; }
        return { status: 400, body: { error: 'request-refused' } };
      },
    };
  }, { list, history: HISTORY, P3 });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const panel = page.locator('[data-slot="files-panel"]'), where = panel.locator('[data-slot="files-where"]');
  const ed = page.locator('[data-slot="file-editor"]'), text = ed.locator('[data-slot="file-text"]'), foot = ed.locator('[data-slot="file-foot"]');
  const toast = (w) => page.locator('[data-slot="toast-title"]', { hasText: w }).first().waitFor();
  // The folder button opens the panel on the chat's project folder; a folder is read when opened; search keeps matching files.
  await page.click('[data-slot="workspace-folder-btn"]');
  await where.getByText('proj', { exact: true }).waitFor();
  await panel.locator('[data-dir="proj/src"]').click();
  await panel.locator('[data-file="proj/src/a.txt"]').waitFor();
  await panel.getByLabel('Search files').fill('read');
  await panel.locator('[data-file="proj/src/a.txt"]').waitFor({ state: 'detached' });
  assert.ok(await panel.locator('[data-file="proj/README.md"]').isVisible(), 'a matching file stays');
  await panel.getByLabel('Search files').fill('');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-panel ' + (await page.screenshot()).toString('base64'));
  // A code file opens in the editor and has Preview: a Code Block in the file's language, coloured; Edit goes back to the text.
  await panel.locator('[data-file="proj/src/b.py"]').click();
  await ed.waitFor();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'x = 1\n'.repeat(20));
  await foot.getByRole('button', { name: 'Preview' }).click();
  const view = ed.locator('[data-slot="file-rendered"] [data-slot="code-block"]');
  await view.getByRole('button', { name: 'Language: Python' }).waitFor();
  await view.locator('span[style*="--shiki-token"]').first().waitFor({ timeout: 10000 });
  assert.equal(await view.getByRole('button', { name: 'Show more' }).count(), 0, 'the Preview of a file shows all of it, unfolded');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-code ' + (await page.screenshot()).toString('base64'));
  await foot.getByRole('button', { name: 'Edit' }).click();
  await text.waitFor();
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'hidden' });
  // A file opens in the editor with its text; an edit is a draft, Ctrl S saves it with the hash it was read with.
  await panel.locator('[data-file="proj/README.md"]').click();
  await ed.waitFor();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === '# Hi\nline two\n');
  assert.equal(await panel.locator('[data-file="proj/README.md"]').getAttribute('aria-current'), 'true', 'the open file is marked in the tree');
  // The first save's answer carries the text the daemon wrote (another than the one sent): the editor shows it, saved.
  await page.evaluate(() => window.__answers.push({ status: 200, body: { hash: 'h2', content: '# Hi\nmine, as written\n' } }, { status: 409, body: { diskContent: 'disk text', diskHash: 'h3' } },
    { status: 409, body: { diskContent: 'disk again', diskHash: 'h4' } }, { status: 200, body: { hash: 'h5' } }, { status: 500, body: { error: 'EACCES' } }));
  await text.fill('# Hi\nmine\n');
  await foot.getByText('draft', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-editor ' + (await page.screenshot()).toString('base64'));
  await text.press('Control+s');
  await toast('Saved proj/README.md');
  await foot.getByText('saved', { exact: true }).waitFor();
  assert.equal(await text.inputValue(), '# Hi\nmine, as written\n', 'the editor shows the text the file holds');
  // Changed on disk: the bar says so; Load disk version takes the disk's text and hash.
  await text.fill('second');
  await text.press('Control+s');
  await toast('proj/README.md changed on disk since you opened it. Your text is still here.');
  const bar = ed.locator('[data-slot="file-conflict"]');
  await bar.getByText('Changed on disk since you opened it. Your text is still here.').waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-conflict ' + (await page.screenshot()).toString('base64'));
  await bar.getByRole('button', { name: 'Load disk version' }).click();
  await bar.waitFor({ state: 'detached' });
  assert.equal(await text.inputValue(), 'disk text');
  // Again, then Save mine over it saves with the disk's hash.
  await text.fill('third');
  await text.press('Control+s');
  await bar.getByRole('button', { name: 'Save mine over it' }).click();
  await bar.waitFor({ state: 'detached' });
  // A refused save says why, in words, and keeps the text; Discard reads the file again.
  await text.fill('fourth');
  // Ctrl S saves from anywhere in the editor, here with a button focused, not only from the text.
  await foot.getByRole('button', { name: 'Discard' }).press('Control+s');
  await toast('Could not save proj/README.md: no permission to write it (EACCES). Your text is still here.');
  assert.equal(await text.inputValue(), 'fourth');
  assert.deepEqual(await page.evaluate(() => window.__saves), [
    { path: 'proj/README.md', hash: 'h1', content: '# Hi\nmine\n' }, { path: 'proj/README.md', hash: 'h2', content: 'second' },
    { path: 'proj/README.md', hash: 'h3', content: 'third' }, { path: 'proj/README.md', hash: 'h4', content: 'third' },
    { path: 'proj/README.md', hash: 'h5', content: 'fourth' }]);
  await foot.getByRole('button', { name: 'Discard' }).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === '# Hi\nline two\n');
  assert.equal(await page.evaluate(() => window.__saves.length), 5, 'Discard sends no save');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // A clean file changed on disk meanwhile opens as it is now, not as it was first read.
  await page.evaluate(() => { window.__disk['proj/README.md'] = { content: 'an agent wrote this', hash: 'h6' }; });
  await panel.locator('[data-file="proj/README.md"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'an agent wrote this');
  // Reopened when its re-read fails: it says Not readable, with no text box holding the copy read before.
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  await page.evaluate(() => { window.__gone = window.__disk['proj/README.md']; delete window.__disk['proj/README.md']; });
  await panel.locator('[data-file="proj/README.md"]').click();
  await ed.getByText('Not readable: not-found', { exact: true }).waitFor();
  assert.equal(await text.count(), 0, 'no text box with the old copy');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  await page.evaluate(() => { window.__disk['proj/README.md'] = window.__gone; });
  await panel.locator('[data-file="proj/README.md"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'an agent wrote this');
  // A save's answer that lands after another file opened stays off that file: no bar, and its draft is kept.
  await page.evaluate(() => window.__answers.push('hold'));
  await text.fill('late');
  await text.press('Control+s');
  await page.waitForFunction(() => window.__release);
  // A save on its way cannot be called back, so Discard waits for it.
  assert.equal(await foot.getByRole('button', { name: 'Discard' }).isDisabled(), true, 'Discard is disabled while a save is on its way');
  // The same file opened again while its save is held still waits for it.
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  await panel.locator('[data-file="proj/README.md"]').click();
  await ed.waitFor();
  assert.equal(await foot.getByRole('button', { name: 'Discard' }).isDisabled(), true, 'reopened, Discard still waits for the held save');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  await panel.locator('[data-file="proj/src/a.txt"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'aaa');
  await text.fill('b draft');
  await page.evaluate(() => window.__release({ status: 409, body: { diskContent: 'README on disk', diskHash: 'h7' } }));
  await toast('proj/README.md changed on disk since you opened it. Your text is still here.');
  assert.equal(await ed.locator('[data-slot="file-conflict"]').count(), 0, 'the other file shows no conflict bar');
  assert.equal(await text.inputValue(), 'b draft');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // An image shows read-only.
  await panel.locator('[data-file="proj/logo.png"]').click();
  await ed.locator('img[src^="data:image/png;base64,"]').waitFor();
  assert.ok(await foot.getByText('Read-only', { exact: true }).isVisible());
  assert.equal(await text.count(), 0, 'an image has no text box to edit');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // A file named like an image that is not one says so, from the daemon's answer.
  await panel.locator('[data-file="proj/fake.png"]').click();
  await ed.getByText('Not a PNG, JPEG, GIF or WebP image. P9 checks the file\'s first bytes, not its name.').waitFor();
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // The Workspace scope lists the workspace and is kept.
  await panel.getByRole('button', { name: 'Workspace' }).click();
  await where.getByText('Workspace', { exact: true }).waitFor();
  await panel.locator('[data-file="top.md"]').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('eh-file-scope')), 'workspace');
  await panel.getByRole('button', { name: 'Current project' }).click();
  // A chat in a P9 project: its own files, by id, read-only.
  await page.getByText('Old chat', { exact: true }).click();
  await where.getByText('Plans / files', { exact: true }).waitFor();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'the plan');
  assert.equal(await text.getAttribute('readonly'), '', 'a project file is read-only');
  assert.ok(await foot.getByText('Read-only', { exact: true }).isVisible());
  await ed.getByText('plan.md', { exact: true }).first().waitFor();
  // Switching chats switches Current project both ways: back to the folder project's chat, then again to the P9 one.
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await where.getByText('proj', { exact: true }).waitFor();
  await panel.locator('[data-file="proj/README.md"]').waitFor();
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await where.getByText('Plans / files', { exact: true }).waitFor();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'the plan');
  // At phone width the panel is in the cards' drawer, and the editor opens over it.
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'the plan'
    && document.querySelector('[data-slot="file-editor"]').getAnimations().every(a => a.playState === 'finished'));
  assert.ok(await text.isVisible(), 'the editor shows over the drawer');
  // A refused save's notice leaves the editor's Save and Discard in reach.
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  if (!(await panel.isVisible())) await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await panel.getByRole('button', { name: 'Workspace' }).click();
  await panel.locator('[data-file="top.md"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'top');
  await page.evaluate(() => window.__answers.push({ status: 500, body: { error: 'EACCES' } }));
  await text.fill('top, edited');
  await text.press('Control+s');
  await toast('Could not save top.md: no permission to write it (EACCES). Your text is still here.');
  await foot.getByRole('button', { name: 'Save' }).click({ trial: true, timeout: 3000 });
  await foot.getByRole('button', { name: 'Discard' }).click({ trial: true, timeout: 3000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-editor-phone ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
});

// The Files panel's New file, New folder, rename and delete: each one guarded route through window.p9.mission (fileMake,
// fileRename, fileRemove), a name with a slash or .. refused before it is sent, the route's refusal shown in words in the
// ask, one request per click, delete asked first and sent with the hash of the bytes read just then, a draft moved with its
// file's new name, and none of it on a project's own files.
test('/next Files panel: New file, New folder, rename and delete go through the guarded routes, ask first and show refusals', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const P3 = '44444444-4444-4444-8444-444444444444', PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const list = LIST.map(c => c.id === B ? { ...c, project: P3 } : c);
  await page.addInitScript(({ list, history, P3, PNG }) => {
    window.__calls = []; window.__answers = [];
    window.__dirs = { proj: [{ name: 'src', dir: true }, { name: 'README.md', dir: false }, { name: 'logo.png', dir: false }], 'proj/src': [], '': [{ name: 'proj', dir: true }] };
    window.__disk = { 'proj/README.md': { content: '# Hi', hash: 'a'.repeat(64) } };
    const parent = (p) => p.split('/').slice(0, -1).join('/'), base = (p) => p.split('/').pop();
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'linked', folder: 'proj' } }, { id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'list') return window.__dirs[body.path] ? { status: 200, body: { entries: window.__dirs[body.path] } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'projectList') return { status: 200, body: { entries: [{ name: 'plan.md', dir: false }] } };
        if (action === 'read') return window.__disk[body.path] ? { status: 200, body: window.__disk[body.path] } : { status: 404, body: { error: 'not-found' } };
        if (action === 'image') return { status: 200, body: { mimeType: 'image/png', data: PNG } };
        if (!action.startsWith('file')) return { status: 400, body: { error: 'request-refused' } };
        window.__calls.push([action, body]);
        const a = window.__answers.shift();
        if (a === 'hold') return new Promise(r => { window.__release = r; });
        if (a) return a;
        const dir = window.__dirs[parent(body.path)];
        if (action === 'fileMake') { dir.push({ name: base(body.path), dir: body.folder }); if (body.folder) window.__dirs[body.path] = []; return { status: 201, body: { kind: 'created' } }; }
        if (action === 'fileRename') { dir.find(e => e.name === base(body.path)).name = base(body.to); window.__disk[body.to] = window.__disk[body.path]; return { status: 200, body: { kind: 'moved' } }; }
        dir.splice(dir.findIndex(e => e.name === base(body.path)), 1);
        return { status: 200, body: { kind: 'removed' } };
      },
    };
  }, { list, history: HISTORY, P3, PNG });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const panel = page.locator('[data-slot="files-panel"]'), where = panel.locator('[data-slot="files-where"]');
  const ask = page.locator('[data-slot="file-name-ask"]'), name = ask.getByRole('textbox', { name: 'Name' }), note = ask.locator('[data-slot="file-ask-note"]');
  const del = page.locator('[data-slot="file-delete-ask"]');
  const calls = () => page.evaluate(() => window.__calls);
  const menu = async (p, item) => { await panel.locator(`[data-file="${p}"], [data-dir="${p}"]`).hover(); await panel.getByRole('button', { name: 'More for ' + p.split('/').pop() }).click(); await page.getByRole('menuitem', { name: item }).click(); };
  await page.click('[data-slot="workspace-folder-btn"]');
  await where.getByText('proj', { exact: true }).waitFor();
  await panel.locator('[data-file="proj/README.md"]').waitFor();
  // New file in the shown folder: a slash or .. is refused before anything is sent; a good name is made and listed.
  await panel.getByRole('button', { name: 'New file' }).click();
  // A name over 255 bytes (100 three-byte characters) is refused too: file systems count bytes, not characters.
  for (const bad of ['a/b.md', '..', 'a\\b', '語'.repeat(100)]) {
    await name.fill(bad);
    await ask.getByRole('button', { name: 'Create' }).click();
    await note.getByText(/one name, with no \/ or \\/).waitFor();
  }
  assert.deepEqual(await calls(), [], 'a bad name never reaches the route');
  await name.fill('new.md');
  await ask.getByRole('button', { name: 'Create' }).click();
  await ask.waitFor({ state: 'detached' });
  await panel.locator('[data-file="proj/new.md"]').waitFor();
  // New folder from a folder's menu: made inside it, and the folder opens to show it.
  await menu('proj/src', 'New folder…');
  await name.fill('lib');
  await ask.getByRole('button', { name: 'Create' }).click();
  await panel.locator('[data-dir="proj/src/lib"]').waitFor();
  assert.deepEqual(await calls(), [['fileMake', { path: 'proj/new.md', folder: false }], ['fileMake', { path: 'proj/src/lib', folder: true }]]);
  // A double click sends one request.
  await page.evaluate(() => window.__answers.push('hold'));
  await panel.getByRole('button', { name: 'New folder' }).click();
  await name.fill('twice');
  await ask.getByRole('button', { name: 'Create' }).dblclick();
  await page.evaluate(() => window.__release({ status: 201, body: { kind: 'created' } }));
  await ask.waitFor({ state: 'detached' });
  assert.equal((await calls()).filter(([a, b]) => a === 'fileMake' && b.path === 'proj/twice').length, 1, 'one request for a double click');
  // A draft, then rename onto a taken name: the route's refusal shows in the ask, which stays open; then a free name.
  await panel.locator('[data-file="proj/README.md"]').click();
  const text = page.locator('[data-slot="file-text"]');
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === '# Hi');
  await text.fill('# Hi, draft');
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="file-editor"]').waitFor({ state: 'detached' });
  await menu('proj/README.md', 'Rename…');
  assert.equal(await name.inputValue(), 'README.md', 'the rename starts from the name');
  await page.evaluate(() => window.__answers.push({ status: 409, body: { error: 'file-exists' } }));
  await name.fill('new.md');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await note.getByText('Not renamed: that name is taken.').waitFor();
  await name.fill('NOTES.md');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await panel.locator('[data-file="proj/NOTES.md"]').waitFor();
  assert.equal(await panel.locator('[data-file="proj/README.md"]').count(), 0);
  assert.deepEqual((await calls()).filter(([a]) => a === 'fileRename').at(-1), ['fileRename', { path: 'proj/README.md', to: 'proj/NOTES.md' }]);
  await panel.locator('[data-file="proj/NOTES.md"]').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === '# Hi, draft');
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="file-editor"]').waitFor({ state: 'detached' });
  // Delete asks first, says the draft goes too; Cancel sends nothing.
  await menu('proj/NOTES.md', 'Delete…');
  await del.getByText(/unsaved changes/).waitFor();
  await del.getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await calls()).filter(([a]) => a === 'fileRemove').length, 0, 'Cancel deletes nothing');
  // A file changed on disk since it was read: refused, said in the ask; then deleted with the hash read just then.
  await menu('proj/NOTES.md', 'Delete…');
  await page.evaluate(() => window.__answers.push({ status: 409, body: { kind: 'changed' } }));
  await del.getByRole('button', { name: 'Delete', exact: true }).click();
  await del.getByText('Not deleted: it changed on disk since it was read.').waitFor();
  await del.getByRole('button', { name: 'Delete', exact: true }).click();
  await panel.locator('[data-file="proj/NOTES.md"]').waitFor({ state: 'detached' });
  assert.deepEqual((await calls()).filter(([a]) => a === 'fileRemove').at(-1), ['fileRemove', { path: 'proj/NOTES.md', hash: 'a'.repeat(64) }]);
  // A picture is deleted with the hash of its bytes; Delete permanently sends permanent.
  await menu('proj/logo.png', 'Delete…');
  await del.getByRole('button', { name: 'Delete permanently' }).click();
  await panel.locator('[data-file="proj/logo.png"]').waitFor({ state: 'detached' });
  const { createHash } = await import('node:crypto');
  assert.deepEqual((await calls()).at(-1), ['fileRemove', { path: 'proj/logo.png', hash: createHash('sha256').update(Buffer.from(PNG, 'base64')).digest('hex'), permanent: true }]);
  // A folder's menu has no rename or delete (the routes act on one file).
  await panel.locator('[data-dir="proj/src"]').hover();
  await panel.getByRole('button', { name: 'More for src' }).click();
  await page.getByRole('menuitem').first().waitFor();
  assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(), ['New file…', 'New folder…']);
  await page.keyboard.press('Escape');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-edit ' + (await page.screenshot()).toString('base64'));
  // A project's own files: no New buttons, no menus.
  await page.getByText('Old chat', { exact: true }).click();
  await where.getByText('Plans / files', { exact: true }).waitFor();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).waitFor();
  assert.equal(await panel.getByRole('button', { name: /^(New file|New folder|More for)/ }).count(), 0, 'a project\'s own files are not changed here');
  assert.deepEqual(errors, []);
});

// The Files panel's own Send files (the old screen's #xferBtn): the shown folder goes to the same folder on the remote, through
// move.tsx's files ask (with the Syncthing warning), the send's bar, and Sent / Nothing to send / a refusal's words. Only on
// the desktop's local window, never for a project's own files; the move chunk loads on the first press.
test('/next Files panel: Send files asks, sends with its bar, says what was sent, and is shown only for a local desktop folder', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const errors = [];
  const P3 = '44444444-4444-4444-8444-444444444444';
  const list = LIST.map(c => c.id === B ? { ...c, project: P3 } : c);
  const plan = { id: '55555555-5555-4555-8555-555555555555', host: 'box', folder: 'proj', kind: 'conflict', asked: 2, deletes: 1, send: 3, sendBytes: 3 * 1048576, same: 10,
    syncthing: { laptop: [], server: ['docs'] }, summary: { laptopNewer: 1, serverNewer: 1 }, list: [{ path: 'a.txt', text: 'newer here' }], deleteList: ['gone.txt'] };
  const open = async (xfer, status = null) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const scripts = [];
    page.on('request', q => q.url().endsWith('.js') && scripts.push(q.url()));
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ list, history, P3, plan, xfer, status }) => {
      window.__calls = []; window.__plan = plan; window.__run = 'hold'; window.__xfer = null;
      const keep = (name, answer) => async (...args) => { window.__calls.push([name, ...args]); return answer(...args); };
      window.p9 = {
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'linked', folder: 'proj' } }, { id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
        mission: keep('mission', (action, body) => action === 'list' ? { status: 200, body: { entries: [{ name: 'README.md', dir: false }] } } : action === 'projectList' ? { status: 200, body: { entries: [] } } : { status: 400, body: { error: 'request-refused' } }),
        server: keep('server', (...a) => a.length ? { ok: true } : { host: null, last: 'box' }),
        sendToServer: keep('sendToServer', () => ({ status: 200, body: {} })), cancelMove: async () => ({ ok: true }), onMove: () => {},
      };
      if (status) window.p9.getStatus = async () => status;
      if (xfer) Object.assign(window.p9, {
        xferPlan: keep('xferPlan', (...a) => typeof window.__plan === 'function' ? window.__plan(...a) : window.__plan),
        xferFolders: keep('xferFolders', async (kind) => kind === 'folders' ? { status: 403, body: { error: 'unrestricted-only' } } : { status: 200, body: { entries: [{ name: 'app', dir: true }] } }),
        xferRun: keep('xferRun', () => window.__run === 'hold' ? new Promise(r => { window.__done = r; }) : window.__run),
        onXfer: (fn) => { window.__xfer = fn; },
      });
    }, { list, history: HISTORY, P3, plan, xfer, status });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
    await page.click('[data-slot="workspace-folder-btn"]');
    await page.locator('[data-slot="files-panel"] [data-slot="files-where"]').getByText('proj', { exact: true }).waitFor();
    return { page, scripts };
  };
  const calls = (page, name) => page.evaluate(n => window.__calls.filter(c => c[0] === n).map(c => c.slice(1)), name);
  const chunk = scripts => scripts.filter(u => /\/move\.[^/]*\.js$/.test(u)).length;

  const { page, scripts } = await open(true);
  const panel = page.locator('[data-slot="files-panel"]'), btn = panel.locator('[data-slot="files-send"]'), ask = page.locator('[data-slot="xfer-ask"]');
  await btn.waitFor();
  assert.equal(await btn.textContent(), 'Send files');
  assert.match(await btn.getAttribute('title'), /^Copy proj to the same folder on box over P9's own tunnel/);
  assert.equal(chunk(scripts), 0, 'the move chunk waits for the first press');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-button ' + (await page.screenshot()).toString('base64'));

  // A plan that asks: the files that differ, the delete and the Syncthing warning; no "the chat moves".
  await btn.click();
  await ask.getByText('Files changed on both sides', { exact: true }).waitFor();
  assert.equal(chunk(scripts), 1);
  assert.deepEqual(await calls(page, 'xferPlan'), [['proj']]);
  assert.ok(await ask.getByText('proj on box: 3 files to send (3.0 MiB).', { exact: true }).isVisible());
  assert.match(await ask.locator('[data-xfer-syncthing]').innerText(), /Syncthing already syncs this folder.*docs \(server\)/s);
  assert.equal(await btn.isDisabled(), true, 'one send at a time from the panel');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-ask ' + (await page.screenshot()).toString('base64'));
  await ask.getByRole('checkbox', { name: /Delete on the remote too/ }).click();
  await ask.getByRole('button', { name: 'Keep the remote\'s' }).click();
  // The send: its bar from main's p9:xfer events (another send's are not drawn), then what was done.
  await ask.getByText('Sending to box', { exact: true }).waitFor();
  assert.deepEqual(await calls(page, 'xferRun'), [[plan.id, 'server', true]]);
  assert.equal(await calls(page, 'sendToServer').then(c => c.length), 0, 'no chat moves');
  await page.evaluate(id => { window.__xfer({ id: 'other', sent: 9, total: 10 }); window.__xfer({ id, sent: 1048576, total: 2621440 }); }, plan.id);
  await ask.getByText('1.0 MiB of 2.5 MiB', { exact: true }).waitFor();
  const reads = (await calls(page, 'mission')).filter(c => c[0] === 'list').length;
  await page.evaluate(() => window.__done({ sent: 2, received: 1, deletedOnServer: 1, deletedHere: 0, kept: 1 }));
  await ask.getByText('Sent', { exact: true }).waitFor();
  assert.ok(await ask.getByText('2 sent, 1 taken from the remote, 1 deleted on the remote, 1 old copy kept in recovery.', { exact: true }).isVisible());
  await page.waitForFunction(n => window.__calls.filter(c => c[0] === 'mission' && c[1] === 'list').length > n, reads);
  assert.equal(await btn.isDisabled(), false);
  await ask.getByRole('button', { name: 'Close' }).click();
  await ask.waitFor({ state: 'detached' });

  // Nothing to ask and nothing to send: said so, nothing run.
  await page.evaluate(p => { window.__plan = { ...p, asked: 0, deletes: 0, send: 0, syncthing: { laptop: [], server: [] } }; }, plan);
  await btn.click();
  await ask.getByText('Nothing to send', { exact: true }).waitFor();
  assert.ok(await ask.getByText('proj on box already matches this computer (10 files the same).', { exact: true }).isVisible());
  await ask.getByRole('button', { name: 'Close' }).click();
  // Nothing to ask: sent at once; a limit's refusal names its Setting.
  await page.evaluate(p => { window.__plan = { ...p, asked: 0, deletes: 0, syncthing: { laptop: [], server: [] } }; window.__run = { error: 'limit', setting: 'fileMiB', message: 'One file is over the 512 MiB limit.' }; }, plan);
  await btn.click();
  await ask.getByText('One file is over the 512 MiB limit.', { exact: true }).waitFor();
  assert.deepEqual((await calls(page, 'xferRun')).at(-1), [plan.id, null, false]);
  assert.equal(await ask.getByRole('button', { name: 'Open Settings' }).count(), 1);
  await ask.getByRole('button', { name: 'Close' }).click();
  // A plan main refuses: its words.
  await page.evaluate(() => { window.__plan = { error: 'no-server', message: 'No remote yet: add one in Settings > Remote Connect first.' }; });
  await btn.click();
  await ask.getByText('No remote yet: add one in Settings > Remote Connect first.', { exact: true }).waitFor();
  await ask.getByRole('button', { name: 'Close' }).click();
  // While main plans, a dialog says so. A folder the remote lacks: the server folder picker, then the plan again to the folder picked.
  await page.evaluate(p => { window.__plan = (folder, to) => new Promise(r => { window.__planned = () => r(to !== undefined ? { ...p, asked: 0, deletes: 0, send: 0, syncthing: { laptop: [], server: [] } }
    : { error: 'pick-folder', message: 'The remote has no folder proj.' }); }); }, plan);
  await btn.click();
  await ask.getByText('Checking proj…', { exact: true }).waitFor();
  await page.evaluate(() => window.__planned());
  const pick = page.locator('[data-slot="remote-folders"]');
  await pick.getByText('Choose where the files go on the remote', { exact: true }).waitFor();
  await pick.getByText('The remote has no folder proj.', { exact: true }).waitFor();
  await pick.getByRole('button', { name: 'Select' }).click();
  await ask.getByText('Checking proj…', { exact: true }).waitFor(); // the plan again, with the folder picked, says so too
  await page.evaluate(() => window.__planned());
  await ask.getByText('Nothing to send', { exact: true }).waitFor();
  assert.equal((await calls(page, 'xferPlan')).at(-1).length, 2, 'the plan again, with the folder picked');
  await ask.getByRole('button', { name: 'Close' }).click();
  // A P9 project's own files: no Send files.
  await page.getByText('Old chat', { exact: true }).click();
  await panel.locator('[data-slot="files-where"]').getByText('Plans / files', { exact: true }).waitFor();
  assert.equal(await btn.count(), 0, 'not for a project\'s own files');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await btn.waitFor();
  // At phone width the panel is in the cards' drawer, as in the Files panel test.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await btn.waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished))); // the drawer fades in
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-phone ' + (await page.screenshot()).toString('base64'));
  await page.close();
  // A window with no Send files bridge (the phone's, or an old main): no button.
  const other = await open(false);
  await other.page.locator('[data-slot="files-panel"] [data-slot="file-tree"]').waitFor();
  assert.equal(await other.page.locator('[data-slot="files-send"]').count(), 0);
  await other.page.close();
  // A window on the remote (Remote mode): its files are the remote's own, so no Send files.
  const there = await open(true, { status: 'ok', mode: 'server', host: 'box' });
  await there.page.locator('[data-slot="files-panel"] [data-slot="file-tree"]').waitFor();
  await there.page.locator('[data-slot="files-send"]').waitFor({ state: 'detached', timeout: 5000 }); // gone once the status says Remote mode
  await there.page.close();
  assert.deepEqual(errors, []);
});

// A path in a reply (chat-paths.mjs marks it; the daemon finds it through chatPaths) is a link; a click or Enter opens it in
// the Files editor: a workspace file by its path, a file outside the workspace by its real path, a project's own file
// read-only by its project. A path the daemon no longer finds says so and stops being a link; one it never found stays text.
test('/next: a path in a reply opens in the Files editor, at its line; one gone since the reply says so and stops being a link', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const P3 = '44444444-4444-4444-8444-444444444444';
  const list = LIST.map(c => c.id === A ? { ...c, project: P3 } : c);
  const history = [ev(1, A, 'user', { text: 'Where is it?' }),
    chunk(2, A, 'See `docs/plan.md`, `/srv/out/notes.txt`, `brief.md`, `old/gone.txt`, `docs/long.txt:30` and `not/here.md`.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' }),
    chunk(4, B, 'Also `brief.md`.'), ev(5, B, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ list, history, P3 }) => {
    window.__asked = []; window.__reads = [];
    window.__found = { 'docs/plan.md': { type: 'text', rel: 'docs/plan.md' }, '/srv/out/notes.txt': { type: 'text', real: '/srv/out/notes.txt' },
      'brief.md': { type: 'text', rel: 'brief.md', project: true }, 'old/gone.txt': { type: 'text', rel: 'old/gone.txt' }, 'docs/long.txt:30': { type: 'text', rel: 'docs/long.txt', line: 30 } };
    const disk = { 'docs/plan.md': 'the plan', '/srv/out/notes.txt': 'outside notes', 'docs/long.txt': Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1)).join('\n') };
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 5 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 5 } };
        if (action === 'chatPaths') { window.__asked.push([body.id, ...body.paths]); return { status: 200, body: { found: body.paths.filter(p => window.__found[p]).map(p => ({ text: p, real: '/w/' + p, ...window.__found[p] })) } }; }
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'read' || action === 'projectRead') window.__reads.push([action, body.project ?? '', body.path]);
        if (action === 'read') return disk[body.path] !== undefined ? { status: 200, body: { content: disk[body.path], hash: 'h' } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'projectRead') return body.project === P3 && body.path === 'brief.md' ? { status: 200, body: { content: 'the brief', hash: 'b' } } : { status: 404, body: { error: 'not-found' } };
        return new Promise(() => {});
      },
    };
  }, { list, history, P3 });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const reply = page.locator('[data-reply]').first(), link = (p) => reply.locator(`[data-path-link][data-path="${p}"]`);
  const ed = page.locator('[data-slot="file-editor"]'), text = ed.locator('[data-slot="file-text"]');
  const toast = (w) => page.locator('[data-slot="toast-title"]', { hasText: w }).first().waitFor();
  await link('docs/plan.md').waitFor({ timeout: 15000 });
  assert.deepEqual(await page.evaluate(() => window.__asked[0]), [A, 'docs/plan.md', '/srv/out/notes.txt', 'brief.md', 'old/gone.txt', 'docs/long.txt:30', 'not/here.md'], 'the reply\'s paths, asked once, for its chat');
  assert.equal(await reply.locator('[data-path="not/here.md"]').count(), 1, 'a path the daemon did not find is still marked');
  assert.equal(await link('not/here.md').count(), 0, '... but is no link');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT reply-path-links ' + (await page.screenshot()).toString('base64'));
  // A workspace file opens by its path, in the editor.
  await link('docs/plan.md').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'the plan');
  await ed.getByText('docs/plan.md', { exact: true }).first().waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT reply-path-editor ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // Outside the workspace (Unrestricted mode): by its real path, opened with Enter.
  await link('/srv/out/notes.txt').focus();
  await page.keyboard.press('Enter');
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'outside notes');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // A project's own file: read by the chat's project, read-only.
  await link('brief.md').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value === 'the brief');
  assert.equal(await text.getAttribute('readonly'), '', 'a project file is read-only');
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  // A path with a line: the editor opens with the cursor on that line, scrolled to it.
  await link('docs/long.txt:30').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]')?.value.startsWith('line 1\n'));
  const at = await text.evaluate(t => ({ line: t.value.slice(0, t.selectionStart).split('\n').length, top: t.scrollTop, focused: document.activeElement === t }));
  assert.equal(at.line, 30, 'the cursor is on line 30');
  assert.ok(at.top > 0 && at.focused, 'scrolled to it, in focus: ' + JSON.stringify(at));
  await page.keyboard.press('Escape');
  await ed.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.__reads), [['read', '', 'docs/plan.md'], ['read', '', '/srv/out/notes.txt'], ['projectRead', P3, 'brief.md'], ['read', '', 'docs/long.txt']]);
  // Gone since the reply: the click asks again, says so, opens nothing, and the link goes.
  await page.evaluate(() => { delete window.__found['old/gone.txt']; });
  await link('old/gone.txt').click();
  await toast('old/gone.txt is not there any more.');
  await link('old/gone.txt').waitFor({ state: 'detached' });
  assert.equal(await ed.count(), 0, 'nothing opened');
  assert.deepEqual(await page.evaluate(() => window.__reads.length), 4, 'no read for a gone file');
  // A project's own file in a chat the store has outside any project (it left its project since): it says so, opens nothing.
  await page.getByText('Old chat', { exact: true }).first().click();
  const other = page.locator('[data-reply]').first().locator('[data-path-link][data-path="brief.md"]');
  await other.waitFor({ timeout: 15000 });
  await other.click();
  await toast("brief.md is a project's own file, and this chat is not in a project any more.");
  assert.equal(await ed.count(), 0, 'nothing opened for it');
  assert.deepEqual(await page.evaluate(() => window.__reads.length), 4, 'no read for it');
  assert.deepEqual(errors, []);
});

// A long line in a file opened from a chat wraps, as on the old screen: no sideways scroll, and the gutter keeps one number per
// line, on the first row of each wrapped line, on the desktop and at a phone's width.
test('/next: a file opened from a chat wraps its long lines, with each line number on its first row, at 1440 and 390 wide and for a reopened draft', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const history = [ev(1, A, 'user', { text: 'Where is it?' }), chunk(2, A, 'See `docs/wide.txt`.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  const wide = ['short one', 'a long line ' + 'that keeps going and going '.repeat(30) + 'end', 'third', 'x'.repeat(600), 'last'].join('\n');
  await page.addInitScript(({ list, history, wide }) => {
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'chatPaths') return { status: 200, body: { found: body.paths.filter(p => p === 'docs/wide.txt').map(p => ({ text: p, real: '/w/' + p, type: 'text', rel: p })) } };
        return new Promise(() => {});
      },
      mission: async (action, body) => action === 'read' && body.path === 'docs/wide.txt' ? { status: 200, body: { content: wide, hash: 'h' } } : new Promise(() => {}),
    };
  }, { list: LIST, history, wide });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const link = page.locator('[data-reply]').first().locator('[data-path-link][data-path="docs/wide.txt"]');
  await link.waitFor({ timeout: 15000 });
  const fits = async (shot, value = wide) => {
    await link.click();
    await page.waitForFunction((w) => document.querySelector('[data-slot="file-text"]')?.value === w, value);
    const ed = page.locator('[data-slot="file-editor"]');
    // The gutter is measured after the textarea is laid out; wait for its wrapped rows. A timeout falls through to the asserts
    // below, which say what is wrong (sideways overflow, or which gutter rows did not wrap).
    await page.waitForFunction(() => document.querySelector('[data-slot="file-editor"] pre').textContent.split('\n').length > 5, null, { timeout: 5000 }).catch(() => {});
    const got = await ed.evaluate((e) => {
      const ta = e.querySelector('[data-slot="file-text"]'), rows = e.querySelector('pre').textContent.split('\n');
      return { over: ta.scrollWidth - ta.clientWidth, numbers: rows.filter(Boolean), at: [2, 3, 4, 5].map(n => rows.indexOf(String(n))) };
    });
    assert.equal(got.over, 0, 'no sideways scroll: ' + JSON.stringify(got));
    assert.deepEqual(got.numbers, ['1', '2', '3', '4', '5'], 'one number per line, none added');
    assert.ok(got.at[1] > got.at[0] + 1 && got.at[3] > got.at[2] + 1, 'lines 2 and 4 wrap onto blank gutter rows: ' + JSON.stringify(got.at));
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished))); // the dialog fades in
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + shot + ' ' + (await page.screenshot()).toString('base64'));
    await page.keyboard.press('Escape');
    await ed.waitFor({ state: 'detached' });
  };
  await fits('chat-file-wrap-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await fits('chat-file-wrap-phone');
  // A draft reopened: its text is there at once, and the gutter still wraps.
  await link.click();
  const text = page.locator('[data-slot="file-text"]');
  await page.waitForFunction((w) => document.querySelector('[data-slot="file-text"]')?.value === w, wide);
  await text.press('ControlOrMeta+End');
  await text.pressSequentially('!');
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="file-editor"]').waitFor({ state: 'detached' });
  await fits('chat-file-wrap-draft', wide + '!');
  assert.deepEqual(errors, []);
});

// A folder in a reply opens the Files panel on Workspace with every folder down to it open; a pdf or another kind goes to
// main (window.p9.openFound), as on the old screen, with main's refusal as a toast. Without openFound (the phone, a
// browser) a pdf or another kind comes over in pieces and is shared, opened or downloaded there.
test('/next: a folder in a reply opens Files at it; a pdf or another kind goes to main, and opens on the phone without main', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const history = [ev(1, A, 'user', { text: 'Where?' }), chunk(2, A, 'See the folder `docs/deep/sub`, `doc.pdf`, `pack.zip`, `far.zip`, `big.pdf` and `slow.pdf`.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  const open = async (main, host = 'far-host') => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ list, history, main, host }) => {
      window.__opened = []; localStorage.setItem('eh-file-scope', 'project'); sessionStorage.setItem('p9-csrf', 'token');
      const found = { 'docs/deep/sub': { type: 'dir', rel: 'docs/deep/sub' }, 'doc.pdf': { type: 'pdf', rel: 'doc.pdf' }, 'pack.zip': { type: 'other', rel: 'pack.zip' }, 'far.zip': { type: 'other', rel: 'far.zip' },
        'big.pdf': { type: 'pdf', rel: 'big.pdf' }, 'slow.pdf': { type: 'pdf', rel: 'slow.pdf' } };
      const tree = { '': ['docs/', 'top.txt'], docs: ['deep/'], 'docs/deep': ['sub/'], 'docs/deep/sub': ['in.txt'] };
      window.p9 = {
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
          if (action === 'chatPaths') return { status: 200, body: { found: body.paths.filter(p => found[p]).map(p => ({ text: p, real: '/w/' + p, ...found[p] })) } };
          return new Promise(() => {});
        },
        mission: async (action, body) => action === 'list' && tree[body.path] ? { status: 200, body: { entries: tree[body.path].map(n => ({ name: n.replace('/', ''), dir: n.endsWith('/') })) } } : new Promise(() => {}),
        // pack.zip answers after 2 s, past the 1.5 s "copied here first" toast; server(): the remote main is on, or none.
        ...(main && { openFound: async (chat, text) => (window.__opened.push([chat, text]), text === 'pack.zip' && await new Promise(r => setTimeout(r, 2000)), window.__answered = (window.__answered ?? 0) + 1, text === 'far.zip' ? { opened: false, why: 'program' } : { opened: true }),
          server: async () => ({ host }) }),
      };
    }, { list: LIST, history, main, host });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    return { page, errors, link: (p) => page.locator('[data-reply]').first().locator(`[data-path-link][data-path="${p}"]`) };
  };
  const { page, errors, link } = await open(true);
  await link('docs/deep/sub').waitFor({ timeout: 15000 });
  await link('docs/deep/sub').click();
  const panel = page.locator('[data-slot="files-panel"]');
  await panel.locator('[data-file="docs/deep/sub/in.txt"]').waitFor({ timeout: 10000 });
  assert.deepEqual(await panel.locator('[data-dir]').evaluateAll(d => d.map(x => [x.dataset.dir, x.getAttribute('aria-expanded')])), [['docs', 'true'], ['docs/deep', 'true'], ['docs/deep/sub', 'true']], 'every folder down to it is open');
  assert.equal(await panel.locator('[data-slot="files-where"]').innerText(), 'Workspace', 'on the Workspace scope');
  assert.equal(await page.evaluate(() => localStorage.getItem('eh-file-scope')), 'project', 'the saved scope is left alone');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT reply-folder-files ' + (await page.screenshot()).toString('base64'));
  await link('doc.pdf').click(); await link('pack.zip').focus(); await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__opened.length === 2);
  assert.deepEqual(await page.evaluate(() => window.__opened), [[A, 'doc.pdf'], [A, 'pack.zip']], 'a pdf and another kind go to main by the chat and the words');
  // A chat on a remote: a file still coming after 1.5 s says so.
  await page.locator('[data-slot="toast-title"]', { hasText: 'pack.zip is opening: a file on the server is copied here first.' }).first().waitFor({ timeout: 5000 });
  await link('far.zip').click();
  await page.locator('[data-slot="toast-title"]', { hasText: 'far.zip did not open: P9 never runs a program from a link.' }).first().waitFor();
  assert.deepEqual(errors, []);
  // On this computer (main names no remote) a slow open copies nothing, so it says nothing while it opens.
  const here = await open(true, null);
  await here.link('pack.zip').waitFor({ timeout: 15000 });
  await here.link('pack.zip').click();
  await here.page.waitForFunction(() => window.__answered === 1, null, { timeout: 5000 });
  assert.equal(await here.page.locator('[data-slot="toast-title"]', { hasText: 'is opening' }).count(), 0, 'no "copied here first" toast for a chat on this computer');
  assert.deepEqual(here.errors, []);
  // No main (the phone): a pdf and another kind are links too. The daemon's pieces (two for doc.pdf) are put together here,
  // typed by the kind; with no file share a pdf opens in a new tab and another kind downloads.
  const plain = await open(false), pg = plain.page, pdf = '%PDF-1.4 ' + 'x'.repeat(100), pieces = [];
  await pg.route('**/chat/*/found-piece', async (route) => {
    const { text, offset } = route.request().postDataJSON(); pieces.push([text, offset, route.request().headers()['x-p9-csrf']]);
    if (text === 'far.zip') return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'program' }) });
    if (text === 'slow.pdf') await new Promise(r => setTimeout(r, 1300));
    const all = text === 'pack.zip' ? 'PK zip' : pdf, part = offset ? all.slice(offset) : text === 'doc.pdf' ? all.slice(0, 40) : all;
    const size = text === 'big.pdf' ? 70 * 1024 * 1024 : all.length;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 200, bytes: part.length, data: Buffer.from(part).toString('base64'), size, mtimeMs: 1, ctimeMs: 1, ino: 1, type: text.endsWith('.zip') ? 'other' : 'pdf', name: text }) });
  });
  await pg.evaluate(() => {
    window.__got = [];
    const keep = (how, url, name) => fetch(url).then(r => r.blob()).then(async b => window.__got.push([how, name, b.type, await b.text()]));
    HTMLAnchorElement.prototype.click = function () { if (this.href.startsWith('blob:')) keep(this.download ? 'download' : 'tab ' + this.target + ' ' + this.rel, this.href, this.download); };
  });
  const got = (n) => pg.waitForFunction((n) => window.__got.length === n, n, { timeout: 10000 }).then(() => pg.evaluate(() => window.__got.splice(0)));
  const toastSays = (words) => pg.locator('[data-slot="toast-title"]', { hasText: words }).first().waitFor({ timeout: 10000 });
  await plain.link('pack.zip').waitFor({ timeout: 15000 });
  await plain.link('doc.pdf').click();
  assert.deepEqual(await got(1), [['tab _blank noopener', '', 'application/pdf', pdf]], 'the pdf, from its two pieces, opens in a new tab');
  assert.deepEqual(pieces.splice(0), [['doc.pdf', 0, 'token'], ['doc.pdf', 40, 'token']], 'asked in pieces, with the CSRF token');
  await plain.link('pack.zip').click();
  assert.deepEqual(await got(1), [['download', 'pack.zip', 'application/octet-stream', 'PK zip']], 'another kind downloads, never typed by its name');
  // A slow pdf has spent the tap, so a new tab would be blocked: the toast's button opens it.
  await plain.link('slow.pdf').click();
  // dispatchEvent: the toast stack is still moving in as the new toast lands, so a pointer click waits on it.
  await pg.locator('[data-slot="toast-action"]', { hasText: 'Open slow.pdf' }).first().dispatchEvent('click', null, { timeout: 10000 });
  assert.deepEqual(await got(1), [['tab _blank noopener', '', 'application/pdf', pdf]], 'a slow pdf opens from the button');
  pieces.splice(0);
  await plain.link('far.zip').click(); await toastSays('far.zip did not open: P9 never runs a program from a link.');
  await plain.link('big.pdf').click(); await toastSays('big.pdf is over 64 MiB, so it opens in the P9 desktop app.');
  assert.equal(await plain.page.locator('[data-slot="file-editor"]').count(), 0, 'no editor for a pdf');
  // Where files can be shared, the share sheet gets the file. A share refused for want of a fresh tap, or a fetch that took
  // over a second, puts the share on a toast's button; a closed sheet says nothing.
  await pg.evaluate(() => {
    window.__shared = []; window.__deny = [];
    navigator.canShare = (d) => d?.files?.length === 1;
    navigator.share = async ({ files: [f] }) => { const no = window.__deny.shift(); if (no) throw new DOMException('no', no); window.__shared.push([f.name, f.type, await f.text()]); };
  });
  const shared = (n) => pg.waitForFunction((n) => window.__shared.length === n, n, { timeout: 10000 }).then(() => pg.evaluate(() => window.__shared.splice(0)));
  await plain.link('doc.pdf').click();
  assert.deepEqual(await shared(1), [['doc.pdf', 'application/pdf', pdf]]);
  await pg.evaluate(() => window.__deny.push('NotAllowedError'));
  await plain.link('doc.pdf').click();
  await pg.locator('[data-slot="toast-action"]', { hasText: 'Open doc.pdf' }).first().dispatchEvent('click', null, { timeout: 10000 });
  assert.deepEqual(await shared(1), [['doc.pdf', 'application/pdf', pdf]], 'the toast button shares it');
  await plain.link('slow.pdf').click();
  await pg.locator('[data-slot="toast-action"]', { hasText: 'Open slow.pdf' }).first().dispatchEvent('click', null, { timeout: 10000 });
  assert.deepEqual(await shared(1), [['slow.pdf', 'application/pdf', pdf]], 'a slow fetch shares from the button');
  await pg.evaluate(() => window.__deny.push('AbortError'));
  await plain.link('doc.pdf').click();
  await pg.waitForFunction(() => !window.__deny.length);
  await pg.waitForTimeout(300);
  assert.equal(await pg.locator('[data-slot="toast-title"]', { hasText: 'doc.pdf did not open' }).count(), 0, 'a closed sheet says nothing');
  assert.deepEqual(await pg.evaluate(() => window.__got.length), 0, 'and nothing opens instead');
  // The browser logs far.zip's refusal (403) as a failed load; nothing else.
  assert.deepEqual(plain.errors.filter(e => !e.includes('status of 403')), []);
});

// The first start after an update says so on /next too, as the old screen does: the version, one line per change and the
// full list's link. Close closes it and a reload does not bring it back (main answers once per start).
test('/next in the desktop app says what is new after an update, once', { timeout: 120000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { daemon } = await import('./helpers.mjs');
  const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');
  const os = await import('node:os');
  const instance = await daemon(t);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-next-news-'));
  const profile = path.join(dir, 'profile'), opened = path.join(dir, 'opened');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-version.txt'), '0.1.5');
  await writeFile(path.join(dir, 'open'), '#!/bin/sh\necho "$1" > ' + JSON.stringify(opened) + '\n', { mode: 0o755 });
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const env = { ...process.env, P9_NEXT: '1', P9_OPEN_URL: path.join(dir, 'open') }; delete env.ELECTRON_RUN_AS_NODE;
  let app, proc;
  const within = (p, ms) => { let timer; return Promise.race([p, new Promise(r => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer)); };
  t.after(async () => {
    if (app) await within(app.close().catch(() => {}), 15000);
    if (proc && proc.exitCode === null && proc.signalCode === null) { const gone = new Promise(r => proc.once('exit', r)); proc.kill('SIGKILL'); await within(gone, 5000); }
    await rm(dir, { recursive: true, force: true });
  });
  app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, timeout: 20000 });
  proc = app.process();
  const page = await app.firstWindow();
  const dlg = page.locator('[data-slot="whats-new"]');
  await dlg.waitFor({ timeout: 30000 }).catch(async e => { throw new Error(`${e.message}\nurl: ${page.url()}`); });
  assert.equal(page.url(), 'p9://app/next/index.html');
  assert.equal(await dlg.getByRole('heading').textContent(), 'Updated to ' + version);
  const { WHATS_NEW } = await import('../apps/web/src/whats-new.mjs');
  const changes = WHATS_NEW.version === version ? WHATS_NEW.changes : [];
  assert.equal(await dlg.locator('p').first().textContent(), `P9 went from 0.1.5 to ${version}.${changes.length ? ' What changed:' : ''}`);
  assert.deepEqual(await dlg.locator('li').allTextContents(), changes);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
  const png = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT whats-new ' + png.toString('base64'));
  await dlg.getByRole('button', { name: 'Full list of changes' }).click();
  for (const end = Date.now() + 10000; Date.now() < end && !existsSync(opened); await new Promise(r => setTimeout(r, 100)));
  assert.equal((await readFile(opened, 'utf8')).trim(), 'https://github.com/JudgeBreddd/p9/releases/tag/v' + version);
  await dlg.getByRole('button', { name: 'Close' }).click();
  await dlg.waitFor({ state: 'detached' });
  await page.reload();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 30000 });
  assert.equal(await page.evaluate(() => window.p9.whatsNew()), null, 'asked once per start');
  assert.equal(await dlg.count(), 0);
});

test('/next: the setup wizard opens itself on the first start, picks and signs in an agent, says each failure and its fix, Skip leaves the Set up row in the bell', { timeout: 120000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    // sessionStorage keeps the daemon's answers across the reload; localStorage is the page's own.
    const st = () => JSON.parse(sessionStorage.getItem('fake') || '{"writable":false,"down":0,"changes":0,"saved":[],"installs":[],"cli":false,"claude":false,"login":{},"asked":[]}');
    const put = s => sessionStorage.setItem('fake', JSON.stringify(s));
    window.fake = { get: st, put };
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
      setSettings: async s => { const f = st(); f.saved.push(s.name); put(f); return s; },
      getStatus: async () => ({ mode: '', status: 'ok' }),
      // The usage ping in a build with an address: each call kept (a read is 'read'), the answer saved.
      ping: async (...on) => { const f = st(); f.pings = [...(f.pings || []), on.length ? on[0] : 'read']; if (on.length) f.pingOn = on[0]; put(f); return { address: true, on: !!f.pingOn }; },
      // The agent's sign-in: Claude's takes a pasted code, Codex's shows a one-time code; Cancel ends it unsigned.
      agentLogin: async (action, agent, code) => { const f = st(); f.asked.push([action, agent, code].filter(x => x !== undefined).join(' '));
        if (action === 'start') f.login[agent] = { running: true, url: true, code: agent === 'codex' ? 'ABCD-12345' : null, exit: null };
        if (action === 'code') { f.login[agent] = { running: false, exit: 0 }; f.claude = true; }
        if (action === 'stop') f.login[agent] = { running: false, exit: 1 };
        put(f); return action === 'state' ? { status: 200, body: f.login } : action === 'open' ? { status: 200, body: { opened: true } } : { status: 200, body: {} }; },
      // The desktop app (its admin install), where the sign-in can also run in a P9 terminal.
      adminInstall: async () => ({ ok: true }),
      workspaceChange: async () => { const f = st(); f.changes++; if (f.changes === 1) { put(f); return { error: 'workspace-refused' }; } f.writable = true; put(f); return { changed: true, workspace: '/work/mine' }; },
      chat: async function (action) {
        if (action === 'setup') { const f = st(); if (f.down > 0) { f.down--; put(f); return { status: 503, body: { error: 'daemon-unavailable' } }; }
          return { status: 200, body: { workspace: f.writable ? '/work/mine' : '/work/app', writable: f.writable, claude: f.claude, codex: false, agy: false, claudeCli: f.cli, codexCli: f.cli, agyCli: false, tmux: null, settingsPresent: false, found: {} } }; }
        if (action === 'agentTerminal') { const f = st(); f.asked.push('terminal ' + JSON.stringify(arguments[1])); put(f); return { status: 503, body: { error: 'terminal-unavailable', command: 'claude /login' } }; }
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code, by Anthropic.', account: 'A Claude account.', signIn: 'browser' },
          { id: 'codex', name: 'Codex', short: 'Codex', pick: 'Codex, by OpenAI.', account: 'A ChatGPT account.', signIn: 'device-code' },
          { id: 'agy', name: 'Antigravity', short: 'AGY', pick: 'Antigravity (AGY), by Google.', account: 'Sign in once in a terminal.', signIn: 'external' }] } };
        if (action === 'installAgents') { const f = st(); f.installs.push(arguments[1]); if (f.installs.length === 1) { put(f); return { status: 500, body: { error: 'agents-not-installed', detail: 'EACCES' } }; } f.cli = true; put(f); return { status: 200, body: {} }; }
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'events') return new Promise(() => {});
        return new Promise(() => {});
      } };
  });
  // The wizard's chunk refused first: the dialog says so in words, and Try again loads it.
  let refuse = true;
  await page.route(/setup-steps[^/]*\.js$/, r => refuse ? r.abort() : r.continue());
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const missing = page.locator('[data-slot="setup-missing"]'), wiz = page.locator('[data-slot="setup-wizard"]');
  await missing.waitFor({ timeout: 15000 });
  assert.match(await missing.innerText(), /The setup wizard could not load\. P9 may have been updated: reload the window, or try again\./);
  refuse = false;
  await missing.getByRole('button', { name: 'Try again' }).click();
  // It starts on the first check that fails: the folder P9 cannot write to, with its cause and fix.
  await wiz.and(page.locator('[data-step="workspace"]')).waitFor();
  assert.equal(await wiz.locator('h2').innerText(), 'Your workspace');
  assert.match(await wiz.innerText(), /Step 2 of 6/);
  assert.equal(await wiz.locator('[data-slot="wiz-workspace"]').innerText(), '/work/app');
  assert.match(await wiz.innerText(), /P9 cannot write here/);
  assert.equal(await wiz.locator('[data-slot="wiz-fail"]').count(), 1);
  // A refused change says why; the next one moves the folder and the failures go.
  await wiz.getByRole('button', { name: 'Change the folder' }).click();
  await wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: "That folder can't be the workspace." }).waitFor();
  assert.match(await wiz.innerText(), /Pick a folder of your own/);
  await wiz.getByRole('button', { name: 'Change the folder' }).click();
  await wiz.locator('[data-slot="wiz-workspace"]').filter({ hasText: '/work/mine' }).waitFor();
  assert.match(await wiz.innerText(), /✓ P9 can write here/);
  assert.equal(await wiz.locator('[data-slot="wiz-fail"]').count(), 0);
  // Which agent: nothing picked holds Continue; an agent P9 does not ship says it is not installed.
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.and(page.locator('[data-step="pick"]')).waitFor();
  assert.equal(await wiz.locator('h2').innerText(), 'Claude, Codex, AGY or several?');
  assert.match(await wiz.innerText(), /Pick one to go on, or Skip\./);
  assert.equal(await wiz.getByRole('button', { name: 'Continue' }).isDisabled(), true);
  await wiz.getByRole('button', { name: 'Pick AGY' }).click();
  assert.match(await wiz.locator('[data-slot="wiz-not-installed"]').innerText(), /^AGY is not installed\. It does not come with P9: install it, then sign in once in a terminal\.$/);
  await wiz.getByRole('button', { name: 'Remove AGY' }).click();
  await wiz.getByRole('button', { name: 'Pick Claude' }).click();
  await wiz.getByRole('button', { name: 'Pick Codex' }).click();
  assert.match(await wiz.innerText(), /Continue sets up both from the copy that comes with P9: nothing is downloaded and no admin password is needed\./);
  assert.equal(await wiz.locator('[data-slot="wiz-not-installed"]').count(), 0);
  // Continue sets up the two picked; a failure says its cause and fix, and Retry then Continue tries again.
  await wiz.getByRole('button', { name: 'Continue' }).click();
  const noCli = wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: 'P9 could not put the agent where its terminals find it.' });
  await noCli.waitFor();
  assert.match(await noCli.innerText(), /EACCES[\s\S]*Continue without it goes on: chats still work, they use the agent P9 ships\./);
  await wiz.getByRole('button', { name: 'Continue without it' }).waitFor();
  await noCli.getByRole('button', { name: 'Retry' }).click();
  await wiz.getByRole('button', { name: 'Continue', exact: true }).click();
  await wiz.and(page.locator('[data-step="agents"]')).waitFor();
  assert.deepEqual(await page.evaluate(() => window.fake.get().installs), [{ claude: true, codex: true, agy: false }, { claude: true, codex: true, agy: false }]);
  // Sign in: the two picked, neither signed in, Next held until one is.
  assert.equal(await wiz.locator('h2').innerText(), 'Sign in to an agent');
  assert.deepEqual(await wiz.locator('[data-slot="wiz-agent"]').evaluateAll(n => n.map(x => x.dataset.agent)), ['claude', 'codex']);
  assert.match(await wiz.innerText(), /Sign in to one to go on, or Skip\./);
  assert.equal(await wiz.getByRole('button', { name: 'Next' }).isDisabled(), true);
  // Or the agent's own sign-in in a P9 terminal: one that does not open says so, with the command to run by hand.
  assert.match(await wiz.locator('[data-agent="claude"]').innerText(), /Or sign in with Claude's own command in a P9 terminal\./);
  await wiz.getByRole('button', { name: "Run Claude's sign-in in a terminal" }).click();
  const noTerm = wiz.locator('[data-agent="claude"] [data-slot="wiz-fail"]');
  await noTerm.waitFor();
  assert.match(await noTerm.innerText(), /The terminal did not open\.[\s\S]*Run it yourself in a terminal: claude \/login/);
  assert.deepEqual((await page.evaluate(() => window.fake.get().asked)).filter(a => a.startsWith('terminal')), ['terminal {"agent":"claude","action":"login"}']);
  // Skip here: the bell keeps the Set up row, which opens the wizard again on the sign-in.
  await wiz.getByRole('button', { name: 'Skip' }).click();
  await wiz.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-welcome-skipped')), '1');
  await page.locator('[data-slot="bell"][aria-label="Notification Center (1)"]').waitFor();
  await page.locator('[data-slot="bell"]').click();
  const row = page.locator('[data-slot="center-setup"]');
  assert.equal(await row.innerText(), 'Set up · 1 of 2 done\nagent sign-in');
  await row.click();
  await wiz.and(page.locator('[data-step="agents"]')).waitFor();
  // Codex shows its one-time code and the page to enter it on; Cancel ends it, and it says so with Retry.
  const codex = wiz.locator('[data-agent="codex"]'), claude = wiz.locator('[data-agent="claude"]');
  await codex.getByRole('button', { name: 'Sign in to Codex' }).click();
  await codex.locator('[data-slot="wiz-device-code"]').filter({ hasText: 'ABCD-12345' }).waitFor();
  assert.match(await codex.innerText(), /Your one-time code, for 15 minutes/);
  await codex.getByRole('button', { name: 'Open the sign-in page' }).click();
  await codex.getByText('Opened the sign-in page in your browser. Sign in there, then enter the code.').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT wizard-agents ' + (await page.screenshot()).toString('base64')); }
  await codex.getByRole('button', { name: 'Cancel the Codex sign-in' }).click();
  await codex.getByText('Codex sign-in ended without signing in. Retry starts it again; finish in the browser before closing it.').waitFor();
  await codex.getByRole('button', { name: 'Retry the Codex sign-in' }).waitFor();
  // Claude waits for the browser and takes the pasted code; then it is signed in and Next goes on.
  await claude.getByRole('button', { name: 'Sign in to Claude' }).click();
  await claude.getByText('Waiting for the browser…').waitFor();
  await claude.getByLabel('Sign-in code').fill('  pasted-code ');
  await claude.getByRole('button', { name: 'Send' }).click();
  await claude.getByText('✓ Signed in').waitFor();
  assert.deepEqual((await page.evaluate(() => window.fake.get().asked)).filter(a => a !== 'state' && !a.startsWith('terminal')), ['start codex', 'open codex', 'stop codex', 'start claude', 'code claude pasted-code']);
  await claude.getByRole('button', { name: 'Sign in again to Claude' }).waitFor();
  // Your name, saved as it is left; then done lists each check.
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.getByLabel('Your name').fill('  Ada\u200b ');
  // The usage ping is asked here once, saved as No the moment it is asked; ticking it saves yes.
  const pingBox = wiz.getByRole('checkbox', { name: 'Send a usage ping' });
  assert.equal(await pingBox.getAttribute('aria-checked'), 'false');
  await page.waitForFunction(() => window.fake.get().pings?.includes(false));
  await pingBox.click();
  await page.waitForFunction(() => window.fake.get().pingOn === true);
  assert.equal(await pingBox.getAttribute('aria-checked'), 'true');
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.and(page.locator('[data-step="done"]')).waitFor();
  await page.waitForFunction(() => window.fake.get().saved.at(-1) === 'Ada');
  assert.equal(await wiz.locator('h2').innerText(), 'You are set');
  assert.match(await wiz.innerText(), /Workspace folder\s*✓ Done\s*Agent sign-in\s*✓ Done/);
  assert.ok(!/Terminal/.test(await wiz.innerText()), 'no terminal row where tmux is not used');
  await wiz.getByRole('button', { name: 'Close' }).click();
  await wiz.waitFor({ state: 'hidden' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center"]').waitFor();
  // A second start: no wizard by itself; Settings → Setup opens it, and a daemon not answering says so, with Retry.
  await page.evaluate(() => { const f = window.fake.get(); f.down = 2; window.fake.put(f); });
  await page.reload();
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.fake.get().down === 1); // the start's own read
  assert.equal(await wiz.count(), 0, 'not opened by itself after the first start');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await wiz.getByRole('button', { name: 'Start' }).click();
  const down = wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: "P9's background service is not answering." });
  await down.waitFor();
  assert.match(await down.innerText(), /It restarts on its own\. Retry in a few seconds\./);
  await down.getByRole('button', { name: 'Retry' }).click();
  await wiz.locator('[data-slot="wiz-workspace"]').filter({ hasText: '/work/mine' }).waitFor();
  // Back on welcome, with /setup read: no terminal where tmux is not used.
  await wiz.getByRole('button', { name: 'Back' }).click();
  assert.equal(await wiz.locator('h2').innerText(), 'Welcome to Event Horizon');
  assert.match(await wiz.innerText(), /a workspace folder it can write to and an agent you are signed in to\. About five minutes\./);
  assert.deepEqual(errors, []);
});

test('/next: the setup wizard\'s terminal screen installs tmux with the admin password here, and on a remote asks there', { timeout: 120000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    // sessionStorage keeps the computer's state across the reload into remote mode.
    const st = () => JSON.parse(sessionStorage.getItem('fake') || '{"tmux":false,"mode":"","asked":[],"checks":0}');
    const put = s => sessionStorage.setItem('fake', JSON.stringify(s));
    window.fake = { get: st, put };
    const TMUX = { id: 'tmux', ok: false, admin: true, why: "P9's terminals run in tmux.", command: 'sudo apt-get install -y tmux' };
    const SANDBOX = { id: 'sandbox', ok: false, admin: true, why: "An extra Ubuntu setting that lets P9's window use its sandbox.", command: 'sudo apparmor_parser -r /etc/apparmor.d/p9-electron' };
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: 'Ada', nextChat: true }),
      setSettings: async s => s,
      getStatus: async () => ({ mode: st().mode, status: 'ok' }),
      agentLogin: async () => ({ status: 200, body: {} }),
      // Here: only the right password installs it. asked keeps which one came, never the text (the fake's state is in sessionStorage).
      adminInstall: async (id, password) => { const f = st(); f.asked.push('install ' + id + (password === 'right' ? ' right' : ' wrong'));
        if (password !== 'right') { put(f); return { error: 'wrong-password' }; } f.tmux = true; put(f); return { ok: true }; },
      // On a remote: each password needs a check first.
      remoteDepsCheck: async () => { const f = st(); f.checks++; put(f); return { command: 'sudo dnf install -y tmux' }; },
      remoteDeps: async password => { const f = st(); f.asked.push(password === 'right' ? 'remote right' : 'remote wrong'); if (password !== 'right') { put(f); return { error: 'wrong-password' }; } f.tmux = true; put(f); return { ok: true }; },
      chat: async function (action) {
        if (action === 'setup') { const f = st();
          return { status: 200, body: { workspace: '/work/mine', writable: true, claude: true, codex: false, agy: false, claudeCli: true, codexCli: true, agyCli: false,
            tmux: f.tmux, dependencies: f.tmux ? [] : f.mode === 'server' ? [TMUX] : [TMUX, SANDBOX], settingsPresent: false, found: {} } }; }
        if (action === 'adminTerminal') { const f = st(); f.asked.push('terminal ' + arguments[1].id); put(f); return { status: 503, body: { error: 'terminal-unavailable', command: SANDBOX.command } }; }
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code, by Anthropic.', account: 'A Claude account.', signIn: 'browser' },
          { id: 'codex', name: 'Codex', short: 'Codex', pick: 'Codex, by OpenAI.', account: 'A ChatGPT account.', signIn: 'device-code' }] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        return new Promise(() => {});
      } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const wiz = page.locator('[data-slot="setup-wizard"]');
  // It opens on the first check that fails: the terminal.
  await wiz.and(page.locator('[data-step="terminal"]')).waitFor({ timeout: 15000 });
  assert.equal(await wiz.locator('h2').innerText(), 'Admin password required');
  assert.match(await wiz.innerText(), /Step 5 of 7/);
  const tmux = wiz.locator('[data-admin="tmux"]'), sandbox = wiz.locator('[data-admin="sandbox"]');
  assert.match(await tmux.innerText(), /^tmux\nP9's terminals run in tmux\.\nNot installed\n[\s\S]*so your computer asks for your password\.\s+sudo apt-get install -y tmux\nAdmin password for your account on this computer\n[\s\S]*P9 runs the command above as admin with it\./);
  // A command the desktop will not type into a P9 terminal (only ssh's) is copied, and the desktop is never asked.
  assert.match(await sandbox.innerText(), /sudo apparmor_parser -r \/etc\/apparmor\.d\/p9-electron[\s\S]*Run it in your own terminal app and type your password there, then Retry\./);
  assert.equal(await sandbox.getByRole('button', { name: 'Run the sandbox command in a terminal' }).count(), 0);
  await sandbox.getByRole('button', { name: 'Copy the sandbox command' }).waitFor();
  assert.deepEqual((await page.evaluate(() => window.fake.get().asked)).filter(a => a.startsWith('terminal')), []);
  // No password, then a wrong one: each says so, with no Retry beside it (Install again fixes it).
  await tmux.getByRole('button', { name: 'Install tmux' }).click();
  await tmux.locator('[data-slot="wiz-fail"]').filter({ hasText: 'Type your admin password first.' }).waitFor();
  assert.equal(await tmux.getByRole('button', { name: 'Retry' }).count(), 0);
  await tmux.getByLabel('Admin password for your account on this computer').fill('wrong');
  await tmux.getByRole('button', { name: 'Install tmux' }).click();
  await tmux.locator('[data-slot="wiz-fail"]').filter({ hasText: 'That password did not work.' }).waitFor();
  assert.equal(await tmux.getByLabel('Admin password for your account on this computer').inputValue(), '', 'the field is emptied');
  assert.equal(await wiz.getByRole('button', { name: 'Retry' }).count(), 1, "the screen's one Retry");
  await tmux.getByLabel('Admin password for your account on this computer').fill('right');
  await tmux.getByLabel('Admin password for your account on this computer').press('Enter');
  // Installed: the screen re-reads /setup and shows tmux found.
  await wiz.getByText('✓ Found').waitFor();
  assert.equal(await wiz.locator('h2').innerText(), 'Terminal');
  assert.deepEqual(await page.evaluate(() => window.fake.get().asked.filter(a => !a.startsWith('terminal'))), ['install tmux wrong', 'install tmux right']);
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.and(page.locator('[data-step="you"]')).waitFor();
  await wiz.getByRole('button', { name: 'Next' }).click();
  assert.match(await wiz.innerText(), /Workspace folder\s*✓ Done\s*Agent sign-in\s*✓ Done\s*Terminal\s*✓ Done/);
  await wiz.getByRole('button', { name: 'Close' }).click();

  // On a remote: no password field here; one button asks the remote for its command, then the password runs it there.
  await page.evaluate(() => { const f = window.fake.get(); f.tmux = false; f.mode = 'server'; f.asked = []; window.fake.put(f); });
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="terminal"]')).waitFor();
  assert.match(await wiz.innerText(), /so the remote asks for your admin password there\./);
  assert.equal(await wiz.getByLabel(/Admin password/).count(), 0);
  await wiz.getByRole('button', { name: 'Install with admin password' }).click();
  await wiz.locator('[data-slot="wiz-command"]').filter({ hasText: 'sudo dnf install -y tmux' }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT wizard-terminal ' + (await page.screenshot()).toString('base64')); }
  await wiz.getByLabel('Admin password for your account on this remote').fill('wrong');
  await wiz.getByRole('button', { name: 'Install with admin password' }).click();
  // A wrong password checks again, so the next one can run.
  await wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: 'That password did not work.' }).waitFor();
  await wiz.getByLabel('Admin password for your account on this remote').fill('right');
  await wiz.getByRole('button', { name: 'Install with admin password' }).click();
  await wiz.getByText('✓ Found').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.fake.get().asked, window.fake.get().checks]), [['remote wrong', 'remote right'], 2]);
  assert.deepEqual(errors, []);
});

// The setup wizard's welcome screen offers a remote, as the old screen does: Connect to a remote shows the same rows as
// Settings > Remote Connect (the ssh config's hosts, Add remote, Connect), and Hide puts them away.
test('/next: the setup wizard\'s welcome screen connects to a remote over ssh with the Remote Connect rows', { timeout: 120000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const asked = window.asked = [], remotes = [];
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: 'Ada', nextChat: true }),
      setSettings: async s => s,
      getStatus: async () => ({ mode: '', status: 'ok' }),
      server: async (...a) => { if (a.length) { asked.push('server ' + a[0]); return new Promise(() => {}); }
        return { host: null, last: null, connected: true, error: null, hosts: ['box'], remotes: [...remotes], keep: {}, noKey: [], openOn: null }; },
      remotes: async (action, h) => { asked.push(action + ' ' + h); if (action === 'add') remotes.push(h); return { remotes: [...remotes] }; },
      chat: async function (action) {
        if (action === 'setup') { const held = window.hold, writable = !!window.writable; return Promise.resolve(held).then(() => { window.landed = !!held; return { status: 200, body: { workspace: '/work/mine', writable, claude: true, codex: false, agy: false, claudeCli: true, codexCli: false, agyCli: false,
          tmux: true, dependencies: [], settingsPresent: false, found: {} } }; }); }
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code, by Anthropic.', account: 'A Claude account.', signIn: 'browser' }] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        return new Promise(() => {});
      } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const wiz = page.locator('[data-slot="setup-wizard"]');
  // It opens on the folder that fails; Back is the welcome.
  await wiz.and(page.locator('[data-step="workspace"]')).waitFor({ timeout: 15000 });
  await wiz.getByRole('button', { name: 'Back' }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  assert.match(await wiz.innerText(), /Work on a remote over ssh\?\nThis window can use P9 on another machine\. Once connected, you choose how P9 runs there: kept running, so your phone and this desktop reach it any time, or only while you are connected\. A remote with no P9 yet gets it installed when you say so\./);
  assert.equal(await wiz.getByRole('button', { name: 'Set up this computer' }).count(), 1, 'this window can work on a remote, so the welcome\'s next is this computer');
  assert.equal(await wiz.locator('[data-slot="settings-remote"]').count(), 0, 'the rows wait for Connect to a remote');
  await wiz.getByRole('button', { name: 'Connect to a remote' }).click();
  const rows = wiz.locator('[data-slot="settings-remote"]');
  await rows.getByText('From ~/.ssh/config').waitFor();
  // A name ssh cannot take says so; a good one joins the list, and Connect asks main to move this window there.
  await rows.getByRole('textbox', { name: 'Remote to add' }).fill('not a host');
  await rows.getByRole('button', { name: 'Add remote' }).click();
  await rows.getByRole('alert').filter({ hasText: 'A remote is a Host name' }).waitFor();
  await rows.getByRole('textbox', { name: 'Remote to add' }).fill('me@devbox');
  await rows.getByRole('button', { name: 'Add remote' }).click();
  await rows.getByText('Added here').waitFor();
  assert.equal(await rows.getByRole('alert').count(), 0);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT wizard-remote ' + (await page.screenshot()).toString('base64')); }
  await rows.getByRole('button', { name: 'Connect to me@devbox' }).click();
  await page.waitForFunction(() => window.asked.includes('server me@devbox'));
  await wiz.getByRole('button', { name: 'Hide' }).click();
  await rows.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.asked), ['add me@devbox', 'server me@devbox']);
  // Opened again with its read slow: the user moves on twice before the read lands, and the read leaves them where they are.
  await page.evaluate(() => { window.hold = new Promise(r => { window.release = r; }); });
  await wiz.getByRole('button', { name: 'Skip' }).click();
  await wiz.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await wiz.getByRole('button', { name: 'Set up this computer' }).click();
  await wiz.getByRole('button', { name: 'Next', exact: true }).click();
  await wiz.and(page.locator('[data-step="pick"]')).waitFor();
  // Then back to the first step: a user who went back is still one who moved.
  await wiz.getByRole('button', { name: 'Back' }).click();
  await wiz.getByRole('button', { name: 'Back' }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => window.landed);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await wiz.getAttribute('data-step'), 'welcome', 'a user who went back to the first step is left there');
  // A read from an earlier open that lands late does not pick the next open's step: opened with its read held (the
  // folder failing), closed, the folder fixed and opened again (done: the first step), then the old read lands.
  await page.evaluate(() => { window.landed = false; window.hold = new Promise(r => { window.release = r; }); });
  await wiz.getByRole('button', { name: 'Skip' }).click();
  await wiz.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await wiz.getByRole('button', { name: 'Skip' }).click();
  await wiz.waitFor({ state: 'detached' });
  await page.evaluate(() => { window.hold = null; window.writable = true; });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => window.landed);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await wiz.getAttribute('data-step'), 'welcome', 'the closed open\'s read does not move this one to the folder step');
  assert.deepEqual(errors, []);
});

test('/next: the Usage page shows each plan\'s windows with their pace, the totals, Tokens with a range, and says so when a read fails', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const H = 3600000, now = Date.now(), day = n => new Date(now + n * 86400000).toLocaleDateString('sv');
    // Claude's session is 3 h of 5 in (60% elapsed) at 90% used: ahead of pace. Codex's week is fresh.
    const body = { state: 'ok', telemetryTab: true, totals: { inputTokens: 12345, outputTokens: 678, costUsd: 1.5 },
      limits: { signedOut: ['grok'], claude: { fiveHour: { usedPercent: 90, resetsAt: now + 2 * H }, sevenDay: { usedPercent: 20, resetsAt: now + 100 * H }, asOf: now },
        codex: { fiveHour: { usedPercent: 10, resetsAt: now - H }, sevenDay: { usedPercent: 5, resetsAt: now + 160 * H }, asOf: now - 2 * H },
        gemini: { notReported: true, asOf: now }, grok: null,
        // A key's spend, the daemon's words (provider-usage.mjs spentLabel), on a capped key and on one with no limit set.
        openrouter: { name: 'OpenRouter', monthly: { usedPercent: 35, resetsAt: now + 100 * H }, asOf: now, pool: 'openrouter', sharedWith: ['openrouter_free'],
          spent: '$1.23 week of Dec 14 (UTC) · $4.56 month of Dec 1 (UTC)' },
        openrouter_free: { name: 'OpenRouter Free', notReported: true, reason: 'no spending limit set', asOf: now, pool: 'openrouter', sharedWith: [],
          spent: '$0.00 week of Dec 14 (UTC) · $0.00 month of Dec 1 (UTC)' } } };
    window.calls = []; window.fail = false; window.usageBody = body;
    window.p9 = {
      usage: async () => { window.calls.push('usage'); return window.fail ? { status: 503, body: {} } : { status: 200, body: { ...body } }; }, // a fresh copy, as the bridge sends
      usageTurns: async days => { window.calls.push('turns ' + days); if (window.holdTurns === days) { window.holdTurns = 0; await new Promise(r => { window.release = r; }); } return { status: 200, body: { state: 'ok', days, since: now - days * 86400000, from: day(1 - days), to: day(0), chats: { claude: 1 },
        rows: [{ day: day(0), provider: 'claude', model: 'm', profile: false, turns: 3, measured: 3, known: { input: 3, output: 3, cacheRead: 3, cacheWrite: 3, total: 3 },
          priced: 0, estimated: 0, input: 4000, output: 600, cacheRead: 9000, cacheWrite: 100, total: 13700, cost: null, usd: null }],
        keySpend: { from: day(1 - days), to: day(0), gaps: [], rows: [{ day: day(0), usd: 0.42, keys: 1, partial: false, today: true, name: 'OpenRouter' },
          { day: day(-1), usd: 1.1, keys: 1, partial: true, today: false, name: 'OpenRouter' }] } } }; },
      getSettings: async () => ({}),
      mission: async () => new Promise(() => {}),
      chat: async (action, b) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && b.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]');
  const claude = usage.locator('article[data-agent="claude"]');
  await claude.waitFor({ timeout: 15000 });
  assert.equal(await usage.locator('article').count(), 6, 'one card per agent');
  const session = claude.locator('.prow').first();
  assert.match(await session.innerText(), /Session[\s\S]*10% left/);
  assert.equal(await session.getAttribute('data-pace'), 'ahead', '90% used 60% in is ahead of pace');
  const codex = usage.locator('article[data-agent="codex"]');
  assert.match(await codex.locator('.prow').first().innerText(), /new window/, 'a passed reset reads as a new window');
  assert.match(await codex.innerText(), /Last read 2 h ago/, 'an old reading says its age');
  assert.equal(await codex.getAttribute('data-stale'), '', 'and is dimmed');
  const gemini = usage.locator('article[data-agent="gemini"]');
  assert.match(await gemini.innerText(), /not reported/, 'a tool that has not reported says so');
  assert.equal(await gemini.locator('.prow').count(), 0, 'with no empty rows');
  const grok = usage.locator('article[data-agent="grok"]');
  assert.match(await grok.innerText(), /grok not logged in/, 'a signed-out tool says so, not its old windows');
  assert.equal(await grok.locator('.prow').count(), 0);
  // A key's spend ends its card's line, whether the key reports a window or not.
  const capped = usage.locator('article[data-agent="openrouter"]'), free = usage.locator('article[data-agent="openrouter_free"]');
  assert.match(await capped.innerText(), /Last read [^\n]* · \$1\.23 week of Dec 14 \(UTC\) · \$4\.56 month of Dec 1 \(UTC\)/);
  assert.match(await capped.locator('.prow').first().innerText(), /Monthly[\s\S]*65% left/);
  assert.match(await capped.innerText(), /Last read [^\n]* · shared plan with (OpenRouter Free|openrouter_free)/, 'a plan another tool shares says so');
  assert.match(await free.innerText(), /not reported[^\n]* · \$0\.00 week of Dec 14 \(UTC\) · \$0\.00 month of Dec 1 \(UTC\)/);
  assert.equal(await free.locator('.prow').count(), 0);
  assert.match(await usage.locator('[data-slot="usage-totals"]').innerText(), /12,345 in · 678 out · \$1\.50/);
  // A provider profile's spend is its own line, outside the Claude totals, named an estimate; the totals say what they count.
  const FAR = { id: 'p1', name: 'Far <b>Cloud</b>', inputTokens: 1000, outputTokens: 500, cachedTokens: 200, costUsd: 47.42, turns: 1 };
  const PROFILE_LINE = 'Far <b>Cloud</b> (profile): 1,000 input · 500 output tokens · 1 turn · $47.42 estimated at Claude prices, not billed by Claude';
  const refresh = () => usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.evaluate(f => Object.assign(window.usageBody, { profiles: [f], tokens: 'prompted turns and Claude Code\'s own runs' }), FAR);
  await refresh();
  await usage.locator('[data-profile]').waitFor();
  assert.equal(await usage.locator('[data-profile]').innerText(), PROFILE_LINE);
  assert.equal(await usage.locator('[data-tokens]').innerText(), 'Tokens counted: prompted turns and Claude Code\'s own runs');
  assert.match(await usage.locator('[data-slot="usage-totals"]').innerText(), /12,345 in · 678 out · \$1\.50/, 'the totals leave the profile out');
  // With no Claude records (state counts Claude records only) the profile line still shows.
  await page.evaluate(() => { window.usageBody.state = 'unavailable'; });
  await refresh();
  await usage.getByText(/No chat token records yet/).waitFor();
  assert.deepEqual([await usage.locator('[data-profile]').count(), await usage.locator('[data-tokens]').count()], [1, 0]);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-profile-only ' + (await page.screenshot()).toString('base64'));
  // An answer with neither (an older daemon after a reconnect) takes both lines away, without a reload.
  await page.evaluate(() => { Object.assign(window.usageBody, { state: 'ok' }); delete window.usageBody.profiles; delete window.usageBody.tokens; });
  await refresh();
  await usage.locator('[data-profile]').waitFor({ state: 'detached' });
  assert.equal(await usage.locator('[data-tokens]').count(), 0);

  // Tokens: the history loads, its range buttons read again for the picked days; arrow keys move along the tabs.
  await usage.getByRole('tab', { name: 'Limits' }).focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await usage.getByRole('tab', { name: 'Tokens' }).getAttribute('aria-selected'), 'true');
  await usage.locator('.next-usage .uh-chart').waitFor();
  assert.ok(await page.evaluate(() => window.calls.includes('turns 7')));
  await usage.locator('[data-uh-days="30"]').click();
  await page.waitForFunction(() => window.calls.includes('turns 30'));
  assert.equal(await usage.locator('[data-uh-days="30"]').getAttribute('aria-pressed'), 'true');
  // A slow 7-day read answered after the 30-day one is dropped: the page stays on 30 days (turnsSeq).
  const n = d => page.evaluate(d => window.calls.filter(c => c === 'turns ' + d).length, d), n30 = await n(30);
  await page.evaluate(() => { window.holdTurns = 7; });
  await usage.locator('[data-uh-days="7"]').click();
  await page.waitForFunction(() => typeof window.release === 'function');
  await usage.locator('[data-uh-days="30"]').click();
  await page.waitForFunction(n => window.calls.filter(c => c === 'turns 30').length > n, n30);
  await usage.locator('.next-usage .uh-chart').waitFor();
  await page.evaluate(() => window.release());
  await page.waitForTimeout(500);
  assert.equal(await usage.locator('[data-uh-days="30"]').getAttribute('aria-pressed'), 'true');
  assert.ok(await usage.locator('.next-usage .uh-chart').isVisible(), 'the 30-day chart stays drawn');
  assert.doesNotMatch(await usage.locator('.next-usage').innerText(), /Loading…/, 'the late 7-day answer drew nothing');
  // Closed and opened again, the page keeps the picked range (the old usage window's rule).
  await usage.getByRole('button', { name: 'Done', exact: true }).click();
  await usage.waitFor({ state: 'detached' });
  const before = await n(30);
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  await usage.getByRole('tab', { name: 'Tokens' }).click();
  await page.waitForFunction(n => window.calls.filter(c => c === 'turns 30').length > n, before);
  assert.equal(await usage.locator('[data-uh-days="30"]').getAttribute('aria-pressed'), 'true');
  // Cost: the turn with no price is a dash, never $0, and the OpenRouter key spend the daemon stored shows below it.
  await usage.getByRole('tab', { name: 'Cost' }).click();
  const spend = usage.locator('[data-uh-spend]');
  await spend.waitFor();
  assert.match(await spend.innerText(), /\$0\.42\s*so far/);
  // A day read before it ended is "at least", and so is the total it is in.
  assert.match(await spend.innerText(), /\$1\.10\s*at least/);
  assert.match(await spend.innerText(), /Recorded total[^$]*\$1\.52\s*at least/);
  const cost = await usage.locator('.next-usage').innerText();
  assert.match(cost, /0 of 3 turns have a price/);
  assert.doesNotMatch(cost, /\$0\.00/, 'no price is not $0');
  // The switch off (Settings > Usage telemetry) hides Tokens and Cost at the next read; on again, they come back.
  await usage.getByRole('tab', { name: 'Limits' }).click();
  await page.evaluate(() => { window.usageBody.telemetryTab = false; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await usage.getByRole('tab', { name: 'Cost' }).waitFor({ state: 'detached' });
  assert.equal(await usage.getByRole('tab', { name: 'Tokens' }).count(), 0);
  await page.evaluate(() => { window.usageBody.telemetryTab = true; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await usage.getByRole('tab', { name: 'Cost' }).waitFor();

  // A failed read says so instead of drawing the last numbers as if current.
  await usage.getByRole('tab', { name: 'Limits' }).click();
  await page.evaluate(() => { window.fail = true; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await usage.getByText(/Usage unavailable/).waitFor();
  await page.evaluate(() => { window.fail = false; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await claude.waitFor();
  await usage.getByRole('button', { name: 'Done', exact: true }).click();
  await usage.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: the Usage page shows every agent\'s sign-in in one group below the limits, totals and tabs, and Sign in starts the agent\'s own sign-in', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const H = 3600000, now = Date.now();
    // Claude is signed in; Codex is not, so its plan says so; AGY reports no limits and is not signed in either.
    const body = { state: 'ok', telemetryTab: true, totals: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      limits: { signedOut: ['codex'], claude: { fiveHour: { usedPercent: 40, resetsAt: now + 2 * H }, sevenDay: { usedPercent: 20, resetsAt: now + 100 * H }, asOf: now }, codex: null } };
    window.asked = []; window.login = {};
    window.p9 = {
      usage: async () => ({ status: 200, body }),
      getSettings: async () => ({}),
      getStatus: async () => ({ mode: '', status: 'ok' }),
      mission: async () => new Promise(() => {}),
      agentLogin: async (action, agent, code) => {
        if (action === 'state') return { status: 200, body: window.login };
        window.asked.push([action, agent, code].filter(x => x !== undefined).join(' '));
        if (action === 'start') window.login[agent] = { running: true, url: true, code: 'ABCD-12345', exit: null };
        if (action === 'stop') window.login[agent] = { running: false, exit: 1 };
        return { status: 200, body: {} };
      },
      chat: async (action, b) => {
        if (action === 'setup') return { status: 200, body: { workspace: '/w', writable: true, claude: true, codex: false, agy: false, claudeCli: true, codexCli: true, agyCli: false, tmux: null, found: {} } };
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'claude', name: 'Claude', short: 'Claude', account: 'A Claude account.', signIn: 'browser' },
          { id: 'codex', name: 'Codex', short: 'Codex', account: 'A ChatGPT account.', signIn: 'device-code' },
          { id: 'agy', name: 'Antigravity', short: 'AGY', account: 'Sign in once in a terminal.', signIn: 'external' }] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && b.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]');
  const card = agent => `[data-slot="usage-sign-in"][data-agent="${agent}"]`;
  // Every sign-in sits in one group at the bottom, none inside a plan card, each below every limit, the totals and the tabs.
  const group = usage.locator('[data-slot="sign-in-cards"]');
  const claude = group.locator(card('claude'));
  await claude.waitFor({ timeout: 15000 });
  await usage.locator('[data-slot="usage-totals"]').waitFor();
  assert.match(await claude.innerText(), /✓ Signed in/);
  await claude.getByRole('button', { name: 'Sign in again to Claude' }).waitFor();
  const codex = group.locator(card('codex'));
  assert.match(await usage.locator('article[data-agent="codex"]').innerText(), /Codex not logged in/);
  assert.match(await codex.innerText(), /Not signed in/);
  assert.equal(await usage.locator('article [data-slot="usage-sign-in"]').count(), 0);
  const below = async (width) => {
    await page.setViewportSize({ width, height: 900 });
    // Measured in one go once the page has settled at the new width (a resize can redraw it).
    const { last, first } = await (await page.waitForFunction(() => {
      const shown = (sel) => [...document.querySelectorAll('[data-page="usage"] ' + sel)].map(e => e.getBoundingClientRect()).filter(b => b.height > 0);
      const stats = shown('article[data-agent], [data-slot="usage-totals"], [role="tablist"]'), cards = shown('[data-slot="usage-sign-in"]');
      // Two plan cards and the totals (no history here, so no tabs), and all three sign-ins.
      return stats.length === 3 && cards.length === 3 && { last: Math.max(...stats.map(b => b.bottom)), first: Math.min(...cards.map(b => b.top)) };
    }, null, { timeout: 10000 })).jsonValue();
    assert.ok(first >= last, `at ${width} px the first sign-in (${first}) starts below the last usage stat (${last})`);
  };
  await below(390);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-sign-in-390 ' + (await page.screenshot({ type: 'png', fullPage: true })).toString('base64'));
  await below(1440);
  // One that signs in only in its own program has no button.
  const agy = group.locator(card('agy'));
  assert.match(await agy.innerText(), /AGY[\s\S]*Sign in once in a terminal\.[\s\S]*Not signed in/);
  assert.equal(await agy.getByRole('button').count(), 0);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-sign-in ' + (await page.screenshot({ type: 'png' })).toString('base64'));

  // Sign in starts Codex's own sign-in through main: its page, its one-time code and Cancel.
  await codex.getByRole('button', { name: 'Sign in to Codex' }).click();
  await codex.locator('[data-slot="wiz-device-code"]').filter({ hasText: 'ABCD-12345' }).waitFor();
  await codex.getByRole('button', { name: 'Open the sign-in page' }).click();
  await page.waitForFunction(() => window.asked.includes('open codex'));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-sign-in-code ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  await codex.getByRole('button', { name: 'Cancel the Codex sign-in' }).click();
  await codex.getByRole('button', { name: 'Retry the Codex sign-in' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.asked), ['start codex', 'open codex', 'stop codex']);
  assert.deepEqual(errors, []);
});

// The Asks list read is tried again after a failure; an own answer that was not sent keeps its
// note when the reopen push lands first; a 404 that is not ask-not-found does not mark the Ask withdrawn; outcome-unknown waits.
test('live store Asks: a failed list read is tried again, and a failed answer keeps its note through the reopen push', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k1', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' };
  let reads = 0, reply = null;
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return ++reads === 1 ? { status: 503, body: { error: 'daemon-unavailable' } } : { status: 200, body: { asks: [ASK1] } };
    if (a === 'answerAsk') return reply();
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  assert.equal(reads, 2, 'read again after the failure');
  reply = () => ({ status: 409, body: { error: 'not-delivered' } });
  store.answerAsk('k1', 'Yes', 'chat');
  await until(store, s => /Your answer was not sent \(not-delivered\)/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(20, A, 'ask', ASK1));
  await b.polled(20);
  assert.match(store.getState().openAsks[0].error, /not sent/, 'the reopen push does not wipe it');
  reply = () => ({ status: 404, body: { error: 'unknown-conversation' } });
  store.answerAsk('k1', 'Yes', 'chat');
  await until(store, s => /unknown-conversation/.test(s.openAsks[0]?.error ?? ''));
  assert.equal(store.getState().openAsks[0].state, 'open', 'not shown as withdrawn');
  // outcome-unknown is not faked here: liveCall asks again under the same ID until its 60 s deadline, so only then does the store see it.
  b.push(ev(21, A, 'ask', { ...ASK1, state: 'answered', answer: 'Yes' }));
  await until(store, s => !s.openAsks.length);
});

test('live store Asks: a not-sent note survives the delivering and open pushes that land after the reply', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k2', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' };
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return { status: 200, body: { asks: [ASK1] } };
    if (a === 'answerAsk') return { status: 409, body: { error: 'not-delivered' } };
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  store.answerAsk('k2', 'Yes', 'chat');
  await until(store, s => /Your answer was not sent \(not-delivered\)/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(20, A, 'ask', { ...ASK1, state: 'delivering' }), ev(21, A, 'ask', ASK1));
  await b.polled(21);
  const ask = store.getState().openAsks[0];
  assert.equal(ask.state, 'open');
  assert.match(ask.error ?? '', /Your answer was not sent \(not-delivered\)/, 'the delivering push does not wipe it');
  b.push(ev(22, A, 'ask', { ...ASK1, state: 'answered', answer: 'Yes' }));
  await until(store, s => !s.openAsks.length);
});

test('live store Asks: another window\'s answer that fails opens the Ask again with its note gone', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k3', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' };
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return { status: 200, body: { asks: [ASK1] } };
    if (a === 'answerAsk') return { status: 409, body: { error: 'ask-delivering' } };
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  store.answerAsk('k3', 'Yes', 'chat');
  await until(store, s => /Another answer to this Ask is being sent/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(30, A, 'ask', ASK1));
  await b.polled(30);
  assert.equal(store.getState().openAsks[0]?.error, undefined, 'the reopen took the waiting note with it');
  store.answerAsk('k3', 'Yes', 'chat');
  await until(store, s => /Another answer to this Ask is being sent/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(31, A, 'ask', { ...ASK1, state: 'answered', answer: 'Yes' }));
  await until(store, s => !s.openAsks.length);
  b.push(ev(32, A, 'ask', ASK1));
  await b.polled(32);
  assert.equal(store.getState().openAsks[0]?.error, undefined, 'the answered push took the note with it');
});

test('live store: a search pick pages back to its message; opening another chat meanwhile says left, not a failure', async (t) => {
  const many = Array.from({ length: 450 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
  let release = () => {}; let slow = null;
  const b = bridge({ history: many, slowHistory: { then: (r, j) => (slow ?? Promise.resolve()).then(r, j) } }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); release(); });
  const a = () => store.getState().chats.find(c => c.id === A);
  await until(store, () => a()?.messages.length);
  b.fail.add('history');
  assert.equal(await store.reveal(A, 100), false, 'a failed page');
  b.fail.delete('history');
  assert.equal(await store.reveal(A, 100), true, 'paged back to it; the earlier failure does not stop a new pick');
  assert.ok(a().messages.some(m => m.text === 'm100'));
  slow = new Promise(r => { release = r; });
  const pick = store.reveal(A, 2);
  await waitFor(() => b.calls.some(([act, body]) => act === 'events' && body.until < 100), 'the older page');
  store.selectChat(B);
  release(); slow = null;
  assert.equal(await pick, 'left');
});

// The old screen's chat marks (chat-view.mjs event()): a message sent again after a restart, a failed command's exit tag,
// and Sign in on a not-signed-in error, which opens the setup wizard.
test('/next: a repeat after a restart, a command\'s exit and Sign in on a not-signed-in error are drawn', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const history = [ev(1, A, 'user', { text: 'Run the build', repeat: true }),
    ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run make', kind: 'execute', status: 'in_progress' }),
    ev(3, A, 'update', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed', _meta: { 'p9/exit': { exitCode: 2 } } }),
    ev(4, A, 'error', { message: 'Claude Code is not signed in on this computer. Sign in from Settings → Setup in the desktop app.', ends: true })];
  await page.addInitScript(({ LIST, history }) => {
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 4 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 4 } };
        // Every check passes (Codex signed in, Claude not): Sign in still opens on the sign-in step, not Welcome.
        if (action === 'setup') return { status: 200, body: { writable: true, claudeCli: true, codex: true, claude: false, tmux: null } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        return new Promise(() => {});
      },
    };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('You · sent again after a restart, may be a repeat').waitFor({ timeout: 15000 });
  const steps = page.getByText('exit 2 · Run make');
  if (!(await steps.isVisible())) await page.getByRole('button', { name: /1 step|Ran|step/ }).first().click();
  await steps.waitFor({ timeout: 5000 });
  const sign = page.getByRole('button', { name: 'Sign in', exact: true });
  await sign.waitFor({ timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-chat-marks ' + (await page.screenshot()).toString('base64'));
  await sign.click();
  await page.locator('[data-slot="setup-wizard"][data-step="agents"]').waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
});

test('/next sidebar: right-click opens a row\'s menu, a project archives from its page with Undo and comes back from Archived projects, the bots strip shows the chats going with the sidebar shut', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const D = '55555555-5555-4555-8555-555555555555', W = '66666666-6666-4666-8666-666666666666';
  // Old chat is stopped and read (no strip); Failed run is stopped with a failed turn not read yet; Worker is in a turn.
  const list = [...LIST, { id: D, provider: 'codex', title: 'Failed run', folder: '/w', project: null, created: T0, used: T0 + 3000, state: 'stopped' },
    { id: W, provider: 'codex', title: 'Worker', folder: '/w', project: 'p1', created: T0, used: T0 + 2000, state: 'turn' }];
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: '', archived: false, work: { kind: 'folder', folder: '/w' }, found: true, agentFiles: [], instructions: '', files: [], sprints: [] };
  await page.addInitScript(({ list, project, HISTORY, D, W }) => {
    localStorage.setItem('p9-unseen', JSON.stringify({ [D]: 'failed', [W]: 'done' }));
    window.calls = [];
    const shelf = { p1: false, p2: true };
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w', archived: shelf.p1 }, { id: 'p2', name: 'Old site', folder: '/s', archived: shelf.p2 }] } };
      if (action === 'project') return body.id === 'p1' ? { status: 200, body: { project } } : { status: 404, body: {} };
      if (action === 'updateProject') { shelf[body.id] = body.archived; return { status: 200, body: {} }; }
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list, project, HISTORY, D, W });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const shot = async name => { await page.waitForTimeout(300); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const updates = () => page.evaluate(() => window.calls.filter(c => c[0] === 'updateProject').map(c => { const { op, ...b } = c[1]; return b; }));
  const note = page.locator('[data-slot="row-note"]'), shelved = page.locator('[data-slot="sidebar-archived-projects"]');

  // Right-click on a row: its ⋯ menu, not the browser's.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).waitFor({ state: 'detached' });

  // Archived projects lists Old site; Unarchive puts it back and the group goes with nothing left in it.
  await shelved.getByRole('button', { name: /Archived projects/ }).click();
  await shelved.locator('[data-slot="archived-project"]', { hasText: 'Old site' }).getByRole('button', { name: 'Unarchive' }).click();
  await note.getByText('Old site is back in the projects').waitFor();
  assert.deepEqual(await updates(), [{ id: 'p2', archived: false }]);
  await shelved.waitFor({ state: 'detached' });

  // Archive project, from its page, with that project picked in the switcher: the page closes, the project goes to
  // Archived projects, the list shows every project's chats again (not only those with none), and Undo brings it back.
  const rows = () => page.locator('[data-slot="sidebar-thread-card"] [data-slot="thread-title"]').allInnerTexts();
  await page.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name: 'P9 · Event Horizon' }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll('[data-slot="thread-title"]')].some(e => e.textContent === 'Old chat'));
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]');
  await pj.getByRole('button', { name: 'Archive project' }).click();
  await note.getByText('Archived P9 · Event Horizon').waitFor();
  assert.deepEqual((await updates())[1], { id: 'p1', archived: true });
  await pj.waitFor({ state: 'detached' });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).waitFor();
  assert.deepEqual((await rows()).sort(), ['Deploy check', 'Failed run', 'Old chat', 'Worker'], 'every project\'s chats, not only those with none');
  await shelved.getByRole('button', { name: /Archived projects/ }).click();
  await shelved.locator('[data-slot="archived-project"]', { hasText: 'P9 · Event Horizon' }).waitFor();
  await shot('sidebar-project-archived');
  await note.getByRole('button', { name: 'Undo' }).click();
  assert.deepEqual(await page.waitForFunction(() => window.calls.filter(c => c[0] === 'updateProject').length >= 3).then(updates).then(u => u[2]), { id: 'p1', archived: false });
  await shelved.waitFor({ state: 'detached' });

  // Sidebar shut: the strip has the chats going (idle, in a turn, failed unread), not the stopped read one or the archived one.
  assert.equal(await page.locator('[data-slot="bots-strip"]').count(), 0, 'no strip while the sidebar is open');
  await page.getByRole('button', { name: 'Chats sidebar' }).click();
  const strip = page.locator('[data-slot="bots-strip"]');
  await strip.waitFor();
  assert.deepEqual(await strip.locator('[data-slot="bots-strip-chat"]').evaluateAll(b => b.map(x => x.getAttribute('aria-label'))),
    ['Deploy check · Idle', 'Failed run · Failed', 'Worker · Running']);
  await shot('sidebar-bots-strip');
  await strip.getByRole('button', { name: 'Worker · Running' }).click();
  await strip.locator('[aria-current="true"][aria-label="Worker · Running"]').waitFor();
  // A phone has the Chats drawer, not the strip.
  await page.setViewportSize({ width: 390, height: 844 });
  await strip.waitFor({ state: 'detached' });
  await shot('sidebar-bots-strip-phone');
  assert.deepEqual(errors, []);
});

test('/next: the macro card says why command macros cannot run and a damaged macros file, lists the chat\'s Scheduled prompts with Edit, opens Sprint view and Sprint Setup, and clears stopped workers', { timeout: 90000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const W = [1, 2, 3].map(n => `7777777${n}-7777-4777-8777-777777777777`), MINE = '66666666-6666-4666-8666-666666666666';
  const SCHEDS = [{ id: MINE, text: 'Summarise the day', by: 'you', paused: false, chat: A, nextRun: new Date(Date.now() + 7200000).toISOString() }];
  const open = async (list, { sprints = [{ lead: list[0].id, title: 'Sprint 1', workers: [], files: [] }], refuse = [], hidden = [] } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, SCHEDS, sprints, refuse, hidden }) => {
      localStorage.setItem('p9-next-workspace-card', JSON.stringify(hidden));
      window.__calls = [];
      window.p9 = { chat: async (action, body) => {
        window.__calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        // The live poll: one event batch once a test sets __push.
        if (action === 'events' && body.wait) return new Promise(r => { const t = setInterval(() => { if (window.__push) { clearInterval(t); const events = window.__push; window.__push = null; r({ status: 200, body: { events, cursor: 9 } }); } }, 100); });
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [{ id: 'm1', name: 'Lint', kind: 'command', command: 'pnpm lint', rev: 'r1' }], damaged: true } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [], refused: 'tmux' } };
        // __noScheds: the row removed elsewhere; the read waits until the test lets it go (window.__go).
        if (action === 'schedules' && window.__noScheds) return new Promise(r => (window.__held ??= []).push(() => r({ status: 200, body: { schedules: [] } })));
        if (action === 'schedules') return { status: 200, body: { schedules: SCHEDS } };
        if (action === 'project' && window.__noProject) return { status: 500, body: { error: 'read-failed' } };
        if (action === 'project') return { status: 200, body: { project: { id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'folder', folder: '/w' }, files: [], archived: false, sprints } } };
        if (action === 'archiveChat') return refuse.includes(body.id) ? { status: 409, body: { error: 'busy' } } : { status: 200, body: {} };
        if (action === 'scriptLibrary') return { status: 200, body: { library: [{ name: 'lint', command: '/usr/bin/true', point: 'before-step' }], points: ['before-step'], blocking: [], allowed: false } };
        return new Promise(() => {});
      } };
    }, { LIST: list, HISTORY, SCHEDS, sprints, refuse, hidden });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    return { page, errors, calls: (a) => page.evaluate(a => window.__calls.filter(([x]) => x === a).map(([, b]) => b), a) };
  };
  const { page, errors, calls } = await open([...LIST, ...W.map((id, i) => ({ id, provider: 'codex', title: `Worker ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: 'stopped', parent: A }))]);
  // The notes under the macros: no terminal service for a command macro, and a macros file read only in part.
  const notes = page.locator('[data-slot="macro-note"]');
  await notes.nth(1).waitFor({ timeout: 15000 });
  assert.match(await notes.nth(0).innerText(), /^Command macros need P9's terminal service/);
  assert.equal(await notes.nth(1).innerText(), 'Some entries in this project\'s macros file could not be read. The others still run.');
  // Scheduled: the chat's prompts on the card; Edit opens the dialog on that row; closing it reads the list again.
  const sched = page.locator('[data-slot="workspace-scheduled"]');
  await sched.getByText('Summarise the day').waitFor();
  const reads = (await calls('schedules')).length;
  await sched.getByRole('button', { name: 'Edit', exact: true }).click();
  const dlg = page.locator('[data-slot="schedule-dialog"]');
  await page.waitForFunction(() => document.querySelector('[data-slot="schedule-dialog"] [name="text"]')?.value === 'Summarise the day', null, { timeout: 10000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT macro-card ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await waitFor(async () => (await calls('schedules')).length > reads, 'the card read its list again');
  // The Workers header: Sprint view opens the project's page on this sprint.
  const wk = page.locator('[data-slot="workspace-workers"]');
  await wk.locator('[data-slot="workspace-sprint-view"]').click();
  await page.locator('[data-slot="sprint-page"]').waitFor({ timeout: 10000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  // Clear 3 stopped archives each one.
  const clear = wk.locator('[data-slot="workspace-workers-clear"]');
  assert.equal(await clear.innerText(), 'Clear 3 stopped');
  await clear.click();
  await page.getByText('Archived 3 chats').waitFor({ timeout: 10000 });
  assert.deepEqual((await calls('archiveChat')).map(b => [b.id, b.archived]), W.map(id => [id, true]));
  await wk.waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-slot="macro-host"]').innerText(), 'Runs on this computer', 'no server: the macros run here');
  // Sprint Setup: the sprint this chat leads, its scripts.
  await page.locator('[data-slot="macro-sprint-setup"]').click();
  await page.locator('[data-slot="sprint-scripts"]').waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
  // A closed sprint's lead with no workers left: the section stays to clear the chat itself.
  const c = await open(LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)));
  const wk2 = c.page.locator('[data-slot="workspace-workers"]');
  await wk2.waitFor({ timeout: 15000 });
  assert.match((await wk2.innerText()).replace(/\s+/g, ' '), /Sprint Closed · no workers left Clear this chat/i);
  await wk2.locator('[data-slot="workspace-workers-clear"]').click();
  await c.page.getByText('Archived Deploy check').waitFor({ timeout: 10000 });
  assert.deepEqual((await c.calls('archiveChat')).map(b => b.id), [A]);
  // An archived lead no longer offers to clear itself again, nor Sprint Setup or its Scheduled rows (the old card's).
  await wk2.waitFor({ state: 'detached', timeout: 10000 });
  await c.page.locator('[data-slot="workspace-scheduled"]').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await c.page.locator('[data-slot="macro-sprint-setup"]').count(), 0);
  // No project: Sprint Setup is off and says why.
  await c.page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  const setup = c.page.locator('[data-slot="macro-sprint-setup"]');
  assert.deepEqual([await setup.getAttribute('aria-disabled'), await setup.getAttribute('title')], ['true', 'This chat has no project']);
  assert.deepEqual(c.errors, []);
  // A closed sprint whose lead still has a worker not stopped: Clear takes the stopped ones, goes on past a refusal, and the
  // lead stays while a worker is left. A project with no sprint: Sprint Setup opens the script library alone.
  const V = ['55555551-5555-4555-8555-555555555555', '55555552-5555-4555-8555-555555555555', '55555553-5555-4555-8555-555555555555'];
  const d = await open([...LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)),
    ...V.map((id, i) => ({ id, provider: 'codex', title: `Helper ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: i === 2 ? 'idle' : 'stopped', parent: A }))], { sprints: [], refuse: [V[0]] });
  const clear3 = d.page.locator('[data-slot="workspace-workers-clear"]');
  await clear3.waitFor({ timeout: 15000 });
  assert.equal(await clear3.innerText(), 'Clear 2 stopped', 'Helper 3 is idle, so the lead stays and the label does not say it goes');
  await clear3.click();
  await d.page.getByText('Archived Helper 2. One chat was not archived (busy).').waitFor({ timeout: 10000 });
  assert.deepEqual((await d.calls('archiveChat')).map(b => b.id), [V[0], V[1]], 'the lead stays: a worker is left');
  await d.page.locator('[data-slot="macro-sprint-setup"]').click();
  const lib = d.page.locator('[data-slot="sprint-scripts"]');
  await lib.getByRole('heading', { name: 'Your script library' }).waitFor({ timeout: 10000 });
  await lib.locator('[data-slot="script-row"][data-where="library"]', { hasText: 'lint' }).waitFor();
  assert.deepEqual(await lib.locator('[data-slot="script-row"]').getByRole('button').allInnerTexts(), ['Edit', 'Remove'], 'no Add to sprint');
  assert.equal(await lib.getByRole('button', { name: 'Save to sprint' }).count(), 0);
  assert.equal((await d.calls('scriptLibrary')).at(-1).sprint, undefined, 'the library, for no sprint');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT macro-library ' + (await d.page.screenshot()).toString('base64'));
  assert.deepEqual(d.errors, []);
  // Every worker stopped: the label says the lead goes too, and it does, after the workers.
  const all = await open([...LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)),
    ...V.slice(0, 2).map((id, i) => ({ id, provider: 'codex', title: `Helper ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: 'stopped', parent: A }))]);
  const clear4 = all.page.locator('[data-slot="workspace-workers-clear"]');
  await clear4.waitFor({ timeout: 15000 });
  assert.equal(await clear4.innerText(), 'Clear 2 stopped and this chat');
  assert.match(await clear4.getAttribute('title'), /then this lead chat/);
  await clear4.click();
  await waitFor(async () => (await all.calls('archiveChat')).length === 3, 'the workers and the lead were archived');
  assert.deepEqual((await all.calls('archiveChat')).map(b => b.id), [V[0], V[1], A]);
  assert.deepEqual(all.errors, []);
  // Every worker stopped but one refuses its archive: the lead is not tried, and the note says it stays.
  const kept = await open([...LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)),
    ...V.slice(0, 2).map((id, i) => ({ id, provider: 'codex', title: `Helper ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: 'stopped', parent: A }))], { refuse: [V[0]] });
  const clear5 = kept.page.locator('[data-slot="workspace-workers-clear"]');
  await clear5.waitFor({ timeout: 15000 });
  assert.equal(await clear5.innerText(), 'Clear 2 stopped and this chat');
  await clear5.click();
  await kept.page.getByText('Archived Helper 2. One chat was not archived (busy). This lead chat stays while a worker is left.', { exact: true }).waitFor({ timeout: 10000 });
  assert.deepEqual((await kept.calls('archiveChat')).map(b => b.id), [V[0], V[1]], 'the lead is not tried: a worker is left');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT clear-kept ' + (await kept.page.screenshot()).toString('base64'));
  assert.deepEqual(kept.errors, []);
  // Workers hidden in the card's checklist: the empty list is not "no workers left", so no Clear this chat.
  const e = await open([...LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)),
    { id: V[0], provider: 'codex', title: 'Helper 1', folder: '/w', project: 'p1', created: T0, used: T0, state: 'idle', parent: A }], { hidden: ['workers'] });
  await e.page.locator('[data-slot="macro-note"]').first().waitFor({ timeout: 15000 });
  assert.equal(await e.page.locator('[data-slot="workspace-workers"]').count(), 0);
  assert.deepEqual(e.errors, []);
  // A sprint closed while the page is open: the lead's sprint-state event says so and it offers Clear this chat, with no
  // list read (the list here still says open, so a read taken onto the row would hide the button).
  const f = await open(LIST);
  await f.page.locator('[data-slot="macro-note"]').first().waitFor({ timeout: 15000 });
  assert.equal(await f.page.locator('[data-slot="workspace-workers"]').count(), 0);
  const listsBefore = (await f.calls('list')).length;
  await f.page.evaluate(A => { window.__push = [{ type: 'sprint-state', conversation: A, data: { sprintClosed: true } }]; }, A);
  await f.page.locator('[data-slot="workspace-workers"]').getByText('Clear this chat').waitFor({ timeout: 10000 });
  assert.equal((await f.calls('list')).length, listsBefore, 'a batch of events reads no list');
  // Edit on a row another window removed meanwhile does nothing (the dialog reads the list and closes), as the old card's.
  await f.page.evaluate(() => { window.__noScheds = true; });
  await f.page.locator('[data-slot="workspace-scheduled"]').getByRole('button', { name: 'Edit', exact: true }).click();
  const dlg2 = f.page.locator('[data-slot="schedule-dialog"]');
  await dlg2.waitFor({ timeout: 10000 });
  // Save while its row is still being read adds nothing and says why.
  await dlg2.locator('[name="text"]').fill('Something else');
  await dlg2.getByRole('button', { name: 'Schedule', exact: true }).click();
  await dlg2.getByText('This prompt is still being read. Try again in a moment.').waitFor({ timeout: 10000 });
  await f.page.evaluate(() => { for (const go of window.__held ?? []) go(); });
  await dlg2.waitFor({ state: 'detached', timeout: 10000 });
  assert.equal((await f.calls('saveSchedule')).length, 0);
  // The project not read: Sprint Setup opens the script library alone, as the old window's.
  await f.page.evaluate(() => { window.__noProject = true; });
  await f.page.locator('[data-slot="macro-sprint-setup"]').click();
  await f.page.locator('[data-slot="sprint-scripts"]').getByRole('heading', { name: 'Your script library' }).waitFor({ timeout: 10000 });
  assert.deepEqual(f.errors, []);
});

// A streamed piece hands the screen the same object for every message it did not change, so only the reply
// that grew is drawn again (NextApp.tsx keepRow).
test('live store: a streamed piece keeps every unchanged message the same object; only the growing reply is new', async (t) => {
  const b = bridge(), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  b.push(chunk(9, A, ' Done.'));
  const before = (await until(store, s => s.chats.find(c => c.id === A).messages.at(-1).text === ' Done.')).chats.find(c => c.id === A).messages;
  b.push(chunk(10, A, ' More.'));
  const after = (await until(store, s => s.chats.find(c => c.id === A).messages.at(-1).text === ' Done. More.')).chats.find(c => c.id === A).messages;
  assert.equal(after.length, before.length);
  assert.deepEqual(after.map((m, i) => m === before[i]), [...before.slice(0, -1).map(() => true), false]);
});

// While a turn streams tool calls: the reader's place, draft, selection and open menu all stay put (the old chat view's
// streaming guarantees, ported for the flip).
// One chat streaming tool calls under a reader who is busy in it.
async function streamingKeeps(t, phone) {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const live = LIST.map(c => (c.id === A ? { ...c, state: 'running' } : c));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); HISTORY.push(...e); wake?.(); };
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
  }, { LIST: live, HISTORY: HISTORY.slice(0, -1) });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const reply = page.locator('[data-reply] p').last();
  await reply.waitFor({ timeout: 15000 });
  let n = 9;
  // Three tool calls, each drawn before the next: a step row in the thread.
  const stream = async () => {
    for (let i = 0; i < 3; i++, n++) {
      const title = `Read part${n}.md`;
      const before = await page.evaluate(() => document.querySelector('[data-slot="chat-main"]').textContent);
      await page.evaluate(([c, title]) => window.push({ cursor: c, conversation: '11111111-1111-4111-8111-111111111111', type: 'update', at: Date.now(), data: { sessionUpdate: 'tool_call', toolCallId: 's' + c, title, kind: 'read', status: 'pending' } }), [n, title]);
      // The steps fold under a closed "Running N steps" line, so wait for the thread's text to change, not for the title.
      await page.waitForFunction((was) => document.querySelector('[data-slot="chat-main"]').textContent !== was, before);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    }
  };
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('half a thought');
  await box.evaluate((el) => { window.__box = el; });
  // Scrolled up from the end (a tall space above its first row makes the short thread scroll; padding on the scroller itself would grow the box): the view holds still while steps arrive.
  await page.evaluate(() => new Promise((ok) => { const el = document.querySelector('[data-slot="chat-main"] .next-gutter-stable'), frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const to = async (top) => { el.scrollTop = top; el.dispatchEvent(new Event('scroll')); await frame(); };
    el.firstElementChild.style.marginTop = '2000px';
    // At the end first, then up 40 px (the last reply stays on screen), as a reader moves: a move down to the same place would keep the follow on.
    frame().then(() => to(el.scrollHeight)).then(() => to(el.scrollHeight - el.clientHeight - 40)).then(ok); }));
  const top = () => page.evaluate(() => document.querySelector('[data-slot="chat-main"] .next-gutter-stable').scrollTop);
  const at = await top();
  assert.ok(at > 0, 'the chat scrolls');
  await stream();
  assert.equal(await top(), at, 'a scrolled-up chat holds still while tool calls arrive');
  // The last reply on screen selected (scrolled up, the newest one is below the view, and a pick out of sight has no
  // Comment): its Comment stays, on the same words, and the draft keeps its box and text.
  const shown = await page.evaluate(() => {
    const v = document.querySelector('[data-slot="thread-scroll"]').getBoundingClientRect();
    return [...document.querySelectorAll('[data-reply] p')].findLastIndex((p) => { const r = p.getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom; });
  });
  assert.ok(shown >= 0, 'a reply is on screen');
  const pick = page.locator('[data-reply] p').nth(shown);
  if (phone) await pick.tap(); // a touch: the phone reads the selection once its handles settle, 250 ms on
  await pick.evaluate((p) => {
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), nodes = [];
    for (let x = w.nextNode(); x; x = w.nextNode()) nodes.push(x);
    const r = document.createRange(); r.setStart(nodes[0], 0); r.setEnd(nodes.at(-1), nodes.at(-1).data.length);
    getSelection().removeAllRanges(); getSelection().addRange(r);
    p.closest('[data-reply]').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  const pop = page.locator('[data-slot="comment-pop"]');
  await pop.waitFor({ timeout: 5000 });
  if (phone) await page.waitForTimeout(300); // past the settle, so the stream below is what would move it
  const words = await page.evaluate(() => getSelection().toString());
  assert.ok(words.length > 0, 'something is selected');
  await stream();
  assert.equal(await pop.count(), 1, 'the Comment stays, once');
  assert.equal(await page.evaluate(() => getSelection().toString()), words, 'on the same words');
  assert.deepEqual(await box.evaluate((el) => [el === window.__box, el.value]), [true, 'half a thought'], 'the draft keeps its box and text');
  if (phone) {
    // The box focused, typing (a focus there drops the selection, so on its own): it keeps its node, text and focus.
    await page.evaluate(() => getSelection().removeAllRanges());
    await box.tap();
    await stream();
    assert.deepEqual(await box.evaluate((el) => [el === window.__box, el.value, document.activeElement === el]), [true, 'half a thought', true], 'the box keeps its node, text and focus');
    assert.deepEqual(errors, []);
    return;
  }
  await pop.click();
  await page.locator('[data-slot="quote-box"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="quote-box"]').waitFor({ state: 'detached' });
  // The model menu, open: it stays open with the focus in it.
  await page.locator('[data-slot="model-menu-trigger"]').first().click();
  const menu = page.locator('[data-slot="model-menu-popover"]');
  await menu.waitFor();
  const inMenu = () => page.evaluate(() => !!document.activeElement?.closest('[data-slot="model-menu-popover"]'));
  assert.equal(await inMenu(), true, 'the focus is in the menu');
  await stream();
  assert.equal(await menu.count(), 1, 'the model menu stays open');
  assert.equal(await inMenu(), true, 'with the focus still in it');
  assert.equal(await box.inputValue(), 'half a thought');
  assert.deepEqual(errors, []);
}

test('/next live: while tool calls stream in, a scrolled-up chat holds still, the draft, selection and its Comment stay, and the model menu stays open', { timeout: 60000 }, (t) => streamingKeeps(t, false));
test('/next live on a phone: while tool calls stream in, a scrolled-up chat holds still, a touch selection keeps its Comment, and the box keeps its node, text and focus', { timeout: 60000 }, (t) => streamingKeeps(t, true));

test('/next live: a chat hidden behind a footer page or Dev gets steps and text meanwhile, and comes back at the reader\'s place', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // One chat long enough to read from the middle.
  const history = [];
  for (let i = 0; i < 40; i++) history.push(ev(history.length + 1, A, 'user', { text: `Question ${i}` }),
    ev(history.length + 2, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Answer ${i}. `.repeat(30) }, messageId: 'm' + i }),
    ev(history.length + 3, A, 'turn-end', { stopReason: 'end_turn' }));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); HISTORY.push(...e); wake?.(); };
    window.waiting = () => queue.length;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 999 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 999 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST: LIST.filter(c => c.id === A), HISTORY: history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Question 39', { exact: true }).waitFor({ timeout: 15000 });
  const scroller = page.locator('[data-slot="thread-scroll"]');
  const top = () => scroller.evaluate(e => Math.round(e.scrollTop));
  await scroller.hover();
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(500);
  const before = await top();
  assert.ok(before > 1000, 'read from the middle');
  let n = 1000;
  // A step and a line of text land while the chat is hidden, and are taken in (the poll emptied) before it shows again.
  const arrive = async () => {
    await page.evaluate(([c, conv]) => window.push(
      { cursor: c, conversation: conv, type: 'update', at: Date.now(), data: { sessionUpdate: 'tool_call', toolCallId: 's' + c, title: 'Read notes.md', kind: 'read', status: 'completed' } },
      { cursor: c + 1, conversation: conv, type: 'update', at: Date.now(), data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Hidden line ${c}. `.repeat(20) }, messageId: 'h' + c } },
      { cursor: c + 2, conversation: conv, type: 'turn-end', at: Date.now(), data: { stopReason: 'end_turn' } }), [n, A]);
    n += 3;
    await page.waitForFunction(() => window.waiting() === 0);
    await page.waitForTimeout(300); // drawn into the hidden thread
  };
  // A footer page draws in the chat's own scroller (its short body clamps it to the top).
  for (const name of ['Usage', 'Terminal']) {
    await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name, exact: true }).click();
    await page.locator('[data-slot="footer-page"]').waitFor();
    await arrive();
    await page.locator('[data-slot="footer-page"]').getByRole('button', { name: 'Done', exact: true }).click();
    await page.locator('[data-slot="footer-page"]').waitFor({ state: 'detached' });
    await page.getByText(`Hidden line ${n - 3}.`, { exact: false }).first().waitFor({ state: 'attached' });
    await page.waitForTimeout(300);
    assert.equal(await top(), before, `${name}: back at the reader's place after steps came in`);
  }
  // Dev hides the chat beside the editor.
  const modes = page.getByRole('group', { name: 'Focus mode' });
  await modes.getByRole('button', { name: 'Dev', exact: true }).click();
  await page.waitForTimeout(300);
  await arrive();
  await modes.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByText('Question 39', { exact: true }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await top(), before, 'Dev: back at the reader\'s place after steps came in');
  assert.deepEqual(errors, []);
});

test('/next: a window opens in Chat, and with Chat Focus off opens on the first focus still on', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const open = async (focus) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, focus }) => {
      window.p9 = { version: '0.1.9', setSettings: async s => s, mission: async () => new Promise(() => {}),
        getSettings: async () => ({ zoom: 1, closeOnSend: false, focus, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        } };
    }, { LIST, focus });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 15000 });
    const pressed = page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]');
    const seen = [];
    for (let i = 0; i < 20; i++) { seen.push((await pressed.allInnerTexts()).map(x => x.trim()).join()); await page.waitForTimeout(100); }
    assert.deepEqual(errors, []);
    return [...new Set(seen)];
  };
  assert.deepEqual(await open({ chat: true, dev: true, mission: true }), ['Chat'], 'Chat is the first and only focus shown');
  const off = await open({ chat: false, dev: true, mission: true });
  assert.deepEqual(off, ['Dev'], 'Chat Focus off: opens on Dev, the first still on, and never shows Chat');
});

test('/next: Settings New chats saves go one at a time, a thrown save does not hold the next, an older answer is not shown, and reopening reads what another window saved', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The stub keeps the daemon's rule: each save merges its field and counts up rev.
  await page.addInitScript(() => {
    window.sent = []; window.held = []; window.mode = '';
    window.starts = { twelfth: { model: '', effort: '' }, rev: 0 };
    const lists = { twelfth: { state: 'ok', at: 1, model: { options: [{ value: 'quick', name: 'Quick' }, { value: 'deep', name: 'Deep' }] },
      pickers: [{ id: 'effort', category: 'thought_level', name: 'Effort', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'newChatDefaults' && !body.set) return { status: 200, body: structuredClone(window.starts) };
        if (action === 'newChatDefaults') {
          window.sent.push(body.set);
          if (window.mode === 'hold') await new Promise(r => window.held.push(r));
          if (window.mode === 'throw') { window.mode = ''; throw new Error('gone'); }
          for (const [a, f] of Object.entries(body.set)) window.starts = { ...window.starts, [a]: { ...window.starts[a], ...f }, rev: window.starts.rev + 1 };
          if (window.mode === 'old') { window.mode = ''; return { status: 200, body: { twelfth: { model: 'deep', effort: '' }, rev: 0 } }; }
          return { status: 200, body: structuredClone(window.starts) };
        }
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'twelfth', name: 'Twelfth agent', short: 'Twelfth', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  const w = page.locator('[data-slot="settings-window"]');
  const openSettings = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await w.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
    await w.locator('[data-slot="settings-starts"]').waitFor({ timeout: 15000 });
  };
  const value = name => page.evaluate(n => document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`)?.dataset.value, name);
  const settled = (name, want) => page.waitForFunction(([n, v]) => { const b = document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === v; }, [name, want]);
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await w.getByRole('button', { name, exact: true }).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  const MODEL = 'Default model for Twelfth', EFFORT = 'Default effort for Twelfth';
  await openSettings();
  await settled(MODEL, '');
  // One at a time: the effort is not sent while the model's save is out, and goes once that one is answered.
  await page.evaluate(() => { window.mode = 'hold'; });
  await choose(MODEL, 'Quick');
  await page.waitForFunction(() => window.held.length === 1);
  await choose(EFFORT, 'High');
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(() => window.sent), [{ twelfth: { model: 'quick' } }], 'the second waits for the first');
  assert.equal(await value(MODEL), '', 'nothing shown as saved before the daemon answers');
  await page.evaluate(() => { window.mode = ''; window.held.shift()(); });
  await page.waitForFunction(() => window.sent.length === 2);
  await page.evaluate(() => window.held.splice(0).forEach(r => r()));
  await settled(MODEL, 'quick'); await settled(EFFORT, 'high');
  // A save that throws says so and does not hold the next.
  await page.evaluate(() => { window.mode = 'throw'; });
  await choose(MODEL, 'Deep');
  await w.getByRole('alert').filter({ hasText: 'Not saved' }).waitFor();
  await settled(MODEL, 'quick');
  await choose(EFFORT, 'Low');
  await settled(EFFORT, 'low');
  // An answer older than one already shown (a lower rev) is not shown.
  await page.evaluate(() => { window.mode = 'old'; });
  await choose(EFFORT, 'High');
  await page.waitForFunction(() => window.mode === '');
  await page.waitForTimeout(300);
  assert.equal(await value(MODEL), 'quick', 'the rev 0 answer did not put back Deep');
  // Another window saves; Settings opened again reads it.
  await page.keyboard.press('Escape');
  await w.waitFor({ state: 'detached' });
  await page.evaluate(() => { window.starts = { ...window.starts, twelfth: { ...window.starts.twelfth, model: 'deep' }, rev: window.starts.rev + 1 }; });
  await openSettings();
  await settled(MODEL, 'deep');
  assert.deepEqual(errors, []);
});

test('/next live: a resumed chat\'s own model, effort and mode show on its pills after the window reloads', { timeout: 60000 }, async (t) => {
  const server = http.createServer(async (req, res) => {
    let f = path.join(distDir, new URL(req.url, 'http://x').pathname);
    try { if ((await stat(f)).isDirectory()) f = path.join(f, 'index.html'); res.writeHead(200, { 'Content-Type': MIME[path.extname(f)] || 'application/octet-stream' }); res.end(await readFile(f)); } catch { res.writeHead(404); res.end(); }
  });
  await new Promise(r => server.listen(0, '127.0.0.1', r));
  t.after(() => server.close());
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The daemon's half (the session put back on them) is chat.test 'resume: a chat keeps its
  // model, effort and mode across a daemon restart'. Here the chat's history as the daemon replays it after the restarts.
  // The model names come from the catalog's ladder, not literals here.
  const [SMALL, , BIG] = CATALOG.find((x) => x.id === 'claude').ladder, Big = BIG[0].toUpperCase() + BIG.slice(1);
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const history = [
    ev(1, A, 'config', { model: { current: 'default', options: o('default', BIG, SMALL) }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'medium', options: o('low', 'medium', 'high') }] }),
    ev(2, A, 'user', { text: 'config' }),
    ev(3, A, 'config', { model: { current: BIG, options: o('default', BIG, SMALL) }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'high', options: o('low', 'medium', 'high') }] }),
    ev(4, A, 'mode', { mode: 'plan', name: 'Plan' }),
    chunk(5, A, `config:model=${BIG},effort=high`), ev(6, A, 'turn-end', { stopReason: 'end_turn' }),
    ev(7, A, 'resumed', { model: Big }),
    ev(8, A, 'config', { model: { current: BIG, options: o('default', BIG, SMALL) }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'high', options: o('low', 'medium', 'high') }] }),
    ev(9, A, 'mode', { mode: 'plan', name: 'Plan' }),
  ];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { version: '0.1.9', setSettings: async s => s, mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', short: 'Claude', first: 'Manual', modes: [{ name: 'Plan', tier: 0 }, { name: 'Manual', tier: 1 }, { name: 'Accept edits', tier: 2 }] }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 999 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 999 } };
        return new Promise(() => {});
      } };
    localStorage.setItem('p9-mode:claude', 'Manual'); // this computer's last mode, not the chat's own
  }, { LIST: LIST.filter(c => c.id === A), HISTORY: history });
  const pills = async () => {
    await page.getByText(`config:model=${BIG},effort=high`, { exact: true }).waitFor({ timeout: 15000 });
    const trigger = page.locator('[data-slot="model-menu-trigger"]');
    await page.waitForFunction((label) => (document.querySelector('[data-slot="model-menu-trigger"]')?.innerText ?? '').includes(label), `${Big} · High`, { timeout: 5000 })
      .catch(async () => assert.fail('model pill: ' + await trigger.innerText()));
    await trigger.click();
    const perm = page.locator('[data-slot="permissions-trigger"]');
    await perm.waitFor();
    assert.equal((await perm.innerText()).trim(), 'Plan', 'the mode is the chat\'s own');
    await page.keyboard.press('Escape');
    await page.locator('[data-slot="model-menu-popover"]').waitFor({ state: 'detached' });
  };
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await pills();
  await page.reload(); // the app restarted
  await pills();
  assert.deepEqual(errors, []);
});
