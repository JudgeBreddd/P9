// Git actions (SECURITY.md § Git actions): the card's git rows (branch, changes, the commit button and its menu) and the
// commit dialog. macro-card.mjs imports it, so it loads with the card, never at startup. State is the daemon's answer
// only (GET /chat/:id/git); a click changes nothing until the daemon answers, and every answer redraws.
// Read again: when the card first draws for a chat, when its turn ends, after every action, and when the menu opens.
import { esc, svg } from './helpers.mjs';
import { quickAction, menuItems, onDefault, GIT_WHY } from './git-state.mjs';

const ico = d => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const BRANCH = ico('<circle cx="6" cy="5" r="2"/><circle cx="6" cy="19" r="2"/><circle cx="18" cy="7" r="2"/><path d="M6 7v10"/><path d="M18 9a7 7 0 0 1-7 7H6"/>');
const COMMIT = ico('<circle cx="12" cy="12" r="3"/><path d="M3 12h6M15 12h6"/>');
const ICON = { commit: COMMIT, view: svg.ext };
const DONE = { commit: 'Committed' };

export function installGit(outer, { renderChats }) {
  const G = new Map(); // chat id -> { st, hidden, loaded, run: the action running, was: the turn running at the last draw }
  const one = id => G.get(id) ?? (G.set(id, {}), G.get(id));
  const call = (action, payload) => outer.liveChat.call(action, payload, { quiet: true }).catch(() => ({ status: 503, body: { error: 'daemon-unavailable' } }));

  async function refresh(s) {
    const g = one(s.id); if (g.reading) return; g.reading = true;
    const r = await call('gitStatus', { id: s.id }); g.reading = false;
    // Only a real status shows the rows: the phone (403), a chat with no folder, a folder that is not a repository, git
    // missing or a read that failed all hide them until the next read (the turn's end, an action).
    const ok = r.status === 200 && Array.isArray(r.body?.files);
    g.st = ok ? { ...r.body, pr: g.st?.branch === r.body.branch ? g.st.pr : null } : null; g.hidden = !ok; g.loaded = true;
    // A daemon that did not answer (503) is read again in 15 s, so a short drop does not hide the rows for good.
    if (r.status === 503) outer.setTimeout(() => refresh(s), 15000);
    renderChats(); refillMenu(s);
    // The branch's PR comes after, from GitHub: the rows never wait for it.
    if (ok && g.st.remote && g.st.branch && !g.st.isDefault) {
      const p = await call('gitPr', { id: s.id });
      if (p.status === 200 && g.st?.branch === p.body.branch && g.st.root === p.body.root) { g.st = { ...g.st, pr: p.body.pr, gh: p.body.gh }; renderChats(); refillMenu(s); }
    }
  }

  function section(s) {
    const g = one(s.id), working = s.state === 'running';
    if (!g.loaded && !g.reading) refresh(s);
    else if (g.was && !working) refresh(s); // the turn ended: the agent may have changed files
    g.was = working;
    if (g.hidden || !g.st) return '';
    const st = g.st, q = g.run ? { label: g.run, disabled: true, why: 'Running' } : quickAction(st);
    const branch = st.branch ?? 'Detached HEAD';
    const n = st.files.length, more = st.more ? '+' : '';
    const sync = st.branch ? [st.ahead && '↑' + st.ahead, st.behind && '↓' + st.behind].filter(Boolean).join(' ') : '';
    return `<section class="pc-git" data-git>
      <div class="pc-gitrow"><span class="pc-gico">${BRANCH}</span><b class="truncate" title="${esc(branch)}">${esc(branch)}</b>${sync ? `<span class="pc-gsync" title="Commits ahead and behind its upstream">${sync}</span>` : ''}<span class="pc-gn" data-git-changes="${n}">${n ? n + more + ' changed' : 'No changes'}</span></div>
      <span class="pc-split pc-gsplit"><button type="button" class="pc-gmain" data-git-go="${esc(q.action ?? '')}"${q.disabled ? ` disabled title="${esc(q.why)}"` : q.confirmDefault ? ` title="On ${esc(st.branch)}${st.isDefault ? ', the default branch' : ', maybe the default branch'}"` : ''}>${ICON[q.action] ?? COMMIT}<span>${esc(q.label)}</span></button><button type="button" class="pc-gmore" data-git-menu data-more="pgit-${esc(s.id)}" aria-haspopup="menu" aria-label="Git actions">${svg.chev}</button></span>
    </section>`;
  }

  // One action: View PR opens the PR's page; Commit opens the dialog.
  function go(s, action) {
    const g = one(s.id), st = g.st; if (!st || g.run) return;
    if (action === 'view') { const u = st.pr?.url; if (/^https:\/\//.test(u ?? '')) Promise.resolve(window.p9?.openLink(u)).catch(() => outer.toast({ kind: 'git', txt: 'Link not opened', level: 'warn' }, true)); return; }
    if (action === 'commit') return commitDialog(s);
  }

  async function send(s, act) {
    const g = one(s.id); g.run = 'Committing…';
    renderChats();
    const r = await call('gitAct', { id: s.id, act });
    g.run = null;
    const made = d => 'Committed' + (d?.includes('branch') ? ' on ' + act.newBranch : '');
    if (r.status === 200) {
      g.st = r.body.git ? { ...r.body.git, pr: g.st?.pr ?? null } : g.st;
      outer.toast({ kind: 'git', txt: made(r.body.done), level: 'ok' }, true);
    } else {
      // A failed step says which and what git said; a commit made before it is said first (it stays made).
      const b = r.body ?? {}, said = String(b.output || '').trim().split('\n').slice(-3).join(' ').slice(0, 300) || 'no output';
      const why = GIT_WHY[b.error] ?? (b.error !== 'step-failed' ? 'Git action failed (' + (b.error || r.status) + ').'
        : b.step === 'index' ? 'Your staging was not updated to match it: ' + said : b.step === 'hook' ? 'A commit hook refused it: ' + said : `The ${b.step} step failed: ${said}`);
      outer.toast({ kind: 'git', txt: (b.done?.includes('commit') ? made(b.done) + '. ' : '') + why + (b.error === 'hook-added' && b.files?.length ? ' (' + b.files.slice(0, 3).join(', ') + ')' : ''), level: 'warn' });
    }
    refresh(s);
    return r;
  }

  const dialog = () => { const d = document.getElementById('gitDlg') || document.body.appendChild(Object.assign(document.createElement('dialog'), { id: 'gitDlg', className: 'pj-dlg git-dlg' })); d.setAttribute('aria-labelledby', 'gitT'); d.returnValue = ''; return d; };

  // The commit dialog: the files (all ticked; untick to leave one out), the message, Commit, Commit on a new branch,
  // Cancel. On the default branch it says so and the button names the branch.
  function commitDialog(s) {
    const st = one(s.id).st, dlg = dialog(), label = 'Commit';
    dlg.innerHTML = `<form novalidate><h2 id="gitT">Commit</h2>
      <p class="body2">On <b>${esc(st.branch)}</b>${st.isDefault ? ', the default branch' : onDefault(st) ? ' (P9 cannot tell whether it is the default branch)' : ''}, in <code class="git-root" title="${esc(st.root)}">${esc(st.root)}</code>. Repository hooks run.</p>
      <fieldset class="git-files"><legend class="eyebrow">${st.files.length}${st.more ? '+' : ''} changed</legend>${st.files.map((f, i) => `<label><input type="checkbox" name="f" value="${i}" checked><code class="truncate" title="${esc(f.from ? f.from + ' → ' + f.path : f.path)}">${esc(f.path)}</code><span class="git-xy">${esc(f.xy === '??' ? 'new' : f.from ? 'renamed' : f.xy.includes('D') ? 'deleted' : 'changed')}</span></label>`).join('')}${st.more ? `<p class="note">${st.more} more not shown; they stay out of this commit.</p>` : ''}</fieldset>
      <label>Message<textarea data-slot="textarea" name="msg" rows="3" maxlength="10000" required placeholder="What this commit does"></textarea></label>
      <label class="git-nb" hidden>New branch<input data-slot="input" name="nb" maxlength="255" spellcheck="false" placeholder="feature/name"></label>
      <p class="git-err" role="alert" hidden></p>
      <div class="btns"><button type="button" data-slot="button" data-variant="ghost" data-git-cancel>Cancel</button><button type="button" data-slot="button" data-variant="outline" data-git-nb>Commit on a new branch</button><button type="submit" data-slot="button" data-variant="default" data-git-ok>${esc(onDefault(st) ? label + ' to ' + st.branch : label)}</button></div></form>`;
    const f = dlg.querySelector('form'), nb = dlg.querySelector('.git-nb'), err = dlg.querySelector('.git-err'), ok = dlg.querySelector('[data-git-ok]');
    const say = t => { err.hidden = !t; err.textContent = t || ''; };
    dlg.querySelector('[data-git-cancel]').onclick = () => dlg.close();
    dlg.querySelector('[data-git-nb]').onclick = e => { nb.hidden = false; e.target.hidden = true; ok.textContent = label + ' on the new branch'; nb.querySelector('input').focus(); };
    f.onsubmit = async e => {
      e.preventDefault();
      const files = [...f.querySelectorAll('[name=f]:checked')].map(x => st.files[+x.value].path), message = f.msg.value, newBranch = nb.hidden ? '' : f.nb.value.trim();
      if (!files.length) return say(GIT_WHY['no-files']);
      if (!message.trim()) return say(GIT_WHY['bad-message']);
      if (!nb.hidden && !newBranch) return say('Name the new branch.');
      // A new branch is not the default branch; on the default branch with no new one, the button already named it.
      const act = { action: 'commit', root: st.root, branch: st.branch, head: st.head ?? null, message, files, ...(newBranch ? { newBranch } : onDefault(st) ? { confirmDefault: true } : {}) };
      f.querySelector('fieldset')?.setAttribute('disabled', ''); ok.disabled = true; say('');
      dlg.close(); await send(s, act);
    };
    dlg.showModal(); f.msg.focus();
  }

  let menuChat = null;
  function fillMenu(menu, s) {
    const st = one(s.id).st, items = menuItems(st), had = menu.contains(document.activeElement) ? document.activeElement.dataset.gitItem : null;
    menu.innerHTML = `<div class="lbl">Git</div>` + items.map(i => `<button role="menuitem" data-git-item="${i.action}"${i.disabled ? ` disabled title="${esc(i.why)}"` : ''}>${ICON[i.action]}<span>${esc(i.label)}</span></button>`).join('')
      + (st?.pr?.url ? `<button role="menuitem" data-git-item="view">${svg.ext}<span>View PR #${esc(String(st.pr.number))}</span></button>` : '')
      + (items.some(i => i.disabled && i.why) ? `<div class="note">${esc(items.find(i => i.disabled && i.why).why)}</div>` : '');
    menu.querySelectorAll('[data-git-item]').forEach(b => b.onclick = () => { outer.closeMenu(true); go(s, b.dataset.gitItem); });
    // A refill (the status read the menu started) keeps the keyboard where it was.
    if (had) (menu.querySelector(`[data-git-item="${had}"]:not(:disabled)`) ?? menu.querySelector('button:not(:disabled)'))?.focus({ preventScroll: true });
  }
  function refillMenu(s) { const m = document.querySelector('.lp-menu.git-menu'); if (m && menuChat === s.id) fillMenu(m, s); }
  function openMenu(s, b) {
    if (document.querySelector('.lp-menu.git-menu')) return outer.closeMenu(true);
    const r = b.getBoundingClientRect();
    outer.openMenu('', { x: r.right - 220, y: r.bottom + 4 }, b);
    const menu = document.querySelector('.lp-menu'); menu.classList.add('git-menu', 'pc-menu'); menuChat = s.id; fillMenu(menu, s);
    const m = menu.getBoundingClientRect(); menu.style.left = Math.max(8, Math.min(r.right - m.width, innerWidth - m.width - 8)) + 'px';
    menu.querySelector('button:not(:disabled)')?.focus({ preventScroll: true });
    refresh(s);
  }

  function wire(p, s) {
    p.querySelectorAll('[data-git-go]').forEach(b => b.onclick = () => b.dataset.gitGo && go(s, b.dataset.gitGo));
    p.querySelectorAll('[data-git-menu]').forEach(b => b.onclick = () => openMenu(s, b));
  }

  // The command registry: each step as a palette row for the focused chat's folder, off when the menu has it off.
  function commands(chatAt) {
    const row = (label, action) => [label, e => { const s = chatAt(e); if (s) go(s, action); }, { hint: 'Git', when: e => { const s = chatAt(e), st = s && one(s.id).st; if (!st || one(s.id).run) return false;
      return action === 'view' ? !!st.pr?.url : !menuItems(st).find(i => i.action === action)?.disabled; } }];
    outer.cmds?.set('git', [row('Git: Commit…', 'commit'), row('Git: View PR', 'view')]);
  }

  return { section, wire, refresh, commands, state: id => G.get(id) };
}
