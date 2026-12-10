import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { _electron } from '@playwright/test';
import { closeApp } from './helpers.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

// Pets of agents beyond the settings file's own shape live in p9-pets.json beside it. A missing, broken or crafted side file
// adds nothing it should not, and never costs the settings file: no reset to defaults.
test('settings: a missing or broken p9-pets.json loads the settings file as it is, with no other agent\'s pet', { timeout: 120000 }, async (t) => {
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-side-pets-'));
  t.after(() => rm(profile, { recursive: true, force: true }));
  const side = path.join(profile, 'p9-pets.json');
  const env = { ...process.env, P9_SAMPLE_DATA: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const withApp = async (run) => {
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    try { return await run(await app.firstWindow({ timeout: 20000 })); } finally { await closeApp(app); }
  };
  const settings = (page) => page.evaluate(() => window.p9.getSettings());
  // Saved once: zoom and Claude's pet in the settings file, AGY's in the side file.
  await withApp(async (page) => {
    const s = await settings(page);
    await page.evaluate((next) => window.p9.setSettings(next), { ...s, zoom: 1.25, pet: { ...s.pet, chat: { ...s.pet.chat, claude: 'x-pet', agy: 'y-pet' } } });
  });
  assert.deepEqual(JSON.parse(await readFile(side, 'utf8')), { chat: { agy: 'y-pet' } });
  const kept = (s, why) => {
    assert.equal(s.zoom, 1.25, why + ': not reset to defaults');
    assert.equal(s.pet.chat.claude, 'x-pet', why + ': Claude\'s pet from the settings file');
  };
  await rm(side);
  let s = await withApp(settings);
  kept(s, 'missing');
  assert.equal(s.pet.chat.agy ?? null, null, 'missing: no AGY pet');
  await writeFile(side, '{ broken');
  s = await withApp(settings);
  kept(s, 'broken JSON');
  assert.equal(s.pet.chat.agy ?? null, null, 'broken JSON: no AGY pet');
  // Crafted: a key the settings file owns is not overridden, a bad name and wrong shapes add nothing, a good name is read.
  await writeFile(side, JSON.stringify({ chat: { claude: 'z-pet', agy: 'y-pet' }, dev: { agy: '../x' }, mission: 'x' }));
  s = await withApp(settings);
  kept(s, 'crafted');
  assert.equal(s.pet.chat.agy, 'y-pet', 'a good AGY pet is read');
  assert.equal(s.pet.dev.agy ?? null, null, 'a bad name is dropped');
  assert.equal(s.pet.mission.agy ?? null, null, 'a wrong shape adds nothing');
});
