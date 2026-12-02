// To-do rows (phase 8, Round 5b): a section's checklists as Done / Snooze rows. K9 reads them through P9's
// mission('checklist', { id }) and writes one mark through mission('checklistSet', { id, path, hash, row, mark }), the
// same write P9's own Mission page makes (mission.mjs checklistSet: one mark from the space's marks, over the hash read).
// Which mark means what comes from the marks' labels: Done = "x" (else a label "Done"), Not done = " " (else a label
// "Not done" / "Open" / "To do"), Snoozed = a label starting "Snooz". No Snoozed mark in the space: no Snooze button.
// A plain Snoozed mark has no date: P9 keeps one fixed mark per row.
const list = (v) => (Array.isArray(v) ? v : []);

export function markKinds(marks) {
  const e = marks && typeof marks === 'object' ? Object.entries(marks).filter(([, v]) => typeof v === 'string') : [];
  const by = (re) => e.find(([, v]) => re.test(v.trim()))?.[0] ?? null;
  const has = (k) => e.some(([key]) => key === k);
  return {
    done: has('x') ? 'x' : by(/^done$/i),
    open: has(' ') ? ' ' : by(/^(not done|open|to ?do)$/i),
    snooze: by(/^snooz/i),
  };
}

// 'done' | 'snoozed' | 'open': any mark that is not Done or Snoozed counts as open.
export const rowState = (mark, k) => (k.done !== null && mark === k.done ? 'done' : k.snooze !== null && mark === k.snooze ? 'snoozed' : 'open');

// P9's checklist answer -> { kinds, open, snoozed, done }, each a list of { f, n, text, mark, readOnly } in file order.
export function todoGroups(answer) {
  const kinds = markKinds(answer?.marks);
  const out = { kinds, open: [], snoozed: [], done: [] };
  list(answer?.files).forEach((file, f) => list(file?.rows).forEach((r) => {
    if (!Number.isInteger(r?.n) || typeof r.text !== 'string') return;
    out[rowState(r.mark, kinds)].push({ f, n: r.n, text: r.text, mark: r.mark, readOnly: Boolean(file.readOnly) });
  }));
  return out;
}

// What each button does: verb -> the mark it writes. null = this space can't (no such mark).
export const VERBS = { done: 'done', snooze: 'snooze', wake: 'open', undone: 'open' };
export const markFor = (verb, kinds) => (Object.hasOwn(VERBS, verb) ? kinds[VERBS[verb]] : null);

// The checklistSet body for row n of file f, or null when the row, file or mark is not there.
export function setBody(id, answer, f, n, mark) {
  const file = list(answer?.files)[f];
  if (!file || typeof file.path !== 'string' || typeof file.hash !== 'string' || file.readOnly) return null;
  if (!list(file.rows).some((r) => r?.n === n) || typeof mark !== 'string' || !Object.hasOwn(answer.marks ?? {}, mark)) return null;
  return { id, path: file.path, hash: file.hash, row: n, mark };
}

// What the status line says after a write.
const SAID = { done: 'Done', snooze: 'Snoozed', wake: 'Back on the list', undone: 'Not done', undo: 'Undone' };
const WORDS = {
  'hash-conflict': 'The file changed on disk since it was shown. It is shown again; nothing was written.',
  'not-found': 'The to-do file is not there any more.',
  'unknown-id': 'This list is no longer in the space.',
  'request-refused': 'P9 refused that mark. Nothing was written.',
};
export function todoWords(verb, text, r) {
  if (r?.status === 200) return { ok: true, text: `${SAID[verb] ?? 'Saved'}: ${text}` };
  const code = r?.body?.reason || r?.body?.error || (r ? String(r.status) : 'no answer');
  return { ok: false, text: WORDS[code] ?? `Not saved (${code}).` };
}

// The rows, escaped. shown: the folds that are open ('snoozed', 'done'). say: the status line's { text, ok, undo }.
export function todoHtml(answer, esc, icon, shown = new Set(), say = null) {
  const g = todoGroups(answer), k = g.kinds;
  const btn = (verb, r, label, body, cls) => `<button type="button" class="${cls}" data-k9s="todo" data-verb="${verb}" data-f="${r.f}" data-n="${r.n}" aria-label="${esc(label + ': ' + r.text)}"`
    + (r.readOnly ? ' title="File protection is on"' : '')
    + `${verb === 'undone' ? ' aria-pressed="true"' : verb === 'done' ? ' aria-pressed="false"' : ''}${r.readOnly ? ' disabled' : ''}>${body}</button>`;
  const row = (r, state) => `<li class="k9-todo-row" data-state="${state}">`
    // the Done circle is one toggle: the same name, aria-pressed says which way; none when the space has no mark to write
    + (state === 'snoozed' ? `<span class="k9-todo-i" aria-hidden="true">${icon('clock')}</span>`
      : markFor(state === 'done' ? 'undone' : 'done', k) === null ? '<span class="k9-todo-i" aria-hidden="true"></span>'
        : btn(state === 'done' ? 'undone' : 'done', r, 'Done', icon('check'), 'k9-tick'))
    + `<span class="k9-todo-t">${esc(r.text)}</span>`
    + (state === 'open' && k.snooze !== null ? btn('snooze', r, 'Snooze', icon('clock'), 'k9-todo-act') : '')
    + (state === 'snoozed' ? `<em>snoozed</em>${k.open !== null ? btn('wake', r, 'Back on the list', 'Wake', 'k9-todo-act is-word') : ''}` : '')
    + '</li>';
  const fold = (key, name, rows) => (rows.length ? `<details class="k9-todo-more" data-g="${key}"${shown.has(key) ? ' open' : ''}>`
    + `<summary>${name} <small>${rows.length}</small></summary><ul class="k9-rows k9-todo">${rows.map((r) => row(r, key)).join('')}</ul></details>` : '');
  const ro = list(answer?.files).some((f) => f?.readOnly) ? '<p class="k9-note">Read-only: File protection is on.</p>' : '';
  return `<p class="k9-todo-n">${g.open.length} open</p>` + ro
    + (g.open.length ? `<ul class="k9-rows k9-todo">${g.open.map((r) => row(r, 'open')).join('')}</ul>` : '<p class="k9-note">Nothing open.</p>')
    + fold('snoozed', 'Snoozed', g.snoozed) + fold('done', 'Done', g.done)
    // the words show here; the widget speaks them from its own live region (section.mjs ck-live). No Undo when the old
    // mark is not one of the space's (P9 would refuse it).
    + `<p class="k9-note k9-todo-say${say && !say.ok ? ' k9-bad' : ''}">${say ? esc(say.text) : ''}`
    + `${say?.undo && Object.hasOwn(answer?.marks ?? {}, say.undo.mark) ? ' <button type="button" class="k9-todo-act is-word" data-k9s="todo-undo">Undo</button>' : ''}</p>`;
}
