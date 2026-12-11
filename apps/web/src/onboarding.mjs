import { PROTECT_AFTER } from '../../../packages/protocol/index.mjs';
// What Mission is called on screen, the one place that says it. With Bento on (bento), which is to replace it, Mission says
// Bento; its own focus mode says Bento list, as Bento's board sits beside it (isMode). short: the one word the rail and the
// phone's tab have room for. Only the words change: the mission key, ids and files keep their names.
export const missionName = (bento, isMode = false, short = false) => bento ? (isMode ? 'Bento list' : 'Bento') : short ? 'Mission' : 'Mission Control';
// With Bento on, words that name Mission name Bento instead: Maintenance's rows, in Settings and in Ctrl K alike.
export const named = (text, bento) => bento ? text.replace(/Mission( Control)?/g, missionName(true)) : text;
// The onboarding card on an empty Mission (M4, threat model row 72) and the space picker (row 71), drawn the same on the desktop
// and the phone. esc is the caller's escaper. Every word is P9's own; template names, titles, space names and the agents' names
// (CAT-1h: agents, [{ id, name }], one build button each; the phone gives none) come from the daemon.
// bento: Bento is on, so the card says Bento (missionName).
// protect: File protection is on, so an agent cannot write the space yet: say so, with a button to that setting.
export function onboardCard({ templates = /** @type {any[]} */ ([]), spaces = [], current = null, protect = false, agents = [{ id: 'claude', name: 'Claude' }, { id: 'codex', name: 'Codex' }], bento = false }, esc) {
  const name = esc(missionName(bento));
  return '<section class="onboard" data-onboard aria-labelledby="onboardTitle">'
    + `<h3 id="onboardTitle">Build your ${name}</h3>`
    + `<p>${name} is your control room: buttons that run your scripts, live numbers, log views, notes and links, in sections you choose. It is empty for now.</p>`
    + '<p class="muted">Have an agent build it with you, or start from a template and fill it in. You can change all of it later.</p>'
    + '<div class="onboard-go">'
    + agents.map((a, i) => `<button type="button" data-slot="button" data-variant="${i ? 'outline' : 'default'}" data-build="${esc(a.id)}">Have ${esc(a.name)} build it</button>`).join('')
    + '<button type="button" data-slot="button" data-variant="outline" data-yourself>Build it yourself</button></div>'
    + (protect ? '<div class="onboard-protect" data-onboard-protect><p>' + PROTECT_WORDS[0] + '</p>'
      + '<button type="button" data-slot="button" data-variant="outline" data-size="sm" data-open-protect>Open File protection</button>'
      + '<p class="muted">' + PROTECT_WORDS[1] + '</p></div>' : '')
    + (templates.length ? '<h4>Or start from a template</h4><div class="onboard-tpls">' + templates.map((t) => `<button type="button" class="onboard-tpl" data-template="${esc(t.name)}">`
      + `<b>${esc(t.title)}</b><span>${esc(t.about || (t.user ? 'Your template' : ''))}</span></button>`).join('') + '</div>' : '')
    + spacePicker(spaces, current, esc, bento)
    + '<p class="muted" data-onboard-note role="status"></p></section>';
}
// The second line is the shipped guide's too (templates/guide.mjs): both read it from packages/protocol (CAT-2).
export const PROTECT_WORDS = ['File protection is on. Claude or Codex can write your space only while it is off.', PROTECT_AFTER];
// Main and each scratch space there is; shown only once a scratch space exists.
export const spacePicker = (spaces, current, esc, bento = false) => (spaces.length || current
  ? '<label class="space-pick" data-space-picker><span>Space</span><select data-slot="select" data-space-pick aria-label="Space ' + missionName(bento, false, true) + ' shows">'
    + `<option value=""${current ? '' : ' selected'}>Main</option>` + spaces.map((name) => `<option value="${esc(name)}"${name === current ? ' selected' : ''}>${esc(name)}</option>`).join('')
    + '</select></label>'
  : '');
// What a template click answered, in words.
export const templateWords = (status, body) => (status === 201 ? 'Template added. Rename and fill its sections.'
  : body?.error === 'space-not-empty' ? 'Your space has sections already, so P9 adds no template to it.'
    : 'Template not added (' + (body?.error || status) + ').');
// A template click shows what the template holds; only Choose template or a build writes (finding 4). MC-17: agents ([{ id, name }],
// none on the phone) each get a build that starts from this template.
export const previewCard = (t, esc, agents = []) => `<section class="onboard" data-preview aria-labelledby="previewTitle"><h3 id="previewTitle">${esc(t.title)}</h3><p class="muted">${esc(t.about)}</p>`
  + (t.sections?.length ? '<h4>Its sections</h4><div class="onboard-tpls">' + t.sections.map(s => `<div class="onboard-tpl"><b>${esc((s.icon ? s.icon + ' ' : '') + s.title)}</b><span>${esc(s.text || '')}</span></div>`).join('') + '</div>'
    : '<p class="muted">No sections yet: an empty space to fill in.</p>')
  + '<div class="onboard-go">' + agents.map((a) => `<button type="button" data-slot="button" data-variant="default" data-build="${esc(a.id)}" data-from="${esc(t.name)}">Have ${esc(a.name)} build from it</button>`).join('')
  + `<button type="button" data-slot="button" data-variant="${agents.length ? 'outline' : 'default'}" data-choose="${esc(t.name)}">Choose template</button>`
  + '<button type="button" data-slot="button" data-variant="outline" data-preview-back>Back to wizard</button></div><p class="muted" data-onboard-note role="status"></p></section>';
// A space name nobody has yet: base, then base-2, base-3, ... So Choose and + Add never write into a space that exists.
export const freeName = (base, taken) => { let name = base; for (let i = 2; taken.includes(name); i++) name = base + '-' + i; return name; };
