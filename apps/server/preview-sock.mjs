// U11 macro preview on a remote P9 (SECURITY.md § Macros S9). Both ends of one small protocol: a connection's first line is a
// port; the daemon answers one line, `ok` (joined to that port on this machine), `down` (nothing listens there) or `refused`
// (not a saved macro's preview port), and after `ok` the bytes flow both ways untouched.
//   previewSock(file, hostOf): the daemon's end, preview.sock (0600) in its state folder; the tunnel's third forward carries it.
//   previewRelay(socket, port): the desktop's end, a listener on 127.0.0.1 whose every connection goes through that socket.
//   askPreview(socket, port): one connection that only asks: 'ok', 'down', 'refused', or null when nothing answered.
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
      if (head.length > 16) { socket.destroy(); done(null); }
    };
    const closed = () => done(null);
    socket.on('data', data).on('close', closed).setTimeout(10000, () => { socket.destroy(); done(null); });
  });
}
const join = (a, b) => { a.pipe(b).pipe(a); a.on('error', () => b.destroy()); b.on('error', () => a.destroy()); };

// hostOf(port): the host a saved macro's preview address names for that port, or null (macros.mjs previewHost).
export function previewSock(file, hostOf) {
  rmSync(file, { force: true }); // a daemon that died left it
  const listener = net.createServer(async (client) => {
    client.on('error', () => {});
    const first = await firstLine(client);
    const port = /^[1-9]\d{0,4}$/.test(first?.line ?? '') ? Number(first.line) : 0;
    const host = port && port <= 65535 ? await hostOf(port).catch(() => null) : null;
    if (!host) return client.end('refused\n');
    const far = net.connect(port, host);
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

export async function askPreview(socket, port) {
  const far = net.connect(socket);
  far.on('error', () => {});
  far.write(port + '\n');
  const first = await firstLine(far);
  far.destroy();
  return ['ok', 'down', 'refused'].includes(first?.line) ? first.line : null;
}

// listen: the port to try first (the remote's own, so the page's own absolute links still work); a taken or low one gets any free port.
export async function previewRelay(socket, port) {
  const listener = net.createServer((client) => {
    client.on('error', () => {});
    const far = net.connect(socket);
    far.on('error', () => client.destroy());
    far.write(port + '\n');
    client.pipe(far); // what the page sends waits at the daemon until it answers
    firstLine(far).then((first) => {
      if (first?.line !== 'ok') { client.destroy(); far.destroy(); return; }
      if (first.rest.length) client.write(first.rest);
      far.pipe(client);
      client.on('close', () => far.destroy());
      far.on('close', () => client.destroy());
    });
  });
  const bind = (at) => new Promise((resolve, reject) => { listener.once('error', reject).listen(at, '127.0.0.1', () => { listener.off('error', reject); resolve(); }); });
  await bind(port).catch(() => bind(0));
  return listener;
}
