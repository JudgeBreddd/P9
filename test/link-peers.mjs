// Real daemons that can link to each other: each one answers on its own *.p9.localhost address, and syncs each second.
import net from 'node:net';
import { randomUUID } from 'node:crypto';
import { daemon, http, authenticated, restart } from './helpers.mjs';

const freePort = () => new Promise((resolve, reject) => {
  const s = net.createServer();
  s.once('error', reject);
  s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => resolve(port)); });
});

// more: a setup's own answer beside it, { args, env, path } (helpers.mjs daemon).
export async function startPeer(t, label, fixed = null, more = {}) {
  let port, origin, host, instance;
  for (let attempt = 0; ; attempt++) {
    port = fixed ?? await freePort();
    origin = `http://${label}.p9.localhost:${port}`;
    host = `${label}.p9.localhost:${port}`;
    const tmux = 'p9t-' + randomUUID().slice(0, 8);
    try {
      instance = await daemon(t, undefined, false, async () => ({ ...more,
        args: ['--remote-port', String(port), '--remote-origin', origin, '--tmux-socket', tmux, ...(more.args ?? [])],
        env: { P9_LINK_SYNC_MS: '1000', ...more.env },
      }));
      break;
    } catch (error) {
      const lostPort = /^Error: daemon-exit-/.test(String(error)) && String(error).includes('P9_START_FAILED_CODE EADDRINUSE');
      if (attempt >= 2 || !lostPort) throw error;
    }
  }
  return peerOf(instance, { port, origin, host });
}

function peerOf(instance, { port, origin, host }) {
  const desk = async (route, method = 'GET', body, more = {}) => {
    const result = await http({
      socketPath: instance.credentials.socketPath,
      route,
      method,
      headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }), ...more },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    let parsed;
    try { parsed = JSON.parse(result.text); } catch {}
    return { ...result, body: parsed };
  };
  instance.beforeStop(() => desk('/stop-all', 'POST').catch(() => {}));
  const remote = async (route, { method = 'GET', session, body, headers = {}, omitOrigin = false } = {}) => {
    const base = {
      host,
      ...(omitOrigin ? {} : { origin }),
      ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      ...(session ? { cookie: 'p9s=' + session.token, 'x-p9-csrf': session.csrf } : {}),
      ...headers,
    };
    const result = await http({ port, route, method, headers: base, body: body === undefined ? undefined : JSON.stringify(body) });
    let parsed;
    try { parsed = JSON.parse(result.text); } catch {}
    return { ...result, body: parsed };
  };
  return { ...instance, port, origin, host, desk, remote };
}

// The same machine again, on the same home and address, after its daemon was stopped.
export const restartPeer = async (t, peer, name) => peerOf(await restart(t, peer, name), peer);

// b's owner approves a's request, and the link is finished at once.
export async function linkPeers(a, b) {
  const asked = await a.desk('/machines/links/request', 'POST', { origin: b.origin });
  await b.desk('/machines/links/requests/' + asked.body.requestId + '/approve', 'POST');
  return a.desk('/machines/links/complete', 'POST', { requestId: asked.body.requestId });
}
