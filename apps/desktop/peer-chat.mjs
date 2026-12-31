// Desktop-side proxy to linked peer P9 daemons: obtains a one-time pass from the local daemon, redeems it at the
// peer's remote origin, and keeps the resulting session cookie and CSRF token in memory only (never in renderer storage).
import { randomUUID } from 'node:crypto';
import { request as httpRequest } from 'node:http';
import { tailnetFetch } from '../server/tailnet.mjs';
import { peerPassFailure } from '../../packages/protocol/machine.mjs';

const PEER_DENY = new Set([
  'devices', 'deviceApprove', 'deviceRefuse', 'deviceRemove',
  'machineLink', 'machinePeer',
]);

export const isPeerActionAllowed = (action) => !PEER_DENY.has(action);
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
// The window's p9:chat names a linked machine with peer: a machine id, and never for a denied action.
export const isPeerRequestAllowed = (action, peer) => peer === undefined || (typeof peer === 'string' && UUID.test(peer) && isPeerActionAllowed(action));

// One p9:chat action after its route is built: to the linked machine when peer is set, else to this daemon through
// local(); an unlink that worked forgets that machine's cached session.
export async function sendChat(peerChat, { state, action, peer, route, rest, op, timeoutMs }, local) {
  if (peer) return peerChat.request(state, peer, route[0], route[1], route[2], op, timeoutMs);
  const res = await local();
  if (action === 'machineLink' && res?.status === 200) for (const id of [rest.unlink, rest.remove, ...(rest.also ?? [])]) if (id) peerChat.clear(id);
  return res;
}

function parseSessionCookie(setCookieHeader) {
  const list = Array.isArray(setCookieHeader) ? setCookieHeader : setCookieHeader ? [setCookieHeader] : [];
  for (const item of list) {
    const m = /(?:^|;\s*)p9s=([^;]+)/.exec(String(item));
    if (m) return m[1];
  }
  return '';
}

async function rawRequest(origin, method, route, headers, body, timeoutMs = 15000, customFetch = null) {
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const url = new URL(origin + route);
  const allHeaders = {
    origin,
    ...(payload === undefined ? {} : { 'content-type': 'application/json' }),
    ...headers,
  };
  // Test peers bind http://*.localhost on 127.0.0.1; dial loopback directly so isolated environments need no DNS.
  if (!customFetch && url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname.endsWith('.localhost'))) {
    return new Promise((resolve) => {
      const req = httpRequest({
        host: '127.0.0.1',
        port: Number(url.port) || 80,
        path: url.pathname + url.search,
        method,
        headers: { ...allHeaders, host: url.host, ...(payload === undefined ? {} : { 'content-length': Buffer.byteLength(payload) }) },
        timeout: timeoutMs,
      }, (res) => {
        let text = '';
        res.setEncoding('utf8');
        res.on('data', (chunk) => { text += chunk; });
        res.on('end', () => {
          let parsed = {};
          try { parsed = JSON.parse(text); } catch {}
          resolve({ status: res.statusCode ?? 503, body: parsed, setCookie: res.headers['set-cookie'] });
        });
      });
      req.on('timeout', () => { req.destroy(); resolve({ status: 503, body: { error: 'daemon-unavailable' } }); });
      req.on('error', () => resolve({ status: 503, body: { error: 'daemon-unavailable' } }));
      req.end(payload);
    });
  }
  try {
    const response = await (customFetch ?? tailnetFetch)(origin + route, {
      method,
      redirect: 'error', // the session cookie and CSRF token go to the linked origin only
      headers: allHeaders,
      body: payload,
      signal: AbortSignal.timeout(timeoutMs),
    });
    const parsed = await response.json().catch(() => ({}));
    const setCookie = typeof response.headers.getSetCookie === 'function'
      ? response.headers.getSetCookie()
      : response.headers.get('set-cookie');
    return { status: response.status, body: parsed, setCookie };
  } catch {
    return { status: 503, body: { error: 'daemon-unavailable' } };
  }
}

export function createPeerChat({ daemonRequest, fetch: customFetch = null }) {
  const sessions = new Map(); // peerId -> { origin, token, csrf }
  const inflight = new Map(); // peerId -> pending session or failure response

  async function ensureSession(state, peerId) {
    const cached = sessions.get(peerId);
    if (cached) return cached;
    if (inflight.has(peerId)) return inflight.get(peerId);
    const work = (async () => {
      let asked;
      try {
        asked = await daemonRequest(state, 'POST', `/machines/links/${peerId}/pass`, {});
      } catch {
        return peerPassFailure();
      }
      if (asked?.status !== 200 || !asked.body?.pass || !asked.body?.origin) return peerPassFailure(asked);
      const redeemed = await rawRequest(asked.body.origin, 'POST', '/auth/pass', {}, { pass: asked.body.pass }, 15000, customFetch);
      if (redeemed.status !== 200 || !redeemed.body?.csrf) return peerPassFailure(redeemed);
      const token = parseSessionCookie(redeemed.setCookie);
      if (!token) return peerPassFailure(redeemed);
      const sess = { origin: asked.body.origin, token, csrf: redeemed.body.csrf };
      sessions.set(peerId, sess);
      return sess;
    })().finally(() => { inflight.delete(peerId); });
    inflight.set(peerId, work);
    return work;
  }

  async function sendOnce(sess, method, route, body, op, timeoutMs) {
    const write = method !== 'GET' && method !== 'HEAD';
    const res = await rawRequest(sess.origin, method, route, {
      cookie: 'p9s=' + sess.token,
      'x-p9-csrf': sess.csrf,
      ...(write ? { 'x-p9-op': op } : {}),
    }, body, timeoutMs, customFetch);
    const refreshed = parseSessionCookie(res.setCookie);
    if (refreshed) sess.token = refreshed;
    return { status: res.status, body: res.body };
  }

  return {
    clear(peerId) {
      if (peerId) sessions.delete(peerId);
      else sessions.clear();
    },
    async request(state, peerId, method, route, body, op, timeoutMs) {
      const opId = op ?? randomUUID();
      let sess = await ensureSession(state, peerId);
      if (!sess.token) return sess;
      let res = await sendOnce(sess, method, route, body, opId, timeoutMs);
      if (res.status === 401) {
        sessions.delete(peerId);
        sess = await ensureSession(state, peerId);
        if (!sess.token) return sess;
        res = await sendOnce(sess, method, route, body, opId, timeoutMs);
      }
      return res;
    },
  };
}
