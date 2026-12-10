// A stand-in for ssh in test/remote.test.mjs, run through a small sh wrapper the test writes (P9_SSH or connectServer's ssh).
// FAKE_RUNTIME plays the server's $XDG_RUNTIME_DIR: a remote command runs in sh with it set, so remote.mjs's real READ
// command is what runs. -L <local>:<remote> (any number of them) forwards a Unix socket, as OpenSSH does with StreamLocalBindMask=0177.
// Every call is appended to FAKE_SSH_LOG (argv and pid), so a test sees what ran and can kill the tunnel.
import { appendFileSync, existsSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import net from 'node:net';

const argv = process.argv.slice(2);
if (argv.includes('-O')) process.exit(0); // close()'s -O cancel: no control master here, and not logged as a tunnel
// -V: its version on stderr, as OpenSSH prints it; FAKE_SSH_VERSION plays an older one (remote.mjs asksForce), and
// "fail" plays a -V that fails (an antivirus scan holding ssh.exe). Not logged.
if (argv[0] === '-V' && process.env.FAKE_SSH_VERSION === 'fail') process.exit(1);
if (argv[0] === '-V') { process.stderr.write((process.env.FAKE_SSH_VERSION || 'OpenSSH_9.6p1') + ', OpenSSL 3.0.13 30 Jan 2024\n'); process.exit(0); }
appendFileSync(process.env.FAKE_SSH_LOG, JSON.stringify({ pid: process.pid, argv }) + '\n');
const forwards = [];
const opts = {};
let tunnel = false, i = 0;
// First value wins, as in OpenSSH (ssh_config(5)).
for (; i < argv.length && argv[i].startsWith('-'); i++) {
  if (argv[i] === '-o') { const [key, ...value] = argv[++i].split('='); if (key.toLowerCase() === 'identityfile') (opts.identityfile ??= []).push(value.join('=')); else opts[key.toLowerCase()] ??= value.join('='); }
  else if (argv[i] === '-L') { forwards.push(argv[++i]); tunnel = true; }
}
const [host, ...command] = argv.slice(i);
if (!host || host.startsWith('unreachable')) process.exit(255); // a host named unreachable* is one ssh cannot reach
// A host named changed* answers with a host key that differs from known_hosts: OpenSSH's warning, whatever the options
// (StrictHostKeyChecking ask or yes stops there), as it prints it.
if (host.startsWith('changed')) {
  process.stderr.write('@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\n@    WARNING: REMOTE HOST IDENTIFICATION HAS CHANGED!     @\n'
    + '@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@@\nIT IS POSSIBLE THAT SOMEONE IS DOING SOMETHING NASTY!\n'
    + 'Add correct host key in /tmp/fake-home/.ssh/known_hosts to get rid of this message.\nOffending ED25519 key in /tmp/fake-home/.ssh/known_hosts:7\n'
    + "  remove with:\n  ssh-keygen -f '/tmp/fake-home/.ssh/known_hosts' -R '" + host + "'\nHost key for " + host + ' has changed and you have requested strict checking.\nHost key verification failed.\n');
  process.exit(255);
}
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
    let ok = false;
    for (let n = 0; n < Number(opts.numberofpasswordprompts || 3) && !ok; n++) {
      const asked = spawnSync(process.env.SSH_ASKPASS, ['tester@' + host + "'s password: "], { encoding: 'utf8', timeout: 60000 });
      const leaked = Object.entries(process.env).filter(([k, v]) => k !== 'FAKE_PASSWORD' && v.includes(process.env.FAKE_PASSWORD)).map(([k]) => k);
      appendFileSync(process.env.FAKE_SSH_LOG, JSON.stringify({ pid: process.pid, argv: [], askpass: asked.status, leaked }) + '\n');
      if (asked.status !== 0) break;
      ok = asked.stdout === process.env.FAKE_PASSWORD + '\n';
    }
    if (!ok) refuse();
    if (master) writeFileSync(master, '');
  }
}
// D15a's install (its script says P9_INSTALL) never runs here: FAKE_INSTALL, a sh script the test wrote, plays it, reading
// the source archive on stdin. Without one it fails, so no test installs into this machine's home.
if (!tunnel && command.join(' ').includes('P9_INSTALL')) {
  const run = spawnSync('sh', [process.env.FAKE_INSTALL ?? '/nonexistent'], { stdio: 'inherit' });
  process.exit(run.status ?? 255);
}
if (!tunnel) {
  // A host named no-p9* is a machine with no P9: an empty runtime folder.
  const input = command.join(' ').includes('authorized_keys') ? readFileSync(0) : undefined; // the key install's stdin
  const run = spawnSync('sh', ['-c', command.join(' ')], { env: { ...process.env, XDG_RUNTIME_DIR: host.startsWith('no-p9') ? '/nonexistent' : process.env.FAKE_RUNTIME, ...(process.env.FAKE_HOME && { HOME: process.env.FAKE_HOME }) }, stdio: [input ? 'pipe' : 'ignore', 'inherit', 'inherit'], input });
  process.exit(run.status ?? 255);
}
process.umask(0o177);
const bps = Number(process.env.FAKE_SSH_BPS) || 0, link = { up: 0, down: 0 };
for (const forward of forwards) {
  // 127.0.0.1:<port>:<remote> is a loopback port (P9 on Windows); <local>:<remote> a Unix socket.
  const parts = forward.split(':'), tcp = parts.length === 3, remote = parts.at(-1), local = tcp ? Number(parts[1]) : parts[0];
  if (!tcp) rmSync(local, { force: true }); // StreamLocalBindUnlink=yes
  const listener = net.createServer(socket => {
    const far = net.connect(remote);
    // FAKE_SSH_DELAY_MS: each chunk, each way, arrives that much later (a real tunnel's latency; pets-load.test.mjs).
    const delay = Number(process.env.FAKE_SSH_DELAY_MS) || 0;
    // FAKE_SSH_BPS: bytes a second each way, shared by every forwarded socket, as one ssh connection carries all its channels:
    // a chunk waits for the ones sent before it on any socket (remote-switcher.test.mjs).
    const wait = way => { if (!bps) return delay; const now = Date.now(); return delay + Math.max(0, link[way] - now); };
    // One queue per direction, run in arrival order: a timer per chunk could fire out of order (timers start from the loop's
    // cached time, the wait from Date.now()), and the bytes then came out swapped (a WebSocket's "Invalid frame header").
    // A close goes through it too: it comes after what was sent before it, as ssh delivers a channel's data before its close.
    const relay = (from, to, way) => {
      if (!delay && !bps) { from.pipe(to); return act => act(); }
      const queue = [];
      const pump = () => { while (queue[0]?.due <= Date.now()) queue.shift().act(); if (queue.length) setTimeout(pump, queue[0].due - Date.now()); };
      const send = (act, bytes = 0) => {
        if (bps) link[way] = Math.max(link[way], Date.now()) + bytes * 1000 / bps;
        queue.push({ act, due: Date.now() + wait(way) });
        if (queue.length === 1) setTimeout(pump, wait(way));
      };
      from.on('data', d => send(() => to.write(d), d.length)).on('end', () => send(() => to.end()));
      return send;
    };
    const up = relay(socket, far, 'up'), down = relay(far, socket, 'down');
    far.on('error', () => down(() => socket.destroy()));
    socket.on('error', () => up(() => far.destroy()));
  });
  if (tcp) listener.listen(local, '127.0.0.1'); else listener.listen(local);
}
process.on('SIGTERM', () => process.exit(0));
