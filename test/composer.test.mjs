// The chat composer and chat pane (v0.1.5 part 2, chunk C), CP9 to CP4; CP5 on are in composer-b.test.mjs. Real Electron, the real daemon and the fake agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { daemon, http, authenticated, root, watchStartup, waitStartup } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...JSON.parse(result.text) }));
const events = async (instance, id) => {
  const all = [];
  for (let after = 0, page; (page = await call(instance, '/chat/events?after=' + after + '&only=' + id)).events.length; after = page.cursor) all.push(...page.events);
  return all;
};
const said = async (instance, id, type) => (await events(instance, id)).filter((e) => e.type === type);
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};

// One chat with the given agent, answered "hello" once, and a window on it.
async function setup(t, name, { provider = 'claude', files = [], env: extra = {} } = {}) {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  for (const file of files) await writeFile(path.join(instance.workspace, file), '');
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-' + name + '-')), 'profile');
  const env = { ...process.env, ...extra }; delete env.ELECTRON_RUN_AS_NODE;
  const id = (await call(instance, '/chat', 'POST', { provider })).conversation;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  const agentSaid = async (text) => (await said(instance, id, 'update')).some((e) => e.data.content?.text?.includes(text)); // a run of chunks is stored as one event
  await until(() => agentSaid('echo:hello'), 'hello answered');
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow(), watch = watchStartup(page);
  const errors = [];
  page.on('pageerror', (error) => errors.push(error.message));
  page.on('console', (message) => message.type() === 'error' && errors.push(message.text()));
  // O71: timed out on CI 3 times (11-20, 11-21), the O58 (l) shape; a timeout prints the page's stage.
  await waitStartup(page, watch, page.locator('#navList .rowwrap[data-live] .row[data-chat="' + id + '"]'), { what: name + ' row live', chat: id, timeout: 15000 });
  await page.locator('#nav .row[data-chat="' + id + '"]').click();
  const pane = page.locator('.pane[data-id="' + id + '"]');
  const type = async (text) => { await pane.locator('.composer textarea').click(); await page.keyboard.type(text); };
  const send = async (text) => { await type(text); await page.keyboard.press('Enter'); };
  return { app, instance, id, page, pane, type, send, agentSaid, errors };
}

test('CP9: answering a question with Enter in its text box leaves the chat updating', { timeout: 90000 }, async (t) => {
  const { pane, page, send, agentSaid, errors } = await setup(t, 'cp9');
  await send('ask-text');
  const box = pane.locator('[data-question] input[name="f0"]');
  await box.waitFor({ timeout: 15000 });
  // Focus stays in the box as the answer goes; the window then repaints with the question gone.
  await box.click(); await page.keyboard.type('Saturn'); await page.keyboard.press('Enter');
  await until(() => agentSaid('ask:{"action":"accept","content":{"name":"Saturn"}}'), 'the answer reached the agent');
  await until(async () => (await pane.locator('[data-question]').count()) === 0, 'the question card went');
  // The next turn still shows: before the fix the throw ended the window's event loop, so nothing after it did.
  await send('after');
  await pane.locator('.hist', { hasText: 'echo:after' }).waitFor({ timeout: 15000 });
  assert.deepEqual(errors.filter((e) => /reading 'focus'/.test(e)), []);
  console.log('PASS CP9: Enter in a question\'s text box answered it, the chat kept updating and nothing threw');
});

// CP1 and CP8, both agents. The fake's tool calls take 10 s here (slow-tools), so a message sent during one is held.
const steers = (instance) => readFile(path.join(instance.workspace, 'steers.log'), 'utf8').catch(() => '');
const started = (instance, id, tool) => until(async () => (await said(instance, id, 'update')).some((e) => e.data.toolCallId === tool), tool + ' started');
const users = async (instance, id) => (await said(instance, id, 'user')).map((e) => e.data.text);
for (const provider of ['claude', 'codex']) {
  test('CP1 ' + provider + ': Enter during a tool call holds the message, and it goes into the turn once, when that call ends', { timeout: 120000 }, async (t) => {
    const { instance, id, pane, send, agentSaid } = await setup(t, 'cp1-steer-' + provider, { provider, files: ['slow-tools'] });
    await send('tools 1');
    await started(instance, id, 'tool-1');
    await pane.locator('[data-when="steer"]').waitFor({ timeout: 5000 }); // the chip shows while the agent works
    await send('mid');
    await pane.locator('.queue [data-held]', { hasText: 'After this step: mid' }).waitFor({ timeout: 5000 });
    await until(() => agentSaid('got:mid'), 'mid reached the agent', 20000);
    await until(() => agentSaid('tools done'), 'the turn went on', 10000);
    const all = await events(instance, id), at = (f) => all.findIndex(f);
    const held = at((e) => e.type === 'held'), done = at((e) => e.data.toolCallId === 'tool-1' && e.data.status === 'completed'), user = at((e) => e.type === 'user' && e.data.text === 'mid');
    assert.ok(held >= 0 && held < done && done < user, 'held while the tool call ran, steered after it ended');
    assert.deepEqual([all[user].data.steered, all[user].data.held, all[held].data.when], [true, [all[held].data.id], 'steer']);
    assert.equal(await steers(instance), 'mid\n', 'exactly one steer');
    await pane.locator('.queue [data-held]').first().waitFor({ state: 'detached', timeout: 5000 }); // the window drops it on its next poll
    console.log('PASS CP1 ' + provider + ': a message sent during a tool call waited for it to end, then went into the turn once');
  });

  test('CP1 ' + provider + ': when the turn ends first, a held message and a queued one (Tab) go as the next prompt; nothing is steered', { timeout: 120000 }, async (t) => {
    const { instance, id, pane, page, type, send, agentSaid } = await setup(t, 'cp1-end-' + provider, { provider, files: ['slow-tools'] });
    await send('tool-open');
    await started(instance, id, 'tool-1');
    await send('mid');
    await type('later'); await page.keyboard.press('Tab');
    await pane.locator('.queue [data-held]', { hasText: 'Queued: later' }).waitFor({ timeout: 5000 });
    assert.deepEqual(await pane.locator('.queue [data-held] span').allInnerTexts(), ['After this step: mid', 'Queued: later']);
    await until(() => agentSaid('echo:mid\n\nlater'), 'both went as one prompt after the turn', 25000);
    await pane.locator('.queue [data-held]').first().waitFor({ state: 'detached', timeout: 5000 }); // the window drops them on its next poll
    assert.deepEqual([await users(instance, id), await steers(instance), await pane.locator('.queue [data-held]').count()], [['hello', 'tool-open', 'mid\n\nlater'], '', 0]);
    console.log('PASS CP1 ' + provider + ': the turn ended with its tool call open; the held and the queued message went as one prompt, held first, no steer');
  });

  test('CP8 ' + provider + ': a message held past the turn\'s last step still lands, and the chat stops showing working', { timeout: 120000 }, async (t) => {
    const { instance, id, pane, send, agentSaid } = await setup(t, 'cp8-' + provider, { provider, files: ['slow-tools'] });
    await send('tool-last');
    await started(instance, id, 'tool-1');
    await send('mid');
    await pane.locator('.queue [data-held]', { hasText: 'mid' }).waitFor({ timeout: 5000 });
    // The steer reaches the agent just after its turn ended. Claude refuses it (promptRequired), so it goes as a prompt;
    // Codex takes it into a turn of its own that reports no end, which P9 takes as ended after 10 s of quiet.
    if (provider === 'codex') {
      await until(() => agentSaid('got:mid'), 'Codex took mid into a turn of its own', 20000);
      await until(async () => (await said(instance, id, 'turn-end')).some((e) => e.data.unprompted), 'that turn ended after 10 s of quiet', 20000);
    } else await until(() => agentSaid('echo:mid'), 'refused as a steer, mid went as the next prompt', 20000);
    await until(async () => (await pane.locator('.working').count()) === 0, 'the chat no longer shows working', 15000);
    await pane.locator('.queue [data-held]').first().waitFor({ state: 'detached', timeout: 5000 }); // the window drops it on its next poll
    console.log('PASS CP8 ' + provider + ': a steer that crossed the turn\'s end landed and the chat went idle');
  });

  test('CP1 ' + provider + ': the x takes a held message back into the box; Esc cancels the turn and gives back the rest', { timeout: 120000 }, async (t) => {
    const { instance, id, pane, page, send } = await setup(t, 'cp1-back-' + provider, { provider, files: ['slow-tools'] });
    const box = pane.locator('.composer textarea'), rows = pane.locator('.queue [data-held]');
    await send('tools 1');
    await started(instance, id, 'tool-1');
    await send('one'); await send('two');
    await until(async () => (await rows.count()) === 2, 'both held', 5000);
    await rows.filter({ hasText: 'one' }).locator('[data-unhold]:not([data-now])').click();
    await until(async () => (await box.inputValue()) === 'one', 'one back in the box', 5000);
    await box.click(); await page.keyboard.press('Escape');
    await until(async () => (await box.inputValue()) === 'two\none', 'two back in the box after the cancel', 10000);
    assert.deepEqual([await users(instance, id), await steers(instance), await rows.count(), (await said(instance, id, 'turn-end')).at(-1).data.stopReason],
      [['hello', 'tools 1'], '', 0, 'cancelled']);
    console.log('PASS CP1 ' + provider + ': the x and Esc each put the held text back in the box and sent nothing');
  });
}

// CP7: Codex's turn of its own (CP8) is one the daemon has no handle on, so a cancel answers 409 no-turn. Claude's
// unprompted work keeps sending updates, and each shows it working again, so Codex's is the case to prove.
test('CP7: Esc on a turn the daemon has no handle on leaves the chat idle, with no error', { timeout: 120000 }, async (t) => {
  const { instance, id, page, pane, send, agentSaid } = await setup(t, 'cp7', { provider: 'codex', files: ['slow-tools'] });
  await send('tool-last');
  await started(instance, id, 'tool-1');
  await send('mid');
  await until(() => agentSaid('got:mid'), 'Codex took mid into a turn of its own', 20000);
  await pane.locator('.working').waitFor({ timeout: 5000 });
  await pane.locator('.composer textarea').click(); await page.keyboard.press('Escape');
  await until(async () => (await pane.locator('.working').count()) === 0, 'idle well before the 10 s quiet', 4000);
  assert.equal(await page.locator('.toast', { hasText: 'no-turn' }).count(), 0);
  console.log('PASS CP7: Esc with no daemon turn left the chat idle and showed no error');
});

// O-702 (desktop said Steer and Queue, the phone Steer and Interrupt): the desktop chip shows the
// phone card's three words in its order, each with the phone's title, and its Interrupt stops the turn and sends the text
// as the next prompt, as Ctrl Enter does. The phone card is read from phone.astro, so a word changed on one screen fails here.
test('CP11: the chip shows Steer, Queue, Interrupt as the phone does; Interrupt stops the turn and sends', { timeout: 120000 }, async (t) => {
  const { instance, id, pane, type, agentSaid } = await setup(t, 'cp11', { files: ['slow-tools'] });
  const card = (await readFile(path.join(root, 'apps/web/src/pages/phone.astro'), 'utf8')).match(/<div id="midTurn"[^]*?<\/div>/)[0];
  const phone = [...card.matchAll(/<button [^>]*data-when="(\w+)" title="([^"]+)">(\w+)<\/button>/g)].map(([, when, title, word]) => [word, when, title]);
  await pane.locator('.composer textarea').click(); await type('tools 1'); await pane.page().keyboard.press('Enter');
  await started(instance, id, 'tool-1');
  const chip = pane.locator('.hint [data-when]');
  await chip.first().waitFor({ timeout: 5000 });
  const desktop = await chip.evaluateAll((all) => all.map((b) => [b.firstChild.textContent.trim(), b.dataset.when, b.title]));
  assert.equal(phone.length, 3, 'the phone card has three buttons');
  assert.deepEqual(desktop, phone, 'same words, order and titles on both screens');
  await type('now');
  await pane.locator('.hint [data-when="now"]').click();
  await until(() => agentSaid('echo:now'), 'Interrupt sent the text as the next prompt', 25000);
  assert.deepEqual([await users(instance, id), await steers(instance)], [['hello', 'tools 1', 'now'], '']);
  assert.ok((await said(instance, id, 'update')).every((e) => !(e.data.toolCallId === 'tool-1' && e.data.status === 'completed')), 'tool-1 never finished: the turn was stopped');
  console.log('PASS CP11: the desktop chip matched the phone card, and Interrupt stopped the turn and sent the text');
});

// O-702 review: the chip used to shrink and clip, so in a narrow pane its right end (Interrupt, Cancel) was cut off. In the
// narrowest pane P9 allows (two chats in a 760 px window, the split bar at its 280 px floor), mid-turn, every chip button
// is whole inside the pane and is what a click at its middle hits; Interrupt there stops the turn and sends.
test('CP12: at the narrowest split pane, mid-turn, Steer, Queue, Interrupt and Cancel all show whole and Interrupt works', { timeout: 150000 }, async (t) => {
  const { app, instance, id, page, pane, type, send, agentSaid } = await setup(t, 'cp12', { files: ['slow-tools'] });
  const second = (await call(instance, '/chat', 'POST', { provider: 'codex' })).conversation;
  await page.locator('#nav .row[data-chat="' + second + '"]').waitFor({ timeout: 10000 });
  // A new chat takes Chat Focus, so the first one is opened again; Split then puts it first (left) and the new one beside it.
  await page.locator('#nav .row[data-chat="' + id + '"]').click();
  await pane.locator('[data-tool=split]').click({ timeout: 10000 });
  await page.locator('#chats[data-split="true"] .pane').nth(1).waitFor({ timeout: 10000 });
  const order = await page.locator('#chats > .pane[data-id]').evaluateAll((l) => l.map((x) => x.dataset.id));
  assert.deepEqual(order, [id, second], 'Split shows the busy chat on the left');
  await app.evaluate(({ BrowserWindow }) => { const w = BrowserWindow.getAllWindows()[0]; w.unmaximize(); w.setContentSize(760, 600); });
  await page.waitForFunction(() => innerWidth <= 800, null, { timeout: 5000 });
  await page.evaluate(() => document.querySelector('#chats').style.setProperty('--split-l', '280px'));
  await send('tools 1');
  await started(instance, id, 'tool-1');
  await pane.locator('.hint [data-when="now"]').waitFor({ timeout: 5000 });
  await page.waitForTimeout(300); // one frame for the layout after the chip appears
  const fit = await pane.evaluate((p) => {
    const pr = p.getBoundingClientRect(), inside = (r) => r.width > 0 && r.left >= pr.left - 0.5 && r.right <= pr.right + 0.5 && r.top >= pr.top - 0.5 && r.bottom <= pr.bottom + 0.5;
    const hit = (b) => { const r = b.getBoundingClientRect(), at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && b.contains(at); };
    const buttons = [...p.querySelectorAll('.composer .hint button')].map((b) => [b.firstChild.textContent.trim(), inside(b.getBoundingClientRect()), hit(b)]);
    const send = p.querySelector('.composer .send').getBoundingClientRect();
    return { width: Math.round(pr.width), buttons, sendIn: inside(send) };
  });
  const png = await page.screenshot({ type: 'png' });
  if (process.env.P9_EVIDENCE) await writeFile(path.join(process.env.P9_EVIDENCE, 'cp12-narrow-chip.png'), png); else console.log('P9_SHOT cp12-narrow-chip ' + png.toString('base64'));
  assert.ok(fit.width <= 300, 'the pane is at the narrowest: ' + JSON.stringify(fit));
  assert.deepEqual(fit.buttons, [['Steer', true, true], ['Queue', true, true], ['Interrupt', true, true], ['Cancel', true, true]], JSON.stringify(fit));
  assert.equal(fit.sendIn, true, 'the send arrow stays in the pane');
  await type('now');
  await pane.locator('.hint [data-when="now"]').click();
  await until(() => agentSaid('echo:now'), 'Interrupt in the narrow pane sent the text as the next prompt', 25000);
  assert.deepEqual([await users(instance, id), await steers(instance)], [['hello', 'tools 1', 'now'], '']);
  console.log('PASS CP12: at ' + fit.width + ' px all four chip buttons showed whole and Interrupt stopped the turn and sent');
});

// O234: in a ~1270 px window, mid-turn, the send arrow wrapped to its own line under the pills. The chip gives way (its
// buttons wrap among themselves) so the arrow stays on the pills' row at every width; each button stays whole.
test('CP13: mid-turn, the send arrow stays on the pills row from a 1270 px window down to 800 px', { timeout: 150000 }, async (t) => {
  const { app, instance, id, page, pane, send } = await setup(t, 'cp13', { files: ['slow-tools'] });
  await send('tools 1');
  await started(instance, id, 'tool-1');
  await pane.locator('.hint [data-when="now"]').waitFor({ timeout: 5000 });
  const seen = [];
  for (const width of [1270, 1100, 960, 800]) {
    await app.evaluate(({ BrowserWindow }, w) => { const win = BrowserWindow.getAllWindows()[0]; win.unmaximize(); win.setContentSize(w, 800); }, width);
    await page.waitForFunction((w) => innerWidth === w, width, { timeout: 5000 });
    await page.waitForTimeout(300); // one frame for the layout after the resize
    seen.push(await pane.evaluate((p, w) => {
      const pr = p.getBoundingClientRect(), r = (s) => p.querySelector(s).getBoundingClientRect(), mid = (b) => b.top + b.height / 2;
      const inside = (b) => b.width > 0 && b.left >= pr.left - 0.5 && b.right <= pr.right + 0.5;
      const pill = r('.composer .bar .pill'), arrow = r('.composer .send');
      return { width: w, sameRow: Math.abs(mid(arrow) - mid(pill)) <= 1, top: [Math.round(pill.top), Math.round(arrow.top)],
        whole: [...p.querySelectorAll('.composer .hint button, .composer .send')].every((b) => inside(b.getBoundingClientRect())) };
    }, width));
    if (width === 1270 || width === 800) {
      const png = await page.screenshot({ type: 'png' });
      if (process.env.P9_EVIDENCE) await writeFile(path.join(process.env.P9_EVIDENCE, 'cp13-' + width + '.png'), png); else console.log('P9_SHOT cp13-' + width + ' ' + png.toString('base64'));
    }
  }
  assert.deepEqual(seen.map(({ width, sameRow, whole }) => ({ width, sameRow, whole })), [1270, 1100, 960, 800].map((width) => ({ width, sameRow: true, whole: true })), JSON.stringify(seen));
  console.log('PASS CP13: the send arrow stayed on the pills row and every chip button stayed whole: ' + JSON.stringify(seen));
});

// CP2, CP4, CP5: each check gathers what it saw into one object, so a failure shows every part that broke.
const height = (l) => l.evaluate((n) => n.getBoundingClientRect().height);
test('CP2: the box grows with its text to twice its height, then scrolls', { timeout: 90000 }, async (t) => {
  const { page, pane, type } = await setup(t, 'cp2');
  const box = pane.locator('.composer textarea');
  await type('one line'); const one = await height(box);
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+Enter');
  const five = await height(box);
  for (let i = 0; i < 8; i++) await page.keyboard.press('Shift+Enter');
  const tall = await height(box);
  assert.deepEqual({ grew: five > one, twice: Math.abs(tall - 2 * one) <= 2, scrolls: await box.evaluate((b) => b.scrollHeight > b.clientHeight) },
    { grew: true, twice: true, scrolls: true }, 'heights ' + [one, five, tall].join(', '));
  console.log('PASS CP2: the box went ' + one + ', ' + five + ', ' + tall + 'px for 1, 5 and 13 lines, then scrolled');
});

test('CP4: an edit shows as a line diff, and its long lines wrap', { timeout: 90000 }, async (t) => {
  const { pane, send, agentSaid } = await setup(t, 'cp4');
  await send('diff and code');
  await until(() => agentSaid('Run this:\n\n```sh\nnpm test\n```'), 'the reply');
  const tool = pane.locator('details.tool', { hasText: 'Edit notes.md' }), diff = tool.locator('.diff');
  await tool.locator('summary').click();
  // The one changed line, three unchanged lines either side, and the cut-off rest as one line.
  assert.deepEqual({
    rows: (await diff.locator('div').allInnerTexts()).map((r) => r.trim()),
    wraps: await height(diff.locator('.add')) > 2 * await height(diff.locator('.del')),
    sideways: await diff.evaluate((d) => d.scrollWidth > d.clientWidth),
  }, { rows: ['two', 'three', 'four', '− five', '+ FIVE' + ' long'.repeat(60), 'six', 'seven', 'eight', '⋯'], wraps: true, sideways: false });
  console.log('PASS CP4: a one-line edit showed as 9 rows (3 unchanged either side, the rest cut), its long line wrapped');
});
