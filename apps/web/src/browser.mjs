// What the page keeps in this browser, and what it listens to. Storage that is off, full or unreadable reads as nothing.
/** @param {string} key @returns {string | null} */
export const readKey = key => { try { return localStorage.getItem(key); } catch { return null; } };
/** @param {string} key @returns {any} */
export const readJson = key => { try { return JSON.parse(localStorage.getItem(key)); } catch { return null; } };
/** @param {string} key @returns {any[]} */
export const readList = key => { const all = readJson(key); return Array.isArray(all) ? all : []; };
// Text as it is, anything else as JSON, null takes the key away. false: storage did not take it.
/** @param {string} key @param {unknown} value */
export const keepKey = (key, value) => {
  try { if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, typeof value === 'string' ? value : JSON.stringify(value)); return true; } catch { return false; }
};
// Hears each of names (split by spaces) on target. Returns what stops it.
/** @param {EventTarget | null | undefined} target @param {string} names @param {(event: any) => void} fn @param {boolean | AddEventListenerOptions} [opts] */
export const listen = (target, names, fn, opts) => {
  for (const n of names.split(' ')) target?.addEventListener?.(n, fn, opts);
  return () => { for (const n of names.split(' ')) target?.removeEventListener?.(n, fn, opts); };
};
