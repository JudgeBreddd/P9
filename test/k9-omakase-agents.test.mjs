import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENTS, loadAgents, askAgent } from '../apps/web/src/k9/omakase.mjs';

// Review #990 round 1: before GET /agents answers (or if it fails) the tile still names the two built-in agents, never `claude 5 h`.
test('the usage tile names Claude and Codex before the agent list loads', async () => {
  const { usageHtml } = await import('../apps/web/src/k9/widgets/usage.mjs');
  const now = Date.now(), w = { fiveHour: { usedPercent: 40, resetsAt: now + 3600e3, windowMins: 300 } };
  const html = usageHtml({ limits: { claude: w, codex: w } }, now);
  assert.match(html, /Claude 5 h/, html);
  assert.match(html, /Codex 5 h/, html);
});

// Review #660 round 2: with no saved pick, Omakase falls back to the first agent offered, so a signed-in agent must come
// before one that is only installed; the installed one stays in the list.
test('Omakase lists signed-in agents before ones only installed', async () => {
  const bridge = { chat: async (action) => action === 'agents'
    ? { status: 200, body: { agents: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }, { id: 'three', name: 'Three' }] } }
    : { status: 200, body: { oneCli: true, two: true, twoCli: true } } };
  await loadAgents(bridge);
  assert.deepEqual(AGENTS.map((a) => a.id), ['two', 'one']);
});

// Mission's usage tile names each agent's plan windows by the catalog's short name, for an agent that is not installed
// too (its usage can still be recorded), not by a list of two agents written in the tile.
test('the usage tile names a catalog agent\'s windows by its short name', async () => {
  const { usageHtml } = await import('../apps/web/src/k9/widgets/usage.mjs');
  const bridge = { chat: async (action) => action === 'agents'
    ? { status: 200, body: { agents: [{ id: 'extra', name: 'Extra Agent CLI', short: 'Extra' }] } } : { status: 200, body: {} } };
  await loadAgents(bridge);
  const now = Date.now(), html = usageHtml({ limits: { extra: { fiveHour: { usedPercent: 40, resetsAt: now + 3600e3, windowMins: 300 } } } }, now);
  assert.match(html, /Extra 5 h/, html);
});

// Waiting's Save and start a chat: the saved answers approved the work, so its chat runs in the agent's mode that acts
// without asking (the catalog's tier 4), through the host's start and through the bare chat calls (the phone). Omakase's
// own sends (no loosest) start as New chat does.
test('askAgent loosest: the chat runs in the agent\'s tier 4 mode; without it, in New chat\'s', async () => {
  const ID = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee', calls = [];
  const bridge = { chat: async (action, body) => { calls.push([action, body]);
    if (action === 'agents') return { status: 200, body: { agents: [{ id: 'one', name: 'One', modes: [{ name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }, { id: 'two', name: 'Two', modes: [{ name: 'Ask', tier: 1 }] }] } };
    if (action === 'setup') return { status: 200, body: { one: true, two: true } };
    return action === 'create' ? { status: 201, body: { conversation: ID } } : { status: 200, body: {} }; } };
  await loadAgents(bridge);
  const asks = [], start = async (ask) => { asks.push(ask); return { how: 'sent', chat: ID }; };
  await askAgent(bridge, 'go', { provider: 'one', start, loosest: true });
  await askAgent(bridge, 'go', { provider: 'one', start });
  await askAgent(bridge, 'go', { provider: 'two', start, loosest: true });
  assert.deepEqual(asks.map((a) => a.mode), ['Free', undefined, undefined], 'the host\'s start gets the tier 4 mode only when asked, and only one the agent has');
  assert.deepEqual(await askAgent(bridge, 'go', { provider: 'one', loosest: true }), { how: 'sent', chat: ID });
  assert.equal(calls.filter(([a]) => a === 'prompt').at(-1)[1].mode, 'Free', 'the bare prompt carries it too');
});
