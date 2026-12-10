import test from 'node:test';
import assert from 'node:assert/strict';
import { setup, said, until } from './composer-setup.mjs';
import { ESC_FRESH } from '../apps/web/src/composer.mjs';

// Escape in the chat box stopped turns with nobody at the window. Escape with no key or pointer press in the last
// few seconds now asks for a second one, and a stop by Escape says so in the chat and on its turn-end.
test('O405: Escape with no recent act asks again; the second stops the turn and says Stopped by Escape', { timeout: 120000 }, async (t) => {
  const { instance, id, page, pane, send } = await setup(t, 'o405-esc');
  await send('slow');
  await pane.locator('.working').waitFor({ timeout: 10000 });
  await page.waitForTimeout(ESC_FRESH + 500); // nobody touched the window since the send
  await page.keyboard.press('Escape');
  await pane.locator('[data-box-say]', { hasText: 'Press Esc again' }).waitFor({ timeout: 5000 });
  await page.waitForTimeout(1000);
  assert.equal((await said(instance, id, 'turn-end')).filter((e) => e.data.stopReason === 'cancelled').length, 0, 'a lone Escape with no recent act stopped the turn');
  await page.keyboard.press('Escape');
  await until(async () => (await said(instance, id, 'turn-end')).some((e) => e.data.stopReason === 'cancelled' && e.data.reason === 'escape-key'), 'the turn ended with reason escape-key', 10000);
  await pane.getByText('Stopped by Escape.').waitFor({ timeout: 10000 });
  assert.equal(await pane.locator('[data-box-say]', { hasText: 'Press Esc again' }).count(), 0, 'the ask for a second Escape stayed after the stop');
  console.log('PASS O405: a lone stale Escape asked again; the second stopped the turn and the chat said Stopped by Escape');
});

// A chat opened as a dialog (Chat focus off) sits in an open <dialog>: that dialog is not a popup over the box, so a meant
// Escape still stops. The ask for a second Escape goes when the turn ends any other way.
test('O405: in a chat opened as a dialog, a meant Escape stops the turn, and a Stop button clears the ask', { timeout: 120000 }, async (t) => {
  const { instance, id, page, pane, send } = await setup(t, 'o405-esc-modal', { settings: { zoom: 1, closeOnSend: false, focus: { chat: false, dev: false, mission: true }, name: '' } });
  await page.locator('dialog[open] .pane[data-id="' + id + '"]').waitFor({ timeout: 10000 });
  const stops = async () => (await said(instance, id, 'turn-end')).filter((e) => e.data.stopReason === 'cancelled').map((e) => e.data.reason);
  await send('slow');
  await pane.locator('.working').waitFor({ timeout: 10000 });
  await page.waitForTimeout(ESC_FRESH + 500);
  await page.keyboard.press('Escape');
  await pane.locator('[data-box-say]', { hasText: 'Press Esc again' }).waitFor({ timeout: 5000 });
  assert.equal(await page.locator('dialog[open] .pane[data-id="' + id + '"]').count(), 1, 'the stale Escape closed the chat dialog');
  await pane.locator('[data-cancel]').click();
  await until(async () => (await stops()).includes('stop-button'), 'the Stop button cancel ended the turn', 10000);
  await pane.getByText('Stopped with the Stop button.').waitFor({ timeout: 10000 });
  await until(async () => !(await pane.locator('[data-box-say]', { hasText: 'Press Esc again' }).count()), 'the ask for a second Escape went when the turn ended', 5000);
  await send('slow');
  await pane.locator('.working').waitFor({ timeout: 10000 });
  await page.keyboard.press('Escape'); // the typing and Enter just before are the recent act
  await until(async () => (await stops()).includes('escape-key'), 'a meant Escape in the chat dialog stopped the turn', 10000);
  console.log('PASS O405: in a dialog chat the Stop button cleared the Escape ask, and a meant Escape stopped the turn');
});
