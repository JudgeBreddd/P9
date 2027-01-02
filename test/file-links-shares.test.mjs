// Which files a chat's links and pictures may name under Windows' path rules, on any system: the modules run with node:path's
// win32 rules and a stand-in for the disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { realpath } from 'node:fs/promises';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const win = path.win32, read = [], files = new Map();
// Windows' rules take a path without a drive from the current folder's.
if (process.platform !== 'win32') process.cwd = () => 'D:\\p9';
// links: a folder or file that is a link, and where it leads, as readlink gives it.
// shut: one that is not there, or that Windows refuses a look at, and the error's code.
const links = new Map(), shut = new Map(), linkAt = (p) => { read.push(p); const at = win.resolve(p).toLowerCase(); if (shut.has(at)) throw Object.assign(new Error(shut.get(at)), { code: shut.get(at) }); return links.get(at); };
globalThis.__disk = {
  realpath: async (p) => { read.push(p); const f = files.get(win.resolve(p).toLowerCase()); if (!f) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return f; },
  stat: async (p) => { read.push(p); return { isFile: () => true, isDirectory: () => false }; },
  lstat: async (p) => { const to = linkAt(p); return { isSymbolicLink: () => to !== undefined }; }, readlink: async (p) => linkAt(p),
  lstatSync: (p) => { const to = linkAt(p); return { isSymbolicLink: () => to !== undefined }; }, readlinkSync: (p) => linkAt(p),
};
// The shares as packages/files sees them on Windows: one of this computer has its local path as a second name, one that
// cannot be looked at throws, and any other is another computer's.
const HERE = { '\\\\pc\\team': 'C:\\team', '\\\\pc\\shut': 'C:\\team\\_private' };
globalThis.__localName = (full) => {
  if (full.startsWith('\\\\off\\')) throw Object.assign(new Error('EIO: ' + full), { code: 'EIO' });
  const share = Object.keys(HERE).find((at) => (full + '\\').startsWith(at + '\\'));
  return share ? HERE[share] + full.slice(share.length) : null;
};
const fake = (code) => ({ url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true });
registerHooks({ resolve(specifier, context, next) {
  if (/\/apps\/server\/path-links\.mjs$/.test(context.parentURL ?? '')) {
    if (specifier === 'node:path') return fake('import p from "node:path"; export default p.win32;');
    if (specifier === 'node:fs/promises') return fake('export const { realpath, stat, lstat, readlink } = globalThis.__disk;');
    if (specifier === 'node:fs') return fake('export const { lstatSync, readlinkSync } = globalThis.__disk;');
  }
  if (/\/packages\/files\/index\.mjs$/.test(context.parentURL ?? '')) {
    if (specifier === 'node:path') return fake('import p from "node:path"; export default p.win32;');
    if (specifier === './win32.mjs') return fake('export const localName = globalThis.__localName;');
  }
  return next(specifier, context);
} });
const platform = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { ...platform, value: 'win32' }); // packages/files loads its Windows part only there
const { resolvePath, shareAsk, checkLinks, checkLinksSync, inReach, linkFolders, networkPath, phoneRefusal, withMapped, checkNamed } = await import('../apps/server/path-links.mjs');
Object.defineProperty(process, 'platform', platform);
const { mdReply, pathAsk } = await import('../apps/web/src/helpers.mjs');
const { pathLinks } = await import('../apps/web/src/chat-paths.mjs');

// A path on another computer or a device.
const network = (p) => /^(?:[\\/]{2}|[\\/]\?\?[\\/])/.test(p);
const MAPPED = '\\\\nas\\media';
const LOCAL = { workspace: 'C:\\ws', home: 'C:\\Users\\me', bases: ['C:\\ws\\app', 'C:\\ws'], own: null, mine: [] };
let chats = 0;
// The words a reply makes the page ask about, and what the resolver finds for them.
async function reply(text, o = LOCAL, loose = false) {
  const id = 'c' + ++chats, asked = [];
  Object.assign(pathAsk, { ask: async (_id, list) => { asked.push(...list); return []; }, usable: () => true, redraw: () => {} });
  pathLinks(mdReply.parse(text), id);
  await new Promise((r) => setTimeout(r, 0));
  read.length = 0;
  const found = [];
  for (const word of asked) found.push(await resolvePath(word, { ...o, loose: () => loose }));
  return { asked, read: [...read], found };
}
const SPELLINGS = {
  'backslashes in backticks': '`\\\\server\\share\\x.txt`',
  'backslashes, plain words': 'see \\\\server\\share\\x.txt now',
  'slashes, plain words': 'see //server/share/x now',
  'mixed slashes': '`\\/server/share\\x.txt`',
  'long form': '`\\\\?\\UNC\\server\\share\\x.txt`',
  'long form, slashes': '`//?/UNC/server/share/x.txt`',
  'device form': '`\\\\.\\UNC\\server\\share\\x.txt`',
  'nt form': '`\\??\\UNC\\server\\share\\x.txt`',
  'link, slashes': '[a](//server/share/x)',
  'link, percent-encoded': '[a](%5C%5Cserver%5Cshare%5Cx)',
  'link, file with four slashes': '[a](file:////server/share/x)',
  'link, file with a host': '[a](file://server/share/x)',
  'link, file percent-encoded': '[a](file:///%5C%5Cserver/share/x)',
  'with a line number': '`//server/share/x.txt:12`',
};

test('links: a path on another computer is no link outside the chat\'s folders, in any mode', async () => {
  for (const [name, text] of Object.entries(SPELLINGS)) for (const loose of [false, true]) {
    const r = await reply(text, LOCAL, loose);
    assert.ok(r.asked.length, name + ': the page asks about it');
    assert.deepEqual([r.read.filter(network), r.found.filter(Boolean)], [[], []], name);
  }
});

test('links: local paths, drives, and a workspace, home or temp folder on a share are found', async () => {
  const at = async (word, o, loose) => (await reply('`' + word + '`', o, loose)).found[0];
  const temp = '\\\\nas\\state\\tmp\\abc';
  for (const f of ['C:\\ws\\app\\a.mjs', 'Z:\\far\\b.txt', '\\\\nas\\team\\ws\\app\\a.mjs', '\\\\nas\\people\\me\\p9\\c.txt', temp + '\\d.txt']) files.set(f.toLowerCase(), f);
  files.set('m:\\e.txt', '\\\\nas\\media\\e.txt'); files.set('\\\\corp\\link\\ws\\app\\a.mjs', '\\\\nas\\team\\ws\\app\\a.mjs');
  assert.equal((await at('a.mjs:3'))?.rel, 'app/a.mjs');
  assert.equal((await at('C:/ws/app/a.mjs'))?.rel, 'app/a.mjs');
  assert.equal((await at('Z:\\far\\b.txt', LOCAL, true))?.real, 'Z:\\far\\b.txt');
  assert.equal((await at('M:\\e.txt', LOCAL, true))?.real, '\\\\nas\\media\\e.txt', 'a drive letter that is a share');
  const share = { ...LOCAL, workspace: '\\\\nas\\team\\ws', named: '\\\\corp\\link\\ws', bases: ['\\\\nas\\team\\ws\\app', null] };
  for (const word of ['a.mjs', '\\\\nas\\team\\ws\\app\\a.mjs', '//NAS/team/ws/app/a.mjs', '\\\\corp\\link\\ws\\app\\a.mjs'])
    assert.equal((await at(word, share))?.rel, 'app/a.mjs', word);
  assert.equal((await at('~/p9/c.txt', { ...LOCAL, home: '\\\\nas\\people\\me' }, true))?.real, '\\\\nas\\people\\me\\p9\\c.txt');
  assert.equal((await at(temp + '\\d.txt', { ...LOCAL, mine: [temp] }))?.chat, true);
  files.set('\\\\nas\\p9\\files\\n.txt', '\\\\nas\\p9\\files\\n.txt');
  const mine = await at('\\\\nas\\p9\\files\\n.txt', { ...LOCAL, own: '\\\\nas\\p9\\files' }); assert.deepEqual([mine?.rel, mine?.project], ['n.txt', true], 'a project\'s own files');
  files.clear();
});

test('links: a Windows folder and a file without an ending are found, in backticks and in plain words', async () => {
  for (const f of ['C:\\ws\\app\\notes', 'C:\\ws\\Makefile']) files.set(f.toLowerCase(), f);
  for (const [text, word, rel] of [['`C:\\ws\\app\\notes`', 'C:\\ws\\app\\notes', 'app/notes'], ['See C:\\ws\\app\\notes.', 'C:\\ws\\app\\notes', 'app/notes'], ['(C:\\ws\\Makefile:12), then', 'C:\\ws\\Makefile:12', 'Makefile']]) {
    const r = await reply(text); assert.deepEqual([r.asked, r.found[0]?.rel], [[word], rel], text);
  }
  for (const text of ['`\\\\server\\share\\notes`', 'see \\\\server\\share\\notes now', 'a\\b']) assert.deepEqual((await reply(text)).asked, [], text);
  files.clear();
});

test('links: a share counts by whole folder names, and only in its plain form', async () => {
  const folders = ['\\\\nas\\team\\ws', 'C:\\ws', null];
  for (const p of ['C:\\x', 'src\\a', '\\a', '\\\\nas\\team\\ws', '\\\\NAS\\Team\\ws\\a', '//nas/team/ws/a/../b']) assert.equal(inReach(p, folders), true, p);
  for (const p of ['\\\\nas\\team\\ws2\\a', '\\\\nas\\team\\ws\\..\\other', '\\\\nas\\team\\ws\\..\\..\\..\\server\\share', '\\\\?\\UNC\\nas\\team\\ws\\a',
    '\\\\.\\C:\\ws\\a', '\\??\\C:\\ws\\a', '///ws/a', '\\\\C:\\ws\\a', '//C:/ws/a', '\\\\\\ws\\a', '\\\\server']) assert.equal(inReach(p, folders), false, p);
  const here = await import('../apps/server/path-links.mjs?here'); // this system's own path rules
  if (path.sep === '/') assert.deepEqual([here.networkPath('//tmp/a'), here.inReach('//tmp/a', []), networkPath('//tmp/a')], [false, true, true]);
});

test('links: a signed-in phone finds a file on a share in the chat\'s folders or on a mapped drive, and no other', async () => {
  const asked = [], mapped = async (file) => { asked.push(file); return inReach(file, [MAPPED]) ? [MAPPED] : []; }, phone = { ...LOCAL, phone: true, mapped }, at = async (word, o) => (await reply('`' + word + '`', o)).found[0];
  for (const [name, text] of Object.entries(SPELLINGS)) { const r = await reply(text, phone); assert.deepEqual([r.read.filter(network), r.found.filter(Boolean)], [[], []], name); }
  for (const f of ['C:\\far\\b.txt', '\\\\nas\\team\\ws\\a.mjs', '\\\\nas\\people\\me\\p9\\c.txt', '\\\\nas\\repos\\app\\d.txt']) files.set(f.toLowerCase(), f);
  asked.length = 0; assert.equal((await at('C:\\far\\b.txt', phone))?.view, true); assert.deepEqual(asked, [], 'no drive is looked up for a path of this computer');
  for (const [word, real] of [['M:\\e.txt', MAPPED + '\\e.txt'], [MAPPED + '\\e.txt', MAPPED + '\\e.txt'], ['N:\\f.txt', '\\\\other\\share\\f.txt']]) files.set(word.toLowerCase(), real);
  for (const word of ['M:\\e.txt', MAPPED + '\\e.txt']) { assert.equal((await at(word, phone))?.real, MAPPED + '\\e.txt', word); assert.equal((await at(word, phone)).view, true); }
  assert.equal(await at('N:\\f.txt', phone), null, 'a letter that leads to a share not in the list');
  assert.equal(await at(MAPPED + '\\e.txt', { ...LOCAL, mapped }), null, 'not for the desktop');
  const share = { ...phone, workspace: '\\\\nas\\team\\ws', home: '\\\\nas\\people\\me', bases: ['\\\\nas\\repos\\app', null] };
  assert.equal((await at('\\\\nas\\team\\ws\\a.mjs', share))?.rel, 'a.mjs');
  for (const word of ['~/p9/c.txt', 'd.txt']) assert.equal((await at(word, share))?.view, true, word);
  files.clear();
});

test('links: a linked machine\'s window finds a file on a mapped drive in Unrestricted mode only, on a share in the chat\'s folders as before, and never to save', async () => {
  let free = true; const mapped = async (file) => (inReach(file, [MAPPED]) ? [MAPPED] : []), far = { ...LOCAL, far: true, mapped, loose: () => free }, at = async (word, o = far) => { const f = await resolvePath(word, o); return f && [f.view, f.save]; };
  for (const [word, real] of [['C:\\far\\b.txt', 'C:\\far\\b.txt'], ['M:\\e.txt', MAPPED + '\\e.txt'], [MAPPED + '\\e.txt', MAPPED + '\\e.txt'], ['N:\\f.txt', '\\\\other\\share\\f.txt'], ['\\\\other\\share\\f.txt', '\\\\other\\share\\f.txt']]) files.set(word.toLowerCase(), real);
  const outside = ['C:\\far\\b.txt', 'M:\\e.txt', MAPPED + '\\e.txt'];
  for (const word of outside) assert.deepEqual(await at(word), [true, undefined], word);
  assert.equal(await at('N:\\f.txt'), null, 'a letter that leads to a share not in the list'); read.length = 0;
  assert.equal(await at('\\\\other\\share\\f.txt'), null, 'a share with no letter'); assert.deepEqual(read.filter(network), [], 'and not looked at');
  assert.equal(await at('M:\\e.txt', { ...far, mapped: async () => [] }), null, 'a share of this computer, or of a name not found');
  free = false; for (const word of outside) assert.equal(await at(word), null, 'not Unrestricted: ' + word);
  files.set('\\\\nas\\team\\ws\\a.mjs', '\\\\nas\\team\\ws\\a.mjs');
  assert.equal((await resolvePath('a.mjs', { ...far, workspace: '\\\\nas\\team\\ws', bases: ['\\\\nas\\team\\ws'] }))?.rel, 'a.mjs', 'the workspace is on a share');
  files.clear();
});

// A share's link in an Unrestricted chat: known by its words alone, and looked at only with the path the question showed.
const SHARE = '\\\\server\\share\\docs\\x.txt', FREE = { ...LOCAL, loose: () => true };
test('share links: a plain path on another computer is offered by its words, without a look', () => {
  read.length = 0;
  for (const word of [SHARE, '//server/share/docs/x.txt', '\\\\server/share\\docs/x.txt', SHARE + ':12', '\\\\server\\share\\.\\docs\\x.txt'])
    assert.deepEqual(shareAsk(word, FREE), { text: word, type: 'ask', server: 'server', path: SHARE }, word);
  for (const [word, server] of [['\\\\SERVER\\share\\x.txt', 'server'], ['\\\\10.0.0.5\\share\\x.txt', '10.0.0.5'], ['\\\\server@8080\\share\\x.txt', 'server@8080'], ['\\\\server@SSL\\share\\x.txt', 'server@ssl'], ['\\\\server@SSL@8443\\share\\x.txt', 'server@ssl@8443'], ['\\\\wsl$\\Ubuntu\\x.txt', 'wsl$'], ['\\\\my_nas-2.local\\My Files\\x y.txt', 'my_nas-2.local']])
    assert.equal(shareAsk(word, FREE).server, server, word);
  assert.deepEqual(read, []);
});
test('share links: a share\'s path may have spaces in backticks, no other path may', () => {
  const marked = (text) => /data-path="([^"]*)"/.exec(mdReply.parse(text))?.[1] ?? null;
  assert.equal(marked('see `\\\\nas\\My Files\\x y.txt`'), '\\\\nas\\My Files\\x y.txt');
  for (const text of ['`C:\\My Files\\x.txt`', '`cat src/a.mjs b.mjs`', '`\\\\nas\\My Files\\a "b".txt`', '`\\\\ nas\\x.txt`']) assert.equal(marked(text), null, text);
});
test('share links: no offer outside Unrestricted, for a path that says something else than it is, or for one P9 never opens', () => {
  assert.equal(shareAsk(SHARE, { ...FREE, loose: () => false }), null);
  for (const word of ['\\\\?\\UNC\\server\\share\\x.txt', '\\\\.\\UNC\\server\\share\\x.txt', '\\??\\UNC\\server\\share\\x.txt', '\\\\C:\\share\\x.txt', '\\\\server', '\\\\server\\share', '\\\\server\\share\\',
    '\\\\server\\share\\..\\x.txt', '\\\\server\\share\\a\\.. \\x.txt', '\\\\server\\share\\x.txt:stream', '\\\\server\\share\\a\u202etxt.exe', '\\\\good\uff3cshare\\x\\y.txt', '\\\\good server\\share\\x.txt', '\\\\other$\\share\\x.txt', '\\\\server@nas\\share\\x.txt', ...['n\u0430s', 'nas\u3164', 'n\u115fas', 'nas\uffa0', '\uff4e\uff41\uff53', 'b\u00fcro'].map((s) => '\\\\' + s + '\\share\\x.txt'),
    '\\\\server\\share\\.env', '\\\\server\\_private\\x.txt', '//cdn.example.com/lib/x.js', 'C:\\far\\x.txt', 'src/a.mjs'])
    assert.equal(shareAsk(word, FREE), null, word);
  const share = { ...FREE, workspace: '\\\\nas\\team\\ws' };
  assert.equal(shareAsk('\\\\nas\\team\\ws\\a.txt', share), null, 'the chat\'s own share is looked at as before');
});
const daemonPaths = (loose, mappedShares = async () => []) => run(cut('const linkPlaces =', '\n  };') + 'return {' + cut('async paths(id, list', '\n    },') + '};', { ID: /./, row: () => ({}), refused: (status, error) => ({ status, error }), MAX_PATHS: 100, startOf: async () => 'C:\\ws\\app',
  projects: {}, realpath: async (p) => p, workspace: 'C:\\ws', os: { homedir: () => 'C:\\Users\\me' }, get locked() { return false; }, providerCeiling: () => (loose() ? 4 : 3), mineOf: async () => [], mappedShares, resolvePath }).paths;
test('share links: the daemon looks only for this window, at the one path the question showed', async () => {
  let loose = true;
  const id = 'c', paths = daemonPaths(() => loose);
  files.set(SHARE.toLowerCase(), SHARE); read.length = 0;
  for (const who of [{}, { asks: false, phone: true }, { asks: false, phone: false }]) { // any other caller, a phone, a linked machine
    assert.deepEqual((await paths(id, [SHARE], who)).found, [], 'no question');
    assert.equal((await paths(id, [SHARE], { ...who, look: SHARE })).status, 400, 'nor can it have the path looked at');
  }
  assert.deepEqual((await paths(id, [SHARE], { asks: true })).found, [{ text: SHARE, type: 'ask', server: 'server', path: SHARE }]);
  for (const [list, look] of [[[SHARE], '\\\\server\\share\\other.txt'], [[SHARE], true], [[SHARE], null], [[SHARE, SHARE + ':1'], SHARE], [['C:\\ws\\a.txt'], 'C:\\ws\\a.txt']])
    assert.equal((await paths(id, list, { asks: true, look })).status, 400, String(look));
  assert.deepEqual(read.filter(network), [], 'no other computer was looked at yet');
  read.length = 0;
  const f = (await paths(id, [SHARE + ':12'], { asks: true, look: SHARE })).found[0];
  assert.deepEqual([f.real, f.type, f.line, [...new Set(read)]], [SHARE, 'text', 12, [SHARE]]);
  read.length = 0;
  assert.equal((await paths(id, ['//server/share/./docs/x.txt'], { asks: true, look: SHARE })).found[0].real, SHARE);
  assert.deepEqual([...new Set(read)], [SHARE], 'the path as the question showed it');
  loose = false; read.length = 0;
  assert.equal((await paths(id, [SHARE], { asks: true, look: SHARE })).status, 400, 'the chat is not Unrestricted any more');
  assert.deepEqual(read, []);
  files.clear();
});
// A link on this computer that leads to another one: known by reading the link, so that computer is not contacted.
const FAR = [['a folder link', 'c:\\ws\\app\\docs', '\\\\server\\share\\d', 'docs\\x.txt', '\\\\server\\share\\d\\x.txt'],
  ['a file link', 'c:\\ws\\app\\x.txt', '\\\\server\\share\\x (1)', 'x.txt', '\\\\server\\share\\x (1)'],
  ['a full path', 'c:\\far', '\\\\server\\share', 'C:\\far\\a\\x.txt', '\\\\server\\share\\a\\x.txt']];
const linked = (...all) => { links.clear(); shut.clear(); files.clear(); read.length = 0; for (const [at, to] of all) links.set(at, to); };
test('folder links: one that leads to another computer is not followed, and asked about by where it leads', async () => {
  for (const [name, at, to, word, full] of FAR) {
    linked([at, to]);
    files.set(win.resolve('C:\\ws\\app', word).toLowerCase(), full);
    for (const o of [LOCAL, { ...LOCAL, phone: true, mapped: async () => [] }, { ...LOCAL, asks: true }, FREE]) assert.equal(await resolvePath(word, { loose: () => false, ...o }), null, name);
    assert.deepEqual(await resolvePath(word, { ...FREE, asks: true }), { text: word, type: 'ask', server: 'server', path: full }, name);
    assert.deepEqual(read.filter((p) => network(p) || files.has(p.toLowerCase()) && !links.has(p.toLowerCase())), [], name + ': neither followed nor looked at');
  }
  // A target of nothing but slashes: the other computer's name comes from the words after it.
  for (const to of ['\\\\', '//']) {
    linked(['c:\\ws\\app\\docs', to]); files.set('c:\\ws\\app\\docs\\server\\share\\x.txt', '\\\\server\\share\\x.txt');
    const f = await resolvePath('docs\\server\\share\\x.txt', { ...FREE, asks: true });
    // Only the link itself is looked at, and then the word in the chat's second folder, where no link is.
    assert.deepEqual([f, read.filter((p) => p !== 'C:\\ws\\app\\docs' && !/^C:\\ws\\docs(?:\\|$)/.test(p))], [null, []], to);
    assert.throws(() => checkLinksSync('C:\\ws\\app\\docs\\server\\share\\x.txt', ['C:\\ws\\app']), { message: 'network-path' }, to);
  }
  // Over two links, over three, and links that go round.
  linked(['c:\\ws\\app\\a', '..\\b'], ['c:\\ws\\b', '\\\\server\\share']);
  assert.equal((await resolvePath('a\\x.txt', { ...FREE, asks: true })).path, '\\\\server\\share\\x.txt');
  linked(['c:\\ws\\app\\a', 'b'], ['c:\\ws\\app\\b', 'c'], ['c:\\ws\\app\\c', '\\\\server\\share']);
  assert.equal((await resolvePath('a\\x.txt', { ...FREE, asks: true })).path, '\\\\server\\share\\x.txt');
  linked(['c:\\ws\\app\\a', 'b'], ['c:\\ws\\app\\b', 'a']);
  assert.equal(await resolvePath('a\\x.txt', { ...FREE, asks: true }), null);
  assert.deepEqual(read.filter((p) => /app.*x\.txt$/.test(p)), []);
});
test('folder links: nothing behind one that cannot be looked at is followed or looked at', async () => {
  for (const [name, word, o, closed, ...all] of [
    ['a look is refused', 'C:\\ws\\app\\docs\\x.txt', FREE, ['c:\\ws\\app\\docs', 'EACCES'], ['c:\\ws\\app\\docs', '\\\\server\\share']],
    ['a target in the system\'s own form', 'C:\\ws\\app\\docs\\x.txt', FREE, ['c:\\device', 'ENOENT'], ['c:\\ws\\app\\docs', '\\Device\\Mup\\server\\share']],
    ['a link that climbs above a letter set for a folder', 'X:\\a\\x.txt', FREE, ['x:\\myrepo', 'ENOENT'], ['x:\\a', '..\\myrepo\\b'], ['x:\\b', '\\\\server\\share']]]) {
    linked(...all); shut.set(...closed); files.set(word.toLowerCase(), '\\\\server\\share\\x.txt');
    assert.equal(await resolvePath(word, { ...o, asks: true }), null, name);
    assert.deepEqual(read.filter((p) => network(p) || p.endsWith('x.txt')), [], name);
    assert.equal(win.resolve(read.at(-1)).toLowerCase(), closed[0], name + ': the last look');
    await assert.rejects(checkLinks(word, linkFolders(o)), { code: closed[1] }, name);
    assert.throws(() => checkLinksSync(word, linkFolders(o)), { code: closed[1] }, name);
  }
  linked();
});
test('folder links: looks start below the chat\'s own folder, not one above it', async () => {
  linked(); await checkLinks('C:\\ws\\app\\a', ['C:\\ws', 'C:\\ws\\app']);
  assert.deepEqual(read, ['C:\\ws\\app\\a']);
});
test('folder links: no question for one whose path would read as another place', async () => {
  for (const to of ['\\\\server\\share\\..\\..\\evil', '\\\\?\\UNC\\server\\share', '\\??\\UNC\\server\\share', '\\\\.\\UNC\\server\\share', '\\\\n\u0430s\\share', '\\\\server\\share\\.ssh\\..\\x']) {
    linked(['c:\\ws\\app\\docs', to]);
    assert.equal(await resolvePath('docs\\x.txt', { ...FREE, asks: true }), null, to);
    assert.deepEqual(read.filter((p) => network(p) || /app.*x\.txt$/.test(p)), [], to);
  }
});
test('folder links: one on this computer, to a drive letter or into the chat\'s own share is followed', async () => {
  const real = (word, o = FREE) => resolvePath(word, { ...o, asks: true }).then((f) => f?.real);
  linked(['c:\\ws\\app\\in', '..\\lib'], ['c:\\ws\\app\\out', 'D:\\far'], ['c:\\ws\\app\\drive', 'M:\\films']);
  files.set('c:\\ws\\app\\in\\x.txt', 'C:\\ws\\lib\\x.txt'); files.set('c:\\ws\\app\\out\\x.txt', 'D:\\far\\x.txt'); files.set('c:\\ws\\app\\drive\\x.txt', '\\\\nas\\media\\films\\x.txt');
  assert.deepEqual([await real('in\\x.txt'), await real('out\\x.txt'), await real('drive\\x.txt')], ['C:\\ws\\lib\\x.txt', 'D:\\far\\x.txt', '\\\\nas\\media\\films\\x.txt']);
  // The chat's own folder is a link the user chose, by the name P9 was given and by the share's.
  linked(['c:\\work', '\\\\nas\\work'], ['c:\\work\\back', '\\\\nas\\work\\src']);
  files.set('c:\\work\\a.txt', '\\\\nas\\work\\a.txt'); files.set('c:\\work\\back\\a.txt', '\\\\nas\\work\\src\\a.txt');
  const own = { ...FREE, workspace: '\\\\nas\\work', named: 'C:\\work', bases: ['C:\\work', null] };
  assert.deepEqual([await real('a.txt', own), await real('back\\a.txt', own)], ['\\\\nas\\work\\a.txt', '\\\\nas\\work\\src\\a.txt']);
  // One reply looks at each folder once.
  linked(); const seen = new Map();
  for (const word of ['a\\b\\1.txt', 'a\\b\\2.txt', 'a\\b\\3.txt']) await checkLinks('C:\\ws\\app\\' + word, ['C:\\ws\\app'], seen);
  assert.deepEqual(read, ['C:\\ws\\app\\a', 'C:\\ws\\app\\a\\b', ...[1, 2, 3].map((n) => `C:\\ws\\app\\a\\b\\${n}.txt`)]);
});
test('folder links: on a phone one on this computer is followed, and one to a mapped drive by the path it leads to', async () => {
  const asked = [], mapped = async (file) => { asked.push(file); return inReach(file, [MAPPED]) ? [MAPPED] : []; };
  const get = (word, o) => resolvePath(word, { ...LOCAL, loose: () => false, phone: true, mapped, ...o }).then((f) => f?.real ?? null);
  // A fault in the look would be taken for a link that may not be followed: these must be found.
  linked(['c:\\ws\\app\\in', '..\\lib'], ['c:\\ws\\app\\out', 'D:\\far']);
  files.set('c:\\ws\\app\\in\\x.txt', 'C:\\ws\\lib\\x.txt'); files.set('c:\\ws\\app\\out\\x.txt', 'D:\\far\\x.txt');
  assert.deepEqual([await get('in\\x.txt'), await get('out\\x.txt'), asked], ['C:\\ws\\lib\\x.txt', 'D:\\far\\x.txt', []], 'found, and no name looked up');
  const far = MAPPED + '\\films\\x.txt', word = 'docs\\x.txt', at = 'c:\\ws\\app\\docs';
  linked([at, MAPPED + '\\films']); files.set(at + '\\x.txt', far);
  assert.equal(await get(word), far);
  assert.deepEqual([...new Set(asked)], [far], 'the rule is asked of the path the link leads to');
  assert.equal(await get(word, { phone: false }), null, 'not for the desktop');
  assert.equal(await get(word, { mapped: async () => [] }), null, 'a share of this computer, or of a name not found');
  const paths = daemonPaths(() => true, mapped);
  assert.deepEqual([(await paths('c', [word], { phone: true })).found[0]?.real, (await paths('c', [word])).found], [far, []]);
  // From the mapped drive on to another computer.
  linked([at, MAPPED + '\\films'], [MAPPED.toLowerCase() + '\\films', '\\\\server\\share']); files.set(at + '\\x.txt', far);
  assert.equal(await get(word), null);
  assert.deepEqual(read.filter((p) => /server|(?:app|media).*x\.txt$/i.test(p)), [], 'neither followed nor looked at');
  linked();
});
test('folder links: after the yes the daemon looks at the path the question showed, and only while the link still leads there', async () => {
  const [, at, to, word, full] = FAR[0], paths = daemonPaths(() => true);
  linked([at, to]); files.set(full.toLowerCase(), full);
  for (const who of [{}, { phone: true }]) {
    assert.deepEqual((await paths('c', [word], who)).found, []);
    assert.equal((await paths('c', [word], { ...who, look: full })).status, 400);
  }
  assert.deepEqual((await paths('c', [word], { asks: true })).found, [{ text: word, type: 'ask', server: 'server', path: full }]);
  assert.deepEqual(read.filter(network), []);
  assert.equal((await paths('c', [word], { asks: true, look: full })).found[0].real, full);
  linked([at, '\\\\other\\share\\d']);
  assert.equal((await paths('c', [word], { asks: true, look: full })).status, 400, 'the link leads elsewhere now');
  assert.deepEqual(read.filter(network), []);
  linked();
});
test('folder links: real ones on Windows are read, not followed', { skip: process.platform !== 'win32' || !process.env.GITHUB_ACTIONS ? 'makes links, which a Windows CI machine allows' : false, timeout: 30000 }, async (t) => {
  const real = await import('../apps/server/path-links.mjs?real'), dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'p9-links-'))), at = (...p) => path.join(dir, ...p);
  mkdirSync(at('in', 'deep'), { recursive: true }); writeFileSync(at('in', 'deep', 'x.txt'), 'x');
  const o = { workspace: dir, named: dir, home: os.homedir(), bases: [dir], own: null, mine: [], loose: () => true, asks: true };
  for (const [name, to, type] of [['away', '\\\\p9-made-up.invalid\\share', 'dir'], ['long', '\\\\?\\UNC\\p9-made-up.invalid\\share', 'dir'], ['away.txt', '\\\\p9-made-up.invalid\\share\\x.txt', 'file'], ['junction', at('in'), 'junction'], ['relative', 'in\\deep', 'dir']]) symlinkSync(to, at(name), type);
  for (const [word, full] of [['away\\x.txt', '\\\\p9-made-up.invalid\\share\\x.txt'], ['long\\x.txt', '\\\\p9-made-up.invalid\\share\\x.txt'], ['away.txt', '\\\\p9-made-up.invalid\\share\\x.txt']]) {
    await assert.rejects(real.checkLinks(at(word), [dir]), { message: 'network-path' }, word);
    assert.throws(() => real.checkLinksSync(at(word), [dir]), { message: 'network-path' }, word);
    const f = await real.resolvePath(word, o); assert.ok(f === null || f.type === 'ask' && f.path === full, word);
  }
  assert.equal((await real.resolvePath('away\\x.txt', o)).server, 'p9-made-up.invalid');
  for (const word of ['junction\\deep\\x.txt', 'relative\\x.txt']) assert.equal((await real.resolvePath(word, o)).rel, 'in/deep/x.txt', word);
  const repo = fileURLToPath(new URL('..', import.meta.url)), list = execFileSync('git', ['-C', repo, 'ls-files'], { encoding: 'utf8' }).split('\n').filter(Boolean), some = Array.from({ length: 100 }, (_, i) => path.join(repo, list[i * Math.floor(list.length / 100)]));
  const took = async (run) => { const all = []; for (let i = 0; i < 9; i++) { const from = performance.now(); await run(); all.push(performance.now() - from); } return all.sort((a, b) => a - b)[4].toFixed(1) + ' ms'; };
  t.diagnostic('100 paths: realpath alone ' + await took(() => Promise.all(some.map((p) => realpath(p)))) + ', links read first ' + await took(() => { const seen = new Map(); return Promise.all(some.map((p) => real.checkLinks(p, [dir], seen).then(() => realpath(p)))); }));
});
test('share links: one that cannot be looked at is refused, and one of this computer goes by its local path too', async () => {
  linked();
  for (const [at, opens] of [['\\\\off\\team\\x.txt', false], ['\\\\pc\\team\\x.txt', true], ['\\\\pc\\shut\\x.txt', false], ['\\\\server\\share\\x.txt', true]]) {
    files.set(at, at); assert.equal(!!await resolvePath(at, { ...FREE, look: at }), opens, at);
  }
  files.clear();
});
test('share links: a phone or a linked machine never counts as this window', async () => {
  const given = []; let device;
  run(cut("api.post('/chat/:id/paths'", '\n', text('server.mjs')), { reply: (_c, r) => r, chat: { paths: (...a) => given.push(a) },
    ...run(cut('const isPhone =', '\n', text('server.mjs')) + cut('const isFar =', '\n', text('server.mjs')) + 'return { isPhone, isFar };', {}), api: { post: (_route, fn) => { given.route = fn; } } });
  for (device of [undefined, 'phone-1', 'link:laptop']) await given.route({ get: (k) => (k === 'device' ? device : undefined), req: { param: () => 'c', json: async () => ({ paths: [SHARE], look: SHARE, asks: true }) } });
  assert.deepEqual(given.map((a) => a[2]), [{ asks: true, look: SHARE, phone: false, far: false }, { asks: false, look: SHARE, phone: true, far: false }, { asks: false, look: SHARE, phone: false, far: true }]);
});

// The source text of one function in chat.mjs (or another file), up to its closing line.
const text = (file) => readFileSync(new URL('../apps/server/' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const chat = text('chat.mjs'), edits = text('shell-edits.mjs');
const cut = (from, end, source = chat) => { const at = source.indexOf(from); assert.ok(at > 0, from); return source.slice(at, source.indexOf(end, at) + end.length); };
const run = (code, given) => new Function(...Object.keys(given), code)(...Object.values(given));
const toPath = (url) => fileURLToPath(url, { windows: true });
const PNG = Buffer.from('\x89PNG\r\n\x1a\n0000', 'latin1');
// A disk that records what it is asked for and holds a picture at every path, and chat.mjs's picture code on it.
const opened = [], disk = { openSync: (p) => { opened.push(p); return 1; }, fstatSync: () => ({ isFile: () => true, size: PNG.length }), closeSync: () => {},
  readSync: (_fd, to) => PNG.copy(to), lstatSync: () => ({ isDirectory: () => true }), realpathSync: (p) => { opened.push(p); return win.resolve(p); } };
disk.realpathSync.native = (p) => win.resolve(p).replace(/^M:/, '\\\\nas\\media');
const pictures = (workspace, cwd, text) => {
  const sent = [];
  const api = run(cut('const MAX_AGENT_IMAGE', '\n') + cut('function fileImage(', '\n}\n') + cut('function agentImages(', '\n}\n') + cut('const VISUAL_IMAGE', '\n')
    + cut('const realDir =', '\n') + cut('const chatFolders =', '\n  };\n') + cut('const pictureFolders =', '\n  };\n') + cut('const visualImages = (id) => {', '\n  };\n')
    + 'return { visualImages, agent: (update, id, cwd) => agentImages(update, () => pictureFolders(id, cwd)) };',
  { ...disk, path: win, constants: { O_RDONLY: 0, O_NONBLOCK: 0 }, fileURLToPath: toPath, imageType: () => 'image/png', IMAGE_TYPES: new Set(['image/png']), MAX_IMAGES: 4, inReach, checkLinksSync,
    workspace, tmpRoot: 'C:\\state\\tmp', tmpName: (id) => id, attachDir: 'C:\\state\\attachments', live: new Map([['c', { cwd }]]), replySince: { get: () => ({ text, turn: 1 }) }, emit: (_id, _type, data) => sent.push(...data.content) });
  return { ...api, sent };
};
const link = (uri) => ({ sessionUpdate: 'tool_call_update', content: [{ type: 'content', content: { type: 'resource_link', name: 'x', uri } }] });
const AWAY = ['//server/share/x.png', 'file://server/share/x.png', 'file:////server/share/x.png', '/\\server\\share\\x.png'];

test('pictures: one an agent opened is read from this computer or the chat\'s folders', () => {
  const kind = (p, uri) => p.agent(link(uri), 'c', p.cwd).content[0].content.type;
  const local = { ...pictures('C:\\ws', 'C:\\ws\\app'), cwd: 'C:\\ws\\app' }, share = { ...pictures('\\\\nas\\team\\ws', '\\\\nas\\team\\ws\\app'), cwd: '\\\\nas\\team\\ws\\app' };
  opened.length = 0;
  for (const uri of ['\\\\server\\share\\x.png', ...AWAY]) for (const p of [local, share]) assert.equal(kind(p, uri), 'resource_link', uri);
  assert.deepEqual(opened.filter((p) => /server/.test(p)), []);
  for (const uri of ['C:\\far\\x.png', 'file:///C:/far/x.png']) assert.equal(kind(local, uri), 'image', uri);
  const drive = { ...pictures('M:\\ws', 'M:\\ws\\app'), cwd: 'M:\\ws\\app' };
  for (const uri of ['M:\\ws\\x.png', '\\\\nas\\media\\ws\\x.png']) assert.equal(kind(drive, uri), 'image', uri);
  for (const uri of ['\\\\nas\\team\\ws\\pics\\x.png', 'file://nas/team/ws/app/x.png']) assert.equal(kind(share, uri), 'image', uri);
});

test('pictures: one behind a link to another computer is not read, by an agent or a visual', () => {
  linked(['c:\\ws\\pics', '\\\\server\\share'], ['c:\\far', '\\\\server\\share']); opened.length = 0;
  const p = pictures('C:\\ws', 'C:\\ws', '```html artifact\n<img src="file:///C:/ws/pics/x.png">\n<img src="file:///C:/ws/x.png">\n```\n');
  for (const uri of ['C:\\ws\\pics\\x.png', 'file:///C:/ws/pics/x.png', 'C:\\far\\x.png']) assert.equal(p.agent(link(uri), 'c', 'C:\\ws').content[0].content.type, 'resource_link', uri);
  p.visualImages('c');
  assert.deepEqual(p.sent.map((s) => s.src), ['file:///C:/ws/x.png']);
  assert.deepEqual([...opened, ...read].filter((f) => network(f) || /pics.x|far.x/.test(f)), []);
  linked();
});

test('pictures: one a visual names is read from the chat\'s folders only', () => {
  const visual = (srcs, workspace, cwd) => { const p = pictures(workspace, cwd, '```html artifact\n' + srcs.map((s) => `<img src="${s}">`).join('\n') + '\n```\n'); p.visualImages('c'); return p.sent.map((s) => s.src); };
  opened.length = 0;
  assert.deepEqual(visual(AWAY, 'C:\\ws', 'C:\\ws'), []);
  assert.deepEqual(opened.filter((p) => /server/.test(p)), []);
  assert.deepEqual(visual(['file:///C:/ws/a.png', 'file:///C:/far/a.png'], 'C:\\ws', 'C:\\ws'), ['file:///C:/ws/a.png']);
  assert.deepEqual(visual(['//nas/team/ws/a.png', 'file://nas/team/ws/b.png'], '\\\\nas\\team\\ws', '\\\\nas\\team\\ws'), ['//nas/team/ws/a.png', 'file://nas/team/ws/b.png']);
});

test('project files: a read on another computer is asked, one of the project\'s own is answered', async () => {
  const seen = [], ask = (folder, file) => run(cut('const ownRead = async (id, request) => {', '\n  };\n') + 'return ownRead;',
    { READS: { Read: { paths: ['file_path'] } }, locked: false, row: () => ({ provider: 'claude', project: 'p' }), projects: { ownFiles: async () => folder }, inReach, checkLinks, path: win,
      realpath: async (p) => { seen.push(p); return p; }, lstat: async () => ({ isDirectory: () => false }), readdir: null, emit: () => {}, trim: (x) => x })(
    'c', { toolCall: { name: 'Read', rawInput: { file_path: file } }, options: [{ kind: 'allow_once', optionId: 'y' }] });
  assert.equal(await ask('C:\\state\\p\\files', '\\\\server\\share\\x.txt'), null);
  assert.deepEqual(seen, ['C:\\state\\p\\files']);
  assert.equal((await ask('C:\\state\\p\\files', 'C:\\state\\p\\files\\x.txt')).outcome.optionId, 'y');
  assert.equal((await ask('\\\\nas\\state\\p\\files', '\\\\nas\\state\\p\\files\\x.txt')).outcome.optionId, 'y');
  linked(['c:\\state\\p\\files\\docs', '\\\\server\\share']); seen.length = 0;
  await assert.rejects(ask('C:\\state\\p\\files', 'C:\\state\\p\\files\\docs\\x.txt'), { message: 'network-path' });
  assert.deepEqual(seen, ['C:\\state\\p\\files']);
  linked();
});

test('chat files: one of the chat\'s own is found by its path, one on another computer is not', async () => {
  const seen = [], id = '00000000-0000-4000-8000-000000000000', root = '\\\\nas\\state\\tmp\\abc';
  const { mine } = run('return { ' + cut('async mine(id, file) {', '\n    },') + ' };', { ID: /./, row: () => ({}), refused: (status) => ({ status }), path: win, inReach, mineOf: async () => [root], realpath: async (p) => { seen.push(p); return p; } });
  assert.equal((await mine(id, '\\\\server\\share\\x.txt')).status, 404);
  assert.deepEqual(seen, []);
  assert.deepEqual(await mine(id, root + '\\a\\x.txt'), { root, file: 'a/x.txt', privateRoot: true });
});

// A linked file on a mapped drive opens and saves by its letter or its share's name; a sign-in file there, and a letter that leads elsewhere, do not.
const mappedShares = async (file) => (inReach(file, [MAPPED]) ? [MAPPED] : []);
// A folder link on the way is read, not followed, before the disk is asked for the file: seen holds what it was asked for.
const byLink = async (ask, seen, real) => {
  linked(['c:\\far', '\\\\server\\share'], ['c:\\near', MAPPED + '\\films']); shut.set('c:\\gone', 'ENOENT'); seen.length = 0;
  assert.equal((await ask('C:\\far\\x.txt')).error, 'network-path'); assert.equal((await ask('C:\\gone\\x.txt')).error, 'not-found');
  assert.deepEqual([seen, read.filter(network)], [[], []], 'no other computer is asked');
  real.set('C:\\near\\x.txt', MAPPED + '\\films\\x.txt'); assert.deepEqual(await ask('C:\\near\\x.txt'), { root: MAPPED + '\\films', file: 'x.txt' });
  linked();
};
// devCheck may name the share without its last slash; top is how it does here.
const onMapped = async (ask, top = MAPPED + '\\') => {
  for (const file of ['M:\\e.txt', MAPPED + '\\e.txt']) assert.deepEqual(await ask(file), { root: top, file: 'e.txt' }, file);
  assert.equal((await ask(MAPPED + '\\.ssh\\config')).error, 'sign-in-file'); assert.equal((await ask('\\\\nas\\media2\\e.txt')).error, 'network-path');
};

test('phone files: a path on another computer is refused before the disk is asked, and by where it really is', async () => {
  const seen = [], real = new Map([['M:\\e.txt', '\\\\nas\\media\\e.txt']]), folders = linkFolders({ ...LOCAL, home: '\\\\nas\\people\\me' }); real.set('N:\\f.txt', '\\\\other\\share\\f.txt'); let top = MAPPED + '\\';
  const target = run(cut('const absTarget = async', '\n  };\n', text('server.mjs')) + 'return absTarget;', { inReach, phoneRefusal, withMapped, checkNamed, mappedShares, path: win, namesOf: (full) => [full], isGuarded: () => false, lockedOn: () => false,
    realpath: async (p) => { seen.push(p); return real.get(p) ?? p; }, devCheck: async (root) => ({ root: root === MAPPED + '\\' ? top : root }) });
  for (const file of ['\\\\server\\share\\x.txt', '//server/share/x.txt', '\\\\?\\UNC\\server\\share\\x.txt', '\\\\.\\pipe\\x', '\\\\nas\\people\\me\\..\\you\\x.txt']) assert.equal((await target(file, folders)).error, 'network-path', file);
  assert.deepEqual(seen, []);
  await onMapped((file) => target(file, folders)); top = MAPPED; await onMapped((file) => target(file, folders), MAPPED);
  await byLink((file) => target(file, folders), seen, real);
  assert.deepEqual(await target('N:\\f.txt'), { root: '\\\\other\\share\\', file: 'f.txt' }, 'the desktop asks for no share');
  assert.deepEqual(await target('\\\\nas\\people\\me\\c.txt', folders), { root: '\\\\nas\\people\\me', file: 'c.txt' });
  assert.equal((await target('\\\\nas\\people\\me\\.ssh\\config', folders)).error, 'sign-in-file');
});

test('a save from a phone to a path on another computer follows the chat\'s folders, as its read does', async () => {
  const seen = [], real = new Map([['M:\\e.txt', '\\\\nas\\media\\e.txt']]), server = text('server.mjs'); let wide = true, slow = () => {};
  const write = run(cut('const absTarget = async', '\n  };\n', server) + cut('const writeTarget = async', '\n  };\n', server) + 'return writeTarget;', { inReach, phoneRefusal, withMapped, checkNamed, mappedShares, path: win, namesOf: (full) => [full], isGuarded: () => false, lockedOn: () => false,
    realpath: async (p) => { seen.push(p); return real.get(p) ?? p; }, devCheck: async (root) => ({ root }), isPhone: () => true, outsidePath: () => wide, stillAuthorized: () => {},
    chat: { linkFolders: async () => { slow(); return linkFolders({ ...LOCAL, home: '\\\\nas\\people\\me' }); } } });
  const save = async (file) => (await write({ req: { method: 'PUT' }, get: () => 'phone' }, { path: file, source: 'c' })).target;
  for (const file of ['\\\\server\\share\\x.txt', '//server/share/x.txt', '\\\\?\\UNC\\server\\share\\x.txt']) assert.equal((await save(file)).error, 'network-path', file);
  assert.deepEqual(seen, [], 'no other computer is asked');
  await onMapped(save); await byLink(save, seen, real);
  assert.deepEqual(await save('\\\\nas\\people\\me\\c.txt'), { root: '\\\\nas\\people\\me', file: 'c.txt' });
  assert.equal((await save('\\\\nas\\people\\me\\.ssh\\config')).error, 'sign-in-file');
  slow = () => { wide = false; }; assert.equal((await save('\\\\nas\\people\\me\\c.txt')).error, 'outside-folder', 'the mode narrowed meanwhile');
});

test('Change folder on a phone takes a network path only in a folder in use or on a mapped drive', async () => {
  const seen = [], real = new Map([['C:\\far', '\\\\server\\share'], ['M:\\', '\\\\nas\\media'], ['C:\\open\\out', '\\\\server\\share\\out']]), server = text('server.mjs'), routes = {};
  const own = { root: 'C:\\open' }, c = (path, body) => ({ get: () => 'phone', req: { query: (key) => ({ path, for: 'files' })[key] }, body, json: (answer, status = 200) => ({ status, ...answer }) });
  const api = { get: (route, run) => { routes['GET ' + route] = run; }, post: (route, run) => { routes['POST ' + route] = run; } }, kept = new Map([['phone', own]]);
  const target = run(cut('const phoneFolders = async', '\n  // A preview can be confirmed', server) + '\n' + cut("api.get('/files/folders'", '\n  });\n', server) + cut("api.post('/files/root'", '\n  });\n', server) + 'return phoneTarget;', {
    api, path: win, networkPath, inReach, phoneRefusal, phoneRoots: kept, workspace: '\\\\nas\\team\\ws', os: { homedir: () => 'C:\\Users\\me' }, mappedShares: async () => ['\\\\nas\\media'],
    realpath: async (p) => { if (p !== '\\\\nas\\team\\ws') seen.push(p); return real.get(p) ?? p; }, rooted: async (at) => at, rootChanged: {}, isPhone: () => true, credentialPaths: () => [], isGuarded: () => false, namesOf: (p) => [p],
    listDirectory: async () => [], mountedDrives: async () => [], nearestFolder: async () => null, json: async (at) => at.body, devCheck: async (root) => { seen.push(root); return { root: real.get(root) ?? root }; },
    reply: (at, got) => got, stillAuthorized: () => {}, previewRoot: (_, got) => got, rootPreviews: new Map() });
  const list = (at) => routes['GET /files/folders'](c(at)), check = (at) => routes['POST /files/root'](c(at, { path: at, check: true })), act = (at) => target(c(), own.root, { path: at }), ways = { list, check, act };
  for (const file of ['\\\\server\\share', '//server/share/x', '\\\\?\\UNC\\server\\share', '\\\\.\\UNC\\server\\share', '\\\\localhost\\files', '\\\\127.0.0.1\\files\\x', '\\\\nas\\media2\\x', '\\\\nas\\team\\ws2'])
    for (const [way, ask] of Object.entries(ways)) assert.equal((await ask(file)).error, 'network-path', way + ' ' + file);
  // An action's path is a name in the open folder, where this form is a name on its own drive.
  for (const ask of [list, check]) assert.equal((await ask('\\??\\UNC\\server\\share')).error, 'network-path');
  assert.deepEqual(seen, [], 'no other computer is asked');
  // A link that leads to a share; a folder in use on one, and a mapped drive by its letter or its share's name, open.
  for (const ask of [() => list('C:\\far'), () => check('C:\\far'), () => act('out')]) assert.equal((await ask()).error, 'network-path');
  for (const file of ['C:\\open\\in', '\\\\nas\\team\\ws\\app', 'M:\\', '\\\\nas\\media\\films']) for (const [way, ask] of Object.entries(ways)) assert.equal((await ask(file)).error, undefined, way + ' ' + file);
  assert.equal((await list('\\\\nas\\media\\.ssh')).error, 'sign-in-file');
});

test('mapped drives: the share of a letter counts, one of this computer or of a name not found is left out', async () => {
  const { mappedShares } = await import('../apps/server/mapped-drives.mjs'), own = Object.values(os.networkInterfaces()).flat().filter((at) => at.family === 'IPv4').map((at) => at.address);
  const all = ['192.0.2.7', 'localhost', '127.0.0.2', ...own, 'made-up.invalid'].map((name) => `\\\\${name}\\files`), counts = async (file) => mappedShares(file, () => all);
  assert.deepEqual(await counts('\\\\192.0.2.7\\files\\a'), all.slice(0, 1));
  for (const share of all.slice(1)) assert.deepEqual(await counts(share + '\\a'), [], share);
  // Only the share the path lies in is asked about: another one's computer may be off, and slow to look up.
  assert.deepEqual(await counts('\\\\192.0.2.8\\files\\a'), []);
  const asked = [], dns = await import('node:dns/promises'), real = dns.default.lookup; dns.default.lookup = async (name) => { asked.push(name); return [{ address: '192.0.2.7' }]; }; syncBuiltinESMExports();
  const two = ['\\\\NAS\\one', '\\\\nas\\two'];
  try { await Promise.all(two.map((share) => mappedShares(share + '\\a', () => two))); } finally { dns.default.lookup = real; syncBuiltinESMExports(); }
  assert.deepEqual(asked, ['nas'], 'looked up once for both');
  assert.deepEqual(await mappedShares('\\\\192.0.2.7\\files', () => { throw new Error('no list'); }), []);
});

test('mapped drives: Windows lists a mapped letter, and the rule goes by it', { skip: process.platform !== 'win32' || !process.env.GITHUB_ACTIONS ? 'maps a drive, so only on a Windows CI machine' : false }, async (t) => {
  const { connections, mappedShares } = await import('../apps/server/mapped-drives.mjs'), dir = realpathSync.native(mkdtempSync(path.join(os.tmpdir(), 'p9-files-')));
  execFileSync('net', ['share', 'p9files=' + dir]); t.after(() => execFileSync('net', ['share', 'p9files', '/delete', '/y']));
  execFileSync('net', ['use', 'P:', '\\\\localhost\\p9files']); t.after(() => execFileSync('net', ['use', 'P:', '/delete', '/y']));
  assert.ok((await connections()).some((share) => share.toLowerCase() === '\\\\localhost\\p9files'));
  assert.deepEqual(await mappedShares('\\\\localhost\\p9files\\a'), []);
});

test('shell edits: a file an edit named is matched by its real path in the chat\'s folder, one on another computer by its name', async () => {
  const seen = [], names = (cwd, named) => run('return (async () => { const seen = new Map(); ' + cut('const own = new Set(await', '\n', edits) + 'return [...own]; })();',
    { cwd, here: cwd, named, path: win, inReach, checkLinks, realpath: async (p) => { seen.push(p); return p.toLowerCase(); } });
  assert.deepEqual(await names('C:\\Ws', ['A.txt', 'C:\\Far\\B.txt', '\\\\server\\share\\X.txt']), ['c:\\ws\\a.txt', 'c:\\far\\b.txt', '\\\\server\\share\\X.txt']);
  assert.deepEqual(await names('\\\\nas\\Ws\\app', ['A.txt']), ['\\\\nas\\ws\\app\\a.txt']);
  assert.deepEqual(seen, ['C:\\Ws\\A.txt', 'C:\\Far\\B.txt', '\\\\nas\\Ws\\app\\A.txt']);
  linked(['c:\\ws\\docs', '\\\\server\\share']); seen.length = 0;
  assert.deepEqual([await names('C:\\Ws', ['docs\\X.txt']), seen], [['C:\\Ws\\docs\\X.txt'], []], 'nor is one behind a link to another computer');
  linked();
});
