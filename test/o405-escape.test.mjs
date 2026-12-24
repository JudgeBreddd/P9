import test from 'node:test';
import assert from 'node:assert/strict';
import { setupNext as setup, said, until } from './composer-setup.mjs';
import { ESC_FRESH } from '../apps/web/src/composer.mjs';

// Escape in the chat box stopped turns with nobody at the window. Escape with no key or pointer press in the last
// few seconds now asks for a second one, and a stop by Escape says so in the chat and on its turn-end; the Stop button's
// stop says that instead, and clears an ask for a second Escape. /next, the real daemon and the fake agent.
test('O405: Escape with no recent act asks again; the second stops the turn and says Stopped by Escape; Stop says its own', { timeout: 120000 }, async (t) => {
  const { instance, id, page, send } = await setup(t, 'o405-esc');
  const stops = async () => (await said(instance, id, 'turn-end')).filter((e) => e.data.stopReason === 'cancelled').map((e) => e.data.reason);
  const ask = page.getByText('Press Esc again to stop this turn.');
  const working = page.locator('[data-slot="agent-ind"]');
  const stepBack = (ms) => page.evaluate((ms) => { const wall = Date.now.bind(Date); Date.now = () => wall() - ms; }, ms);
  await send('slow');
  await working.waitFor({ timeout: 10000 });
  await page.waitForTimeout(ESC_FRESH + 500); // nobody touched the window since the send
  await stepBack(1200); // O612: the wall clock is set back; the send is no more recent for it
  await page.keyboard.press('Escape');
  await ask.waitFor({ timeout: 5000 });
  await page.waitForTimeout(1000);
  assert.deepEqual(await stops(), [], 'a lone Escape with no recent act stopped the turn');
  await page.keyboard.press('Escape');
  await until(async () => (await stops()).includes('escape-key'), 'the turn ended with reason escape-key', 10000);
  await page.getByText('Stopped by Escape.').waitFor({ timeout: 10000 });
  assert.equal(await ask.count(), 0, 'the ask for a second Escape stayed after the stop');
  // A stale Escape asks; the Stop button then stops, says so, and the ask goes.
  await send('slow');
  await working.waitFor({ timeout: 10000 });
  await page.waitForTimeout(ESC_FRESH + 500);
  await stepBack(10000); // O612: further back than both windows, so neither Escape nor Stop may read the send as just now
  await page.keyboard.press('Escape');
  await ask.waitFor({ timeout: 5000 });
  await page.getByRole('button', { name: 'Stop', exact: true }).click();
  await until(async () => (await stops()).includes('next-stop'), 'the Stop button ended the turn', 10000);
  await page.getByText('Stopped with the Stop button.').waitFor({ timeout: 10000 });
  await until(async () => (await ask.count()) === 0, 'the ask for a second Escape went when the turn ended', 5000);
});
