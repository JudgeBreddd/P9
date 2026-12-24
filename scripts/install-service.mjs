import { mkdir, readFile, writeFile, stat } from 'node:fs/promises';
import { rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import { daemonRequest, followDropins, unitMain } from './teh.mjs';
import { AUTOMATIC, ENV_MARK, limitText, readLimit, writeLimit } from '../apps/server/memory-limit.mjs';
import { childEnv } from '../apps/server/child-env.mjs';

// O6: --unit p9-dev installs a dev daemon beside the daily p9-foundation, with its own state, ledger and tmux socket
// (main.mjs --ownership); --remote-port and --remote-origin give it its own phone port. The name must be one teh.mjs's
// unitFor and windows.mjs's unitOf read back from the state folder.
const { values: options, positionals } = parseArgs({ allowPositionals: true, options: {
  unit: { type: 'string', default: 'p9-foundation' }, 'remote-port': { type: 'string' }, 'remote-origin': { type: 'string' } } });
const unit = options.unit, workspace = positionals[0];
if (!/^p9-[a-z-]+$/.test(unit)) throw new Error('p9-unit-required');
if ((options['remote-port'] === undefined) !== (options['remote-origin'] === undefined)) throw new Error('remote-port-and-origin-together');
if (!workspace || !path.isAbsolute(workspace)) throw new Error('absolute-workspace-required');
if (!(await stat(workspace)).isDirectory()) throw new Error('workspace-must-be-a-directory');
if (!process.env.XDG_RUNTIME_DIR) throw new Error('XDG_RUNTIME_DIR-unset: run this from your own login session');
// The PATH P9's own children get, so a tmux in P9's bin folder (deps.mjs placeTmux) counts.
try { execFileSync('tmux', ['-V'], { stdio: 'ignore', env: childEnv() }); }
catch { throw new Error('tmux-required'); }
const main = fileURLToPath(new URL('../apps/server/main.mjs', import.meta.url));
function quote(value) {
  if (/[\r\n\x00]/.test(value)) throw new Error('invalid-unit-argument');
  return '"' + value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', '$$') + '"';
}
// AU4: a daemon the AppImage copied to ~/.local/share/p9/daemon/<version> (teh.mjs stageDaemon) runs through the fixed
// launcher, which starts the version daemon/current names; a source checkout's runs as before.
const share = path.join(os.homedir(), '.local', 'share', 'p9');
const launcher = main.startsWith(path.join(share, 'daemon') + path.sep) ? quote(path.join(share, 'launcher', 'p9-launch.sh')) + ' ' : '';
const directory = path.join(os.homedir(), '.config', 'systemd', 'user');
const owned = path.join(os.homedir(), '.local', 'state', unit), recovery = path.join(owned, 'conflicts');
// The daily unit keeps main.mjs's default folder (the same one); main.mjs checks the phone flags' values.
const extra = (unit === 'p9-foundation' ? '' : ' --ownership ' + quote(owned))
  + (options['remote-port'] === undefined ? '' : ' --remote-port ' + quote(options['remote-port']) + ' --remote-origin ' + quote(options['remote-origin']));
await mkdir(directory, { recursive: true });
// p9.slice holds the daemon, its tmux server, every chat and the editor host, so P9 running out of memory kills only
// P9, never the rest of the machine. P9_MEMORY_MAX sets it (systemd sizes: 8G, 33%), else P9's automatic share of RAM;
// P9_MEMORY_HIGH adds a slice-wide throttle, none by default: it slows the daemon whenever any chat fills the slice. With
// neither, a percentage picked in Settings and a value a person wrote themselves both stay.
const given = (name, fallback) => {
  const value = process.env[name] || fallback;
  if (!/^(\d+(\.\d+)?[KMGT%]?|infinity)$/.test(value)) throw new Error('invalid-' + name);
  return value;
};
const slice = path.join(directory, 'p9.slice'), limit = await readLimit({ file: slice });
if (process.env.P9_MEMORY_MAX || process.env.P9_MEMORY_HIGH)
  await writeLimit(slice, limitText(limit.text, { high: given('P9_MEMORY_HIGH', 'infinity'), max: given('P9_MEMORY_MAX', AUTOMATIC + '%'), mark: ENV_MARK }));
else if (limit.kind !== 'other') await writeLimit(slice, limitText(limit.text, { percent: limit.percent }));
// The main.mjs the old unit ran: a drop-in naming it follows this install (followDropins below).
const before = unitMain(await readFile(path.join(directory, unit + '.service'), 'utf8').catch(() => ''));
// Rewritten each install too: a reinstall over a machine whose old unit is still there (a moved-aside ~/p9) used to stop on
// EEXIST before the editor step and kept the old unit's paths (fixed in 0.1.7).
await writeFile(path.join(directory, unit + '.service'), `[Unit]
Description=P9 ${unit === 'p9-foundation' ? 'foundation' : unit} daemon
[Service]
Type=simple
Slice=p9.slice
RuntimeDirectory=${unit}
RuntimeDirectoryMode=0700
UMask=0077
# The installer's PATH, so the service finds the same tmux and agent CLIs it did (release r1 R1-10).
Environment=${quote('PATH=' + process.env.PATH)}
ExecStart=${launcher}${quote(process.execPath)} ${quote(main)} --workspace ${quote(workspace)} --state %t/${unit} --recovery ${quote(recovery)}${extra}
# A killed daemon cannot write its black box: this writes gone with systemd's result (none for a clean stop). - : its failure is ignored.
ExecStopPost=-${quote(process.execPath)} ${quote(path.join(path.dirname(main), 'events.cjs'))} gone ${quote(path.join(owned, 'p9-events.jsonl'))}
Restart=on-failure
RestartSec=2
NoNewPrivileges=yes
KillMode=process
[Install]
WantedBy=default.target
`, { mode: 0o600 });
// A drop-in that runs this P9, the one the old unit ran, or one that is gone (one that resets ExecStart) follows this
// install's node and source, its own flags kept. A failed install puts the old text back.
const moved = await followDropins(directory, unit, `${launcher}${quote(process.execPath)} ${quote(main)}`, [main, before]);
for (const { name } of moved) console.log(`P9: the drop-in ${unit}.service.d/${name} now runs ${main} with ${process.execPath}.`);
async function answers() {
  // Up to 15 s for the first start (sqlite, tmux); a daemon that crashes keeps restarting and never answers.
  for (let tries = 0; tries < 30; tries += 1) {
    const health = await daemonRequest(path.join(process.env.XDG_RUNTIME_DIR, unit), 'GET', '/health').catch(() => null);
    if (health?.status === 200) return;
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
  throw new Error(`daemon-not-answering: see journalctl --user -u ${unit} (where the journal is kept in memory: journalctl _SYSTEMD_USER_UNIT=${unit}.service)`);
}
// daemon-reload is inside the cleanup too: a failed one must not leave the unit behind (release r2 R2-10).
try { execFileSync('systemctl', ['--user', 'daemon-reload']); execFileSync('systemctl', ['--user', 'enable', unit + '.service']);
  // restart, not enable --now: a daemon already running from the old unit would otherwise keep running the old code.
  execFileSync('systemctl', ['--user', 'restart', unit + '.service']); await answers(); }
catch (error) {
  // Leave nothing behind, so fixing the cause and running this again works.
  try { execFileSync('systemctl', ['--user', 'disable', '--now', unit + '.service'], { stdio: 'ignore' }); } catch {}
  rmSync(path.join(directory, unit + '.service'), { force: true });
  for (const { name, text } of moved) writeFileSync(path.join(directory, unit + '.service.d', name), text, { mode: 0o600 });
  try { execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: 'ignore' }); } catch {}
  throw error;
}
console.log('P9_SERVICE_INSTALLED');
