// The chats Claude Code and Codex kept on this computer before P9 (SECURITY.md § Earlier chats): finds them, works out
// which project each belongs to, and reads one chat's words. It only reads. It runs as a worker thread, so a long file
// never holds up the daemon. Text is secret-scanned (memory.mjs scrub) before it leaves the worker.
// Imports only Node's standard library and memory.mjs: the worker loads this file on its own (bundle-daemon.mjs).
import { closeSync, existsSync, openSync, readdirSync, readSync, realpathSync, statSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { Worker, isMainThread, parentPort, workerData } from 'node:worker_threads';
import { scrub } from './memory.mjs';

const CLAUDE = 'claude', CODEX = 'codex';
export const LIMITS = { days: 90, chats: 300, messages: 2, perProject: 3, share: 0.6, own: 0.1, title: 120, user: 100_000, agent: 200_000 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MAX_LINE = 64 << 20; // a longer line (pictures in it) is passed by
const MAX_PATH = 4096, MAX_COMMAND = 20_000; // characters; a longer path is no path, and of a longer command only the start is read
const MAX_DEEP = 40; // folders below the start that are looked at
const WAIT = { scan: 600_000, read: 60_000 }; // ms a worker gets for one request

// --- Lines ---
// Split on the newline byte only: readline also splits on characters that JSON text may hold.
function* rows(file) {
  const fd = openSync(file, 'r'), chunk = Buffer.allocUnsafe(1 << 20);
  const parsed = (line) => { try { const row = JSON.parse(line.toString('utf8')); return row && typeof row === 'object' ? row : null; } catch { return null; } };
  let parts = [], size = 0;
  try {
    for (let n; (n = readSync(fd, chunk, 0, chunk.length, null)) > 0;) {
      let from = 0;
      for (let at; (at = chunk.subarray(0, n).indexOf(10, from)) >= 0; from = at + 1) {
        const row = size + at - from > MAX_LINE ? null : parsed(size ? Buffer.concat([...parts, chunk.subarray(from, at)]) : chunk.subarray(from, at));
        parts = []; size = 0;
        if (row) yield row;
      }
      size += n - from;
      if (size > MAX_LINE) parts = []; else if (n > from) parts.push(Buffer.from(chunk.subarray(from, n)));
    }
    const row = size && size <= MAX_LINE ? parsed(Buffer.concat(parts)) : null;
    if (row) yield row;
  } finally { closeSync(fd); }
}

// --- Words ---
// What the apps put into a user's message themselves. A message that starts with one of these is not the user's.
const INJECTED = /^(?:<(?:command-|local-command|bash-|task-notification|environment_context|user_instructions|turn_aborted|permissions |collaboration_mode|skill>|subagent_)|# AGENTS\.md instructions|\[Request interrupted|\[Image: )/;
// The text without the blocks an app put in, each from its tag to the closing one. One pass: a tag with no closing one is looked
// for once, and after 20 such tags the rest stays as it is.
function withoutTags(text) {
  const open = /<(system-reminder|ide_[a-z_]+)>/g, never = new Set();
  let out = '', from = 0;
  for (let m; never.size < 20 && (m = open.exec(text));) {
    if (never.has(m[1])) continue;
    const end = text.indexOf(`</${m[1]}>`, open.lastIndex);
    if (end < 0) { never.add(m[1]); continue; }
    out += text.slice(from, m.index);
    from = open.lastIndex = end + m[1].length + 3;
  }
  return out + text.slice(from);
}
export function ownWords(text) {
  let own = withoutTags(text).trim();
  if (own.startsWith('# Context from my IDE setup')) own = /(?:^|\n)## My request[^\n]*\n([\s\S]*)$/.exec(own)?.[1].trim() ?? '';
  return INJECTED.test(own) ? '' : own;
}
const joined = (content, types) => (typeof content === 'string' ? content
  : Array.isArray(content) ? content.filter((b) => types.includes(b?.type) && typeof b.text === 'string').map((b) => b.text).join('\n\n') : '');
// Never between the two halves of a character.
export const cutAt = (text, max) => (text.length <= max ? text : text.slice(0, /[\uD800-\uDBFF]/.test(text[max - 1]) ? max - 1 : max));
// Scanned first and cut after: a secret cut in half would pass the scan. A text too long to scan whole may be cut in a secret
// before the scan too, so what was next to that cut is dropped: the scan can shorten the text enough to bring it below max.
const clean = (text, max) => { const all = scrub(cutAt(text, max * 2)); return cutAt(text.length > max * 2 ? all.slice(0, -20_000) : all, max); };

// --- What a tool call touched: [{ edit, paths }], one per command, file read or file changed ---
const TOKEN = /[^\s'"`;|&<>()=,[\]{}]+/g;
const full = (name, cwd) => {
  let p = name.replace(/\$HOME\b|\$\{HOME\}/g, () => home);
  if (p === '~' || /^~[\\/]/.test(p)) p = home + p.slice(1);
  if (!path.isAbsolute(p)) { if (p.includes('://')) return null; p = path.join(cwd, p); }
  return path.normalize(p);
};
function commandPaths(command, cwd, start) {
  const out = new Set(cwd === start ? [] : [cwd]);
  let now = cwd;
  for (const part of command.slice(0, MAX_COMMAND).split(/\n|&&|;|\|\|/)) {
    if (now.length > MAX_PATH) break;
    const cd = /^\s*cd\s+['"]?([^\s'"]+)/.exec(part);
    if (cd) { now = full(cd[1], now) ?? now; out.add(now); continue; }
    for (const [token] of part.matchAll(TOKEN)) {
      if (token.length > 400 || token.startsWith('-') || !token.includes('/') && !token.includes(path.sep)) continue;
      const p = full(token.replace(/[:.]+$/, ''), now);
      if (p) out.add(p);
    }
  }
  return [...out];
}
const STRING = String.raw`("(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'|` + '`(?:\\\\.|[^`\\\\])*`)';
const CMD = new RegExp(String.raw`["']?\bcmd["']?\s*:\s*` + STRING, 'gs'), WORKDIR = new RegExp(String.raw`["']?\bworkdir["']?\s*:\s*` + STRING, 's');
const unescaped = (text) => text.replace(/\\(u[0-9a-fA-F]{4}|[\s\S])/g, (_, c) => (c.length > 1 ? String.fromCharCode(parseInt(c.slice(1), 16)) : { n: '\n', t: '\t', r: '\r' }[c] ?? c));
const PATCHED = /\*\*\* (?:Update|Add|Delete) File: ([^\n"'`]+)/g;
// Codex: a shell call's JSON, a patch, or a line of code that holds commands and patches as strings.
function codexActs(p, cwd, start) {
  const raw = typeof p.input === 'string' ? p.input : typeof p.arguments === 'string' ? p.arguments : JSON.stringify(p.action ?? {});
  const plain = [...raw.matchAll(PATCHED)].some((m) => raw[m.index + m[0].length] === '\n');
  const acts = [...(plain ? raw : unescaped(raw)).matchAll(PATCHED)].map((m) => ({ edit: true, paths: [full(m[1].trim(), cwd)] }));
  const run = (command, dir) => { if (command && !command.includes('*** Begin Patch')) acts.push({ edit: false, paths: commandPaths(command, dir ? full(dir, cwd) ?? cwd : cwd, start) }); };
  let call = null;
  try { call = JSON.parse(raw); } catch {}
  if (call && typeof call === 'object') {
    const command = call.command ?? call.cmd;
    run(Array.isArray(command) ? command.join(' ') : typeof command === 'string' ? command : '', typeof call.workdir === 'string' ? call.workdir : null);
  } else {
    const found = [...raw.matchAll(CMD)];
    found.forEach((m, i) => {
      const after = m.index + m[0].length, dir = WORKDIR.exec(raw.slice(after, Math.min(found[i + 1]?.index ?? raw.length, after + 400)))
        ?? WORKDIR.exec(raw.slice(Math.max(i ? found[i - 1].index + found[i - 1][0].length : 0, m.index - 300), m.index));
      run(unescaped(m[1].slice(1, -1)), dir && unescaped(dir[1].slice(1, -1)));
    });
  }
  return acts;
}
function claudeActs(block, cwd, start) {
  const input = block.input ?? {}, file = [input.file_path, input.notebook_path, input.path].find((f) => typeof f === 'string');
  if (block.name === 'Bash') return typeof input.command === 'string' ? [{ edit: false, paths: commandPaths(input.command, cwd, start) }] : [];
  const edit = ['Edit', 'Write', 'MultiEdit', 'NotebookEdit'].includes(block.name);
  return file && (edit || ['Read', 'Grep', 'Glob', 'LS'].includes(block.name)) ? [{ edit, paths: [full(file, cwd)] }] : [];
}

// --- One chat, both apps alike. on: { start(cwd), user(text, at), agent(text, at), act(act), title(text) } ---
function readClaude(file, on) {
  let start = null, cwd = null, made = null;
  for (const row of rows(file)) {
    if (row.type === 'custom-title' && typeof row.customTitle === 'string') on.title(row.customTitle);
    else if (row.type === 'ai-title' && typeof row.aiTitle === 'string') made = row.aiTitle;
    if (row.isSidechain || (row.type !== 'user' && row.type !== 'assistant')) continue;
    if (typeof row.cwd === 'string') { cwd = row.cwd; if (!start) on.start(start = cwd); }
    const content = row.message?.content, at = Date.parse(row.timestamp) || null;
    if (row.type === 'user') {
      if (row.isMeta || row.isCompactSummary || (row.origin?.kind ?? 'human') !== 'human' || Array.isArray(content) && content.some((b) => b?.type === 'tool_result')) continue;
      on.user(joined(content, ['text']), at);
    } else {
      if (!row.isApiErrorMessage && row.message?.model !== '<synthetic>') on.agent(joined(content, ['text']), at);
      if (cwd && Array.isArray(content)) for (const block of content) if (block?.type === 'tool_use') claudeActs(block, cwd, start).forEach(on.act);
    }
  }
  if (made) on.title(made, true);
}
function readCodex(file, on) {
  let start = null, cwd = null;
  for (const row of rows(file)) {
    const p = row.payload ?? {}, at = Date.parse(row.timestamp) || null;
    if ((row.type === 'session_meta' || row.type === 'turn_context') && typeof p.cwd === 'string') { cwd = p.cwd; if (!start) on.start(start = cwd); }
    else if (row.type === 'event_msg' && p.type === 'item_completed' && p.item?.type === 'UserMessage') on.user(joined(p.item.content, ['text', 'input_text']), at, 'event');
    else if (row.type === 'event_msg' && p.type === 'user_message' && typeof p.message === 'string') on.user(p.message, at, 'event');
    else if (row.type === 'response_item' && p.type === 'message') {
      if (p.role === 'user') on.user(joined(p.content, ['input_text', 'text']), at, 'item');
      else if (p.role === 'assistant') on.agent(joined(p.content, ['output_text', 'text']), at);
    } else if (row.type === 'response_item' && cwd && ['function_call', 'custom_tool_call', 'local_shell_call'].includes(p.type)) codexActs(p, cwd, start).forEach(on.act);
  }
}
// The turns, in order. Codex writes a user's message up to three ways: its events say it cleanly, so the items that go to
// the model, with what the app added, count only in a file with no event. The same words twice with no reply between are one message.
function turnsOf({ provider, file }, { start = () => {}, act = () => {}, title = () => {} } = {}) {
  const all = [];
  (provider === CLAUDE ? readClaude : readCodex)(file, { start, act, title,
    user: (text, at, from) => { const own = ownWords(text); if (own) all.push({ role: 'user', text: own, at, from }); },
    agent: (text, at) => { if (text.trim()) all.push({ role: 'agent', text: text.trim(), at }); } });
  const events = all.some((t) => t.from === 'event'), out = [];
  let said = new Set();
  for (const turn of all) {
    if (turn.role === 'agent') said = new Set();
    else if (events && turn.from === 'item' || turn.from && said.has(turn.text)) continue;
    else said.add(turn.text);
    out.push(turn);
  }
  return out;
}

// --- Who made it: a reason to leave it out, or null ---
function madeBy(provider, file) {
  let seen = 0;
  for (const row of rows(file)) {
    if (provider === CODEX) {
      const p = row.type === 'session_meta' ? row.payload ?? {} : null;
      if (!p) return { why: 'short' };
      const app = String(p.originator ?? ''), more = { session: p.id };
      if (p.source && typeof p.source === 'object') return { ...more, why: 'subagent' };
      if (/exec/i.test(app) || p.source === 'exec') return { ...more, why: 'automated' };
      return { ...more, why: /^p9|acp|sdk|mcp/i.test(app) || p.source === 'mcp' ? 'app' : null };
    }
    if (typeof row.entrypoint === 'string') return { why: row.entrypoint === 'sdk-cli' ? 'automated' : row.entrypoint.startsWith('sdk') ? 'app' : null };
    if ((row.type === 'user' || row.type === 'assistant') && ++seen > 20) break; // an older file says nothing of it
  }
  return { why: null };
}

// --- Which project ---
const STRONG = new Set(['.git', 'AGENTS.md', 'CLAUDE.md']);
const BUILD = /^(?:package\.json|pyproject\.toml|setup\.py|requirements\.txt|Cargo\.toml|go\.mod|Makefile|CMakeLists\.txt|pom\.xml|build\.gradle(?:\.kts)?|Gemfile|composer\.json|deno\.jsonc?|mix\.exs|Package\.swift|pubspec\.yaml|.+\.(?:sln|csproj|xcodeproj))$/;
export function folders() {
  const kept = new Map();
  return (dir) => {
    if (!kept.has(dir)) {
      let names = [];
      try { names = readdirSync(dir); } catch {}
      kept.set(dir, { strong: names.some((n) => STRONG.has(n)), build: names.some((n) => BUILD.test(n)) });
    }
    return kept.get(dir);
  };
}
// The folder a file says its chat started in, or null: a relative one says nothing, and a network one is never opened.
export const localStart = (start, p = path) => (typeof start === 'string' && start.length <= MAX_PATH && p.isAbsolute(start) && !/^[\\/]{2}/.test(start) ? p.normalize(start) : null);
const below = (dir, root) => { const r = path.relative(root, dir); return r !== '' && r !== '..' && !r.startsWith('..' + path.sep) && !path.isAbsolute(r); };
// The project folder a path belongs to, strictly below start. Hidden and installed folders (.git, node_modules) are part of the one that holds them.
function ownerOf(p, start, marks) {
  if (!below(p, start)) return null;
  let dir = start;
  const line = [];
  for (const part of path.relative(start, p).split(path.sep, MAX_DEEP)) { if (part.startsWith('.') || part === 'node_modules') break; line.push(dir = path.join(dir, part)); }
  line.reverse();
  return line.find((d) => marks(d).strong || marks(d).build && !line.some((up) => marks(up).strong)) ?? null;
}
// A folder's real path: a link to it, or its short name on Windows, is the same folder. One that is not there stays as it is.
const real = (dir) => { try { return dir && realpathSync.native(dir); } catch { return dir; } };
// The project folder a chat started in: the nearest one at or above its start, below home.
function startedIn(start, marks) {
  if (!existsSync(start)) return null;
  const top = (d) => d === home || below(home, d) || path.dirname(d) === d, line = [];
  for (let dir = start; !top(dir); dir = path.dirname(dir)) line.push(dir);
  return line.find((d) => marks(d).strong) ?? line.find((d) => marks(d).build) ?? null;
}
function scorer(start, marks) {
  const points = new Map();
  let own = 0;
  const add = (act) => {
    const worth = act.edit ? 3 : 1, to = new Set();
    let mine = false;
    for (const p of act.paths) {
      if (!p || p.length > MAX_PATH || !below(p, start)) continue;
      const folder = ownerOf(p, start, marks);
      if (folder) to.add(folder); else mine ||= act.edit || existsSync(p);
    }
    for (const folder of to) points.set(folder, (points.get(folder) ?? 0) + worth);
    if (mine) own += worth;
  };
  // Points on files in no project are kept apart: they do not count against a project's share.
  const result = () => {
    const total = [...points.values()].reduce((a, b) => a + b, 0), [folder, most] = [...points].sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
    return { clear: total && most / total >= LIMITS.share ? folder : null, own, total: own + total };
  };
  return { add, result };
}
// chats: [{ start, clear, own, total }]. joined: folders P9 has a project on. Gives each chat its folder, or null.
export function place(found, joined, marks = folders()) {
  const chats = found.map((c) => ({ ...c, clear: real(c.clear) }));
  const base = new Map(chats.map((c) => [c, real(startedIn(c.start, marks))])), shared = new Set();
  for (const folder of new Set(base.values())) {
    if (!folder) continue;
    const here = chats.filter((c) => base.get(c) === folder && c.clear), inner = new Set(here.map((c) => c.clear).filter((f) => marks(f).strong));
    const sum = (key) => here.reduce((n, c) => n + c[key], 0);
    if (marks(folder).build) continue; // a package or build file of its own makes it one project, whatever its packages hold
    if (inner.size > 1 || inner.size === 1 && here.filter((c) => inner.has(c.clear)).length >= LIMITS.perProject && sum('own') < LIMITS.own * sum('total')) shared.add(folder);
  }
  const picks = chats.map((c) => { const at = base.get(c), pick = at && !shared.has(at) ? at : c.clear; return pick && !shared.has(pick) ? pick : null; });
  const count = Map.groupBy(picks, (p) => p);
  return picks.map((p) => (p && (joined.has(p) || count.get(p).length >= LIMITS.perProject) ? p : null));
}

// --- The worker ---
let home = os.homedir(); // the worker's own is set from its workerData
function files() {
  const list = (dir) => { try { return readdirSync(dir); } catch { return []; } }, out = [];
  const add = (provider, file, more) => { try { const s = statSync(file); if (s.isFile()) out.push({ provider, file, changed: s.mtimeMs, ...more }); } catch {} };
  const claude = path.join(home, '.claude', 'projects'), codex = path.join(home, '.codex', 'sessions');
  for (const folder of list(claude)) for (const name of list(path.join(claude, folder))) {
    if (!name.endsWith('.jsonl')) continue;
    const session = name.slice(0, -6);
    if (UUID.test(session)) add(CLAUDE, path.join(claude, folder, name), { session });
    else if (name.startsWith('agent-')) add(CLAUDE, path.join(claude, folder, name), { why: 'subagent' });
  }
  for (const y of list(codex)) for (const m of list(path.join(codex, y))) for (const d of list(path.join(codex, y, m))) for (const name of list(path.join(codex, y, m, d)))
    if (/^rollout-.+\.jsonl$/.test(name)) add(CODEX, path.join(codex, y, m, d, name));
  return out;
}
// known: { session: why }, the sessions P9 has or was told to drop. projects: folders P9 has a project on.
// apart: P9's own folders. look: false opens none of the chats' folders, so no chat gets one. Gives { chats, left: { why: count } }.
function scan({ known, projects, apart, now, look = true }) {
  const left = {}, chats = [], marks = folders(), since = now - LIMITS.days * 86_400_000, names = new Map();
  const drop = (why) => { left[why] = (left[why] ?? 0) + 1; };
  const temp = [os.tmpdir(), real(os.tmpdir()), '/tmp', '/var/tmp', '/private/tmp', '/private/var/folders'];
  const inside = (dir, roots) => roots.some((r) => dir === r || below(dir, r));
  try { for (const row of rows(path.join(home, '.codex', 'session_index.jsonl'))) if (typeof row.thread_name === 'string') names.set(row.id, row.thread_name); } catch {}
  for (const f of files()) {
    try {
      const made = f.why ? f : madeBy(f.provider, f.file), session = f.session ?? made.session;
      if (made.why === 'subagent' || made.why === 'automated') { drop(made.why); continue; }
      if (typeof session !== 'string' || !UUID.test(session)) { drop(made.why ?? 'short'); continue; }
      if (Object.hasOwn(known, session)) { drop(known[session]); continue; }
      if (made.why) { drop(made.why); continue; }
      if (f.changed < since) { drop('old'); continue; }
      let start = null, score = null, title = f.provider === CODEX ? names.get(session) : null;
      const turns = turnsOf(f, { start: (cwd) => { start = localStart(cwd); if (start) score = scorer(start, marks); }, act: (a) => look && score?.add(a), title: (text, spare) => { if (!spare || !title) title = text; } });
      const said = turns.filter((t) => t.role === 'user'), times = turns.map((t) => t.at).filter(Boolean);
      if (!start) { drop('short'); continue; }
      if (inside(start, apart) || said.some((t) => t.text.startsWith('[P9:'))) { drop('app'); continue; }
      if (inside(start, temp) && !inside(home, temp)) { drop('temp'); continue; }
      if (said.length < LIMITS.messages || !times.length) { drop('short'); continue; }
      const last = Math.max(...times.slice(-50));
      if (last < since) { drop('old'); continue; }
      chats.push({ provider: f.provider, session, file: f.file, start, first: times[0], last, messages: said.length,
        title: title?.trim() || said[0].text, ...score.result() });
    } catch { drop('unreadable'); }
  }
  chats.sort((a, b) => b.last - a.last);
  for (let extra = chats.length - LIMITS.chats; extra > 0; extra--) { chats.pop(); drop('many'); }
  const at = look ? place(chats, new Set(projects), marks) : [];
  return { left, chats: chats.map(({ clear, own, total, title, ...chat }, i) => ({ ...chat, title: cutAt(clean(title, LIMITS.user).replace(/\s+/g, ' ').trim(), LIMITS.title), folder: at[i] ?? null })) };
}
if (!isMainThread && workerData?.p9OldChats) {
  home = workerData.home;
  parentPort.on('message', (ask) => {
    try {
      parentPort.postMessage({ ok: ask.scan ? scan(ask.scan)
        : turnsOf(ask.read).map((t) => ({ role: t.role, at: t.at, text: clean(t.text, t.role === 'user' ? LIMITS.user : LIMITS.agent) })) });
    } catch (error) { parentPort.postMessage({ error: error?.code ?? 'unreadable' }); } // never its message: it may hold a path
  });
}

// Main thread: one worker, asked one thing at a time. One that stops, or takes longer than wait, fails what it was asked; the
// next request gets a new one, so one bad file does not fail the rest.
export function openOldChats({ home: from, wait = WAIT }) {
  let worker = null, waiting = null, closed = false;
  const settle = (error, value) => { const w = waiting; waiting = null; if (w) { clearTimeout(w.timer); error ? w.reject(error) : w.resolve(value); } };
  const start = () => {
    const mine = new Worker(new URL('./old-chats.mjs', import.meta.url), { workerData: { p9OldChats: true, home: from } });
    const over = (error) => { if (worker === mine) { worker = null; settle(error); } };
    mine.unref();
    mine.on('message', (m) => { if (worker === mine) settle(m.error ? new Error(m.error) : null, m.ok); });
    mine.on('error', over);
    mine.on('exit', () => over(new Error('old-chats-stopped')));
    return mine;
  };
  const ask = (kind, value) => new Promise((resolve, reject) => {
    if (closed || waiting) return reject(new Error(closed ? 'old-chats-stopped' : 'busy'));
    worker ??= start();
    waiting = { resolve, reject, timer: setTimeout(() => { const slow = worker; worker = null; slow.terminate(); settle(new Error('old-chats-slow')); }, wait[kind]) };
    waiting.timer.unref();
    worker.postMessage({ [kind]: value });
  });
  return { scan: (options) => ask('scan', options), read: ({ provider, file }) => ask('read', { provider, file }),
    async close() { closed = true; const last = worker; await last?.terminate(); } };
}
