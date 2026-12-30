import { Marked } from 'marked';
import { webLink } from '../../../packages/protocol/web-link.mjs';
import { artifactInfo, artifactChip } from './artifact.mjs';
import { codePieces, codeColoursBump } from './code-colours.mjs';
import { paceOf, shellLine } from '../../../packages/protocol/index.mjs';
import { WINDOWS, EXTRA_WINDOWS, windowState, limitLine, limitAgents, limitLines } from './k9/limits.mjs';
/* Popover helper: toggles [hidden] on a panel anchored under a button; closes on outside click / Esc. */
export const popover = (btn, panel, onOpen, signal) => {
  const open = () => { document.querySelectorAll('.pop').forEach(p => { if (p !== panel) p.hidden = true; }); panel.hidden = false; btn.setAttribute('aria-expanded', 'true'); onOpen && onOpen(); };
  const close = () => { panel.hidden = true; btn.setAttribute('aria-expanded', 'false'); };
  btn.addEventListener('click', e => { e.stopPropagation(); panel.hidden ? open() : close(); });
  panel.addEventListener('click', e => e.stopPropagation());
  document.addEventListener('click', close, { signal });
  document.addEventListener('keydown', e => { if (e.key === 'Escape') close(); }, { signal });
  return { open, close };
};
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
const strokeIcon = (body) => '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">' + body + '</svg>'; // every stroke icon below shares this frame
export const svg = {
  pin: strokeIcon('<path d="M12 17v5"/><path d="M9 3h6l-1 6 4 4v2H6v-2l4-4Z"/>'),
  gear: strokeIcon('<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'),
  search: strokeIcon('<circle cx="11" cy="11" r="7"/><path d="m21 21-4.3-4.3"/>'),
  files: strokeIcon('<path d="M4 20V5a2 2 0 0 1 2-2h4l2 2h6a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2Z"/>'),
  split: strokeIcon('<rect x="3" y="4" width="18" height="16" rx="2"/><path d="M12 4v16"/>'),
  term: strokeIcon('<path d="m5 8 4 4-4 4"/><path d="M12 16h7"/><rect x="2" y="3" width="20" height="18" rx="2"/>'),
  cmd: strokeIcon('<path d="M15 6v12a3 3 0 1 0 3-3H6a3 3 0 1 0 3 3V6a3 3 0 1 0-3 3h12a3 3 0 1 0-3-3"/>'),
  x: strokeIcon('<path d="M18 6 6 18M6 6l12 12"/>'),
  plus: strokeIcon('<path d="M12 5v14M5 12h14"/>'),
  stop: '<svg viewBox="0 0 24 24" fill="currentColor"><rect x="6" y="6" width="12" height="12" rx="2"/></svg>',
  send: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round"><path d="M12 19V5M5 12l7-7 7 7"/></svg>',
  clip: strokeIcon('<path d="m21.4 11.05-9.19 9.19a6 6 0 0 1-8.49-8.49l8.57-8.57A4 4 0 1 1 18 8.84l-8.59 8.57a2 2 0 0 1-2.83-2.83l8.49-8.48"/>'),
  check: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.5" stroke-linecap="round" stroke-linejoin="round"><path d="M20 6 9 17l-5-5"/></svg>',
  chev: strokeIcon('<path d="m9 18 6-6-6-6"/>'),
  palette: strokeIcon('<circle cx="13.5" cy="6.5" r=".5" fill="currentColor"/><circle cx="17.5" cy="10.5" r=".5" fill="currentColor"/><circle cx="8.5" cy="7.5" r=".5" fill="currentColor"/><circle cx="6.5" cy="12.5" r=".5" fill="currentColor"/><path d="M12 2C6.5 2 2 6.5 2 12s4.5 10 10 10c.9 0 1.6-.7 1.6-1.6 0-.4-.2-.8-.4-1.1-.3-.3-.4-.7-.4-1.1 0-.9.7-1.6 1.6-1.6H16c3.3 0 6-2.7 6-6 0-4.9-4.5-8.6-10-8.6Z"/>'),
  play: '<svg viewBox="0 0 24 24" fill="currentColor"><path d="M7 5v14l11-7z"/></svg>',
  history: strokeIcon('<path d="M3 12a9 9 0 1 0 3-6.7L3 8"/><path d="M3 3v5h5"/><path d="M12 7v5l3 2"/>'),
  float: strokeIcon('<path d="M15 3h6v6"/><path d="M10 14 21 3"/><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'),
  grid: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="3" y="3" width="7" height="7" rx="1"/><rect x="14" y="3" width="7" height="7" rx="1"/><rect x="3" y="14" width="7" height="7" rx="1"/><rect x="14" y="14" width="7" height="7" rx="1"/></svg>',
  rows: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round"><path d="M4 6h16M4 12h16M4 18h16"/></svg>',
  ext: strokeIcon('<path d="M15 3h6v6M10 14 21 3M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"/>'),
  copy: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2"><rect x="9" y="9" width="13" height="13" rx="2"/><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"/></svg>',
  edit: strokeIcon('<path d="M12 20h9"/><path d="M16.5 3.5a2.1 2.1 0 1 1 3 3L7 19l-4 1 1-4Z"/>'),
  bolt: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linejoin="round"><path d="M13 2 3 14h9l-1 8 10-12h-9l1-8z"/></svg>',
};
export const bytes = n => n < 1024 ? n + ' B' : n < 1048576 ? Math.round(n / 1024) + ' KB' : (n / 1048576).toFixed(1) + ' MB';
export const esc = value => String(value).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
// The Sprint tracker's times, readable: an ISO time is the device's local time without seconds ("6:53 PM"), with
// "tomorrow" / "yesterday" or a short date when the day is not today; anything else (such as "07:00") is shown as written.
const ISO = /^\d{4}-\d\d-\d\d[T ]\d\d:\d\d/;
export function sprintTime(value, now = new Date()) {
  const raw = String(value ?? '').trim(), at = new Date(raw);
  if (!ISO.test(raw) || Number.isNaN(at.getTime())) return raw;
  const day = date => new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime();
  const apart = Math.round((day(at) - day(now)) / 86400000);
  const time = at.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  if (apart === 0) return time;
  return time + ' ' + (apart === 1 ? 'tomorrow' : apart === -1 ? 'yesterday' : at.toLocaleDateString([], { weekday: 'short', month: 'short', day: 'numeric' }));
}
export const sprintTimes = (d, now) => `Updated ${sprintTime(d.updatedAt, now) || 'unknown'}${d.cutoff ? ' · cutoff ' + sprintTime(d.cutoff, now) : ''}`;
// HI1: the hover "i" beside a Settings row (T-tracer's .info). Its tip says what the row does; a click opens that guide section.
export const info = (tip, section) => `<button class="info" type="button" data-docs="${esc(section)}" aria-label="${esc(tip)}" title="${esc(tip)}">i</button>`;
// An agent program's own warning, out of the reply. codex-acp 2.1.1 (createWarningEvent) sends one,
// to a client that takes no notices, as a whole reply chunk "Warning: <message>\n\n"; claude-agent-acp sends none.
// agentWarning gives the message when a chunk is exactly that, and warnHtml draws it as a small grey line above the reply,
// its "i" opening what it means: a known warning in plain words, any other with the generic line and the raw text.
// Why a change was refused, in words and without its full stop: a screen adds what was not done, and its own words for a code.
export const refusal = (r) => { const b = r?.body, code = b?.error !== 'daemon-unavailable' && b?.error; return String(b?.detail ?? b?.reason ?? (code || (r?.status && !b?.error ? 'P9 answered ' + r.status : 'P9 did not answer'))).replace(/\.$/, ''); };
// The whole line for a change that was not made; with no answer to it nobody can say that, so it says so instead.
export const notDone = (what, r) => r?.body?.error === 'outcome-unknown' ? 'No answer yet: it may still go through.' : `${what}: ${refusal(r)}.`;
// A chat call main could not get an answer to says so in words, not as daemon-unavailable: which P9, for how long when it
// was a while (a send waits up to 90 s, twice), and for a send that the message is back in the box (liveChat.prompt).
const CHAT_VERB = { prompt: 'send', upload: 'send the file', answer: 'send your answer', cancel: 'stop the turn', create: 'start the chat', stop: 'stop the chat' };
// macro: a prompt macro's send (#645 r6 4), which never took the box: nothing goes back into it, so it is not said to.
// 'button': the PR view's Explain or Fix findings, the same, in a button's words.
export function chatFailed(action, body, ms, macro) {
  // The daemon refuses a new chat in an archived project (chat.mjs create): the project must come back first.
  if (action === 'create' && body?.error === 'project-archived') return 'This project is archived. Unarchive it before starting a chat.';
  // The daemon refuses a new chat's folder only (chat.mjs create): say what a folder needs.
  if (action === 'create' && body?.error === 'folder-unavailable') return 'Could not start the chat in that folder (folder-unavailable). It must exist on the server, and be in the workspace or allowed for this chat.';
  // A send over the size limits (chat.mjs file-too-large, server.mjs body-too-large), a big file not saved (file-not-saved,
  // file-name-taken; next sends a failed upload's reply as its prompt's), or a chat handed off to Remote Control (refused
  // until taken back): the daemon's message says which.
  if ((action === 'prompt' || action === 'upload') && /-(too-large|unreadable|taken|not-saved)$|^handed-off$/.test(body?.error)) return body.message ?? null;
  // O255: mid-turn sends wait in the daemon, so this refusal is a run nobody prompted (its end sends nothing waiting) or a Stop.
  if (action === 'prompt' && body?.error === 'outcome-unknown') return 'Still not sure your message arrived: P9 has not finished it after ' + (ms >= 120000 ? Math.round(ms / 60000) + ' minutes' : Math.round(ms / 1000) + ' seconds') + (macro ? `. Check the chat before ${macro === 'button' ? 'pressing the button' : 'running the macro'} again.` : '. It is back in the box; check the chat before sending it again.');
  if (action === 'prompt' && (body?.error === 'macro-changed' || body?.error === 'unknown-macro')) return 'Not sent: this macro changed or is gone since the card read it. The menu shows it as it is now.'; // U11 (#645 B5)
  if (action === 'prompt' && /^turn-[rs]/.test(body?.error)) return macro ? `Not sent: the agent is busy. ${macro === 'button' ? 'Press the button' : 'Run the macro'} again when it is free.` : 'Not sent: the agent is busy; it is back in the box.';
  // The link was cut while it was on its way (multi-store.mjs lineTo).
  if (action === 'prompt' && body?.error === 'machine-away') return body.detail + ' If this message had already left, it may have arrived.' + (macro ? '' : ' It is back in the box.');
  if (body?.error === 'profile-gone') return 'This chat\'s provider profile was removed in Settings. The chat can be read, not continued.';
  if (body?.error !== 'daemon-unavailable') return null;
  const who = body.host ? 'P9 on ' + body.host : 'P9 on this computer', minutes = Math.round(ms / 60000);
  const why = minutes >= 1 ? who + ' did not answer for ' + minutes + (minutes === 1 ? ' minute.' : ' minutes.') : who + ' is not answering.';
  return 'Could not ' + (CHAT_VERB[action] ?? 'reach the chat') + '. ' + why + (action === 'prompt' && !macro ? ' Your message is back in the box.' : ' Try again in a moment.');
}
// The cache clock (/next's Usage & Pace): minutes since the agent's last output against its
// 1-hour prompt cache, as [text, state]; null minutes is not known.
export const cacheClock = min => { if (min == null) return ['—', '']; const left = 60 - min; return left <= 0 ? ['cold', 'cold'] : [left + ' min', left < 20 ? 'cooling' : 'warm']; };
// Only Claude keeps the 1-hour prompt cache: its clock starts at the chat's last output (null until one); undefined = no clock.
export const cacheFrom = s => s.agent === 'claude' ? s.lastEnd ?? null : undefined;
export const CACHE_WHY = 'How long the agent keeps this chat saved for a cheaper next message (the 1-hour prompt cache, from its last output)';
// How long ago, as the queue strips and the sprint card show it (desktop and phone).
export const ageOf = (at, now = Date.now()) => { const m = Math.max(0, Math.floor((now - at) / 60000)); return m < 1 ? '<1 min' : m < 60 ? m + ' min' : m < 1440 ? Math.floor(m / 60) + ' h' + (m % 60 ? ' ' + m % 60 + ' min' : '') : Math.floor(m / 1440) + ' d'; };
// O220: a command's failed or killed exit (_meta['p9/exit'] {exitCode, signal}, apps/server/acp-v2.mjs) as the tag on its
// tool: the signal's name, else "exit N"; '' for exit 0 and for anything not a whole number or a short signal name.
export const exitTag = x => typeof x?.signal === 'string' && /^[A-Za-z0-9_+-]{1,32}$/.test(x.signal) ? x.signal : Number.isSafeInteger(x?.exitCode) && x.exitCode !== 0 ? 'exit ' + x.exitCode : '';
export const agentWarning = text => /^Warning: ([^]*\S)\n\n$/.exec(String(text ?? ''))?.[1] ?? null;
const WARNINGS = [[/falling back from websockets to https/i, 'Connection dropped · Codex retried', 'The connection to OpenAI dropped mid-reply. Codex retried another way and the reply came through. Nothing to do; if it shows on every message, OpenAI is having trouble.']];
export const warnHtml = (raw, attrs = '') => {
  const [, line, say] = WARNINGS.find(([re]) => re.test(raw)) ?? [null, 'Warning: ' + raw, "The agent's program printed this warning. Your reply is not affected unless the reply itself says so."];
  return `<details class="agent-warn"${attrs}><summary><span>${esc(line)}</span><span class="i" title="What this means">i</span></summary><p>${esc(say)}</p>${line.startsWith('Warning: ') ? `<code>${esc(raw)}</code>` : ''}</details>`;
};
// The pace mark (A3): paceOf is packages/protocol's, the same function the plan_usage tool and the usage history use (CAT-2).
export { paceOf, WINDOWS, EXTRA_WINDOWS, windowState, limitLine, limitAgents, limitLines };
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
  // O244 (a): the daemon's projection (usage-history.mjs projectAt), shown only beside a pace word; the word and the
  // forecast each stay whole, and the forecast wraps under the word on a narrow row.
  const proj = pace && Number.isFinite(w.projected) ? w.projected : null;
  const left = !w ? '—' : (100 - used) + '% left', word = !w ? 'not recorded' : fresh ? 'new window' : pace ? (proj === null ? PACE[pace.state][0] : `<span>${PACE[pace.state][0]}</span> <span>· ${proj}% at reset</span>`) : '';
  const reset = w?.resetsAt && !fresh ? `<span class="prow-r" title="Resets ${esc(new Date(w.resetsAt).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' }))}">resets in ${countdown(w.resetsAt - now)}</span>` : '';
  return `<div class="prow"${pace ? ` data-pace="${pace.state}"` : ''}${used >= 90 ? ' data-hot="2"' : used >= 75 ? ' data-hot="1"' : ''}><div class="prow-h"><span class="prow-l">${esc(label)}</span><b>${left}</b>`
    + `<span class="prow-p"${pace ? ` title="${PACE[pace.state][1]}"` : ''}>${word}</span>${reset}</div>`
    + `<div class="pbar" role="img" aria-label="${esc(label)}: ${!w ? 'not recorded' : used + '% used' + (pace ? ', ' + Math.round(pace.elapsed * 100) + '% of the window gone. ' + PACE[pace.state][1] + (proj === null ? '' : `. Projected use at the reset: ${proj}%.`) : '')}"><i style="width:${used}%"></i>${pace ? `<u style="left:${at}%"></u>` : ''}</div></div>`;
}

// A screen used by finger: its keyboard's return is a new line and its buttons are the only way to save.
export const touchScreen = () => !!globalThis.matchMedia?.('(pointer: coarse)').matches;

// One line per provider for the plan limits from /usage (apps/server/limits.mjs). A window whose reset time has passed
// shows "new window": the old figure expired and the new one is not known until the tool records it again.
// Markdown (threat model row 18): marked escapes text and code; raw HTML shows as text, an image as its alt text. md
// (notes, pinned cards, file previews): a link is its text with the address in a tooltip (nothing to click). mdReply
// (agent replies, P9): a link opens outside P9 only when it is one plain http(s) address (webLink); then the host shows
// after text that is not the address, so a reply cannot dress one site as another; anything else stays as in md.
// Desktop and phone both use them; the desktop's click goes to main (p9:open-link), which checks the URL again.
export { webLink };
export const linkShowsHost = (href, url, label) =>
  ![href, url.href, url.host, url.href.replace(/^https?:\/\//, '')].includes(label.trim());
const textLink = function (t) { return `<span class="link" title="${esc(t.href)}">${this.parser.parseInline(t.tokens)}</span>`; };
// O37 (row 18): a fenced block in a listed language is coloured once its closing fence has arrived, so a block still
// streaming in is drawn plain and is parsed once, not on every update. Every piece of text goes through esc(); the classes
// come from code-colours.mjs's fixed list. false = marked's own escaped block (unlisted language, not closed, not loaded).
/** Whether a fenced code token's closing fence has arrived (a streaming reply's last block may still be open). */
export const fenceClosed = t => { const nl = t.raw.indexOf('\n'); return nl > 0 && /\n {0,3}(`{3,}|~{3,})[ \t]*\n*$/.test(t.raw.slice(nl)); };
export const colouredCode = t => {
  const lang = (t.lang || '').match(/^\S*/)[0];
  const closed = fenceClosed(t);
  const pieces = lang && closed && codePieces(lang, t.text);
  if (!pieces) return false;
  return `<pre><code class="language-${esc(lang)}">${pieces.map(([text, c]) => c ? `<span class="${c}">${esc(text)}</span>` : esc(text)).join('')}\n</code></pre>\n`;
};
// A table's number columns align right (next.css, kit.mjs VISUAL): a column past the first whose every filled cell reads
// as a number (a sign, a currency mark, digits, a unit) gets marked's own align (on each cell, as marked 18 reads it);
// false draws the table as marked does.
const NUM = /^[-+−]?[$€£]?\d[\d,]*(\.\d+)?\s?(%|[kKMGT]i?B|[kKMB]|ms|s|h|x)?$/;
const mdText = { html: t => esc(t.text), image: t => esc(t.text), code: colouredCode,
  table(t) { t.header.forEach((h, i) => { const c = t.rows.map(r => r[i]); // marked pads every row to the header's width
    if (i && !h.align && c.some(x => x.text) && c.every(x => !x.text || NUM.test(x.text))) for (const x of [h, ...c]) x.align = 'right'; }); return false; } };
// F10 b: a path in a reply becomes a link (chat-paths.mjs), loaded with the first reply drawn so the startup JS carries
// none of it; that reply draws again when it arrives (codeColoursVersion). The desktop or the phone sets
// ask(chat, list): the daemon's found list (or null), usable(entry): what this screen opens, redraw(chat); the desktop
// also outer. chat-paths.mjs fills text, code (the marks) and links(html, chat), and marks a markdown link to a path.
/** @type {{ ask: ((chat: string, paths: string[]) => Promise<any[] | null>) | null, usable: (f: any) => boolean, redraw: (chat: string) => void, outer?: any, text?: any, code?: any, links: (html: string, chat: any, github?: boolean) => string }} */
let pathsAsked;
const loadChatPaths = () => pathsAsked ??= import('./chat-paths.mjs').then(codeColoursBump, () => {});
export const pathAsk = { ask: null, usable: () => false, redraw: () => {}, links: (html, _chat, github) => {
  if (github) void loadChatPaths();
  return html;
} };
/** @param {'text' | 'code'} k */
const pathHook = k => t => pathAsk[k] ? pathAsk[k](t) : (loadChatPaths(), false);
export const md = new Marked({ gfm: true, breaks: true, async: false, renderer: { ...mdText, link: textLink } });
// Item 19: a fenced block marked as an artifact (artifact.mjs) is a chip that opens it, never the code in place.
// Phase 8: a reply's top-level fenced blocks are drawn by next/code-view.tsx; mdParts cuts a reply into its HTML runs
// and those blocks. An artifact fence stays a chip in the HTML.
export const mdParts = (m, text) => {
  const toks = m.lexer(text), out = [];
  let run = [];
  const flush = () => { if (run.length) out.push({ html: m.parser(Object.assign(run, { links: toks.links })) }); run = []; };
  for (const t of toks) {
    if (t.type === 'code' && t.codeBlockStyle !== 'indented' && !artifactInfo(t.lang)) { flush(); out.push({ code: t.text, lang: (t.lang || '').match(/^\S*/)[0], closed: fenceClosed(t) }); }
    else run.push(t);
  }
  flush();
  return out;
};
export const mdReply = new Marked({ gfm: true, breaks: true, async: false, renderer: { ...mdText,
  image: t => `<span data-md-image="${esc(t.href)}">${esc(t.text)}</span>`, // drawn by github-artifacts.tsx only
  code(t) { const a = artifactInfo(t.lang); return a ? artifactChip(a, t.text) : colouredCode(t); },
  codespan: pathHook('code'), text: pathHook('text'),
  link(t) {
    const u = webLink(t.href); if (!u) return textLink.call(this, t);
    const showHost = linkShowsHost(t.href, u, t.text);
    return `<a class="link" href="${esc(u.href)}" target="_blank" rel="noopener noreferrer">${this.parser.parseInline(t.tokens)}</a>` + (showHost ? ` <span class="link-host">(${esc(u.host)})</span>` : '');
  },
} });
// P19: a reply's code blocks get a Copy button (desktop and phone); copy() says Copied or why not on the button.
// The button sits on a box around the block, not in it: in the block it scrolled away with a wide line. Its next sibling
// is the block, so a click copies that block's text.
export const copyCode = html => html.replaceAll('<pre><code', '<div data-codewrap><button data-slot="button" data-variant="ghost" data-size="sm" data-copycode>Copy</button><pre><code').replaceAll('</code></pre>', '</code></pre></div>');
export const copy = (text, btn) => navigator.clipboard.writeText(text).then(() => 'Copied', e => { btn.title = String(e?.message || e); return 'Copy failed'; }).then(said => { const was = btn.textContent; btn.textContent = said; btn.dataset.said = said; setTimeout(() => { btn.textContent = was; delete btn.dataset.said; }, 2000); });
// CAT-2: each agent's mode names in the catalog's order (the daemon's allowlist, chat.mjs MODES), its loosened ones, which ask
// first in red (threat model row 25, tier 4), and the mode a new chat starts in at first (auto). All three come from GET /agents
// (security.mjs fillAgents); the desktop starts from its own catalog over the preload, the phone's are empty until it answers.
// Desktop and phone (P6).
export const modes = {}, LOOSE = {}, AUTO = {};
// The red warning's words for the two built-in loosened modes, by name; any other tier-4 mode gets a line naming its agent.
export const LOOSE_SAID = { 'Bypass permissions': 'Claude runs every command and edits any file it can reach, without asking first.',
  'Full access': 'Codex runs without a sandbox: it can read and change any file on this computer and use the network, without asking first.' };
// Images an agent sent with their own data (threat model row 26): the type and alphabet checked again, the data: address
// built here; a block's uri is never used. Desktop and phone (P9). ponytail: data: strings are re-diffed each render;
// blob: needs a CSP change.
export const IMG_OK = ['image/png', 'image/jpeg', 'image/gif', 'image/webp'];
// A2 step 1: what a paste attaches, desktop and phone: its files, or a big paste of text as a file (pasted.txt; the daemon
// tags a taken name), so a long log or file does not fill the box. plain (desktop Ctrl Shift V) keeps it as text.
// ponytail: one fixed size, 5000 characters (about 100 lines of code); a setting if it proves wrong.
export const BIG_PASTE = 5000;
// A2 step 6: what became of a quote chip, for an edit still open and a refused send's restore (desktop and phone): edited ->
// the chip that replaced it; removed with its ✕ -> null. quoteNow: the chip as it is now, or null if removed.
export const quoteFate = new WeakMap();
// quoteSent (desktop): a chip -> the send or saved draft that took it from the box, so a refused send gives back only chips
// nothing later took.
export const quoteSent = new WeakMap();
export const quoteNow = (q) => { while (q && quoteFate.get(q)) q = quoteFate.get(q); return q && quoteFate.get(q) === null ? null : q; };
// A2 step 6: the quotes in the box go first in the message sent, each as a Markdown quote with its comment under it.
// F10 C2 selection: the daemon takes a message of up to MAX_TEXT characters (server/chat.mjs), counted on what is sent, so
// the one check is on the message as quoted() builds it: the typed text, every chip, each chip's '> ' per line.
export const MAX_TEXT = 100_000;
// What one message may carry (attach.mjs checks each file against them). A box over them: a hand-back that would put it
// there waits as its own message instead.
export const MAX_IMAGES = 4, MAX_FILES = 4, MAX_SENT = 12 * 1024 * 1024 - 64 * 1024;
export const overLimit = list => list.filter(a => !a.file).length > MAX_IMAGES || list.filter(a => a.file).length > MAX_FILES || list.reduce((n, a) => n + a.data.length, 0) > MAX_SENT;
export const overCap = (quotes, text) => quoted(quotes, text).length > MAX_TEXT;
// A quote picked out of a reply on /next carries about one sentence on each side as context: sent as one line under the
// quote, the pick written as [quoted part]. Any break in it is sent as a space, so the line's end is the context's
// end and nothing after it can be read as part of it. A quote from the old screen has no context.
const oneLine = s => (s ?? '').replace(/\s+/g, ' ');
export const quoted = (quotes, text) => [...(quotes || []).map(q => q.text.replace(/^/gm, '> ')
  + (q.before || q.after ? `\n\nIn context: ${oneLine(q.before)}[quoted part]${oneLine(q.after)}` : '')
  + (q.comment ? '\n\n' + q.comment : '')), text].filter(Boolean).join('\n\n');
// A sent message cut back into quoted's quotes and the words between them, so a quote is drawn as one and not as its
// marks. Only the exact format is cut: a message that does not start with a quote, or a context line that is not whole,
// stays text. A quote with no context is only its "> " lines, so lines typed that way are drawn as a quote too.
// The context is what live-store.mjs quoteContext takes, at most 300 characters a side.
const ONE_LINE = /(> .*(?:\n> .*)*)\n\nIn context: (.{0,300}?)\[quoted part\](.{0,300})(?=\n\n|$)/y;
// Messages sent earlier carry the context in quote marks as `Context: "..."`, with the reply's own line breaks: after the
// pick one sentence, with a line break only behind the marks that close the pick's own.
const CLOSERS = `[.!?"')\\] ]{0,20}`;
const sentQuote = after => new RegExp(`(> .*(?:\\n> .*)*)(?:\\n\\nContext: "((?:(?!\\n\\n> )[^]){0,300}?)\\[quoted part\\](${after})"|(?!\\n\\n(?:Context: "|In context: .*\\[quoted part\\])))(?=\\n\\n|$)`, 'y');
const SENT_QUOTE = sentQuote(`(?:${CLOSERS}\\n\\s{0,20})??.{0,300}?`), PAST_CLOSER = sentQuote(`${CLOSERS}"${CLOSERS}\\n\\s{0,20}(?!> ).{1,300}?`);
// The quote at `at`. The earlier form can read two ways (a quote mark that ends a paragraph may close the Context line,
// or be the reply's own or the comment's): it is read on past the first only if that pairs up the quote marks; else it
// is not cut, so no one's words are drawn as another's. ponytail: an unpaired mark on both sides (6") can still fool it.
const quoteAt = (text, at) => {
  const read = re => { re.lastIndex = at; return re.exec(text); }, one = read(ONE_LINE);
  if (one) return one;
  const open = m => (m[1] + m[2] + m[3]).split('"').length % 2 === 0;
  const m = read(SENT_QUOTE), past = m?.[2] !== undefined && read(PAST_CLOSER);
  return !past ? m : open(m) && !open(past) ? past : null;
};
/** @param {string} text @returns {(string | { text: string, before: string, after: string })[]} */
export function sentParts(text) {
  const out = [];
  for (let at = 0, said = 0; at >= 0;) {
    const m = quoteAt(text, at);
    if (!m && !out.length) return [text];
    if (m) {
      if (at > said) out.push(text.slice(said, at - 2));
      out.push({ text: m[1].replace(/^> /gm, ''), before: m[2] ?? '', after: m[3] ?? '' });
      said = at + m[0].length + 2;
    }
    const next = text.indexOf('\n\n> ', m ? said - 2 : at);
    if (next < 0 && said < text.length) out.push(text.slice(said));
    at = next < 0 ? -1 : next + 2;
  }
  return out;
}
export const pastedFiles = (data, plain) => { const files = [...data.files], text = data.getData('text/plain'); return files.length || plain || text.length <= BIG_PASTE ? files : [new File([text], 'pasted.txt', { type: 'text/plain' })]; };
// The unused-chats check's line: how many it archived, after how long unused, and that nothing was deleted.
export const archivedWords = (n, hours) => `Archived ${n} chat${n === 1 ? '' : 's'} unused for ${hours < 168 ? hours + ' hours' : hours / 24 + ' days'}. Nothing was deleted: the Archived page brings them back.`;
export const imgSrc = b => b?.type === 'image' && IMG_OK.includes(b.mimeType) && (typeof b.data === 'string' && /^[A-Za-z0-9+/]+={0,2}$/.test(b.data) ? `data:${b.mimeType};base64,${b.data}`
  : typeof b.shot === 'string' && /^\d{1,15}\/\d{1,2}$/.test(b.shot) ? 'shot:' + b.shot : null) || null; // O249: shot: a place, fetched when seen (agentImgs)
// A tool row's own updates, with a run of streamed output pieces (acp-v2.mjs: only text,
// marked p9/append) kept as one piece, cut as a row cuts it (grow), so a noisy command keeps one update.
const bare = d => Object.keys(d).every(k => ['sessionUpdate', 'toolCallId', 'content', '_meta'].includes(k));
const piece = d => d._meta?.['p9/append'] === true && Object.keys(d._meta).length === 1 && bare(d);
const isText = c => c.type === 'content' && c.content?.type === 'text';
export const textIn = content => (content || []).filter(isText).map(c => c.content.text).join('\n');
// Review 7: an update of only output text that is not a piece replaces the row's whole content (toolUpdate), so the
// output-only updates just before it (terminal snapshots, pieces) are dropped; status, exit and (review 8) any update
// whose content carries a diff or anything but text stay, so a file it brought is still there when Show earlier merges.
const only = d => (d._meta === undefined ? bare(d) : piece(d))
  && (d.content || []).every(isText);
// A long tool text keeps its first 2,000 and last 4,000 characters, a line in between saying how many were cut, so
// both its start (the command's first lines, an error's cause) and its end read. grow adds text to a kept one, either
// of them cut already: the counts add, so what is shown plus what is cut is always the whole. A cut never splits an
// emoji (a surrogate pair): the cut point steps off it.
const HEAD = 2000, TAIL = 4000, CUT = /^\n… ([\d,]+) characters cut …\n/;
// Out of range, charCodeAt is NaN and NaN >> 10 is 0, so no bounds check is needed.
const pair = (t, i) => t.charCodeAt(i - 1) >> 10 === 0x36 && t.charCodeAt(i) >> 10 === 0x37 ? 1 : 0;
// front, then `hidden` characters cut, then back: front's first 2,000 and back's last 4,000 stay.
function joinCut(front, hidden, back) {
  const e = front.length > HEAD ? HEAD - pair(front, HEAD) : front.length, b = Math.max(0, back.length - TAIL), s = b + pair(back, b);
  return front.slice(0, e) + `\n… ${(hidden + front.length - e + s).toLocaleString('en-US')} characters cut …\n` + back.slice(s);
}
export const cutText = t => {
  const s = t.length - TAIL + pair(t, t.length - TAIL);
  return t.length <= HEAD + TAIL ? t : joinCut(t.slice(0, s), 0, t.slice(s));
};
// The cut line starts at HEAD, or one earlier when cutText stepped off an emoji (pair).
const parts = t => {
  for (const at of [HEAD, HEAD - 1]) { const m = CUT.exec(t.slice(at)); if (m) return [t.slice(0, at), +m[1].replace(/,/g, ''), t.slice(at + m[0].length)]; }
  return [t];
};
export function grow(kept, more) {
  const num = x => typeof x === 'number', p = [...parts(kept), ...parts(more)], i = p.findIndex(num), j = p.findLastIndex(num);
  if (i < 0) return cutText(kept + more);
  return joinCut(p.slice(0, i).join(''), p.slice(i, j + 1).reduce((n, x) => n + (num(x) ? x : x.length), 0), p.slice(j + 1).join(''));
}
// What a tool call was asked to do, from its rawInput, for every agent: a command string (Claude, or a too-big call's
// command the daemon cut, chat.mjs inputKept), a command list (Codex), a text the daemon cut to size, else the input as JSON.
// A command stays whole (the row's title holds it whole too): a cut could hide the line the user looks for.
export function inputText(raw) {
  const c = raw?.command;
  if (typeof c === 'string') return c;
  const t = typeof raw === 'string' ? raw : Array.isArray(c) && c.every(x => typeof x === 'string') ? shellLine(c)
    : raw && typeof raw === 'object' && Object.keys(raw).length ? JSON.stringify(raw, null, 2) : '';
  return cutText(t);
}
// The input an opened tool row shows: none on an edit (its diff says it) or a plan. Shown even when the title is the same
// command (Claude's), as the title is cut to one line.
export const shownInput = e => e.input && !e.diff && !e.plan ? e.input : '';
export function upKept(ups, d) {
  const last = ups.at(-1);
  if (piece(d) && last && piece(last)) ups[ups.length - 1] = { ...d, content: [{ type: 'content', content: { type: 'text', text: grow(textIn(last.content), textIn(d.content)) } }] };
  else { if (Array.isArray(d.content) && d._meta === undefined && only(d)) while (ups.length && only(ups.at(-1))) ups.pop(); ups.push(d); }
}
export const toolImages = content => (content || []).map(c => imgSrc(c?.type === 'content' ? c.content : c)).filter(Boolean).slice(0, 4);
// A place (shot:) draws as an empty img[data-shot] until the window fetches it (got: its data: address once fetched).
/** @param {string[] | undefined} list @param {string} who @param {(src: string) => string} [got] */
export const agentImgs = (list, who, got = () => '', attrs = '') => list?.length ? `<div class="agent-imgs"${attrs}>${list.map(src => src.startsWith('shot:')
  ? `<img data-shot="${src.slice(5)}"${got(src) ? ` src="${got(src)}"` : ''} alt="Image from ${esc(who)}">` : `<img src="${src}" alt="Image from ${esc(who)}">`).join('')}</div>` : '';
// O191: a provider profile's chats (/usage profiles), outside the Claude totals; its cost is the adapter's estimate, never a
// Claude bill. Drawn whatever /usage's state: state counts Claude records only. Old daemon (no profiles): nothing.
export const profileLines = (usage, cls = 'sm') => (usage.profiles ?? []).map(p => `<p class="${cls}" data-profile>${esc(p.name)} (profile): ${p.inputTokens.toLocaleString()} input · ${p.outputTokens.toLocaleString()} output tokens · ${p.turns} turn${p.turns === 1 ? '' : 's'} · $${p.costUsd.toFixed(2)} estimated at Claude prices, not billed by Claude</p>`).join('');
// Mission Control's Usage list items; an agent's name and text are the daemon's, so both are escaped here.
export const limitItems = (limits, names) => limitLines(limits, names).map((l) => `<li class="sm${l.stale ? ' muted' : ''}"><b>${esc(l.name)}</b> ${esc(l.text)}${esc(l.spent)}</li>`).join('');
// The Usage card's one line: the first agent with a reading, else the first agent's line.
export const limitCard = (limits, names) => { const lines = limitLines(limits, names); return lines.find((l) => limits[l.id]) ?? lines[0]; };

// A workspace image from the Files pane, desktop and phone (rows 23/26/27 adds): read-only, through GET /files/image, which names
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
// lists are not known yet (they arrive when one chat of it has started). O170: the Model pick shows what the file holds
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

// O301: what a remote still lacks after an update (apps/server/deps.mjs ensureDependencies), as its own notice.
// Only these phases come after the dependency check; before it the job's list is still empty, which is not "all fixed".
export const AFTER_CHECK = new Set(['waiting-turns', 'restarting', 'done']);
export const SETUP_NAMES = { tmux: 'tmux', ssh: 'SSH client', sandbox: 'Window sandbox rule', node: 'Node' };
// Items P9 runs on without: ssh is only for Remote mode, and the sandbox rule only for a window opened on that computer.
export const OPTIONAL = new Set(['ssh', 'sandbox']), WINDOW_ONLY = new Set(['sandbox']);
export function setupNotice(missing) {
  const fresh = (Array.isArray(missing) ? missing : []).filter(m => typeof m?.id === 'string');
  const n = fresh.length + ' item' + (fresh.length === 1 ? '' : 's');
  return { fresh, txt: !fresh.length ? '' : (fresh.every(m => OPTIONAL.has(m.id)) ? 'Optional setup on the remote: ' : 'Setup needed on the remote: ') + n };
}
// O301 part 4: told once per item per remote until its command changes. The record is the page's `eh-setup:<host>`:
// { id: { command, why, state: 'shown' | 'dismissed' } }; an id not in it is absent. One event at a time:
//   update: an authoritative phase with a missing array lists an item: absent, or a new command -> shown, told; the same
//     command -> nothing. An item the array lacks -> absent (fixed; told again if it comes back). A phase before the
//     check, or one with no array (an older daemon's done, rolled-back): nothing.
//   dismiss: the user pressed Dismiss in the alert's dialog, from the Notification Center or the toast (not a toast fading): each item it showed
//     goes dismissed, only if the record still has that command (a stale alert changes nothing).
// Opening a dialog writes nothing. The alert is drawn from the record (setupShown), so a second window draws the same one.
export function setupStep(record, ev) {
  const rec = { ...record }, told = [];
  if (ev.type === 'update') {
    if (!AFTER_CHECK.has(ev.phase) || !Array.isArray(ev.missing)) return { record: rec, told };
    const listed = setupNotice(ev.missing).fresh, ids = new Set(listed.map(m => m.id));
    for (const id of Object.keys(rec)) if (!ids.has(id)) delete rec[id];
    for (const m of listed) {
      const command = m.command ?? '', had = rec[m.id];
      if (had?.command === command) { rec[m.id] = { ...had, why: m.why ?? had.why }; continue; }
      rec[m.id] = { command, why: m.why ?? '', state: 'shown' }; told.push(m.id);
    }
  } else if (ev.type === 'dismiss') {
    for (const m of ev.setup ?? []) if (rec[m.id]?.state === 'shown' && rec[m.id].command === (m.command ?? '')) rec[m.id] = { ...rec[m.id], state: 'dismissed' };
  }
  return { record: rec, told };
}
// The items the remote's alert lists: its shown ones, in the record's order.
export const setupShown = record => Object.entries(record).filter(([, v]) => v?.state === 'shown').map(([id, v]) => ({ id, why: v.why, command: v.command || null }));
export const setupHtml = a => `<p>P9 never runs an admin command by itself. To add an item, paste its command in a terminal on ${esc(a.host)}; it asks for that computer's password.</p>`
  + a.setup.map(m => `<h4>${esc(SETUP_NAMES[m.id] ?? m.id)}</h4><p>${esc(m.why ?? '')}</p>${WINDOW_ONLY.has(m.id) ? '<p class="muted sm">Nothing is broken on this connection without it.</p>' : ''}`
    + (m.command ? copyCode(`<pre><code>${esc(m.command)}</code></pre>`) : m.id === 'node' ? '' : '<p class="muted sm">P9 knows no install command for this computer.</p>')).join('');
// O12 piece 3 (#617 r2): whether a folder answer replaces what a window shows. A read answers with a 'folder' event, so a
// cursor newer than the shown one wins; an answer with no cursor (the transport failed, a 503) replaces only an empty line.
export const folderTakes = (cursor, shownAt) => (typeof cursor === 'number' ? cursor > (shownAt ?? -1) : shownAt === undefined);
// U11 macro card. A run row is replaced only by the same run at the same or a later
// state, so a late snapshot never undoes a newer one. Kept: every live run and the newest run of each macro.
const RUN_ORDER = { starting: 0, running: 1, ending: 2 }, runOrder = r => RUN_ORDER[r.state] ?? 3, runLive = r => runOrder(r) < 3;
export function mergeRun(list, run) {
  const old = list.find(r => r.id === run.id);
  if (old && runOrder(run) < runOrder(old)) return list;
  const seen = new Set();
  return [...list.filter(r => r.id !== run.id), run].sort((a, b) => b.started - a.started).filter(r => runLive(r) || !seen.has(r.macro) && seen.add(r.macro));
}
// The card's rows: one per macro (its newest run), live ones first.
export const cardRows = list => { const seen = new Set(), rows = list.filter(r => !seen.has(r.macro) && seen.add(r.macro)); return [...rows.filter(runLive), ...rows.filter(r => !runLive(r))]; };
// The card's one loader: one read per key in flight or done; only a key's newest read lands (forget or reset drops the
// older one). Any failed read (#645 R2-3: a 409 outcome-unknown too) is forgotten after a backoff, wait ms doubling per
// failure in a row up to a minute, so the next draw reads again (later redraws).
export function cardLoader(call, later, wait = 2000) {
  const reads = new Map(), tries = new Map();
  return {
    load(key, action, payload, put, fail) {
      if (reads.has(key)) return;
      const me = {}; reads.set(key, me);
      const failed = r => { if (reads.get(key) !== me) return; fail?.(r); const n = tries.get(key) ?? 0; tries.set(key, n + 1);
        later(() => { if (reads.get(key) === me) reads.delete(key); }, Math.min(wait * 2 ** n, 60000)); };
      call(action, payload).then(r => { if (reads.get(key) !== me) return; if (r.status === 200) { tries.delete(key); put(r.body); } else failed(r); }, () => failed(null));
    },
    forget: key => reads.delete(key),
    reset: () => { reads.clear(); tries.clear(); },
  };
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
// Why a save failed, in words, desktop and /next; the daemon's code word stays at the end for a bug report. host: the remote P9's, if any.
export function saveWords(r, host) {
  const code = r.body?.error || r.body?.code || String(r.status), on = host ? ' on ' + host : '';
  const words = { 'registry-read-only': 'P9 keeps this file read-only (it holds Mission Control button commands)',
    'request-refused': 'P9 refused it: a locked or protected name, or not a text file',
    'daemon-unavailable': 'P9' + on + ' did not answer; check the connection and try again',
    'daemon-outdated': 'P9' + on + ' is older than this app; update it, then try again',
    'not-linked': 'the link to ' + (host || 'that machine') + ' is gone or needs checking in Settings',
    'link-unknown': 'P9 could not check the link to ' + (host || 'that machine') + '; try again',
    'chat-moved': 'this chat is not' + (on || ' there') + ' any more; copy your text, then open the file from the chat again',
    'outcome-unknown': 'no answer came' + (host ? ' from ' + host : '') + ', so it may or may not have saved; try again',
    EACCES: 'no permission to write it', EPERM: 'no permission to write it', EROFS: 'the disk is read-only', ENOSPC: 'the disk is full',
    EDQUOT: 'the disk quota is full', EBUSY: 'the file is busy; try again', ENOENT: 'its folder is gone' }[code];
  return (words || 'P9 could not write it') + (['not-linked', 'link-unknown', 'chat-moved'].includes(code) ? '' : ' (' + code + ')');
}
// Why a file did not open, in words, naming the machine it was looked for on (name; none: the one this P9 runs on, unnamed).
// A storage fault keeps its code. far: on a linked machine, not this window's own.
export function openWords(code, name, far = false) {
  const on = name || 'the computer P9 runs on', words = { 'not-found': 'This file is not on ' + on + '.', 'daemon-unavailable': on[0].toUpperCase() + on.slice(1) + ' did not answer, so P9 cannot open this file now.',
    'not-linked': 'The link to ' + on + ' is gone or needs checking in Settings.', 'link-unknown': 'P9 could not check the link to ' + on + '. Try again.', 'chat-moved': 'This chat is not on ' + on + ' any more. Open the file from the chat again.' };
  if (far) words['request-refused'] = on + ' did not open this file: a locked or protected name, or not a text file in its workspace.';
  return Object.hasOwn(words, code) ? words[code] : 'Not readable' + (far ? ' on ' + on : '') + ': ' + code;
}
// The Files pane's Current project folder, desktop and /next: a P9 project, or one whose work folder is absolute (Unrestricted;
// /files/list refuses it as a workspace path), is read by its id; a linked one by its work folder; null: no project folder,
// so the caller falls back to the chat's own.
const ABSOLUTE = /^(\/|[A-Za-z]:[\\/]|\\\\)/;
export const filesRoot = p => p?.work?.kind === 'p9' || ABSOLUTE.test(p?.work?.folder) ? ':project-files/' + p.id : p?.work?.folder ?? null;

// A stopped turn's end-of-turn line, from the reason its cancel sent (server.mjs /chat/:id/cancel). A reason with no words
// here, or none, keeps the old line with the agent's stop reason. sep: ': ' on the desktop, ' · ' on the phone.
const BUTTON = 'Stopped with the Stop button.', PHONE = 'Stopped from the phone.', NOW = 'Stopped to send your message now.';
const STOPPED = { 'escape-key': 'Stopped by Escape.', 'stop-button': BUTTON, 'next-stop': BUTTON, 'phone-stop': PHONE, 'phone-bar-stop': PHONE,
  'sprint-stop': 'Stopped from the Sprint View.', 'sprint-restart': 'Restarted from the Sprint View.', 'stop-chat': 'Stopped by another chat.',
  'send-now': NOW, interrupt: NOW };
export const stopSaid = (d, sep) => Object.hasOwn(STOPPED, d.reason ?? '') ? STOPPED[d.reason] : 'Turn ended' + sep + d.stopReason;

// The usage ping's one sentence: Settings, the setup wizard's You step and What's new (SECURITY.md § Usage ping).
export const PING_NOTE = 'Sends a random ID for this install, the P9 version and the system (Linux, Windows or Mac), once a day at most, so the project can count who uses which version. Nothing else: no chats, files, names or addresses. Off forgets the ID. This machine only.';
