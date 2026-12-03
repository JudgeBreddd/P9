// Test-only Antigravity (AGY) ACP agent that speaks recorded agy acp shapes over JSON-RPC.
// Defaults to ACP v2; files in cwd control fallback: v1-only answers initialize(2) with protocolVersion 1
// (matching agy acp 1.5.21), refuse-v2 rejects protocolVersion 2 so P9 retries with 1.
import { createInterface } from 'node:readline';
import { appendFileSync, existsSync, writeFileSync } from 'node:fs';

if (existsSync('log-spawn')) appendFileSync('spawned.log', `${process.pid} ${JSON.stringify(process.argv.slice(2))}\n`);

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const update = (sessionId, body) => send({ method: 'session/update', params: { sessionId, update: body } });
const text = (prompt) => prompt.filter((b) => !b.text?.startsWith('P9 gives this chat its own temporary folder: ')).map((b) => b.text ?? '').join('');

const usage = { inputTokens: 1200, outputTokens: 85, cachedReadTokens: 900, cachedWriteTokens: 150, thoughtTokens: 40, totalTokens: 2375 };
let v2 = false, mode = 'default', model = 'gemini-4-neon', effort = 'medium', sessionId = 'fake-agy-' + process.pid + '-' + Date.now();
const key = () => (v2 ? 'configId' : 'id');
const configOptions = () => [
  { [key()]: 'model', name: 'Model', category: 'model', type: 'select', currentValue: model,
    options: [{ value: 'gemini-4-neon', name: 'Gemini 4 Neon' }, { value: 'gemini-4-carbon', name: 'Gemini 4 Carbon' }, { value: 'gemini-4-hydrogen', name: 'Gemini 4 Hydrogen' }] },
  { [key()]: 'thought_level', name: 'Thought Level', category: 'thought_level', type: 'select', currentValue: effort,
    options: ['low', 'medium', 'high', 'xhigh'].map((value) => ({ value, name: value })) },
  { [key()]: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: mode,
    options: ['default', 'accept-edits', 'plan'].map((value) => ({ value, name: value })) },
];

createInterface({ input: process.stdin, crlfDelay: Infinity }).on('line', (line) => {
  if (!line.trim()) return;
  const msg = JSON.parse(line);
  if (msg.method === 'initialize') {
    if (msg.params?.protocolVersion === 2 && existsSync('refuse-v2')) {
      return send({ id: msg.id, error: { code: -32602, message: 'protocol version 2 not supported' } });
    }
    v2 = msg.params?.protocolVersion === 2 && !existsSync('v1-only');
    return send({ id: msg.id, result: {
      protocolVersion: v2 ? 2 : 1,
      agentInfo: { name: 'antigravity-acp', title: 'Antigravity ACP Server', version: '1.5.21-test' },
      agentCapabilities: { loadSession: true, promptCapabilities: { image: true, audio: false, embeddedContext: true },
        sessionCapabilities: { resume: {}, close: {}, load: {}, list: {} } },
    } });
  }
  if (msg.method === 'session/new' || msg.method === 'session/resume' || msg.method === 'session/load') {
    if (msg.method === 'session/new' && existsSync('fail-new')) return send({ id: msg.id, error: { code: -32000, message: 'new session failed' } });
    if (msg.params?.sessionId) sessionId = msg.params.sessionId;
    if (msg.method === 'session/new' && existsSync('hold-new')) {
      writeFileSync('in-new', String(process.pid));
      const wait = setInterval(() => {
        if (!existsSync('hold-new')) { clearInterval(wait); send({ id: msg.id, result: { sessionId, configOptions: configOptions() } }); }
      }, 20);
      return;
    }
    return send({ id: msg.id, result: { sessionId, configOptions: configOptions() } });
  }
  if (msg.method === 'session/set_config_option') {
    const id = msg.params?.configId ?? msg.params?.id, value = msg.params?.value;
    if (v2 && !msg.params?.type) return send({ id: msg.id, error: { code: -32602, message: 'missing type on v2 set_config_option' } });
    if (id === 'mode') mode = value;
    else if (id === 'model') model = value;
    else if (id === 'thought_level') effort = value;
    update(sessionId, { sessionUpdate: 'config_option_update', configOptions: configOptions() });
    return send({ id: msg.id, result: { configOptions: configOptions() } });
  }
  if (msg.method === 'session/prompt') {
    const said = text(msg.params?.prompt ?? []);
    if (said === 'ask-permission') {
      send({ id: 'perm-1', method: 'session/request_permission', params: { sessionId, toolCall: { title: 'Run tool' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }, { optionId: 'reject', name: 'Reject', kind: 'reject_once' }] } });
      return;
    }
    const reply = `${v2 ? 'v2' : 'v1'}:mode=${process.argv.includes('--dangerously-skip-permissions') ? 'skip:' : ''}${mode}:model=${model}:effort=${effort}:${said}`;
    if (v2) {
      update(sessionId, { sessionUpdate: 'state_update', state: 'running' });
      send({ id: msg.id, result: { messageId: 'u1' } });
      update(sessionId, { sessionUpdate: 'usage_update', used: 18667, size: 1048576 });
      update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'm1', content: { type: 'text', text: reply } });
      return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'end_turn', usage });
    }
    update(sessionId, { sessionUpdate: 'usage_update', used: 18667, size: 1048576 });
    update(sessionId, { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: reply } });
    return send({ id: msg.id, result: { stopReason: 'end_turn', usage } });
  }
  if (msg.method === 'session/close') {
    if (existsSync('slow-stop')) {
      writeFileSync('in-stop', String(process.pid));
      setTimeout(() => send({ id: msg.id, result: {} }), 500);
      return;
    }
    return send({ id: msg.id, result: {} });
  }
  if (msg.method === 'session/cancel') return send({ id: msg.id, result: {} });
  if (msg.id !== undefined && msg.method) send({ id: msg.id, result: {} });
});
