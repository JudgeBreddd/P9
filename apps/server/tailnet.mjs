// This machine's own tailscale: the one place P9 runs it (address.mjs asks through here too).
import { execFile } from 'node:child_process';
import { childEnv } from './child-env.mjs';
import { toolPath } from './update.mjs';

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const SUFFIX = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`);

// Fixed arguments, no shell, the allow-list environment and a time cap. Never throws: the error comes with what it printed.
export const tailscale = (args, timeout = 3000) => new Promise((resolve) => {
  const child = execFile('tailscale', args, { timeout, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...childEnv(), PATH: toolPath() } },
    (error, stdout, stderr) => resolve({ error, stdout: String(stdout ?? ''), stderr: String(stderr ?? '') }));
  child.stdin?.on('error', () => {}).end(); // a question it asks is answered with nothing, not waited on
});

// The tailnet's MagicDNS suffix, as tailscale tells it (`status` only reads). null when there is no tailscale, it does not
// answer in time, or what it says is not a DNS name.
export const tailnetSuffix = async () => {
  const { error, stdout } = await tailscale(['status', '--peers=false', '--json']);
  if (error) return null;
  try {
    const status = JSON.parse(stdout);
    const name = String(status.MagicDNSSuffix || status.Self?.DNSName?.replace(/^[^.]*\./, '') || '').replace(/\.$/, '').toLowerCase();
    return SUFFIX.test(name) ? name : null;
  } catch { return null; }
};
