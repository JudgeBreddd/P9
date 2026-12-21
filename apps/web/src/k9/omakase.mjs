// + Omakase ("I leave it to you, chef"): one sentence in, an agent writes the widget. K9 builds the agent's prompt and
// starts the chat itself with P9's own chat calls (builder 2026-11-29: "when I click ask an agent, I expect it to send
// off the request immediately"): p9.chat('create', { provider, title }) makes the chat, then p9.chat('prompt',
// { id, text }) sends the prompt (apps/desktop/main.mjs chatRoutes). Only when P9 refuses either one does K9 show the
// prompt to copy into a P9 chat. The agent writes the widget into the space as a Mission card, so it shows on the board
// after a reload with no change to K9's code.
import { KIT_GUIDE } from './kit.mjs';

export const ASK_MAX = 500;

// The agents P9 can start, in P9's order: its own list (apps/server/agents.mjs CATALOG), read through p9.chat('agents')
// (P9's GET /agents) by loadAgents when the board mounts, so no agent id is written here (P9's agent-literals check).
// Only the ones installed or signed in on this computer are offered (P9's setup read: <id>Cli and <id>, as its setup
// wizard reads them); when that read fails, or shows none, every agent is. Until P9 answers the list is empty and
// Omakase offers the prompt to copy. Which one Omakase uses is picked in Edit layout and kept in this browser.
export const AGENTS = [];
// Every catalog agent's short name by id, installed or not (a usage window can belong to either), filled with AGENTS.
export const NAMES = { claude: 'Claude', codex: 'Codex' }; // the seed until GET /agents answers, as the other name maps
// Each agent's mode that acts without asking (the catalog's tier 4), filled with AGENTS: what askAgent's loosest starts in.
export const LOOSEST = {};
export async function loadAgents(bridge) {
  const read = (action) => Promise.resolve().then(() => bridge.chat(action, {})).catch(() => null);
  const [r, setup] = await Promise.all([read('agents'), read('setup')]);
  const list = r?.status === 200 && Array.isArray(r.body?.agents) ? r.body.agents.filter((a) => /^[a-z0-9-]+$/.test(a?.id ?? '')) : [];
  for (const a of list) {
    NAMES[a.id] = String(a.short || a.name || a.id).slice(0, 60);
    const m = [a.modes].flat().find((x) => x?.tier === 4 && x.name)?.name;
    if (m) LOOSEST[a.id] = m; else delete LOOSEST[a.id];
  }
  const has = setup?.status === 200 && setup.body && typeof setup.body === 'object' ? setup.body : null;
  const installed = has ? list.filter((a) => has[a.id + 'Cli'] === true || has[a.id] === true) : [];
  // Review #660 round 2: signed-in agents first (setup's <id>), so the automatic pick never puts an agent that is only
  // installed ahead of one that is signed in; every installed one stays in the list to pick.
  const use = (installed.length ? installed : list).sort((a, b) => (has?.[b.id] === true) - (has?.[a.id] === true));
  if (use.length) AGENTS.splice(0, AGENTS.length, ...use.map((a) => ({ id: a.id, name: String(a.name || a.id).slice(0, 60) })));
  return AGENTS;
}
export const AGENT_KEY = 'k9.omakase.agent.v1';
// P9's own key for the agent last used for a new chat on this computer.
const P9_LAST = 'p9-agent-last';
export const agentName = (id) => (AGENTS.find((a) => a.id === id) ?? AGENTS[0])?.name ?? 'an agent';
// The agent picked for Omakase, else the one last used for a new chat in P9, else the first one offered.
export function loadAgent(storage) {
  const get = (k) => { try { return storage.getItem(k); } catch { return null; } }; // storage blocked
  return [get(AGENT_KEY), get(P9_LAST)].find((v) => AGENTS.some((a) => a.id === v)) ?? AGENTS[0]?.id ?? '';
}
export function saveAgent(storage, id) {
  if (!AGENTS.some((a) => a.id === id)) return false;
  try { storage.setItem(AGENT_KEY, id); return true; } catch { return false; }
}

export const askProblem = (s) => (typeof s !== 'string' || s.trim().length < 3 ? 'Say in a few words what the widget should show.'
  : s.trim().length > ASK_MAX ? `Keep it under ${ASK_MAX} characters.` : '');

const clean = (ask) => String(ask).trim().replace(/\s+/g, ' ');
// The chat's name in P9's list (P9 allows 120 characters).
export const chatTitle = (ask) => { const t = 'Omakase: ' + clean(ask); return t.length > 120 ? t.slice(0, 119) + '…' : t; };

export function omakasePrompt(ask, { spaceName = '' } = {}) {
  const want = clean(ask);
  return [
    `Make a new widget for P9's Bento board${spaceName ? ` (space "${spaceName}")` : ''}. What it should show, in the user's words:`,
    `"${want}"`,
    '',
    'Build it as a Mission card, using the P9 MCP tools:',
    '1. Call describe_mission first and follow its rules for cards and scripts.',
    '2. Make a folder for the widget beside the space\'s other cards, holding two files:',
    '   - card.html: a small page with inline CSS and JS only. It runs in P9\'s card frame: no network, no cookies, no window.p9.',
    '     If it needs data, add a script that prints JSON; the card gets each answer as a p9data event (event.detail).',
    '     Follow the page\'s light or dark color scheme.',
    ...KIT_GUIDE.map((l) => '     ' + l),
    '     Bento shows each widget in one of three views, set on <html data-view> before your script runs:',
    '     "min" = one line about 40px tall (the key number or next thing, no title: Bento draws the title),',
    '     "norm" = the card at its size, "exp" = everything, nothing cut off (Bento grows the tile to fit).',
    '     Style them with :root[data-view="min"] and so on; a card with no Minimal line shows only its title there.',
    '   - widget.json, kept beside card.html so the widget can be shared or moved later (Bento shows the card',
    '     from the space, not from this file): { "name": up to 40 characters, "about": one line saying what it shows,',
    '     "author": "an agent", "size": { "w": 1 to 12, "h": 1 to 12 }, "data": the card\'s id if it has a script }.',
    '3. Add the card to a section of the space (id, title, html = the path of card.html, script if any).',
    '   Dry-run the space with validate_space before you write it.',
    '4. Tell the user it is done and that it shows in Bento after a reload.',
    'Read only what the widget needs. Do not change any other section, card or script.',
  ].join('\n');
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ok = (r) => Number(r?.status) >= 200 && Number(r?.status) < 300;

// -> { how: 'sent', chat } when P9 made the chat and sent the prompt; else { how: 'copy', chat? } (no p9.chat, or P9
// refused; chat is set when the chat was made but the prompt was refused, so the user can paste it there).
// start: the host's own new-chat path (P9's desktop: NextApp.tsx startBoardChat), which starts the chat the way New chat does
// and sends the prompt the way the chat box does, in the mode the user set for that agent. Without one (K9 on its own),
// the chat is made and the prompt sent with P9's chat calls directly.
// loosest: the chat runs in the agent's mode that acts without asking (LOOSEST), whatever New chats start in, for a send
// whose work the user already approved; the daemon's agent lock still overrides it. An agent with none listed keeps New chat's.
export async function askAgent(bridge, text, { provider = AGENTS[0]?.id, title = 'Omakase', start = null, loosest = false } = {}) {
  if (!provider) return { how: 'copy' };
  const mode = loosest ? LOOSEST[provider] : undefined;
  if (typeof start === 'function') {
    const r = await Promise.resolve().then(() => start({ agent: provider, title, text, ...(mode && { mode }) })).catch(() => null);
    return r?.how === 'sent' && ID.test(r.chat ?? '') ? r : { how: 'copy', ...(ID.test(r?.chat ?? '') && { chat: r.chat }) };
  }
  if (typeof bridge?.chat !== 'function') return { how: 'copy' };
  const call = (action, payload) => Promise.resolve().then(() => bridge.chat(action, payload)).catch(() => null);
  const made = await call('create', { provider, title });
  const chat = made?.body?.conversation;
  if (!ok(made) || !ID.test(chat ?? '')) return { how: 'copy' };
  return ok(await call('prompt', { id: chat, text, ...(mode && { mode }) })) ? { how: 'sent', chat } : { how: 'copy', chat };
}

// The chat's first answer, read once it is sent: an agent that does not start (not installed on this computer, the
// daemon's error in chat.mjs) answers with an error event and no reply, so Omakase says that in place of "is making it". -> the error's text, or null once the agent answers or the turn ends; null after `tries` reads too.
export async function firstAnswer(bridge, chat, { tries = 30, ms = 1000 } = {}) {
  if (typeof bridge?.chat !== 'function' || !ID.test(chat ?? '')) return null;
  for (let i = 0; i < tries; i++) {
    const r = await Promise.resolve().then(() => bridge.chat('events', { after: 0, only: [chat], tail: 50 })).catch(() => null);
    for (const e of (r?.status === 200 && Array.isArray(r.body?.events) ? r.body.events : [])) {
      const d = typeof e?.data === 'string' ? (() => { try { return JSON.parse(e.data); } catch { return {}; } })() : e?.data ?? {};
      if (e?.type === 'error') return String(d.message ?? 'The agent did not start.').slice(0, 300);
      if (e?.type === 'turn-end' || e?.type === 'update') return null;
    }
    await new Promise((res) => setTimeout(res, ms));
  }
  return null;
}
