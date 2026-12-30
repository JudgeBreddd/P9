// A stand-in for the Claude Code program, for tests of the real claude-agent-acp (CLAUDE_CODE_EXECUTABLE): the SDK's
// stream-json lines on stdin and stdout, no login, no network, no model. It answers every control request, and a prompt with
// one reply and its result. Three prompts do more:
//   'plugin next'    after its result, a run a plugin started begins at once and lasts until the next prompt is in
//   'folded next'    the same, but that run takes the next prompt in, so its one result names it
//   'work'           two replies with a pause between them, so a prompt that ends too early is seen
import { createInterface } from 'node:readline';
import { randomUUID } from 'node:crypto';

const session_id = process.argv[process.argv.indexOf('--session-id') + 1] || randomUUID();
const send = (message) => process.stdout.write(JSON.stringify({ uuid: randomUUID(), session_id, ...message }) + '\n');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const usage = (n) => ({ input_tokens: n, output_tokens: n, cache_read_input_tokens: 0, cache_creation_input_tokens: 0 });
const say = (text) => send({ type: 'assistant', parent_tool_use_id: null, message: { id: 'msg_' + randomUUID(), type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [{ type: 'text', text }], stop_reason: 'end_turn', stop_sequence: null, usage: usage(1) } });
const result = (origin, tokens, answered) => {
  send({ type: 'result', subtype: 'success', is_error: false, duration_ms: 1, duration_api_ms: 1, num_turns: 1, result: '', stop_reason: 'end_turn', total_cost_usd: 0, usage: usage(tokens), modelUsage: {}, permission_denials: [], origin, user_message_uuids: answered });
  send({ type: 'system', subtype: 'session_state_changed', state: 'idle' });
};
const start = (state = 'running') => send({ type: 'system', subtype: 'session_state_changed', state });
const taken = (prompt) => send({ ...prompt, isReplay: true });

const PLUGIN = { kind: 'plugin', name: 'example-plugin' };
const prompts = [];
let arrived = () => {};
const next = async () => { while (!prompts.length) await new Promise((resolve) => { arrived = resolve; }); return prompts.shift(); };

createInterface({ input: process.stdin }).on('line', (line) => {
  const message = JSON.parse(line);
  if (message.type === 'control_request') {
    const { request_id, request } = message;
    const response = request.subtype === 'initialize' ? { commands: [], agents: [], output_style: 'default', available_output_styles: ['default'], pid: process.pid,
      models: [{ value: 'default', displayName: 'Default', description: '' }], account: { apiKeySource: 'ANTHROPIC_API_KEY', tokenSource: 'none' } } : {};
    process.stdout.write(JSON.stringify({ type: 'control_response', response: { subtype: 'success', request_id, response } }) + '\n');
  } else if (message.type === 'user') { prompts.push(message); arrived(); }
}).on('close', () => process.exit(0));

for (;;) {
  const prompt = await next(), content = prompt.message.content;
  const text = typeof content === 'string' ? content : content.map((block) => block.text ?? '').join('');
  start(); taken(prompt);
  say('reply to ' + text);
  if (text === 'work') { await wait(500); say('work done'); }
  result({ kind: 'human' }, 10, [prompt.uuid]);
  if (text !== 'plugin next' && text !== 'folded next') continue;
  start();
  say('plugin run');
  while (!prompts.length) await wait(10);
  await wait(100);
  const folded = text === 'folded next' ? prompts.shift() : null;
  if (folded) { taken(folded); say('reply to the folded prompt'); }
  result(PLUGIN, 500, folded ? [folded.uuid] : []);
  await wait(300); // the real program takes the next prompt a moment after a run's end
}
