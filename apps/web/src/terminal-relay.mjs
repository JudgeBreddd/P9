// The desktop dock's terminal socket: main holds the WebSocket and relays it over IPC (preload's terminalOpen, terminalSend,
// terminalClose and onTerminal); this gives the page something with a WebSocket's readyState, send, close and on* handlers.
// One dock socket at a time, as main keeps one. The bridge's onTerminal has no off, so it is heard once per bridge.
let relay = null;
export const TAKEN = 4000; // a close code of this file's own, never the daemon's
const heard = new WeakSet();
function deliver(socket, m) {
  if (socket.readyState === 3) return;
  if (m.open) { socket.readyState = 1; socket.onopen?.(); }
  else if (typeof m.text === 'string') socket.onmessage?.({ data: m.text });
  else if (m.bytes) socket.onmessage?.({ data: m.bytes });
  else if ('close' in m) { socket.readyState = 3; socket.onclose?.({ code: m.close }); }
}
export function desktopSocket(p9) {
  if (!heard.has(p9)) {
    heard.add(p9);
    p9.onTerminal?.((serial, m) => {
      const socket = relay; if (!socket || socket.readyState === 3) return;
      // The open, and the first leases, can come in before terminalOpen's answer says which serial is this socket's: kept
      // until then. A socket left at 0 showed Connected on its leases while every key was dropped.
      if (socket.serial === null) return void socket.early.push([serial, m]);
      if (socket.serial === serial) deliver(socket, m);
    });
  }
  return (id) => {
    const before = relay, socket = relay = { readyState: 0, binaryType: 'arraybuffer', serial: null, early: [], onopen: null, onmessage: null, onclose: null,
      send: (frame) => { if (socket.readyState === 1) p9.terminalSend(socket.serial, frame); },
      close: () => { if (socket.readyState === 3) return; socket.readyState = 3; if (socket.serial) p9.terminalClose(socket.serial); } };
    // The terminal that had the line, or waits to try it again, is told it is taken: it says Closed and does not take it back.
    if (before) { before.readyState = 3; before.onclose?.({ code: TAKEN }); }
    const fail = () => { if (socket.readyState === 3) return; socket.readyState = 3; socket.onclose?.({ code: 1011 }); };
    p9.terminalOpen(id).then((serial) => {
      if (!serial) return fail();
      socket.serial = serial;
      if (socket.readyState === 3) return p9.terminalClose(serial);
      for (const [from, m] of socket.early.splice(0)) if (from === serial) deliver(socket, m);
    }, fail);
    return socket;
  };
}
