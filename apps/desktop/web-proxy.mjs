// The way out for a web page's tab (web-page.mjs; SECURITY.md § Web pages): a SOCKS5 listener on 127.0.0.1, the only proxy of
// that tab's session. Chromium hands it names, not addresses, so the name is looked up here, once, and the connection goes
// to the very address that was checked: a name that changes where it leads has no second lookup to change. An address on
// this computer or its networks is refused, for the page and everything it loads.
// It carries nothing another program on this computer could not reach by itself, so it does not ask who connects.
import dns from 'node:dns';
import net from 'node:net';
import os from 'node:os';
import { reply, socksRequest, tie } from '../server/preview-sock.mjs';

// What is never a public site (IANA's special-purpose lists), 100.64/10 with it: Tailscale's.
const NEVER = new net.BlockList();
for (const range of ['0.0.0.0/8', '10.0.0.0/8', '100.64.0.0/10', '127.0.0.0/8', '169.254.0.0/16', '172.16.0.0/12', '192.0.0.0/24', '192.0.2.0/24',
  '192.88.99.0/24', '192.168.0.0/16', '198.18.0.0/15', '198.51.100.0/24', '203.0.113.0/24', '224.0.0.0/3']) NEVER.addSubnet(range.split('/')[0], Number(range.split('/')[1]), 'ipv4');
// In IPv6 only 2000::/3 is public; in it, these are not, or carry an IPv4 address inside (Teredo, 6to4).
const PUBLIC6 = new net.BlockList();
PUBLIC6.addSubnet('2000::', 3, 'ipv6');
for (const [at, bits] of [['2001::', 23], ['2001:db8::', 32], ['2002::', 16], ['3fff::', 20]]) NEVER.addSubnet(at, bits, 'ipv6');

/** Whether an address (no name) is a public one: not special, and not on a network this computer is on now. */
export function publicAddress(address) {
  const family = net.isIP(address);
  if (!family || address.includes('%')) return false;
  const type = 'ipv' + family;
  if (NEVER.check(address, type) || (family === 6 && !PUBLIC6.check(address, type))) return false;
  // A home's IPv6 addresses are public ones: the whole /48 around each of this computer's own is taken as home.
  const near = new net.BlockList();
  for (const own of Object.values(os.networkInterfaces()).flat()) {
    if (own.family === 'IPv6') { // ::1 and the like are refused above; ::/48 would take in every IPv4 address
      if (PUBLIC6.check(own.address.split('%')[0], 'ipv6')) near.addSubnet(own.address.split('%')[0], 48, 'ipv6');
    } else near.addSubnet(own.address, Number(own.cidr?.split('/')[1] ?? 32), 'ipv4');
  }
  return !near.check(address, type);
}
/** A name only a home or office network answers: refused before any lookup. */
export const homeName = (host) => { const h = host.toLowerCase().replace(/\.$/, ''); return !h.includes('.') || /\.(local|localhost|localdomain|lan|home|internal|intranet|private|corp|arpa|ts\.net)$/.test(h); };

// One connection a page asked for (ask, from socksRequest), joined to a public address or refused. hold(socket) keeps count
// of what is open; refused(host): it was refused because it leads home. Also a remote preview's other hosts (preview-ipc.mjs).
export async function goOut(client, ask, hold, refused = () => {}) {
  if (!ask.connect) return client.end(reply(7));
  const no = () => { refused(ask.host); client.end(reply(2)); };
  let to;
  if (net.isIP(ask.host)) to = [{ address: ask.host, family: net.isIP(ask.host) }];
  else if (homeName(ask.host)) return no();
  else to = await new Promise((resolve) => dns.lookup(ask.host, { all: true }, (error, list) => resolve(error ? [] : list)));
  if (client.destroyed) return;
  if (!to.length) return client.end(reply(4));
  if (!to.every((a) => publicAddress(a.address))) return no(); // one private answer among them is enough
  // host is only a word here: the addresses are the checked ones, and nothing is looked up again.
  const far = hold(net.connect({ host: 'checked.invalid', port: ask.port, autoSelectFamily: true, lookup: (_host, _options, done) => done(null, to) }));
  const cut = () => far.destroy();
  client.once('close', cut);
  const failed = () => client.end(reply(5));
  far.once('error', failed);
  far.once('connect', () => {
    far.off('error', failed); // from here on the bytes are the page's own
    client.off('close', cut);
    client.write(reply(0));
    if (ask.rest.length) far.write(ask.rest);
    client.pipe(far).pipe(client); tie(client, far); tie(far, client);
  });
}

export function webProxy(refused) {
  const open = new Set();
  const hold = (s) => { open.add(s); s.on('close', () => open.delete(s)); return s; };
  const listener = net.createServer(async (client) => {
    hold(client).on('error', () => {});
    const ask = await socksRequest(client);
    if (!ask) return client.destroy();
    await goOut(client, ask, hold, refused);
  });
  const close = () => { listener.close(); for (const s of open) s.destroy(); };
  return new Promise((resolve, reject) => {
    listener.once('error', reject).listen(0, '127.0.0.1', () => { listener.off('error', reject); resolve({ port: listener.address().port, close }); });
  });
}

// A proxy that is not there: nothing listens on the broadcast address. This computer's own addresses are asked of it too.
const NOWHERE = { proxyRules: 'socks5://255.255.255.255:1', proxyBypassRules: '<-loopback>' };

/** The end of a page's session (its view already closed): cleared, which stops its service workers, then sent to NOWHERE, and
 *  only then its proxy closes: the proxy outlives everything that asks through it, and refuses what it always refuses. A clear
 *  that never ends or a worker that never stops is waited for no longer than the limit (ms), so the proxy always closes. */
export async function endSession(s, proxy, limit = 5000) {
  const workers = s.serviceWorkers; let cleared = false, end;
  const ended = new Promise((resolve) => { end = resolve; }), timer = setTimeout(end, limit);
  const check = () => { if (cleared && !Object.keys(workers.getAllRunning()).length) end(); };
  workers.on('running-status-changed', check);
  (async () => { await s.clearStorageData(); })().catch(() => {}).then(() => { cleared = true; check(); });
  await ended; clearTimeout(timer); workers.off('running-status-changed', check);
  // The cut is for requests that already wait: they would still go to the proxy before.
  const cut = async () => { await s.setProxy(NOWHERE); await s.closeAllConnections(); };
  await Promise.race([cut().catch(() => {}), new Promise((resolve) => setTimeout(resolve, 1000))]);
  proxy?.close();
}
