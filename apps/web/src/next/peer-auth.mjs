// Silent cross-machine pass redemption for phone clients and linked-peer discovery for both desktop and phone.
// Lazy-loaded via multi-store.mjs after first paint so startup JS carries none of it.
import { phoneChat } from './phone-chat.mjs';

/** @param {{ primaryChat: any, machineId: string, baseUrl: string, fetch?: typeof globalThis.fetch }} opts */
export function createPhonePeerTransport({ primaryChat, machineId, baseUrl, fetch = globalThis.fetch }) {
  let csrf = '';
  let inflight = null;

  const ensurePass = () => {
    if (inflight) return inflight;
    inflight = (async () => {
      let asked;
      try { asked = await primaryChat('machinePeer', { machineId }); } catch { asked = null; }
      if (asked?.status !== 200 || typeof asked.body?.pass !== 'string') return false;
      // The pass goes only to the address the daemon has for this machine, never a stale saved one or a redirect.
      if (typeof asked.body.origin === 'string' && asked.body.origin !== baseUrl) return false;
      try {
        const res = await fetch(baseUrl + '/auth/pass', {
          method: 'POST',
          redirect: 'error',
          credentials: 'include',
          cache: 'no-store',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ pass: asked.body.pass }),
        });
        const body = await res.json().catch(() => ({}));
        if (res.status !== 200 || typeof body?.csrf !== 'string' || !body.csrf) return false;
        csrf = body.csrf;
        return true;
      } catch {
        return false;
      }
    })().finally(() => { inflight = null; });
    return inflight;
  };

  const inner = phoneChat({ baseUrl, fetch, csrf: () => csrf });

  return async (action, payload = {}) => {
    if (!csrf) await ensurePass();
    let res = await inner(action, payload);
    if (res?.status === 401) {
      csrf = '';
      if (await ensurePass()) res = await inner(action, payload);
    }
    return res;
  };
}

// Discovers linked peers from the primary daemon (GET /machines/links on desktop, GET /machines/peers on phone)
// and registers any missing ones into the client's machine catalog.
/** @param {any} catalog @param {any} primaryChat @param {{ isDesktop?: boolean }} [opts] */
export async function syncLinkedPeers(catalog, primaryChat, { isDesktop = false } = {}) {
  if (!catalog || !primaryChat) return [];
  let res;
  try {
    res = await primaryChat(isDesktop ? 'machineLink' : 'machinePeer', {});
  } catch {
    return [];
  }
  if (res?.status !== 200 || !res.body) return [];
  return addLinkedPeers(catalog, isDesktop ? res.body.links : res.body.peers);
}

// Adds linked machines the catalog lacks, and moves one whose address changed to the address the daemon has.
/** @param {any} catalog @param {any} raw */
// previous: the machine ids linked at the last look. One of them missing now was unlinked (here or on the other
// machine), so its entry goes; a machine added by hand was never in that list and stays.
export function addLinkedPeers(catalog, raw, previous = []) {
  if (!catalog || !Array.isArray(raw)) return [];
  const now = new Set(raw.map((peer) => peer?.machineId));
  for (const id of previous) if (!now.has(id) && catalog.get(id)) catalog.removeMachine(id);
  const added = [];
  for (const peer of raw) {
    if (!peer || typeof peer.machineId !== 'string' || typeof peer.origin !== 'string') continue;
    const known = catalog.get(peer.machineId);
    if (known?.address === peer.origin) continue;
    if (known) catalog.removeMachine(peer.machineId);
    else if (catalog.list().some((m) => m.address === peer.origin)) continue;
    const r = catalog.addMachine({ id: peer.machineId, address: peer.origin, name: peer.name });
    if (r?.ok) added.push(r.machine);
  }
  return added;
}
