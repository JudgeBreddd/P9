import test from 'node:test';
import assert from 'node:assert/strict';
import { daemon, restart } from './helpers.mjs';
import { call } from './delegate-helpers.mjs';
import { CATALOG } from '../apps/server/agents.mjs';

// R8: model names come from the catalog's ladder; any three different ones do.
const [SMALL, MID, BIG] = CATALOG.find((a) => a.id === 'claude').ladder;

// Settings > New chats start in, as the daemon keeps it (chat-bar:460-704 on the old screen, through its window).
test('/start-defaults: a save merges only its fields, rev counts each save, a window\'s older save is not applied, and all of it survives a restart', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t);
  const get = async () => (await call(instance, '/start-defaults')).body;
  const save = async (set, q = '', extra = {}) => call(instance, '/start-defaults' + q, 'POST', { set, ...extra });
  const rev0 = (await get()).rev;
  // Field-only saves: two picks (or two windows) never put back each other's older value.
  assert.equal((await save({ claude: { model: SMALL } })).status, 200);
  const r = await save({ claude: { effort: 'high' }, codex: { effort: 'low' } });
  assert.deepEqual([r.body.claude.model, r.body.claude.effort, r.body.codex.effort], [SMALL, 'high', 'low'], 'both fields kept');
  assert.equal(r.body.rev, rev0 + 2, 'rev counts each save');
  // Two windows, each with its own count: the later save from window A wins over its own earlier one arriving late.
  assert.equal((await save({ claude: { model: BIG } }, '?window=a&n=2')).body.claude.model, BIG);
  const late = await save({ claude: { model: MID } }, '?window=a&n=1');
  assert.equal(late.status, 200, 'a late save is answered, never an error');
  assert.equal(late.body.stale, true);
  assert.equal(late.body.claude.model, BIG, 'and is not applied');
  // Window B has its own count, so its first save applies.
  assert.equal((await save({ claude: { effort: 'low' } }, '?window=b&n=0')).body.claude.effort, 'low');
  assert.equal((await get()).claude.model, BIG, 'B\'s save of effort left A\'s model');
  // onlyEmpty fills a field only while it is still ''.
  const once = (await save({ claude: { model: SMALL }, codex: { model: 'gpt' } }, '', { onlyEmpty: true })).body;
  assert.deepEqual([once.claude.model, once.codex.model], [BIG, 'gpt']);
  // What is not a save is refused and changes nothing.
  const before = await get();
  for (const body of [{ set: { nobody: { model: 'x' } } }, { set: {} }, { set: { claude: { colour: 'red' } } }, { set: { claude: { model: 'x' } }, other: 1 }])
    assert.equal((await call(instance, '/start-defaults', 'POST', body)).status, 400, JSON.stringify(body));
  assert.equal((await call(instance, '/start-defaults?window=a', 'POST', { set: { claude: { model: 'x' } } })).status, 400, 'a window id without its count');
  assert.deepEqual(await get(), before);
  // A daemon restart keeps them and their rev.
  instance.child.kill('SIGTERM');
  await new Promise((resolve) => instance.child.exitCode !== null ? resolve() : instance.child.once('exit', resolve));
  const again = await restart(t, instance, 'state-2');
  assert.deepEqual((await call(again, '/start-defaults')).body, before);
});
