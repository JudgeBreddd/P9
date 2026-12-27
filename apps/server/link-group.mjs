// One approval links a machine with every machine in the group (SECURITY.md § Linked machines). All of it rides on the links'
// own sync, so a machine that was off catches up by itself:
//   1. The approval on A names the machines the new one (N) is to be linked with. A keeps one join per pair.
//   2. N makes a claim secret for each (B), in memory only, and gives A its hash. A hands the hash on to B, and tells N once B has it.
//   3. N sends B the ordinary link request. B approves it by itself only when id, address and claim hash are what A said, once.
//   4. The ordinary finish follows: N and B make their own tokens, and A never sees one.
// A removal is a number per machine id, one higher each time. A link or an introduction made under a lower number loses to
// it, however late it arrives, and no clock is compared.
import { createHash, randomBytes } from 'node:crypto';
import { tailnetRpId } from '../../packages/protocol/machine.mjs';
import { authority } from './authority.mjs';

export const GROUP_MAX = 16;
const EPOCH_MAX = 1_000_000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HEX64 = /^[0-9a-f]{64}$/;
const NAME = /^[\p{L}\p{N} ._'-]{1,64}$/u;
const sha = (text) => createHash('sha256').update(text).digest('hex');
const matches = (re, value) => typeof value === 'string' && re.test(value);
const list = (value) => (Array.isArray(value) ? value.slice(0, 64).filter((each) => matches(UUID, each?.id)) : []);
export const ids = (value) => [...new Set((Array.isArray(value) ? value : []).slice(0, 64).filter((id) => matches(UUID, id)))];
export const people = (value) => list(value).filter((m) => matches(NAME, m.name)).map(({ id, name }) => ({ id, name }));
const epochOf = (value) => (Number.isInteger(value) && value >= 0 && value <= EPOCH_MAX ? value : -1);

// links: machine-links.mjs's own functions this needs. origin(): this machine's address, or null.
export function createLinkGroup({ db, self, origin, originOf, links, now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS link_removed (machine_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS link_joins (a TEXT NOT NULL, b TEXT NOT NULL, hash TEXT, got INTEGER NOT NULL DEFAULT 0, PRIMARY KEY (a, b));
    CREATE TABLE IF NOT EXISTS link_expected (
      machine_id TEXT PRIMARY KEY, by TEXT NOT NULL, origin TEXT NOT NULL, hash TEXT NOT NULL,
      level TEXT NOT NULL, epoch INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0);`);
  const active = () => db.prepare("SELECT * FROM machine_links WHERE state = 'active' ORDER BY created").all();
  const row = (id) => db.prepare("SELECT * FROM machine_links WHERE machine_id = ? AND state = 'active'").get(id);
  const epoch = (id) => db.prepare('SELECT epoch FROM link_removed WHERE machine_id = ?').get(id)?.epoch ?? 0;
  const setEpoch = (id, value) => db.prepare('INSERT INTO link_removed VALUES (?, ?) ON CONFLICT(machine_id) DO UPDATE SET epoch = excluded.epoch').run(id, value);
  const removals = () => db.prepare('SELECT machine_id AS id, epoch FROM link_removed').all();
  const joins = () => db.prepare('SELECT * FROM link_joins').all();
  // What a machine introduced from here starts with there: Read when this one keeps it at Read, never more than Delegated tasks.
  const levelFor = (link) => (link.level === 'read' ? 'read' : 'tasks');

  const claims = new Map(); // machine id -> { secret, hash, busy }: this machine's own, for one it will ask to link
  const seen = new Map(); // linked machine id -> { at, ok, old, members, apart, asks }: what it last said, or that it did not answer
  const wanted = new Map(); // linked machine id -> ids this machine asked it to be introduced to (Link them)

  const nameOf = (id) => (id === self().id ? self().name : row(id)?.name ?? [...seen.values()].flatMap((said) => said.members ?? []).find((m) => m.id === id)?.name ?? null);
  // Why a pair still waits: linking, offline, old (P9 there has to be updated) or no-address.
  const whyOf = (j) => {
    const said = [seen.get(j.a), seen.get(j.b)];
    return said.some((s) => s?.old) ? 'old' : [row(j.a), row(j.b)].some((l) => l && !l.origin) ? 'no-address' : said.some((s) => s && !s.ok) ? 'offline' : 'linking';
  };

  const forget = (id) => {
    for (const [target, c] of claims) if (target === id || c.by === id) claims.delete(target);
    wanted.delete(id); seen.delete(id);
    db.prepare('DELETE FROM link_joins WHERE a = ? OR b = ?').run(id, id);
    db.prepare('DELETE FROM link_expected WHERE machine_id = ? OR by = ?').run(id, id);
  };

  // Work a sync brought up, after its answer is out and outside its caller's session. One round per machine at a time; what
  // comes up meanwhile gets one more.
  const poking = new Map();
  function poke(ids) {
    for (const id of new Set(ids)) {
      if (poking.has(id)) { poking.set(id, true); continue; }
      poking.set(id, false);
      setImmediate(() => authority.run(undefined, async () => {
        try { do { poking.set(id, false); const link = row(id); if (link) await links.sync(link); } while (poking.get(id)); } catch { /* the next round tries again */ } finally { poking.delete(id); }
      }));
    }
  }

  function addJoin(a, b) {
    if (a === b || [a, b].includes(self().id)) return;
    if (db.prepare('SELECT 1 FROM link_joins WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)').get(a, b, b, a)) return;
    db.prepare('INSERT INTO link_joins (a, b) VALUES (?, ?)').run(a, b);
  }
  // Linked with each other already, by what either last said.
  const lists = (a, b) => Boolean(seen.get(a)?.members?.some((m) => m.id === b));
  const together = (a, b) => lists(a, b) || lists(b, a);

  // N, told that B expects it: the ordinary request with the secret made for B, and its finish.
  async function join(target, by) {
    const claim = claims.get(target.id);
    if (!claim || claim.busy || row(target.id)) return;
    claim.busy = true;
    try {
      const asked = await links.start(target.origin, { claimSecret: claim.secret, by, id: target.id, level: target.level, epoch: target.epoch });
      if (asked.status === 201) {
        const done = await links.finish(asked.requestId);
        if (done.status !== 200) links.forget(asked.requestId);
      }
    } finally {
      // Used or lost: another try starts with a new secret.
      claims.delete(target.id);
      if (row(target.id)) poke(active().map((l) => l.machine_id));
    }
  }

  function drop(id) {
    const link = row(id);
    forget(id);
    if (link) void links.unlink(id).catch(() => { /* its next sync here ends it there */ });
  }

  const api = {
    epoch, removals, forget,
    // Before a link is made with what the other machine knows was removed, so its own number is right from the start.
    learn(removed) { for (const { id, epoch: value } of list(removed)) if (epochOf(value) > epoch(id)) setEpoch(id, value); },

    send(peer) {
      const id = peer.machine_id, all = active(), link = (machine) => all.find((l) => l.machine_id === machine);
      const pairs = joins().filter((j) => (j.a === id || j.b === id) && link(j.a)?.origin && link(j.b)?.origin);
      return {
        members: all.filter((l) => l.machine_id !== id).map((l) => ({ id: l.machine_id, name: l.name })),
        apart: db.prepare("SELECT machine_id AS id FROM machine_links WHERE state = 'unlinked'").all().map((l) => l.id),
        removed: removals(),
        asks: links.requests().map((r) => ({ id: r.id, name: r.name, code: r.code, expires: r.expires, members: r.members })),
        join: pairs.filter((j) => j.a === id).map((j) => ({ id: j.b, origin: link(j.b).origin, level: levelFor(link(j.b)), epoch: epoch(j.b), ready: j.got ? j.hash : null, why: whyOf(j) })),
        expect: pairs.filter((j) => j.b === id && j.hash).map((j) => ({ id: j.a, origin: link(j.a).origin, level: levelFor(link(j.a)), epoch: epoch(j.a), hash: j.hash })),
        claims: [...claims].filter(([, c]) => c.by === id && !c.busy).map(([target, c]) => ({ id: target, hash: c.hash })),
        got: db.prepare('SELECT machine_id AS id, hash FROM link_expected WHERE by = ? AND used = 0').all(id),
        wants: [...(wanted.get(id) ?? [])],
        joining: joins().map((j) => [j.a, j.b]),
      };
    },

    // What a linked machine's sync brought. body undefined: it answered without this, so its P9 is from before groups.
    receive(peer, body) {
      const from = peer.machine_id, before = seen.get(from), mine = self().id;
      if (body === undefined || body === null || typeof body !== 'object') { seen.set(from, { at: now(), ok: true, old: true }); return; }
      const said = { at: now(), ok: true, old: false, members: people(body.members), apart: ids(body.apart), joining: (Array.isArray(body.joining) ? body.joining : []).slice(0, 64).map(ids).filter((pair) => pair.length === 2),
        asks: list(body.asks).filter((r) => matches(NAME, r.name) && matches(/^\d{6}$/, r.code) && Number.isFinite(r.expires)).slice(0, 3)
          .map((r) => ({ id: r.id, name: r.name, code: r.code, expires: r.expires, members: people(r.members) })) };
      seen.set(from, said);
      const news = new Set();

      // Removals first: they beat everything else in the same message.
      for (const { id, epoch: value } of list(body.removed)) {
        // Its own number is not taken from the machine itself: it would only end its own link here.
        if (id === from || !(epochOf(value) > epoch(id))) continue;
        setEpoch(id, value);
        if (id === mine) continue;
        for (const l of active()) news.add(l.machine_id);
        if ((row(id)?.epoch ?? 0) < value) drop(id);
      }
      if (!row(from)) return;

      // This machine is to join: a claim hash for each, and the request once the other one expects it.
      for (const t of list(body.join).slice(0, GROUP_MAX)) {
        const at = originOf(t.origin);
        if (t.id === mine || !at || !this.sameNet(at) || row(t.id) || !(epochOf(t.epoch) >= epoch(t.id))) continue;
        let claim = claims.get(t.id);
        if (!claim) { const secret = randomBytes(32).toString('base64url'); claims.set(t.id, claim = { secret, hash: sha(secret), by: from, busy: false }); news.add(from); }
        claim.why = ['offline', 'old', 'no-address'].includes(t.why) ? t.why : 'linking';
        if (claim.by === from && t.ready === claim.hash) {
          const target = { id: t.id, origin: at, level: t.level === 'read' ? 'read' : 'tasks', epoch: t.epoch };
          setImmediate(() => authority.run(undefined, () => join(target, from).catch(() => {})));
        }
      }
      // This machine is to be joined: what it will approve by itself, once.
      for (const t of list(body.expect).slice(0, GROUP_MAX)) {
        const at = originOf(t.origin);
        if (t.id === mine || !at || !this.sameNet(at) || !matches(HEX64, t.hash) || row(t.id) || !(epochOf(t.epoch) >= epoch(t.id))) continue;
        const kept = db.prepare('SELECT * FROM link_expected WHERE machine_id = ?').get(t.id);
        if (kept?.hash === t.hash) continue; // waiting already, or used: the same one never works twice
        db.prepare(`INSERT INTO link_expected VALUES (?, ?, ?, ?, ?, ?, 0) ON CONFLICT(machine_id) DO UPDATE SET
          by = excluded.by, origin = excluded.origin, hash = excluded.hash, level = excluded.level, epoch = excluded.epoch, used = 0`).run(
          t.id, from, at, t.hash, t.level === 'read' ? 'read' : 'tasks', t.epoch);
        news.add(from);
      }
      // This machine introduces: the new one's claim hashes, and what the other one now expects.
      for (const c of list(body.claims)) {
        const pair = matches(HEX64, c.hash) && db.prepare('SELECT * FROM link_joins WHERE a = ? AND b = ?').get(from, c.id);
        if (!pair || pair.hash === c.hash) continue;
        db.prepare('UPDATE link_joins SET hash = ?, got = 0 WHERE a = ? AND b = ?').run(c.hash, from, pair.b);
        news.add(pair.b);
      }
      for (const c of list(body.got)) {
        if (db.prepare('UPDATE link_joins SET got = 1 WHERE a = ? AND b = ? AND hash = ? AND got = 0').run(c.id, from, String(c.hash)).changes) news.add(c.id);
      }
      // Link them, pressed on that machine: only pairs with itself in them.
      for (const id of ids(body.wants)) if (row(id) && id !== from && !together(from, id)) { addJoin(from, id); news.add(from); news.add(id); }
      // Done once both say so: one side alone may hold a half whose answer was lost, which its next sync ends.
      for (const j of joins()) if (lists(j.a, j.b) && lists(j.b, j.a)) db.prepare('DELETE FROM link_joins WHERE a = ? AND b = ?').run(j.a, j.b);
      for (const id of wanted.get(from) ?? []) if (row(id)) wanted.get(from).delete(id);
      // A machine not heard from since this P9 started, or that was off: its joins go on now.
      if (!before?.ok) for (const j of joins()) if (j.a === from || j.b === from) { news.add(j.a); news.add(j.b); }
      // What the machine that sent this needs is in the answer it gets, so this one calls it only for news it cannot see there.
      poke(news);
    },
    failed(id) { seen.set(id, { ...seen.get(id), at: now(), ok: false }); },
    sameNet: (at) => { const mine = origin(); return Boolean(mine) && tailnetRpId(new URL(at).hostname) === tailnetRpId(new URL(mine).hostname); },

    // B: an introduced request. null: nothing here matches it, and it is refused, never put before the user.
    match({ machineId, origin: at, claimHash, introducedBy }) {
      const kept = db.prepare('SELECT * FROM link_expected WHERE machine_id = ? AND used = 0').get(machineId);
      if (!kept || kept.by !== introducedBy || kept.hash !== claimHash || kept.origin !== at || !row(kept.by) || kept.epoch < epoch(machineId)) return null;
      return db.prepare('UPDATE link_expected SET used = 1 WHERE machine_id = ? AND hash = ? AND used = 0').run(machineId, claimHash).changes ? kept : null;
    },

    // A: the owner approved N for these machines. Returns what N is told: whom its own machines are to be linked with.
    approved(id, withIds, members) {
      const mine = withIds.filter((each) => row(each)), theirs = members.map((m) => m.id).filter((each) => withIds.includes(each));
      for (const each of mine) addJoin(id, each);
      return withIds.length ? { with: [self().id, ...mine], yours: theirs } : null;
    },
    // N: its own machines and A's group become one. Only machines this one named in its request.
    merge(by, named, told) {
      const mine = ids(told?.yours).filter((id) => named.includes(id) && row(id));
      for (const id of mine) for (const other of ids(told?.with).slice(0, GROUP_MAX)) if (other !== id) addJoin(id, other);
      poke([by, ...mine]);
    },
    poke,

    // Link them: this machine introduces the two when it is linked with both, else it asks one that is.
    async connect(id, others) {
      const ends = ids(others).filter((each) => each !== id), mine = self().id;
      if (!UUID.test(String(id)) || !ends.length) return { status: 400, error: 'request-refused' };
      if (active().length + 1 > GROUP_MAX) return { status: 409, error: 'group-full' };
      const calls = new Set();
      for (const other of ends) {
        const pair = [id, other], far = pair.find((each) => each !== mine);
        if (pair.includes(mine)) {
          if (row(far)) continue;
          const through = active().find((l) => seen.get(l.machine_id)?.ok && seen.get(l.machine_id).members?.some((m) => m.id === far));
          if (!through) return { status: 503, error: 'machine-offline' };
          if (!wanted.has(through.machine_id)) wanted.set(through.machine_id, new Set());
          wanted.get(through.machine_id).add(far); calls.add(through.machine_id);
        } else if (row(id) && row(other)) { addJoin(id, other); calls.add(id); calls.add(other); } else return { status: 404, error: 'unknown-link' };
      }
      poke(calls);
      return { status: 200, result: 'linking' };
    },

    // Gone from every machine, from one that is off once it is back.
    async remove(id, also, by) {
      const gone = [String(id), ...ids(also)].filter((each, i, all) => all.indexOf(each) === i && row(each));
      if (!row(String(id))) return { status: 404, error: 'unknown-link' };
      for (const each of gone) { setEpoch(each, Math.min(epoch(each) + 1, EPOCH_MAX)); forget(each); }
      const told = await Promise.all(gone.map((each) => links.unlink(each, by)));
      poke(active().map((l) => l.machine_id));
      return { status: 200, result: 'removed', peerNotified: told.every((r) => r.peerNotified) };
    },

    // A request waiting on a linked machine, answered here.
    asked: (id) => { for (const l of active()) { const ask = seen.get(l.machine_id)?.asks?.find((r) => r.id === id && r.expires > now()); if (ask) return { by: l.machine_id, ask }; } return null; },
    answered(id) { for (const said of seen.values()) if (said.asks) said.asks = said.asks.filter((r) => r.id !== id); },
    asks: () => active().flatMap((l) => (seen.get(l.machine_id)?.asks ?? []).filter((r) => r.expires > now()).map((r) => ({ ...r, on: l.machine_id }))),

    // Pairs that still wait: the ones this machine introduces, and the ones it was introduced to itself. late: the end it waits for.
    joining: () => [...joins().map((j) => ({ a: j.a, b: j.b, why: whyOf(j), late: [j.a, j.b].filter((id) => { const s = seen.get(id); return s && (s.old || !s.ok); }) })),
      ...[...claims].filter(([id]) => !row(id)).map(([id, c]) => ({ a: self().id, b: id, why: c.why ?? 'linking', late: c.why && c.why !== 'linking' ? [id] : [] }))]
      .map((j) => ({ ...j, names: [nameOf(j.a), nameOf(j.b)] })),
    // Pairs of the group that are not linked and that nobody unlinked on purpose. Each machine sees those it knows both ends of.
    gaps() {
      const mine = self(), all = active(), found = new Map();
      const add = (a, b) => { const key = [a.id, b.id].sort().join(' '); if (a.id !== b.id && !found.has(key)) found.set(key, [a, b]); };
      const ended = new Set(db.prepare("SELECT machine_id AS id FROM machine_links WHERE state = 'unlinked'").all().map((l) => l.id));
      for (const l of all) for (const m of seen.get(l.machine_id)?.members ?? []) if (m.id !== mine.id && !row(m.id) && !ended.has(m.id)) add({ id: mine.id, name: mine.name }, m);
      for (const [i, x] of all.entries()) for (const y of all.slice(i + 1)) {
        const [sx, sy] = [seen.get(x.machine_id), seen.get(y.machine_id)];
        if (!sx?.members || !sy?.members || together(x.machine_id, y.machine_id) || sx.apart.includes(y.machine_id) || sy.apart.includes(x.machine_id)) continue;
        add({ id: x.machine_id, name: x.name }, { id: y.machine_id, name: y.name });
      }
      const waits = [...api.joining(), ...[...seen.values()].flatMap((said) => said.joining ?? []).map(([a, b]) => ({ a, b }))];
      return [...found.values()].filter(([a, b]) => !waits.some((j) => (j.a === a.id && j.b === b.id) || (j.a === b.id && j.b === a.id)));
    },
    members: () => active().map((l) => ({ id: l.machine_id, name: l.name, online: seen.get(l.machine_id)?.ok !== false })),
    // While something waits, the machines it waits for are asked again.
    tick: () => { poke([...joins().flatMap((j) => [j.a, j.b]), ...claims.values().map((c) => c.by), ...[...wanted].flatMap(([id, set]) => (set.size ? [id] : []))]); },
  };
  return api;
}
