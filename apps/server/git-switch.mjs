// Switch branch on the Git card (SECURITY.md § Git actions): the linked checkout's branches, local and on its remote, and
// a switch of that folder to one of them. Only from a clean folder nothing is under way in, that no chat is working in.
// git-actions.mjs makes it with its own runners, folder rules and one-action-at-a-time lock.
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import { stillAuthorized } from './authority.mjs';

// A chat whose work a rewritten branch or a switched folder would break: anything P9 sees in flight (a turn, a background
// task, a message waiting), or handed off to a terminal, where P9 cannot see.
// ponytail: a job left running by a finished shell is not seen.
export const inFlight = (c, chat) => !c.archived && (['turn', 'stopping', 'moving'].includes(c.state) || (chat.isLive(c.id) && !chat.idleLive().includes(c.id)) || chat.handedOff(c.id));

const MAX = 2000, LIST_MS = 15_000;

export function createSwitch({ look, run, read, folderOf, repoOf, treesOf, busy, link, refuse, str, actionMs }) {
  const names = (r, at) => (r.code === 0 ? r.stdout.split('\n').map((l) => l.split(/\s/).pop()).filter((l) => l.startsWith(at)).map((l) => l.slice(at.length)) : null);
  const real = (p) => realpath(p).catch(() => path.resolve(p));
  const inside = (dir, folder) => folder === dir || folder.startsWith(dir.endsWith(path.sep) ? dir : dir + path.sep);

  // A linked project's checkout only, read as the card reads it.
  async function here(id) {
    const f = await folderOf(id); if (!f.cwd) return f;
    if (!f.github) return refuse(409, 'github-not-linked');
    const st = await read(f.cwd, f.github);
    return st.error ? refuse(409, st.error) : { cwd: st.root, st, github: f.github };
  }

  // Another chat working in this folder, or null. A folder inside another worktree of the repository is that one's. A chat
  // with no folder in the repository works in its project's linked checkout, as its Git card does.
  async function other(id, root, trees) {
    const at = await real(root), all = await Promise.all(trees.map((w) => real(w.folder))), rest = all.filter((w) => w !== at && inside(at, w));
    for (const c of await link.workingChats()) {
      if (c.id === id) continue;
      const folders = await Promise.all(c.folders.map(real));
      if (c.linked && !folders.some((f) => all.some((w) => inside(w, f)))) folders.push(await real(c.linked));
      if (folders.some((f) => inside(at, f) && !rest.some((w) => inside(w, f)))) return { id: c.id, title: c.title };
    }
    return null;
  }

  // The one thing that stops a switch now, or null.
  async function why(id, { cwd, st }, trees) {
    if (link.chatWorking(id)) return refuse(409, 'chat-working');
    if (st.op) return refuse(409, 'in-progress', { op: st.op });
    // git switch only warns in a bisect, and read (every action's) does not count one.
    const bisect = await look(cwd, ['rev-parse', '--git-path', 'BISECT_LOG']);
    if (bisect.code !== 0) return refuse(409, 'status-failed');
    if (await stat(path.resolve(cwd, bisect.stdout.trim())).then(() => true, () => false)) return refuse(409, 'in-progress', { op: 'bisect' });
    if (st.unmerged) return refuse(409, 'unmerged');
    if (st.files.length) return refuse(409, 'dirty');
    if (st.branch === null) {
      // git switch would leave commits only this HEAD holds in the reflog, on no branch.
      const own = await look(cwd, ['rev-list', '-n1', 'HEAD', '--not', '--branches', '--remotes', '--tags']);
      if (own.code !== 0 || own.stdout.trim()) return refuse(409, 'detached-commits');
    }
    const chat = await other(id, cwd, trees);
    return chat && refuse(409, 'folder-in-use', { chat });
  }

  const local = async (cwd) => names(await look(cwd, ['for-each-ref', '--sort=-committerdate', '--format=%(refname)', 'refs/heads']), 'refs/heads/');

  // The branches, newest local commit first, then the ones only the remote has. The remote is asked (ls-remote writes
  // nothing); when it does not answer, stale: its branches as last fetched.
  async function list(id) {
    const h = await here(id); if (!h.cwd) return h;
    const { cwd, st } = h, [mine, trees, asked] = await Promise.all([local(cwd), treesOf(cwd),
      run('git', ['ls-remote', '--heads', '--', 'origin'], { cwd, timeout: LIST_MS, env: { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK } })]);
    if (!mine || !trees) return refuse(409, 'status-failed');
    const theirs = names(asked, 'refs/heads/')
      ?? (names(await look(cwd, ['for-each-ref', '--format=%(refname)', 'refs/remotes/origin']), 'refs/remotes/origin/') ?? []).filter((n) => n !== 'HEAD');
    const has = new Set(mine), open = new Map(trees.filter((w) => w.branch && w.branch !== st.branch).map((w) => [w.branch, w.folder]));
    const all = [...mine.map((name) => ({ name, ...(open.has(name) && { folder: open.get(name) }) })), ...theirs.filter((n) => !has.has(n)).sort().map((name) => ({ name, remote: true }))];
    return { status: 200, body: { root: cwd, branch: st.branch, head: st.head ?? null, branches: all.slice(0, MAX), more: Math.max(0, all.length - MAX), stale: asked.code !== 0, off: (await why(id, h, trees))?.body ?? null } };
  }

  // b: { action: 'switch-branch', root, branch, head (what the list showed), to }. A branch only the remote has is fetched
  // by its full name and made from it, tracking it. An ignored file the other branch tracks is never overwritten.
  async function act(id, b) {
    if (!str(b.root, 4096)) return refuse(400, 'bad-root');
    if (b.branch !== null && !str(b.branch, 255)) return refuse(400, 'bad-branch');
    if (b.head !== null && !(typeof b.head === 'string' && /^[0-9a-f]{40,64}$/.test(b.head))) return refuse(400, 'bad-head');
    const to = b.to;
    if (!str(to, 255) || !to || to.startsWith('-')) return refuse(400, 'bad-branch');
    const f = await folderOf(id); if (!f.cwd) return f;
    const slot = await repoOf(f.cwd), end = Date.now() + actionMs, left = () => Math.max(1000, end - Date.now()); // one deadline for all of it
    if (busy.has(slot)) return refuse(409, 'busy');
    busy.add(slot);
    try {
      const check = async () => {
        const h = await here(id); if (!h.cwd) return h;
        if (h.cwd !== b.root) return refuse(409, 'folder-moved', { now: h.cwd });
        if (h.st.branch !== b.branch || (h.st.head ?? null) !== b.head) return refuse(409, 'branch-moved', { now: h.st.branch });
        const trees = await treesOf(h.cwd); if (!trees) return refuse(409, 'status-failed');
        const at = trees.find((w) => w.branch === to && w.folder !== h.cwd);
        if (at) return refuse(409, 'branch-elsewhere', { folder: at.folder });
        return (await why(id, h, trees)) ?? h;
      };
      let h = await check(); if (!h.cwd) return h;
      const cwd = h.cwd;
      if (to === b.branch) return refuse(409, 'same-branch');
      const cf = await look(cwd, ['check-ref-format', '--branch', to]);
      if (cf.code !== 0 || cf.stdout.trim() !== to) return refuse(400, 'bad-branch');
      const mine = await local(cwd); if (!mine) return refuse(409, 'status-failed');
      const env = { SSH_AUTH_SOCK: process.env.SSH_AUTH_SOCK }, from = `refs/remotes/origin/${to}`, made = !mine.includes(to), done = [];
      const failed = (step, r) => ({ status: 409, body: { error: 'step-failed', step, output: r.out, done } });
      if (made) {
        stillAuthorized();
        const fe = await run('git', ['fetch', '--no-tags', '--recurse-submodules=no', '--', 'origin', `+refs/heads/${to}:${from}`], { cwd, timeout: left(), env });
        if (fe.code !== 0) return failed('fetch', fe);
        done.push('fetch');
        h = await check(); if (!h.cwd) return h; // the fetch can take minutes
      }
      stillAuthorized();
      // A chat that began a turn while the folder was read is caught here, with nothing awaited before git starts.
      if (link.chatWorking(id)) return refuse(409, 'chat-working');
      const r = await run('git', ['switch', '--no-recurse-submodules', '--no-overwrite-ignore', ...(made ? ['--no-track', '-c', to, from] : ['--no-guess', to])], { cwd, timeout: left(), env });
      const now = await read(cwd, h.github);
      // A post-checkout hook that fails makes git exit non-zero after the switch is done.
      if (r.code !== 0 && (now.error || now.branch !== to)) return failed('switch', r);
      done.push('switch');
      // The upstream as push sets it: --track is refused where no fetch refspec maps origin/<branch>.
      let tracked = true;
      if (made) for (const [k, v] of [['remote', 'origin'], ['merge', 'refs/heads/' + to]]) tracked = (await run('git', ['config', `branch.${to}.${k}`, v], { cwd, timeout: left() })).code === 0 && tracked;
      const git = made ? await read(cwd, h.github) : now;
      return { status: 200, body: { done, branch: to, made, ...(!tracked && { tracked }), ...(r.code !== 0 && { hook: r.out }), git: git.error ? null : git } };
    } finally { busy.delete(slot); }
  }
  return { list, act };
}
