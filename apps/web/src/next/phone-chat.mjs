// A phone's /next: the live store's chat(action, body) over this origin's HTTP, as main.mjs's p9:chat is over the daemon's
// socket. The same route table and /next's actions; the daemon checks each request again (session, CSRF, operation ID),
// and refuses a phone the desktop-only routes itself. Answers { status, body }, as the window's bridge does (liveCall).
import { chatRoutes, NEXT_ACTIONS, uuid } from '../../../desktop/chat-routes.mjs';
import { csrfToken } from '../csrf.mjs';

const refused = { status: 400, body: { error: 'request-refused' } };
// Reads the live store makes on its own that the daemon refuses every phone (server.mjs: no /profiles on the phone's
// listener, desktop() on git): answered here as the daemon would, so a phone's start asks nothing it is refused.
// ponytail: kept by hand beside the daemon's routes; a read the daemon later opens to phones must leave this list.
const DESKTOP_READS = { profiles: { status: 404, body: { error: 'not-found' } }, gitStatus: { status: 403, body: { error: 'desktop-only' } }, gitPr: { status: 403, body: { error: 'desktop-only' } } };

// No agent ids: the routes that check them (agentTerminal, the agents fetch) are not /next's.
export function phoneChat({ fetch = globalThis.fetch, csrf = csrfToken, toLogin = () => location.replace('/login') } = {}) {
  const routes = chatRoutes([]);
  return async (action, payload = {}) => {
    if (!NEXT_ACTIONS.includes(action) || !payload || typeof payload !== 'object' || Array.isArray(payload)) return refused;
    const { op, ...rest } = payload;
    if (action === 'newChatDefaults' && Object.keys(rest).some(k => k !== 'set')) return refused;
    const route = (op === undefined || uuid(op)) && routes[action](rest);
    if (!route) return refused;
    if (DESKTOP_READS[action]) return DESKTOP_READS[action];
    const [method, path, body] = route, write = method !== 'GET';
    const token = write ? csrf() : '';
    // A reopened phone with no token left signs in again for a fresh one, as the phone page does.
    if (write && !token) { toLogin(); return { status: 401, body: { error: 'login-required' } }; }
    let response, answer;
    try {
      response = await fetch(path, { method, cache: 'no-store', body: body === undefined ? undefined : JSON.stringify(body),
        headers: { ...(write && { 'x-p9-csrf': token, 'x-p9-op': op ?? crypto.randomUUID() }), ...(body !== undefined && { 'content-type': 'application/json' }) } });
      // Only a body that is not JSON is an empty answer; a connection lost while reading it is no answer at all.
      answer = await response.json().catch((error) => { if (error instanceof SyntaxError) return {}; throw error; });
    } catch {
      // A write that may have gone out is unsure: liveCall asks again under its ID, and the daemon replays it.
      return { status: 503, body: { error: 'daemon-unavailable', ...(write && { unsure: true }) } };
    }
    if (response.status === 401) toLogin();
    return { status: response.status, body: answer };
  };
}
