import { noLocal } from './next/keys.mjs';

// The daemon line's words and hover text for one window.p9.getStatus() answer, for /next's status bar.
// REMOTE_WHY is also the connecting layer's line.
// Remote mode (desktop/remote.mjs): why the window is not on the remote yet.
/** @type {Record<string, string>} */
export const REMOTE_WHY = {
  'server-connecting': 'Opening the ssh tunnel and waiting for P9 there to answer.',
  'server-unreachable': 'The remote is not reachable over ssh: check it is on and that its name or address is right.',
  'ssh-login-needed': 'ssh needs your password for this remote. Type it in the window that opened.',
  'ssh-refused': 'The remote did not accept the password. Press Try again to type it again.',
  'ssh-cancelled': 'Connecting stopped before the password was typed. Press Try again when you are ready.',
  'ssh-failed': 'ssh could not log in to the remote. Check its name or address, then press Try again.',
  'ssh-host-key-changed': 'The remote\'s ssh host key has changed, so P9 will not connect or ask for a password.',
  'ssh-key-needed': 'The remote needs an ssh key: this computer\'s ssh is older than OpenSSH 8.4, so P9 cannot ask for a password.',
  'server-no-p9': 'P9 is not running there yet. Setting it up…',
  'server-not-answering': 'The tunnel opened, but P9 on the remote did not answer.',
  'server-host-refused': 'ssh refused that host name.',
  'server-dropped': 'Lost the remote: connecting again.',
  'ssh-missing': 'This computer has no ssh program, which P9 needs to reach a remote. Install the OpenSSH client (Windows: Settings > System > Optional features; Linux: the openssh-client package; macOS has it), then press Try again.',
};

// Where main stops trying until the person's Try again.
export const STOPPED = /^ssh-(refused|cancelled|failed|host-key-changed|key-needed|missing)$/;

// A Mac's background service that did not start (launchd.mjs setUpMac).
/** @type {Record<string, [string, string]>} */
const MAC_WHY = {
  'service-refused': ['macOS did not start P9\'s background service', 'Open System Settings > General > Login Items & Extensions, allow P9 in the background, then open P9 again. Log: ~/.local/share/p9/service-install.log'],
  'service-failed': ['P9\'s background service could not be set up', 'Settings > Maintenance > Repair daemon service tries again. Log: ~/.local/share/p9/service-install.log'],
  'service-missing': ['P9\'s background service is not set up', 'Move P9 to Applications and open it from there.'],
};

/** @returns {[string, string]} the line and its hover text */
export function daemonLabel(r) {
  if (r.mode === 'server') return [r.status === 'ok' ? 'Connected to ' + r.host : (REMOTE_WHY[r.error ?? ''] ?? 'Remote unavailable (' + r.error + ')'),
    'Remote mode: chats, Mission Control and the terminal run on ' + r.host + '. ' + (noLocal() ? 'Disconnect turns P9 off there.' : 'Disconnect switches back to this computer and turns P9 off there.')];
  // The saved folder was not there when the daemon started (an unplugged drive, an offline share): it runs on the default.
  if (r.status === 'ok' && r.savedWorkspace) return ['Workspace folder not found: ' + r.savedWorkspace + '. Using ' + r.workspace + ' for now',
    'P9 goes back to ' + r.savedWorkspace + ' the next time its background service starts with that folder there (plug the drive in, then restart P9 or sign in again).'];
  if (r.note) return r.note; // main.mjs says the daemon is another version
  if (Object.hasOwn(MAC_WHY, r.reason ?? '')) return MAC_WHY[r.reason];
  return [r.status === 'ok' ? 'Daemon connected' : r.reason === 'missing-library' ? 'Daemon cannot start: install ' + r.library
    : r.reason === 'task-missing' || r.reason === 'task-stale'
    ? 'Daemon not installed: reinstall P9' : r.reason ? 'Daemon not answering: starting it again' : 'Daemon unavailable',
  r.status === 'ok' ? 'Status connected.' : r.reason === 'missing-library'
    ? "P9's background service needs the system library " + r.library + '. Install it (on Ubuntu: sudo apt install ' + r.library + '), then open P9 again.' : r.reason === 'task-missing'
    ? 'No P9 Foundation task, and P9 could not add it (service-install.log in the install folder). Run the P9 installer again.' : r.reason === 'task-stale'
    ? 'The P9 Foundation task is from an older P9, and P9 could not replace it (service-install.log in the install folder). Run the P9 installer again.' : r.reason
    ? 'Log: %LOCALAPPDATA%\\P9\\daemon.log' : 'Optional for this preview. Start the daemon and launch with --state to connect.'];
}
