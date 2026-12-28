// Per-client machine list, protocol version check and hold switch.
// Persists non-local machine metadata in client storage; holds no tokens or secrets.
import { MACHINE_KIND_ICON, checkMachineVersion } from '../../../../packages/protocol/machine.mjs';

export const MACHINES_STORAGE_KEY = 'p9-machines';
const CONNECTED_PROBE_INTERVAL_MS = 30_000;
// The machine picked in the box's chip, where this device's next New chat starts.
export const MACHINE_PICK_KEY = 'p9-machine-pick';

/** @typedef {{ id: string, local: boolean, address: string, name: string, hostname: string, kind: string, icon: string, hold: boolean, version: string | null, protocol: number | null, status: 'connecting' | 'connected' | 'outdated' | 'offline', error: string | null, lost?: boolean }} MachineEntry */
/** @typedef {ReturnType<typeof createMachineCatalog>} MachineCatalog */

let activeCatalog = null;
const catalogWatchers = new Set();

export function setActiveCatalog(cat) {
  activeCatalog = cat ?? null;
  for (const fn of catalogWatchers) fn(activeCatalog);
}

export function clearActiveCatalog(cat) {
  if (activeCatalog === cat) setActiveCatalog(null);
}

export function subscribeCatalog(fn) {
  catalogWatchers.add(fn);
  fn(activeCatalog);
  return () => { catalogWatchers.delete(fn); };
}

// Accepts https origins, or localhost/127.0.0.1/*.localhost http origins for local tests.
export function normalizeAddress(raw) {
  if (typeof raw !== 'string') return null;
  const trimmed = raw.trim();
  if (!trimmed || trimmed.length > 256) return null;
  let url;
  try { url = new URL(trimmed); } catch { return null; }
  if (url.username || url.password || url.search || url.hash || (url.pathname && url.pathname !== '/')) return null;
  const localHttp = url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname === '127.0.0.1' || url.hostname.endsWith('.localhost'));
  if (url.protocol !== 'https:' && !localHttp) return null;
  return url.origin;
}

// What the link form takes beyond a full address: a bare MagicDNS name (with the tailnet suffix this machine's tailscale
// reports) or a *.ts.net name with no scheme, either with a port after it. Both become https, and everything still goes through normalizeAddress.
const LABEL = '[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?';
const BARE = new RegExp(`^${LABEL}$`, 'i');
const SUFFIX = new RegExp(`^(?:${LABEL}\\.)+${LABEL}$`, 'i');
const TS_NAME = new RegExp(`^((?:${LABEL}\\.)+ts\\.net)\\.?(:\\d{1,5})?/?$`, 'i');
const PORT = /:\d{1,5}$/;
export const bareName = (raw) => BARE.test(raw.trim().replace(PORT, ''));

export function expandAddress(raw, suffix) {
  if (typeof raw !== 'string') return null;
  const typed = raw.trim();
  const named = TS_NAME.exec(typed);
  if (named) return normalizeAddress('https://' + named[1] + (named[2] ?? ''));
  if (!bareName(typed)) return normalizeAddress(typed);
  const [name, port] = typed.split(':');
  return suffix && SUFFIX.test(suffix) ? normalizeAddress(`https://${name}.${suffix}${port ? ':' + port : ''}`) : null;
}

const safeRead = (storage) => {
  if (!storage) return [];
  try {
    const parsed = JSON.parse(storage.getItem(MACHINES_STORAGE_KEY) || '[]');
    if (!Array.isArray(parsed)) return [];
    return parsed.filter((m) => m && typeof m === 'object' && normalizeAddress(m.address));
  } catch { return []; }
};

const safeWrite = (storage, list) => {
  if (!storage) return;
  try {
    const remote = list.filter((m) => !m.local).map(({ id, address, name, hostname, kind, icon }) => ({ id, address, name, hostname, kind, icon }));
    if (remote.length) storage.setItem(MACHINES_STORAGE_KEY, JSON.stringify(remote));
    else storage.removeItem(MACHINES_STORAGE_KEY);
  } catch {}
};

// Creates a client-side catalog of machines: always includes the primary daemon plus any saved peer machines.
/** @param {{ primaryChat?: any, transportFor?: ((entry: MachineEntry) => any) | null, storage?: Storage | null }} [opts] */
export function createMachineCatalog({ primaryChat, transportFor = null, storage = globalThis.localStorage } = {}) {
  const listeners = new Set();
  const transports = new Map();
  const probes = new Map();
  let started = false;
  let stopped = false;

  /** @type {MachineEntry} */
  const primary = {
    id: 'local',
    local: true,
    address: '',
    name: 'This computer',
    hostname: '',
    kind: 'desktop',
    icon: MACHINE_KIND_ICON.desktop,
    hold: false,
    version: null,
    protocol: null,
    status: 'connecting',
    error: null,
  };
  /** @type {MachineEntry[]} */
  const entries = [primary];
  if (primaryChat) transports.set(primary, primaryChat);

  const emit = () => {
    const snap = list();
    for (const fn of listeners) fn(snap);
  };

  const list = () => entries.map((m) => ({ ...m }));
  const find = (id) => entries.find((m) => m.id === id) ?? null;
  const persist = () => safeWrite(storage, entries);

  const check = async (entry, retry) => {
    const transport = transports.get(entry);
    if (!transport || stopped) return { ...entry };
    let r;
    try { r = await transport('machine', {}); } catch { r = null; }
    if (stopped || !entries.includes(entry)) return { ...entry };

    if (r?.status === 200 && r.body && typeof r.body === 'object') {
      const check = checkMachineVersion(r.body);
      entry.version = check.version;
      entry.protocol = Number.isInteger(r.body.protocol) ? r.body.protocol : null;
      if (!check.ok) {
        entry.status = 'outdated';
        entry.error = check.message;
        emit();
        return { ...entry };
      }
      // The list kept from another P9 can have this one as a linked machine: the answer from here wins, and that entry goes.
      const double = entry.local && entries.find((e) => e !== entry && e.id === r.body.id);
      if (double) drop(double);
      if (typeof r.body.id === 'string' && r.body.id && !entries.some((e) => e !== entry && e.id === r.body.id)) entry.id = r.body.id;
      entry.name = typeof r.body.name === 'string' && r.body.name ? r.body.name : entry.name;
      entry.hostname = typeof r.body.hostname === 'string' ? r.body.hostname : '';
      entry.kind = typeof r.body.kind === 'string' ? r.body.kind : entry.kind;
      entry.icon = typeof r.body.icon === 'string' && r.body.icon ? r.body.icon : (MACHINE_KIND_ICON[entry.kind] ?? 'server');
      entry.hold = !!r.body.hold;
      entry.status = 'connected';
      entry.error = null;
      delete entry.lost;
      persist();
      emit();
      return { ...entry };
    }

    if (r?.status === 404) {
      if (entry.local) {
        // Keep primary connected when talking to a mock or older local bridge that omits /machine.
        entry.status = 'connected';
        entry.error = null;
      } else {
        const check = checkMachineVersion(null);
        entry.status = 'outdated';
        entry.error = check.message;
      }
      emit();
      return { ...entry };
    }

    if (r?.status === 401 || r?.status === 403) {
      entry.status = 'offline';
      entry.error = 'Sign-in required';
      emit();
      return { ...entry };
    }

    const failures = ++retry.failures;
    retry.timer = setTimeout(() => void probe(entry), Math.min(30_000, 500 * 2 ** Math.min(failures - 1, 6)));
    retry.timer.unref?.();
    // lost: said to the user only from its sixth try, over 10 s after the first (live-store.mjs GRACE); until then it is connecting.
    const lost = failures >= 6;
    if (failures >= 3 && (entry.error !== 'Cannot reach machine' || (lost && !entry.lost))) {
      entry.status = 'offline';
      entry.error = 'Cannot reach machine';
      if (lost) entry.lost = true;
      emit();
    }
    return { ...entry };
  };

  const drop = (entry) => {
    entries.splice(entries.indexOf(entry), 1);
    transports.delete(entry);
    clearTimeout(probes.get(entry)?.timer);
    probes.delete(entry);
  };

  const probe = (entry) => {
    if (stopped || !transports.has(entry)) return Promise.resolve({ ...entry });
    let retry = probes.get(entry);
    if (retry?.pending) return retry.pending;
    if (!retry) probes.set(entry, retry = { failures: 0 });
    clearTimeout(retry.timer);
    retry.timer = null;
    retry.pending = check(entry, retry).finally(() => {
      retry.pending = null;
      if (retry.timer || probes.get(entry) !== retry) return;
      if (started && entry.status === 'connected') {
        retry.failures = 0;
        retry.timer = setTimeout(() => void probe(entry), CONNECTED_PROBE_INTERVAL_MS);
        retry.timer.unref?.();
      } else {
        probes.delete(entry);
      }
    });
    return retry.pending;
  };

  const addEntry = ({ id, address, name, hostname, kind, icon, transport }, save = true) => {
    const normalized = normalizeAddress(address);
    if (!normalized) return { ok: false, error: 'invalid-address' };
    if (entries.some((m) => m.address === normalized)) return { ok: false, error: 'duplicate-address' };
    const resolvedKind = kind && Object.hasOwn(MACHINE_KIND_ICON, kind) ? kind : 'server';
    /** @type {MachineEntry} */
    const entry = {
      id: typeof id === 'string' && id ? id : normalized,
      local: false,
      address: normalized,
      name: typeof name === 'string' && name.trim() ? name.trim() : new URL(normalized).hostname,
      hostname: typeof hostname === 'string' ? hostname : '',
      kind: resolvedKind,
      icon: typeof icon === 'string' && icon ? icon : MACHINE_KIND_ICON[resolvedKind],
      hold: false,
      version: null,
      protocol: null,
      status: 'connecting',
      error: null,
    };
    const resolvedTransport = transport ?? (transportFor ? transportFor(entry) : null);
    entries.push(entry);
    if (resolvedTransport) transports.set(entry, resolvedTransport);
    if (save) persist();
    emit();
    if (resolvedTransport && started) void probe(entry);
    return { ok: true, machine: { ...entry } };
  };

  // Restore saved remote machines from this client's storage.
  for (const saved of safeRead(storage)) {
    addEntry(saved, false);
  }

  return {
    list,
    get: (id) => { const m = find(id); return m ? { ...m } : null; },
    primary: () => ({ ...primary }),
    transportOf: (id) => { const m = find(id); return m ? transports.get(m) ?? null : null; },
    connectable: () => entries.filter((m) => m.status === 'connected' && !m.hold).map((m) => ({ ...m })),
    // The chip's pick, kept on this device as the list is. It is only where New chat starts while that machine is one of
    // connectable()'s; one that is gone, offline or on hold is passed over, not forgotten.
    picked: () => { try { return storage?.getItem(MACHINE_PICK_KEY) ?? null; } catch { return null; } },
    pick(id) { try { storage?.setItem(MACHINE_PICK_KEY, id); } catch {} },
    subscribe(fn) {
      listeners.add(fn);
      return () => { listeners.delete(fn); };
    },
    start() {
      if (started) return this;
      started = true;
      if (primaryChat) void probe(primary);
      for (const m of entries) if (!m.local && transports.get(m)) void probe(m);
      return this;
    },
    retryUnavailable() {
      for (const m of entries) if (m.status === 'connecting' || m.status === 'offline') void probe(m);
    },
    stop() {
      stopped = true;
      for (const retry of probes.values()) clearTimeout(retry.timer);
      probes.clear();
      listeners.clear();
    },
    addMachine: (spec) => addEntry(spec, true),
    removeMachine(id) {
      const idx = entries.findIndex((m) => m.id === id);
      if (idx < 0 || entries[idx].local) return false;
      drop(entries[idx]);
      persist();
      emit();
      return true;
    },
    recheck(id) {
      const m = find(id);
      if (!m) return Promise.resolve(null);
      m.status = 'connecting';
      m.error = null;
      emit();
      return probe(m);
    },
    async setHold(id, hold) {
      return this.updateMachine(id, { hold: !!hold });
    },
    async updateMachine(id, patch) {
      const m = find(id);
      const transport = m && transports.get(m);
      if (!m || !transport) return { ok: false, error: 'unknown-machine' };
      let r;
      try { r = await transport('machine', patch); } catch { r = null; }
      if (r?.status !== 200 || !r.body) return { ok: false, error: r?.body?.error || 'no-answer' };
      m.name = typeof r.body.name === 'string' && r.body.name ? r.body.name : m.name;
      m.hostname = typeof r.body.hostname === 'string' ? r.body.hostname : m.hostname;
      m.kind = typeof r.body.kind === 'string' ? r.body.kind : m.kind;
      m.icon = typeof r.body.icon === 'string' && r.body.icon ? r.body.icon : m.icon;
      m.hold = !!r.body.hold;
      persist();
      emit();
      return { ok: true, machine: { ...m } };
    },
  };
}
