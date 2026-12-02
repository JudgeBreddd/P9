// K9 drop-in for P9 (apps/web/src/k9-mount.mjs). The one edit to P9's Mission: controller.mjs imports installMission from
// './k9-mount.mjs' instead of './mission-view.mjs'. P9's own Mission runs and shows exactly as before.
// K9's board lives on its own focus, Bento (#fBento in shell.html, Ctrl 4), off until turned on in Settings > Focus modes.
// Everything else of K9 (k9-board.mjs: K9 from apps/web/src/k9/, gridstack, their CSS) loads the first time Bento is
// shown, so with Bento off nothing of K9 runs, and none of it counts against the shell's startup JS budget.
import { installMission as installP9Mission } from './mission-view.mjs';

export function installMission(outer) {
  const api = installP9Mission(outer);
  const pane = document.getElementById('fBento');
  if (!pane || !window.p9?.mission) return api; // not the desktop shell: no Bento
  // A space switch redraws P9's Mission, and renderMission draws the space button first: K9 hears it there and reads
  // the overview again at once (k9:refresh on its root), instead of at its next 20 s read. controller.mjs declares
  // live below its installMission() call, so it is read only when the button is drawn.
  const drawBtn = api.renderSpaceBtn;
  let seen;
  api.renderSpaceBtn = (...a) => {
    const r = drawBtn(...a);
    let now = null;
    try { now = outer.live?.spaceName ?? null; } catch {}
    if (seen !== undefined && now !== seen) pane.firstElementChild?.dispatchEvent(new Event('k9:refresh'));
    seen = now;
    return r;
  };
  // The first time Bento is shown (setFocus() adds .on), after controller.mjs has finished (it defines FRAME below its
  // installMission() call). If the board's code cannot load, Bento says so; Mission Control is unaffected.
  let started = false;
  const go = () => {
    if (started || !pane.classList.contains('on')) return;
    started = true;
    first.disconnect();
    import('./k9-board.mjs').then((m) => m.startBoard(outer, pane), (e) => {
      console.error('K9 did not load', e);
      pane.textContent = 'The widget board did not load. Mission Control has everything it shows.';
    });
  };
  const first = new MutationObserver(go);
  first.observe(pane, { attributes: true, attributeFilter: ['class'] });
  setTimeout(go, 0);
  return api;
}
