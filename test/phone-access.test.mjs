// A signed-in phone is the owner (SECURITY.md § Phone): the routes below answer it as they answer the desktop. Each
// refuses a caller with no session, a foreign Origin, no CSRF token, a revoked phone, a chat's MCP token and a linked
// machine's token, and a revoke in the middle of a git write stops that write.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { access, chmod, mkdir, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { enrollDevice, http, ledgerPath, passkeyDevice, remoteDaemon, root } from './helpers.mjs';
import { sticksOut } from './next-live-shared.mjs';
import { openTab } from '../apps/web/src/next/phone-chat.mjs';

const g = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', env: { ...process.env, GIT_CONFIG_GLOBAL: os.devNull, GIT_CONFIG_NOSYSTEM: '1' } }).trim();
const there = (file) => access(file).then(() => true, () => false);

// A workspace with a git repository (site), a notes folder with a Quick note section, and a skill for each caller.
async function setup({ directory, workspace }) {
  const site = path.join(workspace, 'site'), vault = path.join(directory, 'vault'), settings = path.join(directory, 'settings.json');
  for (const folder of [path.join(workspace, 'hub'), site, path.join(vault, 'inbox')]) await mkdir(folder, { recursive: true });
  g(site, 'init', '-q', '-b', 'main');
  for (const [key, value] of [['user.name', 'T'], ['user.email', 't@example.invalid'], ['commit.gpgsign', 'false']]) g(site, 'config', key, value);
  g(site, 'remote', 'add', 'origin', 'https://github.com/example/site.git');
  await writeFile(path.join(site, 'base.txt'), 'base\n'); g(site, 'add', '.'); g(site, 'commit', '-qm', 'base');
  g(site, 'update-ref', 'refs/remotes/origin/main', 'HEAD'); g(site, 'symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main'); // the default branch, as a clone knows it
  g(site, 'switch', '-qc', 'work');
  for (const who of ['desk', 'phone']) for (const scope of ['all', 'project']) {
    const folder = path.join(directory, 'skills-from', `${who}-${scope}`);
    await mkdir(folder, { recursive: true });
    await writeFile(path.join(folder, 'SKILL.md'), `---\nname: ${who}-${scope}\ndescription: A test skill\n---\nBody\n`);
  }
  await writeFile(path.join(workspace, 'hub/registry.json'), JSON.stringify({ scripts: [], apps: [], pages: [] }));
  await writeFile(path.join(workspace, 'hub/space.json'), JSON.stringify({ sections: [{ id: 'notes', title: 'Notes', quick_note: { root: 'vault', path: 'inbox' } }] }));
  await writeFile(settings, JSON.stringify({ registry: 'hub/registry.json', space: 'hub/space.json', hub: 'hub', notes_roots: { vault } }));
  return { args: ['--settings', settings, '--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] };
}

async function start(t) {
  const server = await remoteDaemon(t, { setup });
  const project = (await server.desk('/projects', 'POST', { name: 'Site', work: { kind: 'p9' } })).body.project.id;
  const made = await server.desk('/chat', 'POST', { provider: 'claude', project, folder: 'site' });
  assert.equal(made.status, 201, made.text);
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'phone-' + randomUUID().slice(0, 5));
  const session = await enrollDevice(server, device);
  return { server, project, chat: made.body.conversation, browser, session, site: path.join(server.workspace, 'site') };
}
const revoke = async (server) => { for (const { id } of (await server.desk('/devices')).body.devices) assert.equal((await server.desk(`/devices/${id}/revoke`, 'POST')).status, 200); };
const until = async (check, what, ms = 20000) => { for (const end = Date.now() + ms; !(await check());) { assert.ok(Date.now() < end, 'timed out: ' + what); await new Promise((r) => setTimeout(r, 50)); } };
// What a commit names: the state the card showed and the one file picked.
async function commitBody(server, chat, file) {
  const st = (await server.desk(`/chat/${chat}/git`)).body;
  assert.ok(st.stamp, JSON.stringify(st));
  return { action: 'commit', stamp: st.stamp, root: st.root, head: st.head, branch: st.branch, message: 'add ' + file, files: [file] };
}

// A chat's own MCP token, from the entry its agent was started with.
async function mcpToken(server, chat) {
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'mcp' })).status, 202);
  for (let after = 0, i = 0; i < 40; i++) {
    const { body } = await server.desk(`/chat/events?after=${after}&wait=2000`);
    after = body.cursor;
    const said = body.events.find((e) => e.conversation === chat && e.data?.content?.text?.startsWith('mcp:'));
    if (said) return JSON.parse(said.data.content.text.slice(4))[0].env.find((e) => e.name === 'P9_MCP_TOKEN').value;
  }
  throw new Error('no MCP entry');
}
// The token another machine holds for this one, after the two were linked.
async function linkToken(t, server) {
  const peer = await remoteDaemon(t);
  const asked = await peer.desk('/machines/links/request', 'POST', { origin: server.origin });
  assert.equal(asked.status, 201, asked.text);
  const [request] = (await server.desk('/machines/links')).body.requests;
  assert.equal((await server.desk(`/machines/links/requests/${request.id}/approve`, 'POST')).status, 200);
  assert.equal((await peer.desk('/machines/links/complete', 'POST', { requestId: asked.body.requestId })).status, 200);
  const db = new DatabaseSync(ledgerPath(peer), { readOnly: true });
  try { return db.prepare('SELECT outbound_token FROM machine_links').get().outbound_token; } finally { db.close(); }
}

test('a signed-in phone gets the desktop\'s answer on every opened route, and nobody else gets one', { timeout: 180000 }, async (t) => {
  const { server, project, chat, session, site } = await start(t);
  const mcp = await mcpToken(server, chat), link = await linkToken(t, server);
  const macros = { desk: randomUUID(), phone: randomUUID() }, from = (who, scope) => path.join(server.directory, 'skills-from', `${who}-${scope}`);
  // [method, path, status, body]: path and body for the caller named, so the desktop's write and the phone's do not meet.
  const routes = [
    ['GET', () => `/chat/${chat}/git`, 200],
    ['GET', () => `/chat/${chat}/git/worktrees`, 200],
    ['GET', () => `/chat/${chat}/git/pr`, null], // GitHub's answer: no network here, so only that both get the same one
    ['POST', () => `/chat/${chat}/git`, 200, (who) => commitBody(server, chat, who + '.txt')],
    ['POST', () => `/chat/${chat}/repo`, 200, () => ({ folder: 'site' })],
    ['POST', () => `/projects/${project}/github`, 200, () => ({ folder: 'site' })],
    ['PUT', (who) => `/projects/${project}/macros/${macros[who]}`, 200, (who) => ({ name: who, kind: 'command', command: 'true' })],
    ['DELETE', (who) => `/projects/${project}/macros/${macros[who]}`, 200],
    ['POST', () => '/skills', 200, (who) => ({ folder: from(who, 'all') })],
    ['POST', () => `/projects/${project}/skills`, 200, (who) => ({ folder: from(who, 'project') })],
    ['POST', () => '/mission/notes/attach', 201, (who) => ({ root: 'vault', path: `inbox/${who}.png`, data: Buffer.from('png').toString('base64') })],
  ];
  for (const who of ['desk', 'phone']) await writeFile(path.join(site, who + '.txt'), who + '\n');
  const nothing = async () => ({ head: g(site, 'rev-parse', 'HEAD'), macros: (await server.desk(`/projects/${project}/macros`)).body.macros.length,
    skills: [(await server.desk('/skills')).body.skills.length, (await server.desk(`/projects/${project}/skills`)).body.skills.length],
    notes: await readdir(path.join(server.directory, 'vault/inbox')) });

  // Everyone but the owner: each sends what the phone would, and nothing changes.
  const before = await nothing();
  for (const [method, at, , make] of routes) {
    const route = at('phone'), body = make && await make('phone'), write = method !== 'GET', name = method + ' ' + route;
    const as = async (options) => (await server.remote(route, { method, body, ...options })).status;
    assert.equal(await as({}), 401, name + ': no session');
    assert.equal(await as({ session, headers: { origin: 'https://evil.example' } }), 403, name + ': a foreign Origin');
    if (write) assert.equal(await as({ session, headers: { 'x-p9-csrf': '' } }), 403, name + ': no CSRF token');
    assert.equal(await as({ headers: { 'x-p9-mcp': mcp } }), 401, name + ': an MCP token');
    assert.equal(await as({ headers: { authorization: 'Bearer ' + link } }), 401, name + ': a link token');
    const socket = await http({ socketPath: server.credentials.socketPath, route, method, headers: { 'x-p9-mcp': mcp, ...(body && { 'content-type': 'application/json' }) }, body: body && JSON.stringify(body) });
    assert.ok([401, 403].includes(socket.status), `${name}: an MCP token on the desktop's socket got ${socket.status}`);
  }
  assert.deepEqual(await nothing(), before, 'a refused caller changed nothing');

  // The owner, on either screen.
  for (const [method, at, status, make] of routes) {
    const desk = await server.desk(at('desk'), method, make && await make('desk'));
    const phone = await server.remote(at('phone'), { method, session, body: make && await make('phone') });
    if (status) assert.equal(desk.status, status, `the desktop's ${method} ${at('desk')}: ${desk.text}`);
    assert.deepEqual([phone.status, phone.body?.error], [desk.status, desk.body?.error], `the phone's ${method} ${at('phone')}: ${phone.text}`);
    if (method === 'GET' && status) assert.deepEqual(phone.body, desk.body, method + ' ' + at('phone'));
  }
  assert.deepEqual(g(site, 'log', '--format=%s').split('\n'), ['add phone.txt', 'add desk.txt', 'base'], 'both commits are on the branch');
  assert.deepEqual((await readdir(path.join(server.directory, 'vault/inbox'))).sort(), ['desk.png', 'phone.png']);

  // Revoked: the same requests with the same session.
  const after = await nothing();
  await writeFile(path.join(site, 'late.txt'), 'late\n');
  const late = await commitBody(server, chat, 'late.txt');
  await revoke(server);
  for (const [method, at, , make] of routes) {
    const body = make && (at('phone').endsWith('/git') ? late : await make('phone'));
    assert.equal((await server.remote(at('phone'), { method, session, body })).status, 401, 'revoked: ' + method + ' ' + at('phone'));
  }
  assert.deepEqual(await nothing(), after, 'a revoked phone changed nothing');
});

test('a phone revoked while its commit runs the pre-commit hook leaves the branch where it was', { timeout: 120000 }, async (t) => {
  const { server, chat, session, site } = await start(t);
  const at = (name) => path.join(server.directory, name), hook = path.join(site, '.git/hooks/pre-commit');
  await mkdir(path.dirname(hook), { recursive: true });
  await writeFile(hook, `#!/bin/sh\ntouch '${at('started')}'\nwhile [ ! -f '${at('go')}' ]; do sleep 0.05; done\ntouch '${at('ended')}'\n`);
  await chmod(hook, 0o755);
  const later = path.join(site, '.git/hooks/commit-msg'); // the hook after the one running at the revoke
  await writeFile(later, `#!/bin/sh\ntouch '${at('later')}'\n`); await chmod(later, 0o755);
  await writeFile(path.join(site, 'a.txt'), 'a\n');
  const head = g(site, 'rev-parse', 'HEAD'), body = await commitBody(server, chat, 'a.txt');
  // The revoke cuts the phone's connection, so its request may end with no answer at all.
  const sent = server.remote(`/chat/${chat}/git`, { method: 'POST', session, body }).then((r) => r.status, () => 'cut');
  await until(() => there(at('started')), 'the hook runs');
  await revoke(server);
  await writeFile(at('go'), '');
  await until(() => there(at('ended')), 'the hook ends');
  assert.ok(['cut', 401].includes(await sent), 'the phone is told nothing was done');
  await new Promise((r) => setTimeout(r, 1500)); // time for the steps that would have followed the hook
  assert.equal(g(site, 'rev-parse', 'HEAD'), head, 'the branch did not move');
  assert.equal(await there(at('later')), false, 'the next hook did not run');
  // The same commit from the desktop goes through: the revoke stopped it, not the repository.
  await rm(hook);
  const done = await server.desk(`/chat/${chat}/git`, 'POST', await commitBody(server, chat, 'a.txt'));
  assert.equal(done.status, 200, done.text);
  assert.notEqual(g(site, 'rev-parse', 'HEAD'), head);
  assert.equal(await there(at('later')), true);
});

const shot = async (page, name) => { await page.waitForTimeout(400); const png = await page.screenshot({ type: 'png' }); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
const both = async (page, name) => { for (const look of ['light', 'dark']) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark'); await shot(page, `${name}-${look}`); } };

test('at 390 px a phone commits, edits a macro, links a checkout and adds a skill', { timeout: 150000 }, async (t) => {
  const { server, project, chat, browser, session, site } = await start(t);
  const macro = randomUUID();
  assert.equal((await server.desk(`/projects/${project}/macros/${macro}`, 'PUT', { name: 'Lint', kind: 'command', command: 'true' })).status, 200);
  assert.equal((await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202);
  for (let i = 10; i < 40; i++) await writeFile(path.join(site, `page-${i}.txt`), 'new\n');
  // A phone's browser: a finger, not a mouse. No network in the dev space, so the page is told it is online.
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript((csrf) => { Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }); sessionStorage.setItem('p9-csrf', csrf); }, session.csrf);
  // GitHub's answer for the branch, and its page: there is no network here. slow: the read after the first never answers.
  const seen = (await server.desk(`/chat/${chat}/git`)).body, pull = 'https://github.com/example/site/pull/7';
  let slow = false;
  await context.route('**/git/pr', (r) => slow ? undefined : r.fulfill({ json: { root: seen.root, remote: seen.remote, branch: 'work', local: 'work', head: seen.head, gh: 'ok', pr: { number: 7, title: 'Add the page', url: pull } } }));
  await context.route(pull, (r) => r.fulfill({ contentType: 'text/html', body: 'the pull request' }));
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.goto(server.origin + '/next/#chat=' + chat);
  await page.getByText('echo:hello', { exact: true }).waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Open workspace panels', exact: true }).click();

  // Git: the button says Commit, and the commit is made on the branch.
  const go = page.locator('[data-slot="git-go"]');
  await go.filter({ hasText: 'Commit' }).waitFor({ timeout: 20000 });
  await both(page, 'phone-card-git');
  // View PR opens its tab inside the tap: Safari blocks one opened after a wait, so it may not ask GitHub first.
  await page.locator('[data-slot="git-menu"]').click();
  const view = page.locator('[data-git-item="view-pr"]', { hasText: 'View PR #7' });
  await view.waitFor();
  await both(page, 'phone-git-menu');
  slow = true;
  const [tab] = await Promise.all([context.waitForEvent('page', { timeout: 5000 }), view.click()]);
  await tab.waitForURL(pull);
  await tab.close();
  slow = false;
  await go.click();
  const commit = page.locator('[data-slot="git-commit"]');
  await commit.locator('[name="msg"]').fill('Add the page from the phone');
  assert.deepEqual(await sticksOut(page, '[data-slot="git-commit"]'), [], 'the commit window fits 390 px');
  await commit.locator('code').first().evaluate((n) => { n.textContent = 'site'; }); // the shots are published: no path of the machine that made them
  await both(page, 'phone-git-commit');
  // The keyboard takes half the screen: the window stays inside what is left and scrolls to its button.
  await page.setViewportSize({ width: 390, height: 420 });
  const box = await commit.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 420, 'the commit window fits above the keyboard: ' + JSON.stringify(box));
  await commit.locator('[data-slot="git-commit-ok"]').scrollIntoViewIfNeeded();
  await both(page, 'phone-git-commit-keyboard');
  await commit.locator('[data-slot="git-commit-ok"]').click();
  await until(() => g(site, 'log', '-1', '--format=%s') === 'Add the page from the phone', 'the commit');
  await page.setViewportSize({ width: 390, height: 844 });
  await commit.waitFor({ state: 'detached' });

  // Macros: the pencil shows with no hover, and the edit is saved.
  const pencil = page.locator('[data-slot="macro-edit"]').first();
  await pencil.scrollIntoViewIfNeeded();
  assert.equal(await pencil.evaluate((n) => getComputedStyle(n).opacity), '1', 'a finger cannot hover, so the pencil is always there');
  await both(page, 'phone-card-macros');
  await pencil.click();
  const form = page.locator('[data-slot="macro-form"]');
  await form.locator('[name="name"]').fill('Lint all');
  assert.deepEqual(await sticksOut(page, '[data-slot="macro-form"]'), [], 'the macro window fits 390 px');
  await both(page, 'phone-macro-form');
  await form.getByRole('button', { name: 'Save', exact: true }).click();
  await until(async () => (await server.desk(`/projects/${project}/macros`)).body.macros[0].name === 'Lint all', 'the saved macro');

  // The project page: its GitHub checkout is picked from the computer's folders, and a skill is added by its path.
  await form.waitFor({ state: 'detached' });
  await page.keyboard.press('Escape'); // the card
  await page.getByTitle("Open this project's page").click();
  const github = page.getByRole('region', { name: 'GitHub' });
  await github.getByRole('button', { name: 'Link GitHub checkout…' }).click();
  const folders = page.locator('[data-slot="remote-folders"]');
  await folders.locator('[data-fdir="site"]').click();
  await folders.getByRole('button', { name: 'Select', exact: true }).click();
  await github.getByText('example/site', { exact: true }).waitFor();
  await github.scrollIntoViewIfNeeded();
  await both(page, 'phone-project-github');
  await github.getByRole('button', { name: 'Unlink' }).click();
  await github.getByRole('button', { name: 'Link GitHub checkout…' }).waitFor();
  const skills = page.locator('[data-slot="project-skills"]');
  await skills.getByRole('textbox', { name: 'Skill folder' }).fill(path.join(server.directory, 'skills-from/phone-project'));
  await skills.getByRole('button', { name: 'Add skill' }).click();
  const added = page.getByRole('dialog', { name: 'phone-project' });
  await added.getByRole('button', { name: 'Switch on', exact: true }).waitFor();
  assert.deepEqual(await sticksOut(page, '[data-slot="dialog-content"]'), [], 'the skill window fits 390 px');
  await both(page, 'phone-skill-added');
  await added.getByRole('button', { name: 'Switch on', exact: true }).click();
  await skills.locator('[data-slot="project-skill"][data-on]').waitFor();
  assert.deepEqual(errors, []);
});

test('a phone opens web links only', () => {
  for (const url of ['javascript:alert(1)', 'file:///etc/hosts', '']) assert.throws(() => openTab(url), /only web links open/, url);
});
