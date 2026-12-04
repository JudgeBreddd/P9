// Git actions (SECURITY.md § Git actions): a chat folder's git status and a commit on its current branch, from the
// card's git button. Runs git as the person would in a terminal there: the repository's commit hooks run (the snapshot
// reads elsewhere turn hooks off; these must not), with the person's git config. The folder
// is the chat's own (link.cwd, as a macro run finds it), never a path from the request.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, open, readFile, rename, rm, stat, utimes, writeFile } from 'node:fs/promises';
import { devNull } from 'node:os';
import path from 'node:path';
import { childEnv } from './child-env.mjs';

// actionMs: one action, every command in it together, ends inside the window's 10 minute wait (live-call.mjs).
export const LIMITS = { files: 2000, message: 10_000, output: 4000, statusMs: 10_000, actionMs: 480_000 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One process; resolves { code, out } (out: stdout+stderr, the last LIMITS.output characters), never rejects.
// code: the exit code; 'missing' (not installed), 'killed' (timed out or a signal), 'error' (anything else), so a caller
// that reads exit 1 as an answer never mistakes a stopped process for it.
function run(cmd, args, { cwd, input, timeout = LIMITS.statusMs, env = {} }) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
      env: { ...childEnv(), GIT_TERMINAL_PROMPT: '0', ...env } },
    (err, stdout = '', stderr = '') => {
      const out = (String(stdout) + String(stderr)).slice(-LIMITS.output);
      resolve({ code: !err ? 0 : err.code === 'ENOENT' ? 'missing' : err.killed || err.signal ? 'killed' : typeof err.code === 'number' ? err.code : 'error', stdout: String(stdout), out });
    });
    if (input !== undefined) child.stdin.end(input); else child.stdin?.end();
  });
}
// Reads: no hooks, no fsmonitor, no optional locks, and every content filter the repository names emptied (status can
// run a clean filter to compare a file), so a status read runs no repository-configured program and blocks no commit.
// No transport either: a partial clone missing a blob a rename check compares fails the read instead of fetching it.
const QUIET = ['-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', '-c', 'protocol.allow=never'];
const look = (cwd, args, off = []) => run('git', [...QUIET, ...off, ...args], { cwd, timeout: LIMITS.statusMs, env: { GIT_OPTIONAL_LOCKS: '0', GIT_NO_LAZY_FETCH: '1' } });
// null when the listing failed: the read stops rather than run with filters left on. A clean exit 1 is "no filter set".
async function filtersOff(cwd) {
  const r = await look(cwd, ['config', '-z', '--get-regexp', '^filter\\.']);
  if (r.code === 1 && !r.stdout) return [];
  if (r.code !== 0) return null;
  const names = new Set(r.stdout.split('\0').map(l => l.split('\n')[0].match(/^filter\.(.+)\.[^.]+$/)?.[1]).filter(Boolean));
  return [...names].flatMap(n => ['clean', 'smudge', 'process'].flatMap(k => ['-c', `filter.${n}.${k}=`]).concat(['-c', `filter.${n}.required=false`]));
}

// git status --porcelain=v2 --branch -z -> { branch, head (the commit; null when unborn), upstream, ahead, behind, files: [{ path, xy, from? }] }.
export function parsePorcelain(text) {
  const out = { branch: null, head: null, upstream: null, ahead: 0, behind: 0, files: [] };
  const recs = text.split('\0');
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]; if (!r) continue;
    if (r.startsWith('# branch.oid ')) { const o = r.slice(13); out.head = o === '(initial)' ? null : o; }
    else if (r.startsWith('# branch.head ')) { const b = r.slice(14); out.branch = b === '(detached)' ? null : b; }
    else if (r.startsWith('# branch.upstream ')) out.upstream = r.slice(18);
    else if (r.startsWith('# branch.ab ')) { const [a, b] = r.slice(12).split(' '); out.ahead = Math.abs(+a) || 0; out.behind = Math.abs(+b) || 0; }
    else if (r[0] === '1') { const f = r.split(' '); out.files.push({ path: f.slice(8).join(' '), xy: f[1] }); }
    else if (r[0] === '2') { const f = r.split(' '); out.files.push({ path: f.slice(9).join(' '), xy: f[1], from: recs[++i] }); }
    else if (r[0] === 'u') { const f = r.split(' '); out.files.push({ path: f.slice(10).join(' '), xy: f[1], unmerged: true }); }
    else if (r[0] === '?') out.files.push({ path: r.slice(2), xy: '??' });
  }
  return out;
}

export function createGit({ link }) {
  const busy = new Set(); // folders with an action running: one at a time per folder

  async function folderOf(id) {
    const row = UUID.test(id ?? '') ? link.row(id) : null;
    if (!row) return { status: 404, body: { error: 'not-found' } };
    try { return { cwd: await link.cwd(row) }; } catch { return { status: 409, body: { error: 'folder-unavailable' } }; }
  }

  // The chat folder's repository, read from its top folder (root): status paths are relative to it, and every action
  // runs there, so a chat linked to a package inside a bigger repository names the same files the card listed.
  async function read(cwd) {
    const top = await look(cwd, ['rev-parse', '--show-toplevel']);
    if (top.code === 'missing') return { error: 'git-missing' };
    if (top.code !== 0) return { error: /not a git repository/i.test(top.out) ? 'not-a-repo' : 'status-failed' };
    const root = top.stdout.trim(); cwd = root;
    const off = await filtersOff(cwd); if (!off) return { error: 'status-failed' };
    // dirty: a submodule's own edits are not read (that would run git inside it), its staged pointer change still lists.
    const s = await look(cwd, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all', '--ignore-submodules=dirty'], off);
    if (s.code !== 0) return { error: 'status-failed' };
    const st = parsePorcelain(s.stdout);
    // An unfinished merge, rebase, cherry-pick or revert: a commit from here would not finish it the way git does.
    const ops = { MERGE_HEAD: 'merge', 'rebase-merge': 'rebase', 'rebase-apply': 'rebase', CHERRY_PICK_HEAD: 'cherry-pick', REVERT_HEAD: 'revert' };
    const gp = await look(cwd, ['rev-parse', ...Object.keys(ops).flatMap(o => ['--git-path', o])]);
    if (gp.code !== 0) return { error: 'status-failed' };
    const at = gp.stdout.trim().split('\n'), names = Object.values(ops);
    let op = null;
    for (let i = 0; i < at.length && !op; i++) if (await stat(path.resolve(cwd, at[i])).then(() => true, () => false)) op = names[i];
    const remotes = (await look(cwd, ['remote'])).stdout.split('\n').filter(Boolean);
    const cfg = async k => (await look(cwd, ['config', '--get', k])).stdout.trim();
    // The upstream as configured (a remote name may hold a slash), so a push names exactly where it goes.
    const upRemote = st.branch && st.upstream ? await cfg(`branch.${st.branch}.remote`) : '';
    const upBranch = upRemote ? (await cfg(`branch.${st.branch}.merge`)).replace(/^refs\/heads\//, '') : '';
    const remote = remotes.includes(upRemote) ? upRemote : remotes.includes('origin') ? 'origin' : remotes[0] ?? null;
    let defaultBranch = null;
    if (remote) {
      const h = await look(cwd, ['symbolic-ref', '--quiet', '--short', `refs/remotes/${remote}/HEAD`]);
      if (h.code === 0) defaultBranch = h.stdout.trim().slice(remote.length + 1) || null;
    }
    // Only the remote's own HEAD says which branch is the default; a branch named main or master is no proof, so with
    // no remote HEAD the default is unknown and Commit asks as it does on the default branch.
    const base = defaultBranch && (remote ? `${remote}/${defaultBranch}` : defaultBranch);
    const n = base && st.branch ? await look(cwd, ['rev-list', '--count', `${base}..HEAD`]) : null;
    const aheadOfDefault = n?.code === 0 ? +n.stdout.trim() || 0 : 0;
    // No upstream: what a push would send is the branch's commits beyond the default branch.
    if (!st.upstream && st.branch) st.ahead = st.branch === defaultBranch ? 0 : aheadOfDefault;
    const isDefault = !!st.branch && st.branch === defaultBranch;
    return { ...st, root, op, unmerged: st.files.some(x => x.unmerged), files: st.files.slice(0, LIMITS.files), more: Math.max(0, st.files.length - LIMITS.files), remote,
      upRemote: remotes.includes(upRemote) ? upRemote : null, upBranch: upBranch || null, defaultBranch, isDefault, aheadOfDefault };
  }

  async function status(id) {
    const f = await folderOf(id); if (!f.cwd) return f;
    return { status: 200, body: await read(f.cwd) };
  }

  const refuse = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
  const str = (v, max) => typeof v === 'string' && v.length <= max;

  // body: { action: 'commit', root, branch and head (the folder, branch and commit the card showed; head null when the
  // branch has no commit yet), message, files (paths the card listed), confirmDefault? }
  async function act(id, body) {
    const b = Object(body);
    if (b.action !== 'commit') return refuse(400, 'bad-action');
    if (!str(b.branch, 255)) return refuse(400, 'bad-branch');
    if (!str(b.root, 4096)) return refuse(400, 'bad-root');
    if (b.head !== null && !(typeof b.head === 'string' && /^[0-9a-f]{40,64}$/.test(b.head))) return refuse(400, 'bad-head');
    if (!str(b.message, LIMITS.message) || !b.message.trim()) return refuse(400, 'bad-message');
    if (!Array.isArray(b.files) || !b.files.length || b.files.length > LIMITS.files || !b.files.every(p => str(p, 4096) && p)) return refuse(400, 'no-files');
    const f = await folderOf(id); if (!f.cwd) return f;
    const first = await read(f.cwd);
    if (first.error) return refuse(409, first.error);
    // One action at a time per repository (its top folder), whichever chat or package folder it came from.
    const cwd = first.root;
    if (busy.has(cwd)) return refuse(409, 'busy');
    busy.add(cwd);
    const end = Date.now() + LIMITS.actionMs, left = () => Math.max(1000, end - Date.now());
    const git = (args, o = {}) => run('git', args, { cwd, ...o, timeout: left() });
    let index = null, msg = null, lock = null, held = null;
    try {
      // The index lock git itself takes for a commit, held until the person's staging is written back: meanwhile
      // another program's switch, add or commit in this checkout fails on it, as it would beside a running git commit,
      // so neither the branch nor the staging changes under the commit. One already there: another git command runs.
      const gi = await look(cwd, ['rev-parse', '--git-path', 'index']); if (gi.code !== 0) return refuse(409, 'status-failed');
      const theirs = path.resolve(cwd, gi.stdout.trim());
      try { held = await open(theirs + '.lock', 'wx'); lock = theirs + '.lock'; } catch (e) { return refuse(409, e.code === 'EEXIST' ? 'index-locked' : 'status-failed'); }
      const st = await read(cwd); // read again under the lock: what is checked is what the commit starts from
      if (st.error) return refuse(409, st.error);
      // Nothing is changed when the checkout is not the folder, branch and commit the person saw.
      if (st.root !== b.root) return refuse(409, 'folder-moved', { now: st.root });
      if (st.branch === null) return refuse(409, 'detached');
      if (st.branch !== b.branch || st.head !== b.head) return refuse(409, 'branch-moved', { now: st.branch });
      if (st.op) return refuse(409, 'in-progress', { op: st.op });
      if (st.unmerged) return refuse(409, 'unmerged'); // a conflict left with no operation file (cherry-pick --no-commit)
      const done = [];
      const fail = (step, r, error = 'step-failed') => ({ status: 409, body: { error, step, output: r?.out ?? '', done } });
      const listed = new Map(st.files.flatMap(x => [[x.path, x], ...(x.from ? [[x.from, x]] : [])]));
      if (!b.files.every(p => listed.has(p))) return refuse(409, 'file-not-changed');
      // The picked files plus a rename's other side, so a rename is committed whole.
      const paths = [...new Set(b.files.flatMap(p => { const x = listed.get(p); return [x.path, ...(x.from ? [x.from] : [])]; }))];
      if ((st.isDefault || !st.defaultBranch) && b.confirmDefault !== true) return refuse(409, 'default-branch'); // a default P9 cannot tell counts as one
      // The commit is built apart and the branch moves last, only from the commit the person saw:
      // 1. a private index: the person's index, read back to that commit's tree (read-tree, which leaves the
      //    repository's merge and ORIG_HEAD state alone; --reset, so a staged change does not stop it), plus the picked files as they are on disk (a picked name is
      //    that file, never a pattern). The person's index is not written until the commit exists.
      // 2. the commit hooks, through git hook run, on the private index: they see what the commit holds.
      // 3. write-tree; a tree with any file the person did not pick (a hook staged it) is refused.
      // 4. commit-tree, then update-ref from the seen commit to the new one, which fails if anything moved the branch.
      const u = randomUUID(), gp = await look(cwd, ['rev-parse', '--git-path', `p9-commit-${u}.index`, '--git-path', `p9-commit-${u}.msg`]);
      if (gp.code !== 0) return fail('commit', gp);
      const [mine, note] = gp.stdout.trim().split('\n').map(x => path.resolve(cwd, x));
      index = mine; msg = note;
      const hookEnv = { GIT_INDEX_FILE: index, GIT_EDITOR: ':' }, own = { ...hookEnv, GIT_LITERAL_PATHSPECS: '1' };
      if (b.head) await copyFile(theirs, index).catch(() => {}); // kept file timestamps: git does not read every file again
      const rt = await git(b.head ? ['read-tree', '--reset', b.head] : ['read-tree', '--empty'], { env: own }); if (rt.code !== 0) return fail('commit', rt);
      const add = await git(['add', '-A', '--', ...paths], { env: own }); if (add.code !== 0) return fail('commit', add);
      const hook = (name, ...args) => git(['hook', 'run', '--ignore-missing', name, ...(args.length ? ['--', ...args] : [])], { env: hookEnv });
      const pre = await hook('pre-commit');
      // ponytail: git hook run needs git 2.36 (2022); older git is refused rather than committing past the hooks.
      if (pre.code !== 0 && /not a git command|unknown subcommand/i.test(pre.out)) return refuse(409, 'git-too-old');
      if (pre.code !== 0) return fail('hook', pre);
      await writeFile(msg, (await git(['stripspace'], { input: b.message })).stdout); // as git commit hands it to its hooks
      const prep = await hook('prepare-commit-msg', msg, 'message'); if (prep.code !== 0) return fail('hook', prep);
      const cm = await hook('commit-msg', msg); if (cm.code !== 0) return fail('hook', cm);
      const text = (await git(['stripspace'], { input: await readFile(msg, 'utf8') })).stdout;
      if (!text.trim()) return refuse(409, 'bad-message');
      const wt = await git(['write-tree'], { env: own }); if (wt.code !== 0) return fail('commit', wt);
      const tree = wt.stdout.trim();
      const d = await git(b.head ? ['diff-tree', '-r', '-z', '--no-renames', '--name-only', b.head, tree] : ['ls-tree', '-r', '-z', '--name-only', tree]);
      if (d.code !== 0) return fail('commit', d);
      const changed = d.stdout.split('\0').filter(Boolean), extra = changed.filter(p => !paths.includes(p));
      if (!changed.length) return refuse(409, 'nothing-to-commit');
      if (extra.length) return refuse(409, 'hook-added', { files: extra.slice(0, 20) });
      const sign = (await look(cwd, ['config', '--type=bool', '--get', 'commit.gpgsign'])).stdout.trim() === 'true' ? ['-S'] : [];
      const ct = await git(['commit-tree', tree, ...(b.head ? ['-p', b.head] : []), ...sign], { input: text }); if (ct.code !== 0) return fail('commit', ct);
      const commit = ct.stdout.trim(), subject = 'commit: ' + text.split('\n')[0];
      // The checkout must still be on the branch the person saw; update-ref checks that branch still has the seen commit.
      const on = await look(cwd, ['symbolic-ref', '--quiet', 'HEAD']);
      if (on.stdout.trim() !== 'refs/heads/' + b.branch) return refuse(409, 'branch-moved', { now: on.stdout.trim().replace(/^refs\/heads\//, '') || null });
      const ur = await git(['update-ref', '-m', subject, 'refs/heads/' + b.branch, commit, b.head ?? '']);
      if (ur.code !== 0) return /but expected|already exists|is at /i.test(ur.out) ? refuse(409, 'branch-moved') : fail('commit', ur);
      done.push('commit');
      // The person's staging, under the lock still held: a copy with the picked paths read from the new commit, written
      // into the lock and renamed over the index, as git writes one; every other entry stays as it was. A switch the
      // lock cannot stop (one to a branch on the same commit leaves the index alone, as does symbolic-ref) leaves the
      // staging as it is: it belongs to the branch now checked out, not to the one that got the commit.
      const still = await look(cwd, ['symbolic-ref', '--quiet', 'HEAD']);
      if (still.stdout.trim() !== 'refs/heads/' + b.branch) {
        const now = await read(cwd);
        return { status: 200, body: { done, commit, moved: true, git: now.error ? null : now } };
      }
      const next = index + '.next';
      await copyFile(theirs, next).catch(() => {}); // none yet: a repository with no commit
      const sync = await git(['reset', '-q', commit, '--', ...paths], { env: { GIT_INDEX_FILE: next, GIT_LITERAL_PATHSPECS: '1' } });
      if (sync.code !== 0) return fail('index', sync);
      await held.writeFile(await readFile(next)); await held.close(); held = null;
      const t = await stat(next); await utimes(lock, t.atime, t.mtime); // git's same-second check reads the index's own time
      await rename(lock, theirs); lock = null;
      await git(['hook', 'run', '--ignore-missing', 'post-commit'], { env: { GIT_EDITOR: ':' } }); // on the person's index; its result changes nothing, as with git commit
      const now = await read(cwd);
      return { status: 200, body: { done, commit, git: now.error ? null : now } };
    } finally {
      await held?.close().catch(() => {});
      await Promise.all([lock, index, index && index + '.lock', index && index + '.next', index && index + '.next.lock', msg].filter(Boolean).map(x => rm(x, { force: true })));
      busy.delete(cwd);
    }
  }

  // As server.mjs's reply() takes it: { status, ...body }.
  const flat = ({ status, body }) => ({ status, ...body });
  return { status: (id) => status(id).then(flat), act: (id, body) => act(id, body).then(flat) };
}
