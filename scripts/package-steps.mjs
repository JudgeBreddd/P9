import { createHash } from 'node:crypto';
import { mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { REPO } from '../apps/server/anymouse.mjs';
import { pingAddress } from '../apps/desktop/ping.mjs';

// The steps the Linux and Windows packages share.
export const root = fileURLToPath(new URL('../', import.meta.url)), build = path.join(root, '.build');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

export function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: root, stdio: 'inherit', ...options });
  if (result.status !== 0) throw new Error(`${command}-failed`);
}

// pnpm 12 is a native binary, so npm_execpath (the running pnpm) is started as it is; before 12 it was a .cjs file
// node had to run, and node on the binary fails before the build starts.
export function pnpm(args, options) {
  const pm = process.env.npm_execpath;
  if (/\.[cm]?js$/.test(pm)) run(process.execPath, [pm, ...args], options); else run(pm, args, options);
}

// --publish never: on a CI machine electron-builder otherwise uploads by itself. The publish settings still go into the app
// (resources/app-update.yml, the feed updater.mjs reads) and into the latest yml beside the package.
// detectUpdateChannel off: a pre-release version would otherwise write beta.yml, not the latest yml the feed job attaches,
// and put channel: beta in app-update.yml, so that install asks for beta.yml from every stable release.
export const electronBuilder = (args, options) => pnpm(['dlx', 'electron-builder@26.15.3', ...args, '--publish', 'never', '-c.detectUpdateChannel=false',
  '-c.publish.provider=github', '-c.publish.owner=' + REPO.split('/')[0], '-c.publish.repo=' + REPO.split('/')[1]], options);

// A pinned download kept in .build: the copy there when its SHA-256 is right, else fetched; a mismatch stops the build.
export async function pinned(name, file, url, hash, mode) {
  const kept = await readFile(file).catch(() => null);
  if (kept && sha256(kept) === hash) return;
  const response = await fetch(url);
  if (!response.ok) throw new Error(`${name}-download-${response.status}`);
  const bytes = Buffer.from(await response.arrayBuffer());
  if (sha256(bytes) !== hash) throw new Error(`${name}-download-hash-mismatch`);
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, bytes, { mode });
}

// The usage ping's address, only when the release sets P9_PING_URL; the folder always exists, empty without it.
export async function ping() {
  const file = path.join(build, 'ping', 'url');
  await mkdir(path.dirname(file), { recursive: true });
  if (process.env.P9_PING_URL) await writeFile(file, pingAddress(process.env.P9_PING_URL) + '\n');
  else await rm(file, { force: true }); // an earlier release build's address never ships in a build without one
}

// The packages are unsigned (README): SHA256SUMS beside them is how a download is checked.
export async function sums(folder, ending, arch, none) {
  const out = path.join(root, 'dist', folder), names = (await readdir(out)).filter((name) => name.endsWith(ending)).sort();
  if (!names.length) throw new Error(none);
  await writeFile(path.join(out, `SHA256SUMS-${arch}`), (await Promise.all(names.map(async (name) =>
    sha256(await readFile(path.join(out, name))) + '  ' + name))).join('\n') + '\n');
}
