// P9's "Apps and pages" panel: what the registry lists (overview.apps, overview.pages). Design round 5a (builder
// 2026-11-30): a row is a button that opens it straight away, no side panel, through P9's own launch action
// (p9.mission('launch', { kind: 'apps' | 'pages', id }), P9's POST /<kind>/<id>/launch). A page whose link is not
// http(s) opens another program, so the full link is shown first and only Open sends confirm (P9's rule M6); an app
// that asks first gets the same second press. A refusal is a short line in the tile.
// Phase 8: an app with a registry repo (a github.com link, P9 checks it) gets a GitHub button (bridge.openLink); an app whose
// folder (its cwd) is in the workspace gets a Folder button that opens it in P9's file view, only where the host has openFolder.
import { esc } from '../html.mjs';
import { icon } from '../icons.mjs';
import { head, list, minLine, panel } from './data.mjs';

const name = (x) => (Array.isArray(x) ? x[0] : x?.title ?? x?.name);
const ID = /^[a-z0-9][a-z0-9-]{0,63}$/; // what P9's bridge passes on (main.mjs missionRoutes id())
export const web = (u) => { try { return /^https?:$/.test(new URL(u).protocol); } catch { return false; } };
const hostOf = (u) => { try { return new URL(u).host; } catch { return ''; } };
// The same rule as P9's registry repo field: https://github.com/<owner>/<name>, nothing after it.
export const repoOk = (u) => typeof u === 'string' && /^https:\/\/github\.com\/[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9._-]{1,100}$/.test(u) && !/\/\.\.?$/.test(u);
// A workspace path as P9's overview gives it: relative, / separated, no empty, . or .. parts.
export const folderOk = (p) => typeof p === 'string' && p.length > 0 && p.length <= 1024 && !p.startsWith('/') && !/[\\\0]/.test(p)
  && p.split('/').every((x) => x && x !== '.' && x !== '..');

// [{ kind, id?, title, sub, url? }] in board order: apps, then pages. id only when P9 can launch it.
export const entriesOf = (d) => [
  ...list(d.apps).map((a) => ({ kind: 'apps', id: a?.id, title: name(a), sub: (typeof a?.desc === 'string' && a.desc) || (a?.terminal ? 'app · terminal' : 'app'),
    ...(repoOk(a?.repo) ? { repo: a.repo } : {}), ...(folderOk(a?.folder) ? { folder: a.folder } : {}) })),
  ...list(d.pages).map((p) => ({ kind: 'pages', id: p?.id, title: name(p), url: p?.url, sub: web(p?.url) ? 'page · ' + hostOf(p.url) : typeof p?.url === 'string' ? 'page · ' + p.url : 'page' })),
].filter((x) => typeof x.title === 'string' && x.title).map((x) => (typeof x.id === 'string' && ID.test(x.id) ? x : { ...x, id: undefined }));

const WHY = {
  'could-not-start': 'P9 could not start it', 'unknown-id': 'it is no longer in the registry (reload)', 'request-refused': 'P9 refused the request',
  'daemon-unavailable': 'P9 is not running', 'too-many-runs': 'too many things are running',
};
export const refusal = (r) => (!r || typeof r !== 'object' ? 'no answer from P9'
  : r.body?.error === 'scheme-not-allowed' ? `${r.body.scheme ?? 'these'} links are not allowed in P9's settings`
    : WHY[r.body?.error] ?? (r.status === 503 ? 'P9 is busy, try again' : r.body?.reason || r.body?.error || 'P9 said ' + r.status));

// The GitHub and Folder buttons after an app's row. Folder starts hidden: mount shows it only where the host can open P9's files.
const side = (x, i) => (x.repo || x.folder ? '<span class="k9-apps-side">'
  + (x.repo ? `<button type="button" class="k9-apps-btn" data-k9a="repo" data-i="${i}" title="GitHub: ${esc(x.repo)}" aria-label="${esc(x.title)} on GitHub">${icon('github')}</button>` : '')
  + (x.folder ? `<button type="button" class="k9-apps-btn" data-k9a="folder" data-i="${i}" title="Show ${esc(x.folder)} in P9's files" aria-label="${esc(x.title)}'s folder in P9's files" hidden>${icon('folder')}</button>` : '')
  + '</span>' : '');

export default {
  type: 'apps',
  label: 'Apps and pages',
  instances: (d) => panel(d, 'apps', 'Apps and pages', '▦', { w: 4, h: 3 }),
  render(inst, d, view) {
    const all = entriesOf(d);
    if (view === 'min') return minLine(inst.title, inst.mark, all.length ? `${all.length} · ${all.slice(0, 3).map((x) => x.title).join(', ')}` : 'None added');
    return head(inst.title, inst.mark) + '<div class="k9-apps-msg" role="status" aria-live="polite"></div><div class="k9-apps-askbox"></div>' // under the header: always in view; buttons stay out of the live region
      + (all.length ? `<ul class="k9-rows k9-apps-rows">${all.map((x, i) => `<li>${x.id
      ? `<button type="button" class="k9-wrow" data-k9a="go" data-i="${i}" title="Open ${esc(x.title)}"><span class="k9-wrow-i">${icon('out')}</span>`
        + `<span class="k9-wrow-t"><span>${esc(x.title)}</span><small>${esc(x.sub)}</small></span></button>`
      : `<div><span>${esc(x.title)}</span><small>${esc(x.sub)} · opens from P9 only</small></div>`}${side(x, i)}</li>`).join('')}</ul>`
      : '<p class="k9-note">No apps or pages added yet.</p>');
  },
  mount(box, inst, ctx) {
    const d = ctx.data, bridge = ctx.bridge;
    if (!d) return () => {};
    let busy = false, asking = null; // asking: the entry whose second press is shown
    const openFolder = typeof ctx.openFolder === 'function' ? ctx.openFolder : null;
    if (openFolder) box.querySelectorAll('[data-k9a="folder"]').forEach((b) => { b.hidden = false; });
    const msgEl = () => box.querySelector('.k9-apps-msg');
    const askEl = () => box.querySelector('.k9-apps-askbox');
    const say = (html, buttons = '') => { const m = msgEl(), a = askEl(); if (m) m.innerHTML = html; if (a) a.innerHTML = buttons; };
    const rowOf = (i) => box.querySelector(`[data-k9a="go"][data-i="${i}"]`);
    const ask = (x, i, url) => {
      asking = i;
      say(`<p class="k9-note">${url ? `${esc(x.title)} opens another program: <code class="k9-mono">${esc(url)}</code>` : `${esc(x.title)} asks before it opens.`}</p>`
        , `<div class="k9-apps-ask"><button type="button" class="k9-action is-primary" data-k9a="yes">Open</button><button type="button" class="k9-action" data-k9a="no">Cancel</button></div>`);
      box.querySelector('[data-k9a="yes"]')?.focus();
    };
    const launch = async (i, confirm) => {
      const x = entriesOf(d)[i];
      if (!x?.id || busy) return;
      busy = true; asking = null;
      say(`<p class="k9-note">Opening ${esc(x.title)}…</p>`);
      const r = await Promise.resolve().then(() => bridge.mission('launch', { kind: x.kind, id: x.id, ...(confirm ? { confirm: true } : {}) })).catch(() => null);
      busy = false;
      if (r?.status === 200) return say(`<p class="k9-note">Opened ${esc(x.title)}.</p>`);
      if (r?.status === 409 && r.body?.error === 'confirm-required' && !confirm) return ask(x, i, x.kind === 'pages' ? (r.body.url ?? x.url) : '');
      say(`<p class="k9-note k9-bad">${esc(x.title)} did not open: ${esc(refusal(r))}.</p>`);
    };
    const onClick = (e) => {
      const b = e.target.closest('[data-k9a]');
      if (!b || !box.contains(b)) return;
      const a = b.dataset.k9a;
      if (a === 'go') {
        const i = +b.dataset.i, x = entriesOf(d)[i];
        if (!x) return;
        return x.kind === 'pages' && !web(x.url) ? ask(x, i, String(x.url ?? '')) : void launch(i, false);
      }
      if (a === 'repo' || a === 'folder') {
        const x = entriesOf(d)[+b.dataset.i];
        if (a === 'repo' && x?.repo) {
          if (typeof bridge?.openLink !== 'function') return say(`<p class="k9-note k9-bad">This P9 cannot open links from here.</p>`);
          return void Promise.resolve().then(() => bridge.openLink(x.repo)).then(() => say(`<p class="k9-note">Opened ${esc(x.title)} on GitHub.</p>`),
            () => say(`<p class="k9-note k9-bad">${esc(x.title)}'s GitHub page did not open.</p>`));
        }
        if (a === 'folder' && x?.folder && openFolder) {
          return void Promise.resolve().then(() => openFolder(x.folder)).catch(() => say(`<p class="k9-note k9-bad">P9 could not show ${esc(x.folder)}.</p>`));
        }
        return;
      }
      if (a === 'yes' && asking !== null) { const i = asking; rowOf(i)?.focus(); return void launch(i, true); }
      if (a === 'no') { const i = asking; asking = null; say(''); return rowOf(i)?.focus(); }
    };
    const onKey = (e) => {
      if (e.key !== 'Escape' || asking === null || !askEl()?.contains(e.target)) return;
      e.stopPropagation(); const i = asking; asking = null; say(''); rowOf(i)?.focus();
    };
    box.addEventListener('click', onClick); box.addEventListener('keydown', onKey);
    return () => { box.removeEventListener('click', onClick); box.removeEventListener('keydown', onKey); };
  },
};
