// O135 part B, the window's half: once per launch, a service that runs another copy is moved onto the installed daemon only
// with the user's OK (use-installed.mjs decides whether to ask; teh.mjs useInstalledDaemon moves it, or refuses and logs
// why). Keep my setup is remembered for that checkout (keep-my-setup.json); Not now asks again next start. Linux AppImage only.
// Split out of main.mjs (Before F10 and O12, PR 3) with no change in behaviour, so its tests run it instead of reading main.mjs
// as text. io carries what main owns: home, the daemon's state folder, ownVersion, the window's message box (box) and
// destroyed(), health, useInstalledDaemon, updateLog and the file calls (stat, readFile, mkdir, writeFile).
import path from 'node:path';
import { daemonOffer, keptCheckout, keepText, failureOf, guarded } from './use-installed.mjs';

export async function offerInstalled(io, serviceResult) {
  try {
    const result = await serviceResult;
    const p9 = path.join(io.home, '.local', 'share', 'p9'), keepFile = path.join(p9, 'keep-my-setup.json');
    const unit = Boolean(await io.stat(path.join(io.home, '.config', 'systemd', 'user', 'p9-foundation.service')).catch(() => null));
    const from = (await io.health(io.state).catch(() => null))?.from;
    if (daemonOffer({ result, from, keep: keptCheckout(await io.readFile(keepFile, 'utf8').catch(() => '')), unit, installed: path.join(p9, 'daemon') }) !== 'ask' || io.destroyed()) return;
    const { response } = await io.box({ type: 'question', title: 'Use the installed P9?',
      message: 'P9\'s background service runs another copy, not P9 ' + io.ownVersion + '.',
      detail: 'It runs: ' + result.checkout + '\n\nUse the installed P9 moves the service onto the copy this update installed, with the same workspace. The old service file is kept as a backup and put back if the new one does not start. Running chats, scripts and terminals stop.\n\nKeep my setup leaves it as it is and does not ask again.',
      buttons: ['Not now', 'Keep my setup', 'Use the installed P9'], defaultId: 0, cancelId: 0, noLink: true });
    if (response === 1) {
      // A failed write is said, not swallowed: the user would be asked again next start with no word why.
      const failed = await failureOf(io.mkdir(p9, { recursive: true, mode: 0o700 }).then(() => io.writeFile(keepFile, keepText(result.checkout), { mode: 0o600 })));
      if (!failed) return;
      io.updateLog('keep my setup not saved: ' + failed);
      if (io.destroyed()) return;
      return await guarded(() => io.box({ type: 'warning', title: 'Keep my setup', message: 'P9 could not save your choice to keep this setup.',
        detail: failed + '\n\nThe service is unchanged. P9 will ask again at the next start. File: ' + keepFile, noLink: true }), io.updateLog, 'keep my setup warning failed');
    }
    if (response !== 2) return;
    const moved = await io.useInstalledDaemon({ checkout: result.checkout, seen: result.seen, state: io.state });
    if (io.destroyed()) return;
    await io.box({ type: moved.done ? 'info' : 'warning', title: 'Use the installed P9',
      message: moved.done ? 'The background service now runs P9 ' + moved.version + '.' : 'The background service was not moved (' + moved.error + ').',
      detail: (moved.done ? 'The old service file is kept as ' + moved.backup + '.' : moved.restored === false ? 'Putting the old service back failed; the old service file is ' + moved.backup + '.'
        : moved.restored ? 'The old service is back as it was.' : 'Nothing was changed.') + ' Details: ' + path.join(p9, 'service-install.log'), noLink: true });
  } catch (error) { io.updateLog('use installed offer failed: ' + (error?.message || String(error))); }
}
