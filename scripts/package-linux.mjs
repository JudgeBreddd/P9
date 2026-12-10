import { createHash } from 'node:crypto';
import { access, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { REPO } from '../apps/server/anymouse.mjs';
import { bundleDaemon } from './bundle-daemon.mjs';
import { pingAddress } from '../apps/desktop/ping.mjs';
import { EDITOR_DOWNLOADS } from '../apps/desktop/editor-host.mjs';
import { TMUX_SHA256, TMUX_URL } from '../apps/server/deps.mjs';

// The Linux AppImage, the same steps as package-windows.mjs: a pinned Node for the daemon, the notices, the daemon bundle,
// then electron-builder. x64 only. ponytail: an arm64 AppImage needs an arm64 runner and Node's linux-arm64 pin.
const root = fileURLToPath(new URL('../', import.meta.url));
if (process.platform !== 'linux' || process.arch !== 'x64') throw new Error('build-on-linux-x64');
const version = '26.14.0';
const nodeName = `node-v${version}-linux-x64`;
// nodejs.org/dist/v26.14.0/SHASUMS256.txt, the same pin as install.sh.
const archiveHash = 'a7fa9204c3f21869de0e3e6658ad8fbd119ade99de373d5791c3b72a7f34341c';
const build = path.join(root, '.build');
const archive = path.join(build, `${nodeName}.tar.gz`);
const runtime = path.join(build, 'node-linux');
const exists = (file) => access(file).then(() => true, () => false);

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${command}-failed`);
}

// O90: pnpm 12 is a native binary, so npm_execpath (the running pnpm) is started as it is; before 12 it was a .cjs file
// node had to run, and node on the binary fails before the build starts.
function pnpm(args, options) {
  const pm = process.env.npm_execpath;
  if (/\.[cm]?js$/.test(pm)) run(process.execPath, [pm, ...args], options); else run(pm, args, options);
}

await mkdir(runtime, { recursive: true });
if (!(await exists(path.join(runtime, 'bin', 'node'))) || !(await exists(path.join(runtime, 'LICENSE')))) {
  let bytes = await readFile(archive).catch(() => null);
  if (!bytes || createHash('sha256').update(bytes).digest('hex') !== archiveHash) {
    const response = await fetch(`https://nodejs.org/dist/v${version}/${nodeName}.tar.gz`);
    if (!response.ok) throw new Error(`node-download-${response.status}`);
    bytes = Buffer.from(await response.arrayBuffer());
    if (createHash('sha256').update(bytes).digest('hex') !== archiveHash) throw new Error('node-download-hash-mismatch');
    await writeFile(archive, bytes);
  }
  run('tar', ['-xzf', archive, '-C', runtime, '--strip-components=1', `${nodeName}/bin/node`, `${nodeName}/LICENSE`]);
}
// Item 16: Dev Focus's editor server, the pinned x64 REH (threat model row 52), carried whole; the app installs it from this
// copy into ~/.local/share/p9/codium-server on its first start, checking the same SHA-256 again (main.mjs editorCopy).
const editorArchive = path.join(build, 'editor', 'reh.tar.gz'), [editorUrl, editorHash] = EDITOR_DOWNLOADS.x64;
const editorBytes = await readFile(editorArchive).catch(() => null);
if (!editorBytes || createHash('sha256').update(editorBytes).digest('hex') !== editorHash) {
  const response = await fetch(editorUrl);
  if (!response.ok) throw new Error(`editor-download-${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== editorHash) throw new Error('editor-download-hash-mismatch');
  await mkdir(path.dirname(editorArchive), { recursive: true });
  await writeFile(editorArchive, bytes);
}
// K7: P9's pinned static tmux (deps.mjs TMUX_SHA256, threat model row 60), carried so a first start on a machine with no
// tmux places it with no network (teh.mjs appImageService). Same pin as the download; a mismatch stops the build.
const tmuxCopy = path.join(build, 'tmux', 'tmux');
const tmuxBytes = await readFile(tmuxCopy).catch(() => null);
if (!tmuxBytes || createHash('sha256').update(tmuxBytes).digest('hex') !== TMUX_SHA256.x64) {
  const response = await fetch(TMUX_URL + 'x64');
  if (!response.ok) throw new Error(`tmux-download-${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (createHash('sha256').update(bytes).digest('hex') !== TMUX_SHA256.x64) throw new Error('tmux-download-hash-mismatch');
  await mkdir(path.dirname(tmuxCopy), { recursive: true });
  await writeFile(tmuxCopy, bytes, { mode: 0o755 });
}
// nodejs.org's binary carries its debug info: strip takes it from 149.7 MB to 116.4 MB (about 7.5 MB less compressed).
// The dynamic symbols native addons link against stay. Outside the block so an older unstripped copy in .build is stripped too.
run('strip', [path.join(runtime, 'bin', 'node')]);
if (!process.env.npm_execpath) throw new Error('run-with-pnpm-package-linux');
pnpm(['build']);
// The same notices as the Windows installer, in resources/licenses.
// The usage ping's address, only when the release sets P9_PING_URL; the folder always exists, empty without it.
await mkdir(path.join(build, 'ping'), { recursive: true });
if (process.env.P9_PING_URL) await writeFile(path.join(build, 'ping', 'url'), pingAddress(process.env.P9_PING_URL) + '\n');
else await rm(path.join(build, 'ping', 'url'), { force: true }); // an earlier release build's address never ships in a build without one
const licenses = path.join(build, 'licenses');
await mkdir(path.join(licenses, 'fonts'), { recursive: true });
for (const file of ['LICENSE', 'LICENSES.md', 'third-party/DUWOP-LICENSE.md', 'third-party/SOLID-GLASS-LICENSE.md']) await copyFile(path.join(root, file), path.join(licenses, path.basename(file)));
await copyFile(path.join(runtime, 'LICENSE'), path.join(licenses, 'node-LICENSE'));
// The REH has no licence file of its own at its top; its node_modules carry theirs inside the archive.
await writeFile(path.join(licenses, 'editor-server-NOTICE.md'), '# Dev Focus editor server\n\nresources/editor/reh.tar.gz is VSCodium\'s remote '
  + 'extension host, unchanged, from ' + editorUrl + ' (SHA-256 ' + editorHash + '). VSCodium and Code - OSS are released under the MIT '
  + 'licence: https://github.com/VSCodium/vscodium/blob/master/LICENSE and https://github.com/microsoft/vscode/blob/main/LICENSE.txt. '
  + 'The licences of the packages it includes are inside the archive, beside each package.\n');
const fonts = Object.keys(JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).devDependencies).filter((name) => name.startsWith('@fontsource'));
for (const font of fonts) await copyFile(path.join(root, 'node_modules', font, 'LICENSE'), path.join(licenses, 'fonts', font.slice(1).replace('/', '-') + '-LICENSE'));
const daemonExtra = path.join(build, 'daemon-extra');
await mkdir(path.join(daemonExtra, 'scripts', 'launcher'), { recursive: true });
// AU4: the app copies this folder to ~/.local/share/p9/daemon/<version> (teh.mjs stageDaemon); the unit runs the launcher,
// and install-service.mjs / uninstall-service.mjs are what Setup's Change the folder runs from that copy.
for (const file of ['package.json', 'scripts/teh.mjs', 'scripts/launcher/p9-launch.sh', 'scripts/install-service.mjs', 'scripts/uninstall-service.mjs', 'scripts/p9.mjs', 'scripts/doctor.mjs'])
  await copyFile(path.join(root, file), path.join(daemonExtra, file));
await writeFile(path.join(licenses, 'daemon-NOTICES.md'), await bundleDaemon(root, daemonExtra, 'linux-x64'));
// --publish never as on Windows; the feed goes into resources/app-update.yml and latest-linux.yml beside the AppImage.
// O1 (0.1.8): the static AppImage runtime (toolset 1.0.3, labelled beta by electron-builder) carries its own FUSE code, so
// a stock Ubuntu Desktop opens it without libfuse2t64 and an admin password; the legacy default needs that package.
// detectUpdateChannel off: latest-linux.yml and no channel in app-update.yml for a pre-release version too (package-windows.mjs).
pnpm(['dlx', 'electron-builder@26.15.3', '--linux', 'AppImage', '--x64', '--publish', 'never', '-c.detectUpdateChannel=false',
  '-c.toolsets.appimage=1.0.3', '-c.directories.output=dist/linux', '-c.publish.provider=github', '-c.publish.owner=' + REPO.split('/')[0], '-c.publish.repo=' + REPO.split('/')[1]]);
// Unsigned like the Windows installers: SHA256SUMS-linux-x64 beside the AppImage is how a download is checked.
const out = path.join(root, 'dist', 'linux');
const images = (await readdir(out)).filter((name) => name.endsWith('.AppImage')).sort();
if (!images.length) throw new Error('no-appimage-built');
await writeFile(path.join(out, 'SHA256SUMS-linux-x64'), (await Promise.all(images.map(async (name) =>
  createHash('sha256').update(await readFile(path.join(out, name))).digest('hex') + '  ' + name))).join('\n') + '\n');
