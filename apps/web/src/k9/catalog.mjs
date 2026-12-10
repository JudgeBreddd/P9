// The community catalog, loaded with the Add panel (a dynamic import, so the board's first draw does not carry it). P9 reads
// community/widgets from GitHub's main branch (the daemon's /mission/community) only when the panel opens or Try again is
// pressed. Each widget comes back with the commit it was read at and its folder's tree sha: installing keeps that copy
// (ekiben.mjs pinSave) and Update shows when main's folder differs from it. The code runs only in the board's card frame.
import { loadFolders } from './folder.mjs';

const KEEP = 'Widgets you added keep working.';
const time = (reset) => new Date(reset * 1000).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
// One plain line for each way the read can fail.
export function catalogProblem(body) {
  const e = body?.error;
  if (e === 'offline') return `P9 could not reach GitHub, so only the widgets that come with P9 are listed. ${KEEP}`;
  if (e === 'rate-limit') return `GitHub's hourly limit for P9 is used up${Number.isFinite(body.reset) ? `; try again after ${time(body.reset)}` : '; try again later'}. ${KEEP}`;
  if (e === 'not-found') return `The community folder was not found on GitHub. ${KEEP}`;
  return `GitHub did not give the community list${Number.isInteger(body?.code) ? ` (${body.code})` : ''}; try again later. ${KEEP}`;
}

// -> { items: [{ slug, key, commit, tree, json, html, inst | null }] } or { say } with one line saying what went wrong.
export async function readCatalog(bridge) {
  let r;
  try { r = await bridge.mission('community', {}); } catch { r = null; }
  if (r?.status !== 200 || !Array.isArray(r.body?.widgets)) return { say: r?.body?.error ? catalogProblem(r.body) : `P9 did not answer for the community list. ${KEEP}` };
  const { commit, widgets } = r.body;
  return {
    items: widgets.filter((w) => typeof w?.slug === 'string').map((w) => {
      const made = w.error ? null : loadFolders([{ from: w.slug, json: w.json, html: w.html, group: 'ekiben', pin: { slug: w.slug, commit, tree: w.tree } }]).ok[0];
      const inst = made ? { ...made, type: 'folder' } : null; // as the board's registry hands folder widgets out
      return { slug: w.slug, key: inst?.key, commit, tree: w.tree, json: w.json, html: w.html, inst };
    }),
  };
}

// An installed copy that came with P9 (no pin) is the same as main's when every field the board shows matches.
const lf = (s) => String(s ?? '').replace(/\r\n/g, '\n'); // a Windows checkout may turn a bundled card.html's line ends to CRLF
export const sameWidget = (a, b) => ['title', 'text', 'author'].every((k) => a[k] === b[k]) && lf(a.html) === lf(b.html)
  && JSON.stringify([a.size, a.data, a.settings, a.uses]) === JSON.stringify([b.size, b.data, b.settings, b.uses]);
