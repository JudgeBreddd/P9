// Write it, in a chat's git card, and its Settings > Git group: loaded on first use, so none of it counts against startup.
import { esc, info, runnerPicks, profileModel } from './helpers.mjs';

// The daemon's refusals of a write, as the toast says them.
const WHY = {
  'writer-unavailable': 'The writer in Settings > Git could not start: it is not installed, signed out, or offers no read-only mode. Pick another there, or write it yourself.',
  'writer-timeout': 'The writer took longer than 3 minutes. Nothing was filled in; try again or write it yourself.',
  'writer-failed': 'The writer stopped before it answered. Nothing was filled in; try again or write it yourself.',
  'writer-empty': 'The writer answered with no text. Try again or write it yourself.',
  'agent-lock-on': 'The agent lock is on, so no agent starts. Write it yourself, or turn the lock off.',
  'nothing-to-write': 'There are no changes to write about.',
  'no-base': 'P9 cannot tell which branch this one goes into, so it has nothing to compare. Write it yourself.',
  'base-unfetched': 'This clone has no copy of the branch the PR goes into, so there is nothing to compare. Fetch it, then press Write it again.',
  'writing': 'Already writing for this chat; wait for that one.',
};

// Write it (Settings > Git): the daemon has the agent picked there write the text; it only fills the fields, and only
// fields still as they were at the press (typing meanwhile wins). The button says Writing… until it answers.
export async function writeInto(outer, call, failText, s, b, act, fill) {
  const was = b.textContent; b.disabled = true; b.textContent = 'Writing…';
  const r = await call('gitAct', { id: s.id, act: { action: 'write', ...act } });
  b.disabled = false; b.textContent = was;
  if (!b.isConnected) return;
  if (r.status === 200) return fill(r.body);
  outer.toast({ kind: 'git', txt: WHY[r.body?.error] ?? failText(r), level: 'warn' });
}

// Settings > Git: who writes a commit message or a PR's title and body when Write it is pressed in a chat's git card. The
// daemon keeps it (chat.mjs gitWriter), one choice for all of P9; null until it answers. Provider empty: the chat's own agent.
let gitWriter = null, gitNote = '';
function gitGroup(outer) {
  if (!window.p9?.chat || !outer.liveChat?.on) return '';
  const g = gitWriter, off = g ? '' : ' disabled';
  const p = runnerPicks(outer, { agent: g?.provider ?? '', model: g?.model ?? '', effort: g?.effort ?? '' }, { first: ['', 'The chat\'s own agent'], attr: k => `data-gw-${k}`, aria: k => `Git writer ${k}`, off });
  return `<fieldset class="set-group" id="setGit"><legend>Git ${info('Write it, in a chat\'s git card, fills the commit message or the PR\'s title and body for you to read and change before you commit or open the PR.', 'settings')}</legend>`
    + '<p class="muted sm">The writer is started on its own for each Write it, in its read-only mode with no tools from P9: it sees only the changes and this page\'s instructions, not the chat. Nothing is committed or opened until you press Commit or Open PR.</p>'
    + `<div class="set-row set-dg"><span><strong>Who writes it</strong>${p.empty ? `<span class="muted sm">Start one ${esc(outer.names[p.a])} chat first: its models and efforts are listed here after that.</span>` : `<span class="muted sm" data-gw-who>${g?.provider ? `${esc(outer.names[g.provider] ?? g.provider)}, for every chat's Write it.` : 'The chat\'s own agent: the agent, model and effort the chat is on.'}</span>`}</span><span class="spacer"></span>${p.html}</div>`
    + `<label class="set-row"><span><strong>How to write it</strong><span class="muted sm">Your own words, for example "Conventional commits, present tense". Empty: a short first line, then why if it helps.</span></span><span class="spacer"></span><textarea data-slot="input" id="setGitStyle" rows="3" maxlength="2000" style="width:22em"${off}>${esc(g?.style ?? '')}</textarea></label>`
    + (gitNote ? `<p class="sm" role="alert" style="color:var(--destructive)">${esc(gitNote)}</p>` : '') + '</fieldset>';
}
// The Git page of Settings holds nothing until this module draws the group into it, so the startup bundle carries no
// placeholder for it.
export function drawGit(outer) {
  const el = outer.$('#setGit'), html = gitGroup(outer), page = outer.$('.set-page[data-page="Git"]');
  if (el) el.outerHTML = html; else if (html && page) page.innerHTML = html; else return;
  bindGit(outer);
}
// Settings > Git: settings-view.mjs loads this file with the group's first draw; the group is not redrawn while it has the focus.
export const refreshGit = (outer) => { if (!outer.$('#setGit')?.contains(document.activeElement)) drawGit(outer); };
function bindGit(outer) {
  const el = outer.$('#setGit'); if (!el) return;
  if (!gitWriter && !el.dataset.asked) { el.dataset.asked = '1'; window.p9.chat('gitWriter', {}).then(r => { if (r?.status === 200) { gitWriter = r.body; drawGit(outer); } }).catch(() => {}); }
  const v = q => el.querySelector(q)?.value ?? '';
  const save = async (changed) => {
    const provider = v('[data-gw-agent]') || null, fresh = changed === 'agent';
    const want = { provider, model: provider ? (fresh ? profileModel(outer, provider) : v('[data-gw-model]')) || null : null, effort: provider && !fresh ? v('[data-gw-effort]') || null : null, style: v('#setGitStyle') };
    const r = await window.p9.chat('gitWriter', want).catch(() => null);
    if (r?.status === 200) { gitWriter = r.body; gitNote = ''; } else gitNote = 'Not saved: P9 did not take it. Try again in a moment.';
    drawGit(outer);
  };
  el.querySelectorAll('select').forEach(x => { x.onchange = () => save(x.hasAttribute('data-gw-agent') ? 'agent' : ''); });
  const t = el.querySelector('#setGitStyle'); if (t) t.onchange = () => save('');
}
