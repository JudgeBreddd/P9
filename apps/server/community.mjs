// The community widget catalog: the widget folders in community/widgets on the P9 repo's main branch, read from GitHub
// when Bento's Add panel asks (never at startup, never on a timer). No token is sent: GitHub allows 60 unauthenticated API
// calls an hour, and one catalog read costs two (main's commit, then the folder list at that commit); the files come from
// raw.githubusercontent.com at that commit, which is not counted. An answer is kept for a few minutes (one with a widget that may load on a second try, for half a minute). Every widget
// carries the commit it was read at and its folder's tree sha, so an installed copy stays pinned to that commit and the
// board offers Update only when the folder changed on main. The widget code is untrusted: the board runs it only in its
// sandboxed card frame.
import { REPO } from './anymouse.mjs';
import { COMMUNITY } from './mission-fields.mjs';

const { sha: SHA, slug: SLUG, widgets: MAX_WIDGETS, bytes: LIMITS } = COMMUNITY; // card.html: the board's own HTML_MAX
const HEADERS = { accept: 'application/vnd.github+json', 'user-agent': 'P9', 'x-github-api-version': '2022-11-28' };

export function createCommunity({ api = 'https://api.github.com', raw = 'https://raw.githubusercontent.com', repo = REPO, keepMs = 5 * 60_000, retryMs = 30_000, now = Date.now } = {}) {
  let kept = null, asking = null;
  // One GitHub answer as JSON, or a thrown { error, ... } the route sends back as it is.
  const ask = async (url, as = 'json') => {
    let res;
    try { res = await fetch(url, { headers: HEADERS, signal: AbortSignal.timeout(15000) }); }
    catch { throw { status: 503, error: 'offline' }; }
    if (res.status === 429 || (res.status === 403 && res.headers.get('x-ratelimit-remaining') === '0')) {
      const reset = Number(res.headers.get('x-ratelimit-reset'));
      throw { status: 503, error: 'rate-limit', ...(Number.isSafeInteger(reset) && reset > 0 ? { reset } : {}) };
    }
    if (res.status === 404) throw { status: 502, error: 'not-found' };
    if (!res.ok) throw { status: 502, error: 'github', code: res.status };
    return as === 'json' ? res.json() : res.text();
  };
  const file = async (commit, slug, name) => {
    const text = await ask(`${raw}/${repo}/${commit}/community/widgets/${slug}/${name}`, 'text');
    if (Buffer.byteLength(text) > LIMITS[name]) throw { lasting: true }; // too big: reading it again gives the same
    return text;
  };
  const read = async () => {
    const commit = (await ask(`${api}/repos/${repo}/git/ref/heads/main`))?.object?.sha;
    if (!SHA.test(commit ?? '')) throw { status: 502, error: 'github', code: 200 };
    const list = await ask(`${api}/repos/${repo}/contents/community/widgets?ref=${commit}`);
    const dirs = (Array.isArray(list) ? list : []).filter((e) => e?.type === 'dir' && SLUG.test(e.name ?? '') && SHA.test(e.sha ?? '')).slice(0, MAX_WIDGETS);
    let passing = false; // a widget failed in a way a later read may not (a timeout, GitHub's own error)
    const widgets = await Promise.all(dirs.map(async ({ name: slug, sha: tree }) => {
      try { return { slug, tree, json: await file(commit, slug, 'widget.json'), html: await file(commit, slug, 'card.html') }; }
      catch (e) { passing ||= !(e?.lasting || e?.error === 'not-found'); return { slug, tree, error: 'its files did not load' }; }
    }));
    return { answer: { status: 200, commit, widgets }, ms: passing ? retryMs : keepMs };
  };
  return () => {
    if (kept && now() - kept.at < kept.ms) return Promise.resolve(kept.answer);
    // The good widgets are kept with the bad one marked; a failure that may pass (a timeout) is kept only briefly, so Try again
    // soon reads it again, and one that will not (a missing or too big file) as long as a whole answer.
    asking ??= read().then(({ answer, ms }) => { kept = { at: now(), answer, ms }; return answer; },
      (e) => (e && typeof e.error === 'string' ? e : { status: 502, error: 'github' })).finally(() => { asking = null; });
    return asking;
  };
}
