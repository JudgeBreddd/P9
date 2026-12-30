// Test-only agent that speaks ACP v2 (0.1.9 O52), as raw JSON-RPC lines: every message shape here is copied from
// recorded traffic of codex-acp 2.6.0 and claude-agent-acp 0.106.0, so apps/server/acp-v2.mjs is tested against what
// the real agents send and not against its own idea of v2. The prompt text picks the behaviour: "slow" works until
// cancelled, "fail" ends the turn with an error ("compactfail" compacts first, as "compactecho" does before it echoes), "mcp" replies with its MCP servers, a prompt ending in "echo", or P9's restart line, replies with all of it ("said:" and the text), anything else runs an edit that asks first, a command, a plan and a
// notice. A set_config_option without v2's `type`, or a session whose MCP server has none, is refused. Files in the working directory: v1-only answers
// initialize with protocol 1 (and then speaks v1), refuse-v2 answers a v2 initialize with an error.
import { createInterface } from 'node:readline';
import { existsSync, readFileSync } from 'node:fs';
import { spawn } from 'node:child_process';

const send = (message) => process.stdout.write(JSON.stringify({ jsonrpc: '2.0', ...message }) + '\n');
const update = (sessionId, body) => send({ method: 'session/update', params: { sessionId, update: body } });
// #633: the temp-folder note P9 puts ahead of a first prompt (an agent without systemPrompt) is not the message.
const text = (prompt) => prompt.filter((block) => !block.text?.startsWith('P9 gives this chat its own temporary folder: ')).map((block) => block.text ?? '').join('');
const usage = { totalTokens: 120, inputTokens: 100, cachedReadTokens: 0, cachedWriteTokens: 0, outputTokens: 20, thoughtTokens: 0 };
// One process can hold several sessions (P9 shares one Codex process across chats): each keeps its own mode, model and MCP servers.
let v2 = false, next = 0, made = 0, air = null; // air: the extension the client declared at initialize, null for none
const sessions = new Map(), of = (sessionId) => sessions.get(sessionId) ?? sessions.set(sessionId, { mode: 'agent', model: 'default', mcp: [] }).get(sessionId);
const asked = new Map(), cancels = new Map();
// "slow-new" / "slow-resume" in the folder: that call answers late; "slowids" says which of those sessions were cancelled
// or closed. "late-update": a cancelled or closed session still sends one update a second later.
const slow = [], ended = new Set();
const late = (sessionId) => { if (existsSync('late-update')) setTimeout(() => update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'late', content: { type: 'text', text: 'late:' + sessionId } }), 1000); };
const ask = (method, params) => new Promise((resolve) => { asked.set('a' + (next += 1), resolve); send({ id: 'a' + next, method, params }); });
const key = () => (v2 ? 'configId' : 'id');
const configOptions = (sessionId) => [{ [key()]: 'mode', name: 'Mode', category: 'mode', type: 'select', currentValue: of(sessionId).mode,
  options: ['read-only', 'workspace-write', 'agent', 'agent-full-access'].map((value) => ({ value, name: value })) },
  { [key()]: 'model', name: 'Model', category: 'model', type: 'select', currentValue: of(sessionId).model, options: [{ value: 'default', name: 'Default' }, { value: 'opus', name: 'Opus' }] }];
const patch = 'diff --git /w/notes.md /w/notes.md\n--- /w/notes.md\n+++ /w/notes.md\n@@ -1,2 +1,2 @@\n one\n-two\n+three\n';

async function turn(id, params) {
  const { sessionId } = params, { mcp, mode, model } = of(sessionId);
  const said = text(params.prompt), chunk = (reply) => update(sessionId, { sessionUpdate: 'agent_message_chunk', messageId: 'msg_1', content: { type: 'text', text: reply } });
  if (!v2) { chunk(said === 'mcp' ? 'mcp:' + JSON.stringify(mcp) : 'v1:' + said); return send({ id, result: { stopReason: 'end_turn', usage } }); }
  update(sessionId, { sessionUpdate: 'state_update', state: 'running' });
  update(sessionId, { sessionUpdate: 'session_info_update', _meta: { codex: { threadStatus: { type: 'active', activeFlags: [] } } } });
  update(sessionId, { sessionUpdate: 'user_message_chunk', messageId: 'u1', content: { type: 'text', text: said } });
  send({ id, result: { messageId: 'u1' } });
  // "gate": works until a file named go is in its folder, then ends on its own.
  if (said.endsWith('gate')) {
    chunk('gating');
    while (!existsSync('go')) await new Promise((resolve) => setTimeout(resolve, 20));
    chunk('gated');
    return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage });
  }
  if (said.endsWith('slow')) {
    chunk('working');
    await new Promise((resolve) => cancels.set(sessionId, resolve));
    return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'cancelled', _meta: { quota: { token_count: null } } });
  }
  // "bgkeep" leaves a command running in the background, "bgdone" ends it: codex-acp lists them on each state.
  if (said.endsWith('bgkeep') || said.endsWith('bgdone')) {
    chunk('bg');
    return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage, background: said.endsWith('bgkeep') ? [{ type: 'terminal', terminalId: 'exec-bg' }] : [] });
  }
  // "bgsleep": a real background process outlives the turn ("bgsleep:<pid>"); closing the session ends it, as codex-acp's
  // close terminates the thread's background terminals.
  if (said.endsWith('bgsleep')) {
    const child = spawn(process.execPath, ['-e', 'setTimeout(() => {}, 300000)'], { stdio: 'ignore' });
    (of(sessionId).kids ??= []).push(child);
    chunk('bgsleep:' + child.pid);
    return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage, background: [{ type: 'terminal', terminalId: 'exec-sleep' }] });
  }
  if (said.endsWith('compactecho')) update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'compact-' + Date.now(), name: 'Compact conversation', title: 'Compact conversation', status: 'completed' }); // O215
  if (said.endsWith('echo') || said.includes('[p9] ')) { chunk('said:' + said); return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage }); }
  if (said === 'slowids') { chunk('slow:' + JSON.stringify(slow.map((id) => ended.has(id)))); return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage }); }
  if (said.endsWith('tmp')) { chunk('tmp:' + JSON.stringify({ env: process.env.TMPDIR ?? null, note: of(sessionId).system ?? null })); return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage }); }
  // "guess <text>": as codex-acp 2.6.0, the guess at the next message comes after the turn's end, for a client that declared air only.
  if (said.startsWith('guess ')) {
    chunk('air:' + JSON.stringify(air));
    update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage });
    if (air) update(sessionId, { sessionUpdate: 'session_info_update', _meta: { promptSuggestions: { suggestions: [{ text: said.slice(6) }] }, jetbrains: { air: { version: 1, goal: { objective: 'not for P9' } } } } });
    return;
  }
  if (said.endsWith('pid')) { chunk('pid:' + process.pid); return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage }); }
  if (said.endsWith('mcp')) { chunk('mcp:' + JSON.stringify(mcp)); return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage }); }
  if (said.endsWith('compactfail')) update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'compact-' + Date.now(), name: 'Compact conversation', title: 'Compact conversation', status: 'completed' });
  if (said.endsWith('fail')) return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', stopReason: 'error', error: { code: -32000, message: 'Authentication required' } });
  // O219 "stream": a command whose output streams in three pieces, as codex-acp 2.6.0 sends it; its exit carries none.
  if (said.endsWith('stream')) {
    update(sessionId, { sessionUpdate: 'terminal_update', terminalId: 'exec-3', command: 'make', cwd: '/w' });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'exec-3', kind: 'execute', title: 'make', status: 'in_progress', rawInput: { command: 'make', cwd: '/w' }, content: [{ type: 'terminal', terminalId: 'exec-3' }] });
    for (const piece of ['one\n', 'two\n', 'three\n']) update(sessionId, { sessionUpdate: 'terminal_output_chunk', terminalId: 'exec-3', data: Buffer.from(piece).toString('base64') });
    update(sessionId, { sessionUpdate: 'terminal_update', terminalId: 'exec-3', exitStatus: { exitCode: 0, signal: null } });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'exec-3', status: 'completed' });
    chunk('streamed');
    return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage });
  }
  // O220 "exitcode": three commands, as codex-acp 2.6.0 ends them: one fails (exit 2), one is killed (SIGTERM), one works.
  if (said.endsWith('exitcode')) {
    for (const [id, title, exitStatus] of [['exec-8', 'build', { exitCode: 2, signal: null }], ['exec-9', 'sleeper', { exitCode: null, signal: 'SIGTERM' }], ['exec-10', 'okcmd', { exitCode: 0, signal: null }]]) {
      update(sessionId, { sessionUpdate: 'terminal_update', terminalId: id, command: title, cwd: '/w' });
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: id, kind: 'execute', title, status: 'in_progress', rawInput: { command: title, cwd: '/w' }, content: [{ type: 'terminal', terminalId: id }] });
      update(sessionId, { sessionUpdate: 'terminal_output_chunk', terminalId: id, data: Buffer.from(title + ' said\n').toString('base64') });
      update(sessionId, { sessionUpdate: 'terminal_update', terminalId: id, exitStatus });
      update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: id, status: exitStatus.exitCode === 0 ? 'completed' : 'failed' });
      chunk('after ' + title + '. ');
    }
    return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage });
  }
  // perm2 { told, call, options, title, description }: told is the tool call as announced first (none: not announced), call what the
  // request names of it (codex-acp 2.18.0: of an edit only its files, of a tool call only the id).
  if (said.includes('perm2 {')) {
    const { told, call, ...rest } = JSON.parse(said.slice(said.indexOf('perm2 {') + 6));
    if (told) update(sessionId, { sessionUpdate: 'tool_call_update', status: 'in_progress', ...told });
    const answer = await ask('session/request_permission', { sessionId, ...rest, subject: { type: 'tool_call', toolCall: { status: 'pending', ...call } } });
    if (told) update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: told.toolCallId, status: 'completed' });
    chunk('permission:' + (answer?.outcome?.optionId ?? answer?.outcome?.outcome));
    return update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage });
  }
  if (said === 'mode') chunk('mode:' + mode + ' model:' + model);
  else {
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'exec-1', kind: 'edit', title: 'Editing files', status: 'in_progress',
      content: [{ type: 'diff', changes: [{ operation: 'modify', path: '/w/notes.md' }], patch: { format: 'git_patch', text: patch }, _meta: { kind: 'update' } }] });
    update(sessionId, { sessionUpdate: 'state_update', state: 'requires_action' });
    const answer = await ask('session/request_permission', { sessionId, title: 'Make edits?', description: 'The agent wants to change notes.md',
      subject: { type: 'tool_call', toolCall: { toolCallId: 'exec-1', title: 'Edit files', locations: [{ path: '/w/notes.md' }], kind: 'edit', status: 'pending', rawInput: { description: 'Swap line two', file_path: '/w/notes.md' } } },
      options: [{ optionId: 'allow_once', name: 'Yes, proceed', kind: 'allow_once' }, { optionId: 'cancel', name: 'No', kind: 'reject_once' }] });
    update(sessionId, { sessionUpdate: 'state_update', state: 'running' });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'exec-1', status: answer?.outcome?.optionId === 'allow_once' ? 'completed' : 'failed' });
    update(sessionId, { sessionUpdate: 'terminal_update', terminalId: 'exec-2', command: 'cat notes.md', cwd: '/w' });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'exec-2', kind: 'execute', title: 'cat notes.md', status: 'in_progress',
      rawInput: { command: 'cat notes.md', cwd: '/w' }, content: [{ type: 'terminal', terminalId: 'exec-2' }] });
    update(sessionId, { sessionUpdate: 'terminal_update', terminalId: 'exec-2', output: { data: Buffer.from('one\nthree\n').toString('base64') }, exitStatus: { exitCode: 0, signal: null } });
    update(sessionId, { sessionUpdate: 'tool_call_update', toolCallId: 'exec-2', status: 'completed' });
    update(sessionId, { sessionUpdate: 'plan_update', plan: { type: 'items', planId: 'p1', entries: [{ content: 'Check the file', priority: 'medium', status: 'completed' }] } });
    update(sessionId, { sessionUpdate: 'notice', severity: 'warning', title: 'A setting was ignored.' });
    update(sessionId, { sessionUpdate: 'cursor_update', cursorId: 'after:m1', capabilities: { fork: {} }, anchor: { type: 'agent_message', messageId: 'm1', position: 'after' } });
    chunk('permission:' + (answer?.outcome?.optionId ?? answer?.outcome?.outcome));
  }
  update(sessionId, { sessionUpdate: 'session_info_update', _meta: { codex: { threadStatus: { type: 'idle' } } } });
  update(sessionId, { sessionUpdate: 'session_info_update', title: 'Notes edit' });
  update(sessionId, { sessionUpdate: 'state_update', state: 'idle', usage, _meta: { quota: { token_count: usage } } });
}

createInterface({ input: process.stdin }).on('line', async (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (!method) return asked.get(id)?.(result);
  const fail = (code, message) => send({ id, error: { code, message } });
  switch (method) {
    case 'initialize':
      if (params.protocolVersion >= 2 && existsSync('refuse-v2')) return fail(-32602, 'Invalid params: protocolVersion');
      if (params.protocolVersion < 2 || existsSync('v1-only')) return send({ id, result: { protocolVersion: 1, agentCapabilities: { promptCapabilities: { image: true }, sessionCapabilities: { resume: {}, close: {} } } } });
      if (!params.info?.name || !params.capabilities) return fail(-32602, 'Invalid params: info');
      v2 = true; air = params.capabilities._meta?.jetbrains?.air ?? null;
      return send({ id, result: { protocolVersion: 2, info: { name: 'fake-v2', title: 'Fake', version: '0' }, capabilities: { session: { prompt: { image: true, embeddedContext: true }, systemPrompt: {} } }, _meta: { steering: { supported: true } } } });
    case 'session/new': case 'session/resume':
      if (v2 && !(params.mcpServers ?? []).every((server) => server.type)) return fail(-32602, 'Invalid params: mcpServers type'); // as codex-acp 2.6.0
    {
      const sessionId = method === 'session/resume' ? params.sessionId : 'fake-v2-' + process.pid + '-' + Date.now() + '-' + (made += 1);
      of(sessionId).mcp = params.mcpServers ?? [];
      of(sessionId).system = params.systemPrompt?.content?.map((block) => block.text).join('') ?? null;
      // A slow resume reopens its session at the end, as an agent that took a close meanwhile first would: only a close after the answer ends it.
      if (method === 'session/resume' && existsSync('slow-resume')) { slow.push(sessionId); await new Promise((resolve) => setTimeout(resolve, 1500)); ended.delete(sessionId); }
      if (method === 'session/new' && existsSync('slow-new')) { slow.push(sessionId); await new Promise((resolve) => setTimeout(resolve, 1500)); }
      send({ id, result: { ...(method === 'session/new' && { sessionId }), configOptions: configOptions(sessionId) } });
      if (!v2) return;
      // The account's email: must never reach P9's ledger.
      send({ method: 'auth/status_update', params: { status: { type: 'authenticated', email: 'person@example.com' } } });
      send({ method: '_auth/status_update', params: { email: 'person@example.com' } });
      if (method === 'session/resume') update(sessionId, { sessionUpdate: 'state_update', state: 'idle' }); // both real agents do, with no turn
      return;
    }
    case 'session/set_config_option':
      if (v2 && params.type !== 'id' && params.type !== 'boolean') return fail(-32602, 'Invalid params: type');
      if (params.configId === 'mode') of(params.sessionId).mode = params.value; else if (params.configId === 'model') of(params.sessionId).model = params.value; else return fail(-32602, 'Invalid params: configId');
      send({ id, result: { configOptions: configOptions(params.sessionId) } });
      return update(params.sessionId, { sessionUpdate: 'config_option_update', configOptions: configOptions(params.sessionId) });
    case 'session/prompt': return void turn(id, params);
    case 'session/cancel': ended.add(params.sessionId); late(params.sessionId); return cancels.get(params.sessionId)?.();
    case 'session/close': {
      // "close-delay" in the folder: the close answers after that many ms, or never when it says "never".
      const delay = existsSync('close-delay') ? readFileSync('close-delay', 'utf8').trim() : '';
      if (delay === 'never') return;
      if (delay) await new Promise((resolve) => setTimeout(resolve, Number(delay)));
      for (const child of of(params.sessionId).kids?.splice(0) ?? []) child.kill();
      ended.add(params.sessionId); late(params.sessionId); return send({ id, result: {} });
    }
    default: if (id !== undefined) fail(-32601, 'Method not found: ' + method);
  }
});
