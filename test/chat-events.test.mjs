// chat-events.mjs alone: one daemon event applied to one chat's state, with no window around it, the way /next uses it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { applyEvent, prependPage, answerContent } from '../apps/web/src/chat-events.mjs';
import { toMessages, apply, laneStart } from '../apps/web/src/next/live-store.mjs';
import { cutText, grow, inputText } from '../apps/web/src/helpers.mjs';
import { inputKept } from '../apps/server/chat.mjs';

const chat = () => ({ id: 'c1', agent: 'claude', state: 'running', events: [], held: [] });
const up = (d, at = 1) => ({ conversation: 'c1', type: 'update', data: d, at });

test('chat-events: what P9 writes at a start, a resume or a take-back does not move the time shown; a message does', () => {
  const s = { events: [], used: 100 };
  for (const type of ['config', 'mode', 'resumed', 'connected']) applyEvent(s, { type, data: {}, at: 500 });
  assert.equal(s.used, 100);
  applyEvent(s, { type: 'user', data: { text: 'hello' }, at: 600 });
  assert.equal(s.used, 600);
});

test('chat-events: a tool call, its streamed pieces and its end make one row', () => {
  const s = chat();
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run ls', kind: 'execute', status: 'in_progress' }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', content: [{ type: 'content', content: { type: 'text', text: 'a\n' } }], _meta: { 'p9/append': true } }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', content: [{ type: 'content', content: { type: 'text', text: 'b\n' } }], _meta: { 'p9/append': true } }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'completed' }));
  const rows = s.events.filter((e) => e.t === 'tool');
  assert.equal(rows.length, 1);
  assert.deepEqual([rows[0].title, rows[0].status, rows[0].output], ['Run ls', 'completed', 'a\nb\n']);
});

test('chat-events: a plan that comes in its call\'s update (the Claude adapter\'s empty Approve Plan call) stays on the tool step after the answer', () => {
  const s = chat(), plan = [{ type: 'content', content: { type: 'text', text: '# Ship it\n\n1. Patch' } }];
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 'p2', title: 'Approve Plan', kind: 'switch_mode', status: 'pending', content: [] }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 'p2', content: plan }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 'p2', status: 'completed' }));
  assert.equal(s.events.find(e => e.t === 'tool').plan, '# Ship it\n\n1. Patch');
  // Another tool's update with text is not a plan.
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 'r1', title: 'Read', kind: 'read', status: 'pending' }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 'r1', content: plan }));
  assert.equal(s.events.find(e => e.id === 'r1').plan, undefined);
});
test('chat-events: a call sent again after a compaction keeps its one row; an update before its call waits for it', () => {
  const s = chat();
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't2', status: 'completed' }));
  assert.equal(s.events.length, 0, 'nothing drawn for a call not loaded yet');
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Read a.md', status: 'pending' }));
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Read a.md', status: 'pending' }));
  const rows = s.events.filter((e) => e.t === 'tool');
  assert.equal(rows.length, 1, 'the repeat is not drawn twice');
  assert.equal(rows[0].status, 'completed', 'the early update went on the row when it was drawn');
});

// O366: a Yes P9 gave alone (Bypass permissions, or a read in the project's own files) drew nothing, on the old screen or /next.
test('chat-events: an ask P9 answered Yes alone leaves one note line, on the old screen and on /next', () => {
  const s = chat();
  applyEvent(s, { conversation: 'c1', type: 'auto-allowed', data: { toolCall: { title: 'Monitor' }, by: 'bypass' }, at: 1 });
  applyEvent(s, { conversation: 'c1', type: 'auto-allowed', data: { toolCall: { title: 'Read notes.md' } }, at: 2 });
  const lines = ['P9 answered Yes (Bypass permissions): Monitor', "P9 answered Yes (a read in this project's files): Read notes.md"];
  assert.deepEqual(s.events.map((e) => [e.t, e.text]), lines.map((text) => ['notice', text]));
  assert.deepEqual(toMessages(s).map((m) => [m.role, m.divider]), lines.map((text) => ['steps', text]));
});

// A subagent's ask leaves the parent working: on /next an open ask is drawn last, under the work that came after it,
// as the old screen pins it under the transcript; once answered it is gone.
test('chat-events: on next an open approval is drawn last, under later work, until answered', () => {
  const s = chat();
  applyEvent(s, { conversation: 'c1', type: 'approval', data: { request: 'r1', toolCall: { title: 'Write marker' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] }, at: 1 });
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run ls', status: 'completed' }));
  applyEvent(s, up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'still working' } }));
  const ids = (m) => m.map((x) => x.ask ? 'ask' : x.role);
  assert.deepEqual(ids(toMessages(s)), ['steps', 'assistant', 'ask']);
  applyEvent(s, { conversation: 'c1', type: 'answered', data: { request: 'r1', answer: { outcome: { outcome: 'cancelled' } } }, at: 2 });
  assert.deepEqual(toMessages(s).map((m) => m.ask ? 'ask' : m.divider ?? m.role), ['steps', 'assistant', 'Approval cancelled'], 'answered: gone, its note line in its place');
});

// A Stop writes no closing update for a tool still going, so its turn-end ends it (/next's apply, live-store.mjs).
test('chat-events: a tool still running when its turn ends stops running; a later update starts it again', () => {
  const s = chat();
  apply(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run the tests', kind: 'execute', status: 'in_progress' }));
  apply(s, up({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Plan', status: 'pending' }));
  assert.deepEqual(toMessages(s)[0].steps.map((x) => x.status), ['running', 'running']);
  apply(s, { conversation: 'c1', type: 'turn-end', data: { stopReason: 'cancelled' }, at: 2 });
  assert.deepEqual(toMessages(s)[0].steps.map((x) => x.status), ['done', 'done'], 'no step runs after a cancelled turn');
  // One that does go on (a background task) says so with its next update.
  apply(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'in_progress' }, 3));
  assert.equal(toMessages(s)[0].steps[0].status, 'running');
});

test('chat-events: on next the steps before and after an open ask stay one group while it is drawn last', () => {
  const s = chat();
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run ls', status: 'completed' }));
  applyEvent(s, { conversation: 'c1', type: 'approval', data: { request: 'r1', toolCall: { title: 'Write marker' }, options: [{ optionId: 'allow', name: 'Allow', kind: 'allow_once' }] }, at: 1 });
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Run pwd', status: 'completed' }));
  const m = toMessages(s);
  assert.deepEqual(m.map((x) => x.ask ? 'ask' : x.role), ['steps', 'ask'], 'one group, not two side by side');
  assert.deepEqual(m[0].steps.map((x) => x.label), ['Run ls', 'Run pwd']);
  // Answered: still one group, under the same id (its node is not redrawn), and the answer's note line after it.
  applyEvent(s, { conversation: 'c1', type: 'answered', data: { request: 'r1', answer: { outcome: { outcome: 'selected', optionId: 'allow' } } }, at: 2 });
  const after = toMessages(s);
  assert.equal(after.filter((x) => x.steps?.length).length, 1, 'one group once answered');
  assert.equal(after[0].id, m[0].id, 'the group keeps its id');
  assert.deepEqual(after[0].steps.map((x) => x.label), ['Run ls', 'Run pwd']);
});

test('chat-events: reply pieces join; a turn end settles the chat, returns it and calls the window hooks', () => {
  const s = chat(), calls = [];
  const on = Object.fromEntries(['turn', 'usage', 'queue', 'deleted', 'lists', 'modes', 'commands', 'macroList'].map((k) => [k, () => calls.push(k)]));
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'hi' }, at: 1 }, undefined, on);
  applyEvent(s, up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Hel' } }), undefined, on);
  applyEvent(s, up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'lo' } }), undefined, on);
  assert.equal(applyEvent(s, { conversation: 'c1', type: 'turn-end', data: { stopReason: 'end_turn' }, at: 2 }, undefined, on), s);
  assert.deepEqual(s.events.map((e) => [e.t, e.text]), [['user', 'hi'], ['agent', 'Hello']]);
  assert.equal(s.working, false);
  assert.deepEqual(calls, ['turn', 'usage', 'queue']);
  // Older blocks (into) count no turn, set no shared model list and remove nothing; the other hooks still run.
  const old = chat(); calls.length = 0;
  const ev = (type, data) => applyEvent(old, { conversation: 'c1', type, data, at: 0 }, old, on);
  ev('user', { text: 'before', macro: 'm1' });
  ev('config', { modes: [{ id: 'default' }], model: { options: [{ value: 'a' }] } });
  ev('update', { sessionUpdate: 'available_commands_update', availableCommands: [{ name: 'x' }] });
  ev('turn-end', { stopReason: 'end_turn' });
  ev('deleted', {});
  assert.deepEqual(calls, ['macroList', 'modes', 'commands', 'usage', 'queue']);
  calls.length = 0;
  applyEvent(s, { conversation: 'c1', type: 'deleted', data: {}, at: 3 }, undefined, on);
  assert.deepEqual(calls, ['deleted']);
});

test('chat-events: on /next a pick the chat reports it is on ends only after a send took it; the old screen ends it at once', () => {
  const s = { ...chat(), taken: null, modelPick: 'a', pick: { effort: 'low' } };
  const cfg = (at) => ({ conversation: 'c1', type: 'config', data: { model: { current: 'a', options: [{ value: 'a', name: 'A' }, { value: 'b', name: 'B' }] }, pickers: [{ id: 'effort', current: 'low', options: [{ value: 'low' }, { value: 'high' }] }] }, at });
  applyEvent(s, cfg(1), true);
  assert.deepEqual([s.modelPick, s.pick], ['a', { effort: 'low' }], 'made for a message still waiting: kept');
  s.taken = { effort: 'low', '': 'a' };
  applyEvent(s, cfg(2), true);
  assert.deepEqual([s.modelPick, s.pick], [null, {}], 'sent, then reported: ended');
  const old = { ...chat(), modelPick: 'a', pick: { effort: 'low' } };
  applyEvent(old, cfg(3), true);
  assert.deepEqual([old.modelPick, old.pick], [null, {}], 'the old screen keeps no record: its rule is as before');
});

test('chat-events: Show earlier keeps the newest plan, a cleared one too; an older page has its own', () => {
  const s = { events: [{ t: 'plan', entries: [['completed', 'Find it']] }] };
  prependPage(s, { events: [{ t: 'user', text: 'go' }, { t: 'plan', entries: [['pending', 'Find it']] }] });
  assert.deepEqual(s.events.filter(e => e.t === 'plan').map(e => e.entries), [[['completed', 'Find it']]], 'one plan, the newest, so a plan update changes it');
  const cleared = { events: [{ t: 'plan', entries: [] }] };
  prependPage(cleared, { events: [{ t: 'plan', entries: [['pending', 'x']] }] });
  assert.deepEqual(cleared.events.filter(e => e.t === 'plan').map(e => e.entries), [[]], 'a cleared plan stays cleared');
  const none = { events: [{ t: 'user', text: 'go' }] };
  prependPage(none, { events: [{ t: 'plan', entries: [['pending', 'x']] }] });
  assert.equal(none.events.filter(e => e.t === 'plan').length, 1, 'the only plan is on the older page');
});

test('chat-events: a question form\'s reply leaves out untouched optional fields and types each value', () => {
  const s = { events: [] };
  applyEvent(s, { conversation: 'c1', type: 'question', at: 1, data: { request: 'q1', message: 'Deploy?', form: { fields: [
    { key: 'env', label: 'Where', kind: 'choice', required: true, options: [['prod', 'Production'], ['dev', 'Dev']] },
    { key: 'note', label: 'Note', kind: 'text', required: false },
    { key: 'tags', label: 'Tags', kind: 'multi', required: false, options: [['a', 'A'], ['b', 'B']] },
    { key: 'n', label: 'Count', kind: 'integer', required: false },
    { key: 'ok', label: 'Sure', kind: 'boolean', required: false }] } } });
  const { fields } = s.events[0];
  assert.deepEqual(answerContent(fields, { f0: 'dev', f3: '', f4: '' }, new Set(['f0'])), { env: 'dev' }, 'untouched optional fields and "No answer" are left out');
  assert.deepEqual(answerContent(fields, { f0: 'prod', f1: '', f2: '' }, new Set(['f0', 'f1', 'f2'])), { env: 'prod', note: '', tags: [] }, 'a touched text or multi sends its empty value');
  assert.deepEqual(answerContent(fields, { f0: 'prod', 'f2~1': 'b', f3: '5', f4: 'true' }, new Set()), { env: 'prod', tags: ['b'], n: 5, ok: true }, 'ticked boxes by value, a number as a number, a boolean as true');
  assert.deepEqual(answerContent(fields, {}, new Set()), { env: '' }, 'a required choice left unpicked is sent empty for the daemon to refuse');
  assert.deepEqual(answerContent(fields, { f0: 'dev', f3: '  ' }, new Set(['f0', 'f3'])), { env: 'dev' }, 'a number box of spaces is blank, never 0');
  assert.deepEqual(answerContent([{ ...fields[3], required: true }], { f0: ' 7 ' }, new Set(['f0'])), { n: 7 }, 'a number is read trimmed');
  assert.deepEqual(answerContent([{ ...fields[3], required: true }], { f0: ' ' }, new Set(['f0'])), { n: '' }, 'a required number of spaces is sent blank for the daemon to refuse');
});

// A long tool call reads in full: the call's input on the row, and a long output's start and end with the cut said.
test('chat-events: a long call keeps its whole command and its output\'s first and last lines, the cut marked', () => {
  const command = ('grep -rn "needle" ' + 'src/'.repeat(80)).slice(0, 300) + ' # end';
  const lines = Array.from({ length: 400 }, (_, i) => `line ${String(i).padStart(3, '0')} ` + 'x'.repeat(40)), output = lines.join('\n'); // 20,000 characters
  assert.equal(output.length, 19999);
  const text = (t) => [{ type: 'content', content: { type: 'text', text: t } }];
  // Every agent's shape: a command string (Claude), a command list (Codex), anything else as its JSON; whole output, or streamed pieces.
  for (const [rawInput, shown, pieces] of [[{ command, description: 'find it' }, command, false], [{ command: ['bash', '-lc', command], cwd: '/w' }, `bash -lc '${command}'`, true], [{ query: command }, JSON.stringify({ query: command }, null, 2), false]]) {
    const s = chat();
    applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't9', title: command.slice(0, 60), kind: 'execute', status: 'in_progress', rawInput: {} }));
    applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't9', rawInput }));
    if (pieces) for (let i = 0; i < output.length; i += 1000) applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't9', content: text(output.slice(i, i + 1000)), _meta: { 'p9/append': true } }));
    else applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't9', content: text(output) }));
    applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't9', status: 'completed' }));
    const row = s.events.find((e) => e.t === 'tool');
    assert.equal(row.input, shown, 'the whole input is on the row');
    assert.ok(row.output.startsWith(lines[0] + '\n'), 'the first line is kept');
    assert.ok(row.output.endsWith('\n' + lines.at(-1)), 'the last line is kept');
    const cut = /\n… ([\d,]+) characters cut …\n/.exec(row.output);
    assert.ok(cut, 'the cut is said');
    assert.equal(row.output.length - cut[0].length + Number(cut[1].replace(/,/g, '')), output.length, 'the count is what was cut');
  }
});

test('chat-events: a cut text says the real count when pieces come before their row, an emoji is never split, and a Codex list keeps its quoting', () => {
  const lines = Array.from({ length: 400 }, (_, i) => `line ${String(i).padStart(3, '0')} ` + 'x'.repeat(40)), output = lines.join('\n');
  const text = (t) => [{ type: 'content', content: { type: 'text', text: t } }];
  const count = (t) => Number(/\n… ([\d,]+) characters cut …\n/.exec(t)?.[1].replace(/,/g, ''));
  // Pieces that come before the tool_call wait as one kept piece, then go on the row when it is drawn.
  const s = chat();
  for (let i = 0; i < output.length; i += 1000) applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 'l1', content: text(output.slice(i, i + 1000)), _meta: { 'p9/append': true } }));
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 'l1', title: 'grep', kind: 'execute', status: 'in_progress', rawInput: { command: 'grep' } }));
  assert.equal(count(s.events.find((e) => e.t === 'tool').output), output.length - 6000, 'the loose pieces keep their real count');
  // Adding cut text to cut or uncut text adds the counts: what is shown plus what is cut is the whole.
  for (const [a, b] of [['', output], ['short start\n', output], [output, output]]) {
    const g = grow(a.length > 6000 ? cutText(a) : a, cutText(b)), n = count(g);
    assert.equal(g.length - /\n… [\d,]+ characters cut …\n/.exec(g)[0].length + n, a.length + b.length, `grow keeps the whole count (${a.length} + ${b.length})`);
  }
  // An emoji at the cut stays whole on both sides.
  const lone = /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/;
  for (const t of ['a' + '😀'.repeat(5000), '😀'.repeat(5000) + 'a']) {
    assert.ok(!lone.test(cutText(t)), 'cutText splits no emoji');
    assert.ok(!lone.test(grow(cutText(t), 'b' + '😀'.repeat(10))), 'grow splits no emoji');
  }
  // An emoji right at the cut point: growing the cut text keeps the whole count.
  const g = grow(cutText('a' + '😀'.repeat(5000)), 'b'.repeat(10));
  assert.equal(g.length - /\n… [\d,]+ characters cut …\n/.exec(g)[0].length + count(g), 10011, 'the count survives an emoji at the cut');
  assert.ok(!lone.test(inputKept({ command: 'a' + '😀'.repeat(20000) }).command), 'the daemon splits no emoji');
  // A Codex list shows as the shell line that ran.
  assert.equal(inputText({ command: ['bash', '-lc', 'grep "a b" src'] }), `bash -lc 'grep "a b" src'`);
  assert.equal(inputText({ command: ['echo', "it's"] }), `echo 'it'\\''s'`);
  assert.equal(inputText({ command: ['rg', '-g', '*.mjs', 'a|b;c&d', 'x?', '~x', '<in', '(y)', '#z', '!w', '{1,2}', 'k=v', 'a/b.c', ''] }), `rg -g '*.mjs' 'a|b;c&d' 'x?' '~x' '<in' '(y)' '#z' '!w' '{1,2}' k=v a/b.c ''`, 'shell specials are quoted');
});

test('chat-events: the daemon keeps a too-big call\'s command under its size once escaped, where the memory reads it', () => {
  for (const command of ['\n'.repeat(40000), '"'.repeat(40000), '\u0001'.repeat(40000), 'ls ' + 'a'.repeat(40000)]) {
    const kept = inputKept({ command, description: 'x'.repeat(10) });
    assert.equal(typeof kept.command, 'string', 'kept as { command }, the shape memory.mjs reads');
    assert.ok(JSON.stringify(kept).length <= 16 * 1024 + 64, `stored size ${JSON.stringify(kept).length}`);
    assert.ok(kept.command.endsWith('…') && command.startsWith(kept.command.slice(0, -1)), 'the start of the command, the cut marked');
    assert.equal(inputText(kept), cutText(kept.command), 'the row shows it');
  }
  // A Codex list: kept as the shell line the row shows, so the memory reads it like a string command.
  const list = ['bash', '-lc', 'grep "a b" ' + 'src/'.repeat(10000)], kept = inputKept({ command: list, cwd: '/w' });
  assert.equal(typeof kept.command, 'string', 'a Codex list is kept as { command }');
  assert.ok(JSON.stringify(kept).length <= 16 * 1024 + 64, `stored size ${JSON.stringify(kept).length}`);
  assert.ok(kept.command.startsWith(`bash -lc 'grep "a b" src/`) && kept.command.endsWith('…'), 'the start of its shell line, the cut marked');
  const small = { command: 'ls', cwd: '/w' };
  assert.equal(inputKept(small), small, 'a small input is kept as it came');
});

// The old screen's chat marks on /next: a message sent again after a restart says so, a failed command's exit is on its
// line, and an agent not signed in here gets Sign in.
test('chat-events: /next marks a repeat, a command\'s exit and a not-signed-in error as the old screen does', () => {
  const s = chat();
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'hi', repeat: true }, at: 1 });
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't9', title: 'Run make', kind: 'execute', status: 'in_progress' }));
  applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 't9', status: 'failed', _meta: { 'p9/exit': { exitCode: 2 } } }));
  applyEvent(s, { conversation: 'c1', type: 'error', data: { message: 'Codex is not signed in on this computer. Sign in from Settings.' }, at: 3 });
  applyEvent(s, { conversation: 'c1', type: 'error', data: { message: 'Something else failed.' }, at: 4 });
  const m = toMessages(s);
  assert.equal(m[0].author, 'You · sent again after a restart, may be a repeat');
  assert.equal(m[1].steps[0].label, 'exit 2 · Run make');
  assert.deepEqual(m.slice(2).map((x) => [x.divider, !!x.signIn]), [['Codex is not signed in on this computer. Sign in from Settings.', true], ['Something else failed.', false]]);
  assert.deepEqual(m.slice(2).map((x) => x.level), ['error', 'error'], 'an error line is coloured as one');
  // A program too old for P9 has Update, on the newest such error only; one stored before the wording changed counts too.
  const old = chat();
  for (const [at, message] of [[1, 'Codex 0.150.0 is too old for P9, which needs 0.178.0 or newer. Update it in a terminal: codex update Then try again.'],
    [2, 'Codex 0.150.0 is too old for P9, which needs 0.178.0 or newer.'], [3, 'Something else failed.']]) applyEvent(old, { conversation: 'c1', type: 'error', data: { message }, at });
  assert.deepEqual(toMessages(old).map((x) => !!x.tooOld), [false, true, false]);
  applyEvent(s, { conversation: 'c1', type: 'restart-request', data: { reason: 'the new MCP tool' }, at: 5 });
  const asked = toMessages(s).at(-1);
  assert.deepEqual([asked.divider, asked.level, asked.restart], ['The agent asks you to restart P9: the new MCP tool', 'notice', true], 'an agent\'s restart notice has Restart P9');
  assert.equal(m[2].restart, undefined, 'an error line has no Restart P9');
  const plain = chat();
  applyEvent(plain, { conversation: 'c1', type: 'user', data: { text: 'hi' }, at: 1 });
  assert.equal(toMessages(plain)[0].author, undefined, 'a first send names no one: the row says You');
});

// The reply a working agent may still add to is marked, so the screen keeps its Copy and Quote back until it is whole.
test('chat-events: the reply still being written is the working agent\'s newest one with nothing of the turn after it', () => {
  const s = chat(), text = (t, messageId) => applyEvent(s, up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: t }, messageId }));
  const written = () => toMessages(s).filter((m) => m.writing).map((m) => m.text);
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'hi' }, at: 1 });
  text('One', 'm1');
  assert.deepEqual(written(), ['One'], 'the agent\'s output marks the chat working');
  // An approval a subagent opened leaves the agent writing, and so does a subagent's row: later text joins the reply.
  s.pending = 'approval';
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 's1', title: 'Run ls', kind: 'execute', status: 'in_progress', _meta: { claudeCode: { parentToolUseId: 'a1' } } }));
  assert.deepEqual(written(), ['One']);
  text(' more', 'm1');
  assert.deepEqual(written(), ['One more']);
  s.pending = null;
  // A worker report ends the block: text after it is a new reply, and the report is never the one being written.
  s.events.push({ t: 'report', text: 'A worker is done.' });
  assert.deepEqual(written(), [], 'nothing more can join the reply before the report');
  text('Next', 'm1');
  assert.deepEqual(written(), ['Next']);
  assert.equal(toMessages(s).find((m) => m.author === 'Worker report').writing, undefined);
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run ls', kind: 'execute', status: 'in_progress' }));
  assert.deepEqual(written(), [], 'the agent\'s own tool call after it: that reply is whole');
  text('Two', 'm2');
  assert.deepEqual(written(), ['Two']);
  s.working = false;
  assert.deepEqual(written(), [], 'the turn ended');
});

test('chat-events: a whole output text replaces the streamed pieces before it, and an empty one clears the output', () => {
  const s = chat(), piece = (id, text) => up({ sessionUpdate: 'tool_call_update', toolCallId: id, content: [{ type: 'content', content: { type: 'text', text } }], _meta: { 'p9/append': true } });
  const whole = (id, text) => up({ sessionUpdate: 'tool_call_update', toolCallId: id, content: text === null ? [] : [{ type: 'content', content: { type: 'text', text } }] });
  for (const id of ['replaced', 'emptied']) applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: id, title: id, kind: 'execute', status: 'completed' }));
  applyEvent(s, piece('replaced', 'old\n')); applyEvent(s, whole('replaced', 'whole\n')); applyEvent(s, piece('replaced', 'more\n'));
  applyEvent(s, piece('emptied', 'gone\n')); applyEvent(s, whole('emptied', null));
  assert.deepEqual(toMessages(s)[0].steps.map((x) => [x.label, x.output]), [['replaced', 'whole\nmore\n'], ['emptied', undefined]]);
});

test('chat-events: a killed command is tagged with its signal; exit 0 and what is not a code or a signal get no tag, and a later update keeps it', () => {
  const s = chat();
  const cases = [['build', { exitCode: 2, signal: null }], ['sleeper', { exitCode: null, signal: 'SIGTERM' }], ['okcmd', { exitCode: 0, signal: null }],
    ['fraction', { exitCode: 1.5, signal: null }], ['texty', { exitCode: '2', signal: '<b>x</b>' }], ['longsig', { exitCode: null, signal: 'S'.repeat(40) }], ['notobj', 'exit 9']];
  for (const [i, [title, exit]] of cases.entries()) {
    applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 'exec-' + i, title, kind: 'execute', status: 'in_progress' }));
    applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 'exec-' + i, _meta: { 'p9/exit': exit } }));
    applyEvent(s, up({ sessionUpdate: 'tool_call_update', toolCallId: 'exec-' + i, status: title === 'okcmd' ? 'completed' : 'failed' }));
  }
  const steps = toMessages(s)[0].steps;
  assert.deepEqual(steps.map((x) => x.label), ['exit 2 · build', 'SIGTERM · sleeper', 'okcmd', 'fraction', 'texty', 'longsig', 'notobj']);
  assert.deepEqual(steps.map((x) => x.status === 'error'), [true, true, false, true, true, true, true], 'a failed command shows failed in its group');
});

test('chat-events: an agent program\'s warning chunk is a warning line above the reply, not part of it; the reply keeps its first chunk\'s time', () => {
  const t0 = 1_700_000_000_000, s = chat(), say = (text, at) => applyEvent(s, up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, at));
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'She came out great' }, at: 1 });
  say('Warning: Some new thing the agent program says\n\n', t0); say('Glad she turned out ', t0 + 1000); say('just how you wanted!', t0 + 61_000);
  const m = toMessages(s);
  assert.deepEqual(m.map((x) => [x.role, x.divider ?? x.text, x.level]), [['user', 'She came out great', undefined],
    ['steps', 'Some new thing the agent program says', 'warn'], ['assistant', 'Glad she turned out just how you wanted!', undefined]]);
  assert.ok(m.at(-1).timeFull.endsWith(new Date(t0 + 1000).toTimeString().slice(0, 8)), m.at(-1).timeFull);
});

test('chat-events: another agent\'s rows inside one reply keep the reply whole, its fenced artifact one chip; the reply\'s own row still splits it', () => {
  const s = chat(), say = (text, messageId) => applyEvent(s, up({ sessionUpdate: 'agent_message_chunk', messageId, content: { type: 'text', text } }));
  const row = (toolCallId, title, sub) => applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId, title, kind: 'execute', status: 'completed', ...(sub && { _meta: { claudeCode: { toolName: 'Bash', parentToolUseId: 'toolu_helper' } } }) }));
  say('Here is the checklist.\n```html artifact pinned Phase checklist\n<!doctype html><details class=x><summ', 'msg_a'); row('sub-1', 'cd /work/one && make', true);
  say('ary><span>One</span></summary></details>\n', 'msg_a'); row('sub-2', 'cd /work/two && make', true);
  say('```\nThat is the list.', 'msg_a');
  row('sub-3', 'cd /work/three && make', true); say('A new message.', 'msg_b'); row('own-1', 'git status', false); say('Own row after.', 'msg_b');
  const m = toMessages(s);
  assert.deepEqual(m.map((x) => x.role === 'assistant' ? 'reply' : x.steps.map((y) => y.label).join(' + ')),
    ['reply', 'cd /work/one && make + cd /work/two && make + cd /work/three && make', 'reply', 'git status', 'reply']);
  assert.deepEqual(m[0].parts.map((p) => p.artifact ? 'chip' : p.text), ['Here is the checklist.', 'chip', 'That is the list.'], 'one chip, no raw HTML or fence as text');
  assert.ok(m[0].text.startsWith('Here is the checklist.') && m[0].text.endsWith('That is the list.'), 'the artifact reply is one block');
});

test('chat-events: a turn that ends after an error leaves no ask open or drawn last', () => {
  const s = chat();
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'go' }, at: 1 });
  applyEvent(s, { conversation: 'c1', type: 'approval', data: { request: 'open', toolCall: { title: 'Open approval' }, options: [{ optionId: 'yes', name: 'Yes', kind: 'allow_once' }] }, at: 2 });
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'A later tool', status: 'completed' }, 3));
  assert.equal(toMessages(s).at(-1).ask ? 'ask' : 'other', 'ask', 'open while the turn runs');
  applyEvent(s, { conversation: 'c1', type: 'error', data: { message: 'The turn failed', ends: true }, at: 4 }); // the daemon's failed prompt: no turn-end follows
  assert.deepEqual(toMessages(s).map((x) => x.ask ? 'ask' : x.divider ? 'error' : x.role), ['user', 'steps', 'error']);
});

test('chat-events: a resume that could not restore the model or mode says so in /next\'s thread', () => {
  const s = chat();
  applyEvent(s, { conversation: 'c1', type: 'resumed', data: { session: 'fake', restoreNotice: ['Model: Default', 'Mode: Manual'] }, at: 1 });
  assert.ok(toMessages(s).some((m) => m.divider === 'Could not restore Model: Default, Mode: Manual'), JSON.stringify(toMessages(s)));
});

test('chat-events: a visual\'s pictures find their reply on an older page (Show earlier), past a note, and at the top of a page', () => {
  const ev = (type, data, cursor) => ({ conversation: 'c1', type, data, at: cursor, cursor });
  const said = (text, cursor) => ev('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, cursor);
  const F = '```', visual = `${F}html artifact Photo\n<img src="/w/pic.png">\n${F}\n`;
  const pics = ev('update', { sessionUpdate: 'p9_visual_images', turn: 5, content: [{ type: 'image', mimeType: 'image/png', data: 'iVBORw0K', src: '/w/pic.png' }] }, 300);
  const drawn = (s) => toMessages(s).filter((m) => m.role === 'assistant').map((m) => m.pics?.['/w/pic.png'] ?? null);
  // The newest page holds the pictures but not the reply (a long turn of tool calls after it); Show earlier brings the reply.
  const s = chat(), old = chat();
  for (let c = 10; c < 260; c++) applyEvent(s, ev('update', { sessionUpdate: 'tool_call', toolCallId: 't' + c, title: 'Run', kind: 'execute', status: 'completed' }, c));
  applyEvent(s, pics);
  for (const e of [ev('user', { text: 'draw' }, 5), said(visual, 6)]) applyEvent(old, e);
  prependPage(s, old);
  assert.deepEqual(drawn(s), ['data:image/png;base64,iVBORw0K'], 'the reply on the older page draws its picture');
  // A note in the middle of the turn is not its start: the reply before it keeps its picture.
  const n = chat();
  for (const e of [ev('user', { text: 'draw' }, 5), said(visual, 6), ev('note', { text: 'P9: low memory' }, 7), said('more', 8), pics]) applyEvent(n, e);
  assert.equal(drawn(n)[0], 'data:image/png;base64,iVBORw0K', 'a visual before a note');
  // A page that starts inside the turn, its user message not loaded yet.
  const top = chat();
  for (const e of [said(visual, 6), pics]) applyEvent(top, e);
  assert.deepEqual(drawn(top), ['data:image/png;base64,iVBORw0K'], 'a reply at the top of the page');
});

const turn = (n) => ({ conversation: 'c1', type: 'lane', data: { events: ['[p9] W' + n + ' ended its turn'], reply: 'told W' + n }, at: n });
const reply = (s, text, mid) => applyEvent(s, up({ sessionUpdate: 'agent_message_chunk', messageId: mid, content: { type: 'text', text } }));
const drawnLane = (s) => toMessages(s).filter((m) => !m.other).map((m) => (m.role === 'lane' ? 'lane' : m.role === 'steps' ? 'steps ' + m.steps?.length : m.text));

test('lane line: every back-lane turn is in one line, directly above the newest front reply', () => {
  const s = chat();
  applyEvent(s, turn(1));
  assert.deepEqual(drawnLane(s), ['lane'], 'no reply yet: the end of the thread');
  reply(s, 'one', 'm1');
  applyEvent(s, turn(2));
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'go on' }, at: 3 });
  reply(s, 'two', 'm2');
  applyEvent(s, turn(3));
  assert.deepEqual(drawnLane(s), ['one', 'go on', 'lane', 'two'], 'above the second reply, the later turn in the same line');
  const line = toMessages(s).find((m) => m.role === 'lane');
  assert.deepEqual(line.events.map((e) => e.label), ['W1 ended its turn', 'W2 ended its turn', 'W3 ended its turn']);
  assert.equal(line.events[0].detail, '[p9] W1 ended its turn\n\ntold W1');
  assert.equal(line.dropped, false);
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'more' }, at: 4 });
  reply(s, 'three', 'm3');
  assert.deepEqual(drawnLane(s), ['one', 'go on', 'two', 'more', 'lane', 'three'], 'it moves down with a third');
});

test('lane line: 12 turns give the newest 10, the newest last; a turn that took two events is one', () => {
  const s = chat();
  for (let n = 1; n <= 11; n++) applyEvent(s, turn(n));
  applyEvent(s, { conversation: 'c1', type: 'lane', data: { events: ['[p9] W12 ended its turn', '[p9] W13 ended its turn'], reply: '' }, at: 12 });
  const [line, ...rest] = toMessages(s);
  assert.equal(rest.length, 0);
  assert.equal(line.dropped, true);
  assert.equal(line.events.length, 10);
  assert.deepEqual([line.events[0].label, line.events.at(-1).label], ['W3 ended its turn', 'W12 ended its turn (+1)']);
});

const other = (more, at) => ({ conversation: 'c1', type: 'user', data: { from: 'c2', fromTitle: 'Beta', ...more }, at });
const lineOf = (s) => toMessages(s).find((m) => m.role === 'lane');

test('lane line: a message, a note and a question from another chat are entries in the line, each named by kind and sender, never bubbles', () => {
  const s = chat();
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'mine' }, at: 1 });
  reply(s, 'one', 'm1');
  applyEvent(s, other({ text: 'please look' }, Date.now()));
  applyEvent(s, other({ text: 'for your information', info: true }, 3));
  applyEvent(s, { conversation: 'c1', type: 'note', data: { text: 'a note event', from: 'c2' }, at: 4 });
  applyEvent(s, other({ text: 'which branch?', ask: true }, 5));
  assert.deepEqual(drawnLane(s), ['mine', 'lane', 'one'], 'none of the four is a bubble');
  assert.deepEqual(lineOf(s).events.map((e) => [e.label.split(' · ')[0], e.detail, e.other]), [['Message from Beta', 'please look', true], ['Note from Beta', 'for your information', true],
    ['Note from a deleted chat', 'a note event', true], ['Question from Beta', 'which branch?', true]]);
  assert.equal(new Set(lineOf(s).events.map((e) => e.id)).size, 4, 'each keeps its own id');
  assert.equal(lineOf(s).events.some((e) => e.detailLabel), false, 'its words are chat text, under no heading');
  // Each row says when it came and how it starts, so several from one sender read apart.
  assert.match(lineOf(s).events[0].label, /^Message from Beta · \d\d:\d\d · please look$/);
  applyEvent(s, other({ text: 'x'.repeat(200) + '\nsecond line' }, Date.now()));
  assert.match(lineOf(s).events.at(-1).label, /^Message from Beta · \d\d:\d\d · x{80}$/);
  // One from an earlier day says its day, as a sent message does.
  applyEvent(s, other({ text: 'old news' }, Date.now() - 3 * 86400000));
  assert.match(lineOf(s).events.at(-1).label, /^Message from Beta · \S.* \d\d:\d\d · old news$/);
});

test('lane line: a turn another chat\'s message started shows only the reply in the thread', () => {
  const s = chat();
  applyEvent(s, other({ text: 'do this' }, 1));
  reply(s, 'done', 'm1');
  assert.deepEqual(drawnLane(s), ['lane', 'done']);
});

test('lane line: a message from another chat still marks where its turn starts, with a row that is not drawn', () => {
  const s = chat();
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'mine' }, at: 1 });
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read a', status: 'completed' }));
  reply(s, 'one', 'm1');
  applyEvent(s, other({ text: 'do this' }, 2));
  const rows = toMessages(s), start = rows.findLastIndex((m) => m.role === 'user');
  assert.deepEqual([rows[start].other, rows[start].text], [true, 'do this'], 'the newest turn starts at the other chat\'s message');
  assert.equal(rows.slice(start + 1).some((m) => m.role === 'steps'), false, 'the turn before it lends it no step');
  assert.equal(rows.filter((m) => m.role === 'user').length, 2, 'each turn start counts');
});

test('lane line: entries from other chats are outside the newest-10 limit, in their place among the turns', () => {
  const s = chat();
  applyEvent(s, other({ text: 'early', info: true }, 0));
  for (let n = 1; n <= 12; n++) applyEvent(s, turn(n));
  applyEvent(s, other({ text: 'late' }, 13));
  const line = lineOf(s);
  assert.equal(line.dropped, true);
  assert.deepEqual(line.events.map((e) => e.label.split(' · ')[0]), ['Note from Beta', ...[3, 4, 5, 6, 7, 8, 9, 10, 11, 12].map((n) => `W${n} ended its turn`), 'Message from Beta']);
  // With no turn dropped, nothing says so.
  const few = chat();
  for (let n = 0; n < 12; n++) applyEvent(few, other({ text: 'n' + n, info: true }, n));
  assert.deepEqual([lineOf(few).events.length, lineOf(few).dropped], [12, false]);
});

test('lane line: what P9 tells the agent is an entry in the line, a note whatever way it came, without P9\'s own mark; the user\'s message and an unsigned note stay', () => {
  const s = chat(), p9 = (type, data, at) => applyEvent(s, { conversation: 'c1', type, data: { from: 'p9', ...data }, at });
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'mine' }, at: 1 });
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Read a', status: 'completed' }));
  p9('note', { text: '[P9: this chat was just compacted.]\n\nmore' }, 2);
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Read b', status: 'completed' }));
  reply(s, 'one', 'm1');
  p9('user', { text: '[p9] W1 ended its turn' }, 3);
  p9('user', { text: 'steered in', info: true }, 4);
  reply(s, 'two', 'm2');
  applyEvent(s, { conversation: 'c1', type: 'note', data: { text: 'unsigned' }, at: 5 });
  assert.deepEqual(toMessages(s).filter((m) => !m.other).map((m) => [m.role, m.text ?? null, m.author ?? null]), [['user', 'mine', null], ['steps', null, null], ['assistant', 'one', 'Claude'],
    ['lane', null, null], ['assistant', 'two', 'Claude'], ['user', 'unsigned', 'another chat']]);
  assert.deepEqual(toMessages(s).find((m) => m.role === 'steps').steps.map((x) => x.label), ['Read a', 'Read b'], 'a note splits no group of steps');
  assert.deepEqual(lineOf(s).events.map((e) => [e.label.replace(/ · .*\d\d:\d\d · /, ' | '), e.detail, e.other]), [['Note from P9 | this chat was just compacted.', '[P9: this chat was just compacted.]\n\nmore', true],
    ['Note from P9 | W1 ended its turn', '[p9] W1 ended its turn', true], ['Note from P9 | steered in', 'steered in', true]], 'opened, the words are whole');
  const rows = toMessages(s);
  assert.equal(rows.filter((m) => m.role === 'user' && m.other && m.text === '[p9] W1 ended its turn').length, 1, 'a turn P9 started still marks its start');
});

test('lane line: what P9 tells the user stays in the thread, as does a scheduled prompt, shown by its own words', () => {
  const s = chat();
  applyEvent(s, { conversation: 'c1', type: 'uncapped', data: { text: 'No memory cap here.', from: 'p9' }, at: 1 });
  applyEvent(s, { conversation: 'c1', type: 'user', data: { from: 'p9', text: '[P9: your scheduled prompt s1 (list_schedules). It is not a message from the user.]\n\nCheck the build.\n\n[P9: kept]' }, at: 2 });
  reply(s, 'green', 'm1');
  // The screen knows a scheduled prompt by the words the daemon puts before it: a rewording there changes live-store's too.
  assert.ok(readFileSync(new URL('../apps/server/delegate.mjs', import.meta.url), 'utf8').includes(`'[P9: your scheduled prompt ' + s.id + ' (list_schedules). It is not a message from the user.]\\n\\n' + s.text`), 'delegate.mjs words it as live-store.mjs reads it');
  assert.deepEqual(toMessages(s).map((m) => [m.role, m.text, m.author]), [['user', 'No memory cap here.', 'P9'], ['user', 'Check the build.\n\n[P9: kept]', 'Scheduled prompt'], ['assistant', 'green', 'Claude']]);
});

test('lane line: what P9 puts before a message for the agent is an entry in the line; P9\'s word after a restart stays, under its name', () => {
  const s = chat();
  applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'go on', note: '[P9: this chat moved here from another computer.]\n\n' }, at: 1, cursor: 7 });
  reply(s, 'ok', 'm1');
  applyEvent(s, { conversation: 'c1', type: 'note', data: { text: '[p9] P9 restarted', fromTitle: 'P9' }, at: 2 });
  assert.deepEqual(toMessages(s).filter((m) => !m.other).map((m) => [m.role, m.text ?? null, m.author ?? null]), [['user', 'go on', null], ['lane', null, null], ['assistant', 'ok', 'Claude'], ['user', '[p9] P9 restarted', 'P9']]);
  assert.match(lineOf(s).events[0].label, /^Note from P9 · .* · this chat moved here from another computer\.$/);
});

test('a waiting message names its sender, and a scheduled prompt shows its own words', () => {
  const s = chat(), held = (id, data) => applyEvent(s, { conversation: 'c1', type: 'held', data: { id, when: 'queue', ...data }, at: 1 });
  held('h1', { text: 'mine' });
  held('h2', { text: '[p9] review passed', from: 'p9' });
  held('h3', { text: '[P9: your scheduled prompt s1 (list_schedules). It is not a message from the user.]\n\nCheck the build.', from: 'p9' });
  held('h4', { text: 'hello', from: 'c2', fromTitle: 'Other', info: true });
  assert.deepEqual(toMessages(s).filter((m) => m.held).map((m) => [m.author, m.text]), [['Waiting for this turn to end', 'mine'], ['P9 · Waiting for this turn to end', '[p9] review passed'],
    ['Scheduled prompt · Waiting for this turn to end', 'Check the build.'], ['Other · Note · waiting', 'hello']]);
});

test('lane line: a back-lane turn that lands mid-turn cuts neither the reply nor a group of steps', () => {
  const s = chat();
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run', kind: 'execute', status: 'completed' }));
  applyEvent(s, turn(1));
  applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't2', title: 'Run', kind: 'execute', status: 'completed' }));
  for (const [mid, say] of [['m1', 'numbered'], [undefined, 'unnumbered']]) {
    reply(s, 'half ' + say, mid);
    applyEvent(s, turn(2));
    reply(s, ', whole', mid);
    applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't-' + say, title: 'Run', kind: 'execute', status: 'completed' }));
  }
  assert.deepEqual(drawnLane(s), ['steps 2', 'half numbered, whole', 'steps 1', 'lane', 'half unnumbered, whole', 'steps 1']);
});

test('lane line: a later reply of its own message is not glued onto the one before a back-lane turn', () => {
  const s = chat();
  reply(s, 'one', 'm1');
  applyEvent(s, turn(1));
  reply(s, 'two', 'm2');
  assert.deepEqual(drawnLane(s), ['one', 'lane', 'two']);
});

test('lane line: a thought a back-lane turn lands in stays one', () => {
  const s = chat(), think = (text) => applyEvent(s, up({ sessionUpdate: 'agent_thought_chunk', messageId: 'm1', content: { type: 'text', text } }));
  think('half'); applyEvent(s, turn(1)); think(', whole');
  assert.deepEqual(s.events.filter((e) => e.t === 'thought').map((e) => e.text), ['half, whole']);
});

test('chat-events: a move over ssh after a page\'s move does not keep that machine\'s name', () => {
  const s = chat(), on = (type, data) => applyEvent(s, { conversation: 'c1', type, data, at: 1 });
  on('moving', { host: 'Studio Rig', machine: 'm1' }); on('move-failed', { host: 'Studio Rig' });
  assert.equal(s.movedTo, 'Studio Rig');
  on('moving', null);
  assert.equal(s.movedTo, '');
});

test('chat-events: the agent\'s guess at the next message is kept on the chat until anything newer is said', () => {
  const guess = (text, cursor = 5) => ({ ...up({ sessionUpdate: 'session_info_update', _meta: { promptSuggestions: { suggestions: text === null ? [] : [{ text }] } } }), cursor });
  const s = chat();
  applyEvent(s, guess('run the\n  tests '));
  assert.deepEqual(s.guess, { text: 'run the tests', cur: 5 }, 'one line');
  // What comes at a turn's end, before or after the guess, leaves it.
  for (const e of [{ conversation: 'c1', type: 'turn-end', data: { stopReason: 'end_turn' }, at: 2 }, up({ sessionUpdate: 'usage_update', used: 5, size: 10 }), up({ sessionUpdate: 'session_info_update', title: 'A title' })]) applyEvent(s, e);
  assert.equal(s.guess?.text, 'run the tests');
  applyEvent(s, guess(null));
  assert.equal(s.guess, null, 'an empty list clears it');
  for (const [text, want] of [['x'.repeat(500), 500], ['x'.repeat(501), undefined], ['  ', undefined], [7, undefined]]) { applyEvent(s, guess('before')); applyEvent(s, guess(text)); assert.equal(s.guess?.text.length, want, String(text).slice(0, 5)); }
  for (const e of [{ conversation: 'c1', type: 'user', data: { text: 'hi' }, at: 3 }, { conversation: 'c1', type: 'note', data: { text: 'hi' }, at: 3 },
    up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'more' }, messageId: 'm' }), up({ sessionUpdate: 'agent_thought_chunk', content: { type: 'text', text: 'hm' } }),
    up({ sessionUpdate: 'tool_call', toolCallId: 't9', title: 'Run ls', kind: 'execute', status: 'pending' })]) {
    applyEvent(s, guess('again'));
    applyEvent(s, e);
    assert.equal(s.guess, null, (e.data.sessionUpdate ?? e.type) + ' is newer than the guess');
  }
  assert.ok(!s.events.some((e) => JSON.stringify(e).includes('again')), 'the guess is no line in the chat');
});

test('chat-events: Fork is marked on a reply the agent gave a point for and on the newest reply at rest, only where the agent can fork', () => {
  const say = (s, text, cursor) => applyEvent(s, { ...up({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }), cursor });
  const point = (s) => applyEvent(s, up({ sessionUpdate: 'cursor_update', cursorId: 'p', capabilities: { fork: {} } }));
  const build = (fork) => {
    const s = chat();
    applyEvent(s, { conversation: 'c1', type: 'connected', data: { session: 's', ...(fork && { fork }) }, at: 1 });
    applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'one' }, at: 1, cursor: 1 }); say(s, 'first', 2); point(s);
    applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'two' }, at: 1, cursor: 3 }); say(s, 'second', 4);
    applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: 't', title: 'Read', kind: 'read', status: 'completed' })); point(s);
    applyEvent(s, { conversation: 'c1', type: 'user', data: { text: 'three' }, at: 1, cursor: 6 }); say(s, 'third', 7);
    return s;
  };
  const marks = (s) => toMessages(s).filter((m) => m.role === 'assistant').map((m) => [m.text, !!m.fork]);
  const end = (s) => { applyEvent(s, { conversation: 'c1', type: 'turn-end', data: { stopReason: 'end_turn' }, at: 1 }); return s; };
  const s = build(true);
  assert.deepEqual(marks(s), [['first', true], ['second', false], ['third', false]], 'a point after a tool call is not the reply\'s; not the newest while its turn runs');
  assert.deepEqual(marks(end(s)), [['first', true], ['second', false], ['third', true]], 'at rest the newest forks with no point');
  assert.deepEqual(marks(end(build(false))), [['first', false], ['second', false], ['third', false]], 'an agent that cannot fork');
  // A note under the newest reply starts no turn, and the daemon can still cut there.
  applyEvent(s, { conversation: 'c1', type: 'note', data: { text: 'A worker finished.', from: 'p9' }, at: 1 });
  assert.deepEqual(marks(s), [['first', true], ['second', false], ['third', true]], 'a note after the newest reply keeps its Fork');
  // A daemon that starts a fork from the history where the agent cannot (any): the last reply before each message, whatever the agent.
  const any = build('any');
  assert.deepEqual(marks(any), [['first', true], ['second', true], ['third', false]]);
  applyEvent(any, { conversation: 'c1', type: 'switched', data: { from: 'claude', to: 'codex', mode: 'Ask', by: 'user' }, at: 1, cursor: 8 });
  assert.deepEqual(marks(end(any)), [['first', true], ['second', true], ['third', true]], 'also above a switch');
  // Such a fork's line says so, or a later line when the agent refused at its first message; a copied reply keeps its agent's name.
  const h = chat(); h.agent = 'codex';
  applyEvent(h, { conversation: 'c1', type: 'user', data: { text: 'one', _meta: { 'p9/fork': true } }, at: 1, cursor: 1 }); applyEvent(h, { conversation: 'c1', type: 'update', data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'first' }, _meta: { 'p9/fork': true, 'p9/by': 'claude' } }, at: 1, cursor: 2 });
  applyEvent(h, { conversation: 'c1', type: 'forked', data: { from: 'c0', title: 'Plans', history: true }, at: 1, cursor: 3 }); say(h, 'mine', 5);
  assert.deepEqual(toMessages(h).map((m) => m.author ?? m.origin?.history).filter(Boolean), ['Claude', true, 'Codex']);
  applyEvent(h, { conversation: 'c1', type: 'from-history', data: { handover: 'x' }, at: 1 });
  assert.equal(toMessages(h).filter((m) => m.divider).length, 1, 'said once');
  applyEvent(h, { conversation: 'c1', type: 'from-history', data: { handover: 'x', late: true }, at: 1 });
  assert.match(toMessages(h).at(-1).divider, /^The agent could not fork its own session, so it got the history above as text/);
  applyEvent(h, { conversation: 'c1', type: 'from-history', data: { handover: 'x', late: true, imported: true }, at: 1 });
  assert.equal(toMessages(h).at(-1).divider, 'The agent goes on from the text above, shortened if it is long, not from its own session.', 'a chat from before P9: true with no fork asked for too');
  const f = chat();
  applyEvent(f, { conversation: 'c1', type: 'forked', data: { from: 'c0', title: 'Plans', working: true }, at: 1 });
  assert.deepEqual(toMessages(f).map((m) => [m.divider, m.origin]), [['Forked from "Plans".', { id: 'c0', working: true }]]);
  // A copied message is history: it starts no turn, so a new fork is at rest even when its copy ends inside a turn.
  f.state = 'idle';
  applyEvent(f, { conversation: 'c1', type: 'user', data: { text: 'one', _meta: { 'p9/fork': true } }, at: 1, cursor: 9 });
  assert.deepEqual([!!f.working, f.state, toMessages(f).filter((m) => m.role === 'user').length], [false, 'idle', 1]);
});

test('chat-events: Fork is on no reply above the newest switch to another agent, a cancelled switch included, live and in an older page', () => {
  const ev = (type, data, cursor) => ({ conversation: 'c1', type, data, at: cursor, cursor });
  const say = (text, cursor) => ev('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, cursor), point = (cursor) => ev('update', { sessionUpdate: 'cursor_update', cursorId: 'p' + cursor, capabilities: { fork: {} } }, cursor);
  const sw = (from, to, cursor) => ev('switched', { from, to, mode: 'Ask', by: 'user' }, cursor), end = (cursor) => ev('turn-end', { stopReason: 'end_turn' }, cursor);
  const marks = (s) => toMessages(s).filter((m) => m.role === 'assistant').map((m) => [m.text, !!m.fork]);
  const before = [ev('user', { text: 'one' }, 2), say('first', 3), point(4), end(5)], after = [ev('connected', { session: 't', fork: true }, 7), ev('user', { text: 'two' }, 8), say('second', 9), point(10), end(11)];
  const s = chat();
  for (const e of [ev('connected', { session: 's', fork: true }, 1), ...before]) applyEvent(s, e);
  assert.deepEqual(marks(s), [['first', true]]);
  applyEvent(s, sw('codex', 'claude', 6));
  assert.deepEqual(marks(s), [['first', false]], 'the other agent\'s reply');
  for (const e of after) applyEvent(s, e);
  assert.deepEqual(marks(s), [['first', false], ['second', true]]);
  const page = chat(), old = chat();
  for (const e of after) applyEvent(page, e);
  for (const e of [...before, sw('codex', 'claude', 6)]) applyEvent(old, e, old);
  prependPage(page, old);
  assert.deepEqual(marks(page), [['first', false], ['second', true]], 'the switch on an older page');
  const back = chat();
  for (const e of [ev('connected', { session: 's', fork: true }, 1), ...before, sw('codex', 'claude', 6), sw('claude', 'codex', 7), ev('resumed', { session: 's', fork: true }, 8)]) applyEvent(back, e);
  assert.deepEqual(marks(back), [['first', false]], 'switched straight back: the daemon still cuts nothing above it');
  // A typed command does not take the handover the new agent is owed, and the daemon forks nothing until a message does.
  const owed = chat();
  for (const e of [ev('switched', { from: 'codex', to: 'claude', mode: 'Ask', by: 'user', handover: 'Handover from Codex' }, 6), ev('connected', { session: 't', fork: true }, 7), ev('user', { text: '/context' }, 8), say('usage', 9), point(10), end(11)]) applyEvent(owed, e);
  assert.deepEqual(marks(owed), [['usage', false]]);
  for (const e of [ev('user', { text: 'go' }, 12), say('done', 13), end(14)]) applyEvent(owed, e);
  assert.deepEqual(marks(owed), [['usage', true], ['done', true]]);
  // A turn P9 woke the chat for that ended with nothing said: the reply above it is no longer the newest.
  const woken = chat();
  for (const e of [ev('connected', { session: 's', fork: true }, 1), ev('user', { text: 'one' }, 2), say('first', 3), end(4)]) applyEvent(woken, e);
  assert.deepEqual(marks(woken), [['first', true]]);
  for (const e of [ev('user', { text: 'news', woken: 'a PR' }, 5), point(6), end(7)]) applyEvent(woken, e);
  assert.deepEqual(marks(woken), [['first', false]]);
});

test('chat-events: Fork follows the daemon: an older start with no word keeps the list\'s, a steer or a failed message takes no handover, and a reply the agent adds after a turn\'s end is cut at its own place', () => {
  const ev = (type, data, cursor) => ({ conversation: 'c1', type, data, at: cursor, cursor });
  const say = (text, cursor) => ev('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } }, cursor), point = (cursor) => ev('update', { sessionUpdate: 'cursor_update', cursorId: 'p' + cursor, capabilities: { fork: {} } }, cursor);
  const end = (cursor) => ev('turn-end', { stopReason: 'end_turn' }, cursor);
  const marks = (s) => toMessages(s).filter((m) => m.role === 'assistant').map((m) => [m.text, !!m.fork]);
  const run = (s, list) => { for (const e of list) applyEvent(s, e); return s; };
  // The list offers Fork; the page holds a start from a P9 that said nothing about it.
  const older = chat(); older.forks = true;
  run(older, [ev('user', { text: 'one' }, 1), ev('connected', { session: 's' }, 2), say('first', 3), end(4)]);
  assert.deepEqual(marks(older), [['first', true]]);
  run(older, [ev('resumed', { session: 's', fork: false }, 5)]);
  assert.deepEqual(marks(older), [['first', false]], 'the agent\'s own no');
  // Switched, then a typed command with a message steered into it: the handover is still owed.
  const switched = () => run(chat(), [ev('switched', { from: 'codex', to: 'claude', mode: 'Ask', by: 'user', handover: 'Handover from Codex' }, 6), ev('connected', { session: 't', fork: true }, 7), ev('user', { text: '/context' }, 8)]);
  const steered = run(switched(), [ev('user', { text: 'and this', steered: true }, 9), say('usage', 10), end(11)]);
  assert.deepEqual(marks(steered), [['usage', false]]);
  run(steered, [ev('user', { text: 'go' }, 12), say('done', 13), end(14)]);
  assert.deepEqual(marks(steered), [['usage', false], ['done', true]]);
  for (const failed of [[ev('error', { message: 'no', ends: true }, 13)], [ev('error', { message: 'no start', stderr: '' }, 13), ev('stopped', { result: 'stopped', failed: true }, 14)], [ev('unheld', { id: 'm', text: 'go', why: 'stopped' }, 13), ev('turn-end', { stopReason: 'cancelled' }, 14)], [ev('exited', { code: 1 }, 13)]]) {
    const s = run(switched(), [say('usage', 9), point(10), end(11), ev('user', { text: 'go' }, 12), ...failed]);
    assert.deepEqual(marks(s), [['usage', false]], 'the message that failed carried nothing');
  }
  // Text after the turn's end is drawn in the reply above; the daemon forks it as a reply of its own.
  const added = run(chat(), [ev('connected', { session: 's', fork: true }, 1), ev('user', { text: 'one' }, 2), say('first', 3), point(4), end(5), say(' and more', 6), say(' still', 7)]);
  const reply = () => toMessages(added).findLast((m) => m.role === 'assistant');
  assert.deepEqual([reply().text, reply().cur, !!reply().fork], ['first and more still', 3, false], 'the point before it holds only a part of what is shown');
  run(added, [point(8), ev('user', { text: 'two' }, 9)]);
  assert.deepEqual([reply().fork, reply().forkAt], [true, 6], 'cut where the added text begins, so the fork holds all of it');
});

test('chat-events: a cancelled switch split across Show earlier leaves no divider, and an older page\'s divider names the model switched to', () => {
  const ev = (type, data, cursor) => ({ conversation: 'c1', type, data, at: cursor, cursor });
  const dividers = (s) => s.events.filter((e) => e.t === 'switched');
  // The page break falls between a switch and the switch straight back: the pair meets when the older page joins.
  const s = chat(), old = chat();
  applyEvent(s, ev('switched', { from: 'claude', to: 'codex', mode: 'Ask', by: 'user', resumes: true }, 21));
  applyEvent(s, ev('user', { text: 'carry on' }, 22));
  for (const e of [ev('user', { text: 'go' }, 5), ev('switched', { from: 'codex', to: 'claude', mode: 'Ask', by: 'user', handover: 'Handover from Codex' }, 20)]) applyEvent(old, e, old);
  prependPage(s, old);
  assert.deepEqual([dividers(s).length, s.events.map((e) => e.t)], [0, ['user', 'user']]);
  // A switch that stood is still drawn, and the first model list after it is the new agent's.
  const t = chat(), before = chat();
  applyEvent(t, ev('user', { text: 'later' }, 40));
  for (const e of [ev('switched', { from: 'codex', to: 'claude', mode: 'Ask', by: 'user', handover: 'Handover from Codex' }, 30),
    ev('config', { model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }] } }, 31)]) applyEvent(before, e, before);
  prependPage(t, before);
  assert.deepEqual(dividers(t).map((d) => [d.to, d.toModel]), [['claude', 'Deep']]);
  // A model picked for the new agent's first message: the agent reports its default first and the pick after it. The
  // divider names the pick, live and in an older page, and a model picked once the agent has answered leaves it alone.
  const options = [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }], lists = (current, cursor) => ev('config', { model: { current, options } }, cursor);
  const picked = [ev('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'before' } }, 49), ev('switched', { from: 'codex', to: 'claude', mode: 'Ask', by: 'user', handover: 'Handover from Codex' }, 50),
    ev('user', { text: 'go' }, 51), lists('deep', 52), lists('quick', 53), ev('update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'hi' } }, 54), ev('turn-end', { stopReason: 'end_turn' }, 55), lists('deep', 56)];
  const live = chat(), page = chat(), under = chat();
  for (const e of picked) { applyEvent(live, e); applyEvent(page, e, page); }
  prependPage(under, page);
  assert.deepEqual([dividers(live).map((d) => d.toModel), dividers(under).map((d) => d.toModel), live.model], [['Quick'], ['Quick'], 'Deep']);
});

test('chat-events: the handover the agent a switched chat left wrote goes on that switch\'s divider, on an older page too', () => {
  const ev = (type, data, cursor) => ({ conversation: 'c1', type, data, at: cursor, cursor });
  const sw = ev('switched', { from: 'codex', to: 'claude', mode: 'Ask', by: 'user', handover: 'Handover from Codex' }, 10);
  const wrote = (s) => s.events.filter((e) => e.t === 'switched').map((e) => e.wrote);
  const s = chat();
  for (const e of [sw, ev('user', { text: 'go' }, 11), ev('handing', {}, 12)]) applyEvent(s, e);
  assert.deepEqual(wrote(s), [1], 'being written');
  applyEvent(s, ev('handover', { by: 'agent', text: 'Objective: ship it' }, 13));
  assert.deepEqual([wrote(s), s.events.map((e) => e.t)], [[{ by: 'agent', text: 'Objective: ship it' }], ['switched', 'user']], 'neither event is a line of its own');
  // The page break falls between the switch and what was written for it: the older page's divider gets it, and only that page's.
  const t = chat(), old = chat(), older = chat();
  for (const e of [ev('handing', {}, 12), ev('handover', { by: 'p9', why: 'timeout' }, 13)]) applyEvent(t, e);
  for (const e of [ev('user', { text: 'first' }, 5), sw]) applyEvent(old, e, old);
  applyEvent(older, ev('switched', { from: 'claude', to: 'codex', mode: 'Ask', by: 'user', handover: 'Handover from Claude' }, 2), older);
  prependPage(t, old); prependPage(t, older);
  assert.deepEqual(wrote(t), [undefined, { by: 'p9', why: 'timeout' }]);
});


test('lane line: two turns that other chats\' messages start, with nothing said between them, share one group of steps', () => {
  const s = chat(), tool = (id) => applyEvent(s, up({ sessionUpdate: 'tool_call', toolCallId: id, title: 'run ' + id, status: 'completed' }));
  applyEvent(s, other({ text: 'first job' }, 1));
  tool('t1');
  applyEvent(s, other({ text: 'second job' }, 2));
  tool('t2');
  assert.deepEqual(drawnLane(s), ['steps 2', 'lane'], 'one group, not two with no row between them');
  const rows = toMessages(s), start = rows.findLastIndex((m) => m.role === 'user');
  assert.equal(rows[start].text, 'second job');
  assert.equal(rows.slice(start + 1).findLast((m) => m.role === 'steps').steps.at(-1).label, 'run t2', 'the newest turn still finds its step after its start');
  // Something said between them keeps two groups.
  const said = chat();
  applyEvent(said, other({ text: 'first job' }, 1));
  applyEvent(said, up({ sessionUpdate: 'tool_call', toolCallId: 'a', title: 'run a', status: 'completed' }));
  reply(said, 'done', 'm1');
  applyEvent(said, other({ text: 'second job' }, 2));
  applyEvent(said, up({ sessionUpdate: 'tool_call', toolCallId: 'b', title: 'run b', status: 'completed' }));
  assert.deepEqual(drawnLane(said), ['steps 1', 'lane', 'done', 'steps 1']);
});

test('lane line: an entry says when its message was sent again, is cut between characters, and ends in no bare separator', () => {
  const s = chat();
  applyEvent(s, other({ text: 'again', repeat: true }, Date.now()));
  assert.match(lineOf(s).events.at(-1).label, /^Message from Beta · \d\d:\d\d · sent again after a restart, may be a repeat · again$/);
  applyEvent(s, other({ text: 'x'.repeat(79) + '😀😀' }, Date.now()));
  assert.match(lineOf(s).events.at(-1).label, /· x{79}😀$/u, 'the cut keeps the whole character');
  applyEvent(s, other({ text: '\n  \nthe real first line \r\nmore' }, Date.now()));
  assert.match(lineOf(s).events.at(-1).label, /^Message from Beta · \d\d:\d\d · the real first line$/);
  applyEvent(s, other({ text: '' }, Date.now()));
  assert.match(lineOf(s).events.at(-1).label, /^Message from Beta · \d\d:\d\d$/);
});

test('lane line: the opened list starts at the entry it started with, whatever is hidden or dropped before it', () => {
  const list = (ids) => ids.map((id) => ({ id }));
  const all = list(['a', 'b', 'c', 'd', 'e', 'f', 'g', 'h', 'i', 'j', 'k', 'l']);
  assert.equal(laneStart(all, 'c'), 2, 'opened at the newest 10');
  assert.equal(laneStart(all.filter((e) => e.id !== 'a'), 'c'), 1, 'one before it went: the same first entry');
  assert.equal(laneStart([...all, { id: 'm' }], 'c'), 2, 'one that comes in joins the list');
  assert.equal(laneStart(all.slice(0, 6), 'c'), 0, 'never fewer than the newest 10');
  assert.equal(laneStart(all.filter((e) => e.id !== 'c'), 'c'), 1, 'its own entry gone: the newest 10');
  assert.equal(laneStart(all, null), 0, 'Show older lists them all');
  // Opened with fewer than 10, the list starts at its first entry and keeps it as more come in.
  const few = all.slice(0, 9);
  assert.equal(few[laneStart(few)].id, 'a');
  assert.equal(laneStart(all, few[laneStart(few)].id), 0);
});

test('chat-events: a prompt reload shows one line, that the chat has the new prompt; any other stop says it stopped', () => {
  const s = chat(), ev = (type, data) => applyEvent(s, { conversation: 'c1', type, data, at: 1 });
  ev('stopped', { result: 'stopped', by: 'prompt' });
  assert.equal(s.state, 'stopped');
  assert.deepEqual(s.events, []);
  ev('resumed', { session: 'fake', prompt: true });
  assert.equal(s.state, 'running');
  assert.match(s.events.at(-1).text, /now has the new prompt/);
  ev('stopped', { result: 'stopped', by: 'idle' });
  assert.match(s.events.at(-1).text, /^Stopped/);
});
