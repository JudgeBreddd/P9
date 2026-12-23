// One widget per Mission card (a section's cards[]: Your move, Active projects, ...): the card's own HTML, in P9's card frame.
// The frame is <iframe sandbox="allow-scripts"> (no allow-same-origin) of P9's frame page, which has its own CSP
// (default-src 'none'): no network, no cookies, no window.p9. K9 talks to it only by postMessage, as P9's mountFrame does:
// ready -> { p9: 'render', html }, then { p9: 'data', json } after each run of the card's script (data, never markup), and { p9: 'theme', css } when P9's theme changes.
// The frame page comes from opts.framePage: 'p9://frame/' inside P9, the dev server's /frame/ on the dev page.
import { esc } from '../html.mjs';
import { head, heldBy, list, minLine, poll, textOf } from './data.mjs';
import { withView } from '../views.mjs';
import { kitFollow, kitTag } from '../kit.mjs';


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
    onState?.('error', 'The card tried to open another page in its frame. Bento stopped it.');
  });
  const hear = (e) => {
    if (!frame.isConnected) return removeEventListener('message', hear);
    const m = e.data;
    // Only this frame's window, at the opaque origin its sandbox gives it (no allow-same-origin: 'null'), is heard.
    if (left || e.source !== frame.contentWindow || e.origin !== 'null' || !m || m.p9 !== 'frame' || typeof m.kind !== 'string') return;
    if (m.kind === 'ready') { // once per frame: a second ready is not drawn again
      if (!sent) sent = true, post({ p9: 'render', html: withView(html, view) + kitTag(), scripts: [] });
    }
    else if (m.kind === 'rendered') { ready = true; onState?.('rendered'); if (pending !== undefined) post({ p9: 'data', json: pending }); }
    else if (m.kind === 'error') onState?.('error', String(m.text ?? '').slice(0, 500));
    else if (m.kind === 'open') onState?.('open', typeof m.path === 'string' ? m.path.slice(0, 1024) : '');
    else if (m.kind === 'height' && Number.isFinite(m.h)) onState?.('height', Math.max(0, Math.min(4000, m.h)));
    else if (m.kind === 'keep' && sent) onState?.('keep', m.value); // a widget folder's p9keep(value) (settings.mjs), also while its scripts first run
    else if (m.kind === 'answer' && sent) onState?.('answer', { askId: m.askId, text: m.text }); // p9answer(askId, text) (settings.mjs)
  };
  addEventListener('message', hear);
  box.replaceChildren(frame);
  const unfollow = kitFollow(frame); // a theme switch re-themes the drawn frame in place (followed once in the page)
  // A card that never says "rendered" would leave an empty tile: say so after 10 s.
  const slow = setTimeout(() => { if (!ready && !left) onState?.('slow'); }, 10000);
  return { frame, dispose: () => { clearTimeout(slow); unfollow(); removeEventListener('message', hear); }, data: (json) => { if (left) return; pending = json; if (ready) post({ p9: 'data', json }); } };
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
// asks: the widget's name, for a widget folder whose widget.json has "uses": ["asks"] (folder.mjs). Instead of a data id it
// gets { asks: [the open Asks] } as its data, read with p9.chat('asks') every 30 s and at once on P9's live push (the
// window event 'p9:asks'), and its p9answer(askId, text) answers one as 'widget:<name>', only right after a
// click or key in it. Any other card's p9answer is ignored and logged. Asks off in Settings: the card gets no Asks.
export const askOf = (x) => ({ id: x.id, question: x.question, ...(x.recommended && { recommended: x.recommended }), ...(Array.isArray(x.options) && { options: x.options }),
  ...(x.pick === 'some' && { pick: 'some', ticked: x.ticked ?? [] }), ...(x.why && { why: x.why }), ...(x.chose && { agent: x.agent, chose: x.chose }), ...(x.ifNoAnswer && { agent: x.agent, ifNoAnswer: x.ifNoAnswer }), title: x.title ?? '', folder: x.folder ?? '', at: x.at, age: x.age });
const SLOW = 'This card has not drawn yet.';
export function frameWithData(el, box, { page, title, html, dataId, bridge, view, onHeight, onKeep, fileId, openFile, asks }) {
  const note = el.querySelector('[data-k9-cardnote]');
  const tell = (t) => { if (note) { note.textContent = t; note.hidden = !t; } };
  let gone = false;
  // P9 asks once before a card's script runs: an Allow button right here (P9's own dataAllow), then the data again.
  const askAllow = (what) => {
    if (!note) return;
    note.textContent = `P9 asks before it runs ${what}. `; note.hidden = false;
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'k9-action'; b.textContent = 'Allow'; b.dataset.k9Allow = '';
    b.onclick = async () => {
      b.disabled = true;
      const r = await Promise.resolve().then(() => bridge.mission('dataAllow', { id: dataId })).catch(() => null);
      if (gone) return;
      if (r?.status === 200) { tell(''); stopData(); stopData = startData(); } else tell(`P9 did not allow it (${r?.body?.error || r?.status || 'no answer from P9'}).`);
    };
    note.append(b);
  };
  // The Asks feed (startAsks, below): a push restarts the read at once (one read for a burst of pushes), then every 30 s as before. Its note
  // (standing: Asks off, or not loading) is told only when it changes, so it does not wipe a note about an answer.
  let pushT = 0, flashT = 0, standing = '';
  const stand = (t) => { if (t !== standing) tell(standing = t); };
  const flash = (t) => { tell(t); clearTimeout(flashT); if (t !== standing) flashT = setTimeout(() => { if (note?.textContent === t) tell(standing); }, 10000); }; // an answer's note for 10 s, then the feed's again
  // go() only right after a click or key in this card (it activates the window and focuses the frame), else no() after 1 s.
  const byUser = (go, no, since = performance.now()) => {
    if (gone) return;
    if (navigator.userActivation?.isActive && document.activeElement === card.frame) return go();
    if (performance.now() - since < 1000) setTimeout(() => byUser(go, no, since), 25); else no?.();
  };
  const onOpen = (p) => byUser(() => openFile(fileId, p));
  const onAnswer = ({ askId, text }) => {
    if (!asks) return console.warn(`Bento ignored an answer from the widget ${title}: only a widget on the board whose widget.json has "uses": ["asks"] can answer.`); // previews never answer
    if (typeof askId !== 'string' || typeof text !== 'string' || !text.trim()) return flash('The widget sent an answer Bento cannot send (it needs an Ask and some words).');
    byUser(async () => {
      const r = await Promise.resolve().then(() => bridge.chat('answerAsk', { id: askId, text, via: 'widget:' + asks.replace(/\s+/g, ' ') })).catch(() => null);
      if (gone) return;
      const said = r?.status === 200 ? standing : r?.body?.error === 'ask-closed' ? 'That Ask was already answered or withdrawn.' : r?.body?.error === 'ask-delivering' ? 'That Ask is already being answered.' : `Your answer did not go (${r?.body?.detail || r?.body?.error || r?.status || 'no answer from P9'}). Try again.`;
      flash(said); askNow();
    }, () => flash('Bento sends an answer only right after you click or type in the widget.'));
  };
  // p9keep is stored at most once a second per card, the latest value winning, so a card calling it in a loop can't
  // stall the board with storage writes; a waiting value is stored when the card goes or the page is left.
  let keptAt = 0, keepTimer = null, keepWant;
  const keepNow = () => { clearTimeout(keepTimer); keepTimer = null; keptAt = Date.now(); const no = onKeep(keepWant); if (no) tell('Bento could not keep what this widget asked to: ' + no); };
  const keepSoon = (v) => { keepWant = v; if (keepTimer) return; const wait = keptAt + 1000 - Date.now(); if (wait <= 0) keepNow(); else keepTimer = setTimeout(keepNow, wait); };
  const flushKeep = () => { if (keepTimer) keepNow(); };
  if (onKeep) addEventListener('pagehide', flushKeep);
  const card = frameCard(box, { page, title, html, view, onState: (kind, text) => {
    if (kind === 'height') { if (view === 'min') box.classList.toggle('k9-min-on', text <= MIN_FRAME_PX); onHeight?.(text); }
    else if (kind === 'error') tell('The card stopped with an error: ' + text);
    else if (kind === 'open') { if (openFile && fileId && text) onOpen(text); else tell('Open this card in P9 to see its files.'); }
    else if (kind === 'slow') tell(SLOW);
    else if (kind === 'rendered') { if (note?.textContent === SLOW) tell(standing); } // only the slow note: a card that throws as it draws says error then rendered, and an Allow asked first must stay
    else if (kind === 'keep' && onKeep) keepSoon(text);
    else if (kind === 'answer') onAnswer(text);
  } });
  const askNow = () => { if (!asks || gone || pushT) return; pushT = setTimeout(() => { pushT = 0; if (!gone) { stopData(); stopData = startData(); } }, 200); };
  if (asks) addEventListener('p9:asks', askNow);
  const startAsks = () => typeof bridge?.chat !== 'function' ? (stand('Your Asks show on the desktop board.'), () => {}) : poll(el, () => bridge.chat('asks', {}), (a) => {
    if (a.error) return stand(a.error === 'asks-unavailable' ? 'Asks are not available on this P9.' : 'Your Asks did not load: ' + a.error);
    stand(a.on === true ? '' : 'Asks are off. Turn on "Agents can ask without stopping" in Settings, Chats.');
    card.data({ asks: a.on === true ? list(a.asks).filter((x) => x.state !== 'delivering').map(askOf) : [] }); // one being answered is not offered again
  });
  const startData = () => asks ? startAsks() : dataId ? poll(el, () => bridge.mission('data', { id: dataId }), (a) => {
    const fresh = () => { if (/^Its (script|data did not load)/.test(note?.textContent ?? '')) tell(''); }; // a script that recovered drops its old reason
    if (a.json !== undefined) { fresh(); card.data(a.json); }
    else if (a.shape !== undefined) { fresh(); card.data(a.shape); }
    else if (a.allow) askAllow(a.allow);
    else if (a.why) tell('Its script ' + a.why + (a.printed ? ': ' + String(a.printed).slice(0, 200) : '.')); // data.mjs's words for a data tile
    else if (a.error) tell('Its data did not load: ' + a.error);
  }) : () => {};
  let stopData = startData();
  return () => { gone = true; clearTimeout(pushT); clearTimeout(flashT); stopData(); card.dispose(); flushKeep(); removeEventListener('pagehide', flushKeep); removeEventListener('p9:asks', askNow); };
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
