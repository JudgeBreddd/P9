// Capcom's provider choice (CAPCOM-PLAN.md phase 7): a Capcom worker with no provider named takes the free Settings >
// Delegation row whose plan has the most room (plan_usage's numbers), and its ledger line says which and why; a first row with no reading keeps row order.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { daemon, root } from './helpers.mjs';
import { call, agent, fake, pause, rows } from './delegate-helpers.mjs';

test('Capcom pool: with Codex\'s plan near its limit and Claude\'s roomier, a Capcom worker starts on Claude and the ledger says why', { timeout: 120000 }, async (t) => {
  // Stand-ins: Claude's plan 37% and 63% used (fake-claude-sdk), Codex's 12% and 88% (fake-codex-app-server).
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake, '--usage-sdk', path.join(root, 'test/fake-claude-sdk.mjs'),
    '--codex-usage', path.join(root, 'test/fake-codex-app-server.mjs')] }));
  await mkdir(path.join(instance.directory, '.codex'), { recursive: true });
  await writeFile(path.join(instance.directory, '.codex', 'auth.json'), '{}');
  // Codex is the first row, so row order alone would start Codex.
  await call(instance, '/delegation', 'POST', { start: 'agent', max: 20, workers: [{ agent: 'codex', model: '', effort: '' }, { agent: 'claude', model: '', effort: '' }] });
  let limits;
  for (let i = 0; i < 60 && !(limits?.claude && limits?.codex); i += 1) { limits = (await call(instance, '/usage')).body.limits; if (!(limits?.claude && limits?.codex)) await pause(250); }
  assert.ok(limits?.claude && limits?.codex, 'both plans read: ' + JSON.stringify(limits));
  const p = await agent(t, instance, { front: true });
  const made = await p.tool('open_chat', { text: 'hello', title: 'W1' });
  assert.ok(made.chat, JSON.stringify(made));
  const provider = async (id) => (await rows(instance)).find((c) => c.id === id)?.provider;
  assert.equal(await provider(made.chat), 'claude', 'the roomier plan, not the first row');
  const line = (await p.tool('ledger')).workers[made.chat];
  assert.equal(line.provider, 'claude');
  assert.equal(line.why, 'most plan room: claude 37% left, codex 12% left');
  console.log('PASS Capcom pool: W1 on ' + line.provider + ' (' + line.why + ')');
});

test('Capcom pool: a first row with no plan reading (Codex signed out) keeps row order, though Claude has room', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake, '--usage-sdk', path.join(root, 'test/fake-claude-sdk.mjs'),
    '--codex-usage', path.join(root, 'test/fake-codex-app-server.mjs')] }));
  await call(instance, '/delegation', 'POST', { start: 'agent', max: 20, workers: [{ agent: 'codex', model: '', effort: '' }, { agent: 'claude', model: '', effort: '' }] });
  let limits;
  for (let i = 0; i < 60 && !limits?.claude; i += 1) { limits = (await call(instance, '/usage')).body.limits; if (!limits?.claude) await pause(250); }
  assert.ok(limits?.claude && !limits?.codex?.sevenDay, 'Claude read, Codex not: ' + JSON.stringify(limits));
  const p = await agent(t, instance, { front: true });
  const made = await p.tool('open_chat', { text: 'hello', title: 'W1' });
  assert.ok(made.chat, JSON.stringify(made));
  assert.equal((await rows(instance)).find((c) => c.id === made.chat)?.provider, 'codex', 'the first row, not passed over for having no reading');
  const line = (await p.tool('ledger')).workers[made.chat];
  assert.equal(line.why, undefined);
  console.log('PASS Capcom pool: unread first row kept (' + JSON.stringify(line) + ')');
});
