import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { REPO } from '../apps/server/anymouse.mjs';
import { bundleDaemon } from './bundle-daemon.mjs';
import { pack } from './mac-pack.mjs';
import { EDITOR_DOWNLOADS } from '../apps/desktop/editor-host.mjs';
import { pingAddress } from '../apps/desktop/ping.mjs';

// The Mac app for this machine's own chip: a .dmg a person installs from and the .zip P9's updater takes (mac.mjs). The same
// steps as package-linux.mjs: a pinned Node and tmux for the daemon (launchd.mjs runs it from inside the app), Dev Focus's editor
// server, the notices, the daemon bundle, then electron-builder.
const root = fileURLToPath(new URL('../', import.meta.url));
const chip = { x64: 'intel', arm64: 'apple-chip' }[process.arch];
if (process.platform !== 'darwin' || !chip) throw new Error('build-on-a-mac');
if (!process.env.npm_execpath) throw new Error('run-with-pnpm-package-mac');
const build = path.join(root, '.build'), out = path.join(root, 'dist', 'mac');
// nodejs.org/dist/v26.15.1/SHASUMS256.txt, the version package-linux.mjs carries.
const NODE = '26.15.1', NODE_SHA256 = { arm64: '61736b6519adcc3142aba5a7cffe0763cd750f96b58a27ea4c95f109d9fe6515', x64: 'e03baed9ebdf74d98987bff133984d3546458ace517fe6669c6e995ff0c61a32' }[process.arch];
// tmux as bare-machine.sh builds it for Linux, here on macOS's own ncurses, and on jemalloc as tmux asks of a Mac
// build (macOS's calloc does not always zero memory). What goes into it is pinned; the libraries' checksums are the ones
// Homebrew's formulas pin too.
const TMUX = [
  ['libevent-2.1.13-stable', 'https://github.com/libevent/libevent/releases/download/release-2.1.13-stable/libevent-2.1.13-stable.tar.gz', 'f7e9383b8c0baa81b687e5b5eecc01beefaf1b19b64151d95ed61647fe7a315c', 'LICENSE'],
  ['utf8proc-2.12.0', 'https://github.com/JuliaStrings/utf8proc/archive/refs/tags/v2.12.0.tar.gz', 'f564011d38b2888d583d510b08e69ffa15aa117155db1b9b49ef1dfe1fa25111', 'LICENSE.md'],
  ['jemalloc-5.4.0', 'https://github.com/jemalloc/jemalloc/releases/download/5.4.0/jemalloc-5.4.0.tar.bz2', '200776fac271093e7c2f21edd6d62657ecd2be578d9328633f2a86bfa6ef4f1d', 'COPYING'],
  ['tmux-3.8', 'https://github.com/tmux/tmux/releases/download/3.8/tmux-3.8.tar.gz', 'e79c699c7e949dccd0a4a125e17b8d1261e311b16979dbc8eb34542f3966d82e', 'COPYING'],
];
const MACOS = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).build.mac.minimumSystemVersion; // what Node's build needs

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(path.basename(command) + '-failed');
}
// A pinned download, kept in .build and checked each time.
async function fetched(url, sha256) {
  const file = path.join(build, path.basename(url)), hash = (bytes) => createHash('sha256').update(bytes).digest('hex');
  const kept = await readFile(file).catch(() => null);
  if (kept && hash(kept) === sha256) return file;
  const response = await fetch(url);
  if (!response.ok) throw new Error('download-' + response.status + ': ' + url);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (hash(bytes) !== sha256) throw new Error('download-hash-mismatch: ' + url);
  await writeFile(file, bytes);
  return file;
}
async function buildTmux() {
  const work = path.join(build, 'tmux-mac'), prefix = path.join(work, 'prefix');
  await rm(work, { recursive: true, force: true });
  for (const folder of ['include', 'lib']) await mkdir(path.join(prefix, folder), { recursive: true });
  // No pkg-config: it would find a library Homebrew has on this Mac, which another Mac lacks.
  const env = { ...process.env, MACOSX_DEPLOYMENT_TARGET: MACOS, PKG_CONFIG: '/usr/bin/false', CPPFLAGS: '-I' + prefix + '/include', LDFLAGS: '-L' + prefix + '/lib' };
  for (const [name, url, sha256] of TMUX) {
    run('/usr/bin/tar', ['-xzf', await fetched(url, sha256), '-C', work]);
    const at = { cwd: path.join(work, name), env, stdio: ['ignore', 'ignore', 'inherit'] };
    if (name.startsWith('utf8proc')) {
      run('make', ['libutf8proc.a'], at);
      for (const [file, folder] of [['libutf8proc.a', 'lib'], ['utf8proc.h', 'include']]) await copyFile(path.join(at.cwd, file), path.join(prefix, folder, file));
    } else if (name.startsWith('libevent')) {
      run('./configure', ['--prefix=' + prefix, '--disable-shared', '--disable-openssl', '--disable-samples', '--disable-libevent-regress'], at);
      run('make', ['-j4', 'install'], at);
    } else if (name.startsWith('jemalloc')) {
      run('./configure', ['--prefix=' + prefix, '--with-jemalloc-prefix=', '--disable-cxx', '--disable-shared'], at);
      run('make', ['-j4', 'install_include', 'install_lib_static'], at);
    } else {
      // force_load: nothing names the part of jemalloc that tells macOS it is the allocator, so the linker would drop it, and
      // memory macOS's own libraries allocated would be freed by the wrong one.
      Object.assign(env, { JEMALLOC_CFLAGS: '-I' + prefix + '/include', JEMALLOC_LIBS: '-Wl,-force_load,' + prefix + '/lib/libjemalloc.a' });
      // macOS 13 has no tmux-256color; Homebrew sets this one there too.
      run('./configure', ['--enable-utf8proc', '--enable-jemalloc', '--with-TERM=screen-256color', '--prefix=/usr/local'], at);
      run('make', ['-j4'], at);
    }
  }
  await mkdir(path.join(build, 'tmux'), { recursive: true });
  const file = path.join(build, 'tmux', 'tmux');
  await copyFile(path.join(work, 'tmux-3.8', 'tmux'), file); await chmod(file, 0o755);
  run(file, ['-V']);
  const needs = spawnSync('/usr/bin/otool', ['-L', file], { encoding: 'utf8' }).stdout.split('\n').slice(1).map((line) => line.trim().split(' ')[0]).filter(Boolean);
  if (!needs.length || needs.some((lib) => !/^\/(usr\/lib|System)\//.test(lib))) throw new Error('tmux needs what a Mac does not have: ' + needs.join(', '));
  return work;
}

function pnpmCommand(args) {
  const pm = process.env.npm_execpath, script = /\.[cm]?js$/.test(pm);
  return [script ? process.execPath : pm, script ? [pm, ...args] : args];
}
function pnpm(args) {
  const result = spawnSync(...pnpmCommand(args), { cwd: root, stdio: 'inherit' });
  if (result.status !== 0) throw new Error('pnpm-' + args[0] + '-failed');
}

if (process.argv.includes('--tmux')) { await buildTmux(); process.exit(); } // mac-app.yaml's file tests: the app's tmux alone

const runtime = path.join(build, 'node-mac'), nodeName = `node-v${NODE}-darwin-${process.arch}`;
await mkdir(runtime, { recursive: true });
// As nodejs.org signed it, never stripped: package.json's signIgnore keeps that signature, so macOS sees the same program
// after an update.
run('/usr/bin/tar', ['-xzf', await fetched(`https://nodejs.org/dist/v${NODE}/${nodeName}.tar.gz`, NODE_SHA256), '-C', runtime, '--strip-components=1', `${nodeName}/bin/node`, `${nodeName}/LICENSE`]);
const tmuxBuilt = await buildTmux();
// Dev Focus's editor server, whole: the app installs it from this copy at its first start (main.mjs editorCopy).
const [editorUrl, editorHash] = EDITOR_DOWNLOADS['darwin-' + process.arch];
await mkdir(path.join(build, 'editor'), { recursive: true });
await copyFile(await fetched(editorUrl, editorHash), path.join(build, 'editor', 'reh.tar.gz'));
pnpm(['build']);
// The usage ping's address, only when the release sets P9_PING_URL; the folder always exists, empty without it.
await mkdir(path.join(build, 'ping'), { recursive: true });
if (process.env.P9_PING_URL) await writeFile(path.join(build, 'ping', 'url'), pingAddress(process.env.P9_PING_URL) + '\n');
else await rm(path.join(build, 'ping', 'url'), { force: true });
const licenses = path.join(build, 'licenses');
await mkdir(path.join(licenses, 'fonts'), { recursive: true });
for (const file of ['LICENSE', 'LICENSES.md', 'third-party/DUWOP-LICENSE.md', 'third-party/SOLID-GLASS-LICENSE.md']) await copyFile(path.join(root, file), path.join(licenses, path.basename(file)));
await copyFile(path.join(runtime, 'LICENSE'), path.join(licenses, 'node-LICENSE'));
for (const [name, , , file] of TMUX) await copyFile(path.join(tmuxBuilt, name, file), path.join(licenses, name + '-LICENSE'));
await writeFile(path.join(licenses, 'editor-server-NOTICE.md'), '# Dev Focus editor server\n\nresources/editor/reh.tar.gz is VSCodium\'s remote '
  + 'extension host, unchanged, from ' + editorUrl + ' (SHA-256 ' + editorHash + '). VSCodium and Code - OSS are released under the MIT '
  + 'licence: https://github.com/VSCodium/vscodium/blob/master/LICENSE and https://github.com/microsoft/vscode/blob/main/LICENSE.txt. '
  + 'The licences of the packages it includes are inside the archive, beside each package.\n');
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
await pack([...pnpmCommand(['dlx', 'electron-builder@26.15.3', '--mac', '--' + process.arch, '--publish', 'never', '-c.detectUpdateChannel=false',
  '-c.directories.output=dist/mac', '-c.dmg.artifactName=p9-event-horizon-${version}-mac-' + chip + '.${ext}',
  '-c.publish.provider=github', '-c.publish.owner=' + REPO.split('/')[0], '-c.publish.repo=' + REPO.split('/')[1]]), { cwd: root, env: { ...process.env, CSC_FOR_PULL_REQUEST: 'true' } }],
{ out, volumes: '/Volumes', title: JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).build.productName,
  // One that stays does no harm: the next attempt's image mounts beside it, under another name.
  eject: (volume) => spawnSync('/usr/bin/hdiutil', ['detach', '-force', volume], { stdio: 'inherit' }) });
const files = (await readdir(out)).filter((name) => /\.(dmg|zip)$/.test(name)).sort();
if (files.length !== 2) throw new Error('mac-files-built: ' + files.join(', '));
const feed = await readFile(path.join(out, 'latest-mac.yml'), 'utf8');
if (files.some((name) => !feed.includes('- url: ' + name + '\n')) || !/^path: .*\.zip$/m.test(feed)) throw new Error('latest-mac.yml does not name both files:\n' + feed);
await writeFile(path.join(out, 'SHA256SUMS-mac-' + process.arch), (await Promise.all(files.map(async (name) =>
  createHash('sha256').update(await readFile(path.join(out, name))).digest('hex') + '  ' + name))).join('\n') + '\n');
