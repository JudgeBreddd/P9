import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, rename, rm, symlink, realpath, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { chromium } from '@playwright/test';
import { http, restart, stopChild, remoteDaemon, passkeyDevice, enrollDevice, ledgerPath } from './helpers.mjs';
import { start, call, until, agent, events } from './delegate-helpers.mjs';

// One folder outside the workspace that the user allowed for one chat (threat model row 24), both restrictions on.
const win = process.platform === 'win32';
// The yes for the empty chat, chat; without one, the check before the question.
const preview = (instance, folder, chat) => call(instance, '/chat-folder', 'POST', { path: folder, chat, check: true });
const confirm = (instance, folder, chat, token) => call(instance, '/chat-folder', 'POST', { path: folder, chat, token });
const allow = async (instance, folder, chat) => {
  const checked = await preview(instance, folder, chat);
  return checked.status === 200 ? confirm(instance, folder, chat, checked.body.token) : checked;
};
const make = (instance, folder, more) => call(instance, '/chat', 'POST', { provider: 'claude', folder, ...more });
const refusal = { status: 400, error: 'folder-unavailable' };
const no = async (made, why) => { const got = await made; assert.deepEqual({ status: got.status, error: got.body.error }, refusal, why); };
const yes = async (made, why) => { const got = await made; assert.equal(got.status, 201, why + ' ' + JSON.stringify(got.body)); return got.body.conversation; };
const blank = (instance) => yes(make(instance, ''), 'an empty chat in the workspace');
// An empty chat whose yes for folder is waiting.
const asked = async (instance, folder) => { const chat = await blank(instance); assert.equal((await allow(instance, folder, chat)).status, 200); return chat; };
// One turn: the agent started, in that folder, and answered.
const turn = async (instance, id) => {
  const after = (await call(instance, '/chat/events?after=0&only=' + id)).body.cursor ?? 0;
  const sent = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hi' });
  if (sent.status >= 400) return { sent };
  return { sent, end: (await until(instance, (e) => e.conversation === id && ['turn-end', 'error', 'interrupted'].includes(e.type), after)).hit };
};
const outsides = (instance) => { const db = new DatabaseSync(ledgerPath(instance), { readOnly: true }); try { return db.prepare("SELECT key FROM prefs WHERE key LIKE 'outside:%'").all().map((r) => r.key.slice(8)); } finally { db.close(); } };
const folders = async (instance, ...names) => { const out = []; for (const n of names) { const f = path.join(instance.directory, n); await mkdir(f, { recursive: true }); out.push(await realpath(f)); } return out; };

test('chat folder: refused without a yes; the yes is for one chat, in exactly that folder; wide folders are marked and private paths refused', { timeout: 60000 }, async (t) => {
  const instance = await start(t), dir = instance.directory, [one, inner, two] = await folders(instance, 'one', 'one/inner', 'two');
  const chat = await blank(instance), other = await blank(instance), replaces = chat;
  await no(make(instance, one, { replaces }), 'no yes yet');
  const checked = await preview(instance, one, chat);
  assert.equal(checked.body.folder, one);
  assert.equal(checked.body.wide, false);
  await no(make(instance, one, { replaces }), 'the check allows nothing');
  assert.equal((await allow(instance, one, chat)).status, 200);
  await no(make(instance, two, { replaces }), 'another folder'); await no(make(instance, inner, { replaces }), 'a folder inside it');
  await no(make(instance, one), 'a new chat that replaces none'); await no(make(instance, one, { replaces: other }), 'another empty chat');
  const project = (await call(instance, '/projects', 'POST', { name: 'Kept', work: { kind: 'new', parent: '', name: 'kept' } })).body.project.id;
  await no(make(instance, one, { replaces, project }), 'a project\'s chat');
  const id = await yes(make(instance, one, { replaces }), 'the allowed folder');
  await no(make(instance, one, { replaces }), 'one yes, one chat');
  assert.deepEqual(outsides(instance), [id]);
  const own = path.dirname(ledgerPath(instance));
  for (const folder of [dir, path.parse(dir).root, instance.workspace]) {
    const wide = await preview(instance, folder, other);
    assert.equal(wide.body.wide, true, JSON.stringify(wide.body));
  }
  for (const folder of [instance.state, instance.recovery, own]) {
    assert.deepEqual(await preview(instance, folder, other).then((r) => [r.status, r.body.error]), [403, 'root-refused'], folder);
  }
  assert.equal((await preview(instance, path.join(dir, 'missing'), other)).status, 404);
  for (const body of [{ path: 'one', chat }, { path: one }, { path: one, chat: 'x' }, { path: one, chat, check: 'yes' }, { path: one, chat, extra: 1 }, { path: one, check: false }, { path: 1, chat }, ['x']]) assert.equal((await call(instance, '/chat-folder', 'POST', body)).status, 400, JSON.stringify(body));
  assert.equal((await call(instance, `/chat/${id}/delete`, 'POST', {})).status, 200);
  assert.deepEqual(outsides(instance), [], 'the yes goes with the chat');
  const sent = await asked(instance, one);
  assert.equal((await turn(instance, sent)).end.type, 'turn-end');
  await no(make(instance, one, { replaces: sent }), 'a chat that got a message while its yes waited');
});

test('chat folder: a folder swapped for a link while the question is open is refused, and so is the folder it leads to', { timeout: 60000 }, async (t) => {
  const instance = await start(t), [one, other] = await folders(instance, 'one', 'other'), chat = await blank(instance);
  const checked = await preview(instance, one, chat);
  assert.equal(checked.body.folder, one);
  assert.equal(checked.body.wide, false);
  await rename(one, one + '-old'); await symlink(other, one, win ? 'junction' : undefined);
  assert.deepEqual(await confirm(instance, one, chat, checked.body.token).then((r) => [r.status, r.body.error]), [409, 'folder-changed']);
  await no(make(instance, other, { replaces: chat }), 'the link\'s target'); await no(make(instance, one, { replaces: chat }), 'the link');
});

test('chat folder: the chat starts there, a fork and the chat that replaces an empty one keep the yes, a used chat\'s replacement and a worker needs its own yes', { timeout: 120000 }, async (t) => {
  const instance = await start(t), [one] = await folders(instance, 'one');
  const empty = await yes(make(instance, one, { replaces: await asked(instance, one) }), 'allowed');
  const used = await yes(make(instance, one, { replaces: empty }), 'an empty chat, replaced');
  const { end } = await turn(instance, used);
  assert.equal(end.type, 'turn-end', JSON.stringify(end));
  assert.equal((await call(instance, `/chat/${used}/folder`)).body.folder, one, 'it runs in that folder');
  await no(make(instance, one, { replaces: used }), 'a chat with a message is not replaced');
  const at = (await call(instance, '/chat/events?after=0&only=' + used)).body.events.find((e) => e.data?.sessionUpdate === 'agent_message_chunk').cursor;
  const fork = await call(instance, `/chat/${used}/fork`, 'POST', { at });
  assert.equal(fork.status, 201, JSON.stringify(fork.body));
  assert.ok(outsides(instance).includes(fork.body.conversation), 'the fork has it too');
  assert.equal((await turn(instance, fork.body.conversation)).end.type, 'turn-end');
  // Each Manual worker approval names the exact work folder.
  const lead = await agent(t, instance, { folder: one, replaces: await asked(instance, one) }), before = outsides(instance).length;
  for (const more of [{}, { folder: one }]) {
    const from = (await call(instance, '/chat/events?after=0&only=' + lead.conversation)).body.cursor;
    const pending = lead.tool('open_chat', { text: 'hi', key: 'w' + Object.keys(more).length, ...more });
    const { hit } = await until(instance, (e) => e.conversation === lead.conversation && e.data?.request && /start a Claude worker/.test(e.data.toolCall?.title), from);
    assert.ok(hit.data.toolCall.title.includes(JSON.stringify(one)));
    await call(instance, `/chat/${lead.conversation}/answer`, 'POST', { request: hit.data.request, answer: { optionId: 'allow' } });
    const got = await pending;
    assert.ok(got.chat && !got.error, JSON.stringify(got));
    assert.equal(got.folder, one);
  }
  assert.equal(outsides(instance).length, before + 2);
});

test('chat folder: the yes outlives a restart, and a folder swapped for a link since is refused at the next start', { timeout: 120000 }, async (t) => {
  const instance = await start(t), [one, other] = await folders(instance, 'one', 'other');
  const id = await yes(make(instance, one, { replaces: await asked(instance, one) }), 'allowed'), waiting = await asked(instance, one);
  await stopChild(instance.child);
  const again = await restart(t, instance, 'state-2');
  await no(make(again, one, { replaces: waiting }), 'a yes no chat took is gone with the restart');
  assert.equal((await turn(again, id)).end.type, 'turn-end', 'the chat still starts there');
  await call(again, `/chat/${id}/stop`, 'POST');
  await rename(one, one + '-old'); await symlink(other, one, win ? 'junction' : undefined);
  const { sent, end } = await turn(again, id);
  assert.ok(sent.status >= 400 || end.type !== 'turn-end', 'started through a link: ' + JSON.stringify([sent, end]));
  await rm(one); await rename(one + '-old', one);
  assert.equal((await turn(again, id)).end.type, 'turn-end', 'the real folder back: it starts');
});

// One yes per project: the project's folder, for every chat in it, until the user takes it back.
const projectAsk = (instance, folder) => call(instance, '/project-folder', 'POST', { path: folder, check: true });
const projectSay = (instance, folder, token) => call(instance, '/project-folder', 'POST', { path: folder, token });
const projectYes = async (instance, folder) => assert.equal((await projectSay(instance, folder, (await projectAsk(instance, folder)).body.token)).status, 200);
const linked = async (instance, folder) => {
  await projectYes(instance, folder);
  const made = await call(instance, '/projects', 'POST', { name: 'Garden', work: { kind: 'linked', folder } });
  assert.equal(made.status, 201, made.text);
  return made.body.project;
};
const setFolder = (instance, id, allow) => call(instance, `/projects/${id}/folder`, 'POST', { allow });

test('project folder: one yes opens it for every chat of the project and for no other; one moved out loses it', { timeout: 120000 }, async (t) => {
  const instance = await start(t), [one, inner] = await folders(instance, 'one', 'one/inner');
  const project = await linked(instance, one);
  assert.equal(project.outside, 'allowed');
  const first = await yes(make(instance, undefined, { project: project.id }), 'its first chat'), second = await yes(make(instance, undefined, { project: project.id }), 'and the next, not asked again');
  for (const id of [first, second]) assert.equal((await turn(instance, id)).end.type, 'turn-end');
  await no(make(instance, inner, { project: project.id }), 'a folder inside it');
  await no(make(instance, path.dirname(one), { project: project.id }), 'the folder above it');
  await no(make(instance, one), 'a chat outside the project');
  const bare = (await call(instance, '/projects', 'POST', { name: 'Notes', work: { kind: 'p9' } })).body.project.id;
  await no(make(instance, one, { project: bare }), 'another project');
  assert.equal((await call(instance, `/chat/${first}/project`, 'POST', { project: null })).status, 200);
  const out = await turn(instance, first);
  assert.deepEqual([out.sent.status, out.sent.body.error], [409, 'folder-unavailable']);
  const line = await call(instance, `/chat/${first}/folder`);
  assert.deepEqual([line.body.folderToConfirm, line.body.folderProject], [one, undefined], 'it can be given its own yes');
  assert.equal((await call(instance, `/chat/${first}/project`, 'POST', { project: project.id })).status, 200);
  assert.equal((await turn(instance, first)).end.type, 'turn-end', 'back in: the project\'s yes is enough');
  assert.equal((await call(instance, `/projects/${project.id}/delete`, 'POST', {})).status, 200);
  assert.equal((await turn(instance, second)).sent.status, 409, 'the yes went with the project');
});

test('project folder: taken back, its open chats stop and nothing starts there, after a restart too; only a new yes opens it', { timeout: 180000 }, async (t) => {
  let instance = await start(t); const [one, two] = await folders(instance, 'one', 'two');
  const project = await linked(instance, one), id = project.id;
  const mine = await yes(make(instance, undefined, { project: id }), 'its chat'), left = await yes(make(instance, undefined, { project: id }), 'one that leaves');
  const own = await yes(make(instance, one, { replaces: await asked(instance, one) }), 'a chat with a yes of its own');
  for (const chat of [mine, left, own]) assert.equal((await turn(instance, chat)).end.type, 'turn-end');
  assert.equal((await call(instance, `/chat/${left}/project`, 'POST', { project: null })).status, 200);
  const taken = await setFolder(instance, id, false);
  assert.deepEqual([taken.status, taken.body.project.outside, taken.body.project.found, taken.body.stopped, taken.body.left], [200, 'taken', false, 2, 0], taken.text);
  const state = async (chat) => (await call(instance, '/chat')).body.conversations.find((c) => c.id === chat).state;
  assert.deepEqual([await state(mine), await state(left), await state(own)], ['stopped', 'stopped', 'running']);
  const stopped = (await call(instance, '/chat/events?after=0&only=' + mine)).body.events.findLast((e) => e.type === 'stopped');
  assert.equal(stopped.data.by, 'folder');
  const refusedNow = async (why) => {
    assert.deepEqual(await turn(instance, mine).then(({ sent }) => [sent.status, sent.body.error]), [409, 'folder-unavailable'], why);
    await no(make(instance, undefined, { project: id }), why + ', a new chat');
    assert.match((await make(instance, undefined, { project: id })).body.detail, /not allowed: it was taken back/, 'and says why');
    assert.equal((await call(instance, '/files/list?' + new URLSearchParams({ project: id, path: '' }))).status >= 400, true, why + ', its files');
    const line = (await call(instance, `/chat/${mine}/folder`)).body;
    assert.deepEqual([line.folderToConfirm, line.folderProject], [one, id], why);
  };
  await refusedNow('taken back');
  const chatYes = await allow(instance, one, mine);
  assert.deepEqual([chatYes.status, chatYes.body.error], [409, 'project-folder'], 'a chat cannot be given what its project has not');
  await stopChild(instance.child); instance = await restart(t, instance, 'state-2');
  await refusedNow('after a restart');
  // Nothing but a yes for this very folder, asked for just now, opens it, once.
  for (const body of [{}, { allow: 'yes' }, { allow: true, folder: one }]) assert.equal((await call(instance, `/projects/${id}/folder`, 'POST', body)).status, 400);
  assert.equal((await setFolder(instance, id, true)).status, 400, 'no question');
  const shown = await projectAsk(instance, one);
  assert.equal((await setFolder(instance, id, true)).status, 400, 'shown, not answered');
  await projectYes(instance, two);
  assert.equal((await setFolder(instance, id, true)).status, 400, 'a yes for another folder');
  assert.equal((await projectSay(instance, one, shown.body.token)).status, 409, 'an old question');
  await refusedNow('still');
  await projectYes(instance, one);
  const again = await setFolder(instance, id, true);
  assert.deepEqual([again.status, again.body.project?.outside], [200, 'allowed'], again.text);
  assert.equal((await turn(instance, mine)).end.type, 'turn-end');
  await setFolder(instance, id, false);
  assert.equal((await setFolder(instance, id, true)).status, 400, 'one yes, used once');
  const inside = (await call(instance, '/projects', 'POST', { name: 'In', work: { kind: 'linked', folder: '' } })).body.project;
  assert.equal(inside.outside, undefined);
  for (const allow of [true, false]) assert.equal((await setFolder(instance, inside.id, allow)).status, 409, 'a folder in the workspace has no yes');
});

test('project folder: replaced or swapped for a link, it is refused for all its chats until the user says yes to the new one', { timeout: 120000 }, async (t) => {
  const instance = await start(t), [one, other] = await folders(instance, 'one', 'other');
  const { id } = await linked(instance, one), chat = await yes(make(instance, undefined, { project: id }), 'its chat');
  await rename(one, one + '-old'); await symlink(other, one, win ? 'junction' : undefined);
  assert.equal((await turn(instance, chat)).sent.status, 409, 'a link');
  assert.equal((await projectAsk(instance, one)).status, 403, 'nor can it be asked for');
  await rm(one); await mkdir(one);
  assert.equal((await turn(instance, chat)).sent.status, 409, 'another folder of that name');
  await no(make(instance, undefined, { project: id }), 'and a new chat');
  assert.equal((await allow(instance, one, chat)).body.error ?? 'none', 'none', 'an empty chat\'s own yes is only for the chat that replaces it');
  assert.equal((await turn(instance, chat)).sent.status, 409);
  await projectYes(instance, one);
  assert.equal((await setFolder(instance, id, true)).status, 200);
  assert.equal((await turn(instance, chat)).end.type, 'turn-end');
});

test('project folder: an agent cannot give or take the yes, and with the agent lock on the user still can', { timeout: 120000 }, async (t) => {
  const instance = await start(t), [one] = await folders(instance, 'one'), { id } = await linked(instance, one);
  const who = await agent(t, instance, { project: id });
  assert.deepEqual((await who.list()).filter((name) => /project|import/i.test(name)), []);
  const [entry] = JSON.parse((await events(instance, who.conversation)).find((e) => e.data?.content?.text?.startsWith('mcp:')).data.content.text.slice(4));
  const token = entry.env.find((e) => e.name === 'P9_MCP_TOKEN').value; assert.ok(token);
  for (const [route, body] of [['/project-folder', { path: one, check: true }], [`/projects/${id}/folder`, { allow: false }], [`/projects/${id}/folder`, { allow: true }], ['/import-chats/use', { folder: one }]]) {
    const r = await http({ socketPath: instance.credentials.socketPath, route, method: 'POST', headers: { 'x-p9-mcp': token, 'content-type': 'application/json' }, body: JSON.stringify(body) });
    assert.equal(r.status, 401, route);
  }
  for (const file of ['mcp.mjs', 'delegate.mjs', 'mcp-relay.mjs']) assert.doesNotMatch(await readFile(new URL('../apps/server/' + file, import.meta.url), 'utf8'), /projects\.(allowFolder|takeFolder|relocate)|importRun|project-folder/, file);
  assert.equal((await call(instance, '/agent-lock', 'POST', { on: true })).status, 200);
  assert.equal((await setFolder(instance, id, false)).body.project.outside, 'taken');
  await projectYes(instance, one);
  assert.equal((await setFolder(instance, id, true)).body.project.outside, 'allowed');
});

test('project folder: a phone uses only its own confirmation', { timeout: 60000, skip: win && 'Windows CI has no Playwright Chromium' }, async (t) => {
  const server = await remoteDaemon(t), [one] = await folders(server, 'one'), { id } = await linked(server, one);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone'));
  const phone = (route, body) => server.remote(route, { method: 'POST', session, body, headers: { 'x-p9-op': crypto.randomUUID() } });
  assert.equal((await phone(`/projects/${id}/folder`, { allow: false })).body.project.outside, 'taken');
  await projectYes(server, one);
  assert.equal((await phone(`/projects/${id}/folder`, { allow: true })).status, 400, 'the desktop\'s yes');
  const shown = await phone('/project-folder', { path: one, check: true });
  assert.equal((await projectSay(server, one, shown.body.token)).status, 409, 'the phone\'s question answered on the desktop');
  assert.equal((await phone('/project-folder', { path: one, token: shown.body.token })).status, 200);
  assert.equal((await phone(`/projects/${id}/folder`, { allow: true })).body.project.outside, 'allowed');
});

test('chat folder: a phone can confirm for its own chat and cannot use a desktop confirmation', { timeout: 60000, skip: win && 'Windows CI has no Playwright Chromium' }, async (t) => {
  const server = await remoteDaemon(t), [folder] = await folders(server, 'one');
  const browser = await chromium.launch(); t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone'));
  const chat = await blank(server), phone = (route, body) => server.remote(route, { method: 'POST', session, body, headers: { 'x-p9-op': crypto.randomUUID() } });
  await no(phone('/chat', { provider: 'claude', folder, replaces: chat }), 'no confirmation yet');
  const desktop = await preview(server, folder, chat);
  assert.equal((await phone('/chat-folder', { path: folder, chat, token: desktop.body.token })).status, 409);
  const picked = await phone('/chat-folder', { path: folder, chat, check: true });
  assert.equal(picked.status, 200);
  assert.equal((await phone('/chat-folder', { path: folder, chat, token: picked.body.token })).status, 200);
  await no(make(server, folder, { replaces: chat }), 'desktop cannot use the phone grant');
  await yes(phone('/chat', { provider: 'claude', folder, replaces: chat }), 'the enrolled phone confirmed this exact folder');
});


test('chat safety: a stopped Bypass chat keeps its desktop link to an outside file', async (t) => {
  const instance = await start(t);
  const lead = await agent(t, instance, { mode: 'Bypass permissions' });
  const [dir] = await folders(instance, 'link-target');
  const file = path.join(dir, 'sample.txt');
  await writeFile(file, 'example');
  const query = new URLSearchParams({ path: file, source: lead.conversation });
  assert.equal((await call(instance, '/files?' + query)).status, 200);
  await call(instance, `/chat/${lead.conversation}/stop`, 'POST');
  assert.equal((await call(instance, '/files?' + query)).status, 200);
});

test('chat safety: a legacy outside chat forks in exactly its saved folder', async (t) => {
  const instance = await start(t);
  const chat = await blank(instance);
  const [outside] = await folders(instance, 'legacy');
  const db = new DatabaseSync(ledgerPath(instance));
  try {
    db.prepare('UPDATE conversations SET folder = ? WHERE id = ?').run(outside, chat);
    db.prepare('DELETE FROM prefs WHERE key = ?').run('outside-chat-grants-v1');
  }
  finally { db.close(); }
  await stopChild(instance.child);
  const upgraded = await restart(t, instance, 'upgrade');
  const started = await turn(upgraded, chat);
  assert.equal(started.end?.type, 'turn-end', JSON.stringify(started.sent.body));
  const { body: { events } } = await call(upgraded, '/chat/events?after=0&only=' + chat);
  const at = events.find((event) => event.data?.sessionUpdate === 'agent_message_chunk').cursor;
  const fork = await call(upgraded, `/chat/${chat}/fork`, 'POST', { at });
  assert.equal(fork.status, 201, JSON.stringify(fork.body));
  assert.equal((await call(upgraded, `/chat/${fork.body.conversation}/folder`)).body.folder, outside);
  await no(make(upgraded, outside), 'a new chat does not inherit someone else’s folder');
});

test('chat safety: a saved outside path without a grant cannot start an agent', async (t) => {
  const instance = await start(t);
  const chat = await blank(instance);
  const [outside] = await folders(instance, 'unapproved');
  const db = new DatabaseSync(ledgerPath(instance));
  try { db.prepare('UPDATE conversations SET folder = ? WHERE id = ?').run(outside, chat); }
  finally { db.close(); }
  const result = await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'mode', mode: 'Manual' });
  assert.equal(result.status, 409, JSON.stringify(result.body));
});

test('chat safety: an owner can restore a used chat’s exact outside folder', async (t) => {
  const instance = await start(t), [outside, other] = await folders(instance, 'restored', 'other');
  const chat = await yes(make(instance, outside, { replaces: await asked(instance, outside) }), 'confirmed outside folder');
  assert.equal((await turn(instance, chat)).end.type, 'turn-end');
  assert.equal((await call(instance, `/chat/${chat}/stop`, 'POST')).status, 200);
  const db = new DatabaseSync(ledgerPath(instance));
  try { db.prepare('DELETE FROM prefs WHERE key = ?').run('outside:' + chat); }
  finally { db.close(); }
  assert.equal((await turn(instance, chat)).sent.status, 409);
  assert.equal((await preview(instance, other, chat)).status, 400);
  const checked = await preview(instance, outside, chat);
  assert.equal(checked.status, 200, JSON.stringify(checked.body));
  assert.equal((await confirm(instance, other, chat, checked.body.token)).status, 400);
  assert.equal((await confirm(instance, outside, chat, checked.body.token)).status, 200);
  assert.equal((await turn(instance, chat)).end.type, 'turn-end');
});

test('chat safety: an unreadable outside mount does not prevent migration or grant access', async (t) => {
  const instance = await start(t), [outside, healthy] = await folders(instance, 'broken-mount', 'healthy-mount');
  const broken = await blank(instance), good = await blank(instance);
  const db = new DatabaseSync(ledgerPath(instance));
  try {
    const move = db.prepare('UPDATE conversations SET folder = ? WHERE id = ?');
    move.run(outside, broken);
    move.run(healthy, good);
    db.prepare('DELETE FROM prefs WHERE key = ?').run('outside-chat-grants-v1');
  } finally { db.close(); }
  await stopChild(instance.child);
  const preload = path.join(instance.directory, 'broken-mount.mjs');
  await writeFile(preload, `import fs from 'node:fs';
    const realpath = fs.realpathSync.native;
    fs.realpathSync.native = (file, ...args) => {
      if (file === ${JSON.stringify(outside)}) throw Object.assign(new Error('Mount is disconnected'), { code: 'ENOTCONN' });
      return realpath(file, ...args);
    };`);
  const upgraded = await restart(t, { ...instance, extra: { ...instance.extra,
    env: { ...instance.extra.env, NODE_OPTIONS: '--import=' + pathToFileURL(preload).href } } }, 'broken-mount-start');
  assert.ok(!outsides(upgraded).includes(broken));
  assert.ok(outsides(upgraded).includes(good));
});
