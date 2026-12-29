// The phone's own errors in the daemon's journal. The phone page and its service worker
// report uncaught errors, rejected promises and failed loads; each becomes one P9_PHONE_ERROR line on stderr (the user
// journal). Only structure is written, never text: the error's type name, the page, build names, a failed file's path
// and up to 5 stack frames as path:line:column. There is no message field, and each field must match its pattern or is
// dropped, so free text cannot reach the journal; only a short word, path or path:line:column shaped value can (the
// phone sends only its own). 10 lines a minute per device.
// A return to P9 (the page's next/phone-return.mjs) comes the same way and is one P9_PHONE_RETURN line of numbers, with
// 10 a minute of its own so that returns never crowd out an error.
const MAX_BODY = 4096, PER_MINUTE = 10, KINDS = new Set(['error', 'rejection', 'load', 'sw']);
const NAME = /^[A-Za-z]{1,40}$/, PATH = /^\/[A-Za-z0-9_./-]{0,99}$/, FRAME = /^\/[A-Za-z0-9_./-]{0,99}:\d{1,7}:\d{1,7}$/, BUILD = /^[A-Za-z0-9_.-]{0,80}$/;
const count = (value) => Number.isSafeInteger(value) && value >= 0 ? value : null;
const only = (value, pattern) => typeof value === 'string' && pattern.test(value) ? value : '';

export function createPhoneErrors(log = (line) => console.error(line), now = Date.now) {
  const minutes = new Map();  // device -> { start, count }
  return function report(device, raw) {
    if (Buffer.byteLength(raw) > MAX_BODY) return { status: 413, body: { error: 'body-too-large' } };
    let body;
    try { body = JSON.parse(raw); } catch {}
    if (!body || typeof body !== 'object' || Array.isArray(body)) return { status: 400, body: { error: 'request-refused' } };
    const back = body.kind === 'return', slotKey = back ? 'return ' + device : device;
    const t = now(), seen = minutes.get(slotKey);
    const slot = seen && t - seen.start < 60000 ? seen : { start: t, count: 0 };
    minutes.set(slotKey, slot);
    if (++slot.count > PER_MINUTE) {
      if (!back && slot.count === PER_MINUTE + 1) log('P9_PHONE_ERRORS_DROPPED ' + JSON.stringify({ device, until: new Date(slot.start + 60000).toISOString() }));
      return { status: 429, body: { error: 'too-many' } };
    }
    if (back) {
      log('P9_PHONE_RETURN ' + JSON.stringify({ away: count(body.away), dropped: body.dropped === true, answerMs: count(body.answerMs), drawnMs: count(body.drawnMs), tries: count(body.tries), missed: count(body.missed) }));
      return { status: 204 };
    }
    const frames = (Array.isArray(body.frames) ? body.frames : []).map((frame) => only(frame, FRAME)).filter(Boolean).slice(0, 5);
    log('P9_PHONE_ERROR ' + JSON.stringify({ device, kind: KINDS.has(body.kind) ? body.kind : 'error', name: only(body.name, NAME) || 'other',
      page: only(body.page, PATH), file: only(body.file, PATH), app: only(body.app, BUILD), sw: only(body.sw, BUILD), frames }));
    return { status: 204 };
  };
}
