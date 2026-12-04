// Git actions (SECURITY.md § Git actions): a chat folder's git status, and commit, push, pull and open PR on it, from
// the card's git button. Runs git and the GitHub CLI (gh) as the person would in a terminal there: the repository's own
// hooks run (the snapshot reads elsewhere turn hooks off; these must not), with the person's git and gh logins. The folder
// is the chat's own (link.cwd, as a macro run finds it), never a path from the request.
import { execFile } from 'node:child_process';
import { devNull } from 'node:os';
import { childEnv } from './child-env.mjs';

const ACTIONS = new Set(['commit', 'push', 'pull', 'pr', 'commit_push', 'commit_push_pr', 'push_pr']);
const STEPS = { commit: ['commit'], push: ['push'], pull: ['pull'], pr: ['pr'], commit_push: ['commit', 'push'], commit_push_pr: ['commit', 'push', 'pr'], push_pr: ['push', 'pr'] };
export const LIMITS = { files: 2000, message: 10_000, output: 4000, statusMs: 10_000, stepMs: 300_000 };
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// One process; resolves { code, out } (out: stdout+stderr, the last LIMITS.output characters), never rejects.
// ENOENT (the program is not installed) is code 'missing'.
function run(cmd, args, { cwd, input, timeout = LIMITS.stepMs, env = {} }) {
  return new Promise((resolve) => {
    const child = execFile(cmd, args, { cwd, timeout, maxBuffer: 16 * 1024 * 1024, windowsHide: true,
      env: { ...childEnv(), GIT_TERMINAL_PROMPT: '0', GH_PROMPT_DISABLED: '1', GH_NO_UPDATE_NOTIFIER: '1', ...env } },
    (err, stdout = '', stderr = '') => {
      const out = (String(stdout) + String(stderr)).slice(-LIMITS.output);
      resolve({ code: err ? (err.code === 'ENOENT' ? 'missing' : typeof err.code === 'number' ? err.code : 1) : 0, stdout: String(stdout), out });
    });
    if (input !== undefined) child.stdin.end(input); else child.stdin?.end();
  });
}
// Reads: no hooks, no fsmonitor, no optional locks, so a status read never runs repository code or blocks a commit.
const look = (cwd, args) => run('git', ['-c', 'core.hooksPath=' + devNull, '-c', 'core.fsmonitor=false', '-c', 'core.quotePath=false', ...args],
  { cwd, timeout: LIMITS.statusMs, env: { GIT_OPTIONAL_LOCKS: '0' } });

// git status --porcelain=v2 --branch -z -> { branch, upstream, ahead, behind, files: [{ path, xy, from? }] }.
export function parsePorcelain(text) {
  const out = { branch: null, upstream: null, ahead: 0, behind: 0, files: [] };
  const recs = text.split('\0');
  for (let i = 0; i < recs.length; i++) {
    const r = recs[i]; if (!r) continue;
    if (r.startsWith('# branch.head ')) { const b = r.slice(14); out.branch = b === '(detached)' ? null : b; }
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
async function prOf(cwd, branch, remoteUrl) {
  if (!/github\.com[:/]/i.test(remoteUrl)) return { gh: 'not-github', pr: null };
  const r = await run('gh', ['pr', 'view', branch, '--json', 'number,title,url,state,isDraft,headRefOid'], { cwd, timeout: LIMITS.statusMs });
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

  async function read(cwd) {
    const s = await look(cwd, ['status', '--porcelain=v2', '--branch', '-z', '--untracked-files=all']);
    if (s.code === 'missing') return { error: 'git-missing' };
    if (s.code !== 0) return { error: /not a git repository/i.test(s.out) ? 'not-a-repo' : 'status-failed' };
    const st = parsePorcelain(s.stdout);
    const remotes = (await look(cwd, ['remote'])).stdout.split('\n').filter(Boolean);
    const upRemote = st.upstream ? st.upstream.split('/')[0] : null;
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
    const url = remote ? (await look(cwd, ['config', '--get', `remote.${remote}.url`])).stdout.trim() : ''; // as written, before any insteadOf
    const isDefault = !!st.branch && st.branch === defaultBranch;
    const { gh, pr } = remote && st.branch && !isDefault ? await prOf(cwd, st.branch, url) : { gh: remote && /github\.com[:/]/i.test(url) ? 'ok' : 'not-github', pr: null };
    return { ...st, files: st.files.slice(0, LIMITS.files), more: Math.max(0, st.files.length - LIMITS.files), remote, defaultBranch, isDefault, aheadOfDefault, gh, pr };
  }

  async function status(id) {
    const f = await folderOf(id); if (!f.cwd) return f;
    const st = await read(f.cwd);
    return { status: 200, body: st };
  }

  const refuse = (status, error, extra = {}) => ({ status, body: { error, ...extra } });
  const str = (v, max) => typeof v === 'string' && v.length <= max;

  // body: { action, branch (the one the card showed), message?, files? (paths the card listed), newBranch?, confirmDefault? }
  async function act(id, body) {
    const b = Object(body);
    if (!ACTIONS.has(b.action)) return refuse(400, 'bad-action');
    if (!str(b.branch, 255)) return refuse(400, 'bad-branch');
    const steps = STEPS[b.action];
    if (steps.includes('commit')) {
      if (!str(b.message, LIMITS.message) || !b.message.trim()) return refuse(400, 'bad-message');
      if (!Array.isArray(b.files) || !b.files.length || b.files.length > LIMITS.files || !b.files.every(p => str(p, 4096) && p)) return refuse(400, 'no-files');
      if (b.newBranch !== undefined && !str(b.newBranch, 255)) return refuse(400, 'bad-branch');
    }
    const f = await folderOf(id); if (!f.cwd) return f;
    const cwd = f.cwd;
    if (busy.has(cwd)) return refuse(409, 'busy');
    busy.add(cwd);
    try {
      let st = await read(cwd);
      if (st.error) return refuse(409, st.error);
      // Nothing is changed when the checkout is not the branch the person saw.
      if (st.branch === null) return refuse(409, 'detached');
      if (st.branch !== b.branch) return refuse(409, 'branch-moved', { now: st.branch });
      const done = [];
      const fail = (step, r, error = 'step-failed') => ({ status: 409, body: { error, step, output: r?.out ?? '', done } });
      for (const step of steps) {
        if (step === 'commit') {
          const listed = new Map(st.files.flatMap(x => [[x.path, x], ...(x.from ? [[x.from, x]] : [])]));
          if (!b.files.every(p => listed.has(p))) return refuse(409, 'file-not-changed', { done });
          // The picked files plus a rename's other side, so a rename is committed whole.
          const paths = [...new Set(b.files.flatMap(p => { const x = listed.get(p); return [x.path, ...(x.from ? [x.from] : [])]; }))];
          if (b.newBranch) {
            if ((await look(cwd, ['check-ref-format', '--branch', b.newBranch])).code !== 0 || b.newBranch.startsWith('-')) return refuse(400, 'bad-branch', { done });
            if ((await look(cwd, ['rev-parse', '--verify', '--quiet', 'refs/heads/' + b.newBranch])).code === 0) return refuse(409, 'branch-exists', { done });
            const sw = await run('git', ['switch', '-c', b.newBranch], { cwd }); if (sw.code !== 0) return fail('branch', sw);
            done.push('branch'); st = { ...st, branch: b.newBranch, isDefault: false, upstream: null };
          } else if (st.isDefault && b.confirmDefault !== true) return refuse(409, 'default-branch', { done });
          // add -A on exactly these paths (new, changed and deleted ones), then commit only them: other staged work stays staged.
          const add = await run('git', ['add', '-A', '--', ...paths], { cwd }); if (add.code !== 0) return fail('commit', add);
          const c = await run('git', ['commit', '--only', '-F', '-', '--', ...paths], { cwd, input: b.message });
          if (c.code !== 0) return fail('commit', c);
          done.push('commit');
        } else if (step === 'push') {
          if (!st.remote) return refuse(409, 'no-remote', { done });
          if (st.isDefault && b.confirmDefault !== true) return refuse(409, 'default-branch', { done });
          // SSH_AUTH_SOCK only here: a push over ssh uses the person's agent, as in their terminal.
          const env = process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {};
          const args = st.upstream ? ['push'] : ['push', '-u', st.remote, `HEAD:refs/heads/${st.branch}`];
          const p = await run('git', args, { cwd, env }); if (p.code !== 0) return fail('push', p);
          done.push('push');
        } else if (step === 'pull') {
          const env = process.env.SSH_AUTH_SOCK ? { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } : {};
          const p = await run('git', ['pull', '--ff-only'], { cwd, env }); if (p.code !== 0) return fail('pull', p);
          done.push('pull');
        } else if (step === 'pr') {
          st = await read(cwd);
          if (st.isDefault) return refuse(409, 'default-branch', { done });
          if (st.gh !== 'ok') return refuse(409, st.gh, { done });
          if (st.pr?.state === 'open') { done.push('pr'); return { status: 200, body: { done, pr: st.pr, reused: true, git: st } }; }
          if (!st.upstream || st.ahead > 0) return refuse(409, 'unpushed', { done });
          const args = ['pr', 'create', '--head', st.branch, ...(st.defaultBranch ? ['--base', st.defaultBranch] : [])];
          // ponytail: title and body from the commits (--fill); a written title and body come later.
          const p = await run('gh', [...args, '--fill'], { cwd });
          if (p.code !== 0) return fail('pr', p);
          done.push('pr');
        }
        st = await read(cwd);
      }
      return { status: 200, body: { done, pr: st.pr ?? null, git: st } };
    } finally { busy.delete(cwd); }
  }

  // As server.mjs's reply() takes it: { status, ...body }.
  const flat = ({ status, body }) => ({ status, ...body });
  return { status: (id) => status(id).then(flat), act: (id, body) => act(id, body).then(flat) };
}
