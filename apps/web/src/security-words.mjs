import { CATALOG } from './security.mjs';

// Settings > Security settings, on the desktop and the phone.
// The defaults are unchanged: agent lock off, File protection on, the red warnings on, new chats in the agents' asking modes.
// The lock and protection are the daemon's (one for every device); the warnings and the new-chat mode are this device's
// own storage.
export const SECURITY = {
  lock: ['Agent lock', 'Agents can read and answer, but cannot edit files or run anything that asks permission. Enforced by the daemon.',
    'On: agents in every chat can read and answer but cannot edit files or run anything that asks permission.'],
  protect: ['File protection', 'The editor, here and on your phone, cannot open or change secrets, .env files, _private, .git or P9\'s own files. Turning it off asks first.',
    'On: the editor (Dev Focus, here and on your phone) cannot open secrets, .env files, _private or .git.'],
  protectOff: 'Off: the editor, here and on your phone, can open and change any file, including secrets and .git.',
  warn: ['Warn before Full access and Bypass permissions', 'A red warning before a chat switches to one of them, on this device unless your machines share settings.',
    'On: picking Codex Full access or Claude Bypass permissions asks first, in red. Off: it never asks.'],
  // "Open, don't ask again" in the link question, shown and undone here (desktop only; the phone never asks).
  links: ['Ask before opening agent links', 'A link in an agent reply opens in your browser only after a question showing its whole address, on this computer unless your machines share settings.',
    'On: a link in an agent reply asks first, showing its whole address. Off: it opens on a click.'],
  unknown: 'Unknown: the daemon did not answer. Reopen Settings to check.',
  noModes: 'Waiting for the agents\' modes from P9; open Settings again in a moment.',
  noLoose: 'Unavailable: no agent P9 lists has a mode that acts without asking.', // the catalog answered with none
};
export const modesNote = () => CATALOG.ours ? SECURITY.noLoose : SECURITY.noModes;
