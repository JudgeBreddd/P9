// Remote logins: per-device passkeys, synced device records across linked machines, and single-use login passes.
// A device can enroll only after the user approves it, on the desktop (Unix socket) or a phone already signed in; asking alone
// never adds a device. by, on every action: 'desktop', 'self', or the id of the device that did it, kept in the audit.
// Lock means the device needs a fresh passkey; revoke is final and always wins during cross-machine sync.
import { createHash, randomBytes, randomInt, randomUUID } from 'node:crypto';
import { generateAuthenticationOptions, generateRegistrationOptions, verifyAuthenticationResponse,
  verifyRegistrationResponse } from '@simplewebauthn/server';

const APPROVAL_MS = 10 * 60 * 1000;
const CHALLENGE_MS = 2 * 60 * 1000;
export const PASS_MS = 2 * 60 * 1000;
// A session lasts 12 h from its last use, never more than 7 days from its login; a device keeps up to MAX_SESSIONS.
export const SESSION_MS = 12 * 3600 * 1000, SESSION_MAX_MS = 7 * 24 * 3600 * 1000;
const MAX_SESSIONS = 4;
const WINDOW_MS = 5 * 60 * 1000;
const MAX_FAILURES = 10;
const MAX_PENDING = 3;
const MAX_CHALLENGES = 256;
const MAX_PASSES = 64;
const MAX_PASSES_PER_DEVICE = 8;
const hash = (token) => createHash('sha256').update(token).digest('hex');
const NAME = /^[\p{L}\p{N} ._'-]{1,40}$/u;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DEVICE_STATES = new Set(['active', 'locked', 'revoked']);

// verify is replaceable so a test can hold a ceremony's await open and race a revoke or reset against it.
export function createAuth({ ledger, rpID, legacyRpID = null, origin, now = Date.now,
  isLinkActive = () => false, onDeviceChange = null,
  verify = { registration: verifyRegistrationResponse, authentication: verifyAuthenticationResponse } }) {
  const db = ledger.db;
  db.exec(`CREATE TABLE IF NOT EXISTS devices (id TEXT PRIMARY KEY, name TEXT NOT NULL, credential TEXT UNIQUE NOT NULL,
      public_key BLOB NOT NULL, counter INTEGER NOT NULL, state TEXT NOT NULL, created INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS sessions (hash TEXT PRIMARY KEY, device TEXT NOT NULL, csrf TEXT NOT NULL, expires INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS enrollments (id TEXT PRIMARY KEY, name TEXT NOT NULL, code TEXT NOT NULL, state TEXT NOT NULL,
      challenge TEXT, user TEXT NOT NULL, created INTEGER NOT NULL, approved INTEGER);
    CREATE TABLE IF NOT EXISTS enrollment_secrets (id TEXT PRIMARY KEY, hash TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS device_meta (device TEXT PRIMARY KEY, rp_id TEXT, via TEXT, updated INTEGER);
    CREATE TABLE IF NOT EXISTS audit (at INTEGER NOT NULL, event TEXT NOT NULL, device TEXT, detail TEXT);`);
  // A session made before 0.1.6 has no login time; it counts from 12 h before its end.
  if (!db.prepare('PRAGMA table_info(sessions)').all().some((column) => column.name === 'created')) db.exec('ALTER TABLE sessions ADD COLUMN created INTEGER');
  const setMeta = (device, { rpId, via, updated }) => {
    db.prepare(`INSERT INTO device_meta (device, rp_id, via, updated) VALUES (?, ?, ?, ?)
      ON CONFLICT(device) DO UPDATE SET
        rp_id = COALESCE(excluded.rp_id, device_meta.rp_id),
        via = COALESCE(excluded.via, device_meta.via),
        updated = COALESCE(excluded.updated, device_meta.updated)`).run(device, rpId ?? null, via ?? null, updated ?? null);
  };
  // Only the page that asked to join finishes it: it gave its secret's hash with the ask. In a table of its own, since an older
  // P9 inserts into enrollments with no column names. No hash: a login page from before this, which the id alone finishes.
  const ownAsk = (id, secret) => {
    const kept = db.prepare('SELECT hash FROM enrollment_secrets WHERE id = ?').get(String(id))?.hash;
    return !kept || (typeof secret === 'string' && hash(secret) === kept);
  };
  const getMeta = (device) => db.prepare('SELECT rp_id, via, updated FROM device_meta WHERE device = ?').get(device) ?? {};

  const challenges = new Map();
  const passes = new Map();
  const failures = [];
  const noise = [];
  // Login ceremonies and passes are ordered against device actions: a challenge or pass issued before a device's last
  // lock, revoke, login or reset cannot log it in. Kept in memory: a daemon restart ends every ceremony anyway.
  let seq = 0, resetSeq = 0;
  const changed = new Map();
  const bump = (device) => changed.set(device, ++seq);
  const closers = new Set();
  const notifyChange = () => { try { onDeviceChange?.(); } catch {} };

  function audit(event, device = null, detail = null) {
    db.prepare('INSERT INTO audit VALUES (?, ?, ?, ?)').run(now(), event, device, detail);
    console.error(JSON.stringify({ event: 'P9_AUTH', type: event, device }));
  }
  // ponytail: one global window, not per client: every remote request arrives from 127.0.0.1 through tailscale serve.
  function limited() {
    while (failures.length && failures[0] < now() - WINDOW_MS) failures.shift();
    return failures.length >= MAX_FAILURES;
  }
  function fail(event, device, detail) { failures.push(now()); audit(event, device, detail); }
  // Unauthenticated junk (unknown enrollment ids, enrollment floods) is audited at most MAX_FAILURES times a window,
  // so it cannot grow the table without bound or push real events out of the desktop's 50-row view.
  function quiet(event, detail) {
    while (noise.length && noise[0] < now() - WINDOW_MS) noise.shift();
    if (noise.length < MAX_FAILURES) { noise.push(now()); audit(event, null, detail); }
  }
  const close = (device) => { for (const closer of closers) closer(device); };
  function issue(device, unlock = false, { createdAt } = {}) {
    // A login, enrollment or pass adds a session for this browser: the device's other browsers stay signed in. Only the
    // oldest beyond MAX_SESSIONS goes. An unlock starts clean: no session from before the lock comes back with it.
    // A pass carries its first login's time (createdAt), so a session got through a link never outlasts that login + 7 days.
    const t = now();
    const created = createdAt !== undefined ? Math.min(t, Math.max(0, Number(createdAt))) : t;
    const expires = Math.min(t + SESSION_MS, created + SESSION_MAX_MS);
    if (!Number.isFinite(expires) || expires <= t) return null;
    if (unlock) { db.prepare('DELETE FROM sessions WHERE device = ?').run(device); close(device); }
    db.prepare('DELETE FROM sessions WHERE device = ? AND expires < ?').run(device, t);
    db.prepare('DELETE FROM sessions WHERE hash IN (SELECT hash FROM sessions WHERE device = ? ORDER BY COALESCE(created, expires - ?) DESC, rowid DESC LIMIT -1 OFFSET ?)').run(device, SESSION_MS, MAX_SESSIONS - 1);
    const token = randomBytes(32).toString('base64url'), csrf = randomBytes(32).toString('base64url');
    db.prepare('INSERT INTO sessions (hash, device, csrf, expires, created) VALUES (?, ?, ?, ?, ?)').run(hash(token), device, csrf, expires, created);
    return { token, csrf, expires, created };
  }
  // The deadline counts from the approval once there is one, so a phone that waited 9 minutes for an answer still
  // gets 10 to finish; an unapproved request still lapses 10 minutes after it was made.
  function expire() {
    db.prepare("UPDATE enrollments SET state = 'expired' WHERE state IN ('pending', 'approved', 'verifying') AND COALESCE(approved, created) < ?").run(now() - APPROVAL_MS);
  }
  const legacyCounts = () => {
    if (!legacyRpID) return { total: 0, legacy: 0 };
    // A device synced in under another machine's own name cannot sign in here, so it counts for neither kind.
    const rows = db.prepare("SELECT d.id, m.rp_id FROM devices d LEFT JOIN device_meta m ON m.device = d.id WHERE d.state != 'revoked'").all()
      .filter((r) => r.rp_id == null || r.rp_id === rpID || r.rp_id === legacyRpID);
    const legacy = rows.filter((r) => (r.rp_id ?? legacyRpID) === legacyRpID).length;
    return { total: rows.length, legacy };
  };

  return {
    onClose: (closer) => closers.add(closer),
    record: audit,
    // Public, from the TCP port: ask to enroll. Nothing is granted until the desktop or a signed-in phone approves this id.
    request(body) {
      if (limited()) return { status: 429, error: 'rate-limited' };
      if (!body || typeof body.name !== 'string' || !NAME.test(body.name)
        || Object.keys(body).some((key) => !['name', 'hash'].includes(key)) || (Object.hasOwn(body, 'hash') && !(typeof body.hash === 'string' && /^[0-9a-f]{64}$/.test(body.hash)))) return { status: 400, error: 'request-refused' };
      expire();
      if (db.prepare("SELECT COUNT(*) AS n FROM enrollments WHERE state = 'pending'").get().n >= MAX_PENDING) {
        quiet('enroll-flood');
        return { status: 429, error: 'too-many-pending' };
      }
      const id = randomUUID(), code = String(randomInt(0, 1e6)).padStart(6, '0');
      // The hash first: a P9 that stops in between leaves no request that the id alone finishes.
      if (body.hash) db.prepare('INSERT INTO enrollment_secrets VALUES (?, ?)').run(id, body.hash);
      db.prepare("INSERT INTO enrollments VALUES (?, ?, ?, 'pending', NULL, ?, ?, NULL)").run(id, body.name, code, randomUUID(), now());
      audit('enroll-requested', null, id);
      return { status: 201, enrollment: id, code };
    },
    // Only the desktop, or a phone already signed in (server.mjs refuses a linked machine's window).
    approve(id, by = 'desktop') {
      expire();
      const changed = db.prepare("UPDATE enrollments SET state = 'approved', approved = ? WHERE id = ? AND state = 'pending'").run(now(), id).changes;
      if (!changed) return { status: 404, error: 'unknown-enrollment' };
      audit('enroll-approved', null, id + ' by ' + by);
      return { status: 200, result: 'approved' };
    },
    refuse(id, by = 'desktop') {
      const changed = db.prepare("UPDATE enrollments SET state = 'refused' WHERE id = ? AND state IN ('pending', 'approved', 'verifying')").run(id).changes;
      if (changed) audit('enroll-refused', null, id + ' by ' + by);
      return changed ? { status: 200, result: 'refused' } : { status: 404, error: 'unknown-enrollment' };
    },
    async enrollOptions(id, body) {
      if (limited()) return { status: 429, error: 'rate-limited' };
      expire();
      // Refused as one not approved yet, and the request stays as it is: nobody else can use it up or cancel it.
      if (!ownAsk(id, body?.secret)) { quiet('enroll-wrong-secret', String(id).slice(0, 64)); return { status: 403, error: 'approval-required' }; }
      const row = db.prepare("SELECT * FROM enrollments WHERE id = ? AND state = 'approved' AND challenge IS NULL").get(String(id));
      if (!row) return { status: 403, error: 'approval-required' };
      const options = await generateRegistrationOptions({ rpName: 'P9', rpID, userName: row.name,
        userID: Buffer.from(row.user), attestationType: 'none',
        authenticatorSelection: { residentKey: 'required', userVerification: 'required' } });
      // Two concurrent calls both saw no challenge; only the first write wins, so the second gets no usable options.
      if (!db.prepare("UPDATE enrollments SET challenge = ? WHERE id = ? AND state = 'approved' AND challenge IS NULL").run(options.challenge, id).changes) return { status: 403, error: 'approval-required' };
      return { status: 200, options };
    },
    async enrollVerify(id, body) {
      if (limited()) return { status: 429, error: 'rate-limited' };
      expire();
      const { secret, ...response } = body ?? {};
      if (!ownAsk(id, secret)) { quiet('enroll-wrong-secret', String(id).slice(0, 64)); return { status: 403, error: 'approval-required' }; }
      const row = db.prepare("SELECT * FROM enrollments WHERE id = ? AND state = 'approved' AND challenge IS NOT NULL").get(String(id));
      if (!row) { quiet('enroll-refused-unapproved', String(id).slice(0, 64)); return { status: 403, error: 'approval-required' }; }
      // One attempt per approval: a failed or replayed registration burns it, and a new one needs approving again.
      // 'verifying' while the check awaits, so a refuse or reset meanwhile cancels it.
      db.prepare("UPDATE enrollments SET state = 'verifying' WHERE id = ?").run(id);
      const finish = () => db.prepare("UPDATE enrollments SET state = 'used' WHERE id = ? AND state = 'verifying' AND COALESCE(approved, created) >= ?").run(id, now() - APPROVAL_MS).changes;
      let verified;
      try {
        verified = await verify.registration({ response, expectedChallenge: row.challenge, expectedOrigin: origin,
          expectedRPID: rpID, requireUserVerification: true });
      } catch { verified = null; }
      if (!finish()) { audit('enroll-cancelled', null, id); return { status: 403, error: 'approval-required' }; }
      if (!verified?.verified) { audit('enroll-failed', null, id); return { status: 400, error: 'registration-refused' }; }
      const { credential } = verified.registrationInfo;
      if (db.prepare('SELECT id FROM devices WHERE credential = ?').get(credential.id)) { audit('enroll-duplicate', null, id); return { status: 409, error: 'credential-exists' }; }
      const device = randomUUID(), t = now();
      db.prepare("INSERT INTO devices VALUES (?, ?, ?, ?, ?, 'active', ?)").run(
        device, row.name, credential.id, Buffer.from(credential.publicKey), credential.counter, t);
      setMeta(device, { rpId: rpID, via: null, updated: t });
      audit('enrolled', device);
      notifyChange();
      return { status: 201, device, ...issue(device) };
    },
    async loginOptions(body = {}) {
      if (limited()) return { status: 429, error: 'rate-limited' };
      const counts = legacyCounts();
      const useLegacy = Boolean(legacyRpID && (body?.legacy === true || (counts.total > 0 && counts.legacy === counts.total)));
      const chosenRpID = useLegacy ? legacyRpID : rpID;
      const options = await generateAuthenticationOptions({ rpID: chosenRpID, userVerification: 'required' });
      for (const [challenge, entry] of challenges) if (entry.expires < now()) challenges.delete(challenge);
      if (challenges.size >= MAX_CHALLENGES) { quiet('challenge-cap'); return { status: 429, error: 'rate-limited' }; }
      challenges.set(options.challenge, { expires: now() + CHALLENGE_MS, issued: seq, rpID: chosenRpID });
      return { status: 200, options, ...(legacyRpID && !useLegacy && counts.legacy > 0 ? { legacyAvailable: true } : {}) };
    },
    async loginVerify(response) {
      if (limited()) return { status: 429, error: 'rate-limited' };
      const device = db.prepare("SELECT * FROM devices WHERE credential = ? AND state != 'revoked'").get(String(response?.id ?? ''));
      const meta = device ? getMeta(device.id) : {};
      const expectedRPID = device ? (meta.rp_id || legacyRpID || rpID) : rpID;
      let verified, issued;
      try {
        verified = device && await verify.authentication({ response, expectedOrigin: origin, expectedRPID,
          requireUserVerification: true,
          // Single use: the challenge is spent the moment it is checked, pass or fail, so a concurrent replay finds it gone.
          expectedChallenge: (challenge) => { const entry = challenges.get(challenge); challenges.delete(challenge); issued = entry?.issued; return (entry?.expires ?? 0) >= now() && entry?.rpID === expectedRPID; },
          credential: { id: device.credential, publicKey: new Uint8Array(device.public_key), counter: device.counter } });
      } catch { verified = null; }
      if (!verified?.verified) { fail('login-failed', device?.id ?? null); return { status: 401, error: 'login-refused' }; }
      // A lock, revoke, login or reset after the challenge was issued wins, and so does any change during the await.
      const stale = issued === undefined || (changed.get(device.id) ?? 0) > issued || resetSeq > issued;
      if (stale || !db.prepare("UPDATE devices SET counter = ?, state = 'active' WHERE id = ? AND state = ?").run(verified.authenticationInfo.newCounter, device.id, device.state).changes) {
        audit('login-cancelled', device.id);
        return { status: 401, error: 'login-refused' };
      }
      if (device.state === 'locked') setMeta(device.id, { updated: now() });
      bump(device.id);
      audit(device.state === 'locked' ? 'unlocked' : 'login', device.id);
      if (device.state === 'locked') notifyChange();
      return { status: 200, device: device.id, ...issue(device.id, device.state === 'locked') };
    },
    // Every remote request: 0 with the session, or 401 / 423. renew false only looks: a frame's load, or a check made
    // later, outside the answer that would carry the renewed cookie.
    session(token, renew = true) {
      if (typeof token !== 'string' || !token) return { status: 401 };
      const row = db.prepare('SELECT s.device, s.csrf, s.expires, s.created, d.state FROM sessions s LEFT JOIN devices d ON d.id = s.device WHERE s.hash = ?').get(hash(token));
      if (!row || row.expires < now()) return { status: 401 };
      if (row.device.startsWith('link:')) {
        if (!isLinkActive(row.device.slice(5))) return { status: 401 };
      } else {
        if (!row.state || row.state === 'revoked') return { status: 401 };
        if (row.state === 'locked') return { status: 423, device: row.device };
      }
      const created = row.created ?? (row.expires - SESSION_MS);
      // Sliding: use in the second half of the 12 h moves the end to 12 h from now, capped at 7 days from the login.
      const end = Math.min(now() + SESSION_MS, created + SESSION_MAX_MS);
      if (renew && end - row.expires > SESSION_MS / 2) {
        db.prepare('UPDATE sessions SET expires = ? WHERE hash = ?').run(end, hash(token));
        return { status: 0, device: row.device, csrf: row.csrf, expires: end, created, renewed: true };
      }
      return { status: 0, device: row.device, csrf: row.csrf, expires: row.expires, created };
    },
    lock(device, by) {
      const updated = db.prepare("UPDATE devices SET state = 'locked' WHERE id = ? AND state = 'active'").run(device).changes;
      if (updated) { setMeta(device, { updated: now() }); bump(device); audit('locked', device, by); close(device); notifyChange(); }
      return updated ? { status: 200, result: 'locked' } : { status: 404, error: 'unknown-device' };
    },
    revoke(device, by = 'desktop') {
      const updated = db.prepare("UPDATE devices SET state = 'revoked' WHERE id = ? AND state != 'revoked'").run(device).changes;
      if (!updated) return { status: 404, error: 'unknown-device' };
      setMeta(device, { updated: now() });
      bump(device);
      db.prepare('DELETE FROM sessions WHERE device = ?').run(device);
      audit('revoked', device, by);
      close(device);
      notifyChange();
      return { status: 200, result: 'revoked' };
    },
    // Reset: every device revoked and every open enrollment dropped, so the next device is approved on the desktop.
    reset(by = 'desktop') {
      const devices = db.prepare("SELECT id FROM devices WHERE state != 'revoked'").all().map((row) => row.id);
      const sessionDevices = db.prepare('SELECT DISTINCT device FROM sessions').all().map((row) => row.device);
      const t = now();
      db.prepare("UPDATE devices SET state = 'revoked'").run();
      for (const device of devices) setMeta(device, { updated: t });
      resetSeq = ++seq;
      passes.clear();
      db.prepare('DELETE FROM sessions').run();
      db.prepare("UPDATE enrollments SET state = 'refused' WHERE state IN ('pending', 'approved', 'verifying')").run();
      audit('reset', null, devices.length + ' by ' + by);
      for (const device of new Set([...devices, ...sessionDevices])) close(device);
      notifyChange();
      return { status: 200, result: 'reset', revoked: devices.length };
    },
    // Public keys and device states only (never sessions or secrets) for syncing across linked machines.
    exportDevices() {
      return db.prepare('SELECT d.id, d.name, d.credential, d.public_key, d.counter, d.state, d.created, m.rp_id, m.via, m.updated FROM devices d LEFT JOIN device_meta m ON m.device = d.id ORDER BY d.created').all().map((r) => ({
        id: r.id,
        name: r.name,
        credential: r.credential,
        publicKey: Buffer.from(r.public_key).toString('base64'),
        counter: r.counter,
        state: r.state,
        created: r.created,
        rpId: r.rp_id ?? (legacyRpID ?? rpID),
        via: r.via ?? null,
        updated: r.updated ?? r.created,
      }));
    },
    // Merges device records from a linked machine; revoked always wins and immediately drops sessions and sockets.
    mergeDevices(incoming, sourceName) {
      if (!Array.isArray(incoming)) return 0;
      let applied = 0;
      for (const item of incoming) {
        if (!item || typeof item !== 'object') continue;
        if (typeof item.id !== 'string' || !UUID.test(item.id)) continue;
        if (typeof item.name !== 'string' || !NAME.test(item.name)) continue;
        if (typeof item.credential !== 'string' || !item.credential || item.credential.length > 512) continue;
        if (typeof item.publicKey !== 'string' || !item.publicKey || item.publicKey.length > 4096) continue;
        if (!Number.isSafeInteger(item.counter) || item.counter < 0) continue;
        if (!DEVICE_STATES.has(item.state)) continue;
        if (!Number.isFinite(item.created) || item.created < 0) continue;
        const pub = Buffer.from(item.publicKey, 'base64');
        if (!pub.length || pub.length > 2048) continue;
        const itemUpdated = Number.isFinite(item.updated) ? item.updated : item.created;
        const itemRpId = typeof item.rpId === 'string' && item.rpId.length > 0 && item.rpId.length <= 253 ? item.rpId : rpID;
        const itemVia = typeof item.via === 'string' && item.via.length > 0 && item.via.length <= 64 ? item.via : (sourceName || null);

        const existing = db.prepare('SELECT * FROM devices WHERE id = ? OR credential = ?').get(item.id, item.credential);
        if (!existing) {
          db.prepare('INSERT INTO devices VALUES (?, ?, ?, ?, ?, ?, ?)').run(
            item.id, item.name, item.credential, pub, item.counter, item.state, item.created);
          setMeta(item.id, { rpId: itemRpId, via: itemVia, updated: itemUpdated });
          audit('device-synced', item.id, itemVia);
          applied++;
          continue;
        }
        if (existing.state === 'revoked') continue;
        if (item.state === 'revoked') {
          db.prepare("UPDATE devices SET state = 'revoked' WHERE id = ?").run(existing.id);
          setMeta(existing.id, { updated: Math.max(now(), itemUpdated) });
          bump(existing.id);
          db.prepare('DELETE FROM sessions WHERE device = ?').run(existing.id);
          audit('revoked-sync', existing.id, sourceName || null);
          close(existing.id);
          applied++;
          continue;
        }
        const existingUpdated = getMeta(existing.id).updated ?? existing.created;
        if (itemUpdated > existingUpdated) {
          const nextCounter = Math.max(existing.counter, item.counter);
          db.prepare('UPDATE devices SET state = ?, counter = ? WHERE id = ?').run(item.state, nextCounter, existing.id);
          setMeta(existing.id, { updated: itemUpdated });
          if (item.state === 'locked' && existing.state !== 'locked') {
            bump(existing.id);
            audit('locked-sync', existing.id, sourceName || null);
            close(existing.id);
          } else if (existing.state === 'locked' && item.state === 'active') {
            // An unlock on a linked machine starts clean: pre-lock sessions on this machine must not resurrect.
            bump(existing.id);
            db.prepare('DELETE FROM sessions WHERE device = ?').run(existing.id);
            audit('unlocked-sync', existing.id, sourceName || null);
            close(existing.id);
          }
          applied++;
        } else if (item.counter > existing.counter) {
          db.prepare('UPDATE devices SET counter = ? WHERE id = ?').run(item.counter, existing.id);
        }
      }
      return applied;
    },
    // Mints a single-use, 2-minute login pass for a synced phone device or a linked machine's desktop window.
    mintPass({ kind, deviceId, linkId, sessionCreated }) {
      const t = now();
      for (const [key, entry] of passes) if (entry.expires < t) passes.delete(key);
      if (passes.size >= MAX_PASSES) return { status: 429, error: 'rate-limited' };
      if (!linkId || !isLinkActive(linkId)) return { status: 403, error: 'link-required' };
      const targetDevice = kind === 'desktop' ? 'link:' + linkId : deviceId;
      let perDevice = 0;
      for (const entry of passes.values()) if (entry.device === targetDevice) perDevice++;
      if (perDevice >= MAX_PASSES_PER_DEVICE) return { status: 429, error: 'rate-limited' };
      if (kind === 'desktop') {
        const token = randomBytes(32).toString('base64url');
        const expires = t + PASS_MS;
        passes.set(token, { kind: 'desktop', device: 'link:' + linkId, linkId, createdAt: t, expires, issued: seq });
        audit('pass-minted', 'link:' + linkId, 'desktop');
        return { status: 200, pass: token, expires };
      }
      if (kind !== 'device' || typeof deviceId !== 'string' || !UUID.test(deviceId)) return { status: 400, error: 'request-refused' };
      const row = db.prepare('SELECT id, state FROM devices WHERE id = ?').get(deviceId);
      if (!row || row.state !== 'active') return { status: 403, error: row?.state === 'locked' ? 'device-locked' : 'device-refused' };
      const createdAt = Number.isFinite(Number(sessionCreated)) ? Math.min(t, Math.max(0, Number(sessionCreated))) : t;
      if (createdAt + SESSION_MAX_MS <= t) return { status: 401, error: 'session-expired' };
      const token = randomBytes(32).toString('base64url');
      const expires = t + PASS_MS;
      passes.set(token, { kind: 'device', device: row.id, linkId, createdAt, expires, issued: seq });
      audit('pass-minted', row.id, linkId);
      return { status: 200, pass: token, expires };
    },
    // Redeems a single-use login pass (deleted on first read, pass or fail) and issues a bounded session. held: the session
    // cookie the browser already has here.
    redeemPass(passToken, held) {
      if (limited()) return { status: 429, error: 'rate-limited' };
      if (typeof passToken !== 'string' || !passToken) { fail('pass-failed', null, 'missing'); return { status: 401, error: 'login-refused' }; }
      const entry = passes.get(passToken);
      passes.delete(passToken);
      if (!entry || entry.expires < now() || resetSeq > entry.issued || !isLinkActive(entry.linkId)) {
        fail('pass-failed', entry?.device ?? null, 'invalid-or-expired');
        return { status: 401, error: 'login-refused' };
      }
      if (entry.kind === 'device') {
        const row = db.prepare('SELECT id, state FROM devices WHERE id = ?').get(entry.device);
        if (!row || row.state !== 'active' || (changed.get(row.id) ?? 0) > entry.issued) {
          fail('pass-failed', entry.device, 'device-changed');
          return { status: 401, error: 'login-refused' };
        }
      }
      // Signed in here already, by this device or as one of its own: a new cookie would sign this P9's own page out. The pass
      // is spent all the same, so the cookie alone gets no token.
      const mine = entry.kind === 'device' ? this.session(held, false) : {};
      if (mine.status === 0 && !mine.device.startsWith('link:')) {
        audit('pass-redeemed', entry.device, 'kept the session of ' + mine.device);
        return { status: 200, device: mine.device, csrf: mine.csrf };
      }
      const issued = issue(entry.device, false, { createdAt: entry.createdAt });
      if (!issued) { fail('pass-failed', entry.device, 'session-expired'); return { status: 401, error: 'login-refused' }; }
      audit('pass-redeemed', entry.device, entry.kind);
      return { status: 200, device: entry.device, ...issued };
    },
    // Revokes every session and pending pass belonging to an unlinked machine's desktop sessions.
    revokeLink(linkId) {
      const key = 'link:' + linkId;
      for (const [token, entry] of passes) if (entry.linkId === linkId) passes.delete(token);
      db.prepare('DELETE FROM sessions WHERE device = ?').run(key);
      close(key);
      audit('link-sessions-revoked', key);
    },
    list() {
      expire();
      db.prepare('DELETE FROM sessions WHERE expires < ?').run(now());
      return {
        devices: db.prepare('SELECT d.id, d.name, d.state, d.created, m.via FROM devices d LEFT JOIN device_meta m ON m.device = d.id ORDER BY d.created').all(),
        // expires, so the window shows when a request lapses (expire() above uses the same sum).
        enrollments: db.prepare("SELECT id, name, code, state, created, COALESCE(approved, created) + ? AS expires FROM enrollments WHERE state IN ('pending', 'approved') ORDER BY created").all(APPROVAL_MS),
        audit: db.prepare('SELECT at, event, device, detail FROM audit ORDER BY rowid DESC LIMIT 50').all(),
      };
    },
  };
}
