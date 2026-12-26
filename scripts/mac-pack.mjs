import { spawn } from 'node:child_process';
import { mkdir, readdir, rm } from 'node:fs/promises';
import path from 'node:path';

// electron-builder's dmgbuild asks macOS to eject the image it just filled 5 times over about 20 s, forces it, and still fails
// the build. On a busy Mac something else can hold the image longer than that, and electron-builder has no setting for it.
const EJECT = /Unable to detach device cleanly: .*Resource busy/;

function attempt([command, args, options]) {
  return new Promise((resolve, reject) => {
    const child = spawn(command, args, { ...options, stdio: ['inherit', 'pipe', 'pipe'] }), said = { stdout: '', stderr: '' };
    for (const name of ['stdout', 'stderr']) child[name].setEncoding('utf8').on('data', (text) => { said[name] += text; process[name].write(text); });
    child.on('error', reject);
    child.on('close', (code) => resolve({ ok: code === 0, busy: EJECT.test(said.stdout) || EJECT.test(said.stderr) }));
  });
}

// Runs the packager, again only after that eject error. Before each new attempt, what the failed one added is taken away: its
// files in `out`, and its image if still mounted in `volumes` (`title` starts its name; `eject` is given its path).
export async function pack(command, { out, volumes, title, eject, attempts = 3 }) {
  await mkdir(out, { recursive: true });
  const images = async () => (await readdir(volumes)).filter((name) => name.startsWith(title));
  const files = await readdir(out), mounted = await images();
  for (let n = 1; ; n++) {
    const { ok, busy } = await attempt(command);
    if (ok) return;
    if (!busy || n === attempts) throw new Error('mac-packaging-failed' + (busy ? ': macOS kept the disk image busy in all ' + attempts + ' attempts' : ''));
    console.log('P9_PACK_RETRY the disk image could not be ejected (Resource busy); attempt ' + (n + 1) + ' of ' + attempts);
    for (const name of await images()) if (!mounted.includes(name)) eject(path.join(volumes, name));
    for (const name of await readdir(out)) if (!files.includes(name)) await rm(path.join(out, name), { recursive: true, force: true });
  }
}
