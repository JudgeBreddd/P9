// Hand off (PH5) on the real daemon, the fake agent and a private tmux socket. Hand off is never followed by Enter here:
// that would start a real Remote Control session. The strip above a chat's composer (the plan, pinned cards) on /next:
// next-live-3's pinned cards tests and next-live-2's plan bar test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { mkdir, mkdtemp, realpath, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';

const fake = path.join(root, 'test/fake-acp-agent.mjs');
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) },
  body: body === undefined ? undefined : JSON.stringify(body) }).then((result) => ({ status: result.status, ...JSON.parse(result.text) }));
const said = async (instance, id, type) => {
  const all = [];
  for (let after = 0, page; (page = await call(instance, '/chat/events?after=' + after + '&only=' + id)).events.length; after = page.cursor) all.push(...page.events);
  return all.filter((e) => e.type === type);
};
// why: what to print on a timeout (O254: what the chat said, to read the next CI failure).
const until = async (check, what, ms = 15000, why = async () => '') => {
  for (const end = Date.now() + ms; Date.now() < end; await wait(200)) if (await check()) return;
  assert.fail('timed out: ' + what + ' ' + await why().catch((e) => e.message));
};

// A daemon on its own tmux socket and TMUX_TMPDIR, so nothing here types into another session's tmux.
async function start(t) {
  const tmpdir = await mkdtemp(path.join(os.tmpdir(), 'p9-tmux-')), socket = 'p9h-' + randomUUID().slice(0, 8);
  const env = { ...process.env, TMUX_TMPDIR: tmpdir };
  const instance = await daemon(t, undefined, false, async ({ workspace }) => {
    await mkdir(path.join(workspace, 'proj'));
    for (const folder of ['', 'proj']) await writeFile(path.join(workspace, folder, 'uuid-sessions'), '');
    return { args: ['--acp-override', fake, '--tmux-socket', socket], env: { TMUX_TMPDIR: tmpdir } };
  });
  t.after(() => { try { execFileSync('tmux', ['-L', socket, 'kill-server'], { env, stdio: 'ignore' }); } catch {} });
  const tmux = (...args) => execFileSync('tmux', ['-L', socket, ...args], { env }).toString();
  return { instance, tmux };
}
async function chat(instance, provider, folder) {
  const id = (await call(instance, '/chat', 'POST', { provider, ...(folder && { folder }) })).conversation;
  await call(instance, '/chat/' + id + '/prompt', 'POST', { text: 'hello' });
  await until(async () => (await said(instance, id, 'connected')).length, provider + ' connected');
  return { id, session: (await said(instance, id, 'connected'))[0].data.session };
}
// The terminal's line holds the command; the shell has not run it (a run would start claude or print "not found").
async function typedNotRun(tmux, terminal, command) {
  const target = '=p9-' + terminal + ':';
  let pane = '';
  for (let i = 0; i < 50 && !(pane = tmux('capture-pane', '-p', '-J', '-t', target)).includes(command); i++) await wait(100);
  assert.ok(pane.includes(command), 'not typed: ' + pane);
  await wait(1000);
  pane = tmux('capture-pane', '-p', '-J', '-t', target);
  assert.ok(!/not found|no such file|remote control/i.test(pane), 'it ran: ' + pane);
  assert.notEqual(tmux('display-message', '-p', '-t', target, '#{pane_current_command}').trim(), 'claude');
  return tmux('display-message', '-p', '-t', target, '#{pane_current_path}').trim();
}

test('PH5 Hand off: the Claude chat stops, a P9 terminal opens in its folder with the resume command typed but not run; Codex and unknown chats are refused', { timeout: 90000 }, async (t) => {
  const { instance, tmux } = await start(t);
  const { id, session } = await chat(instance, 'claude', 'proj');
  assert.match(session, /^[0-9a-f-]{36}$/);
  const r = await call(instance, '/chat/' + id + '/handoff', 'POST');
  assert.equal(r.status, 200, JSON.stringify(r));
  assert.deepEqual(Object.keys(r).sort(), ['session', 'status', 'terminal']);
  assert.equal(r.session, session);
  assert.deepEqual((await said(instance, id, 'handed-off')).map((e) => e.data), [{ session }]);
  assert.equal((await call(instance, '/chat')).conversations.find((c) => c.id === id).state, 'stopped');
  // Claude Code keeps sessions per folder: the terminal starts in the chat's.
  assert.equal(await typedNotRun(tmux, r.terminal, 'claude --resume ' + session + ' --remote-control'), await realpath(path.join(instance.workspace, 'proj')));

  // Codex has no Remote Control; a chat with no session yet has nothing to resume; an unknown chat is 404. None of them stops.
  const codex = await chat(instance, 'codex');
  const fresh = (await call(instance, '/chat', 'POST', { provider: 'claude' })).conversation;
  for (const [chatId, status, error] of [[codex.id, 409, 'handoff-unavailable'], [fresh, 409, 'handoff-unavailable'], [randomUUID(), 404, 'unknown-conversation'], ['nope', 404, 'unknown-conversation']]) {
    const refused = await call(instance, '/chat/' + chatId + '/handoff', 'POST');
    assert.deepEqual([refused.status, refused.error, refused.terminal], [status, error, undefined], chatId);
  }
  assert.notEqual((await call(instance, '/chat')).conversations.find((c) => c.id === codex.id).state, 'stopped');
  assert.equal((await call(instance, '/terminals')).terminals.length, 1);
  console.log('PASS PH5 Hand off: chat stopped, handed-off event, terminal in the chat folder with the command typed and not run; Codex, no-session and unknown chats refused, nothing stopped');
});
