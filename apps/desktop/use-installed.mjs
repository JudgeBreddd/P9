// O135 part B: whether the window offers to move a service that runs another copy onto the installed daemon (teh.mjs
// useInstalledDaemon, which needs the user's OK). Pure: no file, no systemd (installed-offer.mjs reads and writes keep-my-setup.json),
// so the rule is tested on its own.
// result: appImageService's answer ({ checkout, seen } when the service runs another copy); from: /health from (where the
// daemon runs from; a daemon older than #261, or none answering, has none); keep: the checkout the user chose to keep
// (keep-my-setup.json), or null; unit: whether p9-foundation.service exists; installed: the folder installed daemons live in.
// Returns 'ask', 'leave' (the user said keep for this same checkout) or 'nothing'.
import path from 'node:path';

export function daemonOffer({ result, from, keep, unit, installed }) {
  const checkout = result?.checkout;
  if (!unit || typeof checkout !== 'string' || !checkout || typeof result.seen !== 'string' || !result.seen) return 'nothing';
  if (keep === checkout) return 'leave';
  if (typeof from === 'string' && typeof installed === 'string' && (from + path.sep).startsWith(installed + path.sep)) return 'nothing';
  return 'ask';
}

// "Keep my setup" (keep-my-setup.json): the checkout the user said no for, so it is not asked about again; another checkout
// is. keptCheckout reads the file's text (null for none, broken or not a string); keepText is what is written.
export function keptCheckout(text) {
  try { const { checkout } = JSON.parse(text); return typeof checkout === 'string' ? checkout : null; } catch { return null; }
}
export const keepText = (checkout) => JSON.stringify({ checkout }) + '\n';
// failureOf: the Keep my setup write's answer, null when written or why it was not (the error's own message), so the window
// says so instead of asking again next start with no word why. installed-offer.mjs does the write; this stays pure.
export const failureOf = (write) => Promise.resolve(write).then(() => null, (error) => error?.message || String(error));
// guarded: runs a dialog step and answers its result, or logs why it failed (thrown or rejected) and answers null, so a failed
// dialog is one log line: not an unhandled rejection, not another dialog.
export const guarded = (step, log, label) => Promise.resolve().then(step).catch((error) => { log(label + ': ' + (error?.message || String(error))); return null; });

// The status bar's note when the daemon that answers (/health: h) is another version than this window's (own), or null.
// missing: a system library the new daemon's node cannot load (teh.mjs appImageService). Then it was never switched to
// (stageDaemon), so the old one answers and a restart would not move it: the note names the package instead.
export function versionNote(own, h, missing) {
  if (!h?.version || h.version === own) return null;
  if (missing) return [`Daemon ${h.version}, not ${own}: install ${missing}`,
    `This window is P9 ${own}, but its background service stays on ${h.version}: the ${own} daemon needs the system package ${missing} (on Ubuntu: sudo apt install ${missing}). Install it, then open P9 again.`];
  return [`Daemon ${h.version}, not ${own}` + (h.from ? ': ' + h.from : ''),
    `This window is P9 ${own}, but its background service still runs ${h.version}` + (h.from ? ' from ' + h.from : '') + '. Updating P9 did not move it; start the service from the installed P9 to use ' + own + '.'];
}
