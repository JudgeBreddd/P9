// This machine's background service from the window: wake() starts a Windows task that does not answer, service(repair) is
// Restart and Repair. Split out of main.mjs (Before F10 and O12) with no change in behaviour, so its tests run it
// instead of reading main.mjs as text. io carries what main owns: the platform, isPackaged, the resources folder, this
// machine's state folder (localState), getters for serverHost, server and state (they change on a switch), the service
// helpers (teh.mjs, windows.mjs), execFile, the daemon calls, restartServer(host) and ask(options), the native message box.
// main checks each IPC's sender before it calls in.
import { stat } from 'node:fs/promises';
import path from 'node:path';

export function localService(io) {
  // Windows: the daemon is the user's 'P9 Foundation' Scheduled Task, which runs at logon. Not answering (it died, or was
  // stopped) means start it; the page keeps asking until it answers (GitHub issue #4: a relaunch never brought it back).
  // No task, or v0.1.1's powershell.exe one (issue #6 B3), cannot be fixed by starting it: the installed app runs the
  // installer's script again, once per launch (no retry loop). If that fails too, reason says reinstall.
  // Fixed argv, no shell, the user's own task. At most every 30 s, since each look runs PowerShell.
  // ponytail: a daemon that is running but hung stays hung (/Run on a running task does nothing); the page says not-answering.
  // changing: p9:workspace-change is between Stop All and the new task's start; a /Run then restarted the old task on the
  // old folder and the change rolled back (Fable review finding 3). hold(on) is how Change the folder sets it.
  let reason = 'not-answering', woke = 0, repaired = false, changing = false;
  const wake = async () => {
    if (changing || io.serverHost || Date.now() - woke < 30000) return;
    woke = Date.now();
    // O6b: a dev window (--state %LOCALAPPDATA%\p9-dev\runtime) wakes its own task 'P9 p9-dev', and never re-registers
    // anything at launch: the dev task is set up by hand (install-windows.ps1 -Unit), so the daily task is not touched.
    const unit = io.unitOf(io.localState), task = await io.windowsTask(unit);
    reason = !task ? 'task-missing' : task.execute !== 'conhost.exe' ? 'task-stale' : 'not-answering';
    if (reason !== 'not-answering' && io.isPackaged && !repaired && unit === 'p9-foundation') {
      repaired = true;
      if (await io.repairWindowsTask(io.resources)) { reason = 'not-answering'; return; }
    }
    if (task) io.execFile('schtasks.exe', ['/Run', '/TN', io.windowsTaskName(unit)], { windowsHide: true }, () => {});
  };
  // Mission's "Restart P9 to apply" (M2) and Settings → Maintenance: restarts the background service on the folder it already
  // has; asks first, since running chats, scripts and terminals stop. RS1: done only once /health names a new boot (teh.mjs).
  // Repair (MT1) runs the installer again: install-windows.ps1, as the launch repair does, or the Linux unit enabled again
  // (installed when it is missing), or a Mac's LaunchAgent written again (teh.mjs macService). It is the way back for a task the installer left stale (Windows) without a reinstall.
  const service = async repair => {
    if (!io.state) return { error: 'daemon-unavailable' };
    if (io.serverHost && repair) return { error: 'server-mode-local-only' };
    const win = io.platform === 'win32';
    if (!io.serverHost && !win && !['linux', 'darwin'].includes(io.platform)) return { error: (repair ? 'repair' : 'restart') + '-unsupported' };
    if (repair && win && !await stat(path.join(io.resources, 'daemon', 'scripts', 'install-windows.ps1')).catch(() => null)) return { error: 'service-missing' };
    // O6b: a dev window restarts or repairs its own task ('P9 p9-dev'), never 'P9 Foundation', and only once that task exists.
    const unit = win && !io.serverHost ? io.unitOf(io.state) : 'p9-foundation';
    if (unit !== 'p9-foundation' && !await io.windowsTask(unit)) return { error: 'dev-task-missing' };
    const { response } = await io.ask({ type: 'warning', title: repair ? 'Repair P9?' : 'Restart P9?',
      message: repair ? 'Repair P9\'s background service?' : io.serverHost ? 'Restart P9 on ' + io.serverHost + '?' : 'Restart P9\'s background service?',
      detail: (repair ? 'P9 sets up its background service again and starts it. ' : '') + (io.serverHost ? 'Running chats, scripts and terminals on the remote stop, the ones open on your phone too.' : 'Running chats, scripts and terminals stop.'),
      buttons: ['Cancel', repair ? 'Repair' : 'Restart'], defaultId: 0, cancelId: 0, noLink: true });
    if (response !== 1) return { cancelled: true };
    // A daemon that does not answer at all is restarted anyway (finding 6: otherwise a hung service had no way back); one that
    // answers but cannot stop something is left running, as before.
    const stopped = await io.daemonRequest(io.state, 'POST', '/stop-all', {}).catch(() => 'no-answer');
    if (stopped !== 'no-answer' && stopped?.status !== 200) return { error: 'stop-all-failed' };
    if (io.serverHost) {
      const remote = io.server, before = await remote?.check().then(h => h.boot, () => null);
      if (!remote || !await io.restartServer(io.serverHost)) return { error: 'restart-failed' };
      return io.answered(io.state, before, undefined, () => remote.check());
    }
    if (!win) return repair ? io.repairLinuxService(io.state) : io.restartLinuxService(io.state);
    changing = true;
    try {
      if (!repair) return await io.restartWindowsTask(io.state);
      const before = await io.health(io.state).then(h => h.boot, () => null);
      return await io.repairWindowsTask(io.resources, undefined, unit) ? await io.answered(io.state, before) : { error: 'repair-failed', detail: 'install-windows.ps1 failed (service-install.log)' };
    } finally { changing = false; }
  };
  return { wake, service, hold: on => { changing = on; }, reason: () => reason };
}
