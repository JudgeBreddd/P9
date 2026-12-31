// A folder an agent names on another computer, under Windows' path rules on any system: the user is asked before P9 looks at it.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { createHash, randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import { DatabaseSync } from 'node:sqlite';

registerHooks({ resolve(specifier, context, next) {
  return specifier === 'node:path' && /\/apps\/server\/(path-links|link-chats)\.mjs$/.test(context.parentURL ?? '')
    ? { url: 'data:text/javascript,' + encodeURIComponent('import p from "node:path"; export default p.win32;'), shortCircuit: true } : next(specifier, context);
} });
const { inReach } = await import('../apps/server/path-links.mjs');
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
    workspace, recovery: 'C:\\r', state: 'C:\\s', isGuarded: () => false, lockedName: () => false, rootRefused: async () => false, wideFolder: async () => false, inReach };
  given.askFirst = run(cut('mcp.mjs', 'const askFirst = async (', ';\n') + 'return askFirst;', given);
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
// swap: what the message that starts the worker is changed to on its way.
function machines({ yes = [], folder, swap } = {}) {
  const w = world(), parent = world({ yes, folder }), peer = { machine_id: randomUUID(), name: 'Alpha' }, calls = [], made = [];
  const base = { quoted: (x) => x, settled: () => {}, asked: () => {}, delegation: () => ({ start: 'allow' }), actionParent: async () => null, providerCeiling: () => 4, actionTier: () => 4, actionAuthority: () => () => true, family: () => [],
    startNote: () => {}, startFolder: () => SHARE, prompt: async () => ({ status: 202 }), create: async (body) => { made.push(body.folder); return { status: 201, conversation: randomUUID() }; } };
  const d = { TIER: { claude: {} }, MAX_DEPTH: 3, MAX_CHILDREN: 20, runsIn: () => 3, under: () => 'Auto', pick: (me) => me, noRoomFor: async () => null, stateOf: () => 'idle', farRefusal: () => null, stillFar: () => ({ ceiling: 3 }), up: () => true };
  const side = (chat, chats, more = {}) => createLinkChats({ db: new DatabaseSync(':memory:'), chat: { ...base, ...chat }, d: { ...d, ...more },
    links: { list: () => ({ links: [{ machineId: peer.machine_id, name: 'Bravo' }] }), self: () => ({ id: randomUUID(), name: 'Me' }), onEnded: () => {}, levelOf: () => 'tasks', isLinkActive: () => true, chats } });
  const there = side(w.chat, async (_machine, body) => from.serve(peer, body));
  const from = side({ ...parent.chat, info: () => ({ id: CALLER, title: 'Lead', provider: 'claude', state: 'running', folder: 'app' }) }, async (_machine, body) => { calls.push(body); return there.serve(peer, body.op === 'open' && swap ? { ...body, args: { ...body.args, folder: swap } } : body); },
    { askFirst: parent.given.askFirst, startFar: async (_caller, args, _signal, go) => { if (go.target?.error) return go.target; parent.steps.push('start'); return go.start({ me: { provider: 'claude' }, provider: 'claude', mode: 'Auto', ceiling: 3, depth: 0, title: 'W', text: args.text, approvalTier: 3 }); } });
  return { w, parent, calls, made, look: (folder, number, who = peer) => there.serve(who, { op: 'worker-folder', folder, number }), serve: (body) => there.serve(peer, body),
    open: (folder, more = {}) => from.route('open_chat', CALLER, { machine: 'Bravo', text: 'x', folder, ...more }) };
}
const CALLER = randomUUID();

test('linked machine: its user is asked with the path and the machine\'s name before the folder is looked at', async () => {
  const no = machines();
  assert.equal((await no.open(SHARE)).error, NO);
  assert.deepEqual([no.w.steps, no.made], [[], []]);
  assert.ok(no.parent.steps[0].includes(JSON.stringify(SHARE)) && no.parent.steps[0].includes('The linked machine "Bravo" connects to it'), no.parent.steps[0]);
  const yes = machines({ yes: [true] });
  assert.ok((await yes.open(SHARE)).chat);
  assert.deepEqual([yes.parent.kinds(), yes.made], [['may I', 'start'], [SHARE]]);
  const local = machines();
  assert.ok((await local.open(LOCAL)).chat);
  assert.deepEqual(local.parent.kinds(), ['start'], 'a folder on that computer brings no new question');
  const own = machines({ folder: SHARE });
  assert.equal((await own.open(SHARE)).error, NO, 'the chat\'s own folder here is not in use there');
});

test('linked machine: an agent\'s own arguments cannot stand in for the yes', async () => {
  const m = machines();
  assert.equal((await m.open(SHARE, { number: randomUUID(), asked: true })).error, NO);
  assert.deepEqual(m.calls.filter((c) => c.op === 'worker-folder').map((c) => [c.number, c.asked]), [[undefined, undefined]]);
  assert.deepEqual(m.w.steps, []);
});

test('linked machine: the number is good for one look, at the path it was given for, by the machine it was given to', async (t) => {
  const m = machines(), first = async (...args) => { const r = await m.look(...args); assert.equal(r.error, 'folder-ask-first'); return r.number; };
  for (const made of [randomUUID(), true, 'x', null]) await first(SHARE, made); // no question before it
  const number = await first(SHARE);
  for (const at of ['\\\\other\\share\\x', SHARE + '\\sub', '//server/share/x']) await first(at, number);
  await first(SHARE, number, { machine_id: randomUUID() });
  assert.deepEqual(m.w.steps, []);
  assert.equal((await m.look(SHARE, number)).folder, SHARE);
  m.w.steps.length = 0;
  await first(SHARE, number); // used once already
  const late = await first(SHARE), now = Date.now();
  t.mock.method(Date, 'now', () => now + 601_000);
  await first(SHARE, late); // 10 minutes later
  for (let i = 0, old = await first(SHARE); i < 101; i += 1) { await first(SHARE + i); if (i === 100) await first(SHARE, old); } // 100 are kept
  assert.deepEqual(m.w.steps, []);
});

test('linked machine: a start looks only at the folder its parent\'s user agreed to', async () => {
  const m = machines(), r = await m.serve({ op: 'open', chatSafety: 1, req: randomUUID(), parent: CALLER, ceiling: 3, tier: 3, depth: 1, me: { provider: 'claude' }, args: { text: 'x', mode: 'Auto', folder: SHARE } });
  assert.ok(r.error, 'nothing starts');
  assert.deepEqual([m.w.steps, m.made], [[], []]);
  const other = '\\\\other\\share\\x', swapped = machines({ yes: [true], swap: other });
  assert.ok((await swapped.open(SHARE)).error);
  assert.deepEqual([swapped.w.steps.filter((x) => x.includes('other')), swapped.made], [[], []]);
});
