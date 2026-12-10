// The widget style kit: every card frame gets the page's theme colours and the ready parts, the agent's prompt names
// them, and the community widgets pass the widget checks (no fixed colours).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';
import { frameCard } from '../apps/web/src/k9/widgets/card.mjs';
import { omakasePrompt } from '../apps/web/src/k9/omakase.mjs';
import { cardNotes } from '../apps/web/src/k9/ekiben.mjs';
import { mountCard } from '../apps/web/src/artifact.mjs';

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
