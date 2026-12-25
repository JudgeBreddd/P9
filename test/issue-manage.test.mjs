// Issues (SECURITY.md § Issues): a new one, and an issue's title, text, labels, people, close and reopen, against a
// stand-in GitHub. The last test runs the real daemon: the routes, and no agent tool.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { createIssueManage } from '../apps/server/issue-manage.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { agent, call, events, fake } from './delegate-helpers.mjs';
import { daemon, http } from './helpers.mjs';

const REPO = 'example/shop', skip = process.platform === 'win32' && 'the stand-in gh is a script';
// The stand-in keeps the issues in state.json and logs each write. fail: 'refuse', 'lost' (GitHub did it, the answer was
// cut off) or 'gateway' (it did nothing and said 502). Everything comes on stdin, and nothing typed is in the arguments.
const GH = `#!/usr/bin/env node
const fs = require('node:fs'), file = __dirname + '/state.json', s = JSON.parse(fs.readFileSync(file, 'utf8')), args = process.argv.slice(2);
const die = (out, err) => { if (out) fs.writeSync(1, out); if (err) fs.writeSync(2, err); process.exit(1); };
if (args.slice(0, 3).join(' ') !== 'api --hostname github.com' || args.slice(-2).join(' ') !== '--input -') die('', 'unknown');
const raw = fs.readFileSync(0, 'utf8'), b = raw ? JSON.parse(raw) : null, list = (x) => ({ nodes: x.map((name) => ({ name, color: 'b60205' })) }), who = (x) => ({ nodes: x.map((login) => ({ login })) });
const act = (log, doIt) => { fs.appendFileSync(__dirname + '/log', JSON.stringify(log) + '\\n');
  if (s.fail === 'refuse') die(JSON.stringify({ message: 'No.', errors: [{ message: 'No.' }] }), 'gh: No. (HTTP 422)');
  if (s.fail === 'gateway') die('', 'gh: HTTP 502');
  const out = doIt() ?? {}; fs.writeFileSync(file, JSON.stringify(s)); if (s.fail === 'lost') die('', 'gh: HTTP 502'); setTimeout(() => { console.log(JSON.stringify(out)); }, s.slow ?? 0); };
const shown = (i) => ({ number: i.number, labels: i.labels.map((name) => ({ name })), assignees: i.assignees.map((login) => ({ login })) });
const isIssue = (i) => ({ kind: 'Issue', id: 'I_' + i.number, title: i.title, body: i.body, state: i.state, stateReason: i.reason ?? null, labels: list(i.labels), assignees: who(i.assignees),
  viewerCanUpdate: true, viewerCanLabel: true, viewerCanAssign: true, viewerCanClose: i.state === 'OPEN', viewerCanReopen: i.state !== 'OPEN', ...s.can });
if (args[3] === 'graphql') {
  const { query, variables: v } = b, i = s.issues.find((i) => 'I_' + i.number === v.i);
  if (query.includes('closeIssue')) act({ what: 'close', reason: v.r }, () => { i.state = 'CLOSED'; i.reason = v.r; });
  else if (query.includes('reopenIssue')) act({ what: 'reopen' }, () => { i.state = 'OPEN'; i.reason = 'REOPENED'; });
  else {
    if (v.o + '/' + v.n !== 'example/shop' || /shop/.test(query)) die('', 'Could not resolve to a Repository');
    const at = s.issues.find((i) => i.number === v.k), on = v.k === 13 ? { kind: 'PullRequest' } : at && isIssue(at);
    if (v.k && !on) die(JSON.stringify({ data: { viewer: { login: 'sam' }, repository: { on: null } } }), 'Could not resolve to an issue or pull request');
    console.log(JSON.stringify({ data: { viewer: { login: s.me ?? 'sam' }, repository: { visibility: 'PUBLIC', hasIssuesEnabled: true, isArchived: false, isBlankIssuesEnabled: true, viewerPermission: 'WRITE',
      labels: list(['bug', 'a/b']), assignableUsers: who(['sam', 'bo', 'gone']), issueTemplates: [{ name: 'Idea', title: null, body: 'What?\\r\\n', labels: list(['bug']), assignees: who([]) }],
      forms: { entries: [{ name: 'bug.yml', object: { text: 'name: "Bug report"\\ndescription: x' } }, { name: 'config.yml', object: { text: '' } }, { name: 'idea.md', object: { text: '' } }, { name: 'odd.yaml', object: {} }] },
      ...(v.k && { on }), ...(v.a && { mine: { nodes: s.issues.filter((i) => i.by === v.a).reverse().map((i) => ({ number: i.number, title: i.title, body: i.body, state: i.state, createdAt: i.at })) } }), ...s.repo } } }));
  }
} else {
  const method = args[4], [, , , , n, part, name] = args[5].split('/'), i = s.issues.find((i) => i.number === Number(n));
  act({ what: [method, part, name].filter(Boolean).join(' '), ...(b && { body: b }) }, () => {
    if (!n) { const made = { number: 40 + s.issues.length, title: b.title, body: b.body, state: 'OPEN', by: 'sam', at: new Date().toISOString(), labels: (b.labels ?? []).filter((l) => l !== s.drops), assignees: (b.assignees ?? []).filter((a) => a !== 'gone') }; s.issues.push(made); return shown(made); }
    if (part === 'labels') i.labels = i.labels.filter((l) => l !== decodeURIComponent(name ?? '')).concat(b?.labels ?? []);
    else if (part === 'assignees') i.assignees = i.assignees.filter((a) => a !== b.assignees[0]).concat(method === 'POST' && b.assignees[0] !== 'gone' ? b.assignees : []);
    else Object.assign(i, b);
    return shown(i);
  });
}`;
const one = (more = {}) => ({ number: 7, title: 'Broken total', body: 'It is wrong.\r\nBadly.', state: 'OPEN', by: 'ann', at: '2026-12-01T10:00:00Z', labels: [], assignees: [], ...more });
async function github(t, issues = [one()]) {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-issue-')), state = path.join(bin, 'state.json');
  t.after(() => rm(bin, { recursive: true, force: true }));
  await writeFile(path.join(bin, 'gh'), GH); await chmod(path.join(bin, 'gh'), 0o755); await writeFile(path.join(bin, 'log'), ''); await writeFile(state, JSON.stringify({ issues }));
  const now = async () => JSON.parse(await readFile(state, 'utf8'));
  return { bin, now, wrote: async () => (await readFile(path.join(bin, 'log'), 'utf8')).split('\n').filter(Boolean).map((x) => JSON.parse(x)),
    set: async (f) => { const s = await now(); f(s); await writeFile(state, JSON.stringify(s)); } };
}
async function setup(t, issues) {
  const gh = await github(t, issues), before = process.env.PATH, id = randomUUID(), w = { repo: REPO, wide: [] };
  process.env.PATH = gh.bin + path.delimiter + before; t.after(() => { process.env.PATH = before; });
  const m = createIssueManage({ linkedRepo: (x) => x === id ? w.repo : undefined, wrote: (repo) => { w.wide.push(repo); } });
  return { gh, w, id, m, read: (n = '7') => m.read(id, n), act: (body, n = '7') => m.act(id, n, { repo: REPO, account: 'sam', ...body }),
    make: (more) => m.act(id, 'new', { act: 'create', repo: REPO, account: 'sam', visibility: 'PUBLIC', title: 'New one', text: 'Words.', labels: [], assignees: [], ...more }),
    what: async () => (await gh.wrote()).map((x) => x.what) };
}

test('the desktop reads with GET and acts with POST; no number is a new issue', () => {
  const { githubIssue } = chatRoutes([]), id = randomUUID(), act = { act: 'reopen', repo: REPO };
  assert.deepEqual(githubIssue({ id, number: 7 }), ['GET', `/chat/${id}/github/7/issue`, undefined]);
  assert.deepEqual(githubIssue({ id, number: 7, act }), ['POST', `/chat/${id}/github/7/issue`, act]);
  assert.deepEqual(githubIssue({ id, act }), ['POST', `/chat/${id}/github/new/issue`, act]);
  for (const bad of [{ act: [] }, { act: null }, { number: 'new' }, { number: 0 }, { id: 'x' }, { more: 1 }]) assert.equal(githubIssue({ id, number: 7, ...bad }), false, JSON.stringify(bad));
});

test('labels, people and reopen go at once, each once; close asks first and says why', { skip }, async (t) => {
  const s = await setup(t), v = await s.read();
  assert.deepEqual([v.status, v.account, v.title, v.text, v.state, v.can.close, v.choices.people, 'id' in v], [200, 'sam', 'Broken total', 'It is wrong.\r\nBadly.', 'OPEN', true, ['sam', 'bo', 'gone'], false]);
  const yes = async (body, then) => { const r = await s.act(body); assert.equal(r.status, 200, JSON.stringify([body, r])); assert.ok(then(await s.read()), JSON.stringify(body)); };
  await yes({ act: 'label', name: 'a/b', on: true }, (x) => x.labels[0].name === 'a/b');
  assert.equal((await s.act({ act: 'label', name: 'a/b', on: true })).already, true, 'on already: nothing is written');
  await yes({ act: 'label', name: 'a/b', on: false }, (x) => !x.labels.length);
  await yes({ act: 'assignee', name: 'bo', on: true }, (x) => x.assignees[0] === 'bo');
  await yes({ act: 'assignee', name: 'bo', on: false }, (x) => !x.assignees.length);
  const ask = await s.act({ act: 'close', reason: 'NOT_PLANNED' });
  assert.deepEqual([ask.status, ask.error, ask.account, ask.number, ask.reason, (await s.read()).state], [409, 'confirm-issue', 'sam', 7, 'NOT_PLANNED', 'OPEN']);
  assert.equal((await s.act({ act: 'close', reason: 'COMPLETED', confirm: ask.token })).error, 'confirm-issue', 'a yes to not planned is not one to done');
  assert.equal((await s.act({ act: 'close', reason: 'NOT_PLANNED', confirm: ask.token })).status, 200);
  assert.deepEqual([(await s.read()).state, (await s.read()).reason], ['CLOSED', 'NOT_PLANNED']);
  await yes({ act: 'reopen' }, (x) => x.state === 'OPEN');
  assert.deepEqual(await s.what(), ['POST labels', 'DELETE labels a%2Fb', 'POST assignees', 'DELETE assignees', 'close', 'reopen']);
  assert.deepEqual(s.w.wide, Array(6).fill(REPO), 'each write has the list read again');
});

test('an edit sends only what changed, never over words it was not made from', { skip }, async (t) => {
  const s = await setup(t), { version } = await s.read(), edit = (more) => s.act({ act: 'edit', version, ...more });
  assert.equal((await edit({ title: ' Wrong total ', text: 'It is wrong.\nBadly.' })).status, 200);
  assert.deepEqual((await s.gh.wrote())[0].body, { title: 'Wrong total' }, 'the text is the same but for its line ends');
  assert.equal((await edit({ text: 'Mine.' })).error, 'issue-changed');
  assert.equal((await edit({ title: 'Wrong total' })).already, true, 'the same edit again finds it done');
  const now = (await s.read()).version;
  assert.equal((await edit({ version: now, text: '' })).status, 200);
  assert.equal((await s.gh.now()).issues[0].body, '');
  for (const title of ['', '  ', 'a\nb', 'x'.repeat(257)]) assert.equal((await edit({ title })).error, 'title-needed');
  for (const bad of [{}, { text: 'x'.repeat(65537) }, { version: undefined, text: 'x' }]) assert.equal((await edit(bad)).error, 'request-refused');
  assert.equal((await s.what()).length, 2);
});

test('what is not offered, not allowed, for another place or account, or a pull request writes nothing', { skip }, async (t) => {
  const s = await setup(t), no = async (error, body, n) => assert.equal((await s.act(body, n)).error, error, JSON.stringify(body));
  await no('not-offered', { act: 'label', name: 'made up', on: true }); // GitHub would create it
  await no('not-offered', { act: 'assignee', name: 'stranger', on: true });
  for (const bad of [{ act: 'delete' }, { act: 'constructor' }, { act: 'create' }, { act: 'label', name: 'bug' }, { act: 'assignee', name: '../x', on: true }, { act: 'close' }, { act: 'close', reason: 'DUPLICATE' }, { act: 'reopen', account: undefined }]) await no('request-refused', bad);
  await no('github-link-changed', { act: 'reopen', repo: 'other/repo' }); await no('account-changed', { act: 'reopen', account: 'bo' });
  await no('not-an-issue', { act: 'close', reason: 'COMPLETED' }, '13'); await no('github-reference-unavailable', { act: 'reopen' }, '99'); await no('bad-pr', { act: 'reopen' }, '1e3');
  assert.deepEqual([(await s.read('13')).error, (await s.m.read(randomUUID(), '7')).status], ['not-an-issue', 404]);
  await s.gh.set((x) => { x.can = { viewerCanUpdate: false, viewerCanLabel: false, viewerCanAssign: false, viewerCanClose: false }; });
  for (const body of [{ act: 'label', name: 'bug', on: true }, { act: 'assignee', name: 'bo', on: true }, { act: 'edit', version: '', text: 'x' }, { act: 'close', reason: 'COMPLETED' }]) await no('not-allowed', body);
  assert.deepEqual(await s.what(), []);
});

test('GitHub\'s no is passed on, a lost answer is read back, and one act goes at a time', { skip }, async (t) => {
  const s = await setup(t), label = { act: 'label', name: 'bug', on: true }, fail = (how) => s.gh.set((x) => { x.fail = how; });
  assert.equal((await s.act({ act: 'assignee', name: 'gone', on: true })).error, 'not-assigned'); // GitHub said yes and left them out
  await fail('refuse');
  const refused = await s.act(label);
  assert.deepEqual([refused.status, refused.error, refused.output], [409, 'github-refused', 'No.']);
  await fail('gateway'); assert.equal((await s.act(label)).error, 'act-unknown');
  await fail('lost'); assert.equal((await s.act(label)).status, 200, 'it is on: done');
  await fail(undefined);
  const both = await Promise.all([s.act({ ...label, on: false }), s.act({ ...label, on: false })]);
  assert.deepEqual(both.map((r) => r.error ?? r.status).sort(), [200, 'busy']);
});

test('a new issue is not sent while GitHub does not list the account\'s newest ones', { skip }, async (t) => {
  const s = await setup(t); await s.make();
  for (const mine of [null, { nodes: null }, { nodes: [null] }]) {
    await s.gh.set((x) => { x.repo = { mine }; });
    assert.equal((await s.make()).error, 'newest-unknown', JSON.stringify(mine));
  }
  assert.deepEqual(await s.what(), ['POST']);
});

test('the same words as an issue closed since are a new issue', { skip }, async (t) => {
  const s = await setup(t); assert.equal((await s.make()).number, 41);
  await s.gh.set((x) => { x.issues.at(-1).state = 'CLOSED'; });
  assert.deepEqual(await s.make(), { status: 200, done: 'create', number: 42 });
  assert.deepEqual(await s.make(), { status: 200, done: 'create', number: 42, already: true }, 'the open one is still found');
});

test('a repository named in other letter case is the same one', { skip }, async (t) => {
  const s = await setup(t);
  assert.equal((await s.make({ repo: 'Example/Shop' })).status, 200);
  assert.equal((await s.act({ act: 'label', name: 'bug', on: true, repo: 'Example/Shop' })).status, 200);
});

test('a form file with a very long line is read at once', { skip }, async (t) => {
  const s = await setup(t);
  await s.gh.set((x) => { x.repo = { forms: { entries: [{ name: 'long.yml', object: { text: 'name: a' + ' '.repeat(200_000) + 'b' } }, { name: 'plain.yml', object: { text: "name:   'Two words'  \r\nx: y" } }] } }; });
  const from = Date.now(), v = await s.read('new');
  assert.deepEqual([v.status, v.forms[0].name.trim(), v.forms[1].name], [200, 'a', 'Two words']);
  assert.ok(Date.now() - from < 5000, `${Date.now() - from} ms`);
});

test('a new issue: what it needs, then made once however often it is sent', { skip }, async (t) => {
  const s = await setup(t), v = await s.read('new');
  assert.deepEqual([v.status, v.account, v.visibility, v.enabled, v.triage, v.templates, v.forms], [200, 'sam', 'PUBLIC', true, true,
    [{ name: 'Idea', title: '', text: 'What?\r\n', labels: ['bug'], assignees: [] }], [{ file: 'bug.yml', name: 'Bug report' }, { file: 'odd.yaml', name: 'odd.yaml' }]]);
  await s.gh.set((x) => { x.slow = 200; });
  const more = { title: ' New one ', labels: ['bug'], assignees: ['bo', 'gone'] }, twice = await Promise.all([s.make(more), s.make(more)]);
  assert.deepEqual(twice, Array(2).fill({ status: 200, done: 'create', number: 41, left: ['gone'] }), 'a double press is one issue, and who was left out is named');
  assert.deepEqual(await s.gh.wrote(), [{ what: 'POST', body: { title: 'New one', body: 'Words.', labels: ['bug'], assignees: ['bo', 'gone'] } }]);
  assert.deepEqual(await s.make(more), { status: 200, done: 'create', number: 41, already: true }, 'nor is a press after it');
  await s.gh.set((x) => { x.issues.at(-1).at = '2026-12-01T10:00:00Z'; x.slow = 0; });
  assert.equal((await s.make()).number, 42, 'the same words much later are a new issue');
  await s.gh.set((x) => { x.fail = 'lost'; });
  assert.deepEqual(await s.make({ title: 'Lost' }), { status: 200, done: 'create', number: 43 }, 'its answer was lost: it is found');
  await s.gh.set((x) => { x.fail = 'gateway'; });
  assert.equal((await s.make({ title: 'Never' })).error, 'post-unknown');
  await s.gh.set((x) => { x.fail = 'refuse'; });
  assert.equal((await s.make({ title: 'Never' })).output, 'No.');
});

test('a new issue goes nowhere when the account, who can see it, or what is offered changed', { skip }, async (t) => {
  const s = await setup(t), no = async (error, more) => assert.equal((await s.make(more)).error, error, JSON.stringify(more));
  await no('account-changed', { account: 'bo' }); await no('visibility-changed', { visibility: 'PRIVATE' }); await no('github-link-changed', { repo: 'other/repo' });
  await no('not-offered', { labels: ['made up'] }); await no('not-offered', { assignees: ['stranger'] }); await no('title-needed', { title: ' ' });
  for (const bad of [{ act: 'close' }, { text: undefined }, { labels: 'bug' }, { assignees: ['../x'] }, { visibility: undefined }]) await no('request-refused', bad);
  await s.gh.set((x) => { x.repo = { viewerPermission: 'READ' }; });
  await no('not-allowed', { labels: ['bug'] });
  assert.deepEqual((await s.read('new')).choices, { labels: [], people: [] });
  await s.gh.set((x) => { x.repo = { hasIssuesEnabled: false }; }); await no('issues-off');
  await s.gh.set((x) => { x.repo = { isArchived: true }; }); await no('issues-off');
  assert.deepEqual(await s.what(), []);
});

test('the daemon has the routes for the user, and gives agents no way to any of it', { timeout: 120000, skip }, async (t) => {
  const gh = await github(t);
  const instance = await daemon(t, undefined, false, async ({ workspace }) => {
    const repo = path.join(workspace, 'shop'); await mkdir(repo); await writeFile(path.join(workspace, 'profile.log'), '');
    for (const args of [['init', '-q'], ['remote', 'add', 'origin', 'https://github.com/example/shop.git']]) execFileSync('git', args, { cwd: repo });
    return { args: ['--acp-override', fake], path: gh.bin + path.delimiter + process.env.PATH };
  });
  const project = (await call(instance, '/projects', 'POST', { name: 'Card shop', work: { kind: 'linked', folder: 'shop' } })).body.project.id;
  assert.equal((await call(instance, `/projects/${project}/github`, 'POST', { folder: 'shop' })).status, 200);
  const who = await agent(t, instance, { project }), at = (n) => `/chat/${project}/github/${n}/issue`;
  assert.equal((await call(instance, at(7))).body.title, 'Broken total');
  const names = await who.list(); assert.ok(names.includes('send_chat'), 'the real list');
  assert.deepEqual(names.filter((n) => /github|issue|label|assign/i.test(n)), []);
  const entry = JSON.parse((await events(instance, who.conversation)).find((e) => e.data?.content?.text?.startsWith('mcp:')).data.content.text.slice(4))[0];
  const token = entry.env.find((e) => e.name === 'P9_MCP_TOKEN').value;
  for (const route of [at(7), at('new')]) for (const method of ['GET', 'POST']) {
    const r = await http({ socketPath: instance.credentials.socketPath, route, method, headers: { 'x-p9-mcp': token, 'content-type': 'application/json' }, ...(method === 'POST' && { body: '{}' }) });
    assert.equal(r.status, 401, method + route);
  }
  for (const file of ['mcp.mjs', 'delegate.mjs', 'mcp-relay.mjs']) assert.doesNotMatch(await readFile(new URL('../apps/server/' + file, import.meta.url), 'utf8'), /issue-manage|issueManage|\/issue['"`]/, file);
  assert.deepEqual(await gh.wrote(), []);
  const made = (await call(instance, at('new'), 'POST', { act: 'create', repo: REPO, account: 'sam', visibility: 'PUBLIC', title: 'From the app', text: '', labels: [], assignees: [] })).body;
  assert.deepEqual([made.done, made.number], ['create', 41], JSON.stringify(made));
});
