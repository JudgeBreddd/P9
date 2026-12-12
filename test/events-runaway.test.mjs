// An agent that runs away with memory under its cap (the chat's scope on Linux, its job on Windows): the service writes
// `pressure` (agent-mem) once as it nears the cap and `capped` when its tree ends at the cap, each naming the chat, the
// turn and the open tool's kind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { authenticated, daemon, http, ledgerPath, root, userBus } from './helpers.mjs';
import { atCap } from '../apps/server/process-tree.mjs';

const CAP = 192 << 20;
const blackBox = (instance) => path.join(path.dirname(ledgerPath(instance)), 'p9-events.jsonl');
const read = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const until = async (check, ms) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 250)); } return true; };
const shown = async (file) => JSON.stringify((await read(file)).filter((event) => event.kind !== 'heartbeat' || event.proc === 'agent').slice(-12)).slice(0, 3000);
const capped = process.platform === 'win32' || Object.keys(userBus()).length === 2;

test('runaway: an agent near its memory cap writes pressure, and its end at the cap writes capped, with the chat and tool', { skip: !capped && 'no systemd user bus', timeout: 120000 }, async (t) => {
  const fake = path.join(root, 'test/fake-acp-agent.mjs');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake],
    env: { ...userBus(), P9_HEARTBEAT_MS: '1000', P9_AGENT_MEM_MAX: String(CAP) } }));
  const file = blackBox(instance);
  const call = (route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) });
  const created = await call('/chat', 'POST', { provider: 'claude' });
  assert.equal(created.status, 201, created.text);
  const chat = JSON.parse(created.text).conversation;
  assert.equal((await call(`/chat/${chat}/prompt`, 'POST', { text: 'mem-runaway ' + CAP }).then((r) => r.status)), 202);
  const ours = async (kind) => (await read(file)).filter((event) => event.kind === kind && event.chat === chat);
  assert.ok(await until(async () => (await ours('pressure')).some((event) => event.reason === 'agent-mem'), 60000), await shown(file));
  // The cap ends the tree on its own (the kernel's OOM kill, or the job's failed allocation); where swap lets it sit at
  // the cap instead, Stop ends it and its peak says it reached the cap.
  if (!(await until(async () => (await ours('capped')).length > 0, 30000))) {
    assert.equal((await call(`/chat/${chat}/stop`, 'POST')).status, 200);
    assert.ok(await until(async () => (await ours('capped')).length > 0, 15000), await shown(file));
  }
  const events = (await read(file)).filter((event) => event.chat === chat && ['pressure', 'capped'].includes(event.kind));
  const pressure = events.filter((event) => event.kind === 'pressure' && event.reason === 'agent-mem');
  assert.equal(pressure.length, 1, 'one pressure line per crossing: ' + JSON.stringify(events));
  assert.equal(events.at(-1).kind, 'capped', 'pressure comes before capped: ' + JSON.stringify(events));
  const [near, end] = [pressure[0], events.at(-1)];
  for (const event of [near, end]) {
    assert.equal(event.proc, 'agent', JSON.stringify(event));
    assert.equal(event.tool, 'execute', JSON.stringify(event));
    assert.equal(typeof event.turn, 'string', JSON.stringify(event));
  }
  assert.ok(near.mem >= CAP * 0.9 && near.mem <= CAP * 1.05, JSON.stringify(near));
  assert.ok(['oom-kill', 'at-cap'].includes(end.reason), JSON.stringify(end));
  assert.ok(end.mem >= CAP * 0.95, JSON.stringify(end));
  console.log(`PASS runaway: pressure at ${near.mem} bytes, capped (${end.reason}) at ${end.mem} of ${CAP}`);
});

test('runaway: a tree counts as capped when killed for memory or its peak reached 95% of its cap, not otherwise', () => {
  assert.equal(atCap({ oom: true, peak: null, max: null }), true);
  assert.equal(atCap({ oom: false, peak: 95, max: 100 }), true);
  assert.equal(atCap({ oom: false, peak: 94, max: 100 }), false);
  assert.equal(atCap({ oom: false, peak: 99, max: null }), false, 'no cap read: not capped');
  assert.equal(atCap({ oom: false, peak: 99, max: 0 }), false, 'a job with no cap');
  assert.equal(atCap(null), false);
  assert.equal(atCap(undefined), false);
});
