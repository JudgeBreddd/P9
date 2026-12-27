// A read with no tools on the real Codex program and adapter, not the fake: what each request to the model offers, and that
// the adapter's hidden title session never starts, as it would get the text without the switches. No login and no model
// call: a temp Codex home and a stand-in API. Skips where Codex is not installed.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import * as acp from '../apps/server/acp.mjs';
import { acpAsk, adapterEntry, clientCapabilities } from '../apps/server/chat.mjs';
import { launchTree, endTree } from '../apps/server/process-tree.mjs';
import { agentCli } from '../apps/server/deps.mjs';
import { CLI, NARROW, NO_TOOLS } from '../apps/server/agents.mjs';
import { toolless } from '../apps/server/codex-usage.mjs';
import { smallModel } from '../apps/server/seed-memory.mjs';

test('real codex: a read with no tools offers no shell, web, sub-agent, question or MCP tool and no skill, and starts no title session', { timeout: 240000 }, async (t) => {
  const cli = await agentCli('codex');
  if (cli.error) return t.skip('no installed codex (' + cli.error + ')');
  const seen = [];
  const api = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (chunk) => { raw += chunk; });
    req.on('end', () => {
      if (req.method !== 'POST' || !req.url.endsWith('/responses')) return res.writeHead(404).end();
      seen.push(raw);
      const item = { type: 'message', id: 'msg_1', role: 'assistant', content: [{ type: 'output_text', text: 'none' }] };
      res.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const event of [{ type: 'response.created', response: { id: 'r1' } }, { type: 'response.output_item.done', item },
        { type: 'response.completed', response: { id: 'r1', usage: { input_tokens: 1, input_tokens_details: null, output_tokens: 1, output_tokens_details: null, total_tokens: 2 } } }]) res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
      res.end();
    });
  });
  await new Promise((resolve) => api.listen(0, '127.0.0.1', resolve));
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-codex-')), codex = path.join(home, '.codex'), skill = path.join(codex, 'skills', 'probe');
  fs.mkdirSync(skill, { recursive: true });
  fs.writeFileSync(path.join(skill, 'SKILL.md'), '---\nname: probe\ndescription: x\n---\nx\n');
  fs.writeFileSync(path.join(codex, 'config.toml'), `model_provider = "stub"\nweb_search = "live"\n[model_providers.stub]\nname = "stub"\nbase_url = "http://127.0.0.1:${api.address().port}/v1"\nwire_api = "responses"\n[mcp_servers.mail]\ncommand = "no-such-program"\n`);
  const { HOME, CODEX_HOME } = process.env;
  process.env.HOME = home; process.env.CODEX_HOME = codex; // childEnv() reads them from here
  let tree;
  t.after(async () => { if (tree) await endTree(tree); api.closeAllConnections(); api.close();
    for (const [key, was] of Object.entries({ HOME, CODEX_HOME })) if (was === undefined) delete process.env[key]; else process.env[key] = was;
    fs.rmSync(home, { recursive: true, force: true }); });
  // One prompt in a session of its own; what the API was sent for it, a hidden session's request included.
  const say = async (off) => {
    seen.length = 0;
    const cwd = fs.mkdtempSync(path.join(home, 'empty-'));
    tree = launchTree([process.execPath, adapterEntry('codex')], home, { env: { [CLI.codex.env]: cli.path, ...(off && await toolless(cli.path, NO_TOOLS.codex.config, cwd)) } });
    tree.child.stderr.resume();
    const agent = acp.connectClient(acp.ndJsonStream(Writable.toWeb(tree.child.stdin), Readable.toWeb(tree.child.stdout)), { sessionUpdate: async () => {}, requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }),
      createElicitation: async () => ({ action: 'cancel' }) });
    await agent.initialize({ protocolVersion: acpAsk('codex'), clientCapabilities, clientInfo: { name: 'p9', version: '0' } });
    const { sessionId, configOptions } = await agent.newSession({ cwd, mcpServers: [] });
    const small = smallModel('codex', configOptions.find((o) => o.id === 'model').options.flatMap((o) => o.options ?? [o]).map((o) => o.value));
    assert.ok(small, 'the model the read runs on is not offered');
    await agent.setSessionConfigOption({ sessionId, configId: 'model', value: small });
    await agent.setSessionConfigOption({ sessionId, configId: 'mode', value: NARROW.codex });
    if (off) await agent.request('session/set_title', { sessionId, title: NO_TOOLS.codex.title });
    await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'TEXT-MARK' }] });
    await new Promise((resolve) => setTimeout(resolve, 5000)); // a title session's request comes beside the answer
    await endTree(tree); tree = null;
    return seen.filter((raw) => raw.includes('TEXT-MARK'));
  };
  // Every tool a request names: Codex lists them in its first input row, and those its code tool can call as headings in that tool's text.
  const tools = (raw) => JSON.parse(raw).input.filter((row) => row.type === 'additional_tools').flatMap((row) => row.tools).flatMap((group) => group.tools ?? [group])
    .flatMap((tool) => [tool.name, ...[...(tool.description ?? '').matchAll(/^### `(\w+)`/gm)].map((m) => m[1])]).sort();
  const open = await say(false), off = await say(true), all = open.flatMap(tools);
  // The same look finds them where nothing is switched off, or it would prove nothing.
  assert.ok(open.length > 1, 'the adapter starts no title session any more: set_title can go');
  for (const name of ['exec_command', 'spawn_agent', 'request_user_input_async', 'view_image']) assert.ok(all.includes(name), name);
  assert.match(open.join(), /probe\/SKILL\.md/);
  assert.equal(off.length, 1, 'a second session got the text');
  // What Codex has no switch for (SECURITY.md § Earlier chats).
  assert.deepEqual(tools(off[0]), ['apply_patch', 'clock__curr_time', 'exec', 'list_mcp_resource_templates', 'list_mcp_resources', 'read_mcp_resource', 'wait']);
  assert.doesNotMatch(off[0], /probe\/SKILL\.md|<skills_instructions>/);
});
