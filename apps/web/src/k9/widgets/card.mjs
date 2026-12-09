// One widget per Mission card (a section's cards[]: Your move, Active projects, ...): the card's own HTML, in P9's card frame.
// The frame is <iframe sandbox="allow-scripts"> (no allow-same-origin) of P9's frame page, which has its own CSP
// (default-src 'none'): no network, no cookies, no window.p9. K9 talks to it only by postMessage, as P9's mountFrame does:
// ready -> { p9: 'render', html }, then { p9: 'data', json } after each run of the card's script (data, never markup), and { p9: 'theme', css } when P9's theme changes.
// The frame page comes from opts.framePage: 'p9://frame/' inside P9, the dev server's /frame/ on the dev page.
import { esc } from '../html.mjs';
import { head, heldBy, minLine, poll, textOf } from './data.mjs';
import { withView } from '../views.mjs';
import { kitCss } from '../kit.mjs';

const dark = () => globalThis.document?.documentElement.classList.contains('dark');

export function frameCard(box, { page, title, html, onState, view = 'norm' }) {
  const frame = document.createElement('iframe');
  frame.setAttribute('sandbox', 'allow-scripts'); // never allow-same-origin, forms, popups or top navigation
  frame.className = 'k9-frame'; frame.title = title; frame.src = page;
  let loads = 0, left = false, ready = false, sent = false, pending;
  const post = (m) => frame.contentWindow?.postMessage(m, '*');
  // A second load means the card sent its frame somewhere else: put the frame page back and stop drawing it.
  frame.addEventListener('load', () => {
    if (++loads < 2 || left) return;
    left = true; frame.src = page;
    onState?.('error', 'The card tried to open another page in its frame. K9 stopped it.');
  });
  const hear = (e) => {
    if (!frame.isConnected) return removeEventListener('message', hear);
    const m = e.data;
    // Only this frame's window, at the opaque origin its sandbox gives it (no allow-same-origin: 'null'), is heard.
    if (left || e.source !== frame.contentWindow || e.origin !== 'null' || !m || m.p9 !== 'frame' || typeof m.kind !== 'string') return;
    if (m.kind === 'ready') { // once per frame: a second ready is not drawn again
      if (!sent) sent = true, post({ p9: 'render', html: withView(html, view) + `<style data-p9-kit>${kitCss(dark())}</style>`, scripts: [] });
    }
    else if (m.kind === 'rendered') { ready = true; onState?.('rendered'); if (pending !== undefined) post({ p9: 'data', json: pending }); }
    else if (m.kind === 'error') onState?.('error', String(m.text ?? '').slice(0, 500));
    else if (m.kind === 'open') onState?.('open', typeof m.path === 'string' ? m.path.slice(0, 1024) : '');
    else if (m.kind === 'height' && Number.isFinite(m.h)) onState?.('height', Math.max(0, Math.min(4000, m.h)));
    else if (m.kind === 'keep' && sent) onState?.('keep', m.value); // a widget folder's p9keep(value) (settings.mjs), also while its scripts first run
  };
  addEventListener('message', hear);
  // A theme switch sets html's class and data-theme: the drawn frame gets the new kit in place, without a redraw.
  const look = typeof MutationObserver === 'function' ? new MutationObserver(() => { if (sent && !left) post({ p9: 'theme', css: kitCss(dark()) }); }) : null;
  look?.observe(document.documentElement, { attributes: true, attributeFilter: ['class', 'data-theme', 'data-amoled'] });
  box.replaceChildren(frame);
  // A card that never says "rendered" would leave an empty tile: say so after 10 s.
  const slow = setTimeout(() => { if (!ready && !left) onState?.('slow'); }, 10000);
  return { frame, dispose: () => { clearTimeout(slow); look?.disconnect(); removeEventListener('message', hear); }, data: (json) => { if (left) return; pending = json; if (ready) post({ p9: 'data', json }); } };
}

// Draws html in the card frame inside box and, with a dataId, hands it p9.mission('data', { id: dataId })'s answer every 30 s
// (a card script's json, or a data tile's shape). Notes go in el's [data-k9-cardnote]. Returns stop().
// view: the tile's view (the card reads it as data-view); onHeight(px): the card's content height, for Expanded.
// In Minimal the frame shows only once the card says it is one line tall (it drew its own Minimal line); a card that
// ignores data-view keeps K9's line (icon and title) instead of its Normal view cut off.
export const MIN_FRAME_PX = 48;
// onKeep(value) -> null or a sentence: a widget folder's p9keep; without it (P9 Mission cards, previews) nothing is kept.
// fileId + openFile(id, path): a P9 card's p9open(path) shows that file of its folder, as in P9 (wall 15): only right
// after a click in this card (the click activates the window and focuses the frame), so a card can't open things on its own.
export function frameWithData(el, box, { page, title, html, dataId, bridge, view, onHeight, onKeep, fileId, openFile }) {
  const note = el.querySelector('[data-k9-cardnote]');
  const tell = (t) => { if (note) { note.textContent = t; note.hidden = !t; } };
  let gone = false;
  // P9 asks once before a card's script runs: an Allow button right here (P9's own dataAllow), then the data again.
  const askAllow = (what) => {
    if (!note) return;
    note.textContent = `P9 asks before it runs ${what}. `; note.hidden = false;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'k9-action'; b.textContent = 'Allow';
    b.onclick = async () => {
      b.disabled = true;
      const r = await Promise.resolve().then(() => bridge.mission('dataAllow', { id: dataId })).catch(() => null);
      if (gone) return;
      if (r?.status === 200) { tell(''); stopData(); stopData = startData(); } else tell(`P9 did not allow it (${r?.body?.error || r?.status || 'no answer from P9'}).`);
    };
    note.append(b);
  };
  const onOpen = (p, since = performance.now()) => {
    if (gone) return;
    if (navigator.userActivation?.isActive && document.activeElement === card.frame) return openFile(fileId, p);
    if (performance.now() - since < 1000) setTimeout(() => onOpen(p, since), 25);
  };
  // p9keep is stored at most once a second per card, the latest value winning, so a card calling it in a loop can't
  // stall the board with storage writes; a waiting value is stored when the card goes or the page is left.
  let keptAt = 0, keepTimer = null, keepWant;
  const keepNow = () => { clearTimeout(keepTimer); keepTimer = null; keptAt = Date.now(); const no = onKeep(keepWant); if (no) tell('K9 could not keep what this widget asked to: ' + no); };
  const keepSoon = (v) => { keepWant = v; if (keepTimer) return; const wait = keptAt + 1000 - Date.now(); if (wait <= 0) keepNow(); else keepTimer = setTimeout(keepNow, wait); };
  const flushKeep = () => { if (keepTimer) keepNow(); };
  if (onKeep) addEventListener('pagehide', flushKeep);
  const card = frameCard(box, { page, title, html, view, onState: (kind, text) => {
    if (kind === 'height') { if (view === 'min') box.classList.toggle('k9-min-on', text <= MIN_FRAME_PX); onHeight?.(text); }
    else if (kind === 'error') tell('The card stopped with an error: ' + text);
    else if (kind === 'open') { if (openFile && fileId && text) onOpen(text); else tell('Open this card in P9 to see its files.'); }
    else if (kind === 'slow') tell('This card has not drawn yet.');
    else if (kind === 'rendered') tell('');
    else if (kind === 'keep' && onKeep) keepSoon(text);
  } });
  const startData = () => dataId ? poll(el, () => bridge.mission('data', { id: dataId }), (a) => {
    if (a.json !== undefined) card.data(a.json);
    else if (a.shape !== undefined) card.data(a.shape);
    else if (a.allow) askAllow(a.allow);
    else if (a.error) tell('Its data did not load: ' + a.error);
  }) : () => {};
  let stopData = startData();
  return () => { gone = true; stopData(); card.dispose(); flushKeep(); removeEventListener('pagehide', flushKeep); };
}

export default {
  type: 'card',
  label: 'Card',
  instances: (d) => heldBy(d, 'card', 'cards', { w: 6, h: 6 }),
  render: (inst, d, view) => (view === 'min' ? minLine(inst.title, inst.mark, '', true)
    : head(inst.title, inst.mark, inst.text) + textOf(inst) + '<div class="k9-cardbox" data-k9-body><p class="k9-note">Loading…</p></div>')
    + '<p class="k9-note" data-k9-cardnote hidden></p>',
  mount(el, inst, { bridge, framePage, view, onHeight, openFile }) {
    const box = el.querySelector('[data-k9-body]');
    if (!framePage) { box.innerHTML = view === 'min' ? '' : '<p class="k9-note">Cards show inside P9 only (no card frame here).</p>'; return () => {}; }
    let stop = () => {}, gone = false;
    Promise.resolve().then(() => bridge.mission('card', { id: inst.id })).catch(() => null).then((r) => {
      if (gone) return;
      if (r?.status !== 200 || typeof r.body?.html !== 'string') { box.innerHTML = `<p class="k9-note">This card did not load: ${esc(r?.body?.detail || r?.body?.error || r?.status || 'no answer from P9')}</p>`; return; }
      stop = frameWithData(el, box, { page: framePage, title: inst.title, html: r.body.html, dataId: inst.id, bridge, view, onHeight, fileId: inst.id, openFile });
    });
    return () => { gone = true; stop(); };
  },
};
