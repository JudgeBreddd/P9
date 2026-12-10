import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENTS, loadAgents } from '../apps/web/src/k9/omakase.mjs';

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
