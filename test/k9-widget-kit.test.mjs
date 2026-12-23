// The widget style kit: every card frame gets the page's theme colours and the ready parts, the agent's prompt names
// them, and the community widgets pass the widget checks (no fixed colours). And the asks capability: widget.json's
// "uses", the Add panel's line, the Asks a widget gets as its data, and p9answer taken only from a widget that uses asks.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';
import { frameCard, frameWithData } from '../apps/web/src/k9/widgets/card.mjs';
import { parseWidget, loadFolders } from '../apps/web/src/k9/folder.mjs';
import { withSettings } from '../apps/web/src/k9/settings.mjs';
import { omakasePrompt } from '../apps/web/src/k9/omakase.mjs';
import { kitCss } from '../apps/web/src/k9/kit.mjs';
import { md } from '../apps/web/src/helpers.mjs';
import { INSTRUCTIONS } from '../apps/server/mcp.mjs';
import { cardNotes, needsOf, ASKS_LINE, shareDraft } from '../apps/web/src/k9/ekiben.mjs';
import { mountCard } from '../apps/web/src/artifact-frame.mjs';

// A card frame on a fake page (Bento's frameCard, or with mission Mission's mountCard): returns every message the frame
// is sent once it says ready, and, with switchTo, after the page switches to those theme values (with early, before the
// frame is ready to draw). kit and onState go to mountCard.
async function drawn(html, theme, switchTo, mission, { early = false, kit, onState } = {}) {
  const sent = [], heard = [], win = { postMessage: (m) => sent.push(m) };
  const frame = { setAttribute() {}, addEventListener() {}, contentWindow: win, isConnected: true };
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, add: globalThis.addEventListener, remove: globalThis.removeEventListener, mo: globalThis.MutationObserver };
  let changed = () => {};
  globalThis.MutationObserver = class { constructor(fn) { changed = fn; } observe() {} disconnect() { changed = () => {}; } };
  globalThis.document = { createElement: () => frame, documentElement: { classList: { contains: () => true } } };
  globalThis.getComputedStyle = () => ({ getPropertyValue: (v) => theme[v] ?? '' });
  globalThis.addEventListener = (type, fn) => heard.push(fn);
  globalThis.removeEventListener = () => {};
  try {
    const box = { replaceChildren() {}, append() {} };
    const card = mission ? mountCard(box, 'Agent widget', html, { page: 'p9://frame/', kit, onState }) && null : frameCard(box, { page: 'p9://frame/', title: 'Agent widget', html });
    if (early) { await new Promise((r) => setTimeout(r, 0)); Object.assign(theme, switchTo); changed(); }
    heard.forEach((fn) => fn({ source: win, origin: 'null', data: { p9: 'frame', kind: 'ready' } }));
    await new Promise((r) => setTimeout(r, 0)); // mountFrame renders once its (no) runtimes are loaded
    if (switchTo && !early) { Object.assign(theme, switchTo); changed(); }
    card?.dispose();
  } finally {
    frame.isConnected = false; // the card is gone: the next frame followed drops it
    globalThis.document = saved.document; globalThis.getComputedStyle = saved.getComputedStyle; globalThis.addEventListener = saved.add;
    globalThis.removeEventListener = saved.remove; globalThis.MutationObserver = saved.mo;
  }
  return sent;
}

test('an agent-made widget\'s frame gets the theme colours and the ready parts', async () => {
  const sent = await drawn('<!doctype html><span class="p9-badge is-good">ok</span>',
    { '--success': 'oklch(0.74 0.16 152)', '--foreground': ' #f2f4f8 ', '--border': 'red;}body{display:none' }, { '--foreground': '#101418' });
  const html = sent.find((m) => m.p9 === 'render')?.html ?? '';
  assert.match(html, /color-scheme:dark !important/, 'the theme picks light or dark, over a card\'s own light dark');
  assert.match(html, /--p9-good:oklch\(0\.74 0\.16 152\)/);
  assert.match(html, /--p9-text:#f2f4f8[;}]/);
  assert.match(html, /--p9-line:color-mix\(in oklab, CanvasText 15%, transparent\)/, 'a value that could end the rule is not copied');
  assert.match(html, /--p9-muted:GrayText/, 'a variable the page lacks falls back to a system colour');
  for (const part of ['p9-row', 'p9-stat', 'p9-bar', 'p9-dot', 'p9-list', 'p9-badge']) assert.ok(html.includes(`.${part}`), part);
  assert.match(sent.find((m) => m.p9 === 'theme')?.css ?? '', /--p9-text:#101418[;}]/, 'a theme switch sends the frame its new colours');
  assert.match((await drawn('<p>ok</p>', { '--ok': 'oklch(0.75 0.14 165)', '--warn': 'oklch(0.62 0.12 55)' }))[0]?.html ?? '', /--p9-good:oklch\(0\.75 0\.14 165\);--p9-warn:oklch\(0\.62 0\.12 55\)/, 'the themes\' own status colours, not a plain fallback');
  const mission = await drawn('<div class="p9-bar"><i></i></div>', { '--foreground': '#f2f4f8' }, { '--foreground': '#101418' }, true);
  assert.match(mission.find((m) => m.p9 === 'render')?.html ?? '', /<style data-p9-kit>:where\(:root\)\{color-scheme:dark !important;[^<]*--p9-text:#f2f4f8;[^<]*\.p9-bar/, 'a Mission card gets the same kit');
  assert.match(mission.find((m) => m.p9 === 'theme')?.css ?? '', /--p9-text:#101418[;}]/, 'and re-themes on a switch');
});

test('the build-with-an-agent prompt names the kit', () => {
  const p = omakasePrompt('my open pull requests');
  assert.match(p, /var\(--p9-text\)/);
  assert.match(p, /\.p9-badge/);
  assert.match(p, /no colour of your own/);
});

test('the widget checks flag fixed colours, and every community widget passes them', () => {
  assert.equal(cardNotes('<style>b{color:#ff0000}</style>').length, 1);
  assert.equal(cardNotes('<style>b{background:rgb(1 2 3)}</style>').length, 1);
  assert.deepEqual(cardNotes('<style>#face{color:var(--p9-text)}</style><b id="face"></b>'), []);
  assert.deepEqual(cardNotes('<style>p:not(#bad), h1, #face span{color:var(--p9-text)}</style>'), [], 'an id selector is not a colour');
  // A colour word inside a file name, a variable's name or the card's own text is not a colour the card writes.
  assert.deepEqual(cardNotes('<style>b{background:url(gold.png);color:var(--brand-red)}</style><p>Set color: red in the settings.</p>'), []);
  assert.equal(cardNotes('<b style="color: red">x</b>').length, 1, 'a colour name the card writes still counts');
  assert.equal(cardNotes('<svg><path fill="#e11" d="M0 0h4v4z"/></svg>').length, 1, 'an SVG fill="" writes a colour too');
  assert.equal(cardNotes('<svg><stop stop-color="crimson"/><path stroke="rgb(1 2 3)"/></svg>').length, 1);
  assert.deepEqual(cardNotes('<svg><path fill="currentColor" stroke="none"/><path fill="url(#red)" data-fill="#e11"/></svg>'), [], 'currentColor, none and a gradient follow the theme');
  const dir = path.join(root, 'community/widgets');
  for (const w of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    assert.deepEqual(cardNotes(readFileSync(path.join(dir, w.name, 'card.html'), 'utf8')), [], w.name);
  }
});

test('every name on the built-in widget list has its folder, with widget.json and card.html', () => {
  const dir = path.join(root, 'community/widgets'), list = JSON.parse(readFileSync(path.join(dir, 'built-in.json'), 'utf8'));
  assert.ok(Array.isArray(list) && list.length > 0, 'a list of names');
  const missing = list.filter((s) => !['widget.json', 'card.html'].every((f) => { try { return readFileSync(path.join(dir, s, f), 'utf8').length > 0; } catch { return false; } }));
  assert.deepEqual(missing, [], 'on the list but without a widget.json and card.html');
});

test('the widget checks read SVG colour attributes in tags only, quoted or not, comments out, script strings in', () => {
  assert.equal(cardNotes('<svg><circle fill=crimson r="2"/></svg>').length, 1, 'an unquoted fill=crimson writes a colour');
  assert.equal(cardNotes('<svg><circle fill="red" r="2"/></svg>').length, 1, 'a quoted fill="red" still does');
  assert.deepEqual(cardNotes('<script>let color = "red"; const fill="blue";</script>'), [], 'a colour word in a script body is no attribute');
  assert.equal(cardNotes('<script>el.innerHTML = \'<circle fill="red"/>\'</script>').length, 1, 'SVG a script builds as a string is a tag too');
  assert.equal(cardNotes('<svg><path title="a>b" fill="red"/></svg>').length, 1, 'a > inside a quoted value does not end the tag');
  assert.deepEqual(cardNotes('<!-- <circle fill="red"> -->'), [], 'a tag in a comment draws nothing');
  assert.equal(cardNotes('<b style=color:red>x</b>').length, 1, 'an unquoted style= writes a colour');
  assert.deepEqual(cardNotes('<script>const style = "color: red";</script>'), [], 'a style word in a script body is no attribute');
});

test('one theme observer serves every card frame, and a frame gone from the page is dropped without its stop', async () => {
  const { kitFollow } = await import('../apps/web/src/k9/kit.mjs');
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, mo: globalThis.MutationObserver };
  let made = 0, changed = () => {};
  globalThis.MutationObserver = class { constructor(fn) { made++; changed = fn; } observe() {} disconnect() {} };
  globalThis.document = { documentElement: { classList: { contains: () => false } } };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  const frame = () => { const f = { isConnected: true, got: [], contentWindow: { postMessage: (m) => f.got.push(m) } }; return f; };
  try {
    const a = frame(), b = frame(), c = frame();
    const stops = [kitFollow(a), kitFollow(b)];
    b.isConnected = false; // a Mission card frame taken out of the page: Mission never calls its stop
    stops.push(kitFollow(c));
    changed();
    assert.equal(made, 1, 'one observer for all three frames');
    assert.deepEqual([a.got.length, b.got.length, c.got.length], [1, 0, 1], 'the switch reaches the frames in the page only');
    const d = frame(); d.isConnected = false; // followed before its box is in the page
    stops.push(kitFollow(d), kitFollow(frame()));
    d.isConnected = true;
    changed();
    assert.equal(d.got.length, 1, 'a frame followed before it was attached still hears the switch');
    for (const stop of stops) stop();
  } finally {
    globalThis.document = saved.document; globalThis.getComputedStyle = saved.getComputedStyle; globalThis.MutationObserver = saved.mo;
  }
});

test('a pop-up opening is no theme switch: a frame followed before its box is in the page still hears the next real switch', async () => {
  const { kitFollow } = await import('../apps/web/src/k9/kit.mjs');
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, mo: globalThis.MutationObserver };
  let dark = false, changed = () => {};
  globalThis.MutationObserver = class { constructor(fn) { changed = fn; } observe() {} disconnect() {} };
  globalThis.document = { documentElement: { dataset: {}, classList: { contains: (c) => c === 'dark' && dark } } };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  try {
    const f = { isConnected: false, got: [], contentWindow: { postMessage: (m) => f.got.push(m) } };
    const stop = kitFollow(f);
    changed(); // another class on html (a modal opening) while the card's box is not attached yet
    f.isConnected = true;
    dark = true; changed();
    assert.equal(f.got.filter((m) => m.p9 === 'theme').length, 2, 'it stays followed and gets the real switch');
    stop();
  } finally {
    globalThis.document = saved.document; globalThis.getComputedStyle = saved.getComputedStyle; globalThis.MutationObserver = saved.mo;
  }
});

test('AMOLED set as a bare attribute is a theme switch: a frame never in the page is dropped on it', async () => {
  const { kitFollow } = await import('../apps/web/src/k9/kit.mjs');
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, mo: globalThis.MutationObserver };
  let amoled = false, changed = () => {};
  globalThis.MutationObserver = class { constructor(fn) { changed = fn; } observe() {} disconnect() {} };
  globalThis.document = { documentElement: { dataset: {}, hasAttribute: (a) => a === 'data-amoled' && amoled, classList: { contains: () => true } } };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  try {
    const f = { isConnected: false, got: [], contentWindow: { postMessage: (m) => f.got.push(m) } };
    const stop = kitFollow(f); // never in the page: a real switch drops it, as it does for dark
    amoled = true; globalThis.document.documentElement.dataset = { amoled: '' }; changed();
    assert.equal(f.got.length, 0, 'turning AMOLED on counts as a switch');
    stop();
  } finally {
    globalThis.document = saved.document; globalThis.getComputedStyle = saved.getComputedStyle; globalThis.MutationObserver = saved.mo;
  }
});

test('a card frame already taken out when it is followed does not keep the theme observer alive', async () => {
  const { kitFollow } = await import('../apps/web/src/k9/kit.mjs');
  const saved = { document: globalThis.document, getComputedStyle: globalThis.getComputedStyle, mo: globalThis.MutationObserver };
  let live = 0, dark = false, changed = () => {};
  globalThis.MutationObserver = class { constructor(fn) { live++; changed = fn; } observe() {} disconnect() { live--; } };
  globalThis.document = { documentElement: { classList: { contains: (c) => c === 'dark' && dark } } };
  globalThis.getComputedStyle = () => ({ getPropertyValue: () => '' });
  try {
    const gone = { isConnected: false, got: [], contentWindow: { postMessage: (m) => gone.got.push(m) } };
    kitFollow(gone); // its card was replaced before this ran: nobody calls its stop
    dark = true; changed(); // the next theme switch
    assert.equal(gone.got.length, 0, 'it hears nothing');
    assert.equal(live, 0, 'and the observer is let go with no frame left in the page');
  } finally {
    globalThis.document = saved.document; globalThis.getComputedStyle = saved.getComputedStyle; globalThis.MutationObserver = saved.mo;
  }
});

test('the community line when GitHub is out of reach says what the Add panel still lists', async () => {
  const { catalogProblem } = await import('../apps/web/src/k9/catalog.mjs');
  assert.equal(catalogProblem({ error: 'offline' }), 'P9 could not reach GitHub, so only the widgets that come with P9 are listed. Widgets you added keep working.');
});

test('a theme switch between mounting a Mission card and its first draw is in the first draw', async () => {
  const sent = await drawn('<p>ok</p>', { '--foreground': '#f2f4f8' }, { '--foreground': '#101418' }, true, { early: true });
  assert.match(sent.find((m) => m.p9 === 'render')?.html ?? '', /--p9-text:#101418[;}]/, 'the new colours, not the ones from when the card was mounted');
});

test('a Mission card whose style kit does not load stops with an error, as a card whose runtime does not load', async () => {
  const states = [];
  const sent = await drawn('<p>ok</p>', {}, null, true, { kit: Promise.reject(new Error('Failed to fetch dynamically imported module')), onState: (kind, text) => states.push([kind, text]) });
  assert.equal(sent.some((m) => m.p9 === 'render'), false, 'nothing is drawn');
  assert.deepEqual(states, [['error', 'The style kit did not load']], 'the card says why instead of staying blank');
});

test('the widget colour check also finds a colour a script sets, #hex or a name, and colour names in CSS', () => {
  for (const html of ['<style>b{color:red}</style>', '<p style="border:1px solid tomato">x</p>', '<script>el.style.color = "#ff0000"</script>',
    "<script>ctx.strokeStyle = '1px solid #333'</script>", "<script>el.style.background = 'navy'</script>", "<script>el.style.setProperty('color', 'teal')</script>", "<script>el.style.color = 'red'</script >"]) assert.equal(cardNotes(html).length, 1, html);
  for (const html of ["<script>document.querySelector('#bad').hidden = true</script>", '<a href="#add">add</a>', '<style>p{white-space:nowrap;color:GrayText}</style>',
    "<script>a.href = '#add'; if (location.hash === '#face') b.classList.add('red'); el.style.display = 'block'</script>",
    '<style>i{color:Canvas;background:transparent;border-color:currentColor}</style>']) assert.deepEqual(cardNotes(html), [], html);
});

test('widget.json uses: only asks is allowed, anything else is refused by name, and asks cannot come with data', () => {
  const ok = parseWidget({ name: 'Asks inbox', about: 'Questions your agents asked you', uses: ['asks', 'asks'] }, '<p>x</p>');
  assert.deepEqual(ok.widget?.uses, ['asks']);
  assert.equal(parseWidget({ name: 'Plain', about: 'No asks' }, '<p>x</p>').widget.uses, undefined, 'a widget without uses has none');
  assert.match(parseWidget({ name: 'Mail', about: 'x', uses: ['asks', 'mail'] }, '<p>x</p>').error, /can only list "asks", not "mail"/);
  assert.match(parseWidget({ name: 'Mail', about: 'x', uses: 'asks' }, '<p>x</p>').error, /"uses" in widget\.json must be a list/);
  assert.match(parseWidget({ name: 'Both', about: 'x', uses: ['asks'], data: 'pulse' }, '<p>x</p>').error, /cannot also name "data"/);
  const [inst] = loadFolders([{ from: 'asks-inbox', json: { name: 'Asks inbox', about: 'x', uses: ['asks'] }, html: '<p>x</p>', group: 'ekiben' }]).ok;
  assert.deepEqual(inst.uses, ['asks']);
  assert.deepEqual(JSON.parse(shareDraft({ ...inst, html: '<p>x</p>' }).files['widget.json']).uses, ['asks'], 'Share to Ekiben keeps it');
  assert.deepEqual(cardNotes('<button onclick="window.p9answer(a, b)">Yes</button>'), [], 'p9answer is not flagged as reaching for the page');
});

test('the Add panel says a widget can read and answer your Asks before it is added', () => {
  const [inst] = loadFolders([{ from: 'asks-inbox', json: { name: 'Asks inbox', about: 'x', uses: ['asks'] }, html: '<p>x</p>', group: 'ekiben' }]).ok;
  assert.equal(needsOf({ ...inst, type: 'folder' }), ASKS_LINE);
  assert.equal(ASKS_LINE, 'Can read and answer your Asks');
  assert.equal(needsOf({ ...inst, type: 'folder', group: 'tezukuri', hand: true }), ASKS_LINE, 'one you or an agent made says it too');
  assert.equal(needsOf({ type: 'folder', group: 'ekiben', settings: [{ label: 'Focus' }] }), 'Settings: Focus', 'a plain widget does not');
});

// A widget folder's frame on a fake page: every message posted to the frame, the bridge's calls, and send(m) as the frame.
function board({ asks, chat, active = true }) {
  const posted = [], calls = [], on = {}, warned = [];
  const win = { postMessage: (m) => posted.push(m) };
  const frame = { setAttribute() {}, addEventListener() {}, contentWindow: win, isConnected: true };
  const note = { textContent: '', hidden: true };
  const el = { isConnected: true, querySelector: () => note, getClientRects: () => [1] };
  const saved = Object.fromEntries(['document', 'getComputedStyle', 'addEventListener', 'removeEventListener', 'navigator'].map((k) => [k, Object.getOwnPropertyDescriptor(globalThis, k)]));
  const set = (k, value) => Object.defineProperty(globalThis, k, { value, configurable: true, writable: true });
  set('document', { createElement: () => frame, documentElement: { classList: { contains: () => false } }, hidden: false, get activeElement() { return active ? frame : null; } });
  set('getComputedStyle', () => ({ getPropertyValue: () => '', visibility: 'visible' }));
  set('addEventListener', (type, fn) => (on[type] ||= []).push(fn));
  set('removeEventListener', (type, fn) => { on[type] = (on[type] || []).filter((f) => f !== fn); });
  set('navigator', { userActivation: { get isActive() { return active; } } });
  const warn = console.warn; console.warn = (t) => warned.push(t);
  const bridge = { chat: async (action, body) => { calls.push([action, body]); return chat(action, body); } };
  const stop = frameWithData(el, { replaceChildren() {}, classList: { toggle() {} } }, { page: 'p9://frame/', title: asks ?? 'Plain', html: withSettings('<p>x</p>', {}, null), bridge, asks });
  const send = (data) => (on.message || []).forEach((fn) => fn({ source: win, origin: 'null', data: { p9: 'frame', ...data } }));
  send({ kind: 'ready' }); send({ kind: 'rendered' });
  return { posted, calls, note, warned, send, fire: (type) => (on[type] || []).forEach((fn) => fn()), listeners: on,
    done() { stop(); console.warn = warn; for (const [k, d] of Object.entries(saved)) d ? Object.defineProperty(globalThis, k, d) : delete globalThis[k]; } };
}
const tick = (ms = 0) => new Promise((r) => setTimeout(r, ms));
const ASK = { id: '0b5a3c3e-7c1e-4a43-9d36-3b0c5f0f5a11', chat: '8d2e6f0a-1b3c-4d5e-8f70-9a1b2c3d4e5f', folder: 'web', project: '5c0e', question: 'Ship it tonight?',
  recommended: 'Yes', options: ['Tomorrow'], why: 'Tests are green', at: '2026-01-02T03:04:05.000Z', state: 'open', title: 'Release chat', age: 65000 };

test('a widget that uses asks gets the open Asks as its data, only the Ask and its chat\'s title and folder, read again on the live push', async () => {
  let on = true;
  const b = board({ asks: 'Asks inbox', chat: (action) => (action === 'asks' ? { status: 200, body: { on, asks: [ASK] } } : { status: 404, body: {} }) });
  try {
    await tick();
    const data = b.posted.filter((m) => m.p9 === 'data').map((m) => m.json);
    assert.deepEqual(data.at(-1), { asks: [{ id: ASK.id, question: 'Ship it tonight?', recommended: 'Yes', options: ['Tomorrow'], why: 'Tests are green', title: 'Release chat', folder: 'web', at: ASK.at, age: 65000 }] });
    assert.deepEqual(b.calls, [['asks', {}]]);
    on = false;
    b.fire('p9:asks'); b.fire('p9:asks'); // a burst of pushes is one read
    await tick(250);
    assert.equal(b.calls.length, 2);
    assert.deepEqual(b.posted.filter((m) => m.p9 === 'data').at(-1).json, { asks: [] }, 'Asks off: the widget gets none');
    assert.match(b.note.textContent, /Asks are off/);
  } finally { b.done(); }
  assert.deepEqual(b.listeners['p9:asks'], [], 'a widget taken off the board stops listening');
});

test('p9answer is sent from a widget that uses asks, as that widget, and refused from a plain one', async () => {
  const ok = board({ asks: 'Asks inbox', chat: (action) => (action === 'asks' ? { status: 200, body: { on: true, asks: [ASK] } } : { status: 200, body: { ask: { ...ASK, state: 'answered' } } }) });
  try {
    await tick();
    ok.send({ kind: 'answer', askId: ASK.id, text: 'None of these' });
    await tick(250);
    assert.deepEqual(ok.calls.find(([a]) => a === 'answerAsk'), ['answerAsk', { id: ASK.id, text: 'None of these', via: 'widget:Asks inbox' }]);
    assert.equal(ok.calls.filter(([a]) => a === 'asks').length, 2, 'the list is read again after the answer');
  } finally { ok.done(); }
  const plain = board({ chat: () => ({ status: 200, body: {} }) });
  try {
    plain.send({ kind: 'answer', askId: ASK.id, text: 'Yes' });
    await tick(50);
    assert.deepEqual(plain.calls, [], 'a plain widget reads no Asks and answers none');
    assert.match(plain.warned.join('\n'), /ignored an answer from the widget Plain/);
  } finally { plain.done(); }
  const idle = board({ asks: 'Asks inbox', active: false, chat: (action) => (action === 'asks' ? { status: 200, body: { on: true, asks: [ASK] } } : { status: 200, body: {} }) });
  try {
    idle.send({ kind: 'answer', askId: ASK.id, text: 'Yes' });
    await tick(1100);
    assert.equal(idle.calls.filter(([a]) => a === 'answerAsk').length, 0, 'no answer without a click or key in the widget');
    assert.match(idle.note.textContent, /only right after you click or type/);
  } finally { idle.done(); }
});

test('an Ask being answered is not offered again, and a second answer to it says so instead of "Try again"', async () => {
  const b = board({ asks: 'Asks inbox', chat: (action) => (action === 'asks' ? { status: 200, body: { on: true, asks: [ASK, { ...ASK, id: 'b2', state: 'delivering' }] } }
    : { status: 409, body: { error: 'ask-delivering', detail: 'An answer to this Ask is being delivered.' } }) });
  try {
    await tick();
    assert.deepEqual(b.posted.filter((m) => m.p9 === 'data').at(-1).json.asks.map((x) => x.id), [ASK.id]);
    b.send({ kind: 'answer', askId: ASK.id, text: 'Yes' });
    await tick(250);
    assert.equal(b.note.textContent, 'That Ask is already being answered.');
  } finally { b.done(); }
});

test('the live push and the Settings switch both tell Asks widgets to read again', () => {
  const src = (f) => readFileSync(path.join(root, 'apps/web/src', f), 'utf8');
  assert.match(src('next/live-store.mjs'), /if \(ev\.type === 'ask' [^\n]*\n\s*globalThis\.dispatchEvent\?\.\(new Event\('p9:asks'\)\)/);
  assert.match(src('next/settings-chat.tsx'), /setAsks\(r\.body\.on\);[^\n]*dispatchEvent\(new Event\("p9:asks"\)\)/);
});

test('a visual\'s blue is the theme\'s --ring, or P9\'s starlight blue where --ring is a grey', () => {
  const blue = (dark, ring) => kitCss(dark, (v) => (v === '--ring' ? ring : '')).match(/--p9-blue:([^;]*)/)[1];
  assert.equal(blue(true, '#8ca6ec'), '#8ca6ec', 'the default dark theme: its own --ring');
  assert.equal(blue(true, 'oklch(0.719 0.132 264)'), 'oklch(0.719 0.132 264)', 'a theme whose --ring has a colour keeps it');
  assert.equal(blue(false, 'oklch(0.7 0 0)'), '#3a5fc8', 'the default light theme\'s grey --ring: the darker blue');
  assert.equal(blue(true, 'oklch(0.52 0 0)'), '#8ca6ec', 'a grey --ring in dark: starlight');
  assert.equal(blue(false, ''), '#3a5fc8', 'no --ring at all');
});

test('a Markdown table aligns number columns right, and a column of version numbers stays left', () => {
  const html = md.parse('| Name | Size | Version |\n|---|---|---|\n| core | 1,240 | 1.2.3 |\n| web | 8.1 MB | 0.10.0 |\n');
  const right = [...html.matchAll(/<t[hd] align="right">([^<]*)</g)].map((m) => m[1]);
  assert.deepEqual(right, ['Size', '1,240', '8.1 MB']);
});

test('the P9 MCP server teaches visual replies: inline by default, the theme\'s tokens (each one the kit sets), charts with p9:charts', () => {
  assert.match(INSTRUCTIONS, /no placement word, the default, it draws inline/);
  assert.match(INSTRUCTIONS, /<script src="p9:charts"><\/script> and use window\.d3/);
  const set = new Set([...kitCss(true, () => '').matchAll(/(--p9-[a-z]+):/g)].map((m) => m[1]));
  const named = [...INSTRUCTIONS.matchAll(/--p9-[a-z]+/g)].map((m) => m[0]);
  assert.ok(named.length >= 6 && named.every((n) => set.has(n)), named.filter((n) => !set.has(n)).join() || 'too few named');
});
