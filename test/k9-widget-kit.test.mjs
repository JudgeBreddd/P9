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

// frameCard with a fake page and frame: returns every message the frame is sent once it says ready, and, with
// switchTo, after the page switches to those theme values.
function drawn(html, theme, switchTo) {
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
    const card = frameCard({ replaceChildren() {} }, { page: 'p9://frame/', title: 'Agent widget', html });
    heard.forEach((fn) => fn({ source: win, origin: 'null', data: { p9: 'frame', kind: 'ready' } }));
    if (switchTo) { Object.assign(theme, switchTo); changed(); }
    card.dispose();
  } finally {
    globalThis.document = saved.document; globalThis.getComputedStyle = saved.getComputedStyle; globalThis.addEventListener = saved.add;
    globalThis.removeEventListener = saved.remove; globalThis.MutationObserver = saved.mo;
  }
  return sent;
}

test('an agent-made widget\'s frame gets the theme colours and the ready parts', () => {
  const sent = drawn('<!doctype html><span class="p9-badge is-good">ok</span>',
    { '--success': 'oklch(0.74 0.16 152)', '--foreground': ' #f2f4f8 ', '--border': 'red;}body{display:none' }, { '--foreground': '#101418' });
  const html = sent.find((m) => m.p9 === 'render')?.html ?? '';
  assert.match(html, /color-scheme:dark !important/, 'the theme picks light or dark, over a card\'s own light dark');
  assert.match(html, /--p9-good:oklch\(0\.74 0\.16 152\)/);
  assert.match(html, /--p9-text:#f2f4f8[;}]/);
  assert.match(html, /--p9-line:color-mix\(in oklab, CanvasText 15%, transparent\)/, 'a value that could end the rule is not copied');
  assert.match(html, /--p9-muted:GrayText/, 'a variable the page lacks falls back to a system colour');
  for (const part of ['p9-row', 'p9-stat', 'p9-bar', 'p9-dot', 'p9-list', 'p9-badge']) assert.ok(html.includes(`.${part}`), part);
  assert.match(sent.find((m) => m.p9 === 'theme')?.css ?? '', /--p9-text:#101418[;}]/, 'a theme switch sends the frame its new colours');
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
  const dir = path.join(root, 'community/widgets');
  for (const w of readdirSync(dir, { withFileTypes: true }).filter((d) => d.isDirectory())) {
    assert.deepEqual(cardNotes(readFileSync(path.join(dir, w.name, 'card.html'), 'utf8')), [], w.name);
  }
});
