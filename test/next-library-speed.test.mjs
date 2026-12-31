// The Library page's one timed test. In a file of its own: test/shard.mjs runs it beside no other file, and a retry of it is short.
import test from 'node:test';
import assert from 'node:assert/strict';
import { uid, GARDEN, KITCHEN, project, macro, world, open } from './next-library-shared.mjs';

test('/next Library: a damaged macros file and one that does not answer say so and the rest show; 1,000 macros open in under a second', { timeout: 90000 }, async (t) => {
  const w = world(); w.damaged.add(GARDEN); w.hang.add(KITCHEN);
  const { page, lib, tab, row, opener, errors, shot, names } = await open(t, { w });
  await opener.click(); await tab('macros').click();
  await row('Water timer').waitFor(); await row('Sharpen').waitFor();
  await lib.locator('[data-slot="library-say"]').getByText(/^Garden: some entries in its macros file could not be read/).waitFor();
  await lib.getByText("Still reading Kitchen's macros.").waitFor(); await shot('damaged');
  const font = (el) => el.evaluate((x) => getComputedStyle(x).fontFamily);
  assert.equal(await font(lib), await font(page.locator('body')), 'the page is in another font than the app');
  w.damaged.clear(); w.hang.clear();
  w.projects = Array.from({ length: 20 }, (_, p) => project(uid(100 + p), 'Project ' + p));
  w.macros = Object.fromEntries(w.projects.map((p, i) => [p.id, Array.from({ length: 50 }, (_, n) => macro(uid(1000 + i * 50 + n), `Macro ${i}-${n}`))]));
  // The best of three fresh loads: a busy test machine slows one, a slow page slows all three.
  let ms = Infinity;
  for (let n = 0; n < 3 && ms >= 1000; n += 1) {
    await page.reload(); await opener.waitFor(); await page.evaluate(() => localStorage.setItem('p9-library-tab', 'projects'));
    await opener.click(); await row('Project 19').waitFor();
    ms = await page.evaluate(() => new Promise((done) => {
      const t0 = performance.now(); document.getElementById('ltab-macros').click();
      const look = () => (document.querySelectorAll('[data-slot="library-row"][data-kind="macro"]').length === 1000 ? done(performance.now() - t0) : performance.now() - t0 > 9000 ? done(Infinity) : requestAnimationFrame(look)); look();
    }));
    console.log(`1,000 macros drawn in ${Math.round(ms)} ms`);
  }
  assert.ok(ms < 1000, `1,000 macros took ${ms} ms`);
  assert.equal((await names()).at(-1), 'Macro 19-49');
  assert.deepEqual(errors, []);
});
