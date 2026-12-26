// The add/edit macro form's rules and words, used by /next's
// (next/macro-form.tsx). The daemon checks every field again on save (apps/server/macros.mjs save); these say why first.
import { canonKey } from '../../../packages/protocol/index.mjs';

export const keyHint = k => canonKey(k).replaceAll('+', ' ');
// Keys P9 handles outside the registry (the editor's and a chat box's own keydown handlers).
export const OWN = [['Save (the editor, and a chat box\'s drafts)', k => /(Ctrl|Meta)\+/.test(k) && k.endsWith('+S')],
  ['Paste as plain text', k => /(Ctrl|Meta)\+/.test(k) && k.includes('Shift+') && k.endsWith('+V')],
  ['Select, copy, cut, paste, undo or redo in a text box', k => /^(Ctrl|Meta)\+(Shift\+)?[ACVXYZ]$/.test(k)]];
// The most characters a command or prompt holds (the daemon's LIMITS.text). The box keeps a longer paste and says so.
export const TEXT_MAX = 100000;
export const tooLong = n => `too long, ${TEXT_MAX} max (${n} now)`;
export const ICONS = ['play', 'bolt', 'term', 'send', 'check', 'files', 'search', 'history', 'edit', 'copy', 'ext', 'gear'];
export const SWITCHES = [['settle', 'Run when the chat settles', 'When you stop, archive or delete the chat. One macro per project has this.'],
  ['openPreview', 'Open preview on run', 'Opens the preview URL when it runs. Needs a preview URL.']];
export const PROMPT_NO = 'A prompt macro sends on a click or its key only: turn off the other switches and clear the preview URL.';
export const ARGS_NO = 'A macro that asks for inputs runs on a click, its key, the phone or an agent only: turn off Run when the chat settles, or clear the inputs.';
// Inputs, one per line: a label, or "Label: a | b" for a list to pick from ("Label: a |" for a list of one).
export const argsText = a => (a ?? []).map(x => typeof x === 'string' ? x : x.label + ': ' + x.choices.join(' | ') + (x.choices.length === 1 ? ' |' : '')).join('\n');
export const argsOf = t => t.split('\n').map(l => l.trim()).filter(Boolean).map(l => { const i = l.indexOf(':'), rest = i < 0 ? '' : l.slice(i + 1);
  return rest.includes('|') ? { label: l.slice(0, i).trim(), choices: rest.split('|').map(c => c.trim()).filter(Boolean) } : l; });
export const FORM_WHY = { 'args-trigger': ARGS_NO, 'bad-input': 'An input is not one line, or not one of its choices.', 'inputs-needed': 'This macro asks for inputs: run it again to give them.', 'key-taken': 'Another macro in this project uses that key.', 'prompt-trigger': PROMPT_NO,
  'bad-url': 'The preview URL must be http or https on localhost, 127.0.0.1 or [::1].',
  'bad-key': 'A key needs Ctrl, Alt or Meta with a letter or digit, or an F key.', 'too-long': 'The command or prompt is over 100,000 characters.',
  'too-many-macros': 'This project has 50 macros, the most it keeps.', 'macros-file-invalid': 'This project\'s macros file has entries P9 cannot read, so P9 does not write to it. Fix the file first.',
  'macros-file-changed': 'This project\'s macros file changed on disk while P9 wrote it, so nothing changed. Try again, or Cancel and open the form again to see the file as it is now.',
  'macro-changed': 'This macro changed since the form opened. Cancel and open it again to see the change.', 'unknown-macro': 'This macro is gone from the project.',
  'request-refused': 'P9 refused this macro. Check each field.' };

// Why the form's fields x cannot be saved (null: they can). others: the project's other macros; clash(key): the name of a
// screen command that key runs, if any (the old screen's registry; none on /next yet).
export function macroWhy(x, others, clash = () => null) {
  if (!x.name) return 'Give it a name.';
  if (!(x.command ?? x.text)) return x.kind === 'prompt' ? 'Write the prompt it sends.' : 'Write the command it runs.';
  if (x.kind === 'prompt' && (x.url || ['settle', 'openPreview'].some(s => x[s]))) return PROMPT_NO;
  if (x.args?.length > 4) return 'Up to 4 inputs.';
  if (x.args?.some(a => { const l = a.label ?? a; return !l || l.length > 60 || a.choices?.some(c => c.length > 200); })) return 'Each input needs a label of up to 60 characters; each choice up to 200.';
  if (x.args && x.settle) return ARGS_NO;
  if (!x.key) return null;
  const own = OWN.find(([, t]) => t(x.key))?.[0] ?? clash(x.key), dup = others.find(o => o.key && canonKey(o.key) === x.key);
  return own ? `${keyHint(x.key)} is P9's key for “${own}”. Pick another key.` : dup ? `“${dup.name}” already uses ${x.key}. Pick another key.` : null;
}

// The form's fields as the daemon takes them (saveMacro's fields), from the values typed.
export function macroFields({ name, kind, body, icon, key, url, switches, inputs }) {
  const out = { name: name.trim(), kind, [kind === 'prompt' ? 'text' : 'command']: body.trim() };
  if (icon) out.icon = icon;
  if (key) out.key = key; if (url.trim()) out.url = url.trim();
  for (const [s] of SWITCHES) if (switches[s]) out[s] = true;
  const args = kind === 'command' && argsOf(inputs); if (args?.length) out.args = args;
  return out;
}

// The preview's refusal words, by the desktop's answer; its tab and its card say these.
export const PREVIEW_WHY = {
  'preview-port-refused': 'The P9 there does not open this address. Either the port is one of P9\'s own, or that P9 is older and opens only an address saved in a macro: update it, then Reload.',
  'preview-moved': 'This page may have been opened on another machine. Reload opens it on the one P9 runs on now.',
  'server-old': 'The P9 on the remote is older than the preview. Update P9 there, then Reload.',
  'daemon-unavailable': 'The remote P9 is not answering. Reload once it is back.',
  'preview-url-refused': 'The preview opens only http or https pages on localhost, 127.0.0.1 or [::1].',
  'preview-remote-os': 'The preview of a remote P9 works on Linux only for now. A macro on this computer still opens here.',
};
