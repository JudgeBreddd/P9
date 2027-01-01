// The Updates popover with linked machines: the words of each machine's state (fleet-rows.mjs), and the list on a desktop
// and on a signed-in phone. The daemon's half runs for real in fleet-update-peers.test.mjs; here its answers are stood in for.
import test from 'node:test';
import assert from 'node:assert/strict';
import { fleetLines } from '../apps/web/src/next/fleet-rows.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { passkeyDevice, enrollDevice } from './helpers.mjs';
import { startPeer, linkPeers } from './link-peers.mjs';
import { openDist } from './next-live-shared.mjs';

const OLD = '0.2.0', NEW = '0.2.1';
const at = (state, more = {}) => ({ state, version: state === 'current' ? NEW : OLD, behind: state !== 'current', ...more });
const waits = { state: 'current', version: OLD, behind: true };
const NAMES = ['Home Server', 'Studio Rig', 'Living Room Mac Mini', 'Old Laptop'];
// p9: this machine's state, then each other's; null: off and never heard, 'old': its P9 has no such route.
function view(p9, { press = null, approved = press ? { p9: { stable: NEW, nightly: null, at: 1 } } : {}, claude = '2.1.400', offline = {} } = {}) {
  const programs = { claude: at('current', { version: '2.1.400', behind: claude !== '2.1.400' }), codex: at('current', { version: '0.180.0' }), agy: at('current', { version: '1.6.4' }) };
  return { newest: { stable: NEW, nightly: null }, approved, press,
    programs: [{ id: 'claude', name: 'Claude Code', newest: claude }, { id: 'codex', name: 'Codex', newest: '0.180.0' }, { id: 'agy', name: 'Antigravity', newest: '1.6.4' }],
    machines: p9.map((s, i) => ({ id: 'm' + i, ...(i ? { name: NAMES[i - 1] } : { here: true }), on: !!s && !offline[i], ...(s === 'old' ? { old: true } : {}), products: s && s !== 'old' ? { p9: s, ...programs } : {} })) };
}
const line = (v, id = 'p9') => fleetLines(v).find((l) => l.id === id), texts = (v) => line(v).rows.map((r) => r.text);
const going = { phase: 'rest', first: 'm1' };

test('each product is one line with how many machines need it, and each machine says how it is', () => {
  const out = view([waits, waits, at('current'), null, 'old']);
  assert.deepEqual([line(out).note, line(out).action, line(out).need], [`P9 ${NEW} is out. 2 machines need it.`, 'Update', 2]);
  assert.deepEqual(texts(out), [`Has ${OLD}`, `Has ${OLD}`, 'Up to date', 'Offline', 'Its P9 is too old. Update it on that machine once.']);
  const one = view([at('current'), waits]);
  assert.equal(line(one).note, `P9 ${NEW} is out. 1 machine needs it.`);

  const under = view([at('waiting'), at('waiting-turns', { turns: 1 }), at('building'), null, at('restarting')], { press: going });
  assert.deepEqual(texts(under), ['Updates last', 'Waiting for 1 chat', 'Updating…', "Offline. Updates when it's back.", 'Restarting…']);
  assert.deepEqual([line(under).action, line(under).busy], ['Updating…', true]);
  assert.deepEqual(texts(view([at('waiting'), at('downloading'), waits], { press: { phase: 'first', first: 'm1' } })), ['Updates last', 'Updating…', 'Waiting its turn']);
  assert.deepEqual(texts(view([at('current'), at('asking'), at('later'), at('waiting-open')], { press: going })),
    ['Up to date', 'Asking on that machine', 'Put off there. Asks again within the hour.', 'Updates when P9 is opened there']);

  const failed = view([at('current'), at('failed', { error: 'build-failed' }), at('rolled-back', { error: 'swap-failed' }), at('skipped', { error: 'local-changes' })], { press: { phase: 'done', first: 'm1' } });
  assert.deepEqual(texts(failed), ['Up to date', 'Did not update: build failed', `Went back to ${OLD}: the new version could not be put in place`, 'Skipped: its source folder has changes of its own']);
  assert.deepEqual(line(failed).rows.map((r) => !!r.retry), [false, true, true, true]);
});

test('a first machine that failed says so, and the others say they were not started', () => {
  const v = view([waits, waits, waits, null], { press: { phase: 'stopped', first: 'm1', error: 'no-answer' } });
  assert.equal(line(v).note, `P9 ${NEW} stopped after the first machine. No other machine was touched.`);
  assert.deepEqual(texts(v), [`Not started (has ${OLD})`, 'Did not update: it stopped answering', `Not started (has ${OLD})`, 'Offline']);
  assert.equal(line(v).action, 'Update', 'a press starts it again');
});

const noFile = (file = 'mac-arm64', other = false, more = {}) => ({ state: 'current', version: OLD, behind: false, file, none: { version: NEW, other }, ...more });
test('a machine whose system or chip the release has no file for says so, with no button and no count', () => {
  const v = view([at('current'), noFile(), noFile('mac-x64', true), noFile('windows-arm64', true)]);
  assert.deepEqual(texts(v), ['Up to date', `No Mac version of ${NEW} yet`, `No Intel Mac version of ${NEW} yet`, `No Arm Windows version of ${NEW} yet`]);
  assert.deepEqual([line(v).need, line(v).action, line(v).busy, line(v).done, line(v).bad], [0, null, false, false, false]);
  assert.ok(line(v).rows.every((r) => !r.retry && r.tone !== 'bad'));
  const some = view([waits, noFile()]);
  assert.equal(line(some).note, `P9 ${NEW} is out. 1 machine needs it.`);
  assert.deepEqual(texts(view([at('downloading'), noFile(), noFile()], { press: going, offline: { 2: true } })).slice(1), [`No Mac version of ${NEW} yet`, `No Mac version of ${NEW} yet`]);
});

test('nothing to do shows no machines; a machine that was off when Update was pressed stays shown', () => {
  const v = view([at('current'), at('current')]);
  assert.deepEqual(fleetLines(v).map((l) => [l.id, l.note, l.action, l.done, l.rows.length]), [['p9', `P9 ${NEW} is the newest.`, null, true, 0], ['claude', 'Claude Code 2.1.400 is the newest.', null, true, 0],
    ['codex', 'Codex 0.180.0 is the newest.', null, true, 0], ['agy', 'Antigravity 1.6.4 is the newest.', null, true, 0]]);
  assert.deepEqual(texts(view([at('current'), null], { press: { phase: 'done', first: null } })), ['Up to date', "Offline. Updates when it's back."]);
  assert.equal(line({ ...v, newest: null }).note, 'Could not check for a newer P9.');
  // On Nightly the version named is Nightly's.
  const beta = view([at('current', { nightly: true, version: OLD, behind: true }), at('current')]);
  assert.equal(line({ ...beta, newest: { stable: NEW, nightly: '0.2.2-beta.1' } }).note, 'P9 0.2.2-beta.1 is out. 1 machine needs it.');
});

const SLOW = view([at('waiting', { stuck: true }), at('downloading', { stuck: true }), at('building', { stuck: true }), at('skipped', { error: 'press-stopped' })], { press: { phase: 'done', first: 'm1' } });
const program = (v, i, state) => { v.machines[i].products.claude = { version: '2.1.390', behind: true, ...state }; return v; }, HANGS = { state: 'failed', error: 'does-not-finish' };
const FILES = program(view([at('waiting'), at('waiting', { stuck: true, files: true })], { press: going }), 1, { state: 'downloading' });
const PROGRAM = program(view([at('current'), at('current')]), 1, HANGS), HERE = program(view([at('current'), at('current')]), 0, HANGS);
test('a machine that does not finish is named, and a newer release can be pressed during an update', () => {
  const v = view([at('current'), at('waiting', { stuck: true }), at('current')], { press: { phase: 'done', first: 'm2' } });
  assert.deepEqual(texts(v), ['Up to date', 'Does not finish. Restart P9 on that machine.', 'Up to date']);
  assert.deepEqual([line(v).bad, line(v).busy, line(v).action, line(v).rows[1].tone], [false, false, 'Update', 'bad']);
  assert.deepEqual(texts(SLOW), ['Does not finish. Restart P9.', 'Does not finish. Still downloading.', 'Does not finish. Still building.', 'Skipped: stopped, or replaced by a newer one']);
  assert.deepEqual(texts(view([at('current'), at('restarting', { stuck: true }), at('waiting-turns', { stuck: true, turns: 1 })], { press: going })).slice(1), ['Does not finish. Restart P9 on that machine.', 'Does not finish. Still waiting for 1 chat.']);
  const of = (v, i) => line(v, 'claude').rows[i], NAMED = 'Its files do not answer. Look for an open question from the system';
  assert.deepEqual(texts(FILES), ['Updates last', NAMED + ' there.']); assert.equal(of(FILES, 1).text, NAMED + ' there.');
  for (const state of [{ state: 'downloading' }, HANGS]) { const v = program(view([at('current', { files: true }), at('current', { files: true })]), 1, state); assert.equal(of(v, 1).text, NAMED + ' there.'); assert.equal(of(program(v, 0, state), 0).text, NAMED + '.'); }
  for (const [v, i] of [[PROGRAM, 1], [HERE, 0]]) assert.deepEqual([of(v, i).text, of(v, i).retry], ['Did not update: it does not finish. Its P9 needs a restart', true]);
  const old = view([at('waiting'), at('building')], { press: going }); assert.deepEqual([line(old).locked, line(old).action], [true, 'Updating…']);
  const newer = view([at('waiting'), at('building')], { press: going, approved: { p9: { stable: '0.2.0-beta.9', nightly: null, at: 1 } } });
  assert.deepEqual([line(newer).busy, line(newer).locked, line(newer).action], [true, false, 'Update']);
});

test('a page may ask how the machines are, or name a product, and nothing more', () => {
  const { fleetUpdates } = chatRoutes(['claude']);
  assert.deepEqual(fleetUpdates({}), ['GET', '/machines/updates']);
  assert.deepEqual(fleetUpdates({ product: 'all' }), ['POST', '/machines/updates', { product: 'all' }]);
  for (const no of [{ product: 'p9', version: NEW }, { product: '../x' }, { product: null }, { version: NEW }]) assert.ok(!fleetUpdates(no), JSON.stringify(no));
});

const PICTURES = [
  ['out', view([waits, waits, at('current'), null, 'old'], { claude: '2.1.410' })],
  ['going', view([at('waiting'), at('waiting-turns', { turns: 2 }), at('building'), null, at('restarting')], { press: going })],
  ['asking', view([at('current'), at('asking'), at('later'), at('waiting-open')], { press: going })],
  ['failed', view([at('current'), at('failed', { error: 'build-failed' }), at('rolled-back', { error: 'swap-failed' }), at('skipped', { error: 'local-changes' })], { press: { phase: 'done', first: 'm1' } })],
  ['stuck', view([at('waiting'), at('current'), at('waiting', { stuck: true }), at('current')], { press: going })],
  ['newer', view([at('waiting'), at('current'), at('waiting', { stuck: true })], { press: going, approved: { p9: { stable: '0.2.0-beta.9', nightly: null, at: 1 } } })],
  ['slow', SLOW],
  ['files', FILES],
  ['program', PROGRAM],
  ['here', HERE],
  ['stopped', view([waits, waits, waits, null], { press: { phase: 'stopped', first: 'm1', error: 'no-answer' } })],
  ['current', view([at('current'), at('current'), at('current')])],
  ['nofile', view([waits, at('current'), noFile('mac-x64', true), noFile()])],
];
// What's new, from the popover's title line: this version's notes, whole, with the way back to the popover.
async function readNotes(page, pop, name) {
  const { WHATS_NEW } = await import('../apps/web/src/whats-new.mjs'), notes = page.locator('[data-slot="whats-new"]'), button = pop.getByRole('button', { name: "What's new", exact: true });
  const [title, small] = await Promise.all([pop.locator('[data-slot="popover-title"]').boundingBox(), button.boundingBox()]);
  assert.ok(small.y >= title.y - 1 && small.y + small.height <= title.y + title.height + 1, 'inside the title line: ' + JSON.stringify([title, small]));
  await button.click();
  await notes.getByRole('heading', { name: "What's new in " + WHATS_NEW.version, exact: true }).waitFor();
  assert.deepEqual(await notes.locator('li').allTextContents(), WHATS_NEW.changes);
  assert.equal(await notes.locator('[data-slot="ping-ask"]').count(), 0);
  await notes.evaluate((e) => Promise.all(e.getAnimations().map((a) => a.finished.catch(() => {}))));
  const box = await notes.boundingBox(), { width, height } = page.viewportSize();
  assert.ok(box.x >= 0 && box.y >= 0 && box.x + box.width <= width && box.y + box.height <= height, JSON.stringify(box));
  if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT notes-${name} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
  await notes.getByRole('button', { name: 'Close', exact: true }).click();
  await notes.waitFor({ state: 'detached' }); await pop.waitFor();
  return { notes, button };
}
// It follows a new window size a moment later: a click before that can miss.
const still = (pop) => pop.evaluate((e) => new Promise((done) => {
  let was = '', same = 0;
  const look = () => { const { x, y, width, height } = e.getBoundingClientRect(), is = [x, y, width, height, e.getAnimations().length].join(); same = is === was ? same + 1 : 0; was = is; if (same < 15) requestAnimationFrame(look); else done(); };
  look();
}));
async function pictures(page, pop, name, set) {
  for (const [what, v] of PICTURES) {
    await set(v);
    await pop.getByText(line(v).note).waitFor({ timeout: 15000 });
    const wide = await pop.evaluate((e) => [e, ...e.querySelectorAll('li, button')].filter((x) => x.scrollWidth > x.clientWidth + 1).map((x) => x.textContent));
    assert.deepEqual(wide, [], what + ' fits its width');
    for (const dark of [true, false]) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
      await page.waitForTimeout(250);
      if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT fleet-${name}-${what}-${dark ? 'dark' : 'light'} ` + (await page.screenshot({ type: 'png' })).toString('base64'));
    }
  }
}

test('the desktop\'s Updates popover: one press for all machines, Try again, and a machine on its own keeps its own rows', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t), page = await (await browser.newContext({ viewport: { width: 1440, height: 900 } })).newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  let now = PICTURES[0][1], answer = { status: 202, body: { missed: [] } };
  const pressed = [];
  await page.exposeFunction('__fleet', (product) => { if (!product) return { status: 200, body: now }; pressed.push(product); return answer; });
  await page.addInitScript(() => {
    window.p9 = { openLink: async (href) => { window.__opened = href; }, version: '0.2.0', updates: async () => ({ state: 'idle' }), server: async () => ({ host: null, connected: false, hosts: [], remotes: [], keep: {}, noKey: [], self: 'here', names: {} }),
      chat: async (action, body) => (action === 'fleetUpdates' ? window.__fleet(body?.product) : action === 'programs' ? { status: 200, body: { programs: [] } } : { status: 503, body: { error: 'daemon-unavailable' } }) };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const button = page.locator('[data-slot="sidebar-footer-updates"]'), pop = page.locator('[data-slot="updates"]');
  const reopen = async () => { await button.click(); await pop.waitFor({ state: 'detached' }); await button.click(); };
  await button.click();
  await pop.getByRole('button', { name: 'Update P9', exact: true }).waitFor();
  await pop.getByRole('button', { name: 'Update all', exact: true }).click();
  await pop.getByRole('button', { name: 'Update Claude Code', exact: true }).click();
  assert.deepEqual(pressed, ['all', 'claude']);
  answer = { status: 202, body: { missed: ['codex'] } };
  await pop.getByRole('button', { name: 'Update all', exact: true }).click();
  await pop.getByText('Could not check for the newest Codex, so that was not started.').waitFor();
  answer = { status: 502, body: { error: 'check-failed' } };
  await pop.getByRole('button', { name: 'Update P9', exact: true }).click();
  await pop.getByText('Could not check for the newest version. Try again in a minute.').waitFor();
  now = PICTURES[3][1]; answer = { status: 202, body: { missed: [] } }; pressed.length = 0;
  await reopen();
  await pop.getByRole('button', { name: 'Try again', exact: true }).first().click();
  assert.deepEqual(pressed, ['p9']);
  const { notes, button: news } = await readNotes(page, pop, 'desktop');
  await news.click(); await notes.waitFor(); await page.keyboard.press('Escape'); await notes.waitFor({ state: 'detached' }); await pop.waitFor();
  await news.click(); await notes.getByRole('button', { name: 'Full list of changes' }).click();
  assert.equal(await page.evaluate(() => window.__opened), 'https://github.com/JudgeBreddd/P9/releases', 'a copy run from source has no release of its own');
  await notes.getByRole('button', { name: 'Close', exact: true }).click();
  await pictures(page, pop, 'desktop', async (v) => { now = v; await reopen(); });
  // More rows than the window is high: the list stays inside it and scrolls, Update all included.
  await page.setViewportSize({ width: 1440, height: 420 }); await still(pop);
  now = PICTURES[0][1]; await reopen();
  await still(pop);
  const box = await pop.boundingBox();
  assert.ok(box.y >= 0 && box.y + box.height <= 420, JSON.stringify(box));
  assert.ok(await pop.evaluate((e) => e.scrollHeight > e.clientHeight), 'it scrolls');
  for (const name of ['Update Antigravity', 'Update all']) { const b = pop.getByRole('button', { name, exact: true }); if (await b.count()) { await b.scrollIntoViewIfNeeded(); await b.click({ trial: true }); } }
  await page.setViewportSize({ width: 1440, height: 900 }); await still(pop);
  now = { ...view([waits]) };
  await reopen();
  await pop.getByRole('button', { name: 'Check now', exact: true }).waitFor();
  assert.equal(await pop.locator('[data-slot="fleet-product"]').count(), 0, 'one machine: its own rows');
  // A version with no notes, and notes that do not load: a few words, and the link stays.
  for (const [answer, says] of [[{ contentType: 'text/javascript', body: 'export const WHATS_NEW = { version: "9.9.9", changes: [] };' }, 'This version has no notes.'], [null, 'The notes could not be read.']]) {
    await page.route(/whats-new[^/]*\.js/, (r) => (answer ? r.fulfill(answer) : r.abort()));
    await page.reload(); await button.click(); await news.click();
    await notes.getByText(says, { exact: true }).waitFor();
    await notes.getByRole('button', { name: 'Full list of changes' }).click();
    assert.equal(await page.evaluate(() => window.__opened), 'https://github.com/JudgeBreddd/P9/releases' + (answer ? '/tag/v9.9.9' : ''));
    await page.unroute(/whats-new[^/]*\.js/);
  }
  assert.deepEqual(errors, []);
});

test('a signed-in phone has the same list, from its real daemon, and loads again once that runs the new version', { timeout: 180000 }, async (t) => {
  const [a, b] = await Promise.all([startPeer(t, 'home'), startPeer(t, 'studio')]);
  await b.desk('/machine', 'POST', { name: 'Studio Rig', kind: 'desktop' });
  const { browser } = await openDist(t), phone = await passkeyDevice(browser, a, 'pocket', { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  const session = await enrollDevice(a, phone), { page } = phone;
  await phone.context.addCookies([{ name: 'p9s', value: session.token, url: a.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  assert.equal((await linkPeers(a, b)).status, 200);
  let now = null;
  await page.route('**/machines/updates', (r) => (now ? r.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(now) }) : r.continue()));
  await page.goto(a.origin + '/next/');
  await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf);
  await page.reload();
  const pop = page.locator('[data-slot="updates"]');
  const open = async () => { await page.getByRole('button', { name: 'Open threads sidebar', exact: true }).click({ timeout: 30000 }); await page.locator('[data-slot="sidebar-footer-updates"]').click(); };
  const said = page.waitForResponse('**/machines/updates');
  await open();
  await pop.getByText('Update works on all your linked machines.', { exact: false }).waitFor({ timeout: 20000 });
  assert.deepEqual((await (await said).json()).machines.map((m) => m.name ?? null), [null, 'Studio Rig']);
  await readNotes(page, pop, 'phone');
  await pictures(page, pop, 'phone', async (v) => { now = v; await page.reload(); await open(); });
  now = view([waits, at('current')]);
  await page.reload(); await open(); await pop.getByText('1 machine needs it', { exact: false }).waitFor();
  const loads = page.waitForEvent('load', { timeout: 20000 });
  now = view([at('current'), at('current')]);
  await loads;
});
