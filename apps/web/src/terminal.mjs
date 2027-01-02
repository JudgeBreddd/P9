// A live terminal on P9's own tmux sessions (threat model surface 13), shared by the phone (phase 17 rows 4-5, over its
// WebSocket) and the desktop dock (over the desktop's relay). Keys go out as binary frames
// only while the socket is open; nothing typed while it is closed is kept, so a reconnect never replays a command.
// Each key frame starts with a lease the daemon sent (8 bytes); the daemon drops keys whose lease is over 5 s old, so
// keys typed into a dead link never run later. The lease is the newest one this page had read before the key's input
// event happened, so a stalled page cannot stamp an old key with a newer lease. No lease yet, no keys.
import { Terminal } from '@xterm/xterm';
import '@xterm/xterm/css/xterm.css';
import { csrfToken } from './csrf.mjs';
import { keyText } from './next/keys.mjs';
import { TAKEN } from './terminal-relay.mjs';
// /next loads JetBrains Mono as "JetBrains Mono Variable" (fontsource), the old pages as "JetBrains Mono": the terminal
// and its measuring probe name both, or /next's terminal drew in the system's monospace.
const FONT = '"JetBrains Mono Variable", "JetBrains Mono", ui-monospace, monospace';

// xterm sends some typed text a tick later, on a timer: an IME result after compositionend (or sooner, if a keydown
// forces it out first) and the text after a keydown 229. Until that timer has run, any data is stamped no later than
// the oldest such event. This listener runs after xterm's own, so its timer runs after xterm's.
// Only the newest such event's timer clears it, so an earlier timer cannot clear it before a later xterm timer sends.
let owed = Infinity, owedEvents = 0;
for (const type of ['compositionend', 'keydown']) addEventListener(type, (event) => {
  if (type === 'keydown' && event.keyCode !== 229) return;
  owed = Math.min(owed, event.timeStamp);
  const mine = ++owedEvents;
  setTimeout(() => { if (mine === owedEvents) owed = Infinity; });
});

const CLOSED = 'Closed: press Refresh to reconnect';
const OVER = 'Ended';
// The daemon's own closes, which the same terminal opened again would not change: ended (1000, 4404), refused input (1008, 4408),
// no terminals here (4503); and the desktop's one line taken by a newer terminal.
const ENDED = new Set([1000, 1008, 4404, 4408, 4503, TAKEN]);

// ask(action): the daemon's terminal calls (pickShell, below). screen: the box xterm draws in. state(text, live): the page shows the state and turns its own key buttons on or off.
// one: this view only ever shows one terminal, so once that has ended it says OVER, and Refresh has nothing to open.
// connect(id): a WebSocket to that terminal, or anything with the same readyState, send, close and on* handlers.
// What the dock and the phone say when the daemon reports no tmux binary.
// tmux missing where P9 runs. Never a command to type (installing it needs the admin password, which only the desktop app
// asks for): the phone and a browser say to finish it in the desktop app; the desktop's dock says where in the app.
export const TMUX_MISSING = 'Terminals need tmux, and the computer P9 runs on does not have it. Installing it needs an admin password, so finish this step in the P9 desktop app on a computer: Settings → Setup → Terminal. Then press Refresh.';
export const TMUX_MISSING_HERE = 'Terminals need tmux, and it is not installed. Open Settings → Setup → Terminal to install it with your admin password, then press Refresh.';
// What they say when this computer has no terminal backend, or the Windows one could not start (issue #11).
export const unavailableText = (reason) => "Terminal isn't available on this computer yet" + (reason ? ': ' + reason : '.');
export function createTerminal({ screen, state, connect, ask, open = null, one = false }) {
  const term = { view: null, socket: null, leases: [], id: null, lost: null, tries: 0 };
  function show(text, live = false) {
    state(text, live);
    if (term.view) term.view.options.disableStdin = !live;
  }
  // at: the time of the tap that asked for these keys when they are sent after an await (the phone's Paste waits for the
  // clipboard), so they keep that tap's lease; otherwise the input event running now.
  function sendKeys(data, at) {
    // Typed data runs inside its input event, or on one of xterm's timers above; with neither, it is xterm answering a
    // query in the output (no keys), and takes the newest lease.
    const typed = Math.min(owed, at ?? window.event?.timeStamp ?? Infinity), bytes = new TextEncoder().encode(data);
    // Strictly before: coarse or sleep-paused clocks (WebKit) can give a later lease the same time as the key.
    const lease = term.leases.findLast((held) => held.at < typed)?.bytes;
    if (!lease || term.socket?.readyState !== WebSocket.OPEN) return;
    // A paste goes in pieces well under the daemon's 64 KiB frame limit, each with the lease.
    for (let at = 0; at < bytes.length; at += 32768) {
      const piece = bytes.subarray(at, at + 32768), frame = new Uint8Array(8 + piece.length);
      frame.set(lease); frame.set(piece, 8);
      term.socket.send(frame);
    }
  }
  // xterm builds a touch scroll's wheel report from a gesture event that has no clientX/clientY, so a program that had asked
  // for the mouse (Claude Code, tmux copy mode) was sent "NaN" as the column and row, typed into its prompt. The wheel report is
  // kept, because it is what scrolls the program's own history (the screen holds only what is drawn now), with the column and
  // row of the finger; and a mouse report with a bad number never leaves the page.
  let finger = null;
  for (const type of ['touchstart', 'touchmove']) screen.addEventListener(type, (event) => { finger = event.touches[0]; }, { passive: true });
  function mended(data) {
    const view = term.view, box = screen.getBoundingClientRect();
    const cell = (at, from, size, count) => Math.min(count, Math.max(1, Math.floor(((Number.isFinite(at) ? at : from + size / 2) - from) / (size / count)) + 1));
    const sound = (n, most) => /^\d+$/.test(n) && n >= 1 && n <= most;
    const text = data.replace(/\x1b\[(<?)(\d+);([^;mM\x1b]*);([^;mM\x1b]*)([Mm])/g, (all, lt, button, col, row, end) => sound(col, view.cols) && sound(row, view.rows) ? all
      : '\x1b[' + lt + button + ';' + cell(finger?.clientX, box.left, box.width, view.cols) + ';' + cell(finger?.clientY, box.top, box.height, view.rows) + end);
    // The old 1000 encoding puts one byte per number; a NUL there is a number that was not one.
    return /\x1b\[M[\s\S]{0,2}\0/.test(text) ? '' : text;
  }
  // Item 4: a paste goes through xterm's own paste(), which wraps it in the bracketed-paste markers when the program asked for
  // them (so a shell or Claude Code takes it as one paste, not typed lines) and turns newlines into Enter. xterm hands the
  // text to onData at once, so "pasting" is the tap's time for the lease. The end marker inside the text is dropped: left in,
  // it would close the bracket early and run the rest as typed commands.
  let pasting;
  function paste(text, at) {
    pasting = at;
    try { term.view?.paste(text.replaceAll('\x1b[201~', '')); } finally { pasting = undefined; }
  }
  // Fits the terminal to its box from one measured character; tmux gets the size as the one text frame the daemon takes.
  function fit() {
    const view = term.view; if (!view?.element) return;
    const probe = document.createElement('span');
    probe.textContent = 'W'.repeat(40); probe.style.cssText = 'position:absolute;visibility:hidden;white-space:pre;font:13px ' + FONT;
    document.body.append(probe); const cell = probe.getBoundingClientRect(); probe.remove();
    // O179: the box's own padding (the phone's 4px 6px, the window's 6px 0 0 10px), not a fixed 10 px: the phone lost a
    // row to 2 px, leaving a band taller than a row under the last line. A drawn row's height is xterm's own, used once there.
    const box = screen.getBoundingClientRect(), pad = getComputedStyle(screen);
    const width = box.width - parseFloat(pad.paddingLeft) - parseFloat(pad.paddingRight), height = box.height - parseFloat(pad.paddingTop) - parseFloat(pad.paddingBottom);
    const drawn = () => view.element.querySelector('.xterm-rows > div')?.getBoundingClientRect().height || cell.height;
    if (!box.width || !cell.width) return;
    const cols = Math.max(2, Math.min(500, Math.floor(width / (cell.width / 40)))), fits = (row) => Math.max(1, Math.min(200, Math.floor(height / row)));
    const row = drawn(), rows = fits(row);
    if (cols !== view.cols || rows !== view.rows) {
      view.resize(cols, rows);
      // O179-FLAKE: a resize makes xterm measure its cell again, so a font that arrived since it last measured (JetBrains
      // Mono swaps in late) changes the row here; fit to that row, or the last rows are cut off until the next resize.
      const now = drawn(); if (now !== row && fits(now) !== view.rows) view.resize(cols, fits(now));
    }
    if (term.socket?.readyState === WebSocket.OPEN) term.socket.send(JSON.stringify({ resize: [view.cols, view.rows] }));
  }
  // Closes the open socket, if any; says whether there was one.
  function close() {
    clearTimeout(term.lost?.timer); term.lost = null;
    const old = term.socket; term.socket = null; term.leases = []; old?.close();
    return Boolean(old);
  }
  // D17 (threat model row 13): a plain http(s) address in the output opens on Ctrl/Cmd+click only, through the caller's
  // checked opener; the link is the text on screen (OSC 8 links above stay inert: their target is not shown). A full row
  // whose next row starts with no space is one line: Claude Code breaks its sign-in URL into rows itself.
  // ponytail: one cell per character, so a row with wide characters before a URL places its underline off by their count.
  function links(y, done) {
    const buf = term.view.buffer.active, cols = term.view.cols, row = (n) => buf.getLine(n)?.translateToString(false) ?? '';
    const joined = (n) => n > 0 && n < buf.length && !/^\s/.test(row(n)) && (buf.getLine(n).isWrapped || !/\s$/.test(row(n - 1)));
    let top = y - 1, end = y;
    while (joined(top)) top--;
    while (joined(end)) end++;
    const text = Array.from({ length: end - top }, (_, i) => row(top + i)).join(''), found = [];
    for (const m of text.matchAll(/https?:\/\/[^\s"'<>\x60]+/g)) {
      const url = m[0].replace(/[.,;:!?)\]}]+$/, ''), first = top + Math.floor(m.index / cols), last = top + Math.floor((m.index + url.length - 1) / cols);
      if (first > y - 1 || last < y - 1) continue;
      found.push({ text: url, range: { start: { x: m.index % cols + 1, y: first + 1 }, end: { x: (m.index + url.length - 1) % cols + 1, y: last + 1 } },
        decorations: { underline: true, pointerCursor: true },
        hover: () => { screen.title = keyText('Ctrl+click to open in your browser'); }, leave: () => { screen.title = ''; },
        activate() {} }); // the click itself is handled in attach (O4)
    }
    done(found.length ? found : undefined);
  }
  // The connection was lost, not ended: the terminal still runs, so the same one is opened again, a little later each time.
  // After six tries it waits for wake() or Refresh. Each try first asks P9 for its list, since a socket does not say why it
  // failed: a device that is signed out, locked or removed tries no more. Keys typed meanwhile were dropped (no lease), and
  // nothing is sent by this.
  function lost() {
    if (term.tries === 6) { term.lost = {}; return show(CLOSED); }
    show('Closed: reconnecting');
    term.lost = { timer: setTimeout(retry, 1000 * 2 ** term.tries++) };
  }
  async function retry() {
    const mine = term.lost;
    const { status } = await ask('list').catch(() => ({ status: 503 }));
    if (term.lost !== mine) return;
    if (status === 200) attach(term.id, term.tries);
    else if ([401, 403, 423].includes(status)) { term.lost = null; show(CLOSED); }
    else lost();
  }
  // The page is looked at again: a lost connection is tried at once, and so is one with no lease for 10 s (they come every 2 s):
  // after a sleep it is gone, and the browser may not have noticed.
  function wake() {
    if (term.socket && term.leases.at(-1)?.at < performance.now() - 10000) { close(); term.lost = {}; }
    if (!term.lost) return;
    clearTimeout(term.lost.timer); term.lost = {}; term.tries = 0;
    void retry();
  }
  // The same terminal opened again keeps what it showed until the new connection's first message.
  function attach(id, tries = 0) {
    let old = id === term.id;
    close();
    term.id = id; term.tries = tries;
    if (!term.view) {
      term.view = new Terminal({ fontSize: 13, fontFamily: FONT, scrollback: 2000, theme: { background: '#0d131c', foreground: '#edf3fb', cursor: '#6ee7f2' },
        // xterm opens OSC 8 links in its core (confirm, then window.open); surface 13 says links do not open.
        linkHandler: { activate() {} } });
      term.view.open(screen);
      if (open) term.view.registerLinkProvider({ provideLinks: links });
      // O4: Ctrl/Cmd+click opens the link under the pointer at the click. xterm's own activate needs the link it found on
      // hover, and a resize drops that until the pointer reaches another cell, so a click from a still pointer was lost.
      if (open) {
        const cell = (event) => {
          const view = term.view, box = view.element?.querySelector('.xterm-screen')?.getBoundingClientRect(); if (!box?.width) return null;
          const x = Math.floor((event.clientX - box.left) / (box.width / view.cols)) + 1, row = Math.floor((event.clientY - box.top) / (box.height / view.rows));
          return x >= 1 && x <= view.cols && row >= 0 && row < view.rows ? { x, y: row + 1 + view.buffer.active.viewportY } : null;
        };
        const inside = ({ start, end }, { x, y }) => (y > start.y || (y === start.y && x >= start.x)) && (y < end.y || (y === end.y && x <= end.x));
        let down = null;
        screen.addEventListener('mousedown', (event) => { down = cell(event); }, true);
        screen.addEventListener('mouseup', (event) => {
          const at = cell(event), from = down; down = null;
          if (!(event.ctrlKey || event.metaKey) || !at || from?.x !== at.x || from?.y !== at.y) return; // a drag selects, it does not open
          links(at.y, (found) => { const hit = found?.find((link) => inside(link.range, at)); if (hit) open(hit.text); });
        }, true);
      }
      term.view.onData((data) => { const safe = mended(data); if (safe) sendKeys(safe, pasting); });
    }
    if (!old) term.view.reset();
    const socket = connect(id);
    socket.binaryType = 'arraybuffer';
    term.socket = socket;
    show('Connecting');
    socket.onopen = () => { if (term.socket === socket) fit(); };
    // Output the screen has not drawn yet is capped, so a flood closes the terminal instead of freezing the tab.
    let unrendered = 0;
    socket.onmessage = (event) => {
      if (term.socket !== socket) return;
      if (old) { old = false; term.view.reset(); }
      // Text frames are leases, never output.
      if (typeof event.data === 'string') {
        const hex = /^\{"lease":"([0-9a-f]{16})"\}$/.exec(event.data)?.[1];
        if (!hex) return;
        if (!term.leases.length) show('Connected', true);
        if (term.leases.length === 3) term.tries = 0; // the line has held for some seconds: one that drops at once is not tried without end
        // Read time, never earlier than arrival; 8 cover 16 s, past the daemon's 5 s, so a stalled
        // key finds the lease it was typed under and is refused, rather than finding none.
        term.leases = [...term.leases.slice(-7), { bytes: Uint8Array.from(hex.match(/../g), (pair) => parseInt(pair, 16)), at: performance.now() }];
        return;
      }
      const bytes = new Uint8Array(event.data);
      unrendered += bytes.length;
      if (unrendered > 4 * 1024 * 1024) { term.socket = null; term.leases = []; socket.close(); return show('Closed: output too fast to show; press Refresh'); }
      term.view.write(bytes, () => { unrendered -= bytes.length; });
    };
    socket.onclose = (event) => {
      if (term.socket !== socket && !(term.lost && event.code === TAKEN)) return;
      close();
      if (!ENDED.has(event.code)) return lost();
      show(event.code === 4408 ? 'Closed: keys arrived late and were dropped; press Refresh' : one && [1000, 4404].includes(event.code) ? OVER : CLOSED);
    };
  }
  // The last 500 lines, scrollback included, trailing blank lines dropped (the phone's copy sheet, P13).
  function text() {
    const buffer = term.view?.buffer.active; if (!buffer) return '';
    const lines = []; for (let i = Math.max(0, buffer.length - 500); i < buffer.length; i++) lines.push(buffer.getLine(i)?.translateToString(true) ?? '');
    return lines.join('\n').replace(/\s+$/, '');
  }
  return { attach, wake, close, fit, sendKeys, paste, show, text, focus: () => term.view?.focus(), get open() { return Boolean(term.socket); } };
}

// The newest running shell, or a new one, through a bridge's terminal(action) call (the desktop's p9.terminal). A file's
// run (file) is skipped: its file shows it. Answers
// { id }; { tmux: true } with no tmux; { unavailable: reason } with no terminal backend here; else { say } for the toolbar.
// last: the terminal last shown, which opens again while it still runs; else the newest shell.
export async function pickShell(ask, last) {
  const list = await ask('list').catch(() => null);
  if (list?.body?.error === 'tmux-not-found') return { tmux: true };
  if (list?.body?.error === 'terminal-unavailable') return { unavailable: list.body.reason };
  if (list?.status !== 200) return { say: 'Terminals are unavailable' };
  const all = runningIn(list), id = (all.find((x) => x.id === last) ?? all.find(isShell))?.id;
  return id ? { id } : makeShell(ask);
}
// A list answer's running terminals, newest first; null when there was no answer.
export const runningIn = (r) => r?.status === 200 ? r.body.terminals.filter((x) => x.state === 'running').reverse() : null;
// A shell of the user's own. A file's run is not: the file shows it.
export const isShell = (x) => !x.file;
// A new shell, answered the way pickShell answers (the phone's New).
export async function makeShell(ask) {
  const made = await ask('create').catch(() => null);
  if (made?.body?.error === 'terminal-unavailable') return { unavailable: made.body.reason };
  if (made?.status !== 201) return made?.body?.error === 'tmux-not-found' ? { tmux: true } : { say: 'Not started: ' + (made?.body?.error ?? 'daemon unavailable') };
  return { id: made.body.terminal };
}

// A running terminal's names: the bar's after "Terminal · " (24-hour today, cut at 390 wide with AM/PM; the date before) and the
// picker's, in the same 24-hour time with seconds (and the date before today), so two terminals made in the same minute read apart.
// A file's run goes by the file's name.
/** @param {{ created: number, file?: string }} row */
export function terminalNames({ created, file }) {
  const at = new Date(Number(created)), today = at.toDateString() === new Date().toDateString();
  const time = (second) => at.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', ...second, hourCycle: 'h23' }), day = at.toLocaleDateString([], { month: 'short', day: 'numeric' });
  const ran = file?.split(/[\\/]/).pop();
  return { name: ran ?? (today ? time() : day), long: (ran ?? 'Terminal') + ' · ' + (today ? '' : day + ', ') + time({ second: '2-digit' }) };
}
// A phone's Paste: reads the clipboard on this tap only (threat model row 19) and sends it under the tap's lease (at). The
// browser may ask first; past 4 s the daemon could drop it as late (5 s lease), so it asks for another tap instead. Answers
// what to say when nothing was pasted, else ''.
export async function pasteClipboard(term, at) {
  let text;
  try { text = await navigator.clipboard.readText(); } catch { return 'Paste not allowed: the browser did not share the clipboard'; }
  if (performance.now() - at > 4000) return 'Paste took too long: tap Paste again';
  if (text) term.paste(text, at);
  term.focus();
  return '';
}
// A finger on a phone's terminal. A tap (lifted within 10 px and 600 ms) calls tap, which focuses inside the touch so the
// phone raises its keyboard: a finger's touchend on xterm's screen never becomes a click. xterm has no touch selection, so
// a press and hold (half a second) or a double tap calls copy, which opens the text where the phone's own selection works.
export function touchScreen(screen, { tap, copy }) {
  let from = null, last = null, hold = 0;
  const open = () => { clearTimeout(hold); from = last = null; copy(); };
  screen.addEventListener('touchstart', (event) => {
    const touch = event.touches[0]; clearTimeout(hold);
    from = event.touches.length === 1 ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp } : null;
    if (from) hold = setTimeout(open, 500);
  }, { passive: true });
  screen.addEventListener('touchmove', (event) => { const touch = event.touches[0]; if (from && Math.hypot(touch.clientX - from.x, touch.clientY - from.y) >= 10) clearTimeout(hold); }, { passive: true });
  screen.addEventListener('touchend', (event) => {
    const touch = event.changedTouches[0];
    clearTimeout(hold);
    if (from && Math.hypot(touch.clientX - from.x, touch.clientY - from.y) < 10 && event.timeStamp - from.at < 600) {
      const second = last && event.timeStamp - last.at < 350 && Math.hypot(touch.clientX - last.x, touch.clientY - last.y) < 30;
      last = second ? null : { x: touch.clientX, y: touch.clientY, at: event.timeStamp };
      if (second) open(); else tap();
    }
    from = null;
  }, { passive: true });
}
// A phone's socket: the daemon's own WebSocket for that terminal, on the page's origin and cookie. A socket takes no header, so
// the session's token goes as a subprotocol; the daemon answers with the first name.
export const phoneSocket = (id) => new WebSocket(location.origin.replace(/^http/, 'ws') + '/terminals/' + encodeURIComponent(id) + '/socket', ['p9', 'p9.' + (csrfToken() ?? '')]);
// The keys a phone's keyboard lacks, as its key row sends them.
export const KEYS = { esc: '\x1b', tab: '\t', ctrlc: '\x03', up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', right: '\x1b[C' };

// The desktop dock's socket: main holds the real one and relays its frames (p9.terminalOpen, terminalSend, terminalClose,
// onTerminal); this stand-in has a WebSocket's readyState, send, close and on* handlers, for createTerminal's connect.
// The desktop dock's socket over main's relay: its own module, so node can test it without xterm.
export { desktopSocket } from './terminal-relay.mjs';
