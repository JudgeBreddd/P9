// What the chats' notes add up to: one line for each decision and idea of a project (or of the chats outside one), and
// each chat's lines on how the user works. Read from the notes files the agents keep, checked against what the user
// really wrote, with no AI call. SECURITY.md § Project memory.
import { randomUUID } from 'node:crypto';
import { noHints } from './chat-notes.mjs';
import { scrub } from './memory.mjs';

export const MEMORY = Object.freeze({
  topic: 80, // characters of a topic
  words: 600, // characters of a line's words; a longer quote is cut, so it is the agent's reading
  lines: 200, // the most lines kept from one chat, and read from one file
  spans: 200, // the most typed pieces of one message
});

// --- What the user typed. typed: [[from, to], ...], the pieces of a message's text that were typed, in order; anything
// else in it was pasted, picked or put there by the app. A message without it counts as nobody's words.
export const typedOk = (typed, text) => {
  if (!Array.isArray(typed) || !typed.length || typed.length > MEMORY.spans) return false;
  let last = 0;
  for (const span of typed) {
    if (!Array.isArray(span) || span.length !== 2 || !span.every(Number.isSafeInteger) || span[0] < last || span[1] <= span[0] || span[1] > text.length) return false;
    last = span[1];
  }
  return true;
};
// Several messages sent as one, joined by gap.
export const joinTyped = (bodies, gap) => {
  const all = [];
  let at = 0;
  for (const body of bodies) { for (const [from, to] of body.typed ?? []) all.push([at + from, at + to]); at += body.text.length + gap; }
  return all.length && all.length <= MEMORY.spans ? all : undefined;
};

// --- A notes file, read. ---
const SECTIONS = { goal: 'goal', now: 'now', 'waiting on': 'waiting', decisions: 'decision', ideas: 'idea', 'how the user works': 'habit' };
const DATED = /^(.+?)\s*\((\d{4}-\d{2}-\d{2})[^()]*\)\s*:\s*(.*)$/s, PLAIN = /^([^:"“”]+?)\s*:\s*(.*)$/s;
const day = (text) => { const at = Date.parse(text + 'T00:00:00Z'); return Number.isFinite(at) && new Date(at).toISOString().startsWith(text) ? text : null; };
// One name for a topic, however it is written: no case, marks or doubled spaces.
export const keyOf = (topic) => topic.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
const flat = (text) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
// Cut without leaving half a character.
const cut = (text, max) => (text.length <= max ? text : text.slice(0, max - 1).toWellFormed().replace(/\uFFFD$/, '') + '…');
// "- <topic> (<date>): "<words>" <mark>". quote: the words were given as the user's. mark: changed or dropped.
function lineOf(kind, text) {
  const m = DATED.exec(text), plain = m ? null : PLAIN.exec(text);
  if (!m && !plain) return null;
  const topic = cut(flat((m ?? plain)[1].replace(/\*\*|`/g, '')), MEMORY.topic), key = keyOf(topic), rest = flat(m ? m[3] : plain[2]);
  const q = /^["“”](.+)["“”](.*)$/.exec(rest), tail = (q ? q[2] : rest).trim();
  const mark = /(?:^|[\s(,;-])(changed|dropped)[).]*$/i.exec(tail)?.[1].toLowerCase() ?? null;
  const words = q ? q[1].trim() : mark ? rest.replace(/[\s(,;-]*(?:changed|dropped)[).]*$/i, '') : rest;
  if (!key || (!words && mark !== 'dropped')) return null;
  return { kind, topic, key, words: cut(words, MEMORY.words), date: m ? day(m[2]) : null, quote: !!q && words.length <= MEMORY.words, mark };
}
export function readNotes(text) {
  const out = { goal: '', now: '', waiting: [], lines: [] };
  let at = null, item = null;
  const done = () => {
    if (item === null) return;
    if (at === 'waiting') { if (out.waiting.length < MEMORY.lines) out.waiting.push(flat(item)); }
    else if (out.lines.length < MEMORY.lines) { const line = lineOf(at, item); if (line) out.lines.push(line); }
    item = null;
  };
  for (const raw of noHints(text).split(/\r?\n/)) {
    const head = /^#{1,6}\s+(.*?)\s*#*$/.exec(raw);
    if (head) { done(); at = SECTIONS[keyOf(head[1])] ?? null; continue; }
    if (!at) continue;
    if (at === 'goal' || at === 'now') { out[at] += raw + '\n'; continue; }
    const bullet = /^\s*[-*+]\s+(.*)$/.exec(raw);
    if (bullet) { done(); item = bullet[1]; } else if (item !== null && raw.trim()) item += ' ' + raw.trim(); else done();
  }
  done();
  // A topic named twice in one section: the lower line is the later one.
  const last = new Map();
  for (const line of out.lines) { const name = line.kind + ':' + line.key; last.delete(name); last.set(name, line); }
  return { goal: flat(out.goal), now: out.now.trim() === '' ? '' : flat(out.now.replace(/^(?:Doing|Next):[ \t]*$/gm, '')), waiting: out.waiting.filter(Boolean), lines: [...last.values()] };
}

// --- Is the quote real? ---
// Case, quote marks and spacing do not count. line keeps a message's own line ends, at the same places as text.
const plain = (text) => text.normalize('NFKC').replace(/[\u2018\u2019\u201C\u201D`"]/g, "'").toLowerCase();
const spaced = (text) => { const line = plain(text).replace(/^[ \t]*>.*$/gm, '\n').replace(/\s+/g, (s) => (s.includes('\n') ? '\n' : ' ')); return { line, text: line.replaceAll('\n', ' ') }; };
const LETTER = /[\p{L}\p{N}]/u;
// Words that turn round what comes after them, in the same clause, or what came before.
const NEGATED = /(?:\b(?:not|never|without|stop|avoid|cannot|cant|dont|doesnt|didnt|wont|shouldnt|isnt|if|unless|whether)\b|n't\b|\bno\b|\binstead of\b|\brather than\b)[^,.!?;:\n]*$/;
const LIMITED = /^[\s,]*(?:only|unless|except|if|until|but not|not)\b/;
// Whether words stand in text as the user meant them: whole words, not the rest of a "don't", nor a question's first half.
function stands(words, source) {
  const want = plain(words).replace(/\s+/g, ' ').trim().replace(/[.,;:]+$/, '');
  if (!LETTER.test(want)) return false;
  for (let i = source.text.indexOf(want); i >= 0; i = source.text.indexOf(want, i + 1)) {
    const end = i + want.length, after = source.line.slice(end);
    if ((LETTER.test(want[0]) && LETTER.test(source.text[i - 1] ?? '')) || (LETTER.test(want.at(-1)) && LETTER.test(after[0] ?? ''))) continue;
    if (NEGATED.test(source.line.slice(0, i)) || LIMITED.test(after)) continue;
    if (!want.endsWith('?') && /^[^.!?\n]*\?/.test(after)) continue;
    return true;
  }
  return false;
}
// The user's words a quote came from: sources are { at, text }, one for each typed piece and each answer. Of several, one
// from the day the line names, else the newest. null: the agent's reading.
export function sourceOf(words, date, sources) {
  const hits = sources.filter((s) => stands(words, s.seen ??= spaced(s.text)));
  const newest = (list) => list.reduce((a, b) => (!a || b.at >= a.at ? b : a), null);
  const local = (at) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
  return newest(date ? hits.filter((s) => local(s.at) === date) : []) ?? newest(hits);
}

// --- The lines kept. ---
export function createProjectMemory({ db, now = Date.now }) {
  // chat: whose notes a line came from (null: the user's own). said: when the user said it, or when P9 read an agent's
  // reading. state: live; replaced (a newer line has its topic); dropped (the user let it go); removed (by the user, in P9).
  db.exec(`CREATE TABLE IF NOT EXISTS project_memory (id TEXT PRIMARY KEY, kind TEXT NOT NULL, project TEXT, chat TEXT, topic TEXT NOT NULL, key TEXT NOT NULL,
      words TEXT NOT NULL, checked INTEGER NOT NULL, picked INTEGER NOT NULL DEFAULT 0, mark TEXT, date TEXT, said INTEGER NOT NULL, state TEXT NOT NULL, edited INTEGER NOT NULL DEFAULT 0, raw TEXT, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS project_memory_topic ON project_memory (project, kind, key);
    CREATE INDEX IF NOT EXISTS project_memory_chat ON project_memory (chat);`);
  // What the user typed in a chat, and their answers to its Asks. picked: an answer in words the agent wrote.
  const sources = (chat) => {
    const out = [];
    for (const row of db.prepare("SELECT type, data, at FROM events WHERE conversation = ? AND (type = 'ask' OR (type = 'user' AND json_valid(data) AND data ->> '$.typed' IS NOT NULL)) ORDER BY cursor").iterate(chat)) {
      let d; try { d = JSON.parse(row.data); } catch { continue; }
      if (row.type === 'user') { if (!d.from && typeof d.text === 'string' && typedOk(d.typed, d.text)) for (const [from, to] of d.typed) out.push({ at: row.at, text: d.text.slice(from, to) }); }
      // Not the front chat's answer, a widget's, or one to P9's own question.
      else if (d.state === 'answered' && typeof d.answer === 'string' && !d.p9 && d.via !== 'capcom' && !String(d.via ?? '').startsWith('widget:')) out.push({ at: Date.parse(d.answeredAt) || row.at, text: d.answer, picked: (d.options ?? []).includes(d.answer) || d.answer === d.recommended });
    }
    return out;
  };
  const same = (project) => (project === null ? 'project IS NULL' : 'project = ?');
  const args = (project, ...more) => (project === null ? more : [project, ...more]);
  // The user's words beat an agent's reading, whatever the dates; between two of a kind the newer wins. A chat may word its own line anew.
  const beats = (a, b) => (a.checked !== b.checked ? a.checked > b.checked : a.said > b.said || (a.said === b.said && a.chat === b.chat));
  const put = db.prepare('INSERT INTO project_memory (id, kind, project, chat, topic, key, words, checked, picked, mark, date, said, state, raw, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const turn = db.prepare('UPDATE project_memory SET state = ?, at = ? WHERE id = ?');

  return {
    // A chat's notes as they are now. Gives { changed, stale }: stale are lines this or another chat still holds though the
    // user said something newer elsewhere: { chat, kind, topic, words, date }, the line to use now.
    take(chat, project, text) {
      const { lines } = readNotes(text), stale = [];
      const mine = new Map(db.prepare('SELECT * FROM project_memory WHERE chat = ?').all(chat).map((r) => [r.kind + ':' + r.key, r]));
      let from = null, changed = false, count = mine.size;
      db.exec('SAVEPOINT memory_take');
      try {
        for (const line of lines) {
          const old = mine.get(line.kind + ':' + line.key), raw = [line.words, line.date, line.mark, line.quote].join('|');
          if (old?.raw === raw) continue; // seen: what it was found to be stays, also when its message is gone
          if (!old && count >= MEMORY.lines) continue;
          const source = line.quote ? sourceOf(line.words, line.date, from ??= sources(chat)) : null;
          const words = scrub(line.words), topic = scrub(line.topic), at = now();
          const row = { chat, checked: source ? 1 : 0, said: source?.at ?? at };
          const scope = line.kind === 'habit' ? 'chat = ?' : same(project), who = line.kind === 'habit' ? [chat] : args(project);
          // An idea the user decided on is no idea any more.
          const kinds = line.kind === 'decision' ? "('decision', 'idea')" : `('${line.kind}')`;
          const rivals = db.prepare(`SELECT * FROM project_memory WHERE ${scope} AND kind IN ${kinds} AND key = ? AND state != 'replaced'`).all(...who, line.key);
          const above = rivals.find((r) => r.kind === line.kind && !beats(row, r));
          const state = above ? 'replaced' : line.mark === 'dropped' ? 'dropped' : 'live';
          if (!above) for (const r of rivals) {
            turn.run('replaced', at, r.id);
            if (r.kind === line.kind && line.kind === 'decision' && r.state === 'live' && row.checked && r.chat && r.chat !== chat && keyOf(r.words) !== keyOf(words)) stale.push({ chat: r.chat, topic, words, dropped: state === 'dropped', said: row.said });
          } else if (above.chat !== chat && above.checked && line.kind === 'decision' && keyOf(above.words) !== keyOf(words)) stale.push({ chat, topic: above.topic, words: above.words, dropped: above.state !== 'live', said: above.said });
          if (old) db.prepare('DELETE FROM project_memory WHERE id = ?').run(old.id); else count += 1;
          put.run(randomUUID(), line.kind, project, chat, topic, line.key, words, row.checked, source?.picked ? 1 : 0, line.mark, line.date, row.said, state, raw, at);
          changed = true;
        }
        db.exec('RELEASE memory_take');
      } catch (error) { db.exec('ROLLBACK TO memory_take'); db.exec('RELEASE memory_take'); throw error; }
      return { changed, stale };
    },
    // The live lines of a project (null: the chats outside one), newest first.
    list: (project, kind) => db.prepare(`SELECT id, kind, project, chat, topic, key, words, checked, date, said, edited FROM project_memory WHERE ${same(project)} AND kind = ? AND state = 'live' ORDER BY said DESC, id`).all(...args(project, kind)).map((r) => ({ ...r, checked: !!r.checked, edited: !!r.edited })),
  };
}
