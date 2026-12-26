// A changed system prompt with the real Claude program and adapter, not the fake: Claude records a session's prompt at its
// first turn and sends that record on every resume. A front chat's start asks for no record (chat.mjs connect), and this
// proves the resumed session then takes the new prompt with its history, and that the prompt's text stays the same between
// turns, which the prompt cache needs. No login and no model call: a temp HOME and a stand-in API.
import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import * as acp from '../apps/server/acp.mjs';
import { acpAsk, adapterEntry, clientCapabilities } from '../apps/server/chat.mjs';
import { launchTree, endTree } from '../apps/server/process-tree.mjs';
import { agentCli } from '../apps/server/deps.mjs';
import { CLI } from '../apps/server/agents.mjs';

test('real claude: a resumed session takes a changed prompt when no record is asked for, and keeps the old one otherwise', { timeout: 240000 }, async (t) => {
  const cli = await agentCli('claude');
  if (cli.error) return t.skip('no installed claude (' + cli.error + ')');
  const seen = [];
  const api = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (!req.url.includes('/v1/messages') || req.url.includes('count_tokens')) return res.writeHead(200, { 'content-type': 'application/json' }).end('{"input_tokens":1}');
      const body = JSON.parse(raw), message = { id: 'msg_1', type: 'message', role: 'assistant', model: body.model, content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } };
      seen.push(body);
      if (!body.stream) return res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ ...message, content: [{ type: 'text', text: 'ok' }], stop_reason: 'end_turn' }));
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [{ type: 'message_start', message }, { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } }, { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text: 'ok' } },
        { type: 'content_block_stop', index: 0 }, { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } }, { type: 'message_stop' }]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-prompt-'));
  process.env.HOME = home; // launchTree passes childEnv(), which reads HOME from here
  const env = { [CLI.claude.env]: cli.path, CLAUDE_CONFIG_DIR: path.join(home, 'claude'), ANTHROPIC_BASE_URL: 'http://127.0.0.1:' + api.address().port, ANTHROPIC_API_KEY: 'stand-in', CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: '1' };
  let tree, agent, sessionId;
  t.after(async () => { await endTree(tree); api.closeAllConnections(); api.close(); });
  const start = async (prompt) => {
    if (tree) await endTree(tree);
    tree = launchTree([process.execPath, adapterEntry('claude')], home, { env });
    agent = acp.connectClient(acp.ndJsonStream(Writable.toWeb(tree.child.stdin), Readable.toWeb(tree.child.stdout)), { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      createElicitation: async () => ({ action: 'cancel' }) });
    await agent.initialize({ protocolVersion: acpAsk('claude'), clientCapabilities });
    const at = { cwd: home, mcpServers: [], ...prompt };
    if (sessionId) await agent.resumeSession({ sessionId, ...at }); else ({ sessionId } = await agent.newSession(at));
  };
  // What the API was sent for this message: the system prompt's text (the billing line aside) and the conversation.
  const say = async (text) => {
    await agent.prompt({ sessionId, prompt: [{ type: 'text', text }] });
    const body = seen.filter((b) => JSON.stringify(b.messages).includes(text)).at(-1);
    return { system: body.system.map((b) => b.text).filter((x) => !x.startsWith('x-anthropic-billing')).join('\n'), history: JSON.stringify(body.messages) };
  };
  const recorded = (text) => ({ systemPrompt: { mode: 'append', content: [{ type: 'text', text }] } });
  const fresh = (append) => ({ _meta: { systemPrompt: { append, snapshot: false } } });

  await start(recorded('PROMPT-ONE'));
  assert.match((await say('message-one')).system, /PROMPT-ONE/);
  await start(fresh('PROMPT-TWO'));
  const two = await say('message-two'), next = await say('message-three');
  assert.match(two.system, /PROMPT-TWO/);
  assert.doesNotMatch(two.system, /PROMPT-ONE/);
  assert.match(two.history, /message-one/);
  assert.equal(next.system, two.system, 'the prompt changed between two turns');
  await start(fresh('PROMPT-TWO'));
  assert.equal((await say('message-four')).system, two.system, 'the prompt changed over a restart');
  await start(fresh('PROMPT-THREE'));
  assert.match((await say('message-five')).system, /PROMPT-THREE/);
  // Why every start asks for it. Once this fails, Claude takes a new prompt by itself and RECORDS_PROMPT can go.
  await start(recorded('PROMPT-FOUR'));
  assert.match((await say('message-six')).system, /PROMPT-ONE/);
  console.log('PASS real claude: a changed prompt reaches a resumed session, its history kept');
});
