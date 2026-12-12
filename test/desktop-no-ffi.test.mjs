// Desktop main runs in Electron's Node, which has no node:ffi. packages/files loads node:ffi on Windows at import, so
// any static path from main.mjs to it stops the window opening there (beta.35 to beta.37: "reading 'dlopen'").
// ponytail: a regex walk of static imports, not a real parser; dynamic import() is left out on purpose (it runs later, caught).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import path from 'node:path';

const root = path.resolve(import.meta.dirname, '..');
const IMPORT = /^\s*(?:import|export)\s[^;]*?from\s+'(\.[^']+)'|^\s*import\s+'(\.[^']+)'/gm;

test('desktop main never statically imports packages/files (node:ffi)', () => {
  const parent = new Map([['apps/desktop/main.mjs', null]]);
  const todo = ['apps/desktop/main.mjs'];
  while (todo.length) {
    const file = todo.pop();
    if (!existsSync(path.join(root, file)) || !/\.m?js$/.test(file)) continue;
    for (const m of readFileSync(path.join(root, file), 'utf8').matchAll(IMPORT)) {
      const next = path.posix.normalize(path.posix.join(path.posix.dirname(file), m[1] ?? m[2]));
      if (parent.has(next)) continue;
      parent.set(next, file);
      todo.push(next);
    }
  }
  const chain = [];
  for (let at = 'packages/files/index.mjs'; parent.has(at) && at; at = parent.get(at)) chain.unshift(at);
  assert.equal(chain.length, 0, 'desktop main reaches node:ffi through ' + chain.join(' -> '));
  assert.ok(parent.size > 10, 'the walk found main.mjs imports');
});
