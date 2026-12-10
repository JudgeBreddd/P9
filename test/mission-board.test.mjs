// #661: the space file's board (Bento's layouts). The checks in mission-fields.mjs and parseSpace, without a daemon;
// the save route and place_tile are in mcp.test.mjs ("#661 Bento board").
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { BOARD, BOARD_EXAMPLE, boardProblem, placeProblem } from '../apps/server/mission-fields.mjs';
import { parseSpace } from '../apps/server/mission.mjs';
import { boardOf, layoutsKey, wholeLayoutsKey, rowLayoutsKey, oldLayoutKey } from '../apps/web/src/k9/layout.mjs';
import * as views from '../apps/web/src/k9/views.mjs';
const { viewsKey } = views;
import { wsetKey } from '../apps/web/src/k9/settings.mjs';
import { createServer } from 'node:http';
import { createCommunity } from '../apps/server/community.mjs';
import { REPO } from '../apps/server/anymouse.mjs';

const one = (items, more = {}) => ({ active: 'Main', layouts: [{ name: 'Main', items, hidden: [], sections: [], ...more }] });

test('#661 board: a usable board passes, each wrong one is named in words', { timeout: 5000 }, () => {
  assert.equal(boardProblem(BOARD_EXAMPLE), undefined, 'the example describe_mission shows');
  assert.equal(boardProblem(one({})), undefined, 'an empty layout');
  assert.equal(boardProblem({ layouts: [{ name: 'Main', items: { 'p9:usage': { x: 0, y: 0, w: 24, h: 80 } } }] }), undefined, 'active, hidden and sections may be left out');
  for (const [board, words] of [
    [null, /board is an object/],
    [[], /board is an object/],
    [{ layouts: [] }, /1 to 20 layouts/],
    [{ layouts: Array.from({ length: BOARD.layouts + 1 }, (_, n) => ({ name: 'L' + n, items: {} })) }, /1 to 20 layouts/],
    [{ layouts: [{ name: '', items: {} }] }, /layout 1: name is 1 to 40/],
    [{ layouts: [{ name: 'A', items: {} }, { name: ' A ', items: {} }] }, /layout 2: another layout is already named A/],
    [{ layouts: [{ name: 'A', items: [] }] }, /items is an object/],
    [one({ 'p9:usage': { x: 20, y: 0, w: 8, h: 2 } }), /p9:usage: w is at least 1 and x \+ w at most 24/],
    [one({ 'p9:usage': { x: 0, y: 0, w: 4, h: 1.5 } }), /whole numbers/],
    [one({ 'p9:usage': { x: 0, y: 0, w: 4, h: 81 } }), /h is 1 to 80/],
    [one({ 'p9:usage': { x: 0, y: 2001, w: 4, h: 4 } }), /y is at most 2000/],
    [one({ 'p9:usage': { x: 0, y: 0, w: 4, h: 4, s: 'x1' } }), /s is a section id/],
    [one({ 'bad\nkey': { x: 0, y: 0, w: 4, h: 4 } }), /a tile key is 1 to 200/],
    [one({}, { hidden: 'p9:usage' }), /hidden is a list of tile keys/],
    [one({}, { sections: [{ id: 's1' }, { id: 's1' }] }), /each section has its own id/],
    [one({}, { sections: [{ id: 's1', folded: 'yes' }] }), /folded is true or false/],
    [{ ...one({}), active: 'School' }, /active names one of the layouts/],
  ]) assert.match(boardProblem(board) ?? 'passed', words, JSON.stringify(board));
  assert.equal(placeProblem({ x: 0, y: 0, w: 1, h: 1, s: 'main' }), undefined);
  assert.match(placeProblem('0,0,1,1'), /a place is an object/);
});

test('board views: a layout\'s optional views field is checked, Bento reads it by layout name and writes it back only where there are views', { timeout: 5000 }, () => {
  const v = { tiles: { 'p9:waiting': 'min' }, secs: { s1: 'exp' }, mins: { 'p9:waiting': { w: 10 } } };
  assert.equal(boardProblem(one({}, { views: v })), undefined);
  assert.equal(boardProblem(one({}, { views: {} })), undefined, 'every part is optional');
  for (const [bad, words] of [
    [[], /views is an object/],
    [{ tiles: {}, foo: {} }, /views holds only tiles, secs and mins, not foo/],
    [{ tiles: { 'p9:usage': 'big' } }, /views\.tiles maps a tile key to min, norm or exp/],
    [{ tiles: [] }, /views\.tiles is an object/],
    [{ secs: { x1: 'min' } }, /views\.secs maps a section id/],
    [{ mins: { 'p9:usage': { w: 25 } } }, /views\.mins maps a tile key to \{ w \}, w 1 to 24/],
    [{ mins: { 'p9:usage': 10 } }, /views\.mins/],
  ]) assert.match(boardProblem(one({}, { views: bad })) ?? 'passed', words, JSON.stringify(bad));
  // Bento: the file's views by layout name (spacing folded as Bento names layouts); unknown values dropped.
  const file = { active: 'Main', layouts: [{ name: ' Main ', items: {}, views: { ...v, tiles: { ...v.tiles, junk: 'huge' } } }, { name: 'School', items: {} }] };
  assert.deepEqual(views.boardViews(file), { Main: v });
  assert.equal(views.hasBoardViews(file), true);
  assert.equal(views.hasBoardViews(one({})), false, 'a board with no views field');
  // Written back: each layout with its own, none where it has none, so a board with no views is saved exactly as it was.
  const drawn = boardOf(one({ 'p9:usage': { x: 0, y: 0, w: 4, h: 4 } }));
  assert.deepEqual(views.withViews(drawn, {}), drawn);
  assert.deepEqual(views.withViews(drawn, { Main: { tiles: {}, secs: {}, mins: {} } }), drawn, 'empty views are no field');
  assert.deepEqual(views.withViews(drawn, { Main: { tiles: { 'p9:usage': 'exp' }, secs: {}, mins: {} } }).layouts[0].views, { tiles: { 'p9:usage': 'exp' } });
  assert.deepEqual(views.withViews({ ...drawn, layouts: [{ ...drawn.layouts[0], views: v }] }, {}), drawn, 'views dropped in Bento are dropped from the file');
  assert.deepEqual(views.withViews(drawn, {}, true).layouts[0].views, {}, 'a file that had views keeps an empty one when every view is cleared');
  assert.deepEqual(views.withViews(drawn, { Main: { tiles: { 'p9:usage': 'min' } } }, true).layouts[0].views, { tiles: { 'p9:usage': 'min' } }, 'no marker beside real views');
  assert.equal(boardProblem(views.withViews(drawn, views.boardViews(BOARD_EXAMPLE))), undefined, 'what Bento writes, the server takes');
});

test('#661 board: parseSpace keeps a usable board, names a bad one and still draws the sections', { timeout: 5000 }, () => {
  const sections = [{ id: 'ops', title: 'Ops', kind: 'links', items: [] }];
  assert.equal(parseSpace(JSON.stringify({ sections })).board, undefined, 'no board: as today');
  const good = parseSpace(JSON.stringify({ sections, board: BOARD_EXAMPLE }));
  assert.deepEqual([good.board, good.invalid.filter((entry) => /board/.test(entry.reason))], [BOARD_EXAMPLE, []]);
  const bad = parseSpace(JSON.stringify({ sections, board: one({ 'p9:usage': { x: 23, y: 0, w: 2, h: 2 } }) }));
  assert.equal(bad.board, undefined);
  assert.deepEqual(bad.invalid.find((entry) => entry.reason === 'malformed-board'),
    { kind: 'space', reason: 'malformed-board', detail: 'layout 1: p9:usage: w is at least 1 and x + w at most 24 (the board is 24 columns)' });
  assert.equal(parseSpace(JSON.stringify({ sections, board: null })).board, undefined, 'null is no board');
});

test('#661 board: every board the server lets in, Bento draws as it is', { timeout: 5000 }, () => {
  const drawn = boardOf(BOARD_EXAMPLE);
  assert.deepEqual(drawn.layouts.map((l) => l.name), ['Main', 'School']);
  assert.deepEqual(drawn.layouts[0].items['section:ops'], { x: 8, y: 0, w: 16, h: 6, s: 's1' });
  assert.deepEqual(drawn.layouts[0].hidden, ['p9:usage']);
  assert.equal(boardOf(null), null);
});

test('board: names that differ only in spacing are one name to the server and to Bento; a scratch space named main keeps its own browser keys', { timeout: 5000 }, () => {
  assert.match(boardProblem({ layouts: [{ name: 'Work  A', items: {} }, { name: 'Work A', items: {} }] }) ?? 'passed', /layout 2: another layout is already named Work A/);
  assert.equal(boardProblem({ active: 'Work   A', layouts: [{ name: 'Work A', items: {} }] }), undefined, 'active is read with the same spacing rule');
  assert.equal(boardOf({ active: 'Work  A', layouts: [{ name: 'Main', items: {} }, { name: 'Work A', items: {} }] }).active, 'Work A', 'Bento opens the layout the file names');
  for (const key of [layoutsKey, wholeLayoutsKey, rowLayoutsKey, oldLayoutKey, viewsKey, wsetKey]) {
    assert.equal(key(null), key(undefined));
    assert.match(key(null), /\.main$/, 'Main keeps the keys it always had');
    assert.notEqual(key('main'), key(null), 'a scratch space named main shares nothing with Main');
    assert.match(key('ops'), /\.ops$/, 'other spaces keep theirs');
  }
});

// A stand-in for GitHub (API and raw files on one loopback port): main's commit, the community/widgets folder list at a
// commit, and each widget's two files at that commit. gh.mode switches it to the rate limit or a 404.
async function fakeGitHub(t) {
  const gh = { commit: 'a'.repeat(40), tree: 'b'.repeat(40), mode: 'ok', seen: [] };
  const server = createServer((req, res) => {
    gh.seen.push(req.url);
    const send = (status, body, headers = {}) => { res.writeHead(status, headers); res.end(typeof body === 'string' ? body : JSON.stringify(body)); };
    if (gh.mode === 'limit') return send(403, { message: 'API rate limit exceeded' }, { 'x-ratelimit-remaining': '0', 'x-ratelimit-reset': '1900000000' });
    if (gh.mode === '404') return send(404, { message: 'Not Found' });
    if (gh.mode === 'raw' && req.url.endsWith('/card.html')) return send(500, 'no');
    if (gh.mode === 'big' && req.url.endsWith('/card.html')) return send(200, 'x'.repeat(200 * 1024 + 1));
    if (req.url === `/repos/${REPO}/git/ref/heads/main`) return send(200, { object: { sha: gh.commit } });
    if (req.url === `/repos/${REPO}/contents/community/widgets?ref=${gh.commit}`) return send(200, [{ name: 'README.md', type: 'file', sha: 'c'.repeat(40) }, { name: 'tide', type: 'dir', sha: gh.tree }]);
    if (req.url === `/${REPO}/${gh.commit}/community/widgets/tide/widget.json`) return send(200, JSON.stringify({ name: 'Tide', about: 'High and low tide today' }));
    if (req.url === `/${REPO}/${gh.commit}/community/widgets/tide/card.html`) return send(200, '<p>tide</p>');
    send(404, {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  t.after(() => server.close());
  gh.base = 'http://127.0.0.1:' + server.address().port;
  return gh;
}

test('community catalog: read from main only when asked, each widget pinned to the commit sha; rate limit, 404 and offline are named', { timeout: 10000 }, async (t) => {
  const gh = await fakeGitHub(t);
  let clock = 0;
  const read = createCommunity({ api: gh.base, raw: gh.base, now: () => clock });
  assert.equal(gh.seen.length, 0, 'nothing is fetched until the Add panel asks');
  const first = await read();
  assert.deepEqual(first, { status: 200, commit: gh.commit, widgets: [{ slug: 'tide', tree: gh.tree, json: '{"name":"Tide","about":"High and low tide today"}', html: '<p>tide</p>' }] });
  assert.ok(gh.seen.every((u) => !u.includes('/main/') && !u.endsWith('ref=main')), 'files are read at the commit sha, never at the branch: ' + gh.seen.join(' '));
  assert.equal(gh.seen.filter((u) => u.startsWith('/repos/')).length, 2, 'two API calls a read (60 an hour without a token)');
  const calls = gh.seen.length;
  clock += 60_000;
  assert.deepEqual(await read(), first, 'a good answer is kept a few minutes');
  assert.equal(gh.seen.length, calls, 'and costs no GitHub call');

  gh.mode = 'limit';
  assert.deepEqual(await createCommunity({ api: gh.base, raw: gh.base })(), { status: 503, error: 'rate-limit', reset: 1900000000 });
  gh.mode = '404';
  assert.deepEqual(await createCommunity({ api: gh.base, raw: gh.base })(), { status: 502, error: 'not-found' });
  const gone = createServer(); await new Promise((r) => gone.listen(0, '127.0.0.1', r));
  const dead = 'http://127.0.0.1:' + gone.address().port; await new Promise((r) => gone.close(r));
  assert.deepEqual(await createCommunity({ api: dead, raw: dead })(), { status: 503, error: 'offline' });
  gh.mode = 'ok'; gh.commit = 'd'.repeat(40); gh.tree = 'e'.repeat(40);
  clock += 10 * 60_000;
  const later = await read();
  assert.equal(later.commit, gh.commit, 'once the kept answer is old, main\'s new commit is read');
  assert.equal(later.widgets[0].tree, gh.tree);
});

test('community catalog: a widget that did not load is marked and the rest kept; a failure that may pass is read again after half a minute, a lasting one after the whole keep', { timeout: 10000 }, async (t) => {
  const gh = await fakeGitHub(t);
  let at = 0;
  const read = createCommunity({ api: gh.base, raw: gh.base, now: () => at });
  gh.mode = 'raw';
  assert.equal((await read()).widgets[0].error, 'its files did not load');
  gh.mode = 'ok';
  let calls = gh.seen.length;
  assert.equal((await read()).widgets[0].error, 'its files did not load', 'kept a moment: no GitHub call');
  assert.equal(gh.seen.length, calls);
  at = 30_001;
  assert.equal((await read()).widgets[0].html, '<p>tide</p>', 'read again after half a minute');
  const big = createCommunity({ api: gh.base, raw: gh.base, now: () => at });
  gh.mode = 'big'; at = 0;
  assert.equal((await big()).widgets[0].error, 'its files did not load');
  calls = gh.seen.length; at = 60_000;
  await big();
  assert.equal(gh.seen.length, calls, 'a file that is too big is not read again for the whole keep');
  at = 5 * 60_000 + 1;
  await big();
  assert.ok(gh.seen.length > calls);
});

test('board pins: an optional field of installed community widgets, checked like the rest of the board and kept by the space file', () => {
  const pin = { commit: 'a'.repeat(40), tree: 'b'.repeat(40), json: '{"name":"Tide"}', html: '<p>tide</p>' };
  assert.equal(boardProblem({ ...BOARD_EXAMPLE, pins: { tide: pin } }), undefined);
  assert.equal(boardProblem({ ...BOARD_EXAMPLE, pins: {} }), undefined, 'empty: every one was removed');
  for (const bad of [[], { 'Tide!': pin }, { tide: { ...pin, commit: 'main' } }, { tide: { ...pin, more: 1 } }, { tide: { ...pin, html: 'x'.repeat(200 * 1024 + 1) } }, { tide: { ...pin, json: 1 } }]) {
    assert.match(boardProblem({ ...BOARD_EXAMPLE, pins: bad }) ?? '', /^pins /, JSON.stringify(bad).slice(0, 80));
  }
  assert.deepEqual(parseSpace(JSON.stringify({ sections: [], board: { ...BOARD_EXAMPLE, pins: { tide: pin } } })).board.pins, { tide: pin });
  const big = Object.fromEntries(['a', 'b', 'c', 'd', 'e', 'f'].map((s) => [s, { ...pin, html: '"'.repeat(100 * 1024) }])); // each fine alone; escaped, past the cap together
  assert.match(boardProblem({ ...BOARD_EXAMPLE, pins: big }) ?? '', /^pins: .*too much for the space file; remove one first$/);
});
