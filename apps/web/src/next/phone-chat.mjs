// A phone's /next: the live store's chat(action, body) over this origin's HTTP, as main.mjs's p9:chat is over the daemon's
// socket. The same route table and /next's actions; the daemon checks each request again (session, CSRF, operation ID),
// and refuses a phone the few desktop-only routes itself. Answers { status, body }, as the window's bridge does (liveCall).
import { csrfToken } from '../csrf.mjs';
import { openPhoneCache, phoneAsked, shutPhoneCache } from './phone-cache.mjs';

const refused = { status: 400, body: { error: 'request-refused' } };
// Reads the live store makes on its own that the daemon refuses every phone (/setup is the desktop's, read by the phone's
// Bento agent list): answered here as the daemon would, so a phone's start asks nothing it is refused.
// ponytail: kept by hand beside the daemon's routes; a read the daemon later opens to phones must leave this list.
const DESKTOP_READS = { setup: { status: 404, body: { error: 'not-found' } } };
// A web address from a phone, which has no desktop bridge to open it: a new tab. Web links only, as the bridge checks; a
// throw makes the caller say it did not open. Call it inside the tap: Safari blocks a tab opened after a wait.
export const openTab = (/** @type {string} */ url) => { if (!/^https?:\/\//i.test(url)) throw new Error('only web links open'); Object.assign(document.createElement('a'), { href: url, target: '_blank', rel: 'noopener' }).click(); };

// Leaving for the login page throws the page away, so what is unsaved is kept first: each function in beforeLogin runs
// (files.tsx keeps the editor's drafts, NextApp the message boxes), as the old phone page's toLogin() does; one that
// answers a promise (a storage write) is waited for, so the write is not cut off by the page going.
export const beforeLogin = new Set();
// Before an update restarts this window: keeps the same things, and answers what is left that only the user can save, in words
// (cantKeep: each function gives them, or nothing).
export const cantKeep = new Set();
// What a load would end that is no unsent word (a cleared note's Undo): each function says whether it is there. It keeps the
// page from loading by itself (new-build.ts), and is named nowhere.
export const stays = new Set();
export async function keepUnsaved() {
  const kept = await Promise.all([...beforeLogin].map(async (keep) => keep()).map((p) => p.catch(() => false)));
  return [...(kept.flat(Infinity).includes(false) ? ['your unsent messages and unsaved file edits (this window has no room to keep them)'] : []), ...new Set([...cantKeep].flatMap((left) => left()).filter(Boolean))];
}
// The chat on screen (NextApp sets it): the login page hands it back (#chat=<uuid>), so the sign-in returns to it.
// call: one daemon call about a chat or a project, answered by the machine it is on (the store's chatCall).
// file: a file of a chat on a linked machine, read or saved there (multi-store.mjs chatFile).
// words: the open chat's box holds something, so a chat deleted elsewhere stays shown (live-store.mjs lose).
// typed: no chat is open and words were typed, so the store opens none by itself (live-store.mjs catchUp).
export const shownChat = /** @type {{ id: string | null, typed?: boolean, words?: boolean, call: ((id: string, action: string, body: object, of?: 'project') => Promise<any>) | null, file?: ((chat: string, machine: string, action: string, body: object) => Promise<any>) | null }} */ ({ id: null, call: null });
// Every refused request comes here. What is unsaved is kept each time, but the login page is asked for once: asked again,
// its load starts over, and on a slow network it would never arrive. This page still here means a load that may have
// failed, so it is asked for again after an answer that is no refusal or none at all (the daemon was away, another tab
// signed in), after the browser brought this page back, and in any case after a minute.
let asked = -Infinity, keeping = Promise.resolve();
const askAgain = (sent = Infinity) => { if (sent >= asked) asked = -Infinity; };
globalThis.addEventListener?.('pageshow', () => askAgain());
export function toLogin() {
  // Only a page the remote listener served has a sign-in page to go to; the desktop's window has none.
  if (globalThis.document?.querySelector?.('meta[name="p9-remote"]') === null) return Promise.resolve();
  const chat = shownChat.id;
  // Requests are refused several at once: a later one waits for an earlier one's write too, 2 s at most.
  const kept = Promise.allSettled([keeping, ...[...beforeLogin].map((keep) => { try { return keep(); } catch {} })]);
  keeping = Promise.race([kept.then(() => {}), new Promise((resolve) => setTimeout(resolve, 2000))]);
  return keeping.then(() => {
    // The login page says the sign-in ended (p9-ended), and the token and local phone cache go with the session.
    shutPhoneCache();
    try { sessionStorage.setItem('p9-ended', '1'); localStorage.removeItem('p9-csrf'); } catch {}
    if (Date.now() - asked < 60000) return;
    asked = Date.now();
    location.replace('/login' + (/^[0-9a-f-]{36}$/i.test(chat ?? '') ? '#chat=' + chat : ''));
  });
}

// What a load of the page would cut off (new-build.ts). n: how many of its writes are on their way (a message, an answer, a
// form). going, picked: the store's (NextApp sets them): whether words are between a box and the server, and whether a chat has a pick.
export const writesOut = /** @type {{ n: number, going?: () => boolean, picked?: () => boolean }} */ ({ n: 0 });

// One request from a phone's /next to this origin (or a peer machine's baseUrl): every one carries the CSRF token, a
// write an operation ID too (op, else a new one); a 401 signs in again on the primary origin. Cross-origin requests never fall back to
// the primary origin's CSRF token: a write requires a peer-scoped csrf getter, a read with no token yet goes out without. Answers { status, body, gateway? }; no answer at all is 503.
/** @param {string} method @param {string} path @param {unknown} [body] @param {{ fetch?: typeof globalThis.fetch, csrf?: typeof csrfToken, toLogin?: typeof toLogin, op?: string, baseUrl?: string, signal?: AbortSignal }} [o] */
export async function phoneRequest(method, path, body, { fetch = globalThis.fetch, csrf, toLogin: leave = toLogin, op, baseUrl = '', signal } = {}) {
  const write = method !== 'GET', token = csrf ? csrf() : baseUrl ? '' : csrfToken();
  // A reopened phone with no token left signs in again for a fresh one, as the phone page does.
  if (!token && (write || !baseUrl)) { if (!baseUrl) leave(); return { status: 401, body: { error: 'login-required' } }; }
  const request = baseUrl ? 0 : phoneAsked(), sent = Date.now();
  let response, answer;
  // Reads the page makes by itself, though they go out as POST: a link's preview, which file paths exist.
  const counts = write && !/\/(link-preview|paths)$/.test(path);
  if (counts) writesOut.n++;
  try {
    response = await fetch(baseUrl + path, { method, signal, cache: 'no-store', ...(baseUrl && { credentials: 'include' }), body: body === undefined ? undefined : JSON.stringify(body),
      headers: { ...(token && { 'x-p9-csrf': token }), ...(write && { 'x-p9-op': op ?? crypto.randomUUID() }), ...(body !== undefined && { 'content-type': 'application/json' }) } });
    // Only a body that is not JSON is an empty answer; a connection lost while reading it is no answer at all.
    answer = await response.json().catch((error) => { if (error instanceof SyntaxError) return {}; throw error; });
  } catch {
    if (!baseUrl && !signal?.aborted) askAgain(sent);
    // A write that may have gone out is unsure: liveCall asks again under its ID, and the daemon replays it.
    return { status: 503, body: { error: 'daemon-unavailable', ...(write && { unsure: true }) } };
  } finally {
    // No sure answer: liveCall asks again after a second, so it counts until then.
    if (counts) setTimeout(() => { writesOut.n--; }, [409, 503].includes(response?.status ?? 503) ? 1500 : 0);
  }
  // Left a moment later: the caller gets the 401 first, so a refused send is back in its box before the boxes are kept. And a
  // sign-in in another tab sets its cookie just before its token: a token that is no longer the refused one stays here.
  if (!baseUrl) response.status === 401 ? setTimeout(() => { if ((csrf ?? csrfToken)() === token) leave(); }, 300) : askAgain(sent);
  if (!baseUrl && response.status === 423) shutPhoneCache();
  if (!baseUrl && response.status === 200) openPhoneCache(request);
  // gateway: the address answered and its P9 did not (Tailscale's proxy, with no words of P9's own), unlike the 503 above.
  const gateway = [502, 503, 504].includes(response.status) && typeof answer?.error !== 'string';
  return { status: response.status, body: answer, ...(gateway && { gateway }) };
}

// The plan windows for a phone's card: the read its Usage tab makes, in the place of the desktop bridge's usage().
// One that never answers (the network changed) fails after 20 s, so the card's next read comes.
export const phoneUsage = () => phoneRequest('GET', '/usage', undefined, { signal: AbortSignal.timeout(20000) });

// The daemon this page belongs to, for a Settings page: the window's bridge, else the phone's own; null in neither.
export const ownChat = () => { const p9 = /** @type {any} */ (globalThis).p9; return p9?.chat ? p9.chat.bind(p9) : document.querySelector('meta[name="p9-remote"]') ? phoneChat() : null; };

// One call to that daemon; a page neither has answers as a daemon that is not there.
export const ownCall = (/** @type {string} */ action, /** @type {any} */ body = {}) => ownChat()?.(action, body) ?? Promise.resolve({ status: 503, body: { error: 'daemon-unavailable' } });

// The sprint screens' calls, each answered by the machine the project is on, which may be a linked one (the store's
// chatCall, with its operation ID and retries). No answer at all is {}, which each screen says in its own words.
// The project's id, not the lead's: a sprint not started may have no chat.
export const projectCall = (/** @type {string} */ project) => async (/** @type {string} */ action, /** @type {object} */ body = {}) => {
  return await shownChat.call?.(project, action, body, 'project') ?? {};
};

// No agent ids: the routes that check them (agentTerminal, the agents fetch) are not /next's.
// The route table loads with the first phoneChat(), so the desktop window, which names its routes in main.mjs, does not
// parse it at its start. A table that did not load is tried again at the next call; that call answers as a daemon that is
// not there, and is not unsure, since nothing went out.
const loadRoutes = () => import('../../../desktop/chat-routes.mjs').then(m => ({ ...m, routes: m.chatRoutes([]) }));
export function phoneChat(net = {}, load = loadRoutes) {
  let table = load().catch(() => null);
  return async (action, payload = {}) => {
    const got = await table ?? await (table = load().catch(() => null));
    if (!got) return { status: 503, body: { error: 'daemon-unavailable' } };
    const { NEXT_ACTIONS, routes, uuid } = got;
    if (!NEXT_ACTIONS.includes(action) || !payload || typeof payload !== 'object' || Array.isArray(payload)) return refused;
    const { op, ...rest } = payload;
    if (action === 'newChatDefaults' && Object.keys(rest).some(k => k !== 'set')) return refused;
    const make = routes[action] ?? (await import('../../../desktop/move-routes.mjs')).moveRoutes[action];
    const route = (op === undefined || uuid(op)) && make(rest);
    if (!route) return refused;
    if (DESKTOP_READS[action]) return DESKTOP_READS[action];
    const [method, path, body] = route, r = await phoneRequest(method, path, body, { ...net, op });
    // A linked machine on an older P9 answers a phone its profiles' names and models alone: enough for New chat on one.
    return action === 'profiles' && r.status === 404 ? phoneRequest('GET', '/profiles/names', undefined, net) : r;
  };
}
