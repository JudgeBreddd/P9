// Files > Change folder on a signed-in phone: any folder opens to browse and edit, and what is closed to the phone stays closed.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, rename, symlink, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from '@playwright/test';
import { enrollDevice, passkeyDevice, remoteDaemon } from './helpers.mjs';
import { startPeer } from './link-peers.mjs';
import { fillFile } from './file-text.mjs';
import { putAway } from './next-live-shared.mjs';

const skip = process.platform === 'win32' ? 'Windows CI has no Playwright Chromium' : false;
const hashOf = (text) => createHash('sha256').update(text).digest('hex');
// As a person types a folder of the home folder.
const typed = (name) => '~/' + name;
const phone = (server, session) => {
  const send = (method, route, body) => server.remote(route, { method, session, body, headers: { 'x-p9-operation': randomUUID() } });
  const get = (route, query) => server.remote(route + '?' + new URLSearchParams(query), { session });
  // The two steps of Change folder: what would open, then the yes.
  const open = async (folder) => { const seen = await send('POST', '/files/root', { path: folder, check: true }); return seen.status === 200 ? send('POST', '/files/root', { path: seen.body.root, grant: seen.body.grant }) : seen; };
  return { send, get, open };
};

test('Change folder on a phone keeps sign-in files closed, to open and for every file action', { skip }, async (t) => {
  const server = await remoteDaemon(t), browser = await chromium.launch(); t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone')), { send, get, open } = phone(server, session);
  const home = await realpath(server.directory), at = (name) => path.join(home, name);
  await mkdir(at('.ssh/keys'), { recursive: true }); await writeFile(at('.ssh/id_test'), 'made-up key');
  await mkdir(at('.claude'), { recursive: true }); await writeFile(at('.claude/.credentials.json'), '{}'); await writeFile(at('.claude/notes.md'), 'notes');
  await mkdir(at('stack')); await writeFile(at('stack/.env'), 'PORT=1'); await writeFile(at('stack/compose.yml'), 'services: {}');
  const doors = [];
  const closed = async (call, what) => { const r = await call; if (r.status !== 403 || r.body?.error !== 'sign-in-file') doors.push(what + ': ' + r.status + ' ' + (r.body?.error ?? r.body?.kind ?? 'answered')); };

  await closed(open(at('.ssh')), 'the folder itself');
  await closed(open(at('.ssh/keys')), 'a folder in it');

  // A folder that holds a sign-in file opens, and that file stays closed in it.
  const root = (await open(at('.claude'))).body.root; assert.equal(root, at('.claude'));
  const secret = '.credentials.json', was = { path: secret, root };
  await closed(get('/files', was), 'read');
  await closed(get('/files/image', was), 'picture');
  await closed(send('PUT', '/files', { ...was, hash: hashOf('{}'), content: 'x' }), 'save');
  await closed(send('POST', '/files', { ...was, content: '' }), 'new file');
  await closed(send('PATCH', '/files', { ...was, to: 'open.json' }), 'rename');
  await closed(send('PATCH', '/files', { root, path: 'notes.md', to: secret }), 'rename onto it');
  await closed(send('POST', '/files/remove', { ...was, hash: hashOf('{}') }), 'delete');
  await closed(send('POST', '/files/run', { ...was, hash: hashOf('{}') }), 'run');
  // The folder above: a whole folder holding a sign-in file is neither moved nor deleted.
  const over = (await open(path.dirname(at('x')))).body.root; assert.equal(over, home);
  await closed(get('/files/list', { path: '.ssh', root: over }), 'list');
  await closed(send('PATCH', '/files', { root: over, path: '.claude', to: 'moved', folder: true }), 'move its folder');
  await closed(send('POST', '/files/remove', { root: over, path: '.claude', folder: true }), 'delete its folder');
  assert.deepEqual(doors, []);
  assert.equal(await readFile(at('.claude/' + secret), 'utf8'), '{}');
  if (process.platform === 'linux') { const r = await open('/proc/self'); assert.deepEqual([r.status, r.body.error], [403, 'system-file']); }

  // The names a link refuses count here too, also in a repo; its Dockerfiles open.
  await mkdir(at('repo/.docker'), { recursive: true }); await writeFile(at('repo/.docker/config.json'), '{}'); await writeFile(at('repo/.docker/Dockerfile'), 'FROM made-up'); await writeFile(at('repo/key.pem'), 'made-up');
  const repo = (await open(at('repo'))).body.root;
  for (const name of ['key.pem', '.docker/config.json']) assert.equal((await get('/files', { path: name, root: repo })).body.error, 'sign-in-file', name);
  assert.equal((await send('PATCH', '/files', { root: repo, path: '.docker', to: 'docker', folder: true })).body.error, 'sign-in-file');
  assert.equal((await get('/files', { path: '.docker/Dockerfile', root: repo })).body.content, 'FROM made-up');

  // What Change folder does today stays: a docker folder with its .env opens, saves, and takes a new file.
  const stack = (await open(at('stack'))).body.root;
  assert.equal((await get('/files', { path: '.env', root: stack })).body.content, 'PORT=1');
  assert.equal((await send('PUT', '/files', { root: stack, path: '.env', hash: hashOf('PORT=1'), content: 'PORT=2' })).status, 200);
  assert.equal((await send('POST', '/files', { root: stack, path: 'new.yml', content: '' })).status, 201);
  assert.equal(await readFile(at('stack/.env'), 'utf8'), 'PORT=2');
});

test('the folder walk answers Files on a phone with home, the nearest folder and what is closed; others get what they got', { skip }, async (t) => {
  const server = await remoteDaemon(t), browser = await chromium.launch(); t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone')), { get } = phone(server, session);
  const home = await realpath(server.directory), at = (name) => path.join(home, name);
  await mkdir(at('.ssh')); await mkdir(at('stack')); await writeFile(at('loose.txt'), 'x');
  const walk = (folder, more = { for: 'files' }) => get('/files/folders', { path: folder, ...more });
  const top = (await walk('~')).body, named = (body, name) => body.dirs.find((dir) => dir.name === name);
  assert.deepEqual([top.path, top.home, named(top, 'stack'), named(top, '.ssh').closed, named(top, 'loose.txt')], [home, server.directory, { name: 'stack', path: at('stack') }, 'sign-in-file', undefined]);
  assert.equal((await walk(typed('stack'))).body.path, at('stack'));
  assert.equal(named((await walk(path.dirname(server.state))).body, path.basename(server.state)).closed, 'private-folder');
  if (process.platform === 'linux') assert.equal(named((await walk('/')).body, 'proc').closed, 'system-file');
  for (const [folder, status, error, nearest] of [[at('.ssh'), 403, 'sign-in-file'], [server.state, 403, 'private-folder'], [at('stack/no/such'), 404, 'not-found', at('stack')], ['/no-such-folder', 404, 'not-found', '/'], ['stack', 400, 'request-refused']]) {
    const got = await walk(folder); assert.deepEqual([got.status, got.body.error, got.body.nearest], [status, error, nearest], folder);
  }
  // New chat's picker and the desktop: closed folders are left out, with no shortcuts.
  for (const body of [(await walk('~', {})).body, (await server.desk('/files/folders?' + new URLSearchParams({ path: home, for: 'files' }))).body]) assert.deepEqual([named(body, 'stack')?.name, named(body, '.ssh'), body.home, body.drives], ['stack', undefined, undefined, undefined]);
});

// A home folder made up for these tests, a chat that names two of its folders, and Files on a phone's screen of this size.
async function phoneFiles(t, tall) {
  const server = await startPeer(t, 'here', null, { agents: true }); await server.desk('/machine', 'POST', { name: 'Desk' });
  const home = await realpath(server.directory), at = (name) => path.join(home, name);
  for (const dir of ['.ssh', 'docker/web', 'repos/site/src', 'notes']) await mkdir(at(dir), { recursive: true });
  await writeFile(at('docker/web/compose.yml'), 'services:\n  web:\n    image: made-up\n'); await writeFile(at('repos/site/readme.md'), '# Site\n'); await writeFile(at('notes/today.md'), 'today\n');
  const chat = (await server.desk('/chat', 'POST', { provider: 'claude' })).body.conversation;
  await server.desk(`/chat/${chat}/rename`, 'POST', { title: 'Folders' }); await server.desk(`/chat/${chat}/prompt`, 'POST', { text: 'See `' + at('notes') + '` and `' + at('.ssh') + '`' });
  const browser = await chromium.launch(); t.after(() => browser.close());
  const device = await passkeyDevice(browser, server, 'pocket-phone', { viewport: tall, hasTouch: true, isMobile: true, colorScheme: 'dark' }), { page, context } = device, session = await enrollDevice(server, device);
  await context.addCookies([{ name: 'p9s', value: session.token, url: server.origin, httpOnly: true, secure: true, sameSite: 'Strict' }]);
  await context.addInitScript(() => Object.defineProperty(navigator, 'onLine', { get: () => true, configurable: true }));
  await page.goto(server.origin + '/next/'); await page.evaluate((csrf) => sessionStorage.setItem('p9-csrf', csrf), session.csrf); await page.reload();
  const shot = async (name) => { if (process.env.GITHUB_ACTIONS) return; for (const look of ['light', 'dark']) { await page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), look === 'dark'); await page.waitForTimeout(400); console.log(`P9_SHOT ${name}-${tall.width}-${look} ` + (await page.screenshot()).toString('base64')); } };
  const view = page.locator('[data-slot="footer-page"][data-page="files"]'), pick = page.locator('[data-slot="remote-folders"]'), where = view.locator('[data-slot="files-where"]');
  const tab = (name) => page.locator('[data-slot="phone-nav"]').getByRole('button', { name, exact: true }).tap();
  const row = (name) => pick.locator('[data-fdir]').filter({ has: page.getByText(name, { exact: true }) }), press = (name) => pick.getByRole('button', { name, exact: true }).tap();
  const box = pick.getByRole('textbox', { name: 'Folder path' }), opens = pick.getByRole('button', { name: 'Open this folder', exact: true });
  // P9 forgets the folder when it restarts or the phone locks.
  const forget = () => server.remote('/files/root', { method: 'POST', session, body: { path: null }, headers: { 'x-p9-operation': randomUUID() } });
  return { server, home, at, page, session, shot, view, pick, where, tab, row, press, box, opens, forget };
}

// By taps on a phone's screen: a docker folder and a repo outside the workspace open, a file is edited and one is added.
test('at 390 px a phone finds a folder by tapping, edits and adds a file there, and a folder link opens it', { skip, timeout: 180000 }, async (t) => {
  const tall = { width: 390, height: 844 }, { home, at, page, shot, view, pick, where, tab, row, press, box, opens, forget } = await phoneFiles(t, tall);
  await tab('Files'); await view.getByRole('button', { name: 'Change folder' }).tap({ timeout: 30000 });

  // It opens at the home folder, by itself; a closed folder says so and takes no tap.
  await row('docker').waitFor(); assert.equal(await box.inputValue(), home);
  assert.equal(await box.evaluate((el) => el === document.activeElement), false, 'the keyboard stays down');
  assert.ok(await row('.ssh').isDisabled()); await pick.getByText('Closed: sign-ins and keys').first().waitFor(); await shot('pick-home');
  // A path that is not there names the nearest folder that is, to tap; the list and the buttons stay on the screen with the keyboard up.
  // An iPhone's keyboard leaves the page as it is and shortens what is seen of it.
  const seen = 440, keyboard = (height) => page.evaluate((h) => { Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => h }); visualViewport.dispatchEvent(new Event('resize')); }, height);
  const reachable = async () => { for (const name of ['Cancel', 'Open this folder']) { const at = await pick.getByRole('button', { name, exact: true }).boundingBox(); assert.ok(at && at.y >= 0 && at.y + at.height <= seen, name + ' is on the screen with the keyboard up'); } };
  await keyboard(seen); await box.fill('/made-up-name'); await press('Open this folder');
  await pick.getByText('No folder there.').waitFor(); await shot('pick-missing'); await reachable();
  // Nothing opens there: the button is off and no line names it, till something else is typed.
  assert.ok(await opens.isDisabled()); assert.equal(await pick.locator('[data-slot="folder-at"]').innerText(), '');
  await press('Go to /'); await row('tmp').waitFor(); await page.waitForFunction((el) => el.value === '/', await box.elementHandle());
  assert.ok(await pick.getByRole('button', { name: 'Up', exact: true }).isDisabled());
  // ~ is the home folder, and what goes on from the typed words is listed.
  await box.fill(typed('do')); await row('docker').waitFor(); assert.equal(await pick.locator('[data-fdir]').count(), 1); await shot('pick-typing'); await reachable();
  await keyboard(tall.height);
  await row('docker').tap(); await row('web').tap(); await pick.getByText('No folders here.').waitFor(); await shot('pick-docker'); await press('Open this folder');
  await view.locator('[data-file="compose.yml"]').tap(); assert.equal(await where.innerText(), at('docker/web')); await shot('docker-open');
  await fillFile(page.locator('[data-slot="file-editor"] [data-slot="file-text"]'), 'services: {}\n');
  const editor = page.locator('[data-slot="file-editor"]'); await editor.getByRole('button', { name: 'Save', exact: true }).tap(); await editor.getByText('saved', { exact: true }).waitFor(); await shot('docker-saved');
  assert.equal(await readFile(at('docker/web/compose.yml'), 'utf8'), 'services: {}\n'); await putAway(page);

  // The repo, up and down by taps, and a new file in it; the docker folder is among the last ones opened.
  await view.getByRole('button', { name: 'Change folder' }).tap(); await row('repos').waitFor();
  await pick.getByRole('group', { name: 'Shortcuts' }).getByRole('button', { name: 'web', exact: true }).waitFor();
  await row('repos').tap(); await row('site').waitFor(); await press('Up'); await row('repos').tap(); await row('site').tap(); await row('src').waitFor(); await shot('pick-repo'); await press('Open this folder');
  await view.locator('[data-file="readme.md"]').waitFor(); await view.getByRole('button', { name: 'New file' }).tap();
  const ask = page.getByRole('dialog').filter({ has: page.getByRole('textbox', { name: 'Name', exact: true }) }); await ask.getByRole('textbox').fill('todo.md'); await ask.getByRole('button', { name: 'Create' }).tap();
  await view.locator('[data-file="todo.md"]').waitFor(); assert.equal(await readFile(at('repos/site/todo.md'), 'utf8'), ''); await putAway(page); await shot('repo-added');

  // The page opens a forgotten folder again by itself. Back to workspace is kept too.
  assert.equal((await forget()).status, 200); await page.reload(); await tab('Files'); await view.locator('[data-file="todo.md"]').waitFor({ timeout: 30000 }); assert.equal(await where.innerText(), at('repos/site'));
  await view.getByRole('button', { name: 'Back to workspace' }).tap(); await where.getByText('Workspace', { exact: true }).waitFor();
  await page.reload(); await tab('Files'); await view.getByRole('button', { name: 'Change folder' }).waitFor({ timeout: 30000 }); await page.waitForTimeout(1000); assert.equal(await where.innerText(), 'Workspace');
  // A path typed while the first list is still on its way is the one that opens.
  await page.route((u) => u.pathname === '/files/folders', async (r) => { await new Promise((ok) => setTimeout(ok, 1000)); await r.continue(); }, { times: 1 });
  await view.getByRole('button', { name: 'Change folder' }).tap(); await box.fill(typed('docker')); await row('docker').waitFor(); assert.equal(await box.inputValue(), typed('docker')); await press('Open this folder');
  await where.getByText(at('docker'), { exact: true }).waitFor(); await view.locator('[data-dir="web"]').waitFor(); await view.getByRole('button', { name: 'Back to workspace' }).tap();

  // A folder named in a reply: the first time it asks, naming the folder and the machine; a closed one is refused.
  await tab('Chat'); await page.getByRole('button', { name: 'Open threads sidebar' }).tap(); await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Folders' }).tap();
  const link = (p) => page.locator(`[data-reply] [data-path="${p}"][data-path-link]`).first();
  await link(at('notes')).tap({ timeout: 30000 }); await pick.getByText(at('notes'), { exact: true }).waitFor(); await shot('link-asks'); await press('Open folder');
  await view.locator('[data-file="today.md"]').waitFor(); assert.equal(await where.innerText(), at('notes'));
  await tab('Chat'); await link(at('.ssh')).tap(); await page.getByText(/did not open: P9 keeps the usual sign-in and key files closed on the phone/).first().waitFor(); await shot('link-closed');
  assert.equal(await where.innerText(), at('notes'));
});

test('at 320 px the folder picker survives a slow list, a lost one and a drive that hangs, and says which folder opens', { skip, timeout: 240000 }, async (t) => {
  const { at, page, shot, view, pick, where, tab, row, press, box, opens, forget } = await phoneFiles(t, { width: 320, height: 568 });
  const change = () => view.getByRole('button', { name: 'Change folder' }).tap({ timeout: 30000 }), away = async () => { await press('Cancel'); await pick.waitFor({ state: 'detached' }); };
  const line = pick.locator('[data-slot="folder-at"]'), folders = (u) => u.pathname === '/files/folders';
  const long = 'a-very-long-folder-name-'.repeat(6) + 'end', odd = 'safe\u202Egnp.stcejorp';
  for (const dir of ['other/web', long, 'odd/' + odd]) await mkdir(at(dir), { recursive: true });
  await symlink(at('repos'), at('notes/link'));
  const open = async (folder) => { await change(); await row('docker').waitFor(); await box.fill(folder); await press('Open this folder'); await where.getByText(folder, { exact: true }).waitFor(); };
  await tab('Files'); await open(at('docker/web'));

  // The first list is on its way, or did not come: nothing is chosen yet, so nothing opens or closes.
  let go; await page.route(folders, async (r) => { await new Promise((ok) => { go = ok; }); await r.continue(); }, { times: 1 });
  await change(); await pick.getByText('Loading…').waitFor(); assert.ok(await opens.isDisabled(), 'off while the list loads'); go(); await row('docker').waitFor(); assert.ok(await opens.isEnabled()); await away();
  await page.route(folders, (r) => r.abort(), { times: 1 });
  await change(); await press('Go to ~'); await row('docker').waitFor(); assert.equal(await pick.getByText('Loading…').count(), 0); await away();
  assert.equal(await where.innerText(), at('docker/web'), 'the open folder stays');

  // A path that goes through a link: the real folder is shown first, and the next tap is its yes.
  await change(); await row('docker').waitFor(); await box.fill(at('notes/link')); await press('Open this folder'); await line.getByText(at('repos'), { exact: false }).waitFor(); await pick.getByText('That path leads to the folder below.').waitFor();
  assert.equal(await where.innerText(), at('docker/web'), 'not opened yet'); await shot('link-shown'); await press('Open this folder'); await where.getByText(at('repos'), { exact: true }).waitFor();

  // The list is the typed path's own, or none; ~ alone is the home folder.
  await change(); await row('docker').waitFor(); await box.fill('/made-up/do'); await page.waitForTimeout(1000); assert.equal(await pick.locator('[data-fdir]').count(), 0, 'no folder of another place'); await shot('typed-nowhere');
  await box.fill('~'); await row('docker').waitFor(); await row('notes').waitFor(); await box.fill(at('notes/link') + '/'); await row('site').waitFor();
  // Back at a folder while the list of one in it is on its way: the late list is not drawn, nor said to be empty.
  await box.fill(at('/')); await row('docker').waitFor(); await page.route(folders, async (r) => { await new Promise((ok) => setTimeout(ok, 1200)); await r.continue(); }, { times: 1 });
  await box.fill(at('docker/')); await page.waitForTimeout(500); await box.fill(at('/')); await page.waitForTimeout(1500); await row('docker').waitFor({ timeout: 3000 }); await away();
  // ~ is read before any list has come: no link, so one tap opens it.
  await page.route(folders, async (r) => { await new Promise((ok) => setTimeout(ok, 1500)); await r.continue().catch(() => {}); }, { times: 1 });
  await change(); await box.fill(typed('docker')); await press('Open this folder'); await where.getByText(at('docker'), { exact: true }).waitFor({ timeout: 5000 });

  // Which folder it is can be read: two of one name, a long name, and a name with a mark that turns the reading round.
  await open(at('other/web')); await change(); await row('docker').waitFor();
  const quick = pick.getByRole('group', { name: 'Shortcuts' }); for (const name of ['docker/web', 'other/web']) await quick.getByRole('button', { name, exact: true }).waitFor(); await shot('same-names'); await away();
  await open(at(long)); const [path320, button] = [await where.boundingBox(), await view.getByRole('button', { name: 'Change folder' }).boundingBox()]; const card = await view.boundingBox();
  assert.ok(path320.width > 230 && path320.y >= button.y + button.height, 'the path has its own line'); assert.ok(button.x + button.width <= card.x + card.width - 8, 'the buttons stay in the card'); await shot('long-open');
  await change(); await row('odd').tap(); await pick.locator('[data-fdir]').nth(0).waitFor(); const plain = 'safe\\u{202e}gnp.stcejorp'; await row(plain).waitFor(); await shot('turned-name');
  await row(plain).tap(); await line.getByText(at('odd/' + plain)).waitFor(); await press('Open this folder'); await where.getByText(at('odd/' + plain), { exact: true }).waitFor();

  // Only a folder said yes to opens by itself: not one only named on the phone, nor a new one in its place.
  const last = (folder) => page.evaluate((f) => localStorage.setItem('p9-files-folders', JSON.stringify({ last: f, recent: [f] })), folder), back = async () => { await forget(); await page.reload(); await tab('Files'); await view.getByRole('button', { name: 'Change folder' }).and(page.locator(':enabled')).waitFor({ timeout: 30000 }); return where.innerText(); };
  await last(at('docker/web')); assert.equal(await back(), at('docker/web'));
  await last(at('repos/site')); assert.equal(await back(), 'Workspace', 'never said yes to');
  await rename(at('docker/web'), at('docker/old')); await mkdir(at('docker/web')); await last(at('docker/web')); assert.equal(await back(), 'Workspace', 'another folder of that name');

  // One said yes to before and refused now: Files says which and why, once.
  await mkdir(at('later')); await open(at('later')); await rename(at('later'), at('later-gone')); assert.equal(await back(), 'Workspace');
  const gone = page.getByText(at('later') + ' did not open: No folder there.'); await gone.first().waitFor(); await shot('last-refused'); await back(); await page.waitForTimeout(500); assert.equal(await gone.count(), 0, 'not said again');

  // Its drive hangs: Files goes on without it, and does not ask for it again by itself.
  let asked = 0; await last(at('other/web')); await forget();
  const root = (u) => u.pathname === '/files/root'; await page.route(root, async (r) => { if (r.request().method() === 'POST') { asked++; return; } await r.continue(); });
  await page.reload(); await tab('Files'); await view.getByRole('button', { name: 'Change folder' }).and(page.locator(':enabled')).waitFor({ timeout: 15000 }); assert.deepEqual([await where.innerText(), asked], ['Workspace', 1]); await page.getByText(at('other/web') + ' did not open: it took too long.').first().waitFor();
  await page.reload(); await tab('Files'); await view.getByRole('button', { name: 'Change folder' }).and(page.locator(':enabled')).waitFor({ timeout: 4000 }); await page.waitForTimeout(500); assert.equal(asked, 1, 'not asked again');
  await page.unrouteAll({ behavior: 'ignoreErrors' }); await open(at('other/web'));

  // A folder that goes by its name alone: the words say so, and what can still move it.
  await mkdir(at('other/web/.docker')); await writeFile(at('other/web/.docker/Dockerfile'), 'FROM made-up'); assert.match((await import('../apps/desktop/dev-folder.mjs')).explorerWords('sign-in-file'), /\.docker or \.config .*terminal/);
});

// A Windows computer's answers, stood in for: a path may be typed with either slash and in any case, and a drive's top ends in one.
test('a folder of a Windows computer opens with one tap, typed with / or in small letters, and so does a drive', { skip, timeout: 120000 }, async (t) => {
  const { page, view, pick, tab, row, box, press } = await phoneFiles(t, { width: 390, height: 844 });
  const home = 'C:\\Users\\made-up', answers = { [home]: ['docker'], [home + '\\docker']: [], 'C:\\': ['Users'] }, asked = [];
  await page.route((u) => u.pathname === '/files/folders', (r) => {
    const want = (new URL(r.request().url()).searchParams.get('path') || home).replace(/^~/, () => home).replaceAll('/', '\\').toLowerCase();
    const at = want === 'c:\\leads' ? home + '\\docker' : Object.keys(answers).find((name) => name.toLowerCase() === want);
    return at ? r.fulfill({ json: { path: at, workspace: 'C:\\ws', parent: at === 'C:\\' ? null : home, home, drives: [], dirs: answers[at].map((name) => ({ name, path: at + '\\' + name })) } }) : r.fulfill({ status: 404, json: { error: 'not-found', nearest: 'C:\\' } });
  });
  await page.route((u) => u.pathname === '/files/root', (r) => { if (r.request().method() !== 'POST') return r.continue(); asked.push(r.request().postDataJSON().path); return r.fulfill({ status: 403, json: { error: 'root-refused' } }); });
  await tab('Files');
  for (const [words, real] of [[typed('docker'), home + '\\docker'], ['c:\\users\\made-up\\docker', home + '\\docker'], ['C:\\', 'C:\\']]) {
    await view.getByRole('button', { name: 'Change folder' }).tap({ timeout: 30000 }); await row('docker').waitFor(); asked.length = 0;
    await box.fill(words); await press('Open this folder'); await pick.getByText('P9 keeps that folder private.').waitFor({ timeout: 8000 }).catch(() => {});
    assert.deepEqual(asked, [real], words); await press('Cancel'); await pick.waitFor({ state: 'detached' });
  }
  // While a share's path is typed, no folder of the one listed before is offered.
  await view.getByRole('button', { name: 'Change folder' }).tap(); await row('docker').waitFor(); await box.fill('\\\\server\\do'); await pick.getByText('No folders to show for this path.').waitFor(); assert.equal(await pick.locator('[data-fdir]').count(), 0);
  await press('Cancel'); await pick.waitFor({ state: 'detached' });
  // One that leads elsewhere is still shown first.
  await view.getByRole('button', { name: 'Change folder' }).tap(); await row('docker').waitFor(); asked.length = 0;
  await box.fill('C:\\leads'); await press('Open this folder'); await pick.getByText('That path leads to the folder below.').waitFor(); assert.deepEqual(asked, []);
});
