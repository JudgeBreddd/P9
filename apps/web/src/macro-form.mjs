// U11 PR3: the add/edit macro form, opened from the macro card's menu (macro-card.mjs imports it, so it loads with the card,
// never at startup). The daemon checks every field again on save (apps/server/macros.mjs save); this form says why first.
import { esc, svg } from './helpers.mjs';
import { canonKey } from '../../../packages/protocol/index.mjs';

export const keyHint = k => canonKey(k).replaceAll('+', ' ');
// A key press for the clash check: handed to each registry key(e) only, so nothing runs.
const fakeKey = combo => { const p = combo.split('+'), k = p.at(-1);
  return new KeyboardEvent('keydown', { ctrlKey: p.includes('Ctrl'), altKey: p.includes('Alt'), shiftKey: p.includes('Shift'), metaKey: p.includes('Meta'),
    code: /^\d$/.test(k) ? 'Digit' + k : k.length === 1 ? 'Key' + k : k, key: k.length === 1 && !p.includes('Shift') ? k.toLowerCase() : k }); };
// Keys P9 handles outside the registry (the editor's and a chat box's own keydown handlers).
const OWN = [['Save (the editor, and a chat box\'s drafts)', k => /(Ctrl|Meta)\+/.test(k) && k.endsWith('+S')],
  ['Paste as plain text', k => /(Ctrl|Meta)\+/.test(k) && k.includes('Shift+') && k.endsWith('+V')],
  ['Select, copy, cut, paste, undo or redo in a text box', k => /^(Ctrl|Meta)\+(Shift\+)?[ACVXYZ]$/.test(k)]];
const ICONS = ['play', 'bolt', 'term', 'send', 'check', 'files', 'search', 'history', 'edit', 'copy', 'ext', 'gear'];
const SWITCHES = [['settle', 'Run when the chat settles', 'When you stop, archive or delete the chat. One macro per project has this.'],
  ['openPreview', 'Open preview on run', 'Opens the preview URL when it runs. Needs a preview URL.']];
const PROMPT_NO = 'A prompt macro sends on a click or its key only: turn off the other switches and clear the preview URL.';
const ARGS_NO = 'A macro that asks for inputs runs on a click, its key, the phone or an agent only: turn off Run when the chat settles, or clear the inputs.';
// Inputs, one per line: a label, or "Label: a | b" for a list to pick from ("Label: a |" for a list of one).
const argsText = a => (a ?? []).map(x => typeof x === 'string' ? x : x.label + ': ' + x.choices.join(' | ') + (x.choices.length === 1 ? ' |' : '')).join('\n');
const argsOf = t => t.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const i = l.indexOf(':'), rest = i < 0 ? '' : l.slice(i + 1);
  return rest.includes('|') ? { label: l.slice(0, i).trim(), choices: rest.split('|').map(c => c.trim()).filter(Boolean) } : l; });
const WHY = { 'args-trigger': ARGS_NO, 'bad-input': 'An input is not one line, or not one of its choices.', 'inputs-needed': 'This macro asks for inputs: run it again to give them.', 'key-taken': 'Another macro in this project uses that key.', 'prompt-trigger': PROMPT_NO,
  'bad-url': 'The preview URL must be http or https on localhost, 127.0.0.1 or [::1].',
  'bad-key': 'A key needs Ctrl, Alt or Meta with a letter or digit, or an F key.', 'too-long': 'The command or prompt is over 4,000 characters.',
  'too-many-macros': 'This project has 50 macros, the most it keeps.', 'macros-file-invalid': 'This project\'s macros file has entries P9 cannot read, so P9 does not write to it. Fix the file first.',
  'macros-file-changed': 'This project\'s macros file changed on disk while P9 wrote it, so nothing changed. Try again, or Cancel and open the form again to see the file as it is now.',
  'macro-changed': 'This macro changed since the form opened. Cancel and open it again to see the change.', 'unknown-macro': 'This macro is gone from the project.',
  'desktop-only': 'Macros are added and edited in the desktop app.', 'request-refused': 'P9 refused this macro. Check each field.' };

// The dialog while its request is out. Escape is refused at its keydown: a refused cancel event lets the next Escape through.
let shut = null;
addEventListener('keydown', e => { if (e.key === 'Escape' && shut?.open) e.preventDefault(); }, true);

// project: {id, name}; macros: its list as the card has it; macro: the one to edit (none: a new one).
// saved(m): after a save (m) or a delete (null); run(m): the play button's run, after its save.
export function macroForm(outer, { project, macros, macro, saved, run }) {
  const dlg = document.getElementById('mfDlg') || document.body.appendChild(Object.assign(document.createElement('dialog'), { id: 'mfDlg', className: 'pj-dlg mf-dlg' }));
  const m = macro ?? { kind: 'command' }, id = macro?.id ?? crypto.randomUUID(), icon = m.icon ?? '';
  const ico = k => svg[k] ?? (m.kind === 'prompt' ? svg.send : svg.play);
  dlg.setAttribute('aria-labelledby', 'mfT');
  dlg.innerHTML = `<form novalidate><fieldset class="mf-all"><h2 id="mfT">${macro ? 'Edit macro' : 'Add macro'}</h2>
    <p class="body2">A command or prompt for every chat in <b>${esc(project.name)}</b>.</p>
    <div class="mf-name"><button type="button" class="mf-ico" data-mf-icon aria-expanded="false" aria-label="Icon" title="Icon">${ico(icon)}</button>
      <input data-slot="input" name="name" maxlength="60" value="${esc(m.name ?? '')}" placeholder="Name" aria-label="Name" autocomplete="off">
      <button type="button" data-slot="button" data-variant="outline" data-size="sm" data-mf-play title="Save and run it in this chat">${svg.play}<span>Save and run</span></button></div>
    <div class="mf-icons" role="radiogroup" aria-label="Icon" hidden>${['', ...ICONS].map(k => `<label title="${k || 'Default'}"><input type="radio" name="icon" value="${k}"${k === icon ? ' checked' : ''}>${ico(k)}</label>`).join('')}</div>
    <fieldset class="mf-kind"><legend>Kind</legend><div class="mf-seg">${['command', 'prompt'].map(k => `<label><input type="radio" name="kind" value="${k}"${m.kind === k ? ' checked' : ''}>${k === 'command' ? 'Command' : 'Prompt'}</label>`).join('')}</div></fieldset>
    <label>Key<input data-slot="input" name="key" readonly value="${esc(m.key ? canonKey(m.key) : '')}" placeholder="Press a shortcut"><span class="quiet">Ctrl, Alt or Meta with a letter or digit, or an F key. Backspace clears it. It works in this project's chats.</span></label>
    <label><span data-mf-body-label>${m.kind === 'prompt' ? 'Prompt' : 'Command'}</span><textarea data-slot="textarea" name="body" maxlength="4000" rows="3" spellcheck="false">${esc((m.kind === 'prompt' ? m.text : m.command) ?? '')}</textarea></label>
    <label>Preview URL<input data-slot="input" name="url" value="${esc(m.url ?? '')}" placeholder="http://localhost:5173" autocomplete="off"><span class="quiet">Optional. A page the command serves, on the machine it runs on.</span></label>
    <label data-mf-inputs>Inputs<textarea data-slot="textarea" name="inputs" rows="2" spellcheck="false" placeholder="PR number&#10;Row: G2 | G3">${esc(argsText(m.args))}</textarea><span class="quiet">Optional, up to 4, one per line: a label, or “Label: one | two” to pick from a list. P9 asks for them on each run and hands each to the command as its own argument, never as command text: use $1 to $4 or "$@" ($args in PowerShell).</span></label>
    <fieldset class="mf-sws"><legend>When it runs</legend>${SWITCHES.map(([k, b, s]) => `<label class="mf-sw"><span><b>${b}</b><small>${s}</small></span><input type="checkbox" role="switch" name="${k}"${m[k] ? ' checked' : ''}></label>`).join('')}
</fieldset>
    <div class="mf-foot"><p class="quiet" data-mf-roles hidden></p><p class="err" role="alert"></p>
    <div class="btns">${macro ? `<button type="button" data-slot="button" data-variant="ghost" data-size="sm" class="mf-del" data-mf-delete>Delete</button>` : ''}<button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-mf-cancel>Cancel</button><button type="submit" data-slot="button" data-variant="default" data-size="sm">Save</button></div>
    <div class="btns mf-ask" data-mf-ask hidden><span>Delete “${esc(m.name ?? '')}”? It goes from every chat in this project.</span><button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-mf-keep>Keep it</button><button type="button" data-slot="button" data-variant="destructive" data-size="sm" data-mf-confirm>Delete macro</button></div></div></fieldset></form>`;
  const f = dlg.querySelector('form'), el = n => f.elements[n], err = f.querySelector('.err'), roles = f.querySelector('[data-mf-roles]');
  const kind = () => el('kind').value, others = macros.filter(x => x.id !== id);
  // Open preview needs a URL; the role note names the macro a save takes the role from.
  const sync = () => {
    const on = !!el('url').value.trim(); el('openPreview').disabled = !on; if (!on) el('openPreview').checked = false;
    f.querySelector('[data-mf-body-label]').textContent = kind() === 'prompt' ? 'Prompt' : 'Command';
    f.querySelector('[data-mf-inputs]').hidden = kind() === 'prompt';
    const takes = [['settle', 'stops running when the chat settles']].flatMap(([k, t]) => el(k).checked ? others.filter(x => x[k]).map(x => `“${x.name}” ${t}.`) : []);
    roles.hidden = !takes.length; roles.textContent = takes.length ? 'Saving this: ' + takes.join(' ') : '';
  };
  f.oninput = f.onchange = () => { err.textContent = ''; sync(); };
  sync();
  f.querySelector('[data-mf-icon]').onclick = e => { const g = f.querySelector('.mf-icons'); g.hidden = !g.hidden; e.currentTarget.setAttribute('aria-expanded', String(!g.hidden)); };
  f.querySelectorAll('[name=icon]').forEach(r => r.onchange = () => { f.querySelector('[data-mf-icon]').innerHTML = ico(r.value); f.querySelector('.mf-icons').hidden = true; });
  // The key box takes the press itself: no shortcut runs from it. Tab moves on and Escape closes the form, as anywhere.
  el('key').onkeydown = e => {
    if (e.key === 'Tab' || e.key === 'Escape') return;
    e.preventDefault(); e.stopPropagation(); err.textContent = '';
    if ((e.key === 'Backspace' || e.key === 'Delete') && !e.ctrlKey && !e.altKey && !e.metaKey) { el('key').value = ''; return; }
    const c = canonKey(e); if (c && (/(Ctrl|Alt|Meta)\+/.test(c) || /^(Shift\+)?F\d+$/.test(c))) el('key').value = c;
  };
  const fields = () => { const k = kind(), out = { name: el('name').value.trim(), kind: k, [k === 'prompt' ? 'text' : 'command']: el('body').value.trim() };
    const ic = f.querySelector('[name=icon]:checked')?.value; if (ic) out.icon = ic;
    if (el('key').value) out.key = el('key').value; if (el('url').value.trim()) out.url = el('url').value.trim();
    for (const [s] of SWITCHES) if (el(s).checked) out[s] = true;
    const args = k === 'command' && argsOf(el('inputs').value); if (args?.length) out.args = args;
    return out; };
  const why = x => { if (!x.name) return 'Give it a name.';
    if (!(x.command ?? x.text)) return x.kind === 'prompt' ? 'Write the prompt it sends.' : 'Write the command it runs.';
    if (x.kind === 'prompt' && (x.url || ['settle', 'openPreview'].some(s => x[s]))) return PROMPT_NO;
    if (x.args?.length > 4) return 'Up to 4 inputs.';
    if (x.args?.some(a => { const l = a.label ?? a; return !l || l.length > 60 || a.choices?.some(c => c.length > 200); })) return 'Each input needs a label of up to 60 characters; each choice up to 200.';
    if (x.args && x.settle) return ARGS_NO;
    if (!x.key) return null;
    const own = OWN.find(([, t]) => t(x.key))?.[0] ?? outer.cmds?.clash(fakeKey(x.key), 'macros'), dup = others.find(o => o.key && canonKey(o.key) === x.key);
    return own ? `${keyHint(x.key)} is P9's key for “${own}”. Pick another key.` : dup ? `“${dup.name}” already uses ${x.key}. Pick another key.` : null; };
  // While Save, Save and run or Delete is out the form is shut: every field and button off (the fieldset) and Escape refused
  // (shut), so the answer always meets the form that asked and nothing typed meanwhile is lost.
  let busy = false;
  const all = f.querySelector('.mf-all'), lock = on => { busy = on; all.disabled = on; shut = on ? dlg : null; };
  const send = async (action, body, fail) => {
    lock(true);
    const r = await outer.liveChat.call(action, { id: project.id, macro: id, ...body }, { quiet: true }).finally(() => lock(false));
    if (r.status === 200) { dlg.close(); return r.body; }
    err.textContent = WHY[r.body?.error] ?? `${fail} (${r.body?.error || r.status}).`;
  };
  const save = async () => {
    const x = fields(), no = why(x); if (no || busy) { err.textContent = no ?? ''; return null; }
    const ok = await send('saveMacro', { ...(macro && { rev: macro.rev }), fields: x }, 'Not saved'); if (!ok) return null;
    const SAYS = { settle: 'stops running when the chat settles' };
    for (const g of ok.released ?? []) outer.toast({ kind: 'macro', txt: `“${g.name}” ${g.roles.map(k => SAYS[k]).join(' and ')}.` }, true);
    saved(ok.macro); return ok.macro;
  };
  f.onsubmit = e => { e.preventDefault(); save(); };
  f.querySelector('[data-mf-play]').onclick = async () => { const s = await save(); if (s) run(s); }; // the rev the save answered
  f.querySelector('[data-mf-cancel]').onclick = () => dlg.close();
  const ask = on => { f.querySelector('[data-mf-ask]').hidden = !on; f.querySelector('.btns:not(.mf-ask)').hidden = on; };
  if (macro) {
    f.querySelector('[data-mf-delete]').onclick = () => { ask(true); f.querySelector('[data-mf-keep]').focus(); };
    f.querySelector('[data-mf-keep]').onclick = () => ask(false);
    f.querySelector('[data-mf-confirm]').onclick = async () => { // the rev the form opened with: one changed since is refused
      if (busy) return;
      if (await send('deleteMacro', { rev: macro.rev }, 'Not deleted')) saved(null); else ask(false);
    };
  }
  dlg.showModal(); el('name').focus();
}

// The inputs a macro asks for, before a run: one box or list per input. Resolves with the values in order, or null on
// Cancel or Escape. Each value is one line (the daemon checks again).
export function askInputs(m) {
  const dlg = document.getElementById('miDlg') || document.body.appendChild(Object.assign(document.createElement('dialog'), { id: 'miDlg', className: 'pj-dlg mf-dlg' }));
  dlg.setAttribute('aria-labelledby', 'miT');
  dlg.innerHTML = `<form novalidate><h2 id="miT">Run ${esc(m.name)}</h2>${m.args.map((a, i) => a.choices
    ? `<label>${esc(a.label)}<select data-slot="input" name="i${i}">${a.choices.map(c => `<option value="${esc(c)}">${esc(c)}</option>`).join('')}</select></label>`
    : `<label>${esc(a)}<input data-slot="input" name="i${i}" maxlength="1000" autocomplete="off" spellcheck="false"></label>`).join('')}
    <div class="mf-foot"><div class="btns"><button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-mi-cancel>Cancel</button><button type="submit" data-slot="button" data-size="sm">${svg.play}<span>Run</span></button></div></div></form>`;
  const f = dlg.querySelector('form');
  return new Promise(done => {
    f.onsubmit = e => { e.preventDefault(); const v = m.args.map((_, i) => f.elements['i' + i].value); dlg.close(); done(v); };
    f.querySelector('[data-mi-cancel]').onclick = () => dlg.close();
    dlg.onclose = () => done(null); // after a submit the promise has its values already
    dlg.showModal(); f.elements.i0.focus();
  });
}
