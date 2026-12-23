// This machine's own tailscale: the one place P9 runs it (address.mjs asks through here too).
import { execFile } from 'node:child_process';
import { childEnv } from './child-env.mjs';
import { toolPath } from './update.mjs';

export const DOWNLOAD = 'https://tailscale.com/download';
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const SUFFIX = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`);

// Fixed arguments, no shell, the allow-list environment and a time cap. Never throws: the error comes with what it printed.
export const tailscale = (args, timeout = 3000) => new Promise((resolve) => {
  const child = execFile('tailscale', args, { timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true, env: { ...childEnv(), PATH: toolPath() } },
    (error, stdout, stderr) => resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
  child.stdin?.on('error', () => {}).end(); // a question it asks is answered with nothing, not waited on
});

const SYSTEMS = { linux: 'linux', windows: 'windows', macos: 'macos' };
const DNS_NAME = new RegExp(`^(${LABEL})\\.(?:${LABEL}\\.)+${LABEL}$`);
const OLDER_MS = 30 * 24 * 3600_000;
const lower = (name) => String(name ?? '').replace(/\.$/, '').toLowerCase();

// The person's own computers on the tailnet, as `tailscale status` (it only reads) lists them, and the tailnet's MagicDNS suffix.
// Their own: the same tailnet user as this machine and no tag, so nobody else's machine and no phone is offered. older: not
// seen for 30 days. host is what ssh gets: the short name when ~/.ssh/config has it (its user, port and key then apply), else
// the full name. error: why there is no list. suffix is null when what tailscale says is not a DNS name.
export const tailnet = async ({ hosts = [], now = Date.now() } = {}) => {
  const { error, stdout } = await tailscale(['status', '--json']);
  if (error) return { suffix: null, machines: [], ...(error.code === 'ENOENT' ? { error: 'no-tailscale', link: DOWNLOAD } : { error: 'tailscale-off' }) };
  let status;
  try { status = JSON.parse(stdout) ?? {}; } catch { return { suffix: null, machines: [], error: 'tailscale-off' }; }
  const suffix = lower(status.MagicDNSSuffix || status.Self?.DNSName?.replace(/^[^.]*\./, ''));
  const machines = Object.values(status.Peer ?? {}).flatMap((peer) => {
    const address = lower(peer?.DNSName), name = DNS_NAME.exec(address)?.[1], os = SYSTEMS[lower(peer?.OS)];
    if (!name || !os || peer.UserID !== status.Self?.UserID || peer.Tags?.length) return [];
    const online = peer.Online === true;
    return [{ name, address, host: hosts.find((host) => host.toLowerCase() === name) ?? address, os, online, older: !online && !(now - Date.parse(peer.LastSeen) < OLDER_MS) }];
  }).sort((a, b) => Number(b.online) - Number(a.online) || a.name.localeCompare(b.name));
  return { suffix: SUFFIX.test(suffix) ? suffix : null, machines, ...(status.BackendState && status.BackendState !== 'Running' ? { error: 'tailscale-off' } : {}) };
};
