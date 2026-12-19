// Fable review finding 1, in the running app: the saved folder was not there when the daemon started (an unplugged drive),
// so it runs on the default folder. /next's status line names both, from main's p9:get-status reply. Before F10 and
// O12: this replaces two text checks of main.mjs and shell-start.ts (release-install.test.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, realpath } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root, versionSeen } from './helpers.mjs';

test('a saved workspace not there at start: the window says so and names the folder in use', { timeout: 90000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async (paths) => { paths.workspace = path.join(paths.directory, 'drive', 'work'); return {}; });
  const fallback = await realpath(path.join(instance.directory, process.platform === 'win32' ? 'P9' : 'work'));
  const profile = await mkdtemp(path.join(os.tmpdir(), 'p9-saved-ws-'));
  await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const label = page.locator('[data-slot="daemon-status"]');
  const said = 'Workspace folder not found: ' + instance.workspace + '. Using ' + fallback + ' for now';
  await page.waitForFunction((said) => document.querySelector('[data-slot="daemon-status"]')?.textContent === said, said, { timeout: 30000 })
    .catch(async () => assert.fail('status line: ' + JSON.stringify(await label.textContent())));
  assert.match(await label.getAttribute('title'), new RegExp('^P9 goes back to ' + instance.workspace.replace(/[\\^$.*+?()[\]{}|]/g, '\\$&') + ' the next time'));
  console.log('PASS saved workspace missing at start: the window names it and the default folder in use');
});
