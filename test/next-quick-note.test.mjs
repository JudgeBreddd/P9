// The quick note box's state (apps/web/src/next/quick-note-state.mjs) against the daemon's revision rules: saved after a
// pause, never overwritten silently, a failed save kept on screen. Then the box in the built page over a stand-in bridge.
import test from 'node:test';
import assert from 'node:assert/strict';
import { stays } from '../apps/web/src/next/phone-chat.mjs';
import { createNote, noteFor, settleNote, NOTE_LIMIT } from '../apps/web/src/next/quick-note-state.mjs';
import { bridge, openDist, waitFor } from './next-live-shared.mjs';

// The daemon's side: one note with a revision. down: 'lost' saves but never answers, 'off' does nothing.
const server = (text = '', rev = 0) => {
  const at = { text, rev, down: null, saves: [], hold: null };
  at.call = async (args) => {
    if (at.hold) await at.hold;
    if (at.down === 'off') return {};
    if (args.text === undefined) return { status: 200, body: { text: at.text, rev: at.rev } };
    at.saves.push([args.text, args.rev]);
    if (args.text !== at.text) {
      if (args.rev !== at.rev) return { status: 409, body: { error: 'note-changed', text: at.text, rev: at.rev } };
      at.text = args.text; at.rev++;
    }
    return at.down === 'lost' ? {} : { status: 200, body: { rev: at.rev } };
  };
  return at;
};
const pause = () => new Promise((r) => setTimeout(r, 30));
const open = async (at) => { const note = createNote(at.call, 5); await note.read(); return note; };

test('saves once after the typing stops, and text typed during a save goes in the next one', async () => {
  const at = server(), note = await open(at);
  note.type('m'); note.type('mi'); note.type('milk');
  await pause();
  assert.deepEqual(at.saves, [['milk', 0]]);
  let go; at.hold = new Promise((r) => { go = r; });
  note.type('milk, eggs');
  await pause();
  note.type('milk, eggs, tea');
  await pause();
  at.hold = null; go(); await pause();
  assert.deepEqual(at.saves.slice(1), [['milk, eggs', 1], ['milk, eggs, tea', 2]]);
  assert.equal(note.get().saved, 'milk, eggs, tea');
});

test("another device's save shows on a clean box; against typed text it is a choice, never an overwrite", async () => {
  const at = server('one', 1), note = await open(at);
  at.text = 'two'; at.rev = 2; await note.read();
  assert.equal(note.get().text, 'two');
  for (const [which, want] of [['mine', 'mine'], ['theirs', 'theirs'], ['both', 'mine\n\ntheirs']]) {
    const s = server('base', 1), n = await open(s);
    s.text = 'theirs'; s.rev = 2;
    n.type('mine'); await pause(); // refused as stale
    assert.deepEqual(n.get().conflict, { text: 'theirs', rev: 2 }, which);
    assert.equal(n.get().text, 'mine', 'mine stays in the box');
    assert.equal(s.text, 'theirs', 'theirs stays saved until a choice');
    await n.keep(which);
    assert.deepEqual([n.get().text, s.text, n.get().conflict], [want, want, null], which);
  }
  // The other device's save arrives while this one has unsaved text: the choice, before any save.
  const s = server('', 0), n = createNote(s.call, 10000);
  await n.read(); n.type('mine'); s.text = 'theirs'; s.rev = 1; await n.read();
  assert.deepEqual([n.get().conflict?.text, s.saves.length], ['theirs', 0]);
  n.type('x'.repeat(NOTE_LIMIT));
  assert.equal(n.canKeepBoth(), false);
});

test('a failed save keeps the text and says so; Retry saves it; a lost answer is no conflict with itself', async () => {
  const at = server(), note = await open(at);
  at.down = 'off'; note.type('keep me'); await pause();
  assert.deepEqual([note.get().error, note.get().text, at.text], ['save', 'keep me', '']);
  at.down = null; await note.retry();
  assert.deepEqual([note.get().error, at.text], [null, 'keep me']);
  at.down = 'lost'; note.type('saved, unheard'); await pause();
  assert.equal(note.get().error, 'save');
  at.down = null; note.type('saved, unheard, and more'); await pause();
  assert.deepEqual([note.get().conflict, note.get().error, at.text], [null, null, 'saved, unheard, and more']);
  // Back to the last answered text after an unheard save: the box still wins.
  at.down = 'lost'; note.type('a slip'); await pause();
  at.down = null; note.type('saved, unheard, and more'); await pause();
  assert.equal(at.text, 'saved, unheard, and more');
});

test('a cleared note keeps the page from loading by itself while it can still be undone', async () => {
  const note = noteFor('cleared', server().call), held = () => [...stays].some((there) => there());
  await note.read(); note.type('milk'); await note.save();
  assert.equal(held(), false);
  await note.clear();
  assert.equal(held(), true);
  await note.undo();
  assert.equal(held(), false);
});

test('before a chat is replaced, what was typed is saved first; a save that failed or a choice still open says no', async () => {
  const at = server(), note = noteFor('a', at.call);
  await note.read();
  assert.equal(await settleNote('never-opened'), true);
  let go; at.hold = new Promise((r) => { go = r; });
  note.type('milk');
  const first = note.save();
  note.type('milk, eggs'); // typed while the first save is out
  const settled = settleNote('a');
  at.hold = null; go();
  assert.equal(await settled, true);
  assert.equal(at.text, 'milk, eggs', 'settled waits for the save in flight and the one after it');
  await first;
  at.down = 'off'; note.type('tea');
  assert.equal(await settleNote('a'), false, 'a failed save');
  at.down = null; at.text = 'theirs'; at.rev++;
  assert.equal(await settleNote('a'), false, 'a choice still open');
});

test('text the machine does not have is kept in the browser: it comes back and saves itself, or is offered against a newer one', async () => {
  const kept = new Map(), own = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  Object.defineProperty(globalThis, 'localStorage', { configurable: true, value: { getItem: (k) => kept.get(k) ?? null, setItem: (k, v) => kept.set(k, v), removeItem: (k) => kept.delete(k) } });
  try {
    const at = server('one', 1), note = createNote(at.call, 5, 'c');
    await note.read();
    at.down = 'off'; note.type('two'); await pause();
    assert.equal(kept.size, 1);
    const again = createNote(at.call, 5, 'c'); // the page, loaded again
    assert.equal(again.get().text, 'two');
    at.down = null; await again.read();
    assert.deepEqual([at.text, kept.size], ['two', 0]);
    at.down = 'off'; again.type('three'); await pause();
    at.down = null; at.text = 'theirs'; at.rev++;
    const third = createNote(at.call, 5, 'c');
    await third.read();
    assert.deepEqual([third.get().text, third.get().conflict?.text], ['three', 'theirs']);
  } finally {
    if (own) Object.defineProperty(globalThis, 'localStorage', own); else delete globalThis.localStorage;
  }
});

test('a first read that fails is asked again, and Clear can be undone', async () => {
  const at = server('list', 3); at.down = 'off';
  const note = createNote(at.call, 5); await note.read();
  assert.deepEqual([note.get().error, note.get().rev], ['read', null]);
  at.down = null; await note.retry();
  assert.equal(note.get().text, 'list');
  await note.clear();
  assert.deepEqual([at.text, note.get().cleared], ['', 'list']);
  await note.undo();
  assert.deepEqual([at.text, note.get().cleared], ['list', null]);
});

// The built page on a stand-in daemon that keeps one note per chat and counts saves in the poll's answer, as the real one.
async function openPage(t, viewport) {
  const { server: web, browser } = await openDist(t);
  const notes = new Map(), daemon = { stamp: 0 };
  const noteOf = (id) => notes.get(id) ?? notes.set(id, server()).get(id);
  const b = bridge({ act: async (action, { id, ...args }) => {
    if (action !== 'quickNote') return action === 'prompt' ? { status: 202, body: {} } : null;
    const r = await noteOf(id).call(args);
    if (r.body?.rev !== undefined && args.text !== undefined) daemon.stamp++;
    return r.status ? r : { status: 503, body: { error: 'daemon-unavailable' } };
  } });
  const page = await browser.newPage({ viewport });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.exposeFunction('__chat', async (action, body) => {
    const r = await b.bridge(action, body);
    if (action === 'events' && !body.only) r.body.quickNotes = daemon.stamp;
    return r;
  });
  await page.addInitScript(() => {
    window.p9 = { chat: (action, body) => window.__chat(action, body) };
    const vv = Object.assign(new EventTarget(), { width: innerWidth, height: innerHeight, offsetTop: 0, offsetLeft: 0, scale: 1 });
    Object.defineProperty(window, 'visualViewport', { get: () => vv, configurable: true });
    window.keyboard = (height) => { vv.height = height; vv.dispatchEvent(new Event('resize')); };
  });
  await page.goto(`http://127.0.0.1:${web.address().port}/next/`);
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  t.after(() => b.push());
  // Another device saves: the note moves on and the poll says so.
  const elsewhere = (id, text) => { const n = noteOf(id); n.text = text; n.rev++; daemon.stamp++; b.push(); };
  const shot = async (name) => { if (process.env.GITHUB_ACTIONS) return; await page.waitForTimeout(400); console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  return { page, b, notes, noteOf, elsewhere, shot, errors };
}

test('/next: the quick note is off until picked, saves per chat, shows other devices, and goes to the chat as one file', { timeout: 90000 }, async (t) => {
  const { page, b, notes, noteOf, elsewhere, shot, errors } = await openPage(t, { width: 1440, height: 900 });
  const card = page.locator('[data-slot="workspace-panel"]'), box = card.locator('textarea[name="quick-note"]');
  const menu = page.locator('[data-slot="card-sections-menu"]'), item = menu.getByRole('menuitemcheckbox', { name: /^Quick note/ });
  const openMenu = async () => { await card.click({ button: 'right', position: { x: 40, y: 20 } }); await menu.waitFor(); };
  const closeMenu = async () => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'detached' }); };
  assert.equal(await box.count(), 0, 'off by default');
  await openMenu();
  assert.equal(await item.getAttribute('aria-checked'), 'false');
  await item.click();
  await closeMenu();
  await box.fill('milk\neggs');
  await waitFor(() => [...notes.values()].some((n) => n.text === 'milk\neggs'), 'the note saved');
  const id = [...notes].find(([, n]) => n.text === 'milk\neggs')[0];
  await shot('quick-note-desktop');

  const chips = page.locator('[data-slot="attach-chip"]');
  await card.getByRole('button', { name: 'Add to chat' }).click();
  await chips.first().waitFor();
  await box.fill('milk, eggs, tea');
  await card.getByRole('button', { name: /^Add(ed| to chat)$/ }).click();
  await card.getByRole('button', { name: 'Added' }).waitFor();
  assert.deepEqual((await chips.allInnerTexts()).map((x) => x.trim()), ['quick-note.md'], 'adding again replaces the copy');
  await shot('quick-note-attached');
  const composer = page.locator('[data-slot="composer"] textarea');
  await composer.fill('use my note');
  await composer.press('Enter');
  await waitFor(() => b.calls.some(([a]) => a === 'prompt'), 'the send');
  const sent = b.calls.find(([a]) => a === 'prompt')[1];
  assert.deepEqual(sent.files.map((f) => [f.name, Buffer.from(f.data, 'base64').toString()]), [['quick-note.md', 'milk, eggs, tea']]);

  // Kept across a reload, the box and its text; another device's save shows by itself.
  await page.reload();
  await page.getByText('Live commit is 4b33af2a.').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => document.querySelector('textarea[name="quick-note"]')?.value === 'milk, eggs, tea');
  elsewhere(id, 'from the phone');
  await page.waitForFunction(() => document.querySelector('textarea[name="quick-note"]')?.value === 'from the phone');

  // Typed here while another device saved, before this screen heard of it: a choice, never an overwrite.
  const n = noteOf(id); n.text = 'theirs'; n.rev++;
  await box.fill('mine');
  const conflict = card.locator('[data-slot="quick-note-conflict"]');
  await conflict.waitFor();
  assert.equal(n.text, 'theirs');
  await shot('quick-note-conflict');
  await conflict.getByRole('button', { name: 'Keep both' }).click();
  await waitFor(() => n.text === 'mine\n\ntheirs', 'both kept');
  assert.equal(await conflict.count(), 0);

  n.down = 'off';
  await box.fill('unsent words');
  await card.getByText('Not saved', { exact: true }).waitFor({ timeout: 15000 });
  await shot('quick-note-not-saved');
  n.down = null;
  await card.getByRole('button', { name: 'Retry' }).click();
  await waitFor(() => n.text === 'unsent words', 'saved on Retry');
  await card.getByRole('button', { name: 'Clear', exact: true }).click();
  await waitFor(() => n.text === '', 'cleared');
  await card.getByRole('button', { name: 'Undo' }).click();
  await waitFor(() => n.text === 'unsent words', 'put back');

  // Reloaded before the machine had it: the text is still in the box, and Retry saves it.
  n.down = 'off';
  await box.fill('typed, then reloaded');
  await page.reload();
  await page.waitForFunction(() => document.querySelector('textarea[name="quick-note"]')?.value === 'typed, then reloaded', null, { timeout: 15000 });
  await card.getByText('Not saved', { exact: true }).waitFor({ timeout: 15000 });
  n.down = null;
  await card.getByRole('button', { name: 'Retry' }).click();
  await waitFor(() => n.text === 'typed, then reloaded', 'saved after the reload');
  await box.fill('unsent words');
  await waitFor(() => n.text === 'unsent words', 'saved');

  // A right-click in the box is the text's own menu, not the card's.
  await box.evaluate((el) => el.addEventListener('contextmenu', (e) => { window.textMenu = e; }, { once: true }));
  await box.click({ button: 'right' });
  await page.waitForTimeout(200);
  assert.equal(await menu.count(), 0);
  assert.equal(await page.evaluate(() => window.textMenu.defaultPrevented), false);

  // Another chat has its own note; switched off, the menu's row still says this chat's note holds text.
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await page.waitForFunction(() => document.querySelector('textarea[name="quick-note"]')?.value === '');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await page.waitForFunction(() => document.querySelector('textarea[name="quick-note"]')?.value === 'unsent words');
  await openMenu();
  await item.locator('[data-slot="quick-note-dot"]').waitFor();
  await shot('quick-note-menu');
  await item.click();
  await closeMenu();
  assert.equal(await box.count(), 0);
  assert.deepEqual(errors, []);
});

test('/next on a phone: the quick note turns on from the card header and stays in reach with the keyboard up', { timeout: 60000 }, async (t) => {
  const { page, notes, shot, errors } = await openPage(t, { width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await page.getByRole('button', { name: 'Show in this card' }).click();
  await page.locator('[data-slot="card-sections-menu"]').getByRole('menuitemcheckbox', { name: /^Quick note/ }).click();
  await page.keyboard.press('Escape');
  const box = page.locator('textarea[name="quick-note"]');
  await box.click();
  await box.fill(Array.from({ length: 30 }, (_, i) => `line ${i + 1}`).join('\n'));
  await waitFor(() => [...notes.values()].some((n) => n.text.endsWith('line 30')), 'the note saved');
  await page.evaluate(() => window.keyboard(444));
  await page.waitForTimeout(150);
  await box.evaluate((el) => el.scrollIntoView({ block: 'nearest' }));
  const at = await box.boundingBox();
  assert.ok(at.y >= 0 && at.y + at.height <= 445, `the box is whole above the keyboard (${at.y}-${at.y + at.height})`);
  assert.ok(at.height <= 232, 'about ten lines, then it scrolls');
  await shot('quick-note-phone-keyboard');
  await page.evaluate(() => window.keyboard(844));
  await shot('quick-note-phone');
  // A hold in the box is for the text too.
  await box.evaluate((el) => { const r = el.getBoundingClientRect(); el.dispatchEvent(new TouchEvent('touchstart', { bubbles: true, cancelable: true,
    touches: [new Touch({ identifier: 1, target: el, clientX: r.x + 20, clientY: r.y + 20 })] })); });
  await page.waitForTimeout(800);
  assert.equal(await page.locator('[data-slot="card-sections-menu"]').count(), 0);
  assert.deepEqual(errors, []);
});
