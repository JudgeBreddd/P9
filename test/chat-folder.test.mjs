import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, rename, rm, symlink, realpath } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { restart, stopChild, remoteDaemon, passkeyDevice, enrollDevice, ledgerPath } from './helpers.mjs';
import { start, call, until, agent } from './delegate-helpers.mjs';

// One folder outside the workspace that the user allowed for one chat (threat model row 24), both restrictions on.
const win = process.platform === 'win32';
const allow = (instance, folder, check) => call(instance, '/chat-folder', 'POST', { path: folder, ...(check && { check }) });
const make = (instance, folder, more) => call(instance, '/chat', 'POST', { provider: 'claude', folder, ...more });
const refusal = { status: 400, error: 'folder-unavailable' };
const no = async (made, why) => { const got = await made; assert.deepEqual({ status: got.status, error: got.body.error }, refusal, why); };
const yes = async (made, why) => { const got = await made; assert.equal(got.status, 201, why + ' ' + JSON.stringify(got.body)); return got.body.conversation; };
// One turn: the agent started, in that folder, and answered.
const turn = async (instance, id) => {
  const after = (await call(instance, '/chat/events?after=0&only=' + id)).body.cursor ?? 0;
  const sent = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'hi' });
  if (sent.status >= 400) return { sent };
  return { sent, end: (await until(instance, (e) => e.conversation === id && ['turn-end', 'error', 'interrupted'].includes(e.type), after)).hit };
};
const outsides = (instance) => { const db = new DatabaseSync(ledgerPath(instance), { readOnly: true }); try { return db.prepare("SELECT key FROM prefs WHERE key LIKE 'outside:%'").all().map((r) => r.key.slice(8)); } finally { db.close(); } };
const folders = async (instance, ...names) => { const out = []; for (const n of names) { const f = path.join(instance.directory, n); await mkdir(f, { recursive: true }); out.push(await realpath(f)); } return out; };

test('chat folder: refused without a yes; the yes is for one chat, in exactly that folder; home, the workspace and P9\'s own never', { timeout: 60000 }, async (t) => {
  const instance = await start(t), dir = instance.directory, [one, inner, two] = await folders(instance, 'one', 'one/inner', 'two');
  await no(make(instance, one), 'no yes yet');
  assert.deepEqual((await allow(instance, one, true)).body, { folder: one });
  await no(make(instance, one), 'the check allows nothing');
  assert.equal((await allow(instance, one)).status, 200);
  await no(make(instance, two), 'another folder'); await no(make(instance, inner), 'a folder inside it');
  const id = await yes(make(instance, one), 'the allowed folder');
  await no(make(instance, one), 'one yes, one chat');
  assert.deepEqual(outsides(instance), [id]);
  const own = path.dirname(ledgerPath(instance));
  for (const [name, folder] of Object.entries({ home: dir, 'drive root': path.parse(dir).root, workspace: instance.workspace, state: instance.state, recovery: instance.recovery, ownership: own }))
    for (const check of [true, false]) assert.deepEqual(await allow(instance, folder, check).then((r) => [r.status, r.body.error]), [403, 'root-refused'], name);
  assert.equal((await allow(instance, path.join(dir, 'missing'))).status, 404);
  for (const body of [{ path: 'one' }, { path: one, extra: 1 }, { path: one, check: false }, { path: 1 }, ['x']]) assert.equal((await call(instance, '/chat-folder', 'POST', body)).status, 400, JSON.stringify(body));
  assert.equal((await call(instance, `/chat/${id}/delete`, 'POST', {})).status, 200);
  assert.deepEqual(outsides(instance), [], 'the yes goes with the chat');
});

test('chat folder: the chat starts there, a fork and the chat that replaces an empty one keep the yes, a used chat\'s replacement and a worker do not', { timeout: 120000 }, async (t) => {
  const instance = await start(t), [one] = await folders(instance, 'one');
  await allow(instance, one);
  const empty = await yes(make(instance, one), 'allowed');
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
  // Its agent's open_chat, with that folder named and with none: a worker never gets the yes.
  await allow(instance, one);
  const lead = await agent(t, instance, { folder: one }), before = outsides(instance).length;
  await allow(instance, one); // one still waiting is the user's, not an agent's to take
  for (const more of [{}, { folder: one }]) {
    const from = (await call(instance, '/chat/events?after=0&only=' + lead.conversation)).body.cursor;
    const pending = lead.tool('open_chat', { text: 'hi', key: 'w' + Object.keys(more).length, ...more });
    const { hit } = await until(instance, (e) => e.conversation === lead.conversation && e.data?.request && /start a Claude worker/.test(e.data.toolCall?.title), from);
    await call(instance, `/chat/${lead.conversation}/answer`, 'POST', { request: hit.data.request, answer: { optionId: 'allow' } }); // yes to the worker is not yes to the folder
    const got = await pending;
    assert.match(JSON.stringify(got), /folder-refused|folder-unavailable/, JSON.stringify(got));
  }
  assert.equal(outsides(instance).length, before);
});

test('chat folder: the yes outlives a restart, and a folder swapped for a link since is refused at the next start', { timeout: 120000 }, async (t) => {
  const instance = await start(t), [one, other] = await folders(instance, 'one', 'other');
  await allow(instance, one);
  const id = await yes(make(instance, one), 'allowed');
  await allow(instance, one);
  await stopChild(instance.child);
  const again = await restart(t, instance, 'state-2');
  await no(make(again, one), 'a yes no chat took is gone with the restart');
  assert.equal((await turn(again, id)).end.type, 'turn-end', 'the chat still starts there');
  await call(again, `/chat/${id}/stop`, 'POST');
  await rename(one, one + '-old'); await symlink(other, one, win ? 'junction' : undefined);
  const { sent, end } = await turn(again, id);
  assert.ok(sent.status >= 400 || end.type !== 'turn-end', 'started through a link: ' + JSON.stringify([sent, end]));
  await rm(one); await rename(one + '-old', one);
  assert.equal((await turn(again, id)).end.type, 'turn-end', 'the real folder back: it starts');
});

test('chat folder: a phone cannot give the yes', { timeout: 60000, skip: win && 'Windows CI has no Playwright Chromium' }, async (t) => {
  const server = await remoteDaemon(t), folder = path.join(server.directory, 'one'); await mkdir(folder);
  const browser = await chromium.launch(); t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone'));
  assert.equal((await server.remote('/chat-folder', { method: 'POST', session, body: { path: folder }, headers: { 'x-p9-op': crypto.randomUUID() } })).status, 404);
});
