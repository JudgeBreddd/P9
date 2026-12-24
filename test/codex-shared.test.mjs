// One Codex process holds every Codex chat (agents.mjs `shared`, chat.mjs pools): each chat keeps its own session and
// MCP token in it, a Stop ends only that chat's session, the last chat out ends the process, and a crash stops them all.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { writeFile, unlink } from 'node:fs/promises';
import { call, pause, events, rows } from './delegate-helpers.mjs';
import { daemon, root } from './helpers.mjs';

test('Codex shares one process: two chats run in it with their own sessions and tokens; a Stop ends one, a crash stops both, the next send starts a new one', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-v2-agent.mjs'), '--acp-share', 'codex'] }));
  const replies = async (id, head) => (await events(instance, id)).filter((e) => e.type === 'update' && String(e.data?.content?.text).startsWith(head)).map((e) => e.data.content.text.slice(head.length));
  const said = async (id, text, head) => {
    const before = (await replies(id, head)).length;
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text })).status < 300, true, text + ': refused');
    for (let i = 0; i < 300; i += 1) { const all = await replies(id, head); if (all.length > before) return all.at(-1); await pause(100); }
    assert.fail(text + ': no reply');
  };
  const state = async (id) => { for (let i = 0; i < 100; i += 1) { const s = (await rows(instance)).find((c) => c.id === id).state; if (s !== 'stopping') return ['idle', 'running', 'turn'].includes(s) ? 'live' : s; await pause(100); } return 'stopping'; };
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'codex' })).body.conversation;

  const a = await make(), b = await make();
  const pid = Number(await said(a, 'pid', 'pid:'));
  assert.equal(Number(await said(b, 'pid', 'pid:')), pid, 'the second Codex chat runs in the same process');
  const token = async (id) => { const [p9] = JSON.parse(await said(id, 'mcp', 'mcp:')); return p9?.headers?.find((h) => h.name === 'x-p9-mcp')?.value ?? p9?.env?.find((e) => e.name === 'P9_MCP_TOKEN')?.value; };
  const [ta, tb] = [await token(a), await token(b)];
  assert.ok(ta && tb && ta !== tb, 'each chat keeps its own MCP token in the shared process');

  // A Stop ends only that chat's session: the process and the other chat run on, and the stopped chat comes back into it.
  assert.equal((await call(instance, `/chat/${a}/stop`, 'POST', {})).status, 200);
  assert.deepEqual([await state(a), await state(b), alive(pid)], ['stopped', 'live', true], 'one Stop ended the shared process');
  assert.equal(await said(b, 'still echo', 'said:'), 'still echo', 'the other chat stopped answering');
  assert.equal(Number(await said(a, 'pid', 'pid:')), pid, 'the stopped chat resumed in another process');

  // The process dies: both chats are stopped, and the next send starts one new process.
  const exits = async (id) => (await events(instance, id)).filter((e) => e.type === 'exited').length;
  const [ea, eb] = [await exits(a), await exits(b)];
  process.kill(pid, 'SIGKILL');
  // The kill returns before the daemon reads the exit: wait for each chat's exited event before reading its state.
  for (let i = 0; i < 100 && (await exits(a) === ea || await exits(b) === eb); i += 1) await pause(100);
  assert.deepEqual([await state(a), await state(b)], ['stopped', 'stopped'], 'a crash of the shared process left a chat running');
  const next = Number(await said(b, 'pid', 'pid:'));
  assert.notEqual(next, pid);
  assert.equal(Number(await said(a, 'pid', 'pid:')), next, 'after the crash the chats share the new process');

  // A Stop while the shared process is still making the chat's session: the session it makes after is closed, not left in it.
  const c = await make();
  await writeFile(path.join(instance.workspace, 'slow-new'), '');
  const sentC = call(instance, `/chat/${c}/prompt`, 'POST', { text: 'hello' }); // answers only once the start ends
  await pause(300);
  assert.equal((await call(instance, `/chat/${c}/stop`, 'POST', {})).status, 200);
  assert.equal((await sentC).status, 409, 'the start went on after its Stop');
  await pause(2500);
  await unlink(path.join(instance.workspace, 'slow-new'));
  assert.equal(await state(c), 'stopped');
  assert.equal(await said(b, 'slowids', 'slow:'), '[true]', 'a session made after its chat was stopped stayed open in the shared process');

  // A shared chat is told its temp folder and that TMPDIR is not set to it, since the process's environment is every chat's.
  const tn = JSON.parse(await said(b, 'tmp', 'tmp:'));
  const folder = tn.note?.split('\n')[0].split(': ')[1];
  assert.ok(folder && tn.note.includes('TMPDIR is not set for this chat') && tn.note.includes('TMPDIR=' + folder), 'the temp note: ' + tn.note);
  assert.notEqual(tn.env, folder, 'the shared process carries one chat\'s temp folder');

  // What the agent sends for a session after its Stop is not handed to that chat's next start.
  await writeFile(path.join(instance.workspace, 'late-update'), '');
  assert.equal((await call(instance, `/chat/${b}/stop`, 'POST', {})).status, 200);
  await pause(1500);
  await unlink(path.join(instance.workspace, 'late-update'));
  assert.equal(await said(b, 'back echo', 'said:'), 'back echo');
  assert.deepEqual(await replies(b, 'late:'), [], 'an update sent after the Stop reached the chat\'s next start');

  // A Stop while the chat's session is resuming: the resume's answer does not bring the chat back, and the session leaves the process.
  assert.equal((await call(instance, `/chat/${a}/stop`, 'POST', {})).status, 200);
  const resumes = async () => (await events(instance, a)).filter((e) => e.type === 'resumed').length;
  const before = await resumes();
  await writeFile(path.join(instance.workspace, 'slow-resume'), '');
  const sentA = call(instance, `/chat/${a}/prompt`, 'POST', { text: 'hello' }); // answers only once the start ends
  await pause(300);
  assert.equal((await call(instance, `/chat/${a}/stop`, 'POST', {})).status, 200);
  assert.equal((await sentA).status, 409, 'the start went on after its Stop');
  await pause(2500);
  await unlink(path.join(instance.workspace, 'slow-resume'));
  assert.equal(await state(a), 'stopped');
  assert.equal(await said(b, 'slowids', 'slow:'), '[true,true]', 'a session resumed after its chat was stopped stayed open in the shared process');
  assert.equal(await resumes(), before, 'a chat stopped while resuming was resumed anyway: ' + (await events(instance, a)).slice(-12).map((e) => e.type + (e.type === 'update' ? ':' + (e.data?.content?.text ?? e.data?.sessionUpdate) : '')).join(' '));

  // The last chat out ends the process.
  for (const id of [a, b]) assert.equal((await call(instance, `/chat/${id}/stop`, 'POST', {})).status, 200);
  for (let i = 0; i < 50 && alive(next); i += 1) await pause(100);
  assert.equal(alive(next), false, 'the shared process outlived its last chat');
});

test('Codex shared process: a close answered late keeps it; one never answered gets it replaced for the next start', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-v2-agent.mjs'), '--acp-share', 'codex'] }));
  const replies = async (id, head) => (await events(instance, id)).filter((e) => e.type === 'update' && String(e.data?.content?.text).startsWith(head)).map((e) => e.data.content.text.slice(head.length));
  const said = async (id, text, head) => {
    const before = (await replies(id, head)).length;
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text })).status < 300, true, text + ': refused');
    for (let i = 0; i < 300; i += 1) { const all = await replies(id, head); if (all.length > before) return all.at(-1); await pause(100); }
    assert.fail(text + ': no reply');
  };
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'codex' })).body.conversation;
  const flag = path.join(instance.workspace, 'close-delay');
  const a = await make(), b = await make();
  const pid = Number(await said(a, 'pid', 'pid:'));
  assert.equal(Number(await said(b, 'pid', 'pid:')), pid);

  // A healthy but slow close (1.5 s): past the 10 s mark the process is still the shared one, and the other chat answers.
  await writeFile(flag, '1500');
  assert.equal((await call(instance, `/chat/${a}/stop`, 'POST', {})).status, 200);
  await pause(11000);
  assert.equal(await said(b, 'slow echo', 'said:'), 'slow echo', 'a slow close stopped the other chat');
  assert.equal(Number(await said(a, 'pid', 'pid:')), pid, 'a slow close replaced the shared process');

  // A close never answered: after 10 s the next start gets a new process; the chat still in the old one keeps it.
  await writeFile(flag, 'never');
  assert.equal((await call(instance, `/chat/${a}/stop`, 'POST', {})).status, 200);
  await pause(13000);
  await unlink(flag);
  const c = await make();
  assert.notEqual(Number(await said(c, 'pid', 'pid:')), pid, 'a process that never answered a close was not replaced');
  assert.equal(Number(await said(b, 'pid', 'pid:')), pid, 'the chat still in the old process was moved');

  // The replaced process still ends with its last chat.
  const alive = (p) => { try { process.kill(p, 0); return true; } catch { return false; } };
  assert.equal((await call(instance, `/chat/${b}/stop`, 'POST', {})).status, 200);
  for (let i = 0; i < 50 && alive(pid); i += 1) await pause(100);
  assert.equal(alive(pid), false, 'the replaced process outlived its last chat');
});

test('O578: Suggest my next message in Codex chats: off by default; a change reaches each chat at its next start, in a new process', { timeout: 180000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-v2-agent.mjs'), '--acp-share', 'codex'] }));
  const texts = async (id, head) => (await events(instance, id)).filter((e) => e.type === 'update' && String(e.data?.content?.text).startsWith(head)).map((e) => e.data.content.text.slice(head.length));
  const said = async (id, text, head) => {
    const before = (await texts(id, head)).length;
    assert.equal((await call(instance, `/chat/${id}/prompt`, 'POST', { text })).status < 300, true, text + ': refused');
    for (let i = 0; i < 300; i += 1) { const all = await texts(id, head); if (all.length > before) return all.at(-1); await pause(100); }
    assert.fail(text + ': no reply');
  };
  const infos = async (id) => (await events(instance, id)).filter((e) => e.data?.sessionUpdate === 'session_info_update').map((e) => e.data._meta);
  const make = async () => (await call(instance, '/chat', 'POST', { provider: 'codex' })).body.conversation;
  const alive = (pid) => { try { process.kill(pid, 0); return true; } catch { return false; } };
  const set = async (body) => { const r = await call(instance, '/next-message', 'POST', body); return [r.status, r.body.on, r.body.codex]; };

  assert.deepEqual((await call(instance, '/next-message')).body, { on: true, codex: false });
  for (const bad of [{ codex: 'on' }, { codex: null }, { codex: 1, on: true }]) assert.equal((await set(bad))[0], 400, JSON.stringify(bad));
  const a = await make(), b = await make();
  assert.equal(await said(a, 'guess run it', 'air:'), 'null', 'off: Codex is told of no extension');
  const old = Number(await said(b, 'pid', 'pid:'));
  await pause(500);
  assert.deepEqual(await infos(a), [], 'and makes no guess');

  // On: the chats now running stay where they are; a chat that starts next has a new process that makes guesses.
  assert.deepEqual(await set({ codex: true }), [200, true, true]);
  assert.equal(Number(await said(a, 'pid', 'pid:')), old, 'a running chat was moved');
  const c = await make();
  assert.deepEqual(JSON.parse(await said(c, 'guess ship it', 'air:')), { version: 1, capabilities: [] });
  for (let i = 0; i < 100 && !(await infos(c)).length; i += 1) await pause(100);
  assert.deepEqual(await infos(c), [{ promptSuggestions: { suggestions: [{ text: 'ship it' }] } }], 'the guess reaches the chat, and no goal with it');
  await pause(500);
  assert.equal((await rows(instance)).find((r) => r.id === c).state, 'running', 'a guess after the turn starts no turn'); // running: its process is live, 'turn' would be work
  const fresh = Number(await said(c, 'pid', 'pid:'));
  assert.notEqual(fresh, old);
  // The same value again replaces nothing, nor does Claude's switch.
  assert.deepEqual([await set({ codex: true }), await set({ on: false })], [[200, true, true], [200, false, true]]);
  assert.equal(Number(await said(await make(), 'pid', 'pid:')), fresh);
  // A stopped chat comes back in the new process; the old one ends with its last chat.
  for (const id of [a, b]) assert.equal((await call(instance, `/chat/${id}/stop`, 'POST', {})).status, 200);
  for (let i = 0; i < 50 && alive(old); i += 1) await pause(100);
  assert.equal(alive(old), false, 'the old process outlived its last chat');
  assert.equal(Number(await said(a, 'pid', 'pid:')), fresh);

  // Off again: the next chat to start is told nothing. (Kept over a restart: profiles.test.mjs, with Claude's switch.)
  assert.deepEqual(await set({ codex: false }), [200, false, false]);
  assert.equal(await said(await make(), 'guess no', 'air:'), 'null');
});
