import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { chmodSync, existsSync, rmSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// O77: under with-tmp.mjs every test file process has its own temp folder, removed when the file ends, so a full run
// cannot fill a small /tmp. A child process keeps its parent's folder instead of making its own.
test('O77: this test file has its own TMPDIR, and a child process inherits it', () => {
  const dir = os.tmpdir();
  assert.match(path.basename(dir), /^p9-file-/, 'TMPDIR is not a per-file folder: ' + dir);
  assert.equal(process.env.P9_FILE_TMP, dir);
  assert.ok(existsSync(dir));
  const child = execFileSync(process.execPath, ['-e', 'process.stdout.write(require("os").tmpdir())'], { encoding: 'utf8' });
  assert.equal(child, dir);
});

// O345 (K4 item 1): rmSync in each exit path was unguarded, so a folder the exit pass could not empty — a child still
// writing into it — threw out of the exit hook and failed an all-green file with exit 1. A chmod-555 folder with a
// child file fails the pass deterministically (EACCES is not one of Node's retried codes), standing in for the busy
// writer; both wrappers now catch, leave the folder and keep the exit code.
// A privileged runner (CAP_DAC_OVERRIDE, e.g. a root container) removes a 0555 directory anyway, and these cases
// would then fail for the wrong reason, so both first probe that chmod denies removal here and skip when it does not.
const removalDenied = spawnSync(process.execPath, ['-e', [
  "const fs = require('node:fs'), path = require('node:path'), os = require('node:os');",
  "const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-chmod-probe-'));",
  "fs.mkdirSync(path.join(dir, 'held'), { recursive: true }); fs.writeFileSync(path.join(dir, 'held', 'f'), 'x');",
  'fs.chmodSync(dir, 0o555);',
  "let out = 'denied'; try { fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 }); out = 'removed'; } catch {}",
  "try { fs.chmodSync(dir, 0o755); fs.rmSync(dir, { recursive: true, force: true }); } catch {}",
  "process.stdout.write(out);",
].join('\n')], { encoding: 'utf8' }).stdout === 'denied';
test('O345: a per-file folder the exit pass cannot empty leaves the file green',
  { skip: !removalDenied && 'chmod 0555 does not deny removal on this runner' }, () => {
  const env = { ...process.env, NODE_TEST_CONTEXT: 'o345-probe' };
  delete env.P9_FILE_TMP; // the preload only makes a folder when the process has none of its own
  const child = spawnSync(process.execPath, ['--import', pathToFileURL(path.join(root, 'scripts/tmp-per-file.mjs')).href, '-e', [
    "const fs = require('node:fs'), path = require('node:path');",
    "fs.mkdirSync(path.join(process.env.P9_FILE_TMP, 'held'), { recursive: true });",
    "fs.writeFileSync(path.join(process.env.P9_FILE_TMP, 'held', 'f'), 'x');",
    'fs.chmodSync(process.env.P9_FILE_TMP, 0o555);',
    'process.stdout.write(process.env.P9_FILE_TMP);',
  ].join('\n')], { env, encoding: 'utf8' });
  const dir = child.stdout.trim();
  try {
    assert.equal(child.status, 0, 'the file exits 0 even though its folder stayed: ' + child.stderr.slice(-400));
    assert.ok(existsSync(dir), 'the folder the pass could not empty is left whole, not half-removed');
  } finally { if (dir.includes('p9-file-') && existsSync(dir)) { chmodSync(dir, 0o755); rmSync(dir, { recursive: true, force: true }); } }
});

test('O345: with-tmp keeps the run\'s exit code when its folder cannot be emptied',
  { skip: !removalDenied && 'chmod 0555 does not deny removal on this runner' }, () => {
  const child = spawnSync(process.execPath, [path.join(root, 'scripts/with-tmp.mjs'), process.execPath, '-e', [
    "const fs = require('node:fs'), path = require('node:path');",
    "fs.mkdirSync(path.join(process.env.TMPDIR, 'held'), { recursive: true });",
    "fs.writeFileSync(path.join(process.env.TMPDIR, 'held', 'f'), 'x');",
    'fs.chmodSync(process.env.TMPDIR, 0o555);',
    'process.stdout.write(process.env.TMPDIR);',
  ].join('\n')], { encoding: 'utf8' });
  const dir = child.stdout.trim();
  try {
    assert.equal(child.status, 0, 'the child\'s 0, not the exit pass\'s 1: ' + child.stderr.slice(-400));
    assert.ok(existsSync(dir), 'the folder is left whole');
  } finally { if (dir.includes('p9-run-') && existsSync(dir)) { chmodSync(dir, 0o755); rmSync(dir, { recursive: true, force: true }); } }
});
