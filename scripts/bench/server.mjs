// Server & data-layer performance benchmark.
// Usage:
//   node --test scripts/bench/server.mjs                  (runs on a synthetic ledger)
//   P9_BENCH_DB=/path/to/copy.db node --test scripts/bench/server.mjs  (runs on a copy of a real ledger)
//   P9_BENCH_OUT=/path/to/metrics.json ...                (optional JSON summary output)
import test from 'node:test';
import path from 'node:path';
import { mkdtempSync, copyFileSync, rmSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import os from 'node:os';
import v8 from 'node:v8';
import vm from 'node:vm';
import zlib from 'node:zlib';
import { openLedger } from '../../apps/server/ledger.mjs';
import { AGENT_IDS } from '../../apps/server/agents.mjs';
import { createChat } from '../../apps/server/chat.mjs';
import { createLifecycle } from '../../apps/server/lifecycle.mjs';
import { seedLedger } from './seed.mjs';

v8.setFlagsFromString('--expose-gc');
const gc = vm.runInNewContext('gc');
const heap = () => { gc(); gc(); return process.memoryUsage().heapUsed; };
const mb = (n) => (n / 1048576).toFixed(2) + ' MB';
const log = (...a) => console.log('PERF', ...a);
const time = (f) => { const a = performance.now(); const r = f(); return [+(performance.now() - a).toFixed(2), r]; };
const atime = async (f) => { const a = performance.now(); const r = await f(); return [+(performance.now() - a).toFixed(2), r]; };
const summarize = (xs) => {
  const s = [...xs].sort((a, b) => a - b);
  return { min: s[0], median: s[s.length >> 1], p95: s[Math.min(s.length - 1, Math.floor(s.length * 0.95))], max: s.at(-1), n: s.length };
};
const fmt = (st) => `min=${st.min} median=${st.median} p95=${st.p95} max=${st.max} ms (n=${st.n})`;

export async function runServerBench({ dbPath = process.env.P9_BENCH_DB, outPath = process.env.P9_BENCH_OUT, quick = false } = {}) {
  const dir = mkdtempSync(path.join(os.tmpdir(), 'p9-bench-server-'));
  const file = path.join(dir, 'p9.db');
  const metrics = { source: dbPath ? 'custom' : 'synthetic', timestamp: new Date().toISOString() };
  let ledger = null;
  try {
    if (dbPath) copyFileSync(dbPath, file);
    else seedLedger(file, quick ? { chats: 8, archived: 2, chunksPerBig: 120, chunksPerChat: 20 } : {});

    let msUpgrade;
    [msUpgrade, ledger] = time(() => openLedger(file));
    ledger.db.close();
    ledger = null;
    let msWarm;
    [msWarm, ledger] = time(() => openLedger(file));
    const db = ledger.db;
    const totalEvents = db.prepare('SELECT count(*) n FROM events').get().n;
    const totalChats = db.prepare('SELECT count(*) n FROM conversations').get().n;
    const liveChats = db.prepare('SELECT count(*) n FROM conversations WHERE archived = 0').get().n;
    metrics.ledger = { openUpgradeMs: msUpgrade, openSteadyMs: msWarm, events: totalEvents, chats: totalChats, liveChats };
    log('S0 openLedger first-upgrade:', msUpgrade, 'ms; steady-state:', msWarm, 'ms; events=' + totalEvents, 'chats=' + totalChats, 'live=' + liveChats);

    const fakeAdapter = path.join(import.meta.dirname, '..', '..', 'test', 'fake-acp-agent.mjs');
    const chat = createChat({ ledger, workspace: dir, adapterOverride: fakeAdapter, instance: 'bench', lifecycle: createLifecycle() });
    try {
      const [uCold] = time(() => ledger.usage());
      const [uWarm] = time(() => ledger.usage());
      metrics.usage = { coldMs: uCold, warmMs: uWarm };
      log('S1 usage() cold:', uCold, 'ms; warm:', uWarm, 'ms');

      const listRuns = []; let rows;
      const listN = quick ? 4 : 11;
      for (let i = 0; i < listN; i += 1) { const [m, r] = time(() => chat.list()); listRuns.push(m); rows = r; }
      const listJson = JSON.stringify({ conversations: rows });
      const listGz = zlib.gzipSync(listJson, { level: 1 });
      const listWarm = summarize(listRuns.slice(1));
      metrics.list = { coldMs: listRuns[0], warm: listWarm, chats: rows.length, jsonBytes: listJson.length, gzipBytes: listGz.length };
      log('S2 chat.list() cold:', listRuns[0], 'ms; warm:', fmt(listWarm), '; chats=' + rows.length);
      log('S2 list payload:', mb(listJson.length), 'JSON,', mb(listGz.length), 'gzipped');

      const big = db.prepare('SELECT c.id, c.title, (SELECT count(*) FROM events e WHERE e.conversation = c.id) n FROM conversations c WHERE c.archived = 0 ORDER BY n DESC LIMIT 1').get();
      log('S3 biggest live chat:', big.id.slice(0, 8), 'events=' + big.n);

      const tailRuns = []; let tailRes;
      for (let i = 0; i < (quick ? 3 : 10); i += 1) { const [m, r] = time(() => ledger.tail([big.id], Infinity, 200)); tailRuns.push(m); tailRes = r; }
      const tailStats = summarize(tailRuns);
      metrics.tail = { ...tailStats, returned: tailRes.events.length, jsonBytes: JSON.stringify(tailRes).length };
      log('S3 ledger.tail(big, 200):', fmt(tailStats), '; returned=' + tailRes.events.length, 'payload=' + mb(metrics.tail.jsonBytes));

      const evRuns = []; let evRes;
      for (let i = 0; i < (quick ? 2 : 5); i += 1) { const [m, r] = await atime(() => chat.events(0, 0, [big.id], undefined, 200, true)); evRuns.push(m); evRes = r; }
      const evStats = summarize(evRuns);
      metrics.events = { ...evStats, returned: evRes.events.length, jsonBytes: JSON.stringify(evRes).length };
      log('S4 chat.events(tail=200, shots=true):', fmt(evStats), '; returned=' + evRes.events.length, 'payload=' + mb(metrics.events.jsonBytes));

      metrics.search = {};
      for (const q of quick ? ['build'] : ['build', 'memory guard', 'zzqxnomatchzz']) {
        const sRuns = []; let hits = 0;
        for (let i = 0; i < (quick ? 2 : 5); i += 1) {
          const [m, r] = await atime(() => chat.search(q));
          sRuns.push(m);
          hits = r?.hits?.length ?? 0;
        }
        const st = summarize(sRuns);
        metrics.search[q] = { ...st, hits };
        log('S5 search', JSON.stringify(q), fmt(st), 'hits=' + hits);
      }

      const victim = db.prepare('SELECT c.id, (SELECT count(*) FROM events e WHERE e.conversation = c.id) n FROM conversations c WHERE archived = 1 ORDER BY n LIMIT 1').get();
      if (victim) {
        const [delMs] = time(() => ledger.remove(victim.id));
        const [afterUsageMs] = time(() => ledger.usage());
        metrics.delete = { events: victim.n, deleteMs: delMs, usageAfterMs: afterUsageMs };
        log('S6 delete archived chat (' + victim.n + ' events):', delMs, 'ms; usage() after:', afterUsageMs, 'ms');
      }

      const { applyEvent } = await import('../../apps/web/src/chat-events.mjs');
      const { toMessages } = await import('../../apps/web/src/next/live-store.mjs');
      const { mdReply } = await import('../../apps/web/src/helpers.mjs');
      metrics.clientData = {};
      for (const n of quick ? [200] : [200, 2000, 10000]) {
        const sample = db.prepare('SELECT cursor, conversation, type, data, at FROM events WHERE conversation = ? ORDER BY cursor DESC LIMIT ?').all(big.id, n).reverse();
        const before = heap();
        const s = { id: big.id, agent: AGENT_IDS[0], events: [], held: [] };
        const [applyMs] = time(() => {
          for (const r of sample) {
            let data; try { data = JSON.parse(r.data); } catch { data = {}; }
            try { applyEvent(s, { ...r, cursor: Number(r.cursor), data }, null, {}); } catch {}
          }
        });
        const held = heap() - before;
        const per = []; let msgs;
        for (let i = 0; i < (quick ? 3 : 10); i += 1) { const [m, r] = time(() => toMessages(s)); per.push(m); msgs = r; }
        const texts = s.events.filter((e) => typeof e.text === 'string').map((e) => e.text).sort((a, b) => b.length - a.length);
        const text = texts[0] ?? '';
        const mdRuns = [];
        for (let i = 0; i < (quick ? 2 : 5); i += 1) { const [m] = time(() => mdReply.parse(text)); mdRuns.push(m); }
        const tmStats = summarize(per), mdStats = summarize(mdRuns);
        metrics.clientData[n] = { applyMs, heapBytes: held, toMessages: tmStats, messageCount: msgs?.length ?? 0, mdReply: mdStats, mdChars: text.length };
        log(`S7 ${n} events: apply=${applyMs} ms, heap=${mb(held)}, toMessages=${fmt(tmStats)} (${msgs?.length} msgs), mdReply(${text.length}c)=${fmt(mdStats)}`);
      }

      metrics.workers = {};
      if (!quick) {
        for (const [name, start] of [
          ['memory', async () => (await import('../../apps/server/memory.mjs')).startMemory({ ledgerFile: file, file: path.join(dir, 'memory.db'), workspace: dir })],
          ['telemetry', async () => (await import('../../apps/server/telemetry.mjs')).startTelemetry({ ledgerFile: file, file: path.join(dir, 'telemetry.db'), cgroup: {}, sampleMs: 3_600_000 })],
        ]) {
          const rss0 = process.memoryUsage().rss; let peak = rss0;
          const tick = setInterval(() => { peak = Math.max(peak, process.memoryUsage().rss); }, 50);
          let w = null;
          try {
            const a = performance.now(); w = await start(); await w.idle(); const m = Math.round(performance.now() - a);
            metrics.workers[name] = { coldStartMs: m, peakDeltaBytes: peak - rss0 };
            log(`S8 ${name} worker cold start: ${m} ms, peak +${mb(peak - rss0)}`);
          } finally {
            clearInterval(tick);
            await w?.close();
          }
        }
      }
    } finally {
      await chat.shutdown();
    }
    if (outPath) writeFileSync(outPath, JSON.stringify(metrics, null, 2));
    return metrics;
  } finally {
    try { ledger?.db?.close(); } catch {}
    rmSync(dir, { recursive: true, force: true });
  }
}

if (Boolean(process.argv[1]) && import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href) {
  test('server & data-layer benchmark', { timeout: 1_800_000 }, async () => {
    await runServerBench();
  });
}
