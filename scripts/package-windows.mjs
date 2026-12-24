import { access, copyFile, mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { bundleDaemon } from './bundle-daemon.mjs';
import { build, electronBuilder, ping, pinned, pnpm, root, run, sums } from './package-steps.mjs';

const version = '26.14.0';
// B9: one installer per architecture, each built on a runner of that architecture (windows-installer.yaml), so pnpm has
// installed that architecture's build binaries. ponytail: cross-building needs pnpm supportedArchitectures.
const arch = process.env.P9_ARCH || process.arch;
const archiveHash = {
  x64: '3a86e25cddbf8d669289f91130c59ba6b0d4a0f4726a5a1d85f26ea50806920c',
  arm64: '0ac064b041fe012ca8f95ee97f021f1d9538bb01b891d069a26a1874d1a17c20',
}[arch];
if (!archiveHash) throw new Error(`unsupported-windows-arch:${arch}`);
const nodeName = `node-v${version}-win-${arch}`;
const archive = path.join(build, `${nodeName}.zip`);
// One folder for either architecture (package.json extraResources names it); the stamp says whose node.exe it holds.
const runtime = path.join(build, 'node-win');
const node = path.join(runtime, 'node.exe');
const nodeLicense = path.join(runtime, 'LICENSE');
const exists = (file) => access(file).then(() => true, () => false);

await mkdir(runtime, { recursive: true });
const stamp = path.join(runtime, 'ARCH');
if (!(await exists(node)) || !(await exists(nodeLicense)) || (await readFile(stamp, 'utf8').catch(() => '')) !== arch) {
  await pinned('node', archive, `https://nodejs.org/dist/v${version}/${nodeName}.zip`, archiveHash);
  if (process.platform === 'win32') run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass',
    '-File', path.join(root, 'scripts', 'extract-node-windows.ps1'), '-Archive', archive, '-Build', build, '-Destination', node, '-Version', version, '-Arch', arch]);
  else run('unzip', ['-jo', archive, `${nodeName}/node.exe`, `${nodeName}/LICENSE`, '-d', runtime]);
  await writeFile(stamp, arch);
}
if (!(await readFile(node)).length) throw new Error('empty-node-runtime');
if (!process.env.npm_execpath) throw new Error('run-with-pnpm-package-win');
pnpm(['build']);
// Every notice the installed app must carry, in one folder beside it (resources/licenses): P9's own licence, the
// dependency list, DUWOP's MIT text, Node's licence (node.exe is bundled) and each bundled font's OFL.
await ping();
const licenses = path.join(build, 'licenses');
await mkdir(path.join(licenses, 'fonts'), { recursive: true });
for (const file of ['LICENSE', 'LICENSES.md', 'third-party/DUWOP-LICENSE.md', 'third-party/SOLID-GLASS-LICENSE.md']) await copyFile(path.join(root, file), path.join(licenses, path.basename(file)));
await copyFile(nodeLicense, path.join(licenses, 'node-LICENSE'));
const fonts = Object.keys(JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).devDependencies).filter((name) => name.startsWith('@fontsource'));
for (const font of fonts) await copyFile(path.join(root, 'node_modules', font, 'LICENSE'), path.join(licenses, 'fonts', font.slice(1).replace('/', '-') + '-LICENSE'));
if (process.env.P9_PREPARE_ONLY === '1') process.exit(0);
// The daemon's copies of teh.mjs (doctor) and package.json come from .build: electron-builder leaves any file an
// extraResources entry names out of app.asar, and the app needs both (CI 2026-10-22: "package.json" not found in app.asar).
const daemonExtra = path.join(build, 'daemon-extra');
await mkdir(path.join(daemonExtra, 'scripts', 'launcher'), { recursive: true });
// The launcher the task runs (AU4): install-windows.ps1 copies it out of here to %LOCALAPPDATA%\P9\launcher.
for (const file of ['package.json', 'scripts/teh.mjs', 'scripts/launcher/p9-launch.ps1', 'scripts/p9.mjs', 'scripts/doctor.mjs']) await copyFile(path.join(root, file), path.join(daemonExtra, file));
// B10: the daemon and its agents ship as bundles plus their native packages (bundle-daemon.mjs), not a node_modules install.
await writeFile(path.join(licenses, 'daemon-NOTICES.md'), await bundleDaemon(root, daemonExtra));
// E4: the host's C# compiled once here, so an installed host loads it instead of compiling (1-3 s) on every start.
run('powershell.exe', ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass', '-File', path.join(root, 'scripts', 'windows-host.ps1'),
  '-Mode', 'Compile', '-Out', path.join(daemonExtra, 'scripts', 'P9WindowsHost.dll')]);
// NSIS 3.0.4 cannot open a path over 260 characters, and pnpm's default dlx cache put electron-builder's StdUtils.nsh at
// 276 (the Windows desktop 2026-10-17, GitHub's Windows runner 2026-10-20), and D:\p9-cache still gave 263. A 2-letter cache
// root on the same drive plus 40-character pnpm package folders (Windows default 60) leave about 20 to spare; a cache folder
// you set yourself wins.
// arm64: 7za packs the 45 ARM64 .exe and .dll files with its ARM64 filter (method 0A); the installer exited 0 with no
// node.exe on disk (job 119734051928), the NSIS 7z plugin skipping it. BCJ2 is the filter x64 installs extract.
// pnpm 11+ reads only pnpm_config_* (O90): npm_config_* names would be dropped silently and the long default path come back.
// An npm_config_cache_dir you set is still honoured, passed on under the name pnpm reads.
const cacheDir = process.env.pnpm_config_cache_dir || process.env.npm_config_cache_dir || (process.platform === 'win32' ? path.join(path.parse(root).root, 'p9') : undefined);
electronBuilder(['--win', 'nsis', `--${arch}`], { env: { ...process.env,
  ...(cacheDir ? { pnpm_config_cache_dir: cacheDir, pnpm_config_virtual_store_dir_max_length: '40' } : {}),
  ...(arch === 'arm64' ? { ELECTRON_BUILDER_7Z_FILTER: 'BCJ2' } : {}) } });
await sums('windows', `-${arch}.exe`, arch, 'no-installer-built');
