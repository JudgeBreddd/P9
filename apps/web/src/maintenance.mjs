import { esc, info } from './helpers.mjs';
import { keyText, noLocal, onMac } from './next/keys.mjs';

// MT1: Settings → Maintenance, for when P9 misbehaves. Each button also has a Ctrl K entry; `when`
// says whether this window offers it (the desktop's window.p9; Rebuild only in a source checkout); focus: its Ctrl K row only while that focus is on
// (U8: Mission is off in Settings, or a slim Temporary remote has none).
// With Bento on, a row's words name Mission as Bento (as missionName does), in Settings and in Ctrl K alike. No import here:
// /next's Settings and the phone load this module too.
export const named = (text, bento) => bento ? text.replace(/\bMission( Control)?\b/g, 'Bento') : text;
export const MAINTENANCE = [
  { id: 'mtReload', label: 'Reload window', tip: 'Loads this window again. Chats keep running; text you have not sent is lost.', when: () => true },
  { id: 'mtMission', label: 'Refresh Mission', focus: 'mission', tip: "Reads your Mission Control files again now, instead of at the next check (for every Mission Control card and button).", when: () => !!window.p9?.mission },
  { id: 'mtRestart', label: 'Restart daemon', tip: "Restarts P9's background service (the daemon that runs your chats, scripts and terminals) and waits until the new one answers. Running chats, scripts and terminals stop.", when: () => !!window.p9?.restartService },
  { id: 'mtRepair', label: 'Repair daemon service', tip: "Sets P9's background service (the daemon that runs your chats, scripts and terminals) up again and starts it, for one that is missing or out of date. Running chats, scripts and terminals stop.", when: () => !!window.p9?.repairService && !noLocal() },
  { id: 'mtRebuild', label: 'Rebuild + reload', tip: "Source checkouts only: rebuilds P9's window from its code (pnpm build), then reloads this window with the new build.", when: () => !!window.p9?.source },
];

// The Updates row (A ↔ B1 contract, window.p9.updates): what the updater says, and the one button that fits its state.
const UPDATE_TEXT = {
  off: u => 'Automatic updates are off' + (u.reason ? ': ' + u.reason : '') + '.',
  idle: u => u.available ? 'P9 ' + u.available + ' is out.' : 'You have the newest P9.',
  checking: () => 'Checking for a newer P9…',
  downloading: u => 'Downloading P9 ' + (u.available || '') + (typeof u.percent === 'number' ? ': ' + u.percent + '%' : '…'),
  ready: u => 'P9 ' + (u.available || '') + ' is downloaded. Restart to update, or P9 asks again the next time it opens.',
  error: u => 'The last check failed' + (u.reason ? ': ' + u.reason : '') + '.',
};
// Updates off (a source checkout, or a build with no updater): Check now opens GitHub's newest release instead (threat
// model row 28), and the row says how to update from there.
export const opens = u => u.state === 'off' && !!window.p9.openUpdates;
const openText = () => " Check now opens GitHub's newest release in your browser; if its number is higher, " + (onMac() ? 'download its .dmg for your chip there, open it and drag P9 to Applications, then open P9 again. Your settings stay.' : /Windows/.test(navigator.userAgent)
  ? 'download its .exe there and run it. Your workspace and settings stay.' : "update as P9's guide says under 'A source checkout' (git pull, build, restart).");
// The Updates row's line, shared with /next's Settings.
export const updateLine = u => 'You have P9 ' + (u.current || window.p9.version || '?') + '. ' + (UPDATE_TEXT[u.state] || UPDATE_TEXT.error)(u) + (opens(u) ? openText() : '');
const updatesRow = u => `<div class="set-row"><span><strong>Updates</strong><span class="muted sm" id="mtUpdText">${esc(updateLine(u))}</span></span><span class="spacer"></span>`
  + (u.state === 'ready' ? '<button data-slot="button" data-variant="default" id="mtUpdInstall">Restart to update</button>'
    : opens(u) ? '<button data-slot="button" data-variant="outline" id="mtUpdOpen">Check now</button>'
    : `<button data-slot="button" data-variant="outline" id="mtUpdCheck" ${['off', 'checking', 'downloading'].includes(u.state) ? 'disabled' : ''}>Check now</button>`)
  + info(opens(u) ? 'Opens the newest P9 release page on GitHub in your browser.' : 'Checks GitHub for a newer P9. Once one is downloaded P9 asks each time it opens: Update now, or Later (which installs nothing). Your workspace and settings stay.', 'updates') + '</div>'
  + nightlyRow(u);
// O2 (0.1.8): the Nightly switch, only where updates are on. Off goes back to stable releases from the next one newer than
// the nightly installed; it never installs an older version.
export const NIGHTLY_NOTE = "Also installs P9's test builds between releases. They can break.";
const nightlyRow = u => u.state === 'off' ? '' : `<label class="set-row"><input type="checkbox" id="mtUpdNightly" ${u.nightly ? 'checked' : ''}><span><strong>Nightly builds</strong><span class="muted sm">${NIGHTLY_NOTE}</span></span><span class="spacer"></span>`
  + info("Updates take GitHub pre-releases (P9's nightlies) as well as stable releases. Turning this off keeps the nightly you have until a newer stable release is out.", 'updates') + '</label>';

// updates: the last answer from window.p9.updates(), or null when this build has no updater (then the off row, if this
// window can open the releases page).
export const maintenanceGroup = (updates, bento) => `<fieldset class="set-group"><legend>Maintenance ${info('Fixes for when P9 misbehaves. Each is also in ' + keyText('Ctrl K') + '.', 'maintenance')}</legend>`
  + (updates || window.p9?.openUpdates ? updatesRow(updates || { state: 'off' }) : '')
  + MAINTENANCE.filter(m => m.when()).map(m => `<div class="set-row"><button data-slot="button" data-variant="outline" id="${m.id}">${named(m.label, bento)}</button><span class="spacer"></span>${info(named(m.tip, bento), 'maintenance')}</div>`).join('')
  + '</fieldset>';
