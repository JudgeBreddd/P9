// Combines one createLiveStore per connected machine into the single store shape NextApp consumes.
// Keeps single-machine behavior untouched until 2+ machines are present, and routes per-chat/project/Ask calls to their owner.
import { createLiveStore, GRACE, FRESH } from './live-store.mjs';
import { createFakeStore } from './fake-store.mjs';
import { createMachineCatalog, setActiveCatalog, clearActiveCatalog } from './machines.mjs';
import { createPhonePeerTransport, syncLinkedPeers } from './peer-auth.mjs';

export function attachMultiMachine(primaryStore, primaryChat, transportOrOpts) {
  const opts = typeof transportOrOpts === 'function' ? { transportFor: transportOrOpts } : (transportOrOpts ?? {});
  const transportFor = opts.transportFor ?? ((entry) => (
    opts.machineChat
      ? (a, b) => opts.machineChat(entry.address, a, b)
      : opts.isDesktop
        ? (a, b) => primaryChat(a, { ...(b && typeof b === 'object' ? b : {}), peer: entry.id })
        : createPhonePeerTransport({ primaryChat, machineId: entry.id, baseUrl: entry.address })
  ));
  const catalog = createMachineCatalog({ primaryChat, transportFor }).start();
  setActiveCatalog(catalog);
  let read = false; // the linked machines are listed
  void syncLinkedPeers(catalog, primaryChat, { isDesktop: !!opts.isDesktop }).finally(() => { read = true; });
  // Asked again at each use, so a machine unlinked since (here or there) is known: true, false, or null when this page's
  // own P9 does not say.
  const linked = async (id) => {
    const res = await Promise.resolve(primaryChat(opts.isDesktop ? 'machineLink' : 'machinePeer', {})).catch(() => null);
    const list = res?.status === 200 && (opts.isDesktop ? res.body?.links : res.body?.peers);
    return Array.isArray(list) ? list.some((m) => m?.machineId === id) : null;
  };
  return createMultiStore(primaryStore, catalog, { usage: opts.usage, linked, desktopMachine: opts.desktopMachine, named: () => read && (opts.named?.() ?? true) });
}

// The way to one linked machine. cut(why): what is out is answered at once and nothing more is asked over the network.
// Not a 503: a send still on its way stops asking (live-call.mjs) and goes back in the box.
const lineTo = (to) => {
  const out = new Set();
  let no = null;
  return {
    use(next) { to = next; no = null; },
    cut(why) { no = { status: 410, body: { error: 'machine-away', reason: why, detail: why } }; for (const done of out) done(no); out.clear(); },
    call: (action, body) => (no ? Promise.resolve(no) : new Promise((done, fail) => {
      out.add(done);
      Promise.resolve(to(action, body)).then(done, fail).finally(() => out.delete(done));
    })),
  };
};

const STORE_HOOKS = ['onPutBack', 'onReplaced', 'onAskInputs', 'onOpenPreview', 'onPickRemote'];

const makeHookMap = () => new Map(STORE_HOOKS.map((k) => [k, new Map()]));

// The store's calls about one project, its id first: each goes to the machine that project is on, or nowhere.
const PROJECT_CALLS = new Set(['readProject', 'updateProject', 'deleteProject', 'locateProject', 'projectFolder', 'projectGithub', 'addProjectFile', 'removeProjectFile',
  'newSprint', 'sprintSettings', 'projectMacros', 'saveMacro', 'deleteMacro', 'projectMemory']);
// Its calls whose first words name no chat, project or Ask (an agent, a macro, a schedule, a waiting message, a folder, an
// answer): the open chat's machine's. Any other first word is an id, and a call goes to the machine that has it, or nowhere.
const NO_ID = new Set(['canHandOff', 'startedIn', 'pickDir', 'toggleMacro', 'macroOutput', 'toggleFavoriteModel', 'jobs', 'runSchedule', 'jobRuns', 'heldEdit', 'editText', 'saveHeld',
  'answerMode', 'answerSwitch', 'setServer', 'stopTask']);
// A refused call about a chat gives back false and says why above the box (SAID), or what its caller reads as no answer
// (GIVES); any other gives a machine's own kind of answer (refused).
const SAID = { sendMessage: 'Not sent.', answerAsk: 'Not answered.', answerApproval: 'Not answered.', answerQuestion: 'Not answered.', haltChat: 'Not stopped.', toggleThreadState: 'Not stopped.' };
const GIVES = {
  imageOf: () => '', moveOf: () => null, paths: async () => null, linkPreview: async () => null, pickProject: async () => false, saveGoal: async () => false,
  chatAction: async (why) => why.replace(/\.$/, ''), handoff: async (message) => ({ error: 'machine-away', message }),
};
// What an old copy of a chat that moved away still gives while the chat's machine is away: it is read, and not changed.
const READS = new Set(['moveOf', 'imageOf', 'paths', 'linkPreview', 'showEarlier', 'dismissUnseen']);

export function createMultiStore(primaryStore, catalog, { sendCap, preload, usage, pickFolder, desktopMachine = (machine) => ({ count: 0, name: machine.name }), linked = async () => false, named = () => true, createStore = createLiveStore } = {}) {
  const listeners = new Set();
  const secondaries = new Map(); // machineId -> { store, line, unsub, hookUnsubs, was: the machine as first listed }
  const hookFns = Object.fromEntries(STORE_HOOKS.map((k) => [k, new Set()]));
  const primaryHookUnsubs = makeHookMap(); // hookName -> Map<fn, unsub>
  const chatOwner = new Map(); // chatId -> machineId
  const projectOwner = new Map(); // projectId -> machineId
  // The machine each project was last listed on (null: this page's own), also once that machine is lost or unlinked: a call
  // about its project is then refused, and never goes to another machine.
  const homes = new Map();
  const chatHomes = new Map(); // the same for each chat and Ask
  const homeIs = (id, machineId, of = homes) => of.set(id, machineId === primaryId() ? null : machineId);
  const askOwner = new Map(); // askId -> machineId
  let activeOwner = catalog.primary().id;
  // The open chat's machine is lost or not linked any more: its store is set aside for that chat alone, until another chat
  // is opened or the machine is back. One at most, { id, entry }. For everything else the machine has no store.
  let aside = null;
  let farSay = null; // why another machine did not make the last New chat, until a chat is opened or New chat is pressed again
  let picking = null; // the empty chat a machine pick is starting again: one at a time
  let stopped = false;

  const emit = () => {
    if (stopped) return;
    let state = getState();
    // The open chat has moved to another machine: this page goes on with it there.
    const open = state.activeChatId, now = chatOwner.get(open);
    if (now && now !== activeOwner && (aside ? rank(storeFor(now), open) > 0 : secondaries.size && rank(ownerStore(), open) === 0)) {
      const was = activeOwner;
      activeOwner = now; // first: selecting it emits, which comes back here
      if (!storeFor(now)?.selectChat(open)) activeOwner = was;
      dropAside();
      state = getState();
    }
    for (const fn of listeners) fn(state);
  };

  const primaryId = () => catalog.primary().id;

  const storeFor = (machineId) => {
    if (machineId === primaryId()) return primaryStore;
    return secondaries.get(machineId)?.store ?? null;
  };

  const allStores = () => {
    const out = [[primaryId(), primaryStore]];
    for (const [id, entry] of secondaries) out.push([id, entry.store]);
    return out;
  };

  // The one set aside too: what a load of the page, or a restart, would lose is asked of each store that still has it.
  const everyStore = () => [...allStores().map(([, st]) => st), ...(aside ? [aside.entry.store] : [])];
  const ownerStore = () => storeFor(activeOwner) ?? (aside?.id === activeOwner ? aside.entry.store : primaryStore);
  // Its store ends. The line is cut first and the store stopped a little later: a stopped store puts nothing back in a box.
  const end = (entry, why) => {
    entry.line.cut(why);
    entry.unsub();
    // ponytail: 1.5 s, past the 1 s a send waits between two tries.
    setTimeout(() => { clearEntryHooks(entry.hookUnsubs); entry.store.stop?.(); }, 1500);
  };
  const dropAside = () => {
    if (!aside || aside.id === activeOwner) return;
    if (aside.entry.store.getState(false).live?.told) wereTold.add(aside.id);
    end(aside.entry, chatAway(aside.id));
    aside = null;
  };
  // The list says connected from its last check; a machine whose own store has since stopped hearing from it is down.
  const down = (id) => !!storeFor(id)?.getState(false).live?.offline;
  // The machines that can take a new chat now: connected, not on hold, and still answering. The one rule for New chat,
  // a pick and the chip's list. This page's own machine stays in while it does not answer (a restart): New chat then
  // says so here, and does not start on a machine nobody picked.
  const takers = () => catalog.connectable().filter((m) => m.local || !down(m.id));
  // Where New chat with no project starts: the machine picked in the box's chip on this device while it can take one,
  // else this page's own machine, else the first that can.
  // ponytail: no automatic fallback by weight or load; a pick that cannot take the chat is passed over for this page's own.
  const newChatStore = () => {
    const can = takers(), want = catalog.picked();
    const m = can.find((x) => x.id === want) ?? can.find((x) => x.local) ?? can[0];
    return (m && storeFor(m.id)) ?? primaryStore;
  };
  // null: this page's own machine is not known yet (its first answer, the linked machines, the window's: named), so the
  // notice waits; now: said as well as it can be.
  const formatNotice = (id) => (notice, now) => {
    if (notice.key !== 'up' && !notice.key?.startsWith('health:')) return notice;
    const machines = catalog.list();
    const machine = machines.find((m) => m.id === id());
    if (!machine) return notice;
    if (!now && machine.local && (!named() || (machine.id === 'local' && machine.status === 'connecting'))) return null;
    const { count, name } = desktopMachine(machine);
    if (!name || Math.max(machines.length, count) < 2) return notice;
    const own = /^(This computer|P9)(?= (isn't answering|is answering again)\b| )/.exec(notice.txt);
    const txt = own && (own[1] !== 'P9' || own[2]) ? name + notice.txt.slice(own[1].length) : `${name}: ${notice.txt}`;
    // The notice window's maintenance actions target the daemon this window connects to.
    return machine.local ? { ...notice, txt } :
      { ...notice, key: `${machine.id}:${notice.key}`, restart: false, command: undefined,
        txt: txt.replace(/(restart(?:ing)? P9) \(Settings > Maintenance > Restart daemon\)/gi, (_, action) => `${action} on ${name}`)
          .replace('Settings > Remote Connect', () => `In P9 on ${name}, Settings > Remote Connect`) };
  };
  primaryStore.setNoticeFormatter?.(formatNotice(primaryId));
  primaryStore.setDrawn?.(() => ownerStore() === primaryStore);
  const rank = (st, id) => ({ moving: 2, moved: 0 })[st?.moveOf?.(id)?.state] ?? 1;

  const clearEntryHooks = (hookUnsubs) => {
    for (const byFn of hookUnsubs.values()) {
      for (const off of byFn.values()) off();
      byFn.clear();
    }
  };

  // Which side a silence is on: each store hears whether another P9 answers this page now. For a linked machine that is this
  // page's own, so a phone with no network says nothing about any machine.
  const answers = (st) => Date.now() - (st.heardAt?.() ?? 0) < FRESH;
  const nameOf = (id) => { const m = catalog.get(id); return (m && desktopMachine(m).name) || ''; };
  primaryStore.setOthers?.({ name: () => nameOf(primaryId()), answering: () => [...secondaries.values()].some((e) => answers(e.store)) });
  // One that keeps dropping is said once in ten minutes: machineId -> when.
  const saidAt = new Map(), SAY_AGAIN = 600_000;
  const mayTell = (id) => { const ok = Date.now() - (saidAt.get(id) ?? -Infinity) >= SAY_AGAIN; if (ok) saidAt.set(id, Date.now()); return ok; };

  // Still tried: no answer yet, or none now. Outdated, sign-in needed and removed are not waited for.
  const tried = (m) => m.status === 'connecting' || m.error === 'Cannot reach machine';
  const wereLinked = new Set(), everLinked = new Set();
  // Machines whose store was stopped once said to be offline (or that never answered for GRACE): they stay so until they
  // answer. wereTold: the ones a notice said it of, so the next store says when it is back.
  const wereLost = new Set(), wereTold = new Set();
  const lostNow = (m, live) => !!live?.lost || wereLost.has(m.id);
  // A linked machine with no store yet has no clock of its own: its seconds are counted here, by the same rule. The chip says it, no notice.
  const waited = new Map();
  let waitTimer = null;
  const countWaits = () => {
    // Worked out at each count, not kept from the first: a machine answers, or another begins to wait, while the timer runs.
    const ids = catalog.list().filter((m) => !m.local && !secondaries.has(m.id) && !wereLost.has(m.id) && tried(m)).map((m) => m.id);
    for (const id of waited.keys()) if (!ids.includes(id)) waited.delete(id);
    if (!ids.length || stopped) { clearInterval(waitTimer); waitTimer = null; return ids; }
    waitTimer ??= setInterval(() => {
      const counts = !globalThis.document?.hidden && answers(primaryStore);
      let lost = false;
      for (const id of countWaits()) {
        waited.set(id, counts ? (waited.get(id) ?? 0) + 1 : 0);
        if (waited.get(id) >= GRACE) { wereLost.add(id); lost = true; }
      }
      if (lost) { countWaits(); emit(); }
    }, 1000);
    return ids;
  };
  // Start a live store for each newly connected peer machine; stop stores for removed or outdated peers, and for one that
  // does not answer once that is said.
  const syncMachines = () => {
    const machines = catalog.list();
    // Unlinked: its notices go. Looked at again once the bell is loaded: one whose address changed is removed and added back.
    for (const id of wereLinked) if (!machines.some((m) => !m.local && m.id === id)) {
      wereLinked.delete(id);
      wereLost.delete(id);
      wereTold.delete(id);
      import('./say').then(({ notices }) => { if (catalog.get(id)?.local !== false) notices.clear(id); }, () => {});
    }
    for (const m of machines) if (!m.local) { wereLinked.add(m.id); everLinked.add(m.id); }
    const activeIds = new Set();
    for (const m of machines) {
      if (m.local) continue;
      const live = tried(m) && secondaries.get(m.id)?.store.getState(false).live;
      if (live && !(live.lost && (live.told || !live.ready))) activeIds.add(m.id);
      if (m.status === 'connected') {
        activeIds.add(m.id);
        if (aside?.id === m.id && catalog.transportOf(m.id)) { // back: the same store goes on, over the link as it is now
          aside.entry.line.use(catalog.transportOf(m.id));
          secondaries.set(m.id, aside.entry);
          wereLost.delete(m.id);
          aside = farSay = null; // a reason given while it was away is not true any more
        }
        if (!secondaries.has(m.id)) {
          const transport = catalog.transportOf(m.id);
          if (transport) {
            farSay = null; // back, as above
            const line = lineTo(transport);
            const st = createStore(createFakeStore(), line.call, sendCap, preload, usage, pickFolder, true);
            st.setNoticeFormatter?.(formatNotice(() => m.id), m.id);
            st.setOthers?.({ name: () => nameOf(m.id), far: () => nameOf(m.id) || m.name || 'the linked machine', answering: () => answers(primaryStore), mayTell: () => mayTell(m.id) }, wereTold.delete(m.id));
            st.start();
            st.setDrawn?.(() => ownerStore() === st);
            const unsub = st.subscribe((state) => {
              if (catalog.get(m.id)?.status === 'connected') return emit();
              // It answers again before the list has noticed: the list looks now.
              if (state?.live?.ready && !state.live.offline) catalog.retryUnavailable?.();
              syncMachines();
            });
            const hookUnsubs = makeHookMap();
            for (const name of STORE_HOOKS) {
              for (const fn of hookFns[name]) {
                const off = st[name]?.(fn);
                if (off) hookUnsubs.get(name).set(fn, off);
              }
            }
            wereLost.delete(m.id);
            secondaries.set(m.id, { store: st, line, unsub, hookUnsubs, was: { ...m } });
          }
        }
      }
    }
    for (const [id, entry] of secondaries) {
      if (!activeIds.has(id)) {
        const live = entry.store.getState(false).live;
        if (live?.lost) wereLost.add(id);
        secondaries.delete(id);
        const { activeChatId: open, closed } = entry.store.getState(false);
        if (activeOwner === id && (open || closed)) { aside = { id, entry }; continue; }
        if (live?.lost && live.told) wereTold.add(id);
        end(entry, chatAway(id));
        if (activeOwner === id) activeOwner = primaryId();
      }
    }
    // Still tried: over the link as it is now. Not linked, too old or signed out: nothing is asked of it.
    if (aside) {
      const m = catalog.get(aside.id), to = m && tried(m) && catalog.transportOf(m.id);
      if (to) aside.entry.line.use(to);
      else { aside.entry.line.cut(chatAway(aside.id)); aside.entry.store.unqueue?.(aside.entry.store.getState(false).activeChatId); }
    }
    countWaits();
    emit();
  };

  let online = false;
  const unsubPrimary = primaryStore.subscribe((state) => {
    const connected = !!state?.live?.ready && !state.live.offline;
    if (connected && !online) catalog.retryUnavailable?.();
    online = connected;
    emit();
  });
  const unsubCatalog = catalog.subscribe(() => {
    if (activeOwner === 'local') activeOwner = primaryId();
    syncMachines();
  });
  syncMachines();

  // The newest listing decides. ofChats: a chat's project is on the chat's machine, for one opened before the projects are read.
  function keepHomes(ofChats) {
    for (const [id, machineId] of ofChats) if (id && !projectOwner.has(id)) homeIs(id, machineId);
    for (const [id, machineId] of projectOwner) homeIs(id, machineId);
    for (const [id, machineId] of [...chatOwner, ...askOwner]) if (!oldCopy(id, machineId)) homeIs(id, machineId, chatHomes);
  }
  // This machine's copy moved away, and the chat's home is another machine: the copy does not take its place.
  function oldCopy(id, machineId) { return chatHomes.has(id) && (chatHomes.get(id) ?? primaryId()) !== machineId && rank(storeFor(machineId), id) === 0; }

  function getState(cardToo = true) {
    const machines = catalog.list();
    const pId = primaryId();
    // One machine listed. A linked one that does not answer has no store, and is still listed: the chats then say their
    // machine below, as with its store, or the box's chip goes with the machine.
    if (!secondaries.size && !aside && machines.length < 2) {
      const base = primaryStore.getState(cardToo);
      chatOwner.clear();
      projectOwner.clear();
      for (const c of base.chats ?? []) chatOwner.set(c.id, pId);
      for (const p of base.projects ?? []) projectOwner.set(p.id, pId);
      for (const p of base.archivedProjects ?? []) projectOwner.set(p.id, pId);
      askOwner.clear();
      for (const a of primaryStore.allOpenAsks?.() ?? base.openAsks ?? []) askOwner.set(a.id, pId);
      keepHomes([...(base.chats ?? []), ...(base.past ?? [])].map((c) => [c.projectId, pId]));
      return { ...base, machines, chatsIn: true };
    }

    const activeSt = ownerStore();
    const activeState = activeSt.getState(cardToo);
    const primaryState = activeSt === primaryStore ? activeState : primaryStore.getState(false);
    const activeM = catalog.get(activeOwner) ?? catalog.primary();
    const multi = machines.length >= 2;

    chatOwner.clear();
    projectOwner.clear();
    askOwner.clear();

    const mergedChats = [];
    const unlist = (id) => { const at = mergedChats.findIndex((c) => c.id === id); if (at >= 0) mergedChats.splice(at, 1); }; // an earlier chat has an owner and no row
    const gone = new Map();
    // chatsIn: every listed machine's chats are in the list (none connecting, offline, too old or not read yet), so a chat
    // that is not there is gone. Until then a kept box whose chat is missing may be another machine's, and is not dropped.
    // ponytail: a machine that stays offline keeps the boxes of chats deleted elsewhere until a later load.
    let chatsIn = machines.every((m) => m.local || secondaries.has(m.id));
    const mergedProjects = [];
    const mergedArchived = [];
    const mergedPast = [], seenProjects = new Set();
    const seenArchived = new Set();

    for (const [mId, st] of allStores()) {
      const m = catalog.get(mId);
      const s = st === activeSt ? activeState : st === primaryStore ? primaryState : st.getState(false);
      if (s.live?.offline && !m?.local) gone.set(mId, s.live);
      if (!s.live?.ready) chatsIn = false;
      for (const c of s.chats ?? []) {
        // A chat sent to another machine is on both under one id: one row, the copy that can still go on. While it moves that
        // is the paused one, which finishes or ends the move; after it, the one that did not move away.
        const other = chatOwner.get(c.id);
        if (other !== undefined) {
          if (rank(st, c.id) <= rank(storeFor(other), c.id)) continue;
          unlist(c.id);
        }
        chatOwner.set(c.id, mId);
        mergedChats.push({
          ...c,
          // The folder picker shows this page's own machine's folders, so only its chats offer it.
          folderPick: !!c.folderPick && st === primaryStore,
          machineId: mId,
          machineName: m?.name ?? mId,
          machineIcon: m?.icon ?? 'server',
          machineKind: m?.kind ?? 'server',
          // A machine pick is starting this empty chat again: said above the box, as a new folder or agent is.
          ...(c.id === picking && { pickNote: 'Changing over… Your message waits in the box.' }),
        });
      }
      for (const c of s.past ?? []) { chatOwner.set(c.id, mId); mergedPast.push({ ...c, machineId: mId, machineName: m?.name ?? mId }); }
      for (const p of s.projects ?? []) {
        projectOwner.set(p.id, mId);
        const key = `${mId}:${p.id}`;
        if (!seenProjects.has(key)) {
          seenProjects.add(key);
          mergedProjects.push({ ...p, machineId: mId });
        }
      }
      for (const p of s.archivedProjects ?? []) {
        projectOwner.set(p.id, mId);
        const key = `${mId}:${p.id}`;
        if (!seenArchived.has(key)) {
          seenArchived.add(key);
          mergedArchived.push({ ...p, machineId: mId });
        }
      }
    }

    // The open chat of a machine that is away stays in the list, as last read. No owner is set: it is listed nowhere.
    const away = aside && activeSt === aside.entry.store ? chatAway(aside.id) : null;
    const left = away && setAside(activeState.activeChatId) && activeState.chats?.find((c) => c.id === activeState.activeChatId);
    if (left) {
      // A copy that moved away to that machine is no place to go on: it is not shown, and owns nothing meanwhile.
      if (chatOwner.delete(left.id)) unlist(left.id);
      const m = catalog.get(aside.id) ?? aside.entry.was;
      mergedChats.push({ ...left, folderPick: false, machineId: aside.id, machineName: m.name, machineIcon: m.icon, machineKind: m.kind, away });
    }

    // Pinned chats first, then by the user's own last message, as each machine's store does: an agent writing moves no row.
    mergedChats.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.saidAt ?? 0) - (a.saidAt ?? 0));

    // Active chat's own Asks first, followed by open Asks from every other machine/chat.
    const mergedAsks = [];
    const seenAsks = new Set();
    for (const a of activeState.openAsks ?? []) {
      seenAsks.add(a.id);
      if (away) { mergedAsks.push({ ...a, away }); continue; }
      askOwner.set(a.id, activeM.id);
      mergedAsks.push({ ...a, machineId: activeM.id, machineName: activeM.name });
    }
    for (const [mId, st] of allStores()) {
      const m = catalog.get(mId);
      for (const a of st.allOpenAsks?.() ?? []) {
        askOwner.set(a.id, mId);
        if (seenAsks.has(a.id)) continue;
        seenAsks.add(a.id);
        const from = a.from || (multi && m?.name ? `${a.chatTitle || 'Chat'} · ${m.name}` : (a.chatTitle || 'Chat'));
        mergedAsks.push({ ...a, from, machineId: mId, machineName: m?.name ?? mId });
      }
    }
    keepHomes([...mergedChats, ...mergedPast].map((c) => [c.projectId, c.machineId]));

    return {
      ...activeState,
      ...((farSay ?? away) && { live: { ...activeState.live, error: farSay ?? away } }),
      focus: primaryState.focus,
      userName: primaryState.userName,
      selectedProjectId: primaryState.selectedProjectId,
      chats: mergedChats,
      past: mergedPast,
      openAsks: mergedAsks,
      projects: mergedProjects,
      archivedProjects: mergedArchived,
      chatsIn,
      // down: connected in the list, and not answering now (the chip will not pick it); lost: for long enough to say Offline.
      machines: machines.map((m) => (gone.has(m.id) || wereLost.has(m.id) ? { ...m, down: gone.has(m.id), lost: lostNow(m, gone.get(m.id)) } : m)),
    };
  }

  // The open chat of the store set aside, with no copy elsewhere that can go on.
  const setAside = (chatId) => !!aside && aside.id === activeOwner && aside.entry.store.getState(false).activeChatId === chatId
    && !allStores().some(([, st]) => st.getState(false).chats?.some((c) => c.id === chatId) && rank(st, chatId) > 0);

  const findChatOwner = (chatId) => {
    if (setAside(chatId)) return null;
    const owner = chatOwner.get(chatId);
    if (owner && storeFor(owner)) return owner;
    for (const [mId, st] of allStores()) {
      const s = st.getState(false);
      if (s.chats?.some((c) => c.id === chatId) || s.past?.some((c) => c.id === chatId)) {
        chatOwner.set(chatId, mId);
        return mId;
      }
    }
    return null;
  };

  // Where a chat, an Ask or a project was last listed; null when that machine has no store now, or nothing says yet which
  // it is. With one machine there is no other to mistake it for.
  const homeStore = (id, of = chatHomes) => {
    if (of.has(id)) return of.get(id) === null ? primaryStore : storeFor(of.get(id));
    return catalog.list().length < 2 ? primaryStore : null;
  };
  // The store of the machine a chat is on, or null. The open chat of a machine that is away has the one set aside for it.
  // Only an old copy is listed: it is the chat's store for a read, or once the chat's machine has said it has no such chat.
  const chatStore = (chatId, read) => {
    const owner = findChatOwner(chatId);
    if (owner) return read || !oldCopy(chatId, owner) || homeStore(chatId)?.getState(false).live?.ready ? storeFor(owner) : null;
    if (aside?.entry.store.getState(false).activeChatId === chatId) return aside.entry.store;
    if (!chatHomes.has(chatId)) for (const [mId, st] of allStores()) if (st.moveOf?.(chatId)) { homeIs(chatId, mId, chatHomes); break; } // held there, not listed
    return homeStore(chatId);
  };

  // The store of the machine a project is on, or null.
  const projectStore = (projectId) => {
    const owner = projectOwner.get(projectId);
    if (owner && storeFor(owner)) return storeFor(owner);
    for (const [mId, st] of allStores()) {
      const s = st.getState(false);
      if (s.projects?.some((p) => p.id === projectId) || s.archivedProjects?.some((p) => p.id === projectId)) {
        projectOwner.set(projectId, mId); homeIs(projectId, mId);
        return st;
      }
    }
    return homeStore(projectId, homes);
  };
  // Why a machine that is listed has no store: it is still tried, or it said why not.
  const noStore = (m) => m.status === 'connecting' ? `Connecting to ${m.name}…` : tried(m) || m.status === 'connected' ? `${m.name} can't be reached.` : m.status === 'outdated' ? `The P9 on ${m.name} is too old. Update it.` : `${m.name} asks for a sign-in.`;
  const whyAway = (id) => {
    const m = catalog.get(homes.get(id) ?? id);
    return m ? noStore(m) : homes.has(id) ? 'The machine this project is on is no longer linked.' : everLinked.has(id) ? 'This machine is no longer linked.' : 'P9 does not know yet which machine this project is on.';
  };
  // The same for a chat's machine.
  const chatAway = (id) => { const m = catalog.get(id); return m ? noStore(m) : 'The machine this chat is on is no longer linked.'; };
  // Nothing was sent, so it is no answer to retry or to be unsure of.
  const refused = (why) => ({ status: 503, body: { error: 'machine-away', reason: why, detail: why } });
  // A call about a chat or an Ask whose machine has no store: what it gives back, and why.
  const refuse = (call, id) => {
    const why = chatHomes.has(id) ? chatAway(chatHomes.get(id)) : 'P9 does not know yet which machine this chat is on.';
    if (GIVES[call]) return GIVES[call](why);
    if (!SAID[call]) return Promise.resolve(refused(why));
    farSay = `${SAID[call]} ${why}`; emit();
    return false;
  };

  // A send, a stop or an answer is passed on: why the last one was not is old.
  const passed = (call) => { if (farSay && SAID[call]) { farSay = null; emit(); } };

  const askStore = (askId) => {
    const owner = askOwner.get(askId);
    if (owner && storeFor(owner)) return storeFor(owner);
    for (const [mId, st] of allStores()) {
      if ((st.allOpenAsks?.() ?? []).some((a) => a.id === askId)) {
        askOwner.set(askId, mId); homeIs(askId, mId, chatHomes);
        return st;
      }
    }
    return homeStore(askId);
  };

  const registerHook = (name) => (fn) => {
    hookFns[name].add(fn);
    const pOff = primaryStore[name]?.(fn);
    if (pOff) primaryHookUnsubs.get(name).set(fn, pOff);
    for (const entry of [...secondaries.values(), ...(aside ? [aside.entry] : [])]) {
      const off = entry.store[name]?.(fn);
      if (off) entry.hookUnsubs.get(name).set(fn, off);
    }
    return () => {
      hookFns[name].delete(fn);
      const pMap = primaryHookUnsubs.get(name);
      pMap.get(fn)?.();
      pMap.delete(fn);
      for (const entry of [...secondaries.values(), ...(aside ? [aside.entry] : [])]) {
        const sMap = entry.hookUnsubs.get(name);
        sMap.get(fn)?.();
        sMap.delete(fn);
      }
    };
  };

  const api = {
    machines: catalog,
    ...Object.fromEntries(STORE_HOOKS.map((name) => [name, registerHook(name)])),
    getState,
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    setFocus(focus) {
      const res = primaryStore.setFocus?.(focus);
      emit();
      return res;
    },
    // The plan windows are this page's own P9's, so its own store reads them, whichever machine's chat is open; a linked
    // chat's card draws the same rows (live-card.mjs planRows). Its store reads none: they would grey out its agents.
    watchUsage: () => primaryStore.watchUsage?.(),
    setSelectedProject(projectId) {
      const res = primaryStore.setSelectedProject?.(projectId);
      emit();
      return res;
    },
    selectChat(chatId) {
      if (aside && aside.id === activeOwner && !chatOwner.has(chatId) && ownerStore().getState(false).activeChatId === chatId) return true; // open already
      const owner = findChatOwner(chatId);
      if (!owner) return false;
      const st = storeFor(owner);
      if (!st) return false;
      const was = ownerStore();
      activeOwner = owner; farSay = null;
      const ok = st.selectChat(chatId);
      if (was !== st) was.leave?.();
      dropAside();
      emit();
      return ok;
    },
    // Asked of every machine: a chat left out of its machine's list has no owner here yet.
    keepListed: (chatId) => allStores().some(([, st]) => st.keepListed?.(chatId)),
    async reveal(chatId, cursor) {
      const owner = findChatOwner(chatId);
      if (!owner) return false;
      const st = storeFor(owner);
      if (!st) return false;
      const was = ownerStore();
      activeOwner = owner; dropAside();
      if (was !== st) was.leave?.();
      emit();
      return st.reveal(chatId, cursor);
    },
    // A file linked in a chat of another machine: read, shown or saved there (action: fileRead, fileImage, fileSave, filePiece), and
    // nowhere else. The machine is the chat's own when the file was opened; never this page's or the open chat's instead.
    async chatFile(chatId, machineId, action, body) {
      const no = (status, error) => ({ status, body: { error } });
      if (!['fileRead', 'fileImage', 'fileSave', 'filePiece'].includes(action) || !machineId || machineId === primaryId()) return no(400, 'request-refused');
      const link = catalog.get(machineId) ? await linked(machineId) : false;
      if (link === null) return no(503, 'link-unknown');
      if (!link) return no(401, 'not-linked');
      const st = secondaries.get(machineId)?.store;
      if (!st) return no(503, 'daemon-unavailable');
      const owner = findChatOwner(chatId);
      if (owner && owner !== machineId) return no(400, 'chat-moved');
      return st.chatCall(chatId, action, body);
    },
    answerAsk(askId, text, via) {
      // Answered from its block before the Asks are read: it came with the open chat, whose store sends only for one it holds.
      const st = askStore(askId) ?? (via === 'chat' && !chatHomes.has(askId) ? ownerStore() : null);
      if (!st) return refuse('answerAsk', askId);
      passed('answerAsk');
      return st.answerAsk(askId, text, via);
    },
    async searchChats(q, o) {
      if (!secondaries.size) return primaryStore.searchChats?.(q, o);
      const results = await Promise.all(allStores().map(async ([mId, st]) => {
        const r = await st.searchChats?.(q, o).catch(() => null);
        return { mId, r };
      }));
      const hits = [];
      let ok = false, more = false, partial = false;
      for (const { mId, r } of results) {
        if (r?.status === 200 && Array.isArray(r.body?.hits)) {
          ok = true;
          if (r.body.more) more = true;
          if (r.body.partial) partial = true;
          for (const h of r.body.hits) hits.push({ ...h, machineId: mId });
        }
      }
      return ok
        ? { status: 200, body: { hits, ...(more && { more }), ...(partial && { partial }) } }
        : (results[0]?.r ?? { status: 503, body: { error: 'daemon-unavailable' } });
    },
    // Every machine's, not the open chat's machine's alone: the page asks them what an update's restart would lose.
    allOpenAsks: () => everyStore().flatMap((st) => st.allOpenAsks?.() ?? []),
    ...Object.fromEntries(['editsLeft', 'going', 'heldFiles', 'picked', 'questionOpen'].map((k) => [k, (id) => everyStore().some((st) => st[k]?.(id))])),
    // Skills: a project's are on its machine. The ones for all projects are this page's own P9's (id null) or, with a
    // machine's ID, that linked machine's, whichever machine the open chat is on.
    ...Object.fromEntries(['skills', 'addSkill', 'skillText', 'setSkill', 'removeSkill'].map((k) => [k, (id, ...rest) => {
      const m = id && !homes.has(id) && catalog.get(id), st = m ? storeFor(id) : id ? projectStore(id) : primaryStore;
      return st ? st[k](m ? null : id, ...rest) : Promise.resolve(refused(whyAway(id)));
    }])),
    // The folder pickers show this page's own P9's folders, so they fit only the skills kept there.
    skillsHere: (id) => !id || (!secondaries.has(id) && projectStore(id) === primaryStore),
    // Why a project's page can change nothing now, in words: its machine is lost (not answering for long enough to say so),
    // is not linked any more, or is not known yet. null: it can, or it is a short silence, which switches nothing off.
    projectAway(id) {
      const st = projectStore(id);
      if (!st) return whyAway(id);
      const { live } = st.getState(false), m = st === primaryStore ? catalog.primary() : catalog.get(homes.get(id));
      if (!live?.offline || !m || !lostNow(m, live)) return null;
      const name = st === primaryStore ? 'P9 on this computer' : m.name;
      return `${name} can't be reached.`;
    },
    // Made where the open chat is; its page opens before that machine lists it.
    async createProject(body) {
      if (aside?.id === activeOwner) return { status: 503, body: { error: 'machine-away', detail: chatAway(aside.id) } };
      const st = ownerStore(), mId = st === primaryStore ? primaryId() : activeOwner, r = await st.createProject(body);
      if (r?.status === 201 && r.body?.project?.id) homeIs(r.body.project.id, mId);
      return r;
    },
    // The Library page: each machine with its own store, this page's first. down: linked, and not answering now; lost: down for long enough to say so; why: it answers but cannot be used.
    machineStores: () => catalog.list().sort((a, b) => Number(b.local) - Number(a.local)).map((m) => {
      const store = m.local ? primaryStore : storeFor(m.id);
      const live = store?.getState(false).live;
      // With no store it is still being tried, or it said why not (outdated, sign-in): that needs no wait.
      const trying = !!store || tried(m);
      return { id: m.id, name: m.name, local: m.local, store, listed: !!live?.listed, down: !store || !!live?.offline, lost: !trying || lostNow(m, live), ...(!trying && { why: noStore(m) }) };
    }),
    // Settings changes this page's own profiles, whichever machine the open chat is on.
    reloadProfiles: () => primaryStore.reloadProfiles?.(),
    async reload() {
      await Promise.all(allStores().map(([, st]) => st.reload?.().catch(() => null)));
    },
    // A new chat starts on the machine its project is on, whichever chat is showing; one given a folder and no project,
    // where the open chat is (the folder was made there); with neither, on the machine picked in the box's chip
    // (newChatStore). It is opened as one here is (quiet: not).
    async addChat(opts = {}) {
      const st = opts.projectId ? projectStore(opts.projectId) : typeof opts.folder === 'string' ? ownerStore() : newChatStore();
      farSay = null;
      if (!st) { farSay = `No chat was started. ${whyAway(opts.projectId)}`; emit(); return null; }
      const id = await st.addChat(opts);
      if (opts.quiet || st === ownerStore()) return id;
      if (id) api.selectChat(id);
      else { farSay = st.getState(false).live?.error ?? null; emit(); }
      return id;
    },
    // The agents a new chat can start with: those of the machine it will start on (its project's, else the picked one),
    // not the open chat's.
    newChatAgents: (projectId) => (projectId ? projectStore(projectId) : newChatStore())?.startable?.() ?? [],
    // The box's machine chip on an empty chat: the chat starts again on the picked machine, as a new folder or agent
    // starts an empty chat again (live-store replace), and the pick is kept for this device's next New chat. The box's
    // draft and files move first (onReplaced), then the new chat is shown, and the empty one goes if it is still empty.
    // A chat opened while the other machine answered stays open: the new one is in the list.
    // false: nothing changed (not an empty chat, or the machine cannot take one: offline, too old, on hold).
    async pickMachine(chatId, machineId) {
      if (setAside(chatId)) { farSay = `This chat can't change machines now. ${chatAway(aside.id)}`; emit(); return false; }
      const from = findChatOwner(chatId), old = from && storeFor(from), to = storeFor(machineId);
      if (picking || !old || !to || !takers().some((m) => m.id === machineId)) return false;
      if (from === machineId) { catalog.pick(machineId); return true; }
      const empty = () => !!old.getState(false).chats?.find((c) => c.id === chatId)?.fresh;
      if (!empty()) return false;
      picking = chatId; farSay = null; emit();
      try {
        const id = await to.addChat({ quiet: true });
        if (!id) {
          farSay = to.newWhy?.() ?? to.getState(false).live?.error ?? `${catalog.get(machineId)?.name ?? 'That machine'} did not start the chat. Try again.`;
          return false;
        }
        // A message sent while the other machine answered: the chat stays where it is, and the one just made goes.
        if (!empty()) { void to.dropEmpty?.(id); return false; }
        catalog.pick(machineId);
        await Promise.all([...hookFns.onReplaced].map((fn) => Promise.resolve(fn(chatId, id)).catch(() => {})));
        if (ownerStore() === old && old.getState(false).activeChatId === chatId) api.selectChat(id);
        void old.dropEmpty?.(chatId);
        return true;
      } finally { picking = null; emit(); }
    },
    // Split view's other pane reads its chat's own store, so what the merged state adds for the box is added here: the
    // chat's machine and the machines, for its chip, and the folder picker only on this page's own machine.
    // That machine's store may end and another take its place while the pane is kept, so it is looked up at each use; with none, a call
    // about the chat is refused, as below.
    view(chatId, pick) {
      let st, v;
      const now = () => {
        const next = chatStore(chatId, true) ?? st ?? ownerStore();
        if (next !== st) { st = next; v = st.view(chatId, pick); }
        return v;
      };
      const add = (s) => ({ ...s, machines: catalog.list(), chats: s.chats?.map((c) => (c.id === chatId ? { ...c, machineId: findChatOwner(chatId) ?? primaryId(), folderPick: !!c.folderPick && st === primaryStore } : c)) });
      const getState = () => add(now().getState());
      const subscribe = (fn) => {
        let on, off;
        const follow = () => { if (now() === on) return false; off?.(); on = v; off = on.subscribe((s) => fn(add(s))); return true; };
        const moved = () => { if (follow()) fn(getState()); };
        follow(); listeners.add(moved);
        return () => { listeners.delete(moved); off(); };
      };
      const about = (k, id) => id && typeof id === 'string' && !NO_ID.has(k) && (SAID[k] || !(k in api));
      const ask = (k) => (...a) => { if (about(k, a[0]) && !chatStore(chatId, READS.has(k))) return refuse(k, chatId); passed(k); return now()[k](...a); };
      return new Proxy({}, { get: (_, k) => (k === 'getState' ? getState : k === 'subscribe' ? subscribe : typeof now()[k] === 'function' ? ask(k) : v[k]) });
    },
    stop() {
      stopped = true;
      clearInterval(waitTimer);
      unsubPrimary();
      unsubCatalog();
      for (const [, entry] of secondaries) {
        entry.unsub();
        clearEntryHooks(entry.hookUnsubs);
        entry.store.stop?.();
      }
      if (aside) { aside.entry.unsub(); clearEntryHooks(aside.entry.hookUnsubs); aside.entry.store.stop?.(); aside = null; }
      clearEntryHooks(primaryHookUnsubs);
      secondaries.clear();
      primaryStore.stop?.();
      catalog.stop?.();
      clearActiveCatalog(catalog);
    },
  };

  return new Proxy(api, {
    get(target, prop) {
      if (Reflect.has(target, prop)) return Reflect.get(target, prop);
      const st = ownerStore();
      const val = st[prop];
      if (typeof val !== 'function') return val;
      return (...args) => {
        const id = typeof args[0] === 'string' && !NO_ID.has(prop) && args[0];
        if (!id) return ownerStore()[prop](...args);
        // The ID says whose call it is. A project not listed yet is known by the call: one of PROJECT_CALLS, or a chatCall
        // the sprint screens mark as a project's (phone-chat.mjs projectCall).
        const ofProject = !chatOwner.has(id) && !chatHomes.has(id) && (homes.has(id) || PROJECT_CALLS.has(prop) || args[3] === 'project');
        const to = ofProject ? projectStore(id) : chatStore(id, READS.has(prop));
        if (to) passed(prop);
        return to ? to[prop](...args) : ofProject ? Promise.resolve(refused(whyAway(id))) : refuse(prop, id);
      };
    },
  });
}
