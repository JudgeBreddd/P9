// A share of this same computer opens nothing its local path does not: packages/files, the links and the folder checks under
// Windows' path rules on any system, with a made-up disk behind the Windows calls.
import test from 'node:test';
import assert from 'node:assert/strict';
import os from 'node:os';
import path from 'node:path';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';

const win = path.win32, HOME = 'C:\\Users\\me', STATE = HOME + '\\state', WORK = 'D:\\ws', BAD = 0xffffffffffffffffn;
// Everything on the disks here (E is a clone of C, F a memory stick, G a memory disk), and on other computers. W gives no file numbers.
const DISKS = { C: 0xc1n, D: 0xd1n, E: 0xc1n, F: 0xf1n, G: 0xa1n, N: 0x91n, T: 0xc1n, W: 0n };
// Windows' rules take a path without a drive from the current folder's.
if (process.platform !== 'win32') process.cwd = () => 'D:\\p9';
const nodes = new Map();
const add = (full, more = {}) => nodes.set(full.toLowerCase(), { full, dev: DISKS[full[0]], ino: (7n << 64n) + BigInt(nodes.size + 5), made: 1000n + BigInt(nodes.size), ...more });
for (const full of ['C:\\', 'C:\\Users', HOME, STATE, STATE + '\\chats', STATE + '\\chats\\a.txt', HOME + '\\.ssh', HOME + '\\.ssh\\id', HOME + '\\notes', 'C:\\pub', 'C:\\pub\\_private', 'C:\\other',
  'D:\\', WORK, WORK + '\\.env', WORK + '\\app', WORK + '\\space.json', 'N:\\', 'N:\\docs', 'N:\\more', 'E:\\', 'E:\\p9', 'F:\\', 'F:\\ws', 'F:\\ws\\.env', 'G:\\', 'G:\\ws', 'G:\\ws\\.env', 'C:\\pub\\j', 'C:\\pub\\gone', 'W:\\', 'W:\\docs']) add(full);
nodes.get('e:\\p9').ino = nodes.get('c:\\other').ino; // in use on C too, for another folder
// Folder links on this computer, and where they lead: one into the state folder, one nowhere.
const JUNCTIONS = { 'c:\\pub\\j': STATE + '\\chats', 'c:\\pub\\gone': 'C:\\nowhere' };
// A cloned computer: the same volume and number as the state folder here, made at another time.
add('T:\\', { ino: nodes.get(STATE.toLowerCase()).ino }); nodes.get('t:\\').made = 1n;
// Where each share leads. The names of this computer are many: pc, an address and an alias no list knows.
const SHARES = { '\\\\pc\\c$': 'C:\\', '\\\\10.0.0.5\\c$': 'C:\\', '\\\\alias.example\\c$': 'C:\\', '\\\\pc\\home': HOME, '\\\\pc\\state': STATE, '\\\\pc\\deep': STATE + '\\chats', '\\\\pc\\keys': HOME + '\\.ssh',
  '\\\\pc\\pub': 'C:\\pub', '\\\\pc\\hidden': 'C:\\pub\\_private', '\\\\pc\\other': 'C:\\other', '\\\\pc\\work': WORK, '\\\\nas\\files': 'N:\\', '\\\\twin\\state': 'T:\\',
  '\\\\pc\\clone': 'E:\\p9', '\\\\pc\\stick': 'F:\\ws', '\\\\pc\\ram': 'G:\\ws', '\\\\odd\\files': 'W:\\' };
const shut = new Set(), nameless = new Set(), looks = [];
let down = false, without = 87;
const local = (full) => { const share = Object.keys(SHARES).find((s) => (full.toLowerCase() + '\\').startsWith(s + '\\')); return share ? win.join(SHARES[share], full.slice(share.length)) : full; };
const led = (full, last) => { const at = win.resolve(local(full)).toLowerCase(), link = Object.keys(JUNCTIONS).find((j) => at.startsWith(j + '\\') || last && at === j); return link ? JUNCTIONS[link].toLowerCase() + at.slice(link.length) : at; };
const open = new Map(); let next = 1n, last = 0;
const give = (full, node) => { open.set(next, { full, node }); return next++; };
const text = (b) => b.toString('utf16le').split('\0')[0].replace(/^\\\\\?\\UNC\\/, '\\\\').replace(/^\\\\\?\\/, '');
const calls = {
  CreateFileW: (name, _access, _share, _security, _make, how) => { const full = text(name); looks.push(full);
    if (down && full.startsWith('\\\\')) { last = 53; return BAD; }
    const node = nodes.get(led(full, !(how & 0x200000 /* the link itself */))); if (!node) { last = 2; return BAD; } return give(full, node); },
  OpenFileById: (near, id) => { const ino = (id.readBigUInt64LE(16) << 64n) | id.readBigUInt64LE(8), on = open.get(near).node.full[0];
    const node = [...nodes.values()].find((n) => n.ino === ino && n.full[0] === on); if (!node || shut.has(node.full)) { last = node ? 5 : 87; return BAD; } return give(node.full, node); },
  GetDriveTypeW: (name) => ({ 'C:\\': 3, 'D:\\': 3, 'E:\\': 3, 'F:\\': 2, 'G:\\': 6, 'Z:\\': 4 })[name.toString('utf16le').split('\0')[0]] ?? 1,
  GetFinalPathNameByHandleW: (h, b) => { const { full, node } = open.get(h); if (nameless.has(node.full) && full === node.full) { last = 5; return 0; } return b.write(full.startsWith('\\\\') ? '\\\\?\\UNC' + full.slice(1) : '\\\\?\\' + full, 'utf16le') / 2; },
  GetFileInformationByHandle: (h, b) => { const { node } = open.get(h); b.writeUInt32LE(/\.\w+$/.test(node.full) ? 0x20 : 0x10, 0); b.writeBigUInt64LE(node.made, 4); b.writeUInt32LE(1, 40); return 1; },
  GetFileInformationByHandleEx: (h, _kind, b) => { const { node } = open.get(h); if (!node.dev) { last = without; return 0; } b.writeBigUInt64LE(node.dev, 0); b.writeBigUInt64LE(BigInt.asUintN(64, node.ino), 8); b.writeBigUInt64LE(node.ino >> 64n, 16); return 1; },
  GetVolumeInformationByHandleW: () => 0,
  CloseHandle: (h) => (open.delete(h) ? 1 : 0), GetLastError: () => last,
  NtCreateFile: () => 0xc0000034 | 0, NtQueryDirectoryFile: () => 0x80000006 | 0, // nothing in any folder: an action that gets there ends with ENOENT
};
const builtin = process.getBuiltinModule;
process.getBuiltinModule = (name) => (name === 'node:ffi' ? { dlopen: () => ({ functions: calls }), getRawPointer: () => 0n } : builtin.call(process, name));
const fake = (code) => ({ url: 'data:text/javascript,' + encodeURIComponent(code), shortCircuit: true });
globalThis.__names = { realpath: async (p) => { await globalThis.__names.wait?.(p); return p; }, stat: async () => ({ isFile: () => true, isDirectory: () => false }), lstat: async () => null, readdir: async () => globalThis.__names.entries };
registerHooks({ resolve(specifier, context, nextResolve) {
  const from = context.parentURL ?? '';
  if (specifier === 'node:path' && /\/(?:packages\/files\/(?:index|win32)|apps\/server\/(?:path-links|xfer))\.mjs/.test(from)) return fake('import p from "node:path"; export default p.win32;');
  if (specifier === 'node:fs/promises' && /\/path-links\.mjs$/.test(from)) return fake('export const { realpath, stat } = globalThis.__names; export const lstat = async () => ({ isSymbolicLink: () => false }), readlink = async () => null;');
  if (specifier === './git-program.mjs' && /\/xfer\.mjs$/.test(from)) return fake('export const runGit = async () => { throw new Error("no repository"); };');
  if (specifier === 'node:fs/promises' && /\/xfer\.mjs$/.test(from)) return fake('export const { lstat, readdir } = globalThis.__names; const none = async () => {}; export { none as appendFile, none as mkdir, none as realpath, none as rm, none as stat };');
  return nextResolve(specifier, context);
} });
Object.assign(process.env, { HOME, USERPROFILE: HOME, APPDATA: HOME + '\\AppData\\Roaming', LOCALAPPDATA: HOME + '\\AppData\\Local' });
for (const name of ['XDG_CONFIG_HOME', 'XDG_DATA_HOME', 'CODEX_HOME', 'CLAUDE_CONFIG_DIR']) delete process.env[name];
const platform = Object.getOwnPropertyDescriptor(process, 'platform');
Object.defineProperty(process, 'platform', { ...platform, value: 'win32' });
const files = await import('../packages/files/index.mjs');
const { phoneRefusal, resolvePath, withMapped, checkNamed, inReach } = await import('../apps/server/path-links.mjs');
Object.defineProperty(process, 'platform', platform);
assert.equal(os.homedir(), HOME);
files.guardFolders(STATE, 'E:\\p9');

const { namesOf, isGuarded, lockedOn, holdsWorkspace } = files;
const H = 'a'.repeat(64), step = () => new Promise((resolve) => setImmediate(resolve));
// Every action on a file or folder in an opened root. Each rejects with the reason.
const ACTIONS = {
  read: (root, name, o) => files.readFile(root, name, o), picture: (root, name, o) => files.readImage(root, name, o), 'a tunnel send reads': (root, name, o) => files.openSafe(root, name, o),
  save: (root, name, o) => files.guardedSave(root, name, H, 'x', STATE, undefined, o), 'new file': (root, name, o) => files.createFile(root, name, 'x', o), 'new folder': (root, name, o) => files.createDirectory(root, name, o),
  move: (root, name, o) => files.moveFile(root, name, 'there', o), 'move into it': (root, name, o) => files.moveFile(root, 'from', name, o), delete: (root, name, o) => files.removeFile(root, name, H, STATE, 't', o), 'a tunnel send writes': (root, name, o) => files.replaceFile(root, name, 's', H, STATE, 't', o),
};
const why = (run) => Promise.resolve().then(run).then((v) => v?.kind ?? 'done', (error) => error.code ?? error.message);

test('a share of this computer has its local path as a second name, whatever the computer is called', async () => {
  for (const server of ['pc', '10.0.0.5', 'alias.example']) assert.deepEqual(namesOf(`\\\\${server}\\c$\\Users\\me\\state`), [`\\\\${server}\\c$\\Users\\me\\state`, STATE]);
  assert.deepEqual(namesOf('\\\\pc\\deep'), ['\\\\pc\\deep', STATE + '\\chats'], 'a share that starts inside');
  assert.deepEqual(namesOf('\\\\pc\\work\\app'), ['\\\\pc\\work\\app', WORK + '\\app'], 'on another disk');
  assert.deepEqual(namesOf('\\\\pc\\home\\state\\new\\b.txt'), ['\\\\pc\\home\\state\\new\\b.txt', STATE + '\\new\\b.txt'], 'not there yet: by its nearest folder');
  await step(); looks.length = 0;
  assert.deepEqual(namesOf(STATE), [STATE]); assert.deepEqual(looks, [], 'a local path costs no look');
  assert.deepEqual(namesOf('\\\\nas\\files\\docs'), ['\\\\nas\\files\\docs'], 'another computer');
  assert.deepEqual(namesOf('\\\\twin\\state'), ['\\\\twin\\state'], 'a cloned computer: made at another time');
  assert.deepEqual(namesOf('\\\\pc\\nothing'), ['\\\\pc\\nothing'], 'nothing there at all');
  assert.ok(!looks.some((full) => /^[^CDEFG\\]/i.test(full)), 'no letter of another computer is touched');
  assert.equal(open.size, 0, 'every look is closed again');
});

test('one step looks once, the next step looks again', async () => {
  await step(); looks.length = 0;
  const count = () => looks.filter((full) => full.startsWith('\\\\')).length;
  isGuarded('\\\\pc\\pub'); lockedOn('\\\\pc\\pub'); assert.equal(count(), 1);
  await step(); SHARES['\\\\pc\\pub'] = STATE;
  try { assert.ok(isGuarded('\\\\pc\\pub')); } finally { SHARES['\\\\pc\\pub'] = 'C:\\pub'; }
  await step();
});

test("P9's own folders are closed through a share for every action, above, at and inside them", async () => {
  for (const [root, name] of [['\\\\pc\\c$', 'Users/me/state/chats/a.txt'], ['\\\\alias.example\\c$', 'Users/me/state/new.txt'], ['\\\\pc\\home', 'state/chats/a.txt'], ['\\\\pc\\state', 'chats/a.txt'], ['\\\\pc\\deep', 'a.txt']])
    for (const [what, run] of Object.entries(ACTIONS)) for (const o of [{}, { opened: true }, { opened: true, wide: true, workspace: WORK }]) assert.equal(await why(() => run(root, name, o)), 'private-folder', what + ' ' + root);
  for (const root of ['\\\\pc\\state', '\\\\pc\\deep']) assert.equal(await why(() => files.listDirectory(root, '')), 'private-folder');
  assert.equal(await why(() => files.listDirectory('\\\\pc\\home', 'state', { opened: true })), 'private-folder');
  assert.equal(await why(() => files.moveFile('\\\\pc\\c$', 'Users/me', 'Users/you', { opened: true, folder: true })), 'private-folder', 'a folder that holds them');
});

test('other folders on a share open as before, here and on another computer', async () => {
  for (const root of ['\\\\pc\\pub', '\\\\nas\\files', '\\\\twin\\state']) {
    assert.deepEqual(await files.listDirectory(root, '', { opened: true }), []);
    for (const what of ['read', 'new folder', 'move']) assert.equal(await why(() => ACTIONS[what](root, 'x.txt', { opened: true })), 'ENOENT', what + ' ' + root);
    assert.ok(!isGuarded(root) && !lockedOn(root)); await step();
  }
});

test('sign-in places are closed in a wide folder on a share, and the workspace keeps its locks there', async () => {
  const wide = { opened: true, wide: true, workspace: WORK };
  for (const [root, name] of [['\\\\pc\\c$', 'Users/me/.ssh/id'], ['\\\\pc\\home', '.ssh/id']]) assert.equal(await why(() => files.readFile(root, name, wide)), 'locked-path');
  assert.equal(await why(() => files.listDirectory('\\\\pc\\keys', '', wide)), 'locked-path');
  assert.equal(await why(() => files.readFile('\\\\nas\\files', '.ssh/id', wide)), 'ENOENT', "another computer's");
  assert.equal(await why(() => files.readFile('\\\\pc\\work', '.env', { opened: true, workspace: WORK })), 'locked-path');
  assert.equal(await why(() => files.readFile('\\\\pc\\pub', '.env', { opened: true, workspace: WORK })), 'ENOENT', "a folder the person opened: their own file");
  assert.ok(holdsWorkspace('\\\\pc\\work', 'app', WORK) && !holdsWorkspace('\\\\pc\\c$', 'pub', WORK) && !holdsWorkspace('\\\\nas\\files', 'docs', WORK));
  assert.ok(lockedOn('\\\\pc\\hidden'), 'the share hides the locked name'); assert.ok(!lockedOn('\\\\pc\\pub'));
});

test('a folder P9 cannot open by its number is closed only when it is a closed folder', async () => {
  for (const set of [shut, nameless]) {
    for (const full of [STATE, 'C:\\other']) set.add(full);
    try {
      await step();
      assert.ok(isGuarded('\\\\pc\\state')); assert.ok(isGuarded('\\\\pc\\state\\later.txt'));
      assert.ok(!isGuarded('\\\\pc\\other'), 'a folder of another account opens as before');
    } finally { set.clear(); await step(); }
  }
});

test('a sign-in folder P9 cannot open by its number is closed too', async () => {
  shut.add(HOME + '\\.ssh'); await step();
  try { assert.equal(await why(() => files.listDirectory('\\\\pc\\keys', '', { opened: true, wide: true, workspace: WORK })), 'locked-path'); } finally { shut.clear(); await step(); }
});

test('a closed folder on a cloned disk and a workspace on a memory stick or disk are found too', async () => {
  assert.ok(isGuarded('\\\\pc\\clone\\a.txt')); await step();
  assert.deepEqual(namesOf('\\\\pc\\other'), ['\\\\pc\\other', 'C:\\other'], 'the same number on the first disk'); await step();
  for (const [share, workspace] of [['\\\\pc\\stick', 'F:\\ws'], ['\\\\pc\\ram', 'G:\\ws']]) { assert.equal(await why(() => files.readFile(share, '.env', { opened: true, workspace })), 'locked-path', share); await step(); }
});

test("a folder that gives no file numbers is another computer's, unless the look itself failed", async () => {
  for (without of [1, 50, 120, 124, 87]) { assert.deepEqual(namesOf('\\\\odd\\files\\docs'), ['\\\\odd\\files\\docs'], String(without)); assert.ok(!isGuarded('\\\\odd\\files\\docs')); await step(); }
  assert.equal(await why(() => files.readFile('\\\\odd\\files', 'x.txt', { opened: true })), 'EIO', 'the file walk refuses it, as before'); await step();
  without = 59; // the network failed
  try { assert.ok(isGuarded('\\\\odd\\files\\docs')); } finally { without = 87; await step(); }
});

test('a name that is not checked yet is not looked at', async () => {
  const o = { opened: true, folder: true, workspace: WORK };
  for (const [from, to] of [['//nas/files/docs', 'y'], ['x', '//nas/files/docs'], ['\\\\nas\\files\\docs', 'y']]) { await step(); looks.length = 0; assert.notEqual(await why(() => files.moveFile('C:\\pub', from, to, o)), 'done'); assert.ok(!looks.some((full) => full.startsWith('\\\\')), from); }
});

test('a folder link in a share counts as the folder it leads to', async () => {
  const o = { workspace: WORK, named: WORK, home: HOME, bases: [WORK], own: null, mine: [], loose: () => true };
  for (const [look, opens] of [['\\\\pc\\pub\\j\\d.docx', false], ['\\\\pc\\pub\\d.docx', true]]) { assert.equal(!!await resolvePath(look, { ...o, look }), opens, look); await step(); }
  assert.deepEqual(namesOf('\\\\pc\\pub\\j'), ['\\\\pc\\pub\\j', STATE + '\\chats']); assert.ok(isGuarded('\\\\pc\\pub\\j\\new\\x.txt'), 'not there yet'); await step();
  assert.deepEqual(namesOf('\\\\pc\\pub\\gone\\x.txt'), ['\\\\pc\\pub\\gone\\x.txt', 'C:\\pub\\gone\\x.txt'], 'one that leads nowhere goes by its own place'); await step();
  assert.deepEqual(namesOf('\\\\pc\\pub\\gone'), ['\\\\pc\\pub\\gone', 'C:\\pub\\gone']); await step();
});

test('a network path that cannot be looked at is refused', async () => {
  await step(); down = true;
  try {
    assert.ok(isGuarded('\\\\pc\\pub')); assert.throws(() => namesOf('\\\\pc\\pub'), { code: 'EIO' });
    assert.equal(await why(() => files.readFile('\\\\pc\\pub', 'x.txt', { opened: true })), 'EIO');
  } finally { down = false; await step(); }
});

test('links and a phone go by both names', async () => {
  const o = { workspace: WORK, named: WORK, home: HOME, bases: [WORK], own: null, mine: [], loose: () => true };
  for (const [look, opens] of [['\\\\pc\\deep\\a.txt', false], ['\\\\pc\\hidden\\x.txt', false], ['\\\\pc\\pub\\x.txt', true], ['\\\\nas\\files\\docs', true]]) { assert.equal(!!await resolvePath(look, { ...o, look }), opens, look); await step(); }
  const folders = ['\\\\pc\\keys', '\\\\pc\\pub', '\\\\pc\\home'];
  assert.equal(phoneRefusal('\\\\pc\\keys\\config', folders), 'sign-in-file'); assert.equal(phoneRefusal('\\\\pc\\pub\\config', folders), null);
  assert.equal(phoneRefusal('\\\\pc\\home', folders, true), 'sign-in-file', 'a folder that holds them, to be moved');
});

const away = () => looks.filter((full) => full.startsWith('\\\\')).length;
test('a reply with many links into one network folder looks at it once', async () => {
  const o = { workspace: WORK, named: WORK, home: HOME, bases: ['\\\\nas\\files\\docs'], own: null, mine: [], loose: () => true, names: new Map() };
  await step(); looks.length = 0;
  for (let i = 0; i < 50; i++) { assert.ok(await resolvePath('f' + i + '.txt', o)); await step(); }
  assert.equal(away(), 1);
  down = true;
  try { assert.equal(await resolvePath('a.txt', { ...o, workspace: '\\\\nas\\files\\docs', names: new Map() }), null, 'a folder that cannot be looked at'); } finally { down = false; await step(); }
});

test('the daemon keeps the names for a whole reply', async () => {
  const at = { workspace: WORK, named: WORK, home: HOME, bases: ['\\\\nas\\files'], own: null, mine: [], loose: () => true };
  const { paths } = run('return {' + cut('chat.mjs', 'async paths(id, list', '\n    },') + '};', { ID: /./, row: () => ({}), refused: (status) => ({ status }), MAX_PATHS: 100, linkPlaces: async () => at, mappedShares: async () => [], resolvePath });
  await step(); looks.length = 0;
  const list = Array.from({ length: 40 }, (_, i) => (i % 2 ? 'docs\\f' : 'more\\f') + i + '.txt'); // two folders, by turns
  globalThis.__names.wait = async (p) => { for (let left = Number(/f(\d+)\.txt$/.exec(p)[1]); left >= 0; left--) await step(); }; // the disk answers one after the other
  try { assert.equal((await paths('c', list)).found.length, 40); } finally { delete globalThis.__names.wait; }
  assert.equal(away(), 2);
});

test("a tunnel send's list looks at its folder as often for many files as for one", async () => {
  const { createXfer } = await import('../apps/server/xfer.mjs');
  // As the daemon makes it, with a rule that keeps every file, so none is opened.
  const daemon = cut('server.mjs', 'const workspaceFile = (root, file', '\n  };\n') + cut('server.mjs', 'const readOnlyAt = ', '\n') + cut('server.mjs', 'const xfer = createXfer(', '\n') + 'return xfer;';
  const counts = [];
  for (const many of [1, 40]) {
    globalThis.__names.entries = Array.from({ length: many }, (_, i) => ({ name: 'f' + i, isDirectory: () => false, isSymbolicLink: () => false, isFile: () => true }));
    const xfer = run(daemon, { ...given, createXfer, workspace: '\\\\nas\\files', ownership: null, recovery: null, readOnly: () => true });
    await step(); looks.length = 0;
    const sent = await xfer.manifest({ folder: '' }); assert.equal(sent.protected?.length, many, JSON.stringify(sent)); counts.push(away());
  }
  assert.ok(counts[0] > 0); assert.equal(counts[1], counts[0]);
});

// The daemon's own checks, cut out of their files and run with Windows' path rules.
const source = (file) => readFileSync(new URL('../apps/server/' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const cut = (file, from, end) => { const all = source(file), at = all.indexOf(from); assert.ok(at > 0, from); return all.slice(at, all.indexOf(end, at) + end.length).replace(/^export /, ''); };
const run = (code, given) => new Function(...Object.keys(given), code)(...Object.values(given));
const inside = (parent, child) => { const r = win.relative(parent, child); return !r || (r !== '..' && !r.startsWith('..\\') && !win.isAbsolute(r)); };
const given = { path: win, inside, namesOf, os: { homedir: () => HOME }, realpath: async (p) => p, stat: async () => ({ dev: 1 }), process: { platform: 'win32' }, driveRoot: (f) => win.parse(f).root === f };

test("the folder checks refuse P9's folders through a share and see a home folder or drive there as wide", async () => {
  const rootRefused = run(cut('mission.mjs', 'export async function rootRefused(', '\n}\n') + 'return rootRefused;', given), at = { workspace: WORK, recovery: 'C:\\r', also: [STATE], loose: true };
  for (const [root, refused] of [['\\\\pc\\state', true], ['\\\\pc\\deep', true], ['\\\\pc\\home', false], ['\\\\pc\\pub', false], ['\\\\nas\\files\\docs', false]]) assert.equal(await rootRefused(root, at), refused, root);
  assert.equal(await rootRefused('\\\\pc\\home', { ...at, loose: false }), true);
  const kind = run(cut('mission.mjs', 'export async function wideFolderKind(', '\n}\n') + 'return wideFolderKind;', given);
  assert.equal(await kind('\\\\pc\\c$\\Users\\me', WORK), 'folder'); assert.equal(await kind('\\\\pc\\c$\\pub', WORK), null); assert.equal(await kind('\\\\pc\\c$', WORK), 'share');
});

test('a read-only workspace file is read-only through a share', () => {
  const file = run(cut('server.mjs', 'const workspaceFile = (root, file', '\n  };\n') + 'return workspaceFile;', { ...given, workspace: WORK });
  assert.equal(file('\\\\pc\\work', 'space.json'), 'space.json'); assert.equal(file(WORK, 'app/x'), 'app/x'); assert.equal(file('\\\\nas\\files', 'space.json'), null);
  const config = run(cut('mission.mjs', 'const configFile = (root, relative) =>', '\n') + 'return configFile;', { ...given, workspace: WORK, configReadOnly: (name) => name === 'space.json' });
  assert.ok(config('\\\\pc\\work', 'space.json') && config(WORK, 'space.json') && !config('\\\\nas\\files', 'space.json'));
});

test("a folder picker, a linked file, an agent's skill and a sprint's folder go by both names", async () => {
  let handler;
  const listing = { ...given, workspace: WORK, isPhone: (c) => c.phone, credentialPaths: files.credentialPaths, phoneReach: async () => true, phoneFolders: async () => ['\\\\pc\\home'], isGuarded, phoneRefusal, nearestFolder: async () => null, mountedDrives: async () => [],
    listDirectory: async () => ['state', 'notes', 'deep.txt'].map((name) => ({ name, dir: !name.includes('.') })), api: { get: (_path, run) => { handler = run; } } };
  run(cut('server.mjs', "api.get('/files/folders', async (c) => {", '\n  });\n'), listing);
  const ask = async (folder, phone) => { await step(); return handler({ phone, req: { query: (name) => (name === 'path' ? folder : 'files') }, json: (body, status = 200) => ({ ...body, status }) }); };
  assert.deepEqual(await ask('\\\\pc\\deep'), { error: 'private-folder', status: 403 });
  assert.deepEqual((await ask('\\\\pc\\home')).dirs.map((dir) => dir.name), ['notes']);
  assert.deepEqual((await ask('\\\\pc\\home', true)).dirs.map((dir) => [dir.name, dir.closed]), [['notes', undefined], ['state', 'private-folder']]);

  const absTarget = run(cut('server.mjs', 'const absTarget = async', '\n  };\n') + 'return absTarget;', { ...given, isGuarded, lockedOn, phoneRefusal, inReach: () => true, devCheck: async (root) => ({ root }) });
  assert.equal((await absTarget('\\\\pc\\hidden\\x.txt')).error, 'locked-path'); assert.equal((await absTarget('\\\\pc\\pub\\x.txt')).file, 'x.txt');
  // A phone's linked file on a mapped drive that leads to this computer.
  const phone = run(cut('server.mjs', 'const absTarget = async', '\n  };\n') + 'return absTarget;', { ...given, isGuarded, lockedOn, phoneRefusal, withMapped, checkNamed, inReach, mappedShares: async () => ['\\\\pc\\keys', '\\\\pc\\deep', '\\\\pc\\pub'], devCheck: async (root) => ({ root }) });
  for (const [file, error] of [['\\\\pc\\keys\\id', 'sign-in-file'], ['\\\\pc\\deep\\a.txt', 'locked-path'], ['\\\\pc\\pub\\x.txt', undefined]]) { await step(); assert.equal((await phone(file, [WORK])).error, error, file); }
  // The network goes off as the file is found, or while its share is looked up after that: the file's names are asked for once.
  const offAt = async (when) => {
    let asked = 0;
    const off = async (now) => { if (now) { await step(); down = true; } };
    const target = run(cut('server.mjs', 'const absTarget = async', '\n  };\n') + 'return absTarget;', { ...given, isGuarded, lockedOn, phoneRefusal, withMapped, checkNamed, inReach, devCheck: async (root) => ({ root }),
      realpath: async (p) => { await off(when === 'found'); return p; }, mappedShares: async () => { await off(when === 'shares' && ++asked === 2); return ['\\\\pc\\pub']; } });
    await step(); try { return await target('\\\\pc\\pub\\x.txt', [WORK]); } finally { down = false; await step(); }
  };
  assert.deepEqual(await offAt('found'), { status: 503, error: 'storage-unavailable' });
  assert.equal((await offAt('shares')).file, 'x.txt');

  const skill = run('return async (folder) => {' + cut('mcp.mjs', 'const real = await realpath(folder).catch(() => null);\n    if (real && (isGuarded', "own folders' };\n") + '};', { ...given, isGuarded, lockedOn });
  assert.equal((await skill('\\\\pc\\hidden'))?.error, 'skill-refused'); assert.equal((await skill('\\\\pc\\deep'))?.error, 'skill-refused'); assert.equal(await skill('\\\\pc\\pub'), undefined);

  const sprint = run(cut('worker-folders.mjs', 'const inside = ', '\n') + 'return (real) => {' + cut('worker-folders.mjs', 'let names; try { names = namesOf(real)', '\n    }\n') + '};', { path: win, os: given.os, namesOf, home: STATE });
  for (const folder of ['\\\\pc\\home', '\\\\pc\\c$', '\\\\pc\\deep', STATE]) assert.equal(sprint(folder)?.error, 'folder-refused', folder);
  assert.equal(sprint('\\\\pc\\pub'), undefined); await step(); down = true;
  try { assert.equal(sprint('\\\\pc\\pub')?.error, 'folder-refused', 'cannot be looked at'); } finally { down = false; await step(); }
});
