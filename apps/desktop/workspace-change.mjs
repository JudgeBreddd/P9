// Setup's Change the folder (threat model row 32): no argument; the native picker, then a native confirm naming the folder. Main writes
// no unit: it re-runs the installed copy's own uninstall-service.mjs and install-service.mjs with only the folder, with the unit's own
// node and PATH so the new unit differs only in --workspace, and installs the old folder again when the new one does not come up.
// Windows: the installed copy's own install-windows.ps1 -Workspace through repairWindowsTask, as the launch repair runs it; the
// script stops the old daemon itself. P9's private folder there is %LOCALAPPDATA%\P9, the state folder's parent.
// Split out of main.mjs (Before F10 and O12, PR 2) with no change in behaviour, so its tests run it instead of reading main.mjs
// as text. io carries what main owns: the platform, the daemon's state folder, serverHost, the two dialogs (pick, confirm),
// the daemon calls (health, daemonRequest), the service helpers, execFile, devToWorkspace and hold (wake() waits while it is on).
import { readFile, realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export async function changeWorkspace(io, { waitMs = 60_000, stepMs = 1000 } = {}) {
  const { state, health } = io;
  if (io.serverHost) return { error: 'server-mode-local-only' }; // this machine's service; the remote's folder is set where it is installed
  const old = state && (await health(state).catch(() => null))?.workspace;
  if (!old) return { error: 'daemon-unavailable' };
  const win = io.platform === 'win32';
  const mac = io.platform === 'darwin';
  if (!win && !mac && io.platform !== 'linux') return { error: 'workspace-change-unsupported', workspace: old };
  // The steps below rewrite the p9-foundation unit; a window on the dev daemon (p9-dev) must not touch the daily one.
  if (!win && io.unitFor(state) !== 'p9-foundation.service') return { error: 'workspace-change-unsupported', workspace: old };
  // O6b: on Windows a dev window changes its own task's folder ('P9 p9-dev'), and only once that task exists.
  const task = win ? io.unitOf(state) : 'p9-foundation';
  if (task !== 'p9-foundation' && !await io.windowsTask(task)) return { error: 'dev-task-missing', workspace: old };
  const picked = await io.pick(old);
  if (!picked) return { workspace: old };
  // Never the home folder, a root, or a folder that holds or is inside P9's private state (the daemon refuses those at start too).
  const folder = await realpath(picked).catch(() => null), home = await realpath(io.home);
  const key = p => win ? p.toLowerCase() : p; // Windows paths compare without case.
  const near = (a, b) => ([a, b] = [key(a), key(b)], a === b || a.startsWith(b + path.sep) || b.startsWith(a + path.sep));
  const stateReal = await realpath(state).catch(() => path.resolve(state));
  const kept = [stateReal, win ? path.dirname(stateReal) : path.join(home, '.local', 'state', 'p9-foundation')];
  if (!folder || !(await stat(folder)).isDirectory() || folder === home || path.dirname(folder) === folder || kept.some(p => near(folder, p))) {
    return { error: 'workspace-refused', workspace: old };
  }
  if (folder === old) return { workspace: old };
  if (!await io.confirm(folder)) return { workspace: old };
  if (win) {
    if (!await stat(path.join(io.resources, 'daemon', 'scripts', 'install-windows.ps1')).catch(() => null)) return { error: 'service-missing', workspace: old };
    if ((await io.daemonRequest(state, 'POST', '/stop-all', {}).catch(() => null))?.status !== 200) return { error: 'stop-all-failed', workspace: old };
    // The script returns once the task is started; the new daemon is up when /health names the folder.
    const on = async (want) => { for (const end = Date.now() + waitMs; Date.now() < end; await new Promise(r => setTimeout(r, stepMs))) {
      if ((await health(state).catch(() => null))?.workspace?.toLowerCase() === want.toLowerCase()) return true; } return false; };
    io.hold(true);
    try {
      const ran = await io.repairWindowsTask(io.resources, folder, task);
      if (ran && await on(folder)) { io.devToWorkspace(); return { workspace: folder, changed: true }; }
      await io.repairWindowsTask(io.resources, old, task);
      await on(old);
      return { error: 'workspace-not-started', detail: ran ? 'daemon-not-answering' : 'install-windows.ps1 failed (service-install.log)',
        workspace: (await health(state).catch(() => null))?.workspace ?? null };
    } finally { io.hold(false); }
  }
  // A Mac: its LaunchAgent written again with the other folder (launchd.mjs), the old one's again when the new one does not come up.
  if (mac) {
    if ((await io.daemonRequest(state, 'POST', '/stop-all', {}).catch(() => null))?.status !== 200) return { error: 'stop-all-failed', workspace: old };
    const on = async (want) => {
      const done = await io.setUpMac({ workspace: want, force: true });
      if (done.error) return done.detail ?? done.error;
      for (const end = Date.now() + waitMs; Date.now() < end; await new Promise(r => setTimeout(r, stepMs))) if ((await health(state).catch(() => null))?.workspace === want) return null;
      return 'daemon-not-answering';
    };
    const why = await on(folder);
    if (!why) { io.devToWorkspace(); return { workspace: folder, changed: true }; }
    await on(old);
    return { error: 'workspace-not-started', detail: why, workspace: (await health(state).catch(() => null))?.workspace ?? null };
  }
  // The unit as install-service.mjs quoted it: ExecStart's node and server, and Environment's PATH.
  const unit = await readFile(path.join(io.home, '.config', 'systemd', 'user', 'p9-foundation.service'), 'utf8').catch(() => '');
  const unquote = s => s.replace(/\\(.)/g, '$1').replaceAll('%%', '%').replaceAll('$$', '$');
  let [node, server] = [...(unit.match(/^ExecStart=(.*)$/m)?.[1] ?? '').matchAll(/"((?:[^"\\]|\\.)*)"/g)].map(m => unquote(m[1]));
  // The AppImage's unit (AU4) starts with the launcher, and the version it names may be gone since: daemon/current's.
  if (node?.endsWith('/launcher/p9-launch.sh')) {
    const share = path.dirname(path.dirname(node)), version = (await readFile(path.join(share, 'daemon', 'current'), 'utf8').catch(() => '')).trim();
    [node, server] = version ? [path.join(share, 'daemon', version, 'node'), path.join(share, 'daemon', version, 'apps', 'server', 'main.mjs')] : [];
  }
  const unitPath = unit.match(/^Environment="PATH=((?:[^"\\]|\\.)*)"$/m)?.[1];
  if (!server) return { error: 'service-missing', workspace: old };
  // Stop All first, so a daemon that cannot stop its chats leaves everything as it was.
  if ((await io.daemonRequest(state, 'POST', '/stop-all', {}).catch(() => null))?.status !== 200) return { error: 'stop-all-failed', workspace: old };
  const env = { ...process.env, ...(unitPath ? { PATH: unquote(unitPath) } : {}) }, scripts = path.join(path.dirname(server), '..', '..', 'scripts');
  let detail = '';
  const run = (script, ...more) => new Promise(resolve => io.execFile(node, [path.join(scripts, script), ...more], { env, timeout: 60_000 },
    (error, _stdout, stderr) => { if (error) detail = String(stderr).trim().split('\n').filter(l => /^\w*Error/.test(l)).pop()?.slice(0, 300) ?? 'exit ' + error.code; resolve(!error); }));
  if (!await run('uninstall-service.mjs', '--keep-menu')) await run('uninstall-service.mjs', '--force', '--keep-menu');
  if (await run('install-service.mjs', folder)) { io.devToWorkspace(); return { workspace: folder, changed: true }; }
  // install-service.mjs removed its own unit when the daemon did not answer; the old folder again.
  const why = detail;
  await run('install-service.mjs', old);
  return { error: 'workspace-not-started', detail: why, workspace: (await health(state).catch(() => null))?.workspace ?? null };
}
