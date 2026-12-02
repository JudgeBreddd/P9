// + Omakase ("I leave it to you, chef"): one sentence in, an agent writes the widget. K9 builds the agent's prompt and
// starts the chat itself with P9's own chat calls (builder 2026-11-29: "when I click ask an agent, I expect it to send
// off the request immediately"): p9.chat('create', { provider, title }) makes the chat, then p9.chat('prompt',
// { id, text }) sends the prompt (apps/desktop/main.mjs chatRoutes). Only when P9 refuses either one does K9 show the
// prompt to copy into a P9 chat. The agent writes the widget into the space as a Mission card, so it shows on the board
// after a reload with no change to K9's code.
export const ASK_MAX = 500;

// The agents P9 can start, in P9's order: its own list (apps/server/agents.mjs CATALOG), read through p9.chat('agents')
// (P9's GET /agents) by loadAgents when the board mounts, so no agent id is written here (P9's agent-literals check).
// Until P9 answers the list is empty and Omakase offers the prompt to copy. Which one Omakase uses is picked in Edit
// layout and kept in this browser; the first is the default.
export const AGENTS = [];
export async function loadAgents(bridge) {
  const r = await Promise.resolve().then(() => bridge.chat('agents', {})).catch(() => null);
  const list = r?.status === 200 && Array.isArray(r.body?.agents) ? r.body.agents.filter((a) => /^[a-z0-9-]+$/.test(a?.id ?? '')) : [];
  if (list.length) AGENTS.splice(0, AGENTS.length, ...list.map((a) => ({ id: a.id, name: String(a.name || a.id).slice(0, 60) })));
  return AGENTS;
}
export const AGENT_KEY = 'k9.omakase.agent.v1';
export const agentName = (id) => (AGENTS.find((a) => a.id === id) ?? AGENTS[0])?.name ?? 'an agent';
export function loadAgent(storage) {
  let v = null;
  try { v = storage.getItem(AGENT_KEY); } catch { /* storage blocked */ }
  return AGENTS.some((a) => a.id === v) ? v : AGENTS[0]?.id ?? '';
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
    `Make a new widget for P9 Mission Control${spaceName ? ` (space "${spaceName}")` : ''}. What it should show, in the user's words:`,
    `"${want}"`,
    '',
    'Build it as a Mission card, using the P9 MCP tools:',
    '1. Call describe_mission first and follow its rules for cards and scripts.',
    '2. Make a folder for the widget beside the space\'s other cards, holding two files:',
    '   - card.html: a small page with inline CSS and JS only. It runs in P9\'s card frame: no network, no cookies, no window.p9.',
    '     If it needs data, add a script that prints JSON; the card gets each answer as a p9data event (event.detail).',
    '     Follow the page\'s light or dark color scheme.',
    '     Mission Control shows each widget in one of three views, set on <html data-view> before your script runs:',
    '     "min" = one line about 40px tall (the key number or next thing, no title: Mission Control draws the title),',
    '     "norm" = the card at its size, "exp" = everything, nothing cut off (Mission Control grows the tile to fit).',
    '     Style them with :root[data-view="min"] and so on; a card with no Minimal line shows only its title there.',
    '   - widget.json, kept beside card.html so the widget can be shared or moved later (Mission Control shows the card',
    '     from the space, not from this file): { "name": up to 40 characters, "about": one line saying what it shows,',
    '     "author": "Omakase", "size": { "w": 1 to 12, "h": 1 to 12 }, "data": the card\'s id if it has a script }.',
    '3. Add the card to a section of the space (id, title, html = the path of card.html, script if any).',
    '   Dry-run the space with validate_space before you write it.',
    '4. Tell the user it is done and that it shows in Mission Control after a reload.',
    'Read only what the widget needs. Do not change any other section, card or script.',
  ].join('\n');
}

const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const ok = (r) => Number(r?.status) >= 200 && Number(r?.status) < 300;

// -> { how: 'sent', chat } when P9 made the chat and sent the prompt; else { how: 'copy', chat? } (no p9.chat, or P9
// refused; chat is set when the chat was made but the prompt was refused, so the user can paste it there).
export async function askAgent(bridge, text, { provider = AGENTS[0]?.id, title = 'Omakase' } = {}) {
  if (typeof bridge?.chat !== 'function' || !provider) return { how: 'copy' };
  const call = (action, payload) => Promise.resolve().then(() => bridge.chat(action, payload)).catch(() => null);
  const made = await call('create', { provider, title });
  const chat = made?.body?.conversation;
  if (!ok(made) || !ID.test(chat ?? '')) return { how: 'copy' };
  return ok(await call('prompt', { id: chat, text })) ? { how: 'sent', chat } : { how: 'copy', chat };
}
