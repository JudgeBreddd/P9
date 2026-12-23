// Combines one createLiveStore per connected machine into the single store shape NextApp consumes.
// Keeps single-machine behavior untouched until 2+ machines are present, and routes per-chat/Ask calls to their owner.
import { createLiveStore } from './live-store.mjs';
import { createFakeStore } from './fake-store.mjs';
import { createMachineCatalog, setActiveCatalog } from './machines.mjs';

export function attachMultiMachine(primaryStore, primaryChat, transportFor) {
  const catalog = createMachineCatalog({ primaryChat, transportFor }).start();
  setActiveCatalog(catalog);
  return createMultiStore(primaryStore, catalog);
}

const STORE_HOOKS = ['onPutBack', 'onReplaced', 'onAskInputs', 'onOpenPreview', 'onPickRemote'];

export function createMultiStore(primaryStore, catalog, { sendCap, preload, usage, pickFolder, createStore = createLiveStore } = {}) {
  const listeners = new Set();
  const secondaries = new Map(); // machineId -> { store, unsub, hookUnsubs }
  const hookFns = Object.fromEntries(STORE_HOOKS.map((k) => [k, new Set()]));
  const primaryHookUnsubs = new Map(); // `${name}:${fn}` -> unsub
  const chatOwner = new Map(); // chatId -> machineId
  const askOwner = new Map(); // askId -> machineId
  let activeOwner = catalog.primary().id;
  let stopped = false;

  const emit = () => {
    if (stopped) return;
    const state = getState();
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

  // Start a live store for each newly connected peer machine; stop stores for removed or outdated peers.
  const syncMachines = () => {
    const machines = catalog.list();
    const activeIds = new Set();
    for (const m of machines) {
      if (m.local) continue;
      if (m.status === 'connected') {
        activeIds.add(m.id);
        if (!secondaries.has(m.id)) {
          const transport = catalog.transportOf(m.id);
          if (transport) {
            const st = createStore(createFakeStore(), transport, sendCap, preload, usage, pickFolder).start();
            const unsub = st.subscribe(() => emit());
            const hookUnsubs = new Map();
            for (const name of STORE_HOOKS) {
              for (const fn of hookFns[name]) {
                const off = st[name]?.(fn);
                if (off) hookUnsubs.set(name + ':' + fn, off);
              }
            }
            secondaries.set(m.id, { store: st, unsub, hookUnsubs });
          }
        }
      }
    }
    for (const [id, entry] of secondaries) {
      if (!activeIds.has(id)) {
        entry.unsub();
        for (const off of entry.hookUnsubs.values()) off();
        entry.store.stop?.();
        secondaries.delete(id);
        if (activeOwner === id) activeOwner = primaryId();
      }
    }
    emit();
  };

  const ownerStore = () => storeFor(activeOwner) ?? primaryStore;

  const unsubPrimary = primaryStore.subscribe(() => emit());
  const unsubCatalog = catalog.subscribe(() => {
    if (activeOwner === 'local') activeOwner = primaryId();
    syncMachines();
  });
  syncMachines();

  function getState(cardToo = true) {
    const machines = catalog.list();
    const pId = primaryId();
    if (!secondaries.size) {
      const base = primaryStore.getState(cardToo);
      chatOwner.clear();
      for (const c of base.chats ?? []) chatOwner.set(c.id, pId);
      askOwner.clear();
      for (const a of primaryStore.allOpenAsks?.() ?? base.openAsks ?? []) askOwner.set(a.id, pId);
      return { ...base, machines };
    }

    const activeSt = ownerStore();
    const activeState = activeSt.getState(cardToo);
    const activeM = catalog.get(activeOwner) ?? catalog.primary();
    const multi = machines.length >= 2;

    chatOwner.clear();
    askOwner.clear();

    const mergedChats = [];
    const mergedProjects = [];
    const mergedArchived = [];
    const seenProjects = new Set();
    const seenArchived = new Set();

    for (const [mId, st] of allStores()) {
      const m = catalog.get(mId);
      const s = st === activeSt ? activeState : st.getState(false);
      for (const c of s.chats ?? []) {
        chatOwner.set(c.id, mId);
        mergedChats.push({
          ...c,
          machineId: mId,
          machineName: m?.name ?? mId,
          machineIcon: m?.icon ?? 'server',
          machineKind: m?.kind ?? 'server',
        });
      }
      for (const p of s.projects ?? []) {
        const key = `${mId}:${p.id}`;
        if (!seenProjects.has(key)) {
          seenProjects.add(key);
          mergedProjects.push({ ...p, machineId: mId });
        }
      }
      for (const p of s.archivedProjects ?? []) {
        const key = `${mId}:${p.id}`;
        if (!seenArchived.has(key)) {
          seenArchived.add(key);
          mergedArchived.push({ ...p, machineId: mId });
        }
      }
    }

    // Keep pinned chats first, then newest activity across all machines.
    mergedChats.sort((a, b) => Number(!!b.pinned) - Number(!!a.pinned) || (b.usedAt ?? 0) - (a.usedAt ?? 0));

    // Active chat's own Asks first, followed by open Asks from every other machine/chat.
    const mergedAsks = [];
    const seenAsks = new Set();
    for (const a of activeState.openAsks ?? []) {
      seenAsks.add(a.id);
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

    return {
      ...activeState,
      chats: mergedChats,
      openAsks: mergedAsks,
      projects: mergedProjects,
      archivedProjects: mergedArchived,
      machines,
    };
  }

  const resolveChatStore = (chatId) => {
    const owner = chatOwner.get(chatId);
    if (owner) return storeFor(owner) ?? primaryStore;
    for (const [mId, st] of allStores()) {
      if (st.getState(false).chats?.some((c) => c.id === chatId)) {
        chatOwner.set(chatId, mId);
        return st;
      }
    }
    return ownerStore();
  };

  const resolveAskStore = (askId) => {
    const owner = askOwner.get(askId);
    if (owner) return storeFor(owner) ?? primaryStore;
    for (const [mId, st] of allStores()) {
      if ((st.allOpenAsks?.() ?? []).some((a) => a.id === askId)) {
        askOwner.set(askId, mId);
        return st;
      }
    }
    return ownerStore();
  };

  const registerHook = (name) => (fn) => {
    hookFns[name].add(fn);
    const pOff = primaryStore[name]?.(fn);
    const sOffs = [];
    for (const entry of secondaries.values()) {
      const off = entry.store[name]?.(fn);
      if (off) {
        const key = name + ':' + fn;
        entry.hookUnsubs.set(key, off);
        sOffs.push([entry, key, off]);
      }
    }
    if (pOff) primaryHookUnsubs.set(fn, pOff);
    return () => {
      hookFns[name].delete(fn);
      pOff?.();
      primaryHookUnsubs.delete(fn);
      for (const [entry, key, off] of sOffs) {
        off();
        entry.hookUnsubs.delete(key);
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
    selectChat(chatId) {
      let owner = chatOwner.get(chatId);
      if (!owner) {
        for (const [mId, st] of allStores()) {
          if (st.getState(false).chats?.some((c) => c.id === chatId)) {
            owner = mId;
            chatOwner.set(chatId, mId);
            break;
          }
        }
      }
      if (!owner) return false;
      const st = storeFor(owner);
      if (!st) return false;
      activeOwner = owner;
      const ok = st.selectChat(chatId);
      emit();
      return ok;
    },
    answerAsk(askId, text, via) {
      return resolveAskStore(askId).answerAsk(askId, text, via);
    },
    async searchChats(q, o) {
      const results = await Promise.all(allStores().map(async ([mId, st]) => {
        const r = await st.searchChats?.(q, o).catch(() => null);
        return { mId, r };
      }));
      const hits = [];
      let ok = false;
      for (const { mId, r } of results) {
        if (r?.status === 200 && Array.isArray(r.body?.matches)) {
          ok = true;
          for (const h of r.body.matches) hits.push({ ...h, machineId: mId });
        }
      }
      return ok ? { status: 200, body: { matches: hits } } : (results[0]?.r ?? { status: 503, body: { error: 'daemon-unavailable' } });
    },
    async reload() {
      await Promise.all(allStores().map(([, st]) => st.reload?.().catch(() => null)));
    },
    view(chatId, pick) {
      return resolveChatStore(chatId).view(chatId, pick);
    },
    stop() {
      stopped = true;
      unsubPrimary();
      unsubCatalog();
      for (const [, entry] of secondaries) {
        entry.unsub();
        for (const off of entry.hookUnsubs.values()) off();
        entry.store.stop?.();
      }
      for (const off of primaryHookUnsubs.values()) off();
      primaryHookUnsubs.clear();
      secondaries.clear();
      primaryStore.stop?.();
      catalog.stop?.();
    },
  };

  return new Proxy(api, {
    get(target, prop) {
      if (Reflect.has(target, prop)) return Reflect.get(target, prop);
      const st = ownerStore();
      const val = st[prop];
      if (typeof val !== 'function') return val;
      return (...args) => {
        const targetStore = typeof args[0] === 'string' && chatOwner.has(args[0]) ? resolveChatStore(args[0]) : ownerStore();
        return targetStore[prop](...args);
      };
    },
  });
}
