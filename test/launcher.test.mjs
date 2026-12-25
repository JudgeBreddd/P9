// AU4 (Linux AppImage): teh.mjs stageDaemon copies each daemon version out of the AppImage, and launcher/p9-launch.sh
// starts the one daemon/current names, whatever node and server the unit was installed with. The Windows side
// (install-windows.ps1, p9-launch.ps1) runs in windows-installer.yaml.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile, execFileSync, spawn } from 'node:child_process';
import { copyFile, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { stageDaemon } from '../scripts/teh.mjs';

const execFileAsync = promisify(execFile);
const launcherSource = fileURLToPath(new URL('../scripts/launcher/p9-launch.sh', import.meta.url));
// A resources/daemon folder whose node prints what it was started with.
async function daemon(version) {
  const source = await mkdtemp(path.join(os.tmpdir(), 'p9-daemon-'));
  await mkdir(path.join(source, 'apps', 'server'), { recursive: true });
  await mkdir(path.join(source, 'scripts', 'launcher'), { recursive: true });
  await writeFile(path.join(source, 'package.json'), JSON.stringify({ version }));
  await writeFile(path.join(source, 'node'), '#!/bin/sh\necho "$0" "$@"\n', { mode: 0o755 });
  await writeFile(path.join(source, 'apps', 'server', 'main.mjs'), '');
  await copyFile(launcherSource, path.join(source, 'scripts', 'launcher', 'p9-launch.sh'));
  return source;
}

test('each version is copied once, current names it, and only it and the one before are kept', { skip: process.platform === 'win32' }, async () => {
  const share = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-share-')));
  const daemons = path.join(share, 'daemon');
  assert.deepEqual(await stageDaemon(await daemon('1.0.0'), share), { version: '1.0.0', previous: '' });
  assert.equal(await readFile(path.join(daemons, 'current'), 'utf8'), '1.0.0');
  assert.ok(await stat(path.join(daemons, '1.0.0', '.complete')));
  assert.equal((await stat(path.join(share, 'launcher', 'p9-launch.sh'))).mode & 0o777, 0o755);
  assert.deepEqual(await stageDaemon(await daemon('1.1.0'), share), { version: '1.1.0', previous: '1.0.0' });
  // A copy cut short (no .complete) is made again.
  await mkdir(path.join(daemons, '1.2.0'));
  await stageDaemon(await daemon('1.2.0'), share);
  assert.ok(await stat(path.join(daemons, '1.2.0', 'node')));
  assert.deepEqual((await readdir(daemons)).sort(), ['1.1.0', '1.2.0', 'current']);
  // The same version again keeps the one before it.
  assert.deepEqual(await stageDaemon(await daemon('1.2.0'), share), { version: '1.2.0', previous: '1.2.0' });
  assert.deepEqual((await readdir(daemons)).sort(), ['1.1.0', '1.2.0', 'current']);
  await assert.rejects(stageDaemon(await daemon('1.0.0/../x'), share), /version-unreadable/);
});

// A new node that cannot run (a missing system library) is found before current names it: a restart before the user installs
// the package still runs the version before it, and the next start, with the library there, moves on.
test('a version whose node does not run is copied but not named in current, and nothing else changes', { skip: process.platform === 'win32' }, async () => {
  const share = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-share-')));
  const daemons = path.join(share, 'daemon'), launcher = path.join(share, 'launcher', 'p9-launch.sh');
  await stageDaemon(await daemon('1.0.0'), share);
  await stageDaemon(await daemon('1.1.0'), share);
  let checked;
  const broken = async (target) => { checked = target; return 'libatomic1'; };
  assert.deepEqual(await stageDaemon(await daemon('1.2.0'), share, broken), { version: '1.2.0', previous: '1.1.0', missing: 'libatomic1' });
  assert.equal(checked, path.join(daemons, '1.2.0'), 'the check runs on the copy');
  assert.equal(await readFile(path.join(daemons, 'current'), 'utf8'), '1.1.0');
  assert.deepEqual((await readdir(daemons)).sort(), ['1.0.0', '1.1.0', '1.2.0', 'current'], 'no version is let go');
  await rm(launcher + '.next', { force: true });
  assert.deepEqual(await stageDaemon(await daemon('1.2.0'), share, broken), { version: '1.2.0', previous: '1.1.0', missing: 'libatomic1' });
  await assert.rejects(stat(launcher + '.next'), 'the new launcher is not put in place');
  assert.deepEqual(await stageDaemon(await daemon('1.2.0'), share, async () => null), { version: '1.2.0', previous: '1.1.0' });
  assert.equal(await readFile(path.join(daemons, 'current'), 'utf8'), '1.2.0');
  assert.deepEqual((await readdir(daemons)).sort(), ['1.1.0', '1.2.0', 'current']);
});

test('the launcher starts the version current names, not the one the unit was installed with', { skip: process.platform === 'win32' }, async () => {
  const share = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-share-')));
  await stageDaemon(await daemon('2.0.0'), share);
  await stageDaemon(await daemon('2.1.0'), share);
  const launcher = path.join(share, 'launcher', 'p9-launch.sh'), old = path.join(share, 'daemon', '2.0.0');
  const out = execFileSync(launcher, [path.join(old, 'node'), path.join(old, 'apps', 'server', 'main.mjs'), '--workspace', '/w s'], { encoding: 'utf8' });
  const dir = path.join(share, 'daemon', '2.1.0');
  assert.equal(out, `${path.join(dir, 'node')} ${path.join(dir, 'apps', 'server', 'main.mjs')} --workspace /w s\n`);
  // A rollback rewrites current only.
  await writeFile(path.join(share, 'daemon', 'current'), '2.0.0\n');
  assert.match(execFileSync(launcher, ['n', 's'], { encoding: 'utf8' }), /daemon\/2\.0\.0\/node /);
  for (const bad of ['', '../2.1.0', '2.1.0;x', 'latest']) {
    await writeFile(path.join(share, 'daemon', 'current'), bad);
    assert.throws(() => execFileSync(launcher, ['n', 's'], { stdio: 'pipe' }), undefined, JSON.stringify(bad));
  }
});

test('an update\'s launcher waits as .next; a rollback puts the kept AppImage back, sets current and starts it', { skip: process.platform === 'win32', timeout: 30_000 }, async () => {
  const share = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-share-')));
  await stageDaemon(await daemon('3.0.0'), share);
  const launcher = path.join(share, 'launcher', 'p9-launch.sh');
  await writeFile(launcher, '#!/bin/sh\necho old\n', { mode: 0o755 });
  await stageDaemon(await daemon('3.1.0'), share);
  assert.equal(await readFile(launcher, 'utf8'), '#!/bin/sh\necho old\n', 'the launcher in use is not replaced');
  assert.equal(await readFile(launcher + '.next', 'utf8'), await readFile(launcherSource, 'utf8'));
  await copyFile(launcherSource, launcher);
  // The AppImage in use is 3.1.0's; the kept 3.0.0 one writes which it is when started.
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-home-')), started = path.join(home, 'started');
  const image = path.join(home, 'P9 Event Horizon.AppImage');
  await writeFile(image, '#!/bin/sh\necho 3.1.0\n', { mode: 0o755 });
  await mkdir(path.join(share, 'appimage'));
  await writeFile(path.join(share, 'appimage', '3.0.0.AppImage'), `#!/bin/sh\necho "3.0.0 \${APPIMAGE:-none}" >'${started}'\n`);
  const env = { PATH: process.env.PATH, HOME: home, APPIMAGE: image, APPDIR: '/tmp/.mount_x' };
  const run = (args) => execFileSync('/bin/sh', [launcher, '--rollback', ...args], { env, stdio: 'pipe' });
  for (const bad of [['3.0.0;x', '3.1.0', image, '1'], ['3.0.0', '3.0.0', image, '1'], ['3.0.0', '3.1.0', 'rel.AppImage', '1'],
    ['3.0.0', '3.1.0', image, '0'], ['3.0.0', '3.1.0', image], ['9.9.9', '3.1.0', image, '1']]) assert.throws(() => run(bad), undefined, JSON.stringify(bad));
  assert.equal(await readFile(image, 'utf8'), '#!/bin/sh\necho 3.1.0\n', 'nothing refused touched the AppImage');
  // Not execFileSync: a blocked event loop never reaps the app below, and kill -0 sees it until the launcher gives up.
  const app = spawn('sleep', ['1']);
  const begun = performance.now();
  await promisify(execFile)('/bin/sh', [launcher, '--rollback', '3.0.0', '3.1.0', image, String(app.pid)], { env });
  assert.ok(performance.now() - begun >= 500, 'it waited for the app to quit');
  assert.match(await readFile(image, 'utf8'), /3\.0\.0/);
  assert.equal((await stat(image)).mode & 0o777, 0o755);
  assert.equal(await readFile(path.join(share, 'daemon', 'current'), 'utf8'), '3.0.0');
  const record = JSON.parse(await readFile(path.join(share, 'rollback.json'), 'utf8'));
  assert.deepEqual([record.from, record.to, record.installer], ['3.1.0', '3.0.0', 'kept']);
  assert.match(await readFile(path.join(share, 'rollback.log'), 'utf8'), /going back to 3\.0\.0[\s\S]*starting it/);
  for (let i = 0; i < 50 && !await stat(started).catch(() => null); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.equal(await readFile(started, 'utf8'), '3.0.0 none\n', 'started again without the old mount\'s variables');
});

// A rollback to a version whose schema is older: the newer version migrated p9.db, which the older one refuses. With the
// daemon stopped, the launcher runs the older copy's own rollbackLedger, so its backup from before the migration is back.
test('a rollback stops the daemon, rolls p9.db back with the older version\'s ledger.mjs, then starts it', { skip: process.platform === 'win32', timeout: 30_000 }, async () => {
  const { DatabaseSync } = await import('node:sqlite');
  const { SCHEMA } = await import('../apps/server/ledger.mjs');
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-home-'))), share = path.join(home, '.local', 'share', 'p9');
  const bin = await mkdtemp(path.join(os.tmpdir(), 'p9-bin-')), state = path.join(home, '.local', 'state', 'p9-foundation');
  await stageDaemon(await daemon('3.0.0'), share);
  // The kept copy: real node and the real ledger.mjs, with what it imports.
  const old = path.join(share, 'daemon', '3.0.0'), repo = fileURLToPath(new URL('..', import.meta.url));
  await writeFile(path.join(old, 'node'), `#!/bin/sh\nexec '${process.execPath}' "$@"\n`, { mode: 0o755 });
  for (const file of ['apps/server/ledger.mjs', 'apps/server/agents.mjs', 'apps/server/checkpoint.mjs', 'packages/protocol/index.mjs']) {
    await mkdir(path.dirname(path.join(old, file)), { recursive: true });
    await copyFile(path.join(repo, file), path.join(old, file));
  }
  await stageDaemon(await daemon('3.1.0'), share);
  const launcher = path.join(share, 'launcher', 'p9-launch.sh');
  await copyFile(launcherSource, launcher);
  await mkdir(path.join(home, '.config', 'systemd', 'user'), { recursive: true });
  await writeFile(path.join(home, '.config', 'systemd', 'user', 'p9-foundation.service'), `[Service]\nExecStart=${launcher}\n`);
  await writeFile(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$@" >> '${bin}/calls'\n`, { mode: 0o755 });
  // p9.db one schema past what the kept copy reads, and the copy the migration took.
  await mkdir(state, { recursive: true });
  const ledger = path.join(state, 'p9.db');
  for (const [file, version, which] of [[ledger, SCHEMA + 1, 'new'], [ledger + '.v' + SCHEMA + '.bak', SCHEMA, 'old']]) {
    const db = new DatabaseSync(file);
    db.exec(`CREATE TABLE which (name TEXT); INSERT INTO which VALUES ('${which}'); PRAGMA user_version = ${version}`);
    db.close();
  }
  const image = path.join(home, 'P9 Event Horizon.AppImage');
  await writeFile(image, '#!/bin/sh\n', { mode: 0o755 });
  await mkdir(path.join(share, 'appimage'));
  await writeFile(path.join(share, 'appimage', '3.0.0.AppImage'), '#!/bin/sh\n');
  const app = spawn('true');
  await new Promise((resolve) => app.on('exit', resolve));
  await execFileAsync('/bin/sh', [launcher, '--rollback', '3.0.0', '3.1.0', image, String(app.pid)], { env: { PATH: bin + ':' + process.env.PATH, HOME: home } });
  assert.deepEqual((await readFile(path.join(bin, 'calls'), 'utf8')).trim().split('\n'), ['--user stop p9-foundation.service', '--user start p9-foundation.service']);
  const db = new DatabaseSync(ledger);
  assert.deepEqual([db.prepare('PRAGMA user_version').get().user_version, db.prepare('SELECT name FROM which').get().name], [SCHEMA, 'old']);
  db.close();
  assert.equal((await readdir(state)).filter((name) => name.startsWith('p9.db.rolled-back-')).length, 1, 'the newer file is kept beside it');
  assert.match(await readFile(path.join(share, 'rollback.log'), 'utf8'), new RegExp('p9\\.db rolled back from .*p9\\.db\\.v' + SCHEMA + '\\.bak'));
  // A second rollback finds a file the kept copy already reads: nothing changes, and the log says why.
  await execFileAsync('/bin/sh', [launcher, '--rollback', '3.0.0', '3.1.0', image, String(app.pid)], { env: { PATH: bin + ':' + process.env.PATH, HOME: home } });
  assert.match(await readFile(path.join(share, 'rollback.log'), 'utf8'), /p9\.db not rolled back: state-current/);
  assert.equal((await readdir(state)).filter((name) => name.startsWith('p9.db.rolled-back-')).length, 1);
  // A daemon that did not stop may still be writing p9.db: the file is left as it is.
  await writeFile(path.join(bin, 'systemctl'), `#!/bin/sh\n[ "$2" = stop ] && exit 1\nexit 0\n`, { mode: 0o755 });
  const newer = new DatabaseSync(ledger);
  newer.exec(`PRAGMA user_version = ${SCHEMA + 1}`);
  newer.close();
  await execFileAsync('/bin/sh', [launcher, '--rollback', '3.0.0', '3.1.0', image, String(app.pid)], { env: { PATH: bin + ':' + process.env.PATH, HOME: home } });
  assert.match(await readFile(path.join(share, 'rollback.log'), 'utf8'), /the daemon did not stop; p9\.db left as is/);
  const kept = new DatabaseSync(ledger);
  assert.equal(kept.prepare('PRAGMA user_version').get().user_version, SCHEMA + 1);
  kept.close();
});

// O22: on a minimal or server Ubuntu the bundled daemon node cannot load libatomic.so.1. appImageService runs the staged
// node once, names the package in service-install.log, returns it for the window (main.mjs getStatus), installs no unit,
// and teh doctor's bundle carries it.
test('O22: a staged node missing libatomic names libatomic1 and installs no unit', { skip: process.platform === 'win32', timeout: 30_000 }, async () => {
  const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-home-')));
  const resources = await mkdtemp(path.join(os.tmpdir(), 'p9-resources-'));
  const source = await daemon('4.0.0');
  await writeFile(path.join(source, 'node'), '#!/bin/sh\necho "$0: error while loading shared libraries: libatomic.so.1: cannot open shared object file: No such file or directory" >&2\nexit 127\n', { mode: 0o755 });
  await execFileAsync('cp', ['-r', source, path.join(resources, 'daemon')]);
  const teh = new URL('../scripts/teh.mjs', import.meta.url).href;
  const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e',
    `const m = await import(${JSON.stringify(teh)}); console.log(JSON.stringify(await m.appImageService(process.argv[1], '/nonexistent.AppImage')))`, resources],
  { env: { ...process.env, HOME: home }, timeout: 20_000 });
  assert.deepEqual(JSON.parse(stdout.trim().split('\n').pop()), { missing: 'libatomic1' });
  const log = await readFile(path.join(home, '.local', 'share', 'p9', 'service-install.log'), 'utf8');
  assert.match(log, /missing library: libatomic1 \(on Ubuntu: sudo apt install libatomic1\)/);
  assert.equal(await stat(path.join(home, '.config', 'systemd', 'user', 'p9-foundation.service')).catch(() => null), null, 'no unit');
  const { collectBundle, missingLibrary } = await import('../scripts/teh.mjs');
  assert.equal(collectBundle({ status: '', journal: '', install: log }).missingLibrary, 'libatomic1', 'doctor bundle names it');
  assert.equal(collectBundle({ status: '', journal: '' }).missingLibrary, null);
  assert.equal(collectBundle({ status: '', journal: '', install: log, daemon: { status: 'ok' } }).missingLibrary, null, 'an old line in the log is not reported once the daemon answers');
  assert.equal(missingLibrary('node: error while loading shared libraries: libfoo.so.3: cannot open'), 'libfoo.so.3', 'unknown file: its own name');
  assert.equal(missingLibrary('error while loading shared libraries: /etc/passwd; rm'), null, 'only lib*.so names');
});

// O135 (laptop, 2026-11-16): a launcher unit whose override.conf drop-in ran a source copy was restarted onto the same source
// copy on every update, and nobody was told. appImageService reads what systemd runs (systemctl show ExecStart, drop-ins
// included): a non-launcher ExecStart is left alone, named in service-install.log and returned; a launcher one is restarted.
test('O135: a drop-in that runs a source copy is not restarted; its path is logged and returned', { skip: process.platform === 'win32', timeout: 30_000 }, async () => {
  const source = await daemon('5.0.0');
  const teh = new URL('../scripts/teh.mjs', import.meta.url).href;
  const once = async (shows, fails = false, unit = true) => {
    const home = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-home-')));
    const resources = await mkdtemp(path.join(os.tmpdir(), 'p9-resources-')), bin = await mkdtemp(path.join(os.tmpdir(), 'p9-bin-'));
    await execFileAsync('cp', ['-r', source, path.join(resources, 'daemon')]);
    const launcher = path.join(home, '.local', 'share', 'p9', 'launcher', 'p9-launch.sh'), units = path.join(home, '.config', 'systemd', 'user');
    await mkdir(units, { recursive: true });
    if (unit) await writeFile(path.join(units, 'p9-foundation.service'), `[Service]\nExecStart=${launcher}\n`);
    await writeFile(path.join(bin, 'shows'), shows(launcher));
    await writeFile(path.join(bin, 'systemctl'), `#!/bin/sh\necho "$@" >> "${bin}/calls"\n[ "$2" = show ] && ${fails ? 'exit 1' : `cat "${bin}/shows"`}\nexit 0\n`, { mode: 0o755 });
    const { stdout } = await execFileAsync(process.execPath, ['--input-type=module', '-e',
      `const m = await import(${JSON.stringify(teh)}); console.log(JSON.stringify(await m.appImageService(process.argv[1], '/nonexistent.AppImage') ?? null))`, resources],
    { env: { ...process.env, HOME: home, PATH: bin + ':' + process.env.PATH }, timeout: 20_000 });
    return { home, result: JSON.parse(stdout.trim().split('\n').pop()), calls: (await readFile(path.join(bin, 'calls'), 'utf8').catch(() => '')).trim().split('\n'),
      log: await readFile(path.join(home, '.local', 'share', 'p9', 'service-install.log'), 'utf8'),
      gone: await readFile(path.join(units, 'p9-foundation.service.d', 'p9-gone.conf'), 'utf8').catch(() => null) };
  };
  const checkout = '/srv/src/p9/apps/server/main.mjs';
  const dropIn = await once(() => `{ path=/usr/bin/node ; argv[]=/usr/bin/node ${checkout} ; ignore_errors=no ; start_time=[n/a] ; pid=0 }\n`);
  assert.deepEqual(dropIn.result, { checkout: `/usr/bin/node ${checkout}`, seen: `{ path=/usr/bin/node ; argv[]=/usr/bin/node ${checkout} ; ignore_errors=no ; start_time=[n/a] ; pid=0 }\n` },
    'returned for the window, with the exact ExecStart answer useInstalledDaemon checks again');
  assert.deepEqual(dropIn.calls.filter((c) => !c.includes(' show ')), [], 'the drop-in\'s service was restarted: ' + JSON.stringify(dropIn.calls));
  assert.match(dropIn.log, new RegExp(`a source checkout's unit; left as it is: /usr/bin/node ${checkout}`));
  // FIX1 (Reviewer): no restart without a read, parsed ExecStart whose program is the launcher.
  const named = await once((launcher) => `{ path=/usr/bin/bash ; argv[]=/usr/bin/bash -c ${launcher} ; ignore_errors=no ; pid=0 }\n`);
  assert.deepEqual(named.calls.filter((c) => !c.includes(' show ')), [], 'another program naming the launcher was restarted');
  assert.match(named.result.checkout, /^\/usr\/bin\/bash -c /);
  for (const [why, shows] of [['empty', () => ''], ['unparseable', (launcher) => launcher + '\n'], ['failed', null]]) {
    const unknown = await once(shows ?? (() => ''), !shows);
    assert.deepEqual(unknown.result, { checkout: null }, why);
    assert.deepEqual(unknown.calls.filter((c) => !c.includes(' show ')), [], why + ': restarted without knowing what runs');
    assert.match(unknown.log, /what the service runs could not be read; left as it is/, why);
  }
  const own = await once((launcher) => `{ path=${launcher} ; argv[]=${launcher} ; ignore_errors=no ; pid=0 }\n`);
  assert.ok(own.calls.includes('--user restart p9-foundation.service'), 'a launcher service is still restarted onto the new version: ' + JSON.stringify(own.calls));
  console.log('PASS O135: a drop-in running a source copy is left, logged and returned; a launcher service is restarted');
  // The gone line: a launcher unit (one written before it had any, or whose line names a version since deleted) gets a drop-in
  // that runs the events.cjs of the version daemon/current names, read when it stops, and systemd reloads before the restart.
  assert.ok(own.gone, 'no gone drop-in for a launcher unit');
  assert.deepEqual(own.calls.filter((c) => !c.includes(' show ')), ['--user daemon-reload', '--user restart p9-foundation.service']);
  const goneRuns = async ({ home, gone }) => {
    const [, script, ...args] = gone.match(/^ExecStopPost=-\/bin\/sh -c '(.*)' "(.*)" "(.*)"$/m);
    assert.match(gone, /^ExecStopPost=$/m, 'the unit\'s own gone line is reset');
    const share = path.join(home, '.local', 'share', 'p9'), events = path.join(home, '.local', 'state', 'p9-foundation', 'p9-events.jsonl');
    assert.deepEqual(args, [share, events]);
    // systemd turns $$ into $; the staged node prints what it was started with.
    const { stdout } = await execFileAsync('/bin/sh', ['-c', script.replaceAll('$$', '$'), ...args]);
    const dir = path.join(share, 'daemon', '5.0.0');
    assert.equal(stdout, `${path.join(dir, 'node')} ${path.join(dir, 'apps', 'server', 'events.cjs')} gone ${events}\n`);
  };
  await goneRuns(own);
  assert.equal(dropIn.gone, null, 'a source checkout\'s unit got the gone drop-in');
  // A fresh install: written before install-service runs (its daemon-reload reads it).
  const fresh = await once(() => '', false, false);
  assert.ok(fresh.gone, 'no gone drop-in on a fresh install: ' + fresh.log);
  await goneRuns(fresh);
  console.log('PASS O135: a launcher unit, new or old, gets the gone drop-in that runs the current version');
});
