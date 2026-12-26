// The Library page on /next, over a daemon kept in this file: what each tab lists, that every item opens in three presses or
// fewer by mouse, keyboard and touch, that a change shows on the project's page and back, and that a damaged macros file, a slow
// read or a machine that is away holds up nothing else. The daemon's own half is in schedules and delegate-schedule tests.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, waitFor } from './next-live-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { MACHINES_STORAGE_KEY } from '../apps/web/src/next/machines.mjs';

const uid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
const [GARDEN, KITCHEN, SHOP, CHAT, JOB, MINE, AGENTS, WATER, LIST, DAMAGED] = [1, 2, 3, 11, 21, 22, 23, 31, 32, 33].map(uid);
const T0 = Date.UTC(2026, 11, 3, 15), soon = (h) => new Date(Date.now() + h * 3600_000).toISOString();
const project = (id, name) => ({ id, name, archived: false, work: { kind: 'p9', folder: null }, folder: '/w/' + name.toLowerCase(), found: true, agentFiles: [], instructions: '', files: [], sprints: [] });
const macro = (id, name, more = {}) => ({ id, rev: 'r1', name, kind: 'command', command: 'npm run ' + name.toLowerCase().replace(/ /g, '-'), trusted: true, ...more });
const world = () => ({
  projects: [project(GARDEN, 'Garden'), project(KITCHEN, 'Kitchen'), project(SHOP, 'Workshop')],
  chats: [{ id: CHAT, provider: 'claude', title: 'Plant the beds', folder: '/w/garden', project: GARDEN, created: T0, used: T0, state: 'idle' }],
  macros: { [GARDEN]: [macro(WATER, 'Water timer', { key: 'Ctrl+Alt+W' })], [KITCHEN]: [macro(LIST, 'Shopping list', { kind: 'prompt', command: undefined, text: 'Write the shopping list.' })], [SHOP]: [macro(DAMAGED, 'Sharpen')] },
  damaged: new Set(), hang: new Set(), down: false,
  skills: { all: [{ name: 'plain-words', description: 'Write in plain words', on: true }], [GARDEN]: [{ name: 'seed-dates', description: 'When to sow what', on: false }] },
  jobs: [{ id: JOB, text: 'Morning digest', paused: false, nextRun: soon(3), everyMinutes: 1440, start: { provider: 'claude', project: GARDEN, mode: 'Ask' } }],
  prompts: [{ id: MINE, text: 'Check the frost warning', by: 'you', home: CHAT, chat: CHAT, title: 'Plant the beds', project: GARDEN, paused: false, nextRun: soon(1), everyMinutes: 60 },
    { id: AGENTS, text: 'Look at the build', by: 'agent', home: CHAT, chat: CHAT, title: 'Plant the beds', project: GARDEN, paused: true, nextRun: soon(2), everyMinutes: 30 }],
  asked: [],
});
// The daemon: an answer for each call of the routes the app and the phone share; anything else is left open.
async function answer(w, method, url, body) {
  const { pathname: at, searchParams: q } = new URL(url, 'http://x'), ok = (b) => ({ status: 200, body: b }), no = (status, error) => ({ status, body: { error } });
  if (w.down) return no(503, 'daemon-unavailable');
  if (method !== 'GET') w.asked.push([method, at, body]);
  let m;
  if (at === '/machine' || at === '/identity') return ok({ id: w.id ?? 'desk', name: w.name ?? 'Desk', protocol: 1 });
  if (at === '/chat' && method === 'GET') return ok({ conversations: w.chats, lists: {} });
  if (at === '/chat/events') return q.has('only') || !Number(q.get('wait')) ? ok({ events: [], cursor: 8 }) : new Promise(() => {});
  if (at === '/agents') return ok({ agents: [{ id: 'claude', name: 'Claude', modes: [{ name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }, ...(w.agents ?? [])] });
  if (at === '/projects') return ok({ projects: w.projects });
  if (at === '/jobs' && method === 'GET') return ok({ jobs: w.jobs });
  if (at === '/jobs') { const j = w.jobs.find((x) => x.id === body.id); if (j) Object.assign(j, body); return ok(j ?? {}); }
  if (at === '/schedules') return ok({ schedules: w.prompts });
  if ((m = /^\/jobs\/(.+)$/.exec(at))) { w.jobs = w.jobs.filter((x) => x.id !== m[1]); return ok({}); }
  if ((m = /^\/schedules\/(.+)\/run$/.exec(at))) return w.refuse ? no(409, w.refuse) : ok({ action: 'sent', id: m[1] });
  if ((m = /^\/chat\/(.+)\/schedules$/.exec(at))) { if (method === 'GET') return ok({ schedules: w.prompts }); Object.assign(w.prompts.find((x) => x.id === body.id) ?? {}, body); return ok({}); }
  if ((m = /^\/chat\/(.+)\/macros\/(.+)\/run$/.exec(at))) return { status: 201, body: {} };
  if ((m = /^\/projects\/([^/]+)\/macros$/.exec(at))) return w.hang.has(m[1]) ? new Promise(() => {}) : ok({ macros: w.macros[m[1]] ?? [], damaged: w.damaged.has(m[1]) });
  if ((m = /^\/projects\/([^/]+)\/macros\/([^/]+)$/.exec(at))) {
    const all = (w.macros[m[1]] ??= []), was = all.find((x) => x.id === m[2]);
    if (method === 'DELETE') { w.macros[m[1]] = all.filter((x) => x !== was); return ok({}); }
    const { rev, ...fields } = body, now = { trusted: true, ...was, ...fields, id: m[2], rev: 'r' + Math.random() };
    if (was) all[all.indexOf(was)] = now; else all.push(now);
    return ok({ macro: now });
  }
  if ((m = /^(?:\/projects\/([^/]+))?\/skills(?:\/([^/]+))?(\/remove)?$/.exec(at))) {
    const list = (w.skills[m[1] ?? 'all'] ??= []), one = list.find((x) => x.name === m[2]);
    if (method === 'GET' && one) return ok({ text: `# ${one.name}\n\n${one.description}.`, files: [{ path: 'SKILL.md' }], digest: 'a'.repeat(64) });
    if (m[3]) list.splice(list.indexOf(one), 1); else if (one) one.on = body.on;
    return ok({ skills: list });
  }
  if ((m = /^\/projects\/([^/]+)$/.exec(at))) { const p = w.projects.find((x) => x.id === m[1]); if (method !== 'GET') Object.assign(p, body); return ok({ project: p }); }
  return new Promise(() => {});
}
const routes = chatRoutes(['claude', 'codex']);
const viaApp = (w) => async (action, { op, ...payload } = {}) => { const r = routes[action]?.(payload); return r ? answer(w, r[0], r[1], r[2]) : { status: 400, body: { error: 'request-refused' } }; };

async function open(t, { w = world(), peer, phone = false } = {}) {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone });
  page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  if (phone) {
    await page.route('**/next/', async (route) => { const r = await route.fetch(); await route.fulfill({ response: r, body: (await r.text()).replace('</head>', '<meta name="p9-remote"></head>') }); });
    await page.exposeFunction('__daemon', (method, url, body) => answer(w, method, url, body));
    await page.addInitScript(() => {
      sessionStorage.setItem('p9-csrf', 'x');
      Object.defineProperty(navigator, 'onLine', { get: () => true }); // the dev space has no network
      const real = window.fetch.bind(window);
      window.fetch = async (url, init) => {
        if (new URL(url, location.href).pathname.startsWith('/_astro/')) return real(url, init);
        const r = await window.__daemon(init?.method ?? 'GET', String(url), init?.body ? JSON.parse(init.body) : undefined);
        return Response.json(r.body, { status: r.status });
      };
    });
  } else {
    await page.exposeFunction('__daemon', viaApp(w));
    await page.exposeFunction('__peer', (address, action, payload) => (peer ? viaApp(peer)(action, payload) : { status: 503, body: {} }));
    await page.addInitScript(([key, linked]) => {
      if (linked) localStorage.setItem(key, JSON.stringify([{ id: 'rig', address: 'https://rig.tailnet.ts.net', name: 'Rig', kind: 'desktop', icon: 'monitor' }]));
      window.p9 = { chat: (a, b) => window.__daemon(a, b), ...(linked && { machineChat: (at, a, b) => window.__peer(at, a, b) }) };
    }, [MACHINES_STORAGE_KEY, !!peer]);
  }
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('textarea[aria-label="Message composer"]').first().waitFor({ timeout: 15000 });
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  const lib = page.locator('[data-slot="footer-page"][data-page="library"]'), press = (l) => (phone ? l.tap() : l.click());
  const opener = phone ? page.locator('[data-slot="phone-nav"]').getByRole('button', { name: 'Library', exact: true }) : page.locator('[data-slot="sidebar-footer-library"]');
  const settled = () => page.evaluate(() => Promise.allSettled(document.getAnimations().filter((a) => a.effect?.getTiming().iterations !== Infinity).map((a) => a.finished)));
  return { w, page, errors, lib, press, opener,
    tab: (id) => page.locator('#ltab-' + id),
    row: (text) => lib.locator('[data-slot="library-row"]', { hasText: text }),
    names: () => lib.locator('[data-slot="library-row"]').evaluateAll((all) => all.map((x) => x.querySelector('span.text-sm').textContent)),
    settled,
    shot: async (name) => { await settled(); if (!process.env.GITHUB_ACTIONS) for (const dark of [true, false]) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await settled(); console.log(`P9_SHOT library-${name}-${phone ? 'phone' : 'desktop'}-${dark ? 'dark' : 'light'} ` + (await page.screenshot()).toString('base64')); } await page.evaluate(() => document.documentElement.classList.add('dark')); },
    // The page's rows sit inside it, and it scrolls only downwards.
    async fits() { assert.deepEqual(await lib.evaluate((el) => { const r = el.getBoundingClientRect(); return [document.documentElement.scrollWidth <= innerWidth, r.left >= 0 && r.right <= innerWidth, el.scrollWidth <= el.clientWidth + 1]; }), [true, true, true], 'the page is wider than the window'); } };
}

for (const phone of [false, true]) test(`/next Library: from a fresh start every project, schedule, macro and skill opens in three presses or fewer, by ${phone ? 'touch' : 'mouse'}`, { timeout: 120000 }, async (t) => {
  const o = await open(t, { phone }), { page, press, tab, row, lib, opener, w } = o;
  const windows = { schedules: ['Edit: Morning digest', '[data-slot="jobs"]'], macros: ['Edit: Water timer', 'input[name="name"]'], skills: ['View: seed-dates', '[data-slot="skill-window"]'] };
  for (const [id, [name, opens]] of Object.entries(windows)) {
    await page.evaluate(() => localStorage.removeItem('p9-library-tab'));
    await press(opener); await press(tab(id)); // the first two presses
    await lib.locator('[data-slot="library-row"]').first().waitFor();
    await o.fits(); await o.shot(id);
    if (id === 'macros') { await press(row('Water timer').getByRole('button').first()); await lib.locator('[data-slot="library-open"]').getByText('npm run water-timer').waitFor(); await o.shot('opened'); await press(row('Water timer').getByRole('button').first()); }
    await press(page.getByRole('button', { name, exact: true })); // the third
    await page.locator(opens).waitFor();
    await o.settled(); await page.keyboard.press('Escape');
    await page.locator(opens).waitFor({ state: 'detached' });
    await press(lib.getByRole('button', { name: 'Done', exact: true })); await lib.waitFor({ state: 'detached' });
  }
  // Projects is the tab a fresh start shows, so a project takes two.
  await page.evaluate(() => localStorage.removeItem('p9-library-tab'));
  await press(opener); await row('Kitchen').waitFor(); await o.fits(); await o.shot('projects');
  await press(page.getByRole('button', { name: 'Open page: Kitchen', exact: true }));
  await page.locator('[data-slot="project-page"]').waitFor();
  // The project filter, and a tab with nothing in it.
  await press(opener); await press(tab('macros')); await row('Sharpen').waitFor();
  await press(lib.getByRole('button', { name: 'Project', exact: true })); await page.evaluate(() => { window.blank = 0; new MutationObserver(() => { if (!document.querySelector('[data-slot="library-row"]')) window.blank += 1; }).observe(document.getElementById('lpanel'), { childList: true, subtree: true }); });
  await press(page.getByRole('menuitemradio', { name: 'Garden' }));
  await row('Sharpen').waitFor({ state: 'detached' });
  assert.deepEqual(await o.names(), ['Water timer']); assert.equal(await page.evaluate(() => window.blank), 0, 'the list went blank while it was filtered'); await o.shot('filter');
  await press(tab('schedules')); await row('Morning digest').waitFor();
  assert.deepEqual(await o.names(), ['Check the frost warning', 'Morning digest', 'Look at the build'], 'the next to run first, paused ones last');
  w.jobs = []; w.prompts = [];
  await press(tab('skills')); await press(tab('schedules'));
  await lib.locator('[data-slot="library-empty"]').waitFor(); await o.shot('empty');
  assert.deepEqual(o.errors, []);
});

test('/next Library: the tabs, a row and its form work from the keyboard, and the command search opens the page', { timeout: 90000 }, async (t) => {
  const { page, lib, tab, row, errors } = await open(t);
  const on = (l) => waitFor(() => l.evaluate((el) => el === document.activeElement), 'the focus');
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').locator('input').fill('library'); await page.locator('[data-slot="command-item"]', { hasText: 'Library' }).first().waitFor();
  await page.keyboard.press('Enter'); await lib.waitFor();
  await tab('projects').focus(); await page.keyboard.press('ArrowRight'); await on(tab('schedules'));
  await page.keyboard.press('End'); await on(tab('skills')); await page.keyboard.press('ArrowRight'); await on(tab('projects'));
  await page.keyboard.press('ArrowLeft'); await page.keyboard.press('ArrowLeft'); await on(tab('macros'));
  assert.equal(await tab('macros').getAttribute('aria-selected'), 'true');
  const water = row('Water timer').getByRole('button').first(); await water.focus(); await page.keyboard.press('Enter');
  assert.equal(await water.getAttribute('aria-expanded'), 'true');
  const edit = page.getByRole('button', { name: 'Edit: Water timer', exact: true }); await edit.focus(); await page.keyboard.press('Enter');
  await page.locator('input[name="name"]').waitFor(); await page.keyboard.press('Escape');
  await page.locator('input[name="name"]').waitFor({ state: 'detached' }); await on(edit);
  await lib.getByRole('searchbox', { name: 'Search' }).fill('shopping list write');
  await row('Water timer').waitFor({ state: 'detached' }); await row('Shopping list').waitFor();
  assert.deepEqual(errors, []);
});

test('/next Library: a change here shows on the project\'s page at once, and the other way round', { timeout: 90000 }, async (t) => {
  const { w, page, lib, tab, row, opener, errors } = await open(t);
  const there = page.locator('[data-slot="project-page"] [data-slot="library-row"]'), form = page.locator('input[name="name"]');
  const rename = async (from, to) => { await page.getByRole('button', { name: 'Edit: ' + from, exact: true }).click(); await form.fill(to); await page.getByRole('button', { name: 'Save', exact: true }).click(); await form.waitFor({ state: 'detached' }); };
  await opener.click(); await tab('macros').click(); await rename('Water timer', 'Water the beds'); await row('Water the beds').waitFor();
  await tab('projects').click(); await page.getByRole('button', { name: 'Open page: Garden', exact: true }).click();
  await there.filter({ hasText: 'Water the beds' }).waitFor(); await there.filter({ hasText: 'Morning digest' }).waitFor();
  await rename('Water the beds', 'Water at dawn'); await there.filter({ hasText: 'Water at dawn' }).waitFor();
  await page.locator('[data-slot="project-schedules"]').getByRole('button', { name: 'Pause: Morning digest', exact: true }).click();
  await page.getByRole('button', { name: 'Resume: Morning digest', exact: true }).waitFor();
  await opener.click(); await tab('macros').click(); await row('Water at dawn').waitFor(); assert.equal(await row('Water the beds').count(), 0);
  await tab('schedules').click(); await page.getByRole('button', { name: 'Resume: Morning digest', exact: true }).waitFor();
  assert.deepEqual(w.asked.filter(([, at]) => at === '/jobs'), [['POST', '/jobs', { id: JOB, paused: true }]]);

  // Run now says why when it was not sent; an agent's own has none, and no Edit.
  w.refuse = 'agent-lock-on'; await page.getByRole('button', { name: 'Run now: Morning digest', exact: true }).click();
  await row('Morning digest').getByRole('alert').getByText('Not sent: agent-lock-on.').waitFor();
  for (const gone of ['Run now', 'Edit']) assert.equal(await page.getByRole('button', { name: gone + ': Look at the build', exact: true }).count(), 0, gone);
  await page.getByRole('button', { name: 'Remove: Morning digest', exact: true }).click(); await row('Morning digest').waitFor({ state: 'detached' });

  // Delete asks first, as the macro form does; Remove on a skill opens its window, whose Remove it is.
  await tab('macros').click(); await page.getByRole('button', { name: 'Delete: Sharpen', exact: true }).click();
  await page.getByRole('button', { name: 'Keep it' }).waitFor(); assert.equal(w.macros[SHOP].length, 1);
  await page.getByRole('button', { name: 'Delete macro' }).click(); await row('Sharpen').waitFor({ state: 'detached' });
  await tab('skills').click(); await page.getByRole('button', { name: 'Remove: seed-dates', exact: true }).click();
  const win = page.locator('[data-slot="skill-window"]'); await win.waitFor(); assert.equal(w.skills[GARDEN].length, 1);
  await win.getByRole('button', { name: 'Remove' }).click(); await row('seed-dates').waitFor({ state: 'detached' });

  // Run asks which chat, opens it, and runs there by the chat's own Run.
  await tab('macros').click(); await page.getByRole('button', { name: 'Run: Water at dawn', exact: true }).click();
  await page.locator('[data-slot="run-macro"]').getByRole('button', { name: /Plant the beds/ }).click();
  await lib.waitFor({ state: 'detached' });
  await waitFor(() => w.asked.some(([, at]) => at === `/chat/${CHAT}/macros/${WATER}/run`), 'the run');
  assert.equal(w.asked.filter(([, at]) => /\/run$/.test(at) && /macros/.test(at)).length, 1, 'it ran once');
  assert.deepEqual(errors, []);
});

test('/next Library: a damaged macros file and one that does not answer say so and the rest show; 1,000 macros open in under a second', { timeout: 90000 }, async (t) => {
  const w = world(); w.damaged.add(GARDEN); w.hang.add(KITCHEN);
  const { page, lib, tab, row, opener, errors, shot, names } = await open(t, { w });
  await opener.click(); await tab('macros').click();
  await row('Water timer').waitFor(); await row('Sharpen').waitFor();
  await lib.locator('[data-slot="library-say"]').getByText(/^Garden: some entries in its macros file could not be read/).waitFor();
  await lib.getByText("Still reading Kitchen's macros.").waitFor(); await shot('damaged');
  const font = (el) => el.evaluate((x) => getComputedStyle(x).fontFamily);
  assert.equal(await font(lib), await font(page.locator('body')), 'the page is in another font than the app');
  w.damaged.clear(); w.hang.clear();
  w.projects = Array.from({ length: 20 }, (_, p) => project(uid(100 + p), 'Project ' + p));
  w.macros = Object.fromEntries(w.projects.map((p, i) => [p.id, Array.from({ length: 50 }, (_, n) => macro(uid(1000 + i * 50 + n), `Macro ${i}-${n}`))]));
  // The best of three fresh loads: a busy test machine slows one, a slow page slows all three.
  let ms = Infinity;
  for (let n = 0; n < 3 && ms >= 1000; n += 1) {
    await page.reload(); await opener.waitFor(); await page.evaluate(() => localStorage.setItem('p9-library-tab', 'projects'));
    await opener.click(); await row('Project 19').waitFor();
    ms = await page.evaluate(() => new Promise((done) => {
      const t0 = performance.now(); document.getElementById('ltab-macros').click();
      const look = () => (document.querySelectorAll('[data-slot="library-row"][data-kind="macro"]').length === 1000 ? done(performance.now() - t0) : performance.now() - t0 > 9000 ? done(Infinity) : requestAnimationFrame(look)); look();
    }));
    console.log(`1,000 macros drawn in ${Math.round(ms)} ms`);
  }
  assert.ok(ms < 1000, `1,000 macros took ${ms} ms`);
  assert.equal((await names()).at(-1), 'Macro 19-49');
  assert.deepEqual(errors, []);
});

test('/next Library: a machine that is away says so, and the others work', { timeout: 90000 }, async (t) => {
  const peer = { ...world(), id: 'rig', name: 'Rig', projects: [project(uid(50), 'Barn')], chats: [], jobs: [], prompts: [], macros: { [uid(50)]: [macro(uid(51), 'Feed')] }, skills: {} };
  const { page, lib, tab, row, opener, errors, shot } = await open(t, { peer });
  await opener.click(); await tab('macros').click(); await row('Feed').waitFor(); await row('Water timer').waitFor();
  peer.down = true;
  await lib.locator('[data-slot="library-say"]').getByText(/Rig can't be reached/).waitFor({ timeout: 60000 }); await shot('away');
  assert.equal(await page.getByRole('button', { name: 'Edit: Water timer', exact: true }).isDisabled(), false);
  if (await row('Feed').count()) assert.equal(await page.getByRole('button', { name: 'Edit: Feed', exact: true }).isDisabled(), true, 'a row of a machine that is away can be changed');
  assert.deepEqual(errors, []);
});

test("/next Library: a linked machine's archived project keeps its own macros and jobs on its page, and is in no list", { timeout: 90000 }, async (t) => {
  const BARN = uid(50), HENS = uid(52), at = { by: 'you', home: HENS, chat: HENS, title: 'Feed the hens', project: BARN, paused: false, nextRun: soon(1), everyMinutes: 60 };
  const peer = { ...world(), id: 'rig', name: 'Rig', agents: [{ id: 'codex', name: 'Codex', modes: [] }], projects: [{ ...project(BARN, 'Barn'), archived: true }], jobs: [{ id: uid(53), text: 'Count the eggs', paused: false, nextRun: soon(4), everyMinutes: 1440, start: { provider: 'claude', project: BARN } }],
    chats: [{ id: HENS, provider: 'claude', title: 'Feed the hens', folder: '/w/barn', project: BARN, created: T0, used: T0, state: 'idle' }],
    prompts: [{ ...at, id: uid(54), text: 'Close the coop', start: { provider: 'claude' } }], macros: { [BARN]: [macro(uid(51), 'Feed')] }, skills: {} };
  const { page, lib, tab, row, opener, errors, names } = await open(t, { peer });
  await opener.click(); await row('Garden').waitFor(); assert.ok(!(await names()).includes('Barn'), 'an archived project is listed');
  await tab('schedules').click(); await row('Count the eggs').getByText('Barn', { exact: false }).first().waitFor();
  // The prompt's form offers its own machine's agents, though the open chat is on this one.
  await page.getByRole('button', { name: 'Edit: Close the coop', exact: true }).click();
  await page.getByRole('dialog').getByRole('group', { name: 'Agent' }).getByRole('button', { name: 'Codex' }).waitFor(); await page.keyboard.press('Escape');
  await page.getByRole('button', { name: 'Open chat: Close the coop', exact: true }).click();
  await page.locator('button[title="Open this project\'s page"]', { hasText: /^Project$/ }).click(); // the header's word for an archived one
  const there = page.locator('[data-slot="project-page"] [data-slot="library-row"]');
  await there.filter({ hasText: 'Feed' }).first().waitFor(); await there.filter({ hasText: 'Count the eggs' }).waitFor();
  await page.locator('[data-slot="project-schedules"]').getByRole('button', { name: 'New job', exact: true }).click();
  await page.locator('[data-slot="jobs"]').getByRole('button', { name: 'Project' }).or(page.locator('[data-slot="jobs"]').getByRole('combobox', { name: 'Project' })).getByText(/^Barn/).waitFor();
  assert.deepEqual(errors, []);
});

for (const phone of [false, true]) test(`/next Library: a schedule that was not sent says why in red, and every tab wears the same colour when it is the one open, by ${phone ? 'touch' : 'mouse'}`, { timeout: 90000 }, async (t) => {
  const w = world(); w.jobs[0].last = '2026-12-03T15:00:00.000Z not sent: agent-not-installed (Claude is not installed on this machine)'; w.prompts[0].last = '2026-12-03T15:00:00.000Z sent';
  const { page, lib, press, opener, tab, row, errors, fits, shot, settled } = await open(t, { w, phone });
  await press(opener); await press(tab('schedules'));
  const why = row('Morning digest').getByText('not sent: agent-not-installed (Claude is not installed on this machine)', { exact: false }).last(); await why.waitFor();
  const red = await page.evaluate(() => { const el = document.body.appendChild(document.createElement('i')); el.className = 'text-destructive'; const c = getComputedStyle(el).color; el.remove(); return c; });
  const reds = (r) => r.locator('*').evaluateAll((all, c) => all.filter((el) => getComputedStyle(el).color === c).map((el) => el.textContent), red);
  assert.match((await reds(row('Morning digest'))).join(), /not sent: agent-not-installed/); assert.deepEqual(await reds(row('Check the frost warning')), [], 'one that was sent has red in it');
  await press(row('Morning digest').getByRole('button').first()); // the row's own line is cut on a phone: opened, it has all of it
  const whole = lib.locator('[data-slot="library-open"] .text-destructive'); await whole.waitFor();
  assert.ok(await whole.evaluate((el) => { const r = el.getBoundingClientRect(), b = el.parentElement.getBoundingClientRect(); return getComputedStyle(el).whiteSpace !== 'nowrap' && r.left >= b.left && r.right <= b.right; }), 'the reason is cut off');
  await fits(); await shot('failed');
  const worn = [];
  for (const id of ['projects', 'schedules', 'macros', 'skills']) { await press(tab(id)); await page.mouse.move(1, 1); await page.waitForTimeout(400); await settled(); worn.push(await tab(id).evaluate((el) => { const s = getComputedStyle(el); return s.color + ' ' + s.backgroundColor; })); } // 400 ms: the fade's own time, and more
  assert.equal(new Set(worn).size, 1, 'the open tab differs: ' + worn.join(' | '));
  assert.deepEqual(errors, []);
});
