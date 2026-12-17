// U11 PR6a (SECURITY.md § Macros, S10): the phone's macros. Every project chat shows a Macros chip; its sheet lists the
// project's command macros with their whole command, and Run and Stop go to the desktop's run and stop routes. Saving and
// deleting answer 403 on the phone listener. The dev space has no tmux unit, so the runs list, run and stop are answered
// here (their request bodies are kept and checked); the macro list and the 403s are the daemon's own.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { remoteDaemon, http, authenticated, root } from './helpers.mjs';

const held = () => { let free; const gate = new Promise((resolve) => { free = resolve; }); return { gate, free }; };
import { phone } from './phone-c16-helpers.mjs';

const shot = async (page, name) => { await page.waitForTimeout(400); /* the sheet's .22 s rise */ const png = await page.screenshot(); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + png.toString('base64')); };
const json = (route, status, body) => route.fulfill({ status, contentType: 'application/json', body: JSON.stringify(body) });

test('U11 PR6 phone 403 and run/stop: edits refused on the phone; its sheet runs and stops a command macro with the listed rev and run (dark, light)', { timeout: 180000 }, async (t) => {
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
  // Scheduled prompts: the phone reads, sets, changes, pauses, resumes and removes them, as the desktop does.
  const at = new Date(Date.now() + 3600000).toISOString(), later = new Date(Date.now() + 7200000).toISOString();
  const sid = (await desk(`/chat/${chat}/schedules`, 'POST', { text: 'nightly check', at })).body.id;
  const sch = (method, body, tail = '') => server.remote(`/chat/${chat}/schedules${tail}`, { method, session, ...(body ? { body } : {}), headers: op() });
  const kept = async () => (await desk(`/chat/${chat}/schedules`)).body.schedules.map((x) => [x.text, x.nextRun, x.paused]);
  assert.deepEqual((await sch('GET')).body.schedules.map((x) => [x.id, x.text, x.by]), [[sid, 'nightly check', 'you']], 'the phone reads them');
  const made = await sch('POST', { text: 'from the phone', at });
  assert.equal(made.status, 200, JSON.stringify(made.body));
  assert.equal((await sch('POST', { id: sid, text: 'changed on the phone', at: later })).status, 200);
  assert.equal((await sch('POST', { id: sid, by: 'you', paused: true })).status, 200);
  assert.deepEqual((await kept()).sort(), [['changed on the phone', later, true], ['from the phone', at, false]], 'the phone set, changed and paused them');
  assert.equal((await sch('POST', { id: sid, paused: false })).status, 200);
  assert.equal((await sch('DELETE', undefined, `/${made.body.id}?by=you`)).status, 200);
  assert.deepEqual(await kept(), [['changed on the phone', later, false]], 'the phone resumed one and removed the other');
  assert.deepEqual([(await sch('POST', { nope: 1 })).status, (await sch('POST', { text: '', at })).status >= 400], [400, true], 'a bad body is refused from the phone too');
  const listed = (await server.remote(`/projects/${project}/macros`, { session })).body;
  assert.deepEqual(listed.macros.map((m) => [m.name, m.command ?? m.text]), [['Serve', command], ['Lint', 'pnpm lint'], ['Review', 'Review the diff']], 'the phone reads the list; nothing changed');

  // The runs: answered here. The list is the daemon's as read above; another project's is empty.
  // Holds (#650 r1): one read of the runs, or one run press, waits on a gate the test frees.
  const sent = [], started = Date.now();
  let runs = [], n = 0, holdRuns = null, holdRun = null, runAnswer = null, failRuns = 0, hangRuns = 0, dropRun = 0, dropAfter = 0, cutList = 0, gateway = null, stopAnswer = null, runState = 'running';
  const opsSent = [];
  let list = () => listed;
  const hold = () => { const g = held(); let reached; const at = new Promise((resolve) => { reached = resolve; }); return { ...g, at, reached }; };
  const waitOn = (h) => { h.reached(); return h.gate; };
  await page.route('**/chat/*/macro-runs', async (route) => { if (hangRuns > 0) { hangRuns--; return; /* never answered */ } if (failRuns > 0) { failRuns--; return route.abort(); } const snap = runs; if (holdRuns) { const h = holdRuns; holdRuns = null; await waitOn(h); } return json(route, 200, { runs: snap }); });
  await page.route('**/projects/*/macros', (route) => { if (cutList > 0) { cutList--; return route.fulfill({ status: 200, contentType: 'application/json', body: '{"macros":[' }); } return json(route, 200, route.request().url().includes(project) ? list() : { macros: [] }); });
  const looked = []; await page.route('**/operation/*', (route) => { looked.push(route.request().url()); return route.continue(); });
  await page.route('**/chat/*/macros/*/run', async (route) => { const mid = route.request().url().split('/').at(-2); sent.push(['run', mid, route.request().postDataJSON()]); opsSent.push(route.request().headers()['x-p9-op']);
    if (holdRun) { const h = holdRun; holdRun = null; await waitOn(h); }
    if (dropRun > 0) { dropRun--; return route.abort(); } // sent, and the answer lost
    if (runAnswer) return json(route, ...runAnswer);
    const run = { id: 'run-' + ++n, macro: mid, state: runState, trigger: 'phone', started: started + n, ...(runState === 'exited' && { code: 0, ended: started + n }) };
    runs = [...runs.filter((r) => r.macro !== mid), run];
    if (dropAfter > 0) { dropAfter--; return route.abort(); } // it ran, and the answer was lost
    if (gateway) { const reply = gateway; gateway = null; return route.fulfill(reply); } // it ran; something other than P9's own answer came back
    return json(route, 201, { run }); });
  await page.route('**/chat/*/macros/*/stop', (route) => { const mid = route.request().url().split('/').at(-2); sent.push(['stop', mid, route.request().postDataJSON()]);
    const run = { ...runs.find((r) => r.macro === mid), state: 'stopped', ended: Date.now() }; runs = runs.map((r) => (r.macro === mid ? run : r));
    if (stopAnswer) { const answer = stopAnswer; stopAnswer = null; return json(route, ...answer); } // the stop began; its cleanup's answer was an error
    return json(route, 200, { run }); });

  const setTheme = async (pick) => {
    await page.goto(server.origin + '/phone/');
    await page.click('[data-nav="chat"]');
    await page.click('[data-bar="chat"] #themeBtn');
    await page.click('#themeMenu [data-theme-pick="' + pick + '"]');
    await page.keyboard.press('Escape');
    assert.equal(await page.evaluate(() => document.documentElement.dataset.theme), pick);
  };
  const theme = async (pick) => { await setTheme(pick); await page.goto(server.origin + '/phone/#chat=' + chat); await page.waitForSelector('#chips [data-macros]', { timeout: 15000 }); };
  const rows = () => page.locator('#sheetBody .macro-row').evaluateAll((all) => all.map((row) => [row.querySelector('b').textContent, row.querySelector('code').textContent, row.querySelector('small').textContent, row.querySelector('button').textContent, row.querySelector('button').disabled]));
  // Each round-1 subtest starts from a sheet opened afresh with nothing running.
  const fresh = async () => { runs = []; if (await page.evaluate(() => document.querySelector('#sheet').open)) await page.keyboard.press('Escape');
    await page.click('#chips [data-macros]'); await page.waitForSelector(`#sheetBody [data-macro-run="${serve}"]`); await page.waitForSelector(`#sheetBody [data-macro-run="${lint}"]`); };
  // An approval with two spaces inside quoted arguments.
  const APPROVAL = 'Run a command in this chat\'s folder.\nCommand: ' + JSON.stringify('cp "two  spaces.txt" "/tmp/out  dir/"') + '\nFolder: "/tmp"';

  await theme('event-horizon-prime');
  await shot(page, 'u11-phone-macros-chip-dark');
  await page.click('#chips [data-macros]');
  await page.waitForSelector('#sheetBody .macro-row');
  assert.deepEqual(await rows(), [['Serve', command, 'Not run in this chat yet', 'Run', false], ['Lint', 'pnpm lint', 'Not run in this chat yet', 'Run', false]], 'command macros only, each command whole');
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

  await t.test('r1 B6: an older read of the runs landing after a newer one never takes a running macro back to Run', async () => {
    await fresh(); const h = hold(); holdRuns = h;
    await page.click(`#sheetBody [data-macro-run="${serve}"]`); // the read after this press is held: Serve's run only
    await h.at;
    await page.click(`#sheetBody [data-macro-run="${lint}"]`);
    await page.waitForSelector(`#sheetBody [data-macro-stop="${lint}"]:not([disabled])`);
    h.free();
    await page.waitForTimeout(600);
    assert.deepEqual((await rows()).map((row) => row[3]), ['Stop', 'Stop'], 'both still running once the older read landed');
  });
  await t.test('r1 B5: a late Run answer leaves alone a sheet opened since', async () => {
    await fresh(); const h = hold(); holdRun = h;
    await page.click(`#sheetBody [data-macro-run="${serve}"]`);
    await h.at;
    await page.keyboard.press('Escape'); // Macros closes; another sheet opens in its place
    await page.evaluate(() => dispatchEvent(new CustomEvent('p9-sheet', { detail: { title: 'Plan', html: '<p id="planBody">The plan</p>' } })));
    h.free();
    await page.waitForTimeout(800);
    assert.deepEqual(await page.evaluate(() => [document.querySelector('#sheet').open, document.querySelector('#sheetTitle').textContent, !!document.querySelector('#planBody')]), [true, 'Plan', true]);
  });
  await t.test('#650 r2 3 chip: on every project chat with nothing read first, a project with no macros opens the empty sheet; none on a chat in no project', async () => {
    if (await page.evaluate(() => document.querySelector('#sheet').open)) await page.keyboard.press('Escape');
    const notes = (await desk('/projects', 'POST', { name: 'Notes', work: { kind: 'p9' } })).body.project.id;
    const empty = (await desk('/chat', 'POST', { provider: 'claude', project: notes })).body.conversation;
    const bare = (await desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
    assert.equal((await desk(`/chat/${bare}/prompt`, 'POST', { text: 'hello' })).status, 202);
    await page.goto(server.origin + '/phone/#chat=' + empty);
    await page.click('#chips [data-macros]');
    await page.waitForFunction(() => document.querySelector('#sheetBody .empty')?.textContent === 'No command macros in this project.');
    await shot(page, 'u11-phone-macros-empty-dark');
    await page.keyboard.press('Escape');
    await page.goto(server.origin + '/phone/#chat=' + bare);
    await page.waitForSelector('#events .msg');
    assert.equal(await page.locator('#chips [data-macros]').count(), 0, 'no project, no Macros chip');
  });

  // Light: the same sheet with the run going; a refusal (here the macro changed meanwhile) says why above the list.
  if (await page.evaluate(() => document.querySelector('#sheet').open)) await page.keyboard.press('Escape');
  runs = []; runAnswer = [409, { error: 'macro-changed' }];
  // and Serve's file entry changed outside P9 (untrusted), as the list says then
  list = () => ({ ...listed, macros: listed.macros.map((m) => (m.id === serve ? { ...m, trusted: false } : m)) });
  await theme('daylight');
  await page.click('#chips [data-macros]');
  await page.waitForSelector('#sheetBody .macro-row');
  await page.click(`#sheetBody [data-macro-run="${serve}"]`);
  await page.waitForSelector('#sheetBody .macro-said');
  assert.equal(await page.locator('#sheetBody .macro-said').innerText(), 'Not run. It changed since this list was read: check the command and run it again.');
  await shot(page, 'u11-phone-macros-refused-light');
  assert.match((await rows())[0][2], /Not run in this chat yet · Changed outside P9$/);
  runs = [{ id: 'run-9', macro: serve, state: 'running', trigger: 'phone', started }];
  await page.keyboard.press('Escape'); // the sheet is a dialog; opened again, it reads the runs again
  await page.click('#chips [data-macros]');
  await page.waitForSelector(`#sheetBody [data-macro-stop="${serve}"]`);
  await shot(page, 'u11-phone-macros-running-light');
  await page.keyboard.press('Escape');
  await t.test('r1 B3 phone: an approval keeps two spaces inside a quoted argument', async () => {
    assert.equal((await desk(`/chat/${chat}/prompt`, 'POST', { text: 'perm-json ' + JSON.stringify({ title: APPROVAL, kind: 'execute' }) })).status, 202);
    const ask = page.locator('#events .msg.ask.open > div').first();
    await ask.waitFor({ timeout: 15000 });
    assert.equal(await ask.innerText(), APPROVAL, 'the approval reads exactly as sent');
    await ask.scrollIntoViewIfNeeded();
    await shot(page, 'u11-phone-approval-spaces-light');
    await theme('event-horizon-prime');
    await page.locator('#events .msg.ask.open > div').first().scrollIntoViewIfNeeded();
    await shot(page, 'u11-phone-approval-spaces-dark');
  });
  // PR6c: #650a r2 1 and the three #650 r1 phone notes.
  const said = () => page.locator('#sheetBody .macro-said').innerText();
  await t.test('#650a r2 1: a read of the runs that never answers ends at its deadline, and the sheet is read again', { timeout: 60000 }, async () => {
    if (await page.evaluate(() => document.querySelector('#sheet').open)) await page.keyboard.press('Escape');
    list = () => listed; runAnswer = null; runs = []; hangRuns = 1;
    await page.click('#chips [data-macros]');
    await page.waitForSelector(`#sheetBody [data-macro-run="${lint}"]`, { timeout: 45000 }); // 30 s deadline, then the retry 2 s on
    assert.equal(hangRuns, 0, 'the first read was the one left unanswered');
  });
  await t.test('#650 r1 wording: a Run whose answer is lost says P9 may have acted, and reads the list again', async () => {
    await fresh(); dropRun = 1;
    await page.click(`#sheetBody [data-macro-run="${lint}"]`);
    await page.waitForSelector('#sheetBody .macro-said');
    assert.equal(await said(), 'No answer from P9; the list below is read again to show whether it started.');
    assert.equal(dropRun, 0);
  });
  await t.test('#650 r1 second device: a macro deleted on the desktop while it runs keeps a row with Stop on the phone', async () => {
    await fresh();
    await page.click(`#sheetBody [data-macro-run="${serve}"]`);
    await page.waitForSelector(`#sheetBody [data-macro-stop="${serve}"]:not([disabled])`);
    const live = runs.find((r) => r.macro === serve);
    list = () => ({ ...listed, macros: listed.macros.filter((m) => m.id !== serve) }); // deleted on the desktop
    await page.click(`#sheetBody [data-macro-run="${lint}"]`); // a press reads the list again
    const gone = page.locator('#sheetBody .macro-row', { hasText: 'Deleted on the desktop' });
    await gone.waitFor({ timeout: 10000 });
    assert.match(await gone.innerText(), /^Serve\s+Running since .* · Deleted on the desktop\s+Stop$/);
    await shot(page, 'u11-phone-macros-deleted-running-dark');
    await gone.locator(`[data-macro-stop="${serve}"]`).click();
    await page.waitForFunction(() => !document.querySelector('#sheetBody .macro-row em.warn'), null, { timeout: 10000 });
    assert.deepEqual(sent.at(-1), ['stop', serve, { run: live.id }], 'Stop names the deleted macro\'s run');
    list = () => listed;
  });
  await t.test('#650 r1 second device: a chat moved to another project on the desktop closes the old project\'s sheet', async () => {
    await fresh();
    const yard = (await desk('/projects', 'POST', { name: 'Yard', work: { kind: 'p9' } })).body.project.id;
    assert.equal((await desk(`/chat/${chat}/project`, 'POST', { project: yard })).status, 200);
    try {
      await page.waitForFunction(() => !document.querySelector('#sheet').open, null, { timeout: 15000 });
      await page.click('#chips [data-macros]');
      await page.waitForFunction(() => document.querySelector('#sheetTitle').textContent === 'Macros · Yard', null, { timeout: 10000 });
    } finally { assert.equal((await desk(`/chat/${chat}/project`, 'POST', { project })).status, 200); }
    await page.keyboard.press('Escape');
  });
  // #650a r1 2: the run's end (a macro event) arrives, the read after it fails, the next one is healthy, and no other event
  // follows. The sheet still goes back to Run, without being opened again. The event is handed to the phone's live read
  // (wait=8000) here: the dev space has no tmux unit to end a real run. Last subtest: its cursor is past every real one.
  await t.test('#806 r1 3: a catch-up after a sleep reads the open sheet again, though no macro event came', async () => {
    let full = false;
    await page.route((url) => url.pathname.endsWith('/chat/events') && url.searchParams.get('wait') === '8000', (route) => { if (!full) return route.continue(); full = false;
      return json(route, 200, { events: Array.from({ length: 500 }, (_, i) => ({ cursor: 2e9 + i, conversation: 'elsewhere', type: 'note', data: {} })), cursor: String(2e9 + 499) }); });
    if (await page.evaluate(() => document.querySelector('#sheet').open)) await page.keyboard.press('Escape');
    runs = [{ id: 'run-30', macro: serve, state: 'running', trigger: 'phone', started }];
    await page.click('#chips [data-macros]');
    await page.waitForSelector(`#sheetBody [data-macro-stop="${serve}"]`);
    runs = [{ ...runs[0], state: 'exited', code: 0, ended: Date.now() }]; full = true;
    await page.waitForSelector(`#sheetBody [data-macro-run="${serve}"]`, { timeout: 25000 });
    assert.equal(full, false, 'the full page was taken');
    await page.keyboard.press('Escape');
  });
  await t.test('#650a r1 2: a failed read after a run ends is tried again: the sheet goes back to Run with no further events and no reopening', async () => {
    let inject = null;
    const live = (url) => url.pathname.endsWith('/chat/events') && url.searchParams.get('wait') === '8000';
    await page.route(live, (route) => { if (!inject) return route.continue(); const event = inject; inject = null; return json(route, 200, { events: [event], cursor: String(event.cursor) }); });
    runs = [{ id: 'run-20', macro: serve, state: 'running', trigger: 'phone', started }];
    await page.click('#chips [data-macros]');
    await page.waitForSelector(`#sheetBody [data-macro-stop="${serve}"]`);
    const ended = { ...runs[0], state: 'exited', code: 0, ended: Date.now() };
    runs = [ended]; failRuns = 1;
    inject = { cursor: 1e9, conversation: chat, type: 'macro', data: { run: ended } };
    for (const end = Date.now() + 20000; Date.now() < end && (inject || failRuns);) await page.waitForTimeout(100);
    assert.deepEqual([inject, failRuns], [null, 0], 'the run\'s end arrived and the read after it failed');
    const back = page.locator(`#sheetBody [data-macro-run="${serve}"]`);
    for (const end = Date.now() + 8000; Date.now() < end && !(await back.count());) await page.waitForTimeout(100);
    assert.equal(await back.count(), 1, 'back to Run without the sheet opened again');
    assert.match((await rows())[0][2], /^Finished · /);
  });

  await t.test('#806 redesign: a Run whose answer was lost and that finished shows Finished; the next Run is a new operation and runs', async () => {
    await fresh(); runState = 'exited'; dropAfter = 1; opsSent.length = 0; looked.length = 0;
    await page.click(`#sheetBody [data-macro-run="${lint}"]`);
    for (const end = Date.now() + 15000; Date.now() < end && !/^Finished · /.test((await rows())[1]?.[2] ?? '');) await page.waitForTimeout(100);
    assert.match((await rows())[1][2], /^Finished · /); assert.match(await said(), /^No answer from P9; the list below is read again/);
    const before = n;
    await page.click(`#sheetBody [data-macro-run="${lint}"]:not([disabled])`);
    for (const end = Date.now() + 15000; Date.now() < end && n === before;) await page.waitForTimeout(100);
    assert.equal(n, before + 1, 'the second Run ran'); assert.equal(opsSent.length, 2); assert.notEqual(opsSent[1], opsSent[0], 'under a new operation ID');
    assert.deepEqual(looked, [], 'no operation is looked up or kept');
    runState = 'running';
  });
  await t.test('#806 cut r1 1: after a lost answer, Run stays off until a list read after the press lands', async () => {
    await fresh(); runState = 'exited'; dropAfter = 1; const h = hold(); holdRuns = h; const before = n;
    await page.click(`#sheetBody [data-macro-run="${lint}"]`);
    await h.at; // the read after the press is out
    await page.waitForSelector('#sheetBody .macro-said');
    assert.equal((await rows())[1][4], true, 'Run is off while the list that shows the lost press is still out');
    h.free();
    await page.waitForSelector(`#sheetBody [data-macro-run="${lint}"]:not([disabled])`, { timeout: 10000 });
    assert.match((await rows())[1][2], /^Finished · /); assert.equal(n, before + 1, 'one run');
    runState = 'running';
  });
  await t.test('#806 cut r1 2: a gateway error after P9 ran it says no answer, never "Not run", and shows the run', async () => {
    // A gateway's own page; its JSON error; a gateway code shaped like P9's; P9's 201 cut off mid-body (read as {}).
    for (const reply of [{ status: 504, contentType: 'text/html', body: '<h1>Gateway Timeout</h1>' }, { status: 504, contentType: 'application/json', body: '{"error":"Gateway Timeout"}' },
      { status: 503, contentType: 'application/json', body: '{"error":"service-unavailable"}' }, { status: 201, contentType: 'application/json', body: '{"run":{"id":"run-' }]) {
      await fresh(); gateway = reply;
      await page.click(`#sheetBody [data-macro-run="${lint}"]`);
      await page.waitForSelector(`#sheetBody [data-macro-stop="${lint}"]:not([disabled])`, { timeout: 10000 });
      assert.equal(await said(), 'No answer from P9; the list below is read again to show whether it started.', reply.body); assert.equal(gateway, null);
    }
  });
  await t.test('a Stop that began and whose cleanup answered an error says no answer, never "Not stopped", and shows it stopped', async () => {
    await fresh();
    await page.click(`#sheetBody [data-macro-run="${lint}"]`);
    await page.waitForSelector(`#sheetBody [data-macro-stop="${lint}"]:not([disabled])`);
    stopAnswer = [500, { error: 'cleanup-failed' }];
    await page.click(`#sheetBody [data-macro-stop="${lint}"]`);
    await page.waitForSelector(`#sheetBody [data-macro-run="${lint}"]`, { timeout: 10000 });
    assert.equal(await said(), 'No answer from P9; the list below is read again to show whether it stopped.'); assert.equal(stopAnswer, null);
    assert.match((await rows())[1][2], /^Stopped · /);
  });
  await t.test('Back from the chat closes its Macros sheet', async () => {
    await fresh(); await page.keyboard.press('Escape');
    await page.click('[data-back]'); await page.click(`#chatList [data-chat="${chat}"]`); // opened from Chats: a history entry to go back from
    await page.click('#chips [data-macros]'); await page.waitForSelector(`#sheetBody [data-macro-run="${lint}"]`);
    await page.goBack();
    await page.waitForSelector('#chatList:not([hidden])');
    await page.waitForFunction(() => !document.querySelector('#sheet').open, null, { timeout: 5000 });
    await page.goto(server.origin + '/phone/#chat=' + chat); await page.waitForSelector('#chips [data-macros]', { timeout: 15000 });
  });
  await t.test('#806 cut r1 3: a list that cannot be read again says it may be out of date, its controls wait, Read again recovers', { timeout: 40000 }, async () => {
    await fresh(); failRuns = 6; // the read after the press and its 5 tries
    await page.click(`#sheetBody [data-macro-run="${lint}"]`);
    await page.waitForSelector('#sheetBody .macro-stale', { timeout: 25000 });
    assert.equal(failRuns, 0); assert.deepEqual((await rows()).map((row) => row[4]), [true, true], 'nothing offered from an old list');
    await shot(page, 'u11-phone-macros-stale-dark');
    await page.click('#sheetBody [data-macro-reread]');
    await page.waitForSelector(`#sheetBody [data-macro-stop="${lint}"]:not([disabled])`, { timeout: 10000 });
    assert.equal(await page.locator('#sheetBody .macro-stale').count(), 0);
  });
  await t.test('#806 r1 4: a list cut off mid-body is a failed read, tried again, never "no command macros"', async () => {
    if (await page.evaluate(() => document.querySelector('#sheet').open)) await page.keyboard.press('Escape');
    runs = []; cutList = 1;
    await page.click('#chips [data-macros]');
    await page.waitForSelector('#sheetBody p.empty:text("Trying again")', { timeout: 15000 });
    await page.waitForSelector(`#sheetBody [data-macro-run="${lint}"]`, { timeout: 15000 });
    assert.equal(cutList, 0);
  });
  await t.test('#806 r1 5: a damaged macros file says so on the phone, and its readable entries still run', async () => {
    if (await page.evaluate(() => document.querySelector('#sheet').open)) await page.keyboard.press('Escape');
    runs = []; list = () => ({ ...listed, damaged: true });
    await page.click('#chips [data-macros]');
    await page.waitForSelector(`#sheetBody [data-macro-run="${lint}"]`);
    assert.match(await page.locator('#sheetBody p.muted').innerText(), /The macros file has entries P9 cannot read; the ones listed still run/);
    list = () => listed;
  });

  await t.test('inputs: a macro that asks for them shows a box or list per input in its row; what was typed survives a redraw and Run sends them', async () => {
    if (await page.evaluate(() => document.querySelector('#sheet').open)) await page.keyboard.press('Escape');
    const merge = randomUUID();
    runs = []; runAnswer = null; runState = 'running';
    list = () => ({ ...listed, macros: [...listed.macros, { id: merge, name: 'Merge', kind: 'command', command: 'bash merge.sh "$@"', args: ['PR number', { label: 'Row', choices: ['G2', 'G3'] }], rev: 'rm', trusted: true }] });
    await page.click('#chips [data-macros]');
    await page.waitForSelector(`#sheetBody [data-macro-in="${merge}"][data-i="0"]`);
    await page.fill(`#sheetBody input[data-macro-in="${merge}"]`, '829; touch x');
    await page.selectOption(`#sheetBody select[data-macro-in="${merge}"]`, 'G3');
    await page.click(`#sheetBody [data-macro-run="${serve}"]`); // another row's run redraws the sheet
    await page.waitForSelector(`#sheetBody [data-macro-stop="${serve}"]`);
    assert.equal(await page.inputValue(`#sheetBody input[data-macro-in="${merge}"]`), '829; touch x', 'a redraw dropped what was typed');
    await shot(page, 'o334-phone-inputs-dark');
    sent.length = 0;
    await page.click(`#sheetBody [data-macro-run="${merge}"]`);
    await page.waitForSelector(`#sheetBody [data-macro-stop="${merge}"]`);
    assert.deepEqual(sent.filter((x) => x[1] === merge), [['run', merge, { rev: 'rm', inputs: ['829; touch x', 'G3'] }]]);
    // Changed on the desktop while the sheet is open: a kept choice no longer listed is not sent, nor are inputs it no longer has.
    const reread = () => page.evaluate(() => { const b = document.createElement('button'); b.dataset.macroReread = ''; document.querySelector('#sheetBody').append(b); b.click(); b.remove(); }); // the list read again, as after a run
    const runWith = async (args, rev) => {
      // The last run still shows Stop in its row; stop it so the row offers Run again.
      await page.click(`#sheetBody [data-macro-stop="${merge}"]`); await page.waitForSelector(`#sheetBody [data-macro-run="${merge}"]`);
      runs = []; sent.length = 0; list = () => ({ ...listed, macros: [...listed.macros, { id: merge, name: 'Merge', kind: 'command', command: 'bash merge.sh "$@"', ...(args && { args }), rev, trusted: true }] });
      await reread(); await page.waitForSelector(`#sheetBody [data-macro-run="${merge}"][data-rev="${rev}"]`);
      await page.click(`#sheetBody [data-macro-run="${merge}"]`); await page.waitForSelector(`#sheetBody [data-macro-stop="${merge}"]`);
      return sent.filter((x) => x[1] === merge);
    };
    assert.deepEqual(await runWith(['PR number', { label: 'Row', choices: ['G4'] }], 'rm2'), [['run', merge, { rev: 'rm2', inputs: ['829; touch x', 'G4'] }]], 'the dropped choice G3 was sent');
    assert.deepEqual(await runWith(undefined, 'rm3'), [['run', merge, { rev: 'rm3' }]], 'cleared inputs were sent');
    list = () => listed; runs = [];
  });

  console.log('PASS U11 PR6 phone: PUT, new PUT and DELETE 403 desktop-only; sheet listed 2 command macros (prompt left out), ran with rev, stopped the shown run, said why a run was refused');
});
