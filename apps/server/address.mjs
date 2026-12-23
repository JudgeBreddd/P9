// This machine's private https address (SECURITY.md § Phase 10 remote access): the phone listener on 127.0.0.1 and the one
// `tailscale serve` entry in front of it, turned on and off from the desktop while the daemon runs. The start-up flags
// (--remote-port, --remote-origin) are an address set up by hand: they win, and nothing here changes it.
import net from 'node:net';
import { tailnetRpId } from '../../packages/protocol/machine.mjs';
import { tailscale } from './tailnet.mjs';

export const PHONE_PORT = 8743;
// 443 first, then ports people rarely use. Never one that `tailscale funnel` has opened: that is the public internet.
const HTTPS_PORTS = [443, 8443, 9443, 10443];
const PREF = 'phone-address';
const CERTIFICATES = 'https://login.tailscale.com/admin/dns';
const DOWNLOAD = 'https://tailscale.com/download';
const OPERATOR = 'sudo tailscale set --operator=$USER';

// The phone listener's port and address, from the flags or from here: one rule. The port is loopback only; the origin pins
// the passkey RP ID and the Host header (https, or http://localhost for tests).
export function remoteOptions(portText, originText) {
  const port = Number(portText), origin = new URL(originText ?? 'invalid:');
  if (!Number.isInteger(port) || port < 1024 || port > 65535 || origin.origin !== originText
      || !(origin.protocol === 'https:' || (origin.protocol === 'http:' && (origin.hostname === 'localhost' || origin.hostname.endsWith('.localhost'))))) throw new Error('invalid-remote-options');
  const rpID = tailnetRpId(origin.hostname);
  return { port, origin: origin.origin, rpID, legacyRpID: rpID !== origin.hostname ? origin.hostname : null, host: origin.host };
}

const refusal = (error, extra = {}) => Object.assign(new Error(error), { refusal: { error, ...extra } });
const httpsPort = (origin) => Number(new URL(origin).port || 443);
const originFor = (host, port) => 'https://' + host + (port === 443 ? '' : ':' + port);
const offArgs = (origin) => ['serve', '--https=' + httpsPort(origin), '--set-path=/', 'off'];

const listen = (server, port) => new Promise((resolve, reject) => {
  server.once('error', reject);
  server.listen(port, '127.0.0.1', () => { server.off('error', reject); resolve(server.address().port); });
});
// A port this daemon can take now: the wanted one, else any free one.
const freePort = async (wanted) => {
  for (const port of [wanted, 0]) {
    const probe = net.createServer();
    try { const got = await listen(probe, port); await new Promise((resolve) => probe.close(resolve)); return got; } catch { /* taken: any other */ }
  }
  throw refusal('no-port');
};
// Whether a program on this machine already answers on this port at its tailnet address (a web server on 0.0.0.0:443):
// tailscale's own list does not name it, and an entry there would hide it from the tailnet or never open.
const answers = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port });
  const done = (value) => { socket.destroy(); resolve(value); };
  socket.setTimeout(1000, () => done(false));
  socket.once('connect', () => done(true)).once('error', () => done(false));
});

// Tailscale's serve config, read into: what `/` on an https port of this machine leads to, and the ports in use or public.
export function readServe(config, host) {
  const parts = [config, ...Object.values(config?.Foreground ?? {})].filter(Boolean);
  const portOf = (key) => Number(String(key).slice(String(key).lastIndexOf(':') + 1));
  const used = new Set(parts.flatMap((part) => [...Object.keys(part.TCP ?? {}), ...Object.keys(part.Web ?? {})].map(portOf)));
  const open = new Set(parts.flatMap((part) => Object.entries(part.AllowFunnel ?? {}).filter(([, on]) => on).map(([key]) => portOf(key))));
  const local = (port) => {
    const match = /^http:\/\/(?:127\.0\.0\.1|localhost):(\d+)\/?$/.exec(config?.Web?.[host + ':' + port]?.Handlers?.['/']?.Proxy ?? '');
    return match ? Number(match[1]) : null;
  };
  return { used, open, local };
}

// db: the prefs table (machine.mjs). flags: the start-up address, or null. open(options) makes the phone listener, close()
// ends it with every connection on it.
export function createAddress({ db, flags = null, open, close, changed = () => {}, idles = () => false, run = tailscale, platform = process.platform }) {
  const read = () => {
    try { return JSON.parse(db.prepare('SELECT value FROM prefs WHERE key = ?').get(PREF)?.value ?? 'null') ?? {}; } catch { return {}; }
  };
  const save = (value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(PREF, JSON.stringify(value));
  let live = null; // { port, origin } while the listener this file opened is up

  const json = async (args) => {
    const { error, stdout } = await run(args);
    if (error?.code === 'ENOENT') throw refusal('no-tailscale', { link: DOWNLOAD });
    if (error) throw refusal('tailscale-off');
    try { return JSON.parse(stdout) ?? {}; } catch { throw refusal('tailscale-off'); }
  };
  const node = async () => {
    const status = await json(['status', '--peers=false', '--json']);
    const host = String(status.Self?.DNSName ?? '').replace(/\.$/, '').toLowerCase();
    if (status.BackendState !== 'Running' || !/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host)) throw refusal('tailscale-off');
    return { host, address: status.Self.TailscaleIPs?.[0] ?? null, certificates: (status.CertDomains ?? []).includes(host) };
  };
  const serve = async (host) => readServe(await json(['serve', 'status', '--json']), host);
  // P9's own entry, still as P9 left it: saved as added here, and `/` there still leads to the port saved with it.
  const owns = (saved, config) => Boolean(saved.added && saved.origin && config.local(httpsPort(saved.origin)) === saved.port);

  const start = async (options) => {
    const server = open(options);
    try { await listen(server, options.port); } catch (error) { close(); throw error; }
    server.on('error', () => { /* a later socket error is that connection's, never the daemon's end */ });
    live = { port: options.port, origin: options.origin };
  };
  const stop = () => { if (live) { live = null; close(); } };

  const add = async (origin, port) => {
    const { error, stdout, stderr } = await run(['serve', '--bg', '--https=' + httpsPort(origin), 'http://127.0.0.1:' + port], 15000);
    const said = `${stdout}\n${stderr}`;
    // The entry itself decides, not the exit code: tailscale exits 0 when it only prints the page that turns https on.
    if ((await serve(new URL(origin).hostname)).local(httpsPort(origin)) === port) return;
    if (/access denied/i.test(said)) throw platform === 'linux' ? refusal('no-operator', { command: OPERATOR }) : refusal('serve-denied');
    if (/https:\/\/login\.tailscale\.com\//.test(said)) throw refusal('no-certificates', { link: CERTIFICATES });
    console.error(JSON.stringify({ event: 'P9_ADDRESS_SERVE_FAILED', code: String(error?.code ?? 'no-entry').slice(0, 40) }));
    throw refusal('serve-failed');
  };
  // Takes P9's own entry out, and only that: one that is gone or now leads elsewhere is someone else's.
  const remove = async (saved) => {
    const host = new URL(saved.origin).hostname;
    if (!owns(saved, await serve(host))) return;
    await run(offArgs(saved.origin), 15000);
    if (owns(saved, await serve(host))) throw refusal('serve-failed');
  };

  const turnOn = async () => {
    const self = await node();
    if (!self.certificates) throw refusal('no-certificates', { link: CERTIFICATES });
    const saved = read();
    // Tailscale lists an entry under the name the machine had when it was made, so P9's own is looked for under that name.
    const named = saved.origin ? new URL(saved.origin).hostname : self.host;
    let config = await serve(self.host), mine = owns(saved, named === self.host ? config : await serve(named));
    // P9's entry under a name this machine no longer has, or on a port since opened to the internet: out, and picked again.
    if (mine && (named !== self.host || config.open.has(httpsPort(saved.origin)))) {
      stop();
      // Tailscale may no longer take out an entry under an old name: nothing reaches that name, so it does not stop the new one.
      try { await remove(saved); } catch (error) { if (!error.refusal || named === self.host) throw error; }
      config = await serve(self.host); mine = false;
    }
    const wanted = saved.port ?? PHONE_PORT;
    const port = live ? live.port : await freePort(wanted);
    // An entry someone else made that already leads to P9's port is used as it is, and never removed.
    const byHand = mine ? null : [...config.used].find((https) => !config.open.has(https) && config.local(https) === port);
    let https = mine ? httpsPort(saved.origin) : byHand ?? null;
    for (const candidate of https === null ? HTTPS_PORTS : []) {
      if (config.used.has(candidate) || config.open.has(candidate) || (self.address && await answers(self.address, candidate))) continue;
      https = candidate; break;
    }
    if (https === null) throw refusal('no-port');
    const origin = originFor(self.host, https), added = !byHand;
    if (live && live.origin !== origin) stop();
    // Saved before tailscale is asked, so an end in between still knows the entry is P9's. The listener is up before the entry
    // is, so the address never leads to a port another program holds.
    save({ on: true, port, origin, added });
    try {
      if (!live) await start(remoteOptions(port, origin));
      if (added && !(mine && saved.port === port)) await add(origin, port);
    } catch (error) {
      stop();
      // What tailscale really has now decides what is P9's to take out later: the new entry, the one from before, or none, so
      // one the owner then adds by hand is never taken for P9's. When it cannot be read, P9's stays P9's.
      const leads = added ? await serve(self.host).then((now) => now.local(https), () => port) : null;
      const left = leads === port ? { port, origin, added } : mine && leads === saved.port ? saved : { port };
      // An address that was on stays wanted: the next start tries again.
      save({ ...left, on: Boolean(saved.on) });
      throw error;
    }
    changed();
  };
  const turnOff = async () => {
    const saved = read();
    // The listener first: it is what lets a phone in, whatever tailscale then answers.
    stop();
    save({ ...saved, on: false });
    if (!saved.added || !saved.origin) return;
    // An entry tailscale keeps leads to a closed port; state() says so (left), and turning on again uses it.
    try { await remove(saved); } catch (error) { if (error.refusal) return; throw error; }
    save({ on: false, port: saved.port });
  };

  // What the Settings row shows. left: P9's own entry tailscale would not take out, with the command that does.
  // temporary: this daemon stops once nobody uses it (--idle-exit), and the address with it.
  const state = async () => {
    if (flags) return { on: true, origin: flags.origin, by: 'flags' };
    const saved = read(), on = Boolean(live);
    const base = { on, origin: live?.origin ?? null, by: on ? (saved.added ? 'p9' : 'hand') : null, ...(on && idles() ? { temporary: true } : {}) };
    if (saved.on && !on) return { ...base, error: 'not-reopened' };
    if (!saved.origin || (!on && !saved.added)) return base;
    try {
      const host = new URL(saved.origin).hostname;
      if ((await node()).host !== host) return on ? { ...base, error: 'renamed' } : base;
      const config = await serve(host);
      if (on) return config.local(httpsPort(saved.origin)) === saved.port ? base : { ...base, error: 'entry-gone' };
      return owns(saved, config) ? { ...base, left: (platform === 'linux' ? 'sudo ' : '') + ['tailscale', ...offArgs(saved.origin)].join(' ') } : base;
    } catch (error) {
      if (!error.refusal) throw error;
      return on ? { ...base, ...error.refusal } : base;
    }
  };

  // One change at a time: two quick presses never both pick a port.
  let turn = Promise.resolve();
  const change = (work) => {
    const mine = turn.then(async () => {
      if (flags) return { status: 409, error: 'set-by-flags' };
      try { await work(); return { status: 200, ...(await state()) }; } catch (error) {
        if (!error.refusal) throw error;
        return { ...(await state()), ...error.refusal, status: 409 };
      }
    });
    turn = mine.catch(() => {});
    return mine;
  };

  return {
    // After a change that is under way, never half of it.
    state: () => turn.then(state),
    on: () => change(turnOn),
    off: () => change(turnOff),
    // The choice from before the restart. Tailscale keeps its own entry, so nothing is asked of it unless another program took
    // the port meanwhile. false: it should be on and is not (the daemon starts all the same).
    async reopen() {
      const saved = read();
      if (flags || !saved.on) return true;
      const done = await change(async () => {
        try { await start(remoteOptions(saved.port, saved.origin)); } catch { await turnOn(); }
      });
      return done.status === 200;
    },
  };
}
