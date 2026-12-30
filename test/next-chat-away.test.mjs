// The open chat's machine goes away while you type: the page stays on that chat, the sentence stays whole, and nothing is
// sent to another machine, nor by itself once it is back. Time is the test's own clock.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { A, B, C, LIST, T0, bridge, chunk, ev, openDist, waitFor } from './next-live-shared.mjs';
import { createLiveStore } from '../apps/web/src/next/live-store.mjs';
import { createFakeStore } from '../apps/web/src/next/fake-store.mjs';
import { createMultiStore } from '../apps/web/src/next/multi-store.mjs';

const NAME = { [A]: 'HERE', [B]: 'FAR' };
async function desk(t, { more = [], asks = [], open = 'FAR', moved = false } = {}) {
  const { server, browser } = await openDist(t), sent = [], w = { down: false, links: 'https://rig.example.test', calls: [], prompt: null };
  const make = (id) => {
    const title = NAME[id], row = (id, title, used) => ({ id, provider: 'claude', title, folder: '/w', project: null, created: T0, used, state: 'idle' });
    const list = [row(id, title, T0 + 1), ...(id === A ? [row(C, 'OTHER', T0)] : []), ...(id === A && moved ? [{ ...row(B, 'FAR', T0), state: 'moved', movedTo: 'Rig' }] : [])];
    const b = bridge({ list, projects: [],
      history: [ev(1, id, 'user', { text: 'Read the log of ' + title }), chunk(2, id, 'It ran on ' + title + '.'), ev(3, id, 'turn-end', { stopReason: 'end_turn' }), ...(id === B ? more : [])],
      act: (action, body) => {
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
        if (action === 'deleteChat') return { status: 200, body: {} };
        if (action === 'asks') return { status: 200, body: { asks: id === B ? asks : [] } };
        if (action === 'prompt') { sent.push([title, NAME[body.id] ?? body.id, body.text]); return { status: 202, body: {} }; }
        return null;
      } });
    t.after(() => b.push());
    if (id === A) { w.own = b; w.list = list; }
    return b.bridge;
  };
  const own = make(A), far = make(B), ids = { own: randomUUID(), far: randomUUID() }, no = { status: 503, body: { error: 'daemon-unavailable' } };
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.clock.install();
  await page.exposeFunction('ownReply', async (action, body) => action === 'machine' ? { status: 200, body: { id: ids.own, name: 'Desk', protocol: 1 } }
    : action === 'machineLink' ? { status: 200, body: { links: w.links ? [{ machineId: ids.far, name: 'Rig', origin: w.links }] : [], requests: [], outbound: [] } } : own(action, body));
  await page.exposeFunction('peerReply', async (address, action, body) => {
    w.calls.push([address, action, body]);
    if (action === 'prompt' && w.prompt) return w.prompt(body);
    if (w.down) return no;
    if (action === 'machine') return { status: 200, body: { id: ids.far, name: 'Rig', protocol: 1 } };
    const idle = action === 'events' && !body.only ? new Promise((done) => setTimeout(() => done({ status: 200, body: { events: [], cursor: body.after } }), 200)) : new Promise(() => {});
    const r = await Promise.race([far(action, body), idle]);
    return w.down ? no : r;
  });
  await page.addInitScript(() => {
    window.p9 = { version: '0.2.0', chat: window.ownReply, machineChat: window.peerReply, server: async () => null, setSettings: async (s) => s, remotes: async () => ({ remotes: [], names: {} }), mission: async () => ({ status: 200, body: { queue: [] } }),
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }) };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const go = async (seconds) => { for (let i = 0; i < seconds; i++) { await page.clock.runFor(1000); await page.waitForTimeout(40); } };
  const box = page.getByRole('textbox', { name: 'Message composer' }), row = page.locator('[data-slot="sidebar-thread"]', { hasText: 'FAR' }).first();
  for (let i = 0; i < 20 && !await row.count(); i++) await go(1);
  await (open === 'FAR' ? row : page.locator('[data-slot="sidebar-thread"]', { hasText: open }).first()).click(); await go(3);
  // The links are read again as Settings opens on them, which is also where a person unlinks.
  const relink = async (to) => {
    w.links = to;
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click(); await page.getByRole('button', { name: 'Remote Connect' }).click(); await go(3);
    await page.keyboard.press('Escape'); await go(2);
  };
  const shows = async () => await page.getByText('It ran on FAR.').count() ? 'FAR' : await page.getByText('It ran on HERE.').count() ? 'HERE' : 'neither';
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  assert.equal(await shows(), open, 'the far chat did not open ' + errors.join('\n'));
  return { page, box, row, go, sent, w, relink, shows, shot, errors };
}

const LOST = "Not sent. Rig can't be reached. Your message stays here.", UNLINKED = 'Not sent. The machine this chat is on is no longer linked. Your message stays here.';
for (const how of ['silent', 'unlinked']) test(`/next: the open chat's machine is ${how} in the middle of a sentence: the page stays on the chat, the sentence stays whole and goes nowhere`, { timeout: 120000 }, async (t) => {
  const { page, box, go, sent, w, relink, shows, shot, errors } = await desk(t);
  await box.click(); await page.keyboard.type('Delete the old ');
  if (how === 'silent') w.down = true; else await relink(null);
  for (let i = 0; i < 9; i++) { await go(5); assert.equal(await shows(), 'FAR', `the page left the open chat within ${(i + 1) * 5} s`); }
  if (how === 'silent') assert.equal(await box.evaluate((e) => e === document.activeElement), true, 'the box lost the cursor');
  else await box.press('End');
  await page.keyboard.type('builds on that machine');
  assert.equal(await box.inputValue(), 'Delete the old builds on that machine');
  await page.keyboard.press('Enter'); await go(3);
  assert.deepEqual(sent, [], 'a message meant for the far chat was sent');
  assert.equal(await box.inputValue(), 'Delete the old builds on that machine', 'the refused words left the box');
  await page.getByText(how === 'silent' ? LOST : UNLINKED, { exact: true }).waitFor();
  await shot(`chat-away-${how}`);
  if (how === 'silent') { await page.setViewportSize({ width: 390, height: 844 }); await go(1); await shot('chat-away-phone'); await page.setViewportSize({ width: 1440, height: 900 }); await go(1); }
  const from = w.calls.length;
  if (how === 'silent') { w.down = false; await go(35); } else { await go(30); assert.deepEqual(w.calls.slice(from), [], 'an unlinked machine was asked something'); await relink('https://rig-two.example.test'); await go(10); }
  assert.equal(await shows(), 'FAR', 'the page left the chat when its machine came back');
  assert.equal(await box.inputValue(), 'Delete the old builds on that machine');
  assert.deepEqual(sent, [], 'it was sent by itself once the machine was back');
  if (how === 'unlinked') assert.deepEqual([...new Set(w.calls.slice(from).map(([address]) => address))], ['https://rig-two.example.test'], 'the old link was used again');
  await box.press('Enter'); await go(2);
  assert.deepEqual(sent, [['FAR', 'FAR', 'Delete the old builds on that machine']]);
  assert.deepEqual(errors, []);
});

test('/next: a silent machine whose chat is open is asked at a steady pace, and not at all once another chat is opened; opened again it is read anew', { timeout: 120000 }, async (t) => {
  const { page, row, go, w, shows, errors } = await desk(t), asked = async (seconds) => { const from = w.calls.length; await go(seconds); return w.calls.slice(from).filter(([, action]) => action !== 'machine'); };
  w.down = true; await go(60);
  const one = (await asked(60)).length, two = (await asked(60)).length;
  assert.ok(two > 0 && two <= 65 && Math.abs(one - two) <= 5, `not a steady pace: ${one}, then ${two} in a minute`);
  await page.getByRole('button', { name: /HERE/ }).first().click(); await go(5);
  assert.equal(await shows(), 'HERE');
  assert.deepEqual(await asked(30), [], 'the machine of a chat no longer open is still asked');
  w.down = false; await go(35); const from = w.calls.length; await row.click(); await go(3);
  assert.equal(await shows(), 'FAR');
  assert.ok(w.calls.slice(from).some(([, action, body]) => action === 'events' && body.only?.includes(B)) || w.calls.filter(([, action]) => action === 'list').length > 1, 'the chat was not read anew');
  assert.deepEqual(errors, []);
});

for (const left of [true, false]) test(`/next: a message ${left ? 'that reached the machine just before it went silent is sent once and does not come back' : 'that never left comes back to the box and is not sent later'}`, { timeout: 120000 }, async (t) => {
  const { page, box, go, w, shows, errors } = await desk(t), took = new Set();
  // The first try is taken (or not) and its answer lost; the machine, once back, answers a try it knows as it did.
  w.prompt = (body) => { if (left || !w.down) took.add(body.op); return w.down ? { status: 503, body: { error: 'daemon-unavailable', ...(left && { unsure: true }) } } : { status: 202, body: {} }; };
  await box.fill('Restart the build'); w.down = true; await box.press('Enter');
  await go(300);
  assert.equal(await shows(), 'FAR'); assert.equal(await box.inputValue(), left ? '' : 'Restart the build');
  w.down = false; await go(40);
  assert.equal(took.size, left ? 1 : 0, 'sent twice, or by itself'); assert.equal(await box.inputValue(), left ? '' : 'Restart the build');
  assert.equal(await shows(), 'FAR'); assert.deepEqual(errors, []);
});

for (const then of ['the machine is unlinked', 'another chat is opened']) test(`/next: a message still on its way when ${then} comes back to its box, and the machine is asked no more`, { timeout: 120000 }, async (t) => {
  const { page, box, row, go, w, relink, errors } = await desk(t);
  w.prompt = () => new Promise(() => {}); // taken, never answered
  await box.fill('Restart the build'); await box.press('Enter'); await go(2); assert.equal(await box.inputValue(), '');
  if (then === 'the machine is unlinked') { await relink(null); await go(3); }
  else { w.down = true; await go(45); await page.getByRole('button', { name: /HERE/ }).first().click(); await go(4); assert.equal(await box.inputValue(), '', "it came back in another chat's box"); w.down = false; w.prompt = null; await go(35); await row.click(); await go(3); }
  assert.equal(await box.inputValue(), 'Restart the build');
  if (then === 'the machine is unlinked') await page.getByText('If this message had already left, it may have arrived. It is back in the box.', { exact: false }).first().waitFor();
  assert.equal(w.calls.filter(([, action]) => action === 'prompt').length, 1, 'it was tried again');
  assert.deepEqual(errors, []);
});

test("a message that waits on this phone for the open chat's machine comes back to the box when the machine is unlinked, once", async (t) => {
  const had = Object.getOwnPropertyDescriptor(globalThis, 'navigator'), kept = globalThis.localStorage, items = new Map();
  Object.defineProperty(globalThis, 'navigator', { configurable: true, value: { onLine: false } });
  globalThis.localStorage = { getItem: (k) => items.get(k) ?? null, setItem: (k, v) => items.set(k, String(v)), removeItem: (k) => items.delete(k), key: (i) => [...items.keys()][i] ?? null, get length() { return items.size; } };
  const own = bridge({ list: [LIST[0]] }), far = bridge({ list: [{ ...LIST[0], id: B, title: 'FAR' }], history: [ev(1, B, 'user', { text: 'Hello' })] });
  let machines = [{ id: 'desk', name: 'Desk', local: true, status: 'connected' }, { id: 'rig', name: 'Rig', local: false, status: 'connected' }];
  const heard = new Set(), get = (id) => machines.find((m) => m.id === id) ?? null, back = [];
  const multi = createMultiStore(createLiveStore(createFakeStore(), own.bridge, 5000).start(), { primary: () => machines[0], list: () => machines, get, connectable: () => machines, picked: () => null, stop() {}, transportOf: () => far.bridge, subscribe: (fn) => { heard.add(fn); return () => heard.delete(fn); } });
  t.after(() => { multi.stop(); own.push(); far.push(); had ? Object.defineProperty(globalThis, 'navigator', had) : delete globalThis.navigator; globalThis.localStorage = kept; });
  multi.onPutBack((id, text) => back.push([id, text])); multi.subscribe(() => {});
  await waitFor(() => multi.getState().chats.some((c) => c.id === B), 'the far chat in the list'); multi.selectChat(B);
  await waitFor(() => multi.getState().chats.find((c) => c.id === B)?.messages?.length, 'the far chat read');
  multi.sendMessage(B, 'Restart the build', 'user', { phone: true });
  assert.ok([...items.values()].some((v) => v.includes('Restart the build')), 'it does not wait on this phone'); assert.deepEqual(back, []);
  machines = machines.slice(0, 1); for (const fn of heard) fn(machines);
  for (const fn of heard) fn(machines);
  assert.equal(multi.getState().activeChatId, B); assert.deepEqual(back, [[B, 'Restart the build']]);
  assert.ok(![...items.values()].some((v) => v.includes('Restart the build')), 'it still waits on this phone');
  assert.deepEqual(far.calls.filter(([action]) => action === 'prompt'), []);
});

test('/next: an approval and an Ask open in the chat cannot be answered while its machine is lost, and can once it is back', { timeout: 120000 }, async (t) => {
  const ask = { id: 'ask-far', chat: B, question: 'Ship the far thing?', options: ['Ship it', 'Not yet'], state: 'open', folder: '/w', at: new Date(T0).toISOString() };
  const { page, go, w, shot, errors } = await desk(t, { asks: [ask], more: [ev(4, B, 'ask', ask), ev(5, B, 'approval', { request: 'r1', toolCall: { title: 'Edit a.ts' }, options: [{ optionId: 'y', name: 'Allow once', kind: 'allow_once' }] })] });
  const buttons = ['Ship it', 'Allow once'].map((name) => page.getByRole('button', { name, exact: true }).first());
  const off = async () => Promise.all(buttons.map(async (b) => !await b.isEnabled()));
  for (const b of buttons) await b.waitFor();
  assert.deepEqual(await off(), [false, false]);
  w.down = true; await go(45); await shot('chat-away-asks'); assert.deepEqual(await off(), [true, true]);
  w.down = false; await go(35); assert.deepEqual(await off(), [false, false]);
  assert.deepEqual(errors, []);
});

const DELETED = 'This chat was deleted.', STAYS = DELETED + ' Your message stays here until you open another chat.';
for (const by of ['its event', 'the list read again']) test(`/next: the open chat is deleted elsewhere (known from ${by}) with words in its box: it stays with them, sends nothing, and goes once another chat is opened`, { timeout: 120000 }, async (t) => {
  const { page, box, go, sent, w, shows, shot, errors } = await desk(t, { open: 'HERE' });
  await box.fill('Restart the ');
  if (by === 'its event') w.own.push(ev(20, A, 'deleted')); else { w.list.splice(0, 1); await page.getByRole('button', { name: 'Reload chats' }).click(); await box.focus(); }
  await go(4); assert.equal(await shows(), 'HERE'); await page.getByText(STAYS, { exact: true }).waitFor();
  assert.equal(await box.evaluate((e) => e === document.activeElement), true, 'the box lost the cursor');
  await box.press('End'); await page.keyboard.type('build'); await box.press('Enter'); await go(2);
  assert.equal(await box.inputValue(), 'Restart the build'); assert.deepEqual(sent, []);
  await page.getByText('Not sent. ' + DELETED + ' Your message stays here.', { exact: true }).waitFor();
  if (by === 'its event') await shot('chat-deleted');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'OTHER' }).first().click(); await go(2);
  assert.equal(await page.locator('[data-slot="sidebar-thread"]', { hasText: 'HERE' }).count(), 0, 'the deleted chat is still listed');
  assert.equal(await box.inputValue(), ''); assert.deepEqual(errors, []);
});

test('/next: the open chat is deleted elsewhere with an empty box: no other chat opens by itself, one line says it, and typing goes nowhere', { timeout: 120000 }, async (t) => {
  const { page, box, go, sent, w, shows, shot, errors } = await desk(t, { open: 'HERE' }), said = page.locator('[data-slot="live-status"]').getByText('The chat you had open was deleted.', { exact: true });
  await box.focus(); w.own.push(ev(20, A, 'deleted')); await go(4);
  assert.equal(await shows(), 'neither', 'another chat opened by itself'); assert.equal(await said.count(), 1);
  await page.keyboard.type('Restart'); assert.equal(await box.inputValue(), '', 'typing went on in the box of no chat');
  await shot('chat-deleted-empty'); await go(20);
  assert.equal(await shows(), 'neither');
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'OTHER' }).first().click(); await go(2);
  assert.equal(await said.count(), 0); assert.deepEqual(sent, []); assert.deepEqual(errors, []);
});

test("/next: a deleted chat kept for its words goes from the list when a chat of another machine is opened", { timeout: 120000 }, async (t) => {
  const { page, box, row, go, w, shows, errors } = await desk(t, { open: 'HERE' });
  await box.fill('Restart the '); w.own.push(ev(20, A, 'deleted')); await go(4); await page.getByText(STAYS, { exact: true }).waitFor();
  await row.click(); await go(3); assert.equal(await shows(), 'FAR');
  assert.equal(await page.locator('[data-slot="sidebar-thread"]', { hasText: 'HERE' }).count(), 0, 'the deleted chat is still listed'); assert.deepEqual(errors, []);
});

test("/next: the chat in split view's right pane, once its machine was away and is back: a message, a Stop and an approval there reach it", { timeout: 120000 }, async (t) => {
  const { page, row, go, sent, w, errors } = await desk(t, { open: 'HERE', more: [ev(5, B, 'approval', { request: 'r1', toolCall: { title: 'Edit a.ts' }, options: [{ optionId: 'y', name: 'Allow once', kind: 'allow_once' }] })] });
  page.setDefaultTimeout(5000);
  const pane = page.locator('[data-slot="split-pane"]'), box = pane.getByRole('textbox', { name: 'Message composer' }), did = (from) => w.calls.slice(from).map(([, action]) => action).filter((a) => !['events', 'machine', 'list'].includes(a));
  await row.click({ button: 'right' }); await page.locator('[data-slot="chat-split"]').click(); await go(4); await pane.getByText('It ran on FAR.').waitFor();
  w.down = true; await go(50); assert.equal(await pane.count(), 0, 'the pane stayed with no machine behind it');
  w.down = false; await go(45); await pane.getByText('It ran on FAR.').waitFor();
  const from = w.calls.length;
  await pane.getByRole('button', { name: 'Allow once', exact: true }).first().click(); await go(2);
  assert.ok(w.calls.slice(from).some(([, , body]) => body?.request === 'r1'), 'the approval did not reach it: ' + did(from));
  await box.fill('Go on there'); await box.press('Enter'); await go(3);
  assert.deepEqual(sent, [['FAR', 'FAR', 'Go on there']]); assert.equal(await box.inputValue(), '');
  await pane.getByRole('button', { name: /^Stop/ }).first().click(); await go(2);
  assert.ok(did(from).includes('cancel'), 'the Stop did not reach it: ' + did(from)); assert.deepEqual(errors, []);
});

test("/next: a chat that was moved to the machine that goes silent stays open as last read, not as the old copy here, and takes the rest of the sentence", { timeout: 120000 }, async (t) => {
  const { page, box, go, sent, w, shows, shot, errors } = await desk(t, { moved: true });
  await box.click(); await page.keyboard.type('Delete the old '); w.down = true;
  for (let i = 0; i < 9; i++) { await go(5); assert.equal(await shows(), 'FAR', `the old copy was shown within ${(i + 1) * 5} s`); }
  await page.keyboard.type('builds on that machine'); assert.equal(await box.inputValue(), 'Delete the old builds on that machine');
  await box.press('Enter'); await go(3); assert.deepEqual(sent, []); await page.getByText(LOST, { exact: true }).waitFor(); await shot('chat-away-moved');
  assert.equal(await page.locator('[data-slot="sidebar-thread"]', { hasText: 'FAR' }).count(), 1);
  w.down = false; await go(40); assert.equal(await shows(), 'FAR'); await box.press('Enter'); await go(2);
  assert.deepEqual(sent, [['FAR', 'FAR', 'Delete the old builds on that machine']]); assert.deepEqual(errors, []);
});

test('/next: the open chat moves to another machine while its own is away: the words in its box stay, and go where the chat is now', { timeout: 120000 }, async (t) => {
  const { page, box, go, sent, w, errors } = await desk(t);
  await box.click(); await page.keyboard.type('Delete the old '); w.down = true; await go(45);
  w.list.push({ id: B, provider: 'claude', title: 'FAR', folder: '/w', project: null, created: T0, used: T0, state: 'idle' });
  await page.getByRole('button', { name: 'Reload chats' }).click(); await go(4);
  assert.equal(await box.inputValue(), 'Delete the old '); await box.press('End'); await page.keyboard.type('builds'); await box.press('Enter'); await go(3);
  assert.deepEqual(sent, [['HERE', 'FAR', 'Delete the old builds']]); assert.deepEqual(errors, []);
});

test('live store: a chat made while the list is read again stays open, and nothing says it was deleted', { timeout: 20000 }, async (t) => {
  let hold = null; const NEW = '99999999-9999-4999-8999-999999999999';
  const own = bridge({ act: (action) => {
    if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude' }] } };
    if (action !== 'create') return null;
    own.push(ev(20, NEW, 'created', { provider: 'claude', folder: '/w' })); return { status: 201, body: { conversation: NEW } };
  } }), ask = async (action, body) => { const r = await own.bridge(action, body); if (action === 'list') await hold; return r; };
  const store = createLiveStore(createFakeStore(), ask, 5000).start(); t.after(() => { store.stop(); own.push(); });
  await waitFor(() => store.getState().chats.find((c) => c.id === A)?.messages.length, 'the chat read');
  const gate = Promise.withResolvers(); hold = gate.promise; const read = store.reload();
  const made = await store.addChat({}); assert.ok(made, 'no chat was made: ' + own.calls.map(([a]) => a)); assert.equal(store.getState().activeChatId, made);
  gate.resolve(); await read; await new Promise((r) => setTimeout(r, 50));
  assert.equal(store.getState().activeChatId, made); assert.ok(!store.getState().closed); assert.ok(store.getState().chats.some((c) => c.id === made));
});

test('live store: the open chat deleted here opens the next one, as before', async (t) => {
  const own = bridge({ act: (action) => action === 'deleteChat' ? { status: 200, body: {} } : null }), store = createLiveStore(createFakeStore(), own.bridge, 5000).start();
  t.after(() => { store.stop(); own.push(); });
  await waitFor(() => store.getState().chats.find((c) => c.id === A)?.messages.length, 'the chat read');
  assert.equal(await store.chatAction(A, 'delete'), null); await waitFor(() => store.getState().activeChatId === B, 'the next chat');
  assert.ok(!store.getState().closed);
});
