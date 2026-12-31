import { execFile, spawn } from 'node:child_process';
import { randomBytes, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { promisify } from 'node:util';
import { childEnv } from './child-env.mjs';
import { stillAuthorized } from './authority.mjs';
import { hasUserManager } from './process-tree.mjs';
import { quietFfi } from '../../packages/files/index.mjs';
// Loaded on Windows only (node:ffi and kernel32); a failed load leaves the terminal unavailable with its reason.
const conpty = process.platform === 'win32' ? await quietFfi(() => import('./conpty.mjs')).catch((error) => ({ error })) : null;
const mac = process.platform === 'darwin' ? await quietFfi(() => import('../../packages/files/darwin.mjs')) : null;

const run = promisify(execFile);
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
const SOCKET = /^[a-zA-Z0-9_-]{1,64}$/;
// The one control frame (threat model surface 13): exactly {"resize":[cols,rows]}, integers in range, else null.
export function resizeFrame(text) {
  try {
    const body = JSON.parse(text), [cols, rows] = body.resize;
    return Object.keys(body).length === 1 && body.resize.length === 2 && Number.isInteger(cols) && cols >= 2 && cols <= 500
      && Number.isInteger(rows) && rows >= 1 && rows <= 200 ? cols + 'x' + rows : null;
  } catch { return null; }
}

// tmux reads a new session's -c folder as a format, where #{...} and #(...) expand (the second runs a command): '##' is a
// plain '#'. Every folder P9 passes to -c goes through this.
export const tmuxPath = (folder) => folder.replaceAll('#', '##');

// Every platform gets the same routes (issue #11): tmux on Linux and macOS, ConPTY on Windows, and anywhere else (or when the
// Windows backend cannot load) a backend that answers every route with terminal-unavailable and the reason.
// greeting(): false when Settings > General hid the shell's welcome message; read at each new terminal.
export function createTerminals({ ledger, workspace, lifecycle, socket, platform = process.platform, greeting = () => true }) {
  if (platform === 'linux' || platform === 'darwin') return tmuxTerminals({ ledger, workspace, lifecycle, socket, greeting });
  if (platform === 'win32' && conpty?.spawnPty) return conptyTerminals({ ledger, workspace, lifecycle, greeting });
  return unavailable(platform === 'win32' ? 'The Windows terminal could not load: ' + String(conpty?.error?.message ?? 'not loaded').slice(0, 200)
    : 'P9 has no terminal for this system yet.');
}

function unavailable(reason) {
  const refused = { status: 503, error: 'terminal-unavailable', reason };
  return {
    list: async () => { throw Object.assign(new Error('terminal-unavailable'), { reason }); },
    create: async () => refused,
    stop: async () => refused,
    stopAll: async () => 'stopped',
    attach: async (id, ws) => ws.close(4503, 'terminal-unavailable'),
  };
}

function tmuxTerminals({ ledger, workspace, lifecycle, socket, greeting }) {
  if (!SOCKET.test(socket)) throw new Error('invalid-tmux-socket');
  const db = ledger.db;
  db.exec(`CREATE TABLE IF NOT EXISTS terminals
    (id TEXT PRIMARY KEY, state TEXT NOT NULL, created INTEGER NOT NULL);`);
  // A missing tmux binary is its own error, so the clients can say "tmux not found" instead of a bare "unavailable".
  const tmux = (args, timeout = 3000) => run('tmux', ['-L', socket, ...args], { env: childEnv(), timeout })
    .catch((error) => { throw error.code === 'ENOENT' && error.syscall === 'spawn tmux' ? new Error('tmux-not-found') : error; });
  async function sessions() {
    try {
      const { stdout } = await tmux(['list-sessions', '-F', '#{session_name}']);
      return stdout.split('\n').filter((name) => name.startsWith('p9-'));
    } catch (error) {
      const detail = String(error.stderr ?? error.message);
      if (/no server running|failed to connect|No such file/i.test(detail)) return [];
      throw error;
    }
  }
  // The tmux server runs as its own user unit, so a daemon restart or SIGKILL leaves it alone. The server gets exactly
  // childEnv(), not the user manager's environment.
  // O43: tmux moves each new pane into its own tmux-spawn-*.scope, made in the server's slice and
  // not tied to the unit, so a job a pane detached after that move outlived a stop of the unit alone. The server gets a
  // slice of its own (inside p9.slice, so its cap and telemetry still hold; '-' escaped, since it nests slices), and
  // Stop All stops the unit and that slice, which ends every scope in it.
  const unit = `p9-tmux-${socket}.service`, slice = `p9-tmux-${socket.replaceAll('-', '\\x2d')}.slice`;
  const systemctl = (args) => run('systemctl', ['--user', ...args], { env: childEnv(), timeout: 2000 });
  // A failed query counts as running, so Stop All never reports a stop it could not confirm.
  const serverState = (which = unit) => systemctl(['is-active', which]).then(({ stdout }) => stdout.trim(), (error) => String(error.stdout ?? '').trim() || 'query-failed');
  const gone = (state) => state === 'inactive' || state === 'failed';
  // O43 review: a server an older P9 started is kept across an upgrade, in p9.slice, so its panes'
  // scopes are not in `slice`. tmux puts each pane's scope in the server's slice and describes it as "tmux child pane <pid>
  // launched by process <server pid>"; the two, read before the server's last session ends, find only this socket's scopes.
  // O43 re-check: a scope must also have started after the server did, so a stale scope an exited
  // server left in the shared p9.slice never matches a later server that got the same PID. A failed owner query is null,
  // like a failed scope list, so Stop All reports a stop it could not confirm instead of skipping the scopes.
  const props = (text) => Object.fromEntries(text.split('\n').filter(Boolean).map((line) => [line.slice(0, line.indexOf('=')), line.slice(line.indexOf('=') + 1)]));
  const owner = () => systemctl(['show', '-p', 'MainPID', '-p', 'Slice', '-p', 'ExecMainStartTimestampMonotonic', unit]).then(({ stdout }) => props(stdout), () => null);
  // null when a query failed: Stop All then reports a stop it could not confirm.
  const paneScopes = (running) => running === null ? Promise.resolve(null) : !/^[1-9]\d*$/.test(running.MainPID ?? '') ? Promise.resolve([])
    : systemctl(['show', '-p', 'Id', '-p', 'Slice', '-p', 'Description', '-p', 'ActiveEnterTimestampMonotonic', 'tmux-spawn-*.scope']).then(({ stdout }) => stdout.split(/\n\n+/).map(props)
      .filter((scope) => scope.Slice === running.Slice && Number(scope.ActiveEnterTimestampMonotonic) >= Number(running.ExecMainStartTimestampMonotonic)
        && /^tmux child pane \d+ launched by process (\d+)$/.exec(scope.Description ?? '')?.[1] === running.MainPID).map((scope) => scope.Id), () => null);
  let starting = null;
  const ensureServer = () => starting ??= (async () => {
    // ponytail: without a user manager the server forks from the daemon; Stop All then sees sessions, not detached jobs.
    if (!hasUserManager() || !gone(await serverState())) return;
    await systemctl(['reset-failed', unit]).catch(() => {});
    const environment = Object.entries(childEnv()).map(([key, value]) => key + '=' + value);
    await run('systemd-run', ['--user', '--quiet', '--collect', '--slice=' + slice, '--unit', unit, '--property=KillMode=control-group', '--',
      '/usr/bin/env', '-i', ...environment, 'tmux', '-L', socket, '-D'], { env: childEnv(), timeout: 3000 });
    for (let i = 0; i < 60; i++) {
      try { await tmux(['list-sessions']); return; } catch (error) { if (/no sessions/i.test(String(error.stderr))) return; }
      await wait(50);
    }
    throw new Error('tmux-server-start-failed');
  })().finally(() => { starting = null; });
  const name = (id) => `p9-${id}`;
  const idFrom = (session) => session.slice(3);

  const recover = async () => {
    const real = await sessions();
    const rows = new Map(db.prepare('SELECT id, state FROM terminals').all().map((row) => [row.id, row.state]));
    // Only IDs already in the ledger come back; a stray p9- session on the socket is never adopted (Stop All still ends it).
    for (const session of real) if (rows.has(idFrom(session))) db.prepare("UPDATE terminals SET state = 'running' WHERE id = ?").run(idFrom(session));
    const present = new Set(real.map(idFrom));
    for (const id of rows.keys()) if (!present.has(id)) db.prepare("UPDATE terminals SET state = 'stopped' WHERE id = ?").run(id);
  };
  let recovered = recover();
  // A failed tmux query must not end the daemon as an unhandled rejection; every route still awaits it and fails.
  recovered.catch(() => {});
  // A failed recovery is tried again on the next route call, so installing tmux needs no daemon restart.
  const ready = () => recovered.catch(() => (recovered = recover()));

  // start (from server.mjs only, never a request's body): the folder and a command typed in but not run (Hand off; run:
  // true presses Enter too: Files' Run, whose line file-runs.mjs quotes), and
  // phone: made from a phone, so that session's own environment has P9_PHONE=1 (threat model row 13; a shell config can
  // skip a desktop-only greeting). The tmux server's shared environment is not changed.
  async function create(body, start = {}) {
    try { await ready(); } catch (error) { if (error.message === 'tmux-not-found') return { status: 503, error: 'tmux-not-found' }; throw error; }
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return { status: 400, error: 'request-refused' };
    const release = lifecycle.begin();
    if (!release) return { status: 503, error: lifecycle.refusal() };
    const id = randomUUID();
    try {
      stillAuthorized();
      db.prepare("INSERT INTO terminals VALUES (?, 'starting', ?)").run(id, Date.now());
      await ensureServer();
      stillAuthorized();
      // -e PATH: a tmux server an older P9 started keeps its own PATH, without P9's bin folder (item 15).
      // Welcome message hidden: the session has P9_NO_GREETING=1 for any shell config to check, and fish (whose greeting is a
      // function, e.g. CachyOS's fastfetch) starts with it emptied. tmux's own default-shell is used; a default-command left alone.
      const quiet = !greeting(), shell = quiet ? await quietShell() : [];
      await tmux(['new-session', '-d', '-s', name(id), '-c', tmuxPath(start.cwd ?? workspace), '-e', 'PATH=' + childEnv().PATH, ...(start.phone ? ['-e', 'P9_PHONE=1'] : []),
        ...(quiet ? ['-e', 'P9_NO_GREETING=1'] : []), ...shell]);
      if (start.typed) await tmux(['send-keys', '-t', '=' + name(id) + ':', '-l', start.typed]);
      if (start.typed && start.run) await tmux(['send-keys', '-t', '=' + name(id) + ':', 'Enter']);
      db.prepare("UPDATE terminals SET state = 'running' WHERE id = ?").run(id);
      return { status: 201, terminal: id };
    } catch (error) {
      if (error.message === 'session-ended') { db.prepare("UPDATE terminals SET state = 'stopped' WHERE id = ?").run(id); throw error; }
      // Made, but its line was not typed: nothing would know what it is, so it ends here.
      await tmux(['kill-session', '-t', '=' + name(id)]).catch(() => {});
      db.prepare("UPDATE terminals SET state = 'cleanup-failed' WHERE id = ?").run(id);
      return { status: 500, error: 'terminal-start-failed' };
    } finally { release(); }
  }

  async function quietShell() {
    const option = (key) => tmux(['show-options', '-gv', key]).then(({ stdout }) => stdout.trim(), () => '');
    const [shell, command] = await Promise.all([option('default-shell'), option('default-command')]);
    return !command && /(^|\/)fish$/.test(shell) ? [shell, '-l', '-C', 'function fish_greeting; end'] : [];
  }

  async function stop(id) {
    await recovered;
    if (!ID.test(id) || !db.prepare('SELECT id FROM terminals WHERE id = ?').get(id)) return { status: 404, error: 'unknown-terminal' };
    // ponytail: Stop Session ends the terminal's panes; a job a pane detached (nohup, setsid) lives until Stop All.
    stillAuthorized();
    await tmux(['kill-session', '-t', '=' + name(id)]).catch(() => {});
    const left = await sessions();
    const result = left.includes(name(id)) ? 'cleanup-failed' : 'stopped';
    db.prepare('UPDATE terminals SET state = ? WHERE id = ?').run(result, id);
    return { status: result === 'stopped' ? 200 : 500, result };
  }

  async function stopAll() {
    await recovered;
    const running = hasUserManager() ? await owner() : {}; // before the sessions end: the server exits with its last one
    const owned = await sessions();
    stillAuthorized();
    await Promise.all(owned.map((session) => tmux(['kill-session', '-t', '=' + session]).catch(() => {})));
    let server = 'inactive';
    if (hasUserManager()) {
      stillAuthorized();
      const panes = await paneScopes(running);
      await systemctl(['stop', unit, slice, ...(panes ?? [])]).catch(() => {});
      server = panes ? (await Promise.all([unit, slice, ...panes].map((which) => serverState(which)))).find((state) => !gone(state)) ?? 'inactive' : 'query-failed';
    }
    const left = await sessions();
    for (const session of owned) db.prepare('UPDATE terminals SET state = ? WHERE id = ?').run(left.includes(session) ? 'cleanup-failed' : 'stopped', idFrom(session));
    return left.length || !gone(server) ? 'cleanup-failed' : 'stopped';
  }

  // A browser terminal (phase 10): tmux control mode needs no PTY. Output arrives as %output lines with octal escapes;
  // input goes back as send-keys -H, so no byte is ever parsed as a tmux command.
  // session: a running macro's own session (macros.mjs session), with no row here; else the id is one of these terminals'.
  const attach = (id, ws, raw, session = name(id)) => serve(ws, raw, uptime, async ({ end, usable, send }) => {
    await recovered.catch(() => {});
    const own = session === name(id);
    const row = ID.test(id) && db.prepare("SELECT state FROM terminals WHERE id = ?").get(id);
    let live = !own || row?.state === 'running';
    // A shell that exited by itself leaves its row 'running'; the ledger learns it here and the ID reads as stopped.
    if (live && own) try { live = (await sessions()).includes(name(id)); } catch { return end(1011, 'terminal-query-failed'); }
    if (row?.state === 'running' && !live) db.prepare("UPDATE terminals SET state = 'stopped' WHERE id = ?").run(id);
    if (!usable()) return end(1000, 'closed');
    if (!live) return end(4404, 'unknown-terminal');
    const client = spawn('tmux', ['-L', socket, '-C', 'attach-session', '-t', '=' + session], { env: childEnv(), stdio: ['pipe', 'pipe', 'ignore'] });
    client.once('error', () => end(1011, 'terminal-failed'));
    const write = (line) => {
      if (!usable()) return;
      // Input the tmux client has not taken yet is bounded too.
      if (client.stdin.writableLength > 1024 * 1024) return end(1008, 'input-too-fast');
      client.stdin.write(line);
    };
    let pending = '', held = null, heldBytes = 0, snapping = 0, waiting = false, drawn = Promise.resolve();
    // Control mode sends only new output, so a phone attaching to a running shell first gets the screen as it stands, and
    // the lines above it (the page keeps 2000).
    // O83: after a resize too. tmux reflows its own screen, but the terminal in the page reflows its
    // copy differently (lines that unwrap when it widens left blank rows at the top; a line tmux pushed up when it narrowed
    // stayed on screen), and its cursor is then not where tmux's is. So the page's copy is replaced by tmux's, scrollback
    // included, so a line a narrower size pushed off the top is still there above. Output that arrives meanwhile is held;
    // snapshots run one at a time, and resizes that land while one waits to start share it.
    // ponytail: output arriving during the capture can show twice; a redraw (Ctrl+L) clears it.
    const snapshot = () => {
      if (waiting) return;
      waiting = true; snapping++; held ??= [];
      drawn = drawn.then(() => { waiting = false; return Promise.all([tmux(['capture-pane', '-p', '-e', '-S', '-2000', '-t', '=' + session + ':']), tmux(['display-message', '-p', '-t', '=' + session + ':', '#{cursor_x} #{cursor_y}'])]); })
        .then(([screen, cursor]) => {
          const [x, y] = cursor.stdout.trim().split(' ').map(Number);
          send(Buffer.from('\x1b[3J\x1b[2J\x1b[H' + screen.stdout.replace(/\n$/, '').split('\n').join('\x1b[0m\r\n') + '\x1b[0m\x1b[' + (y + 1) + ';' + (x + 1) + 'H'));
        }, () => {})
        .finally(() => { if (--snapping) return; const queued = held; held = null; heldBytes = 0; queued.forEach(send); });
    };
    client.stdout.setEncoding('latin1');
    client.stdout.on('data', (chunk) => {
      const lines = (pending + chunk).split('\n');
      pending = lines.pop();
      for (const line of lines) {
        // tmux reports every new pane size, whichever client set it (this one, a phone, another window), once it has reflowed.
        if (line.startsWith('%layout-change ')) { snapshot(); continue; }
        const match = /^%output %\d+ (.*)$/.exec(line);
        if (!match) continue;
        const bytes = Buffer.from(match[1].replace(/\\([0-7]{3})/g, (_, octal) => String.fromCharCode(parseInt(octal, 8))), 'latin1');
        if (!held) send(bytes);
        else if ((heldBytes += bytes.length) > 8 * 1024 * 1024) end();
        else held.push(bytes);
      }
    });
    snapshot();
    client.stdin.on('error', () => {});
    let killed = false;
    client.once('exit', () => {
      if (killed) return;
      // The shell can exit between the lookup and attach-session; the ledger learns it here, not at the next attach.
      sessions().then((list) => { if (own && !list.includes(session)) db.prepare("UPDATE terminals SET state = 'stopped' WHERE id = ?").run(id); }, () => {})
        .finally(() => end(1000, 'terminal-ended'));
    });
    return {
      keys: (bytes) => write('send-keys -t =' + session + ': -H ' + [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join(' ') + '\n'),
      resize: (size) => write('refresh-client -C ' + size + '\n'),
      kill: () => { killed = true; client.kill(); },
    };
  });

  return {
    list: async () => { await ready(); return db.prepare('SELECT id, state, created FROM terminals ORDER BY created').all(); },
    create,
    stop,
    stopAll,
    attach,
    recovered,
    socket,
    tmux, // U11 Macros (macros.mjs) run in this same tmux server: one socket, one unit, one Stop All
    ensureServer,
    serverState: () => serverState(), // the unit's state: macros.mjs counts "no server" only when it is inactive or failed
  };
}

// Windows (issue #11): each terminal is a ConPTY shell the daemon holds. No terminal outlives the daemon: the shells,
// their pseudo consoles and their jobs sit inside the daemon's own Foundation job, so a daemon restart ends every one
// and the ledger marks them stopped at start. A closed window or dock only detaches: the shell keeps running, and the
// next attach gets its recent output replayed.
function conptyTerminals({ ledger, workspace, lifecycle, greeting }) {
  const db = ledger.db;
  db.exec(`CREATE TABLE IF NOT EXISTS terminals
    (id TEXT PRIMARY KEY, state TEXT NOT NULL, created INTEGER NOT NULL);`);
  db.prepare("UPDATE terminals SET state = 'stopped' WHERE state != 'stopped'").run();
  const live = new Map();
  // ponytail: replay is the last 256 KiB of raw output, which can start mid escape sequence; a redraw (cls) clears it.
  const REPLAY = 256 * 1024;

  async function create(body, start = {}) {
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return { status: 400, error: 'request-refused' };
    const release = lifecycle.begin();
    if (!release) return { status: 503, error: lifecycle.refusal() };
    const id = randomUUID();
    try {
      stillAuthorized();
      db.prepare("INSERT INTO terminals VALUES (?, 'starting', ?)").run(id, Date.now());
      let pty;
      // PowerShell always starts with -NoLogo (conpty.mjs); a hidden welcome message adds P9_NO_GREETING=1 for a profile to check.
      try { pty = await conpty.spawnPty({ cwd: start.cwd ?? workspace, env: { ...childEnv(), ...(start.phone ? { P9_PHONE: '1' } : {}), ...(greeting() ? {} : { P9_NO_GREETING: '1' }) } }); } catch (error) {
        // spawnPty undoes its own partial start, so nothing is left running.
        db.prepare("UPDATE terminals SET state = 'stopped' WHERE id = ?").run(id);
        return { status: 503, error: 'terminal-unavailable', reason: 'The Windows terminal did not start: ' + String(error.message).slice(0, 200) };
      }
      const terminal = { pty, attached: new Set(), replay: [], replayBytes: 0 };
      live.set(id, terminal);
      pty.output.on('data', (bytes) => {
        terminal.replay.push(bytes);
        terminal.replayBytes += bytes.length;
        while (terminal.replayBytes > REPLAY && terminal.replay.length > 1) terminal.replayBytes -= terminal.replay.shift().length;
        for (const { send } of terminal.attached) send(bytes);
      });
      pty.exited.then(() => {
        live.delete(id);
        db.prepare("UPDATE terminals SET state = 'stopped' WHERE id = ?").run(id);
        for (const { end } of terminal.attached) end(1000, 'terminal-ended');
      });
      if (start.typed) pty.write(Buffer.from(start.typed + (start.run ? '\r' : '')));
      db.prepare("UPDATE terminals SET state = 'running' WHERE id = ?").run(id);
      return { status: 201, terminal: id };
    } catch (error) {
      if (error.message === 'session-ended') { db.prepare("UPDATE terminals SET state = 'stopped' WHERE id = ?").run(id); throw error; }
      db.prepare("UPDATE terminals SET state = 'cleanup-failed' WHERE id = ?").run(id);
      return { status: 500, error: 'terminal-start-failed' };
    } finally { release(); }
  }

  async function stop(id) {
    if (!ID.test(id) || !db.prepare('SELECT id FROM terminals WHERE id = ?').get(id)) return { status: 404, error: 'unknown-terminal' };
    stillAuthorized();
    // The job ends the shell and everything it started, detached jobs included.
    await live.get(id)?.pty.kill();
    db.prepare("UPDATE terminals SET state = 'stopped' WHERE id = ?").run(id);
    return { status: 200, result: 'stopped' };
  }

  async function stopAll() {
    stillAuthorized();
    await Promise.all([...live.values()].map(({ pty }) => pty.kill()));
    db.prepare("UPDATE terminals SET state = 'stopped' WHERE state != 'stopped'").run();
    return 'stopped';
  }

  // Every attached socket sees the same output; the last resize sent wins.
  const attach = (id, ws, raw) => serve(ws, raw, conpty.boot, async ({ end, usable, send }) => {
    const terminal = ID.test(id) && live.get(id);
    if (!usable()) return end(1000, 'closed');
    if (!terminal) return end(4404, 'unknown-terminal');
    const viewer = { send, end };
    if (terminal.replayBytes) send(Buffer.concat(terminal.replay));
    terminal.attached.add(viewer);
    return {
      // Input the shell has not taken yet is bounded, as on Linux.
      keys: (bytes) => { if (terminal.pty.write(bytes) > 1024 * 1024) end(1008, 'input-too-fast'); },
      resize: (size) => terminal.pty.resize(...size.split('x').map(Number)),
      kill: () => terminal.attached.delete(viewer),
    };
  });

  return {
    list: async () => db.prepare('SELECT id, state, created FROM terminals ORDER BY created').all(),
    create,
    stop,
    stopAll,
    attach,
  };
}

// The lease clock on Linux: CLOCK_BOOTTIME in milliseconds. A Mac's is darwin.mjs's boot.
const uptime = mac?.boot ?? (() => Number(fs.readFileSync('/proc/uptime', 'latin1').split(' ')[0]) * 1000);

// One terminal socket (threat model surface 13), the same for every backend. open({ end, usable, send }) looks the
// terminal up and returns { keys(bytes), resize('<cols>x<rows>'), kill() }, or nothing once it has ended the socket.
// raw is the socket under ws: revoke, lock and session expiry destroy it, which sets raw.destroyed at once, while ws
// can still hand over frames it had already read. Every write to the shell checks it, so none of those frames runs.
async function serve(ws, raw, boot, open) {
  // The close handler goes on before the first await: a lock or revoke during the lookup must leave nothing attached.
  let session = null, ended = false;
  const end = (code, reason) => {
    ended = true;
    session?.kill();
    // No code: a client that stopped reading would never get a close frame through, so the socket is cut.
    if (code && ws.readyState === ws.OPEN) ws.close(code, reason); else ws.terminate();
  };
  ws.once('close', () => { ended = true; session?.kill(); });
  const usable = () => !ended && ws.readyState === ws.OPEN && !raw.destroyed;
  // During the lookup only a resize is kept (the last valid one). A key cannot be valid yet (no lease exists), so it
  // ends the socket unrun; nothing is queued. The socket is not paused, so a close frame sent meanwhile is still read.
  let size = null;
  let onMessage = (data, binary) => {
    if (ended) return;
    if (binary) return end(4408, 'stale-input');
    if (!(size = resizeFrame(String(data)))) end(1008, 'bad-control-frame');
  };
  ws.on('message', (data, binary) => onMessage(data, binary));
  const send = (bytes) => {
    // A client that stops reading must not grow the daemon without bound.
    if (ws.bufferedAmount + bytes.length > 8 * 1024 * 1024) return end();
    if (usable()) ws.send(bytes);
  };
  session = await open({ end, usable, send });
  if (!session) return;
  if (ended) return session.kill();
  // Input freshness (surface 13): every 2 s the daemon sends a new lease, {"lease":"<16 hex>"}, as a text frame, and
  // the phone starts each key frame with the 8 bytes of the newest lease it holds. The phone cannot know a lease before
  // the daemon sent it, so a key frame whose lease left more than 5 s ago was typed more than 5 s ago, however it was
  // delayed or reordered. It closes the socket with 4408, unrun. No lease, no input. boot() never jumps and keeps
  // counting while the laptop sleeps, unlike performance.now() and Date.now().
  const leases = new Map();
  const fresh = (sent) => boot() - sent <= 5000;
  const lease = () => {
    const value = randomBytes(8).toString('hex');
    for (const [key, sent] of leases) if (!fresh(sent)) leases.delete(key);
    leases.set(value, boot());
    if (usable()) ws.send(JSON.stringify({ lease: value }));
  };
  // Liveness only (pongs never touch input): a phone silent for 20 s is detached.
  let heard = performance.now();
  ws.on('pong', () => { heard = performance.now(); });
  const heartbeat = setInterval(() => {
    if (performance.now() - heard > 20000) return end(1001, 'no-pong');
    ws.ping();
    lease();
  }, 2000);
  ws.once('close', () => clearInterval(heartbeat));
  // Binary frames are leased keys; a text frame must be a resize, and anything else closes the socket (surface 13).
  onMessage = (data, binary) => {
    if (!usable()) return;
    if (!binary) {
      const next = resizeFrame(String(data));
      return next ? session.resize(next) : end(1008, 'bad-control-frame');
    }
    const frame = Buffer.from(data), sent = leases.get(frame.subarray(0, 8).toString('hex'));
    if (sent === undefined || !fresh(sent)) return end(4408, 'stale-input');
    if (frame.length > 8) session.keys(frame.subarray(8));
  };
  if (size) session.resize(size);
  lease();
}
