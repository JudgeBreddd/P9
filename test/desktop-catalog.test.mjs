// CAT-1i: the desktop's agent checks and the install scripts read the agent catalog (apps/server/agents.mjs) instead of
// naming claude and codex. With the catalog's two agents nothing changes; the electron tests in agent-setup pin the
// IPC refusals, these pin that the names come from the catalog.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import * as catalog from '../apps/server/agents.mjs';

const { CATALOG, AGENT_IDS } = catalog;
import { root } from './helpers.mjs';

const LITERAL = /['"`](claude|codex)['"`]/;

test('CAT-1i: the desktop and the install scripts name no agent; they read the catalog', async () => {
  const read = (file) => readFile(path.join(root, file), 'utf8');
  for (const file of ['apps/desktop/main.mjs', 'scripts/bare-machine.sh']) {
    const hits = (await read(file)).split('\n').map((line, i) => [i + 1, line]).filter(([, line]) => LITERAL.test(line) && !/^\s*\/\//.test(line));
    assert.deepEqual(hits, [], file + ' names an agent instead of reading the catalog');
  }
  const main = await read('apps/desktop/main.mjs');
  assert.match(main, /import \{[^}]*\bAGENT_IDS\b[^}]*\} from '\.\.\/server\/agents\.mjs';/, 'the desktop imports the catalog');
  assert.match(main, /SIGN_IN_KIND\[name\] === 'device-code'/, 'the one-time code is shown for a device-code agent, not for a named one');
  assert.match(await read('scripts/bare-machine.sh'), /from '\.\/apps\/server\/agents\.mjs';/);
  // R2-1 (#452): a packaged app that imports agents.mjs must ship it.
  assert.ok(JSON.parse(await read('package.json')).build.files.includes('apps/server/agents.mjs'), 'build.files lists agents.mjs');
});
