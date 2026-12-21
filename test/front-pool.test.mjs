// Capcom's provider choice (CAPCOM-PLAN.md phase 9): no Settings rows. A worker starts on the provider Capcom names; one
// signed out, or with a fresh reading at 0% left, is refused with the reason and nothing is made, never swapped. With no
// provider named it starts on its parent's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { daemon, root } from './helpers.mjs';
import { call, agent, fake, pause, rows, events } from './delegate-helpers.mjs';

const usage = ['--usage-sdk', path.join(root, 'test/fake-claude-sdk.mjs'), '--codex-usage', path.join(root, 'test/fake-codex-app-server.mjs')];
const read = async (instance, ready) => {
  let limits;
  for (let i = 0; i < 60 && !(limits && ready(limits)); i += 1) { limits = (await call(instance, '/usage')).body.limits; if (!ready(limits ?? {})) await pause(250); }
  assert.ok(limits && ready(limits), 'plans not read: ' + JSON.stringify(limits));
};

test('Capcom pool: Codex named at 0% of its plan left is refused with the reason and nothing made; no provider named starts on the parent\'s', { timeout: 120000 }, async (t) => {
  // Stand-ins: Claude's plan 37% and 63% used (fake-claude-sdk), Codex's 12% and 100% (fake-codex-app-server, full).
  // The daemon starts the usage reader with its own short env, so the mode rides in a wrapper (usage-pace's way).
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-pool-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const full = path.join(dir, 'full.mjs');
  await writeFile(full, `process.env.FAKE_CODEX_USAGE = 'full';\nawait import(${JSON.stringify(path.join(root, 'test/fake-codex-app-server.mjs'))});\n`);
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake, ...usage.slice(0, 2), '--codex-usage', full] }));
  await mkdir(path.join(instance.directory, '.codex'), { recursive: true });
  await writeFile(path.join(instance.directory, '.codex', 'auth.json'), '{}');
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  await read(instance, (l) => l.claude && l.codex?.sevenDay?.usedPercent === 100);
  const p = await agent(t, instance, { front: true });
  const count = (await rows(instance)).length;
  const refused = await p.tool('open_chat', { text: 'hello', title: 'W1', provider: 'codex' });
  assert.deepEqual([refused.error, refused.field], ['provider-refused', 'provider'], JSON.stringify(refused));
  assert.match(refused.detail, /^codex has 0% of its plan left\. Name another provider \(plan_usage\)\.$/);
  assert.equal((await rows(instance)).length, count, 'a refused provider made a chat');
  // Settings > New chats start in for Claude: the worker named nothing, so it runs on that default.
  const seen = (await call(instance, '/chat', 'POST', { provider: 'claude', title: 'Seen' })).body.conversation;
  await call(instance, `/chat/${seen}/prompt`, 'POST', { text: 'hi' });
  for (const end = Date.now() + 20000; !(await events(instance, seen)).some((e) => e.type === 'config');) { assert.ok(Date.now() < end, 'Claude\'s lists'); await pause(100); }
  assert.equal((await call(instance, '/start-defaults', 'POST', { set: { claude: { effort: 'low' } } })).status, 200);
  const made = await p.tool('open_chat', { text: 'config', title: 'W2' });
  assert.ok(made.chat, JSON.stringify(made));
  assert.equal((await rows(instance)).find((c) => c.id === made.chat)?.provider, 'claude', 'a worker with no provider named left its parent\'s');
  // Its config event: the effort it runs on (a Capcom worker's text is wrapped in its brief, so it is not asked).
  const effort = async () => (await events(instance, made.chat)).filter((e) => e.type === 'config').map((e) => JSON.stringify(e.data)).pop()?.match(/"id":"effort"[^}]*"current":"(\w+)"/)?.[1];
  for (const end = Date.now() + 20000; await effort() !== 'low';) { assert.ok(Date.now() < end, 'the worker did not run on the New chats start in default: ' + await effort()); await pause(100); }
  const line = (await p.tool('ledger')).workers[made.chat];
  assert.deepEqual([line.provider, line.why], [undefined, undefined], 'the ledger still says which row and why: ' + JSON.stringify(line));
  console.log('PASS Capcom pool: codex at 0% refused (' + refused.detail + '), W2 on claude, the parent\'s, at the saved default effort low');
});

test('Capcom pool: Codex named while signed out is refused with the reason; Claude named starts; signed in, Codex named starts on Codex', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake, ...usage] }));
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  await read(instance, (l) => l.claude && l.signedOut?.includes('codex'));
  const p = await agent(t, instance, { front: true });
  const out = await p.tool('open_chat', { text: 'hello', title: 'W1', provider: 'codex' });
  assert.deepEqual([out.error, out.field], ['provider-refused', 'provider'], JSON.stringify(out));
  assert.match(out.detail, /^codex is signed out\. Name another provider \(plan_usage\), or ask the user to sign in\.$/);
  const made = await p.tool('open_chat', { text: 'hello', title: 'W2', provider: 'claude' });
  assert.ok(made.chat, JSON.stringify(made));
  // Signed in (12% and 88% used: room left), Codex named starts on Codex.
  await mkdir(path.join(instance.directory, '.codex'), { recursive: true });
  await writeFile(path.join(instance.directory, '.codex', 'auth.json'), '{}');
  await read(instance, (l) => !l.signedOut?.includes('codex') && l.codex?.sevenDay);
  const codex = await p.tool('open_chat', { text: 'hello', title: 'W3', provider: 'codex' });
  assert.equal((await rows(instance)).find((c) => c.id === codex.chat)?.provider, 'codex', JSON.stringify(codex));
  console.log('PASS Capcom pool: signed-out codex refused (' + out.detail + '), claude named started; signed in, codex named started on codex');
});
