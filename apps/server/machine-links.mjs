// Linked P9 machines: 6-digit approval handshake, per-direction bearer tokens (stored hashed on the receiver),
// device state sync (revoked always wins), one-time pass relay, and unlink across both sides.
import { randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { parsePeerOrigin, tailnetRpId } from '../../packages/protocol/machine.mjs';
import { stillAuthorized, captureAuthority } from './authority.mjs';
import { tailnetFetch } from './tailnet.mjs';
import { createLinkGroup, ids, people, sha as hash, GROUP_MAX, UUID, HEX64, NAME } from './link-group.mjs';

const APPROVAL_MS = 10 * 60 * 1000;
const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_PENDING = 3;
const MAX_OUTBOUND = 8;
const MAX_PEER_RESPONSE = 256 * 1024;
const CHECK_MS = 2000;
const FIND_MS = 3000;
// Where P9 may be when an address names no port and 443 is not it: the ports address.mjs takes, and the ones people
// pick by hand beside 8443.
const OTHER_PORTS = [8443, 8444, 8445, 8446, 8447, 8448, 8449, 8450, 9443, 10443];
// The answers that end a wait: linked, refused or expired there, already linked. Anything else is asked again.
const FINAL = [200, 404, 409];

function equal(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const left = Buffer.from(a), right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

// The other machine's refusal, with its error word. Its 401 and 423 speak of this machine's call there; passed on as they
// are, a phone would read them as its own session here ending. A P9 too old to link answers 401 to every such call.
const peerRefusal = (res, error) => ({ status: res.status < 400 || [401, 423].includes(res.status) ? 502 : res.status, error: res.body?.error ?? error });

// What the agents of a linked machine may do here (SECURITY.md § Child chats on a linked machine), lowest first. Each
// machine keeps the level it gives the other, so a link is one-way in effect until both owners raise it.
export const LEVELS = ['read', 'tasks', 'full'];

export function createMachineLinks({ db, machine, remote = null, auth = null, now = Date.now, fetch: customFetch = null }) {
  // Plain-http peers (http://*.localhost) only when this daemon itself serves http, which only a test daemon does, so a
  // real daemon never sends a link token or the device list to a local port.
  const peerOriginOf = (input) => {
    const origin = parsePeerOrigin(input);
    return origin && (origin.startsWith('https:') || remote?.origin?.startsWith('http:')) ? origin : null;
  };
  db.exec(`CREATE TABLE IF NOT EXISTS machine_links (
      machine_id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      origin TEXT,
      outbound_token TEXT,
      inbound_hash TEXT,
      state TEXT NOT NULL,
      created INTEGER NOT NULL,
      updated INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS link_requests (
      id TEXT PRIMARY KEY,
      machine_id TEXT NOT NULL,
      name TEXT NOT NULL,
      origin TEXT,
      code TEXT NOT NULL,
      claim_hash TEXT NOT NULL,
      state TEXT NOT NULL,
      created INTEGER NOT NULL,
      approved INTEGER);`);
  if (!db.prepare('PRAGMA table_info(machine_links)').all().some((c) => c.name === 'level')) db.exec("ALTER TABLE machine_links ADD COLUMN level TEXT NOT NULL DEFAULT 'tasks'");
  // Who introduced the machine (link-group.mjs), and the removal number its link was made under. declined: unlinked on
  // purpose from here alone, which only a newer approval undoes. marks: the same, as that
  // machine last said of its own.
  if (!db.prepare('PRAGMA table_info(machine_links)').all().some((c) => c.name === 'introduced_by')) db.exec('ALTER TABLE machine_links ADD COLUMN introduced_by TEXT; ALTER TABLE machine_links ADD COLUMN epoch INTEGER NOT NULL DEFAULT 0; ALTER TABLE machine_links ADD COLUMN declined TEXT');
  if (!db.prepare('PRAGMA table_info(machine_links)').all().some((c) => c.name === 'marks')) db.exec('ALTER TABLE machine_links ADD COLUMN marks TEXT');
  // members: the asking machine's own links. joins: the machines the user approved it for, or the introduction it came with.
  // via: the linked machine the user approved it on.
  if (!db.prepare('PRAGMA table_info(link_requests)').all().some((c) => c.name === 'members')) db.exec('ALTER TABLE link_requests ADD COLUMN members TEXT; ALTER TABLE link_requests ADD COLUMN joins TEXT; ALTER TABLE link_requests ADD COLUMN via TEXT');

  // Who changed a link, in the device audit. Without auth (the private https address is off) only the desktop could have.
  const record = (event, id, by = 'desktop') => auth?.record(event, null, id + ' by ' + by);

  const outboundPending = new Map();
  const failures = [];
  const limited = () => {
    while (failures.length && failures[0] < now() - WINDOW_MS) failures.shift();
    return failures.length >= MAX_FAILURES;
  };
  const fail = () => { failures.push(now()); };
  const expire = () => {
    db.prepare("UPDATE link_requests SET state = 'expired' WHERE state IN ('pending', 'approved') AND COALESCE(approved, created) < ?").run(now() - APPROVAL_MS);
    db.prepare("DELETE FROM link_requests WHERE joins = 'introduced' AND state NOT IN ('pending', 'approved') AND created < ?").run(now() - 24 * 60 * 60_000);
  };

  const activeOrigins = () => {
    const rows = db.prepare("SELECT origin FROM machine_links WHERE state = 'active' AND origin IS NOT NULL").all();
    return new Set(rows.map((r) => r.origin));
  };
  const isLinkActive = (machineId) => Boolean(
    typeof machineId === 'string' && db.prepare("SELECT 1 FROM machine_links WHERE machine_id = ? AND state = 'active'").get(machineId),
  );
  const authenticatePeer = (authHeader) => {
    if (typeof authHeader !== 'string' || !authHeader.startsWith('Bearer ')) return null;
    const token = authHeader.slice(7).trim();
    if (!token || token.length > 256) return null;
    const candidate = hash(token);
    const rows = db.prepare("SELECT * FROM machine_links WHERE state = 'active' AND inbound_hash IS NOT NULL").all();
    for (const row of rows) if (equal(row.inbound_hash, candidate)) return row;
    return null;
  };

  const peerPost = (origin, route, body, bearer) => peerCall(origin, route, { payload: JSON.stringify(body ?? {}), bearer });
  async function peerCall(origin, route, { method = 'POST', payload, bearer, ms = 10000 }) {
    const headers = {
      'content-type': 'application/json',
      ...(bearer ? { authorization: 'Bearer ' + bearer } : {}),
    };
    const url = new URL(origin + route);
    // Test peers use http://*.localhost on 127.0.0.1; dial loopback directly so isolated environments need no DNS.
    if (!customFetch && url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname.endsWith('.localhost'))) {
      return new Promise((resolve) => {
        const req = httpRequest({
          host: '127.0.0.1',
          port: Number(url.port) || 80,
          path: url.pathname + url.search,
          method,
          headers: { ...headers, host: url.host, ...(payload === undefined ? {} : { 'content-length': Buffer.byteLength(payload) }) },
          timeout: ms,
        }, (res) => {
          const chunks = [];
          let bytes = 0;
          res.on('data', (chunk) => {
            bytes += chunk.length;
            if (bytes > MAX_PEER_RESPONSE) { req.destroy(); resolve({ status: 502, body: { error: 'response-too-large' } }); return; }
            chunks.push(chunk);
          });
          res.on('end', () => {
            let parsed = {};
            try { parsed = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {}
            resolve({ status: res.statusCode ?? 503, body: parsed });
          });
        });
        req.on('timeout', () => { req.destroy(); resolve({ status: 503, body: { error: 'peer-unreachable' } }); });
        req.on('error', () => resolve({ status: 503, body: { error: 'peer-unreachable' } }));
        req.end(payload);
      });
    }
    try {
      const response = await (customFetch ?? tailnetFetch)(origin + route, {
        method,
        redirect: 'error',
        headers,
        body: payload,
        signal: AbortSignal.timeout(ms),
      });
      const reader = response.body?.getReader?.();
      let text = '';
      if (reader) {
        const chunks = [];
        let bytes = 0;
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          bytes += value.byteLength;
          if (bytes > MAX_PEER_RESPONSE) { await reader.cancel().catch(() => {}); return { status: 502, body: { error: 'response-too-large' } }; }
          chunks.push(Buffer.from(value));
        }
        text = Buffer.concat(chunks).toString('utf8');
      } else {
        text = await response.text().catch(() => '');
        if (Buffer.byteLength(text) > MAX_PEER_RESPONSE) return { status: 502, body: { error: 'response-too-large' } };
      }
      let parsed = {};
      try { parsed = JSON.parse(text); } catch {}
      return { status: response.status, body: parsed };
    } catch (error) {
      return { status: 503, body: { error: error?.message === 'name-not-found' ? 'name-not-found' : 'peer-unreachable' } };
    }
  }

  // The address P9 answers at on that machine. A GET on the link route asks for nothing: P9 answers it 405, and one from
  // before linking 401, each with its own error word, so another site on 443 is passed over and never sent a request.
  const findPort = async (origin) => await findP9(origin) ?? origin; // none found: the request itself says what is wrong there
  async function findP9(origin) {
    if (new URL(origin).port) return origin;
    const places = [origin, ...OTHER_PORTS.map((port) => origin + ':' + port)];
    const answers = places.map((place) => peerCall(place, '/machines/link', { method: 'GET', ms: FIND_MS }));
    for (const [i, answer] of answers.entries()) {
      const { status, body } = await answer;
      if ((status === 405 && body?.error === 'request-refused') || (status === 401 && body?.error === 'login-required')) return places[i];
    }
    return null;
  }

  const dropExpired = () => { for (const [k, v] of outboundPending) if (v.expires < now()) outboundPending.delete(k); };
  // Requests made here that still wait for the other machine's owner. One whose phone was signed out is not among them,
  // so no page picks it up and finishes it by itself.
  const waiting = () => {
    dropExpired();
    return [...outboundPending].filter(([, v]) => v.allowed?.() && !v.result && !isLinkActive(v.peerMachineId));
  };

  // What the other machine removed before this link. Two that were linked before are no strangers: what either removed meanwhile
  // counts, and comes whole with their first sync. Only a removal of this machine itself is older than the approval that links it again.
  function learnBefore(from, removed) {
    const again = db.prepare('SELECT 1 FROM machine_links WHERE machine_id = ?').get(from), all = Array.isArray(removed) ? removed : [];
    return group.learn(from, again ? all.filter((r) => r?.id === machine.read().id) : all, true);
  }

  function upsertLink({ machineId, name, origin, outboundToken, inboundHash, intro = null }) {
    if (intro) group.raise(machineId, intro.epoch, intro.by);
    const t = now(), epoch = group.epoch(machineId);
    const existing = db.prepare('SELECT * FROM machine_links WHERE machine_id = ?').get(machineId);
    if (existing) {
      db.prepare(`UPDATE machine_links SET name = ?, origin = ?, outbound_token = ?, inbound_hash = ?, state = 'active', updated = ?,
        level = CASE level WHEN 'read' THEN 'read' ELSE 'tasks' END WHERE machine_id = ?`).run( // linking again never raises it, nor brings Full back
        name, origin ?? null, outboundToken ?? null, inboundHash ?? null, t, machineId);
    } else {
      db.prepare(`INSERT INTO machine_links (machine_id, name, origin, outbound_token, inbound_hash, state, created, updated) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`).run(
        machineId, name, origin ?? null, outboundToken ?? null, inboundHash ?? null, t, t);
    }
    // An introduced machine starts at what the introducer said, Read or Delegated tasks, never above what it had here, and at
    // Read when the introducer itself is kept at Read here: one machine can't bring in another that may do more than it may.
    const level = intro && [intro.level, api.levelOf(intro.by)].includes('read') ? 'read' : null;
    db.prepare(`UPDATE machine_links SET introduced_by = ?, epoch = ?, declined = NULL, level = CASE ? WHEN 'read' THEN 'read' ELSE level END WHERE machine_id = ?`).run(intro?.by ?? null, epoch, level, machineId);
    fleet?.linked(machineId);
    return db.prepare('SELECT machine_id AS machineId, name, origin, state, created, updated FROM machine_links WHERE machine_id = ?').get(machineId);
  }

  const endedHooks = new Set(); // link-chats.mjs: what a link kept ends with it
  // Ends a link on this side and its desktop sessions here at once.
  function dropLink(machineId) {
    // What it approved or introduced and nobody finished yet ends with it.
    db.prepare("UPDATE link_requests SET state = 'refused' WHERE state = 'approved' AND (via = ? OR (joins = 'introduced' AND json_extract(members, '$.by') = ?))").run(machineId, machineId);
    try { group.forget(machineId); for (const hook of endedHooks) hook(machineId); return endLink(machineId); } finally { if (!db.prepare("SELECT 1 FROM machine_links WHERE state = 'active'").get()) fleet?.reset(); }
  }
  function endLink(machineId) {
    db.prepare("UPDATE machine_links SET state = 'unlinked', outbound_token = NULL, inbound_hash = NULL, updated = ? WHERE machine_id = ?").run(now(), machineId);
    if (auth) return auth.revokeLink(machineId);
    // This machine's address is off, so there is no auth: its sessions wait in the table and would work again after a new link.
    try { db.prepare('DELETE FROM sessions WHERE device = ?').run('link:' + machineId); } catch (error) {
      if (!/no such table/.test(error.message)) throw error; // the address was never on here
    }
  }

  // A linked machine says where it is now (its https address was turned off and on again on another port, or it was renamed).
  // Only an address it had before moves, and only within the same tailnet: its token never puts another site in its place.
  function moved(row, told) {
    const origin = peerOriginOf(told), site = (from) => tailnetRpId(new URL(from).hostname);
    if (!origin || !row.origin || origin === row.origin || site(origin) !== site(row.origin) || origin === remote?.origin || activeOrigins().has(origin)) return;
    db.prepare("UPDATE machine_links SET origin = ?, updated = ? WHERE machine_id = ? AND state = 'active'").run(origin, now(), row.machine_id);
  }

  // Same settings on all my machines (fleet-settings.mjs) goes along with the device lists; a P9 from before it skips the field.
  let fleet = null;
  // So do the updates approved on any of them (fleet-update.mjs).
  let updates = null;
  const sharing = (row) => { const settings = fleet?.send(); return { group: group.send(row), ...(settings ? { settings } : {}), ...(updates ? { updates: updates.send() } : {}) }; };
  const received = (body, from) => (fleet && body?.settings !== undefined ? fleet.receive(body.settings, from) : 0)
    + (updates && body?.updates !== undefined ? updates.receive(body.updates, from) : 0);

  async function syncPeer(row) {
    if (!row?.origin || !row?.outbound_token) return { ok: false, status: 400 };
    const devices = auth ? auth.exportDevices() : [];
    const res = await peerPost(row.origin, '/machines/sync', { devices, origin: remote?.origin ?? null, ...sharing(row) }, row.outbound_token);
    // Unlinked while this was out: nothing it says counts, nor does it end a link made since.
    if (db.prepare("SELECT outbound_token FROM machine_links WHERE machine_id = ? AND state = 'active'").get(row.machine_id)?.outbound_token !== row.outbound_token) return { ok: false, status: 401 };
    // The peer no longer knows our token: it unlinked us while this machine was off or unreachable.
    if (res.status === 401) { dropLink(row.machine_id); return { ok: false, status: 401 }; }
    if (res.status !== 200) { group.failed(row.machine_id); return { ok: false, status: res.status }; }
    moved(row, res.body?.origin);
    const applied = auth && Array.isArray(res.body?.devices) ? auth.mergeDevices(res.body.devices, res.body.name || row.name) : 0;
    if (typeof res.body?.name === 'string' && NAME.test(res.body.name) && res.body.name !== row.name) {
      db.prepare('UPDATE machine_links SET name = ?, updated = ? WHERE machine_id = ?').run(res.body.name, now(), row.machine_id);
    }
    const news = received(res.body, row.machine_id);
    if (applied + news > 0) void broadcastSync(row.machine_id);
    group.receive(row, res.body?.group);
    return { ok: true, status: 200 };
  }

  async function broadcastSync(excludeMachineId = null) {
    const rows = db.prepare("SELECT * FROM machine_links WHERE state = 'active' AND origin IS NOT NULL AND outbound_token IS NOT NULL").all()
      .filter((row) => row.machine_id !== excludeMachineId);
    await Promise.allSettled(rows.map((row) => syncPeer(row)));
  }

  // The requests that wait for the user here, as the machines linked with this one show them too.
  const requests = () => {
    expire();
    return db.prepare("SELECT id, machine_id AS machineId, name, origin, code, claim_hash AS claimHash, members, state, created, COALESCE(approved, created) + ? AS expires FROM link_requests WHERE state IN ('pending', 'approved') AND joins IS NOT 'introduced' ORDER BY created").all(APPROVAL_MS)
      .map((r) => ({ ...r, members: r.members ? JSON.parse(r.members) : [] }));
  };
  const group = createLinkGroup({ db, now, self: () => machine.read(), origin: () => remote?.origin ?? null, originOf: peerOriginOf,
    links: { sync: (row) => syncPeer(row), unlink: (id, by = 'group') => api.removeLink(id, by, false), start: (origin, intro) => api.startRequest(origin, intro),
      finish: (id) => api.finishRequest(id, 'group'), forget: (id) => api.forgetRequest(id), requests: () => requests().filter((r) => r.state === 'pending') } });

  const api = {
    group,
    // The phone listener opened (or closed) while this daemon runs: its address and device logins from here on.
    bind(next) { remote = next.remote; auth = next.auth; },
    shareSettings(settings) { fleet = settings; },
    shareUpdates(module) { updates = module; },
    // Another machine's own answer on updates (fleet-update.mjs answer).
    async askUpdate(machineId, body) {
      const row = db.prepare("SELECT * FROM machine_links WHERE machine_id = ? AND state = 'active'").get(machineId);
      return row?.origin && row.outbound_token ? peerPost(row.origin, '/machines/update', body, row.outbound_token) : { status: 503, body: { error: 'peer-unreachable' } };
    },
    activeOrigins,
    isLinkActive,
    authenticatePeer,
    broadcastSync,

    // Public daemon-to-daemon (Origin header refused by server.mjs): peer asks to link.
    receiveRequest(body) {
      if (body && typeof body === 'object' && body.introducedBy !== undefined) return api.receiveIntroduced(body);
      if (limited()) return { status: 429, error: 'rate-limited' };
      // Every request counts, not just failures: refusing each one frees its slot, so this is what stops a flood.
      fail();
      if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 400, error: 'request-refused' };
      const { machineId, name, origin, claimHash, members = [], ...extra } = body;
      if (Object.keys(extra).length) return { status: 400, error: 'request-refused' };
      if (typeof machineId !== 'string' || !UUID.test(machineId)) return { status: 400, error: 'request-refused' };
      if (typeof name !== 'string' || !NAME.test(name.trim())) return { status: 400, error: 'request-refused' };
      if (typeof claimHash !== 'string' || !HEX64.test(claimHash)) return { status: 400, error: 'request-refused' };
      if (!Array.isArray(members) || members.length > GROUP_MAX || people(members).length !== members.length) return { status: 400, error: 'request-refused' };
      let cleanOrigin = null;
      if (origin !== null && origin !== undefined) {
        cleanOrigin = peerOriginOf(origin);
        if (!cleanOrigin) return { status: 400, error: 'invalid-origin' };
        if (remote?.origin && cleanOrigin === remote.origin) return { status: 400, error: 'self-link' };
      }
      const self = machine.read();
      if (machineId === self.id) return { status: 400, error: 'self-link' };
      // Approving it would replace the live link's origin and tokens; unlink first to link that machine again.
      if (isLinkActive(machineId)) return { status: 409, error: 'already-linked' };
      expire();
      if (db.prepare("SELECT COUNT(*) AS n FROM link_requests WHERE state = 'pending'").get().n >= MAX_PENDING) {
        return { status: 429, error: 'too-many-pending' };
      }
      const id = randomUUID(), code = String(randomInt(0, 1e6)).padStart(6, '0');
      db.prepare("INSERT INTO link_requests (id, machine_id, name, origin, code, claim_hash, state, created, approved, members) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, NULL, ?)").run(
        id, machineId, name.trim(), cleanOrigin, code, claimHash, now(), JSON.stringify(people(members)));
      group.poke(api.listPeers().map((l) => l.machineId)); // its card shows on each of them
      return { status: 201, requestId: id, code, name: self.name, machineId: self.id };
    },

    // A machine another linked one introduced (link-group.mjs): approved here by itself, or refused. It never waits for the
    // owner, and takes no room from requests that do. A wrong one counts toward the limit, a right one is never held up by it.
    receiveIntroduced({ machineId, name, origin, claimHash, introducedBy, ...extra }) {
      expire();
      // A linked machine can name one after another: no more than this many from one in ten minutes, and 16 different ones a day.
      // Counted on what came in, which no unlink or removal clears.
      if (db.prepare("SELECT count(DISTINCT machine_id) AS n FROM link_requests WHERE joins = 'introduced' AND json_extract(members, '$.by') = ? AND machine_id <> ? AND created > ?").get(String(introducedBy), String(machineId), now() - 24 * 60 * 60_000).n >= 16) return { status: 429, error: 'rate-limited' };
      if (db.prepare("SELECT count(*) AS n FROM link_requests WHERE joins = 'introduced' AND json_extract(members, '$.by') = ? AND created > ?").get(String(introducedBy), now() - 10 * 60_000).n >= 64) return { status: 429, error: 'rate-limited' };
      const kept = !Object.keys(extra).length && [machineId, introducedBy].every((id) => typeof id === 'string' && UUID.test(id)) && typeof name === 'string' && NAME.test(name.trim())
        && typeof claimHash === 'string' && HEX64.test(claimHash) && !isLinkActive(machineId) ? group.match({ machineId, origin: peerOriginOf(origin), claimHash, introducedBy }) : null;
      if (!kept) {
        if (limited()) return { status: 429, error: 'rate-limited' };
        fail();
        return { status: 403, error: 'introduction-refused' };
      }
      const self = machine.read(), id = randomUUID(), code = String(randomInt(0, 1e6)).padStart(6, '0'), t = now();
      db.prepare("INSERT INTO link_requests (id, machine_id, name, origin, code, claim_hash, state, created, approved, members, joins) VALUES (?, ?, ?, ?, ?, ?, 'approved', ?, ?, ?, 'introduced')").run(
        id, machineId, name.trim(), kept.origin, code, claimHash, t, t, JSON.stringify({ by: kept.by, level: kept.level, epoch: kept.epoch }));
      return { status: 201, requestId: id, code, name: self.name, machineId: self.id };
    },

    // Public daemon-to-daemon (Origin header refused): requester claims an approved link using its claimSecret.
    completeRequest(id, body) {
      expire();
      const row = db.prepare('SELECT * FROM link_requests WHERE id = ?').get(String(id));
      const claimSecret = body?.claimSecret;
      // Only a wrong or missing claim counts toward the limit: the asker checks every 2 s while it waits for approval,
      // and a flood of guesses must not lock the real claim out.
      if (!row || typeof claimSecret !== 'string' || !claimSecret || !equal(hash(claimSecret), row.claim_hash)) {
        if (limited()) return { status: 429, error: 'rate-limited' };
        fail();
        return { status: 403, error: row ? 'invalid-claim' : 'approval-required' };
      }
      const over = () => {
        if (db.prepare("UPDATE link_requests SET state = 'refused' WHERE id = ? AND state IN ('pending', 'approved')").run(row.id).changes) group.poke(api.listPeers().map((l) => l.machineId));
        return { status: 404, error: 'removed-meanwhile' };
      };
      if (body.over === true) return over(); // the asker gave it up itself: a machine it named was removed there
      if (row.state === 'pending') return { status: 403, error: 'approval-required' };
      // Refused, expired or used: tell the asker to stop waiting.
      if (row.state !== 'approved') return { status: 404, error: 'unknown-request' };
      // A request that was waiting before this machine's link went active must not replace the link's tokens and origin.
      if (isLinkActive(row.machine_id)) return { status: 409, error: 'already-linked' };
      const intro = row.joins === 'introduced' ? JSON.parse(row.members) : null, broughtBy = intro?.by ?? row.via;
      // A removal pressed since the approval beats it. An introduction has its own number for that, below.
      if (!intro && group.removedSince([machine.read().id, row.machine_id, ...JSON.parse(row.joins ?? '[]')], row.approved)) return over();
      if (broughtBy && group.crowded(row.machine_id, broughtBy)) return { status: 404, error: 'unknown-request' };
      let outboundToken = null;
      if (row.origin) {
        if (typeof body?.tokenForPeer !== 'string' || body.tokenForPeer.length < 32 || body.tokenForPeer.length > 256) {
          return { status: 400, error: 'request-refused' };
        }
        outboundToken = body.tokenForPeer;
      }
      if (!db.prepare("UPDATE link_requests SET state = 'used' WHERE id = ? AND state = 'approved'").run(id).changes) {
        return { status: 403, error: 'approval-required' };
      }
      // Removed, or its introducer unlinked, between the request and this: nothing is linked.
      if (intro && (!isLinkActive(intro.by) || intro.epoch < group.epoch(row.machine_id))) return { status: 404, error: 'unknown-request' };
      const tokenForRequester = randomBytes(32).toString('base64url');
      const news = learnBefore(row.machine_id, (Array.isArray(body.removed) ? body.removed : []).filter((r) => r?.id !== row.machine_id));
      upsertLink({
        machineId: row.machine_id,
        name: row.name,
        origin: row.origin,
        outboundToken,
        inboundHash: hash(tokenForRequester),
        // Approved on a linked machine: that one brought it in, so it may do no more here than that one may.
        intro: intro ?? (row.via ? { by: row.via, epoch: 0 } : null),
      });
      if (intro) { record('linked', row.machine_id, 'link:' + intro.by); group.poke([intro.by]); } // its introducer hears that it is done
      if (news) group.poke(api.listPeers().map((l) => l.machineId));
      const told = intro ? null : group.approved(row.machine_id, row.joins ? JSON.parse(row.joins) : [], row.members ? JSON.parse(row.members) : []);
      const self = machine.read();
      return {
        status: 200,
        machineId: self.id,
        name: self.name,
        origin: remote?.origin ?? null,
        tokenForPeer: tokenForRequester,
        devices: auth ? auth.exportDevices() : [],
        removed: group.removals(row.machine_id),
        ...(told ? { group: told } : {}),
      };
    },

    // Authenticated daemon-to-daemon: swap device states; revoked always wins and forwards changes to other peers.
    receiveSync(peer, body) {
      moved(peer, body?.origin);
      const applied = auth && Array.isArray(body?.devices) ? auth.mergeDevices(body.devices, peer.name) : 0;
      if (applied + received(body, peer.machine_id) > 0) void broadcastSync(peer.machine_id);
      group.receive(peer, body?.group);
      const self = machine.read();
      return { status: 200, machineId: self.id, name: self.name, origin: remote?.origin ?? null, devices: auth ? auth.exportDevices() : [], ...sharing(peer) };
    },

    // Authenticated daemon-to-daemon: mint a single-use pass for a synced phone device or this peer's desktop window.
    receivePass(peer, body) {
      if (!auth) return { status: 404, error: 'remote-disabled' };
      return auth.mintPass({
        kind: body?.kind,
        deviceId: body?.deviceId,
        linkId: peer.machine_id,
        sessionCreated: body?.sessionCreated,
      });
    },

    // Authenticated daemon-to-daemon: peer unlinked us, so drop link and revoke its desktop sessions immediately.
    receiveUnlink(peer) {
      dropLink(peer.machine_id);
      return { status: 200, ok: true };
    },

    // From the desktop or a signed-in phone: initiate a link request to a peer machine's remote origin.
    // The caller finishes it: askToLink below, or link-over-ssh.mjs, which has the exact address.
    // intro: this machine was introduced there (link-group.mjs), with the secret whose hash that machine was given.
    async startRequest(originInput, intro = null) {
      const peerOrigin = peerOriginOf(originInput);
      if (!peerOrigin) return { status: 400, error: 'invalid-origin' };
      if (remote?.origin && peerOrigin === remote.origin) return { status: 400, error: 'self-link' };
      if (intro && group.crowded(intro.id, intro.by)) return { status: 429, error: 'rate-limited' };
      dropExpired();
      if ([...outboundPending.values()].filter((v) => !v.result).length >= MAX_OUTBOUND) return { status: 429, error: 'too-many-pending' };
      const claimSecret = intro?.claimSecret ?? randomBytes(32).toString('base64url'), claimHash = hash(claimSecret);
      const self = machine.read(), asked = now();
      const plain = { machineId: self.id, name: self.name, origin: remote?.origin ?? null, claimHash }, members = group.members().slice(0, GROUP_MAX).map(({ id, name }) => ({ id, name }));
      let res = await peerPost(peerOrigin, '/machines/link', intro ? { ...plain, introducedBy: intro.by } : members.length ? { ...plain, members } : plain), named = members;
      // A P9 from before groups refuses the field it does not know: asked again without, it links the two alone.
      if (!intro && members.length && res.status === 400 && res.body?.error === 'request-refused') { named = []; res = await peerPost(peerOrigin, '/machines/link', plain); }
      stillAuthorized();
      if (res.status !== 201 || typeof res.body?.requestId !== 'string' || !UUID.test(res.body.requestId)
          || outboundPending.has(res.body.requestId) || typeof res.body?.code !== 'string' || !/^\d{6}$/.test(res.body.code)) {
        return peerRefusal(res, 'link-request-failed');
      }
      if (res.body.machineId !== undefined && res.body.machineId !== null) {
        if (typeof res.body.machineId !== 'string' || !UUID.test(res.body.machineId) || res.body.machineId === self.id) {
          return { status: 502, error: 'invalid-peer-response' };
        }
      }
      if (intro && res.body.machineId !== intro.id) return { status: 502, error: 'invalid-peer-response' };
      outboundPending.set(res.body.requestId, {
        addressed: Boolean(plain.origin),
        peerOrigin,
        peerMachineId: res.body.machineId ?? null,
        peerName: res.body.name ?? peerOrigin,
        code: res.body.code,
        claimSecret,
        intro, members: named.map((m) => m.id), asked,
        expires: now() + APPROVAL_MS,
      });
      return {
        status: 201,
        requestId: res.body.requestId,
        code: res.body.code,
        peerName: res.body.name ?? peerOrigin,
        peerMachineId: res.body.machineId ?? null,
        peerOrigin,
        claimHash,
      };
    },

    // For add-machine.mjs: where P9 answers on that computer, or null; whether this machine's own address answers yet; and
    // what became of a request made here.
    findP9,
    async reach(origin) {
      const { status, body } = await peerCall(origin, '/machines/link', { method: 'GET', ms: FIND_MS });
      return status === 405 ? 'here' : body?.error === 'name-not-found' ? 'unknown' : 'silent';
    },
    outcome(id) {
      dropExpired();
      const pending = outboundPending.get(String(id));
      if (!pending) return 'expired';
      if (pending.result?.status === 200 || (pending.peerMachineId && isLinkActive(pending.peerMachineId))) return 'linked';
      return pending.result ? (pending.result.error === 'unknown-request' ? 'refused' : pending.result.error ?? 'link-failed') : 'waiting';
    },
    // A request from here that will not be finished: it takes no room among the ones that wait.
    forgetRequest(requestId) { outboundPending.delete(String(requestId)); },

    // From the desktop or a signed-in phone: ask that machine to link, and finish it here once its owner approves the
    // 6-digit code, whether or not the page that asked is still open.
    async askToLink(originInput, by) {
      const typed = peerOriginOf(originInput);
      if (!typed) return { status: 400, error: 'invalid-origin' };
      const found = await findPort(typed);
      stillAuthorized();
      const asked = await api.startRequest(found);
      const pending = outboundPending.get(asked.requestId);
      if (!pending) return asked;
      pending.allowed = captureAuthority();
      const check = async () => {
        if (outboundPending.get(asked.requestId) !== pending || pending.result || pending.expires < now() || !pending.allowed()) return;
        try { await api.finishRequest(asked.requestId, by); } catch { /* the next check tries again */ }
        setTimeout(check, CHECK_MS).unref();
      };
      setTimeout(check, CHECK_MS).unref();
      return asked;
    },
    // A Temporary daemon stays up while one waits (main.mjs).
    waiting: () => waiting().length > 0,

    // Cancelled here: approving it there later links nothing. A claim already on its way may link, so its answer comes first.
    async cancelRequest(requestId) {
      const pending = outboundPending.get(String(requestId));
      if (!pending) return { status: 404, error: 'unknown-request' };
      await pending.claiming?.catch(() => {});
      if (pending.result?.status === 200) return { status: 409, error: 'already-linked' };
      outboundPending.delete(String(requestId));
      return { status: 200, result: 'cancelled' };
    },

    // Desktop or signed-in phone: finish a link once the other machine's owner approved the 6-digit code.
    // The page and the daemon's own check both ask: they share one call, and after the end both hear the same answer.
    async finishRequest(requestId, by) {
      dropExpired();
      const pending = outboundPending.get(String(requestId));
      if (!pending) return { status: 404, error: 'unknown-request' };
      if (pending.result) return pending.result;
      // The phone that asked was signed out: no other page finishes it either.
      if (pending.allowed?.() === false) { outboundPending.delete(String(requestId)); return { status: 404, error: 'unknown-request' }; }
      pending.claiming ??= api.claim(requestId, pending, by)
        .then((result) => { if (FINAL.includes(result.status)) pending.result = result; return result; })
        .finally(() => { pending.claiming = null; });
      return pending.claiming;
    },
    async claim(requestId, pending, by) {
      // A machine this request named was removed since: asked before the call, so nothing is linked there, and once more after it.
      const removed = (more = []) => !pending.intro && group.removedSince([machine.read().id, pending.peerMachineId, ...pending.members, ...more].filter(Boolean), pending.asked);
      const complete = '/machines/link/' + encodeURIComponent(requestId) + '/complete';
      if (removed()) {
        // Without this machine's token, so a P9 there that doesn't know the word links nothing: it waits for one when the
        // request came with an address.
        if (pending.addressed) await peerPost(pending.peerOrigin, complete, { claimSecret: pending.claimSecret, over: true }).catch(() => {});
        return { status: 404, error: 'removed-meanwhile' };
      }
      const tokenForPeer = remote?.origin ? randomBytes(32).toString('base64url') : null;
      const res = await peerPost(pending.peerOrigin, complete, {
        claimSecret: pending.claimSecret,
        ...(tokenForPeer ? { tokenForPeer } : {}),
        removed: group.removals(pending.peerMachineId).map(({ id, epoch, mark }) => ({ id, epoch, mark })),
      });
      // Nothing is linked here after all: the other side ends its half now, or at its next sync (401) when this does not reach it.
      const giveUp = (error = 'unknown-request') => {
        const bearer = res.status === 200 && res.body?.tokenForPeer;
        if (typeof bearer === 'string' && /^[\w-]{32,256}$/.test(bearer)) void Promise.resolve(peerCall(pending.peerOrigin, '/machines/unlink', { payload: '{}', bearer, ms: 5000 })).catch(() => {});
        return { status: 404, error };
      };
      // A phone signed out meanwhile links nothing here, whichever page made this call.
      if (pending.allowed?.() === false) return giveUp();
      if (!pending.allowed) try { stillAuthorized(); } catch (error) { giveUp(); throw error; }
      if (res.status !== 200) return peerRefusal(res, 'complete-failed');
      // The machines the approval names count too: one of them may have been linked here and removed while it waited.
      if (removed(ids(res.body?.group?.with))) return giveUp('removed-meanwhile');
      const self = machine.read();
      if (typeof res.body?.machineId !== 'string' || !UUID.test(res.body.machineId) || res.body.machineId === self.id
          || (pending.peerMachineId && res.body.machineId !== pending.peerMachineId)
          || typeof res.body?.tokenForPeer !== 'string' || res.body.tokenForPeer.length < 32 || res.body.tokenForPeer.length > 256) {
        return { status: 502, error: 'invalid-peer-response' };
      }
      // An answer naming a machine that is already linked must not replace that link's address and token.
      if (isLinkActive(res.body.machineId)) return { status: 409, error: 'already-linked' };
      if (pending.intro && (!isLinkActive(pending.intro.by) || pending.intro.epoch < group.epoch(res.body.machineId))) return giveUp();
      if (!pending.intro && res.body.group) group.agreed(res.body.machineId, pending.members, res.body.group);
      const news = learnBefore(res.body.machineId, res.body.removed);
      if (pending.intro && (!isLinkActive(pending.intro.by) || group.crowded(res.body.machineId, pending.intro.by))) return giveUp();
      const link = upsertLink({
        intro: pending.intro,
        machineId: res.body.machineId,
        name: typeof res.body.name === 'string' && NAME.test(res.body.name) ? res.body.name : pending.peerName,
        origin: pending.peerOrigin,
        outboundToken: res.body.tokenForPeer,
        inboundHash: tokenForPeer ? hash(tokenForPeer) : null,
      });
      record('linked', link.machineId, by);
      if (auth && Array.isArray(res.body.devices)) auth.mergeDevices(res.body.devices, link.name);
      // Push our own devices back to the peer right away so both sides start in sync.
      const row = db.prepare('SELECT * FROM machine_links WHERE machine_id = ?').get(link.machineId);
      if (news) group.poke(api.listPeers().map((l) => l.machineId).filter((id) => id !== link.machineId));
      if (row) await syncPeer(row);
      if (!pending.intro && res.body.group) group.merge(link.machineId, pending.members, res.body.group);
      return { status: 200, link };
    },

    // The answer to a request that waits here, or on a linked machine that told this one of it: that one decides, the first answer wins.
    async answerRequest(id, answer, by, joins) {
      const there = db.prepare('SELECT 1 FROM link_requests WHERE id = ?').get(String(id)) ? null : group.asked(String(id));
      const row = there && db.prepare("SELECT * FROM machine_links WHERE machine_id = ? AND state = 'active'").get(there.by);
      if (row?.origin && row.outbound_token) {
        const res = await peerPost(row.origin, '/machines/answer', { id: String(id), answer, ...(joins ? { with: joins } : {}) }, row.outbound_token);
        if (res.status !== 200) return peerRefusal(res, 'answer-failed');
        group.answered(String(id));
        return { status: 200, result: answer === 'approve' ? 'approved' : 'refused' };
      }
      return answer === 'approve' ? api.approveRequest(id, by, joins) : api.refuseRequest(id, by);
    },
    // Authenticated daemon-to-daemon: the user's answer, given on that machine.
    receiveAnswer(peer, body) {
      if (typeof body?.id !== 'string' || !['approve', 'refuse'].includes(body.answer)) return { status: 400, error: 'request-refused' };
      // The first answer counts: an approval given meanwhile is taken back only on the machine that was asked.
      if (!db.prepare("SELECT 1 FROM link_requests WHERE id = ? AND state = 'pending'").get(body.id)) return { status: 404, error: 'unknown-request' };
      return body.answer === 'approve' ? api.approveRequest(body.id, 'link:' + peer.machine_id, body.with, peer.machine_id) : api.refuseRequest(body.id, 'link:' + peer.machine_id);
    },

    // Desktop or signed-in phone: approve or refuse an inbound link request. joins: the machines the card named, so what is
    // linked is what the user saw; without it, this machine alone.
    approveRequest(id, by, joins = [], via = null) {
      expire();
      const asked = db.prepare("SELECT machine_id, members FROM link_requests WHERE id = ? AND state = 'pending'").get(String(id));
      const allowed = asked ? ids(joins).filter((each) => each !== asked.machine_id && (isLinkActive(each) || JSON.parse(asked.members ?? '[]').some((m) => m.id === each))) : [];
      if (allowed.length + 2 > GROUP_MAX) return { status: 409, error: 'group-full' };
      if (asked && isLinkActive(asked.machine_id)) return { status: 409, error: 'already-linked' };
      const updated = db.prepare("UPDATE link_requests SET state = 'approved', approved = ?, joins = ?, via = ? WHERE id = ? AND state = 'pending'").run(now(), JSON.stringify(allowed), via, id).changes;
      if (updated) { record('link-approved', id, by); group.poke(api.listPeers().map((l) => l.machineId)); }
      return updated ? { status: 200, result: 'approved' } : { status: 404, error: 'unknown-request' };
    },
    refuseRequest(id, by) {
      const updated = db.prepare("UPDATE link_requests SET state = 'refused' WHERE id = ? AND state IN ('pending', 'approved')").run(id).changes;
      if (updated) { record('link-refused', id, by); group.poke(api.listPeers().map((l) => l.machineId)); }
      return updated ? { status: 200, result: 'refused' } : { status: 404, error: 'unknown-request' };
    },

    // Desktop or signed-in phone: unlink on this side, revoke local link sessions, and notify the peer if reachable.
    // alone: from this machine only, so an introduction from before it doesn't bring the link back.
    async removeLink(machineId, by, alone = true) {
      const row = db.prepare("SELECT * FROM machine_links WHERE machine_id = ? AND state = 'active'").get(String(machineId));
      if (!row) return { status: 404, error: 'unknown-link' };
      dropLink(row.machine_id);
      if (alone) db.prepare('UPDATE machine_links SET declined = ? WHERE machine_id = ?').run(randomUUID(), row.machine_id);
      record('unlinked', row.machine_id, by);
      let peerNotified = true;
      if (row.origin && row.outbound_token) {
        // Shorter than the window's own wait for this (daemon-client.mjs), so one that is off is still answered with what happened.
        const res = await peerCall(row.origin, '/machines/unlink', { payload: '{}', bearer: row.outbound_token, ms: 5000 });
        peerNotified = res.status === 200;
      }
      return { status: 200, result: 'unlinked', peerNotified };
    },

    // What the agents of that machine may do here. Only this machine's own window raises it: a phone may lower it, and no
    // agent tool reaches it.
    setLevel(machineId, level, by = 'desktop') {
      const row = db.prepare("SELECT level FROM machine_links WHERE machine_id = ? AND state = 'active'").get(String(machineId));
      if (!row) return { status: 404, error: 'unknown-link' };
      if (!LEVELS.includes(level)) return { status: 400, error: 'request-refused' };
      if (by !== 'desktop' && LEVELS.indexOf(level) > LEVELS.indexOf(row.level)) return { status: 403, error: 'desktop-only' };
      if (level !== row.level) {
        db.prepare("UPDATE machine_links SET level = ?, updated = ? WHERE machine_id = ? AND state = 'active'").run(level, now(), String(machineId));
        record('link-level-' + level, String(machineId), by);
      }
      return { status: 200, level };
    },
    levelOf: (machineId) => db.prepare("SELECT level FROM machine_links WHERE machine_id = ? AND state = 'active'").get(String(machineId))?.level ?? null,
    onEnded: (hook) => { endedHooks.add(hook); },
    self: () => { const { id, name } = machine.read(); return { id, name }; },
    // One call of link-chats.mjs to a linked machine. It answers 200 with a result or an error of its own; anything else
    // is the way there: off, unlinked on its side, or a P9 from before this route (which asks such a call to log in).
    async chats(machineId, body, ms = 10_000) {
      const row = db.prepare("SELECT * FROM machine_links WHERE machine_id = ? AND state = 'active'").get(String(machineId));
      if (!row) return { error: 'machine-not-linked' };
      if (!row.origin || !row.outbound_token) return { error: 'machine-no-address' };
      const res = await peerCall(row.origin, '/machines/chats', { payload: JSON.stringify(body), bearer: row.outbound_token, ms });
      if (res.status === 200 && res.body && typeof res.body === 'object') return res.body;
      if (res.status === 401 && res.body?.error === 'unauthorized') return { error: 'machine-not-linked' };
      if ([401, 403, 404, 405].includes(res.status)) return { error: 'machine-too-old' };
      if (res.status === 413) return { error: 'request-refused', detail: 'The message is too long for another machine. Nothing was sent.' };
      return { error: 'machine-offline' };
    },

    // Ask a linked peer for a one-time pass (used by phone POST /machines/pass-for and desktop POST /machines/links/:id/pass).
    async requestPassFor(machineId, { kind, deviceId, sessionCreated }) {
      const row = db.prepare("SELECT * FROM machine_links WHERE machine_id = ? AND state = 'active'").get(String(machineId));
      if (!row || !row.origin || !row.outbound_token) return { status: 404, error: 'unknown-link' };
      // Ensure the peer has our latest device state (e.g. a new device or revoke) before asking for a pass.
      if (kind === 'device') await syncPeer(row);
      const res = await peerPost(row.origin, '/machines/pass', { kind, deviceId, sessionCreated }, row.outbound_token);
      if (res.status !== 200 || typeof res.body?.pass !== 'string') {
        return peerRefusal(res, 'pass-refused');
      }
      return { status: 200, pass: res.body.pass, origin: row.origin, expires: res.body.expires };
    },

    list() {
      const waits = requests();
      return {
        links: db.prepare("SELECT machine_id AS machineId, name, origin, state, level, created, updated, introduced_by AS introducedBy FROM machine_links WHERE state = 'active' ORDER BY created").all(),
        requests: waits,
        outbound: waiting().map(([id, v]) => ({ id, code: v.code, peerName: v.peerName, peerOrigin: v.peerOrigin, expires: v.expires })),
      };
    },
    // The group, for Your machines: who waits to join, which pairs are not linked, and requests waiting on another machine.
    groupView: () => ({ me: { id: machine.read().id, name: machine.read().name }, members: group.members(), joining: group.joining(), gaps: group.gaps(), asks: group.asks() }),
    listPeers() {
      return db.prepare("SELECT machine_id AS machineId, name, origin FROM machine_links WHERE state = 'active' AND origin IS NOT NULL ORDER BY created").all();
    },
  };
  return api;
}
