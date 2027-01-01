// What the Library page's test files share: the daemon they keep in memory, and the page opened over it.
import assert from 'node:assert/strict';
import { openDist } from './next-live-shared.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { MACHINES_STORAGE_KEY } from '../apps/web/src/next/machines.mjs';

export const uid = (n) => `${String(n).padStart(8, '0')}-0000-4000-8000-000000000000`;
export const [GARDEN, KITCHEN, SHOP, CHAT, JOB, MINE, AGENTS, WATER, LIST, DAMAGED] = [1, 2, 3, 11, 21, 22, 23, 31, 32, 33].map(uid);
export const T0 = Date.UTC(2026, 11, 3, 15), soon = (h) => new Date(Date.now() + h * 3600_000).toISOString();
export const project = (id, name) => ({ id, name, archived: false, work: { kind: 'p9', folder: null }, folder: '/w/' + name.toLowerCase(), found: true, agentFiles: [], instructions: '', files: [], sprints: [] });
export const macro = (id, name, more = {}) => ({ id, rev: 'r1', name, kind: 'command', command: 'npm run ' + name.toLowerCase().replace(/ /g, '-'), trusted: true, ...more });
export const world = () => ({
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
export async function answer(w, method, url, body) {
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
export const silent = async (page, seconds) => { for (let i = 0; i < seconds; i++) { await page.clock.runFor(1000); await page.waitForTimeout(30); } };
export async function open(t, { w = world(), peer, phone = false, clock = false } = {}) {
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

// Rig with one project, Barn, and its page open. here: what this computer's own P9 was asked about Barn.
export const barnPage = async (t) => {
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
export const BOXES = ['Project name', 'What it is about', 'Label for Needs me', 'Instructions', 'Clone from', 'Setup command', 'Skill folder'];
export const LISTS = ['decisions', 'pageIdeas', 'schedules', 'macros'], ADDS = ['Add idea', 'New job', 'New macro', 'New chat', 'Add files', 'New sprint', 'Delete project…'];
export const GONE = "Rig can't be reached. What was last read stays here. Nothing can be saved until its machine is back.";
