import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { nextThemes, OUT } from '../scripts/next-themes.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));
test('/next themes: next-themes.css is what the pinned DUWOP files give, colour tokens only, every offered theme in it', async () => {
  const css = await readFile(root + OUT, 'utf8');
  assert.equal(css, await nextThemes(), 'run node scripts/next-themes.mjs');
  for (const [, name] of css.matchAll(/^\s*(--[a-z0-9-]+):/gm)) assert.doesNotMatch(name, /^--(radius|font|app-|display|lift)/, name);
  assert.doesNotMatch(css, /:not\(\.dark\)|\[data-amoled\]\s*\{/, 'no light look and no AMOLED rule');
  for (const id of ['duskwood', 'midnight', 'night-drive', 'event-horizon-prime', 'aphrodite-blue', 'aphrodite-charcoal', 'p9-event-horizon-azure', 'olympus', 'hades'])
    assert.match(css, new RegExp(`\\.dark[^{]*\\[data-theme="${id}"\\]`), id);
});
