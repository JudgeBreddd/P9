// AGY (Antigravity) ACP adapter integration: ACP v2 + automatic fallback to ACP v1, models, effort (thought_level),
// permission modes, usage & cache tokens, external sign-in guard, telemetry, and memory.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { acpAsk } from '../apps/server/chat.mjs';
import { placeAgents } from '../apps/server/deps.mjs';
import { startTelemetry, project } from '../apps/server/telemetry.mjs';
import { DatabaseSync } from 'node:sqlite';

const fake = path.join(root, 'test/fake-agy-acp-agent.mjs');
const start = (t, env = {}) => daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake], env }));
const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ ...r, body: JSON.parse(r.text) }));

async function until(instance, match, after = 0) {
  const seen = [];
  for (let i = 0; i < 30; i += 1) {
    const { body } = await call(instance, `/chat/events?after=${after}&wait=2000`);
    seen.push(...body.events); after = body.cursor;
    const hit = body.events.find(match);
    if (hit) return { hit, seen, cursor: hit.cursor };
  }
  throw new Error('event-timeout: ' + JSON.stringify(seen.slice(-6)));
}

const says = (seen) => seen.filter((e) => e.type === 'update' && e.data.sessionUpdate === 'agent_message_chunk').map((e) => e.data.content?.text ?? '');

test('agy: external sign-in is refused cleanly, setup detects agy sign-in file, and placeAgents skips external binaries', async (t) => {
  const instance = await start(t);
  const login = await call(instance, '/setup/login', 'POST', { agent: 'agy' });
  assert.equal(login.status, 400);
  assert.equal(login.body.error, 'external-sign-in');

  const before = await call(instance, '/setup');
  assert.equal(before.status, 200);
  assert.equal(before.body.agy, false);
  assert.equal(typeof before.body.agyCli, 'boolean');

  const agyDir = path.join(instance.directory, '.gemini', 'antigravity-cli');
  await mkdir(agyDir, { recursive: true });
  await writeFile(path.join(agyDir, 'antigravity-oauth-token'), '{}\n');
  const after = await call(instance, '/setup');
  assert.equal(after.status, 200);
  // Review 670 #5: the sign-in file alone is not ready; agy must be installed too.
  assert.equal(after.body.agy, after.body.agyCli);
  await mkdir(path.join(instance.directory, '.local', 'bin'), { recursive: true });
  await writeFile(path.join(instance.directory, '.local', 'bin', process.platform === 'win32' ? 'agy.cmd' : 'agy'), '#!/bin/sh\n', { mode: 0o755 }); // r3 8
  const installed = await call(instance, '/setup');
  assert.deepEqual([installed.body.agy, installed.body.agyCli], [true, true]);

  // placeAgents must skip external-binary agents without throwing or writing a launcher.
  const bin = path.join(instance.directory, 'bin');
  const placed = await placeAgents(['agy'], { bin, daemon: root });
  assert.deepEqual(placed, []);
});

test('agy: a chat with no agy installed says so plainly, on the failed start\'s own path (review 670 #2, r3 2)', async (t) => {
  const empty = await mkdtemp(path.join(os.tmpdir(), 'p9-no-agy-'));
  t.after(() => rm(empty, { recursive: true, force: true }));
  const instance = await daemon(t, undefined, false, async () => ({ args: [], path: empty }));
  const created = await call(instance, '/chat', 'POST', { provider: 'agy' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation;
  for (const [n, text] of [[1, 'hi'], [2, 'hi again']]) {
    // r3 1: a failed start leaves the chat stopped, so the second send fails the same way, not turn-running.
    const sent = await call(instance, `/chat/${id}/prompt`, 'POST', { text });
    assert.deepEqual([sent.status, sent.body.error], [502, 'adapter-start-failed'], 'send ' + n);
    const { hit } = await until(instance, (e) => e.conversation === id && e.type === 'error' && e.cursor > (instance.seen ?? 0));
    instance.seen = hit.cursor;
    assert.match(hit.data.message, /^AGY is not installed on this computer, and it does not come with P9\./);
  }
});

test('agy: ACP v2 runs models, effort (thought_level), modes, usage_update and cache tokens end-to-end', async (t) => {
  assert.equal(acpAsk('agy', {}), 2);
  assert.equal(acpAsk('agy', { P9_ACP_VERSION: '1' }), 1);

  const instance = await start(t);
  const created = await call(instance, '/chat', 'POST', { provider: 'agy' });
  assert.equal(created.status, 201, created.text);
  const id = created.body.conversation;

  // Send a prompt with explicit permission mode and model; fake agent verifies v2 set_config_option includes type.
  const sent = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hello-v2', mode: 'Accept edits', model: 'gemini-4-carbon' });
  assert.equal(sent.status, 202, sent.text);
  const done = await until(instance, (e) => e.conversation === id && e.type === 'turn-end');
  assert.equal(done.hit.data.stopReason, 'end_turn');
  assert.deepEqual(done.hit.data.usage, { inputTokens: 1200, outputTokens: 85, cachedReadTokens: 900, cachedWriteTokens: 150, thoughtTokens: 40, totalTokens: 2375 });

  const all = (await call(instance, '/chat/events?after=0')).body.events.filter((e) => e.conversation === id);
  assert.ok(says(all).some((s) => s.includes('v2:mode=accept-edits:model=gemini-4-carbon:effort=medium:hello-v2')), JSON.stringify(says(all)));

  // Config options (model + thought_level) and context usage_update reached P9's ledger.
  const cfg = all.findLast((e) => e.type === 'config')?.data;
  assert.ok(cfg?.model?.options?.some((o) => o.value === 'gemini-4-neon'), JSON.stringify(cfg));
  assert.ok(cfg?.pickers?.some((p) => p.id === 'thought_level' && p.options?.some((o) => o.value === 'xhigh')), JSON.stringify(cfg));
  const ctx = all.find((e) => e.type === 'update' && e.data.sessionUpdate === 'usage_update')?.data;
  assert.deepEqual({ used: ctx?.used, size: ctx?.size }, { used: 18667, size: 1048576 });

  // The window is offered only the modes agy's session listed, plus its start-only Bypass permissions mode.
  assert.deepEqual((await call(instance, '/agents')).body.agents.find((a) => a.id === 'agy').modes.map((m) => m.name), ['Plan', 'Default', 'Accept edits', 'Bypass permissions']);

  // Change effort (thought_level) and mode via P9's prompt body, then verify both took effect on the second turn.
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'second-v2', mode: 'Plan', config: { thought_level: 'high' } })).status, 202);
  await until(instance, (e) => e.conversation === id && e.type === 'turn-end', done.cursor);
  const all2 = (await call(instance, '/chat/events?after=0')).body.events.filter((e) => e.conversation === id);
  assert.ok(says(all2).some((s) => s.includes('v2:mode=plan:model=gemini-4-carbon:effort=high:second-v2')), JSON.stringify(says(all2)));

  // Verify usage endpoint reports the agy context window and accumulated tokens + cache.
  const usage = await call(instance, '/usage');
  assert.equal(usage.status, 200);
  assert.ok(usage.body.contexts.some((c) => c.conversation === id && c.provider === 'agy' && c.used === 18667 && c.size === 1048576), JSON.stringify(usage.body.contexts));
  assert.ok(usage.body.totals.cachedTokens >= 900, JSON.stringify(usage.body.totals));
});

test('agy: Bypass permissions launches with flag in Unrestricted mode, retires on protection or lock, rechecks before spawn, and survives a failed first start', async (t) => {
  const instance = await start(t);
  const chat = async () => (await call(instance, '/chat', 'POST', { provider: 'agy' })).body.conversation;
  const errorOf = async (id, after = 0) => (await until(instance, (e) => e.conversation === id && e.type === 'error' && e.cursor > after, after)).hit.data.message;

  // File protection is on (not Unrestricted): refused before anything starts.
  const guarded = await chat();
  const no = await call(instance, `/chat/${guarded}/prompt`, 'POST', { text: 'x', mode: 'Bypass permissions' });
  assert.deepEqual([no.status, no.body.error], [409, 'bypass-refused']);
  assert.match(await errorOf(guarded), /needs Unrestricted mode/);

  await call(instance, '/file-protection', 'POST', { on: false });

  // First message: agy gets --dangerously-skip-permissions, keeps it, and refuses switching away.
  const id = await chat();
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'go', mode: 'Bypass permissions' })).status, 202);
  const first = await until(instance, (e) => e.conversation === id && e.type === 'turn-end');
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'again', mode: 'Bypass permissions' })).status, 202);
  const second = await until(instance, (e) => e.conversation === id && e.type === 'turn-end', first.cursor);
  const left = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'leave', mode: 'Default' });
  assert.deepEqual([left.status, left.body.error], [409, 'bypass-refused']);
  const all = (await call(instance, '/chat/events?after=0')).body.events.filter((e) => e.conversation === id);
  assert.ok(says(all).some((s) => s.includes('mode=skip:default:') && s.endsWith(':go')), JSON.stringify(says(all)));
  assert.ok(says(all).some((s) => s.includes('mode=skip:') && s.endsWith(':again')), JSON.stringify(says(all)));
  assert.equal(all.findLast((e) => e.type === 'mode')?.data.mode, 'bypass');

  // Turning File protection back on stops the running bypass chat and refuses new prompts.
  assert.equal((await call(instance, '/file-protection', 'POST', { on: true })).status, 200);
  const stoppedProtect = await until(instance, (e) => e.conversation === id && e.type === 'stopped', second.cursor);
  assert.equal((await call(instance, '/chat')).body.conversations.find((c) => c.id === id)?.state, 'stopped');
  const blockedProtect = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'after protect' });
  assert.deepEqual([blockedProtect.status, blockedProtect.body.error], [409, 'bypass-refused']);

  // Turning File protection off again lets the bypass chat resume with its flag; turning Agent lock on stops it too.
  assert.equal((await call(instance, '/file-protection', 'POST', { on: false })).status, 200);
  assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'resumed' })).status, 202);
  const resumed = await until(instance, (e) => e.conversation === id && e.type === 'turn-end', stoppedProtect.cursor);
  const afterResume = (await call(instance, '/chat/events?after=' + stoppedProtect.cursor)).body.events.filter((e) => e.conversation === id);
  assert.ok(says(afterResume).some((s) => s.includes('mode=skip:') && s.endsWith(':resumed')), JSON.stringify(says(afterResume)));

  assert.equal((await call(instance, '/agent-lock', 'POST', { on: true })).status, 200);
  await until(instance, (e) => e.conversation === id && e.type === 'stopped', resumed.cursor);
  assert.equal((await call(instance, '/chat')).body.conversations.find((c) => c.id === id)?.state, 'stopped');
  const blockedLock = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'after lock' });
  assert.deepEqual([blockedLock.status, blockedLock.body.error], [409, 'bypass-refused']);
  assert.equal((await call(instance, '/agent-lock', 'POST', { on: false })).status, 200);

  // A chat that already started normally cannot switch to Bypass permissions.
  const later = await chat();
  assert.equal((await call(instance, `/chat/${later}/prompt`, 'POST', { text: 'plain', mode: 'Default' })).status, 202);
  await until(instance, (e) => e.conversation === later && e.type === 'turn-end');
  const late = await call(instance, `/chat/${later}/prompt`, 'POST', { text: 'now bypass', mode: 'Bypass permissions' });
  assert.deepEqual([late.status, late.body.error], [409, 'bypass-refused']);
  assert.match(await errorOf(later), /only before a chat's first message/);

  // A failed first start does not use up the one chance to pick Bypass permissions, and list.started stays false so the mode menu still offers it.
  const { fillAgents, modeAllowed } = await import('../apps/web/src/security.mjs');
  fillAgents((await call(instance, '/agents')).body.agents);
  await writeFile(path.join(instance.workspace, 'fail-new'), '');
  const retried = await chat();
  const failed = await call(instance, `/chat/${retried}/prompt`, 'POST', { text: 'first fail', mode: 'Default' });
  assert.equal(failed.status, 502, failed.text);
  const afterFail = (await call(instance, '/chat')).body.conversations.find((c) => c.id === retried);
  assert.equal(afterFail?.started, false, 'failed first start keeps started=false on chat list');
  assert.equal(modeAllowed('agy', 'Bypass permissions', { unrestricted: true, started: afterFail.started }), true, 'mode menu still offers Bypass after failed first start');
  await rm(path.join(instance.workspace, 'fail-new'));
  assert.equal((await call(instance, `/chat/${retried}/prompt`, 'POST', { text: 'now bypass works', mode: 'Bypass permissions' })).status, 202);
  await until(instance, (e) => e.conversation === retried && e.type === 'turn-end');
  const afterOk = (await call(instance, '/chat')).body.conversations.find((c) => c.id === retried);
  assert.equal(afterOk?.started, true, 'successful start sets started=true on chat list');
  assert.equal(modeAllowed('agy', 'Bypass permissions', { unrestricted: true, started: afterOk.started }), false, 'mode menu hides Bypass after successful start');
  const retriedEvents = (await call(instance, '/chat/events?after=0')).body.events.filter((e) => e.conversation === retried);
  assert.ok(says(retriedEvents).some((s) => s.includes('mode=skip:') && s.endsWith(':now bypass works')), JSON.stringify(says(retriedEvents)));
});

test('agy: Bypass permissions rechecks Unrestricted right before spawn after async awaits', async (t) => {
  const instance = await start(t, { P9_NOTE_MS: '400' });
  await call(instance, '/file-protection', 'POST', { on: false });
  const id = (await call(instance, '/chat', 'POST', { provider: 'agy' })).body.conversation;
  const sending = call(instance, `/chat/${id}/prompt`, 'POST', { text: 'race', mode: 'Bypass permissions' });
  await new Promise((r) => setTimeout(r, 100));
  assert.equal((await call(instance, '/file-protection', 'POST', { on: true })).status, 200);
  const res = await sending;
  assert.deepEqual([res.status, res.body.error], [409, 'bypass-refused']);
  const events = (await call(instance, '/chat/events?after=0')).body.events.filter((e) => e.conversation === id);
  assert.equal(events.some((e) => e.type === 'connected' || e.type === 'turn-end'), false, 'never spawned or ran with bypass flag');
});

test('agy: automatic fallback to ACP v1 when server answers protocolVersion 1 or refuses v2', async (t) => {
  for (const flag of ['v1-only', 'refuse-v2']) {
    const instance = await start(t);
    await writeFile(path.join(instance.workspace, flag), '');
    const id = (await call(instance, '/chat', 'POST', { provider: 'agy' })).body.conversation;
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hi-' + flag, mode: 'Plan', model: 'gemini-4-hydrogen' })).status, 202);
    const done = await until(instance, (e) => e.conversation === id && (e.type === 'turn-end' || e.type === 'error'));
    assert.equal(done.hit.type, 'turn-end', flag + ': ' + JSON.stringify(done.hit.data));
    assert.equal(done.hit.data.usage?.cachedReadTokens, 900);
    assert.equal(done.hit.data.usage?.thoughtTokens, 40);
    const all = (await call(instance, '/chat/events?after=0')).body.events.filter((e) => e.conversation === id);
    assert.ok(says(all).some((s) => s.includes(`v1:mode=plan:model=gemini-4-hydrogen:effort=medium:hi-${flag}`)), flag + ': ' + JSON.stringify(says(all)));
  }
});

test('agy: telemetry schema accepts agy turns with cache and reasoning tokens', async (t) => {
  const cid = '11111111-1111-4111-8111-111111111111';
  assert.equal(project({ cursor: 1, conversation: cid, type: 'created', data: { provider: 'agy', folder: '' }, at: 1000 }).provider, 'agy');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-agy-tel-'));
  const ledgerPath = path.join(dir, 'p9.db'), telPath = path.join(dir, 'telemetry.db');
  const ledger = new DatabaseSync(ledgerPath);
  ledger.exec(`CREATE TABLE conversations (id TEXT PRIMARY KEY, provider TEXT, folder TEXT, title TEXT, created INTEGER);
    CREATE TABLE events (cursor INTEGER PRIMARY KEY AUTOINCREMENT, conversation TEXT, type TEXT, data TEXT, at INTEGER);`);
  ledger.prepare("INSERT INTO conversations VALUES (?, 'agy', '', 'AGY test', 1000)").run(cid);
  ledger.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'created', '{\"provider\":\"agy\",\"folder\":\"\"}', 1000)").run(cid);
  ledger.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'user', '{\"text\":\"hi\"}', 1005)").run(cid);
  ledger.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'config', '{\"model\":{\"current\":\"gemini-4-neon\"}}', 1010)").run(cid);
  ledger.prepare("INSERT INTO events (conversation, type, data, at) VALUES (?, 'turn-end', '{\"stopReason\":\"end_turn\",\"usage\":{\"inputTokens\":1200,\"outputTokens\":85,\"cachedReadTokens\":900,\"cachedWriteTokens\":150,\"thoughtTokens\":40}}', 1500)").run(cid);
  ledger.close();
  const tel = startTelemetry({ ledgerFile: ledgerPath, file: telPath, sampleMs: 0 });
  t.after(async () => {
    await tel.close();
    await rm(dir, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
  });
  await tel.idle();
  await tel.close();
  const ro = new DatabaseSync(telPath, { readOnly: true });
  const rows = ro.prepare("SELECT provider, model, input_tokens, output_tokens, cached_read_tokens, cached_write_tokens, thought_tokens FROM turns WHERE provider = 'agy'").all();
  ro.close();
  assert.equal(rows.length, 1);
  assert.deepEqual({ ...rows[0] }, { provider: 'agy', model: 'gemini-4-neon', input_tokens: 1200, output_tokens: 85, cached_read_tokens: 900, cached_write_tokens: 150, thought_tokens: 40 });
});

// #670 usage: agy answers /usage itself in print mode (no turn). The poll's read turns its Gemini group into the 5 h and
// 7 d windows and each other group into a named weekly row the meters read, from agy 1.5.13's real answer; a missing agy or no limits throws, never agy's text.
test('agy usage: /usage in print mode becomes the 5 h and 7 d windows; failures name no account', async (t) => {
  const { limitsOf, readOnce, READ_ARGS } = await import('../apps/server/agy-usage.mjs');
  const { READERS } = await import('../apps/server/limits.mjs');
  const real = { status: 'SUCCESS', num_turns: 0, command: { name: 'usage', data: { groups: [
    { name: 'Gemini Models', buckets: [{ id: 'gemini-weekly', window: 'weekly', remaining_fraction: 0.7729105353355408, reset_time: '2026-12-09T01:58:31Z' },
      { id: 'gemini-5h', window: '5h', remaining_fraction: 1, reset_time: '2026-12-02T17:46:41Z' }] },
    { name: 'Claude and GPT models', buckets: [{ id: '3p-weekly', window: 'weekly', remaining_fraction: 1, reset_time: '1970-01-01T00:00:00Z' },
      { id: '3p-5h', window: '5h', remaining_fraction: 0.5, reset_time: '2026-12-02T18:00:00Z' }] }] } } };
  // Review 670 #8: every group shows, under agy's own name; the unused group's 1970 reset is no reset time.
  assert.deepEqual(limitsOf(real), { five_hour: { used_percentage: 0, resets_at: '2026-12-02T17:46:41Z' }, seven_day: { used_percentage: 22.7, resets_at: '2026-12-09T01:58:31Z' },
    group: 'Gemini Models', five_hour_g1: { used_percentage: 50, resets_at: '2026-12-02T18:00:00Z', name: 'Claude and GPT models' },
    seven_day_g1: { used_percentage: 0, resets_at: null, name: 'Claude and GPT models' } });
  // r3 6: with no Gemini group, the first group is the main reading.
  assert.equal(limitsOf({ command: { data: { groups: [real.command.data.groups[1]] } } }).five_hour.used_percentage, 50);
  const swapped = { ...real, command: { ...real.command, data: { groups: [...real.command.data.groups].reverse() } } };
  assert.deepEqual(limitsOf(swapped), limitsOf(real), 'the Gemini group is found by its buckets, not by place');
  assert.throws(() => limitsOf({ response: 'Unknown command' }), /no plan limits/);
  const shown = await READERS['agy-live']({ polled: { windows: limitsOf(real), at: 2000 }, live: { windows: { five_hour: { used_percentage: 50 } }, at: 1000 } });
  assert.deepEqual([shown.fiveHour.usedPercent, shown.sevenDay.usedPercent, shown.sevenDay.windowMins, shown.sevenDay.resetsAt, shown.asOf], [0, 22.7, 10080, Date.parse('2026-12-09T01:58:31Z'), 2000], 'the newer poll wins');
  assert.deepEqual([shown.group, shown.models], ['Gemini Models', [{ name: 'Claude and GPT models', usedPercent: 50, resetsAt: Date.parse('2026-12-02T18:00:00Z'), windowMins: 300 },
    { name: 'Claude and GPT models', usedPercent: 0, resetsAt: null, windowMins: 10080 }]]);
  const { planWindows } = await import('../apps/web/src/helpers.mjs');
  assert.deepEqual(planWindows(shown).map(([label]) => label), ['Session · Gemini Models', 'Weekly · Gemini Models', 'Session · Claude and GPT models', 'Weekly · Claude and GPT models']);
  const { limitLine } = await import('../apps/web/src/helpers.mjs');
  assert.match(limitLine('AGY', shown, 3000).text, /^Gemini Models: 5 h /); // r3 7
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-agy-usage-'));
  t.after(() => rm(dir, { recursive: true }));
  const bin = path.join(dir, 'agy');
  await writeFile(bin, `#!/bin/sh\n[ "$*" = "${READ_ARGS.join(' ')}" ] || { echo "you@example.com: bad args" >&2; exit 2; }\necho '${JSON.stringify(real)}'\n`, { mode: 0o755 });
  assert.equal((await readOnce(bin)).seven_day.used_percentage, 22.7);
  await writeFile(bin, '#!/bin/sh\necho "you@example.com is signed out" >&2; exit 1\n', { mode: 0o755 });
  await assert.rejects(readOnce(bin), (e) => e.message === 'agy ended with an error');
  await assert.rejects(readOnce(path.join(dir, 'none')), (e) => e.message === 'agy not found');
});
