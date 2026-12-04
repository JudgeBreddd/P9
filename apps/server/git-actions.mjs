// Git actions (SECURITY.md § Git actions): a chat folder's git status, its branch's PR, and a commit on it, from the
// card's git button. Runs git and the GitHub CLI (gh) as the person would in a terminal there: the repository's commit
// hooks run (the snapshot reads elsewhere turn hooks off; these must not), with the person's git and gh logins. The folder
// is the chat's own (link.cwd, as a macro run finds it), never a path from the request.
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { copyFile, readFile, rm, stat, writeFile } from 'node:fs/promises';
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
      env: { ...childEnv(), GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', ...env } },
    (err, stdout = '', stderr = '') => {
      const out = (String(stdout) + String(stderr)).slice(-LIMITS.output);
      resolve({ code: !err ? 0 : err.code === 'ENOENT' ? 'missing' : err.killed || err.signal ? 'killed' : typeof err.code === 'number' ? err.code : 'error', stdout: String(stdout), out });
    });
    if (input !== undefined) child.stdin.end(input); else child.stdin?.end();
  });
}
// Reads: no hooks, no fsmonitor, no optional locks, and every content filter the repository names emptied (status can
// run a clean filter to compare a file), so a status read runs no repository-configured program and blocks no commit.
const QUIET = ['-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false'];
const look = (cwd, args, off = []) => run('git', [...QUIET, ...off, ...args], { cwd, timeout: LIMITS.statusMs, env: { GIT_OPTIONAL_LOCKS: '0' } });
// null when the listing failed: the read stops rather than run with filters left on. A clean exit 1 is "no filter set".
async function filtersOff(cwd) {
  const r = await look(cwd, ['config', '-z', '--get-regexp', '^filter\\.']);
  if (r.code === 1 && !r.stdout) return [];
  if (r.code !== 0) return null;
  const names = new Set(r.stdout.split('\0').map(l => l.split('\n')[0].match(/^filter\.(.+)\.[^.]+$/)?.[1]).filter(Boolean));
  return [...names].flatMap(n => ['clean', 'smudge', 'process'].flatMap(k => ['-c', `filter.${n}.${k}=`]).concat(['-c', `filter.${n}.required=false`]));
}
// A GitHub remote URL as written -> 'owner/repo', or null: https://github.com/o/r(.git), git@github.com:o/r, ssh://git@github.com/o/r.
export function githubRepo(url) {
  const m = /^(?:https:\/\/(?:[^@/]+@)?github\.com\/|ssh:\/\/git@github\.com(?::22)?\/|git@github\.com:)([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+?)(?:\.git)?\/?$/.exec(url ?? '');
  return m ? m[1] + '/' + m[2] : null;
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
    else if (r[0] === 'u') { const f = r.split(' '); out.files.push({ path: f.slice(10).join(' '), xy: f[1] }); }
    else if (r[0] === '?') out.files.push({ path: r.slice(2), xy: '??' });
  }
  return out;
}

// gh's answer for the branch's PR -> { gh, pr }. gh reads its own login (HOME / XDG_CONFIG_HOME pass through childEnv).
// The repository is always named (--repo), never gh's own default: first the one the branch is pushed to, then, for a
// fork, its parent and the checkout's other GitHub remotes, asked for this fork's branch (owner:branch).
async function prOf(cwd, branch, repo, others) {
  if (!repo) return { gh: 'not-github', pr: null };
  const own = await prIn(cwd, branch, repo); if (own.gh !== 'ok' || own.pr) return own;
  const p = await run('gh', ['repo', 'view', repo, '--json', 'parent', '--jq', '.parent | select(.) | .owner.login + "/" + .name'], { cwd, timeout: LIMITS.statusMs });
  const parent = p.code === 0 ? githubRepo('https://github.com/' + p.stdout.trim()) : null;
  for (const up of [...new Set([parent, ...others])].filter(x => x && x !== repo).slice(0, 3)) {
    const r = await prIn(cwd, repo.split('/')[0] + ':' + branch, up); if (r.pr) return r;
  }
  return own;
}
async function prIn(cwd, branch, repo) {
  const r = await run('gh', ['pr', 'view', branch, '--repo', repo, '--json', 'number,title,url,state,isDraft,headRefOid'], { cwd, timeout: LIMITS.statusMs });
  if (r.code === 'missing') return { gh: 'missing', pr: null };
  if (r.code === 0) {
    try { const p = JSON.parse(r.stdout); return { gh: 'ok', pr: { number: p.number, title: String(p.title ?? ''), url: String(p.url ?? ''), state: String(p.state ?? '').toLowerCase(), isDraft: !!p.isDraft, head: p.headRefOid ?? null } }; } catch { return { gh: 'error', pr: null }; }
  }
  if (/no pull requests found/i.test(r.out)) return { gh: 'ok', pr: null };
  if (/gh auth login|not logged in|authentication/i.test(r.out)) return { gh: 'signed-out', pr: null };
  return { gh: 'error', pr: null };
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
    if (!defaultBranch) for (const b of ['main', 'master']) if ((await look(cwd, ['rev-parse', '--verify', '--quiet', remote ? `refs/remotes/${remote}/${b}` : `refs/heads/${b}`])).code === 0) { defaultBranch = b; break; }
    const base = defaultBranch && (remote ? `${remote}/${defaultBranch}` : defaultBranch);
    const n = base && st.branch ? await look(cwd, ['rev-list', '--count', `${base}..HEAD`]) : null;
    const aheadOfDefault = n?.code === 0 ? +n.stdout.trim() || 0 : 0;
    // No upstream: what a push would send is the branch's commits beyond the default branch.
    if (!st.upstream && st.branch) st.ahead = st.branch === defaultBranch ? 0 : aheadOfDefault;
    const url = remote ? await cfg(`remote.${remote}.url`) : ''; // as written, before any insteadOf
    const repo = githubRepo(url), isDefault = !!st.branch && st.branch === defaultBranch;
    const others = [];
    for (const r of remotes) if (r !== remote) { const o = githubRepo(await cfg(`remote.${r}.url`)); if (o) others.push(o); }
    return { ...st, root, op, files: st.files.slice(0, LIMITS.files), more: Math.max(0, st.files.length - LIMITS.files), remote,
      upRemote: remotes.includes(upRemote) ? upRemote : null, upBranch: upBranch || null, repo, others, defaultBranch, isDefault, aheadOfDefault };
  }

  // The local status only; the branch's PR is a separate read (pr), so a slow GitHub never holds the git rows back.
  async function status(id) {
    const f = await folderOf(id); if (!f.cwd) return f;
    return { status: 200, body: await read(f.cwd) };
  }
  async function pr(id) {
    const f = await folderOf(id); if (!f.cwd) return f;
    const st = await read(f.cwd); if (st.error) return { status: 409, body: { error: st.error } };
    const body = st.remote && st.branch && !st.isDefault ? await prOf(st.root, st.upBranch || st.branch, st.repo, st.others) : { gh: st.repo ? 'ok' : 'not-github', pr: null };
    return { status: 200, body: { ...body, branch: st.branch, root: st.root } };
  }

  const refuse = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
  const str = (v, max) => typeof v === 'string' && v.length <= max;

  // body: { action: 'commit', root, branch and head (the folder, branch and commit the card showed; head null when the
  // branch has no commit yet), message, files (paths the card listed), newBranch?, confirmDefault? }
  async function act(id, body) {
    const b = Object(body);
    if (b.action !== 'commit') return refuse(400, 'bad-action');
    if (!str(b.branch, 255)) return refuse(400, 'bad-branch');
    if (!str(b.root, 4096)) return refuse(400, 'bad-root');
    if (b.head !== null && !(typeof b.head === 'string' && /^[0-9a-f]{40,64}$/.test(b.head))) return refuse(400, 'bad-head');
    if (!str(b.message, LIMITS.message) || !b.message.trim()) return refuse(400, 'bad-message');
    if (!Array.isArray(b.files) || !b.files.length || b.files.length > LIMITS.files || !b.files.every(p => str(p, 4096) && p)) return refuse(400, 'no-files');
    if (b.newBranch !== undefined && !str(b.newBranch, 255)) return refuse(400, 'bad-branch');
    const f = await folderOf(id); if (!f.cwd) return f;
    const st = await read(f.cwd);
    if (st.error) return refuse(409, st.error);
    // One action at a time per repository (its top folder), whichever chat or package folder it came from.
    const cwd = st.root;
    if (busy.has(cwd)) return refuse(409, 'busy');
    busy.add(cwd);
    const end = Date.now() + LIMITS.actionMs, left = () => Math.max(1000, end - Date.now());
    const git = (args, o = {}) => run('git', args, { cwd, ...o, timeout: left() });
    let index = null, msg = null;
    try {
      // Nothing is changed when the checkout is not the folder, branch and commit the person saw.
      if (st.root !== b.root) return refuse(409, 'folder-moved', { now: st.root });
      if (st.branch === null) return refuse(409, 'detached');
      if (st.branch !== b.branch || st.head !== b.head) return refuse(409, 'branch-moved', { now: st.branch });
      if (st.op) return refuse(409, 'in-progress', { op: st.op });
      const done = [];
      const fail = (step, r, error = 'step-failed') => ({ status: 409, body: { error, step, output: r?.out ?? '', done } });
      const listed = new Map(st.files.flatMap(x => [[x.path, x], ...(x.from ? [[x.from, x]] : [])]));
      if (!b.files.every(p => listed.has(p))) return refuse(409, 'file-not-changed');
      // The picked files plus a rename's other side, so a rename is committed whole.
      const paths = [...new Set(b.files.flatMap(p => { const x = listed.get(p); return [x.path, ...(x.from ? [x.from] : [])]; }))];
      if (b.newBranch) {
        if ((await look(cwd, ['check-ref-format', '--branch', b.newBranch])).code !== 0 || b.newBranch.startsWith('-')) return refuse(400, 'bad-branch');
        if ((await look(cwd, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + b.newBranch])).code === 0) return refuse(409, 'branch-exists');
      } else if ((st.isDefault || !st.defaultBranch) && b.confirmDefault !== true) return refuse(409, 'default-branch'); // a default P9 cannot tell counts as one
      // The commit is built apart and the branch moves last, only from the commit the person saw:
      // 1. a private index: the person's index, read back to that commit's tree (read-tree, which leaves the
      //    repository's merge and ORIG_HEAD state alone; --reset, so a staged change does not stop it), plus the picked files as they are on disk (a picked name is
      //    that file, never a pattern). The person's index is not written until the commit exists.
      // 2. the commit hooks, through git hook run, on the private index: they see what the commit holds.
      // 3. write-tree; a tree with any file the person did not pick (a hook staged it) is refused.
      // 4. commit-tree, then update-ref from the seen commit to the new one, which fails if anything moved the branch.
      const u = randomUUID(), gp = await look(cwd, ['rev-parse', '--git-path', `p9-commit-${u}.index`, '--git-path', `p9-commit-${u}.msg`, '--git-path', 'index']);
      if (gp.code !== 0) return fail('commit', gp);
      const [mine, note, theirs] = gp.stdout.trim().split('\n').map(x => path.resolve(cwd, x));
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
      const moved = r => /but expected|already exists|reference already exists|is at /i.test(r.out);
      if (b.newBranch) {
        // ponytail: between the checks above and symbolic-ref nothing re-checks HEAD; that gap is one process start.
        const ur = await git(['update-ref', '-m', subject, 'refs/heads/' + b.newBranch, commit, '']); if (ur.code !== 0) return moved(ur) ? refuse(409, 'branch-exists') : fail('commit', ur);
        done.push('commit');
        const sw = await git(['symbolic-ref', '-m', 'p9: switch to ' + b.newBranch, 'HEAD', 'refs/heads/' + b.newBranch]); if (sw.code !== 0) return fail('branch', sw);
        done.push('branch');
      } else {
        const ur = await git(['update-ref', '-m', subject, 'refs/heads/' + b.branch, commit, b.head ?? '']); if (ur.code !== 0) return moved(ur) ? refuse(409, 'branch-moved') : fail('commit', ur);
        done.push('commit');
      }
      // The person's index now matches the commit for the picked paths; every other entry stays as it was.
      const sync = await git(['reset', '-q', '--', ...paths], { env: { GIT_LITERAL_PATHSPECS: '1' } });
      if (sync.code !== 0) return fail('index', sync);
      await git(['hook', 'run', '--ignore-missing', 'post-commit'], { env: { GIT_EDITOR: ':' } }); // on the person's index; its result changes nothing, as with git commit
      const now = await read(cwd);
      return { status: 200, body: { done, commit, git: now.error ? null : now } };
    } finally {
      busy.delete(cwd);
      await Promise.all([index, index && index + '.lock', msg].filter(Boolean).map(x => rm(x, { force: true })));
    }
  }

  // As server.mjs's reply() takes it: { status, ...body }.
  const flat = ({ status, body }) => ({ status, ...body });
  return { status: (id) => status(id).then(flat), pr: (id) => pr(id).then(flat), act: (id, body) => act(id, body).then(flat) };
}
