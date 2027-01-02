// The parts of helpers.mjs that nothing drawn at the start uses: their own file, so that /next's first load does not carry them.
import { esc, modes } from './helpers.mjs';
import { LOOSEST } from './security.mjs';
import { paceOf } from '../../../packages/protocol/index.mjs';
import { WINDOWS, EXTRA_WINDOWS, limitLine, limitLines } from './k9/limits.mjs';
import { windowState } from './k9/window-state.mjs';

// Drag and arrow-key resizing for a separator (the terminal grip, the Chat Focus split bar, the side panel's bar).
// el: the separator. axis: 'x' | 'y'. get(): the size now in px; set(px): apply it. min, max: px or a function of px, the clamp.
// dir (a number or a function of none): 1 when moving right/down grows the thing (a left pane), -1 when it shrinks it (a right panel, a bottom dock).
// Keys: the arrow that grows it adds 24 px, the other takes 24 px, Home = min, End = max. done(px) runs once at pointerup
// or keyup: the place to persist. signal ends the listeners with the page.
export function dragBar(el, { axis = 'x', dir = 1, get, set, min = 0, max = Infinity, done = () => {}, signal }) {
  const val = v => typeof v === 'function' ? v() : v, clamp = px => Math.max(val(min), Math.min(val(max), px)), at = e => axis === 'x' ? e.clientX : e.clientY;
  const d = () => val(dir), grow = () => ({ x: d() > 0 ? 'ArrowRight' : 'ArrowLeft', y: d() > 0 ? 'ArrowDown' : 'ArrowUp' })[axis], shrink = () => ({ x: d() > 0 ? 'ArrowLeft' : 'ArrowRight', y: d() > 0 ? 'ArrowUp' : 'ArrowDown' })[axis];
  let from = null, size = 0, stepped = false;
  el.style.touchAction = 'none';
  // The move and the release are heard on the window, not the bar: the bar's own pointer capture was lost mid-drag in Electron
  // (the editor view beside it moves with the bar), and the old terminal grip listened on the window too.
  const move = e => { if (from !== null) set(clamp(size + d() * (at(e) - from))); };
  const end = () => { if (from === null) return; from = null; removeEventListener('pointermove', move); removeEventListener('pointerup', end); removeEventListener('pointercancel', end); done(get()); };
  el.addEventListener('pointerdown', e => { if (e.button) return; from = at(e); size = get(); e.preventDefault(); addEventListener('pointermove', move); addEventListener('pointerup', end); addEventListener('pointercancel', end); }, { signal });
  signal?.addEventListener('abort', end);
  el.addEventListener('keydown', e => {
    const to = e.key === grow() ? get() + 24 : e.key === shrink() ? get() - 24 : e.key === 'Home' ? val(min) : e.key === 'End' ? val(max) : null;
    if (to === null) return;
    e.preventDefault(); set(clamp(to)); stepped = true;
  }, { signal });
  el.addEventListener('keyup', () => { if (stepped) { stepped = false; done(get()); } }, { signal });
}

export const PACE = { ahead: ['Over pace', 'Using it faster than the window passes'], on: ['On pace', 'Using it about as fast as the window passes'], headroom: ['Under pace', 'Using it slower than the window passes'] };
// "1h 42m", "3d 4h", "12m": the time left to a reset.
export const countdown = (ms) => { const m = Math.max(0, Math.round(ms / 60000)), d = Math.floor(m / 1440), h = Math.floor(m % 1440 / 60); return d ? d + 'd ' + h + 'h' : h ? h + 'h ' + m % 60 + 'm' : m + 'm'; };
// One agent's windows as [label, window, minutes]: Session, Weekly, any non-standard account window (daily/monthly/budget/credits),
// then a week window per model family when the plan has them.
// group: the name the agent gives the main reading's models (AGY: Gemini Models), added to its labels.
export const planWindows = (limits) => {
  if (limits?.notReported) return [];
  const extras = EXTRA_WINDOWS.filter(([key]) => limits?.[key]).map(([key, label, mins]) => [label, limits[key], limits[key].windowMins ?? mins]);
  const main = limits?.fiveHour || limits?.sevenDay || !extras.length
    ? WINDOWS.map(([key, label, mins]) => [label + (limits?.group ? ' · ' + limits.group : ''), limits?.[key] ?? null, mins])
    : [];
  return [...main, ...extras, ...(limits?.models || []).map((w) => [(w.windowMins === 300 ? 'Session · ' : 'Weekly · ') + String(w.name).replace(/^./, (c) => c.toUpperCase()), w, w.windowMins === 300 ? 300 : 10080])];
};
// One window as a row, the same on the desktop and the phone: label, "NN% left", the pace word, the bar (the fill is what is
// used, the tick is where even use would be now) and the time to the reset. Every value is a number or one of P9's own words.
export function paceRow(label, w, mins, now = Date.now()) {
  const st = windowState(w, now), fresh = st?.fresh ?? false, used = st ? Math.round(st.used) : 0;
  const pace = paceOf(w, mins, now), at = pace && Math.round(pace.elapsed * 1000) / 10;
  // The daemon's projection (usage-history.mjs projectAt), shown only beside a pace word; the word and the
  // forecast each stay whole, and the forecast wraps under the word on a narrow row.
  const proj = pace && Number.isFinite(w.projected) ? w.projected : null;
  const left = !w ? '—' : (100 - used) + '% left', word = !w ? 'not recorded' : fresh ? 'new window' : pace ? (proj === null ? PACE[pace.state][0] : `<span>${PACE[pace.state][0]}</span> <span>· ${proj}% at reset</span>`) : '';
  const reset = w?.resetsAt && !fresh ? `<span class="prow-r" title="Resets ${esc(new Date(w.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}">resets in ${countdown(w.resetsAt - now)}</span>` : '';
  return `<div class="prow"${pace ? ` data-pace="${pace.state}"` : ''}${used >= 90 ? ' data-hot="2"' : used >= 75 ? ' data-hot="1"' : ''}><div class="prow-h"><span class="prow-l">${esc(label)}</span><b>${left}</b>`
    + `<span class="prow-p"${pace ? ` title="${PACE[pace.state][1]}"` : ''}>${word}</span>${reset}</div>`
    + `<div class="pbar" role="img" aria-label="${esc(label)}: ${!w ? 'not recorded' : used + '% used' + (pace ? ', ' + Math.round(pace.elapsed * 100) + '% of the window gone. ' + PACE[pace.state][1] + (proj === null ? '' : `. Projected use at the reset: ${proj}%.`) : '')}"><i style="width:${used}%"></i>${pace ? `<u style="left:${at}%"></u>` : ''}</div></div>`;
}

// One line per provider for the plan limits from /usage (apps/server/limits.mjs). A window whose reset time has passed
// shows "new window": the old figure expired and the new one is not known until the tool records it again.
export { limitLine, limitLines };
// A provider profile's chats (/usage profiles), outside the Claude totals; its cost is the adapter's estimate, never a
// Claude bill. Drawn whatever /usage's state: state counts Claude records only. Old daemon (no profiles): nothing.
export const profileLines = (usage, cls = 'sm') => (usage.profiles ?? []).map(p => `<p class="${cls}" data-profile>${esc(p.name)} (profile): ${p.inputTokens.toLocaleString()} input · ${p.outputTokens.toLocaleString()} output tokens · ${p.turns} turn${p.turns === 1 ? '' : 's'} · $${p.costUsd.toFixed(2)} estimated at Claude prices, not billed by Claude</p>`).join('');
// Mission Control's Usage list items; an agent's name and text are the daemon's, so both are escaped here.
export const limitItems = (limits, names) => limitLines(limits, names).map((l) => `<li class="sm${l.stale ? ' muted' : ''}"><b>${esc(l.name)}</b> ${esc(l.text)}${esc(l.spent)}</li>`).join('');
// The Usage card's one line: the first agent with a reading, else the first agent's line.
export const limitCard = (limits, names) => { const lines = limitLines(limits, names); return lines.find((l) => limits[l.id]) ?? lines[0]; };

// A workspace image from the Files pane, desktop and phone: read-only, through GET /files/image, which names
// the type from the bytes (png, jpeg, gif, webp, svg+xml). fileImageSrc lets only an image type and plain base64 into an img tag (where
// even an svg runs no script and fetches nothing); anything else is null.
export const FILE_IMAGE = /\.(png|jpe?g|gif|webp|svg)$/i;
export const fileImageError = { 'not-an-image': 'Not a PNG, JPEG, GIF or WebP image. P9 checks the file\'s first bytes, not its name.',
  'request-refused': 'P9 does not show this file: it is over 6 MB, a link, or a locked name.', 'not-found': 'This file is no longer on disk.' };
export const fileImageSrc = body => /^image\/[\w+]+$/.test(body?.mimeType) && typeof body.data === 'string' && /^[A-Za-z0-9+/]+=*$/.test(body.data)
  ? 'data:' + body.mimeType + ';base64,' + body.data : null;
// One Provider / Model / Effort picker (it lists Claude, Codex and provider profiles) wherever a chat's runner is chosen (a sprint's role rows), so
// both offer the same agents, models and efforts. w: { agent, model, effort }; first: the Agent list's empty choice;
// attr(kind) and aria(kind) give each select ('agent', 'model', 'effort') its attributes and label. empty: the agent's
// lists are not known yet (they arrive when one chat of it has started). The Model pick shows what the file holds
// (Not set for ""), and picking a profile saves its first model (profileModel), as no change event comes for a pick already shown.
export const profileModel = (o, a) => o.profiles.find(p => 'profile:' + p.id === a)?.models[0] ?? '';
// One worker's choices, shared by every runner picker (this HTML one and /next's Settings): the agent a pick runs (a
// profile runs claude), its model and effort lists, and whether that agent offers nothing to pick yet.
export function runnerChoices(o, w) {
  const prof = o.profiles.find(p => 'profile:' + p.id === w.agent), a = prof ? 'claude' : w.agent;
  const models = [['', 'Not set'], ...(prof ? prof.models.map(m => [m, m]) : (o.lastModels[a]?.options || []).map(x => [x.value, x.name]))];
  const efforts = [['', 'Not set'], ...(o.lastPickers[a]?.find(p => o.pickerKind(p) === 'effort')?.options || []).map(x => [x.value, x.name])];
  return { a, models, efforts, empty: !!a && models.length < 2 && efforts.length < 2 };
}
export function runnerPicks(o, w, { first, attr, aria, off = '' }) {
  const sel = (kind, label, opts, now) => `<label class="set-pick">${label}<select data-slot="input" ${attr(kind)}${off} aria-label="${esc(aria(kind))}">${(now && !opts.some(([v]) => v === now) ? [...opts, [now, now]] : opts).map(([v, n]) => `<option value="${esc(v)}"${v === (now ?? '') ? ' selected' : ''}>${esc(n)}</option>`).join('')}</select></label>`;
  const { a, models, efforts, empty } = runnerChoices(o, w);
  const agents = [first, ...Object.keys(modes).map(x => [x, o.names[x]]), ...o.profiles.map(p => ['profile:' + p.id, p.name])];
  return { a, empty, html: sel('agent', 'Provider', agents, w.agent)
    + (w.agent ? sel('model', 'Model', models, w.model) + sel('effort', 'Effort', efforts, w.effort) : '') };
}

// The server folder picker's words (next/remote-folders.tsx):
// why only the workspace is shown, and why a folder was refused (r: the daemon's answer, to: the folder as shown).
export const FOLDER_WHY = {
  locked: 'Only the workspace is shown because the agent lock or File protection is on. Turn both off in Settings (Unrestricted mode) to choose any folder on the server.',
  old: 'Only the workspace is shown because the P9 on this server is older than this app and cannot list other folders. Update P9 on the server to browse all of it; a full path typed above still works in Unrestricted mode.',
};
export const folderRefused = (r, to) => r?.body?.error === 'unrestricted-only' ? FOLDER_WHY.locked
  : r?.body?.error === 'private-folder' ? `${to} holds P9's own files, so a chat cannot start there.`
  : r?.status === 404 ? `There is no folder at ${to} on the server.`
  : r?.status === 403 ? `P9 cannot open ${to}: it is a file, or the server does not let P9 read it.`
  : r?.status === 400 ? 'Type a full path, starting with /.' : 'The server did not answer. Try again.';
// The mode a chat must be in to save a file outside the workspace, as its menu names it: every agent's where the chat's is not
// known, '' for an agent that has none.
const savesIn = agent => LOOSEST[agent] ?? (modes[agent] ? '' : [...new Set(Object.values(LOOSEST))].join(' or ') || 'Unrestricted mode');
export const readOnlyWords = agent => savesIn(agent) ? `Read-only: to edit, this chat needs ${savesIn(agent)}, in its parent chat too, with the agent lock off. A mode set during a turn counts once it ends.` : 'Read-only from this chat.';
// Why a save failed, in words, desktop and /next; the daemon's code word stays at the end for a bug report. host: the remote P9's, if any; agent: the chat's, where known.
export function saveWords(r, host, agent) {
  const unsure = r.body?.reason === 'durability-uncertain' && r.body.reason, code = r.body?.error || unsure || r.body?.code || String(r.status), on = host ? ' on ' + host : '';
  const words = { 'registry-read-only': 'P9 keeps this file read-only (it holds Mission Control button commands)',
    'sign-in-file': 'P9 keeps the usual sign-in and key files closed on the phone',
    'network-path': 'on the phone, a network file opens only in the workspace, your home folder, the chat\'s folders or a mapped drive whose computer can be found',
    'outside-folder': savesIn(agent) ? `this chat may not save it now: it needs ${savesIn(agent)}, in its parent chat too, with the agent lock off and no older turn still running` : 'this file is read-only from this chat',
    'request-refused': 'P9 refused it: a locked or protected name, or not a text file',
    'daemon-unavailable': 'P9' + on + ' did not answer; check the connection and try again',
    'daemon-outdated': 'P9' + on + ' is older than this app; update it, then try again',
    'not-linked': 'the link to ' + (host || 'that machine') + ' is gone or needs checking in Settings',
    'link-unknown': 'P9 could not check the link to ' + (host || 'that machine') + '; try again',
    'chat-moved': 'this chat is not' + (on || ' there') + ' any more; copy your text, then open the file from the chat again',
    'outcome-unknown': 'no answer came' + (host ? ' from ' + host : '') + ', so it may or may not have saved; try again',
    'durability-uncertain': 'the disk gave no sure answer, so it may or may not have saved; try again',
    EACCES: 'no permission to write it', EPERM: 'no permission to write it', EROFS: 'the disk is read-only', ENOSPC: 'the disk is full',
    EDQUOT: 'the disk quota is full', EBUSY: 'it is open in another program, or you may not change it', ENOENT: 'its folder is gone' }[code];
  return (words || 'P9 could not write it') + (['not-linked', 'link-unknown', 'chat-moved'].includes(code) ? '' : ' (' + code + ')');
}
// Why a file did not open, in words, naming the machine it was looked for on (name; none: the one this P9 runs on, unnamed).
// A storage fault keeps its code. far: on a linked machine, not this window's own.
export function openWords(code, name, far = false) {
  const on = name || 'the computer P9 runs on', words = { 'not-found': 'This file is not on ' + on + '.', 'daemon-unavailable': on[0].toUpperCase() + on.slice(1) + ' did not answer, so P9 cannot open this file now.',
    'not-linked': 'The link to ' + on + ' is gone or needs checking in Settings.', 'link-unknown': 'P9 could not check the link to ' + on + '. Try again.', 'sign-in-file': 'P9 keeps the usual sign-in and key files closed on the phone. It goes by a file\'s name and place, not by what is in it.', 'network-path': 'On the phone, a network file opens only in the workspace, your home folder, the chat\'s folders or a mapped drive whose computer can be found.', 'request-refused': 'P9 does not show this file: it is over 2 MB, not text, or a link.',
    'chat-moved': 'This chat is not on ' + on + ' any more. Open the file from the chat again.' };
  if (far) Object.assign(words, { 'request-refused': on + ' did not open this file: a locked or protected name, too big, or not a text file.',
    'sign-in-file': 'P9 keeps the usual sign-in and key files on ' + on + ' closed. It goes by a file\'s name and place, not by what is in it.',
    'network-path': 'A network file on ' + on + ' opens only in its workspace, its home folder, the chat\'s folders or a mapped drive whose computer can be found.',
    'outside-folder': 'A file outside the workspace on ' + on + ' opens only while this chat is in ' + savesIn() + ', its parent chat too, with the agent lock off. A mode set during a turn counts once it ends.' });
  return Object.hasOwn(words, code) ? words[code] : 'Not readable' + (far ? ' on ' + on : '') + ': ' + code;
}

// The usage ping's one sentence: Settings, the setup wizard's You step and What's new (SECURITY.md § Usage ping).
export const PING_NOTE = 'Sends a random ID for this install, the P9 version and the system (Linux, Windows or Mac), once a day at most, so the project can count who uses which version. Nothing else: no chats, files, names or addresses. Off forgets the ID. This machine only.';
