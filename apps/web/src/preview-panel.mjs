// U11 macro preview: the Preview panel, side slot 'preview' (side.mjs). Loads with macro-card.mjs, so the shell's startup JS
// carries none of it. The page itself is the desktop's own view laid over the panel's area (preview-ipc.mjs, p9:preview);
// like the editor view it draws above this page, so it steps aside while a dialog is open or a menu reaches over it.
import { esc } from './helpers.mjs';

const WHY = {
  'preview-port-refused': 'The server only opens a saved macro\'s preview address. Save the macro\'s preview URL, then Reload.',
  'server-old': 'The P9 on the remote is older than the preview. Update P9 there, then Reload.',
  'daemon-unavailable': 'The remote P9 is not answering. Reload once it is back.',
  'preview-url-refused': 'The preview opens only http or https pages on localhost, 127.0.0.1 or [::1].',
  // A remote page is carried to the same port here, so it keeps its own address (preview-sock.mjs).
  'preview-port-in-use': 'Port {port} is in use on this computer. Close what uses it, then Reload.',
  'preview-port-low': 'Port {port} needs admin rights on this computer. Use a port above 1023 in the macro\'s preview URL.',
  'preview-remote-windows': 'The preview of a remote P9 is not on Windows yet. A macro on this computer still opens here.',
};
let at = null, watch = null, frame = 0, sent = ''; // at: { url, name, error } while the panel is open; sent: the last ask

export function openPreview(outer, m) {
  const side = outer.side;
  at = { url: m.url, name: m.name, error: null };
  side.open('preview', { title: 'Preview · ' + m.name, render(body) {
    body.innerHTML = `<div class="pv"><div class="pv-bar"><code class="pv-url truncate" title="${esc(m.url)}">${esc(m.url)}</code><button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-pv-reload>Reload</button></div><div class="pv-area"><p class="pv-note"${window.p9?.preview ? ' hidden' : ''}>The preview opens in the P9 desktop app.</p></div></div>`;
    body.querySelector('[data-pv-reload]').onclick = () => { if (at) at.error = null; place(side, true); };
  }, onClose() {
    at = null; sent = ''; watch?.forEach((o) => o.disconnect()); watch = null;
    window.p9?.preview?.({ url: null });
  } });
  if (!window.p9?.preview) return;
  // The area's size, a dialog opening, a menu coming (a .lp-menu is added to body) or going; side.onResize covers a swap or
  // a focus change. A newly drawn panel has a new area, so these are made again.
  watch?.forEach((o) => o.disconnect());
  const soon = () => { cancelAnimationFrame(frame); frame = requestAnimationFrame(() => place(side)); };
  const size = new ResizeObserver(soon), menus = new MutationObserver(soon), opened = new MutationObserver(soon);
  size.observe(side.body.querySelector('.pv-area'));
  menus.observe(document.body, { childList: true });
  opened.observe(document.body, { subtree: true, attributeFilter: ['open', 'hidden'] });
  watch = [size, menus, opened];
  if (!side.pvHeard) { side.pvHeard = true; side.onResize(soon); }
  place(side, true);
}

const over = (a, b) => a.right > b.left && a.left < b.right && a.bottom > b.top && a.top < b.bottom;
function place(side, reload = false) {
  const area = side.body.querySelector('.pv-area');
  if (!at || !area) return;
  const r = area.getBoundingClientRect(), note = area.querySelector('.pv-note'), mine = at;
  const covered = !!document.querySelector('dialog[open]') || [...document.querySelectorAll('.pop:not([hidden]), .lp-menu')].some((p) => over(p.getBoundingClientRect(), r));
  const visible = side.current()?.slot === 'preview' && r.width > 0 && r.height > 0 && !covered && !at.error;
  const p = visible ? { visible, url: at.url, x: Math.round(r.x), y: Math.round(r.y), width: Math.round(r.width), height: Math.round(r.height), ...(reload && { reload }) } : { visible: false };
  if (JSON.stringify(p) === sent) return; // a redraw that moved nothing asks nothing
  sent = reload ? '' : JSON.stringify(p);
  window.p9.preview(p).then((answer) => answer, () => ({ error: 'preview-url-refused' })).then(({ error, port } = {}) => {
    if (mine !== at || !error) return;
    at.error = error; note.textContent = (WHY[error] ?? WHY['daemon-unavailable']).replace('{port}', port); note.hidden = false;
  });
  if (visible) note.hidden = true;
}
