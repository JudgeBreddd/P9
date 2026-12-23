// The tailnet's MagicDNS suffix, as this machine's own tailscale tells it (`status` only reads). null when there is no
// tailscale, it does not answer in time, or what it says is not a DNS name.
import { execFile } from 'node:child_process';
import { childEnv } from './child-env.mjs';
import { toolPath } from './update.mjs';

const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const SUFFIX = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`);

export const tailnetSuffix = () => new Promise((resolve) => {
  execFile('tailscale', ['status', '--peers=false', '--json'],
    { timeout: 3000, maxBuffer: 1024 * 1024, windowsHide: true, env: { ...childEnv(), PATH: toolPath() } }, (error, stdout) => {
      try {
        if (error) throw error;
        const status = JSON.parse(stdout);
        const name = String(status.MagicDNSSuffix || status.Self?.DNSName?.replace(/^[^.]*\./, '') || '').replace(/\.$/, '').toLowerCase();
        resolve(SUFFIX.test(name) ? name : null);
      } catch { resolve(null); }
    });
});
