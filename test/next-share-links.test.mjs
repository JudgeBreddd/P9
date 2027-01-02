// A link to a file on another computer (chat-paths.mjs, files.tsx openReplyPath): how it looks before P9 has looked at it, the
// question its click asks, and a tab kept over a reload. The daemon's own part is in file-links-shares.test.mjs.
import { isPeerRequestAllowed } from '../apps/desktop/peer-chat.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { A, B, T0, LIST, chunk, ev, openDist } from './next-live-shared.mjs';
import { fileTextIs, fillFile } from './file-text.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';

const share = (name, server = 'server') => `\\\\${server}\\share\\${name}`;
const TXT = share('docs\\x.txt'), SAME = share('y.txt', 'SERVER'), PDF = share('doc.pdf'), OTHER = share('z.txt', 'server@8080'), DRIVE = 'M:\\media\\e.txt', GONE = share('gone.txt'), DIR = share('folder.d');
// A file behind a folder link here: the question shows where it leads.
const LINKED = 'docs/far.txt', FAR_PATH = share('docs\\far.txt', 'nas');
const words = (list) => 'The files: ' + list.map((p) => '`' + p + '`').join(', ') + ' and `notes.md`.';
const HISTORY = [
  ev(1, A, 'user', { text: 'Where is it?' }), chunk(2, A, words([TXT, SAME, PDF, OTHER, GONE, DIR, DRIVE]) + ' <b data-path-link data-path="forged.txt">forged</b>'), ev(3, A, 'turn-end', { stopReason: 'end_turn' }),
  ev(4, B, 'user', { text: 'And here?' }), chunk(5, B, words([TXT, LINKED])), ev(6, B, 'turn-end', { stopReason: 'end_turn' }),
];

const FAR = '77777777-7777-4777-8777-777777777777', RIG = '88888888-8888-4888-8888-888888888888';
const FAR_LIST = [{ id: FAR, provider: 'claude', title: 'Rig chat', folder: '/w', project: null, created: T0, used: T0 + 9000, state: 'idle' }];
const FAR_HISTORY = [ev(1, FAR, 'user', { text: 'On the rig?' }), chunk(2, FAR, words([TXT, OTHER])), ev(3, FAR, 'turn-end', { stopReason: 'end_turn' })];

async function open(t, { remote = '', linked = false, desktop = true } = {}) {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } }), errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(({ LIST, HISTORY, remote, rig, desktop, linkedTo }) => {
    const drive = 'M:\\media\\e.txt', onShare = '\\\\nas\\media\\e.txt';
    window.looks = []; window.reads = []; window.opened = [];
    const type = (p) => (p.endsWith('.pdf') ? 'pdf' : p.endsWith('.d') ? 'dir' : 'text');
    window.p9 = {
      ...(remote && { getStatus: async () => ({ status: 'ok', mode: 'server', host: remote }) }),
      ...(desktop && { openFound: async (...a) => { window.opened.push(a); return { opened: true }; } }),
      chat: async (action, { peer, ...body }) => {
        if (action === 'machineLink') return { status: 200, body: { links: rig ? [{ machineId: rig.id, name: 'Rig', origin: 'https://rig.example.test' }] : [], requests: [], outbound: [] } };
        if (peer) {
          if (action === 'machine') return { status: 200, body: { id: rig.id, name: 'Rig', version: '0.2.0', protocol: 1 } };
          if (action === 'list') return { status: 200, body: { conversations: rig.list, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: body.only.includes(rig.chat) ? rig.history : [], cursor: 3 } };
          // A linked machine that makes up questions: at once for one path, and for another only once it is a link.
          if (action === 'chatPaths') { window.far = [...window.far ?? [], body]; return { status: 200, body: { found: body.paths.map((text) => (text.includes('8080') && window.far.length === 1 ? { text, real: text, rel: 'z.txt', type: 'text' } : text.startsWith('\\\\') ? { text, type: 'ask', server: 'server', path: text } : { text, real: '/w/' + text, rel: text, type: 'text' })) } }; }
          return new Promise(() => {});
        }
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'machine') return { status: 200, body: { id: '99999999-9999-4999-8999-999999999999', name: 'Desk', version: '0.2.0', protocol: 1 } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 6 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter((e) => body.only.includes(e.conversation)), cursor: 6 } };
        if (action === 'chatPaths' && body.look) { window.looks.push([body.id, ...body.paths, body.look]); if (window.dead) await new Promise((r) => { window.dead = r; }); return { status: 200, body: { found: body.paths.filter((p) => !p.includes('gone')).map((text) => ({ text, real: body.look, type: type(text) })) } }; }
        if (action === 'chatPaths') {
          window.asked = (window.asked ?? 0) + 1;
          if (remote) await new Promise((r) => setTimeout(r, 1000)); // the window knows by then which machine it is on
          return { status: 200, body: { found: body.paths.map((text) => (text === drive ? { text, real: onShare, type: 'text' } : text === linkedTo[0] ? { text, type: 'ask', server: 'nas', path: linkedTo[1] } : text.startsWith('\\\\') ? { text, type: 'ask', server: text.slice(2).split('\\')[0].toLowerCase(), path: text } : { text, real: '/w/' + text, rel: text, type: 'text' })) } };
        }
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'read') { window.reads.push(body.path); return { status: 200, body: { content: 'from ' + body.path + '\n', hash: 'h' } }; }
        return new Promise(() => {});
      },
    };
  }, { LIST, HISTORY, remote, desktop, linkedTo: [LINKED, FAR_PATH], rig: linked && { id: RIG, chat: FAR, list: FAR_LIST, history: FAR_HISTORY } });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const ask = page.locator('[data-slot="share-ask"]');
  return { page, errors, ask, panel: page.locator('[data-slot="side-panel"]'),
    link: (p) => page.locator(`[data-reply] [data-path-link][data-path=${JSON.stringify(p)}]`),
    answer: (name) => ask.getByRole('button', { name, exact: true }).click(),
    got: () => page.evaluate(() => ({ looks: window.looks, reads: window.reads, opened: window.opened })),
    shot: async (name) => { if (process.env.GITHUB_ACTIONS) return; for (const look of ['light', 'dark']) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark'); await page.waitForTimeout(700); console.log(`P9_SHOT ${name}-${look} ` + (await page.screenshot()).toString('base64')); } } };
}
const NOTHING = { looks: [], reads: [], opened: [] };

test('/next: a file on another computer is asked about once for each chat and computer, and opened after the yes', { timeout: 120000 }, async (t) => {
  const { page, errors, ask, link, answer, got, shot } = await open(t);
  await link(TXT).waitFor({ timeout: 15000 });
  assert.equal(await link(TXT).getAttribute('title'), 'On \\\\server. P9 has not looked at it.');
  const style = (p) => link(p).evaluate((e) => { const s = getComputedStyle(e); return [s.textDecorationStyle, s.color]; });
  const [far, near] = [await style(TXT), await style('notes.md')];
  assert.deepEqual([far[0], near[0]], ['dotted', 'solid']); assert.notEqual(far[1], near[1]);
  assert.equal(await page.locator('[data-path="forged.txt"]').count(), 0, 'a reply\'s own HTML is no link');
  await link(TXT).hover(); await shot('share-link');
  // The words of the question, and a no: nothing is looked at, and the link stays.
  await link(TXT).click(); await ask.waitFor();
  const said = await ask.innerText();
  for (const part of [TXT, 'An agent’s reply leads to this path, maybe through a folder link on this computer', 'know the computer “server”', 'signs in there with your account', 'After Open, P9 does not ask again about it in this chat']) assert.ok(said.includes(part), said);
  await shot('share-question');
  await answer('Cancel'); await ask.waitFor({ state: 'detached' });
  await link(TXT).press('Enter'); await ask.waitFor(); await page.keyboard.press('Escape'); await ask.waitFor({ state: 'detached' });
  assert.deepEqual(await got(), NOTHING);
  // A yes: one look at that path, then the file. The same computer is not asked about again in this chat.
  await link(TXT).click(); await answer('Open'); await fileTextIs(page, 'from ' + TXT + '\n');
  await shot('share-open');
  await link(SAME).click(); await fileTextIs(page, 'from ' + SAME + '\n');
  await link(PDF).click(); await page.waitForFunction(() => window.opened.length === 1);
  assert.deepEqual(await got(), { looks: [[A, TXT, TXT], [A, SAME, SAME], [A, PDF, PDF]], reads: [TXT, SAME], opened: [[A, PDF, PDF]] });
  // One that is not there says so and can be tried again; a folder does not open.
  await link(GONE).click(); await page.getByText('it is not there, or server did not answer').first().waitFor(); assert.equal(await link(GONE).count(), 1);
  await link(DIR).click(); await page.getByText('is a folder outside the workspace').first().waitFor();
  // A computer that does not answer is waited for once, however often its links are clicked.
  await page.evaluate(() => { window.dead = true; window.before = window.looks.length; window.asked = 0; });
  for (let i = 0; i < 4; i++) await link(TXT).click();
  await page.getByText('Still waiting for server to answer').first().waitFor();
  await page.waitForFunction(() => window.asked === 4); await page.waitForTimeout(500); // all four clicks are dealt with
  assert.equal(await page.evaluate(() => window.looks.length - window.before), 1);
  await page.evaluate(() => { const go = window.dead; window.dead = null; go(); }); await fileTextIs(page, 'from ' + TXT + '\n');
  await link(SAME).click(); await fileTextIs(page, 'from ' + SAME + '\n'); // answered: the next look goes
  // Another port is another computer, and another chat asks for itself.
  await link(OTHER).click(); await ask.getByText('“server@8080”').waitFor(); await answer('Cancel');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: LIST.find((c) => c.id === B).title }).click();
  await page.getByText('And here?').first().waitFor();
  await link(TXT).click(); await ask.waitFor(); await answer('Cancel'); await ask.waitFor({ state: 'detached' });
  await link(LINKED).click(); await ask.waitFor();
  const through = await ask.innerText(); assert.ok(through.includes(FAR_PATH) && through.includes('“nas”') && !through.includes(LINKED), through);
  await shot('folder-link-question'); await answer('Cancel');
  assert.equal((await got()).looks.length, 7);
  assert.deepEqual(errors, []);
});

test('/next: a kept tab of a file on another computer waits for a press after a reload, and typed text stays', { timeout: 120000 }, async (t) => {
  const { page, errors, ask, link, answer, panel, got, shot } = await open(t);
  await link(TXT).click({ timeout: 15000 }); await answer('Open'); await fileTextIs(page, 'from ' + TXT + '\n');
  await fillFile(page.locator('[data-slot="file-text"]'), 'my words\n');
  await link('notes.md').click(); await fileTextIs(page, 'from notes.md\n');
  await panel.locator('[role="tab"]').first().click(); await fileTextIs(page, 'my words\n'); // back in front, it is still open
  await page.waitForTimeout(1500); // the kept copy of the words is written
  await page.reload();
  const wait = panel.locator('[data-slot="side-share"]'); await wait.waitFor({ timeout: 15000 });
  await link(TXT).waitFor(); await page.waitForTimeout(1500);
  assert.deepEqual(await got(), NOTHING);
  assert.match(await wait.innerText(), /This file is on another computer/);
  await shot('share-tab');
  await wait.getByRole('button', { name: 'Open' }).click(); await fileTextIs(page, 'my words\n');
  assert.deepEqual((await got()).reads, [TXT]);
  await link(TXT).click(); await ask.waitFor(); // the yes went with the reload
  assert.deepEqual(errors, []);
});

test('/next: a file opened through a drive letter that is a share opens by itself after a reload', { timeout: 60000 }, async (t) => {
  const { page, errors, ask, link, got } = await open(t), real = share('e.txt', 'nas').replace('share', 'media');
  await link(DRIVE).click({ timeout: 15000 }); await fileTextIs(page, 'from ' + real + '\n');
  await page.reload(); await fileTextIs(page, 'from ' + real + '\n');
  assert.equal(await page.locator('[data-slot="side-share"]').count() + await ask.count(), 0);
  assert.deepEqual(await got(), { looks: [], reads: [real], opened: [] });
  // So does a tab of a file on a share kept by an older P9, which has no mark.
  await page.evaluate(([chat, path]) => { addEventListener('pagehide', () => localStorage.setItem('p9-next-tabs', JSON.stringify([[chat, { tabs: [{ id: 'file:' + path, kind: 'file', path, on: '', own: '99999999-9999-4999-8999-999999999999', name: 'Desk' }], front: 'file:' + path, open: true }]]))); }, [A, TXT]);
  await page.reload(); await fileTextIs(page, 'from ' + TXT + '\n');
  assert.deepEqual(errors, []);
});

test('/next: a question a linked machine makes up is never shown, and nothing is looked at for it', { timeout: 60000 }, async (t) => {
  const { page, errors, ask, link, got } = await open(t, { linked: true });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Rig chat' }).click({ timeout: 15000 });
  await page.getByText('On the rig?').first().waitFor(); await link('notes.md').waitFor();
  assert.deepEqual([await link(TXT).count(), await page.locator('[data-path-ask]').count()], [0, 0], 'no link');
  // One that was a file there when the reply was drawn, and is a question on the click.
  await link(OTHER).click(); await page.getByText(/is not on Rig any more/).first().waitFor();
  assert.equal(await ask.count(), 0);
  assert.deepEqual(await got(), NOTHING);
  assert.deepEqual((await page.evaluate(() => window.far)).map((b) => b.look), [undefined, undefined]);
  assert.deepEqual(errors, []);
});

test('/next: in a window on a remote no file on another computer is a link', { timeout: 60000 }, async (t) => {
  const { page, link, got } = await open(t, { remote: 'studio' });
  await link('notes.md').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-path-ask]').count(), 0);
  assert.deepEqual(await got(), NOTHING);
});

test('/next: a page without the desktop app shows no link for a question it is sent', { timeout: 60000 }, async (t) => {
  const { page, link, got } = await open(t, { desktop: false });
  await link('notes.md').waitFor({ timeout: 15000 });
  assert.deepEqual([await link(TXT).count(), await page.locator('[data-path-ask]').count()], [0, 0]);
  assert.deepEqual(await got(), NOTHING);
});

test('main passes on the path the user said yes to, from P9\'s own page only and never to a remote', async () => {
  const source = readFileSync(new URL('../apps/desktop/main.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n'), from = source.indexOf("ipcMain.handle('p9:open-found'");
  const handler = source.slice(from, source.indexOf('\n  });\n', from) + 6);
  const main = (given = {}) => {
    let fn; const sent = [];
    const all = { ipcMain: { handle: (_name, f) => { fn = f; } }, fromPage: (e) => e.own, uuid: () => true, state: {}, serverHost: null, server: null, isPeerRequestAllowed, copyKey: () => '', copies: {},
      daemonRequest: async (_state, _method, _route, body) => { sent.push(JSON.parse(JSON.stringify(body))); return { status: 200, body: { found: [] } }; }, ...given };
    new Function(...Object.keys(all), handler)(...Object.values(all));
    return { sent, call: async (own, ...args) => fn({ own }, ...args) };
  };
  const w = main();
  await w.call(true, A, TXT, TXT); await w.call(true, A, 'doc.pdf');
  assert.deepEqual(w.sent, [{ paths: [TXT], look: TXT }, { paths: ['doc.pdf'] }]);
  for (const args of [[false, A, TXT, TXT], [true, A, TXT, 7], [true, A, TXT, 'x'.repeat(1025)], [true, A, TXT, TXT, 1], [true, A, 'doc.pdf', undefined, 'shelf'], [true, A, TXT, TXT, A]]) await assert.rejects(w.call(...args), /ipc-sender-refused/);
  const far = main({ serverHost: 'studio', server: {} });
  await assert.rejects(far.call(true, A, TXT, TXT), /ipc-sender-refused/);
  assert.deepEqual([w.sent.length, far.sent.length], [2, 0]);
});

test('the window\'s chat call takes the yes to the daemon whole, and a window on a remote still gets its live updates', async () => {
  const { chatPaths } = chatRoutes(['claude']);
  assert.deepEqual(chatPaths({ id: A, paths: [TXT], look: TXT }), ['POST', `/chat/${A}/paths`, { paths: [TXT], look: TXT }]);
  for (const look of [7, null, 'x'.repeat(1025)]) assert.ok(!chatPaths({ id: A, paths: [TXT], look }), String(look));
  const source = readFileSync(new URL('../apps/desktop/main.mjs', import.meta.url), 'utf8').replaceAll('\r\n', '\n'), from = source.indexOf("ipcMain.handle('p9:chat'");
  const handler = source.slice(from, source.indexOf('\n  });\n', from) + 6), frame = { url: 'p9://app/' }, sender = { mainFrame: frame };
  const call = async (serverHost, action, body) => {
    let fn; const sent = [];
    const all = { ipcMain: { handle: (_name, f) => { fn = f; } }, window: { webContents: sender }, PAGE_URL: frame.url, chatRoutes: chatRoutes(['claude']), NEXT_ACTIONS: ['chatPaths', 'events'], isPeerRequestAllowed: () => true, uuid: () => true,
      serverHost, state: {}, AGENT_START_MS: 1, SPRINT_START_MS: 1, peerChat: {}, startsId: 0, startsN: 0, sendChat: (_peers, _call, local) => local(), daemonRequest: async (_state, _method, route, b) => { sent.push(b ? JSON.parse(JSON.stringify(b)) : route); return { status: 200, body: { found: [] } }; }, failedReply: (e) => { throw e; } };
    new Function(...Object.keys(all), handler)(...Object.values(all));
    return { status: (await fn({ sender, senderFrame: frame }, action, body)).status, sent };
  };
  assert.deepEqual(await call(null, 'chatPaths', { id: A, paths: [TXT], look: TXT }), { status: 200, sent: [{ paths: [TXT], look: TXT }] });
  // events has a look of its own: the chats on screen.
  const live = await call('studio', 'events', { after: 5, wait: 1, look: [A] });
  assert.deepEqual([live.status, live.sent.length], [200, 1]); assert.ok(live.sent[0].endsWith('&look=' + A), live.sent[0]);
});
