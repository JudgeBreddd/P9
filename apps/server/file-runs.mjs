// Files' Run and New scratch file (SECURITY.md § Run a file), on the desktop and a paired phone. Only a person's press
// reaches these routes: no agent tool names them, and opening a file runs nothing.
import path from 'node:path';
import { stillAuthorized } from './authority.mjs';
import { runsWith } from '../../packages/protocol/index.mjs';
import { createDirectory, createFile, listDirectory, readFile } from '../../packages/files/index.mjs';

// The line typed into the new terminal, or null for a file P9 does not run. The name is one quoted word, never shell text,
// and starts with ./ so a leading dash is not an option. A control character in a name would act as a key press, so it is
// refused. The shell looks the program up, so a missing one is named there ("python3: command not found"): the daemon's own
// PATH can lack what the person's shell has (nvm's node).
export function runLine(name, platform = process.platform) {
  const kind = runsWith(name), command = kind === 'python' && platform !== 'win32' ? 'python3' : kind;
  if (!command || /[\p{Cc}\p{Zl}\p{Zp}]/u.test(name)) return null;
  // PowerShell: inside single quotes only a quote is special, and it takes the curly ones as quotes too; doubled is itself.
  if (platform === 'win32') return `${command} '${('./' + name).replace(/['\u2018-\u201b]/g, '$&$&')}'`;
  // bash, zsh and fish read this alike: fish takes \' and \\ inside single quotes, so both go outside them.
  return `${command} '${('./' + name).replace(/['\\]/g, "'\\$&'")}'`;
}

const SCRATCH = { py: '.py', ts: '.ts', md: '.md' };
const pad = (n) => String(n).padStart(2, '0');

// writeTarget(c, body): the folder and the name in it that a save of this body would write (server.mjs, PUT /files).
// Answers named (GET /terminals' rows, each run's with the file it runs) and moved (a file or folder renamed: its runs follow).
export function fileRunRoutes({ api, json, reply, db, workspace, terminals, writeTarget, readOnly, platform = process.platform }) {
  // Each file's run terminal, kept across a daemon restart as the terminals themselves are.
  db.exec('CREATE TABLE IF NOT EXISTS file_runs (file TEXT PRIMARY KEY, terminal TEXT NOT NULL)');
  let turn = Promise.resolve();
  // One at a time, so two presses on one file never leave two terminals.
  const inTurn = (work) => { const mine = turn.then(work); turn = mine.catch(() => {}); return mine; };

  // { path, hash }: runs the file only as it was saved (hash), in its own folder. The terminal of its last run is stopped first.
  api.post('/files/run', async (c) => {
    const { target, input } = await writeTarget(c, await json(c));
    if (target.error) return reply(c, target);
    if (!input || Object.keys(input).sort().join() !== 'hash,path' || typeof input.path !== 'string' || typeof input.hash !== 'string') return c.json({ error: 'request-refused' }, 400);
    const line = runLine(input.path.split('/').pop(), platform);
    if (!line) return c.json({ error: 'not-runnable' }, 400);
    return reply(c, await inTurn(async () => {
      const now = await readFile(target.root, input.path, { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide });
      if (now.hash !== input.hash) return { status: 409, error: 'file-changed' };
      stillAuthorized(); // a phone signed out during the read runs nothing
      const file = path.join(target.root, input.path), last = db.prepare('SELECT terminal FROM file_runs WHERE file = ?').get(file)?.terminal;
      if (last) {
        const ended = await terminals.stop(last);
        if (ended.result === 'cleanup-failed') return { status: 500, error: 'stop-failed' };
      }
      const made = await terminals.create({}, { cwd: path.dirname(file), typed: line, run: true, phone: !!c.get('device') });
      if (made.terminal) db.prepare('INSERT INTO file_runs VALUES (?, ?) ON CONFLICT(file) DO UPDATE SET terminal = excluded.terminal').run(file, made.terminal);
      return made;
    }));
  });

  const folder = () => db.prepare("SELECT value FROM prefs WHERE key = 'scratch-folder'").get()?.value ?? 'scratch';
  // Makes the folder and each one above it that is missing; the walk refuses a locked name, a link and a way out.
  const makeFolder = async (dir) => {
    const parts = dir.split('/');
    for (let i = 1; i <= parts.length; i++) await createDirectory(workspace, parts.slice(0, i).join('/')).catch((error) => { if (error.code !== 'EEXIST') throw error; });
    await listDirectory(workspace, dir); // a file of that name is no folder
  };
  api.get('/files/scratch', (c) => c.json({ folder: folder() }));
  // { folder }: a workspace folder, made now, so one that cannot be used is refused here and not at the first file.
  api.put('/files/scratch', async (c) => {
    const body = await json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'folder' || typeof body.folder !== 'string') return c.json({ error: 'request-refused' }, 400);
    const dir = body.folder.trim().replace(/\/+$/, '');
    if (!dir || dir.length > 1000) return c.json({ error: 'request-refused' }, 400);
    stillAuthorized();
    await makeFolder(dir);
    db.prepare("INSERT INTO prefs (key, value) VALUES ('scratch-folder', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(dir);
    return c.json({ folder: dir });
  });
  // { type }: an empty file named for the day, create-only; a taken name gets -2, -3 and so on.
  api.post('/files/scratch', async (c) => {
    const body = await json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'type' || !Object.hasOwn(SCRATCH, body.type)) return c.json({ error: 'request-refused' }, 400);
    stillAuthorized();
    const dir = folder(), now = new Date(), day = [now.getFullYear(), pad(now.getMonth() + 1), pad(now.getDate())].join('-');
    await makeFolder(dir);
    for (let n = 1; n <= 1000; n++) {
      const file = `${dir}/scratch-${day}${n > 1 ? '-' + n : ''}${SCRATCH[body.type]}`;
      if (readOnly(file)) continue;
      try { await createFile(workspace, file, ''); return c.json({ path: file }, 201); }
      catch (error) { if (error.code !== 'EEXIST') throw error; }
    }
    return c.json({ error: 'file-exists' }, 409);
  });

  return {
    // file: the path in the workspace, or the whole path of a file outside it.
    named: (rows) => {
      const files = new Map(db.prepare('SELECT file, terminal FROM file_runs').all().map((x) => [x.terminal, x.file]));
      return rows.map((row) => {
        const file = files.get(row.id);
        return !file ? row : { ...row, file: file.startsWith(workspace + path.sep) ? path.relative(workspace, file).split(path.sep).join('/') : file };
      });
    },
    moved: (root, from, to) => {
      const old = path.join(root, from), now = path.join(root, to);
      for (const { file } of db.prepare('SELECT file FROM file_runs').all())
        if (file === old || file.startsWith(old + path.sep)) db.prepare('UPDATE OR REPLACE file_runs SET file = ? WHERE file = ?').run(now + file.slice(old.length), file);
    },
  };
}
