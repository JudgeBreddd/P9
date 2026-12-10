// Widget settings and memory (builder 2026-12-01, option A). A widget folder's widget.json may list up to 8 settings;
// the tile menu's Settings… asks for them in the edit bar. A card may also keep a little memory (a timer's end time).
// K9 keeps both per space and widget key in this browser (k9.wset.v1.<space> = { key: { set: { id: value }, kept } }).
// The card gets them before its own scripts run (like data-view): window.p9settings (defaults filled in),
// window.p9kept (its last kept value, or null) and p9keep(value), which posts the value to K9 so the card never
// touches parent itself. Only folder widgets on the board keep anything; P9 Mission cards and previews don't.
// p9answer(askId, text) answers an Ask the same way; K9 takes it only from a widget that uses "asks" (card.mjs).
import { spaceKey } from './layout.mjs';
export const SET_MAX = 8, OPTIONS_MAX = 20, TEXT_MAX = 200, KEPT_MAX = 4096;
const TYPES = ['text', 'number', 'choice', 'check'];
const SID = /^[a-z][a-z0-9-]{0,31}$/;
const FIELDS = { text: ['default'], number: ['default', 'min', 'max'], choice: ['default', 'options'], check: ['default'] };
const str = (v, hi) => typeof v === 'string' && v.trim().length >= 1 && v.trim().length <= hi;

// widget.json's "settings" -> { settings: [{ id, label, type, default, options?, min?, max? }] } or { error } (a sentence).
export function parseSettings(list) {
  if (!Array.isArray(list) || !list.length || list.length > SET_MAX) return { error: `"settings" in widget.json must be a list of 1 to ${SET_MAX} settings.` };
  const out = [], seen = new Set();
  for (const [i, s] of list.entries()) {
    const at = `setting ${i + 1}`;
    if (!s || typeof s !== 'object' || Array.isArray(s)) return { error: `${at} in widget.json must be an object: { "id", "label", "type" }.` };
    if (!SID.test(s.id ?? '')) return { error: `${at} needs an "id": lowercase letters, digits and -, starting with a letter.` };
    if (seen.has(s.id)) return { error: `Two settings are called ${s.id}.` };
    seen.add(s.id);
    if (!str(s.label, 60)) return { error: `Setting ${s.id} needs a "label" of 1 to 60 characters.` };
    if (!TYPES.includes(s.type)) return { error: `Setting ${s.id} needs a "type": ${TYPES.join(', ')}.` };
    const extra = Object.keys(s).filter((k) => !['id', 'label', 'type', ...FIELDS[s.type]].includes(k));
    if (extra.length) return { error: `Setting ${s.id} has a field Bento does not know: ${extra.join(', ')}.` };
    const d = { id: s.id, label: s.label.trim(), type: s.type };
    if (s.type === 'choice') {
      if (!Array.isArray(s.options) || s.options.length < 2 || s.options.length > OPTIONS_MAX || !s.options.every((o) => str(o, 60)))
        return { error: `Setting ${s.id} needs "options": 2 to ${OPTIONS_MAX} names of up to 60 characters.` };
      d.options = s.options.map((o) => o.trim());
      if (new Set(d.options).size !== d.options.length) return { error: `Setting ${s.id} lists the same option twice.` };
      d.default = s.default ?? d.options[0];
      if (!d.options.includes(d.default)) return { error: `The "default" of setting ${s.id} must be one of its options.` };
    } else if (s.type === 'number') {
      for (const k of ['min', 'max', 'default']) if (s[k] !== undefined && !Number.isFinite(s[k])) return { error: `"${k}" of setting ${s.id} must be a number.` };
      if (s.min !== undefined) d.min = s.min;
      if (s.max !== undefined) d.max = s.max;
      if (d.min !== undefined && d.max !== undefined && d.min > d.max) return { error: `Setting ${s.id} has a "min" above its "max".` };
      d.default = s.default ?? d.min ?? 0;
      if (numberProblem(d, d.default)) return { error: `The "default" of setting ${s.id} is outside its min and max.` };
    } else if (s.type === 'check') {
      if (s.default !== undefined && typeof s.default !== 'boolean') return { error: `The "default" of setting ${s.id} must be true or false.` };
      d.default = s.default ?? false;
    } else {
      if (s.default !== undefined && !(typeof s.default === 'string' && s.default.length <= TEXT_MAX)) return { error: `The "default" of setting ${s.id} must be text of up to ${TEXT_MAX} characters.` };
      d.default = s.default ?? '';
    }
    out.push(d);
  }
  return { settings: out };
}

const numberProblem = (d, n) => (!Number.isFinite(n) ? 'Type a number.'
  : d.min !== undefined && n < d.min ? `Use ${d.min} or more.` : d.max !== undefined && n > d.max ? `Use ${d.max} or less.` : null);

// One field from the form (a string, or a boolean for check) -> { value } or { error } (a sentence for the field).
export function readSetting(d, raw) {
  if (d.type === 'check') return { value: raw === true || raw === 'on' };
  if (d.type === 'choice') return d.options.includes(raw) ? { value: raw } : { error: 'Pick one of the options.' };
  if (d.type === 'number') {
    const t = String(raw ?? '').trim(), n = t === '' ? NaN : Number(t);
    const p = numberProblem(d, n);
    return p ? { error: p } : { value: n };
  }
  const t = String(raw ?? '');
  return t.length > TEXT_MAX ? { error: `Keep it to ${TEXT_MAX} characters.` } : { value: t };
}

// The values a card sees: each stored value that still fits its setting, else the default.
export function valuesOf(defs, stored) {
  const out = {};
  for (const d of defs ?? []) {
    const v = stored?.[d.id];
    const ok = v !== undefined && (d.type === 'check' ? typeof v === 'boolean' : d.type === 'number' ? !numberProblem(d, v) && typeof v === 'number'
      : d.type === 'choice' ? d.options.includes(v) : typeof v === 'string' && v.length <= TEXT_MAX);
    out[d.id] = ok ? v : d.default;
  }
  return out;
}

export const wsetKey = (space) => 'k9.wset.v1.' + spaceKey(space);
export function loadWset(storage, space) {
  try {
    const v = JSON.parse(storage.getItem(wsetKey(space)) || '{}');
    if (!v || typeof v !== 'object' || Array.isArray(v)) return {};
    const out = {};
    for (const [k, e] of Object.entries(v)) {
      if (!e || typeof e !== 'object' || Array.isArray(e)) continue;
      const one = {};
      if (e.set && typeof e.set === 'object' && !Array.isArray(e.set)) one.set = e.set;
      if (e.kept !== undefined && !keptProblem(e.kept)) one.kept = e.kept; // over 4 KB (edited by hand): dropped
      if (Object.keys(one).length) out[k] = one;
    }
    return out;
  } catch { return {}; }
}
export function saveWset(storage, space, all) { try { storage.setItem(wsetKey(space), JSON.stringify(all)); return true; } catch { return false; } }

// A value a card asked to keep -> null if it can be kept, else a sentence.
export function keptProblem(value) {
  let t;
  try { t = JSON.stringify(value); } catch { return 'it could not be written down (not plain data).'; }
  if (t === undefined) return 'it was not plain data.';
  return t.length > KEPT_MAX ? `it is over ${KEPT_MAX / 1024} KB.` : null;
}

// The card's html with the settings, its memory, p9keep and p9answer put in before its own scripts (after its doctype).
const js = (v) => JSON.stringify(v ?? null).replace(/[<\u2028\u2029]/g, (c) => '\\u' + c.charCodeAt(0).toString(16).padStart(4, '0'));
export function withSettings(html, values, kept) {
  const tag = `<script>window.p9settings=Object.freeze(${js(values ?? {})});window.p9kept=${js(kept)};`
    + "window.p9keep=function(value){parent.postMessage({p9:'frame',kind:'keep',value:value},'*')};"
    + "window.p9answer=function(askId,text){parent.postMessage({p9:'frame',kind:'answer',askId:askId,text:text},'*')}</script>";
  const m = /^\s*<!doctype[^>]*>/i.exec(html);
  return m ? m[0] + tag + html.slice(m[0].length) : tag + html;
}
