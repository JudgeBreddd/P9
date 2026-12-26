// U11 macro preview on a remote P9 (SECURITY.md § Macros S9). Both ends of one small protocol: a connection's first line is
// `host port`; the daemon answers one line, `ok` (joined to that host and port on its machine), `down` (nothing listens
// there) or `refused` (not an address on that machine itself, or a port P9 listens on there), and after `ok` the bytes flow
// untouched.
//   previewSock(file, allowed, connect): the daemon's end, pv.sock (0600) in its state folder; the tunnel's third forward
//     carries it. connect is joinHere (a test points it elsewhere, as here the page and the proxy share one machine).
//   previewProxy(socket, host, port): the desktop's end, a SOCKS5 listener on 127.0.0.1 at a random port, set as the proxy
//     of the preview's own session only (preview-ipc.mjs). It carries a connection to exactly that host and port, and only
//     from this OS user (Linux). out(client, ask, hold) takes a connection to anywhere else; without it that is refused.
//     close() ends the listener and every connection it carried.
//   askPreview(socket, host, port, signal): one connection that only asks: 'ok', 'down', 'refused', or null when nothing
//     answered or signal was aborted.
import net from 'node:net';
import { chmodSync, rmSync } from 'node:fs';
import { readFile } from 'node:fs/promises';

// The first line from a socket, then the socket paused with what came after it. null: it closed, sent junk, or took 10 s.
function firstLine(socket) {
  return new Promise((resolve) => {
    let head = Buffer.alloc(0);
    const done = (value) => { socket.off('data', data); socket.off('close', closed); socket.setTimeout(0); socket.pause(); resolve(value); };
    const data = (chunk) => {
      head = Buffer.concat([head, chunk]);
      const at = head.indexOf(10);
      if (at >= 0) return done({ line: head.subarray(0, at).toString('latin1'), rest: head.subarray(at + 1) });
      if (head.length > 24) { socket.destroy(); done(null); }
    };
    const closed = () => done(null);
    socket.on('data', data).on('close', closed).setTimeout(10000, () => { socket.destroy(); done(null); });
  });
}
// One end cut (an error, a reset, or destroyed here) cuts the other: a proxy's close reaches the page this way. One end that
// only ended is passed on by pipe, which ends the other after what is queued for it is written.
export const tie = (x, y) => x.on('error', () => y.destroy()).on('close', () => { if (!x.readableEnded) y.destroy(); });
const join = (a, b) => { a.pipe(b).pipe(a); tie(a, b); tie(b, a); };
const LINE = /^(localhost|127\.0\.0\.1|::1) ([1-9]\d{0,4})$/;

// The only hosts are LINE's three, and localhost is this machine by definition: no name is ever looked up, so no hosts file
// or DNS answer can lead a connection off it. Both loopbacks are tried, as a server may listen on either.
const LOOPBACK = [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }];
const joinHere = (port, host) => net.connect({ port, host, autoSelectFamily: true, lookup: (_name, _options, done) => done(null, LOOPBACK) });

// allowed(host, port): false for a port the daemon itself listens on (server.mjs).
// The connection stays read while the check and the connect run: a paused socket never sees its peer leave,
// so what comes is held (1 MiB at most) and a close meanwhile stops both.
export function previewSock(file, allowed, connect = joinHere) {
  rmSync(file, { force: true }); // a daemon that died left it
  const listener = net.createServer(async (client) => {
    client.on('error', () => {});
    const first = await firstLine(client), m = LINE.exec(first?.line ?? ''), port = m && Number(m[2]);
    if (!first) return client.destroy();
    // destroyed, not the close event: the server stops counting a destroyed socket at once, its close comes a turn later.
    let size = first.rest.length;
    const held = [first.rest], hold = (chunk) => { held.push(chunk); if ((size += chunk.length) > 1 << 20) client.destroy(); };
    client.on('data', hold).resume();
    if (!m || port > 65535 || !await allowed(m[1], port).catch(() => false)) return client.destroyed || client.end('refused\n');
    if (client.destroyed) return;
    const far = connect(port, m[1]), cut = () => far.destroy();
    client.once('close', cut);
    far.once('error', () => client.end('down\n'));
    far.once('connect', () => {
      far.removeAllListeners('error');
      client.off('close', cut);
      client.off('data', hold).pause();
      client.write('ok\n');
      far.write(Buffer.concat(held));
      join(client, far);
      client.resume();
    });
  });
  listener.on('error', (error) => console.error('P9_PREVIEW_SOCK ' + (error.code ?? 'error')));
  listener.listen(file, () => { try { chmodSync(file, 0o600); } catch { listener.close(); } });
  return listener;
}

export async function askPreview(socket, host, port, signal) {
  const far = net.connect(socket), stop = () => far.destroy();
  far.on('error', () => {});
  signal?.addEventListener('abort', stop, { once: true });
  if (signal?.aborted) stop();
  far.write(host + ' ' + port + '\n');
  const first = await firstLine(far);
  signal?.removeEventListener('abort', stop);
  far.destroy();
  return !signal?.aborted && ['ok', 'down', 'refused'].includes(first?.line) ? first.line : null;
}

// The connecting socket's owner, from /proc/net/tcp (Linux): the row whose local end is the peer's and whose remote end is
// this listener's. Chromium cannot sign in to a SOCKS proxy, so this stands in for a password.
const hex = (port) => port.toString(16).toUpperCase().padStart(4, '0');
async function ownerOf(socket) {
  if (!socket.remotePort) return null; // gone before it was looked at
  const peer = '0100007F:' + hex(socket.remotePort), mine = '0100007F:' + hex(socket.localPort);
  const row = (await readFile('/proc/net/tcp', 'latin1').catch(() => '')).split('\n').map((l) => l.trim().split(/\s+/)).find((f) => f[1] === peer && f[2] === mine);
  return row ? Number(row[7]) : null;
}

// SOCKS5 (RFC 1928), the part Chromium uses: no-auth, CONNECT, an IPv4, name or IPv6 address. Replies: 0 ok, 2 not
// allowed (not this preview's address, or the server refused it), 5 refused (nothing listens there), 7 not CONNECT.
// An IPv6 address as it is written: ::1.
const six = (b) => new URL('http://[' + b.toString('hex').match(/.{4}/g).join(':') + ']').hostname.slice(1, -1);
export const reply = (code) => Buffer.from([5, code, 0, 1, 0, 0, 0, 0, 0, 0]);
export function socksRequest(client) {
  return new Promise((resolve) => {
    let head = Buffer.alloc(0), greeted = false;
    const done = (value) => { client.off('data', data); client.off('close', closed); client.setTimeout(0); client.pause(); resolve(value); };
    const data = (chunk) => {
      head = Buffer.concat([head, chunk]);
      if (!greeted) {
        if (head.length < 2 || head.length < 2 + head[1]) return;
        if (head[0] !== 5 || !head.subarray(2, 2 + head[1]).includes(0)) { client.end(Buffer.from([5, 0xff])); return done(null); }
        client.write(Buffer.from([5, 0])); head = head.subarray(2 + head[1]); greeted = true;
      }
      if (head.length < 5) return;
      const type = head[3], end = type === 1 ? 8 : type === 3 ? 5 + head[4] : type === 4 ? 20 : -1;
      if (head[0] !== 5 || end < 0) { client.destroy(); return done(null); }
      if (head.length < end + 2) return;
      const host = type === 1 ? [...head.subarray(4, 8)].join('.') : type === 3 ? head.subarray(5, end).toString('latin1')
        : six(head.subarray(4, 20));
      done({ connect: head[1] === 1, host, port: head.readUInt16BE(end), rest: head.subarray(end + 2) });
    };
    const closed = () => done(null);
    client.on('data', data).on('close', closed).setTimeout(10000, () => { client.destroy(); done(null); });
  });
}

export function previewProxy(socket, host, port, uid = process.getuid?.(), out = null) {
  const open = new Set();
  const hold = (s) => { open.add(s); s.on('close', () => open.delete(s)); return s; };
  const listener = net.createServer(async (client) => {
    hold(client).on('error', () => {});
    if (await ownerOf(client) !== uid || client.destroyed) return client.destroy(); // destroyed: close() came meanwhile
    const ask = await socksRequest(client);
    if (!ask) return client.destroy();
    if (!ask.connect) return client.end(reply(7));
    if (ask.host !== host || ask.port !== port) return out ? out(client, ask, hold) : client.end(reply(2));
    const far = hold(net.connect(socket));
    far.on('error', () => client.destroy());
    far.write(host + ' ' + port + '\n');
    if (ask.rest.length) far.write(ask.rest);
    // Read on while the daemon answers, so a page that gives up meanwhile ends the ask; what it sends waits at the daemon.
    const cut = () => far.destroy();
    client.pipe(far); client.once('close', cut);
    const first = await firstLine(far);
    if (first?.line !== 'ok') { client.end(reply(first?.line === 'down' ? 5 : 2)); return far.destroy(); }
    client.off('close', cut);
    client.write(reply(0));
    if (first.rest.length) client.write(first.rest);
    far.pipe(client); tie(client, far); tie(far, client);
  });
  const close = () => { listener.close(); for (const s of open) s.destroy(); };
  return new Promise((resolve, reject) => {
    listener.once('error', reject).listen(0, '127.0.0.1', () => { listener.off('error', reject); resolve({ port: listener.address().port, close }); });
  });
}
