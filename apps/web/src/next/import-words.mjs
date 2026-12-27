// The words of the import of the chats from before P9, for its question (import-ask.tsx) and Settings (settings-import.tsx).
const APPS = { claude: 'Claude Code', codex: 'Codex' };
export const some = (n, one, many = one + 's') => `${n.toLocaleString('en-US')} ${n === 1 ? one : many}`;
export const apps = (from) => (from ?? []).map((id) => APPS[id] ?? id).join(' and ');
export const foundText = ({ chats, from, projects }) => `P9 found ${some(chats, 'chat')} from ${apps(from)}${projects ? `, in ${some(projects, 'project')}` : ''}. `
  + `It copies ${chats === 1 ? 'it' : 'them'} in and learns from ${chats === 1 ? 'it' : 'them'}, using a little of your plan. Your originals aren't changed.`;
export const outsideText = (rows) => { const n = rows.reduce((all, row) => all + row.chats, 0); return `${some(n, 'chat')} ${n === 1 ? 'is' : 'are'} from ${some(rows.length, 'folder')} P9 can't open yet.`; };
export const FAILED = 'Your earlier chats were not brought in. Settings > General has the button to try again.';
// Why a chat was left out (server old-chats.mjs), in the order shown. Those P9 has already are not a reason to tell.
const WHY = { automated: ['automated run'], subagent: ['subagent'], app: ['chat started by P9 or another app', 'chats started by P9 or another app'], short: ['chat with one message', 'chats with one message'],
  old: ['chat older than 90 days', 'chats older than 90 days'], many: ['chat past the newest 300', 'chats past the newest 300'], temp: ['chat in a temp folder', 'chats in a temp folder'],
  deleted: ['chat you deleted in P9', 'chats you deleted in P9'], unreadable: ['file P9 could not read', 'files P9 could not read'] };
export const leftText = (left) => { const all = Object.keys(WHY).filter((why) => left?.[why]).map((why) => some(left[why], ...WHY[why])); return all.length ? `Left out: ${all.join(', ')}.` : ''; };
