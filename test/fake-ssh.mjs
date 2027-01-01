// A stand-in for ssh in test/remote.test.mjs and its second half, run through a small sh wrapper remote-fixture.mjs writes (P9_SSH or connectServer's ssh).
// FAKE_RUNTIME plays the server's $XDG_RUNTIME_DIR: a remote command runs in sh with it set, so remote.mjs's real READ
// command is what runs. -L <local>:<remote> (any number of them) forwards a Unix socket, as OpenSSH does with StreamLocalBindMask=0177.
// Every call is appended to FAKE_SSH_LOG (argv and pid), so a test sees what ran and can kill the tunnel.
import { appendFileSync, existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import net from 'node:net';

const argv = process.argv.slice(2);
// Whom it logs in as: the name before the @, else the ssh config's (a host with -config in its name has one), else this account's.
const userOf = (to) => /^(.*)@/.exec(to)?.[1] ?? (to.includes('-config') ? 'configured' : 'tester');
if (argv.includes('-O')) process.exit(0); // close()'s -O cancel: no control master here, and not logged as a tunnel
// -V: its version on stderr, as OpenSSH prints it; FAKE_SSH_VERSION plays an older one (remote.mjs asksForce), and
// "fail" plays a -V that fails (an antivirus scan holding ssh.exe). Not logged.
if (argv[0] === '-V' && process.env.FAKE_SSH_VERSION === 'fail') process.exit(1);
if (argv[0] === '-V') { process.stderr.write((process.env.FAKE_SSH_VERSION || 'OpenSSH_9.6p1') + ', OpenSSL 3.0.13 30 Jan 2024\n'); process.exit(0); }
// -G: the settings ssh would use, one a line. A host with -via- in its name is reached through the jump host "jump"; one with
// -slowname takes 4 s to answer.
if (argv.includes('-G')) {
  const to = argv.at(-1);
  if (to.includes('-slowname')) await new Promise((resolve) => setTimeout(resolve, 4000));
  process.stdout.write('host ' + to + '\nuser ' + userOf(to) + '\nhostname ' + to.replace(/^.*@/, '') + '\n' + (to.includes('-via-') ? 'proxyjump jump\n' : ''));
  process.exit(0);
}
appendFileSync(process.env.FAKE_SSH_LOG, JSON.stringify({ pid: process.pid, argv }) + '\n');
const forwards = [];
const opts = {};
let tunnel = false, i = 0;
// First value wins, as in OpenSSH (ssh_config(5)).
for (; i < argv.length && argv[i].startsWith('-'); i++) {
  if (argv[i] === '-o') { const [key, ...value] = argv[++i].split('='); if (key.toLowerCase() === 'identityfile') (opts.identityfile ??= []).push(value.join('=')); else opts[key.toLowerCase()] ??= value.join('='); }
  else if (argv[i] === '-L') { forwards.push(argv[++i]); tunnel = true; }
}
const [to = '', ...command] = argv.slice(i), host = to.replace(/^.*@/, '');
if (!host || host.startsWith('unreachable')) process.exit(255); // a host named unreachable* is one ssh cannot reach
// A host named dropped* is one whose connection fails once P9 asks what system it is; slow* takes 30 s to say anything.
if (host.startsWith('dropped') && command.join(' ') === 'uname -s') process.exit(255);
// password-slow takes them at its password login only, starting* when P9 is to be started there, asking* at its system's name.
if (host.startsWith('slow') || host === 'password-slow' && opts.batchmode === 'no'
  || host.startsWith('starting') && command.join(' ').includes('P9_START') || host.startsWith('asking') && command.join(' ') === 'uname -s') await new Promise((resolve) => setTimeout(resolve, 30_000));
// A host named changed* answers with a host key that differs from known_hosts: OpenSSH's warning, whatever the options
// (StrictHostKeyChecking ask or yes stops there), as it prints it.
if (host.startsWith('changed')) {
  process.stderr.write('@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n'
    + '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\nIT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!\n'
    + 'Add correct host key in /tmp/fake-home/.ssh/known_hosts to get rid of this message.\nOffending ED25519 key in /tmp/fake-home/.ssh/known_hosts:7\n'
    + "  remove with:\n  ssh-keygen -f '/tmp/fake-home/.ssh/known_hosts' -R '" + host + "'\nHost key for " + host + ' has changed and you have requested strict checking.\nHost key verification failed.\n');
  process.exit(255);
}
// A host named keysonly* takes no password at all; keysonly-sam* lets sam in by key, and nobody else.
if (host.startsWith('keysonly') && !(host.startsWith('keysonly-sam') && userOf(to) === 'sam')) { process.stderr.write(host + ': Permission denied (publickey).\n'); process.exit(255); }
// A host named password* has no key for this user: key-only ssh (BatchMode) is refused as OpenSSH says it. A login with
// BatchMode=no runs SSH_ASKPASS (at most NumberOfPasswordPrompts times); FAKE_PASSWORD right, it leaves a control master at
// ControlPath (%C: the host) that every later call rides. Each askpass run is logged with its exit code, and the names of any
// environment variables (FAKE_PASSWORD aside) that hold the password.
// FAKE_HOME is that remote's home: an IdentityFile whose .pub line is in its ~/.ssh/authorized_keys logs in with no password.
const keyed = () => { try { const lines = readFileSync(path.join(process.env.FAKE_HOME, '.ssh/authorized_keys'), 'utf8').split('\n'); return (opts.identityfile ?? []).some((f) => { try { return lines.includes(readFileSync(f + '.pub', 'utf8').trim()); } catch { return false; } }); } catch { return false; } };
if (host.startsWith('password')) {
  const master = opts.controlpath && opts.controlpath !== 'none' ? opts.controlpath.replace('%C', host) : null;
  if (!(master && existsSync(master)) && !keyed()) {
    const refuse = () => { process.stderr.write(host + ': Permission denied (publickey,password).\n'); process.exit(255); };
    if (opts.batchmode !== 'no' || !process.env.SSH_ASKPASS) refuse();
    // The jump host's own ssh asks first, with the same helper, when no key works there either.
    if (host.includes('-via-asking')) {
      const asked = spawnSync(process.env.SSH_ASKPASS, ["tester@jump's password: "], { encoding: 'utf8', timeout: 60000 });
      appendFileSync(process.env.FAKE_SSH_LOG, JSON.stringify({ pid: process.pid, argv: [], jump: asked.stdout }) + '\n');
      if (asked.status !== 0) { process.stderr.write('tester@jump: Permission denied (publickey,password).\n'); process.exit(255); }
    }
    let ok = false;
    for (let n = 0; n < Number(opts.numberofpasswordprompts || 3) && !ok; n++) {
      const asked = spawnSync(process.env.SSH_ASKPASS, [userOf(to) + '@' + host + "'s password: "], { encoding: 'utf8', timeout: 60000 });
      const leaked = Object.entries(process.env).filter(([k, v]) => k !== 'FAKE_PASSWORD' && v.includes(process.env.FAKE_PASSWORD)).map(([k]) => k);
      appendFileSync(process.env.FAKE_SSH_LOG, JSON.stringify({ pid: process.pid, argv: [], askpass: asked.status, leaked }) + '\n');
      if (asked.status !== 0) break;
      ok = asked.stdout === process.env.FAKE_PASSWORD + '\n';
    }
    if (!ok) refuse();
    if (master) writeFileSync(master, '');
  }
}
// A host named windows* is a Windows machine: its cmd can't run a Unix command, and PowerShell's lines (remote-windows.mjs,
// base64) are played here, with FAKE_RUNTIME's daemon as the one behind the pipe. windows-git*: Git's shell is its login shell.
// password-windows* wants a password first; *-profile's login shell prints a line before anything else; *-slow's PowerShell
// takes 30 s to say what is there; *-dropped loses the connection on its first, second and fourth call, *-lost on every one;
// *-signed-out can't start its P9, *-silent starts one that never comes, *-running has one that this login can't
// reach. Its P9 starts by FAKE_START, a sh script the test wrote; without one none is installed.
if (/^(password-)?windows/.test(host) && !tunnel) {
  if (host.endsWith('-profile')) process.stdout.write('Welcome back\r\n');
  if (command.join(' ') === 'exit 0') process.exit(0); // the password login (ssh-login.mjs): every shell there knows it
  const encoded = /^powershell\.exe .*-EncodedCommand (\S+)$/.exec(command.join(' '))?.[1], script = encoded && Buffer.from(encoded, 'base64').toString('utf16le');
  const there = path.join(process.env.FAKE_RUNTIME, 'p9-foundation'), PIPE = 'p9-foundation-0123456789abcdef0123', git = host.startsWith('windows-git');
  if (git && command.join(' ') === 'uname -s') { console.log('MINGW64_NT-10.0-26100'); process.exit(0); }
  // Git's shell runs a Unix command, and finds no P9 where a Unix one keeps its files.
  if (!script && git) process.env.FAKE_RUNTIME = '/nonexistent';
  if (!script && !git) { process.stderr.write("'r' is not recognized as an internal or external command,\r\noperable program or batch file.\r\n"); process.exit(1); }
  if (script && host.endsWith('-lost')) process.exit(255);
  if (script && host.endsWith('-dropped')) {
    const file = process.env.FAKE_RUNTIME + '-asked', asked = (existsSync(file) ? readFileSync(file, 'utf8').length : 0) + 1;
    writeFileSync(file, 'x'.repeat(asked));
    if ([1, 2, 4].includes(asked)) process.exit(255);
  }
  if (script?.includes('P9_WINDOWS')) {
    if (host.endsWith('-slow')) await new Promise((resolve) => setTimeout(resolve, 30_000));
    process.stdout.write('P9_WINDOWS\r\n');
    if (existsSync(path.join(there, 'desktop.json'))) process.stdout.write(JSON.stringify({ ...JSON.parse(readFileSync(path.join(there, 'desktop.json'), 'utf8')), socketPath: '\\\\.\\pipe\\' + PIPE }) + '\r\n');
    process.exit(0);
  }
  if (script?.includes('Start-ScheduledTask')) {
    const installed = existsSync(process.env.FAKE_START ?? '');
    const says = { '-signed-out': 'failed', '-silent': 'ok', '-running': 'running' }[/-(signed-out|silent|running)$/.exec(host)?.[0]];
    if (says) { console.log('P9_START ' + says); process.exit(0); }
    if (installed) spawnSync('sh', [process.env.FAKE_START]);
    console.log('P9_START ' + (installed ? 'ok' : 'none'));
    process.exit(0);
  }
  if (script) {
    if (!script.includes("'" + PIPE + "'")) process.exit(1);
    const far = net.connect(path.join(there, 'daemon.sock'));
    process.stdout.write('P9_RELAY\n');
    process.stdin.pipe(far); far.pipe(process.stdout);
    far.on('error', () => process.exit(1)).on('close', () => process.exit(0));
    await new Promise(() => {});
  }
}
// A host named darwin* is a Mac: FAKE_HOME is its home, it has no $XDG_RUNTIME_DIR, uname says Darwin, and launchctl is a
// stand-in that keeps its state in files there (Library/launchd): loaded, running, leaving (prints left until a bootout is
// done: it answers before the service has gone, and a bootstrap before then is refused). A file named stuck: it never goes;
// signed-out: nobody is logged in on its screen, so there is no gui domain; root: ssh logs in as root. sleep takes no time.
const DARWIN = `uname() { echo Darwin; }; sleep() { :; }
id() { if [ -e "$HOME/Library/launchd/root" ]; then echo 0; else command id "$@"; fi; }
launchctl() {
  l="$HOME/Library/launchd"; mkdir -p "$l"; [ "$1" = print ] || echo "$*" >> "$l/log"
  [ ! -e "$l/signed-out" ] || return 125
  case "$1" in
    print) if [ -e "$l/leaving" ] && [ ! -e "$l/stuck" ]; then n=$(cat "$l/leaving"); if [ "$n" -le 1 ]; then rm -f "$l/leaving" "$l/loaded" "$l/running"; else echo $((n-1)) > "$l/leaving"; fi; fi; [ -e "$l/loaded" ] ;;
    bootout) [ -e "$l/loaded" ] || return 3; echo 3 > "$l/leaving" ;;
    bootstrap) [ ! -e "$l/loaded" ] && [ -e "$3" ] || return 5; : > "$l/loaded"; : > "$l/running" ;;
    kickstart) [ -e "$l/loaded" ] && [ ! -e "$l/leaving" ] || return 3; : > "$l/running" ;;
  esac
}
`;
const darwin = (stdin) => {
  const env = { ...process.env, HOME: process.env.FAKE_HOME }; delete env.XDG_RUNTIME_DIR;
  process.exit(spawnSync('sh', ['-c', DARWIN + command.join(' ')], { env, stdio: [stdin, 'inherit', 'inherit'] }).status ?? 255);
};
// D15a's install (its script says P9_INSTALL) never runs here: FAKE_INSTALL, a sh script the test wrote, plays it, reading
// the source archive on stdin. Without one it fails, so no test installs into this machine's home.
// A Mac's is the real script, which stops there on its own; it runs in its own sh, so uname is a program on its PATH.
if (!tunnel && command.join(' ').includes('P9_INSTALL') && host.startsWith('darwin')) {
  const bin = mkdtempSync(path.join(process.env.FAKE_HOME, 'bin-'));
  writeFileSync(path.join(bin, 'uname'), '#!/bin/sh\necho Darwin\n', { mode: 0o755 });
  process.env.PATH = bin + ':' + process.env.PATH;
  darwin('inherit');
}
if (!tunnel && command.join(' ').includes('P9_INSTALL')) {
  const run = spawnSync('sh', [process.env.FAKE_INSTALL ?? '/nonexistent'], { stdio: 'inherit' });
  process.exit(run.status ?? 255);
}
if (!tunnel && host.startsWith('darwin')) darwin('ignore');
if (!tunnel) {
  // A host named no-p9* is a machine with no P9: an empty runtime folder.
  const input = command.join(' ').includes('authorized_keys') ? readFileSync(0) : undefined; // the key install's stdin
  const run = spawnSync('sh', ['-c', command.join(' ')], { env: { ...process.env, XDG_RUNTIME_DIR: host.startsWith('no-p9') ? '/nonexistent' : process.env.FAKE_RUNTIME, ...(process.env.FAKE_HOME && { HOME: process.env.FAKE_HOME }) }, stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'], input });
  process.exit(run.status ?? 255);
}
process.umask(0o177);
for (const forward of forwards) {
  // 127.0.0.1:<port>:<remote> is a loopback port (P9 on Windows); <local>:<remote> a Unix socket.
  const parts = forward.split(':'), tcp = parts.length === 3, remote = parts.at(-1), local = tcp ? Number(parts[1]) : parts[0];
  if (!tcp) rmSync(local, { force: true }); // StreamLocalBindUnlink=yes
  const listener = net.createServer(socket => {
    const far = net.connect(remote);
    socket.pipe(far); far.pipe(socket);
    far.on('error', () => socket.destroy());
    socket.on('error', () => far.destroy());
  });
  if (tcp) listener.listen(local, '127.0.0.1'); else listener.listen(local);
}
process.on('SIGTERM', () => process.exit(0));
