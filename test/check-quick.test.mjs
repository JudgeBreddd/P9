// pnpm check:quick runs what CI's quick job runs: every command of scripts/check-quick.mjs is in a quick step, and every
// quick step that checks something is in the script, so the pre-push command and CI cannot drift apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';
import { steps } from '../scripts/check-quick.mjs';

const yaml = readFileSync(path.join(root, '.github/workflows/test.yaml'), 'utf8');
const quick = yaml.slice(yaml.indexOf('\n  quick:\n'), yaml.indexOf('\n  linux:\n'));
const runs = [...quick.matchAll(/^ {8}run: (.+)$/gm)].map((m) => m[1]).filter((r) => r !== '|' && !/pnpm install/.test(r));

test('every check:quick command is a step of the quick job', () => {
  for (const [cmd, ...args] of steps) {
    const head = [cmd, ...args.slice(0, cmd === 'node' && args[0].endsWith('with-tmp.mjs') ? 3 : 1)].join(' ');
    assert.ok(quick.includes(head), `quick job has no "${head}"`);
  }
});

test('every check step of the quick job is in check:quick', () => {
  const script = steps.map((s) => s.join(' ')).join('\n');
  for (const run of runs) for (const part of run.split('&&').map((p) => p.trim().split(' ').slice(0, 2).join(' ')))
    assert.ok(script.includes(part), `check:quick misses "${part}"`);
  assert.ok(steps.at(-1).includes('test/comment-history.test.mjs') && steps.at(-1).includes('test/model-literals.test.mjs'));
});
