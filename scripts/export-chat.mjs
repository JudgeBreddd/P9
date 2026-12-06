// Exports one stored chat's shape for the /next replay test (test/ledger-replay-agent.mjs). Reads a P9 db read-only and
// writes JSON: the provider and each turn's user text and agent updates (the ACP session/update payloads as stored),
// with the gap before each update. Every string is scrubbed (letters to x, digits to 0, cut at 2000 characters; line
// breaks and markdown marks kept) except the fields that name a shape (sessionUpdate, kind, status, tool name...), and
// picture data becomes a 1-pixel PNG, so the file holds how a chat looks, never what it says. A tool name from an MCP
// server (mcp__<server>__<tool>) is scrubbed too: it names the user's own servers.
// Usage: node scripts/export-chat.mjs --db <p9.db> --chat <id> [--turns 20] [--updates 300] > test/fixtures/replay/<name>.json
import { DatabaseSync } from 'node:sqlite';
import { parseArgs } from 'node:util';

const { values: opt } = parseArgs({ options: { db: { type: 'string' }, chat: { type: 'string' }, turns: { type: 'string', default: '20' }, updates: { type: 'string', default: '300' } } });
if (!opt.db || !opt.chat) { console.error('usage: export-chat.mjs --db <p9.db> --chat <id>'); process.exit(2); }

const KEEP = new Set(['sessionUpdate', 'kind', 'status', 'type', 'mimeType', 'toolName', 'stopReason', 'toolCallId', 'messageId', 'role', 'priority']);
const PIXEL = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkqP9fDwAEhgGAWb1hgQAAAABJRU5ErkJggg==';
// The tilde too: a scrubbed path that starts at the home folder still reads as one to the local-path scan.
const word = (text) => text.slice(0, 2000).replace(/[\p{L}~]/gu, 'x').replace(/\p{N}/gu, '0');
export const scrub = (value, key) => {
  if (typeof value === 'string') return KEEP.has(key) && !value.startsWith('mcp__') ? value : word(value);
  if (Array.isArray(value)) return value.map((item) => scrub(item, key));
  if (!value || typeof value !== 'object') return value;
  if (value.type === 'image' && typeof value.data === 'string') return { ...value, data: PIXEL, mimeType: 'image/png', ...(value.uri ? { uri: word(value.uri) } : {}) };
  // A key that is not a plain field name (a path keying a patch tool's changes, an open _meta map) is scrubbed too.
  return Object.fromEntries(Object.entries(value).map(([k, v]) => [/^\w+$/.test(k) ? k : word(k), scrub(v, k)]));
};

const db = new DatabaseSync(opt.db, { readOnly: true });
const chat = db.prepare('SELECT provider FROM conversations WHERE id = ?').get(opt.chat);
if (!chat) { console.error('no such chat'); process.exit(1); }
const turns = [];
let turn = null, last = 0;
for (const { type, data, at } of db.prepare("SELECT type, data, at FROM events WHERE conversation = ? AND type IN ('user', 'update', 'turn-end') ORDER BY cursor").iterate(opt.chat)) {
  if (type === 'user') { turn = { user: word(JSON.parse(data).text ?? ''), updates: [] }; turns.push(turn); last = at; continue; }
  if (!turn) continue;
  if (type === 'turn-end') { turn = null; continue; }
  if (turn.updates.length < Number(opt.updates)) turn.updates.push({ gap: Math.max(0, at - last), update: scrub(JSON.parse(data)) });
  last = at;
}
process.stdout.write(JSON.stringify({ provider: chat.provider, turns: turns.filter((t) => t.updates.length).slice(0, Number(opt.turns)) }) + '\n');
