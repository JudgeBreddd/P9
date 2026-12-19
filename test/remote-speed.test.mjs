// O249 (a window on a remote over a slow link): a chat's reads carry each screenshot's place, not its data, and the picture is
// fetched by that place. The daemon half. /next reading a place once, from its own chat, is next-live's "the agent's and a
// tool's pictures reach the transcript" test; /next does not yet wait until a picture nears the view (a plan row).
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { randomUUID } from 'node:crypto';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, ...JSON.parse(r.text) }));
const until = async (check, what, ms = 15000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 50))) if (await check()) return;
  throw new Error('timed out: ' + what);
};
// The chat's newest event is a turn's end (any turn-end in the first page would match the turn before). O12: a chat's first
// 'folder' event may follow it, so the newest two are read and that one is skipped.
const ended = (instance, id) => until(async () => (await call(instance, '/chat/events?after=0&tail=2&only=' + id)).events.filter((event) => event.type !== 'folder').at(-1)?.type === 'turn-end', id + ' answered');

test('O249 screenshots: reads carry no image data, and each picture is fetched by its place from its own chat', { timeout: 300000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const heavy = (await call(instance, '/chat', 'POST', { provider: 'claude', title: 'Busy' })).conversation;
  await call(instance, `/chat/${heavy}/prompt`, 'POST', { text: 'heavy 8' }); await ended(instance, heavy);
  const pics = (await call(instance, '/chat', 'POST', { provider: 'codex', title: 'Pictures' })).conversation;
  await call(instance, `/chat/${pics}/prompt`, 'POST', { text: 'images' }); await ended(instance, pics);
  // Replies below the pictures, so a window opening the chat at its end has them more than a screen above.
  for (let i = 0; i < 8; i += 1) { await call(instance, `/chat/${pics}/prompt`, 'POST', { text: 'filler ' + i + '\n\nmore\n\nmore\n\nmore\n\nmore' }); await ended(instance, pics); }
  const tail = await call(instance, '/chat/events?shots=1&after=0&tail=200&only=' + heavy);
  const size = JSON.stringify(tail).length;
  assert.ok(size < 100_000, `the busy chat's tail is ${size} B; its eight 400 KB screenshots must not ride in it`);
  for (const read of [tail, await call(instance, '/chat/events?shots=1&after=0&only=' + heavy), await call(instance, '/chat/events?shots=1&after=0')]) {
    assert.ok(!JSON.stringify(read).includes('AAAAAAAAAAAAAAAA'), 'no image data in any read');
  }
  const shot = tail.events.find((e) => e.data?.toolCallId === 'heavy-0')?.data.content[0].content;
  assert.deepEqual(Object.keys(shot ?? {}).sort(), ['mimeType', 'shot', 'type'], 'an image is its place, not its data');
  // The place fetches the picture, from that chat only.
  const ev = (await call(instance, '/chat/events?shots=1&after=0&only=' + pics)).events.find((e) => e.data?.toolCallId === 'gen-1');
  // A reader that does not ask for places (a window older than this) still gets the data.
  const old = (await call(instance, '/chat/events?after=0&only=' + pics)).events.find((e) => e.data?.toolCallId === 'gen-1');
  assert.equal(typeof old.data.content[1].content.data, 'string', 'without shots=1 an image keeps its data');
  const place = ev.data.content[1].content.shot;
  const got = await call(instance, `/chat/${pics}/shots/${place}`);
  assert.equal(got.status ?? 200, 200); assert.equal(got.mimeType, 'image/png');
  assert.equal(Buffer.from(got.data, 'base64').subarray(1, 4).toString(), 'PNG');
  assert.equal((await call(instance, `/chat/${heavy}/shots/${place}`)).status, 404, 'another chat\'s picture is not found');
  assert.equal((await call(instance, `/chat/${pics}/shots/${place.split('/')[0]}/9`)).status, 404, 'no ninth image');
});
