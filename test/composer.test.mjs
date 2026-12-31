// The chat composer and chat pane on /next, against the real daemon and the fake agent: answering a question, held and
// queued messages, Esc on a turn the daemon has no handle on, the box's growth and the edit diff. Real Electron.
// Elsewhere (stubbed bridges): Steer, Queue and Interrupt each going as its kind, and their place and keys in the box
// (next-live's mid-turn tests); Take back, Drop, Send now, the queued line and Esc asking again (next-live's waiting
// message test); the chip whole in the narrowest split pane (next-split-view).
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { events, said, until, setupNext as setup, users, height } from './composer-setup.mjs';

const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
const waiting = (page) => page.getByRole('button', { name: 'Drop it' }); // one per message waiting on the turn

describe('the composer on a real daemon', { concurrency: 3 }, () => {
test('CP9: answering a question with Enter in its text box leaves the chat updating', { timeout: 90000 }, async (t) => {
  const { page, send, agentSaid, errors } = await setup(t, 'cp9');
  await send('ask-text');
  const card = page.locator('[data-slot="question-form"]'), field = card.getByRole('textbox').first();
  await field.waitFor({ timeout: 15000 });
  await field.click(); await page.keyboard.type('Saturn'); await page.keyboard.press('Enter');
  await until(() => agentSaid('ask:{"action":"accept","content":{"name":"Saturn"}}'), 'the answer reached the agent');
  await card.waitFor({ state: 'detached', timeout: 15000 });
  await send('after');
  await page.getByText('echo:after', { exact: true }).waitFor({ timeout: 15000 });
  assert.deepEqual(errors, []);
});

// The fake's tool calls take 10 s here (slow-tools), so a message sent during one is held.
const steers = (instance) => readFile(path.join(instance.workspace, 'steers.log'), 'utf8').catch(() => '');
const started = (instance, id, tool) => until(async () => (await said(instance, id, 'update')).some((e) => e.data.toolCallId === tool), tool + ' started');
for (const provider of ['claude', 'codex']) {
  test('CP1 ' + provider + ': Enter during a tool call holds the message, and it goes into the turn once, when that call ends', { timeout: 120000 }, async (t) => {
    const { instance, id, page, send, agentSaid } = await setup(t, 'cp1-steer-' + provider, { provider, files: ['slow-tools'] });
    await send('tools 1');
    await started(instance, id, 'tool-1');
    await page.getByRole('group', { name: 'Send while the agent works' }).waitFor({ state: 'detached', timeout: 1000 }).catch(() => {});
    await send('mid');
    await waiting(page).first().waitFor({ timeout: 5000 });
    if (provider === 'claude') await shot(page, 'cp1-held');
    await page.getByText('Running 1 step', { exact: true }).waitFor({ timeout: 5000 }); // one step: no "1 steps"
    await until(() => agentSaid('got:mid'), 'mid reached the agent', 20000);
    await until(() => agentSaid('tools done'), 'the turn went on', 10000);
    const all = await events(instance, id), at = (f) => all.findIndex(f);
    const held = at((e) => e.type === 'held'), done = at((e) => e.data.toolCallId === 'tool-1' && e.data.status === 'completed'), user = at((e) => e.type === 'user' && e.data.text === 'mid');
    assert.ok(held >= 0 && held < done && done < user, 'held while the tool call ran, steered after it ended');
    assert.deepEqual([all[user].data.steered, all[user].data.held, all[held].data.when], [true, [all[held].data.id], 'steer']);
    assert.equal(await steers(instance), 'mid\n', 'exactly one steer');
    await waiting(page).first().waitFor({ state: 'detached', timeout: 5000 });
  });

  test('CP1 ' + provider + ': when the turn ends first, a held message and a queued one (Tab) go as the next prompt; nothing is steered', { timeout: 120000 }, async (t) => {
    const { instance, id, page, type, send, agentSaid } = await setup(t, 'cp1-end-' + provider, { provider, files: ['slow-tools'] });
    await send('tool-open');
    await started(instance, id, 'tool-1');
    await send('mid');
    await type('later'); await page.keyboard.press('Tab');
    await until(async () => (await waiting(page).count()) === 2, 'both wait', 5000);
    assert.match(await page.locator('[data-slot="queued-status"]').innerText(), /^2 queued/);
    await until(() => agentSaid('echo:mid\n\nlater'), 'both went as one prompt after the turn', 25000);
    await waiting(page).first().waitFor({ state: 'detached', timeout: 5000 });
    assert.deepEqual([await users(instance, id), await steers(instance), await page.locator('[data-slot="queued-status"]').count()], [['hello', 'tool-open', 'mid\n\nlater'], '', 0]);
  });

  test('CP8 ' + provider + ': a message held past the turn\'s last step still lands, and the chat stops showing working', { timeout: 120000 }, async (t) => {
    const { instance, id, page, send, agentSaid } = await setup(t, 'cp8-' + provider, { provider, files: ['slow-tools'] });
    await send('tool-last');
    await started(instance, id, 'tool-1');
    await send('mid');
    await waiting(page).first().waitFor({ timeout: 5000 });
    // The steer reaches the agent just after its turn ended. Claude refuses it (promptRequired), so it goes as a prompt;
    // Codex takes it into a turn of its own that reports no end, which P9 takes as ended after 10 s of quiet.
    if (provider === 'codex') {
      await until(() => agentSaid('got:mid'), 'Codex took mid into a turn of its own', 20000);
      await until(async () => (await said(instance, id, 'turn-end')).some((e) => e.data.unprompted), 'that turn ended after 10 s of quiet', 20000);
    } else await until(() => agentSaid('echo:mid'), 'refused as a steer, mid went as the next prompt', 20000);
    await until(async () => (await page.locator('[data-slot="agent-ind"]').count()) === 0, 'the chat no longer shows working', 15000);
    await waiting(page).first().waitFor({ state: 'detached', timeout: 5000 });
  });

  test('CP1 ' + provider + ': Take back puts a held message in the box; Esc cancels the turn and gives back the rest', { timeout: 120000 }, async (t) => {
    const { instance, id, page, box, send } = await setup(t, 'cp1-back-' + provider, { provider, files: ['slow-tools'] });
    await send('tools 1');
    await started(instance, id, 'tool-1');
    await send('one'); await send('two');
    await until(async () => (await waiting(page).count()) === 2, 'both held', 5000);
    await page.getByRole('button', { name: 'Take it back into the box' }).first().click();
    await until(async () => (await box.inputValue()) === 'one', 'one back in the box', 5000);
    await box.click(); await page.keyboard.press('Escape');
    await until(async () => /two/.test(await box.inputValue()), 'two back in the box after the cancel', 10000);
    const back = await box.inputValue();
    assert.deepEqual([back.split(/\n+/).sort(), await users(instance, id), await steers(instance), await waiting(page).count(), (await said(instance, id, 'turn-end')).at(-1).data.stopReason],
      [['one', 'two'], ['hello', 'tools 1'], '', 0, 'cancelled'], 'the box: ' + JSON.stringify(back));
  });
}

// CP7: Codex's turn of its own (CP8) is one the daemon has no handle on, so a cancel answers 409 no-turn.
test('CP7: Esc on a turn the daemon has no handle on leaves the chat idle, with no error', { timeout: 120000 }, async (t) => {
  const { instance, id, page, box, send, agentSaid } = await setup(t, 'cp7', { provider: 'codex', files: ['slow-tools'] });
  await send('tool-last');
  await started(instance, id, 'tool-1');
  await send('mid');
  await until(() => agentSaid('got:mid'), 'Codex took mid into a turn of its own', 20000);
  await page.locator('[data-slot="agent-ind"]').waitFor({ timeout: 5000 });
  await box.click(); await page.keyboard.press('Escape');
  await until(async () => (await page.locator('[data-slot="agent-ind"]').count()) === 0, 'idle well before the 10 s quiet', 4000);
  assert.equal(await page.getByText(/no-turn/).count(), 0, 'no error shown');
});

test('CP2: the box grows with its text up to its cap, then scrolls', { timeout: 90000 }, async (t) => {
  const { page, box, type } = await setup(t, 'cp2');
  await type('one line'); const one = await height(box);
  for (let i = 0; i < 4; i++) await page.keyboard.press('Shift+Enter');
  const five = await height(box);
  for (let i = 0; i < 12; i++) await page.keyboard.press('Shift+Enter');
  const tall = await height(box), cap = await box.evaluate((b) => parseFloat(getComputedStyle(b).maxHeight));
  assert.deepEqual({ grew: five > one, capped: Math.abs(tall - cap) <= 1, scrolls: await box.evaluate((b) => b.scrollHeight > b.clientHeight) },
    { grew: true, capped: true, scrolls: true }, 'heights ' + [one, five, tall, cap].join(', '));
});

test('CP4: an edit shows as a line diff, and its long lines wrap', { timeout: 90000 }, async (t) => {
  const { page, send, agentSaid } = await setup(t, 'cp4');
  await send('diff and code');
  await until(() => agentSaid('Run this:\n\n```sh\nnpm test\n```'), 'the reply');
  await page.getByRole('button', { name: /Edit notes\.md/ }).first().click();
  const diff = page.locator('[data-slot="diff-view"]');
  await diff.waitFor({ timeout: 5000 });
  const rows = diff.locator(':scope > div'), texts = (await rows.allInnerTexts()).map((r) => r.trim());
  const add = rows.filter({ hasText: /^\+FIVE/ }), del = rows.filter({ hasText: /^-five$/ });
  await shot(page, 'cp4-diff');
  assert.deepEqual({
    changed: [texts.includes('-five'), texts.some((r) => r === '+FIVE' + ' long'.repeat(60))],
    wraps: await height(add) > 2 * await height(del),
    sideways: await diff.evaluate((d) => d.scrollWidth > d.clientWidth),
  }, { changed: [true, true], wraps: true, sideways: false }, 'rows: ' + JSON.stringify(texts.map((r) => r.slice(0, 20))));
});
});
