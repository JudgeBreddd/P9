// A chat's notes file (apps/server/chat-notes.mjs): made at its start, told to every agent, kept through compactions,
// and never in the way of a message. The test plays the agent that writes the file.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { restart, versionSeen } from './helpers.mjs';
import { boot, call, until, events, rows, pause } from './delegate-helpers.mjs';
import { NOTES, NOTES_FROM, NOTES_TEXT } from '../apps/server/chat-notes.mjs';

const skip = process.platform === 'win32' ? 'POSIX links, modes and pipes' : false;
const wait = async (check, what) => { for (let i = 0; i < 150; i += 1) { const got = await check(); if (got) return got; await pause(100); } assert.fail('timed out: ' + what); };
// The instructions and reminders the agent got as messages, in order.
const told = (instance) => { try { return fs.readFileSync(path.join(instance.workspace, 'notes.log'), 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l).trim()); } catch { return []; } };
const TEXT = NOTES_FROM + "This chat's notes file is "; // the instructions when they go as a message
const set = (instance, body) => call(instance, '/chat-notes', 'POST', body);
const start = async (t, ...markers) => { const instance = await boot(t); for (const name of ['notes.log', ...markers]) fs.writeFileSync(path.join(instance.workspace, name), ''); return instance; };
const open = async (instance, provider = 'claude', more = {}) => { const made = await call(instance, '/chat', 'POST', { provider, ...more }); assert.ok(made.body.conversation, JSON.stringify(made)); return made.body.conversation; };
const ended = async (instance, id) => (await events(instance, id)).filter((e) => e.type === 'turn-end' || e.type === 'error').length;
const say = async (instance, id, text) => {
  const before = await ended(instance, id), sent = await call(instance, `/chat/${id}/prompt`, 'POST', { text });
  assert.equal(sent.status, 202, JSON.stringify(sent));
  await wait(async () => (await ended(instance, id)) > before, text);
  return (await events(instance, id)).filter((e) => e.data?.sessionUpdate === 'agent_message_chunk').at(-1)?.data.content.text ?? '';
};
// The standing text its session has, and the notes path in it.
const system = async (instance, id) => JSON.parse((await say(instance, id, 'tmp')).slice(4)).system;
const pathIn = (text) => /notes file is (\/.*?\/notes\.md)/.exec(text)?.[1] ?? null;
const fileOf = (instance, id) => { const hit = fs.readdirSync(instance.directory, { recursive: true }).find((f) => String(f).endsWith(path.join('notes', id, 'notes.md'))); return hit ? path.join(instance.directory, String(hit)) : null; };

const DECIDED = ['Use Postgres', 'Ship on Friday', 'Blue buttons', 'No tracking', 'One page'];
const page = (list, ideas = ['a dark mode', 'an export button']) => `## Goal\nShip it\n\n## Decisions\n${list.map((d, i) => `- topic ${i} (2026-01-0${i + 1}): "${d}"`).join('\n')}\n\n## Ideas\n${ideas.map((d) => `- ${d}`).join('\n')}\n`;

for (const provider of ['claude', 'codex', 'agy']) test(`Chat notes (${provider}): the file is there and told at the start, and two compactions lose nothing`, { timeout: 180000, skip }, async (t) => {
  const instance = await start(t, 'dirs.log'), mine = path.join(instance.workspace, 'CLAUDE.md');
  fs.writeFileSync(mine, '# Mine\r\nleave this alone\n');
  const before = fs.readFileSync(mine), id = await open(instance, provider);
  const text = await system(instance, id), file = pathIn(text);
  assert.ok(file, text);
  assert.ok(text.includes(NOTES_TEXT.replaceAll('{file}', file)), 'the instructions are the ones Settings shows');
  assert.equal(file, fileOf(instance, id));
  assert.match(fs.readFileSync(file, 'utf8'), /^## Goal\n[^]*## Now\n[^]*## Waiting on\n[^]*## Decisions\n[^]*## Ideas\n[^]*## How the user works\n[^]*## Where things are\n$/);
  assert.equal(fs.statSync(file).mode & 0o777, 0o600);
  // Its agent is given its own folder and nothing above it.
  const given = JSON.parse(fs.readFileSync(path.join(instance.workspace, 'dirs.log'), 'utf8').trim().split('\n').at(-1)).dirs;
  assert.ok(given.includes(path.dirname(file)), JSON.stringify(given));
  for (const above of [path.dirname(path.dirname(file)), path.join(path.dirname(file), '..', '..'), path.join(path.dirname(file), '..', '..', '..')].map((p) => path.resolve(p))) assert.ok(!given.includes(above), above);
  // Five decisions and two ideas; one decision is changed, then a compaction inside a turn and one by itself.
  fs.writeFileSync(file, page(DECIDED));
  const now = DECIDED.with(1, 'Ship on Monday');
  fs.writeFileSync(file, page(now));
  await say(instance, id, 'squeeze1');
  const squeezed = () => told(instance).filter((l) => l.startsWith('[P9: this chat was just compacted.') && l.includes(file)).length;
  assert.equal(squeezed(), 1, 'the line joined the running turn');
  // This turn ends as the compaction does, so the line may come with the next message; never twice.
  await say(instance, id, 'squeezeu2'); await say(instance, id, 'hello');
  assert.equal(squeezed(), 2, 'told after the second');
  assert.equal(fs.readFileSync(file, 'utf8'), page(now), 'P9 left the file as its agent wrote it');
  assert.ok(!fs.readFileSync(file, 'utf8').includes('Friday'));
  // Nothing but the lines Settings shows, and the user's own file as it was.
  const { lines } = (await call(instance, '/chat-notes')).body;
  for (const line of told(instance)) assert.ok(lines.some((l) => l.replace('{file}', () => file) === line), line);
  assert.deepEqual(fs.readFileSync(mine), before);
  assert.deepEqual(fs.readdirSync(instance.workspace).filter((f) => /notes\.md|AGENTS/.test(f)), []);
  console.log(`PASS chat notes ${provider}: ${given.length} folders given, ${told(instance).length} reminders over two compactions`);
});

test('Chat notes: an agent that takes no system prompt is told in its first message, and again after a compaction', { timeout: 180000, skip }, async (t) => {
  const instance = await start(t, 'no-system-prompt'), id = await open(instance, 'agy');
  const note = JSON.parse((await say(instance, id, 'tmp')).slice(4));
  assert.equal(note.system, 'none');
  const file = pathIn(note.note);
  assert.ok(file && note.note.includes(NOTES_FROM + NOTES_TEXT.replaceAll('{file}', file)), note.note);
  await say(instance, id, 'squeeze1');
  const line = await wait(() => told(instance)[0], 'the line');
  assert.ok(line.startsWith('[P9: this chat was just compacted.') && line.includes(NOTES_FROM + NOTES_TEXT.replaceAll('{file}', file)), line);
});

test('Chat notes: a chat made before them, or a changed text, is told once in a message at its next start', { timeout: 180000, skip }, async (t) => {
  const instance = await start(t);
  await set(instance, { on: false });
  const id = await open(instance);
  assert.ok(!(await system(instance, id)).includes('notes file is'), 'off: nothing is told');
  assert.equal(fileOf(instance, id), null, 'off: no file');
  await set(instance, { on: true });
  await call(instance, `/chat/${id}/stop`, 'POST', {});
  await say(instance, id, 'hello');
  assert.equal(told(instance).filter((l) => l.startsWith(TEXT)).length, 1);
  await say(instance, id, 'hello');
  assert.equal(told(instance).filter((l) => l.startsWith(TEXT)).length, 1, 'once a start');
  assert.ok(fileOf(instance, id));
});

test('Chat notes: a fork starts with an empty file of its own, and is told that one', { timeout: 180000, skip }, async (t) => {
  const instance = await start(t);
  fs.mkdirSync(path.join(instance.workspace, 'forks'));
  const id = await open(instance);
  await say(instance, id, 'plum');
  fs.writeFileSync(fileOf(instance, id), page(DECIDED));
  const at = (await events(instance, id)).findLast((e) => e.data?.sessionUpdate === 'agent_message_chunk').cursor;
  const made = await call(instance, `/chat/${id}/fork`, 'POST', { at });
  assert.equal(made.status, 201, JSON.stringify(made.body));
  const fork = made.body.conversation;
  await say(instance, fork, 'hello');
  const file = fileOf(instance, fork), line = told(instance).find((l) => l.startsWith(TEXT));
  assert.ok(file && !fs.readFileSync(file, 'utf8').includes('Postgres'));
  assert.equal(pathIn(line), file);
  assert.ok(!told(instance).some((l) => l.includes(id)), 'never the first chat\'s path');
});

test('Chat notes: context 75% full, five messages with no change, and a long file are each said once, as facts change', { timeout: 180000, skip }, async (t) => {
  const instance = await start(t), id = await open(instance), count = (what) => told(instance).filter((l) => l.startsWith(what)).length;
  const FULL = "[P9: this chat's context is about ", BEHIND = '[P9: the user has sent ', LONG = "[P9: this chat's notes file is over ";
  await say(instance, id, 'fill 700');
  const file = fileOf(instance, id);
  assert.equal(count(FULL), 0);
  await say(instance, id, 'fill 760'); await say(instance, id, 'fill 800');
  await wait(() => count(FULL) === 1, 'full'); await pause(500);
  assert.equal(count(FULL), 1, 'once for this fill');
  await call(instance, `/chat/${id}/stop`, 'POST', {});
  await say(instance, id, 'fill 800'); await say(instance, id, 'hello');
  assert.equal(count(FULL), 1, 'nor after its agent starts again');
  await say(instance, id, '/compact');
  await say(instance, id, 'fill 760'); await say(instance, id, 'hello');
  await wait(() => count(FULL) === 2, 'full again after a compaction');
  await say(instance, id, 'fill 300'); await say(instance, id, 'fill 760 on');
  assert.equal(count(FULL), 3, 'in the running turn when it goes on');
  fs.writeFileSync(file, page(DECIDED));
  const was = count(BEHIND);
  for (let i = 0; i <= NOTES.messages; i += 1) { assert.equal(count(BEHIND), was, 'message ' + i); await say(instance, id, 'hello'); }
  assert.equal(count(BEHIND), was + 1, 'five with no change, told with the next');
  fs.writeFileSync(file, page(DECIDED) + 'x'.repeat(NOTES.characters));
  await say(instance, id, 'hello'); await say(instance, id, 'hello'); await say(instance, id, 'hello');
  assert.equal(count(LONG), 1, 'long is said once');
  fs.writeFileSync(file, page(DECIDED)); await say(instance, id, 'hello');
  fs.writeFileSync(file, page(DECIDED) + 'y'.repeat(NOTES.characters)); await say(instance, id, 'hello'); await say(instance, id, 'hello');
  assert.equal(count(LONG), 2, 'and again after it was cut');
});

test('Chat notes: a slash command\'s turn that compacts on its way is told in that turn', { timeout: 180000, skip }, async (t) => {
  const instance = await start(t), id = await open(instance);
  await say(instance, id, '/tidy squeeze');
  assert.equal(told(instance).filter((l) => l.startsWith('[P9: this chat was just compacted.')).length, 1);
});

test('Chat notes: its agent writes its own file without asking the user, and any other write is still asked', { timeout: 180000, skip }, async (t) => {
  const instance = await start(t), id = await open(instance), other = await open(instance);
  await say(instance, id, 'hello'); await say(instance, other, 'hello');
  const file = fileOf(instance, id), theirs = fileOf(instance, other), folder = path.dirname(file);
  // Whether P9 answered a request alone; one that reached the user is answered No.
  const alone = async (name, at, more = {}) => {
    const from = (await events(instance, id)).length;
    const sent = await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'perm-json ' + JSON.stringify({ name, kind: 'edit', title: name, rawInput: { file_path: at }, locations: [{ path: at }], ...more }) });
    assert.equal(sent.status, 202);
    const got = await wait(async () => (await events(instance, id)).slice(from).find((e) => ['approval', 'auto-allowed'].includes(e.type)), 'an answer');
    if (got.type === 'approval') await call(instance, `/chat/${id}/answer`, 'POST', { request: got.data.request, answer: { optionId: 'reject' } });
    await wait(async () => (await events(instance, id)).slice(from).some((e) => e.type === 'turn-end'), 'the end');
    return got.type === 'auto-allowed';
  };
  assert.deepEqual([await alone('Write', file), await alone('Edit', file)], [true, true]);
  for (const [what, ...ask] of [['another chat\'s', 'Write', theirs], ['a second file', 'Write', path.join(folder, 'more.md')], ['a way round', 'Write', `${folder}/../${id}/notes.md`], ['a command', 'Bash', file],
    ['two places', 'Edit', file, { locations: [{ path: file }, { path: theirs }] }], ['no path', 'Write', undefined], ['a reason given', 'Write', file, { requestMeta: { claudeCode: { matchedAskRule: 'Write' } } }]]) assert.equal(await alone(...ask), false, what);
  fs.rmSync(file); fs.linkSync(theirs, file); assert.equal(await alone('Write', file), false, 'one file under two names');
  fs.rmSync(file); fs.symlinkSync(theirs, file); assert.equal(await alone('Write', file), false, 'a link');
  fs.rmSync(file); await set(instance, { on: false }); assert.equal(await alone('Write', file), false, 'switched off');
});

test('Chat notes: no state of the file stops or delays a message, and P9 reads and writes nothing through a link', { timeout: 240000, skip }, async (t) => {
  const instance = await start(t), id = await open(instance);
  await say(instance, id, 'hello');
  const file = fileOf(instance, id), folder = path.dirname(file), outside = path.join(instance.directory, 'outside.md');
  fs.writeFileSync(outside, 'not yours\n');
  const fine = async (what) => {
    const at = Date.now();
    assert.equal(await say(instance, id, 'hello'), 'echo:hello', what);
    await say(instance, id, 'squeeze');
    await call(instance, `/chat/${id}/stop`, 'POST', {});
    assert.equal(await say(instance, id, 'hello'), 'echo:hello', what + ', after a stop');
    assert.ok(Date.now() - at < 30000, what + ' took ' + (Date.now() - at));
  };
  fs.rmSync(folder, { recursive: true }); await fine('missing');
  assert.ok(fs.existsSync(file), 'made again');
  fs.chmodSync(file, 0o400); await fine('read-only');
  fs.chmodSync(file, 0o000); await fine('unreadable'); fs.chmodSync(file, 0o600);
  fs.writeFileSync(file, Buffer.alloc(NOTES.readBytes * 20, 'a')); await fine('huge');
  fs.writeFileSync(file, Buffer.from([0xff, 0xfe, 0, 0, 0xc3, 0x28])); await fine('broken');
  fs.rmSync(file); fs.symlinkSync(outside, file); await fine('a link');
  assert.ok(!(await system(instance, id)).includes('outside'));
  fs.writeFileSync(outside, page(['not yours'])); fs.rmSync(file); fs.linkSync(outside, file); await fine('a second name for another file');
  assert.ok(!fs.readdirSync(path.join(path.dirname(folder), '.earlier')).some((f) => fs.readFileSync(path.join(path.dirname(folder), '.earlier', f), 'utf8').includes('not yours')), 'its text was not kept');
  fs.writeFileSync(outside, 'not yours\n');
  fs.rmSync(file); execFileSync('mkfifo', [file]); await fine('a pipe');
  fs.rmSync(file); fs.mkdirSync(file); await fine('a folder');
  fs.rmSync(folder, { recursive: true }); fs.symlinkSync(instance.directory, folder); await fine('a linked folder');
  assert.ok(!fs.existsSync(path.join(instance.directory, 'notes.md')), 'nothing made through the link');
  fs.unlinkSync(folder);
  const all = path.dirname(folder); fs.rmSync(all, { recursive: true }); fs.writeFileSync(all, ''); await fine('no notes folder');
  assert.equal(fs.readFileSync(outside, 'utf8'), 'not yours\n');
});

test('Chat notes: the earlier copy outlives an emptied file, a deleted chat takes its notes with it, and off adds nothing', { timeout: 180000, skip }, async (t) => {
  const instance = await start(t), id = await open(instance), other = await open(instance);
  await say(instance, id, 'hello'); await say(instance, other, 'hello');
  const file = fileOf(instance, id), theirs = fileOf(instance, other), copy = path.join(path.dirname(path.dirname(file)), '.earlier', id + '.md');
  assert.notEqual(file, theirs);
  fs.writeFileSync(file, page(DECIDED)); await say(instance, id, 'hello');
  assert.equal(fs.readFileSync(copy, 'utf8'), page(DECIDED));
  fs.writeFileSync(file, ''); await say(instance, id, 'hello');
  assert.equal(fs.readFileSync(copy, 'utf8'), page(DECIDED), 'an emptied file does not replace it');
  await call(instance, `/chat/${id}/archive`, 'POST', { archived: true });
  assert.ok(fs.existsSync(file), 'an archived chat keeps its notes');
  const gone = await call(instance, `/chat/${id}/delete`, 'POST', {});
  if (gone.status !== 200) assert.fail(JSON.stringify(gone));
  await wait(() => !fs.existsSync(path.dirname(file)) && !fs.existsSync(copy), 'deleted with the chat');
  assert.ok(fs.existsSync(theirs), 'the other chat keeps its own');
  // Off: existing notes stay, and a new chat has none.
  assert.equal((await set(instance, { on: false })).body.on, false);
  const plain = await open(instance);
  assert.ok(!(await system(instance, plain)).includes('notes file'));
  await say(instance, plain, 'fill 900'); await say(instance, plain, 'squeeze'); await say(instance, plain, 'hello');
  assert.deepEqual([told(instance), fileOf(instance, plain), fs.existsSync(theirs)], [[], null, true]);
});

test('Chat notes: the text is the user\'s to change, never without {file}, and Reset brings the shipped one back', { timeout: 180000, skip }, async (t) => {
  const instance = await start(t), shipped = (await call(instance, '/chat-notes')).body;
  assert.deepEqual([shipped.on, shipped.text, shipped.changed, shipped.lines.length], [true, NOTES_TEXT, false, 4]);
  assert.ok(NOTES_TEXT.length < 1500);
  for (const bad of [{ text: 'no path' }, { text: 5 }, { on: 'yes' }, {}, null, { text: '{file}' + 'x'.repeat(NOTES.textMax) }]) assert.equal((await set(instance, bad)).status, 400, String(JSON.stringify(bad)).slice(0, 40));
  assert.equal((await set(instance, { text: 'Mine: notes file is {file}, thanks.' })).body.changed, true);
  const id = await open(instance), text = await system(instance, id);
  assert.match(text, /Mine: notes file is \/.*\/notes\.md, thanks\./);
  assert.ok(!text.includes('When two things disagree'));
  assert.deepEqual((await set(instance, { text: null })).body.text, NOTES_TEXT);
  // It is kept over a restart of P9, and so is the file.
  await set(instance, { text: 'Kept {file}' });
  await say(instance, id, 'hello');
  const earlier = path.join(path.dirname(path.dirname(fileOf(instance, id))), '.earlier'), gone = '11111111-1111-4111-8111-111111111111';
  fs.mkdirSync(earlier, { recursive: true }); for (const name of [gone + '.md', gone + '.txt', 'mine.md']) fs.writeFileSync(path.join(earlier, name), 'x');
  instance.child.kill('SIGKILL'); await new Promise((r) => instance.child.once('exit', r));
  const again = await restart(t, instance, 'state-2');
  assert.equal((await call(again, '/chat-notes')).body.text, 'Kept {file}'); assert.deepEqual(fs.readdirSync(earlier).sort(), [gone + '.txt', 'mine.md'], 'only a gone chat\'s copy goes'); assert.ok((await rows(again)).some((c) => c.id === id));
});

test('Chat notes: a front chat gets the text once, in the prompt it takes fresh at every start, and an edit at its next one', { timeout: 180000, skip }, async (t) => {
  const instance = await start(t);
  await call(instance, '/front/setting', 'POST', { on: true });
  const id = await open(instance, 'claude', { front: true }), times = (text, part) => text.split(part).length - 1;
  const first = await system(instance, id), file = pathIn(first);
  assert.match(first, /^\[fresh\]/);
  assert.equal(file, fileOf(instance, id)); assert.equal(times(first, "This chat's notes file is "), 1);
  await set(instance, { text: 'Edited: {file}' });
  assert.equal((await call(instance, `/chat/${id}/stop`, 'POST', {})).status, 200);
  const second = await system(instance, id);
  assert.equal(times(second, 'Edited: ' + file), 1); assert.equal(times(second, "This chat's notes file is "), 0);
  await say(instance, id, 'squeeze'); await say(instance, id, 'hello');
  const lines = told(instance);
  assert.ok(lines.some((l) => l.startsWith('[P9: this chat was just compacted.')), JSON.stringify(lines));
  assert.ok(!lines.some((l) => l.includes('Edited: ')), 'told again as a message: ' + JSON.stringify(lines));
});

test('Chat notes in Settings: the switch, every line as it is sent, a text without {file} refused, an edit and Reset, on a desktop and a phone width', { timeout: 240000, skip }, async (t) => {
  const instance = await start(t), { _electron } = await import('@playwright/test');
  const profile = path.join(instance.directory, 'notes-profile');
  fs.mkdirSync(profile, { recursive: true }); await versionSeen(profile);
  const env = { ...process.env, P9_NEXT: '1' }; delete env.ELECTRON_RUN_AS_NODE;
  const app = await _electron.launch({ args: [path.join(import.meta.dirname, '..', 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
  const proc = app.process();
  t.after(async () => { await Promise.race([app.close(), pause(15000)]); proc.kill(); });
  const page = await app.firstWindow();
  await page.setViewportSize({ width: 1280, height: 900 });
  const shot = async (name) => {
    if (process.env.GITHUB_ACTIONS) return;
    for (const look of ['light', 'dark']) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), look === 'dark'); await page.waitForTimeout(400); console.log(`P9_SHOT ${name}-${look} ` + (await page.screenshot({ type: 'png' })).toString('base64')); }
  };
  await page.locator('[data-slot="chat-dock"] textarea').first().waitFor({ timeout: 30000 });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-window"]'), row = win.locator('[data-slot="settings-notes"]'), pop = page.locator('[data-slot="front-prompt-pop"]');
  await win.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const button = row.locator('[data-prompt="notes"]'), setting = async () => (await call(instance, '/chat-notes')).body;
  await button.scrollIntoViewIfNeeded(); await shot('notes-switch');
  await button.click();
  assert.equal(await pop.locator('textarea').inputValue(), NOTES_TEXT);
  assert.deepEqual(await pop.locator('li').allTextContents(), (await setting()).lines);
  await shot('notes-text');
  await pop.locator('textarea').fill('Keep notes.');
  await pop.getByRole('alert').waitFor();
  assert.ok(await pop.locator('[data-slot="front-prompt-save"]').isDisabled());
  await shot('notes-refused');
  await pop.locator('textarea').fill('Mine: {file}');
  await pop.locator('[data-slot="front-prompt-save"]').click();
  await wait(async () => (await setting()).text === 'Mine: {file}', 'saved');
  await pop.locator('[data-slot="front-prompt-reset"]').click();
  await wait(async () => { const now = await setting(); return now.text === NOTES_TEXT && !now.changed; }, 'reset');
  await pop.getByRole('button', { name: 'Close' }).click(); await pop.waitFor({ state: 'hidden' });
  await page.setViewportSize({ width: 390, height: 844 });
  await button.scrollIntoViewIfNeeded(); await shot('notes-phone-switch');
  await button.click(); await pop.waitFor(); await page.waitForTimeout(300);
  const box = await pop.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= 390 && box.y >= 0 && box.y + box.height <= 844, JSON.stringify(box));
  await shot('notes-phone-text');
  const last = await pop.locator('[data-slot="front-prompt-save"]').boundingBox();
  assert.ok(last.y + last.height <= box.y + box.height, 'Save shows without scrolling');
  await pop.getByRole('button', { name: 'Close' }).click(); await pop.waitFor({ state: 'hidden' });
  await row.getByRole('checkbox').or(row.getByRole('switch')).first().click();
  await wait(async () => !(await setting()).on, 'off');
  await button.waitFor({ state: 'detached' }); await shot('notes-phone-off');
});
