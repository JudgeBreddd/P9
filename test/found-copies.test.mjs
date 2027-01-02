// The app's copies of files that are on another machine (apps/desktop/found-copies.mjs): pieces put together, one copy for two
// clicks, and Stop at each moment until the file is handed over. The far machine is made up; the files here are real.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, readdir, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { foundCopies } from '../apps/desktop/found-copies.mjs';

const answer = (error, status) => ({ status, body: { error } });
// A far machine with one file, given in pieces of 4 bytes. before(offset) runs while a piece is on its way.
const far = (given = {}) => {
  const m = { text: 'one two three', name: 'report.pdf', type: 'pdf', mtimeMs: 1, asked: [], before: async () => {}, ...given };
  m.ask = async (offset) => {
    m.asked.push(offset);
    const instead = await m.before(offset); if (instead !== undefined) return instead;
    const all = Buffer.from(m.text);
    return { status: 200, body: { data: all.subarray(offset, offset + 4).toString('base64'), size: m.size ?? all.length, mtimeMs: m.mtimeMs, ctimeMs: 1, ino: '1', type: m.type, name: m.name } };
  };
  return m;
};
async function here() {
  const folder = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-copies-')), 'opened');
  const files = async () => (await readdir(folder, { recursive: true }).catch(() => [])).filter((name) => path.extname(name));
  const settled = async (n) => { for (let i = 0; i < 100 && (await files()).length !== n; i++) await new Promise((r) => setTimeout(r, 20)); return (await files()).length; };
  return { copies: foundCopies(folder), files, settled };
}

test('a file comes in pieces and is put together, and two clicks wait for one copy', async () => {
  const { copies, files } = await here(), m = far();
  const [a, b] = [copies.start('k', m.ask), copies.start('k', m.ask)], f = await a.file;
  assert.equal(await readFile(f.real, 'utf8'), m.text);
  assert.deepEqual([path.basename(f.real), f.type, await b.file === f, m.asked], ['report.pdf', 'pdf', true, [0, 4, 8, 12]]);
  assert.deepEqual([a.hand(), b.hand(), (await files()).length], [true, true, 1]);
});

test('an unchanged file is not copied again; one changed there, or here, is', async () => {
  const { copies } = await here(), m = far(), open = async () => { const job = copies.start('k', m.ask), f = await job.file; job.hand(); return f; };
  const first = await open(); m.asked.length = 0;
  assert.equal(await open(), first); assert.deepEqual(m.asked, [m.text.length], 'one empty piece asks');
  m.text = 'new words'; m.mtimeMs = 2;
  const second = await open(); assert.notEqual(second.real, first.real); assert.equal(await readFile(second.real, 'utf8'), 'new words');
  await writeFile(second.real, 'my edit'); assert.notEqual((await open()).real, second.real);
  assert.equal(await readFile(second.real, 'utf8'), 'my edit', 'an edited copy is left alone');
});

test('the same words on two machines give two copies', async () => {
  const { copies } = await here(), [a, b] = [copies.start('m1\0c\0report.pdf', far({ text: 'shelf' }).ask), copies.start('m2\0c\0report.pdf', far({ text: 'attic' }).ask)];
  assert.deepEqual(await Promise.all([a, b].map(async (job) => readFile((await job.file).real, 'utf8'))), ['shelf', 'attic']);
});

test('what does not open says why and leaves no part behind', async () => {
  const cases = [['program', { before: async () => answer('program', 403) }], ['program', { name: 'run.js', type: 'other' }],
    ['sign-in-file', { before: async () => answer('sign-in-file', 403) }], ['outside-folder', { before: async () => answer('outside-folder', 403) }],
    ['daemon-unavailable', { before: async (offset) => offset ? answer('daemon-unavailable', 503) : undefined }], ['daemon-unavailable', { before: async () => { throw new Error('off'); } }],
    ['not-linked', { before: async () => answer('login-required', 401) }], ['gone', { before: async () => answer('gone', 404) }],
    ['gone', { size: 3 }], ['gone', { size: 6 }], ['too-big', { size: 1024 ** 3 + 1 }]]; // 3, 6: more comes than was said, at once or later
  for (const [why, given] of cases) {
    const { copies, files } = await here();
    assert.deepEqual([(await copies.start('k', far(given).ask).file).why, await files()], [why, []], why + ' ' + JSON.stringify(given));
  }
  const { copies, files } = await here(), m = far(); m.before = async (offset) => { if (offset === 8) m.mtimeMs = 2; };
  assert.deepEqual([(await copies.start('k', m.ask).file).why, await files()], ['gone', []], 'changed while it came');
});

test('Stop while pieces come: answered at once, no further piece, no part left, for both clicks', async () => {
  const { copies, settled } = await here(), m = far(); let go; const held = new Promise((r) => { go = r; });
  let waits; const waiting = new Promise((r) => { waits = r; }); m.before = async (offset) => { if (offset === 4) { waits(); await held; } };
  const a = copies.start('k', m.ask), b = copies.start('k', m.ask); await waiting;
  assert.equal(copies.stop('k'), true);
  assert.deepEqual([(await a.file).why, (await b.file).why, a.hand(), b.hand()], ['stopped', 'stopped', false, false]);
  // A new click does not wait for the stopped one, and the stopped one's end does not touch the new copy.
  m.before = async () => {}; const again = copies.start('k', m.ask), f = await again.file;
  go(); assert.equal(await settled(1), 1); assert.equal(await readFile(f.real, 'utf8'), m.text);
  assert.deepEqual([m.asked.filter((offset) => offset === 8).length, again.hand()], [1, true]);
});

test('Stop after the last piece and before the hand-over: nothing opens and the new copy goes', async () => {
  const { copies, settled } = await here(), job = copies.start('k', far().ask);
  assert.ok((await job.file).real); assert.equal(copies.stop('k'), true);
  assert.equal(job.hand(), false); assert.equal(await settled(0), 0);
});

test('Stop after the hand-over changes nothing', async () => {
  const { copies } = await here(), job = copies.start('k', far().ask), f = await job.file;
  assert.equal(job.hand(), true); assert.equal(copies.stop('k'), false); assert.ok(await stat(f.real));
});

test('Stop while an earlier copy is checked keeps that copy', async () => {
  const { copies } = await here(), m = far(), first = copies.start('k', m.ask), f = await first.file; first.hand();
  let go; m.before = () => new Promise((r) => { go = () => r(undefined); });
  const job = copies.start('k', m.ask); while (!go) await new Promise((r) => setTimeout(r, 5));
  assert.equal(copies.stop('k'), true); go(); assert.equal((await job.file).why, 'stopped'); assert.ok(await stat(f.real));
  m.before = async () => {}; m.asked.length = 0; assert.equal(await copies.start('k', m.ask).file, f, 'and it is used again'); assert.equal(m.asked.length, 1);
});

test('a file that came but was not handed over is asked for again at the next click', async () => {
  const { copies } = await here(), m = far(), job = copies.start('k', m.ask); await job.file; job.end();
  m.asked.length = 0; await copies.start('k', m.ask).file; assert.deepEqual(m.asked, [m.text.length]);
});
