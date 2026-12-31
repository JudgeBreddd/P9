// The phone's CSRF token, read by the phone page and a phone's /next. It outlives a closed or discarded tab (sessionStorage
// does not, and a phone drops it when the app is swiped away while the cookie lives on), so a reopened app does not sign in again. It is kept no longer than a session can
// last (auth.mjs SESSION_MAX_MS, 7 days; the daemon ends it sooner when unused for 12 h), and a 401 or a login drops it.
const CSRF_MS = 7 * 24 * 3600 * 1000;
export function csrfToken() {
  // The kept one first: a sign-in in another tab gives all tabs its cookie, and this tab's own copy is then the older one.
  try {
    const kept = JSON.parse(localStorage.getItem('p9-csrf') ?? 'null');
    if (typeof kept?.token === 'string' && Date.now() - Number(kept.at) < CSRF_MS) { sessionStorage.setItem('p9-csrf', kept.token); return kept.token; }
  } catch {}
  return sessionStorage.getItem('p9-csrf');
}
