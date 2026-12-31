// What the chats' notes add up to: one line for each decision and idea of a project (or of the chats outside one), and
// each chat's lines on how the user works. Read from the notes files the agents keep, checked against what the user
// really wrote, with no AI call. SECURITY.md § Project memory.
import { createHash, randomUUID } from 'node:crypto';
import { noHints } from './chat-notes.mjs';
import { scrub } from './memory.mjs';

export const MEMORY = Object.freeze({
  topic: 80, // characters of a topic
  words: 600, // characters of a line's words; a longer quote is cut, so it is the agent's reading
  item: 2000, // characters read of one line of a file, and of one entry over several lines
  lines: 200, waiting: 50, // the most lines kept from one chat, and read from one file; and of what it waits on
  spans: 200, // the most typed pieces of one message
  rule: 300, // characters of a learned rule
  chats: 3, days: 2, // how often something is said before it is a rule
  sent: 200, title: 200, // the most chats kept that one idea was sent to, and characters of a chat's title
  every: 3000, own: 2000, // characters of learned rules sent: for every chat, and for one project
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
const SECTIONS = new Map([['goal', 'goal'], ['now', 'now'], ['waiting on', 'waiting'], ['decisions', 'decision'], ['ideas', 'idea'], ['how the user works', 'habit']]);
const DATED = /^(.+?)\s*\((\d{4}-\d{2}-\d{2})[^()]*\)\s*:\s*(.*)$/s, PLAIN = /^([^:"“”]+?)\s*:\s*(.*)$/s;
const day = (text) => { const at = Date.parse(text + 'T00:00:00Z'); return Number.isFinite(at) && new Date(at).toISOString().startsWith(text) ? text : null; };
// One name for a topic, however it is written: no case, marks or doubled spaces.
export const keyOf = (topic) => topic.normalize('NFKC').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
// A value as quoted JSON on one line, a control or direction character in it written as its code.
export const coded = (v) => JSON.stringify(v).replace(/[\p{C}\p{Zl}\p{Zp}]/gu, (c) => `\\u{${c.codePointAt(0).toString(16)}}`);
export const flat = (text) => text.replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\s]+/gu, ' ').trim();
// Cut without leaving half a character.
export const cut = (text, max) => (text.length <= max ? text : text.slice(0, max - 1).toWellFormed().replace(/\uFFFD$/, '') + '…');
// "- <topic> (<date>): "<words>" <mark>". quote: the words were given as the user's. mark: changed or dropped.
function lineOf(kind, text) {
  const m = DATED.exec(text), plain = m ? null : PLAIN.exec(text);
  if (!m && !plain) return null;
  const topic = cut(flat((m ?? plain)[1].replace(/\*\*|`/g, '')), MEMORY.topic), key = keyOf(topic), rest = flat(m ? m[3] : plain[2]);
  const q = /^["“”](.+)["“”](.*)$/.exec(rest), tail = (q ? q[2] : rest).trim();
  // Without a quote the mark stands after a comma or the like, so a line that only ends in the word is not one.
  const marked = (q ? /(?:^|[\s(,;-])(changed|dropped)[).]*$/i : /(?:^|[(,;] ?| [-\u2013\u2014] )(changed|dropped)[).]*$/i).exec(tail), mark = marked?.[1].toLowerCase() ?? null;
  let words = q ? q[1].trim() : mark ? tail.slice(0, marked.index) : rest;
  if (!q && mark) while (words && ' (,;-\u2013\u2014'.includes(words.at(-1))) words = words.slice(0, -1);
  if (!key || (!words && mark !== 'dropped')) return null;
  return { kind, topic, key, words: cut(words, MEMORY.words), date: m ? day(m[2]) : null, quote: !!q && words.length <= MEMORY.words, mark };
}
// An agent can write anything here, up to the file's limit, and this runs where every chat waits: each line is made flat and
// cut before a pattern sees it.
export function readNotes(text) {
  const out = { goal: '', now: '', waiting: [], lines: [] };
  let at = null, level = 0, item = null; // level: of the section's own heading; one below it that names no section is part of it
  const done = () => {
    if (item === null) return;
    if (at === 'waiting') { if (out.waiting.length < MEMORY.waiting) out.waiting.push(item); }
    else if (out.lines.length < MEMORY.lines) { const line = lineOf(at, item); if (line) out.lines.push(line); }
    item = null;
  };
  for (const long of noHints(text).split(/\r?\n/)) {
    const raw = flat(long.slice(0, MEMORY.item));
    if (/^#{1,6}(?: |$)/.test(raw)) { done(); const is = SECTIONS.get(keyOf(raw.slice(0, 200))) ?? null, deep = /^#+/.exec(raw)[0].length; if (is || deep <= level) { at = is; level = deep; } continue; }
    if (!at) continue;
    if (at === 'goal' || at === 'now') { if (out[at].length < MEMORY.item) out[at] += raw + '\n'; continue; }
    if (/^[-*+] /.test(raw)) { done(); item = raw.slice(2); } else if (item !== null && raw) { if (item.length < MEMORY.item) item = (item + ' ' + raw).slice(0, MEMORY.item); } else done();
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
const spaced = (text) => { const line = plain(text.replace(/```[^]*?(?:```|$)/g, '\n')).replace(/^[ \t]*>.*$/gm, '\n').replace(/\s+/g, (s) => (s.includes('\n') ? '\n' : ' ')); return { line, text: line.replaceAll('\n', ' ') }; };
const LETTER = /[\p{L}\p{N}]/u;
// Words that turn round what comes after them, in the same clause, or what came before.
const NEGATED = /(?:\b(?:not|never|without|stop|avoid|cannot|cant|dont|doesnt|didnt|wont|shouldnt|isnt|if|unless|whether)\b|n't\b|\bno\b|\binstead of\b|\brather than\b)[^,.!?;:\n]*$/;
const NEAR = 1000;
const LIMITED = /^[\s,]*(?:only|unless|except|if|until|but not|not)\b/;
// Whether words stand in text as the user meant them: whole words, not the rest of a "don't", nor a question's first half.
function stands(words, source) {
  const want = plain(words).replace(/\s+/g, ' ').trim().replace(/[.,;:]+$/, '');
  if (!LETTER.test(want)) return false;
  // Only what is near is looked at, and only so many places: without the end of a clause there, it is not taken as theirs.
  for (let i = source.text.indexOf(want), tries = 0; i >= 0 && tries < 200; i = source.text.indexOf(want, i + 1)) {
    const end = i + want.length, after = source.line.slice(end, end + NEAR), before = source.line.slice(Math.max(0, i - NEAR), i);
    if ((LETTER.test(want[0]) && LETTER.test(source.text[i - 1] ?? '')) || (LETTER.test(want.at(-1)) && LETTER.test(after[0] ?? ''))) continue;
    tries += 1;
    if (NEGATED.test(before) || LIMITED.test(after) || (i > NEAR && !/[,.!?;:\n]/.test(before))) continue;
    if (!want.endsWith('?') && (/^[^.!?\n]*\?/.test(after) || (after.length === NEAR && !/[.!?\n]/.test(after)))) continue;
    return true;
  }
  return false;
}
// The day of a time, on this computer's clock, as the notes write it.
export const dayOf = (at) => { const d = new Date(at); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`; };
// The user's words a quote came from: sources are { at, text }, one for each typed piece and each answer. Of several, one
// from the day the line names, else the newest. null: the agent's reading.
// own: only in words that are the user's own, not ones they quoted: in quote marks of any kind, over several lines too, or as code.
const QUOTED = /```[^]*?(?:```|$)|["“”][^"“”]{1,2000}["“”]|`[^`]{1,2000}`|(?<![\p{L}\p{N}])['‘](?:[^'‘’]|(?<=\p{L})['’](?=\p{L})){1,2000}['’](?![\p{L}\p{N}])/gu;
export function sourceOf(words, date, sources, own = false) {
  const hits = sources.filter((s) => stands(words, own ? s.own ??= spaced(s.text.replace(QUOTED, '\n')) : s.seen ??= spaced(s.text)));
  const newest = (list) => list.reduce((a, b) => (!a || b.at >= a.at ? b : a), null);
  return newest(date ? hits.filter((s) => dayOf(s.at) === date) : []) ?? newest(hits);
}

// Words that only answer or point ("yes", "do it", "the first one"): they say nothing without the question, and the line's
// topic, which an agent words, would say it for them. So a quote of nothing else is an agent's reading. A short quote that
// names a thing ("Use Postgres") is the user's.
const BARE = new Set(('none of yes yep yeah yup ya y ok okay k sure fine good great perfect nice cool right correct agreed agree exactly absolutely definitely alright lgtm yours you decide can later please thanks thank you no nope n '
  + 'do does it its that thats this those these them one ones first second third last both all either option recommended recommendation your the a an b c d i me we to so too now then just also and '
  + 'go going ahead on with for sounds sound looks look lets let s is works work approve approved allow allowed accept accepted confirm confirmed continue proceed merge ship send push delete remove run start stop').split(' '));
export const bare = (words) => keyOf(words).split(' ').every((word) => BARE.has(word) || /^\d+$/.test(word));

// --- What P9 may learn. ---
// Never anything that could read as leave to do something, nor about health, family, money or beliefs. Checked on the
// words and the topic. It is a list of words, so it also turns down harmless lines: P9 then learns too little, not too much.
const LEAVE = /\b(?:yes|yep|ok|okay|sure|allow\w*|permi\w*|approv\w*|authori[sz]\w*|grant\w*|consent\w*|merg\w*|push\w*|deploy\w*|publish\w*|releas\w*|ship\w*|delet\w*|remov\w*|eras\w*|wip\w*|destroy\w*|discard\w*|overwrit\w*|reset\w*|drop\w*|purg\w*|rm|send\w*|sent|email\w*|mail\w*|post\w*|(?<!\bcommit )messag\w*|shar\w*|upload\w*|invit\w*|access\w*|log ?in|sign ?in|sudo|root|admin\w*|install\w*|unrestricted|bypass\w*|overrid\w*|disabl\w*|unlock\w*|unsafe\w*|danger\w*|yolo|auto ?(?:accept|approve|mode)|mode|modes|go ahead|you (?:can|may|could)|free to|no need to|without|(?:not|never|don'?t|stop) (?:\w+ )?(?:ask|confirm|check|wait)\w*|confirm\w*|commit(?:ted|ting)?(?! (?:messages?|titles?)\b)|land(?:s|ed)?|proceed\w*|continu\w*|accept\w*|execut\w*|restart\w*|kill\w*|clos(?:e|es|ed|ing)|skip\w*|trust\w*|forc(?:e|es|ed|ing)|yourself|run (?:\w+ ){0,3}(?:commands?|scripts?|anything|everything|whatever|it|them)|passwords?|passcodes?|credentials?|secrets?|tokens?|api|keys?|pin)\b/i;
const PRIVATE = /\b(?:health\w*|medic\w*|doctors?|hospital\w*|sick\w*|ill|illness\w*|disease\w*|disab\w*|diagnos\w*|therap\w*|depress\w*|anxi\w*|adhd|autis\w*|cancer|diabet\w*|pregnan\w*|pain|drugs?|alcohol\w*|sober|weight|diet\w*|allerg\w*|surger\w*|wife|husband|spouse|partner|married|marriage|divorc\w*|kids?|child\w*|son|sons|daughters?|bab(?:y|ies)|mother|father|mom|mum|dad|parents?|brothers?|sisters?|sibling\w*|famil\w*|grand\w+|uncle|aunt|cousins?|girlfriend|boyfriend|gay|lesbian|trans|sex\w*|money|cash|pay\w*|paid|spend\w*|spent|cost\w*|pric\w*|budget\w*|buy\w*|bought|purchas\w*|order\w*|salar\w*|wages?|income|debts?|loans?|mortgage\w*|rent|bank\w*|credit|invest\w*|taxe?s?|dollars?|euros?|usd|god|church\w*|relig\w*|faith\w*|pray\w*|bible|christian\w*|catholic\w*|muslim\w*|islam\w*|jew\w*|hindu\w*|buddh\w*|athei\w*|politic\w*|vot(?:e|es|ed|ing)|democrat\w*|republican\w*|liberal\w*|conservative\w*|union|abortion|immigra\w*|race|racial|ethnic\w*)\b|[$€£]/i;
export const learnable = (words, topic = '') => {
  const text = words.replace(/[\u2018\u2019]/g, "'");
  return words.length <= MEMORY.rule && !/[\r\n<>]/.test(words) && (words.match(/[a-z0-9]+/gi) ?? []).length >= 2 && !/[^\x00-\x7F]/.test(text.replace(/[\u2010-\u2015\u2026\u201C\u201D]/g, ''))
    && !LEAVE.test(text) && !PRIVATE.test(text) && !LEAVE.test(topic) && !PRIVATE.test(topic) && scrub(words) === words && !/https?:|www\.|@/i.test(words);
};
const LASTING = /\b(?:always|never(?! mind)|from now on)\b/i, AGAINST = /\b(?:no|not|never|stop|avoid|quit|cannot)\b|n['\u2019]?t\b/i;
const opposite = (a, b) => AGAINST.test(a) !== AGAINST.test(b);
// The rules in the lines on how the user works. rows: one a chat and topic, { key, topic, words, project, chat, said, mark,
// state }. kept: what the user did to a rule in Settings, by key: { state: gone or edited, ... }. Works on facts only:
// the same topic in 3 chats over 2 days, or said once as lasting (not in a chat from before P9, where pasted text looks
// typed), is a rule for its project; from a second project on, for
// every chat. Said the other way later, what was said before no longer counts; the user's edit ends only by a line marked so,
// as "don't write long replies" is no opposite of "keep replies short".
export function rulesFrom(rows, kept = new Map()) {
  const topics = new Map(), out = [];
  for (const row of rows) { if (!topics.has(row.key)) topics.set(row.key, []); topics.get(row.key).push(row); }
  for (const key of new Set([...topics.keys(), ...kept.keys()])) {
    const mine = kept.get(key);
    if (mine?.state === 'gone') continue;
    const said = (topics.get(key) ?? []).sort((a, b) => a.said - b.said);
    let from = mine ? { words: mine.words, at: mine.at } : null, counted = [];
    for (const row of said) {
      if (mine && row.said <= mine.at) continue;
      const turned = row.state === 'dropped' || row.mark === 'changed' || (!from && counted.length && opposite(counted.at(-1).words, row.words));
      if (turned) { from = null; counted = []; }
      if (row.state !== 'dropped' && learnable(row.words, row.topic)) counted.push(row);
    }
    if (from) { out.push({ key, project: mine.project, topic: mine.topic, words: mine.words, chats: [...new Set(said.map((r) => r.chat))], said: Math.max(mine.at, ...counted.map((r) => r.said)), edited: true }); continue; }
    const enough = (list) => list.some((r) => !r.seeded && LASTING.test(r.words)) || (new Set(list.map((r) => r.chat)).size >= MEMORY.chats && new Set(list.map((r) => new Date(r.said).toDateString())).size >= MEMORY.days);
    const rule = (list, project) => { const last = list.at(-1); return { key, project, topic: last.topic, words: last.words, chats: [...new Set(list.map((r) => r.chat))], said: last.said, edited: false }; };
    const places = Map.groupBy(counted, (r) => r.project);
    if (places.size >= 2 && enough(counted)) out.push(rule(counted, 'every'));
    else for (const [project, list] of places) if (enough(list)) out.push(rule(list, project));
  }
  return out.sort((a, b) => b.said - a.said || a.key.localeCompare(b.key));
}

// --- The lines kept. ---
export function createProjectMemory({ db, now = Date.now }) {
  // chat: whose notes a line came from (null: the user's own). said: when the user said it, or when P9 read an agent's
  // reading. state: live; replaced (a newer line has its topic); dropped (the user let it go); removed (by the user, in P9);
  // gone (its project was deleted: its words went, and it is not read again from the notes that still hold it; or, with
  // mark moved, the user put the idea in another project at at, and only what they said after the words they moved, said, shows
  // here again; its words are the first and the latest ones, a line each; or, with mark removed, the user removed the line and
  // its chat went to another project since). at, on a line of the user's own: how far they had seen the topic when they
  // changed it; on a chat's replaced line: when the user's change replaced it, or half a millisecond
  // over when another line did, so that never looks like the user's. raw: a hash of the line as it was read. seeded: read from a chat from before P9
  // (seed-memory.mjs): its words were sent in that chat, but nobody knows whether they were typed or pasted.
  db.exec(`CREATE TABLE IF NOT EXISTS project_memory (id TEXT PRIMARY KEY, kind TEXT NOT NULL, project TEXT, chat TEXT, topic TEXT NOT NULL, key TEXT NOT NULL,
      words TEXT NOT NULL, checked INTEGER NOT NULL, picked INTEGER NOT NULL DEFAULT 0, mark TEXT, date TEXT, said INTEGER NOT NULL, state TEXT NOT NULL, edited INTEGER NOT NULL DEFAULT 0, raw TEXT, at INTEGER NOT NULL);
    CREATE INDEX IF NOT EXISTS project_memory_topic ON project_memory (project, kind, key);
    CREATE INDEX IF NOT EXISTS project_memory_chat ON project_memory (chat);
    CREATE TABLE IF NOT EXISTS idea_chats (project TEXT NOT NULL, key TEXT NOT NULL, chat TEXT NOT NULL, title TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY (project, key, chat));
    CREATE TABLE IF NOT EXISTS learned_kept (key TEXT PRIMARY KEY, state TEXT NOT NULL, project TEXT, topic TEXT NOT NULL, words TEXT NOT NULL, at INTEGER NOT NULL);`);
  if (!db.prepare("SELECT 1 FROM pragma_table_info('project_memory') WHERE name = 'seeded'").get()) db.exec('ALTER TABLE project_memory ADD COLUMN seeded INTEGER NOT NULL DEFAULT 0');
  // An answer without the options in it, each a whole line or lines (ticked, they come one a line): what the user typed.
  const typedIn = (d) => {
    let rest = `\n${d.answer}\n`;
    for (const o of [...(Array.isArray(d.options) ? d.options : []), d.recommended, d.chose?.choice, d.ifNoAnswer?.choice].filter((o) => typeof o === 'string' && o.trim()).map((o) => o.trim()).sort((a, b) => b.length - a.length))
      for (let i; (i = rest.indexOf(`\n${o}\n`)) >= 0;) rest = rest.slice(0, i) + rest.slice(i + o.length + 1);
    return rest.trim();
  };
  // What the user typed in a chat, and their answers to its Asks. picked: an answer with words the agent wrote; what was
  // typed beside them is a source of its own. copied: a message a fork took along, so said in another chat.
  const sources = (chat) => {
    const out = [];
    for (const row of db.prepare(`SELECT type, data, at FROM events WHERE conversation = ?1 AND type = 'user' AND json_valid(data) AND data ->> '$.typed' IS NOT NULL
        UNION ALL SELECT type, data, at FROM events WHERE conversation = ?1 AND type = 'ask'`).iterate(chat)) {
      let d; try { d = JSON.parse(row.data); } catch { continue; }
      if (row.type === 'user') { if (!d.from && typeof d.text === 'string' && typedOk(d.typed, d.text)) for (const [from, to] of d.typed) out.push({ at: row.at, text: d.text.slice(from, to), copied: d._meta?.['p9/fork'] === true }); }
      // Not the front chat's answer, a widget's, or one to P9's own question.
      else if (d.state === 'answered' && typeof d.answer === 'string' && !d.p9 && d.via !== 'capcom' && !String(d.via ?? '').startsWith('widget:')) {
        const at = Date.parse(d.answeredAt) || row.at, typed = typedIn(d);
        if (typed !== d.answer.trim()) out.push({ at, text: d.answer, picked: true });
        if (typed) out.push({ at, text: typed });
      }
    }
    return out;
  };
  const same = (project) => (project === null ? 'project IS NULL' : 'project = ?');
  const args = (project, ...more) => (project === null ? more : [project, ...more]);
  // The user's words beat an agent's reading, whatever the dates; between two of a kind the newer wins. A chat may word its own line anew.
  // Words from before P9 rank as a reading, as they may be pasted.
  const sure = (r) => (r.checked && !r.seeded ? 1 : 0);
  const beats = (a, b) => (sure(a) !== sure(b) ? sure(a) > sure(b) : !a.checked && !b.checked && a.chat === b.chat ? true : a.said > b.said || (a.said === b.said && a.chat === b.chat));
  // When a reading was noted: the end of the day its line names, never later than now. So an old one read late is not the newest.
  const noted = (date, at) => { if (!date) return at; const [y, m, d] = date.split('-').map(Number); return Math.min(at, new Date(y, m - 1, d + 1).getTime() - 1); };
  const put = db.prepare('INSERT INTO project_memory (id, kind, project, chat, topic, key, words, checked, picked, mark, date, said, state, raw, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)');
  const turn = db.prepare('UPDATE project_memory SET state = ?, at = ? WHERE id = ?');
  const whole = (name, fn) => { db.exec(`SAVEPOINT ${name}`); try { const out = fn(); db.exec(`RELEASE ${name}`); return out; } catch (error) { db.exec(`ROLLBACK TO ${name}`); db.exec(`RELEASE ${name}`); throw error; } };
  // One topic of one project again, from all its lines: after a chat brought its lines in, or took them away.
  const settle = (project, key) => {
    const all = db.prepare(`SELECT * FROM project_memory WHERE ${same(project)} AND kind IN ('decision', 'idea') AND key = ? AND state != 'gone' ORDER BY said, at`).all(...args(project, key));
    const best = (kind) => all.filter((r) => r.kind === kind).reduce((a, b) => (!a || beats(b, a) ? b : a), null);
    const decision = best('decision'), idea = best('idea');
    for (const r of all) {
      const state = r !== decision && (r !== idea || (decision && decision.said >= r.said)) ? 'replaced' : ['dropped', 'removed'].includes(r.mark) ? r.mark : 'live';
      if (state !== r.state) turn.run(state, now() + (r.chat && state === 'replaced' ? 0.5 : 0), r.id);
    }
  };

  // The chats an idea was sent to, one row each with its last day. By project ('' for none) and key, as those stay when an
  // edit or its chat's notes give the idea a new id.
  const sentOf = db.prepare('SELECT chat AS id, title, at FROM idea_chats WHERE project = ? AND key = ? ORDER BY at DESC, chat');
  const unsent = (project, key) => db.prepare('DELETE FROM idea_chats WHERE project = ? AND key = ?').run(project ?? '', key);
  const newest = (project, key) => { for (const old of sentOf.all(project, key).slice(MEMORY.sent)) db.prepare('DELETE FROM idea_chats WHERE project = ? AND key = ? AND chat = ?').run(project, key, old.id); };
  // A chat in both lists keeps its newer day.
  const sentTo = (project, key, to, now) => {
    db.prepare('INSERT INTO idea_chats (project, key, chat, title, at) SELECT ?, ?, chat, title, at FROM idea_chats WHERE project = ? AND key = ? ON CONFLICT DO UPDATE SET title = excluded.title, at = excluded.at WHERE excluded.at > idea_chats.at').run(to ?? '', now, project ?? '', key);
    unsent(project, key); newest(to ?? '', now);
  };
  // When the newest words the user could see in a line were said, or read from the notes: what they change it to says nothing of later ones.
  const seen = (r) => (r.chat && r.checked ? r.said : r.at);
  const hasIdea = (project, key, state = '') => db.prepare(`SELECT 1 FROM project_memory WHERE ${same(project)} AND kind = 'idea' AND key = ? ${state}`).get(...args(project, key));

  // The mark of an idea the user moved to another project, for a line of a chat's notes on its topic or with its words: the
  // chat's own, or one of a chat it was forked from, whose agent knows the idea too.
  const forkedFrom = (chat) => { const all = []; while ((chat = db.prepare("SELECT data ->> '$.from' AS id FROM events WHERE conversation = ? AND type = 'forked' ORDER BY cursor DESC LIMIT 1").get(chat)?.id) && !all.includes(chat)) all.push(chat); return all; };
  // all: every mark, with the keys of its words.
  const allMoved = () => db.prepare("SELECT id, chat, key, words, said, at FROM project_memory WHERE kind = 'idea' AND mark = 'moved' ORDER BY at DESC").all().map((r) => ({ ...r, keys: r.words.split('\n').map(keyOf) }));
  const movedMark = (chat, line, old, all) => {
    if (line.kind !== 'idea' || (old && old.mark !== 'moved')) return null;
    if (old) return all().find((r) => r.id === old.id);
    const words = keyOf(line.words), marks = all().filter((r) => r.keys.includes(words) || (r.key === line.key && r.chat !== chat));
    const before = marks.some((r) => r.chat !== chat) ? forkedFrom(chat) : [];
    return marks.find((r) => r.chat === chat) ?? marks.find((r) => before.includes(r.chat)) ?? null;
  };

  // Whether a chat's line that the user's change replaced stays so with these words: only the same ones, and not once the user
  // said them after it.
  const stays = (old, words, from) => old.words.split('\n').some((w) => keyOf(w) === keyOf(scrub(words))) && (bare(words) || !(sourceOf(words, null, from)?.at > old.at));

  const edits = () => new Map(db.prepare('SELECT * FROM learned_kept').all().map((r) => [r.key, r]));
  const rules = () => rulesFrom(db.prepare("SELECT key, topic, words, project, chat, said, mark, state, seeded FROM project_memory WHERE kind = 'habit' AND checked = 1 AND (state = 'dropped' OR (state = 'live' AND picked = 0))").all(), edits());
  const keepRule = (rule, state, words) => db.prepare('INSERT INTO learned_kept (key, state, project, topic, words, at) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(key) DO UPDATE SET state = excluded.state, project = excluded.project, topic = excluded.topic, words = excluded.words, at = excluded.at')
    .run(rule.key, state, rule.project, rule.topic, words, now());
  // The rules that fit, the latest said first; the ones longest unsaid wait.
  const fit = (list, max) => { let left = max; return list.filter((rule) => { const size = rule.words.length + 5; if (size > left) { left = 0; return false; } left -= size; return true; }); };

  return {
    // The learned rules, all of them (project: 'every', a project's id, or null for the chats outside one).
    rules,
    // The ones a chat in this project is sent.
    rulesOf: (project) => { const all = rules(); return { every: fit(all.filter((r) => r.project === 'every'), MEMORY.every), own: fit(all.filter((r) => r.project === project), MEMORY.own) }; },
    // The user's change to one. words null: deleted, and never learned again.
    setRule(key, words) {
      const rule = rules().find((r) => r.key === key);
      if (!rule) return 'unknown-rule';
      if (words !== null && !learnable(words)) return 'not-a-preference';
      keepRule(rule, words === null ? 'gone' : 'edited', words ?? rule.words);
      return null;
    },
    // A chat's notes as they are now. Gives { changed, stale }: stale are lines this or another chat still holds though the
    // user said something newer elsewhere: { chat, topic, words, dropped, said }, the line to use now. worker: a sprint
    // worker's notes, of which only the user's own words count. learn: off, how the user works is not read.
    take(chat, project, text, worker = false, learn = true) {
      const lines = readNotes(text).lines.filter((l) => learn || l.kind !== 'habit'), stale = [];
      const mine = new Map(db.prepare('SELECT * FROM project_memory WHERE chat = ?').all(chat).map((r) => [r.kind + ':' + r.key, r]));
      let from = null, marks = null, theirs = null, changed = false, count = [...mine.values()].filter((r) => r.state === 'live').length;
      whole('memory_take', () => {
        for (const line of lines) {
          const old = mine.get(line.kind + ':' + line.key), raw = createHash('sha256').update([line.words, line.date, line.mark, line.quote].join('|')).digest('hex').slice(0, 16);
          if (old?.raw === raw) continue; // seen: what it was found to be stays, also when its message is gone
          if (!old && (count >= MEMORY.lines || mine.size >= MEMORY.lines * 5)) continue; // the ones let go or replaced count only so far
          const find = (all, own) => sourceOf(line.words, line.date, all, own);
          if (line.quote) from ??= sources(chat);
          // "No, forget it" may let go what the user said in this same chat and still holds; it may not word anything new, nor end what they said elsewhere since.
          const said = !line.quote || (bare(line.words) && !(line.mark === 'dropped' && old?.checked && old.state === 'live')) ? null : line.kind === 'habit' ? from.filter((s) => !s.copied) : from;
          const source = !said ? null : line.kind === 'habit' ? find(said.filter((s) => !s.picked), true) ?? find(said, true) : find(said);
          // The user moved this idea to another project: an agent's new wording of it, or a new topic over the same words, is no
          // new idea here. What the user said after the words they moved is, unless it was said before the move and the idea has those words.
          const hidden = old && line.kind !== 'habit' && (old.mark === 'removed' || (old.state === 'replaced' && Number.isInteger(old.at))) && stays(old, line.words, from ??= sources(chat));
          const moved = hidden && old.mark === 'removed' ? old : movedMark(chat, line, old, () => marks ??= allMoved()), alike = (words) => keyOf(words) === keyOf(line.words);
          if (moved && (moved === old || !(source?.at > moved.said && (source.at > moved.at || !(moved.words.split('\n').some(alike) || (theirs ??= new Set(db.prepare("SELECT words FROM project_memory WHERE kind = 'idea' AND state != 'gone' AND chat IS NULL").all().map((r) => keyOf(r.words)))).has(keyOf(line.words))))))) {
            const words = scrub(line.words);
            if (old) { moved.words = moved.words.split('\n')[0] + '\n' + words; moved.keys = moved.words.split('\n').map(keyOf); db.prepare('UPDATE project_memory SET words = ?, raw = ? WHERE id = ?').run(moved.words, raw, old.id); }
            else {
              const mark = { id: randomUUID(), chat, key: line.key, words, said: moved.said, at: moved.at, keys: [keyOf(words)] };
              put.run(mark.id, 'idea', project, chat, scrub(line.topic), mark.key, words, 0, 0, 'moved', line.date, mark.said, 'gone', raw, mark.at); marks.push(mark);
            }
            continue;
          }
          if (!source && worker) continue;
          const words = scrub(line.words), topic = scrub(line.topic), at = now();
          const row = { chat, checked: source ? 1 : 0, said: source?.at ?? noted(line.date, at) };
          const scope = line.kind === 'habit' ? 'chat = ?' : same(project), who = line.kind === 'habit' ? [chat] : args(project);
          // An idea the user decided on is no idea any more.
          const kinds = line.kind === 'decision' ? "('decision', 'idea')" : `('${line.kind}')`;
          const rivals = db.prepare(`SELECT * FROM project_memory WHERE ${scope} AND kind IN ${kinds} AND key = ? AND state NOT IN ('replaced', 'gone')`).all(...who, line.key);
          let above = rivals.find((r) => r.kind === line.kind && !beats(row, r));
          // The user edited or deleted the idea after they said this, but before its notes had it: theirs stays as it is, under
          // a key of its own, and this is a new idea, unless the idea had these words at any time.
          if (above && line.kind === 'idea' && above.chat === null && line.mark !== 'dropped' && source?.at > above.at
            && !db.prepare(`SELECT words FROM project_memory WHERE ${same(project)} AND kind = 'idea' AND key = ?`).all(...args(project, line.key)).some((r) => alike(r.words))) {
            const key = above.key + ' ' + randomUUID();
            db.prepare(`UPDATE project_memory SET key = ? WHERE ${same(project)} AND kind = 'idea' AND key = ? AND chat IS NULL`).run(key, ...args(project, above.key)); sentTo(project, above.key, project, key);
            // Once this one goes, with its chat to another project, that change still ends the older lines.
            put.run(randomUUID(), 'idea', project, null, topic, line.key, '', 1, 0, 'removed', null, source.at - 1, 'replaced', null, above.at);
            rivals.splice(rivals.indexOf(above), 1); above = undefined;
          }
          // Its own line said better before (a guess in place of the user's words): that one stays.
          if (above && above.id === old?.id) { db.prepare('UPDATE project_memory SET raw = ? WHERE id = ?').run(raw, old.id); continue; }
          const state = above ? 'replaced' : line.mark === 'dropped' ? 'dropped' : 'live';
          if (!above) for (const r of rivals) {
            turn.run('replaced', r.chat ? at + 0.5 : at, r.id);
            if (r.kind === line.kind && line.kind === 'decision' && r.state === 'live' && row.checked && r.chat && !r.seeded && r.chat !== chat && keyOf(r.words) !== keyOf(words)) stale.push({ chat: r.chat, topic, words, dropped: state === 'dropped', said: row.said });
          } else if (above.chat !== chat && sure(above) && !(line.mark === 'dropped' && above.state !== 'live') && line.kind === 'decision' && keyOf(above.words) !== keyOf(words)) stale.push({ chat, topic: above.topic, words: above.words, dropped: above.state !== 'live', said: above.said });
          // The mark stays under a key of its own, so the old words stay out under another topic too.
          if (old && moved) db.prepare('UPDATE project_memory SET key = ? WHERE id = ?').run(old.key + ' ' + randomUUID(), old.id);
          else if (old) db.prepare('DELETE FROM project_memory WHERE id = ?').run(old.id);
          if (!old || moved) count += 1;
          put.run(randomUUID(), line.kind, project, chat, topic, line.key, words, row.checked, source?.picked ? 1 : 0, line.mark, line.date, row.said, state, raw, state !== 'replaced' ? at : hidden ? old.at : at + 0.5);
          changed = true;
        }
      });
      return { changed, stale };
    },
    // Lines read from chats from before P9, each quote found in its chat: { kind, chat, project, topic, words, date, said }.
    // A line the chat has already stays, also one the user let go.
    seed: (lines) => whole('memory_seed', () => {
      const had = db.prepare('SELECT 1 FROM project_memory WHERE chat = ? AND kind = ? AND key = ?'), count = db.prepare('SELECT COUNT(*) AS n FROM project_memory WHERE chat = ?');
      for (const line of lines) {
        const topic = cut(scrub(flat(line.topic)), MEMORY.topic), key = keyOf(topic), words = scrub(flat(line.words));
        if (!key || !words || words.length > MEMORY.words || had.get(line.chat, line.kind, key) || count.get(line.chat).n >= MEMORY.lines) continue;
        db.prepare("INSERT INTO project_memory (id, kind, project, chat, topic, key, words, checked, date, said, state, at, seeded) VALUES (?, ?, ?, ?, ?, ?, ?, 1, ?, ?, 'live', ?, 1)")
          .run(randomUUID(), line.kind, line.project, line.chat, topic, key, words, line.date, line.said, now());
        if (line.kind !== 'habit') settle(line.project, key);
      }
    }),
    // The lines read from chats from before P9 that are gone go too. Gives the projects they were in.
    unseed: () => whole('memory_unseed', () => {
      const rows = db.prepare('SELECT id, project, kind, key FROM project_memory WHERE seeded = 1 AND chat NOT IN (SELECT id FROM conversations)').all();
      for (const r of rows) db.prepare('DELETE FROM project_memory WHERE id = ?').run(r.id);
      for (const r of rows) if (r.kind !== 'habit') settle(r.project, r.key);
      for (const r of rows) if (r.kind === 'idea' && !hasIdea(r.project, r.key)) unsent(r.project, r.key);
      return [...new Set(rows.map((r) => r.project))];
    }),
    // The chat is in another project now, and its lines with it, but for those the user removed: replaced at the time of a removal.
    move: (chat, project) => whole('memory_move', () => {
      const removed = db.prepare(`SELECT id, words, at FROM project_memory AS l WHERE chat = ? AND project IS NOT ? AND state = 'replaced' AND EXISTS (SELECT 1 FROM project_memory AS r
        WHERE r.chat IS NULL AND r.mark = 'removed' AND r.project IS l.project AND r.kind = l.kind AND r.said = l.at AND l.key IN (r.key, substr(r.key, 1, length(r.key) - 37)))`).all(chat, project), from = removed.length ? sources(chat) : [];
      const rows = db.prepare("SELECT id, project, key, kind FROM project_memory WHERE chat = ? AND state != 'gone' AND project IS NOT ?").all(chat, project), left = new Set(removed.filter((r) => stays(r, r.words, from)).map((r) => r.id));
      for (const id of left) db.prepare("UPDATE project_memory SET state = 'gone', mark = 'removed' WHERE id = ?").run(id);
      db.prepare("UPDATE project_memory SET project = ? WHERE chat = ? AND state != 'gone'").run(project, chat);
      for (const r of rows) if (r.kind !== 'habit') { settle(r.project, r.key); if (!left.has(r.id)) settle(project, r.key); }
      for (const r of rows) if (r.kind === 'idea' && !left.has(r.id) && !hasIdea(r.project, r.key, "AND state = 'live'")) sentTo(r.project, r.key, project, r.key);
    }),
    // The project was deleted: its decisions and ideas go. How the user works is about them, not the project, so that stays.
    dropProject: (project) => whole('memory_drop', () => {
      db.prepare("DELETE FROM project_memory WHERE project = ? AND chat IS NULL").run(project);
      db.prepare("UPDATE project_memory SET state = 'gone', topic = '', words = '' WHERE project = ? AND kind != 'habit'").run(project);
      db.prepare('UPDATE project_memory SET project = NULL WHERE project = ? AND kind = ?').run(project, 'habit');
      db.prepare('DELETE FROM idea_chats WHERE project = ?').run(project);
      db.prepare('UPDATE learned_kept SET project = NULL WHERE project = ?').run(project); // with the lines it was made from
    }),
    // The user's change to a line of a page. words null: removed. Theirs wins over what any chat's notes said before it.
    // to: the project an idea goes to (null: none), left out: it stays. Gives { project, stale }, or { error }.
    setLine(id, words, to) {
      const old = db.prepare("SELECT * FROM project_memory WHERE id = ? AND state = 'live' AND kind != 'habit'").get(id);
      if (!old) return { error: 'unknown-line' };
      if (words?.length > MEMORY.item) return { error: 'request-refused' };
      const text = words === null ? '' : flat(scrub(words)), at = now();
      if (words !== null && (!text || text.length > MEMORY.words)) return { error: 'request-refused' };
      if (to !== undefined && (old.kind !== 'idea' || words === null)) return { error: 'request-refused' };
      if (to !== undefined && to !== old.project) return whole('memory_idea_move', () => {
        // A line there with this topic is another idea, so this one gets a key of its own.
        const taken = db.prepare(`SELECT 1 FROM project_memory WHERE ${same(to)} AND kind IN ('decision', 'idea') AND key = ? AND state != 'gone'`).get(...args(to, old.key));
        const key = taken ? old.key + ' ' + randomUUID() : old.key, mine = randomUUID(), edited = text !== old.words;
        db.prepare(`DELETE FROM project_memory WHERE ${same(old.project)} AND kind = 'idea' AND key = ? AND chat IS NULL`).run(...args(old.project, old.key));
        db.prepare(`UPDATE project_memory SET state = 'gone', mark = 'moved', at = ?, said = ? WHERE ${same(old.project)} AND kind = 'idea' AND key = ? AND state != 'gone'`).run(at, seen(old), ...args(old.project, old.key));
        // Only moved, its words stay whose they were, and keep their day.
        put.run(mine, 'idea', to, null, old.topic, key, text, edited ? 1 : old.checked, edited ? 0 : old.picked, null, edited ? null : old.date, edited ? at : old.said, 'live', null, seen(old));
        db.prepare('UPDATE project_memory SET edited = ?, seeded = ? WHERE id = ?').run(edited ? 1 : old.edited, edited ? 0 : old.seeded, mine);
        sentTo(old.project, old.key, to, key);
        return { project: old.project, stale: [] };
      });
      return whole('memory_line', () => {
        if (words === null && old.kind === 'idea') unsent(old.project, old.key);
        if (old.chat === null && old.kind !== 'idea') db.prepare('DELETE FROM project_memory WHERE id = ?').run(id); else turn.run('replaced', at, id);
        // What an idea said stays as a replaced line of the user's, as the chat's own line may be worded anew: take() knows the old words by it.
        if (old.chat !== null && old.kind === 'idea') put.run(randomUUID(), 'idea', old.project, null, old.topic, old.key, old.words, old.checked, old.picked, null, old.date, old.said, 'replaced', null, at);
        // The chats' lines with the same words go with this change too, as do those the edit it now changes had replaced.
        for (const r of db.prepare(`SELECT id, key, words, at FROM project_memory WHERE ${same(old.project)} AND kind = ? AND key IN (?, ?) AND chat IS NOT NULL AND state = 'replaced'`).all(...args(old.project, old.kind, old.key, old.key.slice(0, -37))))
          if ((r.key === old.key && keyOf(r.words) === keyOf(old.words)) || (old.chat === null && r.at === old.said)) turn.run('replaced', at, r.id);
        const mark = words === null ? 'removed' : null, mine = randomUUID();
        put.run(mine, old.kind, old.project, null, old.topic, old.key, text, 1, 0, mark, null, at, mark ?? 'live', null, seen(old));
        db.prepare('UPDATE project_memory SET edited = 1 WHERE id = ?').run(mine);
        const holders = words !== null && keyOf(old.words) === keyOf(text) ? [] : db.prepare(`SELECT chat, words FROM project_memory WHERE ${same(old.project)} AND kind = ? AND key = ? AND chat IS NOT NULL AND seeded = 0 AND state = 'replaced'`).all(...args(old.project, old.kind, old.key));
        return { project: old.project, stale: holders.filter((r) => words === null || keyOf(r.words) !== keyOf(text)).map((r) => ({ chat: r.chat, topic: old.topic, words: words === null ? old.words : text, dropped: words === null, reading: words === null && old.checked === 0, said: at })) };
      });
    },
    // An idea the user typed in P9 themselves. Its first words are its topic; its key is all of them, so only the same idea replaces it. Gives { project }, or { error }.
    addIdea(project, words) {
      if (words.length > MEMORY.item) return { error: 'request-refused' };
      const text = flat(scrub(words)), topic = cut(text, 60), at = now();
      let key = keyOf(text);
      if (!key || text.length > MEMORY.words) return { error: 'request-refused' };
      return whole('memory_idea', () => {
        const was = db.prepare(`SELECT id, key, words, state FROM project_memory WHERE ${same(project)} AND kind = 'idea' AND chat IS NULL`).all(...args(project)), again = (r) => (r.state === 'live' ? keyOf(r.words) : r.key) === key;
        for (const r of was) if (again(r)) db.prepare('DELETE FROM project_memory WHERE id = ?').run(r.id);
        if (was.some((r) => r.key === key && !again(r))) key += ' ' + randomUUID(); // that one was edited since: it is another idea now
        put.run(randomUUID(), 'idea', project, null, topic, key, text, 1, 0, null, null, at, 'live', null, at);
        for (const r of was) if (again(r) && r.key !== key) sentTo(project, r.key, project, key);
        settle(project, key);
        return { project };
      });
    },
    // An idea was put in this chat's box. was: the empty chat this one took the place of. Gives {}, or { error }.
    sendIdea(id, chat, title, was) {
      const idea = db.prepare("SELECT project, key FROM project_memory WHERE id = ? AND state = 'live' AND kind = 'idea'").get(id);
      if (!idea) return { error: 'unknown-line' };
      const of = [idea.project ?? '', idea.key];
      return whole('memory_sent', () => {
        if (was) db.prepare('DELETE FROM idea_chats WHERE project = ? AND key = ? AND chat = ?').run(...of, was);
        db.prepare('INSERT OR REPLACE INTO idea_chats (project, key, chat, title, at) VALUES (?, ?, ?, ?, ?)').run(...of, chat, cut(scrub(flat(title)), MEMORY.title), now());
        newest(...of);
        return {};
      });
    },
    // The decisions let go in this chat itself, by key.
    letGo: (chat) => new Set(db.prepare("SELECT key FROM project_memory WHERE chat = ? AND kind = 'decision' AND state = 'dropped'").all(chat).map((r) => r.key)),
    // Every live idea, whichever project it is in, newest first.
    ideas: () => db.prepare("SELECT id, project, chat, topic, key, words, checked, said, seeded FROM project_memory WHERE kind = 'idea' AND state = 'live' ORDER BY said DESC, id").all().map(({ key, ...r }) => ({ ...r, checked: r.checked === 1, seeded: r.seeded === 1, sent: sentOf.all(r.project ?? '', key) })),
    // The live lines of a project (null: the chats outside one), newest first.
    list: (project, kind) => db.prepare(`SELECT id, kind, project, chat, topic, key, words, checked, date, said, edited, seeded FROM project_memory WHERE ${same(project)} AND kind = ? AND state = 'live' ORDER BY said DESC, id`).all(...args(project, kind)).map((r) => ({ ...r, checked: !!r.checked, edited: !!r.edited, seeded: !!r.seeded, ...(kind === 'idea' && { sent: sentOf.all(project ?? '', r.key) }) })),
  };
}
