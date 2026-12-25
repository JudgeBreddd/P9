// This machine's own tailscale: the one place P9 runs it (address.mjs asks through here too).
import { execFile } from 'node:child_process';
import { request } from 'node:https';
import { isIP } from 'node:net';
import { Readable } from 'node:stream';
import { childEnv } from './child-env.mjs';
import { toolPath } from './update.mjs';

export const DOWNLOAD = 'https://tailscale.com/download';
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const SUFFIX = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`);

// Fixed arguments, no shell, the allow-list environment and a time cap. Never throws: the error comes with what it printed.
const ran = (file, args, timeout, macApp = false) => new Promise((resolve) => {
  const child = execFile(file, args, { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...childEnv(), PATH: toolPath(), ...(macApp ? { TAILSCALE_BE_CLI: '1' } : {}) } },
    (error, stdout, stderr) => resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
  child.stdin?.on('error', () => {}).end(); // a question it asks is answered with nothing, not waited on
});
// Tailscale's Mac app puts no `tailscale` on PATH unless asked to: its own program is the command too, told so by the variable
// (from a background service it would open its window instead, and never answer).
const MAC_APP = process.platform === 'darwin' ? '/Applications/Tailscale.app/Contents/MacOS/Tailscale' : null;
export const tailscale = async (args, timeout = 3000, app = MAC_APP) => {
  const said = await ran('tailscale', args, timeout);
  return app && said.error?.code === 'ENOENT' ? ran(app, args, timeout, true) : said;
};

const SYSTEMS = { linux: 'linux', windows: 'windows', macos: 'macos' };
const DNS_NAME = new RegExp(`^(${LABEL})\\.(?:${LABEL}\\.)+${LABEL}$`);
const OLDER_MS = 30 * 24 * 3600_000;
const lower = (name) => String(name ?? '').replace(/\.$/, '').toLowerCase();
const suffixOf = (status) => lower(status.MagicDNSSuffix || status.Self?.DNSName?.replace(/^[^.]*\./, ''));

// The person's own computers on the tailnet, as `tailscale status` (it only reads) lists them, and the tailnet's MagicDNS suffix.
// Their own: the same tailnet user as this machine and no tag, so nobody else's machine and no phone is offered. older: not
// seen for 30 days. host is what ssh gets: the short name when ~/.ssh/config has it (its user, port and key then apply), else
// the full name. error: why there is no list. suffix is null when what tailscale says is not a DNS name.
export const tailnet = async ({ hosts = [], now = Date.now() } = {}) => {
  const { error, stdout } = await tailscale(['status', '--json']);
  if (error) return { suffix: null, machines: [], ...(error.code === 'ENOENT' ? { error: 'no-tailscale', link: DOWNLOAD } : { error: 'tailscale-off' }) };
  let status;
  try { status = JSON.parse(stdout) ?? {}; } catch { return { suffix: null, machines: [], error: 'tailscale-off' }; }
  const suffix = suffixOf(status);
  const machines = Object.values(status.Peer ?? {}).flatMap((peer) => {
    const address = lower(peer?.DNSName), name = DNS_NAME.exec(address)?.[1], os = SYSTEMS[lower(peer?.OS)];
    if (!name || !os || peer.UserID !== status.Self?.UserID || peer.Tags?.length) return [];
    const online = peer.Online === true;
    return [{ name, address, host: hosts.find((host) => host.toLowerCase() === name) ?? address, os, online, older: !online && !(now - Date.parse(peer.LastSeen) < OLDER_MS) }];
  }).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return { suffix: SUFFIX.test(suffix) ? suffix : null, machines, ...(status.BackendState && status.BackendState !== 'Running' ? { error: 'tailscale-off' } : {}) };
};

// Where tailscale says a machine on this tailnet is, or null. A machine shared in from another tailnet has another suffix.
const tailnetAddress = async (host) => {
  const { error, stdout } = await tailscale(['status', '--json'], 1500);
  let status;
  try { status = error ? {} : JSON.parse(stdout) ?? {}; } catch { status = {}; }
  const suffix = suffixOf(status);
  if (!suffix || !host.endsWith('.' + suffix) || (status.BackendState && status.BackendState !== 'Running')) return null;
  const peer = Object.values(status.Peer ?? {}).find((each) => lower(each?.DNSName) === host);
  return peer?.TailscaleIPs?.find((ip) => isIP(ip)) ?? null;
};

// Cache misses briefly so hosts outside this tailnet do not start a status process for every call.
const known = new Map();
const addressOf = (host) => {
  let kept = known.get(host);
  if (!kept || kept.until < Date.now()) {
    kept = { until: Date.now() + 30_000, ip: tailnetAddress(host) };
    known.set(host, kept);
    kept.ip.then((ip) => {
      if (!ip) setTimeout(() => {
        if (known.get(host) === kept) known.delete(host);
      }, 5000).unref();
    }, () => known.delete(host));
  }
  return kept.ip;
};

// The same call at that address. The certificate is checked against the name, as fetch does; a redirect is refused.
const fetchAt = (address, url, { method, headers, body, signal }) => new Promise((resolve, reject) => {
  const req = request({
    host: address, servername: url.hostname, port: Number(url.port) || 443, path: url.pathname + url.search, method, signal,
    headers: { ...headers, host: url.host, ...(body === undefined ? {} : { 'content-length': Buffer.byteLength(body) }) },
  }, (res) => {
    try {
      if (res.statusCode >= 300 && res.statusCode < 400) throw new Error('redirected');
      const got = new Headers();
      for (const [name, value] of Object.entries(res.headersDistinct)) for (const each of value) got.append(name, each);
      const empty = [204, 205].includes(res.statusCode);
      if (empty) res.resume();
      resolve(new Response(empty ? null : Readable.toWeb(res), { status: res.statusCode, headers: got }));
    } catch (error) { req.destroy(); reject(error); } // a status Response does not take (999) too: thrown here, it would end the daemon
  });
  req.on('error', reject);
  req.end(body);
});

// A known peer can also have a public Funnel address in DNS. Use its tailnet address for P9's private HTTPS calls.
export const tailnetFetch = async (address, init) => {
  const url = new URL(address);
  const host = lower(url.hostname);
  if (url.protocol === 'https:' && DNS_NAME.test(host) && !isIP(host)) {
    const ip = await addressOf(host);
    if (ip) return fetchAt(ip, url, init).catch((error) => { known.delete(host); throw error; });
  }
  try { return await fetch(address, init); } catch (error) {
    if (url.protocol === 'https:' && ['ENOTFOUND', 'EAI_AGAIN'].includes(error?.cause?.code)) {
      throw new Error('name-not-found', { cause: error });
    }
    throw error;
  }
};
