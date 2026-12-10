// O152 and the blink fix: write markup into an element by patching it in place, never rebuilding it. Plain DOM, no imports,
// so a test page loads this module whole (test/o152-patch.test.mjs). controller.mjs uses it for every pane, tile and card.
// Blink fix (the whole page blinked every few seconds): each event re-rendered the cards and the
// Mission panels, restarting every halo. paint writes only when the HTML changed; callers still re-wire their handlers.
export const written = new WeakMap();
// Brings el's children in line with html without rebuilding them (the flashing was still there after the blink fix: every
// event rebuilt the panes, tabs and cards, restarting halos, blinks and thumbnails). Nodes are matched by data-key, else (below) by their attributes, then position; kept
// ones keep their animations, decoded images and scroll. Form values follow the new markup, as a rebuild did. Pets
// (canvas.pet, added by tickPets) are left in place.
export function morph(el, html) { const t = document.createElement('template'); t.innerHTML = html; sync(el, addHalos(t.content)); return el; }
// Every .fx-halo gets one ring child (builder-look.css turns it by transform, so the browser does not repaint the ring each
// frame). Added here, on each path that writes markup, so the templates stay as they were. Not read by screen readers or clicks.
export function addHalos(root) {
  for (const h of [root, ...root.querySelectorAll('.fx-halo')]) if (h.matches?.('.fx-halo') && !h.querySelector(':scope > .halo')) h.insertAdjacentHTML('beforeend', '<span class="halo" aria-hidden="true"><i></i></span>');
  return root;
}
// WALL-SV-MORPH-KEY: a child with data-key is matched to the old child with the same key, so a row drawn above or removed
// above a focused row leaves the focus (and its state) on the same row; children without one are matched as below. A kept child out of place moves with moveBefore where the browser has it (keeps focus and animations).
// A child with no data-key is matched first to an old one with the same tag, id and data-* attributes (a row's data-chat,
// data-macro... names its item, so a row drawn above it does not hand its node, focus or press to the next item), then by
// position among the old children of its tag that are left.
const pet = n => n.nodeType === 1 && n.matches('canvas.pet'), keyOf = n => n.nodeType === 1 && n.getAttribute('data-key');
const sig = n => n.nodeName + (n.nodeType === 1 ? [...n.attributes].filter(x => x.name === 'id' || x.name.startsWith('data-')).map(x => x.name + '=' + x.value).join() : '');
// Queues of the unpaired old children by signature and by tag, so pairing stays linear on a long reply or list.
const add = (m, k, o) => (m.get(k) ?? m.set(k, []).get(k)).push(o);
export function sync(a, b) {
  const olds = [...a.childNodes].filter(n => !pet(n)), byKey = new Map(), news = [...b.childNodes], bySig = new Map(), byTag = new Map(), used = new Set();
  for (const o of olds) { const k = keyOf(o); if (k && !byKey.has(k)) byKey.set(k, o); else { add(bySig, sig(o), o); add(byTag, o.nodeName, o); } }
  const take = q => { while (q?.length) { const o = q.shift(); if (!used.has(o)) return used.add(o), o; } return null; };
  const same = news.map(n => keyOf(n) ? null : take(bySig.get(sig(n))));
  // Pair every new child first, then remove the old ones nothing kept, then place: without moveBefore, insertBefore drops
  // the focus of a kept node it moves, and a stale node still above it would make it move (#630 r2).
  const pairs = news.map((n, i) => {
    const k = keyOf(n), m = k ? byKey.get(k) : same[i] || take(byTag.get(n.nodeName));
    if (k) byKey.delete(k);
    return [n, m?.nodeName === n.nodeName ? m : null];
  });
  const kept = new Set(pairs.map(p => p[1]));
  olds.forEach(o => kept.has(o) || o.remove());
  let at = null;
  for (const [n, m] of pairs) {
    const o = m || n;
    let ref = at ? at.nextSibling : a.firstChild;
    while (ref && pet(ref)) ref = ref.nextSibling;
    // No moveBefore and o holds the focus: the nodes before it move to after it instead, in order.
    if (o === ref) ; else if (o.parentNode !== a) a.insertBefore(o, ref); else if (a.moveBefore) a.moveBefore(o, ref);
    else if (o.contains(document.activeElement)) { const r = []; for (; ref !== o; ref = ref.nextSibling) pet(ref) || r.push(ref); o.after(...r); }
    else a.insertBefore(o, ref);
    if (m) patch(m, n);
    at = o;
  }
}
function patch(o, n) {
  if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; return; }
  // F2: an unchanged subtree (most of a pane while one reply streams) is compared natively and left alone. Not when it holds
  // a form control: those take their value from the markup below, which the attributes alone do not show.
  if (o.isEqualNode(n) && !FORM.has(n.tagName) && !n.querySelector('input, textarea, select')) return;
  attrs(o, n);
  if (o.tagName !== 'TEXTAREA') sync(o, n); // rewriting a textarea's text resets its caret
  // read from the markup: a template's own .value is not filled in
  const v = o.tagName === 'TEXTAREA' ? n.defaultValue : o.tagName === 'INPUT' && !/^(checkbox|radio|file)$/.test(o.type) ? n.getAttribute('value') ?? '' : null;
  if (v !== null) { if (o.value !== v) o.value = v; }
  else if (o.tagName === 'INPUT') o.checked = n.hasAttribute('checked');
  else if (o.tagName === 'SELECT') o.selectedIndex = Math.max(0, [...n.options].findIndex(x => x.defaultSelected));
}
const FORM = new Set(['INPUT', 'TEXTAREA', 'SELECT']);
export function attrs(o, n) {
  for (const { name } of [...o.attributes]) if (!n.hasAttribute(name)) o.removeAttribute(name);
  for (const { name, value } of [...n.attributes]) if (o.getAttribute(name) !== value) o.setAttribute(name, value);
}
// O152: a changed string is patched in (morph), not rebuilt: Mission's tiles and windows wrote innerHTML here, so a changed
// tile answer or count replaced the node under the pointer (the click was lost) and reset scroll and focus every 30 s.
export const setHTML = (el, html) => { if (written.get(el) !== html) { written.set(el, html); morph(el, html); addHalos(el); } return el; };
