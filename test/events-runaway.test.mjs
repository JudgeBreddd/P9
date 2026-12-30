// An agent that runs away with memory under its cap (the chat's scope on Linux, its job on Windows): the service writes
// `pressure` (agent-mem) once as it nears the cap and `capped` when its tree ends at the cap, each naming the chat, the
// turn and the open tool's kind.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { authenticated, daemon, http, ledgerPath, root, userBus } from './helpers.mjs';
import { atCap, memoryDelegated, sweepJobFiles } from '../apps/server/process-tree.mjs';

const CAP = 192 << 20;
// Where the chat is slowed, the cap pressure and capped are read against: a Linux chat scope's MemoryHigh (3/4 of its
// MemoryMax, process-tree.mjs), a Windows job's limit.
const NEAR = process.platform === 'win32' ? CAP : Math.floor(CAP * 0.75);
const blackBox = (instance) => path.join(path.dirname(ledgerPath(instance)), 'p9-events.jsonl');
const read = async (file) => (await readFile(file, 'utf8').catch(() => '')).split('\n').filter(Boolean).map((line) => JSON.parse(line));
const until = async (check, ms) => { const end = Date.now() + ms; while (!(await check())) { if (Date.now() > end) return false; await new Promise((r) => setTimeout(r, 250)); } return true; };
const shown = async (file) => JSON.stringify((await read(file)).filter((event) => event.kind !== 'heartbeat' || event.proc === 'agent').slice(-12)).slice(0, 3000);
// Linux: a scope has a cap only where the user manager has the memory controller.
const capped = process.platform === 'win32' || (Object.keys(userBus()).length === 2 && memoryDelegated());

describe('an agent that runs away', { concurrency: 2 }, () => {
// held: under its holder (holders.mjs), as on a server, where the daemon sees the holder's exit and not the agent's.
for (const held of process.platform === 'win32' ? [false] : [false, true]) test(`runaway: an agent near its memory cap writes pressure, and its end at the cap writes capped, with the chat and tool${held ? ', under its holder' : ''}`, { skip: !capped && 'no systemd user bus with the memory controller', timeout: 120000 }, async (t) => {
  const fake = path.join(root, 'test/fake-acp-agent.mjs');
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake],
    env: { ...userBus(), ...(held && { INVOCATION_ID: 'runaway' }), P9_HEARTBEAT_MS: '1000', P9_AGENT_MEM_MAX: String(CAP) } }));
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
  // the cap instead, Stop ends it and its memory then says it was at the cap.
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
  assert.ok(near.mem >= NEAR * 0.9 && near.mem <= CAP * 1.05, JSON.stringify(near));
  assert.ok(['oom-kill', 'at-cap'].includes(end.reason), JSON.stringify(end));
  assert.ok(end.mem >= NEAR * 0.9, JSON.stringify(end));
  console.log(`PASS runaway: pressure at ${near.mem} bytes, capped (${end.reason}) at ${end.mem} of ${CAP}`);
});

test('runaway: a tree counts as capped when killed for memory, failing to allocate, or stopped at 90% of its cap, not otherwise', () => {
  assert.equal(atCap({ oom: true, now: null, max: null, peak: null }), true);
  assert.equal(atCap({ oom: false, hit: true, now: 10, max: 100, peak: 100 }), true, 'a job whose allocation failed just before');
  assert.equal(atCap({ oom: false, now: 90, max: 100 }), true, 'held a little under its MemoryHigh when stopped');
  assert.equal(atCap({ oom: false, now: 89, max: 100 }), false);
  assert.equal(atCap({ oom: false, now: 10, max: 100, peak: 97 }), false, 'a peak from an earlier turn is not this end');
  assert.equal(atCap({ oom: false, now: 99, max: null }), false, 'no cap read: not capped');
  assert.equal(atCap({ oom: false, now: 99, max: 0 }), false, 'a job with no cap');
  assert.equal(atCap(null), false);
  assert.equal(atCap(undefined), false);
});

test('runaway: status files a day old are swept, newer ones and other files kept', async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-jobfiles-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const names = ['p9-job-old.json', 'p9-job-old.json.tmp', 'p9-job-new.json', 'other.json'];
  for (const name of names) await writeFile(path.join(dir, name), '{}');
  const old = new Date(Date.now() - 2 * 86400000);
  for (const name of ['p9-job-old.json', 'p9-job-old.json.tmp', 'other.json']) await utimes(path.join(dir, name), old, old);
  sweepJobFiles(dir);
  assert.deepEqual((await readdir(dir)).sort(), ['other.json', 'p9-job-new.json']);
});
});
