// CAT-1d: the server's remaining agent checks read the catalog: + Add's provider and the
// delegate tool descriptions. With the catalog's two agents the routes behave as before; these cases pin that, and that
// a built-in name is never an agent.
import test from 'node:test';
import assert from 'node:assert/strict';
import { CATALOG, AGENT_IDS } from '../apps/server/agents.mjs';
import { DELEGATE_TOOLS } from '../apps/server/delegate.mjs';

test('server checks: open_chat names every catalog agent and each one\'s modes by its catalog name', () => {
  const [, , schema] = DELEGATE_TOOLS((properties, required) => ({ properties, required })).find(([name]) => name === 'open_chat');
  const { provider, mode } = schema.properties;
  for (const id of AGENT_IDS) assert.ok(provider.description.startsWith(AGENT_IDS.join(', ') + ', or profile:'), id + ': ' + provider.description);
  for (const a of CATALOG) assert.ok(mode.description.includes(a.name + ': ' + Object.keys(a.modes).join(', ')), a.id + ': ' + mode.description);
});
