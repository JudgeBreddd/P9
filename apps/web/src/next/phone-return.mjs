// Times each return to P9 on a phone, for one line of numbers in P9's log (phone-errors.ts): the phone shown again, or its
// page opened anew after the system dropped it. It only watches: nothing here reads, sends or changes a chat.
// The time P9 was left and how far its events had been read then, kept in storage since a dropped page loses all else.
const KEY = 'p9-left';
const takeLeft = () => {
  try { const m = /^(\d+) (\d+)$/.exec(localStorage.getItem(KEY) ?? ''); localStorage.removeItem(KEY); return m && { at: +m[1], cursor: +m[2] }; } catch { return null; }
};

export function phoneReturn(send = n => { import('../phone-errors').then(m => m.reportReturn(n), () => {}); }) {
  let now = null; // the return being timed
  // dropped: timed from the page's own start (performance's 0), so loading it counts too.
  const begin = (dropped, cursor) => {
    const left = takeLeft(); if (!left) return;
    now = { start: dropped ? 0 : performance.now(), from: cursor ?? left.cursor, away: Math.max(0, Math.round((Date.now() - left.at) / 1000)), dropped, answerMs: null, drawnMs: null, tries: 0, missed: null };
  };
  const ms = () => Math.round(performance.now() - now.start);
  const end = () => { if (!now) return; const { start, from, drawing, ...n } = now; now = null; send(n); };
  if (!globalThis.document?.hidden) begin(true);
  return {
    // Left again before anything was drawn: that return's line goes with what it got.
    hide(cursor) { end(); try { localStorage.setItem(KEY, Date.now() + ' ' + (cursor ?? 0)); } catch {} },
    show(cursor) { begin(false, cursor); },
    // Every read asked until the first good answer is a try.
    asked() { if (now && now.answerMs === null) now.tries++; },
    answered() { if (now) now.answerMs ??= ms(); },
    caughtUp(cursor) { if (now) now.missed ??= Math.max(0, cursor - now.from); },
    // The open chat holds all it missed: on screen once the browser has painted.
    drawn() {
      if (!now || now.missed === null || now.drawing) return;
      const mine = now; mine.drawing = true;
      globalThis.requestAnimationFrame?.(() => setTimeout(() => { if (now === mine) { now.drawnMs = ms(); end(); } }));
    },
  };
}
