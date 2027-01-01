// Replaces P9's own .app on a Mac: electron-updater needs a paid Apple signature there, P9 has a free one.
// Nothing here removes a quarantine mark: a file the person downloaded keeps it, and one P9 downloads never had one.
import { execFile, spawn } from 'node:child_process';
import { access, constants, mkdir, mkdtemp, readdir } from 'node:fs/promises';
import path from 'node:path';
import { promisify } from 'node:util';

const run = promisify(execFile);

// The .app a running executable belongs to, or null.
export const bundleOf = (exe) => /^(.+?\.app)\/Contents\/MacOS\//.exec(exe)?.[1] ?? null;

// Why this .app cannot be replaced where it is, or null. macOS runs a downloaded app that was never moved from a hidden
// read-only copy (translocation), and one opened inside its disk image from that image.
export async function swapBlock(app) {
  if (!app) return 'not-an-app';
  if (app.includes('/AppTranslocation/') || app.startsWith('/Volumes/')) return 'not-in-applications';
  return access(path.dirname(app), constants.W_OK).then(() => null, () => 'not-writable');
}

// Clears folders that can hold an app. Electron's fs takes the app.asar in one for a folder and cannot remove it, so rm does.
// -> why something is left, or null.
export const clearApp = (folders, start = run) => start('/bin/rm', ['-rf', ...folders]).then(() => null, why);
// A program's own reason, on one line and cut short: the update log keeps only the first.
export const why = (error) => String(error.stderr || error.message).trim().replace(/\s+/g, ' ').slice(0, 500);

// Unpacks a downloaded zip into a new folder, dir-XXXXXX, and returns the .app in it, its signature intact. Earlier ones are
// cleared first; one that cannot be stops nothing. log: takes a line. start: runs the Mac's programs.
export async function unpackApp(zip, dir, log = () => {}, start = run) {
  const parent = path.dirname(dir), name = path.basename(dir);
  await mkdir(parent, { recursive: true });
  const left = await clearApp((await readdir(parent)).filter((one) => one === name || one.startsWith(name + '-')).map((one) => path.join(parent, one)), start);
  if (left) log('could not clear an earlier update: ' + left);
  dir = await mkdtemp(dir + '-');
  await start('/usr/bin/ditto', ['-x', '-k', zip, dir]);
  const apps = (await readdir(dir)).filter((name) => name.endsWith('.app'));
  if (apps.length !== 1) throw new Error('update-has-no-app');
  const app = path.join(dir, apps[0]);
  await start('/usr/bin/codesign', ['--verify', '--deep', '--strict', app]);
  return app;
}

// Runs after P9 has quit, so it is a shell and not P9's own binary. The running version stays as $4 until the next update;
// if the new one cannot take its place, it goes back. P9 opens again either way.
export const SWAP = `pid=$1 app=$2 next=$3 old=$4
i=0
while kill -0 "$pid" 2>/dev/null; do
  i=$((i+1)); [ "$i" -gt 240 ] && { echo "still running"; exit 1; }
  sleep 0.25
done
[ -e "$next" ] || { echo "no new version"; open "$app"; exit 1; }
[ ! -e "$old.older" ] || rm -r "$old.older" || { echo "could not clear the older version"; open "$app"; exit 1; }
[ ! -e "$old" ] || mv "$old" "$old.older" || { echo "could not move the older version"; open "$app"; exit 1; }
back() { [ ! -e "$old.older" ] || mv "$old.older" "$old"; }
if mv "$app" "$old"; then
  if mv "$next" "$app"; then echo "swapped"; [ ! -e "$old.older" ] || rm -r "$old.older"
  else
    echo "could not place the new version"
    [ ! -e "$app" ] || mv "$app" "$next.partial"
    mv "$old" "$app" && back
  fi
else echo "could not move the running version"; back; fi
open "$app"
`;

// Starts the swap; the caller then quits. log is an open file descriptor the shell writes its outcome to.
export function swapAfterQuit({ app, next, old, log, pid = process.pid }) {
  spawn('/bin/sh', ['-c', SWAP, 'p9-swap', String(pid), app, next, old], { detached: true, stdio: ['ignore', log, log] }).unref();
}
