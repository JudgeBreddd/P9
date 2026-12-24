import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import test from 'node:test';
import { fixture, root } from './helpers.mjs';

test('code size shows signed app and test deltas from committed lines and tokens', { skip: process.platform === 'win32' }, async () => {
  const { workspace } = await fixture();
  const git = (...args) => execFileSync('git', args, { cwd: workspace, encoding: 'utf8' }).trim();
  const write = (file, content) => writeFile(path.join(workspace, file), content);
  const commit = (message) => {
    git('add', '.');
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.invalid', 'commit', '-qm', message);
  };

  git('init', '-q');
  await mkdir(path.join(workspace, 'fixtures'));
  await write('app.js', '// Comment\nconst café = "a // b"; /* comment */\n');
  await write('tool.sh', '# Comment\n\necho ok # count\n');
  await write('fixtures/data.js', 'assert(true);\n');
  commit('Base');
  const base = git('rev-parse', 'HEAD');
  await write('app.js', 'const café =\n  "a // b";\n');
  await write('app.css', 'a {}\n');
  git('mv', 'fixtures/data.js', 'data.md');
  await write('data.spec.ts', 'ok();\n');
  commit('Change');
  await write('app.css', 'Uncommitted content is ignored.\n');

  const rows = (from, to) => {
    const summary = execFileSync('python3', [path.join(root, 'scripts/count-code.py'), workspace, from, to], { encoding: 'utf8' });
    return summary.trim().split('\n').filter((line) => line.startsWith('|')).slice(2);
  };
  assert.deepEqual(rows(base, 'HEAD'), [
    '| App | Lines | 2 | 4 | +2 |',
    '| App | Tokens | 14 | 17 | +3 |',
    '| Tests | Lines | 1 | 1 | 0 |',
    '| Tests | Tokens | 5 | 4 | -1 |',
  ]);
  assert.deepEqual(rows(base, base), [
    '| App | Lines | 2 | 2 | 0 |',
    '| App | Tokens | 14 | 14 | 0 |',
    '| Tests | Lines | 1 | 1 | 0 |',
    '| Tests | Tokens | 5 | 5 | 0 |',
  ]);
});
