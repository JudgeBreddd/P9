// Remove P9's per-user daemon unit (Linux), or its LaunchAgent (a Mac, launchd.mjs). Only the named p9-* unit and its drop-ins are touched: other apps
// (agent-first-workspace, workspace-hub) and P9's state folder stay. The state holds chat history; delete it by hand.
// Usage: node scripts/uninstall-service.mjs [--unit p9-foundation.service] [--force] [--keep-menu]
// The source install's menu entry goes too, unless --keep-menu (Setup's Change the folder installs the unit again).
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { parseArgs } from 'node:util';
import os from 'node:os';
import path from 'node:path';
import { daemonRequest, COMMAND_MARK } from './teh.mjs';
import { LABEL, macPlaces, unload } from '../apps/server/launchd.mjs';

const { values } = parseArgs({ options: { unit: { type: 'string', default: 'p9-foundation.service' }, force: { type: 'boolean', default: false }, 'keep-menu': { type: 'boolean', default: false } } });
if (!/^p9-[a-z0-9-]+\.service$/.test(values.unit)) throw new Error('p9-unit-required');
const mac = process.platform === 'darwin', named = mac ? LABEL : values.unit, check = mac ? 'launchctl list' : "systemctl --user list-units 'p9-*'";
const directory = path.join(os.homedir(), '.config', 'systemd', 'user');
// Removing an installed daemon: Stop All first, so its chats, scripts and tmux terminals (their own units) do not
// outlive it. O6: a unit's state folder is named after it (install-service.mjs), so Stop All goes to that unit's own
// daemon: p9-foundation always, another p9-* unit (a dev P9) when its state folder holds a daemon's credentials.
const own = mac ? macPlaces().state : process.env.XDG_RUNTIME_DIR && path.join(process.env.XDG_RUNTIME_DIR, values.unit.replace(/\.service$/, ''));
if (own && (values.unit === 'p9-foundation.service' || existsSync(path.join(own, 'desktop.json')))) {
  // Its private https address first: only the daemon knows which Tailscale entry is its own. Kept when the unit comes back.
  if (!values['keep-menu']) {
    const address = await daemonRequest(own, 'POST', '/machines/address', { on: false }, undefined, 45000).catch(() => null);
    if (address?.body?.left) console.log('P9_ADDRESS_LEFT: Tailscale still lists the private https address; take it out with: ' + address.body.left);
  }
  const stopped = await daemonRequest(own, 'POST', '/stop-all', {}).catch(() => null);
  console.log(stopped?.status === 200 ? 'P9_STOP_ALL_DONE'
    : 'P9_STOP_ALL_SKIPPED: daemon not answering; check with ' + check);
  if (stopped?.status !== 200) process.exitCode = 1;
} else if (values.unit === 'p9-foundation.service') {
  console.log("P9_STOP_ALL_SKIPPED: XDG_RUNTIME_DIR unset; check with systemctl --user list-units 'p9-*'");
  process.exitCode = 1;
}
let stopped = process.exitCode !== 1;
if (mac) { if (stopped || values.force) stopped = await unload({ force: values.force }); }
else try { execFileSync('systemctl', ['--user', 'disable', '--now', values.unit], { stdio: 'ignore' }); } catch { stopped = false; }
// Without the unit file (a Mac: the plist) nothing can stop what is still running, so a failed stop keeps it.
if (!stopped && !values.force) {
  console.log('P9_SERVICE_KEPT ' + named + ': stop failed; check ' + check + ', then run again with --force to remove it anyway');
  process.exit(1);
}
if (!stopped) console.log('P9_SERVICE_STOP_FAILED ' + named + ': it may still be running; check ' + check);
if (!mac) {
  rmSync(path.join(directory, values.unit), { force: true });
  rmSync(path.join(directory, values.unit + '.d'), { recursive: true, force: true });
  execFileSync('systemctl', ['--user', 'daemon-reload']);
}
// Only an entry install.sh wrote (its open script is there): a p9-event-horizon.desktop P9 did not write stays.
const data = process.env.XDG_DATA_HOME || path.join(os.homedir(), '.local', 'share'), open = path.join(data, 'p9-event-horizon', 'open');
if (values.unit === 'p9-foundation.service' && !values['keep-menu'] && existsSync(open)) {
  rmSync(path.join(data, 'applications', 'p9-event-horizon.desktop'), { force: true });
  rmSync(path.dirname(open), { recursive: true, force: true });
}
// The p9 command (install.sh or the AppImage wrote it, its second line says so): another program's p9 stays.
const command = path.join(os.homedir(), '.local', 'bin', 'p9');
if (values.unit === 'p9-foundation.service' && !values['keep-menu'] && existsSync(command)
  && readFileSync(command, 'utf8').split('\n')[1]?.startsWith(COMMAND_MARK)) rmSync(command, { force: true });
const state = path.join(os.homedir(), '.local', 'state', values.unit.slice(0, -'.service'.length));
console.log('P9_SERVICE_REMOVED ' + named + (existsSync(state) ? '; state kept at ' + state : ''));
