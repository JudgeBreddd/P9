export const ORIGIN = 'http://p9.local';
export const MAX_BYTES = 2 * 1024 * 1024;
// A space file's installed community widget copies together (its board's pins, as JSON text): half the file's limit, so they never fill it.
export const PINS_BYTES = MAX_BYTES / 2;
// Remote listener only (phase 10): the login page and passkey ceremonies. Everything else needs a device session.
export const PUBLIC_ROUTES = Object.freeze(['/login', '/login.js', '/auth']);
export const ROUTES = Object.freeze(['/health', '/machine', '/files', '/mission', '/scripts', '/runs', '/apps', '/pages', '/terminals', '/chat', '/usage', '/anymouse', '/phone', '/next', '/_astro', '/manifest.webmanifest', '/sw.js', '/rebuild', '/update', '/stop-all', '/agent-lock', '/agents', '/file-protection', '/setup/settings', '/frame', '/projects', '/sprints', '/asks', '/push']);
// Item 19 (threat model row 65): the artifact frame page's CSP, desktop (p9://frame/) and phone (/frame/) alike; each adds its
// frame-ancestors. The page is also framed with sandbox="allow-scripts": an opaque origin, no network, no forms, no top navigation.
export const FRAME_CSP = "sandbox allow-scripts; default-src 'none'; script-src 'unsafe-inline'; style-src 'unsafe-inline'; img-src data:; font-src data:; base-uri 'none'; form-action 'none'";

export function parseSave(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)
      || Object.keys(input).sort().join(',') !== 'content,hash,path'
      || typeof input.path !== 'string' || typeof input.content !== 'string'
      || typeof input.hash !== 'string' || !/^[a-f0-9]{64}$/.test(input.hash)) {
    throw new Error('invalid-save');
  }
  return input;
}
// Which program Files' Run starts a file with, or null for one it does not run: the editor's button and the daemon's line.
export const runsWith = (name) => /\.py$/i.test(name) ? 'python' : /\.[cm]?[jt]s$/i.test(name) ? 'node' : null;
// Threat model row 4: what turning File protection off risks, in the desktop's native warning (main.mjs) and the phone's confirm.
export const FILE_PROTECTION_RISK = 'File protection stops P9\'s editor, here and on your paired phone, from opening or changing your secrets '
  + '(.env files and the secrets and _private folders), your git history (.git), P9\'s own recovery files (.p9-*) and the script list behind Mission buttons. Mission still shows the folders your Mission space names, notes folders outside the workspace (such as a notes vault) too, _private ones included.\n\n'
  + 'With it off, one wrong save can break those files, and anyone holding your unlocked, paired phone can read or change them, keys included.\n\n'
  + 'Agents, terminals and editor extensions are not affected: they can already change any file you can. You can turn protection back on any time in Settings.';

// Agent sign-in (threat model row 31): a sign-in URL leaves the daemon (phone) or main (desktop) only if its parsed origin is
// exactly that vendor's sign-in page (no prefix match: claude.com.evil.example and claude.com@evil.example fail), and Codex's
// one-time code only when it has exactly a code's shape.
export const SIGN_IN_ORIGINS = Object.freeze({ claude: ['https://claude.com', 'https://claude.ai', 'https://console.anthropic.com'], codex: ['https://auth.openai.com'] });
export const DEVICE_CODE = /^[A-Z0-9]{4,8}-[A-Z0-9]{4,8}$/;
export function signInUrl(agent, text) {
  try { const url = new URL(text); return Object.hasOwn(SIGN_IN_ORIGINS, agent) && SIGN_IN_ORIGINS[agent].includes(url.origin) ? url.href : null; } catch { return null; }
}
// A space section's parts (mission-fields.mjs SECTION.order), in the order the desktop draws them when the section names none.
export const PARTS = Object.freeze(['text', 'quick_note', 'notes', 'folders', 'refs', 'buttons', 'data', 'cards', 'links', 'checklists', 'widgets']);
// The most events one history read returns (events with only and tail): the daemon refuses more, the desktop's bridge
// too, and every screen loads a chat and each Show earlier page in reads of this size.
export const TAIL_MAX = 200;
export const LINK_PREVIEW_ROUTE = '/chat/link-preview';

// A chat's last used time (History, the panel, the phone) is its newest event but these: the stops a close, an exit or a
// restart write, what P9 writes as it starts, resumes or takes back an agent (config, mode, resumed, connected; a pick of the
// user's goes with a message or a switch, which count), its created event, and the bookkeeping the user does to it (move to a project, rename, archive; Builder,
// nightly 3: "moving a chat to a project changes the edited last timer").
// What moves a chat up the list once, beside the user's send (said): the agent ending its turn (a run it started on its
// own included), an error that ended the turn (ends), or asking the user something: a question, an approval, or an Ask
// in state open: asked, or open again after its answer could not be delivered; its answer or withdrawal does not. Its
// output, and an error the turn goes on after, never do. The daemon's list reads the newest as raised; applyEvent and
// /next's Ask block keep it current with raises.
// The ledger's partial index events_raise2 is built from this list once per ledger: a change here needs a new index name there.
export const RAISE = Object.freeze(['turn-end', 'question', 'approval', 'error', 'ask']);
export const raises = (type, data) => type === 'error' ? data?.ends === true : type === 'ask' ? data?.state === 'open' : RAISE.includes(type);
export const NOT_USE = Object.freeze('created stopped closed exited interrupted project renamed archived opened askable pinned repo folder ask tasks lane link warm idle-compacting idle-compact woken pr-wake limited limit-wait config mode resumed connected'.split(' '));
// CAT-2: Mission's built-in widgets, the one list the space check (mission-fields.mjs), both pages and the shipped guide read.
// label: its name on the page and in the guide.
export const WIDGETS = Object.freeze([
  { id: 'waiting', label: 'Waiting on you' }, { id: 'usage', label: 'Usage' }, { id: 'apps', label: 'Apps and pages' },
  { id: 'notifications', label: 'Notifications' }, { id: 'primary', label: 'Main project' },
].map((w) => Object.freeze(w)));
// CAT-2: the pace mark (A3), for the Usage page (helpers.mjs), the plan_usage tool (limits.mjs) and the history table's CHECK
// (usage-history.mjs). A plan window that is used evenly reaches 100% exactly when it resets, so "how far through the window
// is the clock" is also "how much should be used by now". elapsed: that share, 0 to 1. gap: used % minus that, in points.
// More than PACE_GAP points over is 'ahead', more than PACE_GAP under is 'headroom', else 'on'. mins: the window's length when
// it names none. null with no reset time or one already passed: there is no window to measure against.
export const PACE_STATES = Object.freeze(['ahead', 'on', 'headroom']);
export const PACE_GAP = 5;
export function paceOf(w, mins, now = Date.now()) {
  const len = (w?.windowMins || mins) * 60000;
  if (!w || !Number.isFinite(w.usedPercent) || !w.resetsAt || w.resetsAt <= now || !(len > 0)) return null;
  const elapsed = Math.min(1, Math.max(0, (len - (w.resetsAt - now)) / len)), gap = w.usedPercent - elapsed * 100;
  return { elapsed, gap, state: gap > PACE_GAP ? 'ahead' : gap < -PACE_GAP ? 'headroom' : 'on' };
}
// U11 macro keys: one written form of a shortcut (Ctrl, Alt, Shift, Meta, then the key), shared by the form's capture, the
// key match and the daemon's store, so two orders are one key. From a key press: null for a held key's repeats, for AltGr
// (its Ctrl+Alt types a character) and for a key a macro cannot use.
const MODS = ['Ctrl', 'Alt', 'Shift', 'Meta'];
export function canonKey(x) {
  if (typeof x === 'string') { const p = x.split('+'); return [...MODS.filter((m) => p.includes(m)), p.at(-1)].join('+'); }
  if (!x || x.repeat || x.getModifierState?.('AltGraph')) return null;
  const k = /^Key([A-Z])$/.exec(x.code)?.[1] ?? /^Digit(\d)$/.exec(x.code)?.[1] ?? (/^F([1-9]|1[0-2])$/.test(x.code) ? x.code : null);
  return k && [x.ctrlKey && 'Ctrl', x.altKey && 'Alt', x.shiftKey && 'Shift', x.metaKey && 'Meta', k].filter(Boolean).join('+');
}
// U11 macro preview (SECURITY.md § Macros S8): a preview address is http(s) on this machine, no user or password, 2000
// characters at most. -> { url, host, port } (port: the scheme's, 80 or 443, when none is written), or null. The store's
// save check, the desktop's view and the daemon's pv.sock all read it from here.
export function previewUrl(u) {
  let x; try { x = typeof u === 'string' && u.length <= 2000 && new URL(u); } catch { return null; }
  if (!x || !['http:', 'https:'].includes(x.protocol) || !['localhost', '127.0.0.1', '[::1]'].includes(x.hostname) || x.username || x.password || x.port === '0') return null;
  return { url: x, host: x.hostname.replace(/^\[|\]$/g, ''), port: Number(x.port) || (x.protocol === 'https:' ? 443 : 80) };
}
// A web page's address for a tab of the side panel (SECURITY.md § Web pages): https only, no user or password, 2048 characters at
// most, nothing invisible in it. -> its URL, whose href is what is shown and loaded (a name in another alphabet reads xn--), or null.
export function pageUrl(u) {
  let x; try { x = typeof u === 'string' && u.length <= 2048 && !/[\s\p{Cc}\p{Cf}]/u.test(u) && new URL(u); } catch { return null; }
  return x && x.protocol === 'https:' && !x.username && !x.password && x.port !== '0' ? x : null;
}

// A program's file kind. Desktop main refuses to hand one to a default app, which would run it, as a second check behind the
// daemon's own rule (only listed document and media kinds go to a default app); the executable bit is checked there too.
export const PROGRAM = /\.(exe|com|scr|msi|msix|msp|appx|appxbundle|lnk|url|pif|hta|cpl|msc|jar|vbs|vbe|vb|jse|ws|wsf|wsh|wsc|sct|chm|hlp|application|appref-ms|gadget|xll|ppkg|settingcontent-ms|msu|mst|cab|diagcab|reg|inf|scf|app|command|pkg|dmg|appimage|desktop|deb|rpm|run|bin|flatpak|snap|apk|elf|so|dll|dylib|o|out|iso|img)$/i;

// A command list (Codex's) as the shell line that ran: a part made only of safe characters stays bare, any other
// (spaces, quotes, globs, pipes, redirects, ~, # and the rest) is single-quoted, empty as ''.
// The chat row shows it and the daemon keeps a too-big call's command as it (chat.mjs inputKept).
const shellWord = (x) => /^[\w@%+=:,./-]+$/.test(x) ? x : `'${x.replace(/'/g, `'\\''`)}'`;
export const shellLine = (list) => list.map(shellWord).join(' ');

// The server update's steps (apps/desktop/server-update.mjs, the phone's Update, p9 doctor): each step's notice, in P9's words.
// keep: an end, or a server newer than this app, stays in the Notification Center until opened; the steps show at once.
export function serverUpdateNotice(u) {
  if (!u) return null;
  const on = 'P9 on ' + u.host;
  // A failure's words come from update.mjs failureWords; an older desktop sends the code alone.
  const why = u.why ?? u.error;
  const say = {
    downloading: [on + ' is downloading ' + u.version + ' from GitHub Releases.', 'ok'],
    building: [on + ' is building ' + u.version + ' beside the running copy.', 'ok'],
    'waiting-turns': [on + ' will update to ' + u.version + ': waiting for ' + u.turns + ' chat' + (u.turns === 1 ? '' : 's') + ' to finish ' + (u.turns === 1 ? 'its' : 'their') + ' turn.', 'ok'],
    restarting: [on + ' is restarting on ' + u.version + '.', 'ok'],
    done: [on + ' is now ' + u.version + (u.node ? ', running on Node ' + u.node : '') + '.', 'ok', true],
    'rolled-back': [on + (u.rolledBack ? ' did not start on ' + u.version + ' and went back to its old copy (' + u.reason + ').' : ' did not start on ' + u.version + ' and could not go back by itself (' + u.reason + '): see journalctl --user -u p9-foundation on ' + u.host + ' (or journalctl _SYSTEMD_USER_UNIT=p9-foundation.service where the journal is kept in memory).'), 'bad', true],
    failed: [on + ' was not updated to ' + u.version + ': ' + why + '. It runs on as before.', 'bad', true],
    'timed-out': [on + ' did not finish updating to ' + u.version + ' within ' + u.minutes + ' minutes. Connect again to see where it stands.', 'bad', true],
    'too-old': [on + ' runs ' + u.server + ', too old to update itself. Update it once by hand, in a terminal on ' + u.host + ' (from the folder P9 was cloned into):', 'bad', true],
    'app-older': ['The remote runs P9 ' + u.server + '; this app is ' + u.app + '. Update this app (Settings > Updates).', 'bad', true],
    // A connection that dropped on its own: a notification. Disconnecting, or quitting with a Temporary
    // remote, closes it on purpose and says nothing; the remote stays in the machine menu either way.
    dropped: ['Lost the connection to ' + u.host + ' for 30 seconds. P9 keeps trying to connect again.', 'bad', true],
    unsupported: [on + ' cannot be updated from here: only a source checkout run by systemd can. It stays on ' + u.server + ' until you update it on ' + u.host + '.', 'bad', true],
  }[u.phase];
  if (!say) return null;
  // A remote before 0.1.6: the steps in a dialog at once, then connect again and it updates itself from then on.
  const steps = u.phase === 'too-old' ? ['git pull', 'pnpm install --frozen-lockfile', 'pnpm build', 'bash scripts/install.sh', 'systemctl --user restart p9-foundation'] : null;
  const a = { kind: u.phase === 'dropped' ? 'remote' : 'remote update', txt: say[0], level: say[1], ...(steps ? { steps, after: 'Then connect again: from 0.1.6 on, it updates itself when you connect.' } : {}), ...(u.fix ? { start: u.fix } : {}) };
  return { a, keep: !!say[2] };
}

// The files a command macro names that its approval does not cover, since they can change with no change to the
// macro: what it calls by path, runs with an interpreter, or names by a script's extension. At most 5.
// ponytail: a hint, not a check: a name built at run time is not seen, and a script named in plain text is.
const SCRIPT = /\.(?:sh|bash|zsh|fish|py|[cm]?js|ts|rb|pl|php|lua|ps1|bat|cmd|exe)$/i;
export function outsideFiles(command) {
  const text = String(command ?? '').split('\n').filter((line) => !/^\s*#/.test(line)).join('\n'), found = new Set();
  const add = (w) => { if (w && !/^[a-z][\w+.-]*:\/\//i.test(w) && !/^\/(?:usr\/(?!local\/)|bin\/|sbin\/|dev\/|proc\/)/.test(w) && found.size < 5) found.add(w); };
  for (const [, w] of text.matchAll(/(?:^|[;|&({`]|\b(?:then|do|else|exec|sudo|nohup|time|env|command)[ \t])[ \t]*["']?((?:~|\.{1,2}|\$\{?\w+\}?)?\/[^\s"'|&;()<>`]+)/gm)) add(w);
  for (const [, flags, w] of text.matchAll(/(?:^|[\s;|&(`])(?:\.|source|(?:ba|z|da|fi)?sh|python[\d.]*|node|ruby|perl|php|bun)((?:[ \t]+-[\w-]+)*)[ \t]+["']?([^\s"'|&;()<>`-][^\s"'|&;()<>`]*)/gm)) if (!/-[a-z]*[cem]\b/.test(flags)) add(w);
  for (const [w] of text.matchAll(/[^\s"'`|&;()<>=,[\]{}]+/g)) if (SCRIPT.test(w)) add(w);
  return [...found];
}
