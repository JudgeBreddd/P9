// The Mac packager's retry (scripts/mac-pack.mjs), with a stand-in for electron-builder: each run takes the next line of its plan.
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { pack } from '../scripts/mac-pack.mjs';

const BUSY = 'dmgbuild.core.DMGError: Unable to detach device cleanly: hdiutil: couldn\'t eject "disk2" - Resource busy';
// A run that is told to fail leaves half a zip and a mounted image, and prints its plan's line; a good one writes both files.
const PACKAGER = `
const fs = require('node:fs'), path = require('node:path'), [dir, ...plan] = process.argv.slice(1), at = (...names) => path.join(dir, ...names);
const n = fs.existsSync(at('runs')) ? fs.readFileSync(at('runs'), 'utf8').length : 0, says = plan[Math.min(n, plan.length - 1)];
fs.appendFileSync(at('runs'), 'x');
fs.writeFileSync(at('seen' + n), JSON.stringify([fs.readdirSync(at('out')), fs.readdirSync(at('volumes'))]));
if (says === 'ok') { for (const name of ['p9.dmg', 'p9.zip']) fs.writeFileSync(at('out', name), 'whole'); process.exit(); }
fs.writeFileSync(at('out', 'p9.zip'), 'half'); fs.writeFileSync(at('out', 'p9.zip.blockmap'), 'half');
fs.mkdirSync(at('out', 'mac'), { recursive: true }); fs.mkdirSync(at('volumes', 'P9 2'), { recursive: true });
console.error(says); process.exit(1);`;

function setup(...plan) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'p9-mac-pack-')), at = (...names) => path.join(dir, ...names), ejected = [];
  for (const folder of [['out'], ['volumes', 'P9 1'], ['volumes', 'Backup']]) mkdirSync(at(...folder), { recursive: true });
  writeFileSync(at('out', 'kept.txt'), 'before');
  const eject = (volume) => { ejected.push(path.basename(volume)); rmSync(volume, { recursive: true }); };
  return {
    at, ejected,
    run: () => pack([process.execPath, ['-e', PACKAGER, dir, ...plan], {}], { out: at('out'), volumes: at('volumes'), title: 'P9', eject }),
    runs: () => readFileSync(at('runs'), 'utf8').length,
    seen: (n) => JSON.parse(readFileSync(at('seen' + n), 'utf8')).map((names) => names.sort()),
  };
}

test('a disk image macOS would not eject: packed again from clean, and only what the failed attempt left is cleared', async (t) => {
  const f = setup(BUSY, 'ok'), log = t.mock.method(console, 'log');
  await f.run();
  assert.equal(f.runs(), 2);
  assert.deepEqual(f.seen(1), [['kept.txt'], ['Backup', 'P9 1']], 'the second attempt starts with nothing of the first');
  assert.deepEqual(f.ejected, ['P9 2']);
  assert.deepEqual(readdirSync(f.at('out')).sort(), ['kept.txt', 'p9.dmg', 'p9.zip']);
  assert.equal(readFileSync(f.at('out', 'p9.zip'), 'utf8'), 'whole');
  assert.deepEqual(log.mock.calls.map((call) => call.arguments[0]).filter((line) => String(line).startsWith('P9_PACK_RETRY')),
    ['P9_PACK_RETRY the disk image could not be ejected (Resource busy); attempt 2 of 3']);
});

test('an image that never ejects fails the build after three attempts', async () => {
  const f = setup(BUSY);
  await assert.rejects(f.run(), /mac-packaging-failed: macOS kept the disk image busy in all 3 attempts/);
  assert.equal(f.runs(), 3);
});

test('any other failure fails at once', async () => {
  for (const says of ['Error: cannot sign', 'hdiutil: create failed - Resource busy', 'Unable to detach device cleanly: hdiutil: no such disk']) {
    const f = setup(says, 'ok');
    await assert.rejects(f.run(), /mac-packaging-failed$/);
    assert.equal(f.runs(), 1, says);
    assert.ok(!existsSync(f.at('out', 'p9.dmg')));
  }
});
