// O189: a sprint script can reach its sprint's chats. P9 gives each approved script run a token (P9_SCRIPT_TOKEN) and
// the desktop socket (P9_SCRIPT_SOCKET); POST /script with that token sends a note (starts no turn) or a prompt (queued
// once, marked as a script's, not the user's) to the sprint's lead, a chat under it or the lead's parent. The token
// works only while that run runs, for at most 20 calls, and never reaches hooks.log or P9's state files.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { daemon, http, authenticated, root } from './helpers.mjs';

const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  .then((result) => ({ ...result, body: result.text ? JSON.parse(result.text) : null }));
// What a script does: no desktop cookie, only its token.
const say = (socketPath, token, body) => http({ socketPath, route: '/script', method: 'POST',
  headers: { 'content-type': 'application/json', ...(token === undefined ? {} : { 'x-p9-script': token }) }, body: JSON.stringify(body) })
  .then((result) => ({ status: result.status, body: result.text ? JSON.parse(result.text) : null }));
const wait = async (check, what, tries = 150) => { for (let i = 0; i < tries; i += 1) { const v = await check(); if (v) return v; await new Promise((r) => setTimeout(r, 200)); } assert.fail('timed out: ' + what); };
// A chat's MCP client, once it answered its 'mcp' prompt (as sprint-owner-v.test.mjs does).
async function attach(t, events, conversation) {
  const hit = await wait(async () => (await events(conversation)).find((e) => e.data?.content?.text?.startsWith('mcp:')), 'the mcp reply of ' + conversation);
  const { Client } = await import('../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js');
  const { StdioClientTransport } = await import('../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js');
  const [one] = JSON.parse(hit.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: one.command, args: one.args, env: Object.fromEntries(one.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  return { tool: async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text) };
}
const filesUnder = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((d) => { const p = path.join(dir, d.name); return d.isDirectory() ? filesUnder(p) : d.isFile() ? [p] : []; });

test('script-say: a sprint script\'s token sends its lead a note and a queued prompt, only its own sprint, at most 20 calls, only while it runs', { timeout: 240000 }, async (t) => {
  // P9_NOTE_MS: the project note read takes 1.5 s, so a chat can be archived inside it (#620 r1 #2 below); P9_SHELL_START_MS:
  // the start snapshot too, so a steer waits for it long enough to archive the chat meanwhile (#620 r2).
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')], env: { P9_NOTE_MS: '1500', P9_SHELL_START_MS: '1500' } }));
  await call(instance, '/delegation', 'POST', { start: 'agent', max: 5, workers: [] });
  await call(instance, '/file-protection', 'POST', { on: false });
  const events = async (id) => (await call(instance, '/chat/events?after=0&only=' + id)).body.events;
  const warm = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  await call(instance, `/chat/${warm}/prompt`, 'POST', { text: 'config' });
  await wait(async () => (await events(warm)).some((e) => e.data?.content?.text?.startsWith('config:')), 'model list');
  const repo = path.join(instance.workspace, 'repo');
  fs.mkdirSync(repo);
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']);
  fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  execFileSync('git', ['-C', repo, 'add', '-A']);
  execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'a']);
  const project = (await call(instance, '/projects', 'POST', { name: 'Said', work: { kind: 'new', parent: '', name: 'said' } })).body.project.id;
  const s = (await call(instance, '/projects/' + project + '/sprints', 'POST', { title: 'A script says' })).body, sprint = s.sprint;
  fs.writeFileSync(path.join(s.folder, 'sprint.md'), '# Plan\n\n- [ ] a1: a piece. Role: w1.\n');
  fs.writeFileSync(path.join(s.folder, 'roles.json'), JSON.stringify({ folder: 'repo', roles: [{ key: 'lead', provider: 'claude', model: 'haiku', effort: 'low' }] }));
  fs.writeFileSync(path.join(s.folder, 'roles/lead.work.md'), 'mcp');
  fs.copyFileSync(path.join(root, 'test/fixtures/script-say-hook.mjs'), path.join(s.folder, 'say-hook.mjs'));
  // O189 2b: a chat outside the sprint (here a root chat standing in for the coordinator) that the approved row names.
  const coord = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  fs.writeFileSync(path.join(s.folder, 'hooks.json'), JSON.stringify({ scripts: [{ name: 'say', command: process.execPath + ' say-hook.mjs', point: 'sprint-start', notify: coord }] }));
  // Started by an agent's start_sprint (the user's yes), so the lead has a parent: the starter.
  const starter = (await call(instance, '/chat', 'POST', { provider: 'claude', project })).body.conversation;
  await call(instance, `/chat/${starter}/prompt`, 'POST', { text: 'mcp', mode: 'Auto' });
  const S = await attach(t, events, starter);
  const going = S.tool('start_sprint', { sprint });
  const ask = await wait(async () => (await events(starter)).find((e) => e.type === 'approval'), 'the start question');
  await call(instance, `/chat/${starter}/answer`, 'POST', { request: ask.data.request, answer: { optionId: 'allow' } });
  const started = await going;
  assert.equal(started.error, undefined, JSON.stringify(started));
  const rows = async () => (await call(instance, '/chat')).body.conversations;
  assert.equal((await rows()).find((c) => c.id === sprint).parent, starter, 'the lead\'s parent is not the starter');
  // A worker under the lead (its role added after Start, so the lead opens it).
  fs.writeFileSync(path.join(s.folder, 'roles.json'), JSON.stringify({ folder: 'repo', roles: [{ key: 'lead', provider: 'claude', model: 'haiku', effort: 'low' }, { key: 'w1', provider: 'claude', model: 'haiku', effort: 'low' }] }));
  const L = await attach(t, events, sprint);
  const worker = (await L.tool('open_chat', { text: 'hello', key: 'w1' }));
  assert.ok(worker.chat && !worker.error, JSON.stringify(worker));

  // The running script's environment: the desktop socket and a token of its own.
  const envFile = path.join(s.folder, 'script-env.json');
  const env = await wait(() => fs.existsSync(envFile) && JSON.parse(fs.readFileSync(envFile, 'utf8')), 'the script\'s environment file');
  assert.match(String(env.token), /^[0-9a-f]{64}$/, 'P9_SCRIPT_TOKEN is not in the script\'s environment: ' + JSON.stringify(env));
  assert.equal(env.socket, instance.credentials.socketPath);
  // Only the owner's uid reaches the socket at all: 0600, owned by the daemon's (this test's) user.
  const st = fs.statSync(env.socket);
  assert.deepEqual([st.mode & 0o777, st.uid], [0o600, process.getuid()]);

  // No token, or a wrong one: refused before anything else is read.
  assert.equal((await say(env.socket, undefined, { action: 'note', chat: sprint, text: 'x' })).status, 401);
  assert.equal((await say(env.socket, '0'.repeat(64), { action: 'note', chat: sprint, text: 'x' })).status, 401);

  // A note to the lead: a note event from P9, and no turn (no user message with it).
  const noted = await say(env.socket, env.token, { action: 'note', chat: sprint, text: 'usage tier 2 from the sampler' });
  assert.equal(noted.status, 200, JSON.stringify(noted.body));
  await wait(async () => (await events(sprint)).some((e) => e.type === 'note' && JSON.stringify(e.data).includes('usage tier 2 from the sampler')), 'the note');
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal((await events(sprint)).filter((e) => e.type === 'user' && JSON.stringify(e.data).includes('usage tier 2 from the sampler')).length, 0, 'the note started a turn');

  // A prompt to the lead: queued once, P9's, with the script's first line.
  const prompted = await say(env.socket, env.token, { action: 'prompt', chat: sprint, text: 'please look at usage now' });
  assert.equal(prompted.status, 200, JSON.stringify(prompted.body));
  const users = await wait(async () => { const u = (await events(sprint)).filter((e) => e.type === 'user' && JSON.stringify(e.data).includes('please look at usage now')); return u.length ? u : null; }, 'the prompt');
  await new Promise((r) => setTimeout(r, 1500));
  const again = (await events(sprint)).filter((e) => e.type === 'user' && JSON.stringify(e.data).includes('please look at usage now'));
  assert.equal(again.length, 1, 'the prompt arrived ' + again.length + ' times');
  assert.equal(users[0].data.from, 'p9');
  assert.match(JSON.stringify(users[0].data), /\[P9: from sprint script say, not from the user\.\]/);

  // A worker under the lead and the lead's parent are this sprint's too.
  const toWorker = await say(env.socket, env.token, { action: 'note', chat: worker.chat, text: 'for the worker' });
  assert.equal(toWorker.status, 200, JSON.stringify(toWorker.body));
  await wait(async () => (await events(worker.chat)).some((e) => e.type === 'note' && JSON.stringify(e.data).includes('for the worker')), 'the worker\'s note');
  const toParent = await say(env.socket, env.token, { action: 'prompt', chat: starter, text: 'for the starter' });
  assert.equal(toParent.status, 200, JSON.stringify(toParent.body));
  await wait(async () => (await events(starter)).some((e) => e.type === 'user' && e.data.from === 'p9' && JSON.stringify(e.data).includes('for the starter')), 'the parent\'s prompt');
  // O189 2b: the one chat the approved row names (notify) is reached too, a note that starts no turn.
  const toCoord = await say(env.socket, env.token, { action: 'note', chat: coord, text: 'tier 3 for the coordinator' });
  assert.equal(toCoord.status, 200, JSON.stringify(toCoord.body));
  await wait(async () => (await events(coord)).some((e) => e.type === 'note' && JSON.stringify(e.data).includes('tier 3 for the coordinator')), 'the named chat\'s note');
  // Only this sprint's chats and the named one: any other chat is refused; only note or prompt (never steer).
  const other = await say(env.socket, env.token, { action: 'note', chat: warm, text: 'not yours' });
  assert.deepEqual([other.status, other.body.error], [422, 'not-this-sprints']);
  assert.equal((await say(env.socket, env.token, { action: 'steer', chat: sprint, text: 'now' })).status, 400);
  // #601 r1 (O293): an archived chat is not prompted or noted (an `every` script would keep writing in a hidden chat).
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: true })).status, 200);
  const hidden = await say(env.socket, env.token, { action: 'prompt', chat: worker.chat, text: 'to an archived chat' });
  assert.deepEqual([hidden.status, hidden.body.error], [409, 'chat-archived']);
  assert.equal((await events(worker.chat)).some((e) => JSON.stringify(e.data ?? {}).includes('to an archived chat')), false, 'nothing went in');
  const hiddenNote = await say(env.socket, env.token, { action: 'note', chat: worker.chat, text: 'a note to an archived chat' });
  assert.deepEqual([hiddenNote.status, hiddenNote.body.error], [409, 'chat-archived'], 'a note is refused too, not parked');
  // #620 r1 #2 (O293): archived after the prompt was taken, while P9 reads the project note (before the turn starts): it is
  // refused there, before its user event (so no project note is marked sent and no ready report ends). The owner's Send now
  // taken meanwhile (it waits first in line, as the row says turn) runs when that start gives up.
  const state = async () => (await call(instance, '/chat')).body.conversations.find((c) => c.id === worker.chat)?.state;
  const echoed = async (text) => (await events(worker.chat)).some((e) => e.data?.content?.text?.startsWith('echo:') && e.data.content.text.includes(text));
  const settle = () => wait(async () => ['idle', 'running'].includes(await state()), 'the worker idle');
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  await settle();
  const racing = say(env.socket, env.token, { action: 'prompt', chat: worker.chat, text: 'archived during the note read' });
  await wait(async () => (await state()) === 'turn', 'the prompt in its note read', 20);
  const owners = await call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'the owner meanwhile', when: 'now' });
  assert.ok(owners.status < 300, JSON.stringify(owners.body));
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: true })).status, 200);
  const raced = await racing;
  assert.deepEqual([raced.status, raced.body.error], [409, 'chat-archived'], JSON.stringify(raced.body));
  await wait(() => echoed('the owner meanwhile'), 'the owner\'s message after the script\'s start was handed back');
  await settle();
  assert.equal(await echoed('archived during the note read'), false, 'the script\'s prompt reached the agent of an archived chat');
  assert.equal((await events(worker.chat)).some((e) => e.type === 'user' && JSON.stringify(e.data).includes('archived during the note read')), false, 'no user event');
  // Queued behind a running turn, then archived: archiving takes it out of the queue (dropScripts) and says so; the owner's
  // queued message behind it still goes at the turn's end.
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  await call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'cwd' });
  const cwd = (await wait(async () => (await events(worker.chat)).findLast((e) => e.data?.content?.text?.startsWith('cwd:')), 'the worker\'s folder')).data.content.text.slice(4).replace(/^[a-z]+:/, ''); // 'new:' or 'resume:' and the folder
  await settle();
  await call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'gate' });
  await wait(async () => (await events(worker.chat)).some((e) => e.data?.content?.text === 'gating'), 'the held turn');
  const behind = await say(env.socket, env.token, { action: 'prompt', chat: worker.chat, text: 'queued behind a turn' });
  assert.deepEqual([behind.status, behind.body.sent], [200, 'queued'], JSON.stringify(behind.body));
  const ownerBehind = await call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'owner queued behind', when: 'queue' });
  assert.ok(ownerBehind.status < 300, JSON.stringify(ownerBehind.body));
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: true })).status, 200);
  for (const dir of new Set([cwd, instance.workspace])) fs.writeFileSync(path.join(dir, 'go'), ''); // the agent's process folder
  await wait(() => echoed('owner queued behind'), 'the owner\'s queued message, still sent');
  await wait(async () => (await events(worker.chat)).some((e) => e.type === 'unheld' && e.data.why === 'chat-archived' && e.data.text?.includes('queued behind a turn')), 'the queued script prompt handed back');
  await settle();
  assert.equal(await echoed('queued behind a turn'), false, 'the queued script prompt reached the agent of an archived chat');
  // Kept by its lead's pause, archived, unarchived, then resumed: Resume does not send it (archived since it was kept),
  // and the window is told.
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  await L.tool('pause_sprint', { chat: worker.chat });
  const kept = await say(env.socket, env.token, { action: 'prompt', chat: worker.chat, text: 'kept by a pause' });
  assert.equal(kept.status, 200, JSON.stringify(kept.body));
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: true })).status, 200);
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  await L.tool('resume_sprint', { chat: worker.chat });
  await wait(async () => (await events(worker.chat)).some((e) => e.type === 'unheld' && e.data.why === 'chat-archived' && e.data.text?.includes('kept by a pause')), 'the kept script prompt handed back');
  await new Promise((resolve) => setTimeout(resolve, 1500));
  await settle();
  assert.equal(await echoed('kept by a pause'), false, 'the kept script prompt reached the agent on Resume after an archive');
  // #620 r5: kept by a pause, resumed, then archived and unarchived inside its note read (P9_NOTE_MS): the start's last check
  // reads the archive history, not only the flag, so it is refused before its user event and never sent.
  await L.tool('pause_sprint', { chat: worker.chat });
  assert.equal((await say(env.socket, env.token, { action: 'prompt', chat: worker.chat, text: 'kept across the note read' })).status, 200);
  const resuming = L.tool('resume_sprint', { chat: worker.chat }); // it answers once its delivery is done, so not awaited here
  await wait(async () => (await state()) === 'turn', 'the resumed prompt in its note read', 20);
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: true })).status, 200);
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  await resuming;
  await wait(async () => (await events(worker.chat)).some((e) => e.type === 'unheld' && e.data.why === 'chat-archived' && e.data.text?.includes('kept across the note read')), 'the resumed prompt handed back');
  await settle();
  assert.equal((await events(worker.chat)).filter((e) => e.type === 'unheld' && e.data.why === 'chat-archived' && e.data.text?.includes('kept across the note read')).length, 1, 'one refusal');
  assert.equal((await events(worker.chat)).some((e) => e.type === 'user' && JSON.stringify(e.data).includes('kept across the note read')), false, 'no user event');
  assert.equal(await echoed('kept across the note read'), false, 'the resumed script prompt reached the agent after an archive in its note read');
  // #620 r8: kept by a pause and resumed into a busy chat, so it waits in the turn's queue; the turn's end drains it into a
  // new body. Archived and unarchived inside that start's note read, it is refused there: the drained body keeps the
  // script's cursor, so the archive since counts, not only the flag.
  const gating = async () => (await events(worker.chat)).filter((e) => e.data?.content?.text === 'gating').length, gatesBefore = await gating();
  for (const dir of new Set([cwd, instance.workspace])) fs.rmSync(path.join(dir, 'go'), { force: true }); // left by the first gate
  await call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'gate' });
  await wait(async () => (await gating()) > gatesBefore, 'the held turn');
  await L.tool('pause_sprint', { chat: worker.chat });
  assert.equal((await say(env.socket, env.token, { action: 'prompt', chat: worker.chat, text: 'kept through the queue' })).status, 200);
  const into = L.tool('resume_sprint', { chat: worker.chat });
  await wait(async () => (await events(worker.chat)).some((e) => e.type === 'held' && e.data.when !== 'pause' && e.data?.text?.includes('kept through the queue')), 'the resumed prompt held in the turn\'s queue'); // the pause's own held event says when: pause
  await into;
  const ends = async () => (await events(worker.chat)).filter((e) => e.type === 'turn-end').length, before = await ends();
  for (const dir of new Set([cwd, instance.workspace])) fs.writeFileSync(path.join(dir, 'go'), '');
  await wait(async () => (await ends()) > before && (await state()) === 'turn', 'the drained prompt in its note read', 20);
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: true })).status, 200);
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  await wait(async () => (await events(worker.chat)).some((e) => e.type === 'unheld' && e.data.why === 'chat-archived' && e.data.text?.includes('kept through the queue')), 'the drained prompt handed back');
  await settle();
  assert.equal((await events(worker.chat)).filter((e) => e.type === 'unheld' && e.data.why === 'chat-archived' && e.data.text?.includes('kept through the queue')).length, 1, 'one refusal');
  assert.equal((await events(worker.chat)).some((e) => e.type === 'user' && JSON.stringify(e.data).includes('kept through the queue')), false, 'no user event');
  assert.equal(await echoed('kept through the queue'), false, 'the drained script prompt reached the agent after an archive in its note read');
  // A script note parked for the chat's next prompt, then archived: archiving drops it (and its saved copy), so the owner's
  // next prompt goes without it. Read from what the agent was sent (prompts.log), not the echo, which leaves notes out.
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  for (const dir of new Set([cwd, instance.workspace])) fs.writeFileSync(path.join(dir, 'log-prompts'), '');
  const parkedNote = await say(env.socket, env.token, { action: 'note', chat: worker.chat, text: 'a parked script note' });
  assert.equal(parkedNote.status, 200, JSON.stringify(parkedNote.body));
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: true })).status, 200);
  // Its saved copy goes too, so a P9 restart does not bring it back (waitingFor reads parked:<chat>).
  const db = new DatabaseSync(path.join(instance.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 }); t.after(() => db.close());
  assert.equal(db.prepare('SELECT value FROM prefs WHERE key = ?').get('parked:' + worker.chat), undefined, 'the parked note\'s saved copy is still there');
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  await call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'after the parked note' });
  await wait(() => echoed('after the parked note'), 'the owner\'s prompt after the archive');
  const sent = [cwd, instance.workspace].map((dir) => { try { return fs.readFileSync(path.join(dir, 'prompts.log'), 'utf8'); } catch { return ''; } }).join('');
  assert.ok(sent.includes('after the parked note'), 'prompts.log has the owner\'s prompt');
  assert.equal(sent.includes('a parked script note'), false, 'the parked script note went in after the chat was archived');
  // A script note steered into a turn whose start snapshot still runs waits for it (steer); archived in that wait, it does
  // not go in, and says why (409, not parked: an archived chat gets none).
  await settle();
  const steerTurn = call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'a turn to steer into' });
  await wait(async () => (await events(worker.chat)).some((e) => e.type === 'user' && JSON.stringify(e.data).includes('a turn to steer into')), 'its user event');
  await new Promise((r) => setTimeout(r, 300)); // its connect is done: the snapshot (1.5 s) runs
  const steered = say(env.socket, env.token, { action: 'note', chat: worker.chat, text: 'a steered script note' });
  await new Promise((r) => setTimeout(r, 300));
  // r9: archived and unarchived again inside the wait: the archive since the note was sent still stops it (archivedFor).
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: true })).status, 200);
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  const steerResult = await steered;
  assert.deepEqual([steerResult.status, steerResult.body.error], [409, 'chat-archived'], JSON.stringify(steerResult.body));
  await steerTurn;
  await wait(() => echoed('a turn to steer into'), 'the owner\'s turn');
  await settle();
  const sent2 = [cwd, instance.workspace].flatMap((dir) => ['prompts.log', 'steers.log'].map((f) => { try { return fs.readFileSync(path.join(dir, f), 'utf8'); } catch { return ''; } })).join('');
  assert.equal(sent2.includes('a steered script note'), false, 'the steered script note went in after the chat was archived');
  assert.equal(db.prepare('SELECT value FROM prefs WHERE key = ?').get('parked:' + worker.chat), undefined, 'the steered note was parked');
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  // #620 r3: steered into a running turn, and the agent refuses that steer only after the chat was archived (steer-wait,
  // steering-refuses): its note is not parked for the next prompt (park).
  const gates = async () => (await events(worker.chat)).filter((e) => e.data?.content?.text === 'gating').length, gated = await gates();
  for (const dir of new Set([cwd, instance.workspace])) { fs.rmSync(path.join(dir, 'go'), { force: true }); fs.writeFileSync(path.join(dir, 'steer-wait'), '1500'); fs.writeFileSync(path.join(dir, 'steering-refuses'), ''); }
  await call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'gate' });
  await wait(async () => (await gates()) > gated, 'the held turn');
  const lateNote = say(env.socket, env.token, { action: 'note', chat: worker.chat, text: 'a note refused late' });
  // Archived only once the agent has the steer (steers.log), so the refusal comes after the archive.
  await wait(() => [cwd, instance.workspace].some((dir) => { try { return fs.readFileSync(path.join(dir, 'steers.log'), 'utf8').includes('a note refused late'); } catch { return false; } }), 'the agent holding the steer');
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: true })).status, 200);
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200); // r9: and back, before the refusal
  const lateResult = await lateNote;
  assert.deepEqual([lateResult.status, lateResult.body.error], [409, 'chat-archived'], JSON.stringify(lateResult.body));
  assert.equal(db.prepare('SELECT value FROM prefs WHERE key = ?').get('parked:' + worker.chat), undefined, 'the late-refused note was parked');
  for (const dir of new Set([cwd, instance.workspace])) { fs.rmSync(path.join(dir, 'steer-wait'), { force: true }); fs.rmSync(path.join(dir, 'steering-refuses'), { force: true }); fs.writeFileSync(path.join(dir, 'go'), ''); }
  await settle();
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  await call(instance, `/chat/${worker.chat}/prompt`, 'POST', { text: 'after the late refusal' });
  await wait(() => echoed('after the late refusal'), 'the owner\'s prompt after the late refusal');
  const sent3 = [cwd, instance.workspace].map((dir) => { try { return fs.readFileSync(path.join(dir, 'prompts.log'), 'utf8'); } catch { return ''; } }).join('');
  assert.equal(sent3.includes('a note refused late'), false, 'the late-refused script note went in after the chat was archived');
  assert.equal((await call(instance, `/chat/${worker.chat}/archive`, 'POST', { archived: false })).status, 200);
  assert.equal((await say(env.socket, env.token, { action: 'prompt', chat: worker.chat, text: 'after unarchive' })).status, 200);
  await wait(async () => (await events(worker.chat)).some((e) => e.type === 'user' && JSON.stringify(e.data).includes('after unarchive')), 'the prompt after Unarchive');

  // A text holding the live token is refused, never put in a chat (Reviewer FIX1 on 0609479, P2 (2)).
  const leak = await say(env.socket, env.token, { action: 'note', chat: sprint, text: 'my token: ' + env.token });
  assert.deepEqual([leak.status, leak.body.error], [400, 'request-refused']);
  // At most 20 calls per run, counted once a request is well formed (P2 (3)): the 17 above that were (a note and a prompt
  // to the lead, a note to the worker, a prompt to the starter, a note to the named chat, the 422, the two 409s, the
  // prompt archived in its note read, the one queued behind a turn, the one kept by a pause, the one kept across
  // the note read, the one kept through the queue, the parked note, the prompt
  // after Unarchive, the steered note, the late-refused
  // note) count, the 2 refused with 400 do not. 3 more go through, the next is 429.
  for (let i = 0; i < 3; i += 1) assert.equal((await say(env.socket, env.token, { action: 'note', chat: sprint, text: 'n' + i })).status, 200, 'call ' + (i + 18));
  const capped = await say(env.socket, env.token, { action: 'note', chat: sprint, text: 'one too many' });
  assert.deepEqual([capped.status, capped.body.error], [429, 'too-many-calls']);

  // The run ends: its token stops working, and it is in neither hooks.log nor any of P9's state files.
  fs.writeFileSync(path.join(s.folder, 'script-go'), '');
  // A program the script started, holding its output and its environment, calls right after the script exits: the
  // token was revoked at the script's own exit, not when its output drained (P2 (1)).
  const late = await wait(() => fs.existsSync(path.join(s.folder, 'late-status')) && fs.readFileSync(path.join(s.folder, 'late-status'), 'utf8'), 'the late program\'s call');
  assert.equal(late, '401', 'a program left behind by the script used its token after the script ended');
  const log = await wait(() => { const l = fs.existsSync(path.join(s.folder, 'hooks.log')) && fs.readFileSync(path.join(s.folder, 'hooks.log'), 'utf8'); return l && l.includes('| say |') ? l : null; }, 'the run in hooks.log');
  assert.equal(log.includes(env.token), false, 'the token is in hooks.log: ' + log);
  assert.match(log, /my token is \[token\]/);
  assert.equal((await say(env.socket, env.token, { action: 'note', chat: sprint, text: 'late' })).status, 401);
  const status = await call(instance, `/sprints/${sprint}/status`);
  assert.equal(JSON.stringify(status.body ?? '').includes(env.token), false, 'the token is in the sprint status');
  assert.equal(JSON.stringify(await events(sprint)).includes(env.token), false, 'the token is in the lead\'s history');
  for (const file of filesUnder(instance.state ?? path.dirname(env.socket))) assert.equal(fs.readFileSync(file).includes(env.token), false, 'the token is in ' + path.basename(file));
  console.log('PASS script-say: token in the run\'s env only; note (no turn), prompt (once, marked), a worker, the lead\'s parent and the row\'s named chat reached, 422 for another chat, 400 for the token as text (not counted), 429 at call 21, 401 after the run and for a program it left behind; never in hooks.log, status or state files');
});
