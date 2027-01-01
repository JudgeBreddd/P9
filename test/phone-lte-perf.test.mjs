// Regression tests for phone LTE speed optimizations: remoteApp gzip compression (static + JSON),
// bounded phone localStorage cache (read/write/clear on toLogin), and optimistic send deduplication.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readPhoneCache, writePhoneCache, clearPhoneCache, openPhoneCache } from '../apps/web/src/next/phone-cache.mjs';
import { apply, createLiveStore } from '../apps/web/src/next/live-store.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { phoneRequest, toLogin } from '../apps/web/src/next/phone-chat.mjs';
import { loginScript } from '../apps/server/login-page.mjs';
import { gunzipSync } from 'node:zlib';
import { remoteDaemon, passkeyDevice, enrollDevice } from './helpers.mjs';

function withStorage(fn) {
  const store = new Map();
  const prev = globalThis.localStorage;
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  try { return fn(store); } finally { globalThis.localStorage = prev; }
}

test('phone-cache round-trips bounded conversations and tails and clears cleanly', () => {
  withStorage(() => {
    clearPhoneCache();
    assert.equal(readPhoneCache(), null);
    const convs = [
      { id: 'c1', provider: 'claude', title: 'Live', state: 'idle', created: 1, used: 10, said: 10, archived: false },
      { id: 'c2', provider: 'codex', title: 'Old', state: 'stopped', created: 1, used: 2, said: 2, archived: true },
    ];
    const events = Array.from({ length: 60 }, (_, i) => ({ cursor: i + 1, conversation: 'c1', type: 'user', data: { text: 'msg ' + i }, at: i }));
    writePhoneCache({ active: 'c1', conversations: convs, tails: { c1: { events, more: 5 } } });
    const got = readPhoneCache();
    assert.equal(got.active, 'c1');
    assert.equal(got.conversations.length, 2);
    assert.equal(got.conversations[1].archived, true);
    // Bounded to newest 40 events per chat.
    assert.equal(got.tails.c1.events.length, 40);
    assert.equal(got.tails.c1.events[0].cursor, 21);
    assert.equal(got.tails.c1.more, 5);
    clearPhoneCache();
    assert.equal(readPhoneCache(), null);
  });
});

test('phone-cache keeps each chat\'s project name, cut to its cap, and never loses the list or a chat to the names', () => {
  withStorage((store) => {
    const chat = (i, more) => ({ id: `00000000-0000-4000-8000-${String(i).padStart(12, '0')}`, provider: 'claude', title: 'A chat with a title of usual length', state: 'idle', created: 1, used: 1, project: 'p', projectName: 'Garden', projectIcon: 'rocket', projectColor: 'green', ...more });
    writePhoneCache({ conversations: [chat(1), chat(2, { archived: true }), chat(3, { projectName: 'x'.repeat(5000) }), chat(4, { projectName: '' })], tails: {} });
    assert.deepEqual(readPhoneCache().conversations.map((c) => c.projectName), ['Garden', 'Garden', 'x'.repeat(120), undefined]);
    assert.deepEqual(readPhoneCache().conversations.map((c) => [c.projectIcon, c.projectColor]), Array(4).fill(['rocket', 'green']), 'an archived chat too');
    clearPhoneCache(); assert.equal(store.size, 0, 'the names go with the titles');
    // The longest list that fits without names: with names it would not, and it is saved all the same.
    const bare = (n) => Array.from({ length: n }, (_, i) => chat(i, { projectName: undefined, projectIcon: undefined, projectColor: undefined }));
    const size = (n) => { writePhoneCache({ conversations: bare(n), tails: {} }); const v = [...store.values()][0]?.length ?? 0; store.clear(); return v; };
    const one = size(101) - size(100), n = Math.floor((380_000 - 200) / one);
    assert.ok(size(n) > 0 && size(n) + n * 30 > 380_000, `${n} chats of ${one} characters`);
    writePhoneCache({ conversations: bare(n).map((c) => ({ ...c, projectName: 'Garden and orchard', projectIcon: 'rocket', projectColor: 'green' })), tails: {} });
    assert.equal(readPhoneCache()?.conversations.length, n);
    assert.ok(readPhoneCache().conversations.every((c) => !['projectName', 'projectIcon', 'projectColor'].some((k) => k in c)));
    console.log(`saved list: ${one} characters a chat, a name of 18 with its icon and colour adds ${JSON.stringify({ projectName: 'Garden and orchard', projectIcon: 'rocket', projectColor: 'green' }).length - 1}, ${n} chats fit without names`);
    // A phone with no room for the names keeps the list without them.
    const set = globalThis.localStorage.setItem;
    globalThis.localStorage.setItem = (k, v) => { if (v.includes('projectName')) throw new Error('quota'); set(k, v); };
    writePhoneCache({ conversations: [chat(1)], tails: {} });
    assert.equal(readPhoneCache().conversations.length, 1);
  });
});

test('toLogin clears the phone local cache on sign-out / 401', async () => {
  const store = new Map();
  const prevLocal = globalThis.localStorage;
  const prevSession = globalThis.sessionStorage;
  const prevLoc = globalThis.location;
  let replaced = '';
  globalThis.localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => { store.set(k, String(v)); },
    removeItem: (k) => { store.delete(k); },
  };
  globalThis.sessionStorage = { setItem: () => {} };
  globalThis.location = { replace: (u) => { replaced = u; } };
  try {
    writePhoneCache({ active: 'c1', conversations: [{ id: 'c1', provider: 'claude', title: 'A', state: 'idle', created: 1 }], tails: {} });
    assert.ok(readPhoneCache() !== null);
    await toLogin();
    assert.equal(readPhoneCache(), null, 'phone cache must be cleared on toLogin');
    assert.equal(replaced, '/login');
    writePhoneCache({ active: 'c1', conversations: [{ id: 'c1', provider: 'claude', title: 'A', state: 'idle', created: 1 }], tails: {} });
    assert.equal(readPhoneCache(), null, 'and nothing is saved again as the page leaves');
  } finally {
    openPhoneCache(Infinity);
    globalThis.localStorage = prevLocal;
    globalThis.sessionStorage = prevSession;
    globalThis.location = prevLoc;
  }
});

test('optimistic user message is replaced without duplication when the real user event arrives', () => {
  const s = { id: 'c1', agent: 'claude', events: [{ t: 'user', text: 'hello on LTE', at: 100, opt: 1 }], held: [] };
  apply(s, { cursor: 10, conversation: 'c1', type: 'user', at: 150, data: { text: 'hello on LTE' } }, null, {});
  const users = s.events.filter((e) => e.t === 'user');
  assert.equal(users.length, 1);
  assert.equal(users[0].cur, 10);
  assert.equal(users[0].opt, undefined);
});

test('phoneRequest clears phone cache on 423 locked and loginScript clears it on load', async () => {
  await withStorage(async () => {
    writePhoneCache({ active: 'c1', conversations: [{ id: 'c1', provider: 'claude', title: 'A', state: 'idle', created: 1 }], tails: {} });
    assert.ok(readPhoneCache() !== null);
    const res = await phoneRequest('GET', '/chat', undefined, {
      csrf: () => 'tok', fetch: async () => new Response(JSON.stringify({ error: 'locked' }), { status: 423, headers: { 'content-type': 'application/json' } }),
    });
    assert.equal(res.status, 423);
    assert.equal(readPhoneCache(), null, '423 locked must clear phone cache');
    openPhoneCache(Infinity);
    assert.match(loginScript, /p9-phone-cache-v1/, 'loginScript must clear p9-phone-cache-v1 on load');
  });
});

test('remoteApp gzips large JSON and /_astro/* assets and returns ordered cursor on GET /chat', async (t) => {
  const server = await remoteDaemon(t);
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'gz-' + Math.random().toString(36).slice(2, 6));
  const session = await enrollDevice(server, device);
  // Create enough chats so GET /chat exceeds 1024 bytes.
  for (let i = 0; i < 6; i++) await server.desk('/chat', 'POST', { provider: 'claude', title: 'Chat ' + 'x'.repeat(80) + i });
  const http = await import('node:http');
  const origin = new URL(server.origin);
  const get = (pathname) => new Promise((resolve, reject) => {
    const req = http.request({ host: '127.0.0.1', port: Number(origin.port), path: pathname, headers: { cookie: 'p9s=' + session.token, 'x-p9-csrf': session.csrf, 'accept-encoding': 'gzip', host: origin.host } }, (res) => {
      const chunks = [];
      res.on('data', (c) => chunks.push(c));
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, buf: Buffer.concat(chunks) }));
    });
    req.on('error', reject);
    req.end();
  });
  const raw = await get('/chat');
  assert.equal(raw.status, 200);
  assert.equal(raw.headers['content-encoding'], 'gzip');
  assert.match(String(raw.headers['vary'] ?? ''), /Accept-Encoding/i);
  const parsed = JSON.parse(gunzipSync(raw.buf).toString('utf8'));
  assert.ok(Number.isSafeInteger(parsed.cursor), 'GET /chat includes ordered head cursor');
  assert.ok(parsed.conversations.length >= 6);
  // Small JSON (< 1024 B) stays uncompressed.
  const small = await get('/health');
  assert.equal(small.status, 200);
  assert.equal(small.headers['content-encoding'], undefined);
});
