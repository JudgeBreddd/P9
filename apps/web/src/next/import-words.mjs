// The words of the import of the chats from before P9, for its question (import-ask.tsx) and Settings (settings-import.tsx).
import { plural } from '../plural.mjs';

export const foundText = ({ chats, from }) => `P9 found ${plural(chats, 'chat')} from ${from.join(' and ')}. `
  + `It copies ${chats === 1 ? 'it in, and looks in its folder to find its project' : 'them in, and looks in their folders to sort them into projects'}. Claude Code or Codex, whichever you use next, reads ${chats === 1 ? 'it to learn from it, even if that sends it' : 'them to learn from them, even if that sends them'}`
  + " to another company. That uses your plan or API key. Your originals aren't changed.";
export const outsideText = (rows) => { const n = rows.reduce((all, row) => all + row.chats, 0); return `${plural(n, 'chat')} ${n === 1 ? 'is' : 'are'} from ${plural(rows.length, 'folder')} P9 can't open yet.`; };
// What an import came to.
export const broughtText = ({ chats = 0, failed = 0, projects = 0 }) => [chats ? `${plural(chats, 'chat')} brought in. Find ${chats === 1 ? 'it' : 'them'} in search${projects ? " or on their project's page" : ''}.` : !failed && 'Nothing new.',
  failed && `${plural(failed, 'chat')} could not be copied; try again in Settings > General.`].filter(Boolean).join(' ');
export const USE = 'Use this folder';
// The notice that says folders are waiting, by its key: taken away once none is.
export const WAITS = 'import-outside';
// What the yes of "Use this folder" does, and what came of it.
export const useNote = (n) => `Puts the ${n === 1 ? 'waiting chat' : n + ' waiting chats'} in a project for this folder. Every chat in that project can work in it until you take it back on the project's page.`;
export const usedText = (n, name) => n ? `${plural(n, 'chat')} moved to the project ${name}.` : 'No chats were waiting for that folder.';
export const STOPPED = 'P9 stopped answering. Settings > General shows whether your earlier chats came in.';
export const FAILED = 'Your earlier chats were not brought in. Settings > General has the button to try again.';
// The question's yes: the import is asked for, waited for, and what to say of it ([text, level, key]; null for nothing). It is
// asked for again only when a look was running and refused it. Once accepted never again: another window may have taken
// the chats out since, and a second import would bring them back.
export async function bringIn(ask, settle) {
  for (let tries = 0; tries < 5; tries++) {
    const status = (await ask())?.status, end = await settle(), did = end?.ended, waits = !!end?.outside?.length;
    if (!end) return [STOPPED, 'warn'];
    if (did?.do === 'bring') return did.error ? [FAILED, 'warn'] : [broughtText(did) + (waits ? ` ${outsideText(end.outside)} Settings > General has the button to use ${end.outside.length === 1 ? 'it' : 'them'}.` : ''), did.failed ? 'warn' : 'ok', waits ? WAITS : ''];
    if (status === 202) return null;
    if (status !== 409 || did?.do !== 'find') break;
  }
  return [FAILED, 'warn'];
}
// Why a chat was left out (server old-chats.mjs), in the order shown. Those P9 has already are not a reason to tell.
const WHY = { automated: ['automated run'], subagent: ['subagent'], app: ['chat started by P9 or another app', 'chats started by P9 or another app'], short: ['chat with one message', 'chats with one message'],
  old: ['chat older than 90 days', 'chats older than 90 days'], many: ['chat past the newest 300', 'chats past the newest 300'], temp: ['chat in a temp folder', 'chats in a temp folder'],
  deleted: ['chat you deleted in P9', 'chats you deleted in P9'], unreadable: ['file P9 could not read', 'files P9 could not read'] };
export const leftText = (left) => { const all = Object.keys(WHY).filter((why) => left?.[why]).map((why) => plural(left[why], ...WHY[why])); return all.length ? `Left out: ${all.join(', ')}.` : ''; };
