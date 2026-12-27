// Add this machine to my others, on screen: the button and its code, the request's notice and card, what still joins, a pair
// that is not linked, and taking a machine off all of them. test/add-machine.test.mjs and test/link-group.test.mjs hold the daemon's side.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist } from './next-live-shared.mjs';

const skip = process.platform === 'win32';
const id = (n) => `00000000-0000-4000-8000-00000000000${n}`;
const DESK = { id: id(1), name: 'desk' }, NAS = { id: id(2), name: 'nas', online: true }, LAPTOP = { id: id(3), name: 'laptop', online: false }, STUDIO = { id: id(4), name: 'studio', online: true };
const link = (m, more = {}) => ({ machineId: m.id, name: m.name, origin: `https://${m.name}.tail1234.ts.net`, created: Date.UTC(2026, 11, 26, 12), introducedBy: null, ...more });
const nothing = () => ({ links: [], requests: [], outbound: [], group: { me: DESK, members: [], joining: [], gaps: [], asks: [] } });

// A window whose daemon is a stand-in: `now.body` is what it lists, `now.add` the button's progress, `sent` every other call.
async function open(t, now, { width = 1440, height = 900 } = {}) {
  const { server, browser } = await openDist(t);
  const tab = await browser.newPage({ viewport: { width, height } }), sent = [], errors = [];
  tab.on('pageerror', (e) => errors.push(e.message));
  await tab.exposeFunction('__p9Primary', (action, payload = {}) => {
    if (action === 'machine') return { status: 200, body: { version: '0.2.0', protocol: 1 } };
    if (action !== 'machineLink') return { status: 503, body: { error: 'daemon-unavailable' } };
    if (!Object.keys(payload).length) return { status: 200, body: now.body };
    if (payload.add === null) return { status: 200, body: now.add ?? { phase: 'idle' } };
    if (payload.tailnet) return { status: 200, body: { suffix: 'tail1234.ts.net', machines: [] } };
    if (payload.ssh === null) return { status: 200, body: { phase: 'idle' } };
    if ('address' in payload || 'settings' in payload) return { status: 404, body: {} };
    sent.push(payload);
    return now.answer?.(payload) ?? { status: 200, body: { peerNotified: true } };
  });
  await tab.addInitScript(() => {
    window.p9 = {
      version: '0.2.0',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, bento: true }, pet: {}, name: '' }),
      setSettings: async (s) => s,
      server: async () => ({ host: '', connected: true, hosts: [], remotes: [], self: 'desk', names: {} }),
      remotes: async () => ({ remotes: [], names: {} }),
      mission: async () => ({ status: 200, body: { queue: [] } }),
      chat: (action, payload) => window.__p9Primary(action, payload),
    };
  });
  await tab.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const section = tab.locator('[data-slot="settings-machines"]');
  return { tab, sent, errors, section,
    settings: async () => {
      await tab.locator('[data-slot="sidebar-footer-settings"]').click();
      await tab.getByRole('button', { name: 'Remote Connect' }).click();
      await section.waitFor({ timeout: 20000 });
    },
    shots: async (name, at) => {
      await at?.scrollIntoViewIfNeeded();
      for (const dark of [false, true]) {
        await tab.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
        await tab.waitForTimeout(500);
        // On a busy machine the colours are still changing by then.
        await tab.waitForFunction(() => !document.getAnimations().some((a) => a instanceof CSSTransition && a.playState !== 'finished'));
        if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${dark ? 'dark' : 'light'} ` + (await tab.screenshot({ type: 'png' })).toString('base64'));
      }
    } };
}

test('/next UI: Add this machine to my others is one press to a code, and a slow first certificate says so and can be tried again', { timeout: 120000, skip }, async (t) => {
  const now = { body: nothing(), answer: (p) => (p.add ? { status: 202, body: now.add } : null) };
  const { tab, section, settings, shots, sent, errors } = await open(t, now);
  await settings();
  const add = section.locator('[data-slot="add-machine"]'), press = (name) => add.getByRole('button', { name, exact: true }).click();
  await add.getByRole('button', { name: 'Add this machine to my others' }).waitFor();
  await section.getByText(/No other computer of yours is on this tailnet/).waitFor();
  await shots('o764-button', add);
  now.add = { phase: 'address' };
  await press('Add this machine to my others');
  await add.getByText("Getting this machine's private address. The first time can take a few minutes.").waitFor();
  assert.deepEqual(sent, [{ add: true }]);
  now.add = { phase: 'failed', error: 'address-slow' };
  await add.getByText('Tailscale can take a few minutes to make its first certificate. Try again in a few minutes.').waitFor();
  await shots('o764-slow-certificate', add);
  now.add = { phase: 'asking', on: 'nas' };
  await press('Try again');
  await add.getByText('Asking nas…').waitFor();
  now.add = { phase: 'waiting', on: 'nas', id: id(9), code: '482913', others: [{ name: 'studio', address: 'studio.tail1234.ts.net' }] };
  now.body = { ...nothing(), outbound: [{ id: id(9), peerOrigin: 'https://nas.tail1234.ts.net', code: '482913', state: 'pending', expires: Date.now() + 600_000 }] };
  await add.getByText('482913').waitFor();
  await add.getByText('Approve this on any of your other machines or your phone.').waitFor();
  assert.equal(await section.getByText('482913').count(), 1, 'its code is on screen once');
  await shots('o764-code', add);
  await press('Ask studio instead');
  assert.deepEqual(sent.at(-1), { add: 'studio.tail1234.ts.net' });
  now.body = { ...nothing(), links: [link(NAS)], group: { ...nothing().group, members: [NAS] } };
  now.add = { phase: 'done', on: 'nas', machineId: NAS.id };
  await add.getByText('Linked with nas. Your other machines join by themselves.').waitFor();
  await section.locator(`[data-slot="machine-row"][data-machine="${NAS.id}"]`).waitFor({ timeout: 15000 });
  assert.deepEqual(errors, []);
  await tab.close();
});

test('/next UI: a machine that asks to join shows a notice with its card, and Approve sends the machines the card named', { timeout: 120000, skip }, async (t) => {
  const ask = { id: id(8), name: 'studio', code: '271828', machineId: STUDIO.id, origin: 'https://studio.tail1234.ts.net', state: 'pending', expires: Date.now() + 600_000, members: [{ id: id(5), name: 'attic' }] };
  const group = { ...nothing().group, members: [NAS, LAPTOP] };
  const now = { body: { ...nothing(), links: [link(NAS), link(LAPTOP)], group: { ...group, members: [NAS, LAPTOP, { id: id(6), name: 'cellar' }], asks: [{ ...ask, on: NAS.id, linked: [{ id: LAPTOP.id, name: 'laptop' }] }] } } };
  const { tab, section, settings, shots, sent, errors } = await open(t, now);
  await tab.getByText('studio wants to join your machines. Code 271828').first().waitFor({ timeout: 20000 });
  await shots('o764-notice');
  await tab.getByRole('button', { name: 'Open', exact: true }).click();
  const card = tab.locator('[data-slot="alert-window"] [data-slot="join-card"]');
  await card.waitFor();
  // Asked of nas: that one first, then this one, then the rest of its own list, so not cellar, which only this one knows.
  assert.deepEqual(await card.locator('li').allTextContents(), ['nas', 'desk', 'laptop (offline, joins when it is back)']);
  await card.getByText('It is linked with attic already, so that one joins too.').waitFor();
  await shots('o764-card', card);
  await card.getByRole('button', { name: 'Approve machine studio' }).click();
  assert.deepEqual(sent, [{ approve: ask.id, with: [DESK.id, LAPTOP.id, id(5)] }]);
  // Answered on another machine: the notice and its window go away by themselves.
  now.body = { ...now.body, group };
  await tab.locator('[data-slot="alert-window"]').waitFor({ state: 'detached', timeout: 20000 });

  // Only link with the asked one names nobody else.
  now.body = { ...now.body, requests: [{ ...ask, id: id(7), members: [] }] };
  await settings();
  const row = section.locator('[data-slot="machine-link-requests"]');
  await row.getByRole('button', { name: 'Only link with desk' }).click();
  assert.deepEqual(sent.at(-1), { approve: id(7) });
  await row.getByRole('button', { name: 'Refuse machine studio' }).click();
  assert.deepEqual(sent.at(-1), { refuse: id(7) });
  // Then it was added, by nas: one notice, which says so.
  now.body = { ...nothing(), links: [link(NAS), link(LAPTOP), link(STUDIO, { introducedBy: NAS.id })], group: { ...group, members: [NAS, LAPTOP, STUDIO] } };
  await tab.getByText('studio was added to your machines, through nas.').first().waitFor({ timeout: 20000 });
  // The window works on another P9 from here on: what is linked there was not just added.
  now.body = { ...nothing(), links: [link(DESK)], group: { ...nothing().group, me: { id: NAS.id, name: 'nas' }, members: [DESK] } };
  await tab.waitForFunction((key) => localStorage.getItem(key), 'p9-added-machines:' + NAS.id, { timeout: 20000 });
  assert.equal(await tab.getByText('desk was added to your machines').count(), 0);
  assert.deepEqual(errors, []);
});

test('/next UI: Your machines says what still joins, links a pair that is not linked, and removes a machine from all of them', { timeout: 120000, skip }, async (t) => {
  const ATTIC = { id: id(5), name: 'attic', online: true };
  const now = { body: { ...nothing(), links: [link(NAS), link(LAPTOP), link(STUDIO, { introducedBy: NAS.id })],
    group: { me: DESK, members: [NAS, { ...LAPTOP, old: true }, STUDIO], asks: [], gaps: [[DESK, ATTIC], [LAPTOP, ATTIC]],
      joining: [{ a: STUDIO.id, b: LAPTOP.id, names: ['studio', 'laptop'], why: 'offline', late: [LAPTOP.id] }, { a: STUDIO.id, b: NAS.id, names: ['studio', 'nas'], why: 'old', late: [NAS.id] }] } } };
  const { tab, section, settings, shots, sent, errors } = await open(t, now);
  await settings();
  await section.getByText('studio and laptop: joins when laptop is back on.').waitFor();
  await section.getByText('Update P9 on nas, then it links with studio by itself.').waitFor();
  await section.getByText(/Added by nas/).waitFor();
  const gap = section.locator('[data-slot="machine-gap"]');
  assert.equal(await gap.count(), 1, 'one line for the machine that both pairs share');
  await gap.getByText('attic is not linked with desk and laptop.').waitFor();
  assert.equal(await section.getByText(/No other computer of yours/).count(), 0, 'not said beside machines that are linked');
  await shots('o764-gap', gap);
  await gap.getByRole('button', { name: 'Link them' }).click();
  assert.deepEqual(sent, [{ join: ATTIC.id, with: [DESK.id, LAPTOP.id] }]);

  const dialog = tab.locator('[data-slot="remove-machine"]'), unlink = () => section.getByRole('button', { name: 'Unlink machine nas' }).click();
  await unlink();
  await dialog.getByText('Also remove what nas added: studio').waitFor();
  await dialog.getByText('laptop has an older P9, which stays linked with nas until you unlink it there.').waitFor();
  await shots('o764-remove');
  await dialog.getByRole('button', { name: 'Only unlink from this machine' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(sent.at(-1), { unlink: NAS.id });
  await unlink();
  await dialog.getByRole('checkbox').click();
  await dialog.getByRole('button', { name: 'Remove from my machines' }).click();
  await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(sent.at(-1), { remove: NAS.id, also: [STUDIO.id] });
  assert.deepEqual(errors, []);
});
