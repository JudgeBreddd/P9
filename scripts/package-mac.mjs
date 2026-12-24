import { createHash } from 'node:crypto';
import { copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { REPO } from '../apps/server/anymouse.mjs';
import { bundleDaemon } from './bundle-daemon.mjs';
import { pingAddress } from '../apps/desktop/ping.mjs';

// The Mac app for this machine's own chip: a .dmg a person installs from and the .zip P9's updater takes (mac.mjs). The same
// steps as package-linux.mjs without Node, the editor and tmux: P9 does not run on the Mac itself yet, only on a remote. The
// daemon bundle still rides along, since it is what P9 installs on a remote that has none (slim-source.mjs).
const root = fileURLToPath(new URL('../', import.meta.url));
const chip = { x64: 'intel', arm64: 'apple-chip' }[process.arch];
if (process.platform !== 'darwin' || !chip) throw new Error('build-on-a-mac');
if (!process.env.npm_execpath) throw new Error('run-with-pnpm-package-mac');
const build = path.join(root, '.build'), out = path.join(root, 'dist', 'mac');

function pnpm(args, options) {
  const pm = process.env.npm_execpath, script = /\.[cm]?js$/.test(pm);
  const result = spawnSync(script ? process.execPath : pm, script ? [pm, ...args] : args, { cwd: root, stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error('pnpm-' + args[0] + '-failed');
}

pnpm(['build']);
// The usage ping's address, only when the release sets P9_PING_URL; the folder always exists, empty without it.
await mkdir(path.join(build, 'ping'), { recursive: true });
if (process.env.P9_PING_URL) await writeFile(path.join(build, 'ping', 'url'), pingAddress(process.env.P9_PING_URL) + '\n');
else await rm(path.join(build, 'ping', 'url'), { force: true });
const licenses = path.join(build, 'licenses');
await mkdir(path.join(licenses, 'fonts'), { recursive: true });
for (const file of ['LICENSE', 'LICENSES.md', 'third-party/DUWOP-LICENSE.md', 'third-party/SOLID-GLASS-LICENSE.md']) await copyFile(path.join(root, file), path.join(licenses, path.basename(file)));
const fonts = Object.keys(JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).devDependencies).filter((name) => name.startsWith('@fontsource'));
for (const font of fonts) await copyFile(path.join(root, 'node_modules', font, 'LICENSE'), path.join(licenses, 'fonts', font.slice(1).replace('/', '-') + '-LICENSE'));
// package.json and teh.mjs must be copies in .build: electron-builder leaves a file an extraResources entry names out of app.asar.
const daemonExtra = path.join(build, 'daemon-extra');
await mkdir(path.join(daemonExtra, 'scripts'), { recursive: true });
for (const file of ['package.json', 'scripts/teh.mjs', 'scripts/p9.mjs', 'scripts/doctor.mjs', 'scripts/uninstall-service.mjs']) await copyFile(path.join(root, file), path.join(daemonExtra, file));
await writeFile(path.join(licenses, 'daemon-NOTICES.md'), await bundleDaemon(root, daemonExtra));
// The signature is package.json's "-", free and made on the spot; an Apple chip runs nothing without one. electron-builder
// skips it on a pull request's run unless told. The .dmg says its chip in words; the .zip says arm64 or x64, which is how
// electron-updater picks (MacUpdater filterFilesForArch). detectUpdateChannel off: latest-mac.yml for a pre-release too.
pnpm(['dlx', 'electron-builder@26.15.3', '--mac', '--' + process.arch, '--publish', 'never', '-c.detectUpdateChannel=false',
  '-c.directories.output=dist/mac', '-c.dmg.artifactName=p9-event-horizon-${version}-mac-' + chip + '.${ext}',
  '-c.publish.provider=github', '-c.publish.owner=' + REPO.split('/')[0], '-c.publish.repo=' + REPO.split('/')[1]],
{ env: { ...process.env, CSC_FOR_PULL_REQUEST: 'true' } });
const files = (await readdir(out)).filter((name) => /\.(dmg|zip)$/.test(name)).sort();
if (files.length !== 2) throw new Error('mac-files-built: ' + files.join(', '));
await writeFile(path.join(out, 'SHA256SUMS-mac-' + process.arch), (await Promise.all(files.map(async (name) =>
  createHash('sha256').update(await readFile(path.join(out, name))).digest('hex') + '  ' + name))).join('\n') + '\n');
