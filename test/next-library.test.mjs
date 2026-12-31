// The Library page on /next, over a daemon kept in this file: what each tab lists, that every item opens in three presses or
// fewer by mouse, keyboard and touch, that a change shows on the project's page and back, and that a damaged macros file, a slow
// read or a machine that is away holds up nothing else. The daemon's own half is in schedules and delegate-schedule tests.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { openDist, waitFor } from './next-live-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { MACHINES_STORAGE_KEY } from '../apps/web/src/next/machines.mjs';
import { nextClock } from '../apps/server/schedules.mjs';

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
  // What P9 remembers, as the daemon answers it (chat.mjs memorySetting, ideas, projectMemory).
  memory: { learn: 'on', text: '', max: 32000, notes: true, lines: ['[P9: rules ... ]'], rules: [
    { key: 'r1', project: 'every', words: 'Show me a picture before you say it is done', topic: 'pictures', chats: 4, said: T0, edited: false, from: [{ id: CHAT, title: 'Plant the beds' }] },
    { key: 'r2', project: GARDEN, words: 'Give planting dates by week, not by day', topic: 'dates', chats: 3, said: T0, edited: false, from: [] }] },
  lines: [
    { id: 'i1', kind: 'idea', project: GARDEN, words: 'A frost alarm on the phone', topic: 'frost alarm', checked: true, said: T0, sent: [], from: { id: CHAT, title: 'Plant the beds' } },
    { id: 'i2', kind: 'idea', project: null, words: 'Sell spare seedlings', topic: 'Sell spare seedlings', checked: true, said: T0, sent: [], from: null },
    { id: 'd1', kind: 'decision', project: GARDEN, words: 'Tomatoes go on the south wall', topic: 'tomatoes', checked: true, said: T0, from: { id: CHAT, title: 'Plant the beds' } },
    { id: 'd2', kind: 'decision', project: GARDEN, words: 'Water comes from the rain barrel', topic: 'water', checked: false, said: T0, from: null }],
  asked: [],
});
// The daemon: an answer for each call of the routes the app and the phone share; anything else is left open.
async function answer(w, method, url, body) {
  const { pathname: at, searchParams: q } = new URL(url, 'http://x'), ok = (b) => ({ status: 200, body: b }), no = (status, error) => ({ status, body: { error } });
  if (w.down) return no(503, 'daemon-unavailable');
  (w.seen ??= []).push([method, at, body]);
  // unsure: a change to such a path is made, but its answer is lost, however often it is asked for.
  if (method !== 'GET' && w.unsure?.test(at)) { await answer({ ...w, unsure: null, seen: [], asked: [] }, method, url, body); return no(409, 'outcome-unknown'); }
  if (method !== 'GET') w.asked.push([method, at, body]);
  if (w.old && at === '/machine') return no(404, 'not-found');
  let m;
  if (at === '/machine' || at === '/identity') return ok({ id: w.id ?? 'desk', name: w.name ?? 'Desk', protocol: 1 });
  if (at === '/chat' && method === 'POST') { const c = { ...w.chats[0], id: uid(11 + w.chats.length), title: 'New chat', folder: '/w/garden', ...body, created: Date.now(), used: Date.now() }; w.chats.push(c); return { status: 201, body: { conversation: c.id } }; }
  if (at === '/start-defaults') return ok({});
  if (at === '/chat' && method === 'GET') return ok({ conversations: w.chats, lists: {} });
  // A live poll is held open; with health to tell, the first one a page makes is answered (cursor 9), as the daemon does.
  if (at === '/chat/events') return q.has('only') || Number(q.get('wait')) < 2 || (w.health && q.get('after') !== '9') ? ok({ events: [], cursor: w.health && Number(q.get('wait')) ? 9 : 8, ...(w.health && { health: w.health }) }) : new Promise((done) => { w.tell = (...events) => done(ok({ events, cursor: 9 })); });
  if (at === '/agents') return ok({ agents: [{ id: 'claude', name: 'Claude', modes: [{ name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }, ...(w.agents ?? [])] });
  if (at === '/projects') { await w.listed; return ok({ projects: w.projects }); } // listed: a promise that holds the list back
  if (at === '/work-memory') {
    const { memory } = w, rule = memory.rules.find((x) => x.key === body?.rule);
    if (body?.words && w.refuse) return no(400, w.refuse);
    if (body?.learn && !['on', 'mine', 'off'].includes(body.learn)) return no(400, 'request-refused');
    if (body?.learn) memory.learn = body.learn; else if (body?.text !== undefined) memory.text = body.text;
    else if (body?.words) Object.assign(rule, { words: body.words, edited: true });
    else if (rule) { if (body.mine) { const p = w.projects.find((x) => x.id === rule.project); if (p) p.instructions = rule.words; else memory.text = [memory.text, rule.words].filter(Boolean).join('\n'); } memory.rules = memory.rules.filter((x) => x !== rule); }
    return ok(structuredClone(memory));
  }
  if ((m = /^\/chat\/([^/]+)\/delete$/.exec(at))) { w.chats = w.chats.filter((c) => c.id !== m[1]); return ok({}); }
  if (/^\/chat\/[^/]+\/quick-note$/.test(at)) return ok({ text: '', rev: 0 });
  if (at === '/chat-notes') { if (body) w.memory.notes = body.on; return ok({ on: w.memory.notes, text: 'Keep {file}', shipped: 'Keep {file}', changed: false, lines: ['[P9: notes]'], max: 8000 }); }
  if (at === '/work-memory/ideas') return ok({ on: true, ideas: w.lines.filter((x) => x.kind === 'idea') });
  if (at === '/work-memory/lines') {
    if (body.idea) w.lines.push({ id: 'i' + w.lines.length, kind: 'idea', project: body.project, words: body.idea, topic: body.idea, checked: true, said: T0, sent: [], from: null });
    else if (body.chat) { const x = w.lines.find((l) => l.id === body.line); x.sent = [{ id: body.chat, title: body.title, at: T0 + w.asked.length, here: true }, ...x.sent.filter((c) => ![body.chat, body.was].includes(c.id))]; }
    else if (body.words) Object.assign(w.lines.find((x) => x.id === body.line), { words: body.words, edited: true, checked: true, ...(body.project !== undefined && { project: body.project }) });
    else w.lines = w.lines.filter((x) => x.id !== body.line);
    return ok({});
  }
  if ((m = /^\/projects\/([^/]+)\/memory$/.exec(at))) { const of = (kind) => w.lines.filter((x) => x.kind === kind && x.project === m[1]); return ok({ on: true, decisions: of('decision'), ideas: of('idea') }); }
  if (at === '/start-defaults') return ok({}); // read before a new chat is made
  if (at === '/chat' && method === 'POST') { const made = { id: uid(900), provider: 'claude', title: 'New chat', folder: '/w/garden', project: body.project ?? null, created: T0, used: T0, state: 'idle' }; w.chats.push(made); return { status: 201, body: { conversation: made.id } }; }
  if (at === '/jobs' && method === 'GET') return ok({ jobs: w.jobs });
  if (at === '/jobs') { const j = w.jobs.find((x) => x.id === body.id); if (j) Object.assign(j, body, body.script && { script: { ...j.script, ...body.script, approved: true }, fail: undefined }); return ok(j ?? {}); }
  if (at === '/schedules') return ok({ schedules: w.prompts });
  if (at === '/schedules/remove') { // as the daemon: checked again here
    if (w.tooOld) return no(404, 'not-found');
    if (w.once === false) return no(500, 'storage-unavailable');
    if (w.once) w.once = false; // the next one fails
    const shut = new Set(w.chats.filter((c) => c.archived).map((c) => c.id)), gone = w.prompts.filter((x) => body.ids.includes(x.id) && shut.has(x.home) && shut.has(x.chat));
    w.prompts = w.prompts.filter((x) => !gone.includes(x)); return ok({ action: 'removed', removed: gone.map((x) => x.id) });
  }
  if ((m = /^\/jobs\/([^/]+)\/runs$/.exec(at))) return ok(w.detail[m[1]]);
  if ((m = /^\/jobs\/([^/]+)\/stop$/.exec(at))) { const j = w.jobs.find((x) => x.id === m[1]); j.last = w.detail[m[1]].runs[0] = { ...j.last, state: 'stopped', why: 'stop', ended: Date.now() }; return ok({ action: 'stopped' }); }
  if ((m = /^\/jobs\/(.+)$/.exec(at))) { w.jobs = w.jobs.filter((x) => x.id !== m[1]); return ok({}); }
  if ((m = /^\/schedules\/(.+)\/run$/.exec(at))) return w.refuse ? no(409, w.refuse) : ok({ action: 'sent', id: m[1] });
  if ((m = /^\/chat\/(.+)\/schedules$/.exec(at))) { if (method === 'GET') return ok({ schedules: w.prompts.filter((x) => x.home === m[1]) }); Object.assign(w.prompts.find((x) => x.id === body.id) ?? {}, body); return ok({}); }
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
  if ((m = /^\/projects\/([^/]+)(\/delete)?$/.exec(at))) { const p = w.projects.find((x) => x.id === m[1]); if (!p) return no(404, 'unknown-project'); if (m[2] || method === 'DELETE') { w.projects.splice(w.projects.indexOf(p), 1); return ok({ moved: [] }); } if (method !== 'GET') Object.assign(p, body); return ok({ project: p }); }
  return new Promise(() => {});
}
const routes = chatRoutes(['claude', 'codex']);
const viaApp = (w) => async (action, { op, ...payload } = {}) => { const r = routes[action]?.(payload); return r ? answer(w, r[0], r[1], r[2]) : { status: 400, body: { error: 'request-refused' } }; };

// The page's clock goes on second by second, so a machine that does not answer gets each of its tries.
const silent = async (page, seconds) => { for (let i = 0; i < seconds; i++) { await page.clock.runFor(1000); await page.waitForTimeout(30); } };
async function open(t, { w = world(), peer, phone = false, clock = false } = {}) {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: phone });
  page.setDefaultTimeout(10000);
  if (clock) await page.clock.install();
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

// It measures time, so no other page of this file runs beside it.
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

// Two pages at once, each with a browser and a stand-in daemon of its own.
describe('/next Library', { concurrency: 2 }, () => {
test('/next Library: the tabs, a row and its form work from the keyboard, and the command search opens the page', { timeout: 90000 }, async (t) => {
  const { page, lib, tab, row, errors } = await open(t);
  const on = (l) => waitFor(() => l.evaluate((el) => el === document.activeElement), 'the focus');
  await page.keyboard.press('Control+k');
  await page.getByRole('dialog').locator('input').fill('library'); await page.locator('[data-slot="command-item"]', { hasText: 'Library' }).first().waitFor();
  await page.keyboard.press('Enter'); await lib.waitFor();
  await tab('projects').focus(); await page.keyboard.press('ArrowRight'); await on(tab('schedules'));
  await page.keyboard.press('End'); await on(tab('rules')); await page.keyboard.press('ArrowRight'); await on(tab('projects'));
  for (let n = 0; n < 4; n += 1) await page.keyboard.press('ArrowLeft'); await on(tab('macros'));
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

test('/next Library: a machine that is away says so, and the others work', { timeout: 90000 }, async (t) => {
  const peer = { ...world(), id: 'rig', name: 'Rig', projects: [project(uid(50), 'Barn')], chats: [], jobs: [], prompts: [], macros: { [uid(50)]: [macro(uid(51), 'Feed')] }, skills: {} };
  const { page, lib, tab, row, opener, errors, shot } = await open(t, { peer, clock: true });
  await opener.click(); await tab('macros').click(); await row('Feed').waitFor(); await row('Water timer').waitFor();
  peer.down = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); // the page is looked at again, so Rig is asked at once
  await lib.locator('[data-slot="library-say"]').getByText('Connecting to Rig…', { exact: true }).waitFor();
  assert.equal(await lib.getByText(/can't be reached/).count(), 0, 'not said before its 30 s');
  // The page itself notes when the line first came, by its own clock.
  await page.evaluate(() => { const from = Date.now(), look = () => { if (!window.__lost && [...document.querySelectorAll('[data-slot="library-say"]')].some((e) => /Rig can't be reached/.test(e.textContent))) window.__lost = Date.now() - from; };
    new MutationObserver(look).observe(document.body, { childList: true, subtree: true, characterData: true }); });
  let after = null; for (let s = 0; s < 60 && !after; s++) { await silent(page, 1); after = await page.evaluate(() => window.__lost ?? null); }
  assert.ok(after > 27000, `said after its 30 s: ${after} ms`); await shot('away');
  assert.equal(await page.getByRole('button', { name: 'Edit: Water timer', exact: true }).isDisabled(), false);
  // The row goes a moment later, so whether it is there and whether its button is off are read in one go.
  assert.deepEqual(await page.getByRole('button', { name: 'Edit: Feed', exact: true }).evaluateAll((all) => all.filter((b) => !b.disabled).length), 0, 'a row of a machine that is away can be changed');
  // Once its store is stopped its projects are no longer listed; the line stays on every tab until it answers.
  await row('Feed').waitFor({ state: 'detached', timeout: 20000 }); await shot('away-later');
  const said = lib.locator('[data-slot="library-say"]').getByText("Rig can't be reached. What it keeps is not shown.", { exact: true });
  const missing = [];
  for (const id of ['macros', 'projects', 'schedules', 'skills', 'ideas', 'rules']) { await tab(id).click(); await said.waitFor({ timeout: 3000 }).catch(() => missing.push(id)); }
  assert.deepEqual(missing, [], 'tabs that do not say it');
  await tab('macros').click(); peer.down = false;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await row('Feed').waitFor({ timeout: 30000 }); await said.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

// Rig with one project, Barn, and its page open. here: what this computer's own P9 was asked about Barn.
const barnPage = async (t) => {
  const BARN = uid(50), LEAD = uid(80), w = world(), care = { name: 'coop-care', description: 'Care for the coop', on: false };
  const peer = { ...world(), id: 'rig', name: 'Rig', chats: [], prompts: [], macros: { [BARN]: [macro(uid(51), 'Feed')] }, skills: { [BARN]: [care] },
    projects: [{ ...project(BARN, 'Barn'), about: 'Hens', instructions: 'Lock the door.', files: [{ name: 'plan.txt', size: 3 }], github: { repo: 'x/y', folder: '/w/barn' }, sprint: { source: '', setup: '' }, sprints: [{ lead: LEAD, title: 'Ship it', prep: true, chats: [] }], skills: [care] }],
    jobs: [{ id: uid(52), text: 'Barn digest', paused: false, nextRun: soon(3), everyMinutes: 1440, start: { provider: 'claude', project: BARN, mode: 'Ask' } }],
    lines: [{ id: 'b1', kind: 'idea', project: BARN, words: 'Paint it red', topic: 'paint', checked: true, said: T0, sent: [], from: null }] };
  const o = await open(t, { w, peer, clock: true }), { page } = o, at = page.locator('[data-slot="project-page"]');
  page.on('dialog', (d) => d.accept());
  await o.opener.click(); await page.getByRole('button', { name: 'Open page: Barn', exact: true }).click();
  const feed = page.locator('[data-slot="project-macros"] [data-slot="library-row"]').filter({ hasText: 'Feed' }); await feed.waitFor(); await at.getByText('coop-care').first().waitFor();
  const look = () => page.evaluate(() => { document.dispatchEvent(new Event('visibilitychange')); window.dispatchEvent(new Event('focus')); });
  return { ...o, w, peer, feed, at, look, button: (name) => at.getByRole('button', { name, exact: true }), here: () => w.seen.filter((x) => JSON.stringify(x).includes(BARN)), line: at.locator('[data-slot="project-away"]'),
    lose: async () => { peer.down = true; await look(); await silent(page, 45); await look(); await silent(page, 5); }, // 30 s until it is said, then its store is stopped
    unlink: async () => {
      await page.getByRole('button', { name: 'Settings', exact: true }).first().click(); await page.getByRole('button', { name: 'Remote Connect' }).click();
      const gone = page.getByRole('button', { name: /(Remove|Unlink) machine Rig/ }); await gone.click(); await gone.waitFor({ state: 'detached' }); await page.keyboard.press('Escape'); await look(); await silent(page, 3);
    },
    // What can still be pressed or typed in on the page.
    on: () => at.locator('button, input, textarea').evaluateAll((all) => all.filter((x) => !x.matches(':disabled') && x.getAttribute('aria-disabled') !== 'true').map((x) => x.getAttribute('aria-label') || x.textContent.trim() || x.labels?.[0]?.textContent.trim())) };
};
const BOXES = ['Project name', 'What it is about', 'Label for Needs me', 'Instructions', 'Clone from', 'Setup command', 'Skill folder'];
const LISTS = ['decisions', 'pageIdeas', 'schedules', 'macros'], ADDS = ['Add idea', 'New job', 'New macro', 'New chat', 'Add files', 'New sprint', 'Delete project…'];
const GONE = "Rig can't be reached. What was last read stays here. Nothing can be saved until its machine is back.";

test("/next project page: when its machine goes away it says so once, keeps what it had and what was typed, and is off; nothing is asked of this computer; all of it works again when it is back", { timeout: 90000 }, async (t) => {
  const { page, peer, feed, at, line, button, here, lose, look, on, errors, shot } = await barnPage(t), words = at.getByRole('textbox', { name: 'Instructions' });
  await button('Edit').click(); await words.waitFor(); peer.down = true; await words.fill('Lock both doors.');
  await lose(); await shot('away-page'); await at.locator('[data-slot="project-macros"]').scrollIntoViewIfNeeded(); await shot('away-page-lists');
  assert.equal(await line.textContent(), GONE);
  assert.equal(await at.getByText(/can't be reached|Connecting to/).count(), 1, 'it is said more than once');
  assert.equal(await feed.count(), 1, 'the macros it had are gone'); assert.equal(await at.getByText('plan.txt').count(), 1);
  // A row opens to be read. The boxes stay, with the Save of the one being edited and of the sprint settings: it says why it can't.
  assert.deepEqual((await on()).filter((x) => !['Done', 'Save', ...BOXES].includes(x) && !/^(Feed|Barn digest|Paint it red)/.test(x)), [], 'these can still be pressed');
  assert.equal(await at.getByRole('button', { name: 'Browse…' }).count(), 0); assert.equal(await at.getByText(/None yet|No chats yet|Nothing scheduled/).count(), 0, 'a list says it is empty');
  assert.equal(await words.inputValue(), 'Lock both doors.');
  peer.macros[uid(50)][0].name = 'Feed the hens'; peer.down = false; await look();
  for (let s = 0; s < 40 && !(await feed.filter({ hasText: 'Feed the hens' }).count()); s++) await silent(page, 1);
  assert.equal(await feed.filter({ hasText: 'Feed the hens' }).count(), 1, 'the lists are not read again'); await silent(page, 2);
  assert.equal(await line.count(), 0, 'it still says it');
  for (const name of ADDS) assert.equal(await button(name).isDisabled(), false, name + ' is still off');
  assert.equal(await words.inputValue(), 'Lock both doors.'); await button('Save').first().click();
  await waitFor(() => peer.projects[0].instructions === 'Lock both doors.', 'the words reach Rig');
  assert.deepEqual(here(), [], 'this computer was asked about it');
  assert.deepEqual(errors, []);
});

test("/next project page: a linked machine's project offers no folder picker, since it would show this computer's folders, and says where to choose one; one of this computer still does", { timeout: 90000 }, async (t) => {
  const { page, peer, w, at, button, here, shot, errors } = await barnPage(t), there = at.getByText("To choose a folder, open this project in P9 on Rig. Its folders can't be shown here.", { exact: true });
  await button('Unlink').waitFor(); assert.equal(await button('Unlink').isDisabled(), false, 'taking the checkout away needs no picker');
  assert.equal(await at.getByRole('button', { name: /checkout…$|Browse…|Locate…/ }).count(), 0); assert.equal(await there.count(), 1); await there.scrollIntoViewIfNeeded(); await shot('far-checkout');
  // Its folder is gone on Rig.
  Object.assign(peer.projects[0], { found: false, github: null, work: { kind: 'folder', folder: 'barn' } }); w.projects[0].work = { kind: 'folder', folder: 'garden' }; w.projects[0].found = false;
  const open = async (name) => { await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Library', exact: true }).first().click(); await page.getByRole('button', { name: 'Open page: ' + name, exact: true }).click(); await at.getByText('Folder not found').waitFor(); };
  await open('Barn'); assert.equal(await at.getByRole('button', { name: /checkout…$|Locate…/ }).count(), 0); assert.equal(await there.count(), 1, 'said once'); await shot('far-folder');
  await open('Garden'); await button('Locate…').waitFor(); await button('Link GitHub checkout…').waitFor(); assert.equal(await at.getByText(/open this project in P9 on/).count(), 0);
  assert.deepEqual(here(), []); assert.deepEqual(errors, []);
});

test("/next: with a linked machine's chat open, the Workspace card and New project open no picker of this computer's folders, and say where to choose one; with one of this computer they do", { timeout: 90000 }, async (t) => {
  const far = { id: uid(60), provider: 'claude', title: 'Count the hens', folder: '/w', project: null, created: T0, used: T0, state: 'idle' }, set = { ...far, id: uid(62), title: 'Paint the barn', repo: 'barn' }, own = { ...far, id: uid(61), title: 'Mend the gate' };
  const w = world(); w.chats.push(own); const { page, errors, shot } = await open(t, { w, peer: { ...world(), id: 'rig', name: 'Rig', chats: [far, set] } });
  await page.evaluate(() => { window.p9.mission = async () => ({ status: 200, body: { folders: [] } }); }); // this computer's folders, for its picker
  const walk = page.locator('[data-slot="remote-folders"]'), dialog = page.locator('[data-slot="new-project"]');
  const card = async (title) => { await page.locator('[data-slot="sidebar-thread"]', { hasText: title }).first().click(); await page.getByRole('button', { name: 'Show in this card' }).click(); return page.getByRole('menuitem', { name: /git repository/i }).first(); };
  const make = async () => { await page.keyboard.press('Escape'); await page.locator('[data-slot="project-switcher-trigger"]').click(); await page.locator('[data-slot="project-switcher-popover"]').getByText(/^(New|Add) project/).click(); await dialog.waitFor(); };
  const item = await card('Count the hens'); assert.equal(await item.getAttribute('aria-disabled'), 'true', 'no picker for Rig');
  assert.equal(await item.textContent(), 'Different git repository folder: choose it in P9 on Rig.'); await shot('far-card');
  await page.keyboard.press('Escape'); const other = await card('Paint the barn'); assert.deepEqual([await other.textContent(), await other.getAttribute('aria-disabled')], ['Git repository: barn. Change it in P9 on Rig.', 'true']);
  await make(); assert.equal(await dialog.getByRole('radio', { name: 'In a folder I already have' }).count(), 0);
  await dialog.getByRole('radio', { name: 'In a new folder somewhere else' }).click(); assert.equal(await dialog.getByRole('button', { name: /Browse…|Change parent…/ }).count(), 0);
  await dialog.getByText("The project is made on Rig, where the open chat is. To choose a folder, make it in P9 on Rig. Its folders can't be shown here.", { exact: true }).waitFor(); await dialog.getByText('P9 makes the folder in the workspace on Rig.', { exact: true }).waitFor(); await shot('far-new-project');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await (await card('Mend the gate')).click(); await walk.waitFor(); await page.keyboard.press('Escape'); await walk.waitFor({ state: 'detached' });
  await make(); await dialog.getByRole('radio', { name: 'In a folder I already have' }).click(); await dialog.getByRole('button', { name: 'Browse…' }).click(); await walk.waitFor();
  await walk.getByRole('button', { name: 'Cancel' }).click(); await dialog.getByRole('radio', { name: 'In a new folder somewhere else' }).click(); await dialog.getByRole('button', { name: 'Change parent…' }).click(); await walk.waitFor();
  assert.deepEqual(errors, []);
});

for (const [what, place, pick] of [['folder', 'In a folder I already have', 'Browse…'], ['parent', 'In a new folder somewhere else', 'Change parent…']]) test(`/next New project: a ${what} picked for this computer is not sent to a linked machine whose chat is opened behind the window`, { timeout: 90000 }, async (t) => {
  const far = { id: uid(60), provider: 'claude', title: 'Count the hens', folder: '/w', project: null, created: T0, used: T0, state: 'idle' }, own = { ...far, id: uid(61), title: 'Mend the gate' };
  const w = world(); w.chats.push(own); const peer = { ...world(), id: 'rig', name: 'Rig', chats: [far] }, { page, errors } = await open(t, { w, peer });
  await page.evaluate(() => { window.p9.mission = async () => ({ status: 200, body: { workspace: '/w', path: '/w/orchard', parent: '/w', dirs: [] } }); });
  const dialog = page.locator('[data-slot="new-project"]'), walk = page.locator('[data-slot="remote-folders"]');
  for (const title of ['Count the hens', 'Mend the gate']) { const row = page.locator('[data-slot="sidebar-thread"]', { hasText: title }).first(); await row.click(); await page.waitForTimeout(300); }
  await page.locator('[data-slot="project-switcher-trigger"]').click(); await page.locator('[data-slot="project-switcher-popover"]').getByText(/^(New|Add) project/).click(); await dialog.waitFor();
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Plum jam'); await dialog.getByRole('radio', { name: place }).click(); await dialog.getByRole('button', { name: pick }).click();
  await walk.getByRole('button', { name: 'Select', exact: true }).click(); await walk.waitFor({ state: 'detached' }); await dialog.getByText(/orchard/).waitFor();
  await page.keyboard.press('Control+Tab'); await dialog.getByText(/^The project is made on Rig,/).waitFor();
  assert.equal(await dialog.getByText(/orchard/).count(), 0, 'the folder is no longer shown'); assert.equal(await dialog.getByRole('radio', { checked: true }).getAttribute('aria-label'), what === 'folder' ? 'In P9' : place);
  await dialog.getByRole('button', { name: 'Create project' }).click(); const made = (x) => x.asked.filter(([m, at]) => m === 'POST' && at === '/projects').map(([, , b]) => b.work);
  await waitFor(() => made(peer).length, 'the project is made on Rig');
  assert.deepEqual([made(peer), made(w)], [[what === 'folder' ? { kind: 'p9' } : { kind: 'new', parent: '', name: 'plum-jam' }], []]); assert.deepEqual(errors, []);
});

test("/next project page: when its machine is unlinked its rows go, it is off, and nothing about it is asked of this computer or sent there", { timeout: 90000 }, async (t) => {
  const { feed, line, here, unlink, on, errors, shot } = await barnPage(t);
  await unlink(); await feed.waitFor({ state: 'detached' }); await shot('unlinked-page');
  assert.equal(await line.textContent(), 'The machine this project is on is no longer linked. What was last read stays here. Nothing can be saved until its machine is back.');
  assert.deepEqual((await on()).filter((x) => !['Done', 'Save', ...BOXES].includes(x)), [], 'these can still be pressed');
  assert.deepEqual(here(), [], 'this computer was asked about it');
  assert.deepEqual(errors, []);
});

for (const how of ['silent', 'unlinked']) test(`/next project page: opened again while its machine is ${how} it says that, not that the project was deleted`, { timeout: 90000 }, async (t) => {
  const { page, lib, opener, peer, at, line, feed, here, lose, unlink, look, errors, shot } = await barnPage(t);
  await (how === 'silent' ? lose() : unlink());
  await opener.click(); await lib.getByRole('button', { name: 'Done' }).click(); await line.waitFor(); await silent(page, 2); await shot('again-' + how);
  assert.equal(await line.textContent(), how === 'silent' ? "Rig can't be reached." : 'The machine this project is on is no longer linked.');
  assert.equal(await at.getByText(/deleted|not found|Could not read/i).count(), 0);
  if (how === 'silent') { peer.down = false; await look(); for (let s = 0; s < 40 && !(await feed.count()); s++) await silent(page, 1); await feed.waitFor(); assert.equal(await line.count(), 0); }
  assert.deepEqual(here(), [], 'this computer was asked about it');
  assert.deepEqual(errors, []);
});

// Each window a project's page opens, opened before its machine goes away and used after. kept: where its words still are.
const by = (page, name) => page.getByRole('dialog').getByRole('button', { name, exact: true });
const WINDOWS = {
  'New job': { open: 'New job', type: (page) => page.locator('[data-slot="jobs"] textarea[name="text"]').fill('Count the eggs'), go: (page) => by(page, 'Add').click(), kept: ['[data-slot="jobs"] textarea[name="text"]', 'Count the eggs'], says: /^Not saved: this project's machine is away\./ },
  'Edit job': { open: 'Edit: Barn digest', type: (page) => page.locator('[data-slot="jobs"] textarea[name="text"]').fill('Count the eggs'), go: (page) => by(page, 'Save').click(), kept: ['[data-slot="jobs"] textarea[name="text"]', 'Count the eggs'], says: /^Not saved: this project's machine is away\./ },
  'Edit macro': { open: 'Edit: Feed', type: (page) => page.locator('input[name="name"]').fill('Feed two'), go: (page) => by(page, 'Save').click(), kept: ['input[name="name"]', 'Feed two'], says: /Rig can't be reached\.$/ },
  'Run macro in a new chat': { open: 'Run: Feed', go: (page) => by(page, 'New chat').click(), says: /^No chat was started\. Rig can't be reached\.$/ },
  'Send idea to a new chat': { open: 'Send to chat: Paint it red', go: (page) => page.getByRole('dialog').getByRole('button', { name: /^New chat/ }).click(), says: /^No chat was started\. Rig can't be reached\.$/ },
  'Add idea': { open: 'Add idea', type: (page) => page.getByRole('dialog').getByRole('textbox').first().fill('Sell the eggs'), go: async (page) => { assert.equal(await page.getByRole('dialog').getByRole('button', { name: 'Project of this idea' }).textContent(), 'Barn'); await by(page, 'Save').click(); }, kept: ['[role="dialog"] textarea', 'Sell the eggs'], says: /^Not saved: / },
  'New sprint': { open: 'New sprint', type: (page) => page.getByRole('textbox', { name: 'Sprint title' }).fill('Two'), go: (page) => by(page, 'Make it').click(), kept: ['[aria-label="Sprint title"]', 'Two'], says: /^Rig can't be reached\.$/ },
  'Delete project': { open: 'Delete project…', go: (page) => by(page, 'Delete project').click(), kept: ['[role="dialog"] [role="alert"]', null], says: /^Not deleted: Rig can't be reached\.$/ },
};
for (const [name, x] of Object.entries(WINDOWS)) test(`/next project page: a window opened before its machine went away sends nothing to this computer, says why and keeps its words: ${name}`, { timeout: 90000 }, async (t) => {
  const { page, button, here, lose, errors, shot } = await barnPage(t);
  await button(x.open).click(); await page.getByRole('dialog').first().waitFor(); await x.type?.(page);
  await lose(); await x.go(page); await page.getByText(x.says).first().waitFor();
  if (x.kept?.[1]) assert.equal(await page.locator(x.kept[0]).inputValue(), x.kept[1]); else if (x.kept) assert.equal(await page.locator(x.kept[0]).textContent(), "Not deleted: Rig can't be reached.", 'the window closed, or does not say it');
  await shot('window-' + name.replace(/ /g, '-'));
  await silent(page, 3); assert.deepEqual(here(), [], 'this computer was asked');
  assert.deepEqual(errors, []);
});

// Typing goes on through a silence of the project's own P9, however long: no box goes off, and what is not saved says so.
// The first letters come before it, the next in it, the last after it (45 s: in it still, and saved once it is back).
for (const phone of [false, true]) for (const secs of [1, 6, 45]) test(`/next project page: each box keeps the cursor and every letter through a silence of ${secs} s, by ${phone ? 'touch' : 'mouse'}`, { timeout: 120000 }, async (t) => {
  const w = world(), clock = secs === 45; Object.assign(w.projects[0], { about: 'Beds', instructions: 'Water early.', github: { repo: 'x/y', folder: '/w/garden' }, needsLabel: 'mine' });
  const { page, press, opener, errors, shot } = await open(t, { w, phone, clock }), at = page.locator('[data-slot="project-page"]'), wait = (s) => (clock ? silent(page, s) : page.waitForTimeout(s * 1000));
  await press(opener); await press(page.getByRole('button', { name: 'Open page: Garden', exact: true })); await at.locator('[data-slot="project-macros"]').waitFor();
  // The four lists are left out: their buttons go off in a short silence too, and each list says Connecting to….
  const off = () => at.locator('button, input, textarea').evaluateAll((all) => all.filter((x) => x.matches(':disabled') && !x.closest('[data-slot="project-items"]')).filter((x) => x.textContent.trim() !== 'Add skill').map((x) => x.getAttribute('aria-label') || x.textContent.trim()));
  assert.deepEqual(await off(), [], 'a page whose machine answers has something off');
  for (const [name, key] of [['Project name', 'name'], ['What it is about', 'about'], ['Label for Needs me', 'needsLabel'], ['Instructions', 'instructions']]) {
    if (key === 'instructions') await press(at.getByRole('button', { name: 'Edit', exact: true }).first());
    const box = at.getByRole('textbox', { name, exact: true }), was = w.projects[0][key]; await press(box); await page.keyboard.press('End');
    const type = async (text) => { for (const c of text) { await page.keyboard.type(c); await page.waitForTimeout(20); assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), name, name + ': the cursor left the box'); } };
    await type(' one two'); w.down = true; w.tell?.(); await type(' three'); // the open poll ends, and the next is not answered
    await wait(secs / 2); await type(' four'); await wait(secs / 2 + (clock ? 6 : 0));
    if (!clock) { assert.equal(await at.locator('[data-slot="project-away"]').count(), 0, 'a short silence is said at the top'); w.down = false; }
    await type(' five'); assert.equal(await box.inputValue(), was + ' one two three four five', name);
    if (clock) {
      // A phone cannot tell its P9 from its own network, so it only says Reconnecting, and a press is refused in words.
      assert.equal(await at.locator('[data-slot="project-away"]').count(), phone ? 0 : 1); assert.equal((await off()).includes('New chat'), !phone, 'the actions');
      if (key === 'instructions') await press(at.getByRole('button', { name: 'Save', exact: true }).first()); else await box.press('Enter');
      await silent(page, 3); await at.getByText(/^Not saved: /).first().waitFor(); assert.equal(await box.inputValue(), was + ' one two three four five', name + ': the words stay');
      if (key === 'name') await shot('typed-while-away');
      w.down = false; await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); for (let s = 0; s < 40 && await at.locator('[data-slot="project-away"]').count(); s++) await silent(page, 1);
      assert.equal(await box.inputValue(), was + ' one two three four five', name + ': the words went when it came back');
    }
    if (key === 'instructions') await press(at.getByRole('button', { name: 'Save', exact: true }).first()); else { await press(box); await box.press('Enter'); }
    for (let s = 0; s < 40 && w.projects[0][key] !== was + ' one two three four five'; s++) await wait(clock ? 1 : 0.25);
    assert.equal(w.projects[0][key], was + ' one two three four five', name + ': saved');
  }
  assert.deepEqual(errors, []);
});

test("/next project page: long instructions unfold while its machine is away, and a skill's path typed there is refused and stays", { timeout: 90000 }, async (t) => {
  const { at, opener, peer, page, lose, errors } = await barnPage(t); peer.projects[0].instructions = 'a\nb\nc\nd\ne\nf';
  await at.getByRole('button', { name: 'Done', exact: true }).click(); await opener.click(); await page.getByRole('button', { name: 'Open page: Barn', exact: true }).click(); await at.getByRole('button', { name: 'Show 3 more lines' }).waitFor();
  await lose(); await at.getByRole('button', { name: 'Show 3 more lines' }).click(); await at.getByText(/a\s+b\s+c\s+d\s+e\s+f/).waitFor();
  const path = at.getByRole('textbox', { name: 'Skill folder' }); await path.fill('/w/coop'); await path.press('Enter'); await at.getByText("Not added: Rig can't be reached.", { exact: true }).waitFor(); assert.equal(await path.inputValue(), '/w/coop');
  assert.deepEqual(errors, []);
});

for (const linked of [false, true]) test(`/next Library: a job whose project was deleted says that, not that a machine is away, and is saved with another project picked, ${linked ? 'two machines' : 'one machine'}`, { timeout: 90000 }, async (t) => {
  const w = world(); w.jobs[0].start.project = uid(99); const { page, opener, tab, errors, shot } = await open(t, { w, ...(linked && { peer: { ...world(), id: 'rig', name: 'Rig', projects: [project(uid(50), 'Barn')], chats: [], prompts: [], jobs: [], lines: [], macros: {}, skills: {} } }) });
  await opener.click(); await tab('schedules').click(); await page.getByRole('button', { name: 'Edit: Morning digest', exact: true }).click();
  const form = page.locator('[data-slot="jobs"]'); await form.getByText('This project is no longer there. Pick another one.', { exact: true }).waitFor(); assert.equal(await form.getByText(/away/).count(), 0); await shot('job-project-gone');
  await form.locator('textarea[name="text"]').fill('Evening digest'); await form.getByRole('button', { name: 'Save', exact: true }).click(); await form.getByText('Not saved: pick another project first.', { exact: true }).waitFor();
  assert.deepEqual([w.jobs[0].text, w.asked.filter(([, at]) => at === '/jobs')], ['Morning digest', []], 'it was sent with the deleted project');
  await form.getByRole('button', { name: 'Project', exact: true }).click(); await page.getByRole('menuitemradio', { name: /^Kitchen/ }).or(page.getByRole('option', { name: /^Kitchen/ })).first().click();
  await form.getByRole('button', { name: 'Save', exact: true }).click(); await form.waitFor({ state: 'detached' });
  assert.deepEqual([w.jobs[0].text, w.jobs[0].start.project], ['Evening digest', KITCHEN]); assert.deepEqual(errors, []);
});

for (const linked of [false, true]) test(`/next Library: a job whose deleted project was the only one on its machine asks for a project, and does not say a machine is away, ${linked ? 'two machines' : 'one machine'}`, { timeout: 90000 }, async (t) => {
  const w = world(); w.projects = []; const { page, opener, tab, errors, shot } = await open(t, { w, ...(linked && { peer: { ...world(), id: 'rig', name: 'Rig', projects: [project(uid(50), 'Barn')], chats: [], prompts: [], jobs: [], lines: [], macros: {}, skills: {} } }) });
  await opener.click(); await tab('schedules').click(); await page.getByRole('button', { name: 'Edit: Morning digest', exact: true }).click();
  const form = page.locator('[data-slot="jobs"]'); await form.locator('textarea[name="text"]').waitFor(); await shot('job-no-project');
  assert.deepEqual(await form.getByRole('status').allTextContents(), ['Add a project first: each run starts its chat in one.']); assert.equal(await form.getByText(/away|no longer there/).count(), 0);
  assert.deepEqual(errors, []);
});

test('/next project page: a job window open while its machine is lost and comes back does not say the project is gone before the machine has listed its projects', { timeout: 90000 }, async (t) => {
  const { page, peer, button, lose, look, errors } = await barnPage(t), form = page.locator('[data-slot="jobs"]'); let list;
  await button('Edit: Barn digest').click(); await form.waitFor(); await lose(); await form.getByText("This project's machine is away. The job can be saved once it is back.", { exact: true }).waitFor();
  peer.listed = new Promise((done) => { list = done; }); peer.seen = []; peer.down = false; await look();
  for (let s = 0; s < 40; s++) { await silent(page, 1); assert.equal(await form.getByText('This project is no longer there.').count(), 0, 'it says the project is gone'); if (peer.seen.some(([, at]) => at === '/projects') && s > 20) break; }
  assert.ok(peer.seen.some(([, at]) => at === '/projects'), 'the machine did not come back');
  list(); for (let s = 0; s < 20 && await form.getByText(/away/).count(); s++) await silent(page, 1);
  assert.equal(await form.getByText(/away|no longer there/).count(), 0); assert.deepEqual(errors, []);
});

test('/next project page: a change whose answer is lost says it may still go through, and a delete pressed again after it is taken as deleted', { timeout: 120000 }, async (t) => {
  const { w, page, opener, errors, shot } = await open(t, { clock: true }), at = page.locator('[data-slot="project-page"]'), UNSURE = 'No answer yet: it may still go through.';
  const lost = async (where) => { const line = where.getByText(UNSURE, { exact: true }).first(); for (let s = 0; s < 100 && !(await line.count()); s++) await silent(page, 1); assert.equal(await line.count(), 1, 'it does not say it'); assert.deepEqual(await page.getByText(/: outcome-unknown|Not saved|Not added|Not deleted/).allTextContents(), []); };
  await opener.click(); await page.getByRole('button', { name: 'Open page: Garden', exact: true }).click(); const name = at.getByRole('textbox', { name: 'Project name', exact: true }); await name.waitFor();
  w.unsure = /^\/projects\/[0-9a-f-]{36}(\/delete)?$/; await name.fill('Garden two'); await name.press('Enter'); await lost(at); assert.equal(w.projects[0].name, 'Garden two');
  await at.getByRole('button', { name: 'Delete project…', exact: true }).click(); const ask = page.getByRole('dialog'); await ask.getByRole('button', { name: 'Delete project', exact: true }).click(); await lost(ask); await shot('delete-unsure');
  assert.ok(!w.projects.some((p) => p.id === GARDEN)); w.unsure = null;
  await ask.getByRole('button', { name: 'Delete project', exact: true }).click(); await ask.waitFor({ state: 'detached' }); await at.getByText('Deleted.', { exact: true }).waitFor();
  assert.deepEqual(errors, []);
});

test('/next Library: a project that could not be archived says why in words', { timeout: 90000 }, async (t) => {
  const { w, page, opener, errors } = await open(t, { clock: true });
  await opener.click(); const press = page.getByRole('button', { name: 'Archive: Garden', exact: true }); await press.waitFor(); w.down = true; await press.click();
  const note = page.locator('[data-slot="row-note"]'); for (let s = 0; s < 100 && !(await note.count()); s++) await silent(page, 1);
  assert.match(await note.textContent(), /^That did not work: P9 did not answer\./); assert.deepEqual(errors, []);
});

test('/next project page: opened before the projects are listed it says Reading, not that the project is no longer listed', { timeout: 90000 }, async (t) => {
  const w = world(); let list; w.listed = new Promise((done) => { list = done; });
  const { page, errors } = await open(t, { w });
  await page.locator('button[title="Open this project\'s page"]').click();
  for (const name of LISTS) await page.locator(`[data-slot="project-${name}"]`).getByText('Reading…', { exact: true }).waitFor();
  assert.equal(await page.getByText('This project is no longer listed here.').count(), 0);
  list(); await page.locator('[data-slot="project-macros"]').getByText('Water timer', { exact: true }).waitFor();
  assert.equal(await page.locator('[data-slot="project-page"]').getByText('Reading…', { exact: true }).count(), 0);
  assert.equal(await page.locator('[data-slot="project-page"]').getByRole('button', { name: 'New macro', exact: true }).isDisabled(), false);
  assert.deepEqual(errors, []);
});

test('/next Library: a linked machine whose P9 is too old says that, not that it cannot be reached', { timeout: 90000 }, async (t) => {
  const { lib, tab, opener, errors, shot } = await open(t, { peer: { ...world(), id: 'rig', name: 'Rig', old: true } });
  await opener.click(); const say = lib.locator('[data-slot="library-say"]');
  for (const id of ['macros', 'projects', 'schedules', 'skills', 'ideas', 'rules']) { await tab(id).click(); await say.getByText('The P9 on Rig is too old. Update it. What it keeps is not shown.').waitFor(); assert.equal(await say.getByText(/can't be reached/).count(), 0, id); }
  await shot('too-old'); assert.deepEqual(errors, []);
});

test('/next machine menu: a linked machine that does not answer is Connecting… first, then Offline, and cannot be picked', { timeout: 90000 }, async (t) => {
  const peer = { ...world(), id: 'rig', name: 'Rig', projects: [], chats: [], jobs: [], prompts: [], macros: {}, skills: {} };
  const { page, errors } = await open(t, { peer, clock: true });
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click();
  const chip = page.locator('button[data-slot="machine-chip"]'), rig = page.getByRole('menuitemradio', { name: 'Rig' });
  await chip.click(); await rig.waitFor(); assert.equal(await rig.getAttribute('aria-disabled') === 'true', false);
  peer.down = true;
  await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
  await rig.filter({ hasText: 'Connecting…' }).waitFor();
  assert.equal(await rig.getAttribute('aria-disabled'), 'true');
  await silent(page, 25);
  assert.equal(await rig.filter({ hasText: 'Offline' }).count(), 0, 'not Offline before its 30 s');
  await silent(page, 25);
  await rig.filter({ hasText: 'Offline' }).waitFor();
  assert.equal(await rig.getAttribute('aria-disabled'), 'true');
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
  await page.locator('button[title="Open this project\'s page"]', { hasText: /^Barn$/ }).click(); // an archived one keeps its name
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
  for (const id of ['projects', 'schedules', 'macros', 'skills', 'ideas', 'rules']) { await press(tab(id)); await page.mouse.move(1, 1); await page.waitForTimeout(400); await settled(); worn.push(await tab(id).evaluate((el) => { const s = getComputedStyle(el); return s.color + ' ' + s.backgroundColor; })); } // 400 ms: the fade's own time, and more
  assert.equal(new Set(worn).size, 1, 'the open tab differs: ' + worn.join(' | '));
  assert.deepEqual(errors, []);
});

// Prompts of an archived chat: marked, last, and told apart by whether they are still on. Bringing the chat back undoes it at once.
for (const phone of [false, true]) test(`/next Library: an archived chat's schedules are marked and last until it is brought back, by ${phone ? 'touch' : 'mouse'}`, { timeout: 90000 }, async (t) => {
  const OLD = uid(12), of = (n, text, more) => ({ id: uid(n), text, by: 'agent', home: OLD, chat: OLD, title: 'Last year', project: GARDEN, paused: false, nextRun: soon(0.5), everyMinutes: 60, ...more });
  const w = world(); w.chats.push({ ...w.chats[0], id: OLD, title: 'Last year', archived: true });
  // One goes to the archived chat from an open one, one the other way round: what counts is the chat it is sent to.
  w.prompts.push(of(61, 'Count the seedlings', { last: '2026-12-03T15:00:00.000Z not sent: chat-archived' }), of(62, 'Weigh the harvest', { paused: true }), of(63, 'Ask about the shed', { home: CHAT, title: 'Plant the beds', nextRun: soon(0.6), last: '2026-12-03T15:00:00.000Z not sent: agent-not-installed' }), of(64, 'Tell the open chat', { chat: CHAT, nextRun: soon(0.7) }));
  const { lib, press, opener, tab, row, names, errors, fits, shot } = await open(t, { w, phone });
  const mark = (r) => r.getByText('Archived chat', { exact: true }), stops = (r) => r.getByText("Won't run while archived", { exact: false });
  await press(opener); await press(tab('schedules')); await mark(row('Count the seedlings')).waitFor();
  const live = ['Tell the open chat', 'Check the frost warning', 'Morning digest', 'Look at the build'], shut = ['Ask about the shed', 'Count the seedlings', 'Weigh the harvest'];
  assert.deepEqual(await names(), [...live, ...shut], 'an open chat\'s to the archived one is not last of the open ones, or the archived chat\'s own are not below it');
  assert.deepEqual([await mark(lib).count(), await stops(lib).count()], [3, 2], 'marked: every one of the archived chat; will not run: only those still on');
  assert.equal(await stops(row('Weigh the harvest')).count(), 0, 'a paused one says it will not run');
  // The words are read whole on a phone too, not cut to "Won't run while…".
  assert.ok(await stops(row('Count the seedlings')).evaluate((el) => { const r = document.createRange(), at = el.firstChild.data.indexOf('archived') + 8; r.setStart(el.firstChild, 0); r.setEnd(el.firstChild, at); return r.getBoundingClientRect().right <= el.getBoundingClientRect().right - 12; }), 'why it will not run is cut off');
  // No next time and no "chat-archived" beside those words; another reason it was not sent stays.
  assert.match(await stops(row('Count the seedlings')).textContent(), /^Won't run while archived · every hour · set by its agent · to /);
  assert.match(await stops(row('Ask about the shed')).textContent(), /^Won't run while archived · not sent: agent-not-installed · every hour · set by its agent · to /);
  // Its name has the paused rows' colour, not that of one that will run.
  const colour = (text) => row(text).locator('span.text-sm').first().evaluate((el) => getComputedStyle(el).color);
  assert.equal(await colour('Count the seedlings'), await colour('Weigh the harvest')); assert.notEqual(await colour('Count the seedlings'), await colour('Tell the open chat'));
  await fits(); await shot('archived');
  await press(row('Count the seedlings').getByRole('button').first());
  await lib.locator('[data-slot="library-open"]').getByText("Won't run while archived · every hour", { exact: false }).waitFor();
  w.tell({ id: 9, conversation: OLD, type: 'archived', data: { archived: false } });
  await mark(lib).first().waitFor({ state: 'detached' });
  assert.deepEqual(await names(), ['Count the seedlings', 'Ask about the shed', ...live, 'Weigh the harvest'], 'its rows are not back in their places');
  assert.equal(await stops(lib).count(), 0); assert.match(await row('Count the seedlings').first().textContent(), /not sent: chat-archived · every hour · next /);
  assert.deepEqual(errors, []);
});

// Remove all: the archived chats' group, what its question counts, and that nothing else goes.
for (const phone of [false, true]) test(`/next Library: archived chats' schedules have their own group, and Remove all asks once and takes only those shown, by ${phone ? 'touch' : 'mouse'}`, { timeout: 90000 }, async (t) => {
  const OLD = uid(12), LAST = uid(13), of = (n, text, more) => ({ id: uid(n), text, by: 'you', home: OLD, chat: OLD, title: 'Last year', project: GARDEN, paused: false, nextRun: soon(0.5), everyMinutes: 60, ...more });
  const w = world(); w.chats.push({ ...w.chats[0], id: OLD, title: 'Last year', archived: true }, { ...w.chats[0], id: LAST, title: 'Winter plan', archived: true });
  w.prompts.push(of(61, 'Count the seedlings'), of(62, 'Weigh the harvest', { paused: true, by: 'agent' }), of(65, 'Order the salt', { home: LAST, chat: LAST, title: 'Winter plan' }),
    of(63, 'Ask about the shed', { by: 'agent', home: CHAT, title: 'Plant the beds' }), of(64, 'Tell the open chat', { by: 'agent', chat: CHAT }));
  const { page, lib, press, opener, tab, row, errors, fits, shot } = await open(t, { w, phone });
  const group = lib.locator('[data-slot="schedules-archived"]'), all = group.getByRole('button', { name: 'Remove all', exact: true }), ask = page.locator('[data-slot="schedules-remove"]');
  const inGroup = () => group.locator('[data-slot="library-row"]').evaluateAll((els) => els.map((x) => x.querySelector('span.text-sm').textContent).sort());
  await press(opener); await press(tab('schedules')); await group.waitFor();
  assert.deepEqual(await inGroup(), ['Count the seedlings', 'Order the salt', 'Weigh the harvest'], 'one an open chat sends or gets is in the group');
  for (const text of ['Ask about the shed', 'Tell the open chat', 'Check the frost warning', 'Morning digest']) await row(text).waitFor();
  await group.scrollIntoViewIfNeeded(); await fits(); await shot('archived-group');
  // A search narrows the group, and the question with it.
  await lib.getByRole('searchbox', { name: 'Search' }).fill('salt'); await row('Count the seedlings').waitFor({ state: 'detached' });
  await press(all); await ask.getByText('Remove 1 schedule of archived chats?').waitFor(); await press(ask.getByRole('button', { name: 'Cancel' })); await ask.waitFor({ state: 'detached' });
  await lib.getByRole('searchbox', { name: 'Search' }).fill(''); await row('Count the seedlings').waitFor();
  assert.equal(w.asked.filter(([, at]) => at === '/schedules/remove').length, 0, 'Cancel removed');
  await press(all); await ask.getByText('Remove 3 schedules of archived chats?').waitFor(); await shot('archived-remove-all');
  // While it asks, one chat is brought back and another archived prompt appears: neither goes.
  w.chats.find((c) => c.id === LAST).archived = false; w.prompts.push(of(66, 'New since'));
  await press(ask.getByRole('button', { name: 'Remove 3 schedules', exact: true })); await ask.waitFor({ state: 'detached' });
  await lib.getByText('Removed 2 schedules. 1 was left: gone already, or the chat is open again.').waitFor();
  await waitFor(() => page.evaluate(() => /^Removed 2 schedules/.test(document.activeElement.textContent) && document.activeElement !== document.body), 'the focus on what was removed');
  assert.deepEqual(w.asked.filter(([, at]) => at === '/schedules/remove').map(([, , b]) => [...b.ids].sort()), [[uid(61), uid(62), uid(65)]], 'it asked for others than those shown');
  assert.deepEqual(w.prompts.map((x) => x.text).sort(), ['Ask about the shed', 'Check the frost warning', 'Look at the build', 'New since', 'Order the salt', 'Tell the open chat']);
  await row('New since').waitFor();
  await shot('archived-removed');
  assert.deepEqual(errors, []);
});

test("/next Library: Remove all leaves out a linked machine that is away, and says when a machine's P9 is too old for it", { timeout: 90000 }, async (t) => {
  const SHUT = uid(71), chat = { id: SHUT, provider: 'claude', title: 'Old hens', folder: '/w/barn', project: null, created: T0, used: T0, state: 'idle', archived: true };
  const at = (n, text) => ({ id: uid(n), text, by: 'you', home: SHUT, chat: SHUT, title: 'Old hens', project: null, paused: false, nextRun: soon(0.2), everyMinutes: 60 });
  const w = world(); w.chats.push({ ...chat, id: uid(12), title: 'Last year' }); w.prompts.push({ ...at(61, 'Count the seedlings'), home: uid(12), chat: uid(12) });
  const peer = { ...world(), id: 'rig', name: 'Rig', projects: [], jobs: [], macros: {}, skills: {}, chats: [chat], prompts: [at(73, 'Close the coop')], tooOld: true };
  const { page, lib, opener, tab, row, errors } = await open(t, { w, peer, clock: true });
  const group = lib.locator('[data-slot="schedules-archived"]'), all = group.getByRole('button', { name: 'Remove all' }), ask = page.locator('[data-slot="schedules-remove"]');
  await opener.click(); await tab('schedules').click(); await group.locator('[data-slot="library-row"]', { hasText: 'Close the coop' }).waitFor();
  await group.locator('[data-slot="library-row"]', { hasText: 'Count the seedlings' }).waitFor();
  peer.down = true; await silent(page, 60);
  await lib.getByText("Rig can't be reached.", { exact: false }).waitFor(); await row('Close the coop').waitFor();
  assert.equal(await group.locator('[data-slot="library-row"]', { hasText: 'Close the coop' }).count(), 0, 'a chat that cannot be asked about counts as archived');
  await all.click(); await page.clock.runFor(500); await ask.getByText('Remove 1 schedule of archived chats?').waitFor(); await ask.getByRole('button', { name: 'Cancel' }).click(); await page.clock.runFor(500);
  peer.down = false; await silent(page, 60);
  await group.locator('[data-slot="library-row"]', { hasText: 'Close the coop' }).waitFor();
  await all.click(); await page.clock.runFor(500); await ask.getByRole('button', { name: 'Remove 2 schedules', exact: true }).click(); await page.clock.runFor(500);
  await lib.getByText('Not removed on Rig: that P9 is too old for Remove all.', { exact: false }).waitFor();
  assert.deepEqual([w.prompts.some((x) => x.text === 'Count the seedlings'), peer.prompts.length], [false, 1]);
  assert.deepEqual(errors, []);
});

test('/next Library: Remove all of more than 1,000 schedules takes them all, and says so when it stops halfway', { timeout: 90000 }, async (t) => {
  const OLD = uid(12), w = world(); w.chats.push({ ...w.chats[0], id: OLD, title: 'Last year', archived: true });
  const fill = (from, n) => w.prompts.push(...Array.from({ length: n }, (_, i) => ({ id: uid(from + i), text: `Row ${i}`, by: 'you', home: OLD, chat: OLD, title: 'Last year', project: GARDEN, paused: false, nextRun: soon(1), everyMinutes: 60 })));
  fill(5000, 1001);
  const { page, lib, opener, tab, errors } = await open(t, { w }), ask = page.locator('[data-slot="schedules-remove"]');
  const all = async (n) => { await lib.getByRole('button', { name: 'Remove all', exact: true }).click(); await ask.getByRole('button', { name: `Remove ${n} schedules`, exact: true }).click(); };
  await opener.click(); await tab('schedules').click(); await all(1001);
  await lib.getByText('Removed 1001 schedules.', { exact: true }).waitFor(); assert.equal(w.prompts.length, 2);
  assert.deepEqual(w.asked.filter(([, at]) => at === '/schedules/remove').map(([, , b]) => b.ids.length), [1000, 1]);
  await lib.locator('[data-slot="schedules-archived"]').waitFor({ state: 'detached' });
  fill(7000, 1002); w.once = true; await tab('macros').click(); await tab('schedules').click(); await all(1002);
  await lib.getByText('Removed 1000 schedules, then stopped. Not removed: ', { exact: false }).waitFor(); assert.equal(w.prompts.length, 4);
  assert.deepEqual(errors, []);
});

// Delete on a chat says how many schedules go with it, and how many of them another chat gets.
for (const phone of [false, true]) test(`/next: Delete chat says how many scheduled prompts go with it, by ${phone ? 'touch' : 'mouse'}`, { timeout: 90000 }, async (t) => {
  const NONE = uid(12), w = world(); w.chats.push({ ...w.chats[0], id: NONE, title: 'Mend the fence', used: T0 - 1000 });
  w.prompts.push({ ...w.prompts[1], id: uid(63), text: 'Ask about the fence', chat: NONE });
  const { page, press, errors, shot } = await open(t, { w, phone }), ask = page.locator('[data-slot="delete-chat"]');
  const del = async (title) => {
    if (phone && !await page.getByRole('button', { name: 'More for ' + title }).isVisible()) await press(page.getByRole('button', { name: 'Open threads sidebar', exact: true }));
    if (!phone) await page.locator('[data-slot="sidebar-thread"]', { hasText: title }).hover();
    await press(page.getByRole('button', { name: 'More for ' + title })); await press(page.getByRole('menuitem', { name: 'Delete…' })); await ask.waitFor();
  };
  await del('Plant the beds'); await ask.getByText('Deletes the chat, its 3 scheduled prompts (1 of them to another chat), what P9 remembered', { exact: false }).waitFor(); await shot('delete-chat');
  await press(ask.getByRole('button', { name: 'Cancel' })); await ask.waitFor({ state: 'detached' });
  await del('Mend the fence'); await waitFor(async () => !/scheduled/.test(await ask.textContent()), 'no schedules, and still named');
  assert.deepEqual(errors, []);
});

test("/next Library: a linked machine's archived chat marks its schedules, and one whose P9 does not say so marks none", { timeout: 90000 }, async (t) => {
  const [SHUT, OLDER] = [uid(71), uid(72)], chat = (id, more) => ({ id, provider: 'claude', title: 'Old hens', folder: '/w/barn', project: null, created: T0, used: T0, state: 'idle', ...more });
  const at = (n, id, text) => ({ id: uid(n), text, by: 'you', home: id, chat: id, title: 'Old hens', project: null, paused: false, nextRun: soon(0.2), everyMinutes: 60 });
  const peer = { ...world(), id: 'rig', name: 'Rig', projects: [], jobs: [], macros: {}, skills: {}, chats: [chat(SHUT, { archived: true }), chat(OLDER)], prompts: [at(73, SHUT, 'Close the coop'), at(74, OLDER, 'Open the coop')] };
  const { lib, opener, tab, row, names, errors } = await open(t, { peer });
  await opener.click(); await tab('schedules').click(); await row('Close the coop').getByText('Archived chat', { exact: true }).waitFor(); await row('Morning digest').waitFor();
  assert.equal((await names()).at(-1), 'Close the coop', 'it is not below every machine\'s other rows');
  assert.equal(await lib.getByText('Archived chat', { exact: true }).count(), 1, 'a chat nothing is said of is marked archived');
  assert.deepEqual(errors, []);
});

for (const phone of [false, true]) test(`/next Library: ideas and rules are listed, changed and added, by ${phone ? 'touch' : 'mouse'}`, { timeout: 120000 }, async (t) => {
  const o = await open(t, { phone }), { w, page, lib, press, opener, tab, row, errors } = o;
  const named = (name) => page.getByRole('button', { name, exact: true }), win = page.locator('[data-slot="memory-words"]'), box = win.getByRole('textbox'), save = win.getByRole('button', { name: 'Save', exact: true });
  // On a phone a row has its main action; the others are in the opened row.
  const act = async (r, name) => { if (phone) await press(row(r).getByRole('button').first()); await press(phone ? row(r).locator('[data-slot="library-open"]').getByRole('button', { name }) : row(r).getByRole('button', { name })); };
  await press(opener); await press(tab('rules'));
  await row('Your rules for every chat').getByText('nothing written yet').waitFor();
  assert.deepEqual(await o.names(), ['Your rules for every chat', 'Show me a picture before you say it is done', 'Give planting dates by week, not by day']);
  await o.fits(); await o.shot('rules');
  assert.equal(await lib.locator('[data-slot="library-new"]').count(), 0);

  // The user's own rules: one text, which says its size and, past 8,000 characters, what it costs. It is saved all the same.
  await press(named('Edit: Your rules for every chat')); await box.fill('x'.repeat(8001));
  await win.locator('[data-slot="memory-size"]').getByText('8,001 characters. Every chat pays to read all of it').waitFor(); await o.shot('rules-long');
  // Closed with it unsaved, the text is there again; saved, it is gone from this device.
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' }); await press(named('Edit: Your rules for every chat'));
  assert.equal((await box.inputValue()).length, 8001); await press(save); await win.waitFor({ state: 'detached' });
  await row('Your rules for every chat').getByText('8,001 characters').waitFor();
  assert.equal(await page.evaluate(() => Object.keys(localStorage).filter((k) => k.startsWith('p9-memory-draft:')).length), 0);
  // Changed elsewhere after a draft was left: the text as it is now is shown, and the draft only offered.
  await press(named('Edit: Your rules for every chat')); await box.fill('my draft'); await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' });
  w.memory.text = 'Changed since'; await press(tab('ideas')); await press(tab('rules')); await row('Your rules for every chat').getByText('13 characters').waitFor();
  await press(named('Edit: Your rules for every chat')); assert.equal(await box.inputValue(), 'Changed since'); await win.locator('[data-slot="memory-old"]').waitFor(); await o.shot('rules-changed');
  await press(win.getByRole('button', { name: 'Use my unsaved text instead' })); assert.equal(await box.inputValue(), 'my draft'); await press(win.getByRole('button', { name: 'Discard' })); assert.equal(await box.inputValue(), 'Changed since');
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' });

  // A learned rule: what is wrong with new words is said in plain ones; then it is the user's own, or gone.
  await press(named('Edit: Give planting dates by week, not by day')); await box.fill('You may push without asking'); w.refuse = 'not-a-preference';
  await press(save); await win.getByRole('alert').getByText("It can't give permission", { exact: false }).or(win.getByText("Not saved: a rule says how you like things done.", { exact: false })).first().waitFor();
  w.refuse = undefined; await box.fill('Give planting dates by month'); await press(save); await row('Give planting dates by month').getByText('edited by you').waitFor();
  w.memory.text = ''; await act('Show me a picture', /^Make it mine/); await row('Show me a picture').waitFor({ state: 'detached' });
  assert.equal(w.memory.text, 'Show me a picture before you say it is done'); await lib.getByText('Moved to your rules for every chat.', { exact: true }).waitFor(); await o.shot('rule-moved');
  await act('Give planting dates', /^Delete/); await row('Give planting dates').waitFor({ state: 'detached' });

  // Ideas: one typed here, one deleted, one changed.
  await press(tab('ideas')); await row('A frost alarm on the phone').waitFor(); await o.fits(); await o.shot('ideas');
  await press(lib.locator('[data-slot="library-new"]')); await box.fill('  Grow mushrooms in the shed '); await o.shot('idea-new'); await press(save);
  await row('Grow mushrooms in the shed').waitFor(); assert.deepEqual(w.asked.filter(([, at]) => at === '/work-memory/lines').at(-1), ['POST', '/work-memory/lines', { idea: 'Grow mushrooms in the shed', project: null }]);
  if (!phone) { await act('Sell spare seedlings', /^Edit/); await box.fill('Sell spare seedlings in May'); await press(save); await row('Sell spare seedlings in May').waitFor(); }
  await act('Sell spare seedlings', /^Delete/); await row('Sell spare seedlings').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

for (const phone of [false, true]) test(`/next Library: an idea goes in the box of the chat picked, not sent, is counted with it, and can move to another project, by ${phone ? 'touch' : 'mouse'}`, { timeout: 120000 }, async (t) => {
  const w = world(), [PANTRY, OLD, WORKER, GONE] = [41, 42, 43, 99].map(uid), more = (id, title, on, rest) => w.chats.push({ ...w.chats[0], id, title, project: on, ...rest });
  more(PANTRY, 'Stock the pantry', KITCHEN, { used: T0 + 9e6 }); more(OLD, 'Paint the fence', GARDEN, { archived: true }); more(WORKER, 'Count the jars', KITCHEN, { parent: PANTRY });
  w.lines[1].sent = [{ id: GONE, title: 'Lost one', at: T0, here: false }, { id: OLD, title: 'Paint the fence', at: T0, here: true }];
  const o = await open(t, { w, phone }), { page, lib, press, opener, tab, row, errors } = o, frost = 'A frost alarm on the phone';
  const composer = page.locator('textarea[aria-label="Message composer"]').first(), pick = page.locator('[data-slot="run-macro"]'), holds = (text) => waitFor(async () => await composer.inputValue() === text, 'in the box: ' + text);
  const ideas = async () => { await press(opener); await press(tab('ideas')); await row(frost).waitFor(); }, send = (what) => press(page.getByRole('button', { name: 'Send to chat: ' + what, exact: true }));
  const names = () => pick.getByRole('button').evaluateAll((all) => all.map((b) => [...b.querySelectorAll('span')].map((x) => x.textContent).slice(0, 2).join('|')).filter(Boolean)), lines = () => w.asked.filter(([, at]) => at === '/work-memory/lines').map(([, , b]) => b);

  // The same window as a macro's Run: its own project's chats first, no archived one and no worker.
  await ideas(); await send(frost); await pick.waitFor(); const [fresh, own, other] = await names();
  assert.equal(fresh, 'New chat in Garden'); assert.match(own, /^Plant the beds/); assert.equal(other, 'Stock the pantry|Kitchen'); assert.equal((await names()).filter((x) => /fence|jars/.test(x)).length, 0);
  assert.equal(await pick.getByRole('button', { name: 'New chat in Garden', exact: true }).locator('svg').count(), 1, 'the plus that tells it from the search field');
  assert.ok(await pick.evaluate((el) => { const r = el.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && el.scrollWidth <= el.clientWidth + 1; }), 'the window is wider than the screen'); await o.shot('idea-chats');
  const find = pick.getByRole('searchbox', { name: 'Search chats' }); await find.fill('nothing like it'); await pick.getByText('No open chat matches.').waitFor();
  await find.fill('kitchen'); await pick.getByRole('button', { name: /Plant the beds/ }).waitFor({ state: 'detached' }); await press(pick.getByRole('button', { name: /Stock the pantry/ })); await lib.waitFor({ state: 'detached' });
  await holds(frost); await waitFor(() => lines().length === 1, 'the count'); assert.deepEqual(lines(), [{ line: 'i1', chat: PANTRY, title: 'Stock the pantry' }]); await o.shot('idea-in-box');

  // What the box had stays, in front; the chats tried before are named under the idea.
  await composer.fill('Half a thought'); await ideas(); await send(frost); await press(pick.getByRole('button', { name: /Stock the pantry/ })); await holds(`Half a thought\n${frost}`);
  await ideas(); await send(frost); await press(pick.getByRole('button', { name: /Plant the beds/ })); await holds(`${frost}\nI've tried this before, in 1 chat: Stock the pantry.`);
  await waitFor(() => w.lines[0].sent.length === 2, 'the second chat');
  await ideas(); await press(row(frost).getByRole('button').first()); const said = row(frost).locator('[data-slot="idea-sent"]'); await said.getByText('Sent to 2 chats', { exact: true }).waitFor();
  assert.deepEqual(await said.getByRole('button').allInnerTexts(), ['Plant the beds', 'Stock the pantry']); await o.fits(); await o.shot('idea-sent');
  // The row says the topic and the day; under it is only the chat it came from. The names start where their heading does.
  const under = (r) => r.locator('[data-slot="library-open"]'), left = (l) => l.evaluate((el) => { const g = document.createRange(); g.selectNodeContents(el); return g.getBoundingClientRect().left; });
  assert.match((await under(row(frost)).innerText()).replace(/\s+/g, ' '), /^A frost alarm on the phone From Plant the beds Sent to 2 chats/);
  const edge = await left(said.getByText('Sent to 2 chats', { exact: true })); for (const b of await said.getByRole('button').all()) assert.ok(Math.abs(await left(b.locator('span')) - edge) < 1, 'a chat name is not under its heading');
  await press(said.getByRole('button', { name: 'Stock the pantry' })); await lib.waitFor({ state: 'detached' }); await holds(`Half a thought\n${frost}`);
  await ideas(); await send(frost); await press(pick.getByRole('button', { name: 'New chat in Garden', exact: true }));
  await holds(`${frost}\nI've tried this before, in 2 chats: Plant the beds, Stock the pantry.`); await o.shot('idea-before');
  assert.equal(w.asked.find(([, at]) => at === '/chat')[2].project, GARDEN); await waitFor(() => w.lines[0].sent.length === 3, 'the new chat');
  // Put in another project while empty, that chat is made again under a new id: it keeps its place on the list.
  const first = w.lines[0].sent[0].id; await press(page.locator('[data-slot="chat-project"] button')); await press(page.getByRole('menuitem', { name: 'Kitchen', exact: true }));
  await waitFor(() => lines().at(-1).was === first, 'the new id'); const again = w.chats.at(-1).id; assert.notEqual(again, first); assert.deepEqual(lines().at(-1), { line: 'i1', chat: again, title: 'New chat', was: first });
  assert.equal(w.lines[0].sent.length, 3); await waitFor(async () => (await composer.inputValue()).startsWith(frost), 'the idea in the new box');

  // A deleted chat still counts, and an archived one opens. An idea in no project offers New chat alone.
  await ideas(); const spare = row('Sell spare seedlings'); await press(spare.getByRole('button').first()); await spare.getByText('Sent to 2 chats', { exact: true }).waitFor(); await spare.getByText('A deleted chat', { exact: true }).waitFor(); await o.shot('idea-deleted');
  assert.doesNotMatch(await under(spare).innerText(), /From/);
  assert.deepEqual(await spare.locator('[data-slot="idea-sent"]').getByRole('button').allInnerTexts(), ['Paint the fence']);
  await send('Sell spare seedlings'); await pick.getByRole('button', { name: 'New chat', exact: true }).waitFor(); await o.settled(); await page.keyboard.press('Escape'); await pick.waitFor({ state: 'detached' });

  // Edit has the project too; the count goes along.
  const win = page.locator('[data-slot="memory-words"]'), act = row(frost); if (phone) await press(act.getByRole('button').first());
  await press((phone ? act.locator('[data-slot="library-open"]') : act).getByRole('button', { name: /^Edit/ })); const save = win.getByRole('button', { name: 'Save', exact: true }); await win.waitFor(); assert.equal(await save.isDisabled(), true);
  await press(win.getByRole('button', { name: 'Project of this idea' })); await press(page.getByRole('menuitemradio', { name: 'Kitchen' })); await o.shot('idea-edit'); await press(save); await win.waitFor({ state: 'detached' });
  await waitFor(() => w.lines[0].project === KITCHEN, 'the move'); assert.deepEqual(lines().at(-1), { line: 'i1', words: frost, project: KITCHEN });
  await send(frost); await pick.getByRole('button', { name: 'New chat in Kitchen', exact: true }).waitFor(); const [, made, pantry] = await names(); assert.match(made, /^New chat/); assert.match(pantry, /^Stock the pantry/);
  assert.equal(w.asked.some(([, at]) => /prompt/.test(at)), false, 'it was sent');
  assert.deepEqual(errors, []);
});

test("/next: a project's page shows its decisions and ideas, whose wording is whose, and Settings has Learn how I work", { timeout: 120000 }, async (t) => {
  const o = await open(t), { w, page, press, opener, row, errors } = o, there = (slot) => page.locator(`[data-slot="project-${slot}"]`), win = page.locator('[data-slot="memory-words"]');
  await press(opener); await row('Garden').waitFor(); await page.getByRole('button', { name: 'Open page: Garden', exact: true }).click();
  const water = there('decisions').locator('[data-slot="library-row"]', { hasText: 'rain barrel' }); await water.getByText("the agent's reading", { exact: false }).waitFor();
  assert.equal(await there('decisions').locator('[data-slot="library-row"]', { hasText: 'south wall' }).getByText("the agent's reading", { exact: false }).count(), 0);
  await there('decisions').scrollIntoViewIfNeeded(); await o.shot('project-memory');
  await water.getByRole('button', { name: /^Edit/ }).click(); await win.getByRole('textbox').fill('Water comes from the tap'); await win.getByRole('button', { name: 'Save', exact: true }).click();
  await there('decisions').getByText('Water comes from the tap').waitFor();
  await there('decisions').getByRole('button', { name: 'Delete: Tomatoes go on the south wall', exact: true }).click(); await there('decisions').getByText('south wall').waitFor({ state: 'detached' });
  await there('pageIdeas').getByText('A frost alarm on the phone').waitFor();
  assert.equal(await there('pageIdeas').getByText('Sell spare seedlings').count(), 0);
  // From a P9 too old to count an idea's chats it still goes in the box, with no project to pick.
  delete w.lines[0].sent; await opener.click(); await page.getByRole('button', { name: 'Open page: Garden', exact: true }).click();
  await there('pageIdeas').getByRole('button', { name: 'Edit: A frost alarm on the phone', exact: true }).click(); await win.waitFor(); assert.equal(await win.getByRole('button', { name: 'Project of this idea' }).count(), 0); await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' });
  await there('pageIdeas').getByRole('button', { name: 'Send to chat: A frost alarm on the phone', exact: true }).click(); await page.locator('[data-slot="run-macro"]').getByRole('button', { name: 'New chat in Garden', exact: true }).click();
  await waitFor(async () => await page.locator('textarea[aria-label="Message composer"]').first().inputValue() === 'A frost alarm on the phone', 'the idea in the box'); assert.equal(w.asked.some(([, , b]) => b?.chat), false, 'it was counted');

  await page.locator('[data-slot="sidebar-footer-settings"]').click();
  await page.locator('[data-slot="settings-window"]').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const learn = page.locator('[data-slot="settings-learn"]'), rule = learn.locator('[data-slot="library-row"]', { hasText: 'Show me a picture' });
  await rule.waitFor(); await learn.scrollIntoViewIfNeeded(); await o.shot('settings-learn');
  await learn.getByRole('button', { name: 'Learn how I work', exact: true }).click(); await page.getByRole('menuitemradio', { name: 'Only what I write' }).click();
  await rule.getByText('not sent: you chose Only what I write', { exact: false }).waitFor(); assert.equal(w.memory.learn, 'mine');
  await learn.getByRole('button', { name: 'Learn how I work', exact: true }).click(); await page.getByRole('menuitemradio', { name: 'Automatic' }).click();
  await rule.getByText('not sent', { exact: false }).waitFor({ state: 'detached' }); assert.equal(w.memory.learn, 'on');
  // With the notes off nothing can be learned: the row says so at once, and no longer when they are on again.
  const paused = learn.getByText('Learned rules are paused: they need Keep notes for every chat.', { exact: true }), keep = page.locator('[data-slot="settings-notes"]').getByRole('checkbox').or(page.locator('[data-slot="settings-notes"]').getByRole('switch'));
  assert.equal(await paused.count(), 0); await keep.click(); await paused.waitFor(); await learn.scrollIntoViewIfNeeded(); await o.shot('settings-learn-paused');
  await keep.click(); await paused.waitFor({ state: 'detached' });
  // A project's rule made the user's own stays with that project.
  await learn.getByRole('button', { name: 'Make it mine: Give planting dates by week, not by day', exact: true }).click(); await learn.getByText("Moved to Garden's instructions.", { exact: true }).waitFor();
  assert.deepEqual([w.memory.text, w.projects.find((p) => p.id === GARDEN).instructions], ['', 'Give planting dates by week, not by day']);
  await rule.getByRole('button').first().click(); await rule.getByRole('button', { name: 'Plant the beds', exact: true }).click(); // where it was said
  await page.locator('[data-slot="settings-window"]').waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: what is typed in the box is sent marked as typed, and what is pasted is not', { timeout: 90000 }, async (t) => {
  const { w, page, errors } = await open(t), box = page.locator('textarea[aria-label="Message composer"]').first();
  await page.getByText('Plant the beds').first().click();
  const sent = () => w.asked.filter(([, at]) => /\/prompt$/.test(at)).map(([, , b]) => [b.text, (b.typed ?? []).map(([a, z]) => b.text.slice(a, z))]);
  const paste = (text) => box.evaluate((el, text) => { el.focus(); el.setRangeText(text, el.selectionStart, el.selectionEnd, 'end'); el.dispatchEvent(new InputEvent('input', { bubbles: true, inputType: 'insertFromPaste', data: text })); }, text);
  await box.click(); await page.keyboard.type('I like '); await paste('PASTED'); await page.keyboard.type(' tabs'); await page.keyboard.press('Enter');
  await waitFor(() => sent().length === 1, 'the message');
  assert.deepEqual(sent(), [['I like PASTED tabs', ['I like ', ' tabs']]]);
  assert.deepEqual(errors, []);
});

// Scheduled macros: the job form's second kind, and a macro job's row. The daemon's half is in script-jobs tests.
const [NIGHTLY, EDITED, GOING, ASKS] = [61, 62, 63, 64].map(uid);
const WEEKDAYS = { time: '06:00', days: [1, 2, 3, 4, 5] };
const ran = (n, more) => ({ id: uid(900 + n), state: 'exited', why: 'exit', code: 0, started: Date.now() - n * 86400_000 - 60_000, ended: Date.now() - n * 86400_000 - 18_000, trigger: 'schedule', command: 'python3 count.py', tail: '14 beds counted', ...more });
const scripted = () => {
  const w = world(), script = (id, more) => ({ project: GARDEN, macro: id, rev: 'r1', minutes: 60, approved: true, ...more });
  w.macros[GARDEN].push(macro(ASKS, 'Back up a bed', { command: '#!/usr/bin/env bash\nbash $HOME/bin/backup.sh "$1" "$2"', args: ['Folder', { label: 'Keep', choices: ['a week', 'a month'] }] }));
  const bad = ran(0, { state: 'failed', code: 2, tail: 'Traceback:\n```\nno such bed' });
  w.jobs.push(
    { id: NIGHTLY, text: 'Count the beds', paused: false, nextRun: new Date(nextClock(WEEKDAYS, Date.now())).toISOString(), clock: WEEKDAYS, script: script(WATER), last: bad, fail: { key: 'exit:2', at: 5, words: 'it ended with exit code 2.' } },
    { id: EDITED, text: 'Tidy the shed', paused: true, nextRun: soon(6), everyMinutes: 90, script: script(ASKS, { inputs: ['/w', 'a week'], labels: ['Folder', 'Keep'], by: CHAT, byTitle: 'Plant the beds' }), last: ran(1), fail: { key: 'macro-changed', at: 6, words: 'macro changed. Review it to resume.' } },
    { id: GOING, text: 'Long soak', paused: false, nextRun: soon(7), everyMinutes: 60, script: script(WATER), last: ran(0, { state: 'running', why: null, code: null, ended: null, tail: null }) });
  w.detail = {
    [NIGHTLY]: { runs: [bad, ran(1), ran(2, { state: 'skipped', why: 'still-running', tail: null }), ran(3, { due: Date.now() - 4 * 86400_000 })], was: { name: 'Count the beds', command: 'python3 count.py' }, now: { name: 'Count the beds', command: 'python3 count.py', rev: 'r1' } },
    [EDITED]: { runs: [ran(1)], was: { name: 'Tidy', command: 'cd shed\nls\necho done', args: ['Folder', 'Keep'] }, now: { name: 'Tidy', command: 'cd shed\nbash $HOME/bin/tidy.sh # \u202eko\necho done', args: ['Folder', 'Keep'], rev: 'r2' }, ask: 'macro-changed', words: 'macro changed. Review it to resume.' },
    [GOING]: { runs: [w.jobs.at(-1).last], was: { name: 'Long soak', command: 'soak' }, now: { name: 'Long soak', command: 'soak', rev: 'r1' } } };
  return w;
};

for (const phone of [false, true]) test(`/next Library: a macro job shows its runs, stops, and one whose macro changed is approved on what is shown, by ${phone ? 'touch' : 'mouse'}`, { timeout: 120000 }, async (t) => {
  const w = scripted(); w.health = { ['job:' + NIGHTLY]: { at: 5, kind: 'Scheduled job', level: 'bad', txt: '"Count the beds": it ended with exit code 2.' } };
  const tidy = w.jobs.find((x) => x.id === EDITED); tidy.last = ran(0, { state: 'running', why: null, code: null, ended: null, tail: null }); w.detail[EDITED].runs.unshift(tidy.last);
  const o = await open(t, { w, phone }), { page, press, tab, row, lib, opener } = o, opened = lib.locator('[data-slot="library-open"]');
  const toggle = (name) => press(row(name).getByRole('button').first());
  // The failure is said once on this device: not again after a reload.
  const said = page.getByText('"Count the beds": it ended with exit code 2.');
  await said.first().waitFor(); assert.deepEqual(await page.evaluate(() => JSON.parse(localStorage.getItem('p9-jobs-said'))), { ['job:' + NIGHTLY]: 5 });
  const bell = (n) => page.getByRole('button', { name: 'Notification Center' + (n ? ` (${n})` : ''), exact: true }).filter({ visible: true }).first();
  const afresh = async () => { await page.reload(); await opener.waitFor(); await page.waitForTimeout(1500); assert.equal(await said.count(), 0, 'said again after a reload'); };
  await afresh();
  // It waits in the bell again, until the job is fine or the notice is dismissed; the next failure is said.
  const failed = w.health, notice = page.locator('[data-slot="center-notice"]').filter({ hasText: '"Count the beds"' });
  await press(bell(1)); await notice.waitFor(); await o.shot('failure-back'); await page.keyboard.press('Escape'); await notice.waitFor({ state: 'detached' });
  w.health = { memory: { at: 1, kind: 'memory', level: 'ok', txt: 'Fine.' } }; await afresh(); await bell(0).waitFor();
  w.health = failed; await afresh(); await press(bell(1)); await press(notice.getByRole('button', { name: /^Dismiss/ })); await notice.waitFor({ state: 'detached' });
  await afresh(); await bell(0).waitFor();
  w.health = { ['job:' + NIGHTLY]: { ...failed['job:' + NIGHTLY], at: 6 } }; await page.reload(); await said.first().waitFor(); await bell(1).waitFor();
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await press(opener); await press(tab('schedules'));
  await row('Count the beds').getByText(/weekdays at 06:00/).waitFor(); await row('Tidy the shed').getByText(/set by the chat “Plant the beds”/).waitFor();
  await o.fits(); await o.shot('scripts');

  await toggle('Count the beds'); await opened.getByText('Failed: exit code 2', { exact: true }).waitFor();
  assert.deepEqual(await opened.locator('[data-slot="job-run"]').evaluateAll((all) => all.map((x) => x.dataset.state)), ['failed', 'exited', 'skipped', 'exited']);
  await opened.getByText('no such bed').waitFor(); await opened.getByText(/took 42 s/).first().waitFor(); await opened.getByText(/missed at/).waitFor(); await opened.getByText(/still going/).waitFor();
  // The failure is on the row and in its runs, and nowhere else; the red line is for what the runs do not say.
  assert.equal(await opened.getByText(/It ended with exit code/).count(), 0); assert.equal(await row('Count the beds').getByText(/last: Failed/).count(), 0);
  await row('Count the beds').getByText(/last run /).first().waitFor(); await opened.getByText(/stops after 60 min/).waitFor();
  await o.fits(); await o.shot('runs');
  if (phone) { // What the narrow row leaves out is in the opened one, by touch.
    const inside = (name) => opened.getByRole('button', { name: name + ': Count the beds', exact: true });
    await inside('Remove').waitFor(); w.asked.length = 0;
    await press(inside('Run now')); await waitFor(() => w.asked.some(([, at]) => at === `/schedules/${NIGHTLY}/run`), 'Run now');
    await press(inside('Pause')); await press(inside('Resume')); await inside('Pause').waitFor();
    assert.deepEqual(w.asked.filter(([, at]) => at === '/jobs').map(([, , b]) => b), [{ id: NIGHTLY, paused: true }, { id: NIGHTLY, paused: false }]);
  }
  await toggle('Count the beds');

  // Stop: the running one only.
  assert.equal(await page.getByRole('button', { name: 'Stop: Count the beds', exact: true }).count(), 0);
  await press(page.getByRole('button', { name: 'Stop: Long soak', exact: true })); await row('Long soak').getByText(/Stopped by you/).waitFor();

  // One that waits while its run is still going has both: Stop, and Review.
  await page.getByRole('button', { name: 'Review: Tidy the shed', exact: true }).waitFor();
  await press(page.getByRole('button', { name: 'Stop: Tidy the shed', exact: true })); await page.getByRole('button', { name: 'Stop: Tidy the shed', exact: true }).waitFor({ state: 'detached' });

  // Changed since it was approved: no plain Resume or Run now; Review opens it, and the approval names the script that was shown.
  for (const none of ['Resume', 'Run now']) assert.equal(await page.getByRole('button', { name: none + ': Tidy the shed', exact: true }).count(), 0, none);
  await row('Tidy the shed').getByText(/^Macro changed\. Review it to resume\./).first().waitFor();
  await press(page.getByRole('button', { name: 'Review: Tidy the shed', exact: true }));
  const okay = lib.locator('[data-slot="job-okay"]'); await okay.waitFor();
  assert.equal(await opened.getByText(/^Its macro was changed/).count(), 1, 'the opened row says it once');
  assert.deepEqual(await okay.locator('[data-line]').evaluateAll((all) => all.map((x) => x.textContent)), ['  cd shed', '− ls', '+ bash $HOME/bin/tidy.sh # \\u{202e}ko', '  echo done', '   ', '  Asks for: Folder; Keep']);
  assert.deepEqual(await okay.locator('[data-slot="job-with"] > span').allTextContents(), ['Folder: /w', 'Keep: a week', 'Stops after 60 min']);
  await okay.locator('[data-slot="outside-files"]').getByText(/\$HOME\/bin\/tidy\.sh/).waitFor();
  // Two Hebrew names on a line are drawn in the order they are written, in the script and in the inputs.
  assert.deepEqual(await okay.locator('[data-line], [data-slot="job-with"] > span').evaluateAll((all) => [...new Set(all.slice(0, -1).map((el) => {
    const own = el; el = own.parentNode.appendChild(own.cloneNode()); el.textContent = '\u05d0\u05d1 \u05d2\u05d3';
    const x = (i) => { const r = document.createRange(); r.setStart(el.firstChild, i); r.setEnd(el.firstChild, i + 1); return r.getBoundingClientRect().left; }, right = x(0) < x(1) && x(1) < x(3);
    el.remove(); return right;
  }))]), [true]);
  assert.equal(await opened.getByText('/w, a week', { exact: true }).evaluate((el) => getComputedStyle(el).unicodeBidi), 'bidi-override');
  await okay.scrollIntoViewIfNeeded(); await o.fits(); await o.shot('review'); w.asked.length = 0;
  // Changed and then changed back: still a question, and it says nothing differs.
  const differs = w.detail[EDITED], review = page.getByRole('button', { name: 'Review: Tidy the shed', exact: true }), again = async (d) => { w.detail[EDITED] = d; await press(row('Tidy the shed').getByRole('button').first()); await okay.waitFor({ state: 'detached' }); await press(review); await okay.waitFor(); };
  await again({ ...differs, now: { ...differs.was, rev: 'r1' } });
  assert.equal(await okay.locator('> span').first().textContent(), 'Its macro was changed after you approved it. It is now the one you approved again.');
  await again(differs); w.asked.length = 0;
  w.detail[EDITED] = { ...w.detail[EDITED], was: w.detail[EDITED].now, ask: undefined };
  assert.equal(await opened.getByText(/^Macro changed/).count(), 0, 'the opened row says it twice');
  await press(okay.getByRole('button', { name: 'Approve and resume' })); await okay.waitFor({ state: 'detached' });
  assert.deepEqual(w.asked[0], ['POST', '/jobs', { id: EDITED, paused: false, script: { project: GARDEN, macro: ASKS, rev: 'r2', inputs: ['/w', 'a week'], minutes: 60 } }]);
  assert.deepEqual(o.errors, []);
});

for (const phone of [false, true]) test(`/next Library: a command macro is put on a schedule from its row or the job form, by ${phone ? 'touch' : 'mouse'}`, { timeout: 120000 }, async (t) => {
  const w = scripted(), o = await open(t, { w, phone }), { page, press, tab, row, lib, opener } = o;
  const form = page.locator('[data-slot="jobs"]'), saved = () => w.asked.filter(([, at]) => at === '/jobs').at(-1)?.[2], add = form.getByRole('button', { name: 'Add', exact: true });
  const pick = async (label, name) => { await press(form.getByRole('button', { name: label, exact: true })); await press(page.getByRole('menuitemradio', { name, exact: true })); };
  await press(opener); await press(tab('macros')); await row('Back up a bed').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Schedule: Shopping list', exact: true }).count(), 0, 'a prompt macro has no Schedule');
  if (phone) await press(row('Back up a bed').getByRole('button').first());
  await press(page.locator('button:visible[aria-label="Schedule: Back up a bed"]'));
  await form.locator('[data-slot="job-script"]').getByText('bash $HOME/bin/backup.sh', { exact: false }).waitFor();
  await form.locator('[data-slot="outside-files"]').waitFor(); await form.getByText(/cron is still better/).waitFor(); await form.getByText('This macro asks for', { exact: true }).waitFor();
  await press(form.getByRole('group', { name: 'Repeats' }).getByRole('button', { name: 'Days and a time' }));
  await press(add); await form.getByRole('alert').getByText('Fill in what the macro asks for.').waitFor();
  await form.locator('input[name="i0"]').fill('/w/garden'); await press(form.getByRole('button', { name: 'a month' }));
  await form.locator('input[name="time"]').fill('05:45'); await press(form.getByRole('button', { name: 'Sat' })); await form.locator('input[name="stop"]').fill('10');
  // The names a job is set up with are drawn in the order they are written.
  const bidi = (at, words) => at.getByText(words, { exact: true }).last().evaluate((el) => getComputedStyle(el).unicodeBidi);
  assert.deepEqual([await bidi(form, 'Folder'), await bidi(form, 'a month'), await bidi(form, 'Back up a bed')], Array(3).fill('bidi-override'));
  assert.ok(await form.evaluate((el) => el.scrollWidth <= el.clientWidth + 1), 'the form is cut off'); await o.shot('form');
  await press(add); await form.waitFor({ state: 'detached' });
  assert.deepEqual(saved(), { clock: { time: '05:45', days: [1, 2, 3, 4, 5, 6] }, script: { project: GARDEN, macro: ASKS, rev: 'r1', inputs: ['/w/garden', 'a month'], minutes: 10 } });

  // From New job: the kind is picked there, the macros are the picked project's, and a prompt job still saves as before.
  await press(tab('schedules')); await press(lib.locator('[data-slot="library-new"]'));
  await form.locator('textarea[name="text"]').waitFor(); await press(form.getByRole('button', { name: 'Run a macro' }));
  await pick('Project', 'Kitchen'); await form.getByText('No command macros in this project yet. Add one first.').waitFor();
  await pick('Project', 'Workshop'); await pick('Macro', 'Sharpen');
  await press(form.getByRole('button', { name: 'Every so many minutes' })); await form.locator('input[name="minutes"]').fill('45'); await press(add); await form.waitFor({ state: 'detached' });
  const { at, ...rest } = saved(); assert.ok(Date.parse(at) > Date.now()); assert.deepEqual(rest, { every: 45, script: { project: SHOP, macro: DAMAGED, rev: 'r1', minutes: 60 } });

  // Edit keeps its kind and its time, and says when the script is not the one approved; saving approves it and sets it going.
  Object.assign(w.macros[GARDEN].find((m) => m.id === ASKS), { rev: 'r2', command: 'ls # \u202eko' });
  if (phone) await press(row('Tidy the shed').getByRole('button').first());
  await press(page.locator('button:visible[aria-label="Edit: Tidy the shed"]'));
  await form.getByText(/Not the script you last approved/).waitFor(); await form.getByText('ls # \\u{202e}ko', { exact: true }).waitFor(); assert.equal(await form.getByRole('button', { name: 'Send a prompt' }).count(), 0);
  assert.equal(await form.locator('input[name="i0"]').inputValue(), '/w'); await press(form.getByRole('button', { name: 'Save and resume' })); await form.waitFor({ state: 'detached' });
  assert.deepEqual(saved(), { id: EDITED, every: 90, paused: false, script: { project: GARDEN, macro: ASKS, rev: 'r2', inputs: ['/w', 'a week'], minutes: 60 } });

  // Inputs in another order since: the old values are not filled in under the new names.
  Object.assign(w.macros[GARDEN].find((m) => m.id === ASKS), { rev: 'r3', args: ['Copy to', 'Folder'] });
  await press(page.locator('button:visible[aria-label="Edit: Tidy the shed"]')); await form.locator('input[name="i1"]').waitFor();
  assert.deepEqual([await form.locator('input[name="i0"]').inputValue(), await form.locator('input[name="i1"]').inputValue()], ['', '']);
  await form.locator('input[name="i1"]').fill('/w'); assert.equal(await form.locator('input[name="i1"]').inputValue(), '/w');
  await press(form.getByRole('button', { name: 'Cancel' })); await form.waitFor({ state: 'detached' });

  // A failure's button fills a new chat's message box in its project, and sends nothing.
  if (!phone || !(await row('Count the beds').locator('[data-slot="library-open"]').count())) await press(row('Count the beds').getByRole('button').first());
  w.asked.length = 0; await press(lib.getByRole('button', { name: 'Start a chat with the output' }));
  await waitFor(() => w.asked.some(([m, at]) => m === 'POST' && at === '/chat'), 'the new chat');
  const box = page.locator('textarea[aria-label="Message composer"]').first();
  await waitFor(async () => /exit code 2[\s\S]*python3 count\.py[\s\S]*````\nTraceback/.test(await box.inputValue()), 'the output in the box');
  assert.ok(!w.asked.some(([, at]) => /prompt$/.test(at)), 'it was sent'); await o.shot('chat');
  assert.deepEqual(o.errors, []);
});
});
