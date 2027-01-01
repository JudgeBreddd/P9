// One press updates every linked machine (SECURITY.md § Linked machines, Updates). The press is kept as an approval, one row
// a product: which versions were the newest then (Stable's and Nightly's), when and on which machine. It names no command,
// address or file. Each machine acts on the approval by itself: it picks the version for its own channel, checks that it is
// a published release newer than its own, and downloads it. An approval goes along with the link's sync, so a machine that
// was off catches up when it is back.
// P9 has an order, kept by the machine that was pressed (the press below):
//   first:   one other machine, which gets the approval held: it acts on it and passes it to nobody.
//   rest:    the first answers on the new version, so the approval is let go and all others act at the same time.
//   self:    those that were on are done or gave up, so this machine updates, last.
//   stopped: the first failed or went back. The approval stays held, so nothing else is touched.
// A version counts for a machine only if its release has a file for that system and chip. Each machine says which file it
// needs, so the pressed one can tell too. One with no file has nothing to do, and says `current`: an older P9 that was
// pressed would wait for a state it does not know.
// The press is in the database, so the order goes on after this machine's own restart. Agent programs have no order.
import { newer, RELEASE_FILES } from './update.mjs';

const DAY = 86_400_000, GONE_MS = 15 * 60_000, FRESH_MS = 20_000, ASKED_MS = 3 * 60_000, AGAIN_MS = 2 * 60_000;
// How long a machine that was told to go may stay in one state before it is no longer waited for: past what the work itself may take.
export const LIMIT = { waiting: 10 * 60_000, downloading: 65 * 60_000, building: 60 * 60_000, restarting: 30 * 60_000, 'waiting-turns': 130 * 60_000 };
const TURN = new Set(['self', 'done']); // the press's phases in which the pressed machine itself may update
const PROGRAM_MS = 15 * 60_000, FILES_MS = 60_000; // an agent program's update (its command has 9 minutes, deps.mjs), and a read of P9's own small files
const VERSION = /^\d{1,6}\.\d{1,6}\.\d{1,6}(?:-[0-9A-Za-z.-]{1,40})?$/, BY = /^[\w-]{1,64}$/, FILE = /^(?:none|(?:mac|windows|linux)-[a-z0-9]{1,12})$/, CODE = /^[a-z][a-z0-9-]{0,59}$/;
// A machine's state for one product. busy: worth waiting for. The rest have ended, or wait for a person there.
const BUSY = new Set(['waiting', 'downloading', 'building', 'waiting-turns', 'restarting', 'asking']);
const ENDED_BADLY = new Set(['failed', 'rolled-back', 'skipped']);
const STATES = new Set([...BUSY, ...ENDED_BADLY, 'current', 'behind', 'later', 'waiting-open', 'not-installed']);

// self(): this machine's id. links(): the linked machines, [{ machineId, name, origin }]. ask(id, body): this module's answer()
// on that machine, { status, body }. spread(): sync with every machine. version: this P9's. nightly(): this machine's channel.
// newest(): { stable, nightly }, the newest published releases. published(version): whether it is one.
// files(version): the RELEASE_FILES that release has, or null while not known.
// engine: { quiet(): it can start with nobody's answer, file(): the one it needs, 'none' or null, drop(): stop asking, refresh(), start(version, pressed, at, wanted), state(version, at): { state, error, turns } or null }.
// programs: { ids, read(id): { version, error }, update(id): { version, error }, newest(id) }.
export function createFleetUpdate({ db, self, links, ask, spread, version, nightly, newest, published, files, engine, programs, changed = () => {}, now = Date.now }) {
  db.exec(`CREATE TABLE IF NOT EXISTS fleet_updates (product TEXT PRIMARY KEY, stable TEXT, nightly TEXT, at INTEGER NOT NULL, by TEXT NOT NULL,
      held INTEGER NOT NULL, result TEXT);
    CREATE TABLE IF NOT EXISTS fleet_press (id INTEGER PRIMARY KEY CHECK (id = 1), press TEXT NOT NULL);`);
  const PRODUCTS = ['p9', ...programs.ids];
  const rowOf = (product) => db.prepare('SELECT * FROM fleet_updates WHERE product = ?').get(product);
  const rows = () => db.prepare('SELECT * FROM fleet_updates').all();
  const put = (r, held) => db.prepare('INSERT OR REPLACE INTO fleet_updates (product, stable, nightly, at, by, held, result) VALUES (?, ?, ?, ?, ?, ?, NULL)')
    .run(r.product, r.stable, r.nightly, r.at, r.by, held ? 1 : 0);
  const press = () => { const kept = db.prepare('SELECT press FROM fleet_press').get(); return kept ? JSON.parse(kept.press) : null; };
  const keep = (p) => { db.prepare('INSERT OR REPLACE INTO fleet_press (id, press) VALUES (1, ?)').run(JSON.stringify(p)); changed(); };
  const heard = new Map(); // machine id -> { at, here } or { at, old: true }: what it last said of itself
  const has = new Map(); // program id -> { version, error }, read at start, on a look and after an update
  const running = new Map(); // product -> { at: since when, logged }
  let readsAt = null; // since when this machine's own files are being read; readsLogged is whether the log has it
  let readsLogged = false;
  let askAt = 0; // GitHub did not answer: not asked again before this
  let leadAt = 0; // the pressed machine is not asked again before this whether this one is still to go
  let readAt = 0; // when a look last read every program; each read starts it

  // The version an approval means on this machine: Nightly's only when it follows Nightly and that one is the newer.
  const pick = (r, beta) => (beta && r.nightly && (!r.stable || newer(r.nightly, r.stable)) ? r.nightly : r.stable);
  const target = (r) => pick(r, nightly());
  // Known only: a machine that did not say, or a release GitHub did not tell about, is not held back.
  const lacks = (to, file) => { const has = file && file !== 'none' && files(to); return !!has && !has.includes(file); };
  const missing = (r) => lacks(target(r), engine.file());
  const older = (r) => { const to = target(r); return !!to && newer(to, version); };
  const needs = (r) => older(r) && !missing(r);
  // A file can be added after its release came out, so no file is believed once the release was read again for this approval.
  let readFor = null;
  const unread = (r) => older(r) && missing(r) && readFor !== r.at;
  const resultOf = (r) => { try { return JSON.parse(r.result); } catch { return null; } };
  const settle = (r, result) => { db.prepare('UPDATE fleet_updates SET result = ? WHERE product = ? AND at = ?').run(JSON.stringify(result), r.product, r.at); changed(); };

  function ownP9() {
    const r = rowOf('p9'), p = press(), file = engine.file(), base = { version, nightly: nightly(), quiet: engine.quiet(), ...(file && { file }), ...(p && { leads: { at: p.at, first: p.first, stopped: p.phase === 'stopped' } }), ...(readsAt !== null && now() - readsAt > FILES_MS && { files: true }) };
    if (!r || !needs(r)) return { ...base, state: 'current' };
    return { ...base, ...(resultOf(r) ?? engine.state(target(r), r.at) ?? { state: 'waiting' }), to: target(r), at: r.at };
  }
  function ownProgram(id) {
    const r = rowOf(id), mine = has.get(id) ?? {};
    if (mine.error === 'not-installed') return { version: null, state: 'not-installed' };
    const base = { version: mine.version ?? null };
    if (running.has(id) && !r?.result) return { ...base, state: 'downloading' };
    if (!r || (mine.version && !newer(r.stable, mine.version))) return { ...base, state: 'current' };
    return { ...base, ...(resultOf(r) ?? { state: 'waiting' }), to: r.stable, at: r.at };
  }
  const here = () => Object.fromEntries(PRODUCTS.map((p) => [p, p === 'p9' ? ownP9() : ownProgram(p)]));

  // Only known fields of the right shape from another machine: what is shown of it comes from here.
  function clean(told) {
    if (!told || typeof told !== 'object' || Array.isArray(told)) return null;
    const out = {};
    for (const product of PRODUCTS) {
      const s = Object.hasOwn(told, product) ? told[product] : null;
      if (!s || typeof s !== 'object' || !STATES.has(s.state)) continue;
      const one = { state: s.state, version: typeof s.version === 'string' && VERSION.test(s.version) ? s.version : null };
      if (typeof s.to === 'string' && VERSION.test(s.to)) one.to = s.to;
      if (typeof s.error === 'string' && CODE.test(s.error)) one.error = s.error;
      if (Number.isSafeInteger(s.turns) && s.turns >= 0 && s.turns < 10_000) one.turns = s.turns;
      if (Number.isSafeInteger(s.at)) one.at = s.at;
      if (typeof s.file === 'string' && FILE.test(s.file)) one.file = s.file;
      const { at, first, stopped } = s.leads ?? {};
      if (Number.isSafeInteger(at) && typeof stopped === 'boolean') one.leads = { at, first: typeof first === 'string' && BY.test(first) ? first : null, stopped };
      for (const flag of ['nightly', 'quiet', 'files']) if (typeof s[flag] === 'boolean') one[flag] = s[flag];
      out[product] = one;
    }
    return out;
  }
  const hear = (id, told) => {
    const said = clean(told), was = heard.get(id), s = said?.p9, r = rowOf('p9');
    if (!said) return;
    // last: it was pressed there, so it waits for the others; here only until its own turn came.
    const last = ((r?.by === id && r.at === s?.at) || (!!s?.leads && s.leads.at === s.at)) && !(id === self() && TURN.has(press()?.phase));
    const key = [s?.state, s?.turns, s?.at, s?.version, last].join();
    const goes = was?.key === key && (id === self() || now() - was.at <= GONE_MS); // one that was away starts its limit again
    heard.set(id, { at: now(), here: said, key, last, since: goes ? was.since : now(), ...(s?.state === 'asking' && { asking: was?.asking ?? now() }) });
  };
  // It was told to go, still answers, and has made no progress for its state's limit.
  const stuck = (id) => { const h = heard.get(id), s = h?.here?.p9; return !!s?.at && now() - h.since > LIMIT[s.state] && !(h.last && s.state === 'waiting'); };
  // Its question has no answer for longer than its own countdown takes: something is unsaved there, and it waits for a person.
  const waitsForUser = (h) => !!h.asking && now() - h.asking > ASKED_MS;

  // An approval from another machine. held: this machine is the first, so it passes the approval to nobody.
  function take(r, held) {
    if (!r || typeof r !== 'object' || !PRODUCTS.includes(r.product) || !Number.isSafeInteger(r.at) || r.at < 0 || r.at > now() + DAY
      || typeof r.by !== 'string' || !BY.test(r.by) || ![r.stable, r.nightly].every((v) => v === null || (typeof v === 'string' && VERSION.test(v))) || !(r.stable || r.nightly)) return false;
    if (r.product === 'p9' && r.stable?.includes('-')) return false; // a pre-release named as Stable's would reach machines that follow Stable
    const was = rowOf(r.product);
    if (was && was.at === r.at && was.by === r.by) {
      // Let go by the machine that was pressed: the first may pass it on now.
      if (!was.held || held) return false;
      db.prepare('UPDATE fleet_updates SET held = 0 WHERE product = ?').run(r.product);
      leadAt = 0;
      return true;
    }
    if (was && (was.at > r.at || (was.at === r.at && was.by > r.by))) return false;
    put(r, held);
    if (r.product === 'p9') leadAt = 0;
    return true;
  }
  const sendable = () => rows().filter((r) => !r.held).map(({ product, stable, nightly, at, by }) => ({ product, stable, nightly, at, by }));
  // What goes along with a sync, and with an answer to ask().
  const send = () => ({ rows: sendable(), here: here() });
  // -> how many approvals were news here, for the caller to pass on.
  function receive(told, from) {
    if (!told || typeof told !== 'object' || Array.isArray(told)) return 0;
    hear(from, told.here);
    const news = Array.isArray(told.rows) && told.rows.length <= PRODUCTS.length ? told.rows.filter((r) => take(r, false)).length : 0;
    if (news) { changed(); void tick(); }
    return news;
  }
  // The link route: { } asks how this machine is, { first } is an approval for this machine alone. Nothing else is taken.
  function answer(body) {
    const keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).join() : null;
    if (keys !== '' && keys !== 'first') return { status: 400, error: 'request-refused' };
    if (keys === 'first') {
      if (body.first?.product !== 'p9') return { status: 400, error: 'request-refused' };
      if (take(body.first, true)) { changed(); void tick(); }
    }
    return { status: 200, here: here() };
  }

  // Ask each machine that has an address how it is now; one without is heard at its own sync.
  async function look(ids = links().filter((l) => l.origin).map((l) => l.machineId), body = {}) {
    await Promise.allSettled(ids.map(async (id) => {
      const res = await ask(id, body);
      if (res.status === 200) hear(id, res.body?.here);
      // Its P9 is from before this route, so its own door answered; 'unauthorized' is this route with a link that ended.
      else if ([401, 403, 404, 405].includes(res.status) && res.body?.error !== 'unauthorized') heard.set(id, { at: now(), old: true });
    }));
  }
  const lately = (id, ms = FRESH_MS) => { const h = heard.get(id); return h && now() - h.at <= ms ? h : null; };

  // The next step of the press, if there is one to take.
  async function order() {
    const p = press(), r = rowOf('p9');
    if (!p || ['stopped', 'done'].includes(p.phase)) return;
    if (r?.at !== p.at || r.by !== self()) return db.prepare('DELETE FROM fleet_press').run(); // a later press, made elsewhere
    const known = new Set(links().map((l) => l.machineId));
    if (p.phase === 'first') {
      if (!p.first) {
        await look();
        const wants = (id) => { const s = lately(id)?.here?.p9, to = s && pick(r, s.nightly); return !!to && newer(to, s.version ?? to) && !lacks(to, s.file); };
        const able = links().filter((l) => l.origin && !p.passed.includes(l.machineId) && !stuck(l.machineId) && wants(l.machineId));
        // One whose P9 is too old to say which file it needs may have none, so it goes after those that say.
        const first = able.find((l) => lately(l.machineId).here.p9.quiet) ?? able.find((l) => lately(l.machineId).here.p9.file) ?? able[0];
        if (first) return keep({ ...p, first: first.machineId, since: now() });
        db.prepare("UPDATE fleet_updates SET held = 0 WHERE product = 'p9'").run();
        keep({ ...p, phase: 'rest', since: now() });
        return spread();
      }
      const another = () => keep({ ...p, first: null, passed: [...p.passed, p.first] });
      if (!known.has(p.first)) return another(); // unlinked meanwhile
      const { product, stable, nightly: beta, at, by } = r;
      await look([p.first], { first: { product, stable, nightly: beta, at, by } });
      const said = heard.get(p.first), s = said?.here?.p9;
      if (!said || now() - Math.max(said.at, p.since) > GONE_MS) return keep({ ...p, phase: 'stopped', error: 'no-answer' });
      if (said.at < p.since || !s) return;
      const to = pick(r, s.nightly);
      // A P9 too old to say which file it needs, in a window that found nothing to install, where the release has no file for
      // some machines: it may be one of them. Nothing was installed there, and the next first tries the version.
      if (s.state === 'failed' && s.at === r.at && !s.file && !s.quiet && ['download-failed', 'not-offered'].includes(s.error) && files(to)?.length < Object.keys(RELEASE_FILES).length) return another();
      if (ENDED_BADLY.has(s.state) && s.at === r.at) return keep({ ...p, phase: 'stopped', error: s.error ?? s.state, state: s.state });
      if (s.state === 'later' || s.state === 'waiting-open' || waitsForUser(said) || stuck(p.first)) return another();
      if (s.state !== 'current') return;
      if (to && s.version && newer(to, s.version)) return another(); // nothing to do there, yet not on the version: it proves nothing
      db.prepare("UPDATE fleet_updates SET held = 0 WHERE product = 'p9'").run();
      keep({ ...p, phase: 'rest', since: now() });
      return spread();
    }
    if (p.phase === 'rest') {
      await look();
      // Busy ones are waited for, through their own restart too; one that is off, or waits for a person, is not.
      const waits = links().some((l) => { const h = lately(l.machineId, GONE_MS), s = h?.here?.p9; return s && BUSY.has(s.state) && !waitsForUser(h) && !stuck(l.machineId); });
      // The answer to the sync above comes first: until then a machine still says how it was before the approval.
      if (waits || now() - p.since < 1000) return;
      return keep({ ...p, phase: 'self' });
    }
    const s = ownP9();
    hear(self(), here());
    if (s.state === 'current' || ENDED_BADLY.has(s.state) || stuck(self())) keep({ ...p, phase: 'done' });
  }

  // Whether this machine is still to act on an approval that only it was given, as the first: go, wait (another is first now) or
  // over (that one failed, or a newer press). The pressed machine knows; when it does not answer, or its P9 is too old, it goes on.
  async function verdict({ at, by }) {
    const r = rowOf('p9');
    if (r?.at !== at) return 'over';
    if (!r.held || by === self()) return 'go';
    if (resultOf(r)?.error === 'press-stopped') return 'over';
    await look([by]);
    const leads = lately(by)?.here?.p9?.leads;
    if (!leads || (leads.at === at && leads.first === self())) return 'go';
    return leads.stopped || leads.at !== at ? 'over' : 'wait';
  }
  // For an update already made ready: it waits while another is first, no longer than that one may take.
  const wanted = async (r) => {
    for (const end = now() + LIMIT['waiting-turns']; now() <= end; await new Promise((done) => setTimeout(done, 10_000))) { const v = await verdict(r); if (v !== 'wait') return v === 'go'; }
    return false;
  };
  const over = (r) => { engine.drop(); settle(r, { state: 'skipped', error: 'press-stopped' }); };

  async function actP9() {
    const r = rowOf('p9'), p = press();
    if (r && missing(r)) {
      engine.drop();
      if (!unread(r) || resultOf(r)) return;
      readFor = r.at;
      await published(target(r)).catch(() => null);
    }
    if (!r || !needs(r) || resultOf(r) || running.has('p9') || now() < askAt) return;
    const pressed = p?.at === r.at && r.by === self();
    if (pressed && !TURN.has(p.phase)) return;
    const to = target(r), at = engine.state(to, r.at);
    if (at && ENDED_BADLY.has(at.state)) return settle(r, { state: at.state, error: at.error });
    if (now() < leadAt) return;
    const asks = r.held && r.by !== self() && at?.state !== 'restarting';
    if (at) { // under way, or waiting for a person
      if (asks) { leadAt = now() + AGAIN_MS; if (await verdict(r) === 'over') over(r); }
      return;
    }
    running.set('p9', { at: now() });
    try {
      // Unknown (GitHub did not answer) is asked again at the next round; a version that is no release is never fetched.
      const real = await published(to).catch(() => null);
      if (real === null) { askAt = now() + AGAIN_MS; return; }
      if (!real) return settle(r, { state: 'failed', error: 'not-a-release' });
      if (missing(r)) return engine.drop();
      const go = await verdict(r);
      if (go === 'over') return over(r);
      if (go === 'wait') { leadAt = now() + AGAIN_MS; return; }
      const refused = await engine.start(to, pressed, r.at, () => wanted(r));
      if (refused?.error && refused.error !== 'update-running') settle(r, { state: refused.state ?? 'failed', error: refused.error });
    } finally { running.delete('p9'); changed(); }
  }
  async function actProgram(id) {
    const r = rowOf(id);
    if (!r || r.result) return;
    const run = running.get(id);
    if (run) { // nothing is stopped and nothing starts beside it: what it really ends with still counts
      if (now() - run.at <= PROGRAM_MS) return;
      if (!run.logged) { run.logged = true; console.error('p9 fleet update: ' + id + ' does not finish'); }
      return settle(r, { state: 'failed', error: 'does-not-finish' });
    }
    running.set(id, { at: now() });
    try {
      const mine = await programs.read(id);
      has.set(id, mine);
      if (mine.error === 'not-installed') return settle(r, { state: 'not-installed' });
      if (mine.version && !newer(r.stable, mine.version)) return settle(r, { state: 'current' });
      changed();
      const done = await programs.update(id);
      has.set(id, done);
      // The version read again decides: an update command can end well and change nothing.
      settle(r, done.version && !newer(r.stable, done.version) ? { state: 'current' } : { state: 'failed', error: done.error ?? 'nothing-changed' });
    } catch { settle(r, { state: 'failed', error: 'update-failed' }); } finally {
      running.delete(id);
      // Pressed again meanwhile: that one starts from what is there now.
      db.prepare('UPDATE fleet_updates SET result = NULL WHERE product = ? AND at > ?').run(id, r.at);
      changed();
    }
  }

  let ticking = null;
  function tick() {
    if (readsAt !== null && now() - readsAt > FILES_MS && !readsLogged) { readsLogged = true; console.error('p9 fleet update: reading its own files gives no answer'); }
    ticking ??= (async () => { readsAt = now(); readsLogged = false; try { await engine.refresh?.(); } finally { readsAt = null; } await order(); await actP9(); })().catch((error) => { console.error('p9 fleet update: ' + (error?.message ?? error)); }).finally(() => { ticking = null; });
    return Promise.all([ticking, ...programs.ids.map(actProgram)]);
  }

  return {
    programs: programs.ids.map((id) => ({ id, name: programs.name?.(id) ?? id })),
    send, receive, answer, tick,
    async refresh() {
      const stale = now() - readAt > 30_000 ? programs.ids : [];
      if (stale.length) readAt = now();
      await Promise.all([engine.refresh?.(), look(), ...stale.map(async (id) => { if (!running.has(id)) has.set(id, await programs.read(id)); })]);
    },
    // The user's press: one product, or all of them.
    async start(product) {
      const wanted = product === 'all' ? PRODUCTS : PRODUCTS.includes(product) ? [product] : null;
      if (!wanted) return { status: 400, error: 'request-refused' };
      const missed = [];
      for (const id of wanted) {
        const found = id === 'p9' ? await newest().catch(() => null) : await programs.newest(id).then((v) => (v ? { stable: v } : null), () => null);
        if (!found?.stable && !found?.nightly) { missed.push(id); continue; }
        // P9 under way for the same version: that press goes on as it is; only GitHub is asked again at once.
        const was = rowOf(id), p = id === 'p9' ? press() : null;
        if (p && !['stopped', 'done'].includes(p.phase) && p.at === was?.at && was.stable === (found.stable ?? null) && was.nightly === (found.nightly ?? null)) { askAt = 0; continue; }
        const at = Math.max(now(), (was?.at ?? 0) + 1);
        put({ product: id, stable: found?.stable ?? null, nightly: found?.nightly ?? null, at, by: self() }, id === 'p9');
        if (id === 'p9') askAt = 0, keep({ at, phase: 'first', first: null, passed: [], since: now() });
      }
      if (missed.length === wanted.length) return { status: 502, error: 'check-failed' };
      changed();
      if (wanted.some((id) => id !== 'p9' && !missed.includes(id))) void Promise.resolve(spread()).catch(() => {});
      void tick();
      return { status: 202, missed };
    },
    // For the page: every machine, this one first, and where the press is. found: the newest release of each product now,
    // { stable, nightly }; behind marks what is older than its own channel's, none a version its machine has no file of
    // (other: another chip of that system has one).
    view(found = {}) {
      const p = press(), mark = (products) => Object.fromEntries(Object.entries(products).map(([id, s]) => {
        const to = pick(found[id] ?? {}, s.nightly), out = !!to && !!s.version && newer(to, s.version), none = out && id === 'p9' && lacks(to, s.file);
        return [id, { ...s, behind: out && !none, ...(none && { none: { version: to, other: files(to).some((kind) => kind.split('-')[0] === s.file.split('-')[0]) } }) }];
      }));
      hear(self(), here());
      const say = (id, products) => { if (products.p9 && stuck(id)) products.p9.stuck = true; return products; };
      return { machines: [{ id: self(), here: true, on: true, products: say(self(), mark(here())) },
        ...links().map((l) => {
          const h = heard.get(l.machineId), restarts = h?.here?.p9?.state === 'restarting';
          return { id: l.machineId, name: l.name, on: !!lately(l.machineId, restarts ? GONE_MS : l.origin ? FRESH_MS : 6 * 60_000), ...(h?.old ? { old: true } : {}), products: say(l.machineId, mark(h?.here ?? {})) };
        })],
      approved: Object.fromEntries(rows().map((r) => [r.product, { stable: r.stable, nightly: r.nightly, at: r.at }])),
      press: p && { phase: p.phase, first: p.first, ...(p.error ? { error: p.error, state: p.state } : {}) } };
    },
    // Whether tick has something to do, so an idle machine asks nobody.
    busy: () => { const p = press(); return (!!p && !['stopped', 'done'].includes(p.phase)) || rows().some((r) => !r.result && (r.product !== 'p9' || needs(r) || unread(r))); },
  };
}
