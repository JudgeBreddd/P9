// A section's button (one of P9's scripts). Pressing it opens a small panel in the tile: the script's inputs if it has any,
// a second press if it asks first (confirm), then P9 runs it (p9.mission('run')) and K9 shows its output as it comes
// (p9.mission('output')), as P9's own script window does. A url button opens its link instead. Output is text: esc.
import { esc } from './html.mjs';

const list = (v) => (Array.isArray(v) ? v : []);
const argHtml = (a, i) => typeof a === 'string'
  ? `<label>${esc(a)}<input class="k9-input" name="a${i}" autocomplete="off"></label>`
  : `<label>${esc(a?.label ?? 'Choice')}<select class="k9-input" name="a${i}">${list(a?.choices).map((c) => `<option>${esc(c)}</option>`).join('')}</select></label>`;

export const runPanelHtml = (s) => `<form class="k9-run" data-k9-run="${esc(s.id)}" novalidate><p class="k9-run-title">${esc(s.icon ?? '')} ${esc(s.title)}</p>`
  + (s.desc ? `<p class="k9-note">${esc(s.desc)}</p>` : '')
  + (s.confirm ? '<p class="k9-note">This one changes things, so it asks before it runs.</p>' : '') + list(s.args).map(argHtml).join('')
  + `<div class="k9-run-acts"><button type="submit" class="k9-action is-primary">${s.confirm ? 'Run…' : 'Run'}</button>`
  + '<button type="button" class="k9-action" data-k9="run-close">Close</button></div>'
  + '<pre class="k9-printed" role="status" aria-live="polite" tabindex="0" hidden></pre></form>';

const ARM_MS = 5000; // an armed "Press again to run" goes back to Run after 5 s, so a later tap never runs it by surprise

const wait = (ms) => new Promise((ok) => setTimeout(ok, ms));

// form: the panel; s: the script. Returns when the run ends (or is refused).
export async function runScript(form, s, bridge) {
  const go = form.querySelector('[type="submit"]'), out = form.querySelector('pre');
  if (form.dataset.running) return;
  if (s.confirm && go.dataset.armed !== '1') {
    go.dataset.armed = '1'; go.textContent = 'Press again to run';
    clearTimeout(form.k9Disarm);
    form.k9Disarm = setTimeout(() => { if (go.dataset.armed === '1' && !form.dataset.running) { delete go.dataset.armed; go.textContent = 'Run…'; } }, ARM_MS);
    return;
  }
  clearTimeout(form.k9Disarm);
  const args = list(s.args).map((_, i) => form.elements['a' + i]?.value ?? '');
  const show = (t) => { out.hidden = false; out.textContent = t; out.scrollTop = out.scrollHeight; };
  form.dataset.running = '1'; go.disabled = true; show('Starting…');
  try {
    const r = await bridge.mission('run', { id: s.id, args, ...(s.confirm ? { confirm: true } : {}) });
    if (r?.status === 200 && r.body?.launched) return show('Opened in a terminal.');
    if (r?.status !== 202) return show('Refused: ' + (r?.body?.reason || r?.body?.error || r?.status || 'no answer from P9'));
    let text = '', from = 0;
    for (let n = 0; n < 2000 && form.isConnected; n++) { // 2000 × 300 ms: 10 minutes at most
      const o = await bridge.mission('output', { run: r.body.run, from });
      if (o?.status !== 200) return show(text + '\n[lost the run: ' + (o?.body?.error || o?.status) + ']');
      text += String(o.body.output ?? ''); from = o.body.next; show(text || '(no output yet)');
      if (o.body.done) return;
      await wait(300);
    }
    if (form.isConnected) show(text + '\n[still running in P9; Bento stopped watching]');
  } catch { show('P9 did not answer.'); } finally { delete form.dataset.running; go.disabled = false; delete go.dataset.armed; go.textContent = s.confirm ? 'Run…' : 'Run'; }
}
