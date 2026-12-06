// O310: the goal line follows the agent's own goal. A /goal line the user types is never steered into a running turn (a
// steer's label hid it from the adapter, and the agent's goal changed with P9 never told): it waits for the turn's end and
// goes as the next prompt, the ordinary way, so the project's instructions still go in with it. "/goal status" asks about the goal: it goes as a bare /goal, not as a new goal named "status". The agent's own check
// of its goal (how many times it found it not met, and why) is kept with it. The stand-in agent reads /goal from the
// prompt's first text block only, as claude-agent-acp does. A /goal queued behind another message goes in a prompt of its own.
// One line only: a pasted /goal line with more after it is an ordinary message. A file sent with it does not change that.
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
  // r2 #3: a pasted /goal line with more after it is an ordinary message, not a command (the agent would take the whole
  // paste as the goal): in a project chat the project's instructions go in first, read from what the agent was sent.
  const project = (await call(instance, '/projects', 'POST', { name: 'Fresh', instructions: 'Use tabs.', work: { kind: 'new', parent: '', name: 'fresh' } })).body.project.id;
  const pchat = (await agent(t, instance, { project })).conversation;
  // The fake agent logs in its own working folder: the workspace or the project's folder, whichever the chat runs in.
  const logDirs = [instance.workspace, path.join(instance.workspace, 'fresh')];
  for (const dir of logDirs) if (fs.existsSync(dir)) fs.writeFileSync(path.join(dir, 'log-prompts'), '');
  // agent() sent 'mcp' first, which carried the note: new instructions make one due again for the paste.
  assert.equal((await call(instance, `/projects/${project}`, 'POST', { name: 'Fresh', instructions: 'Use spaces.' })).status, 200);
  from = await now();
  const paste = '/goal ship F\n\nand a second paragraph pasted with it';
  assert.ok((await call(instance, `/chat/${pchat}/prompt`, 'POST', { text: paste })).status < 300);
  const pUser = (await until(instance, (e) => e.conversation === pchat && e.type === 'user' && e.data?.text === paste, from)).hit;
  assert.ok(!pUser.data?.command, 'the multiline /goal paste went as a command');
  await until(instance, (e) => e.conversation === pchat && e.type === 'turn-end', pUser.cursor);
  const sentP = logDirs.filter((dir) => fs.existsSync(path.join(dir, 'prompts.log'))).flatMap((dir) => fs.readFileSync(path.join(dir, 'prompts.log'), 'utf8').split('\n')).filter(Boolean).map((line) => JSON.parse(line)).find((blocks) => blocks.some((b) => b.includes('ship F')));
  assert.ok(sentP && sentP[0].includes('Use spaces.') && !sentP[0].startsWith('/goal'), 'the project note did not go in front of the paste: ' + JSON.stringify(sentP));
  // #627 r2: a one-line /goal with a file, sent while the project's instructions are due, still carries them in front.
  assert.equal((await call(instance, `/projects/${project}`, 'POST', { name: 'Fresh', instructions: 'Use tabs again.' })).status, 200);
  from = await now();
  assert.ok((await call(instance, `/chat/${pchat}/prompt`, 'POST', { text: '/goal review this', images: [{ mimeType: 'image/png', data: Buffer.from('a file').toString('base64') }] })).status < 300);
  const gUser = (await until(instance, (e) => e.conversation === pchat && e.type === 'user' && e.data?.text === '/goal review this', from)).hit;
  await until(instance, (e) => e.conversation === pchat && e.type === 'turn-end', gUser.cursor);
  const sentG = logDirs.filter((dir) => fs.existsSync(path.join(dir, 'prompts.log'))).flatMap((dir) => fs.readFileSync(path.join(dir, 'prompts.log'), 'utf8').split('\n')).filter(Boolean).map((line) => JSON.parse(line)).find((blocks) => blocks.some((b) => b.includes('review this')));
  assert.ok(sentG && sentG[0].includes('Use tabs again.'), 'the goal with a file skipped the project\'s instructions: ' + JSON.stringify(sentG));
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
