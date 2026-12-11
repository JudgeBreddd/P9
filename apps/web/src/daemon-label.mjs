// The daemon line's words and hover text for one window.p9.getStatus() answer, shared by the old screen's status bar
// (shell-start.ts) and /next's, so both say the same. REMOTE_WHY is also the connecting layer's line.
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

/** @returns {[string, string]} the line and its hover text */
export function daemonLabel(r) {
  if (r.mode === 'server') return [r.status === 'ok' ? 'Connected to ' + r.host : (REMOTE_WHY[r.error ?? ''] ?? 'Remote unavailable (' + r.error + ')'),
    'Remote mode: chats, Mission Control and the terminal run on ' + r.host + '. Disconnect switches back to this computer and turns P9 off there.'];
  // The saved folder was not there when the daemon started (an unplugged drive, an offline share): it runs on the default.
  if (r.status === 'ok' && r.savedWorkspace) return ['Workspace folder not found: ' + r.savedWorkspace + '. Using ' + r.workspace + ' for now',
    'P9 goes back to ' + r.savedWorkspace + ' the next time its background service starts with that folder there (plug the drive in, then restart P9 or sign in again).'];
  if (r.note) return r.note; // main.mjs says the daemon is another version
  return [r.status === 'ok' ? 'Daemon connected' : r.reason === 'missing-library' ? 'Daemon cannot start: install ' + r.library
    : r.reason === 'task-missing' || r.reason === 'task-stale'
    ? 'Daemon not installed: reinstall P9' : r.reason ? 'Daemon not answering: starting it again' : 'Daemon unavailable',
  r.status === 'ok' ? 'Status connected.' : r.reason === 'missing-library'
    ? "P9's background service needs the system library " + r.library + '. Install it (on Ubuntu: sudo apt install ' + r.library + '), then open P9 again.' : r.reason === 'task-missing'
    ? 'No P9 Foundation task, and P9 could not add it (service-install.log in the install folder). Run the P9 installer again.' : r.reason === 'task-stale'
    ? 'The P9 Foundation task is from an older P9, and P9 could not replace it (service-install.log in the install folder). Run the P9 installer again.' : r.reason
    ? 'Log: %LOCALAPPDATA%\\P9\\daemon.log' : 'Optional for this preview. Start the daemon and launch with --state to connect.'];
}

// The connecting layer's words (remote mode): the old screen (shell-start.ts) and /next (next/remote-connect.tsx) both draw them.
// Row 78: a changed host key, said plainly, with the known_hosts line ssh pointed at. P9 never edits known_hosts itself.
export const keyChanged = (host, kh) => 'The ssh host key of ' + host + ' is not the one your known_hosts file has for it, '
  + 'so P9 will not connect and will not ask for your password. A reinstalled remote gets a new key; so does another machine answering in its place. '
  + 'If you know why it changed, remove the old key' + (kh ? ' (' + kh.file + ' line ' + kh.line + ')' : '') + ' with ssh-keygen -R ' + host + ', then press Try again.';

// Windows with an ssh older than OpenSSH 8.4 (remote.mjs asksForce; Windows 10's own is 7.7): no password window there, and
// the remote refused every key. How to add one, so nobody has to look it up.
export const keyNeeded = (host) => host + ' needs an ssh key: this computer\'s ssh is older than OpenSSH 8.4, so P9 cannot ask for your password. To add one:';

// Row 79, since U6 (threat model row 50 U6): the key offer is a checkbox on the keep window. When adding the key
// fails, the status bar says so for 30 s; success says nothing.
/** @type {Record<string, string>} */
export const KEY_SAID = {
  'key-not-made': 'This computer could not make the key, so P9 asks for your password on HOST next time',
  'key-not-accepted': 'HOST did not accept P9\'s key, so P9 asks for your password there next time',
};

// P9_INSTALL and P9_ADMIN lines are for main, not for people.
export const lastLine = (text = '') => text.split('\n').filter(l => l.trim() && !l.startsWith('P9_')).pop() ?? '';
export const needNames = (need = []) => need.map(n => n.split(':')[0]).join(', ');
export const installWhy = (host, i) => ({
  starting: 'Starting P9 on ' + host + '…',
  running: 'Setting up P9 on ' + host + '. The first time takes a few minutes.',
  done: 'P9 is ready on ' + host + '. Connecting…',
  admin: host + ' needs ' + (needNames(i.need) || 'a few tools') + ' before P9 can run there, and only an admin can add ' + ((i.need?.length ?? 0) > 1 ? 'them' : 'it') + '. Press Continue.',
  'already-there': host + ' has a ~/p9 folder this app did not make, so P9 leaves it alone. Rename or remove that folder there, then press Try again.',
  failed: 'Setting up P9 on ' + host + ' stopped' + ({ 'timed-out': ' after 30 minutes', 'not-answering': ': P9 started there but did not answer', 'server-unreachable': ': the connection was lost', 'ssh-failed': ': ssh did not start', 'install-failed': '', 'missing-tools': ': ' + host + ' is missing ' + (needNames(i.need) || 'tools P9 needs') + ' and has no package manager P9 knows', 'not-allowed': ': your account there cannot install software', 'service-broken': ': the P9 already installed there does not stay running. See journalctl --user -u p9-foundation on ' + host, 'newer-there': ': ' + host + ' has P9 ' + (i.server ?? '') + ', newer than this app, and P9 never replaces it with an older one. Update this app first' }[i.error ?? ''] ?? ' (' + i.error + ')')
    + '. ' + (i.error === 'not-allowed' || i.error === 'missing-tools' ? 'Someone who administers ' + host + ' must install ' + (needNames(i.need) || 'them') + ', then press Try again.' : (i.tail ? 'Its last lines are below. ' : '') + 'Press Try again.'),
}[i.phase]);

// slim (U8): the small Temporary P9 there has no Mission Control; Always on installs the full P9, which has it.
/** @returns {[string, string] | null} the line and its button's words ('' for none) */
export const keepLine = (host, background, k, slim) => {
  if (k?.phase === 'full' && background) return ['Installing the full P9 on ' + host + ' for Always on…', ''];
  const said = k && {
    running: [k.action === 'keep' ? 'Making P9 always on on ' + host + '…' : 'Making P9 on ' + host + ' temporary…', ''],
    refused: ['Always on for ' + host + ' needs an admin password', 'Use admin password'],
    'wrong-password': ['That admin password did not work on ' + host, 'Use admin password'],
    'not-allowed': ['Your account on ' + host + ' cannot make P9 always on; someone who administers it can allow it', ''],
    'no-start': ['P9 on ' + host + ' was installed before this choice existed, so it cannot switch', ''],
    failed: ['Could not change how P9 runs on ' + host, 'Try again'],
  }[k.phase];
  if (said) return /** @type {[string, string]} */ (said);
  return background ? ['P9 on ' + host + ' is temporary' + (slim ? ' (no Mission Control)' : '') + ': it stops when you disconnect', 'Make it always on'] : null;
};

// said: the agents' short names from the catalog (main.mjs sends them with the job); ids only from an older main.
export const agentNames = (a) => (a.said ?? a.names).join(' and ');
/** @returns {[string, string]} */
export const agentsLine = (host, a) => a.phase === 'running'
  ? ['Downloading ' + agentNames(a) + ' on ' + host + '… the editor and terminal work meanwhile', '']
  : a.phase === 'done' ? [agentNames(a) + (a.names.length > 1 ? ' are' : ' is') + ' ready on ' + host, '']
  : [agentNames(a) + ' could not be downloaded on ' + host + (a.error === 'daemon-outdated' ? ': P9 there is older than this app' : ' (' + a.error + ')'), 'Try again'];

export const elapsed = (started) => {
  const s = started ? Math.max(0, Math.round((Date.now() - started) / 1000)) : 0;
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};
