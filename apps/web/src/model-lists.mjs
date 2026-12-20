// The agents' model and picker lists (the daemon's, from GET /chat's lists), shared by the old screen (controller.mjs) and
// /next; each page has its own copy. listsAt: when the kept list was reported; only a newer report replaces it (takeLists,
// newLists), so replaying an old chat never puts an old list back. listState: 'loading' | 'ok' | 'failed' | 'kept'. listDef:
// what a new session of that agent starts on, { model, pickers: { id: value } }. listMark: what a new chat starts on, the same
// shape: the Settings New chats default while the agent offers it, else listDef (the daemon's chat.mjs markOf).
export const lastModels = {}, lastPickers = {}, listsAt = {}, listState = {}, listDef = {}, listMark = {};
// A list read, for the agents named (GET /agents can add one later): true while one is still loading, so the caller asks again.
export function takeLists(lists, agents) {
  let loading = false;
  for (const a of agents) { const l = lists?.[a]; if (!l) continue;
    listState[a] = l.state; loading ||= l.state === 'loading'; if (l.def) listDef[a] = l.def; if (l.mark) listMark[a] = l.mark;
    if (Array.isArray(l.model?.options) && l.at >= (listsAt[a] || 0)) { lastModels[a] = l.model; lastPickers[a] = Array.isArray(l.pickers) ? l.pickers : []; listsAt[a] = l.at; } }
  return loading;
}
// A chat's own report (a 'config' event): kept as the agent's list only when it is newer than the one held.
export const newLists = (a, at, model, pickers) => { if (!(at >= (listsAt[a] || 0))) return; listsAt[a] = at; if (model) lastModels[a] = model; if (pickers) lastPickers[a] = pickers; };
// The agent's other settings, told apart by category: Effort (thought_level), Fast mode (model_config, in the Model menu)
// and Codex's plan switch (collaboration_mode, the Mode menu's Plan). A list without categories (an older daemon on a
// remote) goes by name.
export const pickerKind = p => p.category === 'thought_level' || !p.category && /effort|thought/i.test(p.id + p.name) ? 'effort' : p.category === 'collaboration_mode' || !p.category && /collab/i.test(p.id) ? 'collab' : 'model';
