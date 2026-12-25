// The PR view's Artifacts tab: the daemon reads a pull request's artifacts and fetches their pictures (a stand-in gh and
// a stand-in fetch), and the built /next draws them.
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { deflateSync, crc32 } from 'node:zlib';
import { createGit, LIMITS } from '../apps/server/git-actions.mjs';
import { chatRoutes, NEXT_ACTIONS } from '../apps/desktop/chat-routes.mjs';
import { openDist, smallButtons, LIST, HISTORY } from './next-live-shared.mjs';
import { linkName } from './helpers.mjs';

const HEAD = 'a'.repeat(40), OLD = 'abc1234' + 'b'.repeat(33);
const asset = (n) => `0000000${n}-0000-4000-8000-000000000000`;
const at = (n) => 'https://github.com/user-attachments/assets/' + asset(n);
const STORE = 'https://github-production-user-asset-6210df.s3.amazonaws.com/';
const JPEG = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
// A real picture of one colour, so the page draws it.
const png = (w, h, rgb) => {
  const chunk = (type, data) => { const body = Buffer.concat([Buffer.from(type), data]), out = Buffer.alloc(body.length + 8); out.writeUInt32BE(data.length); body.copy(out, 4); out.writeUInt32BE(crc32(body), body.length + 4); return out; };
  const size = Buffer.alloc(13); size.writeUInt32BE(w); size.writeUInt32BE(h, 4); size.set([8, 2], 8);
  const row = Buffer.concat([Buffer.from([0]), ...Array(w).fill(Buffer.from(rgb))]);
  return Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), chunk('IHDR', size), chunk('IDAT', deflateSync(Buffer.concat(Array(h).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
};

// A daemon-side git whose gh answers from answer() and whose fetch answers from files; seen: every address fetched.
async function daemon(t, answer, files = {}) {
  const bin = await mkdtemp(path.join(tmpdir(), 'p9-artifacts-')), before = process.env.PATH;
  process.env.PATH = bin + path.delimiter + before;
  t.after(async () => { process.env.PATH = before; await rm(bin, { recursive: true, force: true }); });
  const say = (a) => writeFile(path.join(bin, 'answer.json'), JSON.stringify(a));
  await say(answer);
  await writeFile(path.join(bin, 'gh'), `#!/usr/bin/env node
const a = JSON.parse(require('node:fs').readFileSync(__dirname + '/answer.json', 'utf8'));
if (process.argv.slice(2).join(' ') !== 'api --hostname github.com repos/example/shop/pulls/13/artifacts?commit_oid=all&per_page=30') { console.error('unexpected call'); process.exit(1); }
if (a.fails) { console.error(a.fails); process.exit(1); }
console.log(JSON.stringify(a.list));`, { mode: 0o755 });
  const seen = [], id = randomUUID(), project = randomUUID();
  let github = { repo: 'example/shop', folder: 'checkout' };
  const git = createGit({ link: { row: (chat) => chat === id ? { id } : null, githubOf: () => github, projectGithub: (p) => p === project ? github : undefined },
    fetch: async (url, options) => {
      seen.push(url);
      assert.deepEqual([options.redirect, options.credentials, options.headers], ['manual', 'omit', undefined], 'no sign-in is sent, no redirect is followed unseen');
      const f = typeof files[url] === 'function' ? await files[url](options.signal) : files[url]; if (!f) throw new Error('no such file');
      return typeof f === 'string' ? new Response(null, { status: 302, headers: { location: f } }) : new Response(f, { status: 200 });
    } });
  return { git, id, project, seen, say, link: (g) => { github = g; } };
}
const artifact = (number, name, body, more) => ({ id: number, number, type: 'generic', name, body, commit_oid: HEAD, ...more });

test('the daemon lists a pull request\'s artifacts and says none, signed out and no answer apart', async (t) => {
  const d = await daemon(t, { list: [artifact(1, 'notes', 'plain'), artifact(2, 'screenshots', `![One](${at(1)})\n\n![Two](${at(2)}) ![One again](${at(1)})\n\n![Other](https://example.com/x.png)`),
    artifact(3, 'report', '<script>alert(1)</script>', { type: 'embedded_html', commit_oid: null }), artifact(4, 'long', 'x'.repeat(100_001)), { number: '../5', name: 'bad' }] });
  const r = await d.git.artifacts(d.id, '13');
  assert.deepEqual([r.status, r.repo, r.artifacts.length], [200, 'example/shop', 4]);
  assert.deepEqual(r.artifacts[1], { number: 2, name: 'screenshots', markdown: true, body: `![One](${at(1)})\n\n![Two](${at(2)}) ![One again](${at(1)})\n\n![Other](https://example.com/x.png)`, cut: false, commit: HEAD, pictures: [asset(1), asset(2)] });
  assert.deepEqual(r.artifacts[2], { number: 3, name: 'report', markdown: false, body: '', cut: false, commit: null, pictures: [] }, 'an HTML artifact\'s text never leaves the daemon');
  assert.deepEqual([r.artifacts[3].body.length, r.artifacts[3].cut], [100_000, true]);
  await d.say({ list: [] });
  assert.deepEqual((await d.git.artifacts(d.id, '13')).artifacts, []);
  await d.say({ fails: 'gh: Not Found (HTTP 404)' });
  assert.deepEqual((await d.git.artifacts(d.id, '13')).artifacts, [], 'a repository without GitHub\'s preview has none');
  await d.say({ fails: 'To get started with GitHub CLI, please run:  gh auth login' });
  assert.deepEqual([(await d.git.artifacts(d.id, '13')).error, (await d.git.artifacts(d.id, '13')).status], ['gh-signed-out', 502]);
  await d.say({ fails: 'gh: HTTP 502' });
  assert.equal((await d.git.artifacts(d.id, '13')).error, 'gh-error');
  assert.deepEqual([(await d.git.artifacts(d.id, '13/../..')).status, (await d.git.artifacts(randomUUID(), '13')).status], [400, 404]);
  d.link(null);
  assert.equal((await d.git.artifacts(d.id, '13')).error, 'github-not-linked');
});

test('the daemon fetches a picture only by its place in an artifact, only from GitHub, only a real picture', async (t) => {
  const body = [1, 2, 3, 4, 5, 6, 7, 8, 9].map((n) => `![p${n}](${at(n)})`).join('\n') + '\n![x](https://example.com/x.png)';
  const good = png(2, 2, [200, 30, 30]);
  const d = await daemon(t, { list: [artifact(2, 'screenshots', body)] }, {
    [at(1)]: STORE + '1?signed', [STORE + '1?signed']: good,
    [at(2)]: 'https://evil.example/2', 'https://evil.example/2': good,
    [at(3)]: STORE + '3', [STORE + '3']: Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
    [at(4)]: STORE + '4', [STORE + '4']: Buffer.concat([good, Buffer.alloc(6 * 1024 * 1024)]),
    [at(5)]: 'http://github-production-user-asset-6210df.s3.amazonaws.com/5',
    [at(6)]: STORE + '6', [STORE + '6']: STORE + '6b', [STORE + '6b']: good,
    [at(7)]: 'https://github-production-user-asset-6210df.s3.amazonaws.com.evil.example/7',
    [at(8)]: 'http://127.0.0.1:4310/state',
    [at(9)]: STORE + '9', [STORE + '9']: JPEG,
  });
  const read = (n, a = '2') => d.git.artifactPicture(d.id, '13', a, String(n));
  assert.deepEqual(await read(0), { status: 200, asset: asset(1), mimeType: 'image/png', data: good.toString('base64') });
  assert.deepEqual([(await read(2)).error, (await read(3)).error], ['not-an-image', 'picture-too-big']);
  for (const [n, why] of [[1, 'another host'], [4, 'plain http'], [5, 'a second redirect'], [6, 'a host that only starts like GitHub\'s'], [7, 'this machine']])
    assert.deepEqual([(await read(n)).status, (await read(n)).error], [502, 'picture-unavailable'], why);
  assert.equal((await read(8)).mimeType, 'image/jpeg', 'the others failing leaves this one');
  assert.deepEqual([...new Set(d.seen)].filter((u) => !u.startsWith('https://github.com/user-attachments/assets/') && !u.startsWith(STORE)), [], 'nothing else was fetched');
  const asked = d.seen.length;
  assert.deepEqual([(await read(9)).status, (await read(0, '3')).status, (await read('0/..')).status, (await read(at(1))).status], [404, 404, 400, 400]);
  assert.equal(d.seen.length, asked, 'a picture that is not in the artifact is not fetched');
  d.link({ repo: 'example/other', folder: 'checkout' });
  assert.equal((await read(0)).status, 502, 'another repository: its own artifacts are asked for, never the kept ones');
});

test('a linked project with no chat reads its artifacts and pictures by its own id, as the GitHub page asks', async (t) => {
  const d = await daemon(t, { list: [artifact(1, 'shots', `![One](${at(1)})`)] }, { [at(1)]: STORE + 'one', [STORE + 'one']: png(2, 2, [200, 30, 30]) });
  const r = await d.git.artifacts(d.project, '13');
  assert.deepEqual([r.status, r.repo, r.artifacts.length], [200, 'example/shop', 1]);
  const p = await d.git.artifactPicture(d.project, '13', '1', '0');
  assert.deepEqual([p.status, p.mimeType], [200, 'image/png']);
  assert.deepEqual([(await d.git.artifacts(randomUUID(), '13')).status, (await d.git.artifactPicture(randomUUID(), '13', '1', '0')).status], [404, 404]);
  d.link(null);
  assert.equal((await d.git.artifacts(d.project, '13')).status, 404);
});

test('a picture that never arrives is given up on, and only so many are fetched at once', { timeout: 10000 }, async (t) => {
  const { pictureMs } = LIMITS, good = png(2, 2, [200, 30, 30]), awake = setInterval(() => {}, 1000);
  t.after(() => { LIMITS.pictureMs = pictureMs; clearInterval(awake); });
  let open = 0, most = 0, release;
  const held = new Promise((r) => { release = r; }), all = [1, 2, 3, 4, 5, 6, 7, 8, 9];
  const files = { [at(1)]: (signal) => new ReadableStream({ start: (c) => { c.enqueue(good); signal?.addEventListener('abort', () => c.error(signal.reason)); } }) };
  for (const n of all.slice(1)) files[at(n)] = async () => { most = Math.max(most, ++open); await held; open--; return good; };
  const d = await daemon(t, { list: [artifact(2, 'screenshots', all.map((n) => `![p](${at(n)})`).join('\n'))] }, files);
  const read = (n) => d.git.artifactPicture(d.id, '13', '2', String(n));
  LIMITS.pictureMs = 200;
  assert.deepEqual([(await read(0)).status, (await read(0)).error], [502, 'picture-unavailable'], 'it began and never ended');
  LIMITS.pictureMs = pictureMs;
  const rest = Promise.all(all.slice(1).map((_, i) => read(i + 1)));
  while (open < LIMITS.pictures) await new Promise((r) => setTimeout(r, 10));
  await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual([most, d.seen.length], [LIMITS.pictures, 2 + LIMITS.pictures]);
  release();
  assert.deepEqual((await rest).map((r) => r.status), Array(8).fill(200), 'the ones that waited get their turn');
  assert.equal(most, LIMITS.pictures);
});

test('the bridge asks for the list, or one picture by its place, and nothing by address', () => {
  const { githubArtifacts } = chatRoutes([]), id = randomUUID();
  assert.ok(NEXT_ACTIONS.includes('githubArtifacts'));
  assert.deepEqual(githubArtifacts({ id, number: 13 }), ['GET', `/chat/${id}/github/13/artifacts`]);
  assert.deepEqual(githubArtifacts({ id, number: 13, artifact: 2, picture: 0 }), ['GET', `/chat/${id}/github/13/artifacts/2/0`]);
  for (const bad of [{ artifact: 2 }, { picture: 0 }, { artifact: 2, picture: at(1) }, { artifact: '2', picture: 0 }, { url: at(1) }]) assert.equal(githubArtifacts({ id, number: 13, ...bad }), false);
});

const PULL = { repo: 'example/shop', number: 13, kind: 'pull', url: 'https://github.com/example/shop/pull/13', title: 'Fix card checkout', state: 'OPEN', draft: false, author: 'ann',
  branch: 'fix-cards', base: 'main', head: HEAD, body: 'Cards keep their cents.', checks: [], commits: [], comments: [], commentsIncomplete: false, canMerge: true };
const shots = { number: 2, name: 'screenshots', markdown: true, cut: false, commit: HEAD, pictures: [asset(1), asset(2)],
  body: `## Cart, dark\n\n![The cart with its total](${at(1)})\n\nThe total keeps its cents.\n\n![The empty cart](${at(2)})\n\n![A chart](https://example.com/chart.png)\n\n<img src="https://example.com/x.png">` };
const BLUE = { asset: asset(1), mimeType: 'image/png', data: png(900, 500, [38, 70, 120]).toString('base64') }, GREEN = { asset: asset(2), mimeType: 'image/png', data: png(900, 500, [32, 96, 70]).toString('base64') };

// The PR view open on the built /next. answers: what the daemon says to each list read, the last one again and again.
async function openPr(t, { server, browser }, answers, { phone = false, pictures = [BLUE, GREEN] } = {}) {
  const context = await browser.newContext(phone ? { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } : { viewport: { width: 1440, height: 900 } });
  t.after(() => context.close());
  const page = await context.newPage(), errors = [], out = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('request', (r) => { if (!/^(data|blob):|^http:\/\/127\.0\.0\.1/.test(r.url())) out.push(r.url()); });
  const history = HISTORY.map((e) => e.cursor === 7 ? { ...e, data: { ...e.data, content: { type: 'text', text: 'Look at #13.' } } } : e);
  await page.addInitScript(({ LIST, history, PULL, answers, pictures }) => {
    window.asked = []; window.pictures = pictures; window.opened = [];
    window.p9 = { openLink: (u) => { window.opened.push(u); }, chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo: 'example/shop', folder: 'checkout' } }] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter((e) => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'githubReference') return { status: 200, body: PULL };
      if (action === 'githubArtifacts') {
        window.asked.push([body.artifact ?? null, body.picture ?? null]);
        if (body.artifact === undefined) return answers.length > 1 ? answers.shift() : answers[0];
        const p = window.pictures[body.picture];
        if (window.hold) await new Promise((r) => window.hold.push(r));
        if (p.fill) p.data = 'A'.repeat(p.fill);
        return p.error ? { status: 502, body: p } : { status: 200, body: p };
      }
      return new Promise(() => {});
    } };
  }, { LIST, history, PULL, answers, pictures });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const dialog = page.locator('[data-slot="github-reference"]');
  // The view's code loads just after the page, and a click before that opens nothing: pressed again until it is there.
  for (let left = 6; ; left--) {
    if (!await dialog.count()) await page.getByRole('button', { name: linkName(13) }).first().click({ timeout: 15000 });
    try { await dialog.getByRole('button', { name: 'Open on GitHub' }).waitFor({ timeout: 3000 }); break; } catch (e) { if (!left) throw e; }
  }
  const tab = dialog.getByRole('tab', { name: /^Artifacts/ });
  const shot = async (name) => { await page.waitForTimeout(400); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  return { page, dialog, tab, shot, errors, out, asked: () => page.evaluate(() => window.asked) };
}
const says = (...artifacts) => ({ status: 200, body: { repo: 'example/shop', artifacts } });

test('the Artifacts tab counts them, draws screenshots first with their pictures, and the viewer steps between those', { timeout: 120000 }, async (t) => {
  const dist = await openDist(t);
  const notes = { number: 1, name: 'verification', markdown: true, cut: false, commit: HEAD, pictures: [], body: '383 of 383 pass.' };
  const report = { number: 3, name: 'report', markdown: false, cut: false, commit: HEAD, pictures: [], body: '' };
  for (const phone of [false, true]) {
    const p = await openPr(t, dist, [says(notes, shots, report)], { phone }), size = phone ? 'phone' : 'desktop';
    await p.tab.waitFor();
    assert.equal(await p.tab.textContent(), 'Artifacts3');
    assert.deepEqual(await p.asked(), [[null, null]], 'no picture is asked for before the tab is opened');
    await p.tab.click();
    const pictures = p.dialog.locator('[data-slot="pr-picture"] img');
    await pictures.nth(1).waitFor();
    assert.deepEqual(await pictures.evaluateAll((l) => l.map((i) => [i.alt, i.src.slice(0, 22), i.naturalWidth])), [['The cart with its total', 'data:image/png;base64,', 900], ['The empty cart', 'data:image/png;base64,', 900]]);
    assert.deepEqual(await p.dialog.getByRole('group', { name: 'Artifacts' }).getByRole('button').allTextContents(), ['screenshots', 'verification', 'report']);
    // The order on the page: a picture sits where the text has it.
    const lines = (await p.dialog.locator('[data-md]').innerText()).split('\n').filter(Boolean);
    assert.ok(lines.includes('The total keeps its cents.') && lines.includes('<img src="https://example.com/x.png">'), 'raw HTML shows as text: ' + lines);
    assert.equal(await p.dialog.getByText('From an older commit').count(), 0);
    assert.equal(await p.dialog.evaluate((el) => el.querySelector('[role=tabpanel]').scrollWidth <= el.querySelector('[role=tabpanel]').clientWidth), true, 'nothing sticks out sideways');
    await p.shot('pr-artifacts-' + size);
    if (phone) assert.deepEqual(await smallButtons(p.dialog.getByRole('group', { name: 'Artifacts' }).getByRole('button')), []);
    // A picture anywhere else stays a link, and the page asked nobody but P9 for anything.
    await p.dialog.getByRole('button', { name: 'A chart' }).click();
    assert.deepEqual([await p.page.evaluate(() => window.opened), p.out], [['https://example.com/chart.png'], []]);
    await pictures.nth(0).click();
    const view = p.page.locator('[data-slot="picture-view"]');
    await view.locator('img').waitFor();
    assert.notEqual(await view.evaluate((e) => getComputedStyle(e).backgroundColor), 'rgba(0, 0, 0, 0)', 'the pull request dims behind the picture');
    const seen = () => view.locator('img').getAttribute('src').then((s) => s.endsWith(BLUE.data) ? 'blue' : s.endsWith(GREEN.data) ? 'green' : 'neither');
    assert.equal(await seen(), 'blue');
    await p.shot('pr-artifacts-viewer-' + size);
    await p.page.keyboard.press('ArrowRight');
    assert.equal(await seen(), 'green');
    await p.page.keyboard.press('ArrowRight');
    assert.equal(await seen(), 'green', 'the last one');
    await p.page.keyboard.press('ArrowLeft');
    assert.equal(await seen(), 'blue');
    await p.page.keyboard.press('Escape');
    await view.waitFor({ state: 'hidden' });
    assert.ok(await p.dialog.isVisible(), 'Esc closes the picture, not the pull request');
    // HTML is not run: its name and the way to it.
    await p.dialog.getByRole('button', { name: 'report', exact: true }).click();
    await p.dialog.getByRole('tabpanel').getByRole('button', { name: 'Open on GitHub' }).click();
    assert.equal(await p.page.evaluate(() => window.opened.at(-1)), 'https://github.com/example/shop/pull/13/artifacts/3');
    await p.dialog.getByRole('button', { name: 'verification', exact: true }).click();
    await p.dialog.getByText('383 of 383 pass.').waitFor();
    // Another tab and back: the same artifact, and its pictures are still here.
    const asked = (await p.asked()).length;
    await p.dialog.getByRole('tab', { name: 'Overview' }).click();
    await p.tab.click();
    await p.dialog.getByText('383 of 383 pass.').waitFor();
    await p.dialog.getByRole('button', { name: 'screenshots', exact: true }).click();
    await pictures.nth(1).waitFor();
    assert.equal((await p.asked()).length, asked, 'nothing is downloaded again');
    assert.deepEqual(p.errors, []);
  }
});

test('no artifacts: shows Artifacts 0; an older commit\'s says so; one picture failing leaves the rest', { timeout: 120000 }, async (t) => {
  const dist = await openDist(t);
  const none = await openPr(t, dist, [says()]);
  await none.tab.waitFor();
  assert.equal(await none.tab.textContent(), 'Artifacts0');
  await none.tab.click();
  await none.dialog.getByText('No artifacts.').waitFor();

  const p = await openPr(t, dist, [says({ ...shots, commit: OLD })], { pictures: [{ error: 'picture-unavailable' }, { ...GREEN }] });
  await p.tab.click();
  await p.dialog.getByText('From an older commit, abc1234').waitFor();
  await p.dialog.getByRole('img', { name: 'The empty cart' }).waitFor();
  await p.dialog.getByText('GitHub did not give P9 this picture.').waitFor();
  assert.equal(await p.dialog.getByRole('img', { name: 'The cart with its total' }).count(), 0);
  await p.shot('pr-artifacts-one-failed');
  // The artifact changed since its text was read: another picture is never drawn under these words.
  await p.page.evaluate((other) => { window.pictures[0] = other; }, GREEN);
  await p.dialog.getByRole('button', { name: 'Retry' }).click();
  await p.dialog.getByText('This artifact changed on GitHub.').waitFor();
  await p.page.evaluate((mine) => { window.pictures[0] = mine; }, BLUE);
  await p.dialog.getByRole('button', { name: 'Retry' }).click();
  await p.dialog.getByRole('img', { name: 'The cart with its total' }).waitFor();
  assert.deepEqual(p.errors, []);
});

test('pictures are asked for three at a time and near the view, and a press does one thing', { timeout: 120000 }, async (t) => {
  const dist = await openDist(t), all = [1, 2, 3, 4, 5, 6], ids = all.map(asset);
  const row = { ...shots, pictures: ids, body: all.map((n) => `![p${n}](${at(n)})`).join(' ') };
  // Small, so all six stay near the view once drawn.
  const blue = (n) => ({ ...BLUE, asset: asset(n), data: png(90, 50, [38, 70, 120]).toString('base64') });
  const p = await openPr(t, dist, [says(row, { ...row, number: 4, name: 'other', pictures: [], body: 'Words only.' })], { pictures: all.map(blue) });
  const places = async () => (await p.asked()).slice(1).map(([, n]) => n);
  await p.page.evaluate(() => { window.hold = []; });
  await p.tab.click();
  await p.page.waitForFunction(() => window.hold.length === 3);
  await p.page.waitForTimeout(300);
  assert.deepEqual(await places(), [0, 1, 2]);
  await p.page.evaluate(() => window.hold[0]());
  await p.page.waitForFunction(() => window.hold.length === 4);
  // Leaving the artifact: what still waits is not asked for; back again, it is.
  await p.dialog.getByRole('button', { name: 'other', exact: true }).click();
  await p.dialog.getByText('Words only.').waitFor();
  await p.page.evaluate(() => { for (const go of window.hold.splice(0)) go(); window.hold = null; });
  await p.page.waitForTimeout(300);
  assert.deepEqual(await places(), [0, 1, 2, 3]);
  await p.dialog.getByRole('button', { name: 'screenshots', exact: true }).click();
  await p.dialog.locator('[data-slot="pr-picture"] img').nth(5).waitFor();
  assert.deepEqual(await places(), [0, 1, 2, 3, 4, 5]);
  assert.deepEqual(p.errors, []);

  // One far down waits until it is near. A build badge leads where its link does; Retry inside a link only retries.
  const far = { ...shots, pictures: [asset(1), asset(2)], body: `[![Build](https://example.com/ci.png)](https://example.com/runs)\n\n[![Linked](${at(1)})](https://example.com/page)\n\n${'A line of words.\n\n'.repeat(120)}![Far](${at(2)})` };
  const q = await openPr(t, dist, [says(far)], { pictures: [{ error: 'picture-unavailable' }, GREEN] });
  await q.tab.click();
  await q.dialog.getByRole('button', { name: 'Retry' }).waitFor();
  await q.dialog.getByText('Build', { exact: true }).click();
  // A link in untrusted text asks first, showing where it goes, as in a chat.
  await q.page.getByText('https://example.com/runs', { exact: true }).waitFor();
  await q.page.getByRole('button', { name: 'Open', exact: true }).click();
  await q.page.evaluate((b) => { window.pictures[0] = b; }, BLUE);
  await q.dialog.getByRole('button', { name: 'Retry' }).click();
  await q.dialog.getByRole('img', { name: 'Linked' }).waitFor();
  assert.deepEqual(await q.page.evaluate(() => window.opened), ['https://example.com/runs']);
  assert.deepEqual((await q.asked()).slice(1), [[2, 0], [2, 0]], 'the far one is not asked for yet');
  await q.dialog.getByText('Far', { exact: true }).scrollIntoViewIfNeeded();
  await q.dialog.getByRole('img', { name: 'Far' }).waitFor();
  assert.deepEqual(q.errors, []);

  // Very large ones stop loading by themselves; a press still loads one.
  const big = await openPr(t, dist, [says(row)], { pictures: all.map((n) => n < 4 ? { ...blue(n), fill: 36_000_000 } : blue(n)) });
  await big.page.evaluate(() => { window.hold = []; });
  await big.tab.click();
  await big.page.waitForFunction(() => window.hold.length === 3);
  await big.page.evaluate(() => { const held = window.hold; window.hold = null; for (const go of held) go(); });
  const stopped = big.dialog.getByText('Not loaded: this pull request has a lot of large pictures.');
  await stopped.first().waitFor();
  const before = (await big.asked()).length, left = await stopped.count();
  await big.dialog.getByRole('button', { name: 'Retry' }).last().click();
  await big.dialog.getByRole('img', { name: 'p6' }).waitFor();
  assert.deepEqual([(await big.asked()).length, await stopped.count()], [before + 1, left - 1]);
});

test('a P9 too old to read artifacts shows no tab', { timeout: 60000 }, async (t) => {
  const dist = await openDist(t);
  for (const body of [{ error: 'daemon-outdated' }, {}]) { // this machine's, then a linked one's
    const p = await openPr(t, dist, [{ status: 404, body }]);
    await p.page.waitForFunction(() => window.asked.length === 1);
    await p.page.waitForTimeout(300);
    assert.equal(await p.tab.count(), 0);
  }
});

test('a failed read says why under the tab, and Retry reads again', { timeout: 60000 }, async (t) => {
  const dist = await openDist(t);
  const p = await openPr(t, dist, [{ status: 502, body: { error: 'gh-signed-out' } }, { status: 502, body: { error: 'gh-error' } }, says(shots)]);
  await p.tab.click();
  await p.dialog.getByText('Sign in to GitHub on the machine running P9').waitFor();
  await p.dialog.getByRole('button', { name: 'Retry' }).click();
  await p.dialog.getByText('GitHub did not answer.').waitFor();
  await p.dialog.getByRole('button', { name: 'Retry' }).click();
  await p.dialog.getByRole('img', { name: 'The cart with its total' }).waitFor();
  assert.equal(await p.tab.textContent(), 'Artifacts1');
  assert.deepEqual(p.errors, []);
});
