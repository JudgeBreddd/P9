// O48 provider profiles (SECURITY.md "Provider profiles"): another service's models in Claude chats. The stand-in agent
// writes what it saw to profile.log: names and a hash, never the key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { daemon, restart, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const KEY = 'sk-profile-test-0f3a9c71d2e84b56'; // made up for this file; no service knows it
const hash = (text) => createHash('sha256').update(text).digest('hex');
const raw = (instance, route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) });
const call = (...args) => raw(...args).then((result) => ({ status: result.status, text: result.text, ...JSON.parse(result.text || '{}') }));
const until = async (check, what, ms = 20000) => {
  for (const end = Date.now() + ms; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 200))) if (await check()) return;
  assert.fail('timed out: ' + what);
};
const start = async (t) => {
  const instance = await daemon(t, undefined, false, async ({ workspace }) => { fs.writeFileSync(path.join(workspace, 'profile.log'), ''); return { args: ['--acp-override', fake] }; });
  instance.said = ''; for (const stream of [instance.child.stdout, instance.child.stderr]) stream.on('data', (chunk) => { instance.said += chunk; });
  return instance;
};
const stop = async (instance) => { instance.child.kill('SIGTERM'); await new Promise((resolve) => instance.child.exitCode !== null ? resolve() : instance.child.once('exit', resolve)); };
const seen = (instance) => fs.readFileSync(path.join(instance.workspace, 'profile.log'), 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line));
const events = async (instance, id) => (await call(instance, '/chat/events?after=0&only=' + id)).events;
const said = async (instance, id, text) => {
  const before = (await events(instance, id)).length;
  const sent = await call(instance, '/chat/' + id + '/prompt', 'POST', { text });
  if (sent.status === 202 || sent.status === 200) await until(async () => (await events(instance, id)).slice(before).some((e) => e.type === 'turn-end'), 'the turn ended');
  return sent;
};
// PD-1 (d): the event types after a chat's last error.
const ended = (list) => list.slice(list.findLastIndex((e) => e.type === 'error') + 1).map((e) => e.type);
const PROFILE = { name: 'Far Cloud', baseUrl: 'https://models.example.test/api/', models: ['glm-5.3', 'kimi-k3:cloud'] };
// Every file under the test's home that holds the key.
const holders = (instance) => fs.readdirSync(instance.directory, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile())
  .map((entry) => path.join(entry.parentPath, entry.name)).filter((file) => { try { return fs.readFileSync(file).includes(KEY); } catch { return false; } })
  .map((file) => path.basename(file));

test('profile chat: its agent gets the model name in its environment and the key in the session request only; no other chat gets either; the key is in one file', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const saved = await call(instance, '/profiles', 'POST', { ...PROFILE, key: KEY });
  assert.equal(saved.status, 200, saved.text);
  assert.deepEqual(saved.profile, { id: saved.profile.id, name: 'Far Cloud', baseUrl: 'https://models.example.test/api', models: PROFILE.models, secret: 'key' });
  const listed = await call(instance, '/profiles');
  assert.ok(!listed.text.includes(KEY) && !saved.text.includes(KEY), 'no reply holds the key');

  const made = await call(instance, '/chat', 'POST', { provider: 'claude', profile: saved.profile.id, model: 'glm-5.3' });
  assert.equal(made.status, 201, made.text);
  await said(instance, made.conversation, 'hello');
  const plain = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await said(instance, plain, 'hello');

  const [first, second] = seen(instance).filter((line) => line.what === 'new' && line.agent === 'claude').slice(-2);
  assert.deepEqual(first, { agent: 'claude', what: 'new', model: 'glm-5.3', custom: 'glm-5.3', names: ['ANTHROPIC_CUSTOM_MODEL_OPTION', 'ANTHROPIC_MODEL'],
    baseUrl: 'https://models.example.test/api', keyHash: hash(KEY), keyOutside: false, guesses: null, todo: '1' });
  assert.deepEqual(second, { agent: 'claude', what: 'new', model: null, custom: null, names: [], baseUrl: null, keyHash: null, keyOutside: false, guesses: null, todo: '1' }, 'a chat with no profile gets nothing from one; every Claude chat gets its checklist tools (O311)');

  const config = (await events(instance, made.conversation)).filter((e) => e.type === 'config').at(-1).data;
  assert.deepEqual(config.model, { current: 'glm-5.3', options: [{ value: 'glm-5.3', name: 'glm-5.3' }] }, 'the chat offers its one model, by the provider\'s name');
  const chats = await call(instance, '/chat');
  assert.deepEqual(chats.conversations.find((c) => c.id === made.conversation).profile, { id: saved.profile.id, name: 'Far Cloud', model: 'glm-5.3', gone: false });
  assert.equal(chats.conversations.find((c) => c.id === plain).profile, undefined);
  assert.ok(!JSON.stringify(chats.lists).includes('glm-5.3'), 'the agent\'s own kept list never gains a profile\'s model');
  assert.ok(!chats.text.includes(KEY) && !JSON.stringify(await events(instance, made.conversation)).includes(KEY), 'no chat list or event holds the key');

  assert.deepEqual(holders(instance), ['profiles.json'], 'the key is in one file');
  const file = fs.readdirSync(instance.directory, { recursive: true }).map((name) => path.join(instance.directory, name)).find((name) => path.basename(name) === 'profiles.json');
  if (process.platform !== 'win32') assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  assert.ok(!file.startsWith(instance.workspace + path.sep), 'not in the workspace');
  assert.ok(!instance.said.includes(KEY), 'the daemon printed no key');

  // A restart: the kept profile still works and the resumed session gets the key again.
  await stop(instance);
  const again = await restart(t, instance, 'state-2');
  await said(again, made.conversation, 'hello again');
  const resumed = seen(again).at(-1);
  assert.deepEqual({ what: resumed.what, model: resumed.model, keyHash: resumed.keyHash, keyOutside: resumed.keyOutside }, { what: 'resume', model: 'glm-5.3', keyHash: hash(KEY), keyOutside: false });
  console.log('PASS profile chat: model name in the agent\'s environment, key only in the session request (new and resume), in one mode 600 file, in no reply, event or output');
});

test('profile: what is refused; a removed profile\'s chat can be read, not continued; a profile chat is not sent to a remote; a wrong key says so', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  for (const [why, body] of [['an http-less URL', { ...PROFILE, baseUrl: 'models.example.test' }], ['a file URL', { ...PROFILE, baseUrl: 'file:///etc' }],
    ['a sign-in inside the URL', { ...PROFILE, baseUrl: 'https://me:secret@models.example.test' }], ['no model', { ...PROFILE, models: [] }],
    ['a model name with a space', { ...PROFILE, models: ['a b'] }], ['a model name that starts with a dash', { ...PROFILE, models: ['--help'] }],
    ['no name', { ...PROFILE, name: ' ' }], ['a key with a line break', { ...PROFILE, key: 'a\nb' }], ['an unknown id', { ...PROFILE, id: 'nope' }]])
    assert.equal((await call(instance, '/profiles', 'POST', body)).status, 400, why);
  assert.deepEqual((await call(instance, '/profiles')).profiles, [], 'nothing refused was kept');
  const { profile } = await call(instance, '/profiles', 'POST', { ...PROFILE, key: KEY });
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'codex', profile: profile.id, model: 'glm-5.3' })).status, 400, 'Codex has no profiles');
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', profile: profile.id, model: 'opus' })).status, 400, 'only a model the profile lists');
  assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', profile: 'nope', model: 'glm-5.3' })).status, 400);
  assert.equal((await call(instance, '/chat')).conversations.length, 0, 'a refused chat is not made');

  const id = (await call(instance, '/chat', 'POST', { provider: 'claude', profile: profile.id, model: 'kimi-k3:cloud' })).conversation;
  await said(instance, id, 'hello');
  const away = await call(instance, '/chat/' + id + '/send-away', 'POST');
  assert.deepEqual([away.status, away.error], [409, 'move-unavailable']);
  assert.match(away.message, /key stays on this computer/);

  // A changed base URL drops the saved key, and a saved key command, unless that save brings one: a key typed for one
  // service is never sent to another address.
  const OTHER = 'sk-profile-other-77aa01bc93de4f20', inFile = () => { // wherever under the test's home the daemon keeps it
    const at = fs.readdirSync(instance.directory, { recursive: true, withFileTypes: true }).find((entry) => entry.isFile() && entry.name === 'profiles.json');
    return fs.readFileSync(path.join(at.parentPath, at.name), 'utf8');
  };
  const second = (await call(instance, '/profiles', 'POST', { ...PROFILE, name: 'Second', key: OTHER })).profile;
  assert.ok(inFile().includes(OTHER));
  const movedTo = (baseUrl, more) => call(instance, '/profiles', 'POST', { ...PROFILE, name: 'Second', id: second.id, baseUrl, ...more }).then((r) => r.profile);
  assert.equal((await movedTo('https://elsewhere.example.test/api')).secret, 'none', 'a new address with no key in the request: the old key is dropped');
  assert.ok(!inFile().includes(OTHER), 'and it is gone from the file');
  assert.equal((await movedTo('https://third.example.test', { command: 'print-key now' })).secret, 'command', 'a new address with its own command keeps that command');
  assert.equal((await movedTo('https://fourth.example.test')).secret, 'none', 'a saved command is dropped the same way');
  assert.ok(!inFile().includes('print-key'));
  assert.equal((await movedTo('https://fifth.example.test', { key: OTHER })).secret, 'key', 'a new address with its own key keeps that key');
  assert.equal((await call(instance, '/profiles/' + second.id, 'DELETE')).status, 200);
  // Edited with no key in the request: the saved key stays. Then a wrong key: the chat says whose key was refused.
  assert.equal((await call(instance, '/profiles', 'POST', { ...PROFILE, id: profile.id, name: 'Far Cloud 2' })).profile.secret, 'key');
  await call(instance, '/chat/' + id + '/stop', 'POST');
  await call(instance, '/profiles', 'POST', { ...PROFILE, id: profile.id, key: 'wrong-key' });
  const refused = await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'again' });
  assert.equal(refused.status, 502, refused.text);
  assert.match((await events(instance, id)).filter((e) => e.type === 'error').at(-1).data.message, /did not accept the key of the profile "Far Cloud"/);
  // PD-1 (d): the user event put the page on Running; a failed start then ends with an event the page reads as stopped.
  assert.deepEqual(ended(await events(instance, id)), ['stopped'], 'a failed start says the chat stopped');
  assert.equal((await call(instance, '/chat')).conversations.find((c) => c.id === id).state, 'stopped');

  assert.equal((await call(instance, '/profiles/' + profile.id, 'DELETE')).status, 200);
  assert.equal((await call(instance, '/chat')).conversations.find((c) => c.id === id).profile.gone, true);
  const gone = await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'still there?' });
  assert.deepEqual([gone.status, gone.error], [409, 'profile-gone']);
  assert.match((await events(instance, id)).filter((e) => e.type === 'error').at(-1).data.message, /profile was removed in Settings/);
  assert.deepEqual(ended(await events(instance, id)), ['stopped'], 'a refused start on a removed profile says the chat stopped');
  assert.equal(seen(instance).filter((line) => line.model === 'kimi-k3:cloud').length, 2, 'no agent was started for the removed profile');
  // Removed while its chat is running: that agent holds the key, so the chat is stopped, not left answering.
  const own = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await said(instance, own, 'model');
  await until(async () => JSON.stringify((await call(instance, '/chat')).lists.claude ?? null).includes('"opus"'), 'Claude\'s own list is kept');
  const live = (await call(instance, '/profiles', 'POST', { ...PROFILE, key: KEY })).profile;
  const running = (await call(instance, '/chat', 'POST', { provider: 'claude', profile: live.id, model: 'glm-5.3' })).conversation;
  assert.equal((await said(instance, running, 'model')).status < 300, true);
  // The profile chat's report is the newest one from a Claude agent here: Claude's own kept list is still Claude's.
  const kept = JSON.stringify((await call(instance, '/chat')).lists.claude ?? null);
  assert.ok(kept.includes('"opus"') && !kept.includes('glm-5.3'), kept);
  assert.equal((await call(instance, '/profiles/' + live.id, 'DELETE')).status, 200);
  let after; // refused from the first moment: 'stopping' while the agent ends, then for good
  await until(async () => { after = await call(instance, '/chat/' + running + '/prompt', 'POST', { text: 'model' }); assert.equal(after.status, 409, after.text); return after.error === 'profile-gone'; }, 'the stopped chat names its removed profile');
  assert.equal((await events(instance, running)).filter((e) => e.type === 'turn-end').length, 1, 'nothing ran after the removal');
  console.log('PASS profile: bad input refused, Codex and unlisted models refused, send-away refused, a wrong key named, a removed profile stops the chat');
});

// PD-1 (a): a hand-off types `claude --resume` into a terminal, which runs on the Claude sign-in. A profile chat refuses it.
test('profile: a profile chat is not handed off to a terminal, and says why; a plain Claude chat still is', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  fs.writeFileSync(path.join(instance.workspace, 'uuid-sessions'), ''); // a hand-off needs a UUID session
  const { profile } = await call(instance, '/profiles', 'POST', { ...PROFILE, key: KEY });
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude', profile: profile.id, model: 'glm-5.3' })).conversation;
  await said(instance, id, 'hello');
  const handed = await call(instance, '/chat/' + id + '/handoff', 'POST');
  assert.deepEqual([handed.status, handed.error], [409, 'handoff-unavailable'], handed.text);
  assert.match(handed.message, /provider profile .* Claude sign-in/);
  assert.equal((await events(instance, id)).some((e) => e.type === 'error'), false, 'a refused hand-off writes no error event: it would end a running turn');
  assert.equal((await events(instance, id)).some((e) => e.type === 'handed-off'), false, 'the profile chat was stopped for a hand-off');
  const own = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await said(instance, own, 'hello');
  assert.equal((await call(instance, '/chat/' + own + '/handoff', 'POST')).error, undefined, 'a plain Claude chat was refused too');
  assert.ok((await events(instance, own)).some((e) => e.type === 'handed-off'));
  console.log('PASS PD-1 (a): profile chat hand-off refused with its reason, in the reply and the chat; a plain Claude chat handed off');
});

// After a hand-off the terminal runs the session; a send here would resume it in a second process. Refused, with
// its reason, until the owner takes it back on purpose (takeBack), which only the owner's message may carry.
test('hand-off: a handed-off chat refuses a send until it is taken back, then runs again', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  fs.writeFileSync(path.join(instance.workspace, 'uuid-sessions'), '');
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  await said(instance, id, 'hello');
  assert.equal((await call(instance, '/chat/' + id + '/handoff', 'POST')).status, 200);
  const turns = (await events(instance, id)).filter((e) => e.type === 'user').length;
  const refusedSend = await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'still here?' });
  assert.deepEqual([refusedSend.status, refusedSend.error], [409, 'handed-off'], refusedSend.text);
  assert.match(refusedSend.message, /Remote Control/);
  assert.equal((await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'x', takeBack: 'yes' })).status, 400, 'takeBack is true or absent');
  assert.equal((await events(instance, id)).filter((e) => e.type === 'user').length, turns, 'a refused send started nothing');
  const ends = (await events(instance, id)).filter((e) => e.type === 'turn-end').length;
  const taken = await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'back here', takeBack: true });
  assert.ok(taken.status === 200 || taken.status === 202, taken.text);
  await until(async () => (await events(instance, id)).some((e) => e.type === 'taken-back'), 'the take-back is marked');
  await until(async () => (await events(instance, id)).filter((e) => e.type === 'turn-end').length > ends, 'the taken-back message ran');
  assert.ok((await said(instance, id, 'and again')).status < 300, 'once taken back, a plain send goes');
  console.log('PASS hand-off: handed-off send refused with its reason; bad takeBack refused; takeBack marks it back and it runs');
});

test('profile: a key command is run with no shell at each chat start and its first line is the key; a failing one starts no agent', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  const script = path.join(instance.directory, 'print-key.mjs'), marker = path.join(instance.directory, 'shell-ran');
  fs.writeFileSync(script, `if (process.argv[2] === 'fail') process.exit(3); console.log(${JSON.stringify(KEY)}); console.log('second line');\n`);
  // The ; and the $( ) would run under a shell; with none they are plain arguments the script ignores.
  const { profile } = await call(instance, '/profiles', 'POST', { ...PROFILE, command: `${process.execPath} ${script} ok ; touch ${marker} $(touch ${marker})` });
  assert.equal(profile.secret, 'command');
  const id = (await call(instance, '/chat', 'POST', { provider: 'claude', profile: profile.id, model: 'glm-5.3' })).conversation;
  await said(instance, id, 'hello');
  assert.deepEqual([seen(instance).at(-1).keyHash, seen(instance).at(-1).keyOutside], [hash(KEY), false]);
  assert.ok(!fs.existsSync(marker), 'no shell read the command');
  assert.deepEqual(holders(instance), ['print-key.mjs'], 'P9 kept the command, not what it printed');

  await call(instance, '/chat/' + id + '/stop', 'POST');
  await call(instance, '/profiles', 'POST', { ...PROFILE, id: profile.id, command: `${process.execPath} ${script} fail` });
  const count = seen(instance).length;
  const failed = await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'again' });
  assert.equal(failed.status, 502, failed.text);
  assert.match((await events(instance, id)).filter((e) => e.type === 'error').at(-1).data.message, /key command .* failed or printed nothing/);
  assert.deepEqual(ended(await events(instance, id)), ['stopped'], 'a failed key command says the chat stopped');
  assert.equal(seen(instance).length, count, 'no session was asked for without a key');
  console.log('PASS profile: the key command runs without a shell per chat start; a failing one starts no session');
});

test('Suggest my next message: on by default; off tells each Claude chat\'s agent at its next start, beside a profile\'s own settings; the guess stays in the chat\'s events', { timeout: 120000 }, async (t) => {
  const instance = await start(t);
  assert.equal((await call(instance, '/next-message')).on, true);
  for (const bad of [{ on: 'off' }, {}, null]) assert.equal((await call(instance, '/next-message', 'POST', bad)).status, 400, JSON.stringify(bad));
  const create = async (more = {}) => (await call(instance, '/chat', 'POST', { provider: 'claude', ...more })).conversation;
  const first = await create();
  await said(instance, first, 'guess run the tests');
  const guesses = (list) => list.flatMap((e) => e.data?._meta?.promptSuggestions ? [e.data._meta.promptSuggestions.suggestions.map((g) => g.text)] : []);
  await until(async () => guesses((await call(instance, `/chat/events?after=0&only=${first}&tail=20&until=1000000`)).events ?? []).length, 'a chat\'s tail holds its guess');
  assert.equal(seen(instance).at(-1).guesses, null, 'on: nothing is asked of the agent');

  assert.deepEqual([(await call(instance, '/next-message', 'POST', { on: false })).on, (await call(instance, '/next-message')).on], [false, false]);
  await said(instance, await create(), 'hello');
  assert.deepEqual([seen(instance).at(-1).what, seen(instance).at(-1).guesses], ['new', false]);
  const { profile } = await call(instance, '/profiles', 'POST', { ...PROFILE, key: KEY });
  await said(instance, await create({ profile: profile.id, model: 'glm-5.3' }), 'hello');
  assert.deepEqual([seen(instance).at(-1).guesses, seen(instance).at(-1).keyHash], [false, hash(KEY)], 'a profile keeps its key');

  assert.equal((await call(instance, '/next-message', 'POST', { codex: true })).codex, true); // Codex's own: codex-shared.test.mjs
  await stop(instance);
  const again = await restart(t, instance, 'state-2');
  assert.deepEqual([(await call(again, '/next-message')).on, (await call(again, '/next-message')).codex], [false, true], 'kept over a restart');
  await said(again, first, 'hello again');
  assert.deepEqual([seen(again).at(-1).what, seen(again).at(-1).guesses], ['resume', false]);
  assert.equal((await call(again, '/next-message', 'POST', { on: true })).on, true);
});
