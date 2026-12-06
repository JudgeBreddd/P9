// The card's scheduled prompts (SECURITY.md § Scheduled prompts). The person writes a prompt and sets it once at a
// time or every so many minutes; the daemon keeps and sends it (schedules.mjs) as their own queued message. The list also
// shows what the chat's agent scheduled (schedule_prompt), which they can pause, resume or remove. macro-card.mjs imports
// it, so it loads with the card. State is the daemon's answer only (GET /chat/:id/schedules), read when the card first
// draws for a chat, after every action, when the menu opens, and on a draw a minute after the last read.
import { esc } from './helpers.mjs';

const EVERY_MAX = 7 * 24 * 60, TEXT_MAX = 4000, STALE = 60000;
// A time as the person reads it: the hour today, else the day too.
const when = iso => { const d = new Date(iso), t = d.toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
  return d.toDateString() === new Date().toDateString() ? t : d.toLocaleDateString([], { month: 'short', day: 'numeric' }) + ' ' + t; };
const often = m => m % 1440 === 0 ? (m === 1440 ? 'every day' : `every ${m / 1440} days`) : m % 60 === 0 ? (m === 60 ? 'every hour' : `every ${m / 60} h`) : `every ${m} min`;
// A datetime-local value for a time: the person's own clock, to the minute.
const local = t => { const d = new Date(t); d.setMinutes(d.getMinutes() - d.getTimezoneOffset()); return d.toISOString().slice(0, 16); };

let shut = null; // the dialog while its request is out: Escape is refused, as in the macro form
addEventListener('keydown', e => { if (e.key === 'Escape' && shut?.open) e.preventDefault(); }, true);

export function installSchedules(outer, { renderChats }) {
  const S = new Map(); // chat id -> { list, at: the last read's end, reading, again }
  const one = id => S.get(id) ?? (S.set(id, {}), S.get(id));
  const call = (action, payload) => outer.liveChat.call(action, payload, { quiet: true }).catch(() => ({ status: 503, body: { error: 'daemon-unavailable' } }));
  async function refresh(s) {
    const g = one(s.id); if (g.reading) { g.again = true; return; } g.reading = true; g.again = false;
    const r = await call('schedules', { id: s.id }); g.reading = false; g.at = Date.now();
    if (g.again) return refresh(s);
    const ok = r.status === 200 && Array.isArray(r.body?.schedules);
    // A failed read keeps the last list and says so, instead of looking like no schedules.
    g.failed = !ok; if (ok) g.list = r.body.schedules;
    renderChats();
  }
  const say = (r, fail) => outer.toast({ kind: 'macro', txt: `${fail}: ${r.body?.detail ?? r.body?.error ?? r.status}.`, level: 'bad' }, true);

  function row(s, x) {
    const plan = x.everyMinutes ? `${often(x.everyMinutes)} · next ${when(x.nextRun)}` : `once · ${when(x.nextRun)}`;
    const meta = [x.paused ? 'Paused' : plan, x.by === 'agent' && 'set by its agent', x.chat !== s.id && 'to another chat'].filter(Boolean).join(' · ');
    const last = x.last ? `<span class="sp-item quiet" title="${esc(x.last)}">Last: ${esc(x.last.replace(/^\S+ /, ''))}</span>` : '';
    const ref = `data-sch="${esc(x.id)}" data-by="${x.by}"`;
    return `<li class="pc-run pc-sch" data-paused="${x.paused}"><span class="sp-main"><b class="truncate" title="${esc(x.text)}">${esc(x.text)}</b><span class="sp-item">${meta}</span>${last}</span><span class="pc-sch-acts">`
      + (x.by === 'you' ? `<button type="button" class="pc-act" data-sch-edit ${ref}>Edit</button>` : '')
      + `<button type="button" class="pc-act" data-sch-pause="${!x.paused}" ${ref}>${x.paused ? 'Resume' : 'Pause'}</button>`
      + `<button type="button" class="pc-act" data-sch-remove ${ref}>Remove</button></span></li>`;
  }
  // The card's Scheduled rows; none: nothing (the menu's Schedule a prompt… adds the first).
  function section(s) {
    const g = one(s.id); if (!g.reading && (g.at === undefined || Date.now() - g.at > STALE)) refresh(s);
    const err = g.failed ? `<span class="sp-item quiet">Couldn't read the scheduled prompts; the list may be out of date.</span>` : '';
    return g.list?.length || err ? `<section class="pc-scheds"><div class="pc-sec"><span class="eyebrow">Scheduled</span></div>${err}<ul class="sp-rows">${(g.list ?? []).map(x => row(s, x)).join('')}</ul></section>` : '';
  }
  function wire(p, s) {
    const of = b => one(s.id).list?.find(x => x.id === b.dataset.sch);
    p.querySelectorAll('[data-sch-edit]').forEach(b => b.onclick = () => { const x = of(b); if (x) edit(s, x); });
    p.querySelectorAll('[data-sch-pause]').forEach(b => b.onclick = async () => {
      b.disabled = true; const r = await call('saveSchedule', { id: s.id, schedule: { id: b.dataset.sch, by: b.dataset.by, paused: b.dataset.schPause === 'true' } });
      if (r.status !== 200) say(r, 'Not changed'); refresh(s); });
    p.querySelectorAll('[data-sch-remove]').forEach(b => b.onclick = async () => {
      b.disabled = true; const r = await call('removeSchedule', { id: s.id, schedule: b.dataset.sch, by: b.dataset.by });
      if (r.status !== 200) say(r, 'Not removed'); refresh(s); });
  }
  // The dialog: a new one, or one of the person's own (x) to change.
  function edit(s, x) {
    const dlg = document.getElementById('schDlg') || document.body.appendChild(Object.assign(document.createElement('dialog'), { id: 'schDlg', className: 'pj-dlg mf-dlg' }));
    const every = !!x?.everyMinutes, soon = local(Date.now() + 3600000);
    dlg.setAttribute('aria-labelledby', 'schT');
    dlg.innerHTML = `<form novalidate><fieldset class="mf-all"><h2 id="schT">${x ? 'Edit scheduled prompt' : 'Schedule a prompt'}</h2>
      <p class="body2">P9 sends it to this chat as your message, after any turn that is running. It goes while P9 runs, even with this window closed.</p>
      <label>Prompt<textarea data-slot="textarea" name="text" maxlength="${TEXT_MAX}" rows="4">${esc(x?.text ?? '')}</textarea></label>
      <fieldset class="mf-kind"><legend>When</legend><div class="mf-seg"><label><input type="radio" name="mode" value="once"${every ? '' : ' checked'}>Once</label><label><input type="radio" name="mode" value="every"${every ? ' checked' : ''}>Repeat</label></div></fieldset>
      <label data-sch-once>At<input data-slot="input" type="datetime-local" name="at" value="${x && !every ? local(x.nextRun) : soon}"></label>
      <label data-sch-every>Every (minutes)<input data-slot="input" type="number" name="every" min="1" max="${EVERY_MAX}" step="1" value="${x?.everyMinutes ?? 60}"><span class="quiet">1 to ${EVERY_MAX} (a week). The first goes that long from now.</span></label>
    </fieldset><div class="mf-foot"><p class="err" role="alert"></p><div class="btns"><button type="button" data-slot="button" data-variant="ghost" data-size="sm" data-sch-cancel>Cancel</button><button data-slot="button" data-size="sm">${x ? 'Save' : 'Schedule'}</button></div></div></form>`;
    const f = dlg.querySelector('form'), el = n => f.elements[n], err = f.querySelector('.err'), all = f.querySelector('.mf-all');
    const sync = () => { const e = el('mode').value === 'every'; f.querySelector('[data-sch-once]').hidden = e; f.querySelector('[data-sch-every]').hidden = !e; };
    f.oninput = f.onchange = () => { err.textContent = ''; sync(); }; sync();
    f.querySelector('[data-sch-cancel]').onclick = () => dlg.close();
    f.onsubmit = async e => {
      e.preventDefault(); if (shut) return;
      const text = el('text').value.trim(), rep = el('mode').value === 'every', n = Number(el('every').value), at = new Date(el('at').value);
      const no = !text ? 'Write the prompt it sends.' : rep ? (!Number.isInteger(n) || n < 1 || n > EVERY_MAX ? `Every: whole minutes, 1 to ${EVERY_MAX}.` : null)
        : !el('at').value || !(at > Date.now()) ? 'Pick a time still to come.' : null;
      if (no) { err.textContent = no; return; }
      // A repeat edited from once (or back) is a new one: the daemon keeps a schedule's every unless told, so it is said here.
      const schedule = { ...(x && { id: x.id }), text, ...(rep ? { every: n, ...(x && !every && { at: new Date(Date.now() + n * 60000).toISOString() }) } : { at: at.toISOString(), ...(x && every && { every: null }) }) };
      all.disabled = true; shut = dlg;
      const r = await call('saveSchedule', { id: s.id, schedule }).finally(() => { all.disabled = false; shut = null; });
      if (r.status === 200) { dlg.close(); refresh(s); return; }
      err.textContent = `Not saved: ${r.body?.detail ?? r.body?.error ?? r.status}.`;
    };
    dlg.showModal(); el('text').focus();
  }
  return { section, wire, edit, refresh };
}
