// The artifact frame (item 19, threat model row 65): what goes into it and the frame itself, apart from artifact.mjs so
// the app's startup JS does not carry it: NextApp's ArtifactFrame imports it when an artifact first opens, and a visual
// reply's chunk (next/visual.tsx) carries it.
import { esc, md } from './helpers.mjs';
import { KIND_NAMES, commentsText } from './artifact.mjs';

// What goes into the frame: one HTML document, and the names of the runtimes it needs (dist/frame/<name>.js, fetched by
// this page and handed over as text). Markdown goes through md (row 18: raw HTML shows as text, links are not links).
const STYLE = '<style>:root{color-scheme:light dark}body{font:14px/1.55 var(--p9-font,system-ui,sans-serif);margin:16px}pre{white-space:pre-wrap;word-break:break-word;font:12.5px/1.5 var(--p9-mono,ui-monospace,monospace)}pre.mermaid{white-space:pre;text-align:center}svg{max-width:100%;height:auto}</style>';
const page = (body, more = '') => `<!doctype html><html><head><meta charset="utf-8">${STYLE}</head><body>${body}${more}</body></html>`;
const inline = value => JSON.stringify(value).replace(/</g, '\\u003c'); // a string literal that cannot close its <script>
const fail = "e => parent.postMessage({ p9: 'frame', kind: 'error', text: String(e && e.message || e).slice(0, 500) }, '*')";
// The Plan view (kind 'plan': Markdown that only P9 makes, as diff; a kind so every reuse key tells it apart) strikes a finished entry's own label, the inline text after a ticked box
// up to the next block or the item's end, so a step nested under it is not struck. md escapes raw HTML, so an entry's text
// cannot fake these tags. ponytail: a string pass over marked's checkbox markup; a marked upgrade that changes it shows in
// artifacts.test's plan check.
const struck = html => html.replace(/(<input checked="" disabled="" type="checkbox">\s*)([\s\S]*?)(?=<\/li>|<\/p>|<(?:ul|ol|pre|p|blockquote|table|h[1-6]|hr|div)\b)/g,
  (_, box, label) => label.trim() ? `${box}<s>${label}</s>` : box + label);
// Tags agents write in diagram labels that Mermaid 13 shows as typed: taken out, a list item starting a new line. Only a pair
// in one label (the same quotes, or the same line and brackets outside quotes) with text in it, so a label that names a tag ("<ul>") keeps it
// and none ends up empty. Lower case and this list only, so a class diagram's List<String> stays. What is left is escaped and
// goes through Mermaid's strict level.
const plainTags = src => {
  const parts = String(src).split(/(<\/?(?:span|code|small|ul|ol|li|font|mark|kbd)(?:\s[^<>]*)?\/?>|["\n[\]{}|])/); // odd ones: a tag, or what can end a label
  let open = [], quoted = false, texts = 0;
  parts.forEach((part, i) => {
    if (i % 2 === 0) { if (part.trim()) texts++; return; }
    if (part === '"') { quoted = !quoted; open = []; return; }
    if (part.length === 1) { if (!quoted) open = []; return; }
    const name = part.match(/\w+/)[0];
    if (part[1] !== '/') { open.push({ name, i, texts }); return; }
    const at = open.findLastIndex(o => o.name === name);
    if (at < 0) return;
    const [from] = open.splice(at);
    if (texts > from.texts) { parts[from.i] = name === 'li' ? '<br/>' : ''; parts[i] = ''; }
  });
  return parts.join('');
};
// Where P9 leaves the classic colours; it runs in the frame. The active gantt bar is P9's blue, mixed toward the page so the
// label it shares with the grey done bars reads. An entity diagram's zero circle is filled as the boxes are, so it looks
// hollow. Dark: palette colours 1 and 9 (a pie's first slice, a mindmap's first branch) are near black, so greys here.
const diagramColours = `(dark, blue) => { blue ||= dark ? '#8ca6ec' : '#3a5fc8'; return {
  activeTaskBkgColor: 'color-mix(in srgb, ' + blue + (dark ? ' 40%, black)' : ' 35%, white)'), activeTaskBorderColor: blue,
  erMarkerFill: dark ? '#1f2020' : '#ececff', ...(dark && { cScale1: '#555b63', cScale9: '#3f4658' }) }; }`;
// Mermaid draws about ten dates under a gantt chart whatever its width, so they print over each other. It runs in the frame:
// a date that would touch the last one shown is hidden, and so is one that repeats the date before it (a chart of a few days
// has a line at noon too), unless none of that date has shown by its third line (a chart that starts late in the evening).
// The grid lines stay. A frame not laid out yet measures 0, and nothing touches. run: the date's lines so far, -Infinity once shown.
const spacedDates = `() => document.querySelectorAll('pre.mermaid g.grid').forEach((axis) => { let end = -Infinity, before, run; for (const date of axis.querySelectorAll(':scope > .tick > text')) {
  const { left, right, width } = date.getBoundingClientRect(); run = date.textContent === before ? run + 1 : 1; before = date.textContent;
  if (run < 1 || run === 2 || (width && left < end + 1)) date.style.display = 'none'; else { end = right; run = -Infinity; } } })`;
export function frameDoc(a) {
  // A visual that names <script src="p9:charts"> gets d3 as window.d3 (dist/frame/charts.js) before its own scripts run. The
  // tag itself stays: the frame's CSP refuses it as it refuses any script from outside, and that is no error on the page.
  if (a.kind === 'html') return { html: a.src, runtimes: /<script\b[^>]*\bsrc\s*=\s*["']?p9:charts\b/i.test(a.src) ? ['charts'] : [] };
  if (a.kind === 'svg') return { html: page(a.src), runtimes: [] };
  if (a.kind === 'markdown') return { html: page(md.parse(a.src)), runtimes: [] };
  if (a.kind === 'plan') return { html: page(struck(md.parse(a.src))), runtimes: [] };
  // A chat's file changes text, its + and - lines tinted. P9 makes this kind; an agent cannot.
  if (a.kind === 'diff') return { html: page(`<pre>${String(a.src).split('\n').map(l => `<span class="${l[0] === '+' ? 'add' : l[0] === '-' ? 'del' : l.startsWith('@@') ? 'hunk' : ''}">${esc(l)}</span>`).join('\n')}</pre>`,
    '<style>.add{background:#2ea0432e}.del{background:#f851492e}.hunk{opacity:.65}</style>'), runtimes: [] };
  if (a.kind === 'image') return { html: page(`<img src="${esc(a.src)}" alt="${esc(a.title)}" style="max-width:100%">`), runtimes: [] }; // a chat's image file, as a data: URL (the frame allows no other)
  // classic: the colours Mermaid called default and dark before 13. Only this initialize may set securityLevel, not the diagram.
  // useWidth: a gantt chart is laid out for the frame's width; without it Mermaid lays it out 1200 px wide and shrinks it.
  if (a.kind === 'mermaid') return { runtimes: ['mermaid'], html: page(`<pre class="mermaid">${esc(plainTags(a.src))}</pre>`,
    `<script>(() => { const dark = matchMedia('(prefers-color-scheme: dark)').matches;
mermaid.initialize({ startOnLoad: false, securityLevel: 'strict', theme: dark ? 'classic-dark' : 'classic', themeVariables: (${diagramColours})(dark, getComputedStyle(document.documentElement).getPropertyValue('--p9-blue').trim()), gantt: { useWidth: document.querySelector('pre.mermaid').offsetWidth || undefined } });
mermaid.run().then(${spacedDates}).catch(${fail}); })();</script>`) };
  // React: TypeScript turns the JSX into React.createElement calls in the frame, then the result runs as a script of its
  // own (no eval). It may import react and react-dom only; its default export (or first exported function) is rendered.
  if (a.kind === 'react') return { runtimes: ['react', 'typescript'], html: page('<div id="root"></div>', `<script>(() => { try {
  const out = ts.transpileModule(${inline(a.src)}, { fileName: 'artifact.tsx', compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022, jsx: ts.JsxEmit.React, esModuleInterop: true } }).outputText;
  const mods = { react: React, 'react-dom': ReactDOM, 'react-dom/client': ReactDOM, 'react/jsx-runtime': React };
  window.__artifact = { module: { exports: {} }, require: name => { if (name in mods) return mods[name]; throw new Error('An artifact can import react and react-dom only, not ' + name); } };
  const s = document.createElement('script'); s.textContent = '(function (module, exports, require) {\\n' + out + '\\n})(__artifact.module, __artifact.module.exports, __artifact.require);'; document.body.append(s);
  const x = __artifact.module.exports, C = typeof x.default === 'function' ? x.default : Object.values(x).find(v => typeof v === 'function');
  if (C) ReactDOM.createRoot(document.getElementById('root')).render(React.createElement(C));
} catch (e) { (${fail})(e); } })();</script>`) };
  return { html: page(`<pre><code>${esc(a.src)}</code></pre>`), runtimes: [] };
}

// The frame: an <iframe sandbox="allow-scripts"> of the frame page (desktop p9://frame/, phone /frame/), which has its own
// CSP. This page and the frame talk only by postMessage, and each side checks the other's window and the message's shape.
// The frame's messages are treated as text and never as markup: an artifact can forge them, and gets nothing by it.
// Navigation: the frame page's CSP cannot stop the artifact sending its own frame elsewhere. The desktop refuses it
// (will-frame-navigate, the subframe request block); on the phone this page's frame-src, which the browser applies to the
// frame's own navigations too, allows only addresses under /frame/, and the server answers a request marked as a
// cross-site frame's as signed out (server.mjs authorizeRemote). So a second load here (one is expected) means the
// artifact left: the frame goes back to the frame page, renders nothing more, and the panel says so.
const runtimes = new Map();
const runtime = (base, name) => {
  if (!runtimes.has(name)) runtimes.set(name, fetch(base + name + '.js').then(r => r.ok ? r.text() : Promise.reject(new Error('The ' + name + ' runtime did not load (' + r.status + ')')))
    .catch(error => { runtimes.delete(name); throw error; }));
  return runtimes.get(name);
};
// what: the word in the navigation message (a Mission card, row M5, says "card").
export function mountFrame(box, a, { page: src, base, onSelection, onState, onHeight, onOpen, what = 'artifact', after = '' }) {
  const frame = document.createElement('iframe'), { html, runtimes: need } = frameDoc(a);
  frame.setAttribute('sandbox', 'allow-scripts'); // no allow-same-origin, allow-forms, allow-popups or allow-top-navigation
  frame.className = 'art-frame'; frame.title = a.title; frame.src = src;
  const scripts = Promise.all([Promise.all(need.map(name => runtime(base, name))), after]); // after: HTML put after the artifact's (a promise of it, or of a function made at the first draw)
  scripts.catch(() => {}); // a failure is said when the frame is ready for its first draw (below)
  let loads = 0, left = false;
  frame.addEventListener('load', () => {
    if (++loads < 2 || left) return;
    left = true; frame.src = src;
    onState?.('error', `The ${what} tried to open another page in its frame. P9 stopped it.`);
  });
  const hear = event => {
    if (!frame.isConnected) return removeEventListener('message', hear);
    const m = event.data;
    if (left || event.source !== frame.contentWindow || !m || m.p9 !== 'frame' || typeof m.kind !== 'string') return;
    const text = typeof m.text === 'string' ? m.text : '';
    if (m.kind === 'ready') scripts.then(([list, more]) => frame.contentWindow?.postMessage({ p9: 'render', html: html + (typeof more === 'function' ? more() : more), scripts: list }, '*'), error => onState?.('error', error.message));
    else if (m.kind === 'selection') onSelection?.(text.slice(0, 4000));
    else if (m.kind === 'rendered' || m.kind === 'error') onState?.(m.kind, text.slice(0, 500), true); // true: the page's own, not P9's guard or a runtime that did not load
    else if (m.kind === 'height' && Number.isFinite(m.h)) onHeight?.(m.h);
    else if (m.kind === 'open' && typeof m.path === 'string') onOpen?.(m.path.slice(0, 1024));
  };
  addEventListener('message', hear);
  box.append(frame);
  return frame;
}
// A Mission card (threat model row M5): a space file's HTML in this same frame, with the style kit (k9/kit.mjs) after it:
// P9's light or dark scheme (the host's CSS sets the same color-scheme on the frame, so it stays see-through), the theme
// colours and the ready parts, as in Bento. The kit is read when the card first draws, so a switch before then is in it;
// a switch after re-themes the drawn card in place. A kit that does not load stops the card as a runtime that does not
// load does (onState error). opts.kit: the kit module as a promise (its own chunk by default).
// Wall 3: the frame's box takes the card's content height, between 60 and 720 px (ponytail: a card sized to 100vh grows to
// the cap, since its height follows the box).
export const mountCard = (box, title, html, opts) => { const kit = opts?.kit ?? import('./k9/kit.mjs'); // loaded with the first card, not at startup
  const k = Promise.resolve(kit).catch(() => { throw new Error('The style kit did not load'); });
  const frame = mountFrame(box, { kind: 'html', title, src: html }, { ...opts, what: 'card', after: k.then(m => m.kitTag),
    onHeight: h => { frame.style.height = Math.min(720, Math.max(60, h)) + 'px'; } });
  k.then(m => m.kitFollow(frame), () => {}); return frame; };

// A visual reply or an open artifact (next/visual.tsx, NextApp's ArtifactFrame): this frame with the style kit and VISUAL
// after the artifact's HTML, as Mission cards get the kit (P9's theme, type and table style), re-themed in place on a switch.
export const mountVisual = (box, a, opts) => { const kit = import('./k9/kit.mjs');
  const frame = mountFrame(box, a, { ...opts, after: kit.then(m => () => m.kitTag() + m.VISUAL, () => { throw new Error('The style kit did not load'); }) });
  kit.then(m => m.kitFollow(frame), () => {}); return frame; };

// modes (desktop): [{ label, on, go }], the panel's Pin and Full screen toggles.
// Highlight and comment: select text in the frame, write a comment, Add; collect several; Send comments sends them as
// one ordinary user message (send: the host's composer path), each under its quote. Cancel clears them. Comments live in
// the state the host keeps, so a re-render or a reopen keeps them until they are sent or cancelled.
export function artifactView(box, state, { page, base, send, modes }) {
  const a = state.art;
  state.comments ??= []; state.sel ??= '';
  box.classList.add('art');
  box.innerHTML = `<div class="art-bar"><span class="art-kind">${esc(KIND_NAMES[a.kind])}</span><span class="art-title">${esc(a.title)}</span><span class="art-state" role="status"></span><span class="spacer"></span>${(modes ?? []).map((m, i) =>
    `<button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-art-mode="${i}" aria-pressed="${!!m.on?.()}">${esc(m.label)}</button>`).join('')}</div>
    <div class="art-body"></div>
    <form class="art-notes"><blockquote class="art-quote" hidden></blockquote><textarea rows="2" placeholder="Select text above, then comment on it" aria-label="Comment"></textarea>
    <div class="art-acts"><button type="submit" data-slot="button" data-variant="secondary" data-size="sm" data-art-add>Add comment</button><span class="spacer"></span>
    <button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-art-cancel>Cancel</button><button type="button" data-slot="button" data-size="sm" data-art-send>Send comments</button></div>
    <ol class="art-list"></ol></form>`;
  const $ = s => box.querySelector(s), quote = $('.art-quote'), ta = $('textarea'), list = $('.art-list'), status = $('.art-state');
  const show = () => {
    quote.hidden = !state.sel; quote.textContent = state.sel;
    list.replaceChildren(...state.comments.map((c, i) => {
      const li = document.createElement('li'), q = document.createElement('blockquote'), p = document.createElement('p'), x = document.createElement('button');
      q.textContent = c.quote; q.hidden = !c.quote; p.textContent = c.text;
      x.type = 'button'; x.textContent = '×'; x.title = 'Remove this comment'; x.setAttribute('aria-label', 'Remove this comment'); x.onclick = () => { state.comments.splice(i, 1); show(); };
      li.append(q, p, x); return li;
    }));
    $('[data-art-send]').disabled = $('[data-art-cancel]').disabled = !state.comments.length;
    $('[data-art-send]').textContent = state.comments.length > 1 ? `Send ${state.comments.length} comments` : 'Send comments';
  };
  const pressed = () => box.querySelectorAll('[data-art-mode]').forEach(b => b.setAttribute('aria-pressed', String(!!modes[b.dataset.artMode].on?.())));
  box.querySelectorAll('[data-art-mode]').forEach(b => b.onclick = () => { modes[b.dataset.artMode].go(); pressed(); });
  state.refresh = () => { pressed(); show(); }; // also the list: the phone clears comments sent from its retry card
  ta.value = state.draft ?? ''; ta.oninput = () => { state.draft = ta.value; };
  $('form').onsubmit = e => {
    e.preventDefault(); const text = ta.value.trim(); if (!text) return ta.focus();
    state.comments.push({ quote: state.sel, text }); state.sel = ''; state.draft = ta.value = ''; show();
  };
  ta.onkeydown = e => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); $('form').requestSubmit(); } };
  $('[data-art-cancel]').onclick = () => { state.comments = []; state.sel = ''; state.draft = ta.value = ''; show(); };
  $('[data-art-send]').onclick = async () => {
    if (!state.comments.length) return;
    const b = $('[data-art-send]'); b.disabled = true;
    if (await send(commentsText(a.title, state.comments))) { state.comments = []; state.sel = ''; }
    show();
  };
  mountFrame($('.art-body'), a, { page, base, onSelection: text => { if (text.trim()) { state.sel = text.trim(); show(); } },
    onState: (kind, text) => { status.textContent = kind === 'error' ? 'Error: ' + text : ''; status.dataset.kind = kind; box.dataset.rendered = kind; } });
  show();
}
