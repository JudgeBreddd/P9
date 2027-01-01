// The phone's /next and the words it keeps unsent: through a slow start, a reload, a kill and another window.
// The rest of the phone's screen is in next-phone-2.test.mjs.

import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { remoteDaemon } from './helpers.mjs';
import { setup, phonePage, phoneWithChat } from './next-phone-shared.mjs';

// What this browser keeps of the unsent boxes: the words and the file names by chat, and the marks of boxes just sent. A
// chat with a + is what was typed there and is not joined to its older words yet.
const storedBoxes = (page) => page.evaluate(() => new Promise((resolve, reject) => {
  const open = indexedDB.open('p9-next-drafts', 2); open.onerror = () => reject(open.error);
  open.onsuccess = () => {
    const db = open.result, tx = db.transaction(['chats', 'files']), words = {}, files = {};
    const each = (name, put) => { const req = tx.objectStore(name).openCursor(); req.onsuccess = () => { const c = req.result; if (c) { put(c.key, c.value); c.continue(); } }; };
    const name = (k) => k.replace(/\n.*/s, '+');
    each('chats', (id, v) => { words[name(id)] = v.text; }); each('files', (id, v) => { files[name(id)] = v.map((x) => x.name); });
    tx.oncomplete = () => { db.close(); resolve({ words, files, sent: JSON.parse(localStorage.getItem('p9-next-drafts-cleared') || '{}') }); };
  };
}));
const storedUntil = async (page, want, what) => {
  let got; for (const end = Date.now() + 10000; Date.now() < end; await page.waitForTimeout(100)) { got = await storedBoxes(page); try { assert.deepEqual(got, want); return; } catch { /* not yet */ } }
  assert.deepEqual(got, want, what);
};

// Loads the page with 0.1.8's unsent words for a chat, and holds the code that reads them (old-phone, which the read of the
// kept boxes loads last) until the test calls what this answers. The page needs serviceWorkers: 'block'.
const holdOldPhone = async (page) => {
  let asked, open;
  await page.route(/\/old-phone[-.][^/]*\.js(\?.*)?$/, async (route) => { const gate = open.promise; asked.resolve(true); await gate; await route.continue().catch(() => {}); });
  return async (chat) => {
    asked = Promise.withResolvers(); open = Promise.withResolvers();
    await page.evaluate((id) => localStorage.setItem('p9-draft', JSON.stringify({ id, text: 'typed in 0.1.8' })), chat);
    await page.reload({ waitUntil: 'commit' });
    assert.ok(await Promise.race([asked.promise, new Promise((r) => { setTimeout(r, 30000, false).unref(); })]), 'the old-phone file was never asked for');
    return open.resolve;
  };
};
// Loads the page; with hold, the storage's answer to its read of the kept boxes waits for window.answer().
const HOLD = () => {
  if (!localStorage.getItem('t-hold')) return;
  const real = IDBDatabase.prototype.transaction, gate = new Promise((r) => { window.answer = r; });
  IDBDatabase.prototype.transaction = function (...a) {
    const tx = real.apply(this, a);
    if (this.name !== 'p9-next-drafts' || a[1] !== 'readonly') return tx;
    IDBDatabase.prototype.transaction = real; // the page's one read; the test's own come after it
    const done = new Promise((r) => tx.addEventListener('complete', r));
    Object.defineProperty(tx, 'oncomplete', { set: (f) => { window.reading = true; void Promise.all([done, gate]).then(() => f.call(tx)); } });
    return tx;
  };
};
const loadHeld = async (page, hold) => {
  await page.evaluate((on) => (on ? localStorage.setItem('t-hold', '1') : localStorage.removeItem('t-hold')), hold);
  await page.reload();
  await page.getByText('echo:hello from the desk', { exact: true }).waitFor({ timeout: 30000 });
  if (hold) await page.waitForFunction(() => window.reading);
};

// Side by side: each test has its own daemon and browser, and what a phone keeps is in that browser.
describe('words a phone keeps unsent', { concurrency: 2 }, () => {
// A slow phone: the kept boxes are read, but not on screen yet. The test holds that gap open with the code for 0.1.8's
// unsent words, which the read loads last. No write in it may take the empty box on screen for one just emptied.
test('a phone\'s /next keeps an unsent box through every write that comes before the box is on screen', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-slow', { serviceWorkers: 'block' });
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  const kept = { words: { [chat]: 'half a thought' }, files: {}, sent: {} };
  const hold = await holdOldPhone(page);
  const writes = {
    'the write planned at the first draw': () => page.waitForTimeout(800), // it runs 400 ms after the draw
    'the page hidden': () => page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { get: () => 'hidden', configurable: true }); document.dispatchEvent(new Event('visibilitychange')); delete document.visibilityState; }),
    'the page left': () => page.evaluate(() => window.dispatchEvent(new Event('pagehide'))),
    'the sign-in ended': async () => {
      await page.route((u) => /^\/chat(\/|$)/.test(u.pathname), (r) => r.fulfill({ status: 401, json: { error: 'login-required' } }), { times: 1 });
      await page.waitForURL(/\/login(#chat=[0-9a-f-]{36})?$/);
    },
  };
  const lost = [];
  for (const [name, write] of Object.entries(writes)) {
    await box.fill('half a thought');
    await storedUntil(page, kept, 'the box is kept');
    const open = await hold(chat);
    await box.waitFor();
    assert.equal(await box.inputValue(), '', 'the kept box is not on screen yet');
    await write();
    try { assert.deepEqual(await storedBoxes(page), kept); } catch { lost.push(name); }
    open();
    if (name === 'the sign-in ended') break;
    await page.waitForFunction((el) => el.value === 'half a thought', await box.elementHandle(), { timeout: 10000 });
  }
  assert.deepEqual(lost, [], 'writes that deleted the kept box');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next keeps words typed right before its session ends, when several requests are refused at once', { timeout: 120000 }, async (t) => {
  const { page, errors, chat, server } = await phoneWithChat(t, 'next-kept-last-words');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('half a');
  await storedUntil(page, { words: { [chat]: 'half a' }, files: {}, sent: {} }, 'the box is kept');
  // The browser's storage is busy for a second, as on a slow phone: a write waits its turn, and is lost if the page goes first.
  const other = await page.context().newPage(); await other.goto(server.origin + '/login');
  await page.context().clearCookies();
  await other.evaluate(() => new Promise((resolve, reject) => {
    const open = indexedDB.open('p9-next-drafts', 2); open.onerror = () => reject(open.error);
    open.onsuccess = () => {
      const store = open.result.transaction('chats', 'readwrite').objectStore('chats'), end = Date.now() + 1000;
      const again = () => { resolve(); if (Date.now() < end) store.get('none').onsuccess = again; else open.result.close(); };
      store.get('none').onsuccess = again;
    };
  }));
  await box.pressSequentially(' thought');
  await page.evaluate(() => window.dispatchEvent(new Event('online'))); // the page asks for several things at once
  await page.waitForURL(/\/login(#chat=[0-9a-f-]{36})?$/, { timeout: 15000 });
  assert.deepEqual(await storedBoxes(page), { words: { [chat]: 'half a thought' }, files: {}, sent: {} });
  assert.deepEqual(errors, []);
});

// The read itself is held: the browser's storage answers only when the test lets it, or never.
test('a phone\'s /next saves what is typed while the kept boxes are still being read, and a send then stays sent', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-reading');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await page.addInitScript(HOLD);
  const load = (hold) => loadHeld(page, hold);
  const value = async (text, what) => { for (const end = Date.now() + 10000; await box.inputValue() !== text;) { assert.ok(Date.now() < end, what + ': ' + await box.inputValue()); await page.waitForTimeout(100); } };
  // A box with words and a file is kept. Words typed before the read ends are written at once: a page left before the read
  // ends still has them.
  await box.fill('older words');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('notes') });
  await storedUntil(page, { words: { [chat]: 'older words' }, files: { [chat]: ['notes.txt'] }, sent: {} }, 'the box is kept');
  await load(true);
  await box.fill('typed while it reads');
  await page.evaluate(() => window.dispatchEvent(new Event('pagehide')));
  assert.deepEqual((await storedBoxes(page)).words, { [chat]: 'older words', [chat + '+']: 'typed while it reads' }, 'written before the read ended, beside the older words');
  // The read ends: the older words come before the ones on screen, with their file, and the cursor stays in its word.
  const both = 'older words\ntyped while it reads', kept = { words: { [chat]: both }, files: { [chat]: ['notes.txt'] }, sent: {} };
  await box.evaluate((el) => el.setSelectionRange(5, 5));
  await page.evaluate(() => window.answer());
  await value(both, 'the older words and the typed ones');
  assert.equal(await box.evaluate((el) => el.value.slice(0, el.selectionStart)), 'older words\ntyped', 'the cursor moved');
  await storedUntil(page, kept, 'both are kept');
  // Typed and sent before the read ends: the send stays sent, and the box kept from before comes back and is kept again.
  await load(true);
  await box.fill('sent while it reads');
  await storedUntil(page, { ...kept, words: { [chat]: both, [chat + '+']: 'sent while it reads' } }, 'written while the read runs');
  await box.press('Enter');
  await page.getByText(/^echo:sent while it reads/).first().waitFor({ timeout: 30000 });
  await page.evaluate(() => window.answer());
  await value(both, 'the kept box comes back');
  await storedUntil(page, kept, 'and is kept again');
  // A read that never answers stops no save, for as long as the page is open: typed is kept, sent is gone.
  await load(true);
  await box.fill('sent without an answer');
  await storedUntil(page, { ...kept, words: { [chat]: both, [chat + '+']: 'sent without an answer' } }, 'saved with no answer to the read');
  await box.press('Enter');
  await page.getByText(/^echo:sent without an answer/).first().waitFor({ timeout: 30000 });
  await storedUntil(page, kept, 'the sent box is gone from storage');
  await box.fill('the last words');
  await storedUntil(page, { ...kept, words: { [chat]: both, [chat + '+']: 'the last words' } }, 'and the next words are saved');
  await load(false);
  await value(both + '\nthe last words', 'a reload has the older and the last words, not a sent box');
  assert.deepEqual(errors, []);
});

// The read still finds a box sent while it runs: the mark of the send, made after the read began, says so.
test('a phone\'s /next does not offer a box again that was sent while the kept boxes were being read', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-sent-reading');
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await page.addInitScript(HOLD);
  const kept = { words: { [chat]: 'yes, go on' }, files: {}, sent: {} };
  const sends = {
    // The same words typed again and sent here, and the page dies before the delete of what was typed.
    'this page': async () => {
      await box.fill('yes, go on');
      await page.waitForTimeout(800); // written (400 ms after the last change)
      await page.evaluate(() => { indexedDB.open = () => ({}); });
      await box.press('Enter');
      await page.getByText(/^echo:yes, go on/).first().waitFor({ timeout: 30000 });
      await page.evaluate(() => { delete indexedDB.open; });
    },
    'another tab': () => page.evaluate((id) => localStorage.setItem('p9-next-drafts-cleared', JSON.stringify({ [id]: JSON.stringify(['yes, go on', []]) + '[]' })), chat),
  };
  const again = [];
  for (const [name, send] of Object.entries(sends)) {
    await page.evaluate(() => localStorage.removeItem('p9-next-drafts-cleared'));
    await box.fill('yes, go on');
    await storedUntil(page, kept, 'the box is kept');
    await loadHeld(page, true);
    await send();
    await page.evaluate(() => window.answer());
    await page.waitForTimeout(800);
    if (await box.inputValue()) again.push(name);
    await loadHeld(page, false); await page.waitForTimeout(800);
    if (await box.inputValue()) again.push(name + ', after a reload'); else await storedUntil(page, { words: {}, files: {}, sent: {} }, name + ': the sent box is gone from storage');
  }
  assert.deepEqual(again, [], 'sent words offered again');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next does not bring 0.1.8\'s words back once they are sent, after another send while they were being read', { timeout: 120000 }, async (t) => {
  const { page, errors, chat } = await phoneWithChat(t, 'next-kept-old-sent', { serviceWorkers: 'block' });
  const box = page.locator('[data-slot="chat-dock"] textarea').first(), none = { words: {}, files: {}, sent: {} };
  const open = await (await holdOldPhone(page))(chat);
  await box.fill('first');
  await storedUntil(page, { ...none, words: { [chat + '+']: 'first' } }, 'kept while the read runs');
  await box.press('Enter');
  await page.getByText(/^echo:first/).first().waitFor({ timeout: 30000 });
  await storedUntil(page, none, 'the sent box is gone from storage');
  // Sent the moment they show, before the write that follows a change.
  await page.evaluate(() => { const at = setInterval(() => { const el = document.querySelector('[data-slot="chat-dock"] textarea'); if (el?.value !== 'typed in 0.1.8') return; clearInterval(at); el.focus(); el.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', code: 'Enter', bubbles: true, cancelable: true })); }, 10); });
  open();
  await page.getByText(/^echo:typed in 0\.1\.8/).first().waitFor({ timeout: 30000 });
  await storedUntil(page, none, 'the sent words are gone from storage');
  await page.reload();
  await page.getByText(/^echo:typed in 0\.1\.8/).first().waitFor({ timeout: 30000 });
  await page.waitForTimeout(800);
  assert.equal(await box.inputValue(), '', 'the sent words are offered again');
  assert.deepEqual(errors, []);
});

// A phone with no saved chat list, loaded with the chat list held (list) and the read of the kept boxes held (window.answer).
// LAST is the chat the list opens, OTHER another. keep: what storage holds from before, by chat ('': the box of no chat).
// none: this P9 has no chats yet.
const beforeTheList = async (t, name, none) => {
  const bare = none && await remoteDaemon(t, { setup });
  const { page, server = bare, errors, chat: OTHER } = none ? await phonePage(t, bare, name, { serviceWorkers: 'block' }) : await phoneWithChat(t, name, { serviceWorkers: 'block' });
  const LAST = none ? null : (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  if (LAST) assert.equal((await server.desk('/chat/' + LAST + '/prompt', 'POST', { text: 'hello from the last chat' })).status, 202);
  await page.addInitScript(HOLD); await page.addInitScript(() => localStorage.removeItem('p9-phone-cache-v1'));
  const box = page.locator('[data-slot="chat-dock"] textarea').first(); let gate = Promise.withResolvers();
  await page.route((u) => u.pathname === '/chat', async (r) => { if (r.request().method() === 'GET') await gate.promise; await r.continue().catch(() => {}); });
  const value = async (text, what) => { for (const end = Date.now() + 10000; await box.inputValue() !== text;) { assert.ok(Date.now() < end, `${what}: ${JSON.stringify(await box.inputValue())}`); await page.waitForTimeout(100); } };
  let cdp;
  const go = async (id) => { await page.evaluate((x) => { location.hash = 'chat=' + x; }, id); await page.waitForTimeout(700); };
  return { page, server, errors, box, value, go, LAST, OTHER, said: async () => (await server.desk('/chat/events?after=0')).body.events.filter((e) => e.type === 'user').map((e) => e.data?.text),
    load: async (keep) => {
      gate = Promise.withResolvers();
      await page.goto(new URL('/next/icon.svg', server.origin).href); // no page of P9 is open to write its own boxes
      await page.evaluate((all) => new Promise((resolve, reject) => {
        localStorage.setItem('t-hold', '1'); localStorage.removeItem('p9-next-drafts-cleared');
        const open = indexedDB.open('p9-next-drafts', 2); open.onerror = () => reject(open.error);
        open.onupgradeneeded = () => { for (const n of ['chats', 'files']) if (!open.result.objectStoreNames.contains(n)) open.result.createObjectStore(n); };
        open.onsuccess = () => { const db = open.result, tx = db.transaction(['chats', 'files'], 'readwrite'); tx.objectStore('chats').clear(); tx.objectStore('files').clear();
          for (const [id, text] of Object.entries(all)) tx.objectStore('chats').put({ text, chips: [] }, id);
          tx.oncomplete = () => { db.close(); resolve(); }; };
      }), keep);
      await page.goto(server.origin + '/next/'); await box.waitFor(); await page.waitForFunction(() => window.reading);
    },
    open: () => gate.resolve(),
    fresh: async () => { await page.getByRole('button', { name: 'Open threads sidebar' }).click(); await page.getByRole('dialog', { name: 'Chats' }).getByRole('button', { name: /^New chat/ }).click(); },
    list: async () => { gate.resolve(); await page.getByText('echo:hello from the last chat', { exact: true }).waitFor({ timeout: 30000 }); },
    read: () => page.evaluate(() => window.answer()),
    // A word being put together by the keyboard, not in the box for good yet.
    ime: async (text) => { cdp ??= await page.context().newCDPSession(page); await box.click(); await cdp.send('Input.imeSetComposition', { text, selectionStart: text.length, selectionEnd: text.length }); },
    whole: (text) => cdp.send('Input.insertText', { text }),
    send: page.locator('[data-slot="chat-dock"]').getByRole('button', { name: 'Send', exact: true }), says: page.locator('[data-slot="live-status"]'),
    again: async () => { await page.evaluate(() => localStorage.removeItem('t-hold')); await page.reload(); await page.getByText('echo:hello from the last chat', { exact: true }).waitFor({ timeout: 30000 }); await page.waitForTimeout(800); } };
};

test('a phone\'s /next puts words typed before the chat list in the chat it opens at once, not when the kept boxes are read, and never in another chat', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, go, load, list, read, said, again, LAST, OTHER } = await beforeTheList(t, 'next-typed-early');
  await load({ [LAST]: 'its own draft', '': 'kept of no chat', [OTHER]: 'the other\'s draft' });
  await box.fill('typed early'); await box.evaluate((el) => el.setSelectionRange(5, 5));
  await list(); await value('typed early', 'the words are in the chat that opened');
  assert.equal(await box.evaluate((el) => el.selectionStart), 5, 'the cursor moved');
  await storedUntil(page, { words: { [LAST]: 'its own draft', [LAST + '+']: 'typed early', '': 'kept of no chat', [OTHER]: 'the other\'s draft' }, files: {}, sent: {} }, 'they are kept as that chat\'s');
  await go(OTHER); assert.equal(await box.inputValue(), '', 'they went along to another chat');
  await read(); await value('the other\'s draft', 'the other chat has its own draft only');
  await go(LAST); await value('its own draft\nkept of no chat\ntyped early', 'every box is there, the oldest first');
  await storedUntil(page, { words: { [LAST]: 'its own draft\nkept of no chat\ntyped early', [OTHER]: 'the other\'s draft' }, files: {}, sent: {} }, 'and kept so');
  // The usual order, the read first: the same boxes, the cursor still in its word.
  await load({ [LAST]: 'its own draft' });
  await read(); await page.waitForTimeout(500); await box.fill('typed early'); await box.evaluate((el) => el.setSelectionRange(5, 5));
  await list(); await value('its own draft\ntyped early', 'both, with the read first');
  assert.equal(await box.evaluate((el) => el.value.slice(0, el.selectionStart)), 'its own draft\ntyped', 'the cursor moved, with the read first');
  // The same words kept from before come once.
  await load({ [LAST]: 'the same words', '': 'the same words' });
  await box.fill('the same words'); await list(); await read(); await page.waitForTimeout(800);
  await value('the same words', 'one copy');
  // A read that never ends leaves them where they are.
  await load({ [LAST]: 'never read' });
  await box.fill('typed early'); await list(); await page.waitForTimeout(1500); await value('typed early', 'with no answer to the read');
  await again(); await value('never read\ntyped early', 'the page killed before the read ended keeps both'); await again(); await value('never read\ntyped early', 'once');
  assert.deepEqual((await said()).filter((x) => !x.startsWith('hello')), [], 'something was sent');
  assert.deepEqual(errors, []);
});

// box: what storage holds from before, and whose; wait: how long the words stand before the send (written after 400 ms).
for (const [name, whose, kept, wait] of [['the same words kept under no chat', '', 'yes, go on', 0], ['the same, once written', '', 'yes, go on', 800], ['the same words kept as that chat\'s', 'LAST', 'yes, go on', 0], ['an older draft', 'LAST', 'an older draft', 0]])
  test('a phone\'s /next: words typed before the chat list and sent before the kept boxes are read do not come back, there or in New chat; an older draft does: ' + name, { timeout: 120000 }, async (t) => {
    const { page, errors, box, value, load, list, read, said, fresh, LAST } = await beforeTheList(t, 'next-sent-early');
    await load({ [whose && LAST]: kept }); await box.fill('yes, go on'); await list(); await value('yes, go on', 'in the chat that opened'); await page.waitForTimeout(wait);
    await box.press('Enter'); await page.getByText(/^echo:yes, go on/).first().waitFor({ timeout: 30000 });
    await read(); await page.waitForTimeout(800); assert.equal(await box.inputValue(), kept === 'an older draft' ? kept : '');
    await fresh(); await page.waitForTimeout(1500); assert.equal(await box.inputValue(), '', 'offered again in New chat');
    assert.equal((await said()).filter((x) => x === 'yes, go on').length, 1, 'sent once');
    assert.deepEqual(errors, []);
  });

test('a phone\'s /next: New chat pressed before the chat list takes the words typed, and the kept boxes stay with their chats', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, go, load, open, read, said, fresh, LAST } = await beforeTheList(t, 'next-new-early');
  await load({ [LAST]: 'its own draft' });
  await box.fill('for a new one'); await fresh();
  open(); await page.waitForTimeout(2500); await value('for a new one', 'the new chat has them');
  await read(); await page.waitForTimeout(800); await value('for a new one', 'and nothing of another chat');
  await go(LAST); await value('its own draft', 'the last chat has its own draft only');
  assert.deepEqual((await said()).filter((x) => !x.startsWith('hello')), [], 'something was sent');
  assert.deepEqual(errors, []);
});

const PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
for (const [what, ext, mimeType, bytes] of [['files', 'txt', 'text/plain', Buffer.from('some text').toString('base64')], ['pictures', 'png', 'image/png', PNG]])
  test(`a phone's /next keeps the ${what} kept for a chat beside one attached there before the kept boxes are read`, { timeout: 120000 }, async (t) => {
    const { page, errors, box, value, load, list, read, LAST } = await beforeTheList(t, 'next-early-' + what);
    const files = (put) => page.evaluate(([id, all]) => new Promise((resolve) => { const open = indexedDB.open('p9-next-drafts', 2); open.onsuccess = () => { const db = open.result, tx = db.transaction('files', 'readwrite'), at = tx.objectStore('files'); if (all) at.put(all, id); const r = at.get(id); tx.oncomplete = () => { db.close(); resolve(r.result); }; }; }), [LAST, put]);
    const kept = { name: 'kept.' + ext, data: bytes, mimeType, ...(ext === 'txt' && { file: true }) };
    await load({ [LAST]: 'its own draft' }); await files([kept]); // the files need the page's origin first; then it is loaded again
    await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading);
    await box.fill('typed early'); await list();
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
    await chooser.setFiles({ name: 'early.' + ext, mimeType, buffer: Buffer.from(bytes, 'base64') });
    await page.getByText('early.' + ext).or(page.getByAltText('early.' + ext)).or(page.getByRole('button', { name: new RegExp('early\\.' + ext) })).first().waitFor();
    await read(); await value('its own draft\ntyped early', 'the words');
    await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early' }, files: { [LAST]: ['kept.' + ext, 'early.' + ext] }, sent: {} }, 'both are kept');
    await page.evaluate(() => { const put = IDBObjectStore.prototype.put; window.copies = 0; IDBObjectStore.prototype.put = function (...a) { if (this.name === 'files') window.copies++; return put.apply(this, a); }; });
    await box.press('End'); await page.keyboard.type(' and more'); await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early and more' }, files: { [LAST]: ['kept.' + ext, 'early.' + ext] }, sent: {} }, 'the words are written');
    assert.equal(await page.evaluate(() => window.copies), 0, 'the files were written again');
    const got = await files(); assert.deepEqual(got[0], kept, 'the kept one is as it was'); assert.ok(got[1].data.length > 10 && got[1].mimeType === mimeType, 'the new one is whole');
    assert.deepEqual(errors, []);
  });

// A phone keyboard puts a word together before it is in the box for good: older words that came in then would cut it off.
test('a phone\'s /next puts a kept draft before the words being typed only once the keyboard has finished its word', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, LAST } = await beforeTheList(t, 'next-composing');
  await load({ [LAST]: 'its own draft' }); await list();
  const cdp = await page.context().newCDPSession(page); await box.click();
  await cdp.send('Input.imeSetComposition', { text: 'hel', selectionStart: 3, selectionEnd: 3 });
  await read(); await page.waitForTimeout(500); assert.equal(await box.inputValue(), 'hel', 'the word was cut off');
  await cdp.send('Input.imeSetComposition', { text: 'hello', selectionStart: 5, selectionEnd: 5 }); await cdp.send('Input.insertText', { text: 'hello' });
  await value('its own draft\nhello', 'both, once the word is whole');
  await page.keyboard.type(' you'); await value('its own draft\nhello you', 'the next letters come after it');
  assert.deepEqual(errors, []);
});

// A send in the middle of a word empties the box and no event ends the word. The older draft waiting for it is in storage
// all along, once, with the words typed; a sent word does not come back with it.
for (const [name, after] of [['answered', ''], ['refused', 'refused']])
  test('a phone\'s /next: Send in the middle of a word brings the older drafts in, and only a refused word stays, also after a reload: ' + name, { timeout: 120000 }, async (t) => {
    const { page, errors, box, value, go, load, list, read, ime, send, again, said, LAST, OTHER } = await beforeTheList(t, 'next-mid-word-' + (after || 'sent'));
    await load({ [LAST]: 'its own draft', [OTHER]: 'the other\'s draft' }); await list(); await ime('hel'); await read();
    await storedUntil(page, { words: { [LAST]: 'its own draft', [LAST + '+']: 'hel', [OTHER]: 'the other\'s draft' }, files: {}, sent: {} }, 'both are kept while the older one waits');
    assert.equal(await box.inputValue(), 'hel', 'the word was cut off');
    if (after === 'refused') await page.route((u) => u.pathname === `/chat/${LAST}/prompt`, (r) => r.fulfill({ status: 409, json: { error: 'refused' } }));
    await send.click();
    const left = after === 'refused' ? 'hel\nits own draft' : 'its own draft';
    await value(left, 'the older draft'); await go(OTHER); await value('the other\'s draft', 'the other chat\'s draft'); await go(LAST);
    for (let i = 0; i < 2; i++) { await again(); assert.equal(await box.inputValue(), left, 'after a reload'); }
    await storedUntil(page, { words: { [LAST]: left, [OTHER]: 'the other\'s draft' }, files: {}, sent: {} }, 'each is kept once');
    const n = (await said()).filter((x) => x === 'hel').length;
    assert.equal(n, after ? 0 : 1, 'sent ' + n + ' times');
    assert.deepEqual(errors, []);
  });

// The page dies so long after the send. What was sent is not offered again, and the older draft is there, once.
for (const refused of [false, true])
  test('a phone\'s /next: a page killed just after Send in the middle of a word keeps the older draft and not the word sent: ' + (refused ? 'refused' : 'answered'), { timeout: 180000 }, async (t) => {
    const { page, errors, box, load, list, read, ime, send, said, LAST } = await beforeTheList(t, 'next-killed-' + (refused ? 'refused' : 'sent')), got = [];
    if (refused) await page.route((u) => u.pathname === `/chat/${LAST}/prompt`, (r) => r.fulfill({ status: 409, json: { error: 'refused' } }));
    for (const ms of [0, 10, 30, 100, 300]) {
      await load({ [LAST]: 'its own draft' }); await list(); await ime('hel'); await read();
      await storedUntil(page, { words: { [LAST]: 'its own draft', [LAST + '+']: 'hel' }, files: {}, sent: {} }, 'kept apart');
      await page.evaluate(() => localStorage.removeItem('t-hold'));
      await Promise.all([page.waitForEvent('load'), send.evaluate((b, wait) => { b.click(); if (wait) setTimeout(() => location.reload(), wait); else location.reload(); }, ms)]);
      await page.getByText('echo:hello from the last chat', { exact: true }).waitFor({ timeout: 30000 }); await page.waitForTimeout(1000); got.push([ms, await box.inputValue()]);
    }
    // A refusal the page lived to see puts the word back, before the older draft.
    assert.deepEqual(got.filter(([, v]) => v !== 'its own draft' && !(refused && ['hel\nits own draft', 'its own draft\nhel'].includes(v))), []);
    assert.equal((await said()).filter((x) => x === 'hel').length, refused ? 0 : 5); assert.deepEqual(errors, []);
  });

// The browser's storage takes the join whole or not at all: here it refuses, as when the page is killed in it.
test('a phone\'s /next: a page killed while two boxes are joined in storage has both apart, and joins them once on the next start; a deleted chat\'s go, both', { timeout: 120000 }, async (t) => {
  const { page, errors, value, load, list, read, box, again, LAST } = await beforeTheList(t, 'next-join-killed'), GONE = '00000000-0000-4000-8000-000000000000';
  await load({ [LAST]: 'its own draft', [GONE]: 'of a deleted chat', [GONE + '\nold']: 'typed there' });
  await page.evaluate(() => {
    const real = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...a) { const tx = real.apply(this, a); if (a[1] === 'readwrite' && Array.isArray(a[0])) { window.refused = true; tx.objectStore('chats').get('x').onsuccess = () => tx.abort(); } return tx; };
  });
  await box.fill('typed early'); await list(); await read(); await value('its own draft\ntyped early', 'both on screen');
  await page.waitForFunction(() => window.refused); await page.waitForTimeout(500);
  const { words } = await storedBoxes(page); assert.deepEqual([words[LAST], words[LAST + '+']], ['its own draft', 'typed early'], 'both apart in storage');
  await again(); await value('its own draft\ntyped early', 'joined once');
  await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early' }, files: {}, sent: {} }, 'one record, and none of the deleted chat');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next: a kept draft that waits for a word comes in after a reload or with the page hidden, once, and never in another window', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, ime, again, LAST } = await beforeTheList(t, 'next-word-left');
  await load({ [LAST]: 'its own draft' }); await list(); await ime('hel'); await read(); await page.waitForTimeout(800);
  await again(); await value('its own draft\nhel', 'both after a reload'); await box.press('End'); await page.keyboard.type('lo'); await page.waitForTimeout(800);
  await again(); await value('its own draft\nhello', 'once, after another');
  await load({ [LAST]: 'its own draft' }); await list(); await ime('hel'); await read(); await page.waitForTimeout(300);
  await page.evaluate(() => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }); document.dispatchEvent(new Event('visibilitychange')); });
  await value('its own draft\nhel', 'the page hidden ends the word');
  // Another window, open on the same chat before this one holds its draft back: each keeps to its own words.
  const two = await page.context().newPage(), other = two.locator('[data-slot="chat-dock"] textarea').first();
  await load({ [LAST]: 'its own draft' }); await page.evaluate(() => localStorage.removeItem('t-hold'));
  await two.goto(new URL('/next/', page.url()).href); await two.getByText('echo:hello from the last chat', { exact: true }).waitFor({ timeout: 30000 });
  await two.waitForTimeout(800); assert.equal(await other.inputValue(), 'its own draft'); await page.bringToFront();
  await list(); await ime('hel'); await read(); await page.waitForTimeout(800); assert.equal(await other.inputValue(), 'its own draft', 'the other window took this one\'s words');
  await two.bringToFront(); await other.press('End'); await two.keyboard.type(' too'); await two.waitForTimeout(800); await page.bringToFront();
  await ime('hello'); await page.keyboard.press('Tab'); await value('its own draft\nhello', 'nothing of the other window');
  assert.equal(await other.inputValue(), 'its own draft too', 'nothing of this window');
  assert.deepEqual(errors, []);
});

test('a phone\'s /next: the chat list coming in the middle of a word does not double its letters', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, ime, whole, LAST } = await beforeTheList(t, 'next-word-list');
  await load({ [LAST]: 'its own draft' }); await read(); await page.waitForTimeout(500); await ime('hel');
  await list(); await page.waitForTimeout(500); assert.equal(await box.inputValue(), 'hel', 'the word was cut off');
  await ime('hello'); await whole('hello'); await page.keyboard.type(' you');
  await value('its own draft\nhello you', 'both, each letter once'); assert.deepEqual(errors, []);
});

test('a phone\'s /next with no chats: Send goes without the older draft read meanwhile, which stays in the box; a changed text says why it did not go', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, open, read, said, says } = await beforeTheList(t, 'next-first-send', true);
  let gate; await page.route((u) => u.pathname === '/chat', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await gate.promise; await r.continue().catch(() => {}); });
  gate = Promise.withResolvers(); await load({ '': 'older words' }); open(); await page.waitForTimeout(1500);
  await box.fill('go on'); await box.press('Enter'); await page.waitForTimeout(500); await read(); await page.waitForTimeout(500);
  assert.equal(await box.inputValue(), 'go on', 'the older draft waits for the send'); gate.resolve();
  await page.getByText('echo:go on', { exact: true }).waitFor({ timeout: 30000 }); await value('older words', 'the older draft stays');
  assert.deepEqual(await said(), ['go on']); assert.deepEqual(errors, []);
});

test('a phone\'s /next with no chats: words changed while the first chat is made are not sent, and it says so', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, open, read, said, says } = await beforeTheList(t, 'next-first-changed', true);
  const gate = Promise.withResolvers(); await page.route((u) => u.pathname === '/chat', async (r) => { if (r.request().method() !== 'POST') return r.fallback(); await gate.promise; await r.continue().catch(() => {}); });
  await load({}); open(); await read(); await page.waitForTimeout(1500);
  await box.fill('go on'); await box.press('Enter'); await page.waitForTimeout(500); await box.fill('no, wait'); gate.resolve();
  await says.getByText(/^Not sent: the words were changed/).waitFor({ timeout: 30000 }); await value('no, wait', 'the words stay');
  assert.deepEqual(await said(), []); assert.deepEqual(errors, []);
});

test('a phone\'s /next with no chats at first: a draft kept under no chat shows in the chat another window makes', { timeout: 120000 }, async (t) => {
  const { page, server, errors, value, load, open, read } = await beforeTheList(t, 'next-later-chat', true);
  await load({ '': 'kept of no chat' }); open(); await page.waitForTimeout(1500);
  await server.desk('/chat', 'POST', { provider: 'claude' }); await page.locator('[data-thread-chat]').first().waitFor({ timeout: 30000 }); await page.waitForTimeout(500);
  await read(); await value('kept of no chat', 'it is in that chat'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: a box joined to five files is refused in words, and goes with four; a backward selection stays backward', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, send, says, said, LAST } = await beforeTheList(t, 'next-five-files');
  await load({ [LAST]: 'its own draft' });
  await page.evaluate((id) => new Promise((done) => { const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const db = o.result, tx = db.transaction('files', 'readwrite'); tx.objectStore('files').put([1, 2, 3, 4].map((n) => ({ name: `k${n}.txt`, data: btoa('file ' + n), mimeType: 'text/plain', file: true })), id); tx.oncomplete = () => { db.close(); done(); }; }; }), LAST);
  await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading); await list(); await box.fill('one two three');
  const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
  await chooser.setFiles({ name: 'five.txt', mimeType: 'text/plain', buffer: Buffer.from('five') }); await page.getByText('five.txt').first().waitFor();
  await box.evaluate((el) => { el.focus(); el.setSelectionRange(4, 7, 'backward'); }); await read(); await value('its own draft\none two three', 'joined');
  assert.deepEqual(await box.evaluate((el) => [el.value.slice(el.selectionStart, el.selectionEnd), el.selectionDirection]), ['two', 'backward']);
  await send.click(); await says.getByText('Not sent: one message holds up to 4 pictures, 4 files and 12 MB. Take some out and press Send again.').waitFor();
  assert.equal(await box.inputValue(), 'its own draft\none two three', 'the words stay'); await storedUntil(page, { words: { [LAST]: 'its own draft\none two three' }, files: { [LAST]: ['k1.txt', 'k2.txt', 'k3.txt', 'k4.txt', 'five.txt'] }, sent: {} }, 'the files stay');
  await page.getByRole('button', { name: /^Remove .*five\.txt/ }).first().click(); await send.click();
  await page.getByText(/^echo:its own draft/).first().waitFor({ timeout: 30000 }); assert.equal((await said()).filter((x) => x.startsWith('its own draft')).length, 1);
  assert.deepEqual(errors, []);
});

test('a phone\'s /next: words typed with no chat open, after the only chat is deleted, stay in storage and are there after a reload', { timeout: 120000 }, async (t) => {
  const { page, errors } = await phoneWithChat(t, 'next-only-deleted'), box = page.locator('[data-slot="chat-dock"] textarea').first();
  await page.waitForTimeout(1000); await page.getByRole('button', { name: 'Open threads sidebar' }).click(); const drawer = page.getByRole('dialog', { name: 'Chats' });
  await drawer.locator('[data-slot="thread-more"]').first().click(); await page.getByRole('menuitem', { name: /^Delete/ }).click(); await page.getByRole('button', { name: 'Delete chat', exact: true }).click();
  await page.locator('[data-slot="sidebar-thread"]').first().waitFor({ state: 'detached' }); await page.keyboard.press('Escape'); await drawer.waitFor({ state: 'detached' }); await box.click();
  for (const part of ['one ', 'two ', 'three ', 'four']) { await page.keyboard.type(part); await page.waitForTimeout(600); }
  await storedUntil(page, { words: { '': 'one two three four' }, files: {}, sent: {} }, 'kept under no chat');
  await page.reload(); await box.waitFor(); await page.waitForTimeout(2000); assert.equal(await box.inputValue(), 'one two three four'); assert.deepEqual(errors, []);
});

test('a phone\'s /next with no chats at first: words typed there stay when another window\'s chat is opened and typed in, both also after a reload', { timeout: 120000 }, async (t) => {
  const { page, server, errors, box, value, load, open, read, go } = await beforeTheList(t, 'next-two-boxes', true);
  await load({}); open(); await read(); await page.waitForTimeout(1500); await box.fill('of no chat'); await page.waitForTimeout(800);
  const made = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation; await page.waitForTimeout(800); await go(made); await page.keyboard.press('Escape');
  await value('', 'the chat\'s own box'); await box.click(); await page.keyboard.type('of the chat'); await page.waitForTimeout(600); await page.keyboard.type(' too'); await page.waitForTimeout(800);
  await storedUntil(page, { words: { '': 'of no chat', [made]: 'of the chat too' }, files: {}, sent: {} }, 'each its own');
  await page.evaluate(() => localStorage.removeItem('t-hold')); await page.reload(); await box.waitFor(); await page.waitForTimeout(2000);
  const { words } = await storedBoxes(page); for (const x of ['of no chat', 'of the chat too']) assert.ok(Object.values(words).join('\n').includes(x), x + ' is gone: ' + JSON.stringify(words)); assert.deepEqual(errors, []);
});

// The browser refuses every write with this file in it, as when its storage is full.
test('a phone\'s /next: a joined box whose file storage refuses keeps the words typed after, and leaves nothing of one sent meanwhile', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, again, send, LAST } = await beforeTheList(t, 'next-join-refused');
  await page.addInitScript(() => { const put = IDBObjectStore.prototype.put; IDBObjectStore.prototype.put = function (v, k) { const tx = this.transaction; if (Array.isArray(v) && v.some((x) => x.name === 'big.txt')) tx.objectStore('files').get('x').onsuccess = () => tx.abort(); return put.call(this, v, k); }; });
  const early = async () => {
    await load({ [LAST]: 'its own draft' }); await list(); await box.fill('typed early');
    const [chooser] = await Promise.all([page.waitForEvent('filechooser'), page.getByRole('button', { name: 'Attach file' }).first().click()]);
    await chooser.setFiles({ name: 'big.txt', mimeType: 'text/plain', buffer: Buffer.from('big') }); await page.getByText('big.txt').first().waitFor(); await page.waitForTimeout(800);
  };
  await early(); await read(); await value('its own draft\ntyped early', 'joined'); await page.waitForTimeout(800);
  await box.press('End'); await page.keyboard.type(' and on'); await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early and on' }, files: {}, sent: {} }, 'the words without the file');
  await again(); await value('its own draft\ntyped early and on', 'after a reload');
  await early(); await send.evaluate((b) => { const at = setInterval(() => { if (!document.querySelector('[data-slot="chat-dock"] textarea').value.startsWith('its own')) return; clearInterval(at); b.click(); }, 0); }); await read();
  await page.getByText(/^echo:its own draft/).first().waitFor({ timeout: 30000 }); await storedUntil(page, { words: {}, files: {}, sent: {} }, 'nothing of what was sent'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: words left by several starts killed before the read come back in the order typed', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, again } = await beforeTheList(t, 'next-four-starts'); await load({}); await list();
  for (const [i, word] of ['one', 'two', 'three', 'four'].entries()) { if (i) { await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading); } await box.fill(word); await page.waitForTimeout(800); }
  await again(); await value('one\ntwo\nthree\nfour', 'in the order typed'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: a deleted chat\'s draft leaves storage also when the boxes come in at two moments', { timeout: 120000 }, async (t) => {
  const { page, errors, value, load, list, read, LAST } = await beforeTheList(t, 'next-two-moments'), GONE = '00000000-0000-4000-8000-000000000000';
  await load({}); await list(); await read(); await page.waitForFunction((id) => localStorage.getItem('p9-phone-cache-v1')?.includes(id), LAST, { timeout: 20000 });
  await page.addInitScript((saved) => localStorage.setItem('p9-phone-cache-v1', saved), await page.evaluate(() => localStorage.getItem('p9-phone-cache-v1')));
  await load({ [GONE]: 'of a deleted chat', '': 'kept of no chat' }); await read(); await page.waitForTimeout(800); await list(); await value('kept of no chat', 'in the chat opened');
  await storedUntil(page, { words: { [LAST]: 'kept of no chat' }, files: {}, sent: {} }, 'nothing of the deleted chat'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: a file already sent does not come back with the next words after a page killed between the two deletes', { timeout: 120000 }, async (t) => {
  const { page, errors, box, load, list, read, again, LAST } = await beforeTheList(t, 'next-sent-file'); await load({});
  await page.evaluate((id) => new Promise((done) => { localStorage.setItem('p9-next-drafts-cleared', JSON.stringify({ [id]: 'sent' })); const o = indexedDB.open('p9-next-drafts', 2); o.onsuccess = () => { const db = o.result, tx = db.transaction('files', 'readwrite'); tx.objectStore('files').put([{ name: 'sent.txt', data: btoa('sent'), mimeType: 'text/plain', file: true }], id); tx.oncomplete = () => { db.close(); done(); }; }; }), LAST);
  await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading); await list(); await read(); await page.waitForTimeout(500);
  await box.fill('new words'); await storedUntil(page, { words: { [LAST]: 'new words' }, files: {}, sent: {} }, 'no file with them');
  await again(); assert.equal(await page.getByText('sent.txt').count(), 0); assert.equal(await box.inputValue(), 'new words'); assert.deepEqual(errors, []);
});

test('a phone\'s /next: 0.1.8\'s words for a chat with a sent mark left behind are still there after a reload', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, again, LAST } = await beforeTheList(t, 'next-old-marked'); await load({});
  await page.evaluate((id) => { localStorage.setItem('p9-next-drafts-cleared', JSON.stringify({ [id]: 'sent' })); localStorage.setItem('p9-draft', JSON.stringify({ id, text: 'typed in 0.1.8' })); }, LAST);
  await page.reload(); await box.waitFor(); await page.waitForFunction(() => window.reading); await list(); await read(); await value('typed in 0.1.8', 'shown once');
  await page.waitForTimeout(800); assert.deepEqual((await storedBoxes(page)).words, { [LAST]: 'typed in 0.1.8' }, 'gone from storage');
  await again(); assert.equal(await box.inputValue(), 'typed in 0.1.8', 'gone after a reload'); assert.deepEqual(errors, []);
});

// Storage refuses the join 1.5 s late, and takes what is typed meanwhile. Then the page is killed with nothing more written.
test('a phone\'s /next: a join refused late, typed on meanwhile, does not show words twice on the next start', { timeout: 120000 }, async (t) => {
  const { page, errors, box, value, load, list, read, again, LAST } = await beforeTheList(t, 'next-join-late'); await load({ [LAST]: 'its own draft' });
  await page.evaluate(() => {
    const real = IDBDatabase.prototype.transaction;
    IDBDatabase.prototype.transaction = function (...a) {
      const tx = real.apply(this, a); if (window.refused !== undefined || a[1] !== 'readwrite' || !Array.isArray(a[0])) return tx;
      window.refused = false; const end = Date.now() + 1500, s = tx.objectStore('chats');
      const hold = () => { if (Date.now() < end) s.get('x').onsuccess = hold; else { tx.abort(); window.refused = true; } }; hold(); return tx;
    };
  });
  await box.fill('typed early'); await list(); await page.waitForTimeout(600); await read(); await value('its own draft\ntyped early', 'joined');
  await box.press('End'); await page.keyboard.type(' and on'); await page.waitForFunction(() => window.refused); await page.waitForTimeout(600);
  await storedUntil(page, { words: { [LAST]: 'its own draft\ntyped early and on' }, files: {}, sent: {} }, 'one record');
  await page.evaluate(() => { for (const k of ['pagehide', 'visibilitychange']) addEventListener(k, (e) => e.stopImmediatePropagation(), true); }); // killed: no last write
  await again(); assert.equal(await box.inputValue(), 'its own draft\ntyped early and on'); assert.deepEqual(errors, []);
});
});
