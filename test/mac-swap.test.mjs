// The Mac app's swap (apps/desktop/mac-swap.mjs): its shell runs on any system, with `open` a stand-in that notes its call.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { bundleOf, swapBlock, SWAP, why } from '../apps/desktop/mac-swap.mjs';

const posix = { skip: process.platform === 'win32' };
function folder() {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'p9-mac-swap-')), bin = path.join(dir, 'bin'), at = (name) => path.join(dir, name);
  const stub = (name, body) => { writeFileSync(path.join(bin, name), '#!/bin/sh\n' + body + '\n'); chmodSync(path.join(bin, name), 0o755); };
  mkdirSync(bin);
  stub('open', 'echo "$1" >> "' + at('opened') + '"');
  const put = (name, text) => { mkdirSync(at(name), { recursive: true }); writeFileSync(path.join(at(name), 'v'), text); };
  const read = (name) => (existsSync(at(name)) ? readFileSync(path.join(at(name), 'v'), 'utf8') : null);
  const args = (pid) => ['-c', SWAP, 'p9-swap', String(pid), at('My P9.app'), at('next.app'), at('old.app')], env = { ...process.env, PATH: bin + ':' + process.env.PATH };
  const swap = (pid) => { try { return execFileSync('/bin/sh', args(pid), { encoding: 'utf8', env }).trim(); } catch (error) { return error.stdout.trim(); } };
  return { at, stub, put, read, swap, args, env, opened: () => (existsSync(at('opened')) ? readFileSync(at('opened'), 'utf8').trim() : '') };
}
const gone = 2 ** 22 + 1; // above Linux's highest process number

test('the new version takes the place of the old, which is kept, and P9 opens again', posix, () => {
  const f = folder();
  f.put('My P9.app', '2'); f.put('next.app', '3'); f.put('old.app', '1');
  assert.equal(f.swap(gone), 'swapped');
  assert.deepEqual([f.read('My P9.app'), f.read('old.app'), f.read('old.app.older'), f.read('next.app')], ['3', '2', null, null]);
  assert.equal(f.opened(), f.at('My P9.app'));
});

test('it waits for P9 to quit before it moves anything', posix, async () => {
  const f = folder();
  f.put('My P9.app', '1'); f.put('next.app', '2');
  const p9 = spawn('sleep', ['1']), quit = new Promise((resolve) => p9.on('exit', resolve));
  const shell = spawn('/bin/sh', f.args(p9.pid), { env: f.env }), done = new Promise((resolve) => shell.on('exit', resolve));
  await new Promise((resolve) => setTimeout(resolve, 400));
  assert.equal(f.read('My P9.app'), '1');
  await quit; await done;
  assert.equal(f.read('My P9.app'), '2');
});

for (const [name, stuck, says] of [
  ['a new version that cannot be placed leaves the running one where it was, and the kept one too', 'next.app', 'could not place the new version'],
  ['a running version macOS will not let it move stays, and opens again', 'My P9.app', 'could not move the running version'],
]) test(name, posix, () => {
  const f = folder();
  f.put('My P9.app', '2'); f.put('next.app', '3'); f.put('old.app', '1');
  f.stub('mv', `case "$1" in *"${stuck}") exit 1;; esac\nexec /bin/mv "$@"`);
  assert.equal(f.swap(gone), says);
  assert.deepEqual([f.read('My P9.app'), f.read('old.app')], ['2', '1']);
  assert.equal(f.opened(), f.at('My P9.app'));
});

test('where the app can be replaced: not from its disk image or the hidden copy macOS runs a download from', posix, async () => {
  const f = folder();
  assert.equal(bundleOf('/Applications/P9 Event Horizon.app/Contents/MacOS/P9 Event Horizon'), '/Applications/P9 Event Horizon.app');
  assert.equal(bundleOf('/usr/local/bin/electron'), null);
  assert.equal(await swapBlock(null), 'not-an-app');
  assert.equal(await swapBlock('/Volumes/P9/P9.app'), 'not-in-applications');
  assert.equal(await swapBlock('/private/var/folders/x/AppTranslocation/y/d/P9.app'), 'not-in-applications');
  assert.equal(await swapBlock('/no-such-folder/P9.app'), 'not-writable');
  assert.equal(await swapBlock(f.at('P9.app')), null);
});

// Electron's own fs reads an .asar file as a folder, so what clears an app folder is run in Electron, not in Node.
// make: ditto's stand-in, the app a zip holds; codesign's says yes. The rest are the real programs.
const inElectron = (dir, body) => {
  const file = path.join(dir, 'main.mjs'), from = (name) => JSON.stringify(new URL('../apps/desktop/' + name, import.meta.url).href);
  writeFileSync(file, `import { execFile } from 'node:child_process'; import { promisify } from 'node:util'; import path from 'node:path';
    import { chmodSync, existsSync, mkdirSync, readFileSync, readdirSync, statSync } from 'node:fs'; import { writeFileSync } from 'original-fs';
    import { unpackApp } from ${from('mac-swap.mjs')}; import { dropFailed } from ${from('mac.mjs')};
    const dir = ${JSON.stringify(dir)}, at = (...names) => path.join(dir, ...names);
    const json = '{"files":{"a":{"size":1,"offset":"0"}}}  ', head = Buffer.alloc(16);
    [4, json.length + 8, json.length + 4, json.length].forEach((n, i) => head.writeUInt32LE(n, i * 4));
    const make = (app, version) => { const inside = path.join(app, 'Contents', 'Resources'); mkdirSync(inside, { recursive: true }); writeFileSync(path.join(inside, 'app.asar'), Buffer.concat([head, Buffer.from(json + 'x')])); writeFileSync(path.join(inside, 'v'), version); };
    const run = async (file, args) => { if (file.endsWith('ditto')) make(path.join(args[3], 'P9.app'), args[2]); else if (!file.endsWith('codesign')) return promisify(execFile)(file, args); };
    const lines = [], unpack = (version) => unpackApp(version, at('next'), (line) => lines.push(line), run), version = (app) => readFileSync(path.join(app, 'Contents', 'Resources', 'v'), 'utf8');
    const out = await (async () => { ${body} })().catch((error) => ({ error: error.message }));
    console.log(JSON.stringify(out));`);
  return JSON.parse(execFileSync(createRequire(import.meta.url)('electron'), [file], { encoding: 'utf8', env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' } }).trim().split('\n').at(-1));
};

test('an update put off with Later is made ready again at the next start, and a newer one after it', posix, () => {
  const out = inElectron(folder().at('.'), `make(at('next', 'P9.app'), '1');
    const asFolder = statSync(at('next', 'P9.app', 'Contents', 'Resources', 'app.asar')).isDirectory(), again = version(await unpack('1')), app = await unpack('2');
    return { asFolder, again, version: version(app), only: readdirSync(dir).filter((name) => name.startsWith('next')).join() === path.basename(path.dirname(app)), lines };`);
  assert.deepEqual(out, { asFolder: true, again: '1', version: '2', only: true, lines: [] });
});

test('the app a rollback took out is cleared whole, with what an unfinished swap left; the one to go back to stays', posix, () => {
  const out = inElectron(folder().at('.'), `for (const name of ['failed.app', 'failed.app.older', 'previous.app.partial', 'previous.app']) make(at(name), '1');
    return { said: await dropFailed(dir), left: readdirSync(dir).filter((name) => name.includes('.app')) };`);
  assert.deepEqual(out, { said: null, left: ['previous.app'] });
});

test('a prepared update that cannot be cleared does not stop a newer one, is named in the log, and goes once it can', { skip: posix.skip || process.getuid() === 0 }, () => {
  const out = inElectron(folder().at('.'), `make(at('next', 'P9.app'), '1'); const held = at('next', 'P9.app', 'Contents', 'Resources');
    chmodSync(held, 0o555); const first = version(await unpack('2')), said = [...lines];
    chmodSync(held, 0o755); const last = version(await unpack('3')); return { first, said, last, more: lines.length - said.length, left: readdirSync(dir).filter((name) => name.startsWith('next')).length };`);
  assert.equal(out.said.length, 1); assert.match(out.said[0], /^could not clear an earlier update: .*next\/P9\.app\/Contents\/Resources[^\n]*$/);
  assert.deepEqual([out.first, out.last, out.more, out.left], ['2', '3', 0, 1]);
});

test('a program that says a lot gives the update log one short line', () => {
  assert.equal(why({ stderr: 'rm: a: Permission denied\n'.repeat(1000) }).length, 500);
  assert.equal(why(new Error('no such program')), 'no such program');
});
