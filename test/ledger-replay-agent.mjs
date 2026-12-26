// Replay agent, run as an --acp-override: plays a stored chat's shape (test/fixtures/replay/<name>.json, made by
// scripts/export-chat.mjs) back to P9. The fixture is named by P9_REPLAY_FIXTURE, and P9_REPLAY_SPEED sets the speed
// (default 1); a test sets both in a small launcher that imports this file, since --acp-override takes only a path.
// Initialize and session/new answer as the recorded Claude adapter did (test/fixtures/acp/claude.json); each session/prompt streams the next turn's updates as session/update,
// waiting min(gap, 300 ms) / speed before each, then ends the turn. A prompt past the last turn ends at once. Permission
// requests and questions were never stored as updates, so the replay never waits on a click.
import { readFileSync } from 'node:fs';
import { createInterface } from 'node:readline';

const read = (name) => JSON.parse(readFileSync(new URL(name, import.meta.url), 'utf8'));
const chat = read(`./fixtures/replay/${process.env.P9_REPLAY_FIXTURE}.json`);
const speed = Number(process.env.P9_REPLAY_SPEED) || 1;
// The v1 handshake for every provider: the stored updates are v1 (P9 stores what its v2 bridge hands on).
const recorded = read('./fixtures/acp/claude.json').lines;
// The adapter's recorded reply to the first request with this method, or {}.
const replyTo = (method) => {
  const at = recorded.findIndex((line) => line.dir === 'in' && line.msg.method === method);
  const reply = at === -1 ? undefined : recorded.slice(at + 1).find((line) => line.dir === 'out' && !line.msg.method && line.msg.id === recorded[at].msg.id);
  return structuredClone(reply?.msg.result ?? {});
};
const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));
const cancelled = new Set();
let next = 0, sessions = 0;

createInterface({ input: process.stdin }).on('line', async (text) => {
  const { id, method, params } = JSON.parse(text);
  if (!method) return; // a reply to something we never ask
  if (method === 'session/cancel') { cancelled.add(params.sessionId); return; }
  if (id === undefined) return;
  if (method === 'session/new') return send({ id, result: { ...replyTo(method), sessionId: `replay-${++sessions}` } });
  // A set answers with the value asked for, as the real adapters do: P9 starts no chat whose mode is not confirmed.
  if (method === 'session/set_config_option') {
    const { configOptions = [], ...rest } = replyTo(method);
    return send({ id, result: { ...rest, configOptions: configOptions.map((o) => o.id === params.configId ? { ...o, currentValue: params.value } : o) } });
  }
  if (method !== 'session/prompt') return send({ id, result: replyTo(method) });
  cancelled.delete(params.sessionId);
  for (const { gap, update } of chat.turns[next++]?.updates ?? []) {
    await sleep(Math.min(gap, 300) / speed);
    if (cancelled.has(params.sessionId)) return send({ id, result: { stopReason: 'cancelled' } });
    send({ method: 'session/update', params: { sessionId: params.sessionId, update } });
  }
  send({ id, result: { stopReason: 'end_turn' } });
});
process.stdin.on('end', () => process.exit(0));
