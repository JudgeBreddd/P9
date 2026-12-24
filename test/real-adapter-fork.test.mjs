// Fork with the real agents, not the fake: does each agent say it can fork a session, and is session/fork routed?
// No session and no model call: a temp HOME (no login), and an unknown session for the fork call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import * as acp from '../apps/server/acp.mjs';
import { acpAsk, adapterEntry, clientCapabilities } from '../apps/server/chat.mjs';
import { launchTree, endTree } from '../apps/server/process-tree.mjs';
import { agentCli, locate } from '../apps/server/deps.mjs';
import { ACP_ARGS, ADAPTER, AGENT_IDS, BINARY, CLI } from '../apps/server/agents.mjs';

// An agent with an adapter starts from P9's own copy; one without (its installed program speaks ACP itself) is skipped
// on a machine that has none, as is Codex, whose adapter only runs an installed codex.
for (const provider of AGENT_IDS) {
  test('real ' + provider + ': initialize says whether a session can be forked, and session/fork is routed', { timeout: 60000 }, async (t) => {
    const cli = CLI[provider] ? await agentCli(provider) : {};
    const program = ADAPTER[provider] ? process.execPath : await locate(BINARY[provider]);
    if (!program || (provider !== 'claude' && cli.error)) return t.skip('no installed ' + BINARY[provider]);
    const home = await mkdtemp(path.join(os.tmpdir(), 'p9-fork-'));
    process.env.HOME = home; // launchTree passes childEnv(), which reads HOME from here
    const tree = launchTree(ADAPTER[provider] ? [program, adapterEntry(provider)] : [program, ...ACP_ARGS[provider]], home, cli.path ? { env: { [CLI[provider].env]: cli.path } } : {});
    t.after(() => endTree(tree));
    let stderr = '';
    tree.child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    const agent = acp.connectClient(acp.ndJsonStream(Writable.toWeb(tree.child.stdin), Readable.toWeb(tree.child.stdout)), { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      createElicitation: async () => ({ action: 'cancel' }) });
    const timeout = (what) => new Promise((resolve, reject) => setTimeout(() => reject(new Error(what + ' timed out; stderr: ' + stderr)), 30000));
    // The same call as chat.mjs connect(), with the ACP version P9 asks this agent for.
    const init = await Promise.race([agent.initialize({ protocolVersion: acpAsk(provider), clientCapabilities }), timeout('initialize')]);
    console.log('REAL ' + provider + ' initialize: ' + JSON.stringify({ protocolVersion: init.protocolVersion, agent: init.agentInfo, capabilities: init.agentCapabilities }));
    // Routed: an unknown session is refused by the fork handler, not with method-not-found (-32601).
    const { result, error } = await Promise.race([agent.request('session/fork', { sessionId: 'p9-no-such-session', cwd: home, mcpServers: [] })
      .then((result) => ({ result }), (error) => ({ error })), timeout('session/fork')]);
    console.log('REAL ' + provider + ' session/fork, unknown session: ' + JSON.stringify({ result, code: error?.code, message: error?.message, data: error?.data }));
    assert.ok(init.agentCapabilities?.sessionCapabilities?.fork, 'fork advertised to P9 on protocol ' + init.protocolVersion);
    assert.notEqual(error?.code, -32601, 'the method is routed');
    assert.equal(result?.sessionId, undefined, 'an unknown session is not forked');
  });
}
