// The usage ping. On by default, but only once asked: the setup wizard or What's new shows it
// ticked, once, and Close keeps what the box shows; Settings can change it. On
// sends a random install ID, the app version and the OS, at startup, at most once a day; nothing else (SECURITY.md § Usage ping).
// The address is not in the source: a release build writes resources/ping/url (P9_PING_URL at package time). Without it
// there is no ping and no switch.
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DAY = 24 * 60 * 60 * 1000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OS = { linux: 'linux', win32: 'windows', darwin: 'mac' };
// The ask's round. 0.1.9 asked with the box unticked; 0.2.0 asks every install once more, ticked. An answer saved in this
// round carries it, so it is asked no more.
const ROUND = 2;

// DO_NOT_TRACK (any value but 0) never pings, and nor does a packaged build on a CI machine, so test runs are not counted.
export const quiet = (env, packaged) => (!!env.DO_NOT_TRACK && env.DO_NOT_TRACK !== '0') || (packaged && !!env.CI);

// The endpoint a release build carries: one https URL, or null.
export async function pingUrl(resources) {
  const text = resources ? await readFile(path.join(resources, 'ping', 'url'), 'utf8').catch(() => '') : '';
  // A base without its last slash still keeps its path: v1/ping goes under it, not under the host.
  try { const url = new URL(text.trim()); if (!url.pathname.endsWith('/')) url.pathname += '/'; return url.protocol === 'https:' ? url.href : null; } catch { return null; }
}

// The release's P9_PING_URL, checked at package time: an https URL, or an error that never repeats the value (it is a
// secret until the release is public, and CI logs are not).
export function pingAddress(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('P9_PING_URL is not a valid URL (value not shown)'); }
  if (url.protocol !== 'https:') throw new Error('P9_PING_URL must be an https address (value not shown)');
  return url.href;
}

// { on, id, last, asked }: anything else (a missing or damaged file) is off and not asked. asked is true only for an
// answer from this round.
export function checkPing(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.on !== 'boolean') return null;
  if (value.on && !ID.test(value.id)) return null;
  const last = Number.isFinite(value.last) && value.last >= 0 ? value.last : 0, asked = value.asked === ROUND ? { asked: true } : {};
  return value.on ? { on: true, id: value.id, last, ...asked } : { on: false, ...asked };
}

export function pingStore(file) {
  let saving = Promise.resolve();
  const read = async () => { try { return checkPing(JSON.parse(await readFile(file, 'utf8'))) ?? { on: false }; } catch { return { on: false }; } };
  const write = (next) => {
    const { asked, ...rest } = next, body = asked ? { ...rest, asked: ROUND } : rest;
    const saved = saving.then(async () => { await writeFile(file + '.tmp', JSON.stringify(body) + '\n', { mode: 0o600 }); await rename(file + '.tmp', file); });
    saving = saved.catch(() => {});
    return saved.then(() => next);
  };
  // Yes makes a new ID; no forgets it, so a later yes counts as a new install. Any answer counts as this round's.
  const set = async (on) => { const now = await read(); return write(on ? { on: true, id: now.on ? now.id : randomUUID(), last: now.on ? now.last : 0, asked: true } : { on: false, asked: true }); };
  // Asked in this round. Anything else (never asked, asked in 0.1.9, a damaged file) is asked once more.
  const answered = () => read().then(s => !!s.asked);
  return { read, set, write, answered };
}

// At startup: one try, 5 s (limit, shorter in tests), failures ignored until the next start. Returns what happened, for the log and the tests.
export async function sendPing({ store, url, version, platform = process.platform, now = Date.now(), fetch = globalThis.fetch, limit = 5000 }) {
  if (!url) return 'no-address';
  const state = await store.read();
  if (!state.on) return 'off';
  if (now - state.last < DAY) return 'today';
  try {
    const response = await fetch(new URL('v1/ping', url), { method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ id: state.id, version, os: OS[platform] ?? 'other' }), signal: AbortSignal.timeout(limit) });
    if (!response.ok) return 'refused';
    const after = await store.read();
    if (after.on && after.id === state.id) await store.write({ ...after, last: now });
    return 'sent';
  } catch { return 'failed'; }
}
