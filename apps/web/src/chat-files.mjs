// A chat's Artifacts and changes list (the 'chat-files' side slot; chat-view.mjs keeps the panel's state, CF, and its open and
// follow rules). Loaded by chat-view's renderChatFiles when the panel first opens, so the shell's startup JS stays inside its
// budget (shell-bundle.test.mjs). Moved out of chat-view.mjs as it was, plus MC-13 and MC-14 below.
import { esc, copy } from './helpers.mjs';
import { KIND_NAMES } from './artifact.mjs';

const fwd = p => String(p).replace(/\\/g, '/');
// An agent's file path as a workspace path ('proj/notes.md'), or null outside the workspace (or while its path is not known
// yet). A relative path is from the chat's folder.
const ABS = /^(\/|[A-Za-z]:[\\/])/;
function wsPath(CF, p, folder) {
  p = fwd(p); const ws = CF.ws && fwd(CF.ws).replace(/\/$/, '');
  const rel = /^(\/|[A-Za-z]:\/)/.test(p) ? (ws && p.startsWith(ws + '/') ? p.slice(ws.length + 1) : null) : (folder ? folder + '/' : '') + p;
  const parts = rel?.split('/').filter(x => x && x !== '.');
  return !parts?.length || parts.includes('..') ? null : parts.join('/');
}
// Every finished edit call of the loaded chat that wrote the file, oldest first: its entry for that file (path, created, deleted, diff).
const writes = (s, path) => s.events.filter(e => e.t === 'tool' && e.status === 'completed' && e.files?.some(f => f.path === path)).map(e => e.files.find(f => f.path === path));
// MC-14: what the newest write did. A file this chat created and then edited says so with the count of later edits, instead of
// "Created" forever; one edited by more than one call says how many.
// Counted from the newest create or delete, so a file deleted and written again counts only what came after.
export function kindOf(ws) {
  const i = ws.findLastIndex(w => w.created || w.deleted), after = ws.length - 1 - i;
  if (i >= 0 && ws[i].deleted && !after) return 'Deleted';
  if (i >= 0 && ws[i].created) return after ? `Created, edited ×${after}` : 'Created';
  return after > 1 ? `Edited ×${after}` : 'Edited';
}
// MC-13: the lines added and removed, summed over the file's writes in this chat (the + and - rows of each write's line diff).
// ponytail: each write's diff is kept to 2,000 rows (editFiles), so a bigger change counts only those; a Write over an existing
// file with no diff counts every line as added.
export function linesOf(ws) {
  let add = 0, del = 0;
  for (const w of ws) for (const [k] of w.diff ?? []) k === 'add' ? add++ : k === 'del' && del++;
  return { add, del };
}

// O12: the PR is the files the list shows, named in the request itself, one path per line between a fixed first and last line
// (#613 r2: a name with ', ' stays one file; redesign r1: chips would mix with files attached for another reason). A second click
// replaces the block in place (PR_OLD), so the box holds one request with the current list. One PR per repository (redesign r1).
// ponytail: a path with a newline in it reads as two lines; such names are not expected from an agent's edits.
const PR_HEAD = 'Open a pull request with only the files listed below, one path per line up to "End of list.", and leave every other change and attachment out. Put them on a new branch, commit, push it and create the PR with gh. If they are in more than one git repository, open one PR in each. Reply with each PR\'s link.';
const PR_OLD = /^Open a pull request with only the files listed below, [^\n]*\n(?:[^\n]*\n)*?End of list\.$/m;
const prAsk = files => [PR_HEAD, ...files.map(it => it.path), 'End of list.'].join('\n');
export function render({ outer, CF, s, all, GH, cfKey, openArtifact, toChat, toBox, takes, again }) {
  // F10 PR B: Open in Dev needs the desktop bridge and Dev Focus turned on in Settings (else the request would wait, unseen, in the queue).
  const b = outer.side.body, changes = CF.tab === 'changes'; const dev = !!window.p9?.openInDev && outer.focusOn('dev');
  const arts = all.filter(it => it.type === 'artifact'), files = all.filter(it => it.type === 'file'), items = changes ? files : arts;
  const row = (it, i) => {
    if (it.type === 'artifact') return `<li><button type="button" class="cf-item" data-cf="${i}" title="Open the artifact"><span class="art-kind">${esc(KIND_NAMES[it.art.kind])}</span><span class="cf-name">${esc(it.art.title)}</span><span class="cf-sub">Artifact${it.versions.length > 1 ? ` · ${it.versions.length} versions` : ''}</span></button></li>`;
    const rel = wsPath(CF, it.path, s.folder), shown = rel ?? fwd(it.path), cut = shown.lastIndexOf('/');
    const where = rel === null ? (CF.ws ? 'outside the workspace, ' : '') + (shown.slice(0, cut) || '/') : cut < 0 ? 'workspace' : shown.slice(0, cut);
    const ws = writes(s, it.path), { add, del } = linesOf(ws);
    const lines = add || del ? `<span class="cf-lines" title="${add} line${add === 1 ? '' : 's'} added, ${del} removed, over ${ws.length} write${ws.length === 1 ? '' : 's'} in this chat"><span class="cf-add">+${add}</span> <span class="cf-del">−${del}</span></span>` : '';
    return `<li><button type="button" data-cf="${i}" title="Show the changes to ${esc(shown)} (read-only)" class="cf-item" data-cf-file><span class="art-kind">Diff</span><span class="cf-name">${esc(shown.slice(cut + 1))}</span>${lines}<span class="cf-sub">${esc(kindOf(ws) + ' · ' + where)}</span></button>`
      + `<button type="button" ${GH} data-cf-copy="${i}" title="Copy ${esc(fwd(it.path))}">Copy path</button>`
      // F10 PR B: only a file inside the workspace that still exists can open in Dev (the desktop checks it again). #606 review: and
      // only an absolute path (ACP's are): a relative one can't be placed once Setup may have changed the folder, so an old chat's
      // file never opens a same-named one in the new folder. ponytail: an agent that reports relative paths gets no Open in Dev.
      + (dev && CF.ws && rel !== null && ABS.test(it.path) && kindOf(ws) !== 'Deleted' ? `<button type="button" ${GH} data-cf-dev="${i}" title="Open ${esc(shown)} in Dev at the first changed line">Open in Dev</button>` : '')
      // F10 PR C: the file's path goes in this chat's box as a chip, the path as the agent wrote it (it resolves for that agent).
      + (kindOf(ws) !== 'Deleted' && takes(s) ? `<button type="button" ${GH} data-cf-send="${i}" title="Add ${esc(shown)} to this chat's message">Send to chat</button>` : '') + '</li>';
  };
  const tab = (id, label, n) => `<button type="button" role="tab" ${GH} data-cf-tab="${id}" aria-selected="${CF.tab === id}">${label} <span class="cf-n">${n}</span></button>`;
  const html = `<div class="cf-tabs" role="tablist">${tab('artifacts', 'Artifacts', arts.length)}${tab('changes', 'Changes', files.length)}</div>`
    + (items.length ? `<ul class="cf-list" role="tabpanel">${items.map(row).join('')}</ul>` : `<p class="empty" role="tabpanel">${changes ? 'No changes yet. The files this chat edits show here; click one to read its diff.' : 'No artifacts yet. The artifacts this chat posts show here.'}</p>`)
    // MC-15: files changed through the shell (no edit call) are found by a git snapshot at each turn's start and end
    // (server shell-edits.mjs), so a folder outside git lists only the agent's edit calls. The page does not know which
    // folders are in git, so the line says it for both. A linked worktree or submodule (.git is a file) adds nothing yet:
    // following its pointer would take a path from the repo (#496).
    // O12: P9 pushes nothing and holds no credentials; the chat's own agent commits, pushes and opens the PR with gh.
    + (changes && files.length && takes(s) ? `<p class="cf-actions"><button type="button" ${GH} data-cf-pr title="Put a prompt in this chat's box asking its agent to open a pull request for these files. Nothing is sent until you press Send.">Create PR</button></p>` : '')
    + (changes ? '<p class="muted sm cf-foot">Files changed through the shell are listed only when this chat\'s folder is in a normal git repository, not a linked worktree or submodule.</p>' : '');
  if (CF.html === html) return; // called on every chat change: the DOM is left alone when nothing in it changed
  CF.html = html; b.innerHTML = html;
  b.querySelectorAll('[data-cf-tab]').forEach(el => el.onclick = () => { CF.tab = el.dataset.cfTab; localStorage.setItem(cfKey(CF.sid), CF.tab); again(); });
  b.querySelectorAll('[data-cf]').forEach(el => el.onclick = () => { const it = items[+el.dataset.cf]; if (it.type === 'artifact') openArtifact({ ...it.art, sid: s.id, list: true, versions: it.versions.map(v => ({ ...v, sid: s.id })) }); else openChange(CF, s, it, openArtifact); });
  // The path as the agent wrote it (absolute), not wsPath's: a backslash in a Linux name stays in the name. The line is the newest
  // write's first changed line (editFiles, diffLine). The desktop checks the file, here or on the remote.
  b.querySelectorAll('[data-cf-dev]').forEach(el => el.onclick = async () => {
    const it = items[+el.dataset.cfDev];
    const r = outer.focusOn('dev') ? await window.p9.openInDev(it.path, writes(s, it.path).at(-1)?.line ?? 1).catch(() => null) : { error: 'dev-off' };
    if (r?.ok) return;
    el.textContent = r?.error === 'dev-off' ? 'Dev is off in Settings' : 'Could not open'; setTimeout(() => { el.textContent = 'Open in Dev'; }, 2000);
  });
  b.querySelectorAll('[data-cf-send]').forEach(el => el.onclick = () => { if (!toChat(s, items[+el.dataset.cfSend].path)) { el.textContent = 'This chat takes no messages'; setTimeout(() => { el.textContent = 'Send to chat'; }, 2000); } });
  // #613 r1: a slash command waiting in the box stays as typed (the prompt after it would make it a different command).
  const pr = b.querySelector('[data-cf-pr]'); if (pr) pr.onclick = () => { const no = /^\s*\//.test(s.draft ?? '') ? 'Send or clear the command first' : !toBox(s, prAsk(files), PR_OLD) && 'This chat takes no messages';
    if (no) { pr.textContent = no; setTimeout(() => { pr.textContent = 'Create PR'; }, 2000); } };
  b.querySelectorAll('[data-cf-copy]').forEach(el => el.onclick = () => copy(fwd(items[+el.dataset.cfCopy].path), el));
}
// A changed file's diffs, read-only, in the artifact view as plain text (artifact.mjs frameDoc 'diff'): every finished edit call
// of the loaded chat that wrote it, oldest first, each as the line diff the chat shows (editFiles keeps one per file).
function openChange(CF, s, it, openArtifact) {
  const edits = writes(s, it.path).map(f => f.diff);
  const src = edits.map((rows, i) => (edits.length > 1 ? `@@ Edit ${i + 1} of ${edits.length} @@\n` : '')
    + (rows?.length ? rows.map(([k, l]) => (k === 'file' || k === 'hunk' ? '' : k === 'add' ? '+ ' : k === 'del' ? '- ' : '  ') + l).join('\n') : 'No diff was recorded for this edit.')).join('\n\n');
  openArtifact({ kind: 'diff', lang: 'diff', mode: 'panel', title: wsPath(CF, it.path, s.folder) ?? fwd(it.path), src, sid: s.id, list: true });
}
