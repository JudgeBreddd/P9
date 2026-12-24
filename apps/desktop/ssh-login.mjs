// Remote mode's ssh login for a remote with no key set up (attempt 2 item 3, threat model row 78). Key-only ssh was refused
// (remote.mjs LOGIN), so one ssh runs with SSH_ASKPASS (remote.mjs askpass): ssh runs the helper, the helper asks main over a
// socket, main asks the person in the password window (ask), and the answer goes back to ssh on a pipe. The password is
// never on a command line, in the environment, in a file or a log. Linux and macOS: the login stays as an ssh control master
// (ControlPersist, 10 minutes idle) that every later call in remote.mjs uses through ControlPath, so the person types it once.
// Windows has no control master: the password that logged in is held in memory instead (remote.mjs holdPassword).
// -> 'ok' | 'refused' (ssh said no after its tries) | 'cancelled' (the person closed the window) | 'failed'
// | { changed: knownHostsLine } (the host key differs from known_hosts: ssh stopped before any prompt).
import { execFile, spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, open, readFile, rm } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import path from 'node:path';
import { HOST, LOGIN, CHANGED, knownHostsLine, CONTROL_DIR, sshOptions, sshCall, TOFU, PASSWORD_ONLY, sshEnv, askpass, noMaster, holdPassword } from './remote.mjs';

// ask({ prompt, again }) -> the password, or null. again: the last password was wrong. No host key question reaches it:
// TOFU (accept-new) takes a new key without asking, and a changed one fails.
// signal: ends a login in progress ('failed').
// methods: only these ways to log in, for an ask that hands over one password: a key's passphrase is then never asked for.
export async function sshLogin({ host, ssh = 'ssh', ask, dir = CONTROL_DIR, methods = null, signal = null }) {
  if (typeof host !== 'string' || !HOST.test(host)) return 'failed';
  let passwords = 0, cancelled = false, last = null;
  const helper = await askpass(async (prompt) => {
    // Windows' helper is never given ssh's prompt (remote.mjs askpass): its usual line stands in.
    const answer = cancelled ? null : await Promise.resolve(ask({ prompt: prompt || host + "'s password: ", again: passwords++ > 0 })).catch(() => null);
    if (typeof answer !== 'string' || !answer) { cancelled = true; return null; }
    return (last = answer);
  }, dir).catch(() => null);
  if (!helper) return 'failed';
  const log = path.join(dir, 'ask-' + randomBytes(8).toString('hex') + '.log'), held = noMaster();
  try {
    const err = await open(log, 'w', 0o600);
    const code = await new Promise((resolve) => {
      // detached: no controlling terminal, so an older ssh uses the helper too. The master keeps running after this exits.
      const child = spawn(ssh, [...(held ? PASSWORD_ONLY : methods ? ['-o', 'PreferredAuthentications=' + methods] : []), '-o', 'BatchMode=no', ...TOFU, '-o', 'NumberOfPasswordPrompts=3', '-o', 'ConnectTimeout=10', '-o', 'ServerAliveInterval=15', '-o', 'ServerAliveCountMax=3',
        ...(held ? [] : ['-o', 'ControlMaster=auto', '-o', 'ControlPersist=600', '-o', 'ControlPath=' + dir + '/%C']), host, 'exit 0'],
      { env: { ...sshEnv(), ...helper.env }, stdio: ['ignore', 'ignore', err.fd], detached: process.platform !== 'win32', windowsHide: true });
      const timer = setTimeout(() => child.kill(), 300000); // ponytail: 5 minutes for the whole login, the window included
      const stop = () => child.kill(), done = (exit) => { clearTimeout(timer); signal?.removeEventListener('abort', stop); resolve(exit); };
      signal?.addEventListener('abort', stop);
      if (signal?.aborted) stop();
      child.once('error', () => done(-1));
      child.once('exit', done);
    });
    await err.close();
    if (code === 0) { if (held) holdPassword(host, last); return 'ok'; }
    if (cancelled) return 'cancelled';
    const said = await readFile(log, 'utf8').catch(() => '');
    if (CHANGED.test(said)) return { changed: knownHostsLine(said) };
    return LOGIN.test(said) ? 'refused' : 'failed';
  } finally {
    last = null;
    await Promise.all([helper.close(), rm(log, { force: true })]);
  }
}

// Row 79: P9's own key, made only after the person said yes. One ed25519 key, no passphrase (as a default ssh-keygen key),
// comment p9-event-horizon so its line on a remote can be found. ssh-keygen sits beside ssh. -> true when it is there.
export async function makeKey(file, ssh = 'ssh') {
  if (existsSync(file) && existsSync(file + '.pub')) return true;
  await mkdir(path.dirname(file), { recursive: true, mode: 0o700 });
  await Promise.all([file, file + '.pub'].map((f) => rm(f, { force: true })));
  const keygen = path.isAbsolute(ssh) ? path.join(path.dirname(ssh), 'ssh-keygen') : 'ssh-keygen';
  return new Promise((resolve) => execFile(keygen, ['-q', '-t', 'ed25519', '-N', '', '-C', 'p9-event-horizon', '-f', file], { timeout: 30000, windowsHide: true }, (error) => resolve(!error)));
}
// Adds the public key to the remote's ~/.ssh/authorized_keys over the login just made (sshOptions rides its master), the
// way ssh-copy-id does: only if that exact line is missing, never rewriting the file, 0700/0600 when it makes them. Then the
// key alone must log in, on a new connection. -> 'ok' | 'not-accepted' (added, but the remote refuses it) | 'failed'.
const ADD = 'umask 077; mkdir -p ~/.ssh && f=~/.ssh/authorized_keys && k=$(cat) && touch "$f" && '
  + '{ grep -qxF "$k" "$f" || { if [ -s "$f" ] && [ -n "$(tail -c1 "$f")" ]; then echo >> "$f"; fi; printf "%s\\n" "$k" >> "$f"; }; }';
export async function installKey({ host, ssh = 'ssh', file }) {
  if (typeof host !== 'string' || !HOST.test(host)) return 'failed';
  const pub = (await readFile(file + '.pub', 'utf8').catch(() => '')).trim();
  if (!/^ssh-ed25519 [A-Za-z0-9+/=]+ p9-event-horizon$/.test(pub)) return 'failed';
  const added = await new Promise((resolve) => sshCall(execFile, ssh, host, [...sshOptions(), host, ADD], { timeout: 60000 }, (error) => resolve(!error)).then((child) => child.stdin?.end(pub + '\n')));
  if (!added) return 'failed';
  return new Promise((resolve) => execFile(ssh, ['-o', 'BatchMode=yes', ...TOFU, '-o', 'ConnectTimeout=10', '-o', 'ControlPath=none', '-o', 'IdentitiesOnly=yes', '-o', 'IdentityFile=' + file, host, 'exit 0'],
    { timeout: 30000, windowsHide: true }, (error) => resolve(error ? 'not-accepted' : 'ok')));
}
