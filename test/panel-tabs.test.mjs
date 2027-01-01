// The side panel's tabs without a window (apps/web/src/next/panel-tabs.mjs): one tab a thing, what comes to the front, and
// what is kept on the device.
import test from 'node:test';
import assert from 'node:assert/strict';

const box = new Map();
globalThis.localStorage = { getItem: (k) => box.get(k) ?? null, setItem: (k, v) => box.set(k, v) };
const load = (n) => import('../apps/web/src/next/panel-tabs.mjs?read=' + n); // a new window: read from the device again
const ids = (v) => v.tabs.map((t) => t.id);

test('side panel tabs: one tab a thing, an agent never takes the front, closing goes to the next one, and all of it is kept', async () => {
  const { panelTabs: p, refTab, fileTab, treeTab, artifactTab } = await load(1);
  p.show('a', refTab(12)); p.show('a', fileTab('src/a.ts')); p.show('a', refTab(12));
  assert.deepEqual([ids(p.of('a')), p.of('a').front], [['ref:12', 'file:src/a.ts'], 'ref:12'], 'opened again: gone to, not doubled');
  p.show('a', artifactTab({ title: 'Plan', src: 'x' }), true);
  assert.deepEqual([p.of('a').front, p.of('a').tabs[2].fresh], ['ref:12', true], 'opened by the agent: behind, with a dot');
  p.front('a', 'artifact:Plan');
  assert.equal(p.of('a').tabs[2].fresh, false, 'looked at: no dot');
  p.shut('a'); p.show('a', artifactTab({ title: 'Other' }), true);
  assert.deepEqual([p.of('a').front, p.of('a').open], ['artifact:Other', true], 'nothing was being read: it comes to the front');
  p.close('a', 'artifact:Other'); p.close('a', 'ref:12');
  assert.deepEqual([ids(p.of('a')), p.of('a').front], [['file:src/a.ts', 'artifact:Plan'], 'artifact:Plan'], 'the front stays, or goes to the one beside it');
  p.show('b', treeTab('src'));
  assert.ok(!box.get('p9-next-tabs').includes('"at"') && !box.get('p9-next-tabs').includes('fresh'), 'only the tabs are kept');
  const again = (await load(2)).panelTabs;
  assert.deepEqual([ids(again.of('a')), again.of('a').front, again.of('a').open], [['file:src/a.ts', 'artifact:Plan'], 'artifact:Plan', true]);
  assert.deepEqual(ids(again.of('b')), ['tree'], 'each chat its own');
  again.close('b', 'tree');
  assert.deepEqual([again.of('b').open, again.of('b').tabs.length], [false, 0], 'the last tab closed closes the panel');
});

test('side panel tabs: a moved file or folder takes its tabs along, and a replaced chat hands its tabs over', async () => {
  const { panelTabs: p, fileTab } = await load(3);
  p.show('m', fileTab('src/a.ts')); p.show('m', fileTab('src-old/b.ts')); p.show('m', fileTab('src/c.ts'));
  p.keep('m', 'file:src/c.ts').set('scroll:code', 40);
  p.fileMoved('src', 'lib');
  assert.deepEqual([ids(p.of('m')), p.of('m').front], [['file:lib/a.ts', 'file:src-old/b.ts', 'file:lib/c.ts'], 'file:lib/c.ts']);
  assert.equal(p.keep('m', 'file:lib/c.ts').get('scroll:code'), 40, 'its place comes along');
  p.show('far', fileTab('src/a.ts', 0, { on: 'x', name: 'Shelf' })); p.fileMoved('src', 'lib');
  assert.deepEqual(p.of('far').tabs.map((t) => [t.id, t.path]), [['file:x:src/a.ts', 'src/a.ts']], 'a linked machine\'s file of that name did not move');
  p.show('other', fileTab('src/a.ts', 0, { own: 'y', name: 'Desk' })); p.fileMoved('src', 'lib', 'x');
  assert.deepEqual([ids(p.of('other')), ids(p.of('far'))], [['file:src/a.ts'], ['file:x:lib/a.ts']], 'by the machine the tab names, whichever P9 the window is on');
  p.moveChat('m', 'n');
  assert.deepEqual([ids(p.of('m')), ids(p.of('n'))], [[], ['file:lib/a.ts', 'file:src-old/b.ts', 'file:lib/c.ts']]);
});

test('side panel tabs: what the device holds is checked: broken text, unknown kinds, and 30 chats at most', async () => {
  box.set('p9-next-tabs', '{oops');
  assert.deepEqual((await load(4)).panelTabs.of('a').tabs, []);
  box.set('p9-next-tabs', JSON.stringify([['a', { tabs: [{ id: 'x', kind: 'nope' }, { id: 'tree', kind: 'tree' }], front: 'x', open: true }], ['b', { tabs: 5 }], 7]));
  const { panelTabs: p, refTab } = await load(5);
  assert.deepEqual([ids(p.of('a')), p.of('a').front, p.of('b').tabs.length], [['tree'], 'tree', 0]);
  for (let i = 0; i < 40; i++) p.show('c' + i, refTab(i + 1));
  const rows = JSON.parse(box.get('p9-next-tabs'));
  assert.deepEqual([rows.length, rows[0][0], rows.at(-1)[0]], [30, 'c10', 'c39']);
});

test('side panel tabs: a preview tab keeps the machine it was opened on, and a chat on another machine is told by its machine', async () => {
  const { panelTabs: p, localTab, farMachine } = await load(20);
  p.show('m', localTab('http://localhost:3000/')); p.show('m', localTab('http://localhost:4000/')); const id = 'preview:http://localhost:3000/';
  p.openedOn('m', id, 'nas');
  assert.equal(p.of('m').front, 'preview:http://localhost:4000/', 'it takes no front');
  assert.deepEqual((await load(21)).panelTabs.of('m').tabs.map((t) => t.on), ['nas', undefined]);
  p.openedOn('m', 'preview:gone', 'nas'); assert.equal(p.of('m').tabs.length, 2);
  const list = [{ id: 'a', local: true }, { id: 'b', local: false }];
  assert.deepEqual([farMachine({}, undefined), farMachine({ machineId: 'a' }, list), farMachine({ machineId: 'b', machineName: 'NAS' }, list)], ['', '', 'NAS']);
  assert.deepEqual([farMachine({ machineId: 'c', machineName: 'Laptop' }, list), farMachine({ machineId: 'a' }, undefined)], ['Laptop', 'another machine'], 'not in the list: not taken as this one');
});

test('a kept file tab stays with its machine when the window comes back on another P9', async () => {
  const { tabHome, fileTab } = await load(20), desk = { on: '', name: 'Desk', own: 'desk' }, shelf = { on: '', name: 'Shelf', own: 'shelf' };
  const mine = fileTab('a.txt', 0, desk), far = fileTab('a.txt', 0, { on: 'shelf', name: 'Shelf' });
  assert.equal(tabHome(mine, { home: desk, own: desk }), desk);
  assert.deepEqual(tabHome(mine, { home: shelf, own: shelf }), { on: 'desk', name: 'Desk' }, 'never the other P9\'s own copy');
  assert.equal(tabHome(mine, { home: { on: '' }, own: { on: '' } }), null, 'not read before this window\'s machine is known');
  assert.deepEqual(tabHome(far, { home: desk, own: desk }), { on: 'shelf', name: 'Shelf' });
  assert.equal(tabHome(far, { home: shelf, own: shelf }), shelf, 'the window is on that machine now');
  const old = { id: 'file:a.txt', kind: 'file', path: 'a.txt' }, home = { on: 'shelf', name: 'Shelf' };
  assert.deepEqual([tabHome(old, { home, own: desk }), tabHome(old, { home, own: desk }, true)], [home, desk], 'from before: the chat\'s, or this window\'s with text typed in it');
});

test('a file tab kept before its machine was known opens nothing on a machine that is', async () => {
  const one = await load(21); one.panelTabs.show('u', one.fileTab('a.txt'));
  const { panelTabs, tabHome, fileHome } = await load(22), [tab] = panelTabs.of('u').tabs, own = { on: '', own: 'desk' };
  assert.equal(tabHome(tab, { home: own, own }), null);
  assert.deepEqual(tabHome(tab, { home: { on: '' }, own: { on: '' } }), { on: '' }, 'a P9 that never says its id: as before');
  const asking = fileHome({}, [{ id: 'local', local: true, name: 'This computer', status: 'connecting' }]), silent = fileHome({}, [{ id: 'local', local: true, name: 'This computer', status: 'connected' }]);
  assert.equal(tabHome(tab, { home: asking, own: asking }), null, 'this P9 has not answered yet');
  assert.equal(tabHome(tab, { home: silent, own: silent }), silent);
});

test('once this window\'s machine is known, its open file tabs name it and another machine\'s get their own id', async () => {
  const one = await load(24), desk = { on: '', name: 'Desk', own: 'desk' }, shelf = { on: '', name: 'Shelf', own: 'shelf' };
  one.panelTabs.show('s', one.fileTab('a.txt', 0, desk)); one.panelTabs.show('s', one.fileTab('c.txt', 0, { on: 'shelf', name: 'Shelf' }));
  one.panelTabs.show('t', one.fileTab('d.txt', 0, shelf)); one.panelTabs.show('t', one.fileTab('d.txt', 0, { on: 'desk', name: 'Desk' }));
  const { panelTabs, fileTab, tabHome } = await load(25); // the window is on the shelf now
  panelTabs.show('s', fileTab('b.txt')); // opened before the shelf said its id
  panelTabs.ownRead('shelf', 'Shelf');
  assert.deepEqual(panelTabs.of('s').tabs.map((t) => [t.id, t.on, t.own]), [['file:desk:a.txt', 'desk', undefined], ['file:c.txt', '', 'shelf'], ['file:b.txt', '', 'shelf']]);
  assert.equal(panelTabs.of('s').front, 'file:b.txt');
  panelTabs.show('s', fileTab('a.txt', 0, shelf));
  assert.deepEqual(ids(panelTabs.of('s')), ['file:desk:a.txt', 'file:c.txt', 'file:b.txt', 'file:a.txt'], 'the same path on both machines: two tabs');
  const other = await load(26); other.panelTabs.show('t', other.fileTab('e.txt', 0, shelf)); panelTabs.ownRead('shelf', 'Shelf');
  assert.equal((await load(27)).panelTabs.of('t').tabs.length, 3, 'nothing to change: another window\'s tabs are not written over');
  assert.deepEqual(tabHome(panelTabs.of('s').tabs[0], { home: shelf, own: shelf }), { on: 'desk', name: 'Desk' });
});

test('a kept draft goes back to the file it was typed in, on whichever P9 the window is', async () => {
  const { draftAt } = await load(23);
  assert.equal(draftAt('\0a.txt', 'desk', 'desk'), '\0a.txt');
  assert.equal(draftAt('\0a.txt', 'desk', 'shelf'), 'far:desk\0a.txt');
  assert.equal(draftAt('far:shelf\0a.txt', 'desk', 'shelf'), '\0a.txt');
  assert.equal(draftAt('far:shelf\0a.txt', 'desk', 'desk'), 'far:shelf\0a.txt');
  assert.equal(draftAt(draftAt('/srv/x\0a.txt', 'desk', 'shelf'), 'shelf', 'desk'), '/srv/x\0a.txt', 'there and back');
  assert.equal(draftAt('\0a.txt', 'desk', undefined), null, 'waits');
  assert.equal(draftAt('\0a.txt', undefined, 'desk'), '\0a.txt', 'kept before drafts had a machine');
});

test('a file opened through the question about another computer keeps that mark, and waits only until it is opened again', async () => {
  const SHARE = '\\\\server\\share\\x.txt', desk = { on: '', name: 'Desk', own: 'desk' }, one = await load(30), id = 'file:' + SHARE;
  const mark = (p, chat) => p.of(chat).tabs.filter((t) => t.path === SHARE).map((t) => [t.share, !!t.at]);
  one.panelTabs.show('q', one.fileTab(SHARE, undefined, desk, 'server'));
  one.panelTabs.show('drive', one.fileTab(SHARE, undefined, desk)); // through a drive letter: no question, no mark
  assert.deepEqual([mark(one.panelTabs, 'q'), mark(one.panelTabs, 'drive')], [[['server', true]], [[undefined, false]]]);
  const { panelTabs: p, fileTab } = await load(31);
  assert.deepEqual([mark(p, 'q'), mark(p, 'drive')], [[['server', false]], [[undefined, false]]], 'after a reload');
  p.show('q', fileTab(SHARE, undefined, desk), true); p.front('q', id); p.shut('q'); p.shut('q', true);
  assert.deepEqual(mark(p, 'q'), [['server', false]], 'neither an agent nor coming to the front opens it');
  p.moveChat('q', 'r'); p.ownRead('shelf', 'Shelf'); p.ownRead('desk', 'Desk'); p.fileMoved('docs', 'papers', 'desk');
  assert.deepEqual(mark(p, 'r'), [['server', false]], 'another chat, another P9 and back, a moved folder');
  p.show('r', fileTab(SHARE, undefined, desk));
  assert.deepEqual(mark(p, 'r'), [['server', true]], 'opened again through a drive letter: open, and the mark stays');
  assert.deepEqual(mark((await load(32)).panelTabs, 'r'), [['server', false]]);
  p.show('drive', fileTab(SHARE, 3, desk, 'server'));
  assert.deepEqual(mark(p, 'drive'), [['server', true]], 'opened through the question later: marked from then on');
  // Two tabs that turn out to be one file: the mark of either stays.
  p.show('two', fileTab(SHARE, undefined, desk)); p.show('two', fileTab(SHARE, undefined, { on: 'desk', name: 'Desk' }, 'server'));
  p.ownRead('desk', 'Desk');
  assert.deepEqual(mark(p, 'two').map(([share]) => share), ['server']);
});
