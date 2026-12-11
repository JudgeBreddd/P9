// K9 drop-in for P9 (apps/web/src/k9-mount.mjs). The one edit to P9's Mission: controller.mjs imports installMission from
// './k9-mount.mjs' instead of './mission-view.mjs'. P9's own Mission runs and shows exactly as before.
// K9's board lives on its own focus, Bento (#fBento in shell.html, Ctrl 4), off until turned on in Settings > Focus modes.
// Everything else of K9 (k9-board.mjs: K9 from apps/web/src/k9/, gridstack, their CSS) loads the first time Bento is
// shown (bentoShown below), so with Bento off nothing of K9 runs, and none of it counts against the shell's startup JS budget.
import { installMission as installP9Mission } from './mission-view.mjs';

let shell = null; // controller.mjs's outer, kept for the board
export function installMission(outer) {
  const api = installP9Mission(outer);
  shell = outer;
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
  return api;
}

// controller.mjs setFocus() calls bentoShown() each time Bento is shown, and settings-view.mjs applySettings() calls
// bentoOff() when Bento is turned off in Settings. Nothing of K9 is loaded or runs until Bento is first shown; turning
// it off ends the board (its read timer, cards and grids: k9:stop on its root) and the next show starts a fresh one.
let board = null; // { root, stop } while a board is up
export function bentoShown() {
  const pane = document.getElementById('fBento');
  if (board || !shell || !pane || !window.p9?.mission) return;
  const mine = board = { root: null, stop() {} };
  // After controller.mjs has finished (it defines FRAME below its installMission() call). If the board's code cannot
  // load, Bento says so; Mission Control is unaffected.
  setTimeout(() => {
    if (board !== mine || !pane.classList.contains('on')) { if (board === mine) board = null; return; }
    import('./k9-board.mjs').then((m) => { if (board === mine) Object.assign(mine, m.startBoard(shell, pane)); }, (e) => {
      console.error('Bento did not load', e);
      if (board === mine) pane.textContent = 'The widget board did not load. ' + shell.focusNames.mission + ' has everything it shows.';
    });
  }, 0);
}
export function bentoOff() {
  const was = board;
  board = null;
  was?.stop();
  const pane = document.getElementById('fBento');
  if (pane) pane.replaceChildren();
}
