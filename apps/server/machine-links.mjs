// Linked P9 machines: 6-digit approval handshake, per-direction bearer tokens (stored hashed on the receiver),
// device state sync (revoked always wins), one-time pass relay, and unlink across both sides.
import { createHash, randomBytes, randomInt, randomUUID, timingSafeEqual } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { parsePeerOrigin, tailnetRpId } from '../../packages/protocol/machine.mjs';
import { stillAuthorized, captureAuthority } from './authority.mjs';
import { tailnetFetch } from './tailnet.mjs';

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
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;
const NAME = /^[\p{L}\p{N} ._'-]{1,64}$/u;

const hash = (token) => createHash('sha256').update(token).digest('hex');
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
  async function findPort(origin) {
    if (new URL(origin).port) return origin;
    const places = [origin, ...OTHER_PORTS.map((port) => origin + ':' + port)];
    const answers = places.map((place) => peerCall(place, '/machines/link', { method: 'GET', ms: FIND_MS }));
    for (const [i, answer] of answers.entries()) {
      const { status, body } = await answer;
      if ((status === 405 && body?.error === 'request-refused') || (status === 401 && body?.error === 'login-required')) return places[i];
    }
    return origin; // none found: the request itself says what is wrong there
  }

  const dropExpired = () => { for (const [k, v] of outboundPending) if (v.expires < now()) outboundPending.delete(k); };
  // Requests made here that still wait for the other machine's owner. One whose phone was signed out is not among them,
  // so no page picks it up and finishes it by itself.
  const waiting = () => {
    dropExpired();
    return [...outboundPending].filter(([, v]) => v.allowed?.() && !v.result && !isLinkActive(v.peerMachineId));
  };

  function upsertLink({ machineId, name, origin, outboundToken, inboundHash }) {
    const t = now();
    const existing = db.prepare('SELECT * FROM machine_links WHERE machine_id = ?').get(machineId);
    if (existing) {
      db.prepare(`UPDATE machine_links SET name = ?, origin = ?, outbound_token = ?, inbound_hash = ?, state = 'active', updated = ?,
        level = CASE level WHEN 'read' THEN 'read' ELSE 'tasks' END WHERE machine_id = ?`).run( // linking again never raises it, nor brings Full back
        name, origin ?? null, outboundToken ?? null, inboundHash ?? null, t, machineId);
    } else {
      db.prepare(`INSERT INTO machine_links (machine_id, name, origin, outbound_token, inbound_hash, state, created, updated) VALUES (?, ?, ?, ?, ?, 'active', ?, ?)`).run(
        machineId, name, origin ?? null, outboundToken ?? null, inboundHash ?? null, t, t);
    }
    fleet?.linked(machineId);
    return db.prepare('SELECT machine_id AS machineId, name, origin, state, created, updated FROM machine_links WHERE machine_id = ?').get(machineId);
  }

  const endedHooks = new Set(); // link-chats.mjs: what a link kept ends with it
  // Ends a link on this side and its desktop sessions here at once.
  function dropLink(machineId) {
    try { for (const hook of endedHooks) hook(machineId); return endLink(machineId); } finally { if (!db.prepare("SELECT 1 FROM machine_links WHERE state = 'active'").get()) fleet?.reset(); }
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
  const sharing = () => { const settings = fleet?.send(); return { ...(settings ? { settings } : {}), ...(updates ? { updates: updates.send() } : {}) }; };
  const received = (body, from) => (fleet && body?.settings !== undefined ? fleet.receive(body.settings, from) : 0)
    + (updates && body?.updates !== undefined ? updates.receive(body.updates, from) : 0);

  async function syncPeer(row) {
    if (!row?.origin || !row?.outbound_token) return { ok: false, status: 400 };
    const devices = auth ? auth.exportDevices() : [];
    const res = await peerPost(row.origin, '/machines/sync', { devices, origin: remote?.origin ?? null, ...sharing() }, row.outbound_token);
    // The peer no longer knows our token: it unlinked us while this machine was off or unreachable.
    if (res.status === 401) { dropLink(row.machine_id); return { ok: false, status: 401 }; }
    if (res.status !== 200) return { ok: false, status: res.status };
    moved(row, res.body?.origin);
    const applied = auth && Array.isArray(res.body?.devices) ? auth.mergeDevices(res.body.devices, res.body.name || row.name) : 0;
    if (typeof res.body?.name === 'string' && NAME.test(res.body.name) && res.body.name !== row.name) {
      db.prepare('UPDATE machine_links SET name = ?, updated = ? WHERE machine_id = ?').run(res.body.name, now(), row.machine_id);
    }
    // Unlinked while this was out: its settings are no longer taken.
    const news = isLinkActive(row.machine_id) ? received(res.body, row.machine_id) : 0;
    if (applied + news > 0) void broadcastSync(row.machine_id);
    return { ok: true, status: 200 };
  }

  async function broadcastSync(excludeMachineId = null) {
    const rows = db.prepare("SELECT * FROM machine_links WHERE state = 'active' AND origin IS NOT NULL AND outbound_token IS NOT NULL").all()
      .filter((row) => row.machine_id !== excludeMachineId);
    await Promise.allSettled(rows.map((row) => syncPeer(row)));
  }

  const api = {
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
      if (limited()) return { status: 429, error: 'rate-limited' };
      // Every request counts, not just failures: refusing each one frees its slot, so this is what stops a flood.
      fail();
      if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 400, error: 'request-refused' };
      const { machineId, name, origin, claimHash, ...extra } = body;
      if (Object.keys(extra).length) return { status: 400, error: 'request-refused' };
      if (typeof machineId !== 'string' || !UUID.test(machineId)) return { status: 400, error: 'request-refused' };
      if (typeof name !== 'string' || !NAME.test(name.trim())) return { status: 400, error: 'request-refused' };
      if (typeof claimHash !== 'string' || !HEX64.test(claimHash)) return { status: 400, error: 'request-refused' };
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
      db.prepare("INSERT INTO link_requests (id, machine_id, name, origin, code, claim_hash, state, created, approved) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, NULL)").run(
        id, machineId, name.trim(), cleanOrigin, code, claimHash, now());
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
      if (row.state === 'pending') return { status: 403, error: 'approval-required' };
      // Refused, expired or used: tell the asker to stop waiting.
      if (row.state !== 'approved') return { status: 404, error: 'unknown-request' };
      // A request that was waiting before this machine's link went active must not replace the link's tokens and origin.
      if (isLinkActive(row.machine_id)) return { status: 409, error: 'already-linked' };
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
      const tokenForRequester = randomBytes(32).toString('base64url');
      upsertLink({
        machineId: row.machine_id,
        name: row.name,
        origin: row.origin,
        outboundToken,
        inboundHash: hash(tokenForRequester),
      });
      const self = machine.read();
      return {
        status: 200,
        machineId: self.id,
        name: self.name,
        origin: remote?.origin ?? null,
        tokenForPeer: tokenForRequester,
        devices: auth ? auth.exportDevices() : [],
      };
    },

    // Authenticated daemon-to-daemon: swap device states; revoked always wins and forwards changes to other peers.
    receiveSync(peer, body) {
      moved(peer, body?.origin);
      const applied = auth && Array.isArray(body?.devices) ? auth.mergeDevices(body.devices, peer.name) : 0;
      if (applied + received(body, peer.machine_id) > 0) void broadcastSync(peer.machine_id);
      const self = machine.read();
      return { status: 200, machineId: self.id, name: self.name, origin: remote?.origin ?? null, devices: auth ? auth.exportDevices() : [], ...sharing() };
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
    async startRequest(originInput) {
      const peerOrigin = peerOriginOf(originInput);
      if (!peerOrigin) return { status: 400, error: 'invalid-origin' };
      if (remote?.origin && peerOrigin === remote.origin) return { status: 400, error: 'self-link' };
      dropExpired();
      if ([...outboundPending.values()].filter((v) => !v.result).length >= MAX_OUTBOUND) return { status: 429, error: 'too-many-pending' };
      const claimSecret = randomBytes(32).toString('base64url'), claimHash = hash(claimSecret);
      const self = machine.read();
      const res = await peerPost(peerOrigin, '/machines/link', {
        machineId: self.id,
        name: self.name,
        origin: remote?.origin ?? null,
        claimHash,
      });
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
      outboundPending.set(res.body.requestId, {
        peerOrigin,
        peerMachineId: res.body.machineId ?? null,
        peerName: res.body.name ?? peerOrigin,
        code: res.body.code,
        claimSecret,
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
      const tokenForPeer = remote?.origin ? randomBytes(32).toString('base64url') : null;
      const res = await peerPost(pending.peerOrigin, '/machines/link/' + encodeURIComponent(requestId) + '/complete', {
        claimSecret: pending.claimSecret,
        ...(tokenForPeer ? { tokenForPeer } : {}),
      });
      // A phone signed out meanwhile links nothing here, whichever page made this call; the other side's half ends itself on
      // its next sync (401).
      if (pending.allowed?.() === false) return { status: 404, error: 'unknown-request' };
      if (!pending.allowed) stillAuthorized();
      if (res.status !== 200) return peerRefusal(res, 'complete-failed');
      const self = machine.read();
      if (typeof res.body?.machineId !== 'string' || !UUID.test(res.body.machineId) || res.body.machineId === self.id
          || (pending.peerMachineId && res.body.machineId !== pending.peerMachineId)
          || typeof res.body?.tokenForPeer !== 'string' || res.body.tokenForPeer.length < 32 || res.body.tokenForPeer.length > 256) {
        return { status: 502, error: 'invalid-peer-response' };
      }
      // An answer naming a machine that is already linked must not replace that link's address and token.
      if (isLinkActive(res.body.machineId)) return { status: 409, error: 'already-linked' };
      const link = upsertLink({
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
      if (row) await syncPeer(row);
      return { status: 200, link };
    },

    // Desktop or signed-in phone: approve or refuse an inbound link request.
    approveRequest(id, by) {
      expire();
      const asked = db.prepare("SELECT machine_id FROM link_requests WHERE id = ? AND state = 'pending'").get(String(id));
      if (asked && isLinkActive(asked.machine_id)) return { status: 409, error: 'already-linked' };
      const updated = db.prepare("UPDATE link_requests SET state = 'approved', approved = ? WHERE id = ? AND state = 'pending'").run(now(), id).changes;
      if (updated) record('link-approved', id, by);
      return updated ? { status: 200, result: 'approved' } : { status: 404, error: 'unknown-request' };
    },
    refuseRequest(id, by) {
      const updated = db.prepare("UPDATE link_requests SET state = 'refused' WHERE id = ? AND state IN ('pending', 'approved')").run(id).changes;
      if (updated) record('link-refused', id, by);
      return updated ? { status: 200, result: 'refused' } : { status: 404, error: 'unknown-request' };
    },

    // Desktop or signed-in phone: unlink on this side, revoke local link sessions, and notify the peer if reachable.
    async removeLink(machineId, by) {
      const row = db.prepare("SELECT * FROM machine_links WHERE machine_id = ? AND state = 'active'").get(String(machineId));
      if (!row) return { status: 404, error: 'unknown-link' };
      dropLink(row.machine_id);
      record('unlinked', row.machine_id, by);
      let peerNotified = true;
      if (row.origin && row.outbound_token) {
        const res = await peerPost(row.origin, '/machines/unlink', {}, row.outbound_token);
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
      expire();
      return {
        links: db.prepare("SELECT machine_id AS machineId, name, origin, state, level, created, updated FROM machine_links WHERE state = 'active' ORDER BY created").all(),
        requests: db.prepare("SELECT id, machine_id AS machineId, name, origin, code, claim_hash AS claimHash, state, created, COALESCE(approved, created) + ? AS expires FROM link_requests WHERE state IN ('pending', 'approved') ORDER BY created").all(APPROVAL_MS),
        outbound: waiting().map(([id, v]) => ({ id, code: v.code, peerName: v.peerName, peerOrigin: v.peerOrigin, expires: v.expires })),
      };
    },
    listPeers() {
      return db.prepare("SELECT machine_id AS machineId, name, origin FROM machine_links WHERE state = 'active' AND origin IS NOT NULL ORDER BY created").all();
    },
  };
  return api;
}
