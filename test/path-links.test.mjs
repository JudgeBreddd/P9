import test from 'node:test';
import assert from 'node:assert/strict';
import { chmod, mkdir, mkdtemp, open as openFile, readdir, readFile, realpath, rename, symlink, utimes, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { _electron, chromium } from '@playwright/test';
import { daemon, http, remoteDaemon, enrollDevice, passkeyDevice, root, authenticated } from './helpers.mjs';
import { CHAT, seedChat } from './phone-c16-helpers.mjs';
import { guardFolders, readImage } from '../packages/files/index.mjs';
import { copyName, kindOf, parsePath, resolvePath, MAX_PATHS } from '../apps/server/path-links.mjs';
import { mdReply, pathAsk } from '../apps/web/src/helpers.mjs';
import { pathLike, pathLinks, pathFound, pathGone } from '../apps/web/src/chat-paths.mjs';
import { fileTextIs, fillFile } from './file-text.mjs';
import { putAway } from './next-live-shared.mjs';

const fake = path.resolve('test/fake-acp-agent.mjs');

test('path links: a written path resolves only where the chat could read it, with its line and kind', async () => {
  const top = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-paths-')));
  const workspace = path.join(top, 'ws'), outside = path.join(top, 'p9'), state = path.join(top, 'state'), own = path.join(top, 'own');
  for (const dir of [path.join(workspace, 'app', 'src'), path.join(workspace, 'docs'), outside, state, own]) await mkdir(dir, { recursive: true });
  for (const [file, text] of [['app/src/a.mjs', 'x'], ['app/run.sh', 'echo'], ['docs/p.pdf', '%PDF'], ['docs/i.png', ''], ['docs/d.svg', '<svg/>'], ['docs/z.zip', ''], ['app/.env', 'K=1'], ['app/Makefile', '']])
    await writeFile(path.join(workspace, file), text);
  await writeFile(path.join(outside, 'far.md'), '#'); await writeFile(path.join(state, 'ledger.db'), ''); await writeFile(path.join(own, 'note.md'), '');
  await symlink(path.join(outside, 'far.md'), path.join(workspace, 'app', 'link.md'));
  guardFolders(state);
  let unrestricted = false;
  const o = { workspace, home: top, loose: () => unrestricted, bases: [path.join(workspace, 'app'), workspace], own: null };
  const at = async (text, more = {}) => resolvePath(text, { ...o, ...more });

  assert.deepEqual(parsePath('src/a.mjs:12:3'), { file: 'src/a.mjs', line: 12, col: 3 });
  assert.deepEqual(parsePath('src/a.mjs).'), { file: 'src/a.mjs' }, 'sentence punctuation after it is not part of it');
  assert.equal(parsePath('https://example.com/a.md'), null, 'a web link is not a path');
  assert.deepEqual(['a.ts', 'run.sh', 'p.pdf', 'i.PNG', 'd.svg', 'z.zip', 'Makefile'].map((f) => kindOf(f, false)), ['text', 'text', 'pdf', 'image', 'svg', 'other', 'text'], 'a script is text, never run');

  assert.deepEqual(await at('src/a.mjs:4'), { text: 'src/a.mjs:4', real: path.join(workspace, 'app/src/a.mjs'), line: 4, type: 'text', rel: 'app/src/a.mjs' }, 'from the chat folder');
  assert.equal((await at('docs/p.pdf'))?.rel, 'docs/p.pdf', 'then from the project folder');
  assert.equal((await at(path.join(workspace, 'docs'))).type, 'dir', 'an absolute path inside the workspace; a folder');
  assert.equal(await at('missing.md'), null, 'a path that is not there is no link');
  assert.equal(await at('.env'), null, 'a locked name is no link');
  assert.equal(await at('../../p9/far.md'), null, 'outside the workspace: not in normal mode');
  assert.equal(await at('link.md'), null, 'nor through a link that leads out');
  assert.equal(await at(path.join(state, 'ledger.db')), null, 'P9\'s own folders: never');
  unrestricted = true;
  assert.deepEqual(await at('link.md'), { text: 'link.md', real: path.join(outside, 'far.md'), type: 'text' }, 'Unrestricted: outside the workspace, no rel');
  assert.equal(await at('~/p9/far.md').then((f) => f?.real), path.join(outside, 'far.md'), '~/ is the home folder');
  assert.equal(await at(path.join(state, 'ledger.db')), null, 'P9\'s own folders: not even Unrestricted');
  assert.equal(await at(path.join(top, 'ws/app/.env')), null, 'a locked name outside the workspace either');
  unrestricted = false;
  guardFolders(own);
  assert.deepEqual(await at('note.md', { bases: [own], own }), { text: 'note.md', real: path.join(own, 'note.md'), type: 'text', rel: 'note.md', project: true }, 'an In P9 project\'s own files');
  console.log('PASS path links: chat then project folder, line and kind, nothing locked, guarded or outside unless Unrestricted');
});

test('path links: POST /chat/:id/paths answers the ones that resolve, and refuses a bad list', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then((r) => ({ ...r, body: JSON.parse(r.text) }));
  await mkdir(path.join(instance.workspace, 'pl', 'src'), { recursive: true });
  await writeFile(path.join(instance.workspace, 'pl', 'src', 'a.mjs'), 'x');
  const made = await call('/chat', 'POST', { provider: 'claude', folder: 'pl' });
  assert.equal(made.status, 201, made.text);
  const id = made.body.conversation;
  const got = await call(`/chat/${id}/paths`, 'POST', { paths: ['src/a.mjs:3', 'src/a.mjs:3', 'missing.txt', '../../../etc/hostname', 'https://x.test/a'] });
  assert.equal(got.status, 200, got.text);
  assert.deepEqual(got.body.found.map(({ real, ...rest }) => rest), [{ text: 'src/a.mjs:3', line: 3, type: 'text', rel: 'pl/src/a.mjs' }], 'once each; nothing missing or outside');
  assert.equal((await call(`/chat/${id}/paths`, 'POST', { paths: Array(MAX_PATHS + 1).fill('a') })).status, 400);
  assert.equal((await call(`/chat/${id}/paths`, 'POST', { paths: [3] })).status, 400);
  assert.equal((await call('/chat/00000000-0000-4000-8000-000000000000/paths', 'POST', { paths: ['a'] })).status, 404);
  console.log('PASS path links route: found once, line kept, bad lists refused');
});

test('path links: a link into the chat\'s own temp folder opens its contents, read-only, in normal mode', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then((r) => ({ ...r, body: JSON.parse(r.text) }));
  const made = await call('/chat', 'POST', { provider: 'claude' });
  assert.equal(made.status, 201, made.text);
  const id = made.body.conversation, other = (await call('/chat', 'POST', { provider: 'claude' })).body.conversation;
  const base = path.join(instance.directory, '.local', 'state', 'p9-foundation');
  const tmp = path.join(base, 'tmp', id.replace(/-/g, '').slice(0, 12)), theirs = path.join(base, 'tmp', other.replace(/-/g, '').slice(0, 12));
  for (const dir of [tmp, theirs]) await mkdir(dir, { recursive: true });
  await writeFile(path.join(tmp, 'draft.md'), '# the draft'); await writeFile(path.join(theirs, 'secret.md'), 'not yours');
  await symlink(path.join(theirs, 'secret.md'), path.join(tmp, 'leak.md'));
  const draft = path.join(await realpath(tmp), 'draft.md');
  const got = await call(`/chat/${id}/paths`, 'POST', { paths: [path.join(tmp, 'draft.md'), path.join(theirs, 'secret.md'), path.join(tmp, 'leak.md'), tmp] });
  assert.equal(got.status, 200, got.text);
  assert.deepEqual(got.body.found, [{ text: path.join(tmp, 'draft.md'), real: draft, type: 'text', chat: true }], 'its own file only: not another chat\'s, not through a link, not the folder');
  const read = await call('/files?' + new URLSearchParams({ chat: id, path: draft }));
  assert.equal(read.status, 200, read.text); assert.equal(read.body.content, '# the draft', 'the link opens its contents');
  assert.equal((await call('/files?' + new URLSearchParams({ chat: other, path: draft }))).status, 404, 'another chat cannot read it by its own id');
  assert.equal((await call('/files?' + new URLSearchParams({ chat: id, path: path.join(tmp, 'leak.md') }))).status, 404, 'nor through a link out');
  assert.equal((await call('/files?' + new URLSearchParams({ chat: id, path: path.join(base, 'ledger.db') }))).status, 404, 'nor anything else of P9\'s');
  await writeFile(path.join(tmp, '.env'), 'KEY=1');
  assert.deepEqual((await call(`/chat/${id}/paths`, 'POST', { paths: [path.join(tmp, '.env')] })).body.found, [], 'a locked name in its own folder is no link');
  // The temp folder swapped for a link to somewhere else is not the chat's own any more.
  await rename(tmp, tmp + '-aside'); await symlink(theirs, tmp);
  assert.deepEqual((await call(`/chat/${id}/paths`, 'POST', { paths: [path.join(tmp, 'secret.md')] })).body.found, [], 'not through its folder swapped for a link');
  assert.equal((await call('/files?' + new URLSearchParams({ chat: id, path: path.join(theirs, 'secret.md') }))).status, 404, 'nor read through it');
  console.log('PASS path links: the chat\'s own temp file is found and read, nothing beside it');
});

test('path links: a reply marks path-shaped words, and only the ones the daemon finds become links, asked once', async () => {
  for (const w of ['main.c', 'src/a.mjs', './a.mjs', '../x/y', '~/p9/notes.md', '/etc/hosts', 'a.mjs:12', 'a.mjs:12:3', 'README.md']) assert.ok(pathLike(w), w);
  for (const w of ['e.g.', 'e.g', 'i.e', 'U.S.', 'https://x.io/a.md', 'www.x.io/a', 'and/or ', '12/34', 'a b/c', '<x>/y']) assert.ok(!pathLike(w), w);
  // A Windows path after a drive letter needs no ending; a share's, a drive alone and a word with a backslash stay text.
  for (const w of ['C:\\work\\notes', 'c:\\work', 'C:\\work\\Makefile', 'C:\\work\\Makefile:12', 'C:/work/notes']) assert.ok(pathLike(w), w);
  for (const w of ['\\\\server\\share', '\\\\server\\share\\notes', '\\\\?\\C:\\work', 'a\\b', 'and\\or', 'C:', 'C:\\', 'C:\\\\', 'ab:\\work', 'C:work', 'C:\\my notes']) assert.ok(!pathLike(w), w);
  const html = mdReply.parse('Edit `apps/a.mjs:4` and see docs/b.md, or (gone/c.txt). Not e.g. this.\n\n```\nsrc/in-code.mjs\n```');
  assert.match(html, /<code data-path="apps\/a\.mjs:4">/); assert.match(html, /<span data-path="docs\/b\.md">docs\/b\.md<\/span>,/);
  assert.match(html, /\(<span data-path="gone\/c\.txt">gone\/c\.txt<\/span>\)\./); assert.doesNotMatch(html, /data-path="e\.g/);
  assert.doesNotMatch(html, /data-path="src\/in-code/); // a code block is code, not prose
  const asks = [], draws = [];
  Object.assign(pathAsk, { ask: async (id, list) => { asks.push([id, list]); return list.filter(t => !t.startsWith('gone')).map(t => ({ text: t, type: t.endsWith('/') ? 'dir' : 'text', rel: t })); },
    usable: f => f.type === 'text', redraw: id => draws.push(id) });
  try {
    assert.equal(pathLinks(html, ''), html); // no live chat: nothing asked
    const first = pathLinks(html, 'c1');
    assert.doesNotMatch(first, /data-path-link/); // nothing known yet: plain text until the answer
    await new Promise(r => setTimeout(r, 0));
    assert.deepEqual(asks, [['c1', ['apps/a.mjs:4', 'docs/b.md', 'gone/c.txt']]]); assert.deepEqual(draws, ['c1']);
    const second = pathLinks(html, 'c1');
    assert.match(second, /<code data-path="apps\/a\.mjs:4" data-path-link data-path-chat="c1" role="link" tabindex="0"/);
    assert.match(second, /<span data-path="docs\/b\.md" data-path-link/); assert.doesNotMatch(second, /gone\/c\.txt" data-path-link/);
    assert.equal(asks.length, 1); assert.equal(pathFound('c1', 'docs/b.md').rel, 'docs/b.md');
    pathGone('c1', 'docs/b.md'); // a click found it gone
    assert.doesNotMatch(pathLinks(html, 'c1'), /docs\/b\.md" data-path-link/); assert.equal(asks.length, 1); assert.deepEqual(draws, ['c1', 'c1']);
  } finally { Object.assign(pathAsk, { ask: null, usable: () => false, redraw: () => {} }); }
});

// F10 b reopened (2026-12-06): every path P9 finds in a reply opens. These three cover the four gaps.
test('path links: a markdown link to a path is marked, a program is text, an svg is a picture', async () => {
  assert.deepEqual(['setup.exe', 'run.AppImage', 'lib.so', 'x.lnk', 'payload.pyw', 'a.xyz', 'r.docx', 'z.zip', 'p.pdf'].map((f) => kindOf(f, false)),
    ['text', 'text', 'text', 'text', 'text', 'text', 'other', 'other', 'pdf'], 'only a listed document goes to an app; a program or an unknown kind opens as text');
  const html = mdReply.parse('[the notes](docs/a.md), [far](file:///srv/x/b.txt), [win](file:///C:/Users/me/x.txt), [rel](docs/release%20notes.md), [far2](file:///srv/x/release%20notes.md), [top](#intro), [enc](javascript%3Aalert(1)), [bad](javascript:alert(1)) and [mail](mailto:a@b.co)');
  assert.match(html, /<span class="link" title="docs\/a\.md" data-path="docs\/a\.md">the notes<\/span>/, 'a link to a path is a path');
  assert.match(html, /<span class="link" title="file:\/\/\/srv\/x\/b\.txt" data-path="\/srv\/x\/b\.txt">far<\/span>/, 'file:// is its path');
  assert.match(html, /data-path="C:\/Users\/me\/x\.txt">win</, 'a Windows file URL is its drive path');
  assert.match(html, /data-path="docs\/release notes\.md">rel</, 'an explicit target is percent-decoded and may hold a space');
  assert.match(html, /data-path="\/srv\/x\/release notes\.md">far2</, 'a file URL with %20 is the path with a space');
  assert.doesNotMatch(html, /data-path="(#intro|javascript)/, 'a page anchor and an encoded scheme stay dead');
  assert.doesNotMatch(html, /data-path="(javascript|mailto)/, 'another scheme is no path');
  assert.doesNotMatch(html, /<a /, 'and never a live link');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-svg-'));
  await writeFile(path.join(dir, 'd.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="4" height="4"/>');
  await writeFile(path.join(dir, 'not.svg'), 'plain words, no picture here');
  await writeFile(path.join(dir, 'nul.svg'), '<svg width="4">\0</svg>');
  assert.equal((await readImage(dir, 'd.svg')).mimeType, 'image/svg+xml');
  for (const f of ['not.svg', 'nul.svg']) await assert.rejects(readImage(dir, f), /not-an-image/, f);
  console.log('PASS path links marks: markdown and file:// links are paths, other schemes stay dead, programs are text, svg is a picture');
});

test('path links: an outside file needs the source chat to be in Bypass at the time of each read or save', { timeout: 60000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then((r) => ({ ...r, body: JSON.parse(r.text) }));
  const id = (await call('/chat', 'POST', { provider: 'claude' })).body.conversation;
  assert.ok(id);
  const setMode = async (mode, previousEnds) => {
    const sent = await call('/chat/' + id + '/prompt', 'POST', { text: 'mode for this turn', mode });
    assert.equal(sent.status, 202, sent.text);
    for (let i = 0; i < 100; i++) {
      const { events } = (await call('/chat/events?after=0&only=' + id)).body;
      if (events.filter((e) => e.type === 'turn-end').length > previousEnds) {
        assert.equal(events.filter((e) => e.type === 'mode').at(-1)?.data.name, mode);
        return;
      }
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    assert.fail('mode turn did not finish: ' + mode);
  };
  const far = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-far-'))), file = path.join(far, 'far.txt');
  await writeFile(file, 'far away\n');
  await writeFile(path.join(far, 'p.svg'), '<svg xmlns="http://www.w3.org/2000/svg"/>');
  await writeFile(path.join(far, '.env'), 'synthetic fixture\n');
  const read = (p) => call('/files?' + new URLSearchParams({ path: p, source: id }));
  const save = (hash, content) => call('/files', 'PUT', { path: file, source: id, hash, content });
  assert.equal((await call('/files?' + new URLSearchParams({ path: file }))).status, 400, 'an absolute path alone proves no chat authority');
  assert.equal((await read(file)).status, 403, 'an unknown mode grants no outside access');
  assert.equal((await save('x', 'no')).status, 403);
  assert.equal(await readFile(file, 'utf8'), 'far away\n');

  await setMode('Bypass permissions', 0);
  assert.equal((await call('/file-protection')).body.on, true);
  const got = await read(file);
  assert.equal(got.body.content, 'far away\n', got.text);
  const image = new URLSearchParams({ path: path.join(far, 'p.svg'), source: id });
  assert.equal((await call('/files/image?' + image)).body.mimeType, 'image/svg+xml');
  assert.equal((await save(got.body.hash, 'edited\n')).status, 200);
  assert.equal((await save(got.body.hash, 'stale\n')).status, 409, 'an old hash cannot overwrite the edit');
  assert.equal(await readFile(file, 'utf8'), 'edited\n');
  for (const protectedPath of [path.join(instance.state, 'daemon.sock'), path.join(far, '.env')]) {
    assert.deepEqual((await read(protectedPath)).body, { error: 'locked-path' });
  }
  for (const p of [path.join(far, 'gone.txt'), 'relative/x.txt']) assert.notEqual((await read(p)).status, 200, p);

  await setMode('Manual', 1);
  assert.equal((await read(file)).status, 403, 'the previous Bypass turn grants no access in Manual');
  assert.equal((await save(got.body.hash, 'no')).status, 403);
  assert.equal(await readFile(file, 'utf8'), 'edited\n');
});

test('path links: on /next in the window a markdown link, an svg, a pdf, another kind and an outside file all open', { timeout: 150000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then((r) => ({ ...r, body: JSON.parse(r.text) }));
  const pl = path.join(instance.workspace, 'pl'); await mkdir(pl, { recursive: true });
  await writeFile(path.join(pl, 'notes.txt'), 'the notes\n');
  await writeFile(path.join(pl, 'pic.svg'), '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><rect width="40" height="40" fill="#8CA6EC"/></svg>');
  await writeFile(path.join(pl, 'doc.pdf'), '%PDF-1.4\n'); await writeFile(path.join(pl, 'pack.zip'), 'PK');
  await writeFile(path.join(pl, 'payload.pyw'), 'print(1)\n'); await writeFile(path.join(pl, 'r.docx'), 'PK');
  const far = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-far-'))), farFile = path.join(far, 'far.txt');
  await writeFile(farFile, 'far away\n');
  assert.equal((await call('/file-protection')).body.on, true);
  const id = (await call('/chat', 'POST', { provider: 'claude', folder: 'pl' })).body.conversation;
  const sent = await call('/chat/' + id + '/prompt', 'POST', { mode: 'Bypass permissions', text: `see [the notes](notes.txt), pic.svg, doc.pdf, pack.zip, payload.pyw, r.docx and ${farFile}` });
  assert.equal(sent.status, 202, sent.text);
  for (let i = 0; i < 150; i++) { const ev = (await call('/chat/events?after=0&only=' + id)).body; if (JSON.stringify(ev).includes('echo:see')) break; await new Promise((r) => setTimeout(r, 100)); }
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-paths-')), profile = path.join(top, 'profile'), opener = path.join(top, 'open');
  await writeFile(opener, `#!/bin/sh\necho "$1" >> "${top}/opened"\n`); await chmod(opener, 0o755);
  const env = { ...process.env, P9_NEXT: '1', P9_OPEN_URL: opener }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow(), link = (p) => page.locator(`[data-reply] [data-path="${p}"][data-path-link]`).first();
  for (const p of ['notes.txt', 'pic.svg', 'doc.pdf', 'pack.zip', 'payload.pyw', 'r.docx', farFile]) await link(p).waitFor({ timeout: 30000 });
  const text = page.locator('[data-slot="file-text"]');
  await link('notes.txt').click();
  await fileTextIs(page, 'the notes\n', { timeout: 10000 }); // a markdown link to a path opens the file
  await putAway(page);
  await link('pic.svg').click();
  const img = page.locator('[data-slot="file-editor"] img'); await img.waitFor({ timeout: 10000 });
  assert.ok(await img.evaluate((i) => i.complete && i.naturalWidth > 0), 'the svg draws as a picture');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT f10b-svg ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  await putAway(page);
  await link(farFile).click();
  await fileTextIs(page, 'far away\n', { timeout: 10000 }); // a file outside the workspace opens by its path
  await fillFile(text, 'far edited\n'); await text.press('Control+s');
  for (let i = 0; i < 100 && await readFile(farFile, 'utf8') !== 'far edited\n'; i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal(await readFile(farFile, 'utf8'), 'far edited\n', 'and saves there');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT f10b-outside ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  await putAway(page);
  await link('payload.pyw').click();
  await fileTextIs(page, 'print(1)\n', { timeout: 10000 }); // a script type no list names opens as words, never runs
  await putAway(page);
  await link('doc.pdf').click(); await link('pack.zip').click(); await link('r.docx').click();
  const opened = async () => readFile(path.join(top, 'opened'), 'utf8').catch(() => '');
  for (let i = 0; i < 100 && (await opened()).split('\n').filter(Boolean).length < 3; i++) await new Promise((r) => setTimeout(r, 100));
  assert.deepEqual((await opened()).split('\n').filter(Boolean).sort(), ['other:' + path.join(pl, 'pack.zip'), 'other:' + path.join(pl, 'r.docx'), 'pdf:' + path.join(pl, 'doc.pdf')], 'a pdf and listed documents go to main by the daemon\'s path');
  console.log('PASS path links window, every kind: markdown link, svg picture, outside file read and saved, pdf and zip opened by main');
});

// A chat on a remote daemon. The file is there, not here, so desktop main brings a pdf or a listed document over the
// tunnel into its own folder and opens that copy; a file the server can run (its execute bit) is refused there, not copied.
test('path links: on /next in Server mode a pdf and a listed document come over the tunnel and open here, copied again only when changed; one the server can run does not', { skip: process.platform === 'win32' ? 'Unix sockets and sh' : false, timeout: 150000 }, async (t) => {
  const local = await daemon(t);
  const remote = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(remote.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(remote.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then((r) => ({ ...r, body: JSON.parse(r.text) }));
  const pl = path.join(remote.workspace, 'pl'); await mkdir(pl, { recursive: true });
  // Bigger than one 4 MiB piece, so the copy takes more than one.
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024, 7)]);
  // A whole-second mtime, so the rewrite below can put it back exactly.
  await writeFile(path.join(pl, 'doc.pdf'), pdf); await utimes(path.join(pl, 'doc.pdf'), 1700000000, 1700000000); await writeFile(path.join(pl, 'r.docx'), 'PK docx');
  await writeFile(path.join(pl, 'run.zip'), 'PK'); await chmod(path.join(pl, 'run.zip'), 0o755);
  // A name Windows cannot hold (saved with _), and a device name Windows keeps (saved with a _ in front).
  await writeFile(path.join(pl, 'what?.pdf'), '%PDF question'); await writeFile(path.join(pl, 'CON.pdf'), '%PDF device');
  const id = (await call('/chat', 'POST', { provider: 'claude', folder: 'pl' })).body.conversation;
  assert.equal((await call('/chat/' + id + '/rename', 'POST', { title: 'Server files' })).status, 200);
  await call('/chat/' + id + '/prompt', 'POST', { text: 'see doc.pdf, r.docx and run.zip, `what?.pdf` and `CON.pdf`' });
  for (let i = 0; i < 150; i++) { const ev = (await call('/chat/events?after=0&only=' + id)).body; if (JSON.stringify(ev).includes('echo:see')) break; await new Promise((r) => setTimeout(r, 100)); }
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-o371-')), server = path.join(top, 'server'), runtime = path.join(top, 'local');
  await mkdir(server); await mkdir(runtime, { mode: 0o700 }); await symlink(remote.state, path.join(server, 'p9-foundation'));
  const ssh = path.join(top, 'ssh'), opener = path.join(top, 'open'), q = s => "'" + s + "'";
  await writeFile(ssh, '#!/bin/sh\nFAKE_RUNTIME=' + q(server) + ' FAKE_SSH_LOG=' + q(path.join(top, 'ssh.log')) + ' exec ' + q(process.execPath) + ' ' + q(path.join(root, 'test/fake-ssh.mjs')) + ' "$@"\n');
  await writeFile(opener, `#!/bin/sh\necho "$1" >> "${top}/opened"\n`); await chmod(ssh, 0o755); await chmod(opener, 0o755);
  const profile = path.join(top, 'profile'); await mkdir(profile);
  await writeFile(path.join(profile, 'p9-server.json'), JSON.stringify({ host: 'test-host' }));
  const env = { ...process.env, P9_NEXT: '1', P9_SSH: ssh, XDG_RUNTIME_DIR: runtime, P9_OPEN_URL: opener }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', local.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  await page.getByText('Connected to test-host', { exact: true }).waitFor({ timeout: 20000 });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Server files' }).click({ timeout: 15000 });
  const link = (p) => page.locator(`[data-reply] [data-path="${p}"][data-path-link]`).first();
  for (const p of ['doc.pdf', 'r.docx', 'run.zip', 'what?.pdf', 'CON.pdf']) await link(p).waitFor({ timeout: 10000 });
  const opened = async () => (await readFile(path.join(top, 'opened'), 'utf8').catch(() => '')).split('\n').filter(Boolean);
  const until = async (n) => { for (let i = 0; i < 150 && (await opened()).length < n; i++) await new Promise((r) => setTimeout(r, 100)); return opened(); };
  // Two clicks in one task, so the second asks while the first copy is still coming: both wait for that one copy.
  await link('doc.pdf').evaluate((a) => { a.click(); a.click(); }); await link('r.docx').click();
  const first = await until(3);
  const got = Object.fromEntries(first.map((l) => [l.slice(0, l.indexOf(':')), l.slice(l.indexOf(':') + 1)]));
  assert.deepEqual(Object.keys(got).sort(), ['other', 'pdf'], 'the pdf and the document opened, no refusal');
  assert.deepEqual(first.filter((l) => l.startsWith('pdf:')), ['pdf:' + got.pdf, 'pdf:' + got.pdf], 'both clicks opened the one copy');
  const copies = path.join(profile, 'opened'), folders = async () => (await readdir(copies).catch(() => [])).length;
  assert.ok(got.pdf.startsWith(copies + path.sep) && got.other.startsWith(copies + path.sep) && path.basename(got.pdf) === 'doc.pdf' && path.basename(got.other) === 'r.docx', 'each opens from a copy in this app\'s own folder, under its own name');
  assert.ok((await readFile(got.pdf)).equals(pdf), 'the copy holds the server file\'s bytes, every piece');
  assert.equal(await readFile(got.other, 'utf8'), 'PK docx');
  assert.equal(await folders(), 2, 'two clicks during one copy made one copy');
  // Only the copy's metadata moved (an opener's tag, a chmod): its ctime, not its mtime. Still the same copy.
  await chmod(got.pdf, 0o400);
  await link('doc.pdf').click();
  assert.equal((await until(4))[3], 'pdf:' + got.pdf, 'a later click opens the same copy, its metadata touched');
  assert.equal(await folders(), 2, 'and copies nothing again');
  // Rewritten in place at the same size, its mtime put back (cp -p, rsync -t): only its ctime says so, and it is copied again.
  const fresh = Buffer.alloc(pdf.length, 9), fh = await openFile(path.join(pl, 'doc.pdf'), 'r+');
  await fh.write(fresh, 0, fresh.length, 0); await fh.close(); await utimes(path.join(pl, 'doc.pdf'), 1700000000, 1700000000);
  await link('doc.pdf').click();
  const re = (await until(5))[4];
  assert.ok(re.startsWith('pdf:' + copies + path.sep) && re !== 'pdf:' + got.pdf, 'a same-size rewrite that kept its mtime is copied again: ' + re);
  assert.ok((await readFile(re.slice(4))).equals(fresh), 'with the new bytes');
  // The copy here changed at the same size (its default app saved it): not the server's file any more, so copied again.
  await writeFile(re.slice(4), Buffer.alloc(pdf.length, 1));
  await link('doc.pdf').click();
  const again = (await until(6))[5];
  assert.ok(again.startsWith('pdf:' + copies + path.sep) && again !== re, 'a same-size edit of the copy here is not reused: ' + again);
  assert.ok((await readFile(again.slice(4))).equals(fresh), 'the server\'s bytes again');
  assert.equal(await folders(), 4);
  await link('what?.pdf').click();
  const asked = (await until(7))[6];
  assert.ok(asked.startsWith('pdf:' + copies + path.sep) && path.basename(asked) === 'what_.pdf', 'a name Windows cannot hold is saved with _');
  assert.equal(await readFile(asked.slice(4), 'utf8'), '%PDF question');
  await link('CON.pdf').click();
  const device = (await until(8))[7];
  assert.ok(device?.startsWith('pdf:' + copies + path.sep) && path.basename(device) === '_CON.pdf', 'a Windows device name opens, saved with a _ in front: ' + device);
  assert.equal(await readFile(device.slice(4), 'utf8'), '%PDF device');
  await link('run.zip').click();
  await page.locator('[data-slot="toast-title"]', { hasText: 'run.zip did not open: P9 never runs a program from a link.' }).first().waitFor({ timeout: 10000 });
  // It slides up from below the window: on screen once the whole toast is inside it.
  await page.locator('[data-slot="toast-title"]', { hasText: 'run.zip did not open: P9 never runs a program from a link.' }).first().evaluate((e) => new Promise((ok) => { const box = e.closest('[data-slot="toast"]'), at = () => box.getBoundingClientRect().bottom <= innerHeight ? ok() : requestAnimationFrame(at); at(); }));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o371-program ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  assert.equal((await opened()).length, 8, 'it does not reach an app here');
  assert.equal(await folders(), 6, 'nor is copied');
  console.log('PASS O371 Server mode: a pdf (two pieces, one copy for two clicks during it, reused on a later click, copied again after a same-size rewrite there or edit here), a docx, a ? name and a device name opened from copies here; an executable refused');
});

// The server's name and kind are only its word: desktop main saves a copy under copyName, which works the kind out again.
test('path links: a server file copy name refuses a program called a document and cleans a Windows-illegal name', () => {
  for (const [name, type] of [['x.js', 'other'], ['run.cmd', 'other'], ['a.bat', 'pdf'], ['p.ps1', 'other'], ['doc.pdf', 'other'], ['r.docx', 'pdf'], ['x.exe', 'other'], ['p.pdf', 'text'], ['CON.js', 'other'], ['', 'pdf'], [null, 'pdf'], ['x.pdf ', 'pdf'], ['x.js.', 'other']])
    assert.equal(copyName(name, type), null, `${name} as ${type} is refused`);
  assert.deepEqual([['report 10:30.pdf', 'pdf'], ['what?.docx', 'other'], ['a*b|c"d<e>.zip', 'other'], ['.hidden.pdf', 'pdf'], ['dir/doc.pdf', 'pdf'], ['doc.pdf', 'pdf'],
    ['CON.pdf', 'pdf'], ['aux.docx', 'other'], ['nul .zip', 'other'], ['com1.pdf', 'pdf'], ['lpt9.zip', 'other']].map(([n, k]) => copyName(n, k)),
  ['report 10_30.pdf', 'what_.docx', 'a_b_c_d_e_.zip', '_hidden.pdf', 'doc.pdf', 'doc.pdf', '_CON.pdf', '_aux.docx', '_nul .zip', '_com1.pdf', '_lpt9.zip'],
  'a name Windows cannot hold keeps its kind, with _ for each refused character and in front of a device name');
  console.log('PASS O371 copy name: kind worked out here again, Windows-illegal names cleaned');
});

// /next in the app: main's p9:open-found takes the loaded page, so a pdf in a reply there opens by the daemon's path too.
test('path links: on /next in the window a pdf goes to main, and Open in Dev reaches the desktop', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] }));
  const call = (route, method = 'GET', body) => http({ socketPath: path.join(instance.state, 'daemon.sock'), route, method,
    headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
    .then((r) => ({ ...r, body: JSON.parse(r.text) }));
  const pl = path.join(instance.workspace, 'pl'); await mkdir(pl, { recursive: true });
  await writeFile(path.join(pl, 'doc.pdf'), '%PDF-1.4\n');
  const id = (await call('/chat', 'POST', { provider: 'claude', folder: 'pl' })).body.conversation;
  await call('/chat/' + id + '/prompt', 'POST', { text: 'see doc.pdf' });
  for (let i = 0; i < 150; i++) { const ev = (await call('/chat/events?after=0&only=' + id)).body; if (JSON.stringify(ev).includes('echo:see')) break; await new Promise((r) => setTimeout(r, 100)); }
  const top = await mkdtemp(path.join(os.tmpdir(), 'p9-paths-')), opener = path.join(top, 'open');
  await writeFile(opener, `#!/bin/sh\necho "$1" >> "${top}/opened"\n`); await chmod(opener, 0o755);
  const env = { ...process.env, P9_NEXT: '1', P9_OPEN_URL: opener }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + path.join(top, 'profile')], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill(); });
  const page = await app.firstWindow();
  const link = page.locator('[data-reply] [data-path="doc.pdf"][data-path-link]').first();
  await link.waitFor({ timeout: 30000 });
  await link.click();
  const opened = async () => readFile(path.join(top, 'opened'), 'utf8').catch(() => '');
  for (let i = 0; i < 100 && !(await opened()); i++) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await opened()).trim(), 'pdf:' + path.join(pl, 'doc.pdf'), 'the pdf goes to main by the daemon\'s path');
  // /next also reaches the desktop's two Dev requests (only the old screen's page could before): Changes > Open in Dev and the
  // Workspace card's Open in Dev get an answer, not a refused sender.
  const fromNext = (fn, ...a) => page.evaluate(([fn, a]) => window.p9[fn](...a).then(r => r, e => 'threw: ' + e.message), [fn, a]);
  assert.deepEqual(await fromNext('openInDev', '/etc/hostname', 1), { ok: false });
  const chatOpen = await fromNext('devOpenChat', crypto.randomUUID());
  assert.ok(chatOpen?.error, JSON.stringify(chatOpen));
});

test('path links: a signed-in phone gets a workspace pdf in pieces, never a file outside the workspace, a program or a link', { skip: process.platform === 'win32' ? 'Windows CI has no Playwright Chromium' : false, timeout: 60000 }, async (t) => {
  const server = await remoteDaemon(t);
  seedChat(server);
  const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(5 * 1024 * 1024, 7)]);
  await writeFile(path.join(server.workspace, 'doc.pdf'), pdf);
  await writeFile(path.join(server.workspace, 'run.zip'), 'PK'); await chmod(path.join(server.workspace, 'run.zip'), 0o755);
  const far = await realpath(await mkdtemp(path.join(os.tmpdir(), 'p9-far-'))); await writeFile(path.join(far, 'far.pdf'), '%PDF far');
  await symlink(path.join(far, 'far.pdf'), path.join(server.workspace, 'link.pdf'));
  const browser = await chromium.launch();
  t.after(() => browser.close());
  const session = await enrollDevice(server, await passkeyDevice(browser, server, 'phone'));
  const piece = (text, offset, s = session, op = crypto.randomUUID()) => server.remote('/chat/' + CHAT + '/found-piece', { method: 'POST', session: s, body: { text, offset }, headers: { 'x-p9-op': op } });
  const op = crypto.randomUUID(), one = await piece('doc.pdf', 0, session, op);
  assert.equal(one.status, 200, one.text);
  const two = await piece('doc.pdf', one.body.bytes);
  assert.deepEqual([one.body.size, one.body.type, one.body.name, two.body.mtimeMs], [pdf.length, 'pdf', 'doc.pdf', one.body.mtimeMs]);
  assert.ok(Buffer.concat([Buffer.from(one.body.data, 'base64'), Buffer.from(two.body.data, 'base64')]).equals(pdf), 'the two pieces are the file');
  // A piece is a read: nothing kept in the operation ledger (it would hold 4 MiB of base64 for a week).
  const db = new DatabaseSync(path.join(server.directory, '.local', 'state', 'p9-foundation', 'p9.db'), { timeout: 5000 });
  assert.equal(db.prepare('SELECT count(*) AS n FROM operations WHERE id = ?').get(op).n, 0);
  db.prepare('INSERT INTO events (conversation, type, data, at) VALUES (?, ?, ?, ?)')
    .run(CHAT, 'mode', JSON.stringify({ name: 'Bypass permissions' }), Date.now());
  db.close();
  // The source chat's Bypass mode lets the desktop find an outside file. A phone still cannot read it, even through a symlink.
  assert.equal((await server.desk('/file-protection')).body.on, true);
  assert.equal((await server.desk('/chat/' + CHAT + '/found-piece', 'POST', { text: path.join(far, 'far.pdf'), offset: 0 })).status, 200, 'the desktop reads it');
  assert.deepEqual([(await piece(path.join(far, 'far.pdf'), 0)).body.error, (await piece('link.pdf', 0)).body.error], ['gone', 'gone']);
  assert.deepEqual([(await piece('run.zip', 0)).status, (await piece('run.zip', 0)).body.error], [403, 'program']);
  // No CSRF token: refused before it is read.
  assert.equal((await piece('doc.pdf', 0, { token: session.token, csrf: 'wrong' })).status, 403);
  console.log('PASS path links phone pieces: workspace pdf in two pieces, unledgered; outside, link out and program refused; CSRF needed');
});
