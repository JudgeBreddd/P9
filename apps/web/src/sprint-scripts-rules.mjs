// A sprint's hooks.json rows (SECURITY.md § Sprint scripts), for the project page and both Sprint scripts windows: [] for an
// empty file, null for one that is not a scripts list. The server parses it for real and refuses what it cannot read.
// Its own module, not helpers.mjs, so the shell's startup bundle does not carry it.
export const scriptsOf = sp => { const text = sp.files.find(f => f.name === 'hooks.json')?.text ?? ''; if (!text.trim()) return [];
  try { const rows = JSON.parse(text)?.scripts; return Array.isArray(rows) && rows.every(r => r && typeof r.name === 'string' && typeof r.command === 'string' && typeof r.point === 'string') ? rows : null; } catch { return null; } };
export const scriptLine = s => `${s.name} (${s.point === 'every' ? `repeats every ${s.every} minutes` : s.point}${s.blocking === true ? ', blocking' : ''}): ${s.command}`;

// Sprint Setup's words and checks, shared by the old screen's project page and /next's Sprint Setup (next/sprint-setup.tsx).
export const SETUP_ABOUT = 'Everything before Start: the plan, the roles and each role\'s files, the rules and the scripts. Each is a file in the sprint\'s folder, so an agent can fill in the same things. Nothing runs until Start sprint.';
// The roles a sprint starts with, read from its roles.json, the same file the lead's tools write. null: the file is missing
// or not a roles list; then it shows only as its file, never rewritten from the rows.
export const rolesOf = sp => { try { const d = JSON.parse(sp.files.find(f => f.name === 'roles.json')?.text ?? ''); return Array.isArray(d?.roles) && d.roles.every(r => r && typeof r.key === 'string') ? d.roles : null; } catch { return null; } };
// A new worker's name: what the daemon takes as a role key; a chat id's shape is refused so the two never mix.
export const workerKey = key => /^[a-z0-9][a-z0-9._-]{0,63}$/.test(key) && !/^[0-9a-f]{8}-/.test(key);
export const KEY_SAID = 'A worker\'s name is 1 to 64 of a-z, 0-9, dot, dash and underscore, starting with a letter or digit.';
export const ROLES_CHANGED = 'roles.json changed in P9 meanwhile (the lead or an agent wrote it). The rows show it now; make your change again.';
// Start sprint (SECURITY.md § Start sprint): its words, and what a press answered.
export const startLabel = (sp, busy) => busy ? 'Starting…' : sp.started ? 'Start again' : 'Start sprint';
export const startTitle = sp => sp.prep ? 'Makes the lead\'s chat and every chat under it, each on its row. Your press is the approval of the plan.' : sp.started ? 'Makes what an earlier press did not; every chat already made is kept.' : 'Makes it a sprint: keeps this chat as the lead, as it is, with nothing sent to it again, and makes each chat in roles.json under it that it does not have. Your press is the approval of the plan.';
export const startText = r => r.status === 200 ? 'Started: ' + r.body.chats.map(c => c.key + (c.existing ? ' (kept)' : '')).join(', ') + '.'
  : 'Not started: ' + (r.body?.detail || r.body?.error || r.status || 'no answer') + (r.body?.chats?.length ? ' Made so far: ' + r.body.chats.map(c => c.key).join(', ') + '.' : '');
export const HOOKS_MOVED = 'Not started: hooks.json changed before your press went out. Look at the scripts listed here, then press Start again.';
// Pause or Resume (SECURITY.md § Pause sprint): [label, title].
export const pauseWords = sp => sp.paused ? ['Resume sprint', 'Sends every message kept while it was paused, in order.'] : ['Pause sprint', 'Its workers start no new turn; what agents and P9 send them is kept until Resume. Turns already running finish.'];
// What Start approves, command by command, and what P9 runs now. pending: the words above the rows Start would approve
// ('' when nothing waits); rows: those rows.
export const APPROVED = 'Scripts you approved at Start. P9 runs these as you, outside every agent\'s mode, and only these:';
export const UNREAD = 'hooks.json is not a scripts list: Start will refuse it and say why.';
export function scriptsAsk(sp) {
  const file = scriptsOf(sp), ok = sp.started?.scripts ?? [], same = file && JSON.stringify(file.map(scriptLine)) === JSON.stringify(ok.map(scriptLine));
  const one = file?.length === 1;
  const pending = !file || same ? '' : file.length ? `${sp.started ? 'hooks.json has changed since. Not run until you press Start again, which approves' : 'Start sprint approves'} ${one ? 'this script' : 'these scripts'}. P9 will run ${one ? 'it' : 'them'} as you, outside every agent's mode:`
    : ok.length ? 'hooks.json has no scripts now. The approved ones above still run until you press Start again.' : '';
  return { file, ok, pending, rows: pending && file.length ? file : [] };
}
