// The connecting layer's words (remote mode): next/remote-connect.tsx and next/link-machine.tsx draw them. Apart from
// daemon-label.mjs, which every window loads at startup; these load with the layer.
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
  failed: i.error === 'mac' ? 'P9 is not running on ' + host + ' for the user ssh logs in as, and it could not be started from here. On that Mac, log in as that user and open P9 once, then press Try again.'
    : 'Setting up P9 on ' + host + ' stopped' + ({ 'timed-out': ' after 30 minutes', 'not-answering': ': P9 started there but did not answer', 'server-unreachable': ': the connection was lost', 'ssh-failed': ': ssh did not start', 'install-failed': '', 'missing-tools': ': ' + host + ' is missing ' + (needNames(i.need) || 'tools P9 needs') + ' and has no package manager P9 knows', 'not-allowed': ': your account there cannot install software', 'newer-there': ': ' + host + ' has P9 ' + (i.server ?? '') + ', newer than this app, and P9 never replaces it with an older one. Update this app first' }[i.error ?? ''] ?? ' (' + i.error + ')')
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
    mac: ['P9 on ' + host + ' runs whenever its user is logged in; a Mac has no temporary P9', ''],
    failed: ['Could not change how P9 runs on ' + host, 'Try again'],
  }[k.phase];
  if (said) return /** @type {[string, string]} */ (said);
  return background ? ['P9 on ' + host + ' is temporary' + (slim ? ' (no Mission Control)' : '') + ': it stops when you disconnect', 'Make it always on'] : null;
};

export const elapsed = (started) => {
  const s = started ? Math.max(0, Math.round((Date.now() - started) / 1000)) : 0;
  return Math.floor(s / 60) + ':' + String(s % 60).padStart(2, '0');
};
