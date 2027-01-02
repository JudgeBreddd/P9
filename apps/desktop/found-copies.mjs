// Copies of files a reply links that are on another machine (this window's SSH server, or a linked machine): they come in pieces
// into this app's own folder, and p9:open-found (main.mjs) opens the copy. Kept while P9 runs, as the default app may read its
// file late; cleared at the next start.
import { appendFile, mkdir, mkdtemp, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { copyName } from '../server/file-kind.mjs';

const OPEN_MAX = 1024 ** 3; // ponytail: a bigger file (each one) is refused rather than copied; raise when someone links one
const same = (a, b) => a.size === b.size && a.mtimeMs === b.mtimeMs && a.ctimeMs === b.ctimeMs && a.ino === b.ino;
// Why no piece came, from the other machine's answer (r; null: none).
const whyNot = (r) => !r || r.status === 503 && r.body?.error === 'daemon-unavailable' ? 'daemon-unavailable' : r.status === 401 ? 'not-linked'
  : ['program', 'sign-in-file', 'outside-folder'].includes(r.body?.error) ? r.body.error : 'gone';

export function foundCopies(folder) {
  const cleared = rm(folder, { recursive: true, force: true }).catch(() => {});
  // One copy per key (machine, chat and words): a click while it comes waits for the same copy (jobs), and a later click reuses it
  // (kept) while the other machine's file has the same size, mtime, ctime and inode (one empty piece asks; ctime as no writer can
  // set it, cp -p and rsync -t put mtime back) and the copy here its own mtime (an app's save moves it; an opener's metadata touch
  // moves only ctime), so clicks never pile up copies or pulls.
  const jobs = new Map(), kept = new Map();
  const drop = (file) => rm(path.dirname(file), { recursive: true, force: true }).catch(() => {});
  async function copyOver(ask, had, job) {
    await cleared;
    let out, at, offset = had?.size ?? 0;
    try {
      do {
        const r = await ask(offset).catch(() => null), b = r?.body;
        if (job.stopped) return { why: 'stopped' };
        if (r?.status !== 200) return { why: whyNot(r) };
        const bytes = typeof b.data === 'string' ? Buffer.from(b.data, 'base64') : null, now = { size: b.size, mtimeMs: b.mtimeMs, ctimeMs: b.ctimeMs, ino: b.ino };
        if (!at) {
          // The other machine's name and kind are its word only: copyName works the kind out here again (a .js called a
          // document is refused, never copied) and makes the name one Windows can hold.
          const name = copyName(b.name, b.type);
          if (!name) return { why: 'program' };
          if (!bytes || !Number.isSafeInteger(b.size) || b.size < 0) return { why: 'gone' };
          if (b.size > OPEN_MAX) return { why: 'too-big' };
          if (had) {
            // The copy here changed (its app saved it, even at the same size): not the other machine's file any more.
            const here = await stat(had.real).catch(() => null);
            if (same(had, now) && here?.size === had.size && here.mtimeMs === had.here) return had;
            return await copyOver(ask, null, job);
          }
          at = { ...now, type: b.type };
          await mkdir(folder, { recursive: true, mode: 0o700 });
          out = path.join(await mkdtemp(path.join(folder, 'f-')), name);
          await writeFile(out, '', { mode: 0o600 });
        }
        // The file changed or was swapped there while it came, or more came than was said: not opened.
        if (!bytes || !same(now, at) || bytes.length > at.size - offset || (!bytes.length && offset < at.size)) return { why: 'gone' };
        await appendFile(out, bytes); offset += bytes.length;
      } while (!job.stopped && offset < at.size);
      if (job.stopped) return { why: 'stopped' };
      const done = { real: out, ...at, here: (await stat(out)).mtimeMs }; out = null;
      return done;
    } finally { if (out) await drop(out); }
  }
  return {
    // ask(offset): one piece from the machine that has the file. file: the copy, or { why }. hand: called right before the file is
    // opened, with nothing awaited in between; false once it was stopped. end: this click opens nothing more.
    start(key, ask) {
      const going = jobs.get(key); if (going) return going;
      const had = kept.get(key), job = { had, stopped: false, hand: () => !job.stopped && (job.end(), true), end: () => { if (jobs.get(key) === job) jobs.delete(key); } };
      jobs.set(key, job);
      const stopped = new Promise((resolve) => { job.free = () => resolve({ why: 'stopped' }); });
      job.copied = copyOver(ask, had, job).catch(() => ({ why: 'gone' })).then((f) => {
        if (!job.stopped) { if (f.why) { kept.delete(key); job.end(); } else kept.set(key, f); }
        return f;
      });
      job.file = Promise.race([stopped, job.copied]);
      return job;
    },
    // Whether the file will not open: false when it was handed over already. The message goes at once; a piece on its way ends by
    // itself. Only a copy made by this click is deleted: a program may have the earlier one open.
    stop(key) {
      const job = jobs.get(key); if (!job) return false;
      job.stopped = true; job.end(); job.free();
      if (job.had) kept.set(key, job.had); else kept.delete(key);
      void job.copied.then((f) => { if (f.real && f !== job.had) return drop(f.real); });
      return true;
    },
  };
}
