// Fork with the real agents, not the fake: does each agent say it can fork a session, and is session/fork routed?
// No session and no model call: a temp HOME (no login), and an unknown session for the fork call.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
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
const startHome = process.env.HOME; // each test below points HOME elsewhere and puts this back
for (const provider of AGENT_IDS) {
  test('real ' + provider + ': initialize says whether a session can be forked, and session/fork is routed', { timeout: 60000 }, async (t) => {
    const cli = CLI[provider] ? await agentCli(provider) : {};
    const program = ADAPTER[provider] ? process.execPath : await locate(BINARY[provider]);
    if (!program || (provider !== 'claude' && cli.error)) return t.skip('no installed ' + BINARY[provider]);
    const home = await mkdtemp(path.join(os.tmpdir(), 'p9-fork-'));
    process.env.HOME = home; // launchTree passes childEnv(), which reads HOME from here
    const tree = launchTree(ADAPTER[provider] ? [program, adapterEntry(provider)] : [program, ...ACP_ARGS[provider]], home, cli.path ? { env: { [CLI[provider].env]: cli.path } } : {});
    t.after(() => endTree(tree));
    t.after(() => { process.env.HOME = startHome; return rm(home, { recursive: true, force: true }); });
    let stderr = '';
    tree.child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    const agent = acp.connectClient(acp.ndJsonStream(Writable.toWeb(tree.child.stdin), Readable.toWeb(tree.child.stdout)), { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      createElicitation: async () => ({ action: 'cancel' }) });
    const timeout = (what) => new Promise((resolve, reject) => setTimeout(() => reject(new Error(what + ' timed out; stderr: ' + stderr)), 30000).unref());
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

// A real fork, with real turns: set P9_REAL_FORK_HOME to a writable home folder that holds the agents' logins. Four
// short turns per agent. It proves a fork of the whole chat knows both words, a fork at the cursor announced after
// the first reply knows only the first, and prints every cursor the agent announced and where it came in the stream.
const realHome = process.env.P9_REAL_FORK_HOME;
for (const provider of AGENT_IDS) {
  test('real ' + provider + ': a fork of the whole chat, and one at an earlier reply', { timeout: 900000, skip: !realHome && 'P9_REAL_FORK_HOME is not set' }, async (t) => {
    const cli = CLI[provider] ? await agentCli(provider) : {};
    const program = ADAPTER[provider] ? process.execPath : await locate(BINARY[provider]);
    if (!program || (provider !== 'claude' && cli.error)) return t.skip('no installed ' + BINARY[provider]);
    process.env.HOME = realHome;
    const cwd = await mkdtemp(path.join(os.tmpdir(), 'p9-fork-real-'));
    const tree = launchTree(ADAPTER[provider] ? [program, adapterEntry(provider)] : [program, ...ACP_ARGS[provider]], cwd, cli.path ? { env: { [CLI[provider].env]: cli.path } } : {});
    t.after(() => endTree(tree));
    t.after(() => { process.env.HOME = startHome; return rm(cwd, { recursive: true, force: true }); });
    let stderr = '';
    tree.child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
    const updates = [];
    const agent = acp.connectClient(acp.ndJsonStream(Writable.toWeb(tree.child.stdin), Readable.toWeb(tree.child.stdout)), { sessionUpdate: async (params) => { updates.push(params); },
      requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }), createElicitation: async () => ({ action: 'cancel' }) });
    const bounded = (what, work, ms = 180000) => Promise.race([work, new Promise((resolve, reject) => setTimeout(() => reject(new Error(what + ' timed out; stderr: ' + stderr)), ms).unref())]);
    const init = await bounded('initialize', agent.initialize({ protocolVersion: acpAsk(provider), clientCapabilities: { ...clientCapabilities, session: { cursors: {} } } }));
    // One turn; the reply's text is what the agent said in that session from here on.
    const say = async (sessionId, text) => {
      const from = updates.length;
      const done = await bounded('prompt', agent.prompt({ sessionId, prompt: [{ type: 'text', text }] }));
      const reply = updates.slice(from).filter((u) => u.sessionId === sessionId && u.update?.sessionUpdate === 'agent_message_chunk').map((u) => u.update.content?.text ?? '').join('');
      console.log('REAL ' + provider + ' turn: ' + JSON.stringify({ text, reply, stopReason: done?.stopReason }));
      return reply;
    };
    const source = (await bounded('session/new', agent.newSession({ cwd, mcpServers: [] }))).sessionId;
    await say(source, 'The first secret word is PLUM. Reply with only: ok');
    const second = updates.length;
    await say(source, 'The second secret word is KITE. Reply with only: ok');
    const kinds = updates.map((u, at) => ({ at, session: u.sessionId === source ? 'source' : 'other', kind: u.update?.sessionUpdate, cursor: u.update?.cursorId, capabilities: u.update?.capabilities, anchor: u.update?.anchor, messageId: u.update?.messageId }));
    console.log('REAL ' + provider + ' stream (second prompt sent at ' + second + '): ' + JSON.stringify(kinds.filter((k, i) => k.kind === 'cursor_update' || kinds[i - 1]?.kind !== k.kind)));
    const cursors = kinds.filter((k) => k.kind === 'cursor_update' && k.session === 'source' && k.capabilities?.fork);
    const firstSaid = kinds.find((k) => k.at >= second && k.kind === 'agent_message_chunk')?.at ?? Infinity;
    // The point after the first reply: the newest fork cursor announced before the second reply began.
    const early = cursors.findLast((k) => k.at < firstSaid);
    const ask = 'Which secret words were you told in this conversation? Reply with only the words.';
    const whole = await bounded('session/fork', agent.request('session/fork', { sessionId: source, cwd, mcpServers: [] }));
    console.log('REAL ' + provider + ' fork of the whole chat: ' + JSON.stringify({ sessionId: whole.sessionId, keys: Object.keys(whole) }));
    assert.ok(whole.sessionId && whole.sessionId !== source, 'the fork is a new session');
    const all = await say(whole.sessionId, ask);
    assert.match(all, /PLUM/i); assert.match(all, /KITE/i);
    if (!early) { console.log('RESULT real ' + provider + ' (protocol ' + init.protocolVersion + '): whole chat forks; NO fork cursor was announced after the first reply, so an earlier reply cannot be forked. Cursors: ' + JSON.stringify(cursors)); return; }
    const part = await bounded('session/fork at a cursor', agent.request('session/fork', { sessionId: source, cursorId: early.cursor, cwd, mcpServers: [] }));
    const some = await say(part.sessionId, ask);
    assert.match(some, /PLUM/i); assert.doesNotMatch(some, /KITE/i, 'a fork at the first reply does not know what came after');
    console.log('RESULT real ' + provider + ' (protocol ' + init.protocolVersion + '): whole chat forks; a fork at cursor ' + early.cursor + ' knows only the first word. ' + cursors.length + ' fork cursors announced.');
  });
}
