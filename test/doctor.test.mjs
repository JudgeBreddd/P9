// p9 doctor (scripts/doctor.mjs): the check lines, the fixes it offers, and the p9 command the installers put on PATH.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { mkdir, mkdtemp, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { promisify } from 'node:util';
import { diagnose, format, runDoctor, agentsOnPath, FIRST_PROMPT, memoryLines, systemLines, setupLines, programLines, databaseLines, sliceEvidence, memoryEvidence, folderSize, writeWhole, sameInstall, issue, VERSION } from '../scripts/doctor.mjs';
import { writeCommand, COMMAND_MARK } from '../scripts/teh.mjs';
import { NEW_ISSUE } from '../apps/server/anymouse.mjs';
import { root } from './helpers.mjs';

const run = promisify(execFile);

// A fake computer: every answer diagnose() reads, every fix it can make recorded in done.
// units: the P9 daemons installed here (default: this one, when service says installed). logs: { name: mtime } in the update folder.
async function fake({ platform = 'linux', service = { installed: true, running: true }, health = { version: VERSION }, files = {}, state, watch = null, appRunning = false, fix = {},
  unitState = '/run/user/1/p9-foundation', from = 'the default', units, workspace = null, installer = true, logs = {}, job = null, memory = null, system = null, journal = '', setup = null, probe, database = null,
  root, after = {}, offer } = {}) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-doctor-')), share = path.join(home, 'share'), profile = path.join(home, 'profile');
  await mkdir(share, { recursive: true }); await mkdir(profile, { recursive: true });
  if (state) await writeFile(path.join(profile, 'update-state.json'), JSON.stringify(state));
  const at = (name) => name.replace('$share', share).replace('$profile', profile).replace('$home', home);
  const all = Object.fromEntries(Object.entries(files).map(([name, text]) => [at(name), text]));
  const unit = platform === 'win32' ? 'P9 Foundation' : path.basename(unitState) + '.service';
  const done = [];
  // What the checks read now; after[act](now) changes it when that fix runs (a fix that works, or one that does not).
  const now = { health, memory, service };
  const c = {
    platform, share, home, state: unitState, from, unit, profiles: [path.join(home, 'none'), profile], version: VERSION, daemonLog: 'the daemon log',
    root, nodeVersion: 'v26.15.1', write: (file, text) => writeFile(file, text),
    units: async () => units ?? (service.installed === false ? [] : [{ unit }]), workspace: async () => workspace,
    node: '/opt/p9/node', installer: '/opt/p9/scripts/install-service.mjs',
    list: async (dir) => Object.entries(logs).filter(() => dir === at('$home/.local/state/p9-foundation/update')).map(([name, mtime]) => ({ name, mtime })),
    read: async (file) => all[file] ?? (await readFile(file, 'utf8').catch(() => '')),
    exists: async (file) => (file.endsWith('install-service.mjs') ? installer : file in all || (await readFile(file).then(() => true, () => false))),
    service: async () => ({ name: 'the service', detail: 'failed', ...now.service }),
    health: async () => { if (now.health instanceof Error) throw now.health; return now.health; }, updateJob: async () => job,
    memory: async () => { if (now.memory instanceof Error) throw now.memory; return now.memory; }, system: async () => system, journal: async () => journal,
    setup: async () => setup, probe: async () => probe, database: async (deep) => (database ? { ...database, deep } : null),
    watch: async () => watch, appRunning: async () => appRunning,
    // offer: GET /update/latest's answer (update.mjs check), or an Error; none: a computer without the check.
    ...(offer === undefined ? {} : { updateCheck: async () => { if (offer instanceof Error) throw offer; return offer; } }),
    fixes: { ...Object.fromEntries(['restart', 'repair', 'rollback', 'end'].map((act) => [act, async (arg) => { done.push(arg ? [act, arg] : act); after[act]?.(now); return fix[act] ?? {}; }])),
      // The server update: fix.update is the events server-update.mjs tells, the last one its answer.
      update: async (version, tell) => { done.push(['update', version]); for (const event of fix.update ?? []) tell(event); return fix.update?.at(-1) ?? { phase: 'current' }; } },
  };
  return { c, done, share, profile };
}
const code = (name) => Object.assign(new Error(name), { code: name });

test('doctor lines: all well is the header and two checks, no fix', async () => {
  const { c } = await fake();
  const lines = await diagnose(c);
  assert.equal(format(lines), 'Checking P9 at /run/user/1/p9-foundation (service p9-foundation.service, the default).\n'
    + "✓ P9's background service is running (the service).\n✓ The server answers: P9 " + VERSION + '.\n');
  assert.match(format(await diagnose((await fake({ unitState: '/tmp/p9-nope', from: 'from --state' })).c)), /^Checking P9 at \/tmp\/p9-nope \(service p9-nope\.service, from --state\)\.\n/);
});

test('doctor lines: a server on a Node with the CVE-2026-143945 flaw is named, with the command that moves it', async () => {
  const at = async (node, options = {}) => diagnose((await fake({ root: '/opt/p9', health: { version: VERSION, from: '/opt/p9', node }, files: { '/opt/p9/scripts/service-node.mjs': '' }, ...options })).c);
  const flawed = (lines) => lines.find((l) => l.key === 'node');
  const line = flawed(await at('26.14.0'));
  assert.equal(line.ok, false); assert.match(line.text, /runs on Node 26\.14\.0, .*CVE-2026-143945/);
  assert.match(line.fix, /^In \/opt\/p9 run: node scripts\/service-node\.mjs --restart \(if it names a Node of your own, update that Node first\)\. Confirm: /);
  assert.match(flawed(await at('26.14.0', { files: {} })).fix, /^Update P9/, 'a packaged P9 has no such script');
  for (const fine of ['26.15.1', '27.0.0', undefined]) assert.equal(flawed(await at(fine)), undefined, String(fine));
  assert.ok((await at('26.15.1')).some((l) => l.ok && l.text.endsWith('It runs on Node 26.15.1.')));
});

test('doctor lines: a service not installed, stopped, or a server not answering, each with its fix in plain words', async () => {
  let lines = (await diagnose((await fake({ service: { installed: false }, health: code('ENOENT') })).c)).slice(1);
  assert.match(lines[0].text, /not installed/); assert.equal(lines[0].act, undefined, 'Linux: install-service is named, not run');
  lines = await diagnose((await fake({ platform: 'darwin', service: { installed: false }, health: code('ECONNREFUSED') })).c);
  assert.ok(lines.some((line) => line.act === 'repair' && /sets up its login item again/.test(line.fix)), 'a Mac');
  lines = (await diagnose((await fake({ platform: 'win32', service: { installed: false }, health: code('ECONNREFUSED') })).c)).slice(1);
  assert.equal(lines[0].act, 'repair', 'Windows: the task is registered again');
  assert.equal(lines[0].log, undefined, 'Windows: no daemon.log yet, no Log line');
  lines = (await diagnose((await fake({ service: { installed: true, running: false }, health: new Error('timeout') })).c)).slice(1);
  assert.equal(lines[0].act, 'repair'); assert.match(lines[0].text, /installed but not running \(failed\)/); assert.equal(lines[0].log, 'the daemon log');
  assert.match(lines[1].text, /no answer in 2 s/); assert.equal(lines[1].fix, 'Fix the service above first.');
  // Every ✗ with a fix says how to confirm it worked.
  for (const options of [{ service: { installed: true, running: false } }, { health: new Error('timeout') }, { health: { version: '0.0.1' } }, { service: { installed: false }, health: code('ENOENT'), workspace: '/w' }])
    for (const l of (await diagnose((await fake(options)).c)).filter((l) => !l.ok && l.fix && l.fix !== 'Fix the service above first.'))
      assert.match(l.confirm ? 'Confirm: ' + l.confirm : l.fix, /Confirm: p9 doctor shows "The server answers: P9 /, l.text);
  lines = (await diagnose((await fake({ health: new Error('timeout') })).c)).slice(1);
  assert.equal(lines[1].act, 'restart', 'a running service that does not answer is restarted');
  lines = (await diagnose((await fake({ health: { version: '0.0.1' } })).c)).slice(1);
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
  let f = await fake({ service: { installed: true, running: false }, health: new Error('timeout'), fix: { repair: {} }, after: { repair: (now) => { now.service = { installed: true, running: true }; } } });
  let out = '';
  const asked = [];
  let exit = await runDoctor({ c: f.c, out: (t) => { out += t; }, ask: async (q) => { asked.push(q); return 'y'; } });
  assert.deepEqual(asked, ['Fix "P9\'s background service is installed but not running (failed)."? y/n ']);
  assert.deepEqual(f.done, ['repair']); assert.match(out, /Done\./);
  assert.equal(exit, 1, 'the server line has no fix of its own while the service was down; it goes in the issue');
  f = await fake({ health: { version: '0.0.1' }, after: { restart: (now) => { now.health = { version: VERSION }; } } }); out = '';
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
  assert.match(out, /Not fixed: restart-timeout/); assert.match(out, /File an issue/);
  f = await fake(); out = '';
  assert.equal(await runDoctor({ c: f.c, out: (t) => { out += t; }, ask: async () => assert.fail('nothing to ask') }), 0);
  assert.match(out, /Nothing wrong found\./);
});

// The server update from p9 doctor: a newer release is a note, asked at the end at a terminal only, then the desktop's path.
test('doctor update: a newer release is a note, asked at the end at a terminal (also under --yes), never run unasked, and none while it runs, after a failed try or with no server', async () => {
  const NEXT = '9.9.9', offer = { version: VERSION, supported: true, latest: NEXT, newer: true };
  const steps = [{ phase: 'downloading', host: 'this server', version: NEXT }, { phase: 'waiting-turns', host: 'this server', version: NEXT, turns: 2 },
    { phase: 'waiting-turns', host: 'this server', version: NEXT, turns: 2 }, { phase: 'done', host: 'this server', version: NEXT }];
  let f = await fake({ offer, fix: { update: steps } }), out = '';
  const asked = [];
  assert.equal(await runDoctor({ c: f.c, out: (t) => { out += t; }, ask: async (q) => { asked.push(q); return 'y'; } }), 0);
  const noteLine = `! P9 ${NEXT} is out; this server runs P9 ${VERSION}.\n`
    + '    Note: p9 doctor updates it when run in a terminal: it asks at the end. Or press Update in Settings on the phone. The update waits for running turns to finish, then restarts.\n';
  assert.ok(out.includes(noteLine), out);
  assert.deepEqual(asked, [`Update P9 on this server to ${NEXT}? It waits for running turns to finish, then restarts. y/n `]);
  assert.deepEqual(f.done, [['update', NEXT]]);
  assert.match(out, /P9 on this server is downloading 9\.9\.9 from GitHub Releases\.\n {2}P9 on this server will update to 9\.9\.9: waiting for 2 chats to finish their turn\.\n {2}P9 on this server is now 9\.9\.9\.\n/);
  assert.equal(out.match(/waiting for 2 chats/g).length, 1, 'a step said once');

  // No terminal (no ask), with or without --yes: nothing is run unasked. At a terminal --yes still asks.
  for (const [why, options, done] of [['--yes, no terminal', { yes: true }, []], ['no terminal', {}, []], ['n', { ask: async () => 'n' }, []],
    ['--yes at a terminal', { yes: true, ask: async () => 'y' }, [['update', NEXT]]]]) {
    f = await fake({ offer, fix: { update: steps } });
    await runDoctor({ c: f.c, out: () => {}, ...options });
    assert.deepEqual(f.done, done, why);
  }
  // A rolled-back result is told by the desktop's path; an answer with nothing told says so.
  f = await fake({ offer, fix: { update: [{ phase: 'rolled-back', host: 'this server', version: NEXT, reason: 'start-failed', rolledBack: true }] } }); out = '';
  await runDoctor({ c: f.c, out: (t) => { out += t; }, ask: async () => 'y' });
  assert.match(out, /did not start on 9\.9\.9 and went back to its old copy \(start-failed\)/);
  f = await fake({ offer }); out = '';
  await runDoctor({ c: f.c, out: (t) => { out += t; }, ask: async () => 'y' });
  assert.match(out, /Not updated \(current\)\. Run p9 doctor again to check\./);

  const note = async (options) => format(await diagnose((await fake(options)).c));
  for (const [why, answer] of [['current', { ...offer, latest: VERSION, newer: false }], ['running', { ...offer, job: { phase: 'building', version: NEXT } }],
    ['tried', { ...offer, tried: { phase: 'rolled-back', reason: 'start-failed' } }], ['unsupported', { ...offer, supported: false }]])
    assert.doesNotMatch(await note({ offer: answer }), /is out/, why);
  assert.match(await note({ offer: { ...offer, job: { phase: 'failed', version: NEXT, error: 'download-failed' } } }), /9\.9\.9 is out/, 'a lost download is offered again');
  assert.doesNotMatch(await note({ offer: { ...offer, job: { phase: 'failed', version: NEXT, error: 'build-failed' } } }), /is out/, 'a failed build waits for a restart, as on the desktop');
  assert.match(await note({ offer: { ...offer, error: 'check-failed: HTTP 403' } }), /– Could not check for a newer P9: check-failed: HTTP 403\./);
  assert.match(await note({ offer: new Error('timeout') }), /– Could not check for a newer P9: timeout\./);
  const down = await note({ offer, health: code('ECONNREFUSED') });
  assert.match(down, /– The check for a newer P9 is skipped: it needs the server above\./); assert.doesNotMatch(down, /is out/);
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
  const bins = new Set([path.join('/a', 'codex'), path.join('/b', 'agy'), path.join('/w', 'claude.cmd')]);
  assert.deepEqual(await agentsOnPath({ PATH: ['/a', '/b'].join(path.delimiter) }, 'linux', async (f) => bins.has(f)), ['codex', 'agy']);
  assert.deepEqual(FIRST_PROMPT.agy, ['-i'], 'agy takes the first prompt of an interactive session after -i');
  assert.deepEqual(await agentsOnPath({ Path: '/w' }, 'win32', async (f) => bins.has(f)), ['claude']);
});

// With --state on a folder no service uses: an install fix that would have made a second P9,
// with a <placeholder> to fill in, a second ✗ for the server and a journal line for a unit that does not exist.
test('doctor lines: a service not installed under this name names the one installed instead, with no install fix', async () => {
  const f = await fake({ unitState: '/tmp/p9-nope', from: 'from --state', service: { installed: false }, health: code('ENOENT'),
    units: [{ unit: 'p9-foundation.service', state: '/run/user/1/p9-foundation' }] });
  const text = format(await diagnose(f.c));
  assert.equal(text, 'Checking P9 at /tmp/p9-nope (service p9-nope.service, from --state).\n'
    + '✗ P9 is installed as p9-foundation.service; the doctor checked p9-nope.service (from --state).\n'
    + "    Fix: To check it: p9 doctor --state '/run/user/1/p9-foundation'\n"
    + '– The server check is skipped: it needs the service above.\n');
  let out = '';
  assert.equal(await runDoctor({ c: f.c, out: (t) => { out += t; }, yes: true }), 1);
  assert.deepEqual(f.done, [], 'nothing to install or repair');
  assert.match(out, /Not fixed here\. File an issue/, 'no log was named, so none is pointed to');
});

test('doctor lines: the install fix pastes as is, with the recorded workspace, or says in words what is not known', async () => {
  const fixOf = async (options) => (await diagnose((await fake({ service: { installed: false }, health: code('ENOENT'), ...options })).c))[1].fix;
  assert.equal(await fixOf({ workspace: "/srv/my 'work'" }), "Install it: '/opt/p9/node' '/opt/p9/scripts/install-service.mjs' '/srv/my '\\''work'\\'''");
  assert.equal(await fixOf({ workspace: '/w', unitState: '/run/user/1/p9-dev' }), "Install it: '/opt/p9/node' '/opt/p9/scripts/install-service.mjs' --unit p9-dev '/w'");
  const unknown = await fixOf({});
  assert.match(unknown, /^P9 did not record which workspace folder this install used\. Install it with '\/opt\/p9\/node' '\/opt\/p9\/scripts\/install-service\.mjs' followed by your workspace folder/);
  assert.equal(await fixOf({ installer: false, workspace: '/w' }), "Run P9's installer again.");
  for (const fix of [unknown, await fixOf({ workspace: '/w' })]) assert.doesNotMatch(fix, /</);
  const lines = await diagnose((await fake({ service: { installed: false }, health: code('ENOENT') })).c);
  assert.deepEqual(lines.slice(1).map((l) => [l.ok, l.log]), [[false, undefined], [true, undefined]], 'one ✗, the server skipped, no journal line');
  assert.equal(lines[2].text, 'The server check is skipped: it needs the service above.');
});

// A server an app asked to update to a newer version, where the update stopped: the doctor says the server is behind.
test('doctor lines: a server older than the app that asked it to update', async () => {
  const update = '$home/.local/state/p9-foundation/update/', id = 'a'.repeat(8) + '-0000-0000-0000-' + '0'.repeat(12);
  const lineOf = async (options) => (await diagnose((await fake({ health: { version: '0.1.9-beta.22' }, ...options })).c)).find((l) => /update/.test(l.text) && !/answers/.test(l.text));
  const failed = await lineOf({ files: { [update + 'last-try.json']: JSON.stringify({ id, version: '0.1.9-beta.27', from: '0.1.9-beta.22', at: Date.parse('2026-12-05T16:41:00'), phase: 'failed', error: 'unpack-failed' }) } });
  assert.equal(failed.text, 'This server runs P9 0.1.9-beta.22. The update to P9 0.1.9-beta.27, asked on 2026-12-05 16:41, arrived as an archive that does not unpack.');
  assert.equal(failed.act, 'restart');
  assert.match(failed.fix, /^Restart P9 on this server \(it forgets the failed try\), then update again: run p9 doctor, or press Update in Settings on the phone\. Confirm: p9 doctor shows "The server answers: P9 0\.1\.9-beta\.27\."$/);
  assert.ok(failed.log.endsWith(path.join('update', id + '.log')));
  // The job the server still holds wins over an older last-try.json: a release whose files name another version is a note.
  const live = { id, version: '0.1.9-beta.27', from: '0.1.9-beta.22', started: Date.parse('2026-12-05T16:41:00'), phase: 'failed', error: 'version-mismatch', found: '0.1.9-beta.22' };
  const wrong = await lineOf({ job: live, logs: { [id + '.log']: 5 } });
  assert.deepEqual([wrong.ok, wrong.mark, wrong.act], [true, '!', undefined]);
  assert.equal(wrong.text, 'The update to P9 0.1.9-beta.27, asked on 2026-12-05 16:41, was refused: its files say they are P9 0.1.9-beta.22. That release was built wrong; this computer is fine and keeps running P9 0.1.9-beta.22.');
  assert.match(format([wrong]), /\n    Note: Nothing to do here\. Connect from an app newer than 0\.1\.9-beta\.27/);
  assert.match((await lineOf({ job: { ...live, error: 'download-failed', detail: 'HTTP 404' } })).text, /could not download that version \(HTTP 404\)\.$/);
  assert.match((await lineOf({ job: { ...live, error: 'press-stopped' } })).text, /was stopped before the switch, or a newer one took its place\.$/);
  // Before last-try.json: a job log newer than the last finished update, with no version anywhere.
  const legacy = await lineOf({ logs: { [id + '.log']: Date.parse('2026-12-05T16:41:00'), 'b.log': 1 }, files: { [update + 'result.json']: JSON.stringify({ id: 'b', version: '0.1.9-beta.22', ok: true, at: 2 }) } });
  assert.match(legacy.text, /^An app asked this server to update on 2026-12-05 16:41 and the update did not finish\. This server runs P9 0\.1\.9-beta\.22, which does not record/);
  assert.deepEqual([legacy.ok, legacy.mark], [true, '!'], 'nothing to fix: a note, not a ✗');
  assert.equal(await lineOf({ logs: { 'b.log': 2 }, files: { [update + 'result.json']: JSON.stringify({ id: 'b', version: '0.1.9-beta.22', ok: true, at: 2 }) } }), undefined, 'the last try finished');
  const tried = (extra) => ({ [update + 'last-try.json']: JSON.stringify({ id, version: '0.1.9-beta.27', from: '0.1.9-beta.22', at: Date.now(), phase: 'failed', ...extra }) });
  assert.equal(await lineOf({ health: { version: '0.1.9-beta.27' }, files: tried() }), undefined, 'the server caught up since');
  assert.equal((await lineOf({ files: tried({ phase: 'building' }) })).ok, true, 'a try under way is not a failure');
  const old = Date.now() - 90 * 60_000;
  assert.equal((await lineOf({ job: { ...live, phase: 'waiting-turns', error: undefined, started: old } })).ok, true, 'a live job waiting on a turn past the hour is not a failure');
  assert.equal((await lineOf({ files: tried({ phase: 'waiting-turns', at: old }) })).ok, false, 'a record past the hour with no live job is');
  assert.equal(await lineOf({ service: { installed: false }, units: [], health: code('ENOENT'), files: tried() }), undefined, 'no service, no update folder of its own');
});

test('p9 command: the AppImage and install.sh write it once, the same each time, and leave another program\'s p9 alone', async () => {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-command-')), file = path.join(home, '.local', 'bin', 'p9');
  assert.match(await writeCommand(home), /^written/);
  const first = await readFile(file, 'utf8');
  assert.ok(first.split('\n')[1].startsWith(COMMAND_MARK)); assert.match(first, /daemon\/current.*\nexport P9_APP="\$s\/appimage\/\$v\.AppImage"\n.*scripts\/p9\.mjs" "\$@"/);
  await writeCommand(home);
  assert.equal(await readFile(file, 'utf8'), first);
  // A Mac: from inside the app, wherever it is, its folder's quotes and spaces kept.
  const macApp = path.join(home, "Bob's Apps", 'P9 Event Horizon.app'), daemon = path.join(macApp, 'Contents', 'Resources', 'daemon');
  await mkdir(daemon, { recursive: true }); await writeFile(path.join(daemon, 'node'), '#!/bin/sh\necho "$1|$2|$P9_APP|$XDG_RUNTIME_DIR"\n', { mode: 0o755 });
  await writeCommand(home, macApp);
  assert.equal((await run(file, ['doctor'], { env: { HOME: home, PATH: '/usr/bin:/bin' } })).stdout.trim(),
    [path.join(daemon, 'scripts', 'p9.mjs'), 'doctor', path.join(macApp, 'Contents', 'MacOS', 'P9 Event Horizon'), path.join(home, '.p9')].join('|'));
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
  assert.match(block, /daemon\\current.*`nset `"P9_APP=" \+ \$exe \+ "`"`r`n`.*daemon\\%v%\\node\.exe/, 'P9_APP names the installed exe');
  assert.match(block, /\$exe = Full \(Join-Path \$PSScriptRoot '\.\.\\\.\.\\\.\.\\p9-event-horizon\.exe'\)/);
  const uninstall = nsh.slice(nsh.indexOf('!macro customUnInstall'), nsh.indexOf('!macroend', nsh.indexOf('!macro customUnInstall')));
  assert.ok(uninstall.indexOf("'\\P9\\bin'") > uninstall.indexOf('${ifNot} ${isUpdated}'), 'only a real uninstall, not an update');
  assert.match(uninstall, /TrimEnd\('\\'\) -ne \$\$b/); assert.match(uninstall, /RMDir \/r "\$LOCALAPPDATA\\P9\\bin"/);
});

// `p9 doctor --state` with no folder once printed a Node stack trace.
test('p9 with a typing slip prints what is wrong and the usage line, never a stack trace', async () => {
  for (const [args, first] of [[['doctor', '--state'], 'p9: --state needs a value'], [['doctor', '--bogus'], 'p9: unknown option --bogus'], [['frob'], 'p9: usage: ']]) {
    const error = await run(process.execPath, [path.join(root, 'scripts/p9.mjs'), ...args]).then(() => null, e => e);
    assert.equal(error?.code, 2, args.join(' '));
    assert.ok(error.stderr.startsWith(first), error.stderr);
    assert.match(error.stderr, /usage: p9 \| p9 doctor \[--yes\] \[--state <folder>\]/);
    assert.doesNotMatch(error.stderr, /\n\s+at |ERR_PARSE_ARGS|Node\.js v/);
  }
});

test('memory: a cap nearly full, pressure, swap, programs outside the chats\' capped space, /tmp in RAM, each with its fix and a Confirm line', async () => {
  const G = 2 ** 30, well = { current: 2 * G, high: 8 * G, max: null, some: 1.5, full: 0.2, swap: { total: 8 * G, used: 1 * G }, tmp: null, chatTmp: 0, chatTmpDir: '/s/tmp', outside: [], idle: 61 };
  assert.equal(format(memoryLines(well, false)), '✓ Memory is fine (pressure 2%, P9 uses 2.0 GB of 8.0 GB).\n');
  assert.deepEqual(memoryLines(null, true), [], 'Windows and macOS: no memory lines');
  // Which limit applies, in the fine line and in the evidence under a ✗.
  for (const [limit, words] of [[{ kind: 'automatic', max: '50%' }, 'automatic (50% of RAM)'], [{ kind: 'automatic', past: true, max: '33%' }, 'automatic, from an older P9 (33%; this P9 brings it up to date when it starts)'],
    [{ kind: 'percent', percent: 60, max: '60%' }, '60% of RAM, picked in Settings'], [{ kind: 'env', max: '8G' }, '8G, from P9_MEMORY_MAX at the install'],
    [{ kind: 'other', max: '6G' }, '6G, set by hand: P9 leaves it alone'], [{ kind: 'other', max: '6G', dropIn: '/h/x.conf' }, '6G, set by hand or in /h/x.conf: P9 leaves it alone']]) {
    assert.equal(memoryLines({ ...well, limit }, false)[0].text, `Memory is fine (pressure 2%, P9 uses 2.0 GB of 8.0 GB, limit ${words}).`);
    assert.ok(memoryLines({ ...well, current: 7.8 * G, limit }, false)[0].evidence[0].endsWith(` The limit is ${words}.`), words);
  }
  assert.equal(memoryLines({ ...well, limit: { kind: 'none' } }, false)[0].text, 'Memory is fine (pressure 2%, P9 uses 2.0 GB of 8.0 GB).');
  // #653: an agent's Bash grew inside the service's own group to its cap; the daemon stopped answering.
  const bad = memoryLines({ ...well, current: 7.8 * G, some: 23.4, full: 3, swap: { total: 8 * G, used: 7.5 * G }, outside: [{ name: 'bash', bytes: 3.7 * G }, { name: 'sleep', bytes: 1e6 }],
    tmp: { used: 4.2 * G, size: 8 * G }, idle: 0 }, false);
  assert.deepEqual(bad.map((l) => l.text.split(':')[0]), ["P9 (its service and chats) uses 7.8 GB of its 8.0 GB cap", 'This computer is short of memory', 'Swap is 94% full (7.5 GB of 8.0 GB)',
    'Programs P9 started are using 3.7 GB outside the capped space each chat gets (bash 3.7 GB).', '/tmp is in RAM and holds 4.2 GB of 8.0 GB', '"Stop idle chats after" is Never']);
  assert.ok(bad.every((l) => !l.ok && /Confirm: p9 doctor/.test(l.fix)), 'every ✗ says how to confirm the fix');
  assert.deepEqual(bad.filter((l) => l.act).map((l) => l.act), ['restart', 'restart']);
  // Never on a desktop with memory to spare is the user's choice; on a headless server it is flagged.
  assert.equal(memoryLines({ ...well, idle: 0 }, false).length, 1);
  assert.match(memoryLines({ ...well, idle: 0 }, true)[0].text, /is Never: chats nobody uses keep their memory on this server/);
  // An agent outside its space with memory to spare, and chat temp folders on disk: notes, not ✗.
  const notes = memoryLines({ ...well, outside: [{ name: 'claude', bytes: 0.2 * G }], chatTmp: 6 * G }, false);
  assert.deepEqual(notes.map((l) => l.mark ?? '✓'), ['✓', '!', '!']);
  assert.match(notes[1].text, /^1 chat agent runs outside the capped space each chat gets \(claude 0\.2 GB\)/);
  // A daemon starved of memory answers late: the line says so, and the restart is still offered.
  const { c } = await fake({ health: new Error('timeout'), memory: { ...well, some: 41 } });
  const slow = (await diagnose(c)).find((l) => /server on this computer/.test(l.text));
  assert.equal(slow.text, 'The server on this computer is answering slowly: memory pressure 41%.'); assert.equal(slow.act, 'restart');
});

test('the service and its files: crash loop with its last lines, linger on a server, a lock held by another process, folder owner, free disk, the version kept to go back to', async () => {
  const well = { restarts: 0, mainPid: 10, uid: 1000, linger: true, lock: null, owners: [{ dir: '/s', uid: 1000 }], disk: [{ dir: '/s', free: 50 * 2 ** 30, size: 2 ** 40 }], previous: null };
  assert.deepEqual(systemLines(well, { unit: 'p9.service', headless: true, user: 'u' }), []);
  assert.deepEqual(systemLines(null), [], 'Windows: none');
  assert.deepEqual(systemLines({ ...well, linger: false }, { headless: false }), [], 'a desktop: logging out may stop P9');
  assert.equal(format(systemLines({ ...well, previous: '0.1.9-beta.21' }, {})), '✓ P9 0.1.9-beta.21 is kept here to go back to if an update goes wrong.\n');
  const bad = systemLines({ ...well, restarts: 5, linger: false, lock: { pid: 4242, name: 'node' }, owners: [{ dir: '/s', uid: 0 }],
    disk: [{ dir: '/s', free: 2e8, size: 2 ** 40 }, { dir: '/t', free: 2e8, size: 2 ** 40 }] }, { unit: 'p9.service', headless: true, user: 'u' });
  assert.deepEqual(bad.map((l) => l.text.split(':')[0].split(',')[0]), ["P9's service has restarted 5 times on its own", 'P9 stops when you log out of this server',
    'Another process (node', "P9's folder /s belongs to another user", 'The disk holding /s has 191 MB free'], 'one disk line for one disk');
  assert.ok(bad.every((l) => /Confirm: /.test(l.fix)), 'every ✗ says how to confirm');
  assert.match(bad[1].fix, /^Run: sudo loginctl enable-linger u\./);
  // The crash loop shows the journal's last lines; the lock's fix ends that process and restarts the service.
  const f = await fake({ system: { ...well, restarts: 4, lock: { pid: 4242, name: 'node' } }, journal: 'Error: Cannot find module x\nnode exited 1' });
  const lines = await diagnose(f.c);
  assert.match(format(lines), /keeps crashing\.\n.*\n {6}Error: Cannot find module x\n {6}node exited 1/);
  let out = '';
  await runDoctor({ c: f.c, out: (t) => { out += t; }, yes: true });
  assert.deepEqual(f.done, [['end', 4242]]);
  // The issue carries the service's last lines once: under the line that shows them, not again as "Service log".
  const sent = new URL(/https:\S+/.exec(out)[0]).searchParams.get('doctor');
  assert.equal(sent.split('Error: Cannot find module x').length, 2, 'the journal once');
  assert.doesNotMatch(sent, /Service log, last lines/);
});

test('connections and setup: the setup answer, sign-ins with their commands, Server mode tested, the chat database, a release without its update file', async () => {
  const well = { workspace: '/w', settingsFile: '/c/settings.json', writable: true, settingsInvalid: false, agentsFile: true, registryFile: true, proposed: { primary: 'AGENTS.md', registry: 'r.json' },
    claude: true, codex: false, agy: false, dependencies: [{ id: 'claude', ok: true }, { id: 'codex', ok: true }, { id: 'agy', ok: false }, { id: 'tmux', ok: true }] };
  assert.deepEqual(setupLines(null), []);
  assert.equal(format(setupLines(well)), '✓ Signed in: Claude Code. Not signed in: Codex: codex login; Antigravity: agy.\n');
  const bad = setupLines({ ...well, writable: false, settingsInvalid: true, settingsError: 'Unexpected token', registryFile: false, claude: false,
    dependencies: [...well.dependencies.slice(0, 3), { id: 'tmux', ok: false, admin: true, command: 'sudo apt install tmux', why: 'tmux keeps a terminal running.' }] });
  assert.deepEqual(bad.map((l) => l.mark ?? (l.ok ? '✓' : '✗')), ['✗', '✗', '!', '!', '✗']);
  assert.equal(bad[3].text, 'No agent is signed in on this computer: only chats through a provider profile can start.', 'a note: a provider profile needs no sign-in here');
  assert.match(bad[2].text, /registry file at \/w\/r\.json/, '#572: it says where it looked');
  assert.match(bad[3].fix, /Claude Code: claude auth login; Codex: codex login/);
  assert.equal(bad[4].fix, 'Run: sudo apt install tmux. Confirm: p9 doctor no longer shows this line.');
  assert.ok(bad.filter((l) => !l.ok).every((l) => /Confirm: /.test(l.fix)));
  // The agents' programs (GET /setup/programs): missing, too old or behind npm's newest is a note with its official command.
  const P = (id, name, version, latest, error) => ({ id, name, version, latest, error, install: 'install ' + id, update: id + ' update' });
  assert.deepEqual(programLines(null), []);
  assert.equal(format(programLines([P('claude', 'Claude Code', '2.1.400', '2.1.400', null), P('codex', 'Codex', '0.180.0', null, null)])), '✓ Claude Code 2.1.400, the newest.\n✓ Codex 0.180.0.\n');
  const behind = programLines([P('claude', 'Claude Code', null, '2.1.400', 'not-installed'), P('codex', 'Codex', '0.170.0', '0.180.0', 'too-old'), P('codex', 'Codex', '0.178.0', '0.180.0', null)]);
  assert.deepEqual(behind.map((l) => [l.mark, l.text, l.fix]), [
    ['!', 'Claude Code is not installed on this computer (P9 runs your own copy).', 'Install it in a terminal: install claude. Confirm: p9 doctor no longer shows this line.'],
    ['!', 'Codex 0.170.0 is too old for P9.', 'Update it in a terminal: codex update. Confirm: p9 doctor no longer shows this line.'],
    ['!', 'Codex 0.180.0 is out (this computer has 0.178.0).', 'Update it in a terminal: codex update. Confirm: p9 doctor no longer shows this line.']]);
  // The database: schema and the rollback copy; a newer schema, a damaged file, a cut-off update.
  assert.equal(format(databaseLines({ file: '/s/p9.db', version: 4, backups: ['p9.db.v2.bak', 'p9.db.v3.bak'], check: null })), "✓ P9's chat database opens (schema 4). The copy a rollback uses: p9.db.v3.bak.\n");
  assert.match(databaseLines({ file: 'f', version: 99, backups: [] })[0].text, /schema 99; this P9 reads up to \d+/);
  assert.match(databaseLines({ file: 'f', version: 4, backups: ['p9.db.v3.bak'], check: 'row 7 missing from index' })[0].fix, /copy p9\.db somewhere safe.*p9\.db\.v3\.bak/);
  assert.deepEqual(databaseLines({ file: 'f', version: 4, backups: [], migrating: true, check: null }).map((l) => l.mark ?? '✓'), ['!', '✓']);
  assert.match(databaseLines({ file: 'f', backups: [], error: 'file is not a database' })[0].text, /does not open: file is not a database/);
  assert.ok([{ file: 'f', version: 99, backups: [] }, { file: 'f', version: 4, backups: [], check: 'bad' }, { file: 'f', backups: [], error: 'x' }].every((d) => /Confirm: /.test(databaseLines(d)[0].fix)));
  // In diagnose: the setup answer only when the server answers; the full check only when it does not.
  let f = await fake({ setup: well, database: { file: 'f', version: 4, backups: [], check: null } });
  let lines = await diagnose(f.c);
  assert.ok(lines.some((l) => /^Signed in: Claude Code/.test(l.text)));
  f = await fake({ health: new Error('timeout'), setup: well, database: { file: 'f', version: 4, backups: [], check: 'ok' } });
  f.c.database = async (deep) => ({ file: 'f', version: 4, backups: [], check: deep ? 'ok' : null });
  lines = await diagnose(f.c);
  assert.ok(!lines.some((l) => /Signed in/.test(l.text)), 'no setup line without an answer');
  assert.ok(lines.some((l) => /checked in full/.test(l.text)));
  // Server mode: the host is tested.
  const server = (probe) => fake({ probe, state: { healthy: ['0.1.9'], failed: {} }, files: { '$profile/p9-server.json': '{"host":"box"}' } });
  lines = await diagnose((await server('no-p9')).c);
  const off = lines.find((l) => /Server mode/.test(l.text));
  assert.match(off.text, /no P9 is running on box/, 'the probe sees a running P9: installed but stopped is not "no P9"');
  assert.match(off.fix, /^Run p9 doctor on box \(it starts or repairs the service there\), or pick the right computer in Settings > Server\./);
  lines = await diagnose((await server('p9')).c);
  assert.ok(lines.some((l) => l.ok && /Server mode on box, and P9 is there/.test(l.text)));
  lines = await diagnose((await server('unreachable')).c);
  assert.equal(lines.find((l) => /Server mode/.test(l.text)).mark, '!');
  // #807: the updater's last state is an error about a missing update file.
  const log = (tail) => fake({ state: { healthy: ['0.1.9'], failed: {} }, files: { '$profile/p9-update.log': ['t state checking', 't Error: Cannot find latest-linux.yml in the latest release artifacts: HttpError: 404', ...tail].join('\n') } });
  assert.ok((await diagnose((await log(['t state error'])).c)).some((l) => /broken on GitHub's side/.test(l.text)));
  assert.ok(!(await diagnose((await log(['t state error', 't state idle'])).c)).some((l) => /GitHub's side/.test(l.text)), 'a later check that worked clears it');
});

const G = 2 ** 30;
const atCap = { current: 7.5 * G, high: 7.5 * G, max: null, some: 2, full: 1, swap: { total: 2 * G, used: 0.5 * G }, ram: 12 * G, tmp: null, chatTmp: 0, chatTmpDir: '/s/tmp', outside: [], idle: 61,
  slice: { stat: { anon: 6.9 * G, file: 0.6 * G, inactive_file: 0, shmem: 0 }, events: { high: 5120, max: 0, oom_kill: 0 }, swap: 0.4 * G,
    pressure: 'some avg10=31.00 avg60=20.00 | full avg10=12.00 avg60=8.00', groups: [{ name: 'p9-foundation.service', bytes: 2.6 * G }], procs: [{ name: 'node', group: 'p9-foundation.service', bytes: 2.4 * G }] } };
const filed = (out) => new URL(/https:\S+/.exec(out)[0]).searchParams.get('doctor');

// A reported case, three runs: a second copy (~/p9, beta.32) runs the doctor while the service runs the installed copy
// (beta.34), and P9 sits at its 7.5 GB cap. Then three restarts in 38 s each said "Done." and the issue showed neither path.
test('#1068 replayed: both copies named, no restart for a copy mismatch, the restart checked again, the memory from before it kept in the issue', async () => {
  const home = os.homedir(), stale = path.join(home, 'p9'), installed = path.join(home, '.local', 'share', 'p9', 'source');
  const f = await fake({ root: stale, health: { version: '0.1.9-beta.34', from: installed }, memory: atCap,
    after: { restart: (now) => { now.memory = { ...atCap, current: 5.9 * G, slice: null }; } } });
  f.c.version = '0.1.9-beta.32';
  const runs = [];
  for (const answer of ['y', 'y', 'n']) {
    const run = { out: '', asked: [] };
    await runDoctor({ c: f.c, out: (t) => { run.out += t; }, ask: async (q) => { run.asked.push(q); return answer; } });
    runs.push(run);
  }
  assert.deepEqual(f.done, ['restart'], 'one restart in three runs, for the memory; the copy mismatch is never "fixed" with one');
  assert.deepEqual(runs.map((r) => r.asked.length), [1, 0, 0]); assert.match(runs[0].asked[0], /uses 7\.5 GB of its 7\.5 GB cap/);
  assert.equal(runs[0].out.match(/Done\./g)?.length, 1, 'the restart cleared the memory line when checked again');
  for (const run of runs) {
    assert.ok(run.out.includes(`Two copies of P9 here: this doctor runs P9 0.1.9-beta.32 from ${stale}, the server runs P9 0.1.9-beta.34 from ${installed}.`), run.out);
    assert.doesNotMatch(run.out, /Restart it, so it runs the installed version/);
    const body = filed(run.out);
    assert.ok(body.includes('from ~/p9, the server runs P9 0.1.9-beta.34 from ~/.local/share/p9/source'), body);
    assert.ok(!body.includes(home), 'paths scrubbed to ~');
    assert.match(body, /uses 7\.5 GB of its 7\.5 GB cap/, 'the cap reading from before the restart survives');
    assert.match(body, /anon 6\.9 GB/);
  }
  assert.match(filed(runs[0].out), /restart for "P9 \(its service and chats\) uses 7\.5 GB[^\n]*": done, checked again/);
  assert.match(filed(runs[2].out), /Earlier run \d{4}-\d\d-\d\dT[\d:.]+Z/, 'run 3 carries run 1\'s evidence');
});

test('a repair is checked again: no "Done." while its check still fails, and the same repair is not offered again that run or within the hour', async () => {
  const f = await fake({ root: '/opt/p9', health: { version: '0.0.1', from: '/opt/p9' }, memory: atCap });
  let out = '';
  const asked = [];
  await runDoctor({ c: f.c, out: (t) => { out += t; }, ask: async (q) => { asked.push(q); return 'y'; } });
  assert.deepEqual(f.done, ['restart']); assert.equal(asked.length, 1, out);
  assert.doesNotMatch(out, /Done\./);
  assert.match(out, /Not fixed: after the restart the check still shows "The server runs P9 0\.0\.1/);
  assert.match(out, /Not offered again: the restart already ran in this run/);
  assert.match(out, /This doctor and the server run the same copy of P9: \/opt\/p9/);
  out = '';
  await runDoctor({ c: f.c, out: (t) => { out += t; }, yes: true });
  assert.deepEqual(f.done, ['restart'], 'the next run does not restart again');
  assert.match(out, /Not offered: the restart at \S+ did not clear this/);
  assert.match(filed(out), /restart for "The server runs P9 0\.0\.1[^\n]*": not fixed/);
});

test('memory evidence: the slice\'s own figures, its largest groups and processes (bounded), unreadable figures and a check that throws both said', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-slice-')), proc = await mkdtemp(path.join(os.tmpdir(), 'p9-proc-'));
  await writeFile(path.join(dir, 'memory.stat'), `anon ${3 * G}\nfile ${2 * G}\ninactive_file 104857600\nshmem 1048576\n`);
  await writeFile(path.join(dir, 'memory.events'), 'low 0\nhigh 281145\nmax 3\noom 1\noom_kill 2\n');
  await writeFile(path.join(dir, 'memory.swap.current'), String(G));
  await writeFile(path.join(dir, 'memory.pressure'), 'some avg10=31.00 avg60=20.00 avg300=1.00 total=9\nfull avg10=12.00 avg60=8.00 avg300=0.00 total=9\n');
  await writeFile(path.join(dir, 'cgroup.procs'), '');
  for (let i = 0; i < 7; i++) {
    await mkdir(path.join(dir, `g${i}.scope`));
    await writeFile(path.join(dir, `g${i}.scope`, 'memory.current'), String((i + 1) * G));
    await writeFile(path.join(dir, `g${i}.scope`, 'cgroup.procs'), `${100 + i}\n`);
    await mkdir(path.join(proc, String(100 + i)));
    await writeFile(path.join(proc, String(100 + i), 'status'), `Name:\t${i === 6 ? 'claude' : 'bash'}\nVmRSS:\t ${(i + 1) * 100000} kB\n`);
  }
  const chat = path.join(dir, 'p9-chat-cd3b823e-a864e114-f5b3-4891-ad09-9c3e72b90ed3.scope');
  await mkdir(chat); await writeFile(path.join(chat, 'memory.current'), String(10 * G)); await writeFile(path.join(chat, 'cgroup.procs'), '');
  const s = await sliceEvidence(dir, { proc });
  assert.deepEqual(s.groups.map((g) => g.name), ['chat a864e114', 'g6.scope', 'g5.scope', 'g4.scope', 'g3.scope'], 'the 5 largest; a chat by its id, short enough that sanitize() keeps it');
  assert.deepEqual(s.procs.map((p) => [p.name, p.group]).slice(0, 2), [['claude', 'g6.scope'], ['bash', 'g5.scope']]); assert.equal(s.procs.length, 5);
  assert.deepEqual([s.stat.anon, s.events.oom_kill, s.swap], [3 * G, 2, G]);
  const text = format(memoryLines({ ...atCap, slice: s }, false));
  for (const want of [/anon 3\.0 GB \(real use\), file 2\.0 GB/, /MemoryHigh/, /throttled at the cap 281145 times, at the hard limit 3, killed 2/, /some avg10=31\.00 avg60=20\.00 \| full avg10=12\.00/,
    /Largest groups: chat a864e114 10\.0 GB, g6\.scope 7\.0 GB/, /Largest processes: claude \(g6\.scope\) 0\.7 GB/, /\/tmp is on disk/, /Swap: 0\.5 GB of 2\.0 GB/]) assert.match(text, want);
  assert.equal(format(memoryLines({ ...atCap, current: null, some: NaN }, false)), "– Memory could not be read: neither the pressure nor P9's use was readable.\n");
  assert.equal(format(memoryLines({ ...atCap, current: 2 * G }, false)), '✓ Memory is fine (pressure 2%, P9 uses 2.0 GB of 7.5 GB).\n');
  assert.match(format(memoryLines({ ...atCap, current: 2 * G, chatTmp: null }, false)), /^✓ Memory is fine/, 'an unmeasured chat temp is no ✗');
  const lines = await diagnose((await fake({ memory: new Error('boom') })).c);
  assert.ok(lines.some((l) => l.mark === '–' && l.text === 'Could not check memory: boom.'), format(lines));
});

test('one install: two versions side by side in its daemon folder get the version line and its restart, not "Two copies"; the app\'s bug note compares no copies', async () => {
  const daemon = '/u/.local/share/p9/daemon';
  const f = await fake({ root: `${daemon}/0.2.0`, health: { version: '0.1.9', from: `${daemon}/0.1.9` } });
  f.c.version = '0.2.0';
  const lines = await diagnose(f.c);
  const version = lines.find((l) => l.key === 'version');
  assert.equal(version?.act, 'restart', format(lines)); assert.match(version.text, /The server runs P9 0\.1\.9, but P9 0\.2\.0 is installed here/);
  assert.ok(!lines.some((l) => l.key === 'copies'), format(lines));
  assert.match(format(lines), /same install of P9: the doctor from \/u\/\.local\/share\/p9\/daemon\/0\.2\.0, the server from \S+daemon\/0\.1\.9/);
  assert.equal(sameInstall('C:\\Users\\u\\AppData\\Local\\P9\\daemon\\0.2.0', 'c:\\users\\u\\appdata\\local\\p9\\daemon\\0.1.9', 'win32'), true);
  assert.equal(sameInstall('/u/p9', '/u/.local/share/p9/source', 'linux'), false);
  assert.equal(sameInstall('/u/a/0.2.0', '/u/a/0.1.9', 'linux'), false, 'side by side counts only in a daemon folder');
  // The app's bug note runs this file from the app's own resources: it passes no root, so no copies line and no identity line.
  const main = await readFile(path.join(root, 'apps', 'desktop', 'main.mjs'), 'utf8');
  assert.match(main, /diagnose\(\{ \.\.\.doctorComputer\([^)]*\), root: null \}\)/);
  const note = await diagnose((await fake({ root: null, health: { version: VERSION, from: '/elsewhere' } })).c);
  assert.ok(!note.some((l) => l.key === 'copies' || /copy of P9|install of P9/.test(l.text)), format(note));
});

test('the cap line judges the working set: cache the kernel can drop does not count once the slice was read', () => {
  const m = { current: 7 * G, high: 7.5 * G, max: null, some: 1, full: 0, swap: { total: 2 * G, used: 0 }, ram: 12 * G, tmp: null, chatTmp: 0, chatTmpDir: '/s/tmp', outside: [], idle: 61 };
  const cached = memoryLines({ ...m, slice: { stat: { anon: 2 * G, file: 5 * G, inactive_file: 4.5 * G, shmem: 0 } } }, false);
  assert.ok(!cached.some((l) => l.key === 'memory-cap'), format(cached));
  assert.match(format(cached), /^✓ Memory is fine/);
  const busy = memoryLines({ ...m, slice: { stat: { anon: 6.5 * G, file: 0.5 * G, inactive_file: 0.2 * G, shmem: 0 } } }, false);
  assert.match(busy.find((l) => l.key === 'memory-cap')?.text ?? '', /uses 6\.8 GB \(cache it can drop left out\) of its 7\.5 GB cap/, format(busy));
  assert.equal(memoryLines({ ...m, slice: null }, false).find((l) => l.key === 'memory-cap')?.act, 'restart', 'unread slice: the whole current counts');
});

test('bounded and private: every group sized before the top is taken, a failed du said as failed, the repairs record written whole and owner-only', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-slice-'));
  for (let i = 0; i < 60; i++) {
    await mkdir(path.join(dir, `g${i}.scope`));
    await writeFile(path.join(dir, `g${i}.scope`, 'memory.current'), String((i + 1) * 2 ** 20));
  }
  const s = await sliceEvidence(dir, { proc: dir });
  assert.deepEqual(s.groups.map((g) => g.name), ['g59.scope', 'g58.scope', 'g57.scope', 'g56.scope', 'g55.scope']);
  assert.deepEqual(await folderSize(path.join(dir, 'none')), { bytes: 0 }, 'a folder that is not there holds 0');
  assert.ok((await folderSize(path.join(dir, 'g0.scope'))).bytes > 0);
  assert.deepEqual(await folderSize(dir, { du: path.join(dir, 'no-du') }), { bytes: null, why: 'not measured (du failed)' });
  assert.match(memoryEvidence({ current: G, high: 2 * G, swap: { total: 0, used: 0 }, chatTmp: null, chatTmpWhy: 'not measured (du failed)' }).join('\n'), /Chats' temp folders: not measured \(du failed\)\./);
  const file = path.join(dir, 'share', 'doctor-repairs.json');
  await writeWhole(file, 'old'); await writeWhole(file, '[1]');
  assert.equal(await readFile(file, 'utf8'), '[1]');
  assert.equal((await stat(file)).mode & 0o777, 0o600);
  assert.ok(!(await readdir(path.dirname(file))).includes('doctor-repairs.json.tmp'));
});

test('the issue fits a link: ✓ lines go first, the ✗ line and its evidence stay whole, the title and body are scrubbed', () => {
  const home = os.homedir();
  const text = Array.from({ length: 300 }, (_, i) => `✓ Check ${i} is fine at ${home}/x.`).join('\n') + `\n✗ P9 uses 7.5 GB of its 7.5 GB cap at ${home}/p9.\n      anon 6.9 GB (real use)\n`;
  const link = issue([{ ok: false, text: `P9 at ${home}/p9 is stuck` }], text, 'linux');
  assert.ok(link.length <= 7000, String(link.length));
  const q = new URL(link).searchParams;
  assert.match(q.get('doctor'), /✗ P9 uses 7\.5 GB of its 7\.5 GB cap at ~\/p9\.\n {6}anon 6\.9 GB \(real use\)/);
  assert.match(q.get('doctor'), /\[300 ✓ lines left out to fit a link\]/);
  assert.equal(q.get('title'), 'p9 doctor: P9 at ~/p9 is stuck');
  assert.ok(![...q.values()].some((v) => v.includes(home)));
});
