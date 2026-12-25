// Multi-machine protocol version, machine kinds, default mono icons and shared patch validation.

// The relay maps some peer authorization errors to 502. Keep those distinct from a peer that may come back.
export function peerPassFailure(response) {
  const status = response?.status;
  const refused = ['unauthorized', 'locked', 'session-expired'].includes(response?.body?.error);
  return !refused && (status == null || status === 429 || status >= 500)
    ? { status: 503, body: { error: 'daemon-unavailable' } }
    : { status: 401, body: { error: 'login-required' } };
}
export const MULTI_MACHINE_PROTOCOL = 1;
export const MACHINE_KINDS = Object.freeze(['server', 'desktop', 'laptop']);
export const MACHINE_KIND_ICON = Object.freeze({ server: 'server', desktop: 'monitor', laptop: 'laptop' });
export const MACHINE_ICON_SLUG = /^[a-z0-9-]{0,32}$/;
const MACHINE_PATCH_KEYS = Object.freeze(['hold', 'name', 'kind', 'icon']);

// Checks whether a peer daemon speaks a compatible multi-machine protocol.
export function checkMachineVersion(peer, minProtocol = MULTI_MACHINE_PROTOCOL) {
  const version = typeof peer?.version === 'string' ? peer.version : null;
  if (!peer || typeof peer !== 'object' || !Number.isInteger(peer.protocol) || peer.protocol < minProtocol) {
    return { ok: false, reason: 'too-old', message: 'too old: update first, then connect', version };
  }
  return { ok: true, protocol: peer.protocol, version };
}

// Validates a POST /machine patch; returns normalized fields or null on any invalid or unknown key.
export function parseMachinePatch(body) {
  if (!body || typeof body !== 'object' || Array.isArray(body)) return null;
  const keys = Object.keys(body);
  if (!keys.length || keys.some((k) => !MACHINE_PATCH_KEYS.includes(k))) return null;
  const out = {};
  if ('hold' in body) {
    if (typeof body.hold !== 'boolean') return null;
    out.hold = body.hold;
  }
  if ('name' in body) {
    if (typeof body.name !== 'string') return null;
    const trimmed = body.name.trim();
    if (trimmed.length > 64 || /[\0-\x1f\x7f]/.test(trimmed)) return null;
    out.name = trimmed;
  }
  if ('kind' in body) {
    if (typeof body.kind !== 'string' || !MACHINE_KINDS.includes(body.kind)) return null;
    out.kind = body.kind;
  }
  if ('icon' in body) {
    if (typeof body.icon !== 'string' || !MACHINE_ICON_SLUG.test(body.icon)) return null;
    out.icon = body.icon;
  }
  return out;
}

// Tailnet-wide WebAuthn RP ID for *.ts.net origins (ts.net and *.c.ts.net are public suffixes); other hosts stay exact.
export function tailnetRpId(hostname) {
  if (typeof hostname !== 'string') return '';
  const host = hostname.trim().toLowerCase().replace(/\.$/, '');
  const parts = host.split('.');
  if (parts.length >= 4 && parts.at(-2) === 'ts' && parts.at(-1) === 'net' && parts.at(-3) !== 'c' && parts.every(Boolean)) {
    return parts.slice(-3).join('.');
  }
  return host;
}

// Validates a peer machine's remote origin: https, or http://localhost / *.localhost for tests, with no path or auth.
export function parsePeerOrigin(input) {
  if (typeof input !== 'string') return null;
  const trimmed = input.trim().replace(/\/+$/, '');
  if (!trimmed || trimmed.length > 256) return null;
  let url;
  try { url = new URL(trimmed); } catch { return null; }
  if (url.origin !== trimmed || url.username || url.password || url.pathname !== '/' || url.search || url.hash) return null;
  const ok = url.protocol === 'https:'
    || (url.protocol === 'http:' && (url.hostname === 'localhost' || url.hostname.endsWith('.localhost')));
  return ok ? url.origin : null;
}
