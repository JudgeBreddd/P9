// A folder an agent names on another computer, under Windows' path rules on any system: the user is asked before P9 looks at it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

// The disk path-links.mjs looks for links on: links, a folder that is one and where it leads; shut, one a look at fails.
const links = new Map(), shut = new Set(), walked = [];
const disk = { realpath: async (p) => p, stat: async () => ({}), lstat: async (p) => { walked.push(p); if (shut.has(p)) throw Object.assign(new Error('EACCES'), { code: 'EACCES' }); return { isSymbolicLink: () => links.has(p) }; }, readlink: async (p) => links.get(p) };
globalThis.__shareDisk = disk;
registerHooks({ resolve(specifier, context, next) {
  if (specifier === 'node:fs/promises' && /\/apps\/server\/path-links\.mjs$/.test(context.parentURL ?? '')) return { url: 'data:text/javascript,export const { realpath, stat, lstat, readlink } = globalThis.__shareDisk;', shortCircuit: true };
  return specifier === 'node:path' && /\/apps\/server\/(path-links|link-chats)\.mjs$/.test(context.parentURL ?? '')
    ? { url: 'data:text/javascript,' + encodeURIComponent('import p from "node:path"; export default p.win32;'), shortCircuit: true } : next(specifier, context);
} });
const { checkLinks, climbs, inReach } = await import('../apps/server/path-links.mjs');
const { createLinkChats } = await import('../apps/server/link-chats.mjs');

const win = path.win32, SHARE = '\\\\server\\share\\x', LOCAL = 'D:\\far\\x', NO = 'not-allowed';
const text = (file) => readFileSync(new URL('../apps/server/' + file, import.meta.url), 'utf8').replaceAll('\r\n', '\n');
const cut = (file, from, end) => { const source = text(file), at = source.indexOf(from); assert.ok(at > 0, from); return source.slice(at, source.indexOf(end, at) + end.length); };
const run = (code, given) => new Function(...Object.keys(given), code)(...Object.values(given));
const network = (p) => /^(?:[\\/]{2}|[\\/]\?\?[\\/])/.test(p);

// The saved yeses of chat.mjs in a database file, so a second one on the same file is P9 after a restart.
const consents = (file) => {
  const db = new DatabaseSync(file);
  db.exec('CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT)');
  return run(cut('chat.mjs', 'const keptPref =', '\n') + 'return {' + cut('chat.mjs', 'folderConsent(id, scope, folder, identity, remember = false) {', '\n    },') + cut('chat.mjs', 'folderNamed(id, scope, folder) {', '\n    },') + '};',
    { db, createHash, row: () => ({ project: 'p' }) });
};
// What happened, in order: a question to the user, or a look at the disk. yes: the answers, in turn (no when they run out).
// real: what a path turns out to be. folder: the chat's own. tier: the chat's mode (4 Unrestricted, 3 Auto, 2 Manual, 0 Plan).
function world({ yes = [], real = {}, folder = 'app', tier = 3, workspace = 'C:\\ws', saved = consents(':memory:') } = {}) {
  const steps = [], left = [...yes], added = [];
  const look = (p) => { steps.push('look ' + p); return real[p] ?? p; };
  const ask = async (request) => { steps.push('ask ' + request.title); return left.shift() ?? false; };
  const chat = {
    lock: () => ({ on: false }), machineName: 'here', info: () => ({ project: 'p', folder }), ...saved, front: () => false, approve: async (_id, request) => ask(request), paused: () => false,
    ...run('return {' + cut('chat.mjs', 'workspaceFolderName: (folder) => {', '\n    },') + cut('chat.mjs', 'outsideFolder: async (folder, expected) => {', '\n    },') + '};',
      { path: win, workspace, realpath: async (p) => look(p), outsideCheck: async (at) => ({ folder: at, identity: '1:2', wide: false }) }),
    projects: { record: async () => ({ name: 'P' }), stageSkill: async (_id, at) => { look(at); return { name: 's', files: [], text: '', temp: 't' }; }, dropStaged: async () => {}, publishSkill: async () => ({ name: 's' }) },
  };
  const given = { chat, path: win, randomUUID, quote: (x) => JSON.stringify(x), string: (v, max = 4000) => typeof v === 'string' && v.length <= max, tier: () => tier, stillAuthorized: () => {},
    allowed: async (_id, request, _signal, minimum = 4) => tier > 0 && (tier >= minimum || ask(request)), realpath: async (p) => look(p), stat: async (p) => { look(p); return { isDirectory: () => true, dev: 1n, ino: 2n }; },
    workspace, recovery: 'C:\\r', state: 'C:\\s', isGuarded: () => false, lockedName: () => false, rootRefused: async () => false, wideFolder: async () => false, checkLinks, climbs, inReach };
  given.askFirst = run(cut('mcp.mjs', 'const looked = new Map();', '\n  };\n') + 'return askFirst;', given);
  return { steps, added, given, chat, kinds: () => steps.map((s) => (s.startsWith('ask P9: look at') ? 'may I' : s.split(' ')[0])).filter((s, i, all) => s !== all[i - 1]) };
}
const TOOLS = {
  allow_folder: (w, folder, name = 'n') => run(cut('mcp.mjs', 'async function allowFolder(', '\n  }\n') + 'return allowFolder;', { ...w.given, ID: /./, settingsFile: 's', readText: async () => '{}', parseSettings: () => ({}), unparsable: () => ({}),
    sameJson: (a, b) => JSON.stringify(a) === JSON.stringify(b), changeSettings: async (change) => { w.added.push(change({}, '{}').notes_roots); return {}; } })('c', { name, folder }),
  add_skill: (w, folder) => run(cut('mcp.mjs', 'async function addSkill(', '\n  }\n') + 'return addSkill;', w.given)('c', { folder }),
  // Stops right after the user's answer: an aborted call starts nothing.
  'a worker\'s folder': (w, folder) => run(cut('delegate.mjs', 'async function startWorker(', '\n  }\n') + 'return startWorker;', { ...w.given, SHORT: { claude: 'Claude' }, pick: () => ({ provider: 'claude' }), startMode: () => 'm',
    modeFor: () => ({ mode: 'm' }), shutFor: () => null })('c', { ...(folder && { folder }), text: 'do it' }, { aborted: true }, { me: w.given.chat.info(), family: [], set: { start: 'agent' }, depth: 1 }),
};
const AWAY = [SHARE, '//server/share/x', '\\/server/share\\x', '\\\\?\\UNC\\server\\share\\x', '//?/UNC/server/share/x', '\\\\.\\UNC\\server\\share\\x', '\\??\\UNC\\server\\share\\x'];

for (const [name, call] of Object.entries(TOOLS)) {
  test(name + ': a folder on another computer is asked about by its path, and a no looks at nothing', async () => {
    for (const at of AWAY) {
      const w = world();
      assert.equal((await call(w, at)).error, NO, at);
      assert.equal(w.steps.length, 1, at);
      assert.ok(w.steps[0].includes(JSON.stringify(at)) && w.steps[0].includes('with your Windows account'), w.steps[0]);
    }
    const plan = world({ tier: 0 });
    assert.equal((await call(plan, SHARE)).error, NO);
    assert.deepEqual(plan.steps, [], 'Plan: refused without a question or a look');
  });
  test(name + ': after a yes P9 looks, then asks as before; Unrestricted asks nothing', async () => {
    const w = world({ yes: [true, false] });
    assert.equal((await call(w, SHARE)).error, NO);
    assert.deepEqual(w.kinds(), ['may I', 'look', 'ask']);
    const free = world({ tier: 4 });
    await call(free, SHARE);
    assert.deepEqual(free.kinds(), ['look']);
  });
  test(name + ': no new question for this computer, a drive letter or the chat\'s own folders', async () => {
    for (const [at, o] of [[LOCAL, {}], ['M:\\x', {}], ['\\\\nas\\team\\app\\x', { folder: '\\\\nas\\team\\app' }]]) {
      const w = world(o);
      await call(w, at);
      assert.deepEqual(w.kinds(), ['look', 'ask'], at);
    }
  });
  test(name + ': a file: link is no folder on another computer', async () => {
    for (const at of ['file://server/share/x', 'file:////server/share/x', 'file:///%5C%5Cserver/share/x']) {
      const w = world();
      await call(w, at);
      assert.deepEqual(w.steps.filter((s) => s.startsWith('look')).filter((s) => network(s.slice(5))), [], at);
    }
  });
}

// A folder link on this computer, D:\far, that leads to another one.
const FAR = SHARE.slice(0, -2), onDisk = (to, closed = []) => { links.clear(); shut.clear(); walked.length = 0; for (const [at, where] of Object.entries(to)) links.set(at, where); for (const at of closed) shut.add(at); };
for (const [name, call] of Object.entries(TOOLS)) {
  test(name + ': a folder link that leads to another computer is asked about by where it leads, and that path is used', async () => {
    onDisk({ 'D:\\far': FAR + '\\' }); // as Windows gives it
    const no = world();
    assert.equal((await call(no, LOCAL)).error, NO);
    assert.equal(no.steps.length, 1);
    assert.ok(no.steps[0].startsWith('ask P9: look at') && no.steps[0].includes(JSON.stringify(SHARE) + ' on another computer? The agent may have named it through a folder link.'), no.steps[0]);
    assert.deepEqual(walked.filter(network), []);
    const yes = world({ yes: [true] });
    await call(yes, LOCAL);
    assert.deepEqual([yes.kinds(), [...new Set(yes.steps.filter((s) => s.startsWith('look')))]], [['may I', 'look', 'ask'], ['look ' + SHARE]], 'not through the link, which may have changed meanwhile');
    onDisk({ 'D:\\far': FAR + '\\..\\..\\evil' });
    const up = world({ yes: [true] });
    await assert.rejects(call(up, LOCAL), { code: 'request-refused' });
    assert.deepEqual(up.steps, []);
    onDisk({});
  });
  test(name + ': a folder link on this computer or on the chat\'s own share brings no new question; one that cannot be looked at is not followed', async () => {
    for (const [at, to, o] of [[LOCAL, { 'D:\\far': 'E:\\lib' }, {}], [LOCAL, { 'D:\\far': 'M:\\lib' }, {}], ['\\\\nas\\team\\app\\in\\x', { '\\\\nas\\team\\app\\in': '..\\app\\lib' }, { folder: '\\\\nas\\team\\app' }]]) {
      onDisk(to);
      const w = world(o);
      await call(w, at);
      assert.deepEqual(w.kinds(), ['look', 'ask'], at);
      assert.ok(w.steps[0] === 'look ' + at, w.steps[0]);
    }
    onDisk({ 'D:\\far': FAR }, ['D:\\far']);
    const w = world({ yes: [true, true] }), r = await call(w, LOCAL);
    assert.deepEqual([w.steps, r.error && r.error !== NO], [[], true]);
    onDisk({});
  });
}
test('allow_folder and add_skill: a folder link inside the workspace brings no new question', async () => {
  onDisk({ 'C:\\ws\\in': 'lib' });
  for (const name of ['allow_folder', 'add_skill']) { const w = world(); await TOOLS[name](w, 'C:\\ws\\in\\x'); assert.deepEqual(w.kinds(), ['look', 'ask'], name); }
  onDisk({});
});

const UP = ['\\\\?\\UNC\\nas\\team\\..\\..\\evil\\share\\x', '//./UNC/nas/team/../../evil/share/x', '\\\\nas\\team\\a\\..\\x', '\\\\?\\UNC\\nas\\team\\.. \\..\\evil\\share', '//?/UNC/nas/team/.../evil/share', '\\\\?\\UNC\\nas\\team\\.. . \\evil'];
test('a path on another computer with a .. part is refused in every mode, with no question and no look', async () => {
  for (const at of UP) for (const [name, call] of Object.entries(TOOLS)) for (const tier of [2, 3, 4]) {
    const w = world({ yes: [true, true], tier });
    await assert.rejects(call(w, at), { code: 'request-refused' }, name + ' ' + at);
    assert.deepEqual(w.steps, [], name + ' ' + at);
  }
  for (const at of UP) {
    const m = machines({ yes: [true] });
    await assert.rejects(m.open(at), { code: 'request-refused' }, at);
    assert.deepEqual([m.parent.steps, m.w.steps, m.made], [[], [], []], at);
  }
  const dots = world();
  await TOOLS.allow_folder(dots, '\\\\nas\\team\\..a\\b..');
  assert.deepEqual(dots.kinds(), ['may I'], 'dots inside a name are a name');
});

test('a yes to the look is kept 10 minutes for the same chat, use and path; a no is not, and a restart forgets it', async (t) => {
  for (const tier of [2, 3]) for (const [name, call] of Object.entries(TOOLS)) {
    const w = world({ yes: [true], tier }), next = async (f) => { w.steps.length = 0; await f(); return w.kinds(); };
    // The usual question is not answered: the agent's call has ended by then.
    assert.deepEqual(await next(() => call(w, SHARE)), ['may I', 'look', 'ask'], name);
    assert.deepEqual(await next(() => call(w, SHARE)), ['look', 'ask'], name + ': only the usual question');
    assert.deepEqual(await next(() => call(w, SHARE + '2')), ['may I'], 'another path');
    assert.deepEqual(await next(() => call(w, SHARE + '2')), ['may I'], 'a no is asked again');
    for (const [other, o] of Object.entries(TOOLS)) if (other !== name) assert.deepEqual(await next(() => o(w, SHARE)), ['may I'], name + ', then ' + other);
    assert.equal(await w.given.askFirst('c2', SHARE, 'worker'), false, 'another chat');
    const again = world({ tier });
    await call(again, SHARE);
    assert.deepEqual(again.kinds(), ['may I'], 'after a restart');
    const now = Date.now(), clock = t.mock.method(Date, 'now', () => now + 601_000);
    assert.deepEqual(await next(() => call(w, SHARE)), ['may I'], '10 minutes later');
    clock.mock.restore();
  }
  const w = world({ yes: [true] });
  await TOOLS.allow_folder(w, SHARE, 'one');
  w.steps.length = 0;
  await TOOLS.allow_folder(w, SHARE, 'two');
  assert.deepEqual(w.kinds(), ['may I'], 'another name is another use');
});

test('a worker that takes its parent\'s own folder on a share is not asked about twice', async () => {
  const w = world({ folder: '\\\\nas\\team\\app' });
  await TOOLS['a worker\'s folder'](w);
  assert.deepEqual(w.kinds(), ['look', 'ask']);
});

test('allow_folder: a folder that turns out to be elsewhere is shown by its real path before it is added', async () => {
  const real = '\\\\nas\\media\\x';
  for (const [at, first] of [['M:\\x', []], [LOCAL, []], ['\\\\corp\\link\\x', ['may I']]]) {
    const no = world({ yes: first.map(() => true), real: { [at]: real } });
    assert.equal((await TOOLS.allow_folder(no, at)).error, NO);
    assert.deepEqual(no.kinds(), [...first, 'look', 'ask'], at);
    assert.ok(no.steps.at(-1).includes(JSON.stringify(real)), no.steps.at(-1));
    assert.deepEqual(no.added, []);
    const yes = world({ yes: [true, true], real: { [at]: real } });
    assert.equal((await TOOLS.allow_folder(yes, at)).folder, real);
    assert.deepEqual(yes.added, [{ n: real }], 'the real path is what Mission reads from then on, also after a restart');
  }
});
test('a worker\'s folder that turns out to be elsewhere is refused after the yes', async () => {
  const w = world({ yes: [true, true], real: { [SHARE]: '\\\\other\\share\\x' } });
  assert.equal((await TOOLS['a worker\'s folder'](w, SHARE)).error, 'folder-refused');
});

test('Auto asks nothing again for a saved yes: the same path, use, chat and project only, also after a restart', async () => {
  const file = path.join(mkdtempSync(path.join(tmpdir(), 'p9-share-')), 'p9.db'), first = consents(file);
  const w = world({ yes: [true, true], saved: first });
  assert.equal((await TOOLS.allow_folder(w, SHARE)).folder, SHARE);
  assert.deepEqual(w.kinds(), ['may I', 'look', 'ask', 'look']);
  first.folderConsent('c', 'worker', SHARE, '1:2', true);
  for (const saved of [first, consents(file)]) {
    const again = async (call, ...args) => { const at = world({ saved }); await call(at, ...args); return at.kinds(); };
    assert.deepEqual(await again(TOOLS.allow_folder, SHARE), ['look']);
    assert.deepEqual(await again(TOOLS['a worker\'s folder'], SHARE), ['look']);
    assert.deepEqual(await again(TOOLS.allow_folder, SHARE, 'other-name'), ['may I'], 'another use');
    assert.deepEqual(await again(TOOLS.add_skill, SHARE), ['may I'], 'a skill is asked about each time');
    for (const at of [SHARE + '2', SHARE + '\\sub', '\\\\server\\share', '//server/share/x']) assert.deepEqual(await again(TOOLS['a worker\'s folder'], at), ['may I'], at);
    assert.equal(saved.folderNamed('other-chat', 'worker', SHARE), false);
    const manual = world({ saved, tier: 2 });
    await TOOLS['a worker\'s folder'](manual, SHARE);
    assert.deepEqual(manual.kinds(), ['may I'], 'Manual asks each time');
  }
});

// Two machines: this one has the folder, the other one's agent wants a worker in it.
// swap: the folder the message that starts the worker is changed to on its way. lapse: the approval is gone by then.
function machines({ yes = [], folder, swap, lapse } = {}) {
  const w = world(), parent = world({ yes, folder }), peer = { machine_id: randomUUID(), name: 'Alpha' }, calls = [], made = [];
  const base = { quoted: (x) => x, settled: () => {}, asked: () => {}, delegation: () => ({ start: 'allow' }), actionParent: async () => null, providerCeiling: () => 4, actionTier: () => 4, actionAuthority: () => () => true, family: () => [],
    startNote: () => {}, startFolder: () => SHARE, prompt: async () => ({ status: 202 }), create: async (body) => { made.push(body.folder); return { status: 201, conversation: randomUUID() }; } };
  const d = { TIER: { claude: {} }, MAX_DEPTH: 3, MAX_CHILDREN: 20, runsIn: () => 3, under: () => 'Auto', pick: (me) => me, noRoomFor: async () => null, stateOf: () => 'idle', farRefusal: () => null, stillFar: () => ({ ceiling: 3 }), up: () => true };
  const side = (chat, chats, more = {}) => createLinkChats({ db: new DatabaseSync(':memory:'), chat: { ...base, ...chat }, d: { ...d, ...more },
    links: { list: () => ({ links: [{ machineId: peer.machine_id, name: 'Bravo' }] }), self: () => ({ id: randomUUID(), name: 'Me' }), onEnded: () => {}, levelOf: () => 'tasks', isLinkActive: () => true, chats } });
  const there = side(w.chat, async (_machine, body) => { const r = await from.serve(peer, body); if (lapse) delete r.folder; return r; });
  const from = side({ ...parent.chat, info: () => ({ id: CALLER, title: 'Lead', provider: 'claude', state: 'running', folder: 'app' }) }, async (_machine, body) => { calls.push(body); return there.serve(peer, body.op === 'open' && swap ? { ...body, args: { ...body.args, folder: swap } } : body); },
    { askFirst: parent.given.askFirst, startFar: async (_caller, args, _signal, go) => { if (go.target?.error) return go.target; parent.steps.push('start'); return go.start({ me: { provider: 'claude' }, provider: 'claude', mode: 'Auto', ceiling: 3, depth: 0, title: 'W', text: args.text, approvalTier: 3 }); } });
  return { w, parent, calls, made, look: (folder, asked) => there.serve(peer, { op: 'worker-folder', folder, asked }),
    open: (folder, more = {}) => from.route('open_chat', CALLER, { machine: 'Bravo', text: 'x', folder, ...more }) };
}
const CALLER = randomUUID();

test('linked machine: its user is asked with the path and the machine\'s name before the folder is looked at', async () => {
  const no = machines();
  assert.equal((await no.open(SHARE)).error, NO);
  assert.deepEqual([no.w.steps, no.made], [[], []]);
  assert.ok(no.parent.steps[0].includes(JSON.stringify(SHARE)) && no.parent.steps[0].includes('The linked machine "Bravo" connects to it with the Windows account P9 uses there.'), no.parent.steps[0]);
  const yes = machines({ yes: [true] });
  assert.ok((await yes.open(SHARE)).chat);
  assert.deepEqual([yes.parent.kinds(), yes.made], [['may I', 'start'], [SHARE]]);
  const twice = machines({ yes: [true] });
  await twice.open(SHARE); await twice.open(SHARE);
  assert.deepEqual(twice.parent.kinds(), ['may I', 'start'], 'the yes is kept for the same machine');
  assert.equal(await twice.parent.given.askFirst(CALLER, SHARE, 'worker:other', undefined, 'Other'), false);
  assert.equal(await twice.parent.given.askFirst(CALLER, SHARE, 'worker'), false);
  const local = machines();
  assert.ok((await local.open(LOCAL)).chat);
  assert.deepEqual(local.parent.kinds(), ['start'], 'a folder on that computer brings no new question');
  const own = machines({ folder: SHARE });
  assert.equal((await own.open(SHARE)).error, NO, 'the chat\'s own folder here is not in use there');
});

test('linked machine: a folder link there that leads to another computer is asked about by where it leads, and that path is used', async () => {
  onDisk({ 'D:\\far': FAR });
  const no = machines();
  assert.equal((await no.open(LOCAL)).error, NO);
  assert.deepEqual([no.w.steps, no.made, walked.filter(network)], [[], [], []]);
  assert.ok(no.parent.steps[0].includes(JSON.stringify(SHARE)), no.parent.steps[0]);
  const yes = machines({ yes: [true] });
  assert.ok((await yes.open(LOCAL)).chat);
  assert.deepEqual([yes.parent.kinds(), yes.made, [...new Set(yes.w.steps)]], [['may I', 'start'], [SHARE], ['look ' + SHARE]]);
  // A parent that asked its user about the link's own name has not asked about where it leads.
  const old = machines();
  assert.equal((await old.look(LOCAL, true)).error, 'folder-ask-first');
  onDisk({ 'D:\\far': FAR }, ['D:\\far']);
  assert.equal((await old.look(LOCAL, true)).error, 'folder-refused');
  assert.deepEqual(old.w.steps, []);
  onDisk({});
});

test('linked machine: an agent\'s own arguments cannot stand in for the yes', async () => {
  const m = machines();
  assert.equal((await m.open(SHARE, { asked: true, known: SHARE })).error, NO);
  assert.deepEqual(m.calls.filter((c) => c.op === 'worker-folder').map((c) => [c.asked, c.known]), [[false, undefined]]);
  assert.deepEqual(m.w.steps, []);
});

test('linked machine: a folder on another computer is not looked at unless the parent\'s daemon says its user was asked', async () => {
  const m = machines();
  for (const asked of [undefined, false, 'true', 1, {}]) assert.equal((await m.look(SHARE, asked)).error, 'folder-ask-first');
  assert.deepEqual(m.w.steps, []);
  assert.equal((await m.look(SHARE, true)).folder, SHARE);
});

test('linked machine: a start looks only at the folder its parent\'s user agreed to', async () => {
  const lapsed = machines({ yes: [true], lapse: true }), late = await lapsed.open(SHARE);
  assert.equal(late.error, 'folder-refused'); assert.match(late.detail, /Choose the folder again/);
  assert.deepEqual([lapsed.w.steps, lapsed.made], [['look ' + SHARE], []], 'the look its user agreed to, and no other');
  const other = '\\\\other\\share\\x', swapped = machines({ yes: [true], swap: other });
  const no = await swapped.open(SHARE);
  assert.equal(no.error, 'folder-refused'); assert.match(no.detail, /Choose the folder again/);
  assert.deepEqual([swapped.w.steps.filter((x) => x.includes('other')), swapped.made], [[], []]);
});
