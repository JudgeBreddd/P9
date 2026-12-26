// Alerts (push.mjs): what buzzes, the wait and the second look before it does, the words, and where it may be sent.
// A stand-in push company reads each alert as the device would; the clock is fake.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createDecipheriv, createECDH, hkdfSync, randomBytes } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';
import { createPush, pushHost, WAIT_MS } from '../apps/server/push.mjs';

const CHAT = '11111111-2222-4333-8444-555555555555', OTHER = '99999999-2222-4333-8444-555555555555';
const APPLE = 'https://web.push.apple.com/';

function phone(name) {
  const ecdh = createECDH('prime256v1'), auth = randomBytes(16);
  ecdh.generateKeys();
  return { endpoint: APPLE + name, keys: { p256dh: ecdh.getPublicKey('base64url'), auth: auth.toString('base64url') },
    read(body) {
      const salt = body.subarray(0, 16), from = body.subarray(21, 21 + body[20]), text = body.subarray(21 + body[20]);
      const secret = hkdfSync('sha256', ecdh.computeSecret(from), auth, Buffer.concat([Buffer.from('WebPush: info\0'), ecdh.getPublicKey(), from]), 32);
      const part = (info, size) => Buffer.from(hkdfSync('sha256', Buffer.from(secret), salt, Buffer.from('Content-Encoding: ' + info + '\0'), size));
      const open = createDecipheriv('aes-128-gcm', part('aes128gcm', 16), part('nonce', 12));
      open.setAuthTag(text.subarray(-16));
      const plain = Buffer.concat([open.update(text.subarray(0, -16)), open.final()]);
      return JSON.parse(plain.subarray(0, plain.lastIndexOf(2)).toString());
    } };
}

function fake(t, { answers = [] } = {}) {
  t.mock.timers.enable({ apis: ['setTimeout', 'Date'], now: 1_000_000 });
  t.mock.method(console, 'error', () => {});
  const db = new DatabaseSync(':memory:'); t.after(() => db.close());
  db.exec("CREATE TABLE devices (id TEXT PRIMARY KEY, state TEXT); INSERT INTO devices VALUES ('phone', 'active'), ('ipad', 'active')");
  const s = { db, on: true, sent: [], hooks: {}, pending: [], open: [], infos: { [CHAT]: { title: 'Fix the login page', state: 'idle', archived: false }, [OTHER]: { title: null, state: 'idle', archived: false } }, phone: phone('one'), ipad: phone('two') };
  const chat = { info: (id) => s.infos[id] ?? null, laneOf: () => null, waiting: () => s.pending, asked: (h) => { s.hooks.asked = h; }, settled: (h) => { s.hooks.settled = h; } };
  const asks = { waiting: () => s.open, opened: (h) => { s.hooks.opened = h; } };
  const fetch = async (url, request) => {
    const answer = answers.shift() ?? 201;
    s.sent.push({ url, request, answer, ...(url.startsWith(APPLE) && { said: (url.endsWith('two') ? s.ipad : s.phone).read(request.body) }) });
    if (answer === 'down') throw new TypeError('fetch failed');
    return new Response(null, { status: answer });
  };
  s.push = createPush({ db, chat, asks, on: () => s.on, fetch });
  const { read: _, ...subscription } = s.phone;
  s.subscription = subscription;
  s.save = (device, body) => s.push.save(device, body);
  assert.equal(s.save('phone', { subscription }).status, 200);
  s.approval = (request = 'r1', id = CHAT, kind = 'approval') => { s.pending.push({ id: request, chat: id }); s.hooks.asked(id, { kind, request, text: 'rm -rf /secret/file' }); };
  s.ask = (id = 'a1', on = CHAT) => { s.open.push({ id, chat: on }); s.hooks.opened({ id, chat: on, question: 'Which colour?' }); };
  s.wait = async (ms = WAIT_MS) => { t.mock.timers.tick(ms); for (let i = 0; i < 20; i += 1) await Promise.resolve(); await new Promise(setImmediate); return s.sent.length; };
  s.rows = () => db.prepare('SELECT device FROM push_subscriptions ORDER BY device').all().map((r) => r.device);
  return s;
}

test('an approval buzzes after 10 seconds, with the title and what it needs and nothing else', async (t) => {
  const s = fake(t);
  s.approval();
  assert.equal(await s.wait(WAIT_MS - 1), 0);
  assert.equal(await s.wait(1), 1);
  const [{ url, request, said }] = s.sent;
  assert.equal(url, s.phone.endpoint);
  assert.deepEqual(said, { title: 'Fix the login page', body: 'This chat needs your approval', chat: CHAT, badge: 1 });
  assert.equal(request.redirect, 'manual');
  assert.equal(request.headers.Topic, CHAT.replaceAll('-', ''), 'the next from this chat replaces one still waiting at the push company');
  assert.ok(!request.body.includes('Fix the login page'), 'the push company cannot read it');
  assert.equal(await s.wait(60_000), 1, 'one alert per thing');
});

test('a question, a new Ask and a finished or failed chat have their own words', async (t) => {
  const s = fake(t);
  s.save('phone', { finished: true });
  s.approval('q', CHAT, 'question'); await s.wait(); s.pending.length = 0;
  s.ask(); await s.wait(); s.open.length = 0;
  s.hooks.settled(CHAT, true); await s.wait();
  s.hooks.settled(OTHER, false); await s.wait();
  assert.deepEqual(s.sent.map(({ said }) => [said.title, said.body, said.badge]), [['Fix the login page', 'This chat has a question for you', 1], ['Fix the login page', 'This chat asked you something', 1],
    ['Fix the login page', 'This chat finished', 0], ['New chat', 'This chat stopped with an error', 0]]);
});

test('nothing is sent once it is answered, seen, or not wanted any more', async (t) => {
  const cases = {
    'approval answered': (s) => { s.approval(); s.pending.length = 0; },
    'Ask answered': (s) => { s.ask(); s.open.length = 0; },
    'a window focused on the chat reads again': (s) => { s.approval(); s.push.look([OTHER, CHAT]); },
    'a new turn runs': (s) => { s.hooks.settled(CHAT, true); s.infos[CHAT].state = 'turn'; },
    'a message waits to start one': (s) => { s.hooks.settled(CHAT, true); s.infos[CHAT].busy = true; },
    archived: (s) => { s.hooks.settled(CHAT, true); s.infos[CHAT].archived = true; },
    "an archived chat's Ask": (s) => { s.ask(); s.infos[CHAT].archived = true; },
    deleted: (s) => { s.hooks.settled(CHAT, true); delete s.infos[CHAT]; },
    "a worker's end": (s) => { s.infos[CHAT].parent = OTHER; s.hooks.settled(CHAT, true); },
    'the phone address is closed': (s) => { s.approval(); s.on = false; },
    'locked device': (s) => { s.approval(); s.db.exec("UPDATE devices SET state = 'locked'"); },
  };
  for (const [name, change] of Object.entries(cases)) await t.test(name, async (t) => {
    const s = fake(t); s.save('phone', { finished: true });
    change(s);
    assert.equal(await s.wait(), 0);
  });
});

test("the icon's number leaves out an archived chat's Ask", (t) => {
  const s = fake(t);
  s.ask('a1'); s.ask('a2', OTHER);
  assert.equal(s.push.shown('phone').waiting, 2);
  s.infos[CHAT].archived = true;
  assert.equal(s.push.shown('phone').waiting, 1);
});

test('a look before it was raised, or at another chat, does not hold it back', async (t) => {
  const s = fake(t);
  s.push.look([CHAT]);
  t.mock.timers.tick(1);
  s.approval();
  s.push.look([OTHER]);
  assert.equal(await s.wait(), 1);
});

test('the switches are per device: finished starts off, and it never covers a chat that still waits', async (t) => {
  const s = fake(t);
  const { read: _, ...ipad } = s.ipad;
  const { status, key, ...shown } = s.push.shown('ipad');
  assert.deepEqual(shown, { on: false, waiting: 0, needs: true, asks: true, finished: false });
  s.save('ipad', { subscription: ipad, needs: false, asks: false, finished: true });
  s.approval(); await s.wait();
  assert.deepEqual(s.sent.map((x) => x.url), [s.phone.endpoint]);
  s.save('phone', { finished: true });
  s.hooks.settled(CHAT, true); await s.wait();
  assert.deepEqual(s.sent.slice(1).map((x) => x.url), [s.ipad.endpoint], 'the phone keeps "This chat needs your approval"');
});

test('a worker says nothing when it finishes, also one whose parent is on a linked machine', async (t) => {
  const s = fake(t);
  s.save('phone', { finished: true });
  for (const up of [{ parent: OTHER }, { far: true }]) {
    s.infos[CHAT] = { title: 'Worker', state: 'idle', archived: false, ...up };
    s.hooks.settled(CHAT, true);
    assert.equal(await s.wait(), 0, JSON.stringify(up));
  }
});

test('only a known push company is ever called', async (t) => {
  const s = fake(t);
  for (const bad of ['https://example.com/x', 'http://web.push.apple.com/x', 'https://web.push.apple.com.evil.test/x', 'https://evilpush.apple.com/x', 'https://web.push.apple.com:8443/x', 'https://a@web.push.apple.com/x',
    'https://127.0.0.1/x', 'https://[::1]/x', 'https://example.com/?https://web.push.apple.com/', '', null, 5, APPLE + 'x'.repeat(1100)]) {
    assert.equal(pushHost(bad), false, String(bad));
    assert.deepEqual(s.save('ipad', { subscription: { ...s.subscription, endpoint: bad } }), { status: 400, error: 'push-host-refused' });
  }
  for (const good of [APPLE + 'x', 'https://fcm.googleapis.com/fcm/send/x', 'https://updates.push.services.mozilla.com/wpush/v2/x']) assert.equal(pushHost(good), true, good);
  assert.deepEqual(s.rows(), ['phone']);
  s.db.prepare('UPDATE push_subscriptions SET endpoint = ?').run('https://example.com/planted');
  s.approval();
  assert.equal(await s.wait(), 0, 'checked again as it is sent');
  assert.deepEqual(s.rows(), []);
});

test('bad keys and unknown switches are refused; a switch before alerts are on says so', (t) => {
  const s = fake(t);
  for (const body of [null, [], { nope: true }, { needs: 1 }, { subscription: null }, { subscription: { endpoint: s.phone.endpoint } }, { subscription: { ...s.subscription, keys: { p256dh: 'AAAA', auth: 'AAAA' } } }])
    assert.equal(s.save('ipad', body).status, 400, JSON.stringify(body));
  assert.deepEqual(s.save('ipad', { needs: false }), { status: 409, error: 'push-off' });
});

test('three tries, then dropped; 404 and 410 delete that one; another refusal is not asked twice', async (t) => {
  const three = fake(t, { answers: [500, 'down', 429, 201] });
  three.approval(); await three.wait(); assert.equal(three.sent.length, 1);
  await three.wait(2_000); assert.equal(three.sent.length, 2);
  await three.wait(10_000); assert.equal(three.sent.length, 3);
  assert.equal(await three.wait(3600_000), 3);
  assert.deepEqual(three.rows(), ['phone']);
  t.mock.timers.reset(); t.mock.restoreAll();
  for (const [answer, left] of [[404, []], [410, []], [400, ['phone']]]) await t.test(String(answer), async (t) => {
    const s = fake(t, { answers: [answer] });
    s.approval(); await s.wait();
    assert.equal(await s.wait(60_000), 1);
    assert.deepEqual(s.rows(), left);
  });
});

test('one answered between tries is not sent again', async (t) => {
  const s = fake(t, { answers: [500] });
  s.approval(); await s.wait();
  s.pending.length = 0;
  assert.equal(await s.wait(60_000), 1);
});

test('a phone removed, locked or switched off between tries gets no more of them', async (t) => {
  for (const [name, change] of Object.entries({
    removed: (s) => { s.db.exec("UPDATE devices SET state = 'revoked' WHERE id = 'phone'"); s.push.sweep(); },
    locked: (s) => s.db.exec("UPDATE devices SET state = 'locked' WHERE id = 'phone'"),
    off: (s) => s.push.off('phone'),
    switched: (s) => s.save('phone', { needs: false }),
  })) await t.test(name, async (t) => {
    const s = fake(t, { answers: [500, 500] });
    s.approval(); await s.wait();
    assert.equal(await s.wait(2_000), 2, 'still wanted: tried again');
    change(s);
    assert.equal(await s.wait(60_000), 2);
  });
});

test('unpairing deletes it; the same browser paired again is one browser; the keys are made once', (t) => {
  const s = fake(t), { key } = s.push.shown('phone');
  assert.equal(Buffer.from(key, 'base64url').length, 65);
  s.save('phone', { needs: false });
  assert.equal(s.save('ipad', { subscription: s.subscription }).needs, true, 'a new device starts on the defaults');
  assert.deepEqual(s.rows(), ['ipad']);
  s.db.exec("UPDATE devices SET state = 'locked' WHERE id = 'ipad'"); s.push.sweep();
  assert.deepEqual(s.rows(), ['ipad'], 'a lock is not unpairing');
  s.db.exec("UPDATE devices SET state = 'revoked' WHERE id = 'ipad'"); s.push.sweep();
  assert.deepEqual(s.rows(), []);
  assert.equal(s.push.shown('phone').key, key);
});

test('the test alert goes at once, to that device only, a few a minute', async (t) => {
  const s = fake(t);
  assert.deepEqual(await s.push.test('ipad'), { status: 409, error: 'push-off' });
  assert.deepEqual(await s.push.test('phone'), { status: 200, result: 'sent' });
  assert.equal(s.sent[0].said.title, 'P9');
  assert.equal(s.sent[0].said.body, 'This is a test. Choose which alerts you get in P9, under Settings > Alerts.');
  for (let i = 0; i < 5; i += 1) await s.push.test('phone');
  assert.equal((await s.push.test('phone')).status, 429);
  assert.equal(s.push.off('phone').on, false);
  assert.deepEqual(s.rows(), []);
});
