// Link a machine over ssh (SECURITY.md "Linked machines"): being able to log in there proves the person owns it, so P9
// approves its own link request on that machine's own P9, through the same ssh forward Remote Connect uses, in place of the
// 6-digit code. One job at a time, its state in memory only and read by polling. The password arrives with the request that
// starts a job, goes to ssh once and is never written anywhere: not in the ledger, a log, a command line or this state.
import { ids } from './link-group.mjs';
import { execFile } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { connectServer, startServer, sshCall, sshFailed, sshOptions, sshTarget, noMaster, forgetPassword, sweepAsks, useEnv, useKey, CONTROL_DIR, HOST, PASSWORD } from '../desktop/remote.mjs';
import { connectWindows, startWindows } from '../desktop/remote-windows.mjs';
import { sshLogin } from '../desktop/ssh-login.mjs';
import { installRemote, sourceArchive } from '../desktop/remote-install.mjs';
import { updateServer } from '../desktop/server-update.mjs';
import { desktopFolders } from '../../packages/files/index.mjs';
import { childEnv } from './child-env.mjs';
import { daemonRequest } from './daemon-client.mjs';

const START_MS = 30_000, REACH_MS = 60_000, RETRY_MS = 2000, ADDRESS_MS = 60_000, WINDOWS_MS = 30_000, WINDOWS_START_MS = 90_000;
// What address.mjs answers when the person has something to do, on either machine.
const CODE = /^[A-Za-z0-9][A-Za-z0-9_-]{0,39}$/;
const STEPS = new Set(['no-certificates', 'no-operator', 'serve-denied', 'no-tailscale', 'tailscale-off', 'no-port', 'serve-failed', 'set-by-flags']);
// P9's own ssh key, which the desktop app makes in its data folder after a yes in Remote Connect.
const ownKey = () => desktopFolders().filter((at) => path.basename(at) === 'ssh').map((at) => path.join(at, 'p9_ed25519')).find((file) => existsSync(file)) ?? null;
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
// A stop: the state the job ends in. Everything done before it stays, and Link again goes on from there.
const stop = (phase, error, extra = {}) => Object.assign(new Error(error), { stop: { phase, error, ...extra } });

// Whether ssh's question is for the password of the machine at (remote.mjs sshTarget). ssh puts user@host in front of what a
// machine asks, and the machine chooses the words after it. proxied: another machine is on the way, and its ssh asks through
// the same helper, so only a question that names this one counts.
export const asksPassword = (prompt, at) => {
  const name = at.user + '@' + at.host, named = '(' + name + ') ';
  if (prompt.startsWith(named)) return /password/i.test(prompt.slice(named.length));
  return prompt.startsWith(name + "'s password:") || !at.proxied && /password/i.test(prompt.replace(/^\([^)]*\) /, ''));
};
// What the other machine says about itself is shown: text only, of a set length.
const text = (value, most = 300) => typeof value === 'string' ? value.slice(0, most) : undefined;

// links, machine, address: this machine's own. root and version: this P9's files and release, for an install or update there.
// windowsMs: how long a P9 started on Windows gets to answer.
export function createLinkOverSsh({ links, machine, address, root, version, ssh = 'ssh', windowsMs = WINDOWS_START_MS }) {
  // The person's own ssh, with the environment P9's other programs get, plus their ssh agent.
  useEnv(() => ({ ...childEnv(), ...(process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {}) }));
  // A packaged P9 (bundle-daemon.mjs writes NOTICES.md) has no source to send: the other machine downloads the same release.
  const packaged = existsSync(path.join(root, 'NOTICES.md'));
  // An update is sent from a git checkout only: an installed P9's own folder has the source but no git to pack a commit from.
  const checkout = existsSync(path.join(root, '.git')) ? root : null;
  let state = { phase: 'idle' }, running = null, ended = 0;
  // job: the running job's, aborted by Cancel; ending: this daemon's.
  const ending = new AbortController();
  let job = ending;
  // Before each step that changes something there. Cancel is taken only while connecting or updating (cancel below).
  const live = () => { if (job.signal.aborted) throw stop('cancelled', 'cancelled'); };
  void sweepAsks().catch(() => {}); // what a P9 that was killed left behind
  const set = (next) => { state = { id: state.id, host: state.host, name: state.name, ...next }; };

  // One login with the password, never a second try with the same one. Only that machine's password question gets it.
  const login = async (host, password) => {
    live();
    let wrong = false, elsewhere = false;
    const at = await sshTarget(host, ssh);
    live();
    // With no control master (Windows) P9 is never told ssh's question, so it can't tell whose it is.
    if (at.proxied && noMaster()) throw stop('failed', 'ssh-jump-password');
    const answer = await sshLogin({ host, ssh, methods: 'keyboard-interactive,password', signal: job.signal, ask: ({ prompt, again }) => {
      if (again) { wrong = true; return null; }
      if (asksPassword(prompt, at)) return password;
      elsewhere = at.proxied;
      return null;
    } });
    live();
    if (answer === 'ok') return;
    if (answer?.changed !== undefined) throw stop('failed', 'ssh-host-key-changed', { knownHosts: answer.changed });
    if (wrong) throw stop('password', 'wrong-password', { user: at.user || undefined });
    if (elsewhere) throw stop('failed', 'ssh-jump-password');
    throw stop('failed', 'ssh-refused', { user: at.user || undefined });
  };
  const folder = () => path.join(CONTROL_DIR, 'link-' + process.pid + '-' + randomBytes(4).toString('hex'));
  const connect = (host) => connectServer({ host, ssh, editor: false, signal: job.signal, folder: folder() });
  const connectPipe = (host) => connectWindows({ host, ssh, signal: job.signal, folder: folder() });
  // Right after P9 was started or installed there: it takes a moment to answer.
  const connectSoon = async (host, reach = connect, ms = START_MS) => {
    for (const end = Date.now() + ms; ;) {
      try { return await reach(host); } catch (error) {
        if (!/^server-(no-p9|not-answering)$/.test(error.message) || Date.now() > end || job.signal.aborted) throw error;
        await sleep(RETRY_MS);
      }
    }
  };
  // The P9 on a Windows machine, started if it is not running. null: the machine is not Windows.
  const openWindows = async (host) => {
    try { return await connectPipe(host); } catch (error) {
      if (!/^server-(no-p9|not-answering)$/.test(error.message)) throw error;
      live();
      const start = () => startWindows(host, ssh, job.signal);
      const started = await start().catch(() => { live(); return start(); }); // one lost connection does not end the link
      live();
      if (started === 'none') throw stop('failed', 'no-p9-there');
      // Its task runs only while its user is signed in there. Nothing there tells P9 that nobody is, so the message names that rule.
      // One that ran already has its user signed in: no answer then has another reason, such as a login as someone else.
      const silent = stop('failed', 'windows-not-running');
      if (started === 'failed') throw silent;
      return connectSoon(host, connectPipe, windowsMs).catch((late) => { // PowerShell's own start there can take 20 s
        live();
        throw started === 'ok' && /^server-(no-p9|not-answering)$/.test(late.message) ? silent : late;
      });
    }
  };
  // The full P9, running all the time: a machine is linked so that it can be reached later.
  const install = async (host) => {
    const system = await new Promise((resolve) => sshCall(execFile, ssh, host, [...sshOptions(), host, 'uname -s'], { timeout: 20_000, signal: job.signal }, (error, out) => resolve(!error ? String(out).trim() : sshFailed(error) ? null : '')));
    live();
    // ssh's own exit code is 255: the connection failed. Any other is the machine's answer, which has no uname.
    if (system === null) throw new Error('ssh-failed');
    // A Unix shell on Windows (Git's, Cygwin) answers uname, and has no P9 of its own.
    const windows = /^(MINGW|MSYS|CYGWIN)/.test(system) ? await openWindows(host) : null;
    live(); // a cancelled read says nothing, as a machine with no P9 does
    if (windows) return windows;
    // A Mac's P9 was looked for and started already where it could be. It can be another account's, which this login does not see.
    if (system === 'Darwin') {
      const { user } = await sshTarget(host, ssh);
      live();
      throw stop('failed', 'mac-not-found', { user: user || undefined });
    }
    if (system !== 'Linux') throw stop('failed', 'no-p9-there');
    set({ phase: 'installing' });
    const done = await installRemote({ host, ssh, version, keep: true, archive: packaged ? null : sourceArchive(root),
      tell: (event) => { if (event.phase === 'running') set({ phase: 'installing', line: String(event.line ?? '').slice(0, 200) }); } });
    if (done.phase === 'admin') throw stop('step', 'needs-admin', { where: 'there', need: done.need, command: done.command && 'sudo ' + done.command });
    if (done.phase !== 'done') throw stop('failed', done.phase === 'already-there' ? 'already-there' : 'install-failed', { why: done.error, tail: done.tail, need: done.need, server: done.server });
    return connectSoon(host);
  };
  const open = async (host, password) => {
    const first = () => connect(host).catch(async (error) => {
      // cmd and PowerShell can't run the read a Unix shell gets.
      const windows = error.answered ? await openWindows(host) : null;
      if (windows) return windows;
      if (!/^server-(no-p9|not-answering)$/.test(error.message)) throw error;
      live();
      const started = await startServer(host, ssh, job.signal);
      live();
      if (started === 'ok') return connectSoon(host);
      if (started === 'none' || started === 'mac') return install(host); // which stops on a Mac, with whose P9 was looked for
      throw new Error('server-not-answering');
    });
    try { return await first(); } catch (error) {
      if (error.message !== 'ssh-login-needed' && !error.noPassword) throw error;
      // user: the name ssh logs in as, so the window can show it.
      const user = error.noPassword || !password ? (await sshTarget(host, ssh)).user || undefined : undefined;
      live();
      if (error.noPassword) throw stop('failed', 'ssh-refused', { user });
      if (!password) throw stop('password', 'ssh-login-needed', { user });
      await login(host, password);
      return first();
    }
  };
  // The other machine's P9 is from before linking over ssh. update: the person pressed Update there.
  const updated = async (tunnel, host) => {
    set({ phase: 'updating' });
    const done = await updateServer({ state: tunnel.state, check: tunnel.check, version, checkout, host, live: () => !job.signal.aborted,
      reinstall: tunnel.slim ? () => true : null,
      tell: (event) => set({ phase: 'updating', turns: Number(event.turns) || undefined }) });
    // left: the update had started there, and goes on without this P9.
    if (job.signal.aborted) throw stop('cancelled', 'cancelled', { updating: done?.phase === 'left' });
    if (done?.phase === 'reinstall') { await tunnel.close(); return install(host); }
    if (done?.phase !== 'done') throw stop('failed', 'update-failed', { why: text(done?.error) ?? done?.phase });
    await tunnel.close();
    return connectSoon(host);
  };

  async function run(host, password, update, joins) {
    let tunnel = null, unlinked = false, asked = null;
    // On Windows every call is its own ssh login and PowerShell start.
    const there = async (method, route, body, timeout = tunnel.windows ? WINDOWS_MS : undefined) => {
      // The tunnel's folder is removed when its ssh ends (remote.mjs), so a file missing there is the connection lost, not a file this machine lacks.
      const answer = await daemonRequest(tunnel.state, method, route, body, randomUUID(), timeout).catch((error) => { throw error?.code === 'ENOENT' ? new Error('dropped') : error; });
      if (answer.status === 401) throw new Error('server-not-answering');
      return answer;
    };
    try {
      tunnel = await open(host, password);
      // A P9 from before linking over ssh has no such route. Asked first, so nothing there or here has changed by then.
      const old = async () => (await there('GET', '/machines/links/ssh')).status === 404;
      let dated = await old();
      if (dated && update && !tunnel.windows) { tunnel = await updated(tunnel, host); dated = await old(); }
      const addressed = await there('GET', '/machines/address'), known = await there('GET', '/machine'), peer = known.body, self = machine.read();
      if (peer?.id && peer.id === self.id) throw stop('failed', 'self-link');
      if (typeof peer?.name === 'string') state.name = text(peer.name, 64);
      if (dated || known.status === 404) throw stop('old', 'too-old', { version: text(peer?.version, 64), slim: tunnel.slim || undefined, by: tunnel.windows ? 'hand' : undefined });
      if (addressed.status !== 200 || typeof peer?.id !== 'string') throw stop('failed', 'address-failed', { where: 'there' });
      live();

      set({ phase: 'address' });
      const on = async (where, now, turnOn) => {
        const got = now.on && !now.error ? now : await turnOn();
        if (got.on && got.origin && !got.error) return got;
        const error = text(got.error, 64);
        throw stop(STEPS.has(error) ? 'step' : 'failed', error ?? 'address-failed', { where, link: text(got.link), command: text(got.command) });
      };
      const theirs = await on('there', addressed.body, async () => (await there('POST', '/machines/address', { on: true }, ADDRESS_MS)).body ?? {});
      const mine = await on('here', await address.state(), () => address.on());

      set({ phase: 'linking' });
      const here = () => links.list().links.find((link) => link.machineId === peer.id);
      const listed = (await there('GET', '/machines/links')).body, back = () => '/machines/links/' + self.id + '/unlink';
      const [ours, other] = [here(), listed?.links?.find((link) => link.machineId === self.id)];
      const done = { phase: 'done', machineId: peer.id, temporary: Boolean(theirs.temporary) };
      if (ours?.origin === theirs.origin && other?.origin === mine.origin) return done;
      // The machine ssh reached says it is one that is linked already, at another address. A copy of that one's disk says so
      // too, so its link is neither ended nor replaced. A real move comes with the next sync (machine-links.mjs moved).
      if (ours && ours.origin !== theirs.origin) throw stop('failed', 'linked-elsewhere', { address: ours.origin ?? undefined });
      // Half a link, or one to an address this machine no longer has: both sides end it before the new one. That side first,
      // or it takes no request; this side's only once the machine at that address is known to be the one ssh reached.
      if (other) { unlinked = true; await there('POST', back()); }
      // Requests waiting there that carry this machine's id: ones it left earlier. Others are never touched, here or below.
      for (const request of listed?.requests ?? []) if (request.machineId === self.id) await there('POST', '/machines/links/requests/' + request.id + '/refuse');

      // A new address answers only once Tailscale has its certificate.
      for (const end = Date.now() + REACH_MS; ;) {
        asked = await links.startRequest(theirs.origin);
        if (!['peer-unreachable', 'name-not-found'].includes(asked.error) || Date.now() > end || ending.signal.aborted) break;
        await sleep(RETRY_MS);
      }
      // already-linked: that side's link has just been ended, so the machine at the address is another one.
      if (asked.status !== 201) throw stop('failed', asked.error === 'already-linked' ? 'other-machine' : asked.error ?? 'link-failed', asked.error ? {} : { code: 'status-' + asked.status });
      // Whoever answered at that address chose the id, and has seen the request. So what is approved is read through ssh, and
      // must be the request sent from here in full: this machine, its address and the hash of its secret. Anything else there
      // is another machine's: neither approved nor refused.
      const waiting = (await there('GET', '/machines/links')).body?.requests?.find((each) => each.id === asked.requestId);
      if (asked.peerMachineId !== peer.id || waiting?.machineId !== self.id || waiting.origin !== mine.origin || waiting.claimHash !== asked.claimHash) throw stop('failed', 'other-machine');
      if (here()) { unlinked = true; await links.removeLink(peer.id, undefined, false); }
      const request = '/machines/links/requests/' + asked.requestId;
      try {
        if ((await there('POST', request + '/approve', joins.length ? { with: joins } : undefined)).status !== 200) throw stop('failed', 'approve-failed', { failedAt: 'approving' });
        const finished = await links.finishRequest(asked.requestId);
        if (finished.status !== 200) throw stop('failed', finished.error ?? 'link-failed', { failedAt: 'completing', code: finished.error ? undefined : 'status-' + finished.status });
      } catch (error) {
        // Both sides hold a link or neither does. A request that was used is not there to refuse, and nothing to unlink is fine.
        await there('POST', request + '/refuse').catch(() => {});
        await there('POST', back()).catch(() => {});
        if (here()) await links.removeLink(peer.id, undefined, false);
        throw error;
      }
      return done;
    } catch (error) {
      if (asked?.requestId) links.forgetRequest(asked.requestId);
      // What the person had before is gone, so the screen says so.
      throw Object.assign(error, { unlinked });
    } finally {
      await tunnel?.close().catch(() => {});
    }
  }

  return {
    // ago: how long ago the job ended, so a page opened later leaves an old one out.
    state: () => ({ status: 200, ...state, ...(running || !ended ? {} : { ago: Date.now() - ended }) }),
    // body: { ssh, password?, update?, with? }, with: the linked machines the user saw named, which the new one joins too.
    // Answers at once; the job goes on and state() tells how far it is.
    start(body) {
      const { ssh: host, password, update, with: joins, ...extra } = body && typeof body === 'object' && !Array.isArray(body) ? body : {};
      if (Object.keys(extra).length || typeof host !== 'string' || !HOST.test(host) || host.split('@').length > 2 || (password !== undefined && !PASSWORD(password))
          || (update !== undefined && update !== true) || (joins !== undefined && !Array.isArray(joins))) return { status: 400, error: 'request-refused' };
      if (running) return { status: 409, error: 'link-running', host: state.host };
      state = { id: randomUUID(), host, phase: 'connecting' };
      job = new AbortController();
      useKey(ownKey());
      // The end is said once everything is closed, in the same step that lets the next job start.
      running = run(host, password, update === true, ids(joins)).catch((error) => {
        const unlinked = error.unlinked || undefined;
        if (error.stop) return { failedAt: state.phase, ...error.stop, unlinked };
        if (job.signal.aborted) return { phase: 'cancelled' };
        const known = /^(ssh|server)-[a-z0-9-]+$/.test(error.message);
        const code = String(error.code ?? error.message);
        // call: which system call a system error came from (open, spawn, connect), its first word only: the rest can be a path or a name.
        if (!known) console.error(JSON.stringify({ event: 'P9_LINK_FAILED', phase: state.phase, code: code.slice(0, 80), call: text(error.syscall, 40)?.split(' ')[0] }));
        // The card shows the code only when it is one short word (ENOENT, timeout): raw text can hold a path, a name or an address.
        return { phase: 'failed', failedAt: state.phase, error: known ? error.message : 'link-failed', code: known ? undefined : CODE.test(code) ? code : 'unknown', knownHosts: error.knownHosts ?? undefined, unlinked };
      }).then((end) => { set(end); ended = Date.now(); running = null; forgetPassword(host); });
      return { status: 202, ...state };
    },
    // Only while it connects or waits for an update there: an install is not left half done, and the rest takes seconds.
    cancel() {
      if (!running || !['connecting', 'updating'].includes(state.phase)) return { status: 409, error: 'nothing-to-cancel' };
      job.abort();
      return { status: 202, ...state };
    },
    close() { ending.abort(); job.abort(); },
  };
}
