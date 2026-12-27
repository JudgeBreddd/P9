// CAT-1h: the rest of apps/web reads the agents GET /agents lists, so an agent added as catalog data only shows up in the
// sprint pickers, the loosened-mode warnings and the loosest mode lookup. Kestrel is made up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { LOOSE, LOOSE_SAID } from '../apps/web/src/helpers.mjs';
import * as security from '../apps/web/src/security.mjs';

// As GET /agents lists them (apps/server/agents.mjs publicAgents), trimmed to what the web reads here.
const CLAUDE = { id: 'claude', name: 'Claude Code', short: 'Claude', modes: [{ name: 'Plan', tier: 0 }, { name: 'Manual', tier: 1 }, { name: 'Accept edits', tier: 2 }, { name: 'Auto', tier: 3 }, { name: 'Bypass permissions', tier: 4 }] };
const KESTREL = { id: 'kestrel', name: 'Kestrel Agent', short: 'Kestrel', modes: [{ name: 'Ask first', tier: 1 }, { name: 'Free run', tier: 4 }] };
const NO_LOOSE = { id: 'wren', name: 'Wren', short: 'Wren', modes: [{ name: 'Look only', tier: 0 }] };

test('CAT-1h: a catalog-only agent\'s loosest mode warns in the sprint role picker; the built-in ones stay', () => {
  security.fillAgents([CLAUDE, KESTREL, NO_LOOSE]); // what the chat view's GET /agents read does (CAT-2)
  // /next's sprint setup titles a role's Mode with LOOSE[mode] (next/sprint-setup.tsx): the loosest mode warns, naming the agent.
  assert.match(LOOSE['Free run'], /^Kestrel /, 'its loosest mode warns, naming the agent');
  assert.equal(LOOSE['Ask first'], undefined, 'its asking mode does not warn');
  assert.equal(security.LOOSEST.kestrel, 'Free run', 'the catalog reports its loosest mode');
  assert.equal(security.LOOSEST.wren, undefined, 'an agent with no loosened mode has none');
  assert.equal(security.LOOSEST.claude, 'Bypass permissions');
  assert.equal(security.LOOSEST.codex, undefined, 'an agent the answer leaves out is not offered (CAT-2: GET /agents is the one list)');
  assert.equal(LOOSE['Bypass permissions'], LOOSE_SAID['Bypass permissions'], 'a built-in warning keeps its own words');
  assert.equal(LOOSE['Look only'], undefined);
  console.log('PASS CAT-1h loose: a catalog-only agent\'s loosest mode warns in the sprint picker');
});
