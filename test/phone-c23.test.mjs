import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import os from 'node:os';
import { mkdtemp, writeFile } from 'node:fs/promises';
import { claudeWindow } from '../apps/server/limits.mjs';

test('P5: the Claude context window is the auto-compact window when one is set (env first, then settings.json), else none', { timeout: 10000 }, async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-c23-window-'));
  assert.equal(await claudeWindow(dir, {}), null, 'no settings file');
  await writeFile(path.join(dir, 'settings.json'), JSON.stringify({ env: { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '200000' } }));
  assert.equal(await claudeWindow(dir, {}), 200000);
  assert.equal(await claudeWindow(dir, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: '150000' }), 150000, 'the environment wins');
  assert.equal(await claudeWindow(dir, { CLAUDE_CODE_AUTO_COMPACT_WINDOW: 'lots' }), 200000, 'a bad env value falls back');
  await writeFile(path.join(dir, 'settings.json'), '{not json');
  assert.equal(await claudeWindow(dir, {}), null);
});
