// Shared by delegate.test.mjs and delegate-schedule.test.mjs (O195 split the O140 scheduled-prompt tests out, so no
// file nears CI's per-file limit): a daemon on the stand-in agent, its routes, its events, and an MCP client per chat.
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { daemon, http, authenticated, root } from './helpers.mjs';
// The real MCP SDK client, as in mcp.test.mjs: the tools are called the way an agent's adapter calls them.
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';
export const fake = path.join(root, 'test/fake-acp-agent.mjs');
// profile.log in the workspace: the stand-in writes there what provider settings each agent start was given (a hash, never the key).
// env: O188's P9_WAKE_AFTER_MS for a test that needs the worker's late wake sooner than 10 min.
// .codex/auth.json in the test home: Codex counts as signed in, so a worker named on it is not refused as signed out.
export const boot = (t, env) => daemon(t, undefined, false, async ({ workspace }) => { fs.writeFileSync(path.join(workspace, 'profile.log'), '');
  fs.mkdirSync(path.join(path.dirname(workspace), '.codex'), { recursive: true }); fs.writeFileSync(path.join(path.dirname(workspace), '.codex', 'auth.json'), '{}'); return { args: ['--acp-override', fake], ...(env && { env }) }; });
// Who may start workers (Settings > Chat Focus) starts on Ask me first; these tests are about the tools, so they run on Agent decides (the
// Delegation test in delegate.test.mjs boots without it).
export const start = async (t, env) => { const instance = await boot(t, env); await call(instance, '/delegation', 'POST', { start: 'agent' }); return instance; };
export const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  .then((result) => ({ ...result, body: result.text ? JSON.parse(result.text) : null }));
export const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
export async function until(instance, match, after = 0) {
  for (let i = 0; i < 40; i += 1) {
    const { body } = await call(instance, `/chat/events?after=${after}&wait=2000`);
    after = body.cursor;
    const hit = body.events.find(match);
    if (hit) return { hit, cursor: hit.cursor }; // O278 (d): the hit's cursor, so a later event in the same batch is not skipped
  }
  throw new Error('event-timeout');
}
export const events = async (instance, id) => (await call(instance, '/chat/events?after=0&only=' + id)).body.events;
// A chat the user made, and the SDK client started from the MCP entry its agent was handed.
export async function agent(t, instance, { mode, ...more } = {}) {
  if (more.front) await call(instance, '/front/setting', 'POST', { on: true }); // the front chat's switch is off until set
  const { body: { conversation } } = await call(instance, '/chat', 'POST', { provider: 'claude', ...more });
  await call(instance, `/chat/${conversation}/prompt`, 'POST', { text: 'mcp', ...(mode && { mode }) });
  return connect(t, instance, conversation);
}
// The same client for a chat that was already sent 'mcp' (a worker whose task was that word).
export async function connect(t, instance, conversation, after = 0) {
  const { hit, cursor } = await until(instance, (event) => event.conversation === conversation && event.data?.content?.text?.startsWith('mcp:'), after);
  const [entry] = JSON.parse(hit.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  const tool = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  // Waits until the chat's turn has ended, however many 50 s calls that takes.
  const done = async (chat) => { for (;;) { const got = await tool('wait_chat', { chat }); if (!got.timedOut) return got; } };
  const list = async () => (await client.listTools()).tools.map((x) => x.name); // the tools/list this chat gets
  return { conversation, tool, done, cursor, list };
}
export const rows = async (instance) => (await call(instance, '/chat')).body.conversations;
// A started sprint (Start refuses a model P9 has not seen, so one chat reads the model list first), its lead on 'mcp',
// and one worker w1; hook is the blocking before-close script's code.
export async function watchSprint(t, hook, env) {
  const instance = await start(t, env);
  await call(instance, '/file-protection', 'POST', { on: false });
  const warm = (await call(instance, '/chat', 'POST', { provider: 'claude' })).body.conversation;
  await call(instance, `/chat/${warm}/prompt`, 'POST', { text: 'config' });
  await until(instance, (e) => e.conversation === warm && e.data?.content?.text?.startsWith('config:'));
  const repo = path.join(instance.workspace, 'repo'); fs.mkdirSync(repo);
  execFileSync('git', ['-C', repo, 'init', '-q', '-b', 'main']); fs.writeFileSync(path.join(repo, 'a.txt'), 'a\n');
  execFileSync('git', ['-C', repo, 'add', '-A']); execFileSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', 'commit', '-qm', 'a']);
  const project = (await call(instance, '/projects', 'POST', { name: 'Watch', work: { kind: 'new', parent: '', name: 'watch' } })).body.project.id;
  const sp = (await call(instance, '/projects/' + project + '/sprints', 'POST', { title: 'Watch' })).body, sprint = sp.sprint;
  const role = (key) => ({ key, provider: 'claude', model: 'haiku', effort: 'low' });
  fs.writeFileSync(path.join(sp.folder, 'sprint.md'), '# Plan\n\n- [ ] a1: the piece. Role: w1.\n');
  fs.writeFileSync(path.join(sp.folder, 'roles.json'), JSON.stringify({ folder: 'repo', roles: [role('lead')] }));
  fs.writeFileSync(path.join(sp.folder, 'roles/lead.work.md'), 'mcp');
  const wait = path.join(instance.workspace, 'wait.mjs'); fs.writeFileSync(wait, hook);
  fs.writeFileSync(path.join(sp.folder, 'hooks.json'), JSON.stringify({ scripts: [{ name: 'wait', command: process.execPath + ' ' + wait, point: 'before-close', blocking: true }] }));
  const hooks = (await call(instance, '/projects/' + project)).body.project.sprints.find((x) => x.lead === sprint).files.find((f) => f.name === 'hooks.json').hash;
  const started = await call(instance, `/sprints/${sprint}/start`, 'POST', { hooks }); assert.equal(started.status, 200, JSON.stringify(started));
  fs.writeFileSync(path.join(sp.folder, 'roles.json'), JSON.stringify({ folder: 'repo', roles: ['lead', 'w1'].map(role) }));
  const L = await connect(t, instance, sprint);
  const made = await L.tool('open_chat', { text: 'mcp', key: 'w1' }); assert.ok(made.chat && !made.error, JSON.stringify(made));
  await L.done(made.chat);
  const w = await connect(t, instance, made.chat);
  return { instance, project, sprint, made, L, w };
}
