// Git actions (SECURITY.md § Git actions): the card's git rows (branch, changes, the commit or push button and its menu),
// the commit dialog and the push confirmation. macro-card.mjs imports it, so it loads with the card, never at startup. State is the daemon's answer
// only (GET /chat/:id/git); a click changes nothing until the daemon answers, and every answer redraws.
// Read again: when the card first draws for a chat, when its turn ends, after every action, when the menu opens, and
// on the next draw after a return to Chat Focus or the window.
import { esc, svg } from './helpers.mjs';
import { quickAction, menuItems, onDefault, prFor, viewPr, GIT_WHY, newBranchText, prMark, prRow, prTask, METHOD } from './git-state.mjs';

const ico = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const BRANCH = ico('<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10"/><path d="M18 9a7 7 0 0 1-7 7H6"/>');
const COMMIT = ico('<circle cx="12" cy="12" r="3"/><path d="M3 12h6M15 12h6"/>');
const PUSH = ico('<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>');
const PR = ico('<circle cx="6" cy="6" r="2"/><circle cx="6" cy="18" r="2"/><circle cx="18" cy="18" r="2"/><path d="M6 8v8"/><path d="M18 16V9a2 2 0 0 0-2-2h-4"/><path d="m14 5-2 2 2 2"/>');
const PULL = ico('<path d="M12 5v14"/><path d="m19 12-7 7-7-7"/>');
const ICON = { commit: COMMIT, push: PUSH, pull: PULL, 'view-pr': PR, 'open-pr': PR };

export function installGit(outer, { renderChats }) {
  const G = new Map(); // chat id -> { st, hidden, loaded, run: the action running, was: the turn running at the last draw }
  const one = id => G.get(id) ?? (G.set(id, {}), G.get(id));
  // Back to the chat, from another focus (an editor save) or another window: every card reads again on its next draw.
  // A count of returns, not a time: a read keeps the count it started under, so one started by the return itself (even
  // in the same millisecond, or drawn before the watcher runs) is not read twice, and one already out reads again.
  let epoch = 0, was = null;
  const shell = document.querySelector('.shell');
  const look = () => { const f = shell?.dataset.focus ?? 'chat'; if (f !== was) { if (f === 'chat') epoch++; was = f; } };
  addEventListener('focus', () => { epoch++; renderChats(); });
  if (shell) new MutationObserver(() => { look(); if (was === 'chat') renderChats(); }).observe(shell, { attributes: true, attributeFilter: ['data-focus'] });
  const call = (action, payload) => outer.liveChat.call(action, payload, { quiet: true }).catch(() => ({ status: 503, body: { error: 'daemon-unavailable' } }));

  async function refresh(s) {
    // Asked while a read is out (a turn's end, an action done, a menu open): that read may have looked before the change,
    // so its answer is dropped and the folder read again.
    const g = one(s.id); if (g.reading) { g.again = true; return; } g.reading = true; g.again = false;
    // The 10 s redraw re-read counts from the read's end, so a read slower than 10 s does not start the next as it ends.
    g.ep = epoch; const r = await call('gitStatus', { id: s.id }); g.reading = false; g.end = Date.now();
    if (g.again) return refresh(s);
    // Only a real status shows the rows: the phone (403), a chat with no folder, a folder that is not a repository, git
    // missing or a read that failed all hide them until the next read (the turn's end, an action).
    const ok = r.status === 200 && Array.isArray(r.body?.files);
    g.st = ok ? r.body : null; g.hidden = !ok; g.loaded = true;
    // A daemon that did not answer (503) is read again in 15 s, so a short drop does not hide the rows for good.
    if (r.status === 503) outer.setTimeout(() => refresh(s), 15000);
    renderChats(); refillMenu(s);
    // Also at most once a minute (a turn's end): the agent's new PR and its checks reach the side panel.
    if (ok && (g.prWanted || !prFor(g.st, g.pr) || g.pr.head !== g.st.head || Date.now() - (g.prAt ?? 0) > 60000)) { g.prWanted = false; readPr(s); }
  }

  // The branch's open PR, read apart from the status (gh asks GitHub; the rows never wait on it): when the folder,
  // remote or tracked branch differs from the last PR read's, and when the menu opens. The answer names what it
  // answers, and prFor shows it only while the status still matches; while a read is out none shows (the remote's URL
  // may have changed under the same name). Asked while one is out: read again when it ends, for the status then.
  async function readPr(s) {
    const g = one(s.id), st = g.st; if (!st || st.error || !st.remote || !st.branch) return;
    if (g.prReading) { g.prAgain = true; refillMenu(s); return; }
    g.prReading = true; g.prAgain = false; refillMenu(s);
    const r = await call('gitPr', { id: s.id }); g.prReading = false; g.prAt = Date.now();
    if (r.status === 200 && r.body?.root) g.pr = r.body;
    // The checkout moved while GitHub answered: no answer holds; the status is read again, and with it the PR.
    else if (r.status === 409 && r.body?.error === 'branch-moved') { g.pr = null; g.prMoved = true; if (!g.prAgain) refresh(s); }
    else if (r.status !== 403) g.pr = { root: st.root, remote: st.remote, branch: (!st.upLocal && st.upBranch) || st.branch, local: st.branch, head: st.head, gh: 'error', pr: null };
    if (g.prAgain) return readPr(s);
    refillMenu(s); outer.renderTabs?.(); renderChats(); // the side panel's row and the card's PR row show the PR
    // Checks still running: read again in 30 s while this chat's PR row is on screen (one timer per chat).
    if (prRow(g.st, g.pr)?.running && !g.prTimer) g.prTimer = outer.setTimeout(() => { g.prTimer = null; if (document.querySelector(`[data-git-pr="${CSS.escape(s.id)}"]`)) readPr(s); }, 30000);
    return g.pr;
  }
  const prShown = g => (g.prReading ? null : g.pr);

  function section(s) {
    look(); const g = one(s.id), working = s.state === 'running';
    if (!g.loaded && !g.reading) refresh(s);
    else if (g.was && !working) refresh(s); // the turn ended: the agent may have changed files
    // Files may have changed outside a turn: back from another focus or window since the last read, or drawn again
    // (another chat, anything that redrew it) more than 10 s after it (a terminal in this focus).
    else if (!working && !g.reading && !g.run && ((g.ep ?? -1) < epoch || Date.now() - (g.end ?? 0) > 10_000)) refresh(s);
    g.was = working;
    if (g.hidden || !g.st) return '';
    const st = g.st, q = g.run ? { label: g.run, disabled: true, why: 'Running' } : quickAction(st);
    const branch = st.branch ?? 'Detached HEAD';
    const n = st.files.length, more = st.more ? '+' : '';
    const sync = st.branch ? [st.ahead && '↑' + st.ahead, st.behind && '↓' + st.behind].filter(Boolean).join(' ') : '';
    return `<section class="pc-git" data-git>
      <div class="pc-gitrow"><span class="pc-gico">${BRANCH}</span><b class="truncate" title="${esc(branch)}">${esc(branch)}</b>${sync ? `<span class="pc-gsync" title="Commits ahead and behind its upstream">${sync}</span>` : ''}<span class="pc-gn" data-git-changes="${n}">${n ? n + more + ' changed' : 'No changes'}</span></div>
      ${prRowHtml(s, g)}<span class="pc-split pc-gsplit"><button type="button" class="pc-gmain" data-git-go="${esc(q.action ?? '')}"${q.disabled ? ` disabled title="${esc(q.why)}"` : q.confirmDefault ? ` title="On ${esc(st.branch)}${st.isDefault ? ', the default branch' : ', maybe the default branch'}"` : ''}>${ICON[q.action] ?? COMMIT}<span>${esc(q.label)}</span></button><button type="button" class="pc-gmore" data-git-menu data-more="pgit-${esc(s.id)}" aria-haspopup="menu" aria-label="Git actions">${svg.chev}</button></span>
    </section>`;
  }

  // The open PR's row: #N, its checks, and one action (prRow).
  function prRowHtml(s, g) {
    const row = g.run ? null : prRow(g.st, prShown(g)); if (!row) return '';
    const a = row.act;
    return `<div class="pc-gitrow pc-gpr" data-git-pr="${esc(s.id)}"><span class="pc-gico">${PR}</span><b class="truncate" title="${esc(`#${row.number} ${row.title}`)}">#${row.number}</b><span class="pc-gn" data-git-checks>${esc(row.checks)}</span>${a ? `<button type="button" class="pc-gpra" data-git-pr-go="${esc(a.action ?? '')}"${a.disabled ? ` disabled title="${esc(a.why)}"` : ` title="${esc(a.tip)}"`}>${esc(a.label)}</button>` : ''}</div>`;
  }
  // Fix and Resolve put the task in the chat's box (after what is typed there); the person sends it.
  function prGo(s, action) {
    const g = one(s.id), st = g.st, p = prShown(g), row = prRow(st, p); if (!row || g.run) return;
    if (action === 'pr-fix' || action === 'pr-resolve') {
      const t = prTask(row, p.pr.detail, action); s.draft = (s.draft ? s.draft + '\n' : '') + t; s.recall = null; renderChats();
      return document.querySelector('.composer textarea')?.focus();
    }
    const base = { root: st.root, branch: st.branch, number: row.number, prHead: p.pr.detail.headOid };
    if (action === 'pr-ready') return send(s, { action: 'ready', ...base });
    if (action === 'pr-merge') return send(s, { action: 'merge', ...base });
  }

  // One action: Commit opens the dialog; Push sends the commit the card shows.
  function go(s, action) {
    const g = one(s.id), st = g.st; if (!st || g.run) return;
    if (action === 'commit') return commitDialog(s);
    if (action === 'push') return send(s, { action: 'push', root: st.root, branch: st.branch, head: st.head });
    if (action === 'pull') return send(s, { action: 'pull', root: st.root, branch: st.branch, head: st.head ?? null });
    if (action === 'view-pr') return viewPull(s);
    if (action === 'open-pr') return send(s, { action: 'open-pr', root: st.root, branch: st.branch, head: st.head });
  }
  // View PR asks GitHub again and opens only that answer's PR, so a remote repointed since the menu drew never opens
  // the old repository's PR.
  const prKey = (st) => JSON.stringify(st && [st.root, st.remote, st.branch, st.upBranch]);
  // The click is bound to the folder, remote and branch on screen: a checkout switched while GitHub answers opens nothing.
  async function viewPull(s) {
    const g = one(s.id), was = prKey(g.st), seen = viewPr(g.st, prShown(g)).url; g.prMoved = false;
    await readPr(s); while (g.prReading) await new Promise(r => outer.setTimeout(r, 100));
    if (g.prMoved || prKey(g.st) !== was) return outer.toast({ kind: 'git', txt: 'The branch changed while GitHub answered. Nothing was opened; look again.', level: 'warn' });
    const v = viewPr(g.st, g.pr);
    if (v.disabled) return outer.toast({ kind: 'git', txt: v.why, level: 'warn' });
    // GitHub's answer names another PR than the one clicked (closed and reopened, the push target changed): open nothing.
    if (v.url !== seen) return outer.toast({ kind: 'git', txt: `The pull request changed while GitHub answered: it is now #${g.pr.pr.number}. Nothing was opened; look again.`, level: 'warn' });
    window.p9?.openLink?.(v.url).catch(() => outer.toast({ kind: 'git', txt: 'The pull request did not open.', level: 'warn' }, true));
  }

  async function send(s, act) {
    const g = one(s.id); g.run = act.action === 'merge' ? (act.confirm ? 'Merging…' : 'Asking GitHub…') : act.action === 'ready' ? 'Marking ready…' : act.action === 'push' ? 'Pushing…' : act.action === 'pull' ? 'Pulling…' : act.action === 'open-pr' ? (act.confirm ? 'Opening PR…' : 'Asking GitHub…') : 'Committing…';
    renderChats();
    const r = await call('gitAct', { id: s.id, act });
    g.run = null;
    if (act.action === 'open-pr') {
      if (r.status === 200) {
        const p = r.body.pr;
        outer.toast({ kind: 'git', txt: r.body.reused ? `This branch already has pull request #${p.number}; View PR opens it.` : `Opened pull request #${p.number} on ${p.repo}${p.isDraft ? ' as a draft' : ''}. View PR opens it.`, level: 'ok' }, true);
        // This branch's kept fields only, by the key the dialog kept them under (the daemon names the pushed source and
        // branch, which a local branch name need not match); other branches keep theirs.
        prDrafts.delete(draftKey(s, r.body));
        g.pr = null; // the menu reads it again
      } else if (r.body?.error === 'confirm-pr') { renderChats(); prDialog(s, act, r.body); return r; }
      else outer.toast({ kind: 'git', txt: failText(r), level: 'warn' });
      refresh(s);
      return r;
    }
    if (act.action === 'merge' || act.action === 'ready') {
      if (r.body?.error === 'confirm-merge') { renderChats(); mergeConfirm(s, act, r.body); return r; }
      if (r.status === 200) outer.toast({ kind: 'git', txt: r.body.merged ? `Merged pull request #${r.body.number} on ${r.body.repo}.` : `Pull request #${r.body.number} is ready for review.`, level: 'ok' }, true);
      else outer.toast({ kind: 'git', txt: failText(r), level: 'warn' });
      // Done or refused, the row reads GitHub again (new commits, a closed PR, checks that changed).
      g.pr = null; refresh(s);
      return r;
    }
    if (act.action === 'pull') {
      if (r.status === 200) {
        g.st = r.body.git ?? g.st;
        outer.toast({ kind: 'git', txt: r.body.upToDate ? `Already up to date with ${act.branch}'s upstream.` : `Pulled: ${act.branch} is now at ${String(r.body.to).slice(0, 7)}.`, level: 'ok' }, true);
      } else outer.toast({ kind: 'git', txt: failText(r), level: 'warn' });
      refresh(s);
      return r;
    }
    if (act.action === 'push') {
      if (r.status === 200) {
        g.st = r.body.git ?? g.st;
        outer.toast({ kind: 'git', txt: `Pushed to ${r.body.ref} on ${r.body.remote}` + (r.body.tracked ? '' : '. Git did not record it as the branch\'s upstream.'), level: r.body.tracked ? 'ok' : 'warn' }, true);
      } else if (r.body?.error === 'confirm-push') { refresh(s); pushConfirm(s, act, r.body); return r; }
      else outer.toast({ kind: 'git', txt: failText(r), level: 'warn' });
      refresh(s);
      return r;
    }
    if (r.status === 200) {
      drafts.delete(s.id);
      const to = r.body.branch ?? act.branch; g.st = r.body.git ?? g.st;
      outer.toast({ kind: 'git', txt: r.body.moved ? (r.body.branch ? `Committed on the new branch ${to}. The folder moved to another branch meanwhile, so it stays there and its staging was left as it is.` : `Committed to ${to}. The folder is now on another branch, so its staging was left as it is.`)
        : r.body.branch ? newBranchText(r.body, to) : 'Committed', level: r.body.branch && (r.body.git?.branch !== to || r.body.switched !== true) ? 'warn' : 'ok' }, true);
    } else {
      const b = r.body ?? {};
      outer.toast({ kind: 'git', txt: (b.done?.includes('commit') ? 'Committed. ' : '') + failText(r) + (b.error === 'hook-added' && b.files?.length ? ' (' + b.files.slice(0, 3).join(', ') + ')' : ''), level: 'warn' });
    }
    refresh(s);
    return r;
  }
  // A failed step says which and what git said (a push's hook or the remote's refusal is in git's own words).
  function failText(r) {
    const b = r.body ?? {}, said = String(b.output || '').trim().split('\n').slice(-3).join(' ').slice(0, 300) || 'no output';
    return GIT_WHY[b.error] ?? (b.error !== 'step-failed' ? 'Git action failed (' + (b.error || r.status) + ').'
      : b.step === 'index' ? 'Your staging was not updated to match it: ' + said : b.step === 'hook' ? 'A commit hook refused it: ' + said
      : b.step === 'push' ? 'The push failed: ' + said : b.step === 'fetch' ? 'Fetching the upstream failed: ' + said : b.step === 'merge' ? 'Git did not fast-forward: ' + said : b.step === 'pr' ? 'GitHub did not open the pull request: ' + said : b.step === 'merge-pr' ? 'GitHub did not merge it: ' + said : b.step === 'ready' ? 'GitHub did not mark it ready: ' + said : `The ${b.step} step failed: ${said}`);
  }

  // Every push asks first: the dialog names the remote, its push URL and the branch (and whether it is the default as
  // this clone last saw it), and the daemon pushes only to exactly that.
  function pushConfirm(s, act, c) {
    const dlg = dialog(); if (!dlg) return busyDialog('Push');
    dlg.innerHTML = `<form novalidate><h2 id="gitT">Push to ${esc(c.ref)}?</h2>
      <p class="body2">${c.isDefault ? `<b>${esc(c.ref)}</b> is the default branch of <b>${esc(c.remote)}</b>.` : c.isDefault === null ? `P9 cannot tell whether <b>${esc(c.ref)}</b> is the default branch of <b>${esc(c.remote)}</b>.` : `This sends <b>${esc(c.ref)}</b> to <b>${esc(c.remote)}</b>.`} The push goes to <code class="git-root" title="${esc(c.label)}">${esc(c.label)}</code>.</p>
      <div class="btns"><button type="button" data-slot="button" data-variant="ghost" data-git-cancel>Cancel</button><button type="submit" data-slot="button" data-variant="default" data-git-ok>${esc('Push to ' + c.ref)}</button></div></form>`;
    dlg.querySelector('[data-git-cancel]').onclick = () => dlg.close();
    dlg.querySelector('form').onsubmit = e => { e.preventDefault(); dlg.close(); send(s, { ...act, confirm: c.token }); };
    dlg.showModal(); dlg.querySelector('[data-git-ok]').focus();
  }

  // Merge asks first: the PR, its base and the method; the merge is pinned to the head shown here.
  function mergeConfirm(s, act, c) {
    const dlg = dialog(); if (!dlg) return busyDialog('Merge');
    const how = METHOD[c.method] ?? 'Merge';
    dlg.innerHTML = `<form novalidate><h2 id="gitT">${esc(how)} #${c.number}?</h2>
      <p class="body2"><b>${esc(c.title)}</b> goes into <b>${esc(c.base)}</b> on <b>${esc(c.repo)}</b>, at commit <code>${esc(c.prHead.slice(0, 7))}</code>. GitHub refuses it if new commits landed since. GitHub's merge only: the repository's own merge scripts do not run.</p>
      <div class="btns"><button type="button" data-slot="button" data-variant="ghost" data-git-cancel>Cancel</button><button type="submit" data-slot="button" data-variant="default" data-git-ok>${esc(how)}</button></div></form>`;
    dlg.querySelector('[data-git-cancel]').onclick = () => dlg.close();
    dlg.querySelector('form').onsubmit = e => { e.preventDefault(); dlg.close(); send(s, { ...act, confirm: c.token }); };
    dlg.showModal(); dlg.querySelector('[data-git-ok]').focus();
  }

  // Open PR: names where it goes (the source and base repositories and branches, as GitHub has them), with the title and
  // description started from the commit. Draft is ticked: a PR opened from P9 asks for review only when the person says.
  // What the dialog held is kept until a PR is opened or found, so a refused or failed one reopens with it: for the same
  // source repository and branch only, never on another branch's PR.
  // Kept per chat, source repository and branch, so one branch's PR never clears another's.
  // Write it (Settings > Git): the daemon has the agent picked there write the text; it only fills the fields, and only
  // fields still as they were at the press (typing meanwhile wins). The button says Writing… until it answers.
  async function writeInto(s, b, act, fill) {
    const was = b.textContent; b.disabled = true; b.textContent = 'Writing…';
    const r = await call('gitAct', { id: s.id, act: { action: 'write', ...act } });
    b.disabled = false; b.textContent = was;
    if (!b.isConnected) return;
    if (r.status === 200) return fill(r.body);
    outer.toast({ kind: 'git', txt: failText(r), level: 'warn' });
  }
  const prDrafts = new Map(), draftKey = (s, x) => [s.id, x.source, x.branch].join('\0');
  function prDialog(s, act, c) {
    const dlg = dialog(); if (!dlg) return busyDialog('Open PR');
    const was = prDrafts.get(draftKey(s, c));
    dlg.innerHTML = `<form novalidate><h2 id="gitT">Open a pull request</h2>
      <p class="body2">From <b>${esc(c.source)}</b> <b>${esc(c.branch)}</b> into <b>${esc(c.base)}</b> <b>${esc(c.baseBranch)}</b>${c.isDefault ? `. <b>${esc(act.branch)}</b> is this repository's default branch.` : '.'}</p>
      <div class="git-write"><button type="button" data-slot="button" data-variant="outline" data-size="sm" data-git-write title="The agent in Settings > Git writes the title and description from this branch's commits and changes. You can change them before you open it.">Write it</button></div>
      <label>Title<input data-slot="input" name="title" maxlength="256" required value="${esc(was?.title ?? c.subject)}"></label>
      <label>Description<textarea data-slot="textarea" name="body" rows="5" maxlength="60000">${esc(was?.body ?? c.text)}</textarea></label>
      <label class="git-check"><input type="checkbox" name="draft"${was?.draft === false ? '' : ' checked'}> Open as a draft</label>
      <p class="git-err" role="alert" hidden></p>
      <div class="btns"><button type="button" data-slot="button" data-variant="ghost" data-git-cancel>Cancel</button><button type="submit" data-slot="button" data-variant="default" data-git-ok>Open pull request</button></div></form>`;
    const f = dlg.querySelector('form'), err = dlg.querySelector('.git-err');
    dlg.querySelector('[data-git-cancel]').onclick = () => dlg.close();
    dlg.querySelector('[data-git-write]').onclick = (e) => { const t0 = f.title.value, b0 = f.body.value;
      writeInto(s, e.currentTarget, { kind: 'pr' }, (w) => { if (f.title.value === t0 && f.body.value === b0) { f.title.value = w.title; f.body.value = w.body; f.title.focus(); } }); };
    f.onsubmit = e => {
      e.preventDefault();
      // A commit's own text can pass the fields' limits (they hold only typing); said here, not as bad-pr.
      const no = !f.title.value.trim() ? 'Write a title.' : f.title.value.length > 256 ? `The title is ${f.title.value.length} characters; shorten it to 256.`
        : f.body.value.length > 60000 ? `The description is ${f.body.value.length} characters; shorten it to 60,000.` : '';
      if (no) { err.hidden = false; err.textContent = no; return; }
      const pr = { title: f.title.value, body: f.body.value, draft: f.draft.checked };
      prDrafts.set(draftKey(s, c), pr); dlg.close(); send(s, { ...act, confirm: c.token, ...pr });
    };
    dlg.showModal(); f.title.focus();
  }

  // The one git dialog, or null while it is open: an answer arriving late (another chat's Push or Open PR) never takes
  // over a dialog the person is filling in.
  const dialog = () => { const d = document.getElementById('gitDlg') || document.body.appendChild(Object.assign(document.createElement('dialog'), { id: 'gitDlg', className: 'pj-dlg git-dlg' })); if (d.open) return null; d.setAttribute('aria-labelledby', 'gitT'); d.returnValue = ''; return d; };
  const busyDialog = (what) => outer.toast({ kind: 'git', txt: `${what} did not open its dialog while another one is open. Close it, then choose ${what} again.`, level: 'warn' });

  // The commit dialog: the files (all ticked; untick to leave one out), the message, Commit, Cancel. On the default
  // branch, or one P9 cannot tell is not it, it says so and the button names the branch.
  // What the dialog held, kept until a commit lands: a refused one (a hook said no) reopens with the message and ticks.
  const drafts = new Map();
  function commitDialog(s) {
    const st = one(s.id).st, dlg = dialog(), label = 'Commit', was = drafts.get(s.id);
    if (!dlg) return busyDialog('Commit');
    dlg.innerHTML = `<form novalidate><h2 id="gitT">Commit</h2>
      <p class="body2">On <b>${esc(st.branch)}</b>${st.isDefault ? ', the default branch' : onDefault(st) ? ' (P9 cannot tell whether it is the default branch)' : ''}, in <code class="git-root" title="${esc(st.root)}">${esc(st.root)}</code>. Repository hooks run.</p>
      <fieldset class="git-files"><legend class="eyebrow">${st.files.length}${st.more ? '+' : ''} changed</legend>${st.files.map((f, i) => `<label><input type="checkbox" name="f" value="${i}"${was?.off.includes(f.path) ? '' : ' checked'}><code class="truncate" title="${esc(f.from ? f.from + ' → ' + f.path : f.path)}">${esc(f.path)}</code><span class="git-xy"${f.filtered ? ' title="This file goes through a content filter, which P9 does not run when it reads; git may find it unchanged."' : ''}>${esc(f.xy === '??' ? 'new' : f.from ? 'renamed' : f.xy.includes('D') ? 'deleted' : f.filtered ? 'maybe changed' : 'changed')}</span></label>`).join('')}${st.more ? `<p class="note">${st.more} more not shown; they stay out of this commit.</p>` : ''}</fieldset>
      <label>Message<textarea data-slot="textarea" name="msg" rows="3" maxlength="10000" required placeholder="What this commit does">${esc(was?.message ?? '')}</textarea></label>
      <div class="git-write"><button type="button" data-slot="button" data-variant="outline" data-size="sm" data-git-write title="The agent in Settings > Git writes a message for the ticked files. You can change it before you commit.">Write it</button></div>
      <label>New branch <span class="note">(optional: commit there and switch to it; ${esc(st.branch)} stays where it is)</span><input data-slot="input" name="nb" maxlength="255" autocomplete="off" spellcheck="false" placeholder="Leave empty to commit on ${esc(st.branch)}" value="${esc(was?.nb ?? '')}"></label>
      <p class="git-err" role="alert" hidden></p>
      <div class="btns"><button type="button" data-slot="button" data-variant="ghost" data-git-cancel>Cancel</button><button type="submit" data-slot="button" data-variant="default" data-git-ok>${esc(onDefault(st) ? label + ' to ' + st.branch : label)}</button></div></form>`;
    const f = dlg.querySelector('form'), err = dlg.querySelector('.git-err'), ok = dlg.querySelector('[data-git-ok]');
    const say = t => { err.hidden = !t; err.textContent = t || ''; };
    // The button names where the commit goes.
    const name = () => { const n = f.nb.value.trim(); ok.textContent = n ? 'Commit on ' + n : onDefault(st) ? label + ' to ' + st.branch : label; };
    f.nb.oninput = name; name();
    dlg.querySelector('[data-git-cancel]').onclick = () => dlg.close();
    // Write it only for an empty message: it never replaces what was typed.
    const wb = dlg.querySelector('[data-git-write]'), wOn = () => { if (wb.textContent === 'Write it') wb.disabled = !!f.msg.value.trim(); };
    f.msg.addEventListener('input', wOn); wOn();
    wb.onclick = () => { const files = [...f.querySelectorAll('[name=f]:checked')].map(x => st.files[+x.value].path);
      if (!files.length) return say(GIT_WHY['no-files']);
      writeInto(s, wb, { kind: 'commit', files }, (w) => { if (!f.msg.value.trim()) { f.msg.value = w.message; f.msg.focus(); } wOn(); }); };
    f.onsubmit = async e => {
      e.preventDefault();
      const files = [...f.querySelectorAll('[name=f]:checked')].map(x => st.files[+x.value].path), message = f.msg.value;
      const nb = f.nb.value.trim();
      drafts.set(s.id, { message, nb, off: [...f.querySelectorAll('[name=f]:not(:checked)')].map(x => st.files[+x.value].path) });
      if (!files.length) return say(GIT_WHY['no-files']);
      if (!message.trim()) return say(GIT_WHY['bad-message']);
      // On the default branch (or an unknown one) the button already named it; a new branch leaves it alone.
      const act = { action: 'commit', root: st.root, branch: st.branch, head: st.head ?? null, stamp: st.stamp, message, files, ...(nb ? { newBranch: nb } : onDefault(st) ? { confirmDefault: true } : {}) };
      f.querySelector('fieldset')?.setAttribute('disabled', ''); ok.disabled = true; say('');
      dlg.close(); await send(s, act);
    };
    dlg.showModal(); f.msg.focus();
  }

  // menuWant: the item the keyboard was last put on, kept while a refill has it off (the menu holds the focus meanwhile).
  let menuChat = null, menuWant = null, filling = false;
  function fillMenu(menu, s) {
    const st = one(s.id).st, items = menuItems(st, prShown(one(s.id))), had = menu.contains(document.activeElement);
    menu.innerHTML = `<div class="lbl">Git</div>` + items.map(i => `<button role="menuitem" data-git-item="${i.action}"${i.disabled ? ' disabled' : ''}>${ICON[i.action]}<span class="pc-mi"><span>${esc(i.label)}</span>${i.disabled && i.why ? `<small class="pc-why" data-git-why>${esc(i.why)}</small>` : ''}</span></button>`).join('');
    menu.querySelectorAll('[data-git-item]').forEach(b => b.onclick = () => { outer.closeMenu(true); go(s, b.dataset.gitItem); });
    // A refill (the status read the menu started) keeps the keyboard where it was.
    if (!had) return;
    filling = true; menu.tabIndex = -1;
    (menu.querySelector(`[data-git-item="${menuWant}"]:not(:disabled)`) ?? menu.querySelector('button:not(:disabled)') ?? menu).focus({ preventScroll: true });
    filling = false;
  }
  function refillMenu(s) { const m = document.querySelector('.lp-menu.git-menu'); if (m && menuChat === s.id) fillMenu(m, s); }
  function openMenu(s, b) {
    if (document.querySelector('.lp-menu.git-menu')) return outer.closeMenu(true);
    const r = b.getBoundingClientRect();
    outer.openMenu('', { x: r.right - 220, y: r.bottom + 4 }, b);
    const menu = document.querySelector('.lp-menu'); menu.classList.add('git-menu', 'pc-menu'); menuChat = s.id; menuWant = null;
    menu.onfocusin = (e) => { if (!filling && e.target.dataset?.gitItem) menuWant = e.target.dataset.gitItem; };
    fillMenu(menu, s);
    const m = menu.getBoundingClientRect(); menu.style.left = Math.max(8, Math.min(r.right - m.width, innerWidth - m.width - 8)) + 'px';
    menu.tabIndex = -1; (menu.querySelector('button:not(:disabled)') ?? menu).focus({ preventScroll: true }); // all off while it reads: the menu holds it
    one(s.id).prWanted = true; refresh(s);
  }

  function wire(p, s) {
    p.querySelectorAll('[data-git-go]').forEach(b => b.onclick = () => b.dataset.gitGo && go(s, b.dataset.gitGo));
    p.querySelectorAll('[data-git-pr-go]').forEach(b => b.onclick = () => b.dataset.gitPrGo && prGo(s, b.dataset.gitPrGo));
    p.querySelectorAll('[data-git-menu]').forEach(b => b.onclick = () => openMenu(s, b));
  }

  // The command registry: each step as a palette row for the focused chat's folder, off when the menu has it off.
  function commands(chatAt) {
    const row = (label, action) => [label, e => { const s = chatAt(e); if (s) go(s, action); }, { hint: 'Git', when: e => { const s = chatAt(e), st = s && one(s.id).st; if (!st || one(s.id).run) return false;
      return !menuItems(st, prShown(one(s.id))).find(i => i.action === action)?.disabled; } }];
    outer.cmds?.set('git', [row('Git: Commit…', 'commit'), row('Git: Push', 'push'), row('Git: Pull', 'pull'), row('Git: View pull request', 'view-pr'), row('Git: Open pull request…', 'open-pr')]);
  }

  // The side panel row's PR mark (prMark), built here, not in panel.mjs, so the startup JS carries none of it. Kept while a re-read is out: no flicker.
  outer.gitPrHtml = (id) => {
    const g = G.get(id), p = g?.st && prMark(prFor(g.st, g.pr));
    return p ? `<span class="prm" data-pr-mark="${p.number}"${p.draft ? ' data-draft' : ''}${p.checks ? ` data-checks="${esc(p.checks)}"` : ''} title="${esc(p.title)}">#${p.number}</span>` : '';
  };
  return { section, wire, refresh, commands, state: id => G.get(id) };
}
