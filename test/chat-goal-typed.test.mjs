// O310: the goal line follows the agent's own goal. A /goal line the user types is never steered into a running turn (a
// steer's label hid it from the adapter, and the agent's goal changed with P9 never told): it waits for the turn's end and
// goes as the next prompt, the ordinary way, so the project's instructions still go in with it. "/goal status" asks about the goal: it goes as a bare /goal, not as a new goal named "status". The agent's own check
// of its goal (how many times it found it not met, and why) is kept with it. The stand-in agent reads /goal from the
// prompt's first text block only, as claude-agent-acp does. A /goal queued behind another message goes in a prompt of its own.
// What P9 would put in front of it (project instructions, a parked note, a move note) goes first, as a turn of its own,
// so the /goal still opens its prompt. A multi-line paste starting with /goal is a goal too, the whole paste its text.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { start, call, agent, until, rows, events, pause } from './delegate-helpers.mjs';

test('O310: a typed /goal goes alone and is reported, waits out a turn, and /goal status does not replace the goal', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const chat = (await agent(t, instance)).conversation;
  const now = async () => (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  const goalOf = async () => (await rows(instance)).find((c) => c.id === chat).goal;
  const ended = (from) => until(instance, (e) => e.conversation === chat && e.type === 'turn-end', from);
  const userOf = async (text, from) => (await until(instance, (e) => e.conversation === chat && e.type === 'user' && e.data?.text === text, from)).hit;
  const say = (text, more = {}) => call(instance, `/chat/${chat}/prompt`, 'POST', { text, ...more });
  // Typed while nothing runs: the agent's report sets the line.
  let from = await now();
  assert.ok((await say('/goal ship C')).status < 300);
  await userOf('/goal ship C', from);
  await ended(from);
  assert.deepEqual(await goalOf(), { objective: 'ship C', status: 'active' }, 'the agent\'s report of the typed goal');
  // Typed during a turn (sent as a steer would be): it waits for the turn's end and goes alone, never steered in under P9's label.
  from = await now();
  assert.ok((await say('gate')).status < 300);
  await until(instance, (e) => e.conversation === chat && e.data?.content?.text === 'gating', from);
  const during = await say('/goal ship D');
  assert.ok(during.status < 300, JSON.stringify(during));
  await pause(1500);
  const steers = (() => { try { return fs.readFileSync(path.join(instance.workspace, 'steers.log'), 'utf8'); } catch { return ''; } })();
  assert.ok(!steers.includes('/goal'), 'the typed goal was steered into the running turn: ' + steers);
  const folder = (await rows(instance)).find((c) => c.id === chat).folder;
  const dirs = [...new Set([instance.workspace, folder ? path.resolve(instance.workspace, folder) : instance.workspace])];
  for (const dir of dirs) fs.writeFileSync(path.join(dir, 'go'), '');
  const dUser = await userOf('/goal ship D', from);
  for (let i = 0; i < 100 && (await goalOf())?.objective !== 'ship D'; i += 1) await pause(100);
  assert.equal((await goalOf())?.objective, 'ship D', 'the goal typed during a turn was not reported');
  await ended(dUser.cursor);
  // Queued during a turn behind another message: the two do not join, or the agent would read the /goal as part of that
  // message (and the adapter would not see it); each goes in a prompt of its own.
  for (const dir of dirs) fs.rmSync(path.join(dir, 'go'), { force: true });
  from = await now();
  assert.ok((await say('gate')).status < 300);
  await until(instance, (e) => e.conversation === chat && e.data?.content?.text === 'gating', from);
  assert.ok((await say('plain after', { when: 'queue' })).status < 300);
  assert.ok((await say('/goal ship E', { when: 'queue' })).status < 300);
  for (const dir of dirs) fs.writeFileSync(path.join(dir, 'go'), '');
  await userOf('plain after', from);
  const queued = await userOf('/goal ship E', from); // its own user event: joined, the text would be both messages
  await ended(queued.cursor);
  for (let i = 0; i < 100 && (await goalOf())?.objective !== 'ship E'; i += 1) await pause(100);
  assert.equal((await goalOf())?.objective, 'ship E', 'the queued goal was not reported');
  // "/goal status" asks: the agent gets a bare /goal, and the goal stays.
  from = await now();
  assert.ok((await say('/goal status')).status < 300);
  await userOf('/goal', from);
  await ended(from);
  await until(instance, (e) => e.conversation === chat && e.data?.content?.text === 'goal: ship E', from); // the agent's answer to the question
  assert.deepEqual(await goalOf(), { objective: 'ship E', status: 'active' }, '/goal status replaced the goal');
  assert.ok(!(await events(instance, chat)).some((e) => e.data?._meta?.jetbrains?.air?.goal?.objective === 'status'), 'a goal named "status" was reported');
  // With a file it still asks: the agent would take "status" as the new goal.
  from = await now();
  assert.ok((await say('/goal status', { images: [{ mimeType: 'image/png', data: Buffer.from('a file').toString('base64') }] })).status < 300);
  await userOf('/goal', from);
  await ended(from);
  assert.deepEqual(await goalOf(), { objective: 'ship E', status: 'active' }, '/goal status with a file replaced the goal');
  // The agent's check of the goal: kept as it reports it.
  from = await now();
  assert.ok((await say('goal {"objective":"ship E","status":"active","iterations":3,"lastReason":"two tests still fail"}')).status < 300);
  await ended(from);
  assert.deepEqual(await goalOf(), { objective: 'ship E', status: 'active', iterations: 3, lastReason: 'two tests still fail' });
  // In a project chat with the instructions due, they go first in a P9 turn of their own, and the /goal follows alone,
  // first in its prompt, so the agent's goal and the line agree. A multi-line paste is a goal (r2 #3 made it a message).
  const project = (await call(instance, '/projects', 'POST', { name: 'Fresh', instructions: 'Use tabs.', work: { kind: 'new', parent: '', name: 'fresh' } })).body.project.id;
  const pchat = (await agent(t, instance, { project })).conversation;
  // The fake agent logs in its own working folder: the workspace or the project's folder, whichever the chat runs in.
  const logDirs = [instance.workspace, path.join(instance.workspace, 'fresh')];
  for (const dir of logDirs) if (fs.existsSync(dir)) fs.writeFileSync(path.join(dir, 'log-prompts'), '');
  const logged = (name) => logDirs.filter((dir) => fs.existsSync(path.join(dir, name))).flatMap((dir) => fs.readFileSync(path.join(dir, name), 'utf8').split('\n')).filter(Boolean).map((line) => JSON.parse(line));
  const pGoal = async () => (await rows(instance)).find((c) => c.id === pchat).goal;
  const goalSent = async (text, more, note) => {
    const from = await now();
    assert.ok((await call(instance, `/chat/${pchat}/prompt`, 'POST', { text, ...more })).status < 300);
    const user = (await until(instance, (e) => e.conversation === pchat && e.type === 'user' && e.data?.text === text, from)).hit;
    await until(instance, (e) => e.conversation === pchat && e.type === 'turn-end', user.cursor);
    const sent = logged('prompts.log'), at = sent.findIndex((blocks) => blocks[0]?.startsWith(text.split('\n')[0]));
    assert.ok(at > 0, 'the /goal did not open its prompt: ' + JSON.stringify(sent));
    assert.ok(sent.slice(0, at).some((blocks) => blocks.some((b) => b.includes(note)) && blocks.some((b) => b.includes('context for the user'))), 'the instructions did not go first in a turn of their own: ' + JSON.stringify(sent));
    assert.ok(!sent[at].some((b) => b.includes(note)), 'the instructions went in again with the /goal');
    for (let i = 0; i < 100 && (await pGoal())?.objective !== text.slice(6).trim(); i += 1) await pause(100);
    assert.equal((await pGoal())?.objective, text.slice(6).trim(), 'the agent\'s goal and the line differ');
    return logged('prompt-kinds.log')[at];
  };
  // agent() sent 'mcp' first, which carried the note: new instructions make one due again.
  assert.equal((await call(instance, `/projects/${project}`, 'POST', { name: 'Fresh', instructions: 'Use spaces.' })).status, 200);
  await goalSent('/goal ship F\n\nand a second paragraph pasted with it', {}, 'Use spaces.');
  // A /goal with a file: the file goes with the /goal, the instructions still go first.
  assert.equal((await call(instance, `/projects/${project}`, 'POST', { name: 'Fresh', instructions: 'Use tabs again.' })).status, 200);
  const kinds = await goalSent('/goal review this', { images: [{ mimeType: 'image/png', data: Buffer.from('a file').toString('base64') }] }, 'Use tabs again.');
  assert.equal(kinds[0], 'text');
  assert.ok(['image', 'resource_link'].includes(kinds[1]), 'the file did not go with the /goal: ' + JSON.stringify(kinds));
});

test('a held steer edited into a /goal line waits for the turn\'s end and goes as a prompt; edited into /goal status it asks', { timeout: 180000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  const chat = (await agent(t, instance)).conversation;
  const folder = (await rows(instance)).find((c) => c.id === chat).folder;
  for (const dir of new Set([instance.workspace, folder ? path.resolve(instance.workspace, folder) : instance.workspace])) fs.writeFileSync(path.join(dir, 'slow-tools'), '');
  const now = async () => (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  const goalOf = async () => (await rows(instance)).find((c) => c.id === chat).goal;
  const userOf = async (text, from) => (await until(instance, (e) => e.conversation === chat && e.type === 'user' && e.data?.text === text, from)).hit;
  const steers = () => { try { return fs.readFileSync(path.join(instance.workspace, 'steers.log'), 'utf8'); } catch { return ''; } };
  const heldThenEdit = async (was, text) => {
    const from = await now();
    assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'tools 1' })).status, 202);
    await until(instance, (e) => e.conversation === chat && e.type === 'update' && e.data.sessionUpdate === 'tool_call', from);
    const held = await call(instance, `/chat/${chat}/prompt`, 'POST', { text: was, when: 'steer' });
    assert.ok(held.body?.held, 'not held for the tool step: ' + JSON.stringify(held.body));
    const edit = await call(instance, `/chat/${chat}/held-text`, 'POST', { held: held.body.held, text, was });
    assert.equal(edit.status, 200, JSON.stringify(edit.body));
    return from;
  };
  let from = await heldThenEdit('a plain steer', '/goal ship F');
  const ht = (await events(instance, chat)).find((e) => e.type === 'held-text' && e.cursor > from);
  assert.equal(ht?.data?.when, 'queue', 'the edit tells windows and the phone it now waits for the turn: ' + JSON.stringify(ht?.data));
  const goalUser = await userOf('/goal ship F', from);
  const ends = (await events(instance, chat)).filter((e) => e.type === 'turn-end' && e.cursor > from && e.cursor < goalUser.cursor);
  assert.equal(ends.length, 1, 'it went as the next prompt, after the tool turn ended');
  assert.ok(!steers().includes('/goal'), 'the edited goal was steered into the running turn: ' + steers());
  for (let i = 0; i < 100 && (await goalOf())?.objective !== 'ship F'; i += 1) await pause(100);
  assert.equal((await goalOf())?.objective, 'ship F', 'the agent reported the edited goal');
  await until(instance, (e) => e.conversation === chat && e.type === 'turn-end', goalUser.cursor);
  from = await heldThenEdit('another steer', '/goal status');
  await userOf('/goal', from);
  assert.deepEqual(await goalOf(), { objective: 'ship F', status: 'active' }, '/goal status replaced the goal');
  console.log('PASS O308 held goal: an edited held steer went as /goal ship F after the turn; /goal status went as a bare /goal');
});

test('O310: a typed /goal with a parked note waiting: the note goes first in a turn of its own, the /goal alone after it', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  fs.writeFileSync(path.join(instance.workspace, 'log-prompts'), '');
  const a = await agent(t, instance, { mode: 'Auto' });
  const made = await a.tool('open_chat', { text: 'hello', title: 'Target' });
  const now = async () => (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  await until(instance, (e) => e.conversation === made.chat && e.type === 'turn-end', 0);
  assert.match((await a.tool('send_chat', { chat: made.chat, text: 'a parked note', when: 'note' })).sent, /with its next message/);
  const from = await now();
  assert.ok((await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: '/goal ship N' })).status < 300);
  const user = (await until(instance, (e) => e.conversation === made.chat && e.type === 'user' && e.data?.text === '/goal ship N', from)).hit;
  await until(instance, (e) => e.conversation === made.chat && e.type === 'turn-end', user.cursor);
  const sent = fs.readFileSync(path.join(instance.workspace, 'prompts.log'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const at = sent.findIndex((blocks) => blocks[0] === '/goal ship N');
  assert.ok(at > 0, 'the /goal did not open its prompt: ' + JSON.stringify(sent));
  assert.ok(sent.slice(0, at).some((blocks) => blocks.some((b) => b.includes('a parked note')) && blocks.some((b) => b.includes('context for the user'))), 'the note did not go first: ' + JSON.stringify(sent));
  assert.ok(!sent.slice(at).some((blocks) => blocks.some((b) => b.includes('a parked note'))), 'the note went twice');
  const goal = async () => (await rows(instance)).find((c) => c.id === made.chat).goal;
  for (let i = 0; i < 100 && (await goal())?.objective !== 'ship N'; i += 1) await pause(100);
  assert.equal((await goal())?.objective, 'ship N', 'the agent\'s goal and the line differ');
});

// What P9 cut is told first too: another chat's stop_chat leaves a cut line due, and it goes in the context turn.
test('O310: a typed /goal after another chat cut the turn: the cut line goes first, the /goal alone; Stop in that turn hands the /goal back', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  await call(instance, '/file-protection', 'POST', { on: false });
  fs.writeFileSync(path.join(instance.workspace, 'log-prompts'), '');
  const a = await agent(t, instance, { mode: 'Auto' });
  const made = await a.tool('open_chat', { text: 'slow', title: 'Worker' });
  const dir = path.resolve(instance.workspace, made.folder ?? '.');
  fs.writeFileSync(path.join(dir, 'log-prompts'), '');
  const now = async () => (await call(instance, '/chat/events?after=0&wait=0')).body.cursor;
  const sent = () => fs.readFileSync(path.join(dir, 'prompts.log'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
  const goal = async () => (await rows(instance)).find((c) => c.id === made.chat).goal;
  await until(instance, (e) => e.conversation === made.chat && e.type === 'user', 0);
  assert.equal((await a.tool('stop_chat', { chat: made.chat })).action, 'interrupted');
  await until(instance, (e) => e.conversation === made.chat && e.type === 'turn-end', 0);
  let from = await now();
  assert.ok((await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: '/goal ship K' })).status < 300);
  const user = (await until(instance, (e) => e.conversation === made.chat && e.type === 'user' && e.data?.text === '/goal ship K', from)).hit;
  await until(instance, (e) => e.conversation === made.chat && e.type === 'turn-end', user.cursor);
  const at = sent().findIndex((blocks) => blocks[0] === '/goal ship K');
  assert.ok(at > 0, 'the /goal did not open its prompt: ' + JSON.stringify(sent()));
  assert.ok(sent().slice(0, at).some((blocks) => blocks.some((b) => b.includes('cut short by stop_chat')) && blocks.some((b) => b.includes('context for the user'))), 'the cut line did not go first: ' + JSON.stringify(sent()));
  assert.ok(!sent()[at].some((b) => b.includes('cut short')), 'the cut line went in again with the /goal');
  for (let i = 0; i < 100 && (await goal())?.objective !== 'ship K'; i += 1) await pause(100);
  assert.equal((await goal())?.objective, 'ship K', 'the agent\'s goal and the line differ');
  // The user's Stop during the context turn: the /goal waiting behind it is handed back, never sent.
  // Another cut first, so a context turn is due again.
  from = await now();
  assert.equal((await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: 'slow' })).status, 202);
  await until(instance, (e) => e.conversation === made.chat && e.data?.content?.text === 'working', from);
  assert.equal((await a.tool('stop_chat', { chat: made.chat })).action, 'interrupted');
  await until(instance, (e) => e.conversation === made.chat && e.type === 'turn-end', from);
  fs.writeFileSync(path.join(dir, 'slow-context'), '');
  from = await now();
  assert.ok((await call(instance, `/chat/${made.chat}/prompt`, 'POST', { text: '/goal ship S' })).status < 300);
  await until(instance, (e) => e.conversation === made.chat && e.data?.content?.text === 'context held', from);
  assert.equal((await call(instance, `/chat/${made.chat}/cancel`, 'POST', {})).status, 200);
  await until(instance, (e) => e.conversation === made.chat && e.type === 'unheld' && e.data?.text === '/goal ship S' && e.data?.why === 'cancelled', from);
  await pause(1000);
  assert.ok(!sent().some((blocks) => blocks[0] === '/goal ship S'), 'the /goal went after the Stop');
  assert.equal((await goal())?.objective, 'ship K', 'the goal changed after the Stop');
});
