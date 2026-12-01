// U11 macro preview on a remote P9 (SECURITY.md § Macros S9). Both ends of one small protocol: a connection's first line is
// `host port`; the daemon answers one line, `ok` (joined to that host and port on its machine), `down` (nothing listens
// there) or `refused` (no saved macro's preview address is that host and port), and after `ok` the bytes flow untouched.
//   previewSock(file, allowed, connect): the daemon's end, pv.sock (0600) in its state folder; the tunnel's third forward
//     carries it. connect is net.connect (a test points it elsewhere, as here the page and the relay share one machine).
//   previewRelay(socket, host, port): the desktop's end, a listener on that same host and port here, so the page keeps its
//     own origin, Host header and certificate name. close() ends the listener and every connection it carried.
//   askPreview(socket, host, port): one connection that only asks: 'ok', 'down', 'refused', or null when nothing answered.
import net from 'node:net';
import { chmodSync, rmSync } from 'node:fs';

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
// Either end gone, the other goes too: a relay's close (#649 r1 2) reaches the page here, not only the tunnel.
const join = (a, b) => { a.pipe(b).pipe(a); for (const [x, y] of [[a, b], [b, a]]) x.on('error', () => y.destroy()).on('close', () => y.destroy()); };
const LINE = /^(localhost|127\.0\.0\.1|::1) ([1-9]\d{0,4})$/;

// allowed(host, port): a saved macro's preview address is exactly that host and port (macros.mjs previewAllowed).
export function previewSock(file, allowed, connect = net.connect) {
  rmSync(file, { force: true }); // a daemon that died left it
  const listener = net.createServer(async (client) => {
    client.on('error', () => {});
    const first = await firstLine(client), m = LINE.exec(first?.line ?? ''), port = m && Number(m[2]);
    if (!first) return client.destroy();
    if (!m || port > 65535 || !await allowed(m[1], port).catch(() => false)) return client.end('refused\n');
    const far = connect(port, m[1]);
    far.once('error', () => client.end('down\n'));
    far.once('connect', () => {
      far.removeAllListeners('error');
      client.write('ok\n');
      if (first.rest.length) far.write(first.rest);
      join(client, far);
      client.resume();
    });
  });
  listener.on('error', (error) => console.error('P9_PREVIEW_SOCK ' + (error.code ?? 'error')));
  listener.listen(file, () => { try { chmodSync(file, 0o600); } catch { listener.close(); } });
  return listener;
}

export async function askPreview(socket, host, port) {
  const far = net.connect(socket);
  far.on('error', () => {});
  far.write(host + ' ' + port + '\n');
  const first = await firstLine(far);
  far.destroy();
  return ['ok', 'down', 'refused'].includes(first?.line) ? first.line : null;
}

// Throws preview-port-in-use when this computer already uses that port (no other port: the page would lose its origin).
// localhost is both loopbacks, as the view may reach either; ::1 is skipped where this computer has no IPv6.
export async function previewRelay(socket, host, port) {
  const open = new Set(), listeners = [];
  const hold = (s) => { open.add(s); s.on('close', () => open.delete(s)); };
  const carry = (client) => {
    hold(client); client.on('error', () => {});
    const far = net.connect(socket);
    hold(far); far.on('error', () => client.destroy());
    far.write(host + ' ' + port + '\n');
    client.pipe(far); // what the page sends waits at the daemon until it answers
    firstLine(far).then((first) => {
      if (first?.line !== 'ok') { client.destroy(); far.destroy(); return; }
      if (first.rest.length) client.write(first.rest);
      far.pipe(client);
      client.on('close', () => far.destroy());
      far.on('close', () => client.destroy());
    });
  };
  const close = () => { for (const l of listeners) l.close(); for (const s of open) s.destroy(); };
  const bind = (at) => new Promise((resolve, reject) => {
    const l = net.createServer(carry);
    l.once('error', reject).listen({ port, host: at, ipv6Only: at === '::1' }, () => { l.off('error', reject); listeners.push(l); resolve(); });
  });
  try {
    await bind(host === 'localhost' ? '127.0.0.1' : host);
    if (host === 'localhost') await bind('::1').catch((error) => { if (!['EADDRNOTAVAIL', 'EAFNOSUPPORT'].includes(error.code)) throw error; });
  } catch (error) { close(); throw { EADDRINUSE: new Error('preview-port-in-use'), EACCES: new Error('preview-port-low') }[error.code] ?? error; }
  return { close };
}
