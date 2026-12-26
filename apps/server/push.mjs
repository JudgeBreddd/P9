// Alerts (Web Push): tells a paired device that a chat waits on the user, or finished, while P9 is closed there.
// The text is encrypted for that one browser and handed to its push company; nothing else leaves this machine.
import { generateRequestDetails, generateVAPIDKeys } from 'web-push';

export const WAIT_MS = 10_000; // an answer, a look or a new turn within it means no alert
const RETRY_MS = [2_000, 10_000]; // three tries in all
const TTL_S = 12 * 3600; // how long the push company keeps one for a device that is off
const TESTS_A_MINUTE = 6;
// The push companies P9 talks to. A device hands over the address, so anything else would let it aim P9 at any server.
const HOSTS = [/^(?:[a-z0-9-]+\.)*push\.apple\.com$/, /^fcm\.googleapis\.com$/, /^(?:[a-z0-9-]+\.)*push\.services\.mozilla\.com$/];
// What a push company sees as the sender: the project's page, never the user or their machine.
const SUBJECT = 'https://github.com/JudgeBreddd/P9';
// Each switch, in the order Settings shows them, and how it starts.
export const SWITCHES = { needs: true, asks: true, finished: false };
const WORDS = { approval: 'This chat needs your approval', question: 'This chat has a question for you', ask: 'This chat asked you something', finished: 'This chat finished', failed: 'This chat stopped with an error' };
const REFUSED = { status: 400, error: 'request-refused' };

export function pushHost(endpoint) {
  if (typeof endpoint !== 'string' || endpoint.length > 1024) return false;
  try {
    const url = new URL(endpoint);
    return url.protocol === 'https:' && !url.port && !url.username && !url.password && HOSTS.some((host) => host.test(url.hostname));
  } catch { return false; }
}
const bytes = (value) => (typeof value === 'string' && /^[A-Za-z0-9_-]{1,100}$/.test(value) ? Buffer.from(value, 'base64url') : Buffer.alloc(0));

// chat: chat.mjs's api (info, waiting, laneOf, asked, settled). asks: asks.mjs's api (waiting, opened), or undefined.
// on: whether devices can reach this P9 at all (the phone address is open).
export function createPush({ db, chat, asks, on = () => true, fetch = globalThis.fetch }) {
  db.exec(`CREATE TABLE IF NOT EXISTS push_keys (one INTEGER PRIMARY KEY CHECK (one = 1), public TEXT NOT NULL, private TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS push_subscriptions (device TEXT PRIMARY KEY, endpoint TEXT UNIQUE NOT NULL, p256dh TEXT NOT NULL, auth TEXT NOT NULL,
      needs INTEGER NOT NULL, asks INTEGER NOT NULL, finished INTEGER NOT NULL) STRICT`);
  const keys = () => {
    const read = () => db.prepare('SELECT public, private FROM push_keys').get();
    if (!read()) { const made = generateVAPIDKeys(); db.prepare('INSERT OR IGNORE INTO push_keys VALUES (1, ?, ?)').run(made.publicKey, made.privateKey); }
    return read();
  };
  const rowOf = (device) => db.prepare('SELECT * FROM push_subscriptions WHERE device = ?').get(device);
  const drop = (endpoint) => db.prepare('DELETE FROM push_subscriptions WHERE endpoint = ?').run(endpoint);
  // An unpaired device's subscription goes with it, however it was unpaired (here, a reset, or a linked machine's word).
  const sweep = () => { db.prepare("DELETE FROM push_subscriptions WHERE device NOT IN (SELECT id FROM devices WHERE state != 'revoked')").run(); };

  // Who gets this kind of alert now. A locked device gets none until its owner signs in on it again.
  const takers = (kind) => db.prepare(`SELECT s.* FROM push_subscriptions s JOIN devices d ON d.id = s.device WHERE d.state = 'active' AND s.${kind} = 1`).all();

  // Everything that waits on the user, as { id, chat }: the app icon's number, and whether an alert is still wanted.
  // An archived chat's Ask stays open in the store, but is off the list the user works from.
  const waiting = () => [...chat.waiting(), ...(asks?.waiting() ?? [])].filter((w) => chat.info(w.chat)?.archived === false);
  const waits = (id) => waiting().some((w) => w.id === id);

  const looks = new Map(); // chat -> when a focused window last said it shows that chat
  function look(ids) {
    const now = Date.now();
    for (const [id, at] of looks) if (now - at > 2 * WAIT_MS) looks.delete(id);
    for (const id of ids) looks.set(id, now);
  }

  // One push. still: asked again before each retry, so one answered meanwhile, or a device removed or locked, is not sent it.
  async function send({ endpoint, p256dh, auth }, message, { still = () => true, retries = RETRY_MS, urgency = 'high' } = {}) {
    if (!pushHost(endpoint)) { drop(endpoint); return { status: 400, error: 'push-host-refused' }; }
    let answer = 0;
    for (const pause of [0, ...retries]) {
      if (pause) { await new Promise((done) => { setTimeout(done, pause).unref?.(); }); if (!still()) return { status: 200, result: 'not-needed' }; }
      try {
        const own = keys(), { headers, body } = generateRequestDetails({ endpoint, keys: { p256dh, auth } }, JSON.stringify(message), {
          vapidDetails: { subject: SUBJECT, publicKey: own.public, privateKey: own.private }, TTL: TTL_S, urgency,
          ...(message.chat && { topic: message.chat.replaceAll('-', '') }) }); // one still waiting there is replaced by the chat's next
        delete headers['Content-Length']; // fetch counts it itself
        const r = await fetch(endpoint, { method: 'POST', headers, body, redirect: 'manual', signal: AbortSignal.timeout(10_000) });
        r.body?.cancel().catch(() => {});
        answer = r.status;
      } catch { answer = 0; }
      if (answer >= 200 && answer < 300) return { status: 200, result: 'sent' };
      if (answer === 404 || answer === 410) { drop(endpoint); return { status: 410, error: 'push-gone' }; }
      if (answer && answer !== 429 && answer < 500) break; // it will say the same again
    }
    console.error('P9_PUSH_FAILED ' + JSON.stringify({ host: new URL(endpoint).hostname, status: answer }));
    return { status: 502, error: 'push-failed' };
  }

  // A thing worth an alert, held for WAIT_MS and then checked again.
  // ponytail: held in memory, so a P9 restart inside the wait drops it; the thing itself still shows in P9.
  const held = new Map(); // key -> its timer
  function raise(key, id, kind, name, still) {
    const at = Date.now();
    // The event that raised it wakes every open window's live read, and one still focused on the chat says so again at once.
    const wanted = () => on() && !(looks.get(id) >= at) && still();
    clearTimeout(held.get(key));
    held.set(key, setTimeout(() => {
      held.delete(key);
      if (!wanted()) return;
      sweep();
      const all = waiting(), owed = all.some((w) => w.chat === id);
      const message = { title: String(chat.info(id)?.title || 'New chat').slice(0, 120), body: WORDS[name], chat: id, badge: all.length };
      for (const row of takers(kind)) {
        // "Finished" would replace the chat's own alert that something there still waits.
        if (kind === 'finished' && owed && (row.needs || row.asks)) continue;
        void send(row, message, { still: () => wanted() && takers(kind).some((t) => t.device === row.device && t.endpoint === row.endpoint), urgency: kind === 'finished' ? 'normal' : 'high' });
      }
    }, WAIT_MS));
    held.get(key).unref?.();
  }
  chat.asked((id, { kind, request }) => raise('needs:' + request, id, 'needs', kind, () => waits(request)));
  asks?.opened((ask) => raise('ask:' + ask.id, ask.chat, 'asks', 'ask', () => waits(ask.id)));
  // A worker's end is its lead's business, and a back lane is in no window.
  chat.settled((id, ok) => { const c = chat.info(id); if (c?.parent || c?.far || chat.laneOf(id)) return;
    raise('finished:' + id, id, 'finished', ok ? 'finished' : 'failed', () => { const info = chat.info(id); return Boolean(info) && !info.archived && info.state !== 'turn' && !info.busy; }); });

  const shown = (device) => { const row = rowOf(device); return { key: keys().public, on: Boolean(row), waiting: waiting().length,
    ...Object.fromEntries(Object.entries(SWITCHES).map(([k, start]) => [k, row ? row[k] === 1 : start])) }; };
  // Turns alerts on for this device (subscription), or changes its switches. One a device: its newest browser.
  function save(device, body) {
    if (!body || typeof body !== 'object' || Array.isArray(body)) return REFUSED;
    const { subscription, ...switches } = body, old = rowOf(device);
    if (Object.entries(switches).some(([k, v]) => !Object.hasOwn(SWITCHES, k) || typeof v !== 'boolean')) return REFUSED;
    if (subscription === undefined && !old) return { status: 409, error: 'push-off' };
    const to = subscription === undefined ? old : { endpoint: subscription?.endpoint, p256dh: subscription?.keys?.p256dh, auth: subscription?.keys?.auth };
    if (!pushHost(to.endpoint)) return { status: 400, error: 'push-host-refused' };
    if (bytes(to.p256dh).length !== 65 || bytes(to.auth).length !== 16) return REFUSED;
    // Replaces this device's row and any other with this address: the same browser paired again is one browser, never told twice.
    db.prepare('INSERT OR REPLACE INTO push_subscriptions (device, endpoint, p256dh, auth, needs, asks, finished) VALUES (?, ?, ?, ?, ?, ?, ?)')
      .run(device, to.endpoint, to.p256dh, to.auth, ...Object.entries(SWITCHES).map(([k, start]) => Number(switches[k] ?? (old ? old[k] === 1 : start))));
    return { status: 200, ...shown(device) };
  }
  const off = (device) => { db.prepare('DELETE FROM push_subscriptions WHERE device = ?').run(device); return { status: 200, ...shown(device) }; };
  const tests = new Map(); // device -> when its last few test alerts went
  async function test(device) {
    const row = rowOf(device), now = Date.now(), recent = (tests.get(device) ?? []).filter((at) => now - at < 60_000);
    if (!row) return { status: 409, error: 'push-off' };
    if (recent.length >= TESTS_A_MINUTE) return { status: 429, error: 'too-many' };
    tests.set(device, [...recent, now]);
    return send(row, { title: 'P9', body: 'This is a test. Choose which alerts you get in P9, under Settings > Alerts.', badge: waiting().length }, { retries: [] });
  }
  return { shown: (device) => ({ status: 200, ...shown(device) }), save, off, test, look, sweep, stop: () => { for (const timer of held.values()) clearTimeout(timer); held.clear(); } };
}
