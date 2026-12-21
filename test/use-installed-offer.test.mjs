// O135 part B (apps/desktop/use-installed.mjs): whether the window asks to move a service that runs another copy onto the
// installed daemon. The answer is ask, leave (the user said keep for this same checkout) or nothing; a checkout kept once
// stays kept across starts (keep-my-setup.json), and a different checkout is asked about again.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { daemonOffer, keptCheckout, keepText, versionNote } from '../apps/desktop/use-installed.mjs';
import * as offer from '../apps/desktop/use-installed.mjs';
import { offerInstalled } from '../apps/desktop/installed-offer.mjs';

const installed = '/users/u/.local/share/p9/daemon';
const result = { checkout: '/usr/bin/node /srv/src/p9/apps/server/main.mjs', seen: '{ path=/usr/bin/node ; argv[]=/usr/bin/node /srv/src/p9/apps/server/main.mjs ; pid=0 }\n' };
const base = { result, from: '/srv/src/p9', keep: null, unit: true, installed };

test('O135 offer: ask, leave or nothing from the service answer, /health from, the kept checkout and the unit', () => {
  for (const [why, change, want] of [
    ['another copy, no keep', {}, 'ask'],
    ['a daemon older than /health from', { from: undefined }, 'ask'],
    ['no daemon answer at all', { from: null }, 'ask'],
    ['the user kept this checkout', { keep: result.checkout }, 'leave'],
    ['the user kept a different checkout', { keep: '/usr/bin/node /old/main.mjs' }, 'ask'],
    ['the launcher unit (nothing returned)', { result: undefined }, 'nothing'],
    ['systemd could not be read', { result: { checkout: null } }, 'nothing'],
    ['a checkout with no ExecStart seen', { result: { checkout: result.checkout } }, 'nothing'],
    ['a missing library instead', { result: { missing: 'libatomic1' } }, 'nothing'],
    ['no unit file', { unit: false }, 'nothing'],
    ['the daemon already runs from the installed folder', { from: installed + '/5.0.0' }, 'nothing'],
    ['a folder that only starts with the installed name', { from: installed + '-old/5.0.0' }, 'ask'],
  ]) assert.equal(daemonOffer({ ...base, ...change }), want, why);
});

test('O135 offer: keep my setup as written reads back as kept on the next start; a missing or broken file is no keep', () => {
  assert.equal(daemonOffer({ ...base, keep: keptCheckout(keepText(result.checkout)) }), 'leave', 'asked again after keep');
  for (const text of ['', '{', 'null', '{"checkout":5}']) assert.equal(keptCheckout(text), null, JSON.stringify(text));
});

test('O135 offer: Keep my setup that cannot be written says why (installed-offer.mjs shows and logs it), not silence', async (t) => {
  assert.equal(typeof offer.failureOf, 'function', 'no failureOf: a failed Keep my setup write is swallowed (.catch(() => {})) and P9 just asks again');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'o135-keep-')); t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  // The write installed-offer.mjs makes, into a folder that can be made, and into one under a plain file (it fails).
  const write = (p9) => fs.promises.mkdir(p9, { recursive: true, mode: 0o700 }).then(() => fs.promises.writeFile(path.join(p9, 'keep-my-setup.json'), keepText(result.checkout), { mode: 0o600 }));
  const good = path.join(dir, 'p9');
  assert.equal(await offer.failureOf(write(good)), null);
  assert.equal(daemonOffer({ ...base, keep: keptCheckout(fs.readFileSync(path.join(good, 'keep-my-setup.json'), 'utf8')) }), 'leave');
  const blocked = path.join(dir, 'blocked'); fs.writeFileSync(blocked, 'not a folder');
  const why = await offer.failureOf(write(path.join(blocked, 'p9')));
  assert.equal(typeof why, 'string', 'a failed write answered ' + JSON.stringify(why));
  assert.match(why, /ENOTDIR|EEXIST|not a directory/, why);
  // The window's use of that answer (warning, log line) runs in installed-offer.mjs's test below.
  console.log('PASS O135 keep: a write under a plain file says ' + JSON.stringify(why) + '; a good write reads back as kept');
});

test('O135 offer: a Keep my setup warning or offer dialog that throws or rejects is logged, not an unhandled rejection', async () => {
  assert.equal(typeof offer.guarded, 'function', 'no guarded: a rejecting Keep my setup warning (returning dialog.showMessageBox with no catch) is an unhandled rejection');
  const lines = [], log = (line) => lines.push(line);
  // A dialog that rejects, one that throws before it returns, and one that answers.
  assert.equal(await offer.guarded(() => Promise.reject(new Error('window gone')), log, 'keep my setup warning failed'), null);
  assert.equal(await offer.guarded(() => { throw new TypeError('no window'); }, log, 'keep my setup warning failed'), null);
  assert.deepEqual(await offer.guarded(() => Promise.resolve({ response: 0 }), log, 'keep my setup warning failed'), { response: 0 });
  assert.deepEqual(lines, ['keep my setup warning failed: window gone', 'keep my setup warning failed: no window']);
  console.log('PASS O135 warning: a rejecting and a throwing dialog are each one log line');
});


// The window's half (installed-offer.mjs, what main.mjs runs once per launch): a temp home with the real file calls, and a
// fake message box that answers with the button given and records every dialog.
async function offerWorld(t, { answers = [], unit = true, from, keep, destroyed = () => false, moved, health, box } = {}) {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'o135-offer-')); t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  const p9 = path.join(home, '.local', 'share', 'p9');
  if (unit) { fs.mkdirSync(path.join(home, '.config', 'systemd', 'user'), { recursive: true }); fs.writeFileSync(path.join(home, '.config', 'systemd', 'user', 'p9-foundation.service'), '[Service]\n'); }
  if (keep) { fs.mkdirSync(p9, { recursive: true }); fs.writeFileSync(path.join(p9, 'keep-my-setup.json'), keepText(keep)); }
  const boxes = [], logs = [], moves = [], queue = [...answers];
  const io = { home, state: '/state', ownVersion: '0.1.9', destroyed, updateLog: (line) => logs.push(line),
    box: box ?? (async (o) => { boxes.push(o); return { response: queue.shift() ?? 0 }; }),
    health: health ?? (async (state) => { assert.equal(state, '/state'); return { from }; }),
    useInstalledDaemon: async (a) => { moves.push(a); if (moved instanceof Error) throw moved; return moved; },
    stat: fs.promises.stat, readFile: fs.promises.readFile, mkdir: fs.promises.mkdir, writeFile: fs.promises.writeFile };
  return { home, p9, io, boxes, logs, moves, run: (r = result) => offerInstalled(io, r) };
}

test('O135 offer, the window: ask, then Not now, Keep my setup (kept on the next start) or nothing to ask', async (t) => {
  for (const [why, opts, installed] of [['no unit file', { unit: false }], ['already on the installed daemon', {}, true], ['the window closed', { destroyed: () => true }]]) {
    const w = await offerWorld(t, opts);
    if (installed) w.io.health = async () => ({ from: path.join(w.p9, 'daemon', '5.0.0') });
    await w.run();
    assert.deepEqual([w.boxes.length, w.logs, w.moves], [0, [], []], why);
  }
  const quiet = await offerWorld(t); await quiet.run(Promise.resolve(undefined)); assert.equal(quiet.boxes.length, 0, 'the launcher unit (no service answer)');
  const no = await offerWorld(t, { answers: [0] }); await no.run();
  assert.equal(no.boxes.length, 1); assert.equal(no.boxes[0].type, 'question');
  assert.deepEqual(no.boxes[0].buttons, ['Not now', 'Keep my setup', 'Use the installed P9']);
  assert.ok(no.boxes[0].message.includes('not P9 0.1.9.') && no.boxes[0].detail.startsWith('It runs: ' + result.checkout), no.boxes[0].detail);
  assert.equal(fs.existsSync(path.join(no.p9, 'keep-my-setup.json')), false, 'Not now writes nothing');
  assert.deepEqual([no.logs, no.moves], [[], []]);
  const kept = await offerWorld(t, { answers: [1] }); await kept.run();
  assert.equal(kept.boxes.length, 1, 'a kept setup is one dialog');
  assert.equal(fs.readFileSync(path.join(kept.p9, 'keep-my-setup.json'), 'utf8'), keepText(result.checkout));
  if (process.platform !== 'win32') { // Windows has no POSIX modes
    assert.equal(fs.statSync(path.join(kept.p9, 'keep-my-setup.json')).mode & 0o777, 0o600);
    assert.equal(fs.statSync(kept.p9).mode & 0o777, 0o700);
  }
  await kept.run(); assert.equal(kept.boxes.length, 1, 'the next start does not ask about the kept checkout');
  await kept.run({ ...result, checkout: '/usr/bin/node /other/main.mjs' }); assert.equal(kept.boxes.length, 2, 'another checkout is asked about');
  assert.deepEqual(kept.logs, []);
  const old = await offerWorld(t, { keep: '/usr/bin/node /old/main.mjs', answers: [0] }); await old.run();
  assert.equal(old.boxes.length, 1, 'a different kept checkout is asked about');
});

test('O135 offer, the window: Keep my setup that cannot be written warns with why and logs it; a failing warning is one log line', async (t) => {
  const w = await offerWorld(t, { answers: [1] });
  fs.mkdirSync(path.join(w.home, '.local', 'share'), { recursive: true }); fs.writeFileSync(w.p9, 'not a folder');
  await w.run();
  assert.equal(w.boxes.length, 2, 'the offer, then one warning');
  const warn = w.boxes[1];
  assert.deepEqual([warn.type, warn.title, warn.message], ['warning', 'Keep my setup', 'P9 could not save your choice to keep this setup.']);
  assert.equal(w.logs.length, 1); assert.match(w.logs[0], /^keep my setup not saved: .*(ENOTDIR|EEXIST|not a directory)/);
  assert.ok(warn.detail.startsWith(w.logs[0].slice('keep my setup not saved: '.length) + '\n\nThe service is unchanged.') && warn.detail.endsWith('File: ' + path.join(w.p9, 'keep-my-setup.json')), warn.detail);
  // The window closed while writing: logged, no warning.
  let open = true; const gone = await offerWorld(t, { answers: [1], destroyed: () => !open });
  fs.mkdirSync(path.join(gone.home, '.local', 'share'), { recursive: true }); fs.writeFileSync(gone.p9, 'x');
  gone.io.mkdir = async (...a) => { open = false; return fs.promises.mkdir(...a); };
  await gone.run(); assert.equal(gone.boxes.length, 1); assert.equal(gone.logs.length, 1);
  // The warning rejects: one log line after the not-saved one, no unhandled rejection, no further dialog.
  let n = 0; const bad = await offerWorld(t, { box: async () => { if (n++) throw new Error('window gone'); return { response: 1 }; } });
  fs.mkdirSync(path.join(bad.home, '.local', 'share'), { recursive: true }); fs.writeFileSync(bad.p9, 'x');
  await bad.run(); assert.equal(n, 2);
  assert.equal(bad.logs.length, 2); assert.equal(bad.logs[1], 'keep my setup warning failed: window gone');
});

test('O135 offer, the window: Use the installed P9 moves the service and says how it went; a failure anywhere is one log line', async (t) => {
  const done = await offerWorld(t, { answers: [2], moved: { done: true, version: '5.0.0', backup: '/u/p9-foundation.service.bak' } }); await done.run();
  assert.deepEqual(done.moves, [{ checkout: result.checkout, seen: result.seen, state: '/state' }]);
  assert.deepEqual([done.boxes[1].type, done.boxes[1].message], ['info', 'The background service now runs P9 5.0.0.']);
  assert.equal(done.boxes[1].detail, 'The old service file is kept as /u/p9-foundation.service.bak. Details: ' + path.join(done.p9, 'service-install.log'));
  for (const [moved, detail] of [
    [{ done: false, error: 'not-started', restored: true }, 'The old service is back as it was.'],
    [{ done: false, error: 'not-started', restored: false, backup: '/u/b' }, 'Putting the old service back failed; the old service file is /u/b.'],
    [{ done: false, error: 'no-unit' }, 'Nothing was changed.']]) {
    const w = await offerWorld(t, { answers: [2], moved }); await w.run();
    assert.deepEqual([w.boxes[1].type, w.boxes[1].message, w.boxes[1].detail], ['warning', 'The background service was not moved (' + moved.error + ').', detail + ' Details: ' + path.join(w.p9, 'service-install.log')]);
  }
  let open = true; const closed = await offerWorld(t, { answers: [2], destroyed: () => !open });
  closed.io.useInstalledDaemon = async () => { open = false; return { done: true }; };
  await closed.run(); assert.equal(closed.boxes.length, 1, 'the window closed while moving: no second dialog');
  // Each failure is the offer's one log line, never an unhandled rejection.
  for (const [why, change, at] of [
    ['the service answer rejects', (w) => w.run(Promise.reject(new Error('systemctl gone'))), 'systemctl gone'],
    ['the offer dialog throws', (w) => { w.io.box = () => { throw new TypeError('no window'); }; return w.run(); }, 'no window'],
    ['the move rejects', (w) => { w.io.useInstalledDaemon = async () => { throw new Error('busy'); }; return w.run(); }, 'busy']]) {
    const w = await offerWorld(t, { answers: [2] });
    await change(w);
    assert.deepEqual(w.logs, ['use installed offer failed: ' + at], why);
  }
  const sick = await offerWorld(t, { answers: [0], health: async () => { throw new Error('down'); } }); await sick.run();
  assert.equal(sick.boxes.length, 1, 'no /health answer still asks');
  console.log('PASS O135 window: asked, kept, warned, moved and failed paths each run through installed-offer.mjs');
});

// A new daemon whose node cannot load a system library is never switched to, so the old one answers: the note names the
// package, not a restart that would not move it.
test('the version note names a missing library instead of the restart advice', () => {
  assert.equal(versionNote('1.2.0', { version: '1.2.0' }, 'libatomic1'), null, 'the same version has no note');
  assert.equal(versionNote('1.2.0', null, 'libatomic1'), null, 'no daemon, no note');
  assert.deepEqual(versionNote('1.2.0', { version: '1.1.0', from: '/x' }, 'libatomic1'), ['Daemon 1.1.0, not 1.2.0: install libatomic1',
    'This window is P9 1.2.0, but its background service stays on 1.1.0: the 1.2.0 daemon needs the system package libatomic1 (on Ubuntu: sudo apt install libatomic1). Install it, then open P9 again.']);
  assert.deepEqual(versionNote('1.2.0', { version: '1.1.0', from: '/x' }, null), ['Daemon 1.1.0, not 1.2.0: /x',
    'This window is P9 1.2.0, but its background service still runs 1.1.0 from /x. Updating P9 did not move it; start the service from the installed P9 to use 1.2.0.']);
});
