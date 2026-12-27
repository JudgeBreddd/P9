// One approval links a machine with every machine in the group (SECURITY.md § Linked machines). All of it rides on the links'
// own sync, so a machine that was off catches up by itself:
//   1. The approval on A names the machines the new one (N) is to be linked with. A keeps one join per pair.
//   2. N makes a claim secret for each (B), in memory only, and gives A its hash. A hands the hash on to B, and tells N once B has it.
//   3. N sends B the ordinary link request. B approves it by itself only when id, address and claim hash are what A said, once.
//   4. The ordinary finish follows: N and B make their own tokens, and A never sees one.
// Each removal is a random mark, kept per machine id. Machines merge the marks they hold, so an unknown one is a new removal and
// ends the link here, however late it comes; no clock is compared. An approval adds the machines its card names to the marks
// known then (kept): between those the link goes on. What a machine tells at a first link is from before that: it is only noted,
// and counts once another machine tells of it, or once a link made knowing it covers it. An introduction names the marks its
// introducer knows, never one only noted there. It loses to any other, and the link it makes covers only those it named.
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
    CREATE TABLE IF NOT EXISTS link_joins (a TEXT NOT NULL, b TEXT NOT NULL, hash TEXT, got INTEGER NOT NULL DEFAULT 0, over TEXT NOT NULL, marks TEXT NOT NULL, via TEXT, PRIMARY KEY (a, b));
    CREATE TABLE IF NOT EXISTS link_expected (
      machine_id TEXT NOT NULL, by TEXT NOT NULL, origin TEXT NOT NULL, hash TEXT NOT NULL,
      level TEXT NOT NULL, used INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, marks TEXT NOT NULL, PRIMARY KEY (machine_id, by));`);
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
  // First of all the ones that machine told of and that found no room here: it has to see why, to press them again.
  // At a link (linking) the noted ones too, and no names. Else a noted one goes only with an approval's names, still as noted:
  // the machines it names must have those names before the removal itself reaches them.
  const skipped = new Map(); // linked machine id -> the machines it last told a removal of that found no room here
  function removals(peer, linking = false) {
    const out = [];
    let size = 0;
    for (const { id, marks } of db.prepare(`SELECT machine_id AS id, marks FROM link_removed
      ORDER BY machine_id IN (SELECT value FROM json_each(?)) DESC, machine_id IN (SELECT machine_id FROM link_owed WHERE peer = ?) DESC, machine_id IN (SELECT machine_id FROM machine_links) DESC, at DESC, rowid DESC`).iterate(JSON.stringify([...(skipped.get(peer) ?? [])]), peer ?? null)) {
      const each = { id, marks: JSON.parse(marks).filter((m) => linking || !m.from || m.kept.length).map(({ mark, order, kept, from }) => ({ mark, order, ...(kept.length && !linking ? { kept, ...(from ? { noted: true } : {}) } : {}) })) };
      if (!each.marks.length) continue;
      const more = JSON.stringify(each).length;
      if (size + more > REMOVED_BYTES) continue; // a smaller one after it may still fit
      size += more;
      if (out.push(each) === LIST_MAX) break;
    }
    return out;
  }
  const knows = (id) => marksOf(id).map((m) => m.mark);
  // The marks an introduction of that machine to the other one names: those known here, those an approval named both for, and
  // those already noted here when the user approved this very pair.
  const vouched = (id, other, j) => marksOf(id).filter((m) => !m.from || m.covered || (m.kept.includes(id) && m.kept.includes(other)) || JSON.parse(j.marks).includes(m.mark)).map((m) => m.mark);
  // Whether what another machine says of one leaves out a removal known here: it is from before that, and loses.
  const behind = (id, marks) => marksOf(id).some((m) => !m.from && !ids(marks).includes(m.mark));
  const known = (id) => id === self().id || Boolean(db.prepare('SELECT 1 FROM machine_links WHERE machine_id = ?').get(id));
  const roomFrom = (by) => db.prepare('SELECT count(*) AS n FROM link_removed WHERE by = ? AND machine_id <> ? AND machine_id NOT IN (SELECT machine_id FROM machine_links)').get(by, self().id).n < UNKNOWN_MAX;
  // The removals another machine holds. One not known here ends the link, whichever way the news came, unless it names this
  // machine: then the link goes on, and as after linking again, Full doesn't come back by itself.
  // first: the two are only now being linked, so these are from before that. They are noted and end nothing. Names never come
  // that way: a removed machine could add some to its own removal.
  function learn(from, removed, first = false) {
    let news = false;
    skipped.delete(from);
    for (const { id, marks: given } of list(removed)) {
      for (const { mark, order, kept: names, noted } of (Array.isArray(given) ? given : []).slice(0, 2 * MARKS_MAX).filter((m) => matches(UUID, m?.mark))) {
        // Real orders are small. One far above this clock was made up, to push the real ones out.
        if (!Number.isInteger(order) || order < 1 || order > now() / 1000 + 600) continue;
        const had = marksOf(id), mine = had.find((m) => m.mark === mark), rest = had.filter((m) => m !== mine), kept = named(mine?.kept ?? [], first ? [] : ids(names));
        const quiet = first || noted === true;
        if (mine && (!mine.from || noted === true || mine.from.includes(from))) { if (kept.length > mine.kept.length) { save(id, had.map((m) => (m === mine ? { ...m, kept } : m))); news = true; } continue; }
        if (quiet && !first && !kept.length) continue;
        if (!had.length && id !== from && !known(id) && !roomFrom(from)) continue;
        const next = { mark, order: mine?.order ?? order, kept, ...(quiet ? { from: [...(mine?.from ?? []), ...(first ? [from] : [])].slice(-GROUP_MAX) } : {}), ...(quiet && mine?.covered ? { covered: true } : {}) };
        const all = fit([...rest, next]);
        if (!all.includes(next)) { if (!quiet) skipped.set(from, (skipped.get(from) ?? new Set()).add(id)); continue; } // older than all that are kept
        // The link here was made knowing it: from here on it is only passed on.
        const ends = !quiet && !mine?.covered;
        save(id, all, { by: from, at: ends ? now() : 0 });
        if (first) continue;
        news = true;
        if (!ends || id === self().id) continue;
        // What still waits to link it with a machine these names leave out is from before the removal.
        if (kept.includes(self().id)) for (const j of joins()) if ([j.a, j.b].includes(id) && !kept.includes(j.a === id ? j.b : j.a)) endJoin(j);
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

  // Pairs with a machine this one was itself to be introduced to by that one, and never was: nobody else will.
  const stranded = (via) => joins().filter((j) => j.via === via && !(row(j.a) && row(j.b)));
  const endJoin = (j) => db.prepare('DELETE FROM link_joins WHERE a = ? AND b = ?').run(j.a, j.b);
  // What waits to link that machine with another.
  const over = (id) => {
    for (const [key, c] of claims) if (c.id === id || c.by === id) claims.delete(key);
    wanted.delete(id);
    for (const set of wanted.values()) set.delete(id);
    db.prepare('DELETE FROM link_joins WHERE a = ? OR b = ?').run(id, id);
    for (const j of stranded(id)) endJoin(j);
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
  // More than 20 rounds with one machine in 20 seconds: a second between them from there. Counted per machine, not per run of
  // rounds: two machines can keep asking for each other's next one.
  const rounds = new Map(); // machine id -> { at, n }
  function often(id) {
    const had = rounds.get(id);
    if (had && Date.now() - had.at < 20_000) return ++had.n > 20;
    rounds.set(id, { at: Date.now(), n: 1 });
    return false;
  }
  function poke(ids) {
    for (const id of new Set(ids)) {
      if (poking.has(id)) { poking.set(id, true); continue; }
      poking.set(id, false);
      setImmediate(() => authority.run(undefined, async () => {
        try { do { if (often(id)) await new Promise((r) => setTimeout(r, 1000).unref()); poking.set(id, false); const link = row(id); if (link) await links.sync(link); } while (poking.get(id)); } catch { /* the next round tries again */ } finally { poking.delete(id); }
      }));
    }
  }

  // What a machine last said of one it was unlinked from on purpose: the mark of that, which an introduction must name to undo it.
  // Kept with its link, so a restart here does not forget it.
  const declined = (id, other) => JSON.parse(row(id)?.marks ?? '[]').find((d) => d.id === other)?.mark;
  const refusedHere = (id, over) => { const mark = db.prepare('SELECT declined FROM machine_links WHERE machine_id = ?').get(id)?.declined; return Boolean(mark) && !ids(over).includes(mark); };
  // Whether the pair is a new one. marks: the removals the approval or press knew of, all that is held here when it was here
  // (pressed). One that was waiting already takes that over.
  function addJoin(a, b, { marks: known = [...knows(a), ...knows(b)], pressed = true, via = null } = {}) {
    if (a === b || [a, b].includes(self().id)) return false;
    const marks = JSON.stringify(known);
    // Unlinked on purpose before, as either end says: this approval is newer than that.
    const over = JSON.stringify([declined(a, b), declined(b, a)].filter(Boolean));
    const waits = db.prepare('SELECT a, b FROM link_joins WHERE (a = ? AND b = ?) OR (a = ? AND b = ?)').get(a, b, b, a);
    if (waits) { if (pressed) db.prepare('UPDATE link_joins SET over = ?, marks = ? WHERE a = ? AND b = ?').run(over, marks, waits.a, waits.b); return false; }
    db.prepare('INSERT INTO link_joins (a, b, over, marks, via) VALUES (?, ?, ?, ?, ?)').run(a, b, over, marks, via);
    return true;
  }
  // Whether the other machine is done with this one: it unlinked it on purpose, or a removal of it held here does not name that
  // one. What this one asks for itself can't undo that. An approval, or a press on another machine, can.
  const stale = new Map(); // a press skipped because its machine had yet to hear of a removal of the other one -> when. It is refused for 10 minutes
  const barred = (id, other) => now() - (stale.get(claimKey(other, id)) ?? 0) < WAIT_MS || Boolean(declined(other, id)) || marksOf(id).some((m) => !m.kept.includes(other));
  // Linked with each other already, by what either last said.
  const lists = (a, b) => Boolean(seen.get(a)?.members?.some((m) => m.id === b));
  const together = (a, b) => lists(a, b) || lists(b, a);
  // And holding every removal this machine passes on. One that was off may still list a link that a removal it has yet to hear
  // of will end.
  const settled = (a, b) => marksOf(b).every((m) => (m.from && !(m.covered && m.kept.length)) || seen.get(a)?.knows?.get(b)?.includes(m.mark));

  // N, told that B expects it: the ordinary request with the secret made for B, and its finish.
  async function join(target, by) {
    const claim = claims.get(claimKey(target.id, by));
    if (!claim || row(target.id) || [...claims.values()].some((c) => c.id === target.id && c.busy)) return;
    claim.busy = true;
    try {
      const asked = await links.start(target.origin, { claimSecret: claim.secret, by, id: target.id, level: target.level, marks: target.marks });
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
    // A link with that machine is made now: the removals of it noted here so far are older, whoever tells of them later. An
    // introduction speaks only for the ones it named. One of this machine itself ends nothing here.
    cover(id, named = null) {
      for (const each of [id, self().id]) {
        const had = marksOf(each), older = (m) => m.from && (named === null || each !== id || named.includes(m.mark));
        if (had.some(older)) save(each, had.map((m) => (older(m) ? { ...m, covered: true } : m)));
      }
    },

    send(peer) {
      const id = peer.machine_id, all = active(), link = (machine) => all.find((l) => l.machine_id === machine);
      const pairs = joins().filter((j) => (j.a === id || j.b === id) && link(j.a)?.origin && link(j.b)?.origin);
      return {
        members: all.filter((l) => l.machine_id !== id).map((l) => ({ id: l.machine_id, name: l.name, marks: knows(l.machine_id) })),
        apart: db.prepare("SELECT machine_id AS id FROM machine_links WHERE state = 'unlinked' ORDER BY updated DESC LIMIT ?").all(LIST_MAX).map((l) => l.id),
        declined: db.prepare("SELECT machine_id AS id, declined AS mark FROM machine_links WHERE state = 'unlinked' AND declined IS NOT NULL ORDER BY updated DESC LIMIT ?").all(LIST_MAX),
        removed: removals(id),
        asks: links.requests().map((r) => ({ id: r.id, name: r.name, code: r.code, expires: r.expires, members: r.members })),
        join: pairs.filter((j) => j.a === id).map((j) => ({ id: j.b, origin: link(j.b).origin, level: levelFor(link(j.b)), marks: vouched(j.b, j.a, j), ready: j.got ? j.hash : null, over: JSON.parse(j.over), why: whyOf(j) })),
        expect: pairs.filter((j) => j.b === id && j.hash).map((j) => ({ id: j.a, origin: link(j.a).origin, level: levelFor(link(j.a)), marks: vouched(j.a, j.b, j), hash: j.hash, over: JSON.parse(j.over) })),
        claims: [...claims.values()].filter((c) => c.by === id && !c.busy).map((c) => ({ id: c.id, hash: c.hash })),
        got: db.prepare('SELECT machine_id AS id, hash FROM link_expected WHERE by = ? AND used = 0').all(id),
        wants: [...(wanted.get(id) ?? [])].map((each) => ({ id: each, marks: knows(each) })),
        barred: all.filter((l) => l.machine_id !== id && barred(id, l.machine_id)).map((l) => l.machine_id),
        joining: joins().map((j) => [j.a, j.b]),
      };
    },

    // What a linked machine's sync brought. body undefined: it answered without this, so its P9 is from before groups.
    receive(peer, body) {
      const from = peer.machine_id, before = seen.get(from), mine = self().id;
      if (!row(from)) return; // unlinked while this was on its way: nothing it says counts
      if (body === undefined || body === null || typeof body !== 'object') { seen.set(from, { at: now(), ok: true, old: true }); return; }
      const said = { at: now(), ok: true, old: false, members: people(body.members), knows: new Map(list(body.members).map((m) => [m.id, ids(m.marks)])), apart: ids(body.apart), barred: ids(body.barred), joining: (Array.isArray(body.joining) ? body.joining : []).slice(0, LIST_MAX).map(ids).filter((pair) => pair.length === 2),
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
        const done = () => db.prepare('DELETE FROM link_owed WHERE machine_id = ? AND peer = ?').run(id, from);
        if (row(id)) done();
        // Pushed out by many newer ones this machine had yet to hear of, so nobody would take it: pressed again, above those.
        // Also when that machine does not list it: it passes this on to others that may.
        else if (!knows(id).includes(mark)) { db.prepare('UPDATE link_owed SET mark = ? WHERE machine_id = ?').run(press(id), id); for (const l of active()) news.add(l.machine_id); }
        else if (!list(body.members).some((m) => m.id === id)) done();
      }
      // Introductions their introducer stopped naming.
      for (const [key, c] of claims) if (!c.busy && now() - c.at > WAIT_MS) claims.delete(key);
      const naming = (id) => claims.has(claimKey(id, from)) || said.joining.some((pair) => pair.includes(mine) && pair.includes(id));
      for (const j of stranded(from)) if (![j.a, j.b].every((id) => row(id) || naming(id))) endJoin(j);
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
          const target = { id: t.id, origin: at, level: t.level === 'read' ? 'read' : 'tasks', marks: ids(t.marks) };
          setImmediate(() => authority.run(undefined, () => join(target, from).catch(() => {})));
        }
      }
      // This machine is to be joined: what it will approve by itself, once.
      for (const t of list(body.expect).slice(0, GROUP_MAX)) {
        const at = originOf(t.origin);
        if (t.id === mine || !at || !this.sameNet(at) || !matches(HEX64, t.hash) || row(t.id) || refusedHere(t.id, t.over) || behind(t.id, t.marks)) continue;
        const kept = db.prepare('SELECT * FROM link_expected WHERE machine_id = ? AND by = ?').get(t.id, from);
        // Waiting already, or used: the same one never works twice.
        if (kept?.hash === t.hash) { db.prepare('UPDATE link_expected SET at = ?, marks = ? WHERE machine_id = ? AND by = ?').run(now(), JSON.stringify(ids(t.marks)), t.id, from); continue; }
        if (!kept && db.prepare('SELECT count(*) AS n FROM link_expected WHERE by = ?').get(from).n >= GROUP_MAX) continue;
        db.prepare(`INSERT INTO link_expected VALUES (?, ?, ?, ?, ?, 0, ?, ?) ON CONFLICT(machine_id, by) DO UPDATE SET
          at = excluded.at, origin = excluded.origin, hash = excluded.hash, level = excluded.level, marks = excluded.marks, used = 0`).run(
          t.id, from, at, t.hash, t.level === 'read' ? 'read' : 'tasks', now(), JSON.stringify(ids(t.marks)));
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
      for (const c of list(body.got).filter((g) => matches(HEX64, g.hash))) {
        if (db.prepare('UPDATE link_joins SET got = 1 WHERE a = ? AND b = ? AND hash = ? AND got = 0').run(c.id, from, c.hash).changes) news.add(c.id);
      }
      // Link them, pressed on that machine: only pairs with itself in them, and it speaks only for itself. It names the removals
      // of the other one it knows; one it has yet to hear of is newer than the press.
      for (const { id, marks } of list(body.wants)) {
        if (!row(id) || id === from || together(from, id) || barred(from, id)) continue;
        if (behind(id, marks)) { stale.set(claimKey(id, from), now()); continue; } // that machine hears so, and drops the press
        if (addJoin(from, id, { marks: [...knows(from), ...knows(id).filter((mark) => ids(marks).includes(mark))], pressed: false })) { news.add(from); news.add(id); }
      }
      for (const id of said.barred) wanted.get(from)?.delete(id);
      // Done once both say so: one side alone may hold a half whose answer was lost, which its next sync ends.
      for (const j of joins()) if (lists(j.a, j.b) && lists(j.b, j.a) && settled(j.a, j.b) && settled(j.b, j.a)) endJoin(j);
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
    agreed(by, named, told) {
      // The card named these, so an unlink pressed here before is undone, though the machine that approved had not heard of it.
      for (const id of ids(told.with)) db.prepare("UPDATE machine_links SET declined = NULL WHERE machine_id = ? AND state = 'unlinked'").run(id);
      lift([...new Set([self().id, by, ...ids(told.with), ...ids(told.yours).filter((id) => named.includes(id))])].slice(0, GROUP_MAX));
    },
    // N: its own machines and A's group become one. Only machines this one named in its request.
    merge(by, named, told) {
      const mine = ids(told?.yours).filter((id) => named.includes(id) && row(id));
      for (const id of mine) for (const other of ids(told?.with).slice(0, GROUP_MAX)) if (other !== id) addJoin(id, other, { via: by });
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
          const both = active().filter((l) => seen.get(l.machine_id)?.ok && seen.get(l.machine_id).members?.some((m) => m.id === far));
          const through = both.find((l) => !seen.get(l.machine_id).barred.includes(far));
          if (!through) return both.length ? { status: 409, error: 'removed-there' } : { status: 503, error: 'machine-offline' };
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
      for (const l of all) for (const m of seen.get(l.machine_id)?.members ?? []) if (m.id !== mine.id && !row(m.id) && !ended.has(m.id) && !seen.get(l.machine_id).barred.includes(m.id)) add({ id: mine.id, name: mine.name }, m);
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
