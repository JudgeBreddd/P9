// The real claude-agent-acp with a stand-in Claude Code (test/fixtures/stand-in-claude.mjs): a Claude Code plugin can start a
// run of its own between turns, as one does right after it compacted the chat. A prompt sent while that run is under way
// waits for it, and is answered at its own end, not at the plugin's: answered early, P9 shows a working chat as idle.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { Readable, Writable } from 'node:stream';
import { fileURLToPath } from 'node:url';
import * as acp from '../apps/server/acp.mjs';
import { acpAsk, adapterEntry, clientCapabilities } from '../apps/server/chat.mjs';
import { launchTree, endTree } from '../apps/server/process-tree.mjs';

const CLAUDE = fileURLToPath(new URL('./fixtures/stand-in-claude.mjs', import.meta.url));

async function open(t) {
  const home = await mkdtemp(path.join(os.tmpdir(), 'p9-plugin-run-'));
  process.env.HOME = home; // launchTree passes childEnv(), which reads HOME from here
  const tree = launchTree([process.execPath, adapterEntry('claude')], home, { env: { CLAUDE_CODE_EXECUTABLE: CLAUDE, ANTHROPIC_API_KEY: 'stand-in' } });
  t.after(() => endTree(tree));
  const said = [];
  let stderr = '';
  tree.child.stderr.on('data', (chunk) => { stderr = (stderr + chunk).slice(-4000); });
  const agent = acp.connectClient(acp.ndJsonStream(Writable.toWeb(tree.child.stdin), Readable.toWeb(tree.child.stdout)), {
    sessionUpdate: async ({ update }) => { if (update.sessionUpdate === 'agent_message_chunk') said.push(update.content.text); },
    requestPermission: async () => ({ outcome: { outcome: 'cancelled' } }), createElicitation: async () => ({ action: 'cancel' }) });
  const within = (step, what) => { let timer; return Promise.race([step, new Promise((resolve, reject) => { timer = setTimeout(() => reject(new Error(what + ' timed out; said: ' + JSON.stringify(said) + '; stderr: ' + stderr)), 20000); })]).finally(() => clearTimeout(timer)); };
  await within(agent.initialize({ protocolVersion: acpAsk('claude'), clientCapabilities }), 'initialize');
  const { sessionId } = await within(agent.newSession({ cwd: home, mcpServers: [] }), 'session/new');
  const prompt = async (text) => { const answer = await within(agent.prompt({ sessionId, prompt: [{ type: 'text', text }] }), text); return { ...answer, said: [...said] }; };
  const until = async (words) => { for (const end = Date.now() + 10000; !said.includes(words);) { assert.ok(Date.now() < end, words + ' never came: ' + JSON.stringify(said) + stderr); await new Promise((resolve) => setTimeout(resolve, 10)); } };
  return { prompt, until };
}

test('a prompt sent while a plugin\'s own run is under way is answered at its own end', { timeout: 60000 }, async (t) => {
  const { prompt, until } = await open(t);
  await prompt('plugin next');
  await until('plugin run');
  const answer = await prompt('work');
  assert.equal(answer.stopReason, 'end_turn');
  assert.ok(answer.said.includes('work done'), 'answered before its work was done: ' + JSON.stringify(answer.said));
  assert.equal(answer.usage.outputTokens, 10, 'with its own tokens, not the plugin run\'s');
});

test('a prompt that a plugin\'s run took in is answered by that run\'s end, so it never waits for ever', { timeout: 60000 }, async (t) => {
  const { prompt, until } = await open(t);
  await prompt('folded next');
  await until('plugin run');
  const answer = await prompt('more');
  assert.equal(answer.stopReason, 'end_turn');
  assert.ok(answer.said.includes('reply to the folded prompt'));
});
