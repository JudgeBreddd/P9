// Multi-machine protocol version, machine kinds, default mono icons and shared patch validation.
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
