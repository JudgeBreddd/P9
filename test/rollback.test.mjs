// AU5 (threat model row 40): apps/desktop/rollback.mjs, which decides when an installed build goes back to the version
// before it, builds the launcher's command line and the sanitized bug report. The launcher's own run is in
// launcher.test.mjs (Linux) and windows-installer.yaml (Windows).
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, mkdir } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { readState, writeState, begin, timedOut, healthy, quit, rolledBack, backTo, startHealthy, launcherCommand, quoteWindows, promoteLauncher,
  readRollback, sanitize, reportLink, failedStart, rollbackLog } from '../apps/desktop/rollback.mjs';

const temp = () => mkdtemp(path.join(os.tmpdir(), 'p9-rollback-'));

test('a start is healthy only with the window ready and the daemon answering the same version, within the time', { timeout: 10_000 }, async () => {
  const ready = Promise.resolve();
  assert.equal(await startHealthy({ version: '1.1.0', ready, health: async () => ({ version: '1.1.0' }), ms: 500, every: 10 }), true);
  // The daemon of the version before (an update that did not reach the daemon).
  assert.equal(await startHealthy({ version: '1.1.0', ready, health: async () => ({ version: '1.0.0' }), ms: 200, every: 10 }), false);
  // A daemon that never answers.
  assert.equal(await startHealthy({ version: '1.1.0', ready, health: async () => { throw new Error('ECONNREFUSED'); }, ms: 200, every: 10 }), false);
  // A window that is never ready to show.
  assert.equal(await startHealthy({ version: '1.1.0', ready: new Promise(() => {}), health: async () => ({ version: '1.1.0' }), ms: 200, every: 10 }), false);
  // The daemon answering late, inside the time.
  let asks = 0;
  assert.equal(await startHealthy({ version: '1.1.0', ready, health: async () => ({ version: ++asks > 3 ? '1.1.0' : '1.0.0' }), ms: 1000, every: 10 }), true);
});

test('only a version never healthy that failed 2 starts goes back, to the newest healthy one', async () => {
  const file = path.join(await temp(), 'update-state.json');
  const state = readState(file);
  assert.deepEqual(state, { healthy: [], failed: {}, pending: null, skip: null });
  assert.equal(begin(state, '1.0.0'), null);
  healthy(state, '1.0.0');
  assert.equal(begin(state, '1.1.0'), null);
  assert.equal(timedOut(state, '1.1.0'), null, 'one failed start');
  assert.equal(begin(state, '1.1.0'), null);
  assert.equal(timedOut(state, '1.1.0'), '1.0.0', 'the second');
  // A start that quit or died before it was healthy or timed out counts at the next start.
  const died = readState(file);
  healthy(died, '1.0.0');
  assert.equal(begin(died, '1.1.0'), null);
  assert.equal(begin(died, '1.1.0'), null, 'the first one is counted now');
  assert.equal(begin(died, '1.1.0'), '1.0.0', 'and the second');
  // A version once healthy never goes back, however often it fails afterwards.
  for (let i = 0; i < 3; i++) { begin(state, '1.0.0'); assert.equal(timedOut(state, '1.0.0'), null); }
  // Nothing to go back to: nothing happens.
  const fresh = readState(file);
  begin(fresh, '2.0.0'); timedOut(fresh, '2.0.0'); begin(fresh, '2.0.0');
  assert.equal(timedOut(fresh, '2.0.0'), null);
  assert.equal(fresh.failed['2.0.0'], 2);
  // The newest healthy, the version itself aside.
  const many = { healthy: ['1.2.0', '1.1.0', '1.0.0'], failed: { '1.3.0': 2 }, pending: null, skip: null };
  assert.equal(backTo(many, '1.3.0'), '1.2.0');
});

test('a rollback records the skipped version, clears its count, and the state survives a reload', async () => {
  const file = path.join(await temp(), 'update-state.json');
  const state = readState(file);
  healthy(state, '1.0.0');
  begin(state, '1.1.0'); timedOut(state, '1.1.0'); begin(state, '1.1.0');
  assert.equal(timedOut(state, '1.1.0'), '1.0.0');
  rolledBack(state, '1.1.0');
  writeState(file, state);
  assert.deepEqual(readState(file), { healthy: ['1.0.0'], failed: {}, pending: null, skip: '1.1.0' });
  // Installed again by hand: 2 more tries.
  const again = readState(file);
  begin(again, '1.1.0');
  assert.equal(timedOut(again, '1.1.0'), null);
  // A hand-edited or broken file starts over; keys and values outside the version pattern are dropped.
  await writeFile(file, JSON.stringify({ healthy: ['1.0.0', '../x', 7], failed: { '__proto__': 5, '1.1.0': 'two', '1.2.0': 1 }, pending: 'x', skip: '1.1.0;rm' }));
  assert.deepEqual(readState(file), { healthy: ['1.0.0'], failed: { '1.2.0': 1 }, pending: null, skip: null });
  await writeFile(file, '{');
  assert.deepEqual(readState(file), { healthy: [], failed: {}, pending: null, skip: null });
});

// A launcher that does not start leaves the count (main.mjs goBack clears it only once the launcher has started), so the
// next start goes back again at once, not after 2 more failed starts. ponytail: goBack itself only runs in a packaged build,
// so its wiring is a text check.
test('a rollback whose launcher does not start goes back again at the next start', async () => {
  const file = path.join(await temp(), 'update-state.json');
  // The second failed start timed out (goBack from the start check), or crashed (goBack from the next start's begin).
  for (const second of ['timed out', 'crashed']) {
    const state = { healthy: ['1.0.0'], failed: {}, pending: null, skip: null };
    begin(state, '1.1.0'); timedOut(state, '1.1.0'); begin(state, '1.1.0');
    assert.equal(second === 'timed out' ? timedOut(state, '1.1.0') : begin(state, '1.1.0'), '1.0.0', second);
    writeState(file, state); // saved, never cleared: the launcher did not start
    assert.equal(begin(readState(file), '1.1.0'), '1.0.0', second);
  }
  const main = await readFile(new URL('../apps/desktop/main.mjs', import.meta.url), 'utf8');
  const back = main.slice(main.indexOf('const goBack = '), main.indexOf('const quitting = '));
  assert.equal(back.match(/rolledBack\(start, version\)/g)?.length, 2, 'cleared only by started, and by a second launcher in a row that did not start');
  assert.match(back, /const retry = start\.skip === version;\s*start\.skip = version;\s*save\(\);/, 'skip and the count are saved before the launcher runs');
  assert.match(back, /const started = \(text\) => \{ rolledBack\(start, version\); save\(\); line\(text\); \};/);
  assert.match(back, /const notStarted = \(text\) => \{ if \(retry\) \{ rolledBack\(start, version\); save\(\); \} line\(text\); \};/);
  assert.match(back, /\(ok \? started : notStarted\)\(text\)/);
  assert.match(back, /child\.on\('spawn', \(\) => \{ started\(/);
  // Only the launcher's started signals clear it as started.
  assert.deepEqual([...back.matchAll(/done\(`([^`]*)`, true\)/g)].map(([, text]) => text), ['rollback launcher started (pid ${pid})']);
  assert.equal(back.match(/[^.]\bstarted\(/g)?.length, 1, 'started is called once, on spawn');
});

test('a start whose daemon takes 90 s, as a first start has on CI, is healthy; none by 180 s is a failed start', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const flush = () => new Promise(setImmediate);
  let now = 0;
  const slow = startHealthy({ version: '1.1.0', ready: Promise.resolve(), health: async () => (now >= 90_000 ? { version: '1.1.0' } : null) });
  for (; now < 100_000; now += 1000) { await flush(); t.mock.timers.tick(1000); }
  assert.equal(await slow, true);
  let settled = false;
  const never = startHealthy({ version: '1.1.0', ready: Promise.resolve(), health: async () => null });
  never.then(() => { settled = true; });
  for (let s = 1; s < 180; s++) { await flush(); t.mock.timers.tick(1000); }
  await flush();
  assert.equal(settled, false, 'still waiting at 179 s');
  t.mock.timers.tick(1000);
  assert.equal(await never, false);
});

test('a quit before a healthy start (the user quits or closes the window) is not counted; a crash or a hang is', async () => {
  const state = readState(path.join(await temp(), 'update-state.json'));
  healthy(state, '1.0.0');
  for (let i = 0; i < 3; i++) { assert.equal(begin(state, '1.1.0'), null); assert.equal(quit(state, '1.1.0'), true); }
  assert.deepEqual(state.failed, {});
  // The limit running out while P9 is still stopping is not counted either.
  begin(state, '1.1.0'); quit(state, '1.1.0');
  assert.equal(timedOut(state, '1.1.0'), null);
  assert.deepEqual(state.failed, {});
  // A crash emits no quit: the next start counts it. Then a hang past the limit is the second.
  begin(state, '1.1.0');
  assert.equal(begin(state, '1.1.0'), null);
  assert.equal(state.failed['1.1.0'], 1);
  assert.equal(timedOut(state, '1.1.0'), '1.0.0');
  assert.equal(quit(state, '1.1.0'), false, 'a start already decided');
});

test('the report has no home path, user name, host name, token, address or email in it', () => {
  const home = 'C:\\Users\\Sam Rivera', user = 'srivera', host = 'SRIVERA-DESK';
  const log = [
    '2026-10-24T12:34:56.789Z state error at C:\\Users\\Sam Rivera\\AppData\\Local\\P9\\daemon\\0.1.6\\node.exe',
    '{"workspace":"C:\\\\Users\\\\Sam Rivera\\\\P9","path":"c:/users/sam rivera/P9/notes.md"}',
    'account srivera on SRIVERA-DESK (srivera-desk.local) said: cookie: p9=4f1c2a9be0d7a1c3; Authorization: Bearer abc.def-ghi',
    'GH_TOKEN=' + 'ghp_' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4O5p6Q7r8 and sk-ant-api03-aaaaBBBBccccDDDD1111 and xoxb-123456789-abcdefgh',
    'secret: hunter2 password=hunter3 api_key="k-123" key Zm9vYmFyYmF6cXV4MTIzNDU2Nzg5MGFiY2RlZmdo',
    'listening on 192.168.1.23:4317 and [fe80::1c2b:3a4d:5e6f:7a8b] and 2001:db8::7, mail sam.rivera@example.com',
  ].join('\n');
  const out = sanitize(log, { home, user, host, platform: 'win32' });
  for (const gone of ['Sam Rivera', 'sam rivera', 'srivera', 'SRIVERA', 'Users', '4f1c2a9be0d7a1c3', 'abc.def', 'ghp_', 'sk-ant', 'xoxb-', 'hunter2',
    'hunter3', 'k-123', 'Zm9vYmFy', '192.168', 'fe80', '2001:db8', 'example.com']) assert.ok(!out.includes(gone), `${gone} survived:\n${out}`);
  // What a reader needs stays: the times, versions, the path under home and the error.
  for (const kept of ['2026-10-24T12:34:56.789Z', 'state error at ~\\AppData\\Local\\P9\\daemon\\0.1.6\\node.exe', '~/P9/notes.md', '<host>', '<user>', '<token>', '<ip>', '<email>'])
    assert.ok(out.includes(kept), `${kept} missing:\n${out}`);
  // Linux paths, case kept. Split so scan.mjs's private-path check does not read the fixture as a real home folder.
  const h = '/ho' + 'me';
  assert.equal(sanitize(`${h}/sam/P9 ${h}/Sam`, { home: `${h}/sam`, user: 'sam', host: 'box', platform: 'linux' }), `~/P9 ${h}/<user>`);
  // The rollback log's env line: how many names, never the names.
  assert.equal(sanitize('rollback launcher env names: APPDATA,MY_CLIENT_TOKEN,PATH\nnext', { home: '/x', user: 'u', host: 'h', platform: 'linux' }), 'rollback launcher env names: 3 names, cut\nnext');
});

test('the report link is GitHub\'s prefilled bug form, cut to fit', () => {
  const link = new URL(reportLink({ from: '1.1.0', to: '1.0.0', log: 'x'.repeat(20_000) + ' end', platform: 'win32', arch: 'arm64' }));
  assert.equal(link.origin + link.pathname, 'https://github.com/JudgeBreddd/p9/issues/new');
  const form = link.searchParams;
  assert.deepEqual([form.get('template'), form.get('version'), form.get('install')], ['bug.yml', '1.1.0', 'Windows installer (arm64)']);
  assert.match(form.get('title'), /1\.1\.0.*1\.0\.0/);
  assert.match(form.get('doctor'), /\[cut to fit a link\]$/);
  assert.ok(link.href.length <= 7000, 'anymouse.mjs LINK_MAX');
});

test('the launcher gets only checked versions, and on Linux none of the AppImage\'s mount', () => {
  const win = launcherCommand({ to: '1.0.0', from: '1.1.0', platform: 'win32', env: { SystemRoot: 'C:\\Windows' }, share: 'C:\\Users\\u\\AppData\\Local\\P9',
    exe: 'C:\\Users\\u\\AppData\\Local\\Programs\\P9 Event Horizon\\P9 Event Horizon.exe', arch: 'x64', pid: 42 });
  // A hop powershell.exe (not detached: a detached one has no console) starts the launcher with no window and prints
  // its pid; the launcher's file and arguments reach it in the env, never in the script.
  const powershell = path.join('C:\\Windows', 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  assert.equal(win.file, powershell);
  assert.equal(win.args.at(-2), '-EncodedCommand');
  const hop = Buffer.from(win.args.at(-1), 'base64').toString('utf16le');
  assert.match(hop, /UseShellExecute = \$false;[^]*CreateNoWindow = \$true;[^]*'launcher pid ' \+ \[Diagnostics\.Process\]::Start\(\$p\)\.Id$/);
  assert.doesNotMatch(hop, /1\.0\.0|P9 Event Horizon/);
  assert.equal(win.launcher[0], powershell);
  assert.deepEqual(win.launcher.slice(win.launcher.indexOf('-Rollback')), ['-Rollback', '-To', '1.0.0', '-From', '1.1.0', '-App',
    'C:\\Users\\u\\AppData\\Local\\Programs\\P9 Event Horizon\\P9 Event Horizon.exe', '-Arch', 'x64', '-AppPid', '42']);
  assert.equal(win.env.P9_LAUNCH_FILE, powershell);
  assert.ok(win.env.P9_LAUNCH_ARGS.endsWith('-App "C:\\Users\\u\\AppData\\Local\\Programs\\P9 Event Horizon\\P9 Event Horizon.exe" -Arch x64 -AppPid 42'));
  // CommandLineToArgvW's rules: backslashes count only before a quote.
  assert.deepEqual(['a', 'a b', '', 'C:\\x y\\', 'say "hi"', 'C:\\a\\b'].map(quoteWindows),
    ['a', '"a b"', '""', '"C:\\x y\\\\"', '"say \\"hi\\""', 'C:\\a\\b']);
  const u = '/ho' + 'me/u'; // split for scan.mjs, as above
  const linux = launcherCommand({ to: '1.0.0', from: '1.1.0', platform: 'linux', share: `${u}/.local/share/p9`, pid: 42,
    env: { APPDIR: '/tmp/.mount_P9x', APPIMAGE: `${u}/P9.AppImage`, ARGV0: 'P9', OWD: u, PATH: '/tmp/.mount_P9x/usr/bin:/usr/bin', HOME: u } });
  assert.deepEqual([linux.file, linux.args], ['/bin/sh', [`${u}/.local/share/p9/launcher/p9-launch.sh`, '--rollback', '1.0.0', '1.1.0', `${u}/P9.AppImage`, '42']]);
  assert.deepEqual(linux.env, { PATH: '/usr/bin', HOME: u });
  // A Mac has no launcher: the app the update replaced goes back in the place of the running one, which is kept as failed.app.
  const mac = launcherCommand({ to: '1.0.0', from: '1.1.0', platform: 'darwin', share: '/data/p9', pid: 42, env: {}, exe: '/Applications/P9.app/Contents/MacOS/P9' });
  assert.deepEqual([mac.file, mac.args[0], ...mac.args.slice(2)], ['/bin/sh', '-c', 'p9-swap', '42', '/Applications/P9.app', '/data/p9/previous.app', '/data/p9/failed.app']);
  for (const [to, from] of [['1.0.0;calc', '1.1.0'], ['1.0.0', '../1.1.0'], ['', '1.1.0'], [undefined, '1.1.0']])
    assert.throws(() => launcherCommand({ to, from, platform: 'linux', env: {} }), /version-refused/);
});

test('a new launcher replaces the old one only when promoted; the restored version reads the launcher\'s record', async () => {
  const share = await temp();
  await mkdir(path.join(share, 'launcher'));
  assert.equal(await promoteLauncher(share, 'linux'), false, 'nothing waiting');
  await writeFile(path.join(share, 'launcher', 'p9-launch.sh'), 'old');
  await writeFile(path.join(share, 'launcher', 'p9-launch.sh.next'), 'new');
  assert.equal(await readFile(path.join(share, 'launcher', 'p9-launch.sh'), 'utf8'), 'old');
  assert.equal(await promoteLauncher(share, 'linux'), true);
  assert.equal(await readFile(path.join(share, 'launcher', 'p9-launch.sh'), 'utf8'), 'new');
  assert.equal(await readRollback(share), null);
  await writeFile(path.join(share, 'rollback.json'), JSON.stringify({ from: '1.1.0', to: '1.0.0', at: 'x', installer: 'kept' }));
  assert.deepEqual(await readRollback(share), { from: '1.1.0', to: '1.0.0', at: 'x', installer: 'kept' });
  await writeFile(path.join(share, 'rollback.json'), JSON.stringify({ from: '1.1.0', to: '<b>' }));
  assert.equal(await readRollback(share), null);
});

// Why a start was not healthy (an old daemon answering, no daemon, a window never ready) is written by the failed version,
// and the report carries it first; rollback.log gets it too, for a restored version that predates failed-start.log.
test('a start that is not healthy says why, and the rollback report carries it first', { timeout: 10_000 }, async () => {
  const ready = Promise.resolve();
  const old = {};
  assert.equal(await startHealthy({ version: '1.1.0', ready, health: async () => ({ version: '1.0.0' }), ms: 200, every: 10, seen: old }), false);
  assert.deepEqual(old, { ready: true, daemon: 'answered version 1.0.0' });
  const none = {};
  assert.equal(await startHealthy({ version: '1.1.0', ready: new Promise(() => {}), health: async () => { throw new Error('ECONNREFUSED'); }, ms: 200, every: 10, seen: none }), false);
  assert.deepEqual(none, { ready: false, daemon: 'did not answer (ECONNREFUSED)' });
  const share = await temp(), profile = await temp();
  await failedStart({ share, version: '1.1.0', seen: old, daemonLog: Array.from({ length: 60 }, (_, i) => 'line ' + i).join('\n'), installLog: 'stopped the daemon 4242\ntask started' });
  const log = await rollbackLog({ share, profile });
  assert.match(log, /^failed-start\.log: start of 1\.1\.0 not healthy: window ready, daemon answered version 1\.0\.0\ndaemon log \(end\):\nline 20\n/);
  assert.match(log, /line 59\nservice-install\.log \(end\):\nstopped the daemon 4242\ntask started\nrollback\.json: /);
  assert.doesNotMatch(log, /line 19\n/);
  const older = await readFile(path.join(share, 'rollback.log'), 'utf8');
  assert.match(older, /^\d{4}-\d\d-\d\dT\S+ start of 1\.1\.0 not healthy: window ready, daemon answered version 1\.0\.0\n  daemon: line 52\n[^]*  daemon: line 59\n$/);
  assert.doesNotMatch(older, /line 51\n/);
  assert.match(await rollbackLog({ share: await temp(), profile }), /^failed-start\.log: \(none\)\n/);
});

// In Server mode the connected server may run an older P9 that never answers the new version: the start check asks this
// computer's daemon, the one the update replaced, and reads that daemon's log. ponytail: a text check of main.mjs's wiring; the check only runs in a packaged build.
test('the start check asks this computer\'s daemon, never the Server mode remote', async () => {
  const main = await readFile(new URL('../apps/desktop/main.mjs', import.meta.url), 'utf8');
  const watch = main.slice(main.indexOf('startHealthy({'), main.indexOf('await failedStart('));
  assert.match(watch, /health: async \(\) => noLocal \? \{ version \} : health\(localState\)/); // a Mac without a P9 of its own has no daemon to ask
  assert.match(watch, /path\.join\(localState, '\.\.', 'daemon\.log'\)/);
  assert.match(watch, /unitFor\(localState\)/);
  assert.doesNotMatch(watch, /\b(health|unitFor)\(state\)|path\.join\(state,/);
});
