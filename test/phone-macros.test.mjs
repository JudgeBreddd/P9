// U11 PR6 (SECURITY.md § Macros, S10): the phone's macros. A project chat shows a Macros chip; its sheet lists the
// project's command macros with their whole command, and Run and Stop go to the desktop's run and stop routes. Saving and
// deleting answer 403 on the phone listener. The dev space has no tmux unit, so the runs list, run and stop are answered
// here (their request bodies are kept and checked); the macro list and the 403s are the daemon's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { remoteDaemon, http, authenticated, root } from './helpers.mjs';
import { phone } from './phone-c16-helpers.mjs';

const shot = async (page, name) => { await page.waitForTimeout(400); /* the sheet's .22 s rise */ const png = await page.screenshot(); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

test('U11 PR6 phone 403 and run/stop: edits refused on the phone; its sheet runs and stops a command macro with the listed rev and run (dark, light)', { timeout: 120000 }, async (t) => {
  const server = await remoteDaemon(t, { setup: async () => ({ args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] }) });
  const desk = (route, method = 'GET', body) => http({ socketPath: server.credentials.socketPath, route, method,
    headers: { ...authenticated(server.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json', 'x-p9-op': randomUUID() }) },
    body: body === undefined ? undefined : JSON.stringify(body) }).then((r) => ({ status: r.status, body: r.text ? JSON.parse(r.text) : null }));
  const project = (await desk('/projects', 'POST', { name: 'Site', work: { kind: 'p9' } })).body.project.id;
  const chat = (await desk('/chat', 'POST', { provider: 'claude', project })).body.conversation;
  const command = 'pnpm --filter web dev --host 127.0.0.1 --port 5173 && echo "the whole command shows, wrapped, never cut at the edge"';
  const serve = randomUUID(), lint = randomUUID(), ask = randomUUID();
  for (const [mid, body] of [[serve, { name: 'Serve', kind: 'command', command }], [lint, { name: 'Lint', kind: 'command', command: 'pnpm lint' }], [ask, { name: 'Review', kind: 'prompt', text: 'Review the diff' }]]) {
    assert.equal((await desk(`/projects/${project}/macros/${mid}`, 'PUT', body)).status, 200);
  }
  const { page, session } = await phone(t, server);

  // Phone 403: saving and deleting a macro are the desktop's, whatever the phone sends. Nothing changed.
  const op = () => ({ 'x-p9-op': randomUUID() });
  const put = await server.remote(`/projects/${project}/macros/${serve}`, { method: 'PUT', session, body: { name: 'Serve', kind: 'command', command: 'rm -rf ~' }, headers: op() });
  const added = await server.remote(`/projects/${project}/macros/${randomUUID()}`, { method: 'PUT', session, body: { name: 'New', kind: 'command', command: 'true' }, headers: op() });
  const del = await server.remote(`/projects/${project}/macros/${lint}`, { method: 'DELETE', session, headers: op() });
  assert.deepEqual([put, added, del].map((r) => [r.status, r.body?.error]), [[403, 'desktop-only'], [403, 'desktop-only'], [403, 'desktop-only']]);
  const listed = (await server.remote(`/projects/${project}/macros`, { session })).body;
  assert.deepEqual(listed.macros.map((m) => [m.name, m.command ?? m.text]), [['Serve', command], ['Lint', 'pnpm lint'], ['Review', 'Review the diff']], 'the phone reads the list; nothing changed');

  // The runs: answered here. The list is the daemon's as read above, with Lint marked added by an agent (the store's label;
  // Chromium here cannot reach the daemon's host name to fetch it itself, and the label is the server's, tested in mcp.test.mjs).
  const sent = [];
  let runs = [];
  await page.route('**/chat/*/macro-runs', (route) => json(route, 200, { runs }));
  await page.route(`**/projects/${project}/macros`, (route) => json(route, 200, { ...listed, macros: listed.macros.map((m) => (m.id === lint ? { ...m, by: 'agent' } : m)) }));
  const started = Date.now();
  await page.route('**/chat/*/macros/*/run', (route) => { sent.push(['run', route.request().url().split('/').at(-2), route.request().postDataJSON()]);
    runs = [{ id: 'run-1', macro: serve, state: 'running', trigger: 'phone', started }]; return json(route, 201, { run: runs[0] }); });
  await page.route('**/chat/*/macros/*/stop', (route) => { sent.push(['stop', route.request().url().split('/').at(-2), route.request().postDataJSON()]);
    runs = [{ ...runs[0], state: 'stopped', ended: Date.now() }]; return json(route, 200, { run: runs[0] }); });

  const theme = async (pick) => {
    await page.goto(server.origin + '/phone/');
    await page.click('[data-nav="chat"]');
    await page.click('[data-bar="chat"] #themeBtn');
    await page.click('#themeMenu [data-theme-pick="' + pick + '"]');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), pick);
    await page.goto(server.origin + '/phone/#chat=' + chat);
    await page.waitForSelector('#chips [data-macros]', { timeout: 15000 });
  };
  const rows = () => page.locator('#sheetBody .macro-row').evaluateAll((all) => all.map((row) => [row.querySelector('b').textContent, row.querySelector('code').textContent, row.querySelector('small').textContent, row.querySelector('button').textContent, row.querySelector('button').disabled]));

  await theme('event-horizon-prime');
  await shot(page, 'u11-phone-macros-chip-dark');
  await page.click('#chips [data-macros]');
  await page.waitForSelector('#sheetBody .macro-row');
  assert.deepEqual(await rows(), [['Serve', command, 'Not run in this chat yet', 'Run', false], ['Lint', 'pnpm lint', 'Not run in this chat yet · Added by an agent', 'Run', false]], 'command macros only, each command whole');
  const code = await page.locator('#sheetBody .macro-cmd').first().evaluate((n) => ({ fits: n.scrollWidth <= n.clientWidth, right: n.getBoundingClientRect().right }));
  assert.ok(code.fits && code.right <= 390, 'the command wraps inside the phone: ' + JSON.stringify(code));
  await page.click(`#sheetBody [data-macro-run="${serve}"]`);
  await page.waitForSelector(`#sheetBody [data-macro-stop="${serve}"]:not([disabled])`);
  assert.deepEqual(sent[0], ['run', serve, { rev: listed.macros[0].rev }], 'Run sends the rev the sheet listed');
  assert.match((await rows())[0][2], /^Running since /);
  await shot(page, 'u11-phone-macros-running-dark');
  await page.click(`#sheetBody [data-macro-stop="${serve}"]`);
  await page.waitForSelector(`#sheetBody [data-macro-run="${serve}"]`);
  assert.deepEqual(sent[1], ['stop', serve, { run: 'run-1' }], 'Stop names the run the sheet showed');
  assert.match((await rows())[0][2], /^Stopped · /);
  await shot(page, 'u11-phone-macros-stopped-dark');

  // Light: the same sheet with the run going; a refusal (here the macro changed meanwhile) says why above the list.
  runs = [];
  await page.unroute('**/chat/*/macros/*/run');
  await page.route('**/chat/*/macros/*/run', (route) => json(route, 409, { error: 'macro-changed' }));
  await page.unroute(`**/projects/${project}/macros`); // and Serve's file entry changed outside P9 (untrusted), as the list says then
  await page.route(`**/projects/${project}/macros`, (route) => json(route, 200, { ...listed, macros: listed.macros.map((m) => (m.id === lint ? { ...m, by: 'agent' } : m.id === serve ? { ...m, trusted: false } : m)) }));
  await theme('daylight');
  await page.click('#chips [data-macros]');
  await page.waitForSelector('#sheetBody .macro-row');
  await page.click(`#sheetBody [data-macro-run="${serve}"]`);
  await page.waitForSelector('#sheetBody .macro-said');
  assert.equal(await page.locator('#sheetBody .macro-said').innerText(), 'Not run. It changed since this list was read: check the command and run it again.');
  await shot(page, 'u11-phone-macros-refused-light');
  assert.match((await rows())[0][2], /Not run in this chat yet · Changed outside P9$/);
  runs = [{ id: 'run-2', macro: serve, state: 'running', trigger: 'phone', started }];
  await page.keyboard.press('Escape'); // the sheet is a dialog; opened again, it reads the runs again
  await page.click('#chips [data-macros]');
  await page.waitForSelector(`#sheetBody [data-macro-stop="${serve}"]`);
  await shot(page, 'u11-phone-macros-running-light');
  console.log('PASS U11 PR6 phone: PUT, new PUT and DELETE 403 desktop-only; sheet listed 2 command macros (prompt left out), ran with rev, stopped the shown run, said why a run was refused');
});
