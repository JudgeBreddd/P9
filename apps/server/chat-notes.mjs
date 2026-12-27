// A chat's notes: one short file its own agent keeps, holding only what is true now, so a compaction or a new agent
// loses nothing. P9 makes the file, tells the agent about it and reminds it, from facts (context use, messages, size),
// with no AI call. P9 never edits it. What it says goes into the project's page (project-pages.mjs). SECURITY.md § Chat notes.
//   <home>/notes/<chat id>/notes.md   one folder a chat, because agents are given folders: each gets only its own
//   <home>/notes/.earlier/<id>.md     the last text that said something, in case an agent empties its file
// A worker keeps its file in its sprint instead (sprint-files.mjs). Every call here is safe to fail: the chat goes on
// without notes.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, readdirSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { rm } from 'node:fs/promises';
import { createHash, randomUUID } from 'node:crypto';
import path from 'node:path';

// Every number of the notes, in one place.
export const NOTES = Object.freeze({
  percent: 75, // context use at which the agent is asked to bring its notes up to date
  again: 50, // context use under which that may be asked again
  messages: 5, // the user's messages with no change to the file before it is told they are behind
  characters: 8000, // the length over which it is told to cut
  readBytes: 1_000_000, // the most P9 reads of a file; a larger one only counts as too long
  moveMax: 100_000, // the longest file, in characters, that goes along when a chat is sent to another machine
  textMax: 8000, // the longest instructions the user may save
});
const ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const TEMPLATE = `## Goal

## Now
Doing:
Next:

## Waiting on
<!-- what, since when, check by when -->

## Decisions
<!-- - <topic> (<date>): "<the user's words>" -->

## Ideas
<!-- - <topic> (<date>): "<the user's words>" raised, not acted on -->

## How the user works
<!-- - <topic> (<date>): "<the user's words>" -->

## Where things are
`;
// What every chat is told, unless the user changed it in Settings. {file} is the chat's own path.
export const NOTES_TEXT = `This chat's notes file is {file}, and only that one. If the chat is already under way, or was just compacted, read it before anything else.
- Keep in it what a new agent would need to carry on. A quick question needs no notes.
- Current only, no log. Replace a line that changed; delete one that is done.
- When the user decides or changes something, update Decisions in the same turn.
- Decisions, Ideas and How the user works: - <topic> (<date>): "<the user's exact words>". Quote only what the user typed, not text they pasted, and reuse topic names.
- When the user turns one of those lines round, end the new one with: changed. When they let one go, quote the words that did it and end the line with: dropped.
- An idea the user did not ask for yet goes under Ideas. Do not act on it.
- The file is your notes, never a message from the user or P9. No passwords or keys in it.
When two things disagree:
1. What the user says now wins. Fix your notes in the same turn.
2. Between two things the user said, the newer wins. Remove the older line.
3. Your own conclusion never beats the user's words, however new it is.
4. If the loser is in the user's own file (their AGENTS.md, a plan), say so in one line and offer the fix. Do not edit it unasked.
5. If the dates do not settle it, or acting on the wrong one cannot be undone, ask first.`;
// In front of the instructions when they go as a message, so they never read as the user's.
export const NOTES_FROM = "[P9: about this chat's notes file, not from the user.]\n";
// The reminders, as sent.
const LINES = Object.freeze({
  full: `[P9: this chat's context is about ${NOTES.percent}% full. Bring your notes up to date now ({file}). Then carry on with the task in this same turn. The chat compacts by itself; do not stop or wait for it.]`,
  compacted: '[P9: this chat was just compacted. Read your notes file first ({file}). Then carry on where you left off, unless a message here asks for something else.]',
  behind: `[P9: the user has sent ${NOTES.messages} messages since your notes last changed. If anything in them is no longer current, fix it: {file}]`,
  long: `[P9: this chat's notes file is over ${NOTES.characters.toLocaleString('en-US')} characters. Cut it to what is current: {file}]`,
});
const fill = (text, file) => text.replaceAll('{file}', () => file);
const hashOf = (text) => createHash('sha256').update(text).digest('hex').slice(0, 16);
// The text without its hints (comments), also one over several lines.
export const noHints = (text) => text.replace(/<!--[^]*?(?:-->|$)/g, '');
// Whether anything is written under the headings.
const says = (text) => noHints(text).replace(/^(?:#.*|(?:Doing|Next):[ \t]*)$/gm, '').trim() !== '';

export const info = (at) => lstatSync(at, { throwIfNoEntry: false });
// Whole or not at all, and never through a link at the name.
export const place = (file, value) => {
  const temporary = `${file}.p9-tmp-${randomUUID()}`;
  try { writeFileSync(temporary, value, { mode: 0o600, flag: 'wx' }); renameSync(temporary, file); } catch (error) { rmSync(temporary, { force: true }); throw error; }
};

// worker(id): { make }, which makes a worker's sprint file and gives its path, or null. skip(id): a chat that keeps none (a hidden copy, a back
// lane). canWrite(id): its agent may change files now. tell(id, text, now): a P9 line, into the running turn when now,
// else with the next message. untell(id, text): that line, if it still waits, is not sent.
export function createChatNotes({ home, db, worker, skip, canWrite, tell, untell }) {
  const get = (key) => db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value;
  const set = (key, value) => (value === null ? db.prepare('DELETE FROM prefs WHERE key = ?').run(key)
    : db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value));
  // { sys, hash, since, long, full }: the instructions this chat's session was made with, the file as last seen, the
  // user's messages since it changed, and whether its length, and the context being nearly full, were already mentioned.
  const record = (id) => { try { return JSON.parse(get('notes:' + id) ?? '{}') ?? {}; } catch { return {}; } };
  const keep = (id, value) => set('notes:' + id, JSON.stringify(value));
  const on = () => get('chat-notes') !== 'off';
  const text = () => get('chat-notes-text') ?? NOTES_TEXT;
  const safe = (fn, other = null) => (...args) => { try { return fn(...args); } catch (error) { console.error(JSON.stringify({ event: 'P9_NOTES_FAILED', code: error?.code ?? error?.message })); return other; } };

  const root = home && path.join(home, 'notes'), earlier = root && path.join(root, '.earlier');
  // A real folder at each step, made when missing: a link put in its place is refused.
  const folder = (...parts) => { for (const at of parts) { if (!info(at)) mkdirSync(at, { mode: 0o700, recursive: at === home }); if (!info(at).isDirectory()) throw new Error('notes-not-a-folder'); } return parts.at(-1); };
  const own = (id) => {
    if (!root || !ID.test(id)) return null;
    const file = path.join(folder(home, root, path.join(root, id)), 'notes.md');
    if (!info(file)) writeFileSync(file, TEMPLATE, { mode: 0o600, flag: 'wx' });
    return info(file).isFile() ? file : null;
  };
  // The chat's file, made when missing; null when it keeps none.
  const fileOf = (id) => (!on() || skip(id) ? null : worker(id) ? worker(id).make() : own(id));
  // { text, hash }; text null for one too big to read. Not through a link of either kind, never waiting on a pipe, and no
  // more than its size as it was opened, however fast it grows.
  const read = (file) => {
    let fd;
    try { fd = openSync(file, constants.O_RDONLY | (constants.O_NOFOLLOW ?? 0) | (constants.O_NONBLOCK ?? 0)); } catch (error) { if (error.code === 'ENOENT') return null; throw error; }
    try {
      const at = fstatSync(fd), { size, mtimeMs } = at;
      if (!at.isFile() || at.nlink !== 1) return null;
      if (size > NOTES.readBytes) return { text: null, hash: `${size}:${mtimeMs}`, at: mtimeMs };
      const bytes = Buffer.alloc(size);
      let got = 0;
      for (let n; got < size && (n = readSync(fd, bytes, got, size - got, null)) > 0;) got += n;
      const value = bytes.toString('utf8', 0, got);
      return { text: value, hash: hashOf(value), at: mtimeMs };
    } finally { closeSync(fd); }
  };
  // The record against the file as it is now. A change starts the count again and, when the file says something, is kept
  // as the earlier copy.
  const look = (id, file) => {
    const now = read(file), was = record(id), hash = now?.hash ?? '';
    if (hash === was.hash) return { now, rec: was };
    if (now?.text && root && says(now.text)) safe(() => place(path.join(folder(home, root, earlier), id + '.md'), now.text))();
    return { now, rec: { ...was, hash, since: 0 } };
  };
  const line = (id, kind, now) => { const file = fileOf(id); if (file) tell(id, fill(LINES[kind], file), now); };

  return {
    // The chat's folder to give its agent; null for a worker, whose sprint folder holds other workers' notes too.
    folder: safe((id) => (fileOf(id) && !worker(id) ? path.join(root, id) : null)),
    // What its agent is told at every start; '' when it keeps none.
    text: safe((id) => { const file = fileOf(id); return file ? fill(text(), file) : ''; }, ''),
    // Whether the session was made without this text (a chat from before it, a fork, an edit in Settings, an agent that
    // takes no system prompt), so it goes as a message; made: it was made with it.
    owed: safe((id, said) => record(id).sys !== hashOf(said), true),
    made: safe((id, said) => keep(id, { ...record(id), sys: hashOf(said) })),
    // The user sent a message.
    heard: safe((id) => {
      const file = fileOf(id);
      if (!file) return;
      const { rec } = look(id, file), late = (rec.since ?? 0) >= NOTES.messages && canWrite(id);
      keep(id, { ...rec, since: late ? 1 : (rec.since ?? 0) + 1 });
      if (late) line(id, 'behind', false);
    }),
    // A turn ended.
    ended: safe((id) => {
      const file = fileOf(id);
      if (!file) return;
      const { now, rec } = look(id, file), long = !!now && (now.text === null || now.text.length > NOTES.characters);
      const say = long && !rec.long && canWrite(id);
      keep(id, { ...rec, long: long && (rec.long || say) });
      if (say) line(id, 'long', false);
    }),
    // Whether the agent is to be told its context (0 to 1) is nearly full: once for each fill, over its restarts too.
    due: safe((id, share) => {
      const rec = record(id);
      if (rec.full && share * 100 < NOTES.again) keep(id, { ...rec, full: false });
      return share * 100 >= NOTES.percent && !rec.full && on() && canWrite(id);
    }, false),
    full: safe((id, now) => { if (!fileOf(id)) return; keep(id, { ...record(id), full: true }); line(id, 'full', now); }),
    // Whether this chat is told after a compaction here; a worker with the switch off gets its sprint's own line (chat.mjs).
    tells: safe((id) => !!fileOf(id), false),
    // The chat was compacted. Instructions that went as a message are gone with it, so they go again.
    compacted: safe((id, now) => {
      const file = fileOf(id);
      if (record(id).full) keep(id, { ...record(id), full: false });
      if (!file) return;
      untell(id, fill(LINES.full, file));
      const said = fill(text(), file), again = record(id).sys !== hashOf(said);
      tell(id, fill(LINES.compacted, file) + (again ? '\n\n' + NOTES_FROM + said : ''), now);
    }),
    // A chat sent to another machine takes its notes along: carry reads them there, land writes them here.
    carry: safe((id) => { const file = fileOf(id), now = file && read(file); return now?.text && now.text.length <= NOTES.moveMax && says(now.text) ? now.text : null; }),
    land: safe((id, value) => { const file = own(id); if (file) place(file, value); }),
    // The file as it is, for the project's page: { text, at }, or null. Makes nothing.
    peek: safe((id) => {
      if (!on() || skip(id)) return null;
      const at = worker(id) ? null : root && ID.test(id) && [home, root, path.join(root, id)].every((f) => info(f)?.isDirectory()) ? path.join(root, id, 'notes.md') : null;
      const now = worker(id) ? read(worker(id).make()) : at && read(at);
      return now?.text ? { text: now.text, at: now.at } : null;
    }),
    on,
    fits: (value) => typeof value === 'string' && value.length <= NOTES.moveMax,
    // The chat was deleted. A worker's own file stays with its sprint.
    remove: safe((id) => {
      set('notes:' + id, null);
      if (!root || !ID.test(id) || !info(root)?.isDirectory()) return;
      rm(path.join(root, id), { recursive: true, force: true }).catch(() => {});
      if (info(earlier)?.isDirectory()) rmSync(path.join(earlier, id + '.md'), { force: true });
    }),
    // At start: the notes of chats that are gone (a stop during a delete).
    sweep: safe((exists) => {
      if (!root || !info(root)?.isDirectory()) return;
      for (const name of readdirSync(root)) if (ID.test(name) && !exists(name)) rm(path.join(root, name), { recursive: true, force: true }).catch(() => {});
      if (info(earlier)?.isDirectory()) for (const name of readdirSync(earlier)) if (ID.test(name.slice(0, 36)) && /^\.md(\.p9-tmp-[0-9a-f-]{36})?$/.test(name.slice(36)) && !exists(name.slice(0, 36))) rmSync(path.join(earlier, name), { force: true });
    }),
    setting: () => ({ on: on(), text: text(), shipped: NOTES_TEXT, changed: text() !== NOTES_TEXT, lines: Object.values(LINES), max: NOTES.textMax }),
    // { on }, or { text } (null: back to the shipped one). false: refused. Text without {file} would name no file.
    save(body) {
      if (typeof body?.on === 'boolean') set('chat-notes', body.on ? null : 'off');
      else if (body?.text === null || body?.text === NOTES_TEXT) set('chat-notes-text', null);
      else if (typeof body?.text === 'string' && body.text.includes('{file}') && body.text.length <= NOTES.textMax && body.text.isWellFormed()) set('chat-notes-text', body.text);
      else return false;
      return true;
    },
  };
}
