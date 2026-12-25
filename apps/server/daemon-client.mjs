// Talking to a P9 daemon over its own Unix socket (or pipe), with the credentials in its state folder's desktop.json: this
// machine's, or another's forwarded here through ssh (desktop/remote.mjs). Loading this file reads and runs nothing.
import { randomUUID } from 'node:crypto';
import { Agent, request } from 'node:http';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { ORIGIN } from '../../packages/protocol/index.mjs';

// desktop.json per state folder, read once and kept (not read on every request). Read again when the daemon refuses
// the cookie (401) or nothing is at the socket: a restarted daemon writes new credentials and may have a new socket.
const known = new Map();
const again = (error) => error?.status === 401 || error?.code === 'ECONNREFUSED' || error?.code === 'ENOENT';
// A large change refused for its old login can end in EPIPE: the daemon answered 401 and closed while the body was still
// going out, and Node drops that answer. It goes again only if desktop.json now holds another login (a new daemon). It cannot
// have run: EPIPE means part of it was never taken, the daemon reads a whole body before it acts, and the op id is the same.
async function withCredentials(state, send) {
  const cached = known.get(state), read = async () => JSON.parse(await readFile(path.join(state, 'desktop.json'), 'utf8'));
  let credentials;
  if (cached) {
    try { return await send(cached); } catch (error) {
      if (error?.code === 'EPIPE') {
        credentials = await read().catch(() => null);
        if (!credentials || credentials.cookie === cached.cookie) throw error;
      } else if (!again(error)) throw error;
    }
  }
  credentials ??= await read();
  known.set(state, credentials);
  return send(credentials);
}
// A forward to another machine closed: its folder is gone, and the next one may be in a new folder.
export const forgetCredentials = (state) => { known.delete(state); };

// timeout: 2 s on this machine; a remote's check passes more (a busy slow link answers later, and is not down).
export const health = (state, timeout = 2000) => withCredentials(state, (credentials) => new Promise((resolve, reject) => {
    const req = request({ socketPath: credentials.socketPath ?? path.join(state, 'daemon.sock'), path: '/health',
      headers: { host: 'p9.local', origin: ORIGIN, cookie: `p9=${credentials.cookie}` }, timeout }, (res) => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { body += chunk; });
      res.on('end', () => res.statusCode === 200 ? resolve(JSON.parse(body)) : reject(Object.assign(new Error('unhealthy'), { status: res.statusCode })));
      res.on('close', () => { if (!res.complete) reject(new Error('dropped')); }); // a tunnel gone mid-answer: no end comes
    });
    req.on('error', reject);
    req.on('timeout', () => req.destroy(new Error('timeout')));
    req.end();
  }));

// A request that starts an agent waits for it: the daemon allows 45 s for the start (chat.mjs START_MS), then up to 5 s each for the
// mode, model and up to 6 effort settings. Everything else keeps the 10 s default.
export const AGENT_START_MS = 90_000;
// Reads share one small kept-alive pool. Without a cap, a burst of reads on a busy remote link opens a new connection per
// read, and the daemon still counts finished ones as open (their closes queue behind a big download) until its
// 32-connection cap cuts the next request, a save, with no answer. 8 covers the widest burst (Settings' reads) in one round
// and leaves the rest of the 32 to changes and terminals. The other options are Node's own global pool's.
const reads = new Agent({ keepAlive: true, scheduling: 'lifo', timeout: 5000, maxSockets: 8 });
// One authenticated request to the daemon over its Unix socket; resolves { status, body }.
// A 401 is not a result: the request was refused before it did anything, so it is sent again with desktop.json read again.
export async function daemonRequest(state, method, route, body, op = randomUUID(), timeout = 10000) {
  const data = body === undefined ? undefined : JSON.stringify(body);
  return withCredentials(state, (credentials) => { const send = (first) => new Promise((resolve, reject) => {
    const pooled = first && method === 'GET';
    const req = request({ socketPath: credentials.socketPath ?? path.join(state, 'daemon.sock'), path: route, method, timeout, agent: pooled ? reads : false,
      headers: { host: 'p9.local', origin: ORIGIN, cookie: `p9=${credentials.cookie}`, 'x-p9-csrf': credentials.csrf,
        ...(method === 'GET' ? {} : { 'x-p9-op': op }), ...(data ? { 'content-type': 'application/json' } : {}) } }, (res) => {
      let text = '';
      res.setEncoding('utf8');
      res.on('data', (chunk) => { text += chunk; });
      // A link that drops mid-body (a remote's ssh, a sleep) is an error, not a promise left waiting forever.
      res.on('close', () => { if (!res.complete) reject(Object.assign(new Error('dropped'), { status: res.statusCode })); });
      res.on('end', () => {
        if (res.statusCode === 401) return reject(Object.assign(new Error('unauthorized'), { status: 401, reply: text }));
        try { resolve({ status: res.statusCode, body: JSON.parse(text) }); } catch { reject(Object.assign(new Error('bad-response'), { status: res.statusCode })); }
      });
    });
    // A kept-alive socket the daemon closed while idle looks open until that close arrives, late on a busy remote link.
    // The request never reached the daemon, so it goes once more (same op id), as Node's docs advise, on a socket of its own:
    // the pool's other idle sockets were closed in the same quiet spell, and their closes are just as late. Only a read goes
    // again: a change always goes on a socket of its own (agent: false above), as a reset after the daemon took it is not
    // "never reached", and sent again it could answer outcome-unknown while the first still runs.
    req.on('error', (error) => first && req.reusedSocket && error.code === 'ECONNRESET' ? send(false).then(resolve, reject) : reject(error));
    req.on('timeout', () => req.destroy(new Error('timeout')));
    // A pooled read can wait for a socket, and Node's timeout starts only once it has one (then it counts time with no
    // data, so a long answer still arriving is not cut). The same limit bounds that wait. It rejects itself: Node holds the
    // error of a request destroyed in the queue until a socket frees, which is the wait this limit is for.
    if (pooled) {
      const wait = setTimeout(() => { const error = new Error('timeout'); reject(error); req.destroy(error); }, timeout);
      req.once('socket', () => clearTimeout(wait));
      req.once('close', () => clearTimeout(wait));
    }
    req.end(data);
  }); return send(true); }).catch((error) => {
    // Still refused with desktop.json just read: the 401 as it was before the cache, a reply and not an error.
    if (error?.status === 401 && error.reply !== undefined) { try { return { status: 401, body: JSON.parse(error.reply) }; } catch { throw Object.assign(new Error('bad-response'), { status: 401 }); } }
    throw error;
  });
}

// A hung daemon (its SIGTERM handler never runs, so main.mjs's own 10 s stop never fires): systemd would wait the unit's
// TimeoutStopSec (90 s by default) before its SIGKILL, longer than this command used to wait. sh -c this with $1 the unit and $2
// the seconds of grace: systemctl restart; still stopping after the grace, the same main process is killed (KillMode=process:
// the main process only, tmux and detached apps stay). Killing the systemctl client leaves its restart job queued in systemd,
// which starts the unit once the old process is gone. Server mode runs the same lines over ssh (remote.mjs restartServer).
export const RESTART_UNIT = 'o=$(systemctl --user show -p MainPID --value "$1"); timeout "$2" systemctl --user restart "$1"; s=$?; '
  + 'if [ "$s" = 124 ]; then s=0; [ "$(systemctl --user show -p MainPID --value "$1")" != "$o" ] || systemctl --user kill --kill-who=main --signal=SIGKILL "$1" || s=1; fi; [ "$s" = 0 ]';
export const RESTART_GRACE = 20;
