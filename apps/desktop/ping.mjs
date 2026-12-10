// The opt-in usage ping. Off unless the person says yes (the setup wizard asks once; Settings can change it). Yes
// sends a random install ID, the app version and the OS, at startup, at most once a day; nothing else (SECURITY.md § Usage ping).
// The address is not in the source: a release build writes resources/ping/url (P9_PING_URL at package time). Without it
// there is no ping and no switch.
import { randomUUID } from 'node:crypto';
import { readFile, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';

const DAY = 24 * 60 * 60 * 1000;
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const OS = { linux: 'linux', win32: 'windows', darwin: 'mac' };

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

// { on, id, last }: anything else (a missing or damaged file) is off.
export function checkPing(value) {
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.on !== 'boolean') return null;
  if (value.on && !ID.test(value.id)) return null;
  const last = Number.isFinite(value.last) && value.last >= 0 ? value.last : 0;
  return value.on ? { on: true, id: value.id, last } : { on: false };
}

export function pingStore(file) {
  let saving = Promise.resolve();
  const read = async () => { try { return checkPing(JSON.parse(await readFile(file, 'utf8'))) ?? { on: false }; } catch { return { on: false }; } };
  const write = (next) => {
    const saved = saving.then(async () => { await writeFile(file + '.tmp', JSON.stringify(next) + '\n', { mode: 0o600 }); await rename(file + '.tmp', file); });
    saving = saved.catch(() => {});
    return saved.then(() => next);
  };
  // Yes makes a new ID; no forgets it, so a later yes counts as a new install.
  const set = async (on) => { const now = await read(); return write(on ? { on: true, id: now.on ? now.id : randomUUID(), last: now.on ? now.last : 0 } : { on: false }); };
  // Asked before: any file at all, even off or damaged. Only a never-asked install is asked in What's new.
  const answered = () => readFile(file).then(() => true, () => false);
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
