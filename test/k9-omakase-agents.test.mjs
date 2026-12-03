import { test } from 'node:test';
import assert from 'node:assert/strict';
import { AGENTS, loadAgents } from '../apps/web/src/k9/omakase.mjs';

// Review #660 round 2: with no saved pick, Omakase falls back to the first agent offered, so a signed-in agent must come
// before one that is only installed; the installed one stays in the list.
test('Omakase lists signed-in agents before ones only installed', async () => {
  const bridge = { chat: async (action) => action === 'agents'
    ? { status: 200, body: { agents: [{ id: 'one', name: 'One' }, { id: 'two', name: 'Two' }, { id: 'three', name: 'Three' }] } }
    : { status: 200, body: { oneCli: true, two: true, twoCli: true } } };
  await loadAgents(bridge);
  assert.deepEqual(AGENTS.map((a) => a.id), ['two', 'one']);
});
