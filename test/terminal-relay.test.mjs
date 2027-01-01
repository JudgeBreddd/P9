// The desktop dock's socket over main's IPC relay. main answers terminalOpen with the socket's serial, and tells the page
// the open and each frame on another channel, so either can arrive first.
import test from 'node:test';
import assert from 'node:assert/strict';
import { TAKEN, desktopSocket } from '../apps/web/src/terminal-relay.mjs';

function bridge() {
  let listener = null, answer = null;
  const sent = [], closed = [];
  const p9 = {
    onTerminal: (f) => { listener = f; },
    terminalOpen: () => new Promise((resolve) => { answer = resolve; }),
    terminalSend: (serial, frame) => sent.push([serial, frame]),
    terminalClose: (serial) => closed.push(serial),
  };
  return { p9, sent, closed, tell: (serial, m) => listener(serial, m), answer: (serial) => { answer(serial); return new Promise((r) => setImmediate(r)); } };
}

test('Terminal relay: an open and a lease that arrive before the serial still open the socket, and keys go out', async () => {
  const b = bridge(), socket = desktopSocket(b.p9)('id');
  const seen = [];
  socket.onopen = () => seen.push('open');
  socket.onmessage = (e) => seen.push(e.data);
  b.tell(7, { open: true });
  b.tell(7, { text: '{"lease":"00"}' });
  b.tell(6, { text: 'an older socket' });
  assert.equal(socket.readyState, 0);
  await b.answer(7);
  assert.equal(socket.readyState, 1);
  assert.deepEqual(seen, ['open', '{"lease":"00"}']);
  socket.send('keys');
  assert.deepEqual(b.sent, [[7, 'keys']]);
});

test('Terminal relay: a socket closed before the serial came back stays closed, and main\'s side is closed when the serial comes', async () => {
  const b = bridge(), socket = desktopSocket(b.p9)('id');
  let opened = false;
  socket.onopen = () => { opened = true; };
  b.tell(3, { open: true });
  socket.close();
  await b.answer(3);
  assert.equal(socket.readyState, 3);
  assert.equal(opened, false);
  assert.deepEqual(b.closed, [3], 'main\'s side closed once its serial came');
});

test('Terminal relay: a newer terminal takes the one line, and the older one is told, also when it had lost it', async () => {
  const b = bridge(), open = desktopSocket(b.p9), told = [];
  const first = open('one'); first.onclose = (e) => told.push(['one', e.code]);
  await b.answer(1); b.tell(1, { open: true });
  const second = open('two'); second.onclose = (e) => told.push(['two', e.code]);
  assert.deepEqual([told, first.readyState], [[['one', TAKEN]], 3]);
  await b.answer(2); b.tell(2, { open: true }); b.tell(2, { close: 1006 });
  open('three');
  assert.deepEqual(told.slice(1), [['two', 1006], ['two', TAKEN]]);
});
