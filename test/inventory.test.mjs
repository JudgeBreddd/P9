import test from 'node:test';
import assert from 'node:assert/strict';
import { writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { mutationInventory } from '../scripts/gate.mjs';
import { fixture } from './helpers.mjs';

test('mutation inventory checks every supported source extension and refuses unknown extensions', async (t) => {
  for (const extension of ['.mjs', '.js', '.cjs', '.ts', '.tsx', '.py', '.sh']) {
    await t.test(extension, async () => {
      const { workspace } = await fixture();
      // Remove the data fixture from the inventory by using a fresh subdirectory.
      const { mkdir } = await import('node:fs/promises');
      const directory = path.join(workspace, 'source');
      await mkdir(directory);
      await writeFile(path.join(directory, 'README.md'), 'Allowed documentation');
      await mutationInventory(directory);
      await writeFile(path.join(directory, 'rogue' + extension), "import fs from 'node:fs'; fs.writeFileSync('target', 'changed');");
      // One run names every file, with its line and what to add once it is reviewed.
      await writeFile(path.join(directory, 'second' + extension), "\nimport fs from 'node:fs';");
      await assert.rejects(mutationInventory(directory), (error) => {
        const lines = error.message.split('\n');
        for (const name of ['rogue', 'second']) assert.equal(lines.filter((l) => l.includes(`: ${name}${extension}`)).length, 1, error.message);
        if (lines[0].startsWith('unreviewed-write-module: ')) {
          assert.ok(lines.some((l) => l.includes(`: second${extension}, line 2: `)), error.message);
          assert.ok(lines.some((l) => l.startsWith(`  'second${extension}', to the allowed set in scripts/gate.mjs`)), error.message);
        } else assert.match(lines[0], /^unsupported-source-extension: /);
        return true;
      });
    });
  }
});

// The gate itself runs by hand only; this keeps P9's own source inside the list on every CI run (v0.1.5: 8 modules had
// slipped out of it unnoticed).
test("P9's own source passes the mutation inventory", async () => {
  await mutationInventory(fileURLToPath(new URL('../', import.meta.url)));
});
