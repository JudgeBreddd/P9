// The owner's AGY_CLI_DISABLE_AUTO_UPDATE reaches the agents P9 starts (child-env.mjs ALLOW): agy's background updater
// otherwise opens a console that takes the focus on Windows. Everything else in the daemon's environment still stays behind.
import test from 'node:test';
import assert from 'node:assert/strict';
import { childEnv } from '../apps/server/child-env.mjs';

for (const platform of ['win32', 'linux']) test('AGY_CLI_DISABLE_AUTO_UPDATE passes, a token does not (' + platform + ')', () => {
  const env = childEnv({ PATH: '/bin', HOME: '/h', USERPROFILE: 'C:\\h', AGY_CLI_DISABLE_AUTO_UPDATE: 'true', P9_MCP_TOKEN: 'planted' }, platform);
  assert.equal(env.AGY_CLI_DISABLE_AUTO_UPDATE, 'true');
  assert.equal(env.P9_MCP_TOKEN, undefined);
});
