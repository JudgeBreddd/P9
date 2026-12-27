// One approval links a machine with every machine in the group (SECURITY.md § Linked machines). All of it rides on the links'
// own sync, so a machine that was off catches up by itself:
//   1. The approval on A names the machines the new one (N) is to be linked with. A keeps one join per pair.
//   2. N makes a claim secret for each (B), in memory only, and gives A its hash. A hands the hash on to B, and tells N once B has it.
//   3. N sends B the ordinary link request. B approves it by itself only when id, address and claim hash are what A said, once.
//   4. The ordinary finish follows: N and B make their own tokens, and A never sees one.
// Each removal is a random mark, kept per machine id. Machines merge the marks they hold, so an unknown one is a new removal and
// ends the link here, however late it comes; no clock is compared. An approval adds the machines its card names to the marks
// known then (kept): between those the link goes on. What a machine tells at a first link is from before that: it is only noted,
// and counts once another machine tells of it. An introduction names the marks its introducer knows, and loses to any other.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { tailnetRpId } from '../../packages/protocol/machine.mjs';
import { authority } from './authority.mjs';

export const GROUP_MAX = 16;
const LIST_MAX = 64; // what a list in a sync holds at most, sent and read
const MARKS_MAX = 8; // removals kept of one machine: the highest orders, so machines that merge them end with the same ones
const KEPT_MAX = 32; // names one removal carries
const REMOVED_BYTES = 100_000; // what the removals in one message may take, well under what a sync may hold
const UNKNOWN_MAX = 16; // removals one machine may tell of machines that were never linked here
const WAIT_MS = 10 * 60_000; // an introduction its introducer no longer names is over
const USED_MS = 24 * 60 * 60_000; // a used one is kept this long, and counts toward its introducer's limit
export const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const HEX64 = /^[0-9a-f]{64}$/;
export const NAME = /^[\p{L}\p{N} ._'-]{1,64}$/u;
export const sha = (text) => createHash('sha256').update(text).digest('hex');
const matches = (re, value) => typeof value === 'string' && re.test(value);
const list = (value) => (Array.isArray(value) ? value.slice(0, LIST_MAX).filter((each) => matches(UUID, each?.id)) : []);
export const ids = (value) => [...new Set((Array.isArray(value) ? value : []).slice(0, LIST_MAX).filter((id) => matches(UUID, id)))];
export const people = (value) => list(value).filter((m) => matches(NAME, m.name)).map(({ id, name }) => ({ id, name }));

// links: machine-links.mjs's own functions this needs. origin(): this machine's address, or null.
export function createLinkGroup({ db, self, origin, originOf, links, now = Date.now }) {
  // marks: [{ mark, order, kept, from, covered }]. from: only noted, as told by these at a first link. covered: the link here was made
  // knowing it. at: when a removal was last pressed or heard here. owed: a removal pressed here that this one has yet to act on.
  db.exec(`CREATE TABLE IF NOT EXISTS link_removed (machine_id TEXT PRIMARY KEY, marks TEXT NOT NULL, by TEXT, at INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS link_owed (machine_id TEXT NOT NULL, peer TEXT NOT NULL, mark TEXT NOT NULL, PRIMARY KEY (machine_id, peer));
    CREATE TABLE IF NOT EXISTS link_joins (a TEXT NOT NULL, b TEXT NOT NULL, hash TEXT, got INTEGER NOT NULL DEFAULT 0, over TEXT NOT NULL, PRIMARY KEY (a, b));
    CREATE TABLE IF NOT EXISTS link_expected (
      machine_id TEXT NOT NULL, by TEXT NOT NULL, origin TEXT NOT NULL, hash TEXT NOT NULL,
      level TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, PRIMARY KEY (machine_id, by));`);
  const active = () => db.prepare("SELECT * FROM machine_links WHERE state = 'active' ORDER BY created").all();
  const row = (id) => db.prepare("SELECT * FROM machine_links WHERE machine_id = ? AND state = 'active'").get(id);
  const marksOf = (id) => JSON.parse(db.prepare('SELECT marks FROM link_removed WHERE machine_id = ?').get(id)?.marks ?? '[]');
  const save = (id, marks, { by = null, at = 0 } = {}) => db.prepare(`INSERT INTO link_removed (machine_id, marks, by, at) VALUES (?, ?, ?, ?)
    ON CONFLICT(machine_id) DO UPDATE SET marks = excluded.marks, at = max(at, excluded.at)`).run(id, JSON.stringify(marks), by, at);
  // Noted ones and real ones each have their own room. order only decides which are kept, the same way on every machine.
  const fit = (marks) => [marks.filter((m) => !m.from), marks.filter((m) => m.from)]
    .flatMap((each) => each.sort((a, b) => b.order - a.order || (a.mark < b.mark ? 1 : -1)).slice(0, MARKS_MAX));
  const press = (id) => { const had = marksOf(id), mark = randomUUID(); save(id, fit([{ mark, order: Math.max(0, ...had.map((m) => m.order)) + 1, kept: [] }, ...had]), { at: now() }); return mark; };
  // Another machine's names go last, so machines that are full never send each other the rest. An approval's go first: what the
  // user just pressed never falls off the end.
  const named = (had, more, first = false) => [...new Set(first ? [...more, ...had] : [...had, ...more])].slice(0, KEPT_MAX);
  // The user approved these for one another: a removal from before that, wherever it is still heard, ends no link between them.
  // The others hear so at once, before they pass that removal on without these names.
  function lift(all) {
    poke(active().map((l) => l.machine_id));
    for (const id of all) {
      const had = marksOf(id);
      if (had.length) save(id, had.map((m) => ({ ...m, kept: named(m.kept, all, true) })));
      for (const peer of all) db.prepare('DELETE FROM link_owed WHERE machine_id = ? AND peer = ?').run(id, peer);
    }
  }
  // Never more than the other machine reads: what this one is still owed, then the ones that were linked here, newest first.
  // Only real ones, but at a link (linking) the noted ones too, and no names.
  function removals(peer, linking = false) {
    const out = [];
    let size = 0;
    for (const { id, marks } of db.prepare(`SELECT machine_id AS id, marks FROM link_removed
      ORDER BY machine_id IN (SELECT machine_id FROM link_owed WHERE peer = ?) DESC, machine_id IN (SELECT machine_id FROM machine_links) DESC, at DESC, rowid DESC`).iterate(peer ?? null)) {
      const each = { id, marks: JSON.parse(marks).filter((m) => linking || !m.from).map(({ mark, order, kept }) => ({ mark, order, ...(kept.length && !linking ? { kept } : {}) })) };
      if (!each.marks.length) continue;
      size += JSON.stringify(each).length;
      if (out.length === LIST_MAX || size > REMOVED_BYTES) break;
      out.push(each);
    }
    return out;
  }
  const knows = (id) => marksOf(id).map((m) => m.mark);
  // Whether what another machine says of one leaves out a removal known here: it is from before that, and loses.
  const behind = (id, marks) => marksOf(id).some((m) => !m.from && !ids(marks).includes(m.mark));
  const known = (id) => id === self().id || Boolean(db.prepare('SELECT 1 FROM machine_links WHERE machine_id = ?').get(id));
  const roomFrom = (by) => db.prepare('SELECT count(*) AS n FROM link_removed WHERE by = ? AND machine_id <> ? AND machine_id NOT IN (SELECT machine_id FROM machine_links)').get(by, self().id).n < UNKNOWN_MAX;
  // The removals another machine holds. One not known here ends the link, whichever way the news came, unless it names this
  // machine: then the link goes on, and as after linking again, Full doesn't come back by itself.
  // first: the two are only now being linked, so these are from before that. They are noted, end nothing and are not passed on.
  function learn(from, removed, first = false) {
    let news = false;
    for (const { id, marks: given } of list(removed)) {
      for (const { mark, order, kept: names } of (Array.isArray(given) ? given : []).slice(0, 2 * MARKS_MAX).filter((m) => matches(UUID, m?.mark))) {
        // Real orders are small. One far above this clock was made up, to push the real ones out.
        if (!Number.isInteger(order) || order < 1 || order > now() / 1000 + 600) continue;
        const had = marksOf(id), mine = had.find((m) => m.mark === mark), rest = had.filter((m) => m !== mine), kept = named(mine?.kept ?? [], ids(names));
        if (mine && (!mine.from || mine.from.includes(from))) { if (kept.length > mine.kept.length) { save(id, had.map((m) => (m === mine ? { ...m, kept } : m))); news ||= !mine.from; } continue; }
        if (!had.length && id !== from && !known(id) && !roomFrom(from)) continue;
        const next = { mark, order: mine?.order ?? order, kept, ...(first ? { from: [...(mine?.from ?? []), from].slice(-GROUP_MAX) } : {}), ...(first && mine?.covered ? { covered: true } : {}) };
        const all = fit([...rest, next]);
        if (!all.includes(next)) continue; // older than all that are kept
        // The link here was made knowing it: from here on it is only passed on.
        const ends = !first && !mine?.covered;
        save(id, all, { by: from, at: ends ? now() : 0 });
        if (first) continue;
        news = true;
        if (!ends || id === self().id) continue;
        if (kept.includes(self().id)) db.prepare("UPDATE machine_links SET level = CASE level WHEN 'read' THEN 'read' ELSE 'tasks' END WHERE machine_id = ? AND state = 'active'").run(id);
        else if (row(id)) drop(id);
        else over(id);
      }
    }
    return news;
  }
  const joins = () => db.prepare('SELECT * FROM link_joins').all();
  // What a machine introduced from here starts with there: Read when this one keeps it at Read, never more than Delegated tasks.
  const levelFor = (link) => (link.level === 'read' ? 'read' : 'tasks');

  const claims = new Map(); // machine id and introducer -> { id, by, secret, hash, busy, at }: this machine's own, for one it will ask to link
  const claimKey = (id, by) => `${id} ${by}`;
  const seen = new Map(); // linked machine id -> { at, ok, old, members, apart, asks }: what it last said, or that it did not answer
  const wanted = new Map(); // linked machine id -> ids this machine asked it to be introduced to (Link them)

  const nameOf = (id) => (id === self().id ? self().name : row(id)?.name ?? [...seen.values()].flatMap((said) => said.members ?? []).find((m) => m.id === id)?.name ?? null);
  // Why a pair still waits: linking, offline, old (P9 there has to be updated) or no-address.
  const whyOf = (j) => {
    const said = [seen.get(j.a), seen.get(j.b)];
    return said.some((s) => s?.old) ? 'old' : [row(j.a), row(j.b)].some((l) => l && !l.origin) ? 'no-address' : said.some((s) => s && !s.ok) ? 'offline' : 'linking';
  };

  // What waits to link that machine with another.
  const over = (id) => {
    for (const [key, c] of claims) if (c.id === id || c.by === id) claims.delete(key);
    wanted.delete(id);
    for (const set of wanted.values()) set.delete(id);
    db.prepare('DELETE FROM link_joins WHERE a = ? OR b = ?').run(id, id);
    // A used one stays, so it still counts toward its introducer's limit.
    db.prepare('DELETE FROM link_expected WHERE (machine_id = ? AND used = 0) OR by = ?').run(id, id);
  };
  const forget = (id) => {
    over(id);
    seen.delete(id);
    db.prepare('DELETE FROM link_owed WHERE machine_id = ? OR peer = ?').run(id, id);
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

  // What a machine last said of one it was unlinked from on purpose: the mark of that, which an introduction must name to undo it.
  // Kept with its link, so a restart here does not forget it.
  const declined = (id, other) => JSON.parse(row(id)?.marks ?? '[]').find((d) => d.id === other)?.mark;
  const refusedHere = (id, over) => { const mark = db.prepare('SELECT declined FROM machine_links WHERE machine_id = ?').get(id)?.declined; return Boolean(mark) && !ids(over).includes(mark); };
  // Whether the pair is a new one.
  function addJoin(a, b) {
    if (a === b || [a, b].includes(self().id)) return false;
    if (db.prepare('SELECT 1 FROM link_joins WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)').get(a, b, b, a)) return false;
    // Unlinked on purpose before, as either end says: this approval is newer than that.
    db.prepare('INSERT INTO link_joins (a, b, over) VALUES (?, ?, ?)').run(a, b, JSON.stringify([declined(a, b), declined(b, a)].filter(Boolean)));
    return true;
  }
  // Linked with each other already, by what either last said.
  const lists = (a, b) => Boolean(seen.get(a)?.members?.some((m) => m.id === b));
  const together = (a, b) => lists(a, b) || lists(b, a);
  // And knowing every removal known here. One that was off may still list a link that a removal it has yet to hear of will end.
  const settled = (a, b) => !behind(b, seen.get(a)?.knows?.get(b));

  // N, told that B expects it: the ordinary request with the secret made for B, and its finish.
  async function join(target, by) {
    const claim = claims.get(claimKey(target.id, by));
    if (!claim || row(target.id) || [...claims.values()].some((c) => c.id === target.id && c.busy)) return;
    claim.busy = true;
    try {
      const asked = await links.start(target.origin, { claimSecret: claim.secret, by, id: target.id, level: target.level });
      if (asked.status === 201) {
        const done = await links.finish(asked.requestId);
        if (done.status !== 200) links.forget(asked.requestId);
      }
    } finally {
      // Used or lost: another try starts with a new secret.
      claims.delete(claimKey(target.id, by));
      if (row(target.id)) poke(active().map((l) => l.machine_id));
    }
  }

  function drop(id) {
    const link = row(id);
    forget(id);
    if (link) void links.unlink(id).catch(() => { /* its next sync here ends it there */ });
  }

  const api = {
    removals, forget, lift, learn,
    // At most this many machines from one introducer in a day, however they come. One that had a link here before is not new.
    crowded: (id, by) => !db.prepare('SELECT 1 FROM machine_links WHERE machine_id = ?').get(id)
      && db.prepare('SELECT count(*) AS n FROM machine_links WHERE introduced_by = ? AND created > ?').get(by, now() - USED_MS).n >= GROUP_MAX,
    // A link with that machine is made now: the removals of it, and of this one, noted here so far are older, whoever tells of them later.
    cover(id) { for (const each of [id, self().id]) { const had = marksOf(each); if (had.some((m) => m.from)) save(each, had.map((m) => (m.from ? { ...m, covered: true } : m))); } },

    send(peer) {
      const id = peer.machine_id, all = active(), link = (machine) => all.find((l) => l.machine_id === machine);
      const pairs = joins().filter((j) => (j.a === id || j.b === id) && link(j.a)?.origin && link(j.b)?.origin);
      return {
        members: all.filter((l) => l.machine_id !== id).map((l) => ({ id: l.machine_id, name: l.name, marks: knows(l.machine_id) })),
        apart: db.prepare("SELECT machine_id AS id FROM machine_links WHERE state = 'unlinked' ORDER BY updated DESC LIMIT ?").all(LIST_MAX).map((l) => l.id),
        declined: db.prepare("SELECT machine_id AS id, declined AS mark FROM machine_links WHERE state = 'unlinked' AND declined IS NOT NULL ORDER BY updated DESC LIMIT ?").all(LIST_MAX),
        removed: removals(id),
        asks: links.requests().map((r) => ({ id: r.id, name: r.name, code: r.code, expires: r.expires, members: r.members })),
        join: pairs.filter((j) => j.a === id).map((j) => ({ id: j.b, origin: link(j.b).origin, level: levelFor(link(j.b)), marks: knows(j.b), ready: j.got ? j.hash : null, over: JSON.parse(j.over), why: whyOf(j) })),
        expect: pairs.filter((j) => j.b === id && j.hash).map((j) => ({ id: j.a, origin: link(j.a).origin, level: levelFor(link(j.a)), marks: knows(j.a), hash: j.hash, over: JSON.parse(j.over) })),
        claims: [...claims.values()].filter((c) => c.by === id && !c.busy).map((c) => ({ id: c.id, hash: c.hash })),
        got: db.prepare('SELECT machine_id AS id, hash FROM link_expected WHERE by = ? AND used = 0').all(id),
        wants: [...(wanted.get(id) ?? [])],
        joining: joins().map((j) => [j.a, j.b]),
      };
    },

    // What a linked machine's sync brought. body undefined: it answered without this, so its P9 is from before groups.
    receive(peer, body) {
      const from = peer.machine_id, before = seen.get(from), mine = self().id;
      if (!row(from)) return; // unlinked while this was on its way: nothing it says counts
      if (body === undefined || body === null || typeof body !== 'object') { seen.set(from, { at: now(), ok: true, old: true }); return; }
      const said = { at: now(), ok: true, old: false, members: people(body.members), knows: new Map(list(body.members).map((m) => [m.id, ids(m.marks)])), apart: ids(body.apart), joining: (Array.isArray(body.joining) ? body.joining : []).slice(0, LIST_MAX).map(ids).filter((pair) => pair.length === 2),
        asks: list(body.asks).filter((r) => matches(NAME, r.name) && matches(/^\d{6}$/, r.code) && Number.isFinite(r.expires)).slice(0, 3)
          .map((r) => ({ id: r.id, name: r.name, code: r.code, expires: r.expires, members: people(r.members) })) };
      seen.set(from, said);
      db.prepare('UPDATE machine_links SET marks = ? WHERE machine_id = ?').run(JSON.stringify(list(body.declined).filter((d) => matches(UUID, d.mark)).map(({ id, mark }) => ({ id, mark }))), from);
      const news = new Set();

      // Removals first: they beat everything else in the same message. What it says of itself is not
      // taken: it would only end its own link here.
      if (learn(from, list(body.removed).filter((r) => r.id !== from))) for (const l of active()) news.add(l.machine_id);
      // Owed until that machine no longer lists the one removed.
      for (const { id, mark } of db.prepare('SELECT machine_id AS id, mark FROM link_owed WHERE peer = ?').all(from)) {
        if (row(id) || !list(body.members).some((m) => m.id === id)) db.prepare('DELETE FROM link_owed WHERE machine_id = ? AND peer = ?').run(id, from);
        // Pushed out by many newer ones this machine had yet to hear of, so nobody would take it: pressed again, above those.
        else if (!knows(id).includes(mark)) { db.prepare('UPDATE link_owed SET mark = ? WHERE machine_id = ?').run(press(id), id); for (const l of active()) news.add(l.machine_id); }
      }
      // Introductions their introducer stopped naming.
      for (const [key, c] of claims) if (!c.busy && now() - c.at > WAIT_MS) claims.delete(key);
      db.prepare('DELETE FROM link_expected WHERE at < CASE used WHEN 0 THEN ? ELSE ? END').run(now() - WAIT_MS, now() - USED_MS);

      // This machine is to join: a claim hash for each, and the request once the other one expects it.
      for (const t of list(body.join).slice(0, GROUP_MAX)) {
        const at = originOf(t.origin);
        if (t.id === mine || !at || !this.sameNet(at) || row(t.id) || refusedHere(t.id, t.over) || behind(t.id, t.marks)) continue;
        let claim = claims.get(claimKey(t.id, from));
        if (!claim) {
          if ([...claims.values()].filter((c) => c.by === from).length >= GROUP_MAX) continue;
          const secret = randomBytes(32).toString('base64url');
          claims.set(claimKey(t.id, from), claim = { id: t.id, by: from, secret, hash: sha(secret), busy: false }); news.add(from);
        }
        claim.at = now();
        claim.why = ['offline', 'old', 'no-address'].includes(t.why) ? t.why : 'linking';
        if (t.ready === claim.hash) {
          const target = { id: t.id, origin: at, level: t.level === 'read' ? 'read' : 'tasks' };
          setImmediate(() => authority.run(undefined, () => join(target, from).catch(() => {})));
        }
      }
      // This machine is to be joined: what it will approve by itself, once.
      for (const t of list(body.expect).slice(0, GROUP_MAX)) {
        const at = originOf(t.origin);
        if (t.id === mine || !at || !this.sameNet(at) || !matches(HEX64, t.hash) || row(t.id) || refusedHere(t.id, t.over) || behind(t.id, t.marks)) continue;
        const kept = db.prepare('SELECT * FROM link_expected WHERE machine_id = ? AND by = ?').get(t.id, from);
        // Waiting already, or used: the same one never works twice.
        if (kept?.hash === t.hash) { db.prepare('UPDATE link_expected SET at = ? WHERE machine_id = ? AND by = ?').run(now(), t.id, from); continue; }
        if (!kept && db.prepare('SELECT count(*) AS n FROM link_expected WHERE by = ?').get(from).n >= GROUP_MAX) continue;
        db.prepare(`INSERT INTO link_expected VALUES (?, ?, ?, ?, ?, 0, ?) ON CONFLICT(machine_id, by) DO UPDATE SET
          at = excluded.at, origin = excluded.origin, hash = excluded.hash, level = excluded.level, used = 0`).run(
          t.id, from, at, t.hash, t.level === 'read' ? 'read' : 'tasks', now());
        news.add(from);
      }
      // Unlinked on purpose since the approval: that introduction is over.
      for (const j of joins()) for (const [end, other] of [[j.a, j.b], [j.b, j.a]]) {
        if (end === from && declined(end, other) && !JSON.parse(j.over).includes(declined(end, other))) db.prepare('DELETE FROM link_joins WHERE a = ? AND b = ?').run(j.a, j.b);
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
      for (const id of ids(body.wants)) if (row(id) && id !== from && !together(from, id) && addJoin(from, id)) { news.add(from); news.add(id); }
      // Done once both say so: one side alone may hold a half whose answer was lost, which its next sync ends.
      for (const j of joins()) if (lists(j.a, j.b) && lists(j.b, j.a) && settled(j.a, j.b) && settled(j.b, j.a)) db.prepare('DELETE FROM link_joins WHERE a = ? AND b = ?').run(j.a, j.b);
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
      const kept = db.prepare('SELECT * FROM link_expected WHERE machine_id = ? AND by = ? AND used = 0 AND at >= ?').get(machineId, String(introducedBy), now() - WAIT_MS);
      if (!kept || kept.hash !== claimHash || kept.origin !== at || !row(kept.by)) return null;
      return db.prepare('UPDATE link_expected SET used = 1 WHERE machine_id = ? AND by = ? AND hash = ? AND used = 0').run(machineId, kept.by, claimHash).changes ? kept : null;
    },

    // A: the user approved N for these machines. Returns what N is told: whom its own machines are to be linked with.
    approved(id, withIds, members) {
      const mine = withIds.filter((each) => row(each)), theirs = members.map((m) => m.id).filter((each) => withIds.includes(each));
      for (const each of mine) addJoin(id, each);
      if (!withIds.length) return null;
      lift([...new Set([id, self().id, ...mine, ...theirs])]);
      return { with: [self().id, ...mine], yours: theirs };
    },
    // Whether one of these was removed here, or that was heard here, at or after that time. An approval given before is over then:
    // its names would undo the removal. Both times are this machine's own.
    removedSince: (named, at) => named.some((id) => (db.prepare('SELECT at FROM link_removed WHERE machine_id = ?').get(id)?.at ?? 0) >= at),
    // N, before it takes A's removals: the same machines, by what A answered.
    agreed(by, named, told) { lift([...new Set([self().id, by, ...ids(told.with), ...ids(told.yours).filter((id) => named.includes(id))])].slice(0, GROUP_MAX)); },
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
      const pressed = new Map(gone.map((each) => [each, press(each)]));
      for (const each of gone) forget(each);
      const calls = gone.map((each) => links.unlink(each, by));
      // After the links ended here, which forgets what was owed about them.
      for (const each of gone) for (const l of active()) db.prepare('INSERT OR REPLACE INTO link_owed VALUES (?, ?, ?)').run(each, l.machine_id, pressed.get(each));
      const told = await Promise.all(calls);
      poke(active().map((l) => l.machine_id));
      return { status: 200, result: 'removed', peerNotified: told.every((r) => r.peerNotified) };
    },

    // A request waiting on a linked machine, answered here.
    asked: (id) => { for (const l of active()) { const ask = seen.get(l.machine_id)?.asks?.find((r) => r.id === id && r.expires > now()); if (ask) return { by: l.machine_id, ask }; } return null; },
    answered(id) { for (const said of seen.values()) if (said.asks) said.asks = said.asks.filter((r) => r.id !== id); },
    // linked: that machine's own list, since an approval there links with those.
    asks: () => active().flatMap((l) => (seen.get(l.machine_id)?.asks ?? []).filter((r) => r.expires > now()).map((r) => ({ ...r, on: l.machine_id, linked: seen.get(l.machine_id).members }))),

    // Pairs that still wait: the ones this machine introduces, and the ones it was introduced to itself. late: the end it waits for.
    joining: () => [...joins().map((j) => ({ a: j.a, b: j.b, why: whyOf(j), late: [j.a, j.b].filter((id) => { const s = seen.get(id); return s && (s.old || !s.ok); }) })),
      ...[...new Map([...claims.values()].map((c) => [c.id, c]))].filter(([id]) => !row(id)).map(([id, c]) => ({ a: self().id, b: id, why: c.why ?? 'linking', late: c.why && c.why !== 'linking' ? [id] : [] }))]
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
    members: () => active().map((l) => ({ id: l.machine_id, name: l.name, online: seen.get(l.machine_id)?.ok !== false, old: Boolean(seen.get(l.machine_id)?.old) })),
    // While something waits, the machines it waits for are asked again.
    tick: () => { poke([...joins().flatMap((j) => [j.a, j.b]), ...claims.values().map((c) => c.by), ...[...wanted].flatMap(([id, set]) => (set.size ? [id] : []))]); },
  };
  return api;
}
