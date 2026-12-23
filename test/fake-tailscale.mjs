// A stand-in `tailscale` for the private https address (address.mjs), first on a daemon's PATH. It keeps a serve config in
// serve.json as the real one does (`serve status --json` prints it), answers `status` from status.json, and logs each call.
// refuse holds what it says instead of changing anything: 'denied' (no operator) or 'enable' (HTTPS is off for the tailnet).
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

const PROGRAM = `
const fs = require('node:fs'), path = require('node:path'), dir = __dirname, args = process.argv.slice(2);
fs.appendFileSync(path.join(dir, 'args'), args.join(' ') + '\\n');
const at = (name) => path.join(dir, name), read = (name) => JSON.parse(fs.readFileSync(at(name), 'utf8'));
if (args[0] === 'status') { process.stdout.write(JSON.stringify(read('status.json'))); process.exit(0); }
if (args[0] !== 'serve') process.exit(2);
if (args[1] === 'status') { process.stdout.write(JSON.stringify(read('serve.json'))); process.exit(0); }
const refuse = fs.existsSync(at('refuse')) ? fs.readFileSync(at('refuse'), 'utf8') : '';
if (refuse === 'denied') { process.stderr.write('sending serve config: Access denied: serve config denied\\n'); process.exit(1); }
if (refuse === 'enable') { process.stdout.write('Serve is not enabled on your tailnet.\\nTo enable, visit:\\n  https://login.tailscale.com/f/serve?node=n1\\n'); process.exit(0); }
const config = read('serve.json'), port = args.find((a) => a.startsWith('--https=')).slice(8), key = read('status.json').Self.DNSName.replace(/\\.$/, '') + ':' + port;
if (args.at(-1) === 'off') {
  if (!args.includes('--set-path=/') || !config.Web?.[key]?.Handlers?.['/']) { process.stderr.write('error: handler does not exist\\n'); process.exit(1); }
  delete config.Web[key].Handlers['/'];
  if (!Object.keys(config.Web[key].Handlers).length) { delete config.Web[key]; delete config.TCP[port]; }
} else {
  (config.TCP ??= {})[port] = { HTTPS: true };
  ((config.Web ??= {})[key] ??= { Handlers: {} }).Handlers['/'] = { Proxy: args.at(-1) };
}
fs.writeFileSync(at('serve.json'), JSON.stringify(config));
`;

export const HOST = 'my-server.tail1234.ts.net';
export const STATUS = { BackendState: 'Running', MagicDNSSuffix: 'tail1234.ts.net', CertDomains: [HOST], Self: { DNSName: HOST + '.', TailscaleIPs: ['127.0.0.77'] } };

export async function fakeTailscale() {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-test-tailscale-'));
  await writeFile(path.join(dir, 'fake.cjs'), PROGRAM);
  await writeFile(path.join(dir, 'tailscale'), `#!/bin/sh\nexec '${process.execPath}' '${path.join(dir, 'fake.cjs')}' "$@"\n`, { mode: 0o755 });
  const put = (name) => (value) => writeFile(path.join(dir, name), JSON.stringify(value));
  const fake = {
    env: { PATH: dir + path.delimiter + process.env.PATH },
    status: put('status.json'), setServe: put('serve.json'),
    serve: async () => JSON.parse(await readFile(path.join(dir, 'serve.json'), 'utf8')),
    refuse: (how) => (how ? writeFile(path.join(dir, 'refuse'), how) : rm(path.join(dir, 'refuse'), { force: true })),
    // The calls that change something, since the last ask.
    changes: async () => {
      const lines = (await readFile(path.join(dir, 'args'), 'utf8').catch(() => '')).split('\n');
      await writeFile(path.join(dir, 'args'), '');
      return lines.filter((line) => line.startsWith('serve --'));
    },
  };
  await fake.status(STATUS); await fake.setServe({});
  return fake;
}
