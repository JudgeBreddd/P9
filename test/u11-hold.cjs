// U11 (macro-card.test.mjs), loaded into the desktop main process with -r (as Playwright loads its own loader): holds every request for the
// card's chunk from the first window on, so the page's first import is the one held. A hook added later, with a reload, missed
// it whenever the first page had already imported the chunk: the reload took it from the renderer's memory cache.
// Set on browser-window-created, after main.mjs's own hook (a session keeps one), as the test's hook did before.
const { app, session } = require('electron');
globalThis.u11Held = [];
app.once('browser-window-created', () => session.defaultSession.webRequest.onBeforeRequest((d, cb) => /\/macro-card[^/]*\.m?js(\?|$)/.test(d.url) ? globalThis.u11Held.push(cb) : cb({})));
