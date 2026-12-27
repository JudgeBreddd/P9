// Finding the chats from before P9, their project and their words (apps/server/old-chats.mjs).
import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import * as old from '../apps/server/old-chats.mjs';
import { oldHome } from './old-chats-helpers.mjs';

const setup = (t, under = os.tmpdir()) => {
  const home = fs.realpathSync.native(fs.mkdtempSync(path.join(under, 'old-chats-'))), wait = { scan: 60_000, read: 60_000 }, reader = old.openOldChats({ home, wait }), awake = setInterval(() => {}, 1000); // the worker holds nothing open
  t.after(async () => { clearInterval(awake); await reader.close(); fs.rmSync(home, { recursive: true, force: true }); });
  const made = oldHome(home), root = made.folder(path.join(home, 'workspace'));
  const scan = (more) => reader.scan({ known: {}, projects: [], apart: [], now: made.now, ...more });
  const placed = async (more) => Object.fromEntries((await scan(more)).chats.map((c) => [c.session, c.folder && path.relative(home, c.folder)]));
  return { ...made, root, reader, wait, scan, placed };
};
const times = (n, make) => Array.from({ length: n }, make);

test('a chat started in a shared folder goes to the project it worked on, and P9 does not guess', { timeout: 60_000 }, async (t) => {
  const s = setup(t);
  s.folder(s.root, '.git/', 'AGENTS.md');
  const shop = s.folder(path.join(s.root, 'shop'), '.git/', 'src/'), site = s.folder(path.join(s.root, 'site'), 'AGENTS.md');
  const inShop = times(3, () => s.claude(s.root, ['Fix the cart', { edit: path.join(shop, 'src', 'cart.js') }, 'And the tests', { run: 'cd shop && npm test' }]).id);
  const byPatch = s.codex(s.root, ['Fix the cart', { patch: 'shop/src/cart.js' }, 'thanks']).id;
  const inSite = times(3, () => s.claude(s.root, ['Fix the page', { edit: path.join(site, 'index.html') }, 'ok']).id);
  const mixed = s.claude(s.root, ['Both', { edit: path.join(shop, 'a.js') }, { edit: path.join(site, 'b.js') }, 'ok']).id, none = s.claude(s.root, ['What is a cart?', { agent: 'A cart.' }, 'ok']).id;
  const at = await s.placed();
  for (const id of [...inShop, byPatch]) assert.equal(at[id], path.join('workspace', 'shop'));
  for (const id of inSite) assert.equal(at[id], path.join('workspace', 'site'));
  assert.equal(at[mixed], null); assert.equal(at[none], null);
});

test('a shared folder with one project in use is shared from 3 chats on', { timeout: 60_000 }, async (t) => {
  const s = setup(t);
  s.folder(s.root, 'AGENTS.md');
  const shop = s.folder(path.join(s.root, 'shop'), '.git/');
  const work = () => s.claude(s.root, ['Fix the cart', { edit: path.join(shop, 'cart.js') }, 'ok']).id;
  const two = times(2, work);
  // Two are not enough to call it shared, and a project needs 3 chats or P9's own project on that folder.
  assert.equal((await s.placed())[two[0]], null);
  assert.equal((await s.placed({ projects: [s.root] }))[two[0]], 'workspace');
  const third = work(), at = await s.placed();
  for (const id of [...two, third]) assert.equal(at[id], path.join('workspace', 'shop'));
});

test('a repository is one project, whatever is inside it', { timeout: 60_000 }, async (t) => {
  const s = setup(t);
  // Packages with an AGENTS.md each, under a package file of its own.
  const mono = s.folder(path.join(s.root, 'mono'), '.git/', 'package.json'), ids = [];
  for (const name of ['web', 'api']) { const dir = s.folder(path.join(mono, 'packages', name), 'package.json', 'AGENTS.md'); ids.push(...times(3, () => s.claude(mono, ['Fix it', { edit: path.join(dir, 'x.js') }, 'ok']).id)); }
  // Packages that are only packages, with nothing at the top.
  const plain = s.folder(path.join(s.root, 'plain'), '.git/'), plains = [];
  for (const name of ['web', 'api']) { const dir = s.folder(path.join(plain, name), 'package.json'); plains.push(...times(3, () => s.claude(plain, ['Fix it', { edit: path.join(dir, 'x.js') }, 'ok']).id)); }
  // One folder inside with a package file, and work on the folder's own files.
  const app = s.folder(path.join(s.root, 'horizon'), 'AGENTS.md', 'plan.md', 'app/'), apps = times(3, () => s.claude(app, ['Plan it', { edit: path.join(app, 'plan.md') }, { edit: path.join(app, 'app', 'x.js') }, 'ok']).id);
  fs.writeFileSync(path.join(app, 'app', 'package.json'), '');
  const gone = times(3, () => s.claude(path.join(s.root, 'gone'), ['Hello', 'there']).id);
  const at = await s.placed();
  for (const id of ids) assert.equal(at[id], path.join('workspace', 'mono'));
  for (const id of plains) assert.equal(at[id], path.join('workspace', 'plain'));
  for (const id of apps) assert.equal(at[id], path.join('workspace', 'horizon'));
  for (const id of gone) assert.equal(at[id], null, 'its folder is not there any more');
});

test('what is left out is counted by reason', { timeout: 60_000 }, async (t) => {
  const s = setup(t, import.meta.dirname), says = ['One', { agent: 'ok' }, 'Two'];
  const own = path.join(s.home, 'state'), kept = [s.claude(s.root, says), s.claude(s.root, says, { entrypoint: 'cli' }), s.codex(s.root, says), s.codex(s.root, says, { originator: 'codex_vscode' })].map((c) => c.id);
  s.claude(s.root, says, { entrypoint: 'sdk-cli' }); s.codex(s.root, says, { originator: 'codex_exec' });
  s.claude(s.root, says, { name: 'agent-a1.jsonl' }); s.codex(s.root, says, { source: { subagent: 'review' } });
  s.claude(s.root, says, { entrypoint: 'sdk-ts' }); s.codex(s.root, says, { originator: 'p9' }); s.claude(own, says); s.claude(s.root, ['[P9: a note]\n\nOne', 'Two']);
  // The system's temp folder, named by a link here as Windows may name it by its short name: left out under both names.
  const temp = s.folder(path.join(s.home, 'temp')), named = path.join(s.home, 'temp-link'), was = { TMPDIR: process.env.TMPDIR, TEMP: process.env.TEMP };
  fs.symlinkSync(temp, named, 'junction'); process.env.TMPDIR = process.env.TEMP = named;
  t.after(() => { for (const [key, value] of Object.entries(was)) if (value === undefined) delete process.env[key]; else process.env[key] = value; });
  s.claude(path.join(temp, 'x'), says); s.claude(path.join(named, 'x'), says);
  s.claude('/tmp/x', says); s.claude(s.root, ['One', { agent: 'ok' }]); s.claude(s.root, says, { days: 100 });
  fs.writeFileSync(path.join(s.home, '.claude', 'projects', randomUUID() + '.txt'), 'not a chat');
  const here = s.claude(s.root, says).id, deleted = s.codex(s.root, says).id;
  const { chats, left } = await s.scan({ known: { [here]: 'here', [deleted]: 'deleted' }, apart: [own] });
  assert.deepEqual(chats.map((c) => c.session).sort(), kept.sort());
  assert.deepEqual(left, { automated: 2, subagent: 2, app: 4, temp: 3, short: 1, old: 1, here: 1, deleted: 1 });
});

test('the newest 300 are taken', { timeout: 60_000 }, async (t) => {
  const s = setup(t), oldest = s.claude(s.root, ['One', 'Two'], { days: 50 }).id;
  times(300, () => s.claude(s.root, ['One', 'Two']));
  const { chats, left } = await s.scan();
  assert.equal(chats.length, 300); assert.deepEqual(left, { many: 1 }); assert.ok(!chats.some((c) => c.session === oldest));
});

test('only the words of the user and the agent are read, each once, and nothing is written', { timeout: 60_000 }, async (t) => {
  const s = setup(t);
  const { id, file } = s.claude(s.root, ['<system-reminder>be good</system-reminder>Fix the cart\u2028now', '<command-name>/clear</command-name>', { agent: 'On it.' }, { read: path.join(s.root, 'a') },
    { raw: { isMeta: true, message: { content: 'meta' } } }, { raw: { isSidechain: true, message: { content: 'side' } } }, { raw: { origin: { kind: 'task' }, message: { content: 'task' } } },
    { raw: { message: { content: [{ type: 'tool_result', content: 'secret output' }] } } }, 'Thanks'], { rows: ['{broken', { type: 'ai-title', aiTitle: 'Made up' }, { type: 'custom-title', customTitle: 'The cart' }] });
  const ide = '# Context from my IDE setup:\n\n## Open tabs:\n- a.js\n\n## My request for Codex:\nFix the page';
  const codex = [true, false].map((events) => s.codex(s.root, [ide, { agent: 'Done.' }, 'Fix the page', 'Again'], { events }));
  const files = [file, ...codex.map((c) => c.file)], before = files.map((f) => [fs.readFileSync(f), fs.statSync(f).mtimeMs]);
  const { chats } = await s.scan(), of = (id) => chats.find((c) => c.session === id), words = async (id) => (await s.reader.read(of(id))).map((turn) => [turn.role, turn.text]);
  assert.equal(of(id).title, 'The cart');
  assert.deepEqual(await words(id), [['user', 'Fix the cart\u2028now'], ['agent', 'On it.'], ['user', 'Thanks']]);
  for (const c of codex) { assert.equal(of(c.id).title, 'Fix the page'); assert.deepEqual(await words(c.id), [['user', 'Fix the page'], ['agent', 'Done.'], ['user', 'Fix the page'], ['user', 'Again']]); }
  assert.deepEqual(files.map((f) => [fs.readFileSync(f), fs.statSync(f).mtimeMs]), before);
});

test('a secret is taken out before a long text is cut', { timeout: 60_000 }, async (t) => {
  const s = setup(t), key = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  const { id } = s.claude(s.root, ['Use ' + key + ' for it', 'x '.repeat(49_990) + key + ' and more']);
  const chat = (await s.scan()).chats.find((c) => c.session === id), all = JSON.stringify([chat, await s.reader.read(chat)]);
  assert.ok(!all.includes('ghp_') && all.includes('[secret:'), all.slice(0, 400));
  assert.ok((await s.reader.read(chat)).every((turn) => turn.text.length <= 100_000));
});

test('a secret cut in half, in a title or at the end of a long text, does not stay', { timeout: 60_000 }, async (t) => {
  const s = setup(t), block = (n) => '-----BEGIN RSA ' + 'PRIVATE KEY-----\n' + 'MIIEowIBAAKCAQEA'.repeat(n / 16) + '\n-----END RSA ' + 'PRIVATE KEY-----', token = 'ghp_' + 'a1B2c3D4e5F6g7H8i9J0k1L2m3N4o5P6q7R8';
  const long = (block(150_000) + ' word'.repeat(20_000)).slice(0, 199_979) + ' ' + token + ' and more', short = (block(840) + ' word'.repeat(100)).slice(0, 939) + ' ' + token;
  const ids = [block(1_696), short, long].map((first) => s.claude(s.root, [first, 'ok']).id), { chats } = await s.scan();
  for (const id of ids) {
    const chat = chats.find((c) => c.session === id), all = JSON.stringify([chat, await s.reader.read(chat)]);
    assert.ok(!all.includes('MIIE') && !all.includes('ghp_') && all.includes('[secret:'), all.slice(0, 300));
  }
});

test('a start folder that is relative, on the network or too long is not looked at, nor an odd id taken', { timeout: 60_000 }, async (t) => {
  for (const bad of ['work', '', 5, null, '\\\\server\\share', '//server/share', '\\\\?\\UNC\\server\\share', 'C:work', 'C:\\' + 'a'.repeat(10_000)]) assert.equal(old.localStart(bad, path.win32), null, String(bad).slice(0, 40));
  assert.equal(old.localStart('C:\\work\\.\\shop', path.win32), 'C:\\work\\shop'); assert.equal(old.localStart('//server/share'), null);
  const s = setup(t), says = ['One', { run: 'cat a/b' }, { patch: 'a/b' }, 'Two'];
  for (const cwd of ['work', '//server/share', '/' + 'a/'.repeat(5_000)]) s.codex(cwd, says);
  s.codex(s.root, says, { id: '__proto__' });
  assert.deepEqual(await s.scan(), { chats: [], left: { short: 4 } });
});

test('a text made to be slow is not, and a request that takes too long fails alone', { timeout: 60_000 }, async (t) => {
  const from = performance.now(), names = Array.from({ length: 50_000 }, (_, i) => `<ide_${i.toString(26).replace(/\d/g, (d) => 'qrstuvwxyz'[d])}>`).join('');
  assert.equal(old.ownWords('<ide_a>'.repeat(100_000) + '<ide_b>x</ide_b>'), '<ide_a>'.repeat(100_000)); assert.equal(old.ownWords(names), names);
  assert.equal(old.ownWords('<ide_a>1</ide_a>One<system-reminder>2</system-reminder> two'), 'One two');
  assert.ok(performance.now() - from < 5_000);
  const s = setup(t); s.claude(s.root, ['One', { run: 'cd a; '.repeat(100_000) }, 'Two']);
  const [chat] = (await s.scan()).chats;
  await assert.rejects(s.reader.read({ ...chat, file: path.join(s.home, 'gone.jsonl') }), { message: 'ENOENT' }, 'the code only, no path');
  s.wait.scan = 1;
  await s.reader.close(); // a new reader, so the time runs out while its worker starts
  const reader = old.openOldChats({ home: s.home, wait: s.wait });
  t.after(() => reader.close());
  await assert.rejects(reader.scan({ known: {}, projects: [], apart: [], now: s.now }), { message: 'old-chats-slow' });
  assert.equal((await reader.read(chat)).length, 2, 'the next request gets a new worker');
});
