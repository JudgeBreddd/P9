// The MCP port outlives the state folder: on Linux that folder is the unit's RuntimeDirectory, which systemd removes at
// every stop, so a port kept there was lost and an agent an update kept running called a dead URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { daemon, restart, ledgerPath } from './helpers.mjs';
import { tokenTaken, KEPT_KEYS } from '../apps/server/chat.mjs';

test('MCP port: a restart with a fresh state folder listens on the same port', { skip: process.platform === 'win32' }, async (t) => {
  const instance = await daemon(t);
  const portFile = path.join(path.dirname(ledgerPath(instance)), 'mcp-port');
  const first = Number(await readFile(portFile, 'utf8'));
  assert.ok(first > 1023, String(first));
  assert.equal(existsSync(path.join(instance.state, 'mcp-port')), false, 'not in the state folder');
  instance.child.kill('SIGTERM');
  await once(instance.child, 'exit');
  const second = await restart(t, instance, 'state-2');
  assert.equal(Number(await readFile(portFile, 'utf8')), first);
  const answer = await fetch(`http://127.0.0.1:${first}/mcp`, { method: 'POST' }).catch((e) => e.cause?.code ?? e.message);
  assert.equal(typeof answer, 'object', 'the new daemon answers on the old port: ' + answer);
  assert.ok(second.child.pid);
});

// An agent an update kept running calls the URL it was given. When this daemon could not bind that port again,
// whoever did gets the agent's calls and its token, so the token is refused; a relay chat or a same-port restart keeps it.
test('MCP port: a kept chat\'s token is refused once the daemon listens on another port than the one its agent calls', () => {
  const now = 'http://127.0.0.1:40001/mcp', old = 'http://127.0.0.1:40000/mcp';
  assert.equal(tokenTaken({ mcpUrl: now }, now), true, 'same port: accepted');
  assert.equal(tokenTaken({ mcpUrl: old }, now), false, 'moved port: refused');
  assert.equal(tokenTaken({ mcpUrl: old }, null), false, 'no listener now: refused');
  assert.equal(tokenTaken({ mcpUrl: null }, now), true, 'relay chat: accepted');
  assert.equal(tokenTaken({ mcpUrl: now, stopping: true }, now), false, 'a stopping chat: refused, as before');
  assert.equal(tokenTaken({}, now, now), true, 'kept by a daemon that did not record the URL, same port: accepted');
  assert.equal(tokenTaken({}, now, old), false, 'kept by a daemon that did not record the URL, moved port: refused');
  assert.equal(tokenTaken({}, now, null), false, 'no last port to judge it by: refused');
  assert.ok(KEPT_KEYS.includes('mcpUrl'), 'the URL is kept across an update, beside the token');
});
