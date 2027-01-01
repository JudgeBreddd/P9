// Silent cross-machine pass redemption for phone clients and linked-peer discovery for both desktop and phone.
// Lazy-loaded via multi-store.mjs after first paint so startup JS carries none of it.
import { phoneChat } from './phone-chat.mjs';
import { peerPassFailure } from '../../../../packages/protocol/machine.mjs';

/** @param {{ primaryChat: any, machineId: string, baseUrl: string, fetch?: typeof globalThis.fetch }} opts */
export function createPhonePeerTransport({ primaryChat, machineId, baseUrl, fetch = globalThis.fetch }) {
  let csrf = '';
  let inflight = null;

  const ensurePass = () => {
    if (inflight) return inflight;
    inflight = (async () => {
      let asked;
      try { asked = await primaryChat('machinePeer', { machineId }); } catch { asked = null; }
      if (asked?.status !== 200 || typeof asked.body?.pass !== 'string') return peerPassFailure(asked);
      // The pass goes only to the address the daemon has for this machine, never a stale saved one or a redirect.
      if (typeof asked.body.origin === 'string' && asked.body.origin !== baseUrl) return peerPassFailure(asked);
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
        if (res.status !== 200 || typeof body?.csrf !== 'string' || !body.csrf) return peerPassFailure({ status: res.status, body });
        csrf = body.csrf;
        return null;
      } catch {
        return peerPassFailure();
      }
    })().finally(() => { inflight = null; });
    return inflight;
  };

  const inner = phoneChat({ baseUrl, fetch, csrf: () => csrf });

  return async (action, payload = {}) => {
    // A reachability probe goes out without a token. Only a machine that answers it needs a pass: a 401, or a 403 to no token.
    const probe = action === 'machine' && payload && !Object.keys(payload).length;
    const failure = !csrf && !probe ? await ensurePass() : null;
    const sent = csrf, res = await inner(action, payload);
    if (res?.status !== 401 && (sent || res?.status !== 403)) return res;
    // Another request can have got a pass while this one was out: that one is used.
    if (csrf === sent) csrf = '';
    const authFailure = failure ?? (csrf ? null : await ensurePass());
    return authFailure ?? inner(action, payload);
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

const LINKED_KEY = 'p9-linked-machine-ids';

// Adds linked machines the catalog lacks, and moves one whose address changed to the address the daemon has.
/** @param {any} catalog @param {any} raw @param {{ storage?: any }} [opts] */
// The machine ids linked at the last look are kept in storage, so a link ended while this page was closed or the
// machine was off is still seen: one of them missing now was unlinked (here or on the other machine), so its entry
// goes. A machine added by hand was never in that list and stays; its id alone can't tell, it becomes the daemon's.
export function addLinkedPeers(catalog, raw, opts = {}) {
  if (!catalog || !Array.isArray(raw)) return [];
  const now = new Set(raw.map((peer) => peer?.machineId).filter((id) => typeof id === 'string'));
  let storage = null, previous = [];
  try {
    storage = 'storage' in opts ? opts.storage : globalThis.localStorage;
    previous = JSON.parse(storage?.getItem(LINKED_KEY) || '[]');
  } catch {}
  for (const id of Array.isArray(previous) ? previous : []) if (!now.has(id) && catalog.get(id)) catalog.removeMachine(id);
  try { storage?.setItem(LINKED_KEY, JSON.stringify([...now])); } catch {}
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
