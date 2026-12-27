import test from 'node:test';
import assert from 'node:assert/strict';
import * as folder from '../apps/desktop/dev-folder.mjs';
import { failedReply } from '../scripts/teh.mjs';

const { serverPath, folderError, trusted, setTrust } = folder;
// main's side of openFolder, faked: each call is logged in calls; replies come from the options.
function side({ server = null, workspace = '/w', picked = '/w', found = { status: 200, body: { root: '/x', inside: false } }, set = { status: 200, body: { root: '/x' } }, loose = false, trustAll = false, answer = { response: 1, checkboxChecked: false }, folder: open = null, platform = 'linux' } = {}) {
  const calls = [];
  const o = {
    server, failedReply, platform, sep: '/', folder: open,
    health: async () => (calls.push(['health']), workspace === null ? null : { workspace }),
    request: async (method, path, body) => { calls.push(['request', method, path, body]); if (body.check) { if (found instanceof Error) throw found; return found; } return body.path === null ? { status: 200, body: { root: null } } : set; },
    realpath: async p => p, pick: async options => (calls.push(['pick', options]), picked === null ? { canceled: true, filePaths: [] } : { canceled: false, filePaths: [picked] }),
    ask: async options => (calls.push(['ask', options]), answer), loose: async () => (calls.push(['loose']), loose), trustAll: async () => trustAll,
    trust: async on => calls.push(['trust', on]), setFolder: next => calls.push(['setFolder', next]), reopen: () => calls.push(['reopen']),
  };
  return { o, calls, kinds: () => calls.map(c => c[0]) };
}

// Dev Focus Open Folder in Server mode (threat model rows 41/50 adds): main asks for the server path instead of refusing, checks
// it with the server's rules, and every refusal names its own reason.
test('Dev Focus Open Folder in Server mode: a typed server path, the server\'s real path decides inside or outside, and the real reason on a refusal', { timeout: 10000 }, async () => {
  const open = (options, ...args) => { const fake = side({ server: 'srv', ...options }); return folder.openFolder?.(fake.o, args).then(reply => ({ reply, ...fake }), error => ({ reply: error, ...fake })); }; // a throw still leaves calls to check
  // No path yet: the page is asked for one (Server mode is not refused as daemon-unavailable); the open folder, else the workspace.
  assert.deepEqual((await open({})).reply, { pathNeeded: true, value: '/w' }, 'Server mode asks the page for the server path');
  assert.deepEqual((await open({ folder: { path: '/srv/o', outside: true } })).reply, { pathNeeded: true, value: '/srv/o' });
  // The typed path is checked with the server's rules before anything is asked of the daemon.
  let r = await open({}, 'srv/rel');
  assert.deepEqual(r.reply, { error: 'path-not-absolute', server: true });
  assert.deepEqual(r.kinds(), ['health']);
  // Inside or outside is the server's answer on the real path: a link in the workspace that points outside asks first.
  r = await open({ found: { status: 200, body: { workspace: '/srv/w', root: '/srv/w/sub' } } }, '/srv/w/x/../sub/');
  assert.deepEqual(r.calls[1], ['request', 'POST', '/dev/root', { path: '/srv/w/sub', check: true }], 'the normalised path, check only');
  assert.deepEqual(r.reply, { ok: true });
  assert.deepEqual(r.calls.slice(2), [['setFolder', { path: '/srv/w/sub', outside: false, tail: '/sub' }], ['reopen']], 'inside: no ask, no set');
  r = await open({ found: { status: 200, body: { workspace: '/srv/w', root: '/srv/data' } }, set: { status: 200, body: { root: '/srv/data' } } }, '/srv/w/link');
  assert.equal(r.calls.find(c => c[0] === 'ask')[1].message, 'Open /srv/data on srv?', 'the real path, on the server');
  assert.deepEqual(r.calls.at(-3), ['request', 'POST', '/dev/root', { path: '/srv/data' }]);
  // Each refusal keeps its own reason; an old server's request-refused reads as daemon-outdated; no reply is daemon-unavailable.
  for (const [found, error] of [[{ status: 404, body: { error: 'root-not-found' } }, 'root-not-found'], [{ status: 403, body: { error: 'root-refused' } }, 'root-refused'],
    [{ status: 400, body: { error: 'request-refused' } }, 'daemon-outdated'], [{ status: 500, body: {} }, 'daemon-unavailable'], [new Error('down'), 'daemon-unavailable']]) {
    r = await open({ found }, '/srv/x');
    assert.deepEqual(r.reply, { error, server: true }, error);
    assert.ok(!r.kinds().includes('setFolder') && !r.kinds().includes('reopen'), 'a refusal changes nothing');
  }
  assert.deepEqual((await open({ workspace: null }, '/srv/x')).reply, { error: 'daemon-unavailable', server: true }, 'no daemon');

  assert.deepEqual(serverPath('/srv/work/src/'), { real: '/srv/work/src' });
  assert.deepEqual(serverPath(' /srv/work '), { real: '/srv/work' });
  assert.deepEqual(serverPath('/srv/work/../other/./x'), { real: '/srv/other/x' });
  assert.equal(serverPath('/srv/work/src/../../../etc').real, '/etc');
  for (const bad of ['srv/work', 'C:\\work', '~/work']) assert.deepEqual(serverPath(bad), { error: 'path-not-absolute' });
  for (const bad of ['', '  ', null, 7, '/a\0b', '/' + 'a'.repeat(4096)]) assert.deepEqual(serverPath(bad), { error: 'request-refused' });

  const words = ['root-refused', 'root-not-found', 'path-not-absolute', 'request-refused', 'daemon-unavailable', 'daemon-outdated'].map(e => folderError(e, true));
  assert.equal(new Set(words).size, words.length, 'each reason has its own words');
  assert.match(folderError('root-not-found', true), /on the server/);
  assert.match(folderError('root-refused', true), /Choose a project folder or use Recovery/, 'the refusal offers an eligible folder');
  assert.match(folderError('daemon-unavailable', true), /server/);
  assert.doesNotMatch(folderError('daemon-unavailable', false), /server/);
  assert.match(folderError('inside-workspace', true), /\(inside-workspace\)/, 'an unknown reason is still named');
});

// v0.1.6 U2 (threat model row 41): outside the workspace, Unrestricted mode asks "Trust this folder?" with a "Don't ask again"
// box, kept as one global flag and honoured only while the mode is on; with it off, the old confirm, word for word.
test('Dev Focus owner confirmation preserves existing trust and asks explicitly for wide folders', { timeout: 10000 }, async () => {
  // The mode is the daemon's predicate: both switches off. Anything else, or no answer, is off and drops the flag (L4).
  for (const [lock, files, want] of [[false, false, true], [true, false, false], [false, true, false], [undefined, false, false]]) {
    const dropped = [];
    const loose = await folder.unrestricted?.(async p => ({ body: { on: p === '/agent-lock' ? lock : files } }), async () => dropped.push(true));
    assert.equal(loose, want, `lock ${lock}, files ${files}`);
    assert.deepEqual(dropped, want ? [] : [true], 'L4: the mode off drops the flag');
  }
  const gone = [];
  assert.equal(await folder.unrestricted?.(async () => { throw new Error('down'); }, async () => gone.push(true)), false, 'no daemon reads as off');
  assert.deepEqual(gone, [true]);
  // Outside the workspace on this computer: the mode decides which ask, and the flag skips it only while the mode is on.
  const open = (options) => { const fake = side({ picked: '/x', found: { status: 200, body: { root: '/x', inside: false } }, ...options }); return folder.openFolder?.(fake.o, []).then(reply => ({ reply, ...fake }), error => ({ reply: error, ...fake })); }; // a throw still leaves calls to check
  let r = await open({});
  const warning = r.calls.find(c => c[0] === 'ask')[1];
  assert.deepEqual([warning.type, warning.title, warning.message, warning.buttons, warning.defaultId, warning.checkboxLabel], ['warning', 'Open a folder outside the workspace?', 'Open /x on this computer?', ['Cancel', 'Open folder'], 0, undefined], 'mode off: the old confirm');
  assert.deepEqual(r.reply, { ok: true });
  assert.deepEqual(r.calls.slice(-3), [['request', 'POST', '/dev/root', { path: '/x' }], ['setFolder', { path: '/x', outside: true, tail: '' }], ['reopen']], 'the daemon\'s spelling of the root is kept');
  assert.ok(!r.kinds().includes('trust'));
  r = await open({ trustAll: true });
  assert.ok(!r.kinds().includes('ask'), 'the existing owner trust skips the question regardless of chat mode');
  assert.deepEqual(r.calls.find(c => c[0] === 'request' && !c[3].check)?.[3], { path: '/x', trusted: true });
  const wide = { status: 200, body: { root: '/', machine: 'example', wide: true, grant: 'preview' } };
  r = await open({ picked: '/', found: wide, set: { status: 200, body: { root: '/' } }, answer: { response: 2 } });
  const red = r.calls.find(c => c[0] === 'ask')[1];
  assert.deepEqual([red.type, red.message, red.buttons], ['error', 'Open all of / on example?', ['Cancel', 'Choose a folder instead', 'Open whole drive']]);
  assert.deepEqual(r.calls.find(c => c[0] === 'request' && !c[3].check)?.[3], { path: '/', grant: 'preview' });
  for (const loose of [false, true]) {
    r = await open({ loose, answer: { response: 0, checkboxChecked: true } });
    assert.deepEqual(r.reply, { ok: false }, 'Cancel');
    assert.ok(!['setFolder', 'reopen', 'trust'].some(k => r.kinds().includes(k)) && r.calls.every(c => c[0] !== 'request' || c[3].check), 'Cancel changes nothing, keeps nothing');
  }
  r = await open({ set: { status: 403, body: { error: 'root-refused' } } });
  assert.deepEqual(r.reply, { error: 'root-refused', server: false });
  assert.ok(!r.kinds().includes('setFolder'), 'a refused root is not opened');
  // A folder the daemon refuses (one holding the workspace) is refused before the question, with the daemon's reason.
  r = await open({ picked: '/', found: { status: 403, body: { error: 'root-refused' } } });
  assert.deepEqual(r.reply, { error: 'root-refused', server: false });
  assert.deepEqual(r.calls.find(c => c[0] === 'request'), ['request', 'POST', '/dev/root', { path: '/', check: true }]);
  assert.ok(!['ask', 'setFolder', 'reopen'].some(k => r.kinds().includes(k)), 'refused: no question, nothing opened');
  assert.deepEqual((await open({ found: new Error('down') })).reply, { error: 'daemon-unavailable', server: false }, 'no daemon: no question');
  // Inside: no ask; an open outside root is unset at the daemon first; the workspace itself is no folder at all.
  r = await open({ picked: '/w/src', folder: { path: '/x', outside: true } });
  assert.deepEqual(r.calls.slice(-3), [['request', 'POST', '/dev/root', { path: null }], ['setFolder', { path: '/w/src', outside: false, tail: '/src' }], ['reopen']]);
  assert.ok(!r.kinds().includes('loose'), 'inside never asks the mode');
  assert.ok(r.calls.every(c => c[0] !== 'request' || !c[3].check), 'inside: no daemon check');
  assert.deepEqual((await open({ picked: '/w' })).calls.slice(-2), [['setFolder', null], ['reopen']]);
  assert.deepEqual((await open({ picked: '/wider', found: { status: 200, body: { root: '/wider' } } })).calls.find(c => c[0] === 'ask')?.[1].message, 'Open /wider on this computer?', 'a sibling with the same prefix is outside');
  assert.equal((await open({ picked: '/W/Src', platform: 'win32' })).kinds().includes('ask'), false, 'Windows compares without case');
  assert.equal((await open({ picked: '/W/Src' })).kinds().includes('ask'), true, 'elsewhere case counts');
  r = await open({ picked: null });
  assert.deepEqual(r.reply, { ok: false }, 'the picker cancelled');
  assert.ok(!r.kinds().includes('setFolder') && !r.kinds().includes('reopen'));
  assert.equal((await open({ folder: { path: '/x/old' } })).calls.find(c => c[0] === 'pick')[1].defaultPath, '/x/old', 'the picker starts at the open folder');
  // L4: per place; mode off drops only that place; the old global flag trusts nowhere.
  let file = setTrust('', 'local', true);
  assert.deepEqual([trusted(file, 'local'), trusted(file, 'server-a')], [true, false]);
  file = setTrust(file, 'server-a', true);
  assert.equal(setTrust(file, 'server-a', true), null, 'no change, no write');
  file = setTrust(file, 'local', false);
  assert.deepEqual([trusted(file, 'local'), trusted(file, 'server-a')], [false, true]);
  assert.equal(trusted(JSON.stringify({ trustOutside: true }), 'local'), false);
  assert.equal(trusted('not json', 'local'), false);
  // U4: the chat folder picker: inside is relative; outside only for a new chat in the mode; Setup's picks never outside.
  const asked = [];
  const pickFolder = (real, setup, loose) => folder.chatFolder?.('/w', real, '/', setup, async () => (asked.push(real), loose));
  assert.equal(await pickFolder('/w', false, false), '');
  assert.equal(await pickFolder('/w/a/b', true, false), 'a/b');
  assert.equal(await pickFolder('/wider', false, false), null, 'a sibling with the same prefix is outside');
  assert.equal(await pickFolder('/x', false, true), '/x', 'U4: an outside chat folder in the mode');
  assert.equal(await pickFolder('/x', false, false), null, 'not without it');
  assert.equal(await pickFolder('/x', true, true), null, 'only for a new chat');
  assert.equal(await pickFolder(null, false, true), null, 'a folder gone since');
  assert.deepEqual(asked, ['/wider', '/x', '/x'], 'the mode is asked only for a new chat\'s outside folder');
  console.log('PASS Dev Focus: existing trust, wide-folder confirmation and private path refusals');
});

// With both restrictions on, a chat's folder outside the workspace is asked about once, after the daemon said P9 could use it.
test('a chat\'s folder outside the workspace: refused before the question, asked, Cancel changes nothing, the yes goes to the daemon', { timeout: 10000 }, async () => {
  const go = async ({ found = { status: 200, body: { folder: '/x', token: 'preview' } }, set = found, response = 1, loose = false, setup = false } = {}) => {
    const calls = [];
    const o = { failedReply, request: async (method, path, body) => { calls.push([method, path, body]); const r = body.check ? found : set; if (r instanceof Error) throw r; return r; }, ask: async options => (calls.push(['ask', options]), { response }) };
    return { got: await folder.chatFolder('/w', '/x', '/', setup, async () => loose, real => folder.allowFolder(o, real, 'c1')), calls };
  };
  const check = ['POST', '/chat-folder', { path: '/x', chat: 'c1', use: 'work', check: true }], refused = { status: 403, body: { error: 'root-refused' } };
  let r = await go();
  assert.equal(r.got, '/x');
  assert.deepEqual(r.calls.map(c => c[0] === 'ask' ? 'ask' : c), [check, 'ask', ['POST', '/chat-folder', { path: '/x', chat: 'c1', use: 'work', token: 'preview' }]]);
  const q = r.calls[1][1];
  assert.deepEqual([q.buttons, q.defaultId, q.cancelId], [['Cancel', 'Use this folder'], 0, 0], 'Enter and Escape are Cancel');
  assert.match(q.message, /\/x/); assert.match(q.detail, /this chat and copies/);
  const wide = { status: 200, body: { folder: '/', machine: 'example', token: 'preview', wide: true, wideKind: 'drive' } };
  r = await go({ found: wide, response: 2 });
  const red = r.calls[1][1];
  assert.deepEqual([red.message, red.buttons, red.defaultId], ['Open all of / on example?', ['Cancel', 'Choose a folder instead', 'Open whole drive'], 0]);
  assert.match(red.detail, /P9 can't stop its commands from reading or changing your keys and saved logins/);
  assert.equal(r.got, '/');
  r = await go({ found: wide, response: 1 });
  assert.equal(r.got, undefined);
  assert.equal(r.calls.length, 2, 'choosing another folder does not confirm the preview');
  r = await go({ response: 0 });
  assert.equal(r.got, undefined, 'Cancel is a cancelled pick, not a refusal'); assert.equal(r.calls.length, 2, 'nothing set');
  const gone = { status: 404, body: { error: 'root-not-found' } }, old = { status: 404, body: { error: 'not-found' } };
  for (const [found, got] of [[refused, null], [gone, null], [old, { failed: true }], [{ status: 503, body: {} }, { failed: true }], [new Error('down'), { failed: true }]]) {
    r = await go({ found }); assert.deepEqual(r.got, got, 'a refusal is null, a check that failed says so'); assert.deepEqual(r.calls, [check], 'no question for either');
  }
  assert.equal((await go({ set: { status: 200, body: { folder: '/y' } } })).got, null, 'the yes answered for another folder than the question named');
  assert.deepEqual((await go({ set: new Error('down') })).got, { failed: true });
  assert.equal((await go({ set: refused })).got, null, 'refused between the question and the yes');
  r = await go({ found: { status: 200, body: { folder: '/x', token: 'preview', wide: true, bypass: true } } });
  assert.equal(r.got, '/x');
  assert.ok(r.calls.every(c => c[0] === 'POST'), 'Bypass records the scoped folder without a warning');
  r = await go({ setup: true }); assert.deepEqual([r.got, r.calls], [null, []], 'Setup\'s picks stay inside');
});

// The project menu's Open in Dev Focus: a given folder in place of the picker or the typed path, with every other check the same;
// the folder already open opens nothing again.
test('Open in Dev Focus from the project menu: the chat\'s folder, no picker, the same checks', { timeout: 10000 }, async () => {
  const open = (options, given) => { const fake = side(options); return folder.openFolder(fake.o, [], given).then(reply => ({ reply, ...fake })); };
  let r = await open({}, '/w/src');
  assert.deepEqual(r.reply, { ok: true });
  assert.deepEqual(r.calls.slice(1), [['setFolder', { path: '/w/src', outside: false, tail: '/src' }], ['reopen']], 'inside: no picker, no ask');
  r = await open({ folder: { path: '/w/src', outside: false, tail: '/src' } }, '/w/src');
  assert.deepEqual([r.reply, r.kinds()], [{ ok: true }, ['health']], 'already open: nothing again');
  assert.deepEqual((await open({}, '/w')).kinds(), ['health'], 'the workspace while it is open: nothing again');
  r = await open({ folder: { path: '/x', outside: true } }, '/x');
  assert.deepEqual(r.kinds(), ['health'], 'the outside folder already open: no second ask');
  r = await open({}, '/x');
  assert.equal(r.calls.find(c => c[0] === 'ask')[1].message, 'Open /x on this computer?', 'outside still asks');
  assert.deepEqual(r.calls.slice(-2), [['setFolder', { path: '/x', outside: true, tail: '' }], ['reopen']]);
  r = await open({ answer: { response: 0 } }, '/x');
  assert.deepEqual(r.reply, { ok: false });
  assert.ok(!r.kinds().includes('setFolder'), 'Cancel keeps the open folder');
  r = await open({ server: 'srv', found: { status: 200, body: { workspace: '/srv/w', root: '/srv/w/app' } } }, '/srv/w/app');
  assert.deepEqual(r.calls[1], ['request', 'POST', '/dev/root', { path: '/srv/w/app', check: true }], 'Server mode: the server checks the given path');
  assert.deepEqual(r.calls.slice(2), [['setFolder', { path: '/srv/w/app', outside: false, tail: '/app' }], ['reopen']]);
  assert.deepEqual((await open({ server: 'srv' }, 'rel')).reply, { error: 'path-not-absolute', server: true });
  console.log('PASS Open in Dev Focus: the chat\'s folder with no picker, inside at once, outside asked, an open folder not reopened, Server mode checked on the server');
});
