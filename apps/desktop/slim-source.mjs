// The desktop app's half of the small Temporary P9: its files' folder. Apart from remote-install.mjs, which the daemon loads
// too, because this one can reach the bundler (a dev dependency).
import { stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// U8: the folder the slim archive is made from. A packaged app has it (resources/daemon, bundleDaemon's out, with NOTICES.md);
// an unpackaged one builds it from this checkout (bundle-daemon.mjs slimBundle; rolldown is a dev dependency) into temp, and
// main.mjs removes it after (built). null: neither, so the full install runs, as before U8. main.mjs passes its app's facts:
// packaged (app.isPackaged or P9_PACKAGED=1), resources (process.resourcesPath) and temp, a function giving
// app.getPath('temp'), read inside the try as before (a throw there means the full install).
export async function slimSource({ packaged, resources, temp }) {
  const folder = path.join(resources ?? '', 'daemon');
  if (packaged) return await stat(path.join(folder, 'NOTICES.md')).then(() => ({ folder }), () => null);
  try {
    const { slimBundle } = await import('../../scripts/bundle-daemon.mjs');
    return { folder: await slimBundle(fileURLToPath(new URL('../../', import.meta.url)), temp()), built: true };
  } catch { return null; }
}
