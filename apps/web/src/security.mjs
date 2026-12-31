import { modes, LOOSE, LOOSE_SAID, AUTO } from './helpers.mjs';

// The tier-4 mode for each agent (fillAgents).
export const LOOSEST = {};
// CAT-2: GET /agents (the catalog, apps/server/agents.mjs publicAgents) is the only list of each agent's modes: its answer
// replaces helpers' modes, AUTO and LOOSE and this LOOSEST, so a renamed or new mode is offered, warns and starts as the
// catalog says. Desktop and phone. ponytail: LOOSE is keyed by mode name, so a name two agents
// share warns for both.
// Review 13: ours says the modes came from the daemon in use (its GET /agents answered, or the desktop's own catalog while
// that daemon is this computer's). Only then can this window set its warnings for those modes:
// a desktop on a remote starts from this computer's catalog, which the remote's may not match.
export const CATALOG = { ours: false };
// Review 670 #7: agents whose chats cannot move to a server (GET /agents' moves: false; an older daemon names none, all move).
export const NO_MOVE = new Set();
export const fillAgents = (agents, ours = true) => {
  CATALOG.ours = ours;
  for (const t of [modes, AUTO, LOOSE, LOOSEST]) for (const k in t) delete t[k];
  NO_MOVE.clear();
  for (const a of agents) {
    // An older server's GET /agents names none, and a malformed answer is not a list: no modes offered, nothing thrown.
    const all = [a.modes].flat().filter((m) => m?.name); // a string or none is no list, a mode with no name is none
    modes[a.id] = all.map((m) => m.name);
    if (a.first ?? a.auto) AUTO[a.id] = a.first ?? a.auto; // r4 1: the window's first mode (the catalog's first, else its auto)
    if (a.moves === false) NO_MOVE.add(a.id);
    for (const m of all) if (m.tier === 4) { LOOSEST[a.id] = m.name;
      LOOSE[m.name] ??= LOOSE_SAID[m.name] ?? (a.short || a.name) + ' acts without asking first: it can run any command and change any file it can reach.'; }
  }
};
// The warnings are on while any loosened mode still asks ("Don't show again" not set for it).
export const warnsLoose = () => Object.keys(LOOSE).some((m) => !ls('p9-mode-ok:' + m));
export const setWarnsLoose = (on) => Object.keys(LOOSE).forEach((m) => lsSet('p9-mode-ok:' + m, !on && '1'));
export const modesKnown = () => CATALOG.ours && Object.keys(LOOSEST).length > 0;
// Review 14/15: the mode a prompt carries. Once the daemon in use has listed its modes, one it does not list (retired by an
// update, kept by replay for display) is left out, so the chat stays in its current mode instead of the prompt being refused.
// Before that (a remote's GET /agents not answered yet) the pick goes as is: this computer's catalog cannot judge it.
// A new chat's mode (both screens): Settings > New chats start in (D2), else the agent's last pick (a loosened one only after
// "don't show again"), else the catalog's first. ls: this device's storage (none in a test).
const ls = k => globalThis.localStorage?.getItem(k);
// Writes v, or removes the key when v is false.
const lsSet = (k, v) => v ? localStorage.setItem(k, v) : localStorage.removeItem(k);
export const defaultMode = agent => { const m = ls('p9-mode-default:' + agent); return modes[agent]?.includes(m) ? m : ''; };
export const startMode = agent => { const last = ls('p9-mode:' + agent), m = defaultMode(agent) || (!LOOSE[last] || ls('p9-mode-ok:' + last) ? last : ''); return modes[agent]?.includes(m) ? m : AUTO[agent] ?? ''; };
export const sentMode = (agent, mode) => (!CATALOG.ours || modes[agent]?.includes(mode)) && mode || undefined;
