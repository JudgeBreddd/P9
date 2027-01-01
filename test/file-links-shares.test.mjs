// Which files a chat's links and pictures may name under Windows' path rules, on any system: the modules run with node:path's
// win32 rules and a stand-in for the disk.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { mkdtempSync, readFileSync, realpathSync } from 'node:fs';
import { registerHooks, syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const win = path.win32, read = [], files = new Map();
globalThis.__disk = {
  realpath: async (p) => { read.push(p); const f = files.get(win.resolve(p).toLowerCase()); if (!f) throw Object.assign(new Error('ENOENT'), { code: 'ENOENT' }); return f; },
  stat: async (p) => { read.push(p); return { isFile: () => true, isDirectory: () => false }; },
};
const fake = (code) => ({ url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true });
registerHooks({ resolve(specifier, context, next) {
  if (/\/apps\/server\/path-links\.mjs$/.test(context.parentURL ?? '')) {
    if (specifier === 'node:path') return fake('import p from "node:path"; export default p.win32;');
    if (specifier === 'node:fs/promises') return fake('export const { realpath, stat } = globalThis.__disk;');
  }
  return next(specifier, context);
} });
const { resolvePath, shareAsk, inReach, linkFolders, networkPath, phoneRefusal } = await import('../apps/server/path-links.mjs');
const { mdReply, pathAsk } = await import('../apps/web/src/helpers.mjs');
const { pathLinks } = await import('../apps/web/src/chat-paths.mjs');

// A path on another computer or a device.
const network = (p) => /^(?:[\\/]{2}|[\\/]\?\?[\\/])/.test(p);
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

test('links: a signed-in phone finds a file on a share only in the chat\'s folders, and a drive that leads to another share not at all', async () => {
  const phone = { ...LOCAL, phone: true }, at = async (word, o) => (await reply('`' + word + '`', o)).found[0];
  for (const [name, text] of Object.entries(SPELLINGS)) { const r = await reply(text, phone); assert.deepEqual([r.read.filter(network), r.found.filter(Boolean)], [[], []], name); }
  for (const f of ['C:\\far\\b.txt', '\\\\nas\\team\\ws\\a.mjs', '\\\\nas\\people\\me\\p9\\c.txt', '\\\\nas\\repos\\app\\d.txt']) files.set(f.toLowerCase(), f);
  files.set('m:\\e.txt', '\\\\nas\\media\\e.txt');
  assert.equal((await at('C:\\far\\b.txt', phone))?.view, true); assert.equal(await at('M:\\e.txt', phone), null);
  const share = { ...phone, workspace: '\\\\nas\\team\\ws', home: '\\\\nas\\people\\me', bases: ['\\\\nas\\repos\\app', null] };
  assert.equal((await at('\\\\nas\\team\\ws\\a.mjs', share))?.rel, 'a.mjs');
  for (const word of ['~/p9/c.txt', 'd.txt']) assert.equal((await at(word, share))?.view, true, word);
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
test('share links: the daemon looks only for this window, at the one path the question showed', async () => {
  let loose = true;
  const id = 'c', { paths } = run(cut('const linkPlaces =', '\n  };') + 'return {' + cut('async paths(id, list', '\n    },') + '};', { ID: /./, row: () => ({}), refused: (status, error) => ({ status, error }), MAX_PATHS: 100, startOf: async () => 'C:\\ws\\app',
    projects: {}, realpath: async (p) => p, workspace: 'C:\\ws', os: { homedir: () => 'C:\\Users\\me' }, get locked() { return false; }, providerCeiling: () => (loose ? 4 : 3), mineOf: async () => [], resolvePath, shareAsk });
  files.set(SHARE.toLowerCase(), SHARE); read.length = 0;
  for (const who of [{}, { asks: false, phone: true }, { asks: false, phone: false }]) { // any other caller, a phone, a linked machine
    assert.deepEqual((await paths(id, [SHARE], who)).found, [], 'no question');
    assert.equal((await paths(id, [SHARE], { ...who, look: SHARE })).status, 400, 'nor can it have the path looked at');
  }
  assert.deepEqual((await paths(id, [SHARE], { asks: true })).found, [{ text: SHARE, type: 'ask', server: 'server', path: SHARE }]);
  for (const [list, look] of [[[SHARE], '\\\\server\\share\\other.txt'], [[SHARE], true], [[SHARE], null], [[SHARE, SHARE + ':1'], SHARE], [['C:\\ws\\a.txt'], 'C:\\ws\\a.txt']])
    assert.equal((await paths(id, list, { asks: true, look })).status, 400, String(look));
  assert.deepEqual(read, [], 'nothing was looked at yet');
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
test('share links: a phone or a linked machine never counts as this window', async () => {
  const given = []; let device;
  run(cut("api.post('/chat/:id/paths'", '\n', text('server.mjs')), { reply: (_c, r) => r, chat: { paths: (...a) => given.push(a) },
    isPhone: run(cut('const isPhone =', '\n', text('server.mjs')) + 'return isPhone;', {}), api: { post: (_route, fn) => { given.route = fn; } } });
  for (device of [undefined, 'phone-1', 'link:laptop']) await given.route({ get: (k) => (k === 'device' ? device : undefined), req: { param: () => 'c', json: async () => ({ paths: [SHARE], look: SHARE, asks: true }) } });
  assert.deepEqual(given.map((a) => a[2]), [{ asks: true, look: SHARE, phone: false }, { asks: false, look: SHARE, phone: true }, { asks: false, look: SHARE, phone: false }]);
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
  { ...disk, path: win, constants: { O_RDONLY: 0, O_NONBLOCK: 0 }, fileURLToPath: toPath, imageType: () => 'image/png', IMAGE_TYPES: new Set(['image/png']), MAX_IMAGES: 4, inReach, networkPath,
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
    { READS: { Read: { paths: ['file_path'] } }, locked: false, row: () => ({ provider: 'claude', project: 'p' }), projects: { ownFiles: async () => folder }, inReach, path: win,
      realpath: async (p) => { seen.push(p); return p; }, lstat: async () => ({ isDirectory: () => false }), readdir: null, emit: () => {}, trim: (x) => x })(
    'c', { toolCall: { name: 'Read', rawInput: { file_path: file } }, options: [{ kind: 'allow_once', optionId: 'y' }] });
  assert.equal(await ask('C:\\state\\p\\files', '\\\\server\\share\\x.txt'), null);
  assert.deepEqual(seen, ['C:\\state\\p\\files']);
  assert.equal((await ask('C:\\state\\p\\files', 'C:\\state\\p\\files\\x.txt')).outcome.optionId, 'y');
  assert.equal((await ask('\\\\nas\\state\\p\\files', '\\\\nas\\state\\p\\files\\x.txt')).outcome.optionId, 'y');
});

test('chat files: one of the chat\'s own is found by its path, one on another computer is not', async () => {
  const seen = [], id = '00000000-0000-4000-8000-000000000000', root = '\\\\nas\\state\\tmp\\abc';
  const { mine } = run('return { ' + cut('async mine(id, file) {', '\n    },') + ' };', { ID: /./, row: () => ({}), refused: (status) => ({ status }), path: win, inReach, mineOf: async () => [root], realpath: async (p) => { seen.push(p); return p; } });
  assert.equal((await mine(id, '\\\\server\\share\\x.txt')).status, 404);
  assert.deepEqual(seen, []);
  assert.deepEqual(await mine(id, root + '\\a\\x.txt'), { root, file: 'a/x.txt', privateRoot: true });
});

test('phone files: a path on another computer is refused before the disk is asked, and by where it really is', async () => {
  const seen = [], real = new Map([['M:\\e.txt', '\\\\nas\\media\\e.txt']]), folders = linkFolders({ ...LOCAL, home: '\\\\nas\\people\\me' });
  const target = run(cut('const absTarget = async', '\n  };\n', text('server.mjs')) + 'return absTarget;', { inReach, phoneRefusal, path: win, isGuarded: () => false, lockedName: () => false,
    realpath: async (p) => { seen.push(p); return real.get(p) ?? p; }, devCheck: async (root) => ({ root }) });
  for (const file of ['\\\\server\\share\\x.txt', '//server/share/x.txt', '\\\\?\\UNC\\server\\share\\x.txt', '\\\\.\\pipe\\x', '\\\\nas\\people\\me\\..\\you\\x.txt']) assert.equal((await target(file, folders)).error, 'network-path', file);
  assert.deepEqual(seen, []);
  assert.equal((await target('M:\\e.txt', folders)).error, 'network-path');
  assert.deepEqual(await target('\\\\nas\\people\\me\\c.txt', folders), { root: '\\\\nas\\people\\me', file: 'c.txt' });
  assert.equal((await target('\\\\nas\\people\\me\\.ssh\\config', folders)).error, 'sign-in-file');
});

test('Change folder on a phone takes a network path only in a folder in use or on a mapped drive', async () => {
  const seen = [], real = new Map([['C:\\far', '\\\\server\\share'], ['M:\\', '\\\\nas\\media'], ['C:\\open\\out', '\\\\server\\share\\out']]), server = text('server.mjs'), routes = {};
  const own = { root: 'C:\\open' }, c = (path, body) => ({ get: () => 'phone', req: { query: (key) => ({ path, for: 'files' })[key] }, body, json: (answer, status = 200) => ({ status, ...answer }) });
  const api = { get: (route, run) => { routes['GET ' + route] = run; }, post: (route, run) => { routes['POST ' + route] = run; } }, kept = new Map([['phone', own]]);
  const target = run(cut('const phoneFolders = async', '\n  // A preview can be confirmed', server) + '\n' + cut("api.get('/files/folders'", '\n  });\n', server) + cut("api.post('/files/root'", '\n  });\n', server) + 'return phoneTarget;', {
    api, path: win, networkPath, inReach, phoneRefusal, phoneRoots: kept, workspace: '\\\\nas\\team\\ws', os: { homedir: () => 'C:\\Users\\me' }, mappedShares: async () => ['\\\\nas\\media'],
    realpath: async (p) => { if (p !== '\\\\nas\\team\\ws') seen.push(p); return real.get(p) ?? p; }, rooted: async (at) => at, rootChanged: {}, isPhone: () => true, credentialPaths: () => [], isGuarded: () => false,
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
  try { await counts('\\\\192.0.2.7\\files\\a'); } finally { dns.default.lookup = real; syncBuiltinESMExports(); }
  assert.deepEqual(asked, ['192.0.2.7']);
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
  const seen = [], names = (cwd, named) => run('return (async () => {' + cut('const own = new Set(await', '\n', edits) + 'return [...own]; })();',
    { cwd, here: cwd, named, path: win, inReach, realpath: async (p) => { seen.push(p); return p.toLowerCase(); } });
  assert.deepEqual(await names('C:\\Ws', ['A.txt', 'C:\\Far\\B.txt', '\\\\server\\share\\X.txt']), ['c:\\ws\\a.txt', 'c:\\far\\b.txt', '\\\\server\\share\\X.txt']);
  assert.deepEqual(await names('\\\\nas\\Ws\\app', ['A.txt']), ['\\\\nas\\ws\\app\\a.txt']);
  assert.deepEqual(seen, ['C:\\Ws\\A.txt', 'C:\\Far\\B.txt', '\\\\nas\\Ws\\app\\A.txt']);
});
