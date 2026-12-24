// Builds the Mac test app twice, for this machine's own chip: build 2 as a zip, then build 1 carrying it, as a .dmg.
// Run on a Mac (GitHub's): node scripts/mac-proof/build.mjs
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFile, cp, mkdir, mkdtemp, readFile, readdir, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';

if (process.platform !== 'darwin') throw new Error('build-on-a-mac');
const root = path.resolve(import.meta.dirname, '..', '..');
const electron = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8')).devDependencies.electron;
const chip = { x64: 'Intel', arm64: 'Apple-chip' }[process.arch], out = path.join(root, 'dist', 'mac-proof');
// Outside the repo, so electron-builder does not take the workspace's packages for this app's.
const work = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-mac-proof-')));

async function build(number, target, extraResources) {
  const app = path.join(work, 'app-' + number), dist = path.join(work, 'dist-' + number);
  await cp(path.join(import.meta.dirname, 'app'), app, { recursive: true });
  await copyFile(path.join(root, 'apps', 'desktop', 'mac-swap.mjs'), path.join(app, 'mac-swap.mjs'));
  await copyFile(path.join(root, 'docs', 'brand', 'icon-next-1024.png'), path.join(app, 'icon.png'));
  const meta = JSON.parse(await readFile(path.join(app, 'package.json'), 'utf8'));
  await writeFile(path.join(app, 'package.json'), JSON.stringify({ ...meta, version: '0.0.' + number, build: {
    appId: 'com.judgebreddd.p9.mac-test', electronVersion: electron, asar: false, npmRebuild: false, icon: 'icon.png', directories: { output: dist }, extraResources,
    // "-" is the free signature an Apple chip needs to run anything; the hardened runtime refuses Electron's own frameworks under it.
    mac: { identity: '-', hardenedRuntime: false, target, category: 'public.app-category.developer-tools' },
  } }, null, 2));
  const result = spawnSync('pnpm', ['dlx', 'electron-builder@26.15.3', '--mac', target, '--' + process.arch, '--publish', 'never', '--projectDir', app], {
    // electron-builder skips signing on a pull request's run unless told; this signature uses no secret.
    cwd: work, stdio: 'inherit', env: { ...process.env, CSC_FOR_PULL_REQUEST: 'true' },
  });
  if (result.status !== 0) throw new Error('electron-builder failed');
  return path.join(dist, (await readdir(dist)).find((name) => name.endsWith('.' + target)));
}

const zip = await build(2, 'zip', []);
await writeFile(path.join(work, 'next.sha256'), createHash('sha256').update(await readFile(zip)).digest('hex') + '\n');
const dmg = await build(1, 'dmg', [{ from: zip, to: 'next.zip' }, { from: path.join(work, 'next.sha256'), to: 'next.sha256' }]);
await mkdir(out, { recursive: true });
await copyFile(dmg, path.join(out, `P9-Mac-Test-${chip}.dmg`));
