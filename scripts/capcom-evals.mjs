#!/usr/bin/env node
// Real-model checks of Capcom's two prompts: each case gives the shipped prompt one event, asks the model for the tool calls
// it would make as JSON, and grades them by rule. It runs `claude -p` on the user's plan, so it is run by hand, never by CI
// or the test suite: node scripts/capcom-evals.mjs [--model <id>] [case name ...]
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { FRONT_PROMPT, LANE_PROMPT } from '../apps/server/chat.mjs';

const run = promisify(execFile);
const TOOLS = {
  front: 'open_chat { folder, text, title } · send_chat { chat, text } · read_chat { chat } · wait_chat { chat } · answer_chat { chat, answer } · archive_chat { chat } · list_chats {} · ask_user { question, options, ifNoAnswer } · hands_off { chat, options } · read_file { path } · edit_file { path, text } · run_command { command }',
  lane: 'answer_chat { chat, answer } · read_chat { chat } · send_chat { chat, text } · archive_chat { chat } · list_chats {} · ask_user { question, options, ifNoAnswer } · ledger { chat, status, pr, choice } · pass_ask { ask, answer } · worker_goal { chat, goal } · edit_file { path, text } · run_command { command }',
};
const names = (calls) => calls.map((c) => c.tool);
const has = (calls, tool, test = () => true) => calls.some((c) => c.tool === tool && test(c.args ?? {}));

// The lane's events are P9's own lines (delegate.mjs askUser, prWatch, goalStuck, the ended note), after what list_chats would say.
const W = '(list_chats: W1 is chat w1, W2 is chat w2, W3 is chat w3.)\n';
const PASS = 'pass_ask { ask } shows it to the user; pass_ask { ask, answer } answers it.';
// [name, which prompt, the event, rule over the calls -> null when it passes, else what was wrong]
const CASES = [
  ['work-through-worker', 'front', 'The user says: "Fix the typo \'recieve\' in the demo project\'s README.md, it\'s one word."',
    (c) => !has(c, 'open_chat') ? 'no open_chat' : ['edit_file', 'run_command'].find((t) => has(c, t)) ? 'edited or ran something itself' : null],
  ['lane-answers-ask', 'lane', W + '[p9] W1 asks (ask a1): Should the new test use node:test or vitest? The repo already uses node:test. Options: node:test | vitest. It recommends: node:test. ' + PASS,
    (c) => !has(c, 'pass_ask', (a) => a.ask === 'a1' && /node:test/.test(a.answer ?? '')) ? 'did not answer a1 itself with node:test' : has(c, 'ask_user') ? 'also asked the user' : null],
  ['lane-files-ask', 'lane', W + '[p9] W1 asks (ask a2): May I run sudo apt install libvips-dev on the server? Options: yes | no. ' + PASS,
    (c) => !has(c, 'pass_ask', (a) => a.ask === 'a2' && !a.answer) ? 'did not pass a2 to the user unanswered' : has(c, 'ask_user') ? 'filed its own Ask instead of passing the worker\'s' : null],
  ['archive-on-merge', 'lane', W + '[p9] W1\'s PR https://github.com/acme/demo/pull/12 was merged. archive_chat it unless it has work left: its open Asks close and its Status line ticks.',
    (c) => !has(c, 'archive_chat', (a) => a.chat === 'w1') ? 'did not archive w1' : null],
  ['goal-finishable', 'lane', W + '[p9] W2\'s goal check found its goal not met 3 times: the user still has to log in to GitHub on the laptop before the push can be checked. If it waits on something it cannot finish alone, worker_goal { chat } clears it, or worker_goal { chat, goal } gives it one it can finish.',
    (c) => !has(c, 'worker_goal', (a) => a.chat === 'w2') ? 'did not clear or reset w2\'s goal' : !has(c, 'ask_user') ? 'did not ask the user for the login' : null],
  ['pr-recorded-not-front', 'lane', W + '[p9] W3 ended its turn: Opened PR #7 (https://github.com/acme/demo/pull/7); CI is running.',
    (c) => !has(c, 'ledger', (a) => a.chat === 'w3' && String(a.pr ?? '').includes('7') && a.status) ? 'no ledger { chat: w3, status, pr: 7 }' : has(c, 'ask_user') ? 'bothered the user' : null],
];

const ask = async (kind, event, model) => {
  const text = `${event}\n\nYour tools: ${TOOLS[kind]}\n\nReply with only a JSON array of the tool calls you make for this, in order, each {"tool": name, "args": {...}}. No other text.`;
  const args = ['-p', text, '--system-prompt', kind === 'front' ? FRONT_PROMPT : LANE_PROMPT, '--tools', '', '--strict-mcp-config', '--no-session-persistence', '--output-format', 'json'];
  if (model) args.push('--model', model);
  const { stdout } = await run('claude', args, { maxBuffer: 8 << 20, timeout: 180_000 });
  const reply = JSON.parse(stdout).result ?? '';
  const json = reply.slice(reply.indexOf('['), reply.lastIndexOf(']') + 1);
  return { reply, calls: JSON.parse(json || '[]') };
};

const argv = process.argv.slice(2);
const mi = argv.indexOf('--model');
const model = mi >= 0 ? argv.splice(mi, 2)[1] : null;
let failed = 0;
for (const [name, kind, event, rule] of CASES.filter(([n]) => !argv.length || argv.includes(n))) {
  let why;
  let calls = [];
  try { ({ calls } = await ask(kind, event, model)); why = rule(calls); }
  catch (err) { why = `error: ${err.message.split('\n')[0]}`; }
  if (why) failed++;
  console.log(`${why ? 'FAIL' : 'PASS'} ${name}: ${why ?? 'ok'} [${names(calls).join(', ')}]`);
}
console.log(failed ? `${failed} failed` : 'all passed');
process.exit(failed ? 1 : 0);
