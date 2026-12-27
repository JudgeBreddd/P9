// The agent's guess at the user's next message (Suggest my next message), grey in /next's empty message box: Tab puts it in
// the box and never sends it. The fold is in chat-events.test.mjs, the setting in profiles.test.mjs, the phone in next-phone-3.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, B, LIST, T0, HISTORY, bridge, ev, chunk, opened, openDist, sends, until } from './next-live-shared.mjs';

const guess = (cursor, text, id = A) => ev(cursor, id, 'update', { sessionUpdate: 'session_info_update', _meta: { promptSuggestions: { suggestions: text ? [{ text }] : [] } } });
const shown = (s) => s.chats.find((c) => c.id === A).guess;

test('the live store gives the open chat\'s guess only with the setting on, and drops it on Esc, a send and anything newer', async (t) => {
  let on = true;
  const act = (a) => a === 'agents' ? { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } }
    : a === 'nextMessage' ? (on === null ? null : { status: 200, body: { on } }) : a === 'prompt' ? { status: 202, body: {} } : null;
  const b = bridge({ act, history: [...HISTORY, guess(9, 'run the tests')] }), store = await opened(b);
  t.after(() => store.stop());
  await until(store, (s) => shown(s) === 'run the tests');
  assert.ok(!store.getState().chats.some((c) => c.id === B && c.guess), 'no other chat has one');
  // Esc: gone until the next one, even one with the same words.
  store.dropGuess(A);
  assert.equal(shown(store.getState()), null);
  b.push(guess(10, 'run the tests'));
  await until(store, (s) => shown(s) === 'run the tests');
  b.push(guess(11, ''));
  await until(store, (s) => shown(s) === null);
  b.push(guess(12, 'ship it'));
  await until(store, (s) => shown(s) === 'ship it');
  b.push(chunk(13, A, 'One more thing.'));
  await until(store, (s) => shown(s) === null);
  b.push(guess(14, 'ship it'));
  await until(store, (s) => shown(s) === 'ship it');
  store.sendMessage(A, 'something else');
  assert.equal(shown(store.getState()), null, 'gone as the message goes');
  await until(store, (s) => !s.chats.find((c) => c.id === A).sending);
  assert.equal(shown(store.getState()), null, 'and not back once it is taken');
  assert.deepEqual(sends(b).map((x) => x.text), ['something else'], 'the guess itself was never sent');

  // Off, or a P9 without the setting: none.
  for (on of [false, null]) {
    const off = bridge({ act, history: [...HISTORY, guess(9, 'run the tests')] }), other = await opened(off);
    await until(other, () => off.calls.some(([a]) => a === 'nextMessage'));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(shown(other.getState()), null, 'setting ' + on);
    other.stop();
  }
  // A Codex chat goes by its own switch, and Claude's by its own.
  const codexList = LIST.map((c) => c.id === A ? { ...c, provider: 'codex' } : c);
  for (const [body, list, want] of [[{ on: false, codex: true }, codexList, 'run the tests'], [{ on: true, codex: false }, codexList, null], [{ on: false, codex: true }, LIST, null], [{ on: true, codex: false }, LIST, 'run the tests']]) {
    const each = bridge({ act: (a) => a === 'nextMessage' ? { status: 200, body } : act(a), list, history: [...HISTORY, guess(9, 'run the tests')] }), one = await opened(each);
    await until(one, () => each.calls.some(([a]) => a === 'nextMessage'));
    await new Promise((r) => setTimeout(r, 50));
    assert.equal(shown(one.getState()), want, JSON.stringify([body, list === LIST ? 'Claude' : 'Codex']));
    one.stop();
  }
  // A reload with a newer message in the chat: none.
  on = true;
  const late = bridge({ act, history: [...HISTORY, guess(9, 'run the tests'), ev(10, A, 'user', { text: 'No, wait' })] }), last = await opened(late);
  await until(last, () => late.calls.some(([a]) => a === 'nextMessage'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(shown(last.getState()), null);
  last.stop();
  // A chat whose provider profile was removed can only be read: none.
  const list = LIST.map((c) => c.id === A ? { ...c, profile: { id: 'pr1', name: 'GLM', model: 'glm-5.3', gone: true } } : c);
  const gone = bridge({ act, list, history: [...HISTORY, guess(9, 'run the tests')] }), read = await opened(gone);
  await until(read, () => gone.calls.some(([a]) => a === 'nextMessage'));
  await new Promise((r) => setTimeout(r, 50));
  assert.equal(shown(read.getState()), null);
  read.stop();
});

test('/next: the guess shows grey in the empty box; Tab fills it and sends nothing, Enter then sends it once; typing hides it, Esc drops it, a turn and an open list keep Tab', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: 'dark' });
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  const CMDS = { cursor: 0, conversation: A, type: 'update', at: T0, data: { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'compact', description: 'Shrink the chat' }] } };
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.prompts = []; window.later = [];
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }, { id: 'codex', name: 'Codex', modes: [] }] } };
      if (action === 'nextMessage') return { status: 200, body: { on: true } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter((e) => body.only.includes(e.conversation)), cursor: 9 } };
      if (action === 'events') { await new Promise((r) => setTimeout(r, 50)); const events = window.later.splice(0); return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map((e) => e.cursor)) } }; }
      if (action === 'prompt') { window.prompts.push([body.text, body.when ?? null]); return { status: 202, body: {} }; }
      return new Promise(() => {});
    } };
  }, { LIST, HISTORY: [CMDS, ev(1, A, 'user', { text: 'Fix the flaky test' }), chunk(2, A, 'Fixed: it waited on a timer.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' }), guess(9, 'run it ten times to be sure')] });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const box = page.getByRole('textbox', { name: 'Message composer' }), ghost = page.locator('[data-slot="composer-ghost"]');
  const focused = () => box.evaluate((el) => el === document.activeElement), sent = () => page.evaluate(() => window.prompts);
  const push = (...e) => page.evaluate((list) => { window.later.push(...list); }, e);
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  await ghost.waitFor({ timeout: 15000 });
  assert.equal(await ghost.locator('span').first().innerText(), 'run it ten times to be sure');
  assert.match(await box.getAttribute('placeholder'), /^run it ten times to be sure \(Tab to use\)$/, 'a screen reader hears the guess and its key');
  const tall = () => page.locator('[data-slot="chat-dock"] [data-slot="composer"]').evaluate((el) => el.getBoundingClientRect().height);
  const high = await tall();
  await shot('guess-desktop');

  // Enter on the empty box does nothing. Typing hides the guess, clearing the box brings it back.
  await box.click();
  await box.press('Enter');
  await box.fill('n');
  assert.equal(await ghost.count(), 0);
  assert.equal(await tall(), high, 'the box keeps its height');
  await box.fill('');
  await ghost.waitFor();
  assert.deepEqual(await sent(), []);
  // Shift+Tab moves the focus back, as before.
  await box.press('Shift+Tab');
  assert.deepEqual([await focused(), await box.inputValue()], [false, '']);

  // With a list open, Tab picks from the list.
  for (const [key, list] of [['/', 'slash-list'], ['@', 'at-list']]) {
    await box.click();
    await box.pressSequentially(key);
    await page.locator(`[data-slot="${list}"]`).waitFor();
    await box.press('Tab');
    await page.locator(`[data-slot="${list}"]`).waitFor({ state: 'detached' });
    assert.notEqual(await box.inputValue(), 'run it ten times to be sure', key + ' keeps Tab');
    assert.deepEqual(await sent(), []);
    await box.fill('');
    for (const x of await page.locator('[data-slot="chat-dock"] [data-slot="composer"]').getByRole('button', { name: /^Remove/ }).all()) await x.click();
  }
  await ghost.waitFor();

  // Tab fills the box and sends nothing; Enter sends it once.
  await box.press('Tab');
  assert.deepEqual([await box.inputValue(), await focused(), await ghost.count()], ['run it ten times to be sure', true, 0]);
  assert.equal(await box.evaluate((el) => el.selectionStart), 'run it ten times to be sure'.length, 'the caret is at its end');
  await page.waitForTimeout(300);
  assert.deepEqual(await sent(), [], 'Tab sent nothing');
  await shot('guess-desktop-taken');
  await box.press('Enter');
  await page.waitForFunction(() => window.prompts.length);
  assert.deepEqual((await sent()).map(([text]) => text), ['run it ten times to be sure']);
  assert.equal(await ghost.count(), 0, 'gone once a message went');

  // Its turn runs: no guess, and Tab queues what is typed.
  await push(ev(20, A, 'user', { text: 'run it ten times to be sure' }));
  await page.getByRole('button', { name: 'Stop', exact: true }).first().waitFor();
  await push(guess(21, 'too early'));
  await page.waitForTimeout(300);
  assert.equal(await ghost.count(), 0, 'none while a turn runs');
  await box.fill('and commit it');
  await box.press('Tab');
  await page.waitForFunction(() => window.prompts.length === 2);
  assert.deepEqual((await sent())[1], ['and commit it', 'queue']);

  // HTML is text; a long guess is cut on screen on one line and filled whole. Esc drops it, and Tab is then as anywhere.
  const long = '<img src=x onerror="window.hit=1"><b>bold</b> ' + 'and keep going until every one of them passes '.repeat(8).trim();
  await push(ev(22, A, 'user', { text: 'and commit it' }), chunk(23, A, 'Done.'), ev(24, A, 'turn-end', { stopReason: 'end_turn' }), guess(25, long));
  await ghost.waitFor();
  assert.equal(await ghost.locator('span').first().evaluate((el) => el.textContent), long);
  assert.deepEqual([await ghost.locator('img, b').count(), await page.evaluate(() => window.hit ?? null)], [0, null]);
  assert.equal(await tall(), high, 'a long guess keeps to one line');
  const hint = await ghost.locator('kbd').boundingBox(), at = await box.boundingBox();
  assert.ok(hint.x + hint.width <= at.x + at.width + 1, 'the Tab hint stays in the box: ' + JSON.stringify([hint, at]));
  assert.ok(await ghost.locator('kbd').evaluate((el) => el.scrollWidth <= el.clientWidth), 'the Tab hint is not squeezed');
  await shot('guess-desktop-long');
  await box.press('Tab');
  assert.equal(await box.inputValue(), long);
  await box.fill('');
  await ghost.waitFor();
  await box.press('Escape');
  await ghost.waitFor({ state: 'detached' });
  await box.fill('x'); await box.fill('');
  assert.equal(await ghost.count(), 0, 'Esc: clearing the box does not bring it back');
  await box.press('Tab');
  assert.deepEqual([await focused(), await box.inputValue()], [false, ''], 'with no guess, Tab moves the focus on');
  await push(guess(26, 'next one'));
  await ghost.waitFor();
  await push(guess(27, ''));
  await ghost.waitFor({ state: 'detached' });
  assert.equal((await sent()).length, 2);
  assert.deepEqual(errors, []);
});
