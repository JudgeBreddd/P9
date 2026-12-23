// Files' Run and New scratch file at the daemon (apps/server/file-runs.mjs): the one line P9 types, that only the saved bytes
// run, that one file has one run, and where scratch files go. The buttons are next-file-editor's and next-phone's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { runLine } from '../apps/server/file-runs.mjs';
import { remoteDaemon } from './helpers.mjs';

const linux = process.platform === 'linux';
const sha = (text) => createHash('sha256').update(text).digest('hex');
const ODD = `it's "a" $(touch bad) \\ & b.py`;
const NAMED = ODD.replace('\\ ', ''); // the daemon opens no path with a backslash in it
const soon = async (read, want) => { let got; for (const end = Date.now() + 20000; Date.now() < end;) { got = await read().catch(() => undefined); if (got === want) return; await new Promise((r) => setTimeout(r, 100)); } assert.equal(got, want); };

test('Run types one program and one quoted name, and nothing for a file it does not run', async () => {
  assert.equal(runLine('a.py', 'linux'), "python3 './a.py'");
  for (const name of ['a.js', 'a.mjs', 'a.cjs', 'a.ts', 'a.mts', 'a.cts']) assert.equal(runLine(name, 'linux'), `node './${name}'`);
  assert.equal(runLine('-c.py', 'linux'), "python3 './-c.py'", 'a leading dash is no option');
  for (const name of ['a.sh', 'a.md', 'a.tsx', 'py', 'a.py\n', 'a\nid.py', 'a\u0003.py', 'a\u001b.py', 'a\u2028.py']) assert.equal(runLine(name, 'linux'), null, JSON.stringify(name));
  // PowerShell reads a curly quote as a quote too; each is doubled.
  assert.equal(runLine("it's \u2019 $x.py", 'win32'), "python './it''s \u2019\u2019 $x.py'");
});

test('a shell reads the typed name as one word, whatever is in it', { skip: !linux }, async (t) => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-run-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  await writeFile(path.join(dir, ODD), 'import sys\nprint(sys.argv[0])\n');
  for (const shell of ['sh', 'bash']) assert.equal((await promisify(execFile)(shell, ['-c', runLine(ODD, 'linux')], { cwd: dir })).stdout, './' + ODD + '\n');
  await assert.rejects(readFile(path.join(dir, 'bad')), 'the name ran as a command');
});

test('Run starts the saved file in its own folder, refuses anything else, and leaves one terminal for each file', { skip: !linux, timeout: 90000 }, async (t) => {
  const PY = 'open("ran.txt", "a").write("py\\n")\nimport time\ntime.sleep(600)\n', TS = 'import { writeFileSync } from "node:fs"\nconst n: number = 42\nwriteFileSync("ts.txt", String(n))\n';
  const server = await remoteDaemon(t, { setup: async ({ workspace, directory }) => {
    await mkdir(path.join(workspace, 'my code'));
    await mkdir(path.join(workspace, 'secrets'));
    await writeFile(path.join(workspace, 'my code', NAMED), PY);
    await writeFile(path.join(workspace, 'my code', 'two.ts'), TS);
    await writeFile(path.join(workspace, 'secrets', 'key.py'), PY);
    await writeFile(path.join(directory, 'out.py'), PY);
    await symlink(path.join(directory, 'out.py'), path.join(workspace, 'link.py'));
    return {};
  } });
  const file = 'my code/' + NAMED, run = (body) => server.desk('/files/run', 'POST', body);
  const running = async () => (await server.desk('/terminals')).body.terminals.filter((x) => x.state === 'running').map((x) => x.id);
  const ran = () => readFile(path.join(server.workspace, 'my code', 'ran.txt'), 'utf8');
  // Refused, and no terminal: text that is not the saved text, another kind of file, a locked or linked one, a way out, an extra field.
  assert.deepEqual([(await run({ path: file, hash: sha('other') })).status, (await run({ path: file, hash: sha('other') })).body], [409, { error: 'file-changed' }]);
  assert.deepEqual((await run({ path: 'note.txt', hash: sha('original') })).body, { error: 'not-runnable' });
  for (const bad of [{ path: 'secrets/key.py', hash: sha(PY) }, { path: 'link.py', hash: sha(PY) }, { path: '../out.py', hash: sha(PY) }, { path: 'gone.py', hash: sha(PY) }, { path: file }, { path: file, hash: sha(PY), command: 'id' }, [], null])
    assert.ok((await run(bad)).status >= 400, JSON.stringify(bad));
  assert.deepEqual(await running(), []);

  const first = await run({ path: file, hash: sha(PY) });
  assert.equal(first.status, 201, JSON.stringify(first.body));
  await soon(ran, 'py\n');
  assert.deepEqual(await running(), [first.body.terminal]);
  // Again, twice at once: each ends the one before it.
  const [a, b] = await Promise.all([run({ path: file, hash: sha(PY) }), run({ path: file, hash: sha(PY) })]);
  assert.deepEqual([a.status, b.status], [201, 201]);
  assert.deepEqual(await running(), [b.body.terminal]);
  // Another file has its own, and TypeScript runs as it is.
  const ts = await run({ path: 'my code/two.ts', hash: sha(TS) });
  assert.equal(ts.status, 201);
  await soon(() => readFile(path.join(server.workspace, 'my code', 'ts.txt'), 'utf8'), '42');
  assert.deepEqual((await running()).sort(), [b.body.terminal, ts.body.terminal].sort());
  // The list says which file each runs, so a reloaded page finds it and Terminal can tell a plain shell apart.
  const files = async () => Object.fromEntries((await server.desk('/terminals')).body.terminals.filter((x) => x.state === 'running').map((x) => [x.id, x.file]));
  assert.deepEqual(await files(), { [b.body.terminal]: file, [ts.body.terminal]: 'my code/two.ts' });
  const shell = (await server.desk('/terminals', 'POST', {})).body.terminal;
  const later = await run({ path: file, hash: sha(PY) });
  assert.deepEqual(await files(), { [ts.body.terminal]: 'my code/two.ts', [shell]: undefined, [later.body.terminal]: file });
  // Renamed, the file keeps its run: running it again ends that one.
  assert.equal((await server.desk('/files', 'PATCH', { path: file, to: 'my code/c.py' })).status, 200);
  assert.equal((await files())[later.body.terminal], 'my code/c.py');
  const again = await run({ path: 'my code/c.py', hash: sha(PY) });
  assert.deepEqual((await running()).sort(), [ts.body.terminal, shell, again.body.terminal].sort());
});

test('A scratch file is empty, named for the day, never over another, in the folder that was picked', { skip: !linux, timeout: 60000 }, async (t) => {
  const server = await remoteDaemon(t), make = (type) => server.desk('/files/scratch', 'POST', { type });
  const on = (name) => readFile(path.join(server.workspace, name), 'utf8');
  assert.deepEqual((await server.desk('/files/scratch')).body, { folder: 'scratch' });
  const first = await make('py'), day = /^scratch\/scratch-(\d{4}-\d\d-\d\d)\.py$/.exec(first.body.path)?.[1];
  assert.ok(day, JSON.stringify(first.body));
  assert.equal(await on(first.body.path), '');
  await writeFile(path.join(server.workspace, first.body.path), 'mine');
  assert.equal((await make('py')).body.path, `scratch/scratch-${day}-2.py`);
  assert.equal((await make('ts')).body.path, `scratch/scratch-${day}.ts`);
  assert.equal(await on(first.body.path), 'mine');
  for (const bad of ['sh', '', '__proto__', 1]) assert.equal((await make(bad)).status, 400, String(bad));
  // A folder that cannot be used is refused when it is picked, and the old one stays.
  for (const bad of ['', '../out', '/tmp', '.git', 'secrets/x', 'note.txt', 5]) assert.ok((await server.desk('/files/scratch', 'PUT', { folder: bad })).status >= 400, String(bad));
  assert.deepEqual((await server.desk('/files/scratch')).body, { folder: 'scratch' });
  assert.deepEqual((await server.desk('/files/scratch', 'PUT', { folder: 'code/tries/' })).body, { folder: 'code/tries' });
  assert.equal((await make('md')).body.path, `code/tries/scratch-${day}.md`);
});
