// p9 doctor (scripts/doctor.mjs): the check lines, the fixes it offers, and the p9 command the installers put on PATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { diagnose, format, runDoctor, agentsOnPath, VERSION } from '../scripts/doctor.mjs';
import { writeCommand, COMMAND_MARK } from '../scripts/teh.mjs';
import { NEW_ISSUE } from '../apps/server/anymouse.mjs';
import { root } from './helpers.mjs';

const run = promisify(execFile);

// A fake computer: every answer diagnose() reads, every fix it can make recorded in done.
async function fake({ platform = 'linux', service = { installed: true, running: true }, health = { version: VERSION }, files = {}, state, watch = null, appRunning = false, fix = {} } = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-doctor-')), share = path.join(home, 'share'), profile = path.join(home, 'profile');
  await mkdir(share, { recursive: true }); await mkdir(profile, { recursive: true });
  if (state) await writeFile(path.join(profile, 'update-state.json'), JSON.stringify(state));
  const all = Object.fromEntries(Object.entries(files).map(([name, text]) => [name.replace('$share', share).replace('$profile', profile), text]));
  const done = [];
  const c = {
    platform, share, profiles: [path.join(home, 'none'), profile], version: VERSION, daemonLog: 'the daemon log',
    read: async (file) => all[file] ?? (await readFile(file, 'utf8').catch(() => '')),
    exists: async (file) => file in all || (await readFile(file).then(() => true, () => false)),
    service: async () => ({ name: 'the service', detail: 'failed', ...service }),
    health: async () => { if (health instanceof Error) throw health; return health; },
    watch: async () => watch, appRunning: async () => appRunning,
    fixes: Object.fromEntries(['restart', 'repair', 'rollback'].map((act) => [act, async (arg) => { done.push(arg ? [act, arg] : act); return fix[act] ?? {}; }])),
  };
  return { c, done, share, profile };
}
const code = (name) => Object.assign(new Error(name), { code: name });

test('doctor lines: all well is two checks and no fix', async () => {
  const { c } = await fake();
  const lines = await diagnose(c);
  assert.deepEqual(lines.map((l) => [l.ok, l.text]), [[true, "P9's background service is running (the service)."], [true, 'The server answers: P9 ' + VERSION + '.']]);
  assert.equal(format(lines), "✓ P9's background service is running (the service).\n✓ The server answers: P9 " + VERSION + '.\n');
});

test('doctor lines: a service not installed, stopped, or a server not answering, each with its fix in plain words', async () => {
  let lines = await diagnose((await fake({ service: { installed: false }, health: code('ENOENT') })).c);
  assert.match(lines[0].text, /not installed/); assert.equal(lines[0].act, undefined, 'Linux: install-service is named, not run');
  assert.match(lines[1].text, /not answering \(nothing is running at its address\)/); assert.equal(lines[1].fix, 'Fix the service above first.');
  lines = await diagnose((await fake({ platform: 'win32', service: { installed: false }, health: code('ECONNREFUSED') })).c);
  assert.equal(lines[0].act, 'repair', 'Windows: the task is registered again');
  lines = await diagnose((await fake({ service: { installed: true, running: false }, health: new Error('timeout') })).c);
  assert.equal(lines[0].act, 'repair'); assert.match(lines[0].text, /installed but not running \(failed\)/); assert.equal(lines[0].log, 'the daemon log');
  assert.match(lines[1].text, /no answer in 2 s/);
  lines = await diagnose((await fake({ health: new Error('timeout') })).c);
  assert.equal(lines[1].act, 'restart', 'a running service that does not answer is restarted');
  lines = await diagnose((await fake({ health: { version: '0.0.1' } })).c);
  assert.deepEqual([lines[1].ok, lines[1].act], [false, 'restart']); assert.match(lines[1].text, /runs P9 0\.0\.1, but P9 .* is installed here/);
  const { c, share } = await fake({ health: code('ENOENT'), files: { '$share/service-install.log': 'error while loading shared libraries: libnss3.so: cannot open shared object file' } });
  assert.ok(share);
  lines = await diagnose(c);
  assert.ok(lines.some((l) => /library P9 needs is missing/.test(l.text) && /sudo apt install/.test(l.fix)), format(lines));
});

test('doctor lines: a failed update names the failed start reason; going back is offered only on Windows with the launcher', async () => {
  const state = { healthy: ['0.1.8'], failed: { '0.1.9': 1 } };
  const files = { '$share/failed-start.log': 'start of 0.1.9 not healthy: window none, daemon timeout\nmore' };
  let lines = await diagnose((await fake({ state, files })).c);
  const update = lines.find((l) => /update/.test(l.text));
  assert.equal(update.text, 'The update to P9 0.1.9 failed 1 of 2 starts: start of 0.1.9 not healthy: window none, daemon timeout.');
  assert.equal(update.act, undefined, 'Linux: no rollback offered (the launcher needs the AppImage path)');
  assert.match(update.fix, /goes back to 0\.1\.8 on its own/);
  lines = await diagnose((await fake({ platform: 'win32', state, files: { ...files, '$share/launcher/p9-launch.ps1': '' } })).c);
  const win = lines.find((l) => /update/.test(l.text));
  assert.equal(win.act, 'rollback'); assert.deepEqual([win.rollback.from, win.rollback.to], ['0.1.9', '0.1.8']);
  lines = await diagnose((await fake({ platform: 'win32', state: { healthy: [], failed: { '0.1.9': 2 } }, files: { '$share/launcher/p9-launch.ps1': '' } })).c);
  assert.match(lines.find((l) => /update/.test(l.text)).fix, /nothing to go back to: reinstall P9/);
  // No failed-start.log (an update before it existed): the update log's last "not healthy" line.
  const log = '2026-12-01T00:00:00Z start of 0.1.9 not healthy: window blank\n';
  lines = await diagnose((await fake({ state, files: { '$profile/p9-update.log': log } })).c);
  assert.match(lines.find((l) => /update/.test(l.text)).text, /2 starts: start of 0\.1\.9 not healthy: window blank\.$/);
  lines = await diagnose((await fake({ state: { healthy: ['0.1.9'], failed: {} }, files: { '$profile/p9-server.json': '{"host":"box"}' } })).c);
  assert.ok(lines.some((l) => l.ok && l.text === 'The last update started healthy (P9 0.1.9).'));
  assert.ok(lines.some((l) => l.ok && /Server mode on box.*Run p9 doctor on box too/.test(l.text)));
});

test('doctor fixes: asked one by one at a terminal, all with --yes, none when nobody can answer', async () => {
  let f = await fake({ service: { installed: true, running: false }, health: new Error('timeout'), fix: { repair: {} } });
  let out = '';
  const asked = [];
  let exit = await runDoctor({ c: f.c, out: (t) => { out += t; }, ask: async (q) => { asked.push(q); return 'y'; } });
  assert.deepEqual(asked, ['Fix "P9\'s background service is installed but not running (failed)."? y/n ']);
  assert.deepEqual(f.done, ['repair']); assert.match(out, /Done\./);
  assert.equal(exit, 1, 'the server line has no fix of its own while the service was down; it goes in the issue');
  f = await fake({ health: { version: '0.0.1' } }); out = '';
  exit = await runDoctor({ c: f.c, out: (t) => { out += t; }, yes: true });
  assert.deepEqual(f.done, ['restart']); assert.equal(exit, 1); assert.match(out, /Run p9 doctor again to check\./);
  f = await fake({ health: { version: '0.0.1' } }); out = '';
  exit = await runDoctor({ c: f.c, out: (t) => { out += t; } });
  assert.deepEqual(f.done, [], 'no terminal and no --yes: nothing runs');
  const link = out.match(/https:\S+/)[0];
  assert.ok(link.startsWith(NEW_ISSUE), link);
  const q = new URL(link).searchParams;
  assert.equal(q.get('template'), 'bug.yml'); assert.match(q.get('title'), /^p9 doctor: The server runs P9 0\.0\.1/); assert.match(q.get('doctor'), /✗ The server runs/);
  f = await fake({ health: { version: '0.0.1' } }); out = '';
  await runDoctor({ c: f.c, out: (t) => { out += t; }, ask: async () => 'n' });
  assert.deepEqual(f.done, [], 'n: not fixed');
  f = await fake({ health: { version: '0.0.1' }, fix: { restart: { error: 'restart-timeout' } } }); out = '';
  await runDoctor({ c: f.c, out: (t) => { out += t; }, yes: true });
  assert.match(out, /Not fixed: restart-timeout/); assert.match(out, /file an issue/);
  f = await fake(); out = '';
  assert.equal(await runDoctor({ c: f.c, out: (t) => { out += t; }, ask: async () => assert.fail('nothing to ask') }), 0);
  assert.match(out, /Nothing wrong found\./);
});

test('doctor fixes: going back waits for the app to quit; the agent offer names only the agents found', async () => {
  const state = { healthy: ['0.1.8'], failed: { '0.1.9': 1 } };
  let f = await fake({ platform: 'win32', state, files: { '$share/launcher/p9-launch.ps1': '' }, appRunning: true });
  let out = '';
  await runDoctor({ c: f.c, out: (t) => { out += t; }, yes: true });
  assert.deepEqual(f.done, []); assert.match(out, /quit P9 first/);
  f = await fake({ platform: 'win32', state, files: { '$share/launcher/p9-launch.ps1': '' } }); out = '';
  assert.equal(await runDoctor({ c: f.c, out: (t) => { out += t; }, yes: true }), 0);
  assert.equal(f.done[0][0], 'rollback'); assert.match(out, /going back now/);
  f = await fake({ health: { version: '0.0.1' } });
  const asked = [], launched = [];
  await runDoctor({ c: f.c, out: () => {}, agents: ['codex'], ask: async (q) => { asked.push(q); return /agent/.test(q) ? 'codex' : 'n'; }, launch: async (a, text) => launched.push([a, text]) });
  assert.equal(asked.at(-1), 'Fix with an agent? (codex/n) ');
  assert.equal(launched[0][0], 'codex'); assert.match(launched[0][1], /✗ The server runs P9 0\.0\.1/);
  const bins = new Set([path.join('/a', 'codex'), path.join('/w', 'claude.cmd')]);
  assert.deepEqual(await agentsOnPath({ PATH: ['/a', '/b'].join(path.delimiter) }, 'linux', async (f) => bins.has(f)), ['codex']);
  assert.deepEqual(await agentsOnPath({ Path: '/w' }, 'win32', async (f) => bins.has(f)), ['claude']);
});

test('p9 command: the AppImage and install.sh write it once, the same each time, and leave another program\'s p9 alone', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-command-')), file = path.join(home, '.local', 'bin', 'p9');
  assert.match(await writeCommand(home), /^written/);
  const first = await readFile(file, 'utf8');
  assert.ok(first.split('\n')[1].startsWith(COMMAND_MARK)); assert.match(first, /daemon\/current.*\n.*scripts\/p9\.mjs" "\$@"/);
  await writeCommand(home);
  assert.equal(await readFile(file, 'utf8'), first);
  // install.sh's write_command, run on its own with a fake HOME: the node and the clone's p9.mjs, quoted.
  const script = 'eval "$(sed -n \'/^q()/p; /^write_command()/,/^}/p\' scripts/install.sh)"; write_command "/opt/my node/node"';
  const env = { ...process.env, HOME: home, PATH: '/usr/bin:/bin' }; delete env.PWD; // bash then takes the real folder
  const real = await realpath(root);
  const { stdout } = await run('bash', ['-c', script], { cwd: root, env });
  const shim = await readFile(file, 'utf8');
  assert.equal(shim, "#!/bin/sh\n# Written by P9's install.sh: p9 doctor and P9's other commands. P9's uninstall removes it.\nexec '/opt/my node/node' '" + real + "/scripts/p9.mjs' \"$@\"\n");
  assert.match(stdout, /add ~\/\.local\/bin to your PATH/);
  await run('bash', ['-c', script], { cwd: root, env });
  assert.equal(await readFile(file, 'utf8'), shim, 'a second install writes the same file');
  await writeFile(file, '#!/bin/sh\necho someone else\n');
  assert.match((await run('bash', ['-c', script], { cwd: root, env })).stdout, /not P9's; left as is/);
  assert.match(await writeCommand(home), /^left as is/);
  assert.equal(await readFile(file, 'utf8'), '#!/bin/sh\necho someone else\n');
});

test('p9 command on Windows: p9.cmd, the PATH entry added once and unexpanded, and the uninstall takes both away (as text)', async () => {
  const ps1 = await readFile(path.join(root, 'scripts/install-windows.ps1'), 'utf8'), nsh = await readFile(path.join(root, 'scripts/installer.nsh'), 'utf8');
  const block = ps1.slice(ps1.indexOf('# p9 on PATH'), ps1.indexOf("catch { Say ('the p9 command was not added"));
  assert.match(block, /if \(-not \$dev\)/);
  assert.match(block, /DoNotExpandEnvironmentNames/); assert.match(block, /RegistryValueKind\]::ExpandString/);
  assert.match(block, /-notcontains \$bin\) \{/, 'added only when not already there');
  assert.match(block, /daemon\\current.*`n.*daemon\\%v%\\node\.exe/);
  const uninstall = nsh.slice(nsh.indexOf('!macro customUnInstall'), nsh.indexOf('!macroend', nsh.indexOf('!macro customUnInstall')));
  assert.ok(uninstall.indexOf("'\\P9\\bin'") > uninstall.indexOf('${ifNot} ${isUpdated}'), 'only a real uninstall, not an update');
  assert.match(uninstall, /TrimEnd\('\\'\) -ne \$\$b/); assert.match(uninstall, /RMDir \/r "\$LOCALAPPDATA\\P9\\bin"/);
});

// Owner's first try over SSH (2026-12-05): `p9 doctor --state` with no folder printed a Node stack trace.
test('p9 with a typing slip prints what is wrong and the usage line, never a stack trace', async () => {
  for (const [args, first] of [[['doctor', '--state'], 'p9: --state needs a value'], [['doctor', '--bogus'], 'p9: unknown option --bogus'], [['frob'], 'p9: usage: ']]) {
    const error = await run(process.execPath, [path.join(root, 'scripts/p9.mjs'), ...args]).then(() => null, e => e);
    assert.equal(error?.code, 2, args.join(' '));
    assert.ok(error.stderr.startsWith(first), error.stderr);
    assert.match(error.stderr, /usage: p9 \| p9 doctor \[--yes\] \[--state <folder>\]/);
    assert.doesNotMatch(error.stderr, /\n\s+at |ERR_PARSE_ARGS|Node\.js v/);
  }
});
