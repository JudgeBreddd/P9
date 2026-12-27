// One approval links a machine with every machine in the group (SECURITY.md § Linked machines). All of it rides on the links'
// own sync, so a machine that was off catches up by itself:
//   1. The approval on A names the machines the new one (N) is to be linked with. A keeps one join per pair.
//   2. N makes a claim secret for each (B), in memory only, and gives A its hash. A hands the hash on to B, and tells N once B has it.
//   3. N sends B the ordinary link request. B approves it by itself only when id, address and claim hash are what A said, once.
//   4. The ordinary finish follows: N and B make their own tokens, and A never sees one.
// A removal is a number per machine id, one higher each time. A link or an introduction made under a lower number loses to
// it, however late it arrives, and no clock is compared. An approval adds the machines its card names to that number (kept): between
// those, a link made under a lower one stays. Two machines that link for the first time take each other's numbers, but not what they
// ended: so each number goes with the highest one that was heard as a removal (ends), and links made under a lower one than that end.
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { tailnetRpId } from '../../packages/protocol/machine.mjs';
import { authority } from './authority.mjs';

export const GROUP_MAX = 16;
const LIST_MAX = 64; // what a list in a sync holds at most, sent and read
const EPOCH_MAX = Number.MAX_SAFE_INTEGER - 1;
const KEPT_MAX = 32; // names one removal number carries: with 64 of them about 80 KB, well under what a sync may hold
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
const epochOf = (value) => (Number.isInteger(value) && value >= 0 && value <= EPOCH_MAX ? value : -1);

// links: machine-links.mjs's own functions this needs. origin(): this machine's address, or null.
export function createLinkGroup({ db, self, origin, originOf, links, now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS link_removed (machine_id TEXT PRIMARY KEY, epoch INTEGER NOT NULL, by TEXT, at INTEGER NOT NULL);
    -- owed: a removal pressed here that this linked machine has not acted on yet. told: the number that
    -- machine gave when the two first linked, or one from it that was cut to the ceiling. Nothing up to it ends a link here.
    CREATE TABLE IF NOT EXISTS link_owed (machine_id TEXT NOT NULL, peer TEXT NOT NULL, PRIMARY KEY (machine_id, peer));
    CREATE TABLE IF NOT EXISTS link_told (machine_id TEXT NOT NULL, by TEXT NOT NULL, value INTEGER NOT NULL, PRIMARY KEY (machine_id, by));
    CREATE TABLE IF NOT EXISTS link_joins (a TEXT NOT NULL, b TEXT NOT NULL, hash TEXT, got INTEGER NOT NULL DEFAULT 0, over TEXT NOT NULL, PRIMARY KEY (a, b));
    CREATE TABLE IF NOT EXISTS link_expected (
      machine_id TEXT NOT NULL, by TEXT NOT NULL, origin TEXT NOT NULL, hash TEXT NOT NULL,
      level TEXT NOT NULL, epoch INTEGER NOT NULL, used INTEGER NOT NULL DEFAULT 0, at INTEGER NOT NULL, PRIMARY KEY (machine_id, by));`);
  if (!db.prepare('PRAGMA table_info(link_removed)').all().some((c) => c.name === 'kept')) db.exec('ALTER TABLE link_removed ADD COLUMN kept TEXT');
  // ends: the highest number heard as a removal. mark: which press made the number, so two with the same number are told apart.
  if (!db.prepare('PRAGMA table_info(link_removed)').all().some((c) => c.name === 'ends')) db.exec('ALTER TABLE link_removed ADD COLUMN ends INTEGER NOT NULL DEFAULT 0; ALTER TABLE link_removed ADD COLUMN mark TEXT; UPDATE link_removed SET ends = epoch');
  const active = () => db.prepare("SELECT * FROM machine_links WHERE state = 'active' ORDER BY created").all();
  const row = (id) => db.prepare("SELECT * FROM machine_links WHERE machine_id = ? AND state = 'active'").get(id);
  const entry = (id) => db.prepare('SELECT epoch, ends, mark FROM link_removed WHERE machine_id = ?').get(id) ?? { epoch: 0, ends: 0, mark: null };
  const epoch = (id) => entry(id).epoch;
  // at: when a removal was pressed or heard here. A number alone leaves it as it was.
  const setEpoch = (id, { epoch: value, ends, mark = null, by = null, kept = [], removal = true }) => {
    db.prepare(`INSERT INTO link_removed (machine_id, epoch, ends, mark, by, at, kept) VALUES (?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(machine_id) DO UPDATE SET epoch = excluded.epoch, ends = excluded.ends, mark = excluded.mark, at = max(at, excluded.at), kept = excluded.kept`)
      .run(id, value, ends, mark, by, removal ? now() : 0, kept.length ? JSON.stringify(kept) : null);
    stays(id, kept);
  };
  const removeAt = (id, value, by = null) => setEpoch(id, { epoch: value, ends: value, mark: randomUUID(), by });
  // An approval named this machine and that one for each other: their link goes on under the number held now.
  const stays = (id, named) => { if (named.includes(self().id)) db.prepare("UPDATE machine_links SET epoch = max(epoch, ?) WHERE machine_id = ? AND state = 'active'").run(epoch(id), id); };
  // Names added to the number this machine holds. Another machine's go last, so machines that are full never send each other the
  // rest. An approval's go first: what the user just pressed never falls off the end.
  function keep(id, named, first = false) {
    const had = JSON.parse(db.prepare('SELECT kept FROM link_removed WHERE machine_id = ?').get(id)?.kept ?? '[]');
    const all = [...new Set(first ? [...named, ...had] : [...had, ...named])].slice(0, KEPT_MAX);
    stays(id, all);
    return all.some((each) => !had.includes(each)) && db.prepare('UPDATE link_removed SET kept = ? WHERE machine_id = ?').run(JSON.stringify(all), id).changes > 0;
  }
  // The user approved these for one another: a removal from before that, wherever it is still heard, ends no link between them.
  function lift(named) {
    for (const id of named) {
      keep(id, named, true);
      for (const peer of named) db.prepare('DELETE FROM link_owed WHERE machine_id = ? AND peer = ?').run(id, peer);
    }
  }
  // Never more than the other machine reads: what this one is still owed, then the ones that were linked here, newest first.
  const removals = (peer) => db.prepare(`SELECT machine_id AS id, epoch, ends, mark, kept FROM link_removed
    ORDER BY machine_id IN (SELECT machine_id FROM link_owed WHERE peer = ?) DESC, machine_id IN (SELECT machine_id FROM machine_links) DESC, at DESC, rowid DESC LIMIT ${LIST_MAX}`)
    .all(peer ?? null).map(({ kept, ...r }) => (kept ? { ...r, kept: JSON.parse(kept) } : r));
  // Taken at once, so machines never stay apart on it, but never above this clock's seconds: real ones are small, and one
  // pushed as high as it goes can still rise a second later. The clock is only this ceiling; it is never compared.
  const near = (id, value) => Math.min(value, Math.max(epoch(id), Math.floor(now() / 1000)));
  // The number an introduction is kept under. One above the ceiling was pushed there: cutting it here would give each machine
  // its own number, and the highest would end the others' new links.
  const under = (id, value) => (epochOf(value) > near(id, epochOf(value)) ? epoch(id) : epochOf(value));
  const known = (id) => id === self().id || Boolean(db.prepare('SELECT 1 FROM machine_links WHERE machine_id = ?').get(id));
  // The number that machine gave for this one at their first link, or one that was cut (learn).
  const toldBy = (id, by) => db.prepare('SELECT value FROM link_told WHERE machine_id = ? AND by = ?').get(id, by)?.value ?? -1;
  const note = (id, by, value) => db.prepare('INSERT INTO link_told VALUES (?, ?, ?) ON CONFLICT(machine_id, by) DO UPDATE SET value = max(value, excluded.value)').run(id, by, value);
  const roomFrom = (by) => db.prepare('SELECT count(*) AS n FROM link_removed WHERE by = ? AND machine_id <> ? AND machine_id NOT IN (SELECT machine_id FROM machine_links)').get(by, self().id).n < UNKNOWN_MAX;
  // The numbers another machine holds. A link made under a lower number than one heard as a removal ends, whichever way the news
  // came, unless the number names this machine: then the link goes on under it, and as after linking again, Full doesn't come
  // back by itself.
  // first: the two are only now being linked, so that machine's removals are from before that. Its numbers are taken, so a later
  // removal on either side goes above them, but they end nothing, here or on the machines this one tells.
  function learn(from, removed, first = false) {
    let news = false;
    for (const { id, epoch: given, ends: gone = given, mark, kept: names } of list(removed)) {
      const value = epochOf(given), mine = entry(id), kept = ids(names).slice(0, KEPT_MAX), said = matches(UUID, mark) ? mark : null;
      // Names go with the press they were approved after: on another removal with the same number they would keep what it ends.
      const same = value === mine.epoch && (!said || !mine.mark || said === mine.mark);
      if (same && keep(id, kept)) news = true;
      const passed = toldBy(id, from);
      if (value <= Math.max(0, passed) || (id !== from && !known(id) && mine.epoch === 0 && !roomFrom(from))) continue;
      // One cut to the ceiling counts once: clocks that differ must not end a newer link again at each sync.
      const taken = near(id, value), isCut = taken < value;
      const heard = first || epochOf(gone) <= passed ? 0 : Math.min(epochOf(gone), taken), removal = heard > mine.ends;
      const higher = taken > mine.epoch, meant = id === self().id || kept.includes(self().id);
      if (first || (isCut && (removal || higher))) note(id, from, value);
      if (!removal && !higher) continue;
      // A removal by a machine that did not know the number held here, or one pressed here that this machine has yet to hear of:
      // others may hold that number for an older removal, and would take this for the same. So it goes above both.
      const crossed = removal ? !meant && heard <= mine.epoch && !same
        : !first && Boolean(db.prepare('SELECT 1 FROM link_owed WHERE machine_id = ? AND peer = ?').get(id, from));
      if (crossed) {
        const above = near(id, Math.max(mine.epoch, taken) + 1);
        if (above <= mine.epoch) continue; // at the ceiling: a second later it can rise
        removeAt(id, above, from);
        if (row(id)) drop(id);
        news = true;
        continue;
      }
      const link = row(id), ends = removal && !meant && link && link.epoch < heard;
      if (removal && meant && link && link.epoch < heard) db.prepare("UPDATE machine_links SET level = CASE level WHEN 'read' THEN 'read' ELSE 'tasks' END WHERE machine_id = ?").run(id);
      if (higher) setEpoch(id, { epoch: taken, ends: removal ? heard : mine.ends, mark: said, by: from, kept, removal });
      else db.prepare('UPDATE link_removed SET ends = ?, at = ? WHERE machine_id = ?').run(heard, now(), id);
      if (ends) drop(id);
      if (ends || !isCut) news = true; // one held at the ceiling is not worth a round to everyone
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

  const forget = (id) => {
    for (const [key, c] of claims) if (c.id === id || c.by === id) claims.delete(key);
    wanted.delete(id); seen.delete(id);
    for (const set of wanted.values()) set.delete(id);
    db.prepare('DELETE FROM link_joins WHERE a = ? OR b = ?').run(id, id);
    // A used one stays, so it still counts toward its introducer's limit.
    db.prepare('DELETE FROM link_expected WHERE (machine_id = ? AND used = 0) OR by = ?').run(id, id);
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
  // And under the number held here. One that was off may still list a link that a removal it has yet to hear of will end.
  const settled = (a, b) => (seen.get(a)?.numbers?.get(b) ?? -1) >= epoch(b);

  // N, told that B expects it: the ordinary request with the secret made for B, and its finish.
  async function join(target, by) {
    const claim = claims.get(claimKey(target.id, by));
    if (!claim || row(target.id) || [...claims.values()].some((c) => c.id === target.id && c.busy)) return;
    claim.busy = true;
    try {
      const asked = await links.start(target.origin, { claimSecret: claim.secret, by, id: target.id, level: target.level, epoch: target.epoch });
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
    epoch, removals, forget, lift,
    // Also called before a link is made, so the new link's own number is right from the start.
    learn,
    // At most this many machines from one introducer in a day, however they come. One that had a link here before is not new.
    crowded: (id, by) => !db.prepare('SELECT 1 FROM machine_links WHERE machine_id = ?').get(id)
      && db.prepare('SELECT count(*) AS n FROM machine_links WHERE introduced_by = ? AND created > ?').get(by, now() - USED_MS).n >= GROUP_MAX,
    // An introduction made under a higher number than this machine knew: from here on it knows it too.
    raise(id, value, by) { if (near(id, value) > epoch(id)) setEpoch(id, { epoch: near(id, value), ends: entry(id).ends, by, removal: false }); },

    send(peer) {
      const id = peer.machine_id, all = active(), link = (machine) => all.find((l) => l.machine_id === machine);
      // As high as the one that machine told of, or it would refuse the introduction.
      const number = (machine) => Math.max(epoch(machine), toldBy(machine, id));
      const pairs = joins().filter((j) => (j.a === id || j.b === id) && link(j.a)?.origin && link(j.b)?.origin);
      return {
        members: all.filter((l) => l.machine_id !== id).map((l) => ({ id: l.machine_id, name: l.name, epoch: number(l.machine_id) })),
        apart: db.prepare("SELECT machine_id AS id FROM machine_links WHERE state = 'unlinked' ORDER BY updated DESC LIMIT ?").all(LIST_MAX).map((l) => l.id),
        declined: db.prepare("SELECT machine_id AS id, declined AS mark FROM machine_links WHERE state = 'unlinked' AND declined IS NOT NULL ORDER BY updated DESC LIMIT ?").all(LIST_MAX),
        removed: removals(id),
        asks: links.requests().map((r) => ({ id: r.id, name: r.name, code: r.code, expires: r.expires, members: r.members })),
        join: pairs.filter((j) => j.a === id).map((j) => ({ id: j.b, origin: link(j.b).origin, level: levelFor(link(j.b)), epoch: number(j.b), ready: j.got ? j.hash : null, over: JSON.parse(j.over), why: whyOf(j) })),
        expect: pairs.filter((j) => j.b === id && j.hash).map((j) => ({ id: j.a, origin: link(j.a).origin, level: levelFor(link(j.a)), epoch: number(j.a), hash: j.hash, over: JSON.parse(j.over) })),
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
      const said = { at: now(), ok: true, old: false, members: people(body.members), numbers: new Map(list(body.members).map((m) => [m.id, epochOf(m.epoch)])), apart: ids(body.apart), joining: (Array.isArray(body.joining) ? body.joining : []).slice(0, LIST_MAX).map(ids).filter((pair) => pair.length === 2),
        asks: list(body.asks).filter((r) => matches(NAME, r.name) && matches(/^\d{6}$/, r.code) && Number.isFinite(r.expires)).slice(0, 3)
          .map((r) => ({ id: r.id, name: r.name, code: r.code, expires: r.expires, members: people(r.members) })) };
      seen.set(from, said);
      db.prepare('UPDATE machine_links SET marks = ? WHERE machine_id = ?').run(JSON.stringify(list(body.declined).filter((d) => matches(UUID, d.mark)).map(({ id, mark }) => ({ id, mark }))), from);
      const news = new Set();

      // Removals first: they beat everything else in the same message. Its own number is not taken from the machine itself: it
      // would only end its own link here.
      if (learn(from, list(body.removed).filter((r) => r.id !== from))) for (const l of active()) news.add(l.machine_id);
      // A removal pressed here while this machine was behind carries a number the others may hold already. Until that machine
      // no longer lists the one removed, this one goes above its number.
      for (const { id } of db.prepare('SELECT machine_id AS id FROM link_owed WHERE peer = ?').all(from)) {
        const there = list(body.members).find((m) => m.id === id);
        if (!there || row(id)) { db.prepare('DELETE FROM link_owed WHERE machine_id = ? AND peer = ?').run(id, from); continue; }
        const above = near(id, epochOf(there.epoch) + 1);
        if (above > epoch(id)) { removeAt(id, above); news.add(from); }
      }
      // Introductions their introducer stopped naming.
      for (const [key, c] of claims) if (!c.busy && now() - c.at > WAIT_MS) claims.delete(key);
      db.prepare('DELETE FROM link_expected WHERE at < CASE used WHEN 0 THEN ? ELSE ? END').run(now() - WAIT_MS, now() - USED_MS);

      // This machine is to join: a claim hash for each, and the request once the other one expects it.
      for (const t of list(body.join).slice(0, GROUP_MAX)) {
        const at = originOf(t.origin);
        if (t.id === mine || !at || !this.sameNet(at) || row(t.id) || refusedHere(t.id, t.over) || !(epochOf(t.epoch) >= epoch(t.id))) continue;
        let claim = claims.get(claimKey(t.id, from));
        if (!claim) {
          if ([...claims.values()].filter((c) => c.by === from).length >= GROUP_MAX) continue;
          const secret = randomBytes(32).toString('base64url');
          claims.set(claimKey(t.id, from), claim = { id: t.id, by: from, secret, hash: sha(secret), busy: false }); news.add(from);
        }
        claim.at = now();
        claim.why = ['offline', 'old', 'no-address'].includes(t.why) ? t.why : 'linking';
        if (t.ready === claim.hash) {
          const target = { id: t.id, origin: at, level: t.level === 'read' ? 'read' : 'tasks', epoch: under(t.id, t.epoch) };
          setImmediate(() => authority.run(undefined, () => join(target, from).catch(() => {})));
        }
      }
      // This machine is to be joined: what it will approve by itself, once.
      for (const t of list(body.expect).slice(0, GROUP_MAX)) {
        const at = originOf(t.origin);
        if (t.id === mine || !at || !this.sameNet(at) || !matches(HEX64, t.hash) || row(t.id) || refusedHere(t.id, t.over) || !(epochOf(t.epoch) >= epoch(t.id))) continue;
        const kept = db.prepare('SELECT * FROM link_expected WHERE machine_id = ? AND by = ?').get(t.id, from);
        // Waiting already, or used: the same one never works twice.
        if (kept?.hash === t.hash) { db.prepare('UPDATE link_expected SET at = ? WHERE machine_id = ? AND by = ?').run(now(), t.id, from); continue; }
        if (!kept && db.prepare('SELECT count(*) AS n FROM link_expected WHERE by = ?').get(from).n >= GROUP_MAX) continue;
        db.prepare(`INSERT INTO link_expected VALUES (?, ?, ?, ?, ?, ?, 0, ?) ON CONFLICT(machine_id, by) DO UPDATE SET
          at = excluded.at, origin = excluded.origin, hash = excluded.hash, level = excluded.level, epoch = excluded.epoch, used = 0`).run(
          t.id, from, at, t.hash, t.level === 'read' ? 'read' : 'tasks', under(t.id, t.epoch), now());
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
      if (!kept || kept.hash !== claimHash || kept.origin !== at || !row(kept.by) || kept.epoch < epoch(machineId)) return null;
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
      for (const each of gone) { removeAt(each, Math.min(epoch(each) + 1, EPOCH_MAX)); forget(each); }
      const calls = gone.map((each) => links.unlink(each, by));
      // After the links ended here, which forgets what was owed about them.
      for (const each of gone) for (const l of active()) db.prepare('INSERT OR IGNORE INTO link_owed VALUES (?, ?)').run(each, l.machine_id);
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
