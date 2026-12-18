// The MCP port outlives the state folder: on Linux that folder is the unit's RuntimeDirectory, which systemd removes at
// every stop, so a port kept there was lost and an agent an update kept running called a dead URL.
import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { daemon, restart, ledgerPath } from './helpers.mjs';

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
