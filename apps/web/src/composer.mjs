// Sending while a turn runs (CP1; the 2026-10-24 decision: a chip with Steer / Queue / Cancel, as in the agents' own
// terminals; O-702: desktop and phone show the same three, Steer / Queue / Interrupt, with the same
// titles as the phone's card). Steer (Enter) goes into the turn when its current tool call ends;
// Queue (Tab) goes after the turn; Interrupt (Ctrl Enter) stops the turn and sends now; Cancel (Esc) ends the turn and the
// text stays in the box. The daemon holds Steer and Queue (chat.mjs hold), so they survive a window restart; the window
// lists what it holds, each with an x that takes it back into the box.
import { esc, svg } from './helpers.mjs';

const button = (attr, label, key, title) => `<button data-slot="button" data-variant="ghost" data-size="sm" ${attr} title="${title}">${label} <kbd>${key}</kbd></button>`;
export const chip = () => `<span class="hint" role="group" aria-label="Send while the agent works">`
  + button('data-when="steer"', 'Steer', 'Enter', 'Send into this turn when its current step ends')
  + button('data-when="queue"', 'Queue', 'Tab', 'Send when this turn ends')
  + button('data-when="now"', 'Interrupt', 'Ctrl Enter', 'Stop this turn and send this now')
  + button('data-cancel', 'Cancel', 'Esc', 'Stop this turn; your text stays in the box') + '</span>';

// The messages the daemon holds for this turn, above a demo chat's local queue. No send-now on a note (it starts no turn)
// or on one a sprint pause holds (it waits for the resume, outside this turn).
// A2 step 3: the pencil (the window's own messages only) edits one where it waits (the newline after <textarea> is the one the
// HTML parser drops, so a leading one the user typed stays); s.hedit is the open edit { id, text, was, base, saving, op }.
export const waiting = s => (s.held || []).map(h => `<div class="q" data-key="${esc(h.id)}" data-held="${esc(h.id)}">${s.hedit?.id === h.id ? `<textarea name="heldEdit" rows="2"${s.hedit.saving != null ? ' readonly title="Saving…"' : ''} aria-label="${s.hedit.saving != null ? 'Saving this edit' : 'Edit this queued message (Enter saves, Esc cancels)'}">\n${esc(s.hedit.text)}</textarea>` : `<span>${h.when === 'queue' ? 'Queued' : 'After this step'}: ${esc(h.text)}</span>${h.info || h.fixed || h.when === 'pause' || s.held.some(x => x.id === s.hedit?.id) ? '' : `<button data-key="e" title="Edit it where it waits" data-hedit="${esc(h.id)}">${svg.edit}</button>`}`}${h.info || h.when === 'pause' ? '' : `<button data-key="n" title="Send this now (stops this turn)" data-unhold="${esc(h.id)}" data-now>${svg.bolt}</button>`}<button data-key="x" title="Take it back into the box" data-unhold="${esc(h.id)}">${svg.x}</button></div>`).join('');

// O109: everything waiting (held, then the local queue) is one strip (kept open while an edit is open in it), "N queued", so 30 waiting messages cannot push the box
// off the screen. Open while it is short (up to 3), shut past that; the user's own open or shut (s.queueOpen) wins.
// ponytail: an open strip's list scrolls inside 30vh.
// O125 (4): with how long the oldest one has waited (since: chat-view's ticking age), so a stuck queue shows: held ones and
// the local queue (an agent without steering, { t, at }) alike. One kept by an older build has no time and adds to the count only.
export const strip = (s, since, local) => { const n = (s.held?.length ?? 0) + s.queue.length, at = Math.min(...[...(s.held ?? []), ...s.queue].map(h => h.at || Infinity));
  return `<details class="queue" data-queue${s.queueOpen ?? (n <= 3 || s.hedit) ? ' open' : ''}><summary>${n} queued${at < Infinity ? ', oldest waiting ' + since(at) : ''}</summary><div class="qs">${waiting(s)}${local}</div></details>`; };

// What a key in the box does while a turn runs: 'steer', 'queue', 'cancel', or null (the box keeps the key).
export const turnKey = e => e.shiftKey || e.altKey || e.ctrlKey || e.metaKey ? null : { Enter: 'steer', Tab: 'queue', Escape: 'cancel' }[e.key] ?? null;
// A moment on both clocks, and the time since it: a wall clock set back does not make it recent again, and time asleep,
// which performance.now() skips on Linux, still counts. No moment yet: forever ago.
export const stamp = () => ({ mono: performance.now(), wall: Date.now() });
export const msSince = at => at ? Math.max(performance.now() - at.mono, Date.now() - at.wall) : Infinity;
// What Escape in the box does while a turn runs. 'pass': an IME composition or a popup over the box owns the key, so it
// is left alone. 'stop': the user pressed another key or the pointer in this window within ESC_FRESH ms before it.
// 'again': nobody acted lately (a key sent to the window from elsewhere, with nobody at it, stopped turns), so it asks
// for a second press. idle: the ms since that last key or pointer press.
export const ESC_FRESH = 4000;
export const escapeDoes = (e, { popup, idle }) => e.isComposing || popup ? 'pass' : idle <= ESC_FRESH ? 'stop' : 'again';
export const ESC_AGAIN = 'Press Esc again to stop this turn.';
// A Stop tapped within STOP_GUARD ms of a send from this window was meant for Send (the button swapped under the finger,
// or a double tap): it is not taken, and STOP_AGAIN says why.
export const STOP_GUARD = 700;
export const STOP_AGAIN = 'Tap again to stop.';

// CP4: a tool's edit as a line diff (longest common subsequence): unchanged lines show 3 either side of a change, and a
// run of them cut out shows as one "⋯" line. ponytail: an n*m table, so an edit past 1M line pairs shows as all removed
// then all added; Myers' diff if those come up.
export const lineDiff = (a, b) => {
  const n = a.length, m = b.length, out = [];
  if (n * m > 1e6) return [...a.map(l => ['del', l]), ...b.map(l => ['add', l])];
  const L = Array.from({ length: n + 1 }, () => new Uint32Array(m + 1));
  for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) L[i][j] = a[i] === b[j] ? L[i + 1][j + 1] + 1 : Math.max(L[i + 1][j], L[i][j + 1]);
  for (let i = 0, j = 0; i < n || j < m;) {
    if (i < n && j < m && a[i] === b[j]) { out.push(['ctx', a[i++]]); j++; }
    else if (i < n && (j === m || L[i + 1][j] >= L[i][j + 1])) out.push(['del', a[i++]]);
    else out.push(['add', b[j++]]);
  }
  const near = k => out.slice(Math.max(0, k - 3), k + 4).some(r => r[0] !== 'ctx');
  return out.flatMap((r, k) => r[0] !== 'ctx' || near(k) ? [r] : k > 0 && near(k - 1) ? [['ctx', '⋯']] : []);
};
export const textLines = t => typeof t === 'string' && t ? t.replace(/\n$/, '').split('\n') : [];
// O121 part 2: an edit's diff rows, up to max. A diff with _meta.hunks (a Codex git patch, acp-v2.mjs diffs) shows each hunk under
// an "@@ -old +new @@" line, and each file under its path when the edit wrote more than one; a v1 diff (no hunks) is the
// line diff of its old and new text, as before.
// _meta is open to any agent's extensions: only ['ctx'|'add'|'del', text] rows reach the renderer, any other entry is dropped.
// A hunk's start line is a whole number from 0 up, else 0; never coerced (an object whose toString is null throws).
const line = v => (Number.isInteger(v) && v >= 0 ? v : 0);
const okRow = r => Array.isArray(r) && (r[0] === 'ctx' || r[0] === 'add' || r[0] === 'del') && typeof r[1] === 'string';
// O222: whether a diff made its file. A v2 diff (hunks, no oldText: acp-v2.mjs diffs) says so in _meta.added; a v1 diff,
// or a v2 one stored before O222 (it still has oldText), is a created file when it has no old text.
const v2 = c => Array.isArray(c?._meta?.hunks) && c.oldText === undefined;
export const diffCreated = c => (v2(c) ? c._meta.added === true : c?.oldText == null || c.oldText === '');
// O121 part 4b: a v2 diff's marks (acp-v2.mjs diffs), each a header line before its hunks; one P9 did not write is not drawn.
export const diffDeleted = c => v2(c) && c._meta.deleted === true;
const str = v => typeof v === 'string' && v;
const marks = c => (v2(c) ? [diffDeleted(c) && 'Deleted', str(c._meta.from) && 'Renamed from ' + c._meta.from, c._meta.binary === true && 'Binary file: the change is not shown', str(c._meta.mode) && 'Mode ' + c._meta.mode].filter(Boolean).map(t => ['hunk', t]) : []);
// F10 B: the first changed line of one diff, in the file as it is after the edit. A v2 diff: its first hunk's new-side start plus
// the unchanged rows before its first + or -. Old and new text: the line the agent reported in the call's locations (at), as it is:
// ACP makes it a line of the file, not the start of the diff's text (#606 review). Else the ACP diff is the whole file: 1 plus the
// lines the two texts share at the top.
// ponytail: an edited piece with no reported line (an in-progress call kept as the newest) counts from line 1.
export const diffLine = (c, at) => {
  if (v2(c)) { const h = c._meta.hunks.find(h => Array.isArray(h?.rows)); return h ? Math.max(1, line(h.new) + Math.max(0, h.rows.findIndex(r => r?.[0] !== 'ctx'))) : 1; }
  const a = textLines(c.oldText), b = textLines(c.newText); let k = 0;
  while (k < a.length && k < b.length && a[k] === b[k]) k++;
  return Number.isSafeInteger(at) && at >= 1 ? at : 1 + k;
};
// named: every diff under its path (an approval's card), not only when there are more of them.
export const diffRows = (content, max, named) => {
  const list = (content || []).filter(c => c?.type === 'diff'), many = named || list.some(c => c._meta?.hunks) && new Set(list.map(c => c.path)).size > 1;
  return list.flatMap(c => [...(many ? [['file', typeof c.path === 'string' ? c.path : '']] : []), ...marks(c), ...(Array.isArray(c._meta?.hunks)
    ? c._meta.hunks.filter(h => Array.isArray(h?.rows)).flatMap(h => [['hunk', `@@ -${line(h.old)} +${line(h.new)} @@`], ...h.rows.filter(okRow)]) : lineDiff(textLines(c.oldText), textLines(c.newText)))]).slice(0, max);
};
