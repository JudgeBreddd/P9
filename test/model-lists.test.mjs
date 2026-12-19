// O47 (0.1.9): each agent's model lists come from the agent, are kept by the daemon, and are read fresh once per daemon
// run without a chat. MC-16: the option a new session starts on is named the default.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { daemon, restart, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const call = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...JSON.parse(result.text) }));
const until = async (check, what, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const start = (t, files = {}) => daemon(t, undefined, false, async ({ workspace }) => {
  for (const [name, text] of Object.entries(files)) fs.writeFileSync(path.join(workspace, name), text);
  return { args: ['--acp-override', fake] };
});
const stop = async (instance) => { instance.child.kill('SIGTERM'); await new Promise((resolve) => instance.child.exitCode !== null ? resolve() : instance.child.once('exit', resolve)); };
const lists = async (instance, fresh = true) => (await call(instance, '/chat' + (fresh ? '?lists=fresh' : ''))).lists;
// Asks for a fresh read and waits until it is over.
const read = async (instance) => { let l; await until(async () => { l = await lists(instance); return ['claude', 'codex'].every((a) => l[a] && l[a].state !== 'loading'); }, 'the fresh read ended'); return l; };
const values = (list) => list.model.options.map((o) => o.value);
const calls = (instance) => fs.readFileSync(path.join(instance.workspace, 'calls.log'), 'utf8').split('\n').filter(Boolean).sort();
const MODELS = [{ value: 'default', name: 'Default (recommended)' }, { value: 'opus', name: 'Opus' }, { value: 'haiku', name: 'Haiku' }];
const setModels = (instance, list) => fs.writeFileSync(path.join(instance.workspace, 'models.json'), JSON.stringify(list));

test('lists: read fresh once per daemon run with no chat and no prompt; kept over a restart; an added model appears and a dropped one goes', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { 'calls.log': '' });
  assert.deepEqual(await lists(instance, false), { claude: null, codex: null, agy: null }, 'nothing kept, and a plain list starts no read');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.deepEqual(calls(instance), [], 'no agent started');
  const first = await lists(instance);
  assert.deepEqual([first.claude?.state, first.codex?.state], ['loading', 'loading']);
  await lists(instance); // a second ask while the first is on
  const got = await read(instance);
  assert.deepEqual([got.claude.state, got.codex.state], ['ok', 'ok']);
  assert.deepEqual(values(got.claude), ['default', 'opus', 'haiku']);
  assert.equal(got.claude.def.model, 'default', 'MC-16: what a new session starts on');
  assert.equal(got.claude.def.pickers.effort, 'medium');
  assert.ok(got.codex.pickers.some((p) => p.id === 'collaboration_mode'), 'each agent has its own lists');
  await lists(instance); await new Promise((resolve) => setTimeout(resolve, 1000));
  assert.deepEqual(calls(instance), ['agy new', 'claude new', 'codex new'], 'one session per agent, never a prompt, never a second read');
  assert.deepEqual((await call(instance, '/chat')).conversations, [], 'no chat was made');
  // The agent adds a model and drops one: the next daemon run has the kept list at once, then the new one.
  setModels(instance, [...MODELS.filter((m) => m.value !== 'haiku'), { value: 'nova', name: 'Nova' }]);
  await stop(instance);
  const second = await restart(t, instance, 'state-2');
  const kept = await lists(second, false);
  assert.equal(kept.claude.state, 'kept'); assert.deepEqual(values(kept.claude), ['default', 'opus', 'haiku'], 'kept over the restart');
  assert.deepEqual(values((await read(second)).claude), ['default', 'opus', 'nova']);
  console.log('PASS lists: one fresh read per daemon run, no prompt, kept over a restart, added and dropped models follow the agent');
});

test('lists: a chat\'s own report updates them; a pick in the chat does not move the default', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await read(instance);
  setModels(instance, [...MODELS, { value: 'nova', name: 'Nova' }]);
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello', model: 'nova' });
  await until(async () => values((await lists(instance)).claude).includes('nova'), 'the running chat\'s list is the kept one');
  const now = (await lists(instance)).claude;
  assert.equal(now.def.model, 'default', 'the default is the agent\'s, not this chat\'s pick');
  console.log('PASS lists: a live report replaces the kept list; the default stays the agent\'s own');
});

test('lists: no read while the agent lock is on; a signed-out agent fails quietly and keeps the last list', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { 'calls.log': '' });
  await call(instance, '/agent-lock', 'POST', { on: true });
  assert.deepEqual(await lists(instance), { claude: null, codex: null, agy: null });
  await new Promise((resolve) => setTimeout(resolve, 1500));
  assert.deepEqual(calls(instance), [], 'locked: no agent started');
  await call(instance, '/agent-lock', 'POST', { on: false });
  assert.equal((await read(instance)).claude.state, 'ok');
  fs.writeFileSync(path.join(instance.workspace, 'signed-out'), '');
  await stop(instance);
  const second = await restart(t, instance, 'state-2');
  const got = await read(second);
  assert.equal(got.claude.state, 'failed'); assert.deepEqual(values(got.claude), ['default', 'opus', 'haiku'], 'the last list stays');
  assert.deepEqual((await call(second, '/chat')).conversations, [], 'the daemon still answers');
  console.log('PASS lists: locked reads nothing; signed out says failed and keeps the last list');
});

test('lists: Stop All waits for a read in flight', { timeout: 120000 }, async (t) => {
  const instance = await start(t, { 'calls.log': '', 'slow-lists': '' });
  assert.equal((await lists(instance)).claude.state, 'loading');
  assert.equal((await call(instance, '/stop-all', 'POST')).result, 'stopped');
  const after = await lists(instance, false);
  assert.deepEqual([after.claude.state, after.codex.state], ['ok', 'ok'], 'the read was over when Stop All answered');
  console.log('PASS lists: Stop All waited for the read');
});

// The shared lists module (model-lists.mjs), as both screens use it: only a newer report replaces a kept list, a chat's own
// report too, and a loading list says so; only the agents named are read.
test('model-lists: a newer report wins, an older one never puts an old list back, loading is reported', async () => {
  const l = await import('../apps/web/src/model-lists.mjs'), m = (v) => ({ current: v, options: [{ value: v, name: v }] });
  assert.equal(l.takeLists({ claude: { state: 'ok', at: 5, model: m('first'), pickers: [{ id: 'effort' }], def: { model: 'first' } } }, ['claude']), false);
  assert.deepEqual([l.lastModels.claude.current, l.listsAt.claude, l.listState.claude, l.listDef.claude.model, l.lastPickers.claude.length], ['first', 5, 'ok', 'first', 1]);
  l.takeLists({ claude: { state: 'kept', at: 3, model: m('second') } }, ['claude']);
  assert.equal(l.lastModels.claude.current, 'first', 'an older read keeps the newer list');
  assert.equal(l.listState.claude, 'kept');
  l.newLists('claude', 4, m('second'));
  assert.equal(l.lastModels.claude.current, 'first', 'an older chat report keeps it too');
  l.newLists('claude', 6, m('second'));
  assert.deepEqual([l.lastModels.claude.current, l.lastPickers.claude.length], ['second', 1], 'a newer chat report replaces only what it carries');
  assert.equal(l.takeLists({ codex: { state: 'loading', at: 1, model: m('third') } }, ['claude']), false, 'an agent not named is not read');
  assert.equal(l.lastModels.codex, undefined);
  assert.equal(l.takeLists({ codex: { state: 'loading', at: 1, model: m('third') } }, ['claude', 'codex']), true, 'named, its loading list is read');
  assert.deepEqual([l.pickerKind({ category: 'thought_level' }), l.pickerKind({ id: 'reasoning_effort', name: '' }), l.pickerKind({ category: 'collaboration_mode' }), l.pickerKind({ category: 'model_config' })], ['effort', 'effort', 'collab', 'model']);
});
