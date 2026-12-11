import './phone-errors';  // O128: first, so it hears errors from everything after it
import { morph } from './morph.mjs'; // O152's patch-in-place writer: the open Plan sheet follows updates, keeping scroll and focus (O311)
import type { EditorView } from 'codemirror';
import { pathAsk, pastedFiles, quoted, quoteFate, quoteNow, limitLines, profileLines, paceRow, planWindows, esc, FILE_IMAGE, fileImageError, fileImageSrc, sprintTimes, md, mdReply, agentWarning, warnHtml, copy, copyCode, imgSrc, toolImages, agentImgs, chatFailed, modes, LOOSE, ageOf, exitTag, mergeRun, stopSaid } from './helpers.mjs';
import { attachFull, readAttachment, attachBody } from './attach.mjs';
import { pinned, applyCard, isReport, openReport, reportKey, SHUT, planNow } from './pinned.mjs'; import { loadPhoneProjects, phoneSections, projectName, projectActive, sprintAsk, askText, askingChat } from './phone-projects.mjs';
import { artifactView, chipArtifact, mountCard, noteKind } from './artifact.mjs';
import { svg as desktopIcons } from './helpers.mjs'; import { shotWatcher } from './shots.mjs';
import { codeColoursVersion, onCodeColours } from './code-colours.mjs';
import { pathLinks, askAgain, pathsVersion } from './chat-paths.mjs';
import { MAINTENANCE } from './maintenance.mjs';
import { SECURITY, warnsLoose, setWarnsLoose, setStarts, unrestricted, fillAgents, freeLocked, modesKnown, modesNote, changeFree, sentMode } from './security.mjs';
import { missionKeys, missionShown, missionValue } from './mission-files.mjs';
import { tileHtml, linkHtml, tileAnswer, quickNotePath, quickNoteHtml, quickNoteWords } from './data-tiles.mjs';
import { checklistHtml, checklistAction, checklistAnswer } from './checklist.mjs';
import { onboardCard, spacePicker, templateWords, previewCard, freeName, missionName } from './onboarding.mjs';
import { FILE_PROTECTION_RISK, partOrder, WIDGETS } from '../../../packages/protocol/index.mjs';
import { DUWOP } from './theme-picker';
import { onLookChange } from './lib/theme';
import { pressHold } from './press-hold.mjs';
// The Usage tab's switch to the new Chat screen: while it is on, this page opens /next/, whose Back turns it off.
// A "Continue on phone" link (#chat=) still opens its chat here.
if (localStorage.getItem('p9-next-chat') === '1' && !location.hash) location.replace('/next/');
import { csrfToken } from './csrf.mjs';

type Json = Record<string, unknown>;
type Usage = { state: 'recorded' | 'stale' | 'unavailable'; updatedAt: number | null; samples: number; discarded: number; tokens?: string; totals: { inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number }; contexts: { conversation: string; provider: string; used: number; size: number }[]; limits?: Record<string, Limits | null> & { signedOut?: string[] }; profiles?: { id: string; name: string; inputTokens: number; outputTokens: number; cachedTokens: number; costUsd: number; turns: number }[]; telemetryTab?: boolean };
type Window = { usedPercent: number; resetsAt: number | null; windowMins?: number };
type Limits = { fiveHour: Window | null; sevenDay: Window | null; models?: (Window & { name: string })[]; asOf: number };
// The events that end a turn's open asks: the server's ENDS (chat.mjs). Fold and asking read this list; the drawn cards' settle branches match it.
const ASK_ENDS = ['turn-end', 'interrupted', 'exited', 'stopped', 'closed', 'error'];
const one = <T extends Element>(selector: string) => document.querySelector<T>(selector)!;
const when = (ms: unknown) => new Date(Number(ms)).toLocaleString([], { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' });
const escape = (value: unknown) => String(value ?? '').replace(/[&<>"']/g, (char) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[char]!);
// L1, O61: the message in the box is kept in this phone's storage, one per chat (label() runs on every change of it), so
// a reload, a sign-in or opening another chat does not eat it or carry it into the wrong chat. boxFor is the chat whose
// text the box holds now (route() swaps it). ponytail: a deleted chat's draft stays in storage until its text is cleared.
// F4 item 11, O262: the chats whose draft is waiting to be written (setDraft(), keepDraft()); declared here, as label() can run early.
const draftsDirty = new Set<string>();
const drafts = new Map<string, string>((() => {
  try {
    const all = JSON.parse(localStorage.getItem('p9-drafts') ?? '{}'), old = JSON.parse(localStorage.getItem('p9-draft') ?? 'null'); // p9-draft: the one record before O61
    const kept = Object.entries(all && typeof all === 'object' ? all : {}).filter((entry): entry is [string, string] => typeof entry[1] === 'string');
    if (typeof old?.id === 'string' && typeof old.text === 'string' && !kept.some(([id]) => id === old.id)) { draftsDirty.add(old.id); return [...kept, [old.id, old.text] as [string, string]]; }
    return kept;
  } catch { return []; }
})());
let boxFor = '', lastSized: string | null = null, draftTimer: ReturnType<typeof setTimeout> | undefined;
// O262: per chat, the send on its way or with no answer yet (submitFromBox; each in its own key, keepSending); going: on its way
// from this tab now; sendingSig: renderSending's last HTML.
const sending = new Map<string, Sending>(), going = new Set<string>(); let sendingSig = '';
const state = { seen: Number(localStorage.getItem('p9-cursor') ?? 0), cursor: 0, events: [] as Json[], file: null as null | { path: string; hash: string; content: string; root?: string; place?: string; readOnly?: boolean; disk?: { content: string; hash: string } }, conversations: [] as Json[], base: 0, replayed: false, stubs: new Set<string>() };
// F4 item 10: the file editor's code (CodeMirror) loads on the first file opened, or in idle time after the first chat
// screen, as the terminal's does (loadTerm); before, it loaded and was built before the first screen. Until then no file
// is open, so the text is the loaded file's.
let editor: EditorView | null = null, editorLoad: Promise<EditorView> | undefined;
const loadEditor = () => editorLoad ??= import('codemirror').then(({ basicSetup, EditorView }) => editor = new EditorView({ parent: one('#editor'), extensions: [basicSetup, EditorView.lineWrapping, EditorView.updateListener.of((update) => { if (update.docChanged) syncSave(); }),
  EditorView.theme({ '&': { color: '#edf3fb', backgroundColor: '#0d131c' }, '.cm-content': { caretColor: '#6ee7f2' }, '&.cm-focused': { outline: 'none' }, '.cm-gutters': { backgroundColor: '#0d131c', color: '#65758d', border: 'none' } }, { dark: true })] }));
const text = () => editor?.state.doc.toString() ?? state.file?.content ?? '';
const putText = async (content: string) => { const view = await loadEditor(); view.dispatch({ changes: { from: 0, to: view.state.doc.length, insert: content } }); };

// Save is live only once the draft differs from what was loaded (spec §6).
const dirty = () => !!state.file && text() !== state.file.content;
function syncSave() { one<HTMLButtonElement>('#save').disabled = !navigator.onLine || !dirty() || !!state.file?.readOnly; }
function online() {
  const value = navigator.onLine;
  one<HTMLElement>('#stale').hidden = value;
  document.querySelectorAll<HTMLElement>('.sync').forEach((dot) => { dot.dataset.state = value ? 'live' : 'stale'; dot.setAttribute('aria-label', value ? 'Live' : 'Stale'); });
  document.querySelectorAll<HTMLButtonElement>('#save, [data-new], #newTerminal, #stopTerminal').forEach((button) => { button.disabled = !value || (button.id === 'save' && !dirty()); });
  label();
  return value;
}
// ---- Shell (phone spec §1, §4, §7): the pieces every screen shares. c7 lays the other tabs out with these. ----
const svg = (d: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d}</svg>`;
const ICON = { folder: svg('<path d="M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z"/>'), file: svg('<path d="M6 3h8l4 4v14H6z"/>'), refresh: svg('<path d="M20 11a8 8 0 1 0-2.3 5.7M20 5v6h-6"/>'), plus: svg('<path d="M12 5v14M5 12h14"/>'), back: svg('<path d="m15 5-7 7 7 7"/>'), chevron: svg('<path d="m7 10 5 5 5-5"/>'), up: svg('<path d="M12 19V5M5 12l7-7 7 7"/>'),
  stop: svg('<rect x="6" y="6" width="12" height="12" rx="2" fill="currentColor"/>'), down: svg('<path d="M12 5v14M5 12l7 7 7-7"/>') };
type BarAction = { id?: string; label: string; icon: string; attrs?: string };
type BarOptions = { title: string; sub?: string; subId?: string; back?: { label: string; to: string }; acts?: BarAction[] };
// One top bar for every screen: 44 px (plus the safe area), the P9 mark (Back takes its place), the title, the sync dot,
// at most a few icon actions. Callers pass trusted strings; text from the daemon goes through escape() first.
const topBar = (o: BarOptions) => (o.back ? `<button type="button" class="back" data-back="${o.back.to}" aria-label="Back to ${o.back.label}">${ICON.back}${o.back.label}</button>` : '<img class="mark" src="/p9-mark.png" alt="" width="20" height="20">')
  + `<div class="title"><h1>${o.title}</h1>${o.sub !== undefined || o.subId ? `<small${o.subId ? ` id="${o.subId}"` : ''}>${o.sub ?? ''}</small>` : ''}</div><span class="sync" role="img" aria-label="Live"></span>`
  + (o.acts ?? []).map((a) => `<button type="button"${a.id ? ` id="${a.id}"` : ''} aria-label="${a.label}"${a.attrs ? ' ' + a.attrs : ''}>${a.icon}</button>`).join('');
const mountBar = (name: string, o: BarOptions) => { one(`[data-bar="${name}"]`).innerHTML = topBar(o); };
mountBar('chat', chatsBar());
// Terminal (spec §6): the title is the picker, + starts one, ■ stops the open one; #termState is the line under the title.
mountBar('terminal', { title: `<button type="button" id="pickTerminal" class="pick" aria-label="Choose terminal"><span id="termTitle">Terminal</span>${ICON.chevron}</button>`, sub: 'No terminal open', subId: 'termState',
  acts: [{ id: 'newTerminal', label: 'New terminal', icon: ICON.plus }, { id: 'stopTerminal', label: 'Stop terminal', icon: ICON.stop }, { id: 'refreshTerminal', label: 'Refresh', icon: ICON.refresh }] });
one('#termState').setAttribute('role', 'status');
mountBar('mission', { title: 'Mission', acts: [{ id: 'refreshMission', label: 'Refresh', icon: ICON.refresh }] });
mountBar('usage', { title: 'Usage', subId: 'usageWhen', sub: '', acts: [{ id: 'refreshUsage', label: 'Refresh', icon: ICON.refresh }] });
one('#useNext').addEventListener('click', () => { localStorage.setItem('p9-next-chat', '1'); location.replace('/next/'); });
// Files: one bar for the folder list and for an open file (the CSS shows one set), so #fileState, #up and #closeFile stay single elements.
one('[data-bar="files"]').innerHTML = `<button type="button" id="up" class="back" aria-label="Up one folder" disabled>${ICON.back}</button><button type="button" id="closeFile" class="back" aria-label="Back">${ICON.back}</button>`
  + '<div class="title"><h1><span id="dirPath">Workspace</span><span id="openPath"></span></h1><small id="fileState">Not loaded</small></div><span class="sync" role="img" aria-label="Live"></span>'
  + `<button type="button" id="pickFolder" aria-label="Change folder">${ICON.folder}</button><button type="button" id="save" disabled>Save</button><button type="button" id="moreFile" aria-label="More">${svg('<circle cx="5" cy="12" r="1.6" fill="currentColor"/><circle cx="12" cy="12" r="1.6" fill="currentColor"/><circle cx="19" cy="12" r="1.6" fill="currentColor"/>')}</button>`;
// The hairline under a top bar shows only once its screen has scrolled.
one('main').addEventListener('scroll', (event) => { const box = event.target as HTMLElement; box.closest('section')?.querySelector(':scope > .bar')?.classList.toggle('ruled', box.scrollTop > 0); }, true);
// Bottom sheet: one shared <dialog>. Fill the body with .opt rows (or anything); a tap on the backdrop closes it.
const sheet = one<HTMLDialogElement>('#sheet');
let artSending: string | null = null, artEntries: string[][] = []; // item 19 (the artifact functions at the end of this file)
// K10: the Mode sheet borrows #more; a sheet opened over it would wipe them with its HTML, so they go home first.
// O210 fix1: every open and close of the sheet is a new generation; a late reply for an older one (openProject) is dropped.
let sheetGen = 0;
let pinGen = -1, pinChat = ''; // O311: the sheetGen and chat of the Plan and pinned sheet the chip opened (another sheet, or a close, moves sheetGen on)
function openSheet(title: string, html: string) { sheetGen++; const more = one('#more'); if (!one('#modeHome').contains(more)) one('#modeHome').append(more); one('#sheetTitle').textContent = title; one('#sheetBody').innerHTML = html; if (!sheet.open) sheet.showModal(); }
sheet.addEventListener('click', (event) => { if (event.target === sheet) sheet.close(); });
sheet.addEventListener('close', () => { sheetGen++; sheet.classList.remove('full'); }); // a full-screen sheet never leaks into the next openSheet() (New chat, Theme, Settings)
addEventListener('p9-sheet', (event) => { const { title, html, full } = (event as CustomEvent).detail; sheet.classList.toggle('full', full === true); openSheet(String(title), String(html)); }); // ponytail: the one door into the sheet for code outside this file and for its test; callers pass trusted HTML
// The app is a column the size of the visible viewport: when a keyboard opens, visualViewport shrinks (iOS Safari leaves
// the layout viewport alone and offsets the visual one), the column follows it, and the composer rides the keyboard. The
// tab bar hides while a keyboard is up: the visible height under 75% of the tallest this window has been.
// ponytail: a desktop window dragged much shorter reads as a keyboard too; the phone page never does that.
// P17: iOS zooms the page into a field under 16 px when it takes focus (the editor's text is 14 px, as the preview's);
// maximum-scale stops that, and iOS still lets a pinch zoom.
if (/iP(hone|ad|od)/.test(navigator.userAgent)) { const viewport = one<HTMLMetaElement>('meta[name="viewport"]'); viewport.content += ', maximum-scale=1'; }
let tallest = innerHeight;
function fit() {
  const vv = window.visualViewport, height = vv?.height ?? innerHeight;
  tallest = Math.max(tallest, innerHeight);
  document.documentElement.style.setProperty('--vvh', height + 'px');
  document.documentElement.style.setProperty('--vvtop', (vv?.offsetTop ?? 0) + 'px');
  document.body.classList.toggle('kbd', height < tallest * 0.75);
}
window.visualViewport?.addEventListener('resize', fit); window.visualViewport?.addEventListener('scroll', fit); addEventListener('resize', fit); addEventListener('orientationchange', () => { tallest = 0; fit(); });
fit();
// L1: sign-in is the one place this page is thrown away, so what is unsent goes to storage first (the draft: label()) and
// the chat is named in the address, which the login page hands back (an exact #chat=<uuid>).
// P2: the file editor's unsaved text goes too (p9-file-draft, put back by keptFile() after the login), and so do Mission
// answers and the new idea not sent yet (p9-mission-draft, put back by keptMission()); the login page is told why it is
// shown (p9-ended), so a session that ended says so instead of a bare passkey page.
function toLogin() {
  forgetMission(); localStorage.removeItem('p9-csrf'); keepDraft();
  try {
    if (dirty()) localStorage.setItem('p9-file-draft', JSON.stringify({ ...state.file, disk: undefined, text: text() }));
    holdTyped(); if (Object.keys(typed.answers).length || typed.idea) localStorage.setItem('p9-mission-draft', JSON.stringify(typed));
    sessionStorage.setItem('p9-ended', '1');
  } catch {}
  location.replace('/login' + (openId ? '#chat=' + encodeURIComponent(openId) : ''));
}
// CAT-1f: each agent's name, from GET /agents once it answers; until then the two built in. Its modes are the answer's alone
// (fillAgents, CAT-2).
const names: Record<string, string> = { claude: 'Claude', codex: 'Codex' }, agentName = (a: string) => names[a] || a;
// #547 review: an answer is checked before it replaces anything, so a malformed one keeps the names and modes there are,
// and an older answer that lands after a newer one was applied is dropped. Every call reads (round 6: Settings opened again
// must not wait on a read that hangs); each never rejects and has a deadline (#547 review 2). It answers true once a
// catalog is applied (this one or a newer), false on a timeout, a failed read or a rejected answer (#547 review 4).
type Agent = { id: string; name?: string; short?: string; modes?: { name: string }[] };
const agentsOk = (agents: unknown): agents is Agent[] => Array.isArray(agents) && agents.every((a: Json | null) => !!a && typeof a.id === 'string'
  && (a.modes === undefined || (Array.isArray(a.modes) && a.modes.every((m: Json | null) => !!m && typeof m.name === 'string'))));
let agentsAsked = 0, agentsApplied = 0;
const loadAgents = (): Promise<boolean> => { const seq = ++agentsAsked;
  return request('/agents', deadline(20000)).then(({ agents }) => { if (!agentsOk(agents)) return false; if (seq < agentsApplied) return true;
    agentsApplied = seq; fillAgents(agents); for (const k in names) delete names[k]; for (const a of agents) names[a.id] = a.short || a.name || a.id;
    try { if (usageData) usageLines(usageData); } catch { /* the next Usage read draws it */ } // its plan cards are named from these (USE-1): drawn again from the last read, not read again
    return true; }).catch(() => false); };
// A deadline for a read, kept by a timer (AbortSignal.timeout is missing in older browsers).
const deadline = (ms: number) => { const stop = new AbortController(); setTimeout(() => stop.abort(), ms); return stop.signal; };
async function request(path: string, signal?: AbortSignal) {
  const response = await fetch(path, { cache: 'no-store', signal });
  if (response.status === 401) toLogin();
  const body = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(String(body.error ?? response.status)), { body, status: response.status });
  return body;
}
// One ID per action, kept until the daemon answers it: another action in between must not cost a lost one its ID,
// or its retry runs it twice (release r2 R2-5).
type Pending = { id: string; used?: boolean };
function keepPending(key: string, value?: Pending) {
  let all: Record<string, Pending> = {};
  try { const parsed = JSON.parse(localStorage.getItem('p9-pending') ?? '{}'); if (parsed && typeof parsed === 'object' && !('key' in parsed)) all = parsed; } catch {}
  if (value) all[key] = value; else delete all[key];
  localStorage.setItem('p9-pending', JSON.stringify(all));
  return all;
}
const opKey = async (path: string, raw: string) => path + '\n' + (raw.length > 2000 ? 'sha256:' + [...new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(raw)))].map((byte) => byte.toString(16).padStart(2, '0')).join('') : raw);
async function mutate(path: string, body: Json, deadline = 0, op = '') {
  if (!online()) throw new Error('offline');
  // O62: a long body (a message with photos, megabytes) is named by its digest. As the name itself it overflowed this
  // phone's storage, and the send failed before it left, with nothing said.
  const raw = JSON.stringify(body), key = await opKey(path, raw);
  // op: the caller keeps the ID itself (a queued message's qid, stored with it), so a resend after a reload is the same operation.
  const stored = op ? undefined : keepPending('')[key];
  const pending: Pending = op ? { id: op } : stored && !stored.used ? stored : { id: crypto.randomUUID() };
  if (!op) keepPending(key, pending);
  const relogin = () => {
    if (!op) keepPending(key, { ...pending, used: true });
    toLogin();
    return new Error('login-required');
  };
  // A reopened app keeps its cookie and, for the session's 12 hours, its CSRF token (csrfToken); with neither, log in again for a fresh one.
  const csrf = csrfToken();
  if (!csrf) throw relogin();
  // A deadline (the sends: round 2 review) ends a request that is open but never answers, so the composer is not shut for good.
  // The ID stays kept, so the retry is the same operation and the daemon replays a send that did arrive instead of running it twice.
  const stop = new AbortController(), timer = deadline ? setTimeout(() => stop.abort(), deadline) : 0;
  let response: Response, result: Json;
  try {
    response = await fetch(path, { method: path === '/files' ? 'PUT' : 'POST', headers: { 'content-type': 'application/json', 'x-p9-csrf': csrf, 'x-p9-op': pending.id }, body: raw, signal: stop.signal });
    // Only an unreadable body (not JSON) is an empty answer; an abort or a network failure while reading it is not an answer at all (round 3 review).
    result = await response.json().catch((error) => { if (error instanceof SyntaxError) return {}; throw error; });
  } catch (error) { throw stop.signal.aborted ? new Error('timeout') : error; }
  finally { clearTimeout(timer); }
  if (response.status === 401) throw relogin();
  // Any answer, 503 included, is final for this ID (the daemon replays it); only a lost request keeps it for the retry (R1-7).
  // 'outcome-unknown' is the daemon still running the first try of this ID: not an answer, so the ID stays for the next retry.
  // A 5xx with no error of its own (a proxy's bad gateway, an HTML page) is not the daemon's answer either: the request
  // may still have run, so the ID stays and a retry replays it instead of making a second chat.
  const daemon = response.status < 500 || typeof result.error === 'string';
  if (!op && daemon && result.error !== 'outcome-unknown') keepPending(key);
  return { status: response.status, body: result };
}
let openId = ''; // the chat on the chat screen; '' is the Chats list
// When the composer's button last turned from Send into Stop: a tap within STOP_GUARD ms of that was meant for Send.
let stopSince = 0; const STOP_GUARD = 700; const STOP_AGAIN = 'Tap Stop again to stop this turn.';
// O269: an automatic read waits while the page is hidden or offline, as the live poll does; a chat's, while Chat is not on screen.
const awake = (view?: string) => !document.hidden && navigator.onLine && (!view || document.body.dataset.view === view);
// #618 CI: a link to a chat not listed yet (made a moment ago elsewhere) waits, and opens when the list next has it. show()
// drops it, so a screen the owner went to meanwhile is not taken from them; route() does not call show(), so route('') keeps it.
let linkWaits = '';
function show(view: string) {
  linkWaits = ''; // #619 r2: any screen change (the nav, Mission's Open tmux, a file) drops a link still waiting for its chat
  document.body.dataset.view = view;
  document.body.classList.toggle('inchat', view === 'chat' && !!openId);
  document.querySelectorAll<HTMLElement>('section[data-view]').forEach((section) => { section.hidden = section.dataset.view !== view; });
  document.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((button) => button.setAttribute('aria-current', button.dataset.nav === view ? 'page' : 'false'));
  if (view === 'mission') { if (!missionDrawn && lastMission) void loadMission(true); void loadMission(); }
  if (view === 'usage') { UH.tab = 'limits'; if (UH.limits) drawUsage(); void loadUsage(); } // opens on Limits, as the desktop's window does
  if (view === 'files' && !state.file) void loadFolder();
  if (view === 'terminal' && !term.open) void loadTerminals();
}
document.querySelectorAll<HTMLButtonElement>('[data-nav]').forEach((button) => { button.onclick = () => show(button.dataset.nav!); });

// One load at a time, in order: the page's first load, still reading when New is tapped, must not refill the picker
// after the newer one with a list from before the new chat (it put the old chat back, and its mode with it).
let loads = Promise.resolve();
const loadChat = () => loads = loads.then(readChat);
// O269: one failed read (a busy host) left "Chat is unavailable." until a reload. It says why and reads again, 2 s doubling to 30 s.
let retryChat = 0, retryWait = 0;
async function readChat() {
  clearTimeout(retryChat);
  try {
    // O267b: GET /agents is not waited for (a hung read held the list); once it lands after the list is drawn, it draws again
    // with the agents' names and modes. The Mode list is drawn again too (picksFor changed), as the same chat's, so the pick
    // on it (a new chat's start pick, already drawn) stays (#547 review).
    let drawn = false; void loadAgents().then((applied) => { if (drawn && applied) { if (picksFor) picksFor += ':agents'; fillPicker(); render(); } });
    const [list] = await Promise.all([request('/chat?lists=fresh'), loadPhoneProjects(request)]); state.conversations = list.conversations ?? []; agentLists = list.lists ?? agentLists;
    await fetchEvents(); // the first read relists (PH3), so the picker is filled after it
    fillPicker();
    // A cold link whose chat misses this first list waits for a later one, as a changed link does (hashchange).
    if (!linked && applyLink()) { linked = true; route(one<HTMLSelectElement>('#conversation').value); }
    else { if (!linked) { linked = true; linkWaits = new URLSearchParams(location.hash.slice(1)).get('chat') ?? ''; } render(); }
    drawn = true; retryWait = 0;
  } catch (error) {
    const out = (error as { status?: number })?.status === 401; // signed out: the login page takes over, nothing is tried again
    one('#events').innerHTML = one('#chatList').innerHTML = `<div class="empty">Chat is unavailable (${escape((error as Error)?.message || 'no answer')}).${out ? '' : ' Trying again…'}</div>`;
    listSig = ''; // the list drawn after this error replaces it even when its chats did not change
    if (out) return;
    retryWait = Math.min(retryWait * 2 || 2000, 30000);
    retryChat = window.setTimeout(function again() { if (awake()) void loadChat(); else retryChat = window.setTimeout(again, 2000); }, retryWait);
  }
}
// Most recently used first, in the daemon's order: the open chats, then History, the stopped ones a
// message was sent in, as on the desktop. Labelled with when it started and its state, so two "Claude" chats are told
// apart. The chat shown stays picked.
function fillPicker() {
  const select = one<HTMLSelectElement>('#conversation'), was = select.value, kept = [...select.options].find((option) => option.value === openId);
  const option = (item: Json) => `<option value="${escape(item.id)}">${escape(`${item.title || item.provider} · ${when(item.created)} · ${item.state}`)}</option>`;
  const group = (label: string, items: Json[]) => items.length ? `<optgroup label="${label}">${items.map(option).join('')}</optgroup>` : '';
  select.innerHTML = group('Open', state.conversations.filter(isOpen)) + group('History', state.conversations.filter((item) => !isOpen(item) && item.sent))
    || '<option value="">No conversations yet</option>';
  // An open chat stays picked even when it left the list (stopped before its first message, or closed): the select's
  // fallback to its first (newest) option sent that chat's composer to another chat. On the list the newest is the default.
  if (openId) pickOpen(select, kept);
  else if ([...select.options].some((option) => option.value === was)) select.value = was;
  if (linkWaits && [...select.options].some((option) => option.value === linkWaits)) { const id = linkWaits;
    // Still waiting when it runs (a screen change or a pick drops it), and the hash may have moved on.
    setTimeout(() => { if (linkWaits !== id || new URLSearchParams(location.hash.slice(1)).get('chat') !== id || !applyLink()) return; show('chat'); route(id); }); }
}
// O21: the open chat is always picked. A list without it (it reads moving, a refresh caught it between states, or a new
// chat opened before the list has it) keeps its option as it read last, or 'This chat': set to a missing value, a select reads ''.
function pickOpen(select: HTMLSelectElement, kept?: HTMLOptionElement) {
  if (![...select.options].some((option) => option.value === openId)) select.prepend(kept ?? new Option('This chat', openId));
  select.value = openId;
}
// PH1: "Continue on phone" on the desktop opens /phone#chat=<id>; that chat is shown (once on load, and again when the
// link changes on an open page).
let linked = false;
function applyLink() {
  const id = new URLSearchParams(location.hash.slice(1)).get('chat'), select = one<HTMLSelectElement>('#conversation');
  if (!id || ![...select.options].some((option) => option.value === id)) return false;
  select.value = id;
  return true;
}
addEventListener('hashchange', () => { linkWaits = ''; if (applyLink()) { show('chat'); route(one<HTMLSelectElement>('#conversation').value); } else { if (openId) route(''); linkWaits = new URLSearchParams(location.hash.slice(1)).get('chat') ?? ''; } });
// Reads every event after state.cursor into state.events (the daemon pages 500 at a time); wait > 0 long-polls for the
// first. `extra` narrows it to some chats (the first read, PH3). The page holds what it has read, so a reload or a second
// visit shows each chat in full.
// F4 item 9: the same events, per chat, in cursor order, so a reader of one chat walks that chat's events only.
// pull() appends; take() can put older events before held ones, so it rebuilds the lists of the chats it read.
const byChat = new Map<string, Json[]>(), NONE: Json[] = [];
const eventsOf = (id: string) => byChat.get(id) ?? NONE;
function keepEvent(event: Json) {
  state.events.push(event);
  const id = String(event.conversation), list = byChat.get(id); if (list) list.push(event); else byChat.set(id, [event]);
}
// A reading of one chat's events, kept until they change (its list is replaced, or grows).
function perChat<T>(read: (events: Json[], id: string) => T) {
  const kept = new Map<string, { list: Json[]; n: number; value: T }>();
  return (id: string) => {
    const list = eventsOf(id), was = kept.get(id);
    if (was && was.list === list && was.n === list.length) return was.value;
    const value = read(list, id); kept.set(id, { list, n: list.length, value }); return value;
  };
}
// O251: true when a live read (live) came back full, so this phone fell behind (a sleep, a dropped link); the caller reads the
// current state again (behind, below) instead of every page of the gap.
// jumps counts them: a read sent before one began answers from the old cursor and is dropped, or it would fill the
// cleared transcript with the old page and leave a hole below the new tail.
let jumps = 0;
async function pull(extra: string, wait = 0, live = false): Promise<boolean> {
  let batch: Json[];
  do {
    const sent = jumps, result = await request('/chat/events?shots=1&after=' + state.cursor + '&wait=' + wait + extra); wait = 0;
    if (sent !== jumps) return false;
    // P9 near its memory cap (server memory-guard.mjs): the feed carries its notice; the banner shows it until it clears.
    const memory = one<HTMLElement>('#memory'); memory.hidden = !result.memory; memory.textContent = String((result.memory as Json | undefined)?.txt ?? '');
    batch = result.events as Json[] ?? [];
    if (live && batch.length === 500) return true;
    // The live loop and a refresh can overlap; an event already held is skipped.
    for (const event of batch) if (Number(event.cursor) > state.cursor) { keepEvent(event); state.cursor = Number(event.cursor); }
    // A narrowed read reports how far it scanned, matching or not.
    if (extra && batch.length < 500) state.cursor = Math.max(state.cursor, Number(result.cursor));
  } while (batch.length === 500);
  return false;
}
// A saved cursor whose next events were pruned is a gap; a first visit (nothing saved) is not.
const gapAfter = (next?: Json) => { if (state.seen > 0 && next && Number(next.cursor) > state.seen + 1) one<HTMLElement>('#gap').hidden = false; };
// PH3, then phone open speed (item 3): the first read takes the newest events of one chat only, the one last shown (or
// the most recently used open chat). Every other chat is a stub whose events load when it is opened (history()); the
// list shows its state from GET /chat (state, waiting). Before, every open chat's newest events came first (300 KB on
// six chats, two seconds on 3G). The long poll still reads every chat's new events after this, so the list keeps up.
async function replay() {
  const open = state.conversations.filter(isOpen).map((item) => String(item.id)), last = localStorage.getItem('p9-last-chat') ?? '';
  const ids = open.includes(last) ? [last] : open.slice(0, 1);
  let scoped = true;
  for (;;) {
    // P20: a chat that is not stopped starts with its newest blocks only; Load earlier reads the ones before.
    try { if (!scoped) await pull(''); else { const result = await request('/chat/events?shots=1&after=0&tail=' + TAIL + '&only=' + ids.map(encodeURIComponent).join(',')); take(result, ids); state.cursor = Math.max(state.cursor, Number(result.cursor)); } break; }
    // A listed ID the daemon will not take (only a seeded test ledger has one) replays everything, as before.
    catch (error) { if (!scoped || (error as Error).message !== 'request-refused') throw error; scoped = false; }
  }
  if (!scoped) return gapAfter(state.events.find((event) => Number(event.cursor) > state.seen));
  // The narrowed events skip the other chats', so a gap is looked for in the whole feed: its first event after the saved cursor.
  if (state.seen > 0) gapAfter(((await request('/chat/events?shots=1&after=' + state.seen + '&wait=0')).events as Json[] | undefined)?.[0]);
  // Listed again after the read: a chat made meanwhile has events below base this read did not take, so it is a stub too.
  state.base = state.cursor;
  const relisted = await request('/chat'); state.conversations = relisted.conversations ?? []; agentLists = relisted.lists ?? agentLists; // MC-16: a Settings default changed meanwhile
  state.stubs = new Set(state.conversations.map((item) => String(item.id)).filter((id) => !ids.includes(id)));
}
let jumping: Promise<void> | null = null; // O251: a jump under way; a read asked for meanwhile waits for it
async function fetchEvents(wait = 0) {
  if (jumping) return jumping;
  if (!state.replayed) { await replay(); state.replayed = true; }
  else {
    // O251: a full live page means this phone fell behind (jump, above).
    if (await pull('', wait, true)) await (jumping ||= jump().finally(() => { jumping = null; }));
    else if (jumping) return jumping; // this read was dropped (pull): the jump sets the cursor it saves
    else gapAfter(state.events.find((event) => Number(event.cursor) > state.seen));
    // P18: a Stop hands back the messages still held for its turn (as the desktop does): they go back in the box. So do
    // those of a start the chat's close, Stop or exit ended before its turn (stopped, #540 review 15).
    // #540 review 16: the user's own only; one another chat or P9 sent (from) is not put in the user's box.
    for (const event of state.events) if (Number(event.cursor) > state.seen && event.type === 'unheld' && ['cancelled', 'stopped'].includes(String((event.data as Json)?.why)) && !(event.data as Json).from)
      putBack(String(event.conversation), String((event.data as Json).text)); // O61: into its own chat's text, open or not
  }
  state.seen = state.cursor; localStorage.setItem('p9-cursor', String(state.cursor));
}
// O251: behind, the held events go and the first read runs again: the shown chat's newest blocks, the others stubs. The
// gap's ends are not played one by one; the list's states say which chats moved. No stub starts a load from here
// (history() reads only stubs) and one still in flight ends first: either would read up to the old base and clear the new
// stub. A read that fails puts the old state back, so the next one finds the same full page and jumps again.
async function jump() {
  jumps++;
  const stubs = state.stubs, flying = [...loading];
  state.stubs = new Set();
  // A load that ended here took its chat's events and is no stub any more; the old state is kept from after the wait.
  const ends = await Promise.allSettled(flying.map(([, p]) => p));
  flying.forEach(([id], i) => { if (ends[i].status === 'fulfilled') stubs.delete(id); });
  const old = { events: state.events, cursor: state.cursor, base: state.base, stubs, byChat: new Map(byChat), older: new Map(older) };
  state.events = []; byChat.clear(); older.clear(); state.cursor = 0;
  // The replay keeps only the newest blocks, so a chat's last 'folder' event may be gone: its folder is read again (#617 r1),
  // and a read started before the replay is dropped when it answers (#617 r2).
  try { await replay(); phoneFolders.clear(); phoneFoldersLoading.clear(); folderEra += 1; } catch (error) {
    Object.assign(state, { events: old.events, cursor: old.cursor, base: old.base, stubs: old.stubs });
    byChat.clear(); for (const [k, v] of old.byChat) byChat.set(k, v); older.clear(); for (const [k, v] of old.older) older.set(k, v);
    throw error;
  }
}
// P20: a tail read's events go in once each, in cursor order. older holds, per chat, the first cursor read when
// older events were left out; Load earlier reads up to the one before it.
const TAIL = 30, older = new Map<string, number>();
let changedEarlier = ''; // the chat the Load earlier button was last reset for
function take(result: Json, ids: string[]) {
  const held = new Set(state.events.map((event) => Number(event.cursor))), fresh = (result.events as Json[]).filter((event) => !held.has(Number(event.cursor)));
  state.events.push(...fresh);
  state.events.sort((a, b) => Number(a.cursor) - Number(b.cursor));
  const touched = new Set(fresh.map((event) => String(event.conversation)));
  for (const chat of touched) byChat.set(chat, state.events.filter((event) => String(event.conversation) === chat));
  const more = (result.more ?? {}) as Json;
  for (const id of ids) if (typeof more[id] === 'number') older.set(id, more[id] as number); else older.delete(id);
}
// A stub chat's newest events, up to where the first read stopped; live events for it come after, so none repeat.
const loading = new Map<string, Promise<void>>();
// O269: a chat whose history read failed, and when; it reads again after HISTORY_RETRY, only while it is on screen (awake).
const failed = new Map<string, { why: string; at: number; out: boolean }>(), HISTORY_RETRY = 5000;
let retryHistory = 0;
function history(id: string) {
  if (!state.stubs.has(id)) return Promise.resolve();
  if (!loading.has(id)) loading.set(id, (async () => {
    try {
      take(await request('/chat/events?shots=1&after=0&tail=' + TAIL + '&only=' + encodeURIComponent(id) + '&until=' + state.base), [id]);
    } catch (error) { if ((error as Error).message !== 'request-refused') throw error; } // an ID the daemon will not take has no history to show
    state.stubs.delete(id);
  })().then(() => { failed.delete(id); }, (error) => { // O269: one failure state per chat, however often it redraws
    // Signed out (401): the login page takes over, so no retry (out).
    failed.set(id, { why: (error as Error)?.message || 'no answer', at: Date.now(), out: (error as { status?: number })?.status === 401 });
    throw error; // still a failure to its callers: catch-up (jump) keeps a chat whose read failed a stub
  }).finally(() => loading.delete(id)));
  return loading.get(id)!;
}
// One readable block per message: streamed chunks are joined, a tool call keeps its latest status, and bookkeeping
// updates (usage, commands, titles) are left out. Each block is one <article data-kind=…> in #events.
type Block = { kind: string; text: string; at?: string; id?: unknown; status?: string; detail?: string; exit?: string; request?: string; options?: Json[]; closed?: boolean; images?: string[]; files?: string[]; plan?: string; why?: string; input?: string; form?: Json[] | null; sent?: string[]; who?: Json; pinned?: boolean };
// K8: Open lists chats this server runs; one moving or moved to another machine is history here.
function isOpen(item: { state?: unknown }) { return !['stopped', 'moving', 'moved'].includes(String(item.state)); }
type Attached = { mimeType?: string; data: string; name: string; file?: true; id?: string }; // A2 step 1: file marks one that is not a photo; O264: id, given when attached (not sent)
// A2 step 6b: per chat, the quotes waiting above the message box (see openQuote). key: the reply's own (b + its time), which
// finds it again after a redraw.
type Quote = { text: string; comment: string; key: string };
let mark: { key: string } | null = null; // showQuoted
const quotes = new Map<string, Quote[]>();
const attached = new Map<string, Attached[]>(), sentCache = new Map<string, string>(); // P8, below the composer
let sentLanded = 0; // photos fetched into sentCache or shots: the list key counts these, since a landing photo leaves the size as it was
// O249: an agent's picture by its place (shot:<cursor/n>), fetched when it scrolls into view (watchShots).
// The watcher is the desktop's (shots.mjs); shots holds the open chat's pictures (shotsOf): opening another drops the loaded
// ones it does not draw and keeps those still fetching, so going back to a chat uses (or waits for) the fetch it started.
// Keys cannot clash across chats: a place's cursor is the event log's, one for every chat.
let shotWatch: ((id: string, got: Map<string, string | undefined>, list: HTMLElement) => void) | undefined, shotsOf = '';
const shots = new Map<string, string | undefined>();
const shotGot = (src: string) => shots.get(src) || '', shotsIn = (run: Block[]) => run.map((block) => (block.images ?? []).map((src) => shotGot(src) ? 1 : 0).join('')).join('');
// P10: an agent's question answered on the phone, from the daemon's checked form (formSpec in chat.mjs), as the desktop
// answers it. null: a form P9 cannot show faithfully, which can only be declined here. Inputs are named f<i> (f<i>~<j>
// for a multi choice); an empty optional field is left out of the answer.
function questionForm(request: string, fields: Json[] | null) {
  const choice = (name: string, options: [string, string][], required: boolean) => [...(required ? [] : [['', 'No answer'] as [string, string]]), ...options]
    .map(([value, text], j) => `<label class="pick"><input type="radio" name="${name}" value="${escape(value)}"${!required && !j ? ' checked' : ''}${required ? ' required' : ''}> ${escape(text)}</label>`).join('');
  const field = (f: Json, i: number) => {
    const name = 'f' + i, options = (f.options ?? []) as [string, string][], required = f.required === true;
    const input = f.kind === 'choice' ? choice(name, options, required) : f.kind === 'boolean' ? choice(name, [['true', 'Yes'], ['false', 'No']], required)
      : f.kind === 'multi' ? options.map(([value, text], j) => `<label class="pick"><input type="checkbox" name="${name}~${j}" value="${escape(value)}"> ${escape(text)}</label>`).join('')
      : `<input name="${name}" type="${f.kind === 'text' ? 'text' : 'number'}"${f.kind === 'integer' ? ' step="1"' : f.kind === 'number' ? ' step="any"' : ''}${required ? ' required' : ''}${f.min != null ? ` ${f.kind === 'text' ? 'minlength' : 'min'}="${Number(f.min)}"` : ''}${f.max != null ? ` ${f.kind === 'text' ? 'maxlength' : 'max'}="${Number(f.max)}"` : ''}>`;
    return `<fieldset><legend>${escape(f.label)}${required ? ' *' : ''}</legend>${f.hint ? `<small>${escape(f.hint)}</small>` : ''}${input}</fieldset>`;
  };
  return `<form class="question" data-question="${escape(request)}">${fields ? fields.map(field).join('') : '<p class="empty">P9 cannot show this form faithfully. Decline, or answer on the desktop.</p>'}`
    + `<div class="actions start">${fields ? '<button type="submit">Answer</button>' : ''}<button type="button" class="quiet" data-decline>Decline</button></div></form>`;
}
function questionAnswer(form: HTMLFormElement, fields: Json[]) {
  const values = new FormData(form), content: Record<string, unknown> = {};
  fields.forEach((f, i) => {
    const value = f.kind === 'multi' ? ((f.options ?? []) as [string, string][]).filter((_, j) => values.has(`f${i}~${j}`)).map(([v]) => v) : String(values.get('f' + i) ?? '');
    if (!f.required && (value === '' || (Array.isArray(value) && !value.length))) return;
    content[String(f.key)] = f.kind === 'number' || f.kind === 'integer' ? Number(value) : f.kind === 'boolean' ? value === 'true' : value;
  });
  return content;
}
type Entry = { key: string; sig: string; html: () => string };
type Strip = { id?: string; events: { t: string; entries: unknown }[]; cards?: Map<string, unknown> };
const DETAIL_CAP = 2000; // a tool call's expandable detail: the ledger's status and text content, escaped, capped (threat model row 18)
const toolText = (data: Json) => (Array.isArray(data.content) ? data.content as Json[] : []).map((item) => String(((item.content ?? item) as Json | undefined)?.text ?? '')).filter(Boolean).join('\n');
// O145 step 2: a poll that adds events to an open chat folds only those events onto the blocks it already has (its list only
// grows by push; a replaced list is read again from the start). A block a later event changes is replaced by a changed copy,
// never edited in place, so itemsOf can keep a block's signature by the block object itself.
type Folded = { list: Json[]; n: number; seq: number; blocks: Block[]; strip: Strip };
const folded = new Map<string, Folded>();
function build(id: string) {
  const list = eventsOf(id), was = folded.get(id);
  if (was && was.list === list && was.n === list.length) return was;
  const grow = was && was.list === list && was.n < list.length;
  // PH4: the plan and the pinned cards, drawn by the desktop's own strip (pinned.mjs) from the same ledger events.
  const now: Folded = grow ? { ...was, list, n: list.length, blocks: [...was.blocks] } : { list, n: list.length, seq: 0, blocks: [], strip: { events: [] } };
  foldBlocks(now, list.slice(grow ? was.n : 0)); folded.set(id, now); return now;
}
function foldBlocks(now: Folded, events: Json[]) {
  const { blocks, strip } = now;
  const fresh = new WeakSet<Block>(); // made by this fold, not yet handed out: changed in place
  const own = (index: number) => { let block = blocks[index]; if (!fresh.has(block)) { block = blocks[index] = { ...block }; fresh.add(block); } return block; };
  // O63: `at` names a block by the event that began it (its cursor, and which of that event's blocks), so its node in the
  // page is the same one when earlier events are read in above it or the blocks before it regroup.
  let at = '', nth = 0;
  const add = (kind: string, text: unknown, extra: Partial<Block> = {}) => { const block = { kind, text: String(text ?? ''), at: at + '.' + nth++, ...extra }; fresh.add(block); blocks.push(block); };
  // An approval keeps its buttons until it is answered or its turn ends (a daemon restart or Stop drops it unanswered).
  // O65: a tool call still running when its turn ends (a Stop writes no closing update for it) is over too: it stops spinning.
  // One that does go on (a background task) says so with its next update.
  const settle = () => blocks.forEach((block, index) => {
    if (block.request) { block = own(index); block.request = undefined; block.text += ' · not answered'; }
    if (block.kind === 'ask' && !block.closed) own(index).closed = true;
    if (block.kind === 'tool' && (block.status === 'pending' || block.status === 'in_progress')) own(index).status = 'ended'; });
  for (const event of events) {
    at = String(event.cursor ?? 'n' + now.seq); now.seq++; nth = 0;
    const data = (event.data && typeof event.data === 'object' ? event.data : {}) as Json, kind = String(event.type), last = blocks.at(-1);
    // A moved chat's first message also carried P9's note about the folder: shown, so the history has what the agent was told.
    if (kind === 'user' && typeof data.note === 'string') add('note', 'P9 told the agent · ' + data.note.trim());
    if (kind === 'user') add('user', data.text, { sent: (Array.isArray(data.images) ? data.images : []).map((image: Json) => String(image?.hash)).filter((hash: string) => /^[0-9a-f]{64}$/.test(hash)), files: (Array.isArray(data.files) ? data.files : []).map((file: Json) => String(file?.name)), who: sentBy(data) });
    else if (kind === 'note' || kind === 'uncapped') add('user', data.text, { who: sentBy({ ...data, info: true }) }); // another chat's note, waiting for this chat's next message
    else if (kind === 'update') {
      const update = String(data.sessionUpdate), text = (data.content as Json | undefined)?.text ?? '';
      if (update === 'agent_message_chunk' || update === 'agent_thought_chunk') {
        const type = update === 'agent_message_chunk' ? 'agent' : 'think', warn = type === 'agent' && agentWarning(text);
        if (warn) { add('warn', warn); continue; } // the adapter's warning, a notice line above the reply (helpers.mjs)
        if (last?.kind === type) own(blocks.length - 1).text += String(text); else add(type, text);
        // P9: an agent's own image (threat model row 26), checked by the desktop's helper, shows under its text.
        const image = type === 'agent' && imgSrc(data.content); if (image) { const block = own(blocks.length - 1); block.images = [...block.images ?? [], image]; }
      } else if (update === 'plan') strip.events = [{ t: 'plan', entries: (Array.isArray(data.entries) ? data.entries as Json[] : []).map((entry) => [String(entry?.status), String(entry?.content ?? '')]) }];
      else if (update === 'tool_call' && data.toolCallId != null && blocks.some((block) => block.kind === 'tool' && block.id === data.toolCallId)) { /* O266: a call sent again after a compaction keeps its row (chat-view.mjs) */ }
      else if (update === 'tool_call') add('tool', data.title || 'Tool call', { id: data.toolCallId, status: String(data.status || 'pending'), detail: toolText(data).slice(0, DETAIL_CAP), images: toolImages(data.content), plan: artPlan(data) ?? (data.kind === 'switch_mode' ? '' : undefined) });
      else if (update === 'tool_call_update') {
        const index = blocks.findIndex((block) => block.kind === 'tool' && block.id === data.toolCallId);
        if (index >= 0) { const tool = own(index);
          if (typeof data.status === 'string') tool.status = data.status;
          if (typeof data.title === 'string' && data.title) tool.text = data.title;
          const more = toolText(data), piece = (data._meta as Json | undefined)?.['p9/append'] === true;
          // O219: a command's streamed output comes as pieces, each joining the text it follows; other content replaces the
          // text (the ACP rule, as the window reads it), an empty list too. The last 2,000 characters show.
          if (piece) tool.detail = ((tool.detail ?? '') + more).slice(-DETAIL_CAP);
          else if (Array.isArray(data.content)) tool.detail = more.slice(-DETAIL_CAP);
          if (data.content) tool.images = toolImages(data.content);
          const exit = exitTag((data._meta as Json | undefined)?.['p9/exit']); if (exit) tool.exit = exit; // O220: a failed or killed command's exit
          // phone-2: Claude's plan call arrives empty and its plan comes in this update (ledger 409673-409674).
          if (tool.plan !== undefined) tool.plan = artPlan({ ...data, kind: 'switch_mode' }) ?? tool.plan;
        }
      }
    }
    else if (kind === 'card' || kind === 'unpin') {
      applyCard(strip, kind, data);
      // O712: each worker report is also a row in the chat (the desktop's 'report' events), so a closed or older one stays readable.
      if (kind === 'card' && isReport(String(data.id))) add('report', data.text, { id: String(data.id) });
    }
    else if (kind === 'approval') add('approval', (data.toolCall as Json | undefined)?.title || 'Tool call', { request: String(data.request), options: Array.isArray(data.options) ? data.options as Json[] : [], plan: artPlan((data.toolCall ?? {}) as Json), why: data.why ? String(data.why) : undefined, input: data.input ? String(data.input) : undefined });
    else if (kind === 'answered') {
      const index = blocks.findIndex((block) => block.request === data.request), asked = blocks[index], answer = (data.answer ?? {}) as Json, outcome = answer.outcome as Json | undefined;
      if (asked) own(index).request = undefined;
      const question = blocks.findIndex((block) => block.kind === 'ask' && block.id === data.request); if (question >= 0) own(question).closed = true;
      const chosen = asked?.options?.find((option) => option.optionId === outcome?.optionId);
      add('answered', 'You answered · ' + (outcome ? (outcome.outcome === 'selected' ? String(chosen?.name ?? outcome.optionId) : 'Cancelled') : (({ accept: 'Answered', decline: 'Declined' } as Json)[String(answer.action)] ?? 'Cancelled')));
    }
    else if (kind === 'question') add('ask', data.message, { id: data.request, form: ((data.form as Json | null)?.fields as Json[] | undefined) ?? null });
    else if (kind === 'resumed' && Array.isArray(data.restoreNotice) && data.restoreNotice.length) add('note', 'Could not restore ' + data.restoreNotice.join(', '));
    else if (kind === 'turn-end') { settle(); if (data.stopReason !== 'end_turn') add('note', stopSaid(data, ' · ')); }
    // A failed turn (an error, no turn-end) or a closed session ends its open asks too, as the server's ENDS counts them.
    else if (kind === 'error') { settle(); add('error', data.message); }
    else if (kind === 'closed') settle();
    else if (kind === 'auto-allowed') add('note', 'P9 answered Yes · ' + (data.by === 'bypass' ? 'Bypass permissions' : "a read in this project's files") + ' · ' + ((data.toolCall as Json | undefined)?.title || 'a tool call'));
    else if (kind === 'steer-lost') add('note', 'This message may not have reached the agent · ' + data.text);
    // #540 review 16, as the window: a held message handed back that does not go into the box (another chat's or P9's, or
    // refused) is told as not sent. The user's own taken back, cancelled or stopped goes into the box instead (fetchEvents).
    // Review round 2 finding 5: only one that really was not sent. Noted, resumed (it goes next) and replaced (its newer
    // text goes) are not failures, nor removed (the user's own x).
    else if (kind === 'unheld' && !['noted', 'resumed', 'replaced', 'removed', 'dropped'].includes(String(data.why)) && (data.from || !['cancelled', 'stopped'].includes(String(data.why)))) add('note', 'Not sent (' + data.why + '): ' + data.text);
    else if (kind === 'interrupted') { settle(); add('note', 'Stopped · The P9 daemon restarted mid-turn. Send again to resume.'); }
    else if (kind === 'exited' || kind === 'stopped') { settle(); add('note', 'Stopped · Send again to resume.'); }
  }
}
// P9: a tool call's images show below it, outside its fold (threat model rows 26-27, checked by the desktop's helpers).
const toolRow = (block: Block, imgs = true) => `<article data-kind="tool" data-status="${escape(block.status)}">${block.plan ? `<button type="button" class="open-plan" data-art-plan="${escape(block.plan)}">Open plan</button>` : ''}<details><summary><span class="st"></span><span class="t">${escape(block.text)}</span>${block.exit ? `<span class="exit">${escape(block.exit)}</span>` : ''}</summary><pre>${escape([block.status, block.detail].filter(Boolean).join('\n'))}</pre></details>${imgs ? agentImgs(block.images, 'the agent', shotGot) : ''}</article>`;
// O73: a message another chat's agent sent names that chat (its title when it sent, else now, else "a deleted chat"; P9's
// own notes say P9), as the desktop window does; the user's own messages have no heading.
// The block keeps who sent it, not the heading: a title looked up now follows a rename or a deletion (itemsOf signs it).
const sentBy = (data: Json) => data.from === undefined && !data.ask && !data.info ? undefined : { from: data.from, fromTitle: data.fromTitle, ask: data.ask, info: data.info };
function whoSent(data?: Json) {
  if (!data) return undefined;
  const title = data.fromTitle || (data.from === 'p9' ? 'P9' : state.conversations.find((item) => item.id === data.from)?.title), name = String(title || (typeof data.from === 'string' ? 'a deleted chat' : 'another chat'));
  return data.ask ? 'Question from ' + name + ' · answered read-only' : data.info ? 'Note from ' + name + ' · information only' : 'Message from ' + name;
}
function blockHtml(block: Block) {
  const kind = block.kind;
  if (kind === 'user') { const who = whoSent(block.who); return `<article data-kind="user" class="msg user"${who ? ' data-from' : ''}>${who ? `<div class="who">${escape(who)}</div>` : ''}${escape(block.text)}${block.files?.length ? `<div class="sent-files">📎 ${escape(block.files.join(', '))}</div>` : ''}${sentImgs(openId, block.sent)}</article>`; }
  if (kind === 'agent') return `<article data-kind="agent" class="msg md">${copyCode(pathLinks(mdReply.parse(block.text) as string, openId))}${agentImgs(block.images, 'the agent', shotGot)}${block.text ? '<button type="button" class="quote-reply" data-quote-reply aria-label="Quote this reply"></button>' : ''}</article>`;
  if (kind === 'warn') return '<article data-kind="warn">' + warnHtml(block.text) + '</article>';
  if (kind === 'report') return `<article data-kind="report" class="report"${block.pinned ? ' hidden' : ''}><div class="eyebrow">Worker report</div><div class="msg">${md.parse(block.text) as string}</div></article>`;
  if (kind === 'think') return `<article data-kind="think"><details><summary>Thinking</summary><div>${escape(block.text)}</div></details></article>`;
  if (kind === 'tool') return toolRow(block);
  // P10: an open question is answered here, from the daemon's checked form.
  if (kind === 'ask' && !block.closed) return `<article data-kind="ask" class="msg ask open"><div>${escape(block.text)}</div>${questionForm(String(block.id), block.form ?? null)}</article>`;
  if (kind === 'approval' || kind === 'ask') {
    const open = kind === 'ask' ? !block.closed : !!block.request;
    // phone-2: an open plan approval shows the plan itself above its choices (rendered as a reply is), and opens whole.
    const plan = block.request && block.plan ? `<div class="ask-plan msg md">${mdReply.parse(block.plan) as string}</div><button type="button" class="open-plan" data-art-plan="${escape(block.plan)}">Open plan</button>` : '';
    const more = block.why || block.input ? `<details class="ask-more"><summary>${escape(block.why || 'Input')}</summary>${block.input ? `<pre>${escape(block.input)}</pre>` : ''}</details>` : '';
    return `<article data-kind="${kind}" class="msg ask${open ? ' open' : ''}"><div>${escape(block.text)}</div>${more}${plan}${block.request ? `<div class="actions start">${(block.options ?? []).map((option) =>
      `<button class="${String(option.kind).startsWith('reject') ? 'quiet' : ''}" data-request="${escape(block.request)}" data-option="${escape(option.optionId)}">${escape(option.name || option.optionId)}</button>`).join('')}</div>` : ''}</article>`;
  }
  return `<article data-kind="${kind}" class="note">${escape(block.text)}</article>`;
}
// Three or more tool calls in a row fold into one row; their images stay in the chat below it, as on the desktop. A block's key is its index (a group's is its first block's), so a
// node is kept while its signature holds; a streaming reply re-renders only its own node.
let itemsKept: { blocks: Block[]; key: string; out: Entry[] } | null = null;
// O145: a block's signature is kept by the block object (build replaces a block it changes, step 2), so a poll stringifies
// only new and changed blocks. render() sets `pinned` on the blocks in place, so it is part of what the kept signature is
// checked against.
let sigsKept = new Map<string, { run: Block[]; extra: string; sig: string }>();
function itemsOf(blocks: Block[]) {
  // O712: a closed report shows its chat row; window-3: so does one whose worker was archived (same blocks, same SHUT), so the pinned one is in the key
  const key = sentLanded + ':' + codeColoursVersion() + ':' + pathsVersion + ':' + SHUT.get().size + ':' + blocks.findLastIndex((block) => block.pinned) + ':' + blocks.map((block) => whoSent(block.who) ?? '').join(''); // F4 item 9: a poll that changed no block signs none again
  if (itemsKept?.blocks === blocks && itemsKept.key === key) return itemsKept.out;
  const out: Entry[] = [], open: Entry[] = [], sigs = new Map<string, { run: Block[]; extra: string; sig: string }>();
  const sign = (key: string, run: Block[], extra: string, make: () => string) => {
    const was = sigsKept.get(key);
    extra += run.map((block) => block.pinned ? 1 : 0).join('');
    const kept = was && was.extra === extra && was.run.length === run.length && run.every((block, n) => block === was.run[n]) ? was : { run, extra, sig: make() };
    sigs.set(key, kept); return kept.sig;
  };
  for (let i = 0; i < blocks.length; i++) {
    let j = i; while (blocks[j].kind === 'tool' && blocks[j + 1]?.kind === 'tool') j++;
    if (j - i >= 2) {
      const run = blocks.slice(i, j + 1);
      out.push({ key: 'g' + blocks[i].at, sig: sign('g' + blocks[i].at, run, shotsIn(run), () => JSON.stringify(run) + shotsIn(run)), html: () => `<article data-kind="group" data-status="${run.some((block) => block.status === 'in_progress' || block.status === 'pending') ? 'in_progress' : run.some((block) => block.status === 'failed' || block.exit) ? 'failed' : run.some((block) => block.status === 'ended') ? 'ended' : 'completed'}"><details><summary><span class="st"></span><span class="t">Ran ${run.length} tools</span></summary>${run.map((block) => toolRow(block, false)).join('')}</details>${agentImgs(run.flatMap((block) => block.images ?? []), 'the agent', shotGot)}</article>` });
      i = j;
    } else {
      const block = blocks[i], extra = (block.sent ?? []).map((hash) => sentCache.get(hash) ? 1 : 0).join('') + shotsIn([block]) + codeColoursVersion() + (block.kind === 'agent' ? ':' + pathsVersion : '') + (whoSent(block.who) ?? '');
      // An approval or question still open is drawn after the transcript, so it stays in reach while the chat works on (a
      // subagent's ask leaves the parent going); once answered or its turn ends it goes back to where it was asked.
      (block.request || (block.kind === 'ask' && !block.closed) ? open : out).push({ key: 'b' + block.at, sig: sign('b' + block.at, [block], extra, () => JSON.stringify(block) + extra), html: () => blockHtml(block) });
    }
  }
  out.push(...open);
  sigsKept = sigs;
  itemsKept = { blocks, key, out };
  return out;
}
type Keyed = HTMLElement & { sig?: string };
// Appends and patches: every node whose key and signature still hold stays in the page (scroll position, text selection and
// an expanded row survive a long-poll tick); only a changed block is replaced, a new one inserted, a gone one removed.
function patch(list: HTMLElement, wanted: Entry[]) {
  for (const node of [...list.children]) if (!(node as HTMLElement).dataset.key) node.remove(); // notes and "Loading…" last one render
  const have = new Map<string, Keyed>(), keep = new Set(wanted.map((item) => item.key));
  for (const node of [...list.children] as Keyed[]) if (keep.has(node.dataset.key!)) have.set(node.dataset.key!, node); else node.remove();
  const template = document.createElement('template'); let prev: Element | null = null;
  for (const item of wanted) {
    let node = have.get(item.key);
    if (!node || node.sig !== item.sig) {
      template.innerHTML = item.html();
      const fresh = template.content.firstElementChild as Keyed;
      fresh.dataset.key = item.key; fresh.sig = item.sig;
      if (node) { const was = [...node.querySelectorAll('details')].map((details) => details.open); fresh.querySelectorAll('details').forEach((details, index) => { details.open = was[index] ?? false; }); node.replaceWith(fresh); }
      node = fresh;
    }
    const expected: Element | null = prev ? prev.nextElementSibling : list.firstElementChild;
    if (node !== expected) list.insertBefore(node, expected);
    prev = node;
  }
}
// P7: what each chat is doing, read from its events the way the desktop's robot heads are: a user message with no turn end
// after it is working; an approval or question not yet answered is waiting on you; otherwise stopped.
type Digest = { run: 'working' | 'needs' | 'idle'; last: string; mine?: boolean };
// F4 item 9: a left fold over each chat's events, carried on from the last event folded while that chat's list only grew.
type Fold = { list: Json[]; n: number; working: boolean; open: Set<string>; last: string; tail: boolean; mine?: boolean; prompted?: boolean };
const folds = new Map<string, Fold>();
function digest() {
  const seen = new Map<string, Fold>();
  for (const [id, list] of byChat) {
    let chat = folds.get(id);
    if (!chat || chat.list !== list) folds.set(id, chat = { list, n: 0, working: false, open: new Set(), last: '', tail: false });
    for (; chat.n < list.length; chat.n++) fold(chat, list[chat.n]);
    seen.set(id, chat);
  }
  const out = new Map<string, Digest>();
  seen.forEach((chat, id) => out.set(id, { run: chat.open.size ? 'needs' : chat.working ? 'working' : 'idle', last: chat.last.trim().split('\n')[0] ?? '', mine: chat.mine }));
  return out;
}
function fold(chat: Fold, event: Json) {
  {
    const kind = String(event.type), data = (event.data && typeof event.data === 'object' ? event.data : {}) as Json;
    if (kind === 'user') { chat.working = chat.prompted = true; chat.last = String(data.text ?? ''); chat.tail = false; chat.mine = !data.from; } // O73: another chat's message is not the reader's own
    else if (kind === 'update') {
      const update = String(data.sessionUpdate), text = String((data.content as Json | undefined)?.text ?? '');
      // O253: a turn nobody prompted (the run after a compaction, a plugin's prompt, a background task's report) has no user
      // event to start it and no turn-end to close it. As on the desktop (chat-view.mjs), agent output marks the chat
      // working and that run's closing usage_update (the one with a cost) marks it done.
      if (['agent_message_chunk', 'agent_thought_chunk', 'tool_call'].includes(update)) chat.working = true;
      else if (update === 'usage_update' && data.cost && !chat.prompted) chat.working = false;
      if (update === 'agent_message_chunk' && !agentWarning(text)) { chat.last = chat.tail ? chat.last + text : text; chat.tail = true; chat.mine = false; }
      else if (update === 'tool_call') chat.tail = false;
    }
    else if (kind === 'approval' || kind === 'question') chat.open.add(String(data.request));
    else if (kind === 'answered') chat.open.delete(String(data.request));
    else if (ASK_ENDS.includes(kind)) { chat.working = chat.prompted = false; chat.open.clear(); }
  }
}
const clock = (ms: unknown) => { const date = new Date(Number(ms)); return date.toDateString() === new Date().toDateString() ? date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' }) : date.toLocaleDateString([], { month: 'short', day: 'numeric' }); };
let listSig = '';
// O66: the preview line as text, without the reply's Markdown marks. ponytail: the common marks by pattern, not a parse;
// a name written __like_this__ loses its underscores.
const plain = (line: string) => line.replace(/^\s*(`{3,}|~{3,}).*$/, '').replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/^\s{0,3}(#{1,6}\s+|>\s?|[-*+]\s+(\[[ xX]\]\s+)?|\d+[.)]\s+)/, '').replace(/\*\*|__|~~|`/g, '')
  .replace(/(^|[\s(])[*_](?=\S)([^*_]*\S)[*_](?=$|[\s).,;:!?])/g, '$1$2').trim();
// O66: what a chat last said when the reader last had it on screen, kept on this phone. A chat whose newest line differs,
// and is not working or asking, has a result not read yet. The first 60 characters, which the daemon's cut preview shares.
// A newest line that is a prompt (a turn that ended with no reply) is not a result: no mark. ponytail: a stub's preview does
// not say whose line it is, so a prompt sent from elsewhere that got no reply can still mark it.
let read: Record<string, string> = {};
try { read = JSON.parse(localStorage.getItem('p9-read') ?? '{}') ?? {}; } catch {}
const keepRead = () => { try { localStorage.setItem('p9-read', JSON.stringify(Object.fromEntries(state.conversations.map((item) => String(item.id)).filter((id) => id in read).map((id) => [id, read[id]])))); } catch {} };
// A stub's events are not read yet: its state is the daemon's (a turn running, a run nobody prompted, a question open), from GET /chat.
function rowInfo(item: Json, found = digest()): Digest {
  const id = String(item.id);
  return state.stubs.has(id) ? { run: item.waiting ? 'needs' : item.state === 'turn' || item.unprompted ? 'working' : 'idle', last: String(item.preview ?? '') } : found.get(id) ?? { run: 'idle', last: '' };
}
function markRead(id: string) {
  const item = state.conversations.find((entry) => entry.id === id); if (!item) return;
  const mark = rowInfo(item).last.slice(0, 60); if (read[id] !== mark) { read[id] = mark; keepRead(); }
}
const listHeld = pressHold(one('#chatList'), renderList); // O247: not redrawn under a tap (press-hold.mjs)
function renderList() {
  if (listHeld()) return;
  let seeded = false;
  const found = digest(), row = (item: Json) => {
    const id = String(item.id), info = rowInfo(item, found), run = info.run, mark = info.last.slice(0, 60), stopped = !isOpen(item);
    if (!(id in read) && mark) { read[id] = mark; seeded = true; } // first seen on this phone: nothing to call new
    const unread = run === 'idle' && !info.mine && id in read && read[id] !== mark;
    const second = run === 'working' ? 'Working…' : run === 'needs' ? 'Needs you' : escape(plain(info.last) || (info.last.trim() ? 'Code' : '')); // a reply that opens with a code fence
    return `<button type="button" class="row" data-key="${escape(id)}" data-chat="${escape(id)}" data-run="${run}"${stopped ? ' data-stopped' : ''}${unread ? ' data-unread' : ''}><i class="dot ${escape(item.provider)}"></i><span class="t"><b>${escape(item.title || item.provider)}</b><small>${stopped ? '<span class="tag">Stopped</span>' : ''}${second}</small></span>${unread ? '<i class="new" role="img" aria-label="Not read yet"></i>' : ''}<time>${escape(clock(item.used ?? item.created))}</time></button>`;
  };
  const section = (label: string, items: Json[], project?: string) => project ? `<h2 class="sec"><button type="button" class="sec-go" data-project="${escape(project)}">${label}</button></h2>${items.map(row).join('')}`
    : items.length ? `<h2 class="sec">${label}</h2>${items.map(row).join('')}` : '';
  const html = phoneSections(state.conversations, (item: Json) => isOpen(item) || !!item.sent, section) // N1 point 12: by project (phone-projects.mjs)
    || '<div class="empty">No chats yet. Tap + to start one.</div>';
  if (seeded) keepRead();
  if (html !== listSig) { listSig = html; morph(one('#chatList'), html); } // keyed rows: a row keeps its node and focus
}
// O107, O108: the bar is patched by position instead of rewritten, so the back, model and Stop buttons stay the same nodes and
// a keyboard user's focus stays on them. ponytail: the desktop's controller.mjs sync without its form handling (the bar has no
// form controls); importing that module would pull the desktop into the phone bundle.
function patchBar(old: Node, next: Node) {
  const olds = [...old.childNodes], news = [...next.childNodes];
  news.forEach((n, i) => {
    const o = olds[i];
    if (!o) old.appendChild(n);
    else if (o.nodeType !== n.nodeType || o.nodeName !== n.nodeName) old.replaceChild(n, o);
    else if (o.nodeType !== 1) { if (o.nodeValue !== n.nodeValue) o.nodeValue = n.nodeValue; }
    else if (!o.isEqualNode(n)) {
      const e = o as Element, f = n as Element;
      for (const { name } of [...e.attributes]) if (!f.hasAttribute(name)) e.removeAttribute(name);
      for (const { name, value } of [...f.attributes]) if (e.getAttribute(name) !== value) e.setAttribute(name, value);
      patchBar(o, n);
    }
  });
  olds.slice(news.length).forEach((n) => (n as ChildNode).remove());
}
// The chat screen's top bar: back, the chat's title with its agent and model (tap: the Model sheet), a status.
let barSig = '';
let agentLists: Record<string, unknown> = {}; // O47: each agent's lists as the daemon keeps them (GET /chat)
function chatBar(id: string, run: string) {
  const item = state.conversations.find((entry) => entry.id === id), model = one<HTMLSelectElement>('#model');
  const agent = agentName(String(item?.provider ?? 'claude')), picked = model.selectedOptions[0]?.textContent || '', current = model.dataset.current ?? '';
  // O204 (O133's rule, as the desktop): the bar names the model the chat runs (its last config); a pick not taken yet is pending,
  // kept in view beside it (the running name is the part that shortens on a narrow bar).
  // Review 1: a running model the list lacks is named by its own id, never by the option the select fell back to; and only a pick the
  // user made is pending there (the browser selects the first option when none matches).
  const listed = [...model.options].find((option) => option.value === current)?.textContent, name = listed || current;
  const pending = model.value && model.value !== current && (listed || chosen.get(id)?.get('model')?.value === model.value) ? picked || model.value : '';
  const html = `<button type="button" class="back" data-back aria-label="Back to Chats">${ICON.back}Chats</button><div class="title"><h1>${escape(item?.title || agent)}</h1><button type="button" class="sub" id="modelBtn" aria-label="${escape('Model: ' + (name || agent) + (pending ? ', ' + pending + ' pending' : ''))}"><span class="now">${escape(agent + (name ? ' · ' + name : ''))}</span>${pending ? ` <span class="pick-q">→ ${escape(pending)}</span>` : ''} ${ICON.chevron}</button></div><span class="bar-run">${run === 'idle' ? '' : `<span class="run" data-run="${run}" role="img" aria-label="${run === 'needs' ? 'Waiting on you' : 'Working'}"></span><button type="button" class="stop" id="stopTurn">${ICON.stop}Stop</button>`}</span><span class="sync" role="img" aria-label="Live"></span><button type="button" id="newChat" aria-label="New chat">${ICON.plus}</button>`;
  if (html === barSig) return;
  barSig = html; const next = document.createElement('template'); next.innerHTML = html;
  patchBar(one('[data-bar="chat"]'), next.content); // O107, O108: a later draw (the folder answer, the model's name, the run state) keeps a focused button
  online();
}
// Where the reader is: the list ('') or a chat. Opening pushes a history entry (#chat=<id>, as "Continue on phone" links),
// so the browser's own back, the iOS edge swipe included, returns to the list.
let pushed = false, stuck = true, windowSize = 60, hiddenBlocks = 0, seenItems = 0;
const body = one<HTMLElement>('#chatBody');
function route(id: string) {
  const changed = id !== openId, was = openId;
  if (changed && macroShown(macroSheet)) sheet.close(); // Back (or a link) left the chat its Macros sheet acts on
  if (changed && sheet.open && pinGen === sheetGen) sheet.close(); // and the Plan sheet: render() returns early on the list or a loading chat
  openId = id;
  if (was) markRead(was); if (id) markRead(id); // O66: what was on screen is read
  if (id) localStorage.setItem('p9-last-chat', id); // item 3: the next open reads this chat's events first
  if (id) pickOpen(one<HTMLSelectElement>('#conversation'));
  one<HTMLElement>('#chatList').hidden = !!id; one<HTMLElement>('#chatArea').hidden = !id; one<HTMLElement>('#composerSlot').hidden = !id;
  document.body.classList.toggle('inchat', !!id && document.body.dataset.view === 'chat');
  barSig = '';
  if (!id) { pushed = false; mountBar('chat', chatsBar()); online(); renderList(); return; }
  // L1, O61: the box holds this chat's own unsent text: the other chat's is kept for it, and this chat's (typed before, or
  // from before a sign-in or a reload) goes in; a chat with none opens empty.
  if (boxFor !== id) {
    const box = one<HTMLTextAreaElement>('#prompt');
    setDraft(boxFor, box.value); boxFor = id; box.value = drafts.get(id) ?? ''; lastSized = null; note(); one<HTMLElement>('#slash').hidden = true;
  }
  if (changed) { one('#events').replaceChildren(); windowSize = 60; seenItems = 0; stuck = true; one<HTMLElement>('#jump').hidden = true; }
  render();
}
function openChat(id: string) { window.history.pushState(null, '', '#chat=' + encodeURIComponent(id)); pushed = true; route(id); }
function back() { if (pushed) window.history.back(); else { window.history.replaceState(null, '', location.pathname + location.search); route(''); } }
onCodeColours(() => render()); // O37: a parser arrived; the version in each block's sig redraws its blocks once
const phoneFolders = new Map<string, { folder: string; workspace: string; branch: string; after: number; unavailable?: boolean; stale?: boolean }>();
// O12 piece 3: the daemon's newest 'folder' event for a chat (published by a folder read or a turn end that found a change).
const folderMoves = perChat((events) => events.findLast((event) => event.type === 'folder'));
const phoneFoldersLoading = new Set<string>();
let folderEra = 0; // a catch-up (jump) starts a new one; a folder read from an older one is dropped
const phoneFolderLine = document.createElement('p');
phoneFolderLine.className = 'chat-folder-readonly'; phoneFolderLine.hidden = true; one('#events').before(phoneFolderLine);
function render() {
  if (!openId) return renderList();
  const picked = openId;
  if (state.stubs.has(picked)) {
    phoneFolderLine.hidden = true;
    // O269: a redraw shows the failure until its retry is due, and only then reads again. Whatever drew the line (the
    // failure itself, a reopen, a live redraw) arms the one timer for the time left, so a shown failure always retries.
    // O267b: signed out (out), the login page takes over: no "Trying again…" and no read, however late it opens.
    const fail = failed.get(picked), left = fail ? fail.at + HISTORY_RETRY - Date.now() : 0, due = !fail || (!fail.out && left <= 0 && awake('chat'));
    one('#events').innerHTML = due ? '<div class="empty">Loading…</div>' : `<div class="empty">Chat is unavailable (${escape(fail!.why)}).${fail!.out ? '' : ' Trying again…'}</div>`;
    // O267b: its bar, so Back is there while it loads or failed; #547 review: and its own queue and attachments, not the last
    // chat's (whose chip's ✕ would remove a file from this chat's list).
    renderPicks(picked); chatBar(picked, digest().get(picked)?.run ?? 'idle'); renderQueue(); renderAttached(); label();
    const redraw = () => { if (openId === picked) render(); };
    if (due) history(picked).then(redraw, redraw);
    else if (!fail!.out) { clearTimeout(retryHistory); retryHistory = window.setTimeout(() => { if (openId === picked && state.stubs.has(picked)) render(); }, left > 0 ? left : 2000); }
    return;
  }
  const { blocks, strip } = build(picked), events = one<HTMLElement>('#events');
  // O712: the report pinned above the box is not drawn a second time in the chat; every other report row is.
  strip.id = picked; // reportKey names the chat
  const open = openReport(strip, SHUT.get(), shelved), lastReport = blocks.findLast((block) => block.kind === 'report');
  for (const block of blocks) if (block.kind === 'report') block.pinned = block === lastReport && !!open && open.id === block.id && open.text === block.text;
  const all = itemsOf(blocks);
  if (!stuck && seenItems) windowSize += Math.max(0, all.length - seenItems); // a reader part way up keeps their top; the window slides only at the bottom
  seenItems = all.length;
  const shown = all.slice(-windowSize);
  hiddenBlocks = all.length - shown.length;
  const earlier = one<HTMLButtonElement>('#earlier');
  earlier.hidden = !older.has(picked) || hiddenBlocks > 0; // what is read is drawn first, as the reader scrolls up
  if (changedEarlier !== picked) { changedEarlier = picked; earlier.disabled = false; earlier.textContent = 'Load earlier'; }
  // O63: a reader who scrolled up keeps their place by the first block on screen, not by the browser's own scroll anchoring
  // (not every phone browser has it): where that block is drawn is read before the change and put back after it.
  let hold: { key: string; top: number } | null = null;
  if (!stuck) {
    const edge = body.getBoundingClientRect().top;
    for (const node of events.children as HTMLCollectionOf<HTMLElement>) {
      if (!node.dataset.key) continue;
      const box = node.getBoundingClientRect();
      if (box.bottom > edge) { hold = { key: node.dataset.key, top: box.top }; break; }
    }
  }
  patch(events, shown); watchShots(picked, events);
  if (mark) keyed(mark.key)?.classList.add('quote-src'); // A2 step 6b: the jump's mark through a redraw
  const asked = phoneFolders.get(picked);
  if ((!asked || asked.stale) && !phoneFoldersLoading.has(picked)) {
      phoneFoldersLoading.add(picked); const after = state.cursor, era = folderEra;
      request('/chat/' + encodeURIComponent(picked) + '/folder', deadline(10000)).then(r => {
        if (era !== folderEra) return;
        phoneFolders.set(picked, { folder: String(r.folder), workspace: String(r.workspace), branch: r.branch ? String(r.branch) : '', after: Number(r.cursor) || 0 });
      }, (error) => { // shown as unavailable, asked again on a draw 5 s later
        if (era !== folderEra) return;
        // A 404 that names the daemon's own 'folder' event keeps its cursor, so an older event the phone holds does not win (#618 r1).
        const cursor = Number(error?.body?.cursor);
        phoneFolders.set(picked, { folder: 'Folder unavailable', workspace: '', branch: '', after: Number.isFinite(cursor) ? cursor : after, unavailable: true }); setTimeout(() => { const kept = phoneFolders.get(picked); if (era !== folderEra || !kept?.unavailable) return; kept.stale = true; if (openId === picked) render(); }, 5000); // the redraw asks again (#617 r1); the answer shows until a new one lands (O293 batch 5: deleting it showed the older folder event meanwhile)
      }).finally(() => { if (era !== folderEra) return; phoneFoldersLoading.delete(picked); if (openId === picked) render(); });
  }
  const info = phoneFolder(picked);
  phoneFolderLine.hidden = !blocks.length || !info;
  if (info) phoneFolderLine.textContent = info.folder + (info.branch ? ' · ' + info.branch : '');
  if (!blocks.length) {
    const item = state.conversations.find(entry => entry.id === picked);
    const folder = info ? info.folder + (info.branch ? ' · ' + info.branch : '') : 'Loading folder…';
    // The picker needs a read that answered (its workspace); the line may show a newer event meanwhile (#618 r2).
    const canPick = !!asked && !asked.unavailable && !!info && !info.unavailable && !item?.project && !item?.sent;
    events.insertAdjacentHTML('beforeend', `<div class="empty"><h2>What are we working on?</h2><p>Working directory · ${canPick ? `<button type="button" class="quiet" data-chat-folder title="Click to start this chat in another folder">${escape(folder)}</button>` : escape(folder)}</p></div>`);
  }
  if (stuck) body.scrollTop = body.scrollHeight;
  else if (hold) { // older blocks inserted above, or one above that grew, keep the reader where they were
    const node = [...events.children as HTMLCollectionOf<HTMLElement>].find((item) => item.dataset.key === hold!.key);
    if (node) body.scrollTop += node.getBoundingClientRect().top - hold.top;
  }
  const plan = (strip.events[0]?.entries ?? []) as string[][], chips = one<HTMLElement>('#chips');
  artEntries = plan; // item 19: the plan view reads the entries shown
  // O712: the desktop's rule: only the newest worker report not closed is pinned, with a × (the sheet's click handler below).
  // window-4: the phone keeps its open report in the strip, with this x (the desktop folds it into tuck.mjs's tab instead).
  one('#pinned').innerHTML = pinned(strip, (card: { text: string }) => md.parse(card.text) as string, SHUT.get(), shelved, (card: { id: string }) => `<button type="button" class="card-close" data-card-close="${esc(card.id)}" title="Close this report: it stays in the chat, and the next one shows here" aria-label="Close the worker report">×</button>`); pinStrip = strip;
  // O311: the Plan and pinned sheet, when open, shows what was just drawn (a plan update while it is open); empty, it closes.
  // It belongs to the chat it was opened in: another chat shown (a #chat= link) closes it.
  if (sheet.open && pinGen === sheetGen) { const html = one('#pinned').innerHTML; if (!html || openId !== pinChat) sheet.close(); else morph(one('#sheetBody'), html); }
  const cards = one('#pinned').querySelectorAll('[data-card]').length;
  // O109: the pinned cards' chip can be closed; it stays closed for this chat until a card is added, changed or removed.
  pinSig = cards ? JSON.stringify([...strip.cards!.values()]) : '';
  const showCards = cards > 0 && pinSig !== localStorage.getItem('p9-pins-closed:' + picked);
  // U11 PR6a: the Macros chip, on every project chat; a project with no macros opens the sheet's empty state.
  const project = String(state.conversations.find((c) => c.id === picked)?.project ?? '');
  const macros = !!project;
  // The open Macros sheet follows its chat's runs (each start and end is a macro event); another chat shown closes it.
  const shownMacros = macroSheet;
  // A chat moved to another project on the desktop closes the sheet of the old project's macros.
  if (macroShown(shownMacros)) { if (picked !== shownMacros.chat || project !== shownMacros.project) sheet.close(); else if (!shownMacros.asking && macroEvents(picked) !== shownMacros.seen) void readMacros(shownMacros); }
  chips.hidden = !plan.length && !showCards && !macros;
  chips.innerHTML = (macros ? '<button type="button" class="chip" data-macros>Macros ▸</button>' : '') + (plan.length ? ((p) => `<button type="button" class="chip plan-chip" data-chip>Plan ${p.done}/${plan.length} · <span class="chip-now">${esc(p.now)}</span> ▸</button>`)(planNow(plan)) : '') + (showCards ? `<button type="button" class="chip" data-chip>${cards} pinned ▸</button><button type="button" class="chip close" data-chip-close aria-label="Close the pinned cards until a new one comes">×</button>` : '');
  const run = digest().get(picked)?.run ?? 'idle';
  // O59: the header names the model in #model, so this chat's picks are drawn first (else it names the last chat's model).
  renderPicks(picked);
  chatBar(picked, run);
  // O109: while a turn runs, its latest step stays in view over the box, wherever the chat is scrolled.
  const step = run === 'idle' ? undefined : blocks.findLast((block) => block.kind === 'tool'), nowStep = one<HTMLElement>('#nowStep');
  nowStep.hidden = !step || !['pending', 'in_progress'].includes(String(step.status));
  nowStep.textContent = step?.text ?? '';
  renderQueue(); renderAttached(); label(); void drain();
}
// The same empty-only swap as the desktop: the daemon refuses deletion if a message raced the picker.
let pinSig = ''; // O109: the open chat's pinned cards as last drawn
let pinStrip: Strip = { events: [] }; // O712: the strip last drawn, for the report close
// window-3 on the phone: a worker report ('ready-' + worker id) whose worker is archived is not pinned, wherever it was archived
// (the desktop's rule; the list holds archived chats too). A closed but not archived worker keeps its report.
function shelved(id: string) { return state.conversations.some((c) => c.archived && 'ready-' + c.id === id); } // hoisted: render may run before this line
one('#sheetBody').addEventListener('click', (event) => {
  const card = pinStrip.cards?.get((event.target as Element).closest<HTMLElement>('[data-card-close]')?.dataset.cardClose ?? '');
  if (!card) return;
  SHUT.add(reportKey(pinStrip, card)); render(); // render redraws the open sheet, or closes it when nothing is left
});
let pickChatAt = '', pickChatWhole = false, pickChatWorkspace = '';
// The folder a chat shows (#618 r1): the read's answer, or a folder event newer than it. The picker also needs the read's own
// answer to be available, for its workspace (#618 r2).
function phoneFolder(id: string) {
  const asked = phoneFolders.get(id), moved = asked && folderMoves(id), move = moved && Number(moved.cursor) > asked.after ? (moved.data ?? {}) as Json : null;
  return asked && move ? { ...asked, folder: move.folder ? String(move.folder) : 'Folder unavailable', branch: move.branch ? String(move.branch) : '', unavailable: !move.folder } : asked;
}
async function showChatFolders(at = '') {
  const id = openId, asked = phoneFolders.get(id), info = phoneFolder(id); if (!asked || asked.unavailable || !info || info.unavailable) return;
  pickChatWorkspace = asked.workspace;
  try {
    let result: Json, dirs: { path: string; name: string }[], parent: string | null;
    try {
      result = await request('/files/folders?' + new URLSearchParams({ path: at }));
      pickChatWhole = true; pickChatAt = String(result.path); parent = (result.parent ?? null) as string | null; dirs = result.dirs as typeof dirs;
    } catch (error) {
      if (at && pickChatWhole) throw error;
      pickChatWhole = false; pickChatAt = at;
      result = await request('/files/list?' + new URLSearchParams({ path: at }));
      parent = at ? at.split('/').slice(0, -1).join('/') : null;
      dirs = ((result.entries ?? []) as Json[]).filter((entry: Json) => entry.dir).map((entry: Json) => ({ name: String(entry.name), path: [at, entry.name].filter(Boolean).join('/') }));
    }
    openSheet('Start chat in', `<p>${escape(pickChatWhole ? pickChatAt : [pickChatWorkspace, pickChatAt].filter(Boolean).join('/'))}</p>${!pickChatWhole ? '<p>Only the workspace is available while a restriction is on.</p>' : ''}${parent !== null ? `<button class="quiet" data-chat-folder-at="${escape(parent)}">Up</button>` : ''}${dirs.map(d => `<button class="quiet" data-chat-folder-at="${escape(d.path)}">${escape(d.name)}</button>`).join('')}<button data-chat-folder-select>Use this folder</button>`);
  } catch { openSheet('Start chat in', '<p>Could not open that folder.</p><button class="quiet" data-chat-folder-at="">Back to workspace</button>'); }
}
one('#events').addEventListener('click', event => { if ((event.target as Element).closest('[data-chat-folder]')) void showChatFolders(); });
one('#sheetBody').addEventListener('click', async event => {
  const target = event.target as Element, dir = target.closest<HTMLElement>('[data-chat-folder-at]');
  if (dir) return void showChatFolders(dir.dataset.chatFolderAt ?? '');
  if (!target.closest('[data-chat-folder-select]')) return;
  const id = openId, item = state.conversations.find(entry => entry.id === id);
  if (!item || item.sent || item.project) return;
  const folder = pickChatWhole && pickChatAt === pickChatWorkspace ? '' : pickChatAt;
  const chosenMode = one<HTMLSelectElement>('#mode').value, chosenModel = one<HTMLSelectElement>('#model').value;
  const made = await mutate('/chat', { provider: item.provider, ...(folder && { folder }) });
  if (made.status !== 201) return;
  const next = String(made.body.conversation);
  // O262: a send with no answer goes with it, under a new operation ID: the old chat must be empty to be deleted (the daemon
  // refuses one with a turn, a message or a held one), so it never arrived. Its record is written under the new chat first and
  // removed from the old one last, so a reload in between finds it in one of them.
  const kept = fresh(id), moved = kept && { ...kept, op: crypto.randomUUID() };
  const undo = async (why: string) => { if (moved) keepSending(next, undefined, moved.op); await mutate('/chat/' + encodeURIComponent(next) + '/delete', { empty: true }); note(why); };
  if (moved && !keepSending(next, moved, null)) return undo('The chat was not replaced: this phone\'s storage for P9 is full.');
  const removed = await mutate('/chat/' + encodeURIComponent(id) + '/delete', { empty: true });
  if (removed.status !== 200) return undo('The chat already has a message or could not be replaced.');
  while (adding.has(id)) await adding.get(id)!.catch(() => true); // a paste still being read (and its fallback to text) lands before the chat changes id
  const images = attached.get(id);
  if (images) { attached.set(next, images); attached.delete(id); keepAttached(); }
  // O262: a send with no answer goes with it, under a new operation ID: the old chat was empty (its delete above says so), so it never arrived.
  if (moved) { sending.delete(id); sending.set(next, moved); keepSending(id, undefined, kept!.op); }
  // O61: the text typed goes with the chat to its new id. The box itself changes owner here, before the list is read again:
  // whatever is typed while that read runs (the sheet can be dismissed) is the new chat's, and route(next) leaves the box alone.
  if (boxFor === id) { setDraft(next, one<HTMLTextAreaElement>('#prompt').value); setDraft(id, ''); boxFor = next; }
  else editDraft(id, (text) => { setDraft(next, text); return ''; });
  keepDraft(); // at once, both chats in one write: a reload now finds the text under the new chat, not the deleted one
  if (chosenMode) startPick.set(next, chosenMode);
  if (chosenModel) swapModel.set(next, chosenModel);
  // O61: the chat on screen changes with the box, before the list is read again, so a send, a queued message or a draft
  // saved while that read runs is the new chat's: none can land under the deleted id. The list entry is swapped here and
  // the read replaces it with the daemon's.
  state.conversations = state.conversations.map(entry => entry.id === id ? { ...entry, id: next, folder } : entry);
  fillPicker(); openChat(next);
  try { await loadChat(); } finally { sheet.close(); }
});
// P20: the next TAIL blocks before the oldest read, drawn above; the reader stays where they were.
one('#earlier').addEventListener('click', async () => {
  const id = openId, from = older.get(id), button = one<HTMLButtonElement>('#earlier');
  if (!id || from === undefined || button.disabled) return;
  button.disabled = true; button.textContent = 'Loading…';
  try {
    const page = await request('/chat/events?shots=1&after=0&tail=' + TAIL + '&only=' + encodeURIComponent(id) + '&until=' + (from - 1));
    // O251: a jump meanwhile read the chat again from its newest blocks; a page from before it would skip what lies between.
    if (older.get(id) === from) take(page, [id]);
    button.disabled = false; button.textContent = 'Load earlier';
    if (openId === id) render();
  } catch { button.disabled = false; button.textContent = 'Not loaded · Tap to try again'; }
});
body.addEventListener('scroll', () => {
  stuck = body.scrollHeight - body.scrollTop - body.clientHeight < 80; one<HTMLElement>('#jump').hidden = stuck;
  if (body.scrollTop < 60 && hiddenBlocks > 0) { windowSize += 60; render(); } // older history loads when the reader reaches the top
}, { passive: true });
new ResizeObserver(() => { if (stuck) body.scrollTop = body.scrollHeight; }).observe(body);
new ResizeObserver(() => { if (stuck) body.scrollTop = body.scrollHeight; }).observe(one('#events'));
one<HTMLButtonElement>('#jump').innerHTML = ICON.down;
one<HTMLButtonElement>('#jump').onclick = () => body.scrollTo({ top: body.scrollHeight, behavior: matchMedia('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
one<HTMLElement>('#chips').onclick = (event) => {
  const target = event.target as Element;
  if (target.closest('[data-chip-close]')) { try { localStorage.setItem('p9-pins-closed:' + openId, pinSig); } catch {} render(); return; }
  if (target.closest('[data-chip]')) { openSheet('Plan and pinned', one('#pinned').innerHTML); pinGen = sheetGen; pinChat = openId; }
  const project = String(state.conversations.find((c) => c.id === openId)?.project ?? '');
  if (target.closest('[data-macros]') && project) void openMacros(openId, project);
};
one<HTMLElement>('#chatList').onclick = (event) => { const row = (event.target as Element).closest<HTMLElement>('[data-chip],[data-chat],[data-project]'); if (row?.dataset.chat) openChat(row.dataset.chat); else if (row?.dataset.project) void openProject(row.dataset.project); };
// O210 (plan A): a project's heading opens its sprints, read from GET /projects/:id on the phone's own listener. Each
// sprint not closed has one button that opens a chat of the project with the ask typed in; sending it is the ask, and the
// agent's start_sprint or close_sprint asks the user here. No sprint press on the phone (SECURITY.md stays as it is).
let projectOpen: { id: string; sprints: Json[] } | null = null;
async function openProject(id: string) {
  projectOpen = null;
  openSheet(projectName(id) || 'Project', `<button type="button" class="opt" data-project-new="${escape(id)}">New chat</button><div data-project-sprints><p class="empty">Loading…</p></div>`);
  const gen = sheetGen;
  let sprints: Json[];
  try { sprints = (((await request('/projects/' + encodeURIComponent(id))).project as Json)?.sprints ?? []) as Json[]; }
  catch { if (gen === sheetGen) { const box = one('#sheetBody').querySelector('[data-project-sprints]'); if (box) box.innerHTML = '<p class="empty">This project could not be read.</p>'; } return; }
  if (gen !== sheetGen) return; // the sheet was closed or opened for something else meanwhile
  projectOpen = { id, sprints };
  const said = (s: Json) => s.closed ? 'Closed ' + clock((s.closed as Json).at) : s.prep || !s.started ? 'Prepared, not started' : (s.paused ? 'Paused · ' : '') + 'Started ' + clock(s.started);
  const box = one('#sheetBody').querySelector('[data-project-sprints]');
  if (box) box.innerHTML = sprints.length ? '<h3 class="sheet-h">Sprints</h3>' + sprints.map((s) => { const ask = sprintAsk(s);
    return `<div class="sprint-row" data-sprint="${escape(s.lead)}"><span class="t"><b>${escape(s.title)}</b><small>${escape(said(s))}</small></span>${ask ? `<button type="button" class="quiet" data-sprint-ask="${ask}" data-lead="${escape(s.lead)}">Ask to ${ask}</button>` : ''}</div>`; }).join('')
    + '<p class="muted">Start and Close are pressed on the desktop. Here the button types the ask into a chat of this project; send it, and the agent asks you to allow it in that chat.</p>'
    : '<p class="empty">No sprints in this project. A sprint is prepared on the desktop\'s project page, or by an agent with new_sprint.</p>';
}
function newChatRows(project?: string) {
  const attr = project ? ` data-project="${escape(project)}"` : '';
  return `<div data-new-group${attr}>` + Object.entries(names).map(([a, n]) =>
    `<button type="button" class="opt" data-new="${escape(a)}"${attr}>New ${escape(n)} chat</button>`).join('') + '</div>';
}
// Shared New chat sheet for the + button and a project's sheet; provider profiles append once loaded.
function openNewChatSheet(project?: string, both = false) {
  const name = project ? projectName(project) : '';
  const title = project && !both && name ? `New chat in ${name}` : 'New chat';
  openSheet(title, project && both && name
    ? `<h3 class="sheet-h">In ${escape(name)}</h3>${newChatRows(project)}<h3 class="sheet-h">Chats</h3>${newChatRows()}`
    : newChatRows(project));
  const gen = sheetGen;
  if (navigator.onLine) request('/profiles/names').then((body) => {
    if (!sheet.open || gen !== sheetGen) return;
    const profiles = Array.isArray(body.profiles) ? body.profiles as { id: string; name: string; models: string[] }[] : [];
    if (!profiles.length) return;
    for (const group of one('#sheetBody').querySelectorAll<HTMLElement>('[data-new-group]')) {
      if (group.querySelector('[data-profile]')) continue;
      const attr = group.dataset.project ? ` data-project="${escape(group.dataset.project)}"` : '';
      group.insertAdjacentHTML('beforeend', profiles.map((p) => p.models.map((m) =>
        `<button type="button" class="opt" data-profile="${escape(p.id)}" data-profile-model="${escape(m)}"${attr}>New ${escape(p.name)} chat · ${escape(m)}</button>`).join('')).join(''));
    }
  }).catch(() => {});
}
// U11 PR6 (SECURITY.md § Macros, S10): a project chat's command macros, run and stopped here with the desktop's routes.
// Adding, editing and deleting them stay on the desktop (403 on this listener); a prompt macro is the desktop card's.
const LIVE_RUN = ['starting', 'running', 'ending'];
// One opening of the Macros sheet: a reply acts only while this opening is still the open sheet. Its runs
// are merged (mergeRun), so an older read never takes a run back; the list is the newest read's. seen: the chat's macro
// events as of the newest read that landed, so a failed read leaves them unseen (#650a r1 2); asking: reads in flight.
type MacroSheet = { chat: string; project: string; gen: number; reads: number; landed: number; list?: Json[]; refused?: unknown; runs: Json[]; said: string; seen: string; asking: number; tries: number; names: Record<string, string>; ins: Record<string, string[]>; damaged?: boolean; pending: Record<string, number>; stale?: boolean };
let macroSheet: MacroSheet | null = null;
const macroShown = (o: MacroSheet | null): o is MacroSheet => !!o && o === macroSheet && sheet.open && o.gen === sheetGen && o.chat === openId;
// A catch-up (jump) replaces the history, maybe without changing the count, so its era is part of what was seen.
const macroCount = perChat((events) => String(events.filter((event) => event.type === 'macro').length));
const macroEvents = (chat: string) => folderEra + ':' + macroCount(chat);
const ENDED: Record<string, string> = { exited: 'Finished', failed: 'Failed', stopped: 'Stopped', lost: 'Lost' };
const runWords = (r?: Json) => !r ? 'Not run in this chat yet' : r.state === 'running' ? 'Running since ' + clock(r.started) : r.state === 'starting' ? 'Starting…'
  : r.state === 'ending' ? 'Stopping…' : (ENDED[String(r.state)] ?? String(r.state)) + (r.state === 'failed' && r.code != null ? ' (exit ' + r.code + ')' : '') + ' · ' + clock(r.ended ?? r.started);
function openMacros(chat: string, project: string) {
  openSheet(projectName(project) ? 'Macros · ' + projectName(project) : 'Macros', '<p class="empty">Loading…</p>');
  void readMacros(macroSheet = { chat, project, gen: sheetGen, reads: 0, landed: 0, runs: [], said: '', seen: '', asking: 0, tries: 0, names: {}, ins: {}, pending: {} });
}
async function readMacros(o: MacroSheet) {
  const n = ++o.reads, seen = macroEvents(o.chat);
  let list: Json, runs: Json;
  o.asking++;
  // #650a r2 1: both reads end at the sends' deadline, so a GET that never answers cannot hold `asking` (and the refresh).
  try { [list, runs] = await Promise.all([request('/projects/' + encodeURIComponent(o.project) + '/macros', deadline(SEND_DEADLINE)), request('/chat/' + encodeURIComponent(o.chat) + '/macro-runs', deadline(SEND_DEADLINE))]);
    // A body cut off by the deadline reads as {}: without both lists it is a failed read, never "no macros".
    if (!Array.isArray(list.macros) || !Array.isArray(runs.runs)) throw new Error('unread'); }
  catch {
    o.asking--;
    if (!macroShown(o)) return;
    // Tried again in 2 s while this opening is shown, 5 times in a row at most; a new macro event or press asks again after.
    const again = o.tries++ < 5;
    if (again) setTimeout(() => { if (macroShown(o)) void readMacros(o); }, 2000);
    // Out of tries with a list shown: it may be out of date, so its controls wait for a read the user asks for.
    else if (o.list) { o.stale = true; drawMacros(o); }
    if (!o.list) one('#sheetBody').innerHTML = `<p class="empty">The macros could not be read. ${again ? 'Trying again…' : 'Close and open this sheet to try again.'}</p>`;
    return;
  }
  o.asking--;
  if (!macroShown(o)) return; // closed, or opened for something else meanwhile
  o.tries = 0; o.stale = false;
  // A pressed control comes back only with a list read after its press was answered (or lost): never from the old one.
  for (const key of Object.keys(o.pending)) if (o.pending[key] < n) delete o.pending[key];
  for (const r of (runs.runs ?? []) as Json[]) o.runs = mergeRun(o.runs, r);
  if (n > o.landed) { o.landed = n; o.seen = seen; o.list = ((list.macros ?? []) as Json[]).filter((m) => m.kind === 'command'); o.refused = runs.refused; o.damaged = !!list.damaged; for (const m of o.list) o.names[String(m.id)] = String(m.name); }
  drawMacros(o);
  if (!o.asking && macroEvents(o.chat) !== o.seen) void readMacros(o); // an event that came while this read was out
}
function drawMacros(o: MacroSheet) {
  if (!o.list) return;
  const off = o.refused || o.stale ? ' disabled' : '', last = (id: unknown) => o.runs.find((r) => r.macro === id), busy = (id: unknown) => o.stale || String(id) in o.pending;
  morph(one('#sheetBody'), (o.said ? `<p class="macro-said" role="status">${escape(o.said)}</p>` : '') + (o.list.length ? o.list.map((m) => { const r = last(m.id), live = r && LIVE_RUN.includes(String(r.state));
    return `<div class="sprint-row macro-row" data-key="m:${escape(m.id)}"><span class="t"><b>${escape(m.name)}</b><code class="macro-cmd">${escape(m.command)}</code><small>${escape(runWords(r))}${m.trusted === false ? ' · <em class="macro-mark warn">Changed outside P9</em>' : ''}</small>${macroIns(o, m)}</span>`
      + (live ? `<button type="button" class="quiet" aria-label="Stop ${escape(m.name)}" data-macro-stop="${escape(m.id)}" data-run="${escape(r!.id)}"${r!.state === 'running' && !busy(m.id) ? '' : ' disabled'}>Stop</button>` : `<button type="button" class="quiet" aria-label="Run ${escape(m.name)}" data-macro-run="${escape(m.id)}" data-rev="${escape(m.rev)}"${busy(m.id) ? ' disabled' : off}>Run</button>`) + '</div>'; }).join('')
    : '<p class="empty">No command macros in this project.</p>')
    // A macro deleted on the desktop while it runs keeps a row here, so its run can still be stopped.
    + o.runs.filter((r) => LIVE_RUN.includes(String(r.state)) && !o.list!.some((m) => m.id === r.macro)).map((r) => { const name = o.names[String(r.macro)] ?? 'A deleted macro';
      return `<div class="sprint-row macro-row"><span class="t"><b>${escape(name)}</b><small>${escape(runWords(r))} · <em class="macro-mark warn">Deleted on the desktop</em></small></span><button type="button" class="quiet" aria-label="Stop ${escape(name)}" data-macro-stop="${escape(r.macro)}" data-run="${escape(r.id)}"${r.state === 'running' && !busy(r.macro) ? '' : ' disabled'}>Stop</button></div>`; }).join('')
    + (o.stale ? '<p class="macro-stale" role="status">This list could not be read again and may be out of date. <button type="button" class="quiet" data-macro-reread>Read again</button></p>' : '')
    + `<p class="muted">${o.damaged ? '<em class="macro-mark warn">The macros file has entries P9 cannot read</em>; the ones listed still run. ' : ''}${o.refused ? 'Commands need tmux on the computer P9 runs on. ' : ''}A macro runs in this chat\'s folder. Adding and editing macros is on the desktop.</p>`);
}
// A macro's inputs, asked for in its row: kept per macro while the sheet is open, so a redraw keeps what was typed. Each
// reaches the command as its own argument (the daemon checks them again).
type MacroArg = string | { label: string; choices: string[] };
function macroIns(o: MacroSheet, m: Json) {
  const args = (Array.isArray(m.args) ? m.args : []) as MacroArg[], id = String(m.id);
  if (!args.length) { delete o.ins[id]; return ''; } // its inputs cleared on the desktop: none are sent
  // New, or its inputs changed on the desktop: a kept value stays only where its input is still the same kind and a kept
  // choice is still listed.
  const was = o.ins[id] ?? [], v = o.ins[id] = args.map((a, i) => typeof a === 'string' ? (typeof was[i] === 'string' ? was[i] : '') : a.choices.includes(was[i]) ? was[i] : a.choices[0]);
  return '<span class="macro-ins">' + args.map((a, i) => typeof a === 'string'
    ? `<input aria-label="${escape(a)}" placeholder="${escape(a)}" maxlength="1000" autocomplete="off" data-macro-in="${escape(id)}" data-i="${i}" value="${escape(v[i] ?? '')}">`
    : `<select aria-label="${escape(a.label)}" data-macro-in="${escape(id)}" data-i="${i}">${a.choices.map((c) => `<option value="${escape(c)}"${c === v[i] ? ' selected' : ''}>${escape(c)}</option>`).join('')}</select>`).join('') + '</span>';
}
document.addEventListener('input', (event) => {
  const box = (event.target as Element).closest<HTMLInputElement | HTMLSelectElement>('[data-macro-in]');
  if (box && macroShown(macroSheet)) (macroSheet.ins[box.dataset.macroIn!] ??= [])[Number(box.dataset.i)] = box.value;
});
// Run or Stop: the entry as listed (its rev), the run as shown. A refusal says why above the list, which is read again.
const MACRO_SAID: Record<string, string> = { 'macro-changed': 'It changed since this list was read: check the command and run it again.', 'unknown-macro': 'It was deleted on the desktop.',
  running: 'It is already running.', starting: 'It is starting.', ending: 'It is stopping.', 'too-many-runs': 'Too many macros are running; stop one first.', 'macros-need-tmux': 'Commands need tmux on the computer P9 runs on.',
  'inputs-needed': 'It asks for inputs: fill in its boxes and run it again.', 'bad-input': 'An input is not one line, or not one of its choices.', offline: 'Offline: nothing was sent.' };
// What P9 itself answers when it did nothing: a 4xx, or 503, with one of these codes. Any other reply (a 500 after a stop
// began, a gateway's own JSON error, a cut-off 201 read as {}) does not say what happened, so it is no answer.
const MACRO_REFUSED = new Set(['request-refused', 'unknown-conversation', 'unknown-project', 'unknown-macro', 'unknown-run', 'no-project', 'prompt-macro',
  'macro-changed', 'macros-file-invalid', 'untrusted', 'chat-changed', 'chat-moving', 'folder-unavailable', 'unsafe-folder', 'hook-fired', 'lifecycle-changed', 'running', 'ending',
  'starting', 'not-running', 'too-many-runs', 'macros-need-tmux', 'shutting-down', 'projects-unavailable', 'inputs-needed', 'bad-input']);
const macroRefusal = (r: { status: number; body: Json }) => (r.status < 500 || r.status === 503) && MACRO_REFUSED.has(String(r.body.error));
async function macroPress(button: HTMLButtonElement) {
  const o = macroSheet!, run = button.dataset.macroRun, path = '/chat/' + encodeURIComponent(o.chat) + '/macros/' + encodeURIComponent(run ?? button.dataset.macroStop!) + (run ? '/run' : '/stop');
  // As on the desktop card, every press is its own operation, never kept, so no old answer is
  // replayed to a later deliberate Run. A press after a lost answer is guarded by P9 itself (already running or starting).
  const ins = run && o.ins[run], body = run ? { rev: button.dataset.rev, ...(ins && { inputs: ins.map((v) => v ?? '') }) } : { run: button.dataset.run }, key = run ?? button.dataset.macroStop!;
  o.pending[key] = Infinity; button.disabled = true;
  let result: { status: number; body: Json } | null = null, error = '';
  try { result = await mutate(path, body, SEND_DEADLINE, crypto.randomUUID()); }
  catch (failure) { error = (failure as Error).message; }
  if (!macroShown(o)) return; // a late reply leaves alone the sheet opened since
  o.pending[key] = o.reads; // released by the next read that lands, which starts after this answer
  // A refusal is P9's own: a code of lowercase words joined by '-', never with 502 or 504, which only a gateway in front
  // answers. Anything else (a gateway's page or its own JSON error) may come after P9 acted, so it is no answer.
  if (result && !(result.status >= 400 ? macroRefusal(result) : run ? (result.status === 200 || result.status === 201) && typeof (result.body.run as Json | null)?.id === 'string'
    : result.status === 200 && Object.hasOwn(result.body, 'run') && (result.body.run === null || typeof (result.body.run as Json).id === 'string'))) result = null;
  // Sent, then no answer: P9 may have acted, so the list is read again to show it.
  const said = result ? '' : error && ['offline', 'login-required'].includes(error) ? error : 'lost';
  const ran = result && result.status < 400 ? (result.body.run as Json | undefined) ?? null : null;
  if (ran) o.runs = mergeRun(o.runs, ran);
  const why = result && result.status >= 400 ? String(result.body.error ?? result.status) : said === 'lost' ? '' : said;
  o.said = said === 'lost' ? 'No answer from P9; the list below is read again to show whether it ' + (run ? 'started.' : 'stopped.')
    : why ? (run ? 'Not run. ' : 'Not stopped. ') + (MACRO_SAID[why] ?? why) : '';
  drawMacros(o);
  await readMacros(o);
}
// L3, P3: a turn that runs can be stopped from the top bar: a labelled Stop beside its working spinner (the composer's send button turns into Stop
// only when the box is empty and nothing is queued). The route is the composer's and the desktop's: POST /chat/:id/cancel.
async function stopChat(id: string) {
  if (!id) return;
  const result = await mutate('/chat/' + encodeURIComponent(id) + '/cancel', { reason: 'phone-bar-stop' });
  if (result.status !== 200 && result.body.error !== 'no-turn') note(`Not stopped: ${result.body.error ?? result.status}`);
  await fetchEvents(); render();
}
one('[data-bar="chat"]').addEventListener('click', (event) => {
  const button = (event.target as Element).closest('button'); if (!button) return;
  if (button.dataset.back !== undefined) back();
  else if (button.id === 'stopTurn') stopChat(openId);
  else if (button.id === 'newChat') {
    const current = openId ? state.conversations.find((entry) => entry.id === openId) : null;
    const project = typeof current?.project === 'string' && projectActive(current.project) ? current.project : '';
    openNewChatSheet(project || undefined, !!project);
  }
  else if (button.id === 'modelBtn') {
    const model = one<HTMLSelectElement>('#model'), options = [...model.options];
    openSheet('Model', options.length ? options.map((option) => `<button type="button" class="opt" data-model="${escape(option.value)}" aria-checked="${option.selected}">${escape(option.textContent)}</button>`).join('') : '<div class="empty">This agent lists no models.</div>');
    // L4: Send to server is desktop-only by design (a chat on this phone already runs on the server), so say where it lives.
    one('#sheetBody').insertAdjacentHTML('beforeend', '<p class="empty">Send to remote is in the desktop app, on a chat that runs on that computer. A chat here is already on the remote.</p>');
  }
});
function createNotice(reason: string, view: string | undefined, from: string) {
  if (document.body.dataset.view !== view || openId !== from) return;
  if (sheet.open) {
    const prev = one('#sheetBody').querySelector('[data-create-error]');
    if (prev) prev.textContent = reason;
    else one('#sheetBody').insertAdjacentHTML('afterbegin', `<p class="muted" data-create-error role="status">${escape(reason)}</p>`);
    return;
  }
  if (openId) note(reason);
  else openSheet('Could not start chat', `<p class="empty" role="status">${escape(reason)}</p>`);
}
one('#sheetBody').addEventListener('click', async (event) => {
  const target = event.target as Element, pick = target.closest<HTMLElement>('[data-model]'), projectNew = target.closest<HTMLElement>('[data-project-new]'), make = target.closest<HTMLElement>('[data-new],[data-profile]'), agent = make?.dataset.new ?? 'claude'; // a profile chat runs on Claude
  if (pick) { const model = one<HTMLSelectElement>('#model'); model.value = pick.dataset.model!; model.dispatchEvent(new Event('change')); barSig = ''; sheet.close(); render(); }
  if (projectNew?.dataset.projectNew) { openNewChatSheet(projectNew.dataset.projectNew); return; }
  if (make) {
    if (!navigator.onLine) return;
    const view = document.body.dataset.view, from = openId;
    linked = true; // the user chose a new chat, so a still-loading initial hash link must not hijack openId
    sheet.close();
    const extra: Json = {
      ...(make.dataset.profile ? { profile: make.dataset.profile, model: make.dataset.profileModel } : {}),
      ...(make.dataset.project ? { project: make.dataset.project } : {}),
    };
    const made = await madeChat(agent, extra);
    if (made.id) { if (!sheet.open && document.body.dataset.view === view && openId === from) openChat(made.id); }
    else createNotice(made.error, view, from);
  }
  const press = target.closest<HTMLButtonElement>('[data-macro-run],[data-macro-stop]');
  if (press && macroShown(macroSheet) && !press.disabled) { void macroPress(press); return; }
  if (target.closest('[data-macro-reread]') && macroShown(macroSheet)) { macroSheet.tries = 0; void readMacros(macroSheet); return; }
  const ask = target.closest<HTMLElement>('[data-sprint-ask]'), open = projectOpen;
  if (ask && open) {
    const sprint = open.sprints.find((s) => s.lead === ask.dataset.lead)!, text = askText(sprint, ask.dataset.sprintAsk);
    if (!navigator.onLine) return;
    const view = document.body.dataset.view, from = openId;
    linked = true;
    sheet.close();
    const existing = askingChat(state.conversations, open.id, open.sprints);
    const made = existing ? { id: existing, error: '' } : await madeChat('claude', { project: open.id });
    if (!made.id) { createNotice(made.error, view, from); return; }
    editDraft(made.id, (now) => now.includes(text) ? now : (now ? now + '\n' : '') + text);
    if (!sheet.open && document.body.dataset.view === view && openId === from) openChat(made.id);
  }
});
// A chat made here (New chat, or a sprint ask in a project with no chat of its own): its id once the list has it, else the failure reason.
async function madeChat(agent: string, extra: Json): Promise<{ id?: string; error: string }> {
  let result: { status: number; body: Record<string, unknown> };
  try { result = await mutate('/chat', { provider: agent, ...extra }); }
  catch (error) { return { error: 'Could not start chat: ' + ((error as Error).message || 'network error') }; }
  if (result.status !== 201) return { error: chatFailed('create', result.body, 0) ?? 'Could not start chat: ' + String(result.body?.detail ?? result.body?.error ?? result.status) };
  // A loosened last pick carries to a new chat only after "don't show again": a plain "Turn on" was for that chat.
  const last = localStorage.getItem('p9-mode:' + agent);
  // A mode the catalog does not list (or not read yet) is not carried: it cannot be checked for a warning.
  if (last && (modes as Record<string, string[]>)[agent]?.includes(last) && (!(last in LOOSE) || localStorage.getItem('p9-mode-ok:' + last))) startPick.set(String(result.body.conversation), last);
  await loadChat();
  return { id: String(result.body.conversation), error: '' };
}
// Mode and Model for the picked chat (the phone could change neither; threat model row 15). An open
// chat starts at "as set", which sends the mode the daemon last set (its 'mode' event, the lock's too; O246), so a Plan picked
// on the desktop stays; the label shows that mode. A chat made here starts in this phone's last pick for its agent. P6 (row 25):
// all of the agent's modes, the two loosened ones behind the desktop's red warning. Model lists the agent's own models
// from its newest config event.
const provider = (id: string) => String(state.conversations.find((item) => item.id === id)?.provider ?? '');
let picksFor = '';
// A chat made here starts in this phone's last pick for its agent. Kept by ID until its picks are first drawn: a chat
// made while the page's first read runs is a stub, drawn only once its history is in.
const startPick = new Map<string, string>();
const swapModel = new Map<string, string>();
const picksOf = perChat((events) => ({ configs: events.filter((event) => event.type === 'config'), set: events.findLast((event) => event.type === 'mode')?.data as { name?: string } | undefined }));
function renderPicks(id: string) {
  const { configs, set } = picksOf(id);
  // The agent is in the key: a chat made here can draw before its row is read, with no modes yet.
  // MC-16: the default mark is in the key too: a Settings change reaches the phone at a relist, with no event on this chat.
  const mark = !state.conversations.find((entry) => entry.id === id)?.profile && (agentLists[provider(id)] as { mark?: { model: string | null; pickers?: Record<string, string> } } | null)?.mark;
  const key = id + ':' + provider(id) + ':' + configs.length + ':' + (set?.name ?? '') + ':' + JSON.stringify(mark || null);
  if (key === picksFor) return;
  // The confirmed pick is kept: a redraw while the red warning is open (Codex reports its mode as it starts) must not
  // turn the pick waiting on that warning into the one Cancel goes back to.
  const mode = one<HTMLSelectElement>('#mode'), keep = picksFor.startsWith(id + ':') ? mode.dataset.was ?? '' : startPick.get(id) ?? '';
  picksFor = key;
  mode.innerHTML = `<option value="">Mode: ${escape(set?.name ?? 'as set')}</option>` + ((modes as Record<string, string[]>)[provider(id)] ?? []).map((name) => `<option value="${escape(name)}">Mode: ${escape(name)}</option>`).join('');
  // O246 round 4: the mode "As set" shows, for the send to read (submitFromBox): the events can say another before this redraws.
  mode.dataset.shown = set?.name ?? ''; mode.dataset.for = id;
  mode.value = keep || (chosen.get(id)?.get('mode')?.value ?? ''); mode.dataset.was = mode.value; startPick.delete(id); pill();
  type Pick = { current?: string; options?: { value: string; name: string }[] };
  const config = (configs.at(-1)?.data ?? agentLists[provider(id)] ?? {}) as { // O47: a chat not started yet offers its agent's kept lists
    model?: Pick; pickers?: (Pick & { id: string; name: string })[] };
  const model = one<HTMLSelectElement>('#model'), options = config.model?.options ?? [];
  // MC-16: the option a new chat starts on says so, as on the desktop (the daemon's mark, above; not on a provider profile's
  // chat, nor on an option whose own name already says default).
  const dflt = (name: string, value: string, marked: string | false | null | undefined) => name + (mark && marked === value && !/default/i.test(name) ? ' (Default)' : '');
  model.hidden = !options.length; model.dataset.current = config.model?.current ?? '';
  model.innerHTML = options.map((o) => `<option value="${escape(o.value)}"${o.value === config.model?.current ? ' selected' : ''}>${escape(dflt(o.name, o.value, mark && mark.model))}</option>`).join('');
  const restoredModel = swapModel.get(id); if (restoredModel && [...model.options].some(option => option.value === restoredModel)) { model.value = restoredModel; swapModel.delete(id); }
  // P10: the agent's own effort, fast mode and plan switch (threat model row 22), each sent only when changed.
  one('#pickers').innerHTML = (config.pickers ?? []).map((p) => `<select data-config="${escape(p.id)}" data-current="${escape(p.current)}" aria-label="${escape(p.name)}">${(p.options ?? []).map((o) =>
    `<option value="${escape(o.value)}"${o.value === p.current ? ' selected' : ''}>${escape(p.name + ': ' + dflt(o.name, o.value, mark && mark.pickers?.[p.id]))}</option>`).join('')}</select>`).join('');
  // O64: a pick made here and not sent yet is still the pick after this redraw (the agent reported a setting, or the reader
  // came back from another chat): only what the agent offers, and a send clears it (the agent's own value is the truth again).
  for (const [key, pick] of chosen.get(id) ?? []) {
    const select = key === 'model' ? model : key.startsWith('config:') ? [...document.querySelectorAll<HTMLSelectElement>('#pickers select')].find((item) => item.dataset.config === key.slice(7)) : undefined;
    if (select && pick.value !== pick.base && [...select.options].some((option) => option.value === pick.value)) select.value = pick.value;
  }
}
// Keeps the chat live: long-polls the daemon (it holds each request up to 8 s) while the page is visible and online.
async function listen() {
  const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
  for (;;) {
    if (document.hidden || !navigator.onLine) { await pause(2000); continue; }
    const held = state.events.length, jumped = jumps;
    try {
      await fetchEvents(8000);
      // A catch-up (jump) replaces the history, maybe with as many events as before: it is drawn again too.
      if (state.events.length === held && jumps === jumped) continue;
      // O267 round 4: a chat whose turn ended can take its queued message now, not after the refusal's wait.
      // Review 5: it wakes the queue itself (a redraw on the list or a loading chat does not), and counts the end (ends), so
      // a refusal answered after it does not wait out a new backoff.
      let woke = false;
      for (const event of state.events.slice(held)) if (['turn-end', 'interrupted', 'exited', 'stopped'].includes(String(event.type))) { const c = String(event.conversation); retryAt.delete(c); ends.set(c, (ends.get(c) ?? 0) + 1); woke = true; }
      if (woke) void drain();
      // A chat made, used, stopped or closed anywhere moves in the picker.
      // A stub's row reads its state from the list, so a turn's end or a question asked or answered lists again too.
      if (state.events.slice(held).some((event) => ['created', 'user', 'stopped', 'closed', 'turn-end', 'interrupted', 'exited', 'error', 'approval', 'question', 'answered', 'project', 'renamed', 'archived', 'deleted'].includes(String(event.type)))) { const relisted = await request('/chat'); state.conversations = relisted.conversations ?? []; agentLists = relisted.lists ?? agentLists; await loadPhoneProjects(request); fillPicker(); }
      render();
    }
    catch { await pause(3000); }
  }
}
// PH2: the phone keeps its queue. A message typed offline, or while the agent waits on a question or approval (sent then it
// would decline it), is kept here, on this phone, and goes once it can, with `when: 'queue'` so it waits for the turn's
// end. Each goes once: it keeps one operation ID until the daemon answers (mutate), so a lost reply or a reload re-sends
// the same message under the same ID and the daemon replays it. ponytail: this phone's storage only, as the desktop's queue.
type Queued = { qid: string; text: string; at?: number; pick?: string; spends?: Record<string, string>; mode?: string; model?: string; config?: Record<string, string> }; // at: when queued (O125)
const queueKey = (id: string) => 'p9-queue:' + id;
// F4 item 11: read from storage once per chat, then kept here; every change is written through. Another tab's change
// (the storage event) drops what is kept.
const queues = new Map<string, Queued[]>();
addEventListener('storage', (event) => { if (!event.key || event.key.startsWith('p9-queue:')) queues.clear(); });
function queued(id: string): Queued[] {
  let items = queues.get(id);
  if (!items) {
    try { const all = JSON.parse(localStorage.getItem(queueKey(id)) ?? '[]'); items = Array.isArray(all) ? all.filter((item) => typeof item?.text === 'string' && typeof item.qid === 'string') : []; } catch { items = []; }
    queues.set(id, items);
  }
  return items!;
}
// O267: an added message is kept only once storage has it (a full store refuses it, and it stays in the box); a sent or
// taken-back one leaves the queue in memory even if the write fails, so it is never sent twice.
// must: Take back, whose text goes back in the box only once storage no longer holds it (a reopened app would send it).
function keepQueue(id: string, items: Queued[], must = false): boolean {
  try { if (items.length) localStorage.setItem(queueKey(id), JSON.stringify(items)); else localStorage.removeItem(queueKey(id)); }
  catch { if (must || items.length > queued(id).length) return false; }
  queues.set(id, items); return true;
}
// A question or approval still waiting for an answer in this chat.
const asking = perChat((events) => {
  const open = new Set<string>();
  for (const event of events) {
    const kind = String(event.type), request = String((event.data as Json | undefined)?.request);
    if (kind === 'approval' || kind === 'question') open.add(request);
    else if (kind === 'answered') open.delete(request);
    else if (ASK_ENDS.includes(kind)) open.clear();
  }
  return open.size > 0;
});
// P4: the messages the daemon holds for this chat (Steer or Queue mid-turn), read from its events as the desktop reads
// them: a user event sends the held ones it names. Whether a turn runs is the Chats list's reading (digest), so the top
// bar's "Working…" and the Stop button never disagree.
const running = (id: string) => (digest().get(id)?.run ?? 'idle') !== 'idle';
const turn = perChat((events) => {
  const held = new Map<string, { text: string; when: string; at: number }>();
  for (const event of events) {
    const kind = String(event.type), data = (event.data ?? {}) as Json;
    if (kind === 'user') { for (const sent of Array.isArray(data.held) ? data.held : []) held.delete(String(sent)); }
    else if (['interrupted', 'exited', 'stopped', 'error'].includes(kind)) held.clear();
    else if (kind === 'held') held.set(String(data.id), { text: String(data.text), when: String(data.when), at: Number(event.at) });
    else if (kind === 'unheld') held.delete(String(data.id));
    else if (kind === 'held-text') { const item = held.get(String(data.id)); if (item) { item.text = String(data.text); if (data.when) item.when = String(data.when); } } // A2 step 3: edited in the window
  }
  return { held };
});
// The send button, as the desktop's: during a turn an empty box makes it Stop (the text stays yours), and text goes
// in with Steer (after the current step) or, from the Queue button beside it, after the turn.
// F4 item 11: the draft goes to storage once typing pauses, not on every key; a hidden page or the sign-in writes it at once.
// O262: only the chats this tab changed are written, into what storage holds now: a tab's whole snapshot, loaded once, wrote
// back other chats' drafts as they were when it opened (a message another tab had moved out of its box came back). false:
// storage refused the write.
function keepDraft() {
  clearTimeout(draftTimer); if (!draftsDirty.size) return true;
  let all: Record<string, unknown> = {};
  try { const now = JSON.parse(localStorage.getItem('p9-drafts') ?? '{}'); if (now && typeof now === 'object' && !Array.isArray(now)) all = now; } catch {}
  for (const id of draftsDirty) { const text = drafts.get(id); if (text) all[id] = text; else delete all[id]; }
  try { if (Object.keys(all).length) localStorage.setItem('p9-drafts', JSON.stringify(all)); else localStorage.removeItem('p9-drafts'); localStorage.removeItem('p9-draft'); } catch { return false; }
  draftsDirty.clear(); return true;
}
function setDraft(id: string, text: string) {
  if (!id || (drafts.get(id) ?? '') === text) return;
  if (text.trim()) drafts.set(id, text); else drafts.delete(id);
  draftsDirty.add(id); clearTimeout(draftTimer); draftTimer = setTimeout(keepDraft, 400);
}
// Another tab's draft write: the chats this tab has not changed since take it (the box too, when it still shows what was stored).
addEventListener('storage', (event) => {
  if (event.key !== 'p9-drafts') return;
  let all: Record<string, unknown> = {}; try { all = JSON.parse(event.newValue ?? '{}') ?? {}; } catch {}
  const box = one<HTMLTextAreaElement>('#prompt');
  for (const id of new Set([...drafts.keys(), ...Object.keys(all)])) {
    if (draftsDirty.has(id) || (id === boxFor && box.value !== (drafts.get(id) ?? ''))) continue;
    const text = typeof all[id] === 'string' ? all[id] as string : '';
    if (text.trim()) drafts.set(id, text); else drafts.delete(id);
    if (id === boxFor) { box.value = text; label(); }
  }
});
// O61: a chat's unsent text, read and changed by chat, never through whichever chat the box shows: a send answered, or a
// message handed back, after the reader opened another chat must not touch that other chat's text.
function editDraft(id: string, change: (text: string) => string) {
  const box = one<HTMLTextAreaElement>('#prompt'), text = change(id === boxFor ? box.value : drafts.get(id) ?? '');
  setDraft(id, text);
  if (id === boxFor) { box.value = text; label(); }
}
const putBack = (id: string, text: string) => editDraft(id, (now) => text + (now ? '\n' + now : ''));
addEventListener('pagehide', keepDraft); document.addEventListener('visibilitychange', () => { if (document.hidden) keepDraft(); });
function label() {
  const id = openId, send = one<HTMLButtonElement>('#composer button[type="submit"]');
  const local = !navigator.onLine || asking(id) || queued(id).length > 0, busy = !local && running(id);
  const empty = !one<HTMLTextAreaElement>('#prompt').value.trim() && !boxFiles(id).length && !(quotes.get(id) ?? []).length;
  const again = sending.has(id) && !going.has(id); // O262: any send button sends that one again first
  const box = one<HTMLTextAreaElement>('#prompt');
  if (id === boxFor) setDraft(id, box.value);
  box.placeholder = 'Message ' + agentName(provider(id));
  // The box grows with its text from one line to six (phone.css caps it), then scrolls; every change of the text ends
  // here. ponytail: by hand, as iOS Safari has no field-sizing.
  // O63: measured only when the text changed, and the chat's place is put back: the measure makes the box one line for a
  // moment, the chat grows by the difference, and at the bottom the browser moved it up by that much on every key.
  if (lastSized !== box.value) {
    const chat = one<HTMLElement>('#chatBody'), top = chat.scrollTop; lastSized = box.value;
    box.style.height = 'auto'; box.style.height = box.scrollHeight + box.offsetHeight - box.clientHeight + 'px';
    // At the bottom it stays at the bottom, in the same task as the key (a taller box makes the chat shorter).
    const to = stuck ? chat.scrollHeight : top; if (chat.scrollTop !== to) chat.scrollTop = to;
  }
  // O262 round 3: Stop stays while a send has no answer (the agent may be working on it); its card's Send again is the retry.
  if (busy && empty && send.dataset.stop !== 'true') stopSince = Date.now();
  send.dataset.stop = String(busy && empty);
  if (!busy && one('#composerNote').textContent === STOP_AGAIN) note(); // the turn ended: nothing left to stop
  one('#send .vh').textContent = busy && empty ? 'Stop' : again ? 'Send again' : busy ? 'Steer' : local ? 'Queue message' : 'Send message';
  // P18: the slim card over the box says a send goes into a running turn, and how (Steer is the arrow's default).
  one<HTMLElement>('#midTurn').hidden = !busy || empty || again;
  renderSending();
  one('#midTurnLabel').textContent = agentName(provider(id)) + ' is working';
}
// O109: the waiting messages are one line, "N queued", that opens to the list with a Take back on each; 30 of them used
// to be 30 full rows that pushed the box off the screen. Open or closed is kept across redraws (each event redraws).
let queueOpen = false, queueSig = '';
function renderQueue() {
  const id = openId, items = queued(id), held = [...turn(id).held], box = one<HTMLElement>('#queued'), count = items.length + held.length;
  box.hidden = !count;
  const rows = held.map(([key, item]) => `<article class="event tool"><b>${item.when === 'queue' ? 'Queued' : 'After this step'}</b><p>${escape(item.text)}</p><button type="button" class="quiet" data-unhold="${escape(key)}">Take back</button></article>`).join('')
    + items.map((item) => `<article class="event tool"><b>Queued</b><p>${escape(item.text)}</p><button type="button" class="quiet" data-unqueue="${escape(item.qid)}">Take back</button></article>`).join('');
  // O125 (4), as the desktop's strip: how long the oldest has waited, held or kept here, so a stuck queue shows. One kept
  // by an older build has no time and adds to the count only.
  const oldest = Math.min(...[...held.map(([, item]) => item.at), ...items.map((item) => item.at)].map((at) => Number(at) || Infinity));
  const html = `<details${queueOpen ? ' open' : ''}><summary>${count} queued${oldest < Infinity ? ', oldest waiting ' + ageOf(oldest) : ''} ▸</summary><div class="list">${rows}</div></details>`;
  if (html !== queueSig) { queueSig = html; box.innerHTML = html; } // unchanged, the open list keeps its scroll
  tickQueue(!!count && !!openId);
}
// The age ticks while nothing else redraws (a stuck queue is exactly that case): one timer while an open chat has a queue,
// stopped when the queue empties or the chat closes (the next tick sees no open chat); hidden, a tick skips. Unchanged text
// redraws nothing. A chat switch redraws (render), so the timer follows the open chat; there is never a second one. data-tick
// says it runs (phone-continue 'O125 tick').
let queueTick = 0;
function tickQueue(on: boolean) {
  if (on === !!queueTick) return;
  if (on) queueTick = window.setInterval(() => { if (!openId) tickQueue(false); else if (!document.hidden) renderQueue(); }, 15000);
  else { clearInterval(queueTick); queueTick = 0; }
  one<HTMLElement>('#queued').dataset.tick = on ? 'on' : '';
}
// Back from a hidden tab the age is current at once, not up to a tick late.
document.addEventListener('visibilitychange', () => { if (!document.hidden && queueTick) renderQueue(); });
one<HTMLElement>('#queued').addEventListener('toggle', (event) => { queueOpen = (event.target as HTMLDetailsElement).open; queueSig = ''; }, true);
let draining = false, rerun = false; // rerun: a wake while a drain ran (a turn's end) runs it once more after
const retryAt = new Map<string, number>(); // per chat: no queued send before this time (drain())
const backoff = new Map<string, number>(); // per chat: the last wait after a refusal; cleared by an answer that is final
const ends = new Map<string, number>(); // per chat: turn ends seen (listen()), so drain() knows one came during its request
async function drain() {
  if (draining) { rerun = true; return; }
  if (!navigator.onLine) return;
  draining = true;
  let sent = false;
  try {
    for (const chat of state.conversations) {
      const id = String(chat.id);
      if (Date.now() < (retryAt.get(id) ?? 0)) continue;
      for (let next = queued(id)[0]; next && !asking(id); next = queued(id)[0]) {
        const { qid, pick, spends, ...body } = next, seen = ends.get(id);
        const result = await mutate('/chat/' + encodeURIComponent(id) + '/prompt', { ...body, when: 'queue' }, 0, qid); // O267: its qid is its operation, across reloads
        // O62: refused because the turn is still ending (a Stop just pressed: the daemon holds nothing for a turn that is
        // stopping). The message stays queued and goes a moment later; it used to come back into the box as "Not sent".
        if (result.status === 409 && (result.body.error === 'turn-running' || result.body.error === 'outcome-unknown')) {
          // O267: turn-running is the daemon's answer, final for that operation ID (a retry under it gets the same refusal back),
          // so the message takes a new one. outcome-unknown is no answer: it keeps its ID, and the daemon replays what happened.
          // Round 4: the new ID is used only once storage holds it (must), so a reload never sends under one it lost; refused,
          // the message keeps its old ID, whose retry is the daemon's stored refusal again, sending nothing.
          if (result.body.error === 'turn-running' && !keepQueue(id, queued(id).map((item) => item.qid === qid ? { ...item, qid: crypto.randomUUID() } : item), true) && id === openId) note('Still queued: this phone\'s storage is full, so it cannot try again yet.');
          if (ends.get(id) !== seen) continue; // the turn ended while this was asked: try again now, not after a wait
          // Each fresh ID is one more of the phone's operations per hour: waits double from 2 s to 60 s while the turn runs.
          const wait = Math.min(60000, (backoff.get(id) ?? 1000) * 2);
          backoff.set(id, wait); retryAt.set(id, Date.now() + wait); setTimeout(() => void drain(), wait + 100); break;
        }
        // Any other answer is final for this message: it went, or the daemon refused it and says why (the text goes back in its chat's box).
        keepQueue(id, queued(id).filter((item) => item.qid !== qid)); backoff.delete(id);
        // O209: taken from the queue, the picks it carried are in effect, so a newer pick of the same value is spent now (as a send taken at once).
        if (result.status === 202) { sent = true; if (spends) spend(id, new Map(Object.entries(spends))); }
        else { putBack(id, next.text); dropRefused(id, (body as { model?: string }).model, pick); if (id === openId) { note(`Not sent: ${result.body.error ?? result.status}`); render(); } }
      }
    }
  } catch { /* a lost request keeps its message and its ID; the next drain sends it again */ }
  finally { draining = false; }
  // O267 review 6: a wake that came during this drain runs first, so a refresh that fails or stalls cannot hold it back.
  if (rerun) { rerun = false; void drain(); }
  if (sent) { await fetchEvents().catch(() => {}); render(); } else renderQueue();
}
one<HTMLElement>('#queued').onclick = async (event) => {
  const hold = (event.target as Element).closest<HTMLButtonElement>('button[data-unhold]');
  if (hold) {
    // A held one comes back into the box only once the daemon has let it go (it may just have been sent).
    const id = openId, item = turn(id).held.get(hold.dataset.unhold!);
    // O62: with a deadline, and a line when it did not work: the tap used to wait for good on a request that never answered.
    hold.disabled = true;
    try {
      const result = await mutate('/chat/' + encodeURIComponent(id) + '/unhold', { held: hold.dataset.unhold }, SEND_DEADLINE);
      if (result.status === 200 && item) putBack(id, typeof result.body.text === 'string' ? result.body.text : item.text); // the daemon's words: an edit may be newer than this copy
      else if (result.status !== 200 && result.status !== 409) note(`Not taken back: ${result.body.error ?? result.status}`); // 409: it was sent already, and the events show it
    } catch (error) { hold.disabled = false; note(`Not taken back: ${(error as Error).message === 'timeout' ? `no answer from P9 after ${SEND_DEADLINE / 1000} seconds` : 'P9 could not be reached'}. It is still waiting; tap Take back to try again.`); return; }
    await fetchEvents().catch(() => {}); render(); return;
  }
  const button = (event.target as Element).closest<HTMLButtonElement>('button[data-unqueue]'); if (!button) return;
  const id = openId, item = queued(id).find((entry) => entry.qid === button.dataset.unqueue); if (!item) return;
  if (!keepQueue(id, queued(id).filter((entry) => entry.qid !== item.qid), true)) { note('Not taken back: this phone\'s storage refused the change. It is still queued.'); return; }
  putBack(id, item.text); renderQueue();
};
// P4: one tap sends with the keyboard open. The send button never takes focus, so the box keeps it: no blur, no
// keyboard closing and the layout jumping under the finger to eat the tap (focus moves on mousedown, which a tap
// also fires).
for (const button of document.querySelectorAll<HTMLButtonElement>('#composer button[type="submit"], button[form="composer"]')) for (const type of ['pointerdown', 'mousedown']) button.addEventListener(type, (event) => event.preventDefault());
async function submitFromBox(event: Event) {
  event.preventDefault(); const id = openId; const input = one<HTMLTextAreaElement>('#prompt');
  const art = artSending; artSending = null; // item 19: an artifact's comments, sent here as text only; the box and its images stay
  const submitter = (event as SubmitEvent).submitter as HTMLButtonElement | null, stop = submitter?.dataset.stop === 'true'; // what the tapped button was: forgetSent's redraw can turn Send into Stop
  if (art === null) forgetSent(); // O264: a file another tab sent does not go again, even when this tab missed the storage event (a frozen page)
  // O262: a send with no answer yet goes again first, as itself (its body, files and operation ID), whatever the box holds now.
  const waiting = fresh(id);
  const images = art === null ? boxFiles(id) : [];
  // A2 step 6b: the chat's quotes go first, each with its comment (helpers.mjs quoted). A slash command goes as typed and
  // its quotes stay for the next message. ponytail: any text starting with / counts as a command here.
  const typed = (art ?? input.value).trim(), qs = art === null && !typed.startsWith('/') ? [...quotes.get(id) ?? []] : []; // a copy: the list can change while this is on its way
  // O21: Stop only when the box is empty at the tap. data-stop is from the last redraw, and text can reach the box with
  // no input event (a keyboard's own insert, dictation): that tap then stopped the turn, or did nothing, and sent nothing.
  if (id && stop && art === null && !input.value.trim() && !images.length && !qs.length) {
    // The button turned from Send into Stop under the finger (a second tap on Send, or a run that just started): not a stop.
    if (Date.now() - stopSince < STOP_GUARD) { note(STOP_AGAIN); return; }
    note();
    const result = await mutate('/chat/' + encodeURIComponent(id) + '/cancel', { reason: 'phone-stop' }, SEND_DEADLINE);
    if (result.body.error === 'no-turn') note('Nothing to stop: the turn had already ended.');
    else if (result.status !== 200) note(`Not stopped: ${result.body.error ?? result.status}`);
    void fetchEvents().then(render, () => {}); return; // not awaited: the one-submit guard must not wait on a read
  }
  if (waiting) { // after Stop (O262 round 3): a send with no answer never takes Stop away
    if (art !== null) { note('Your last message has no answer yet. Send it again or take it back first.'); return false; }
    if (waiting.expired) { note(EXPIRED); return false; }
    return post(id, waiting);
  }
  if (art === null && id && adding.has(id)) { note('Still attaching a file. Send again in a moment.'); return false; }
  const text = quoted(qs, typed);
  // O21: no silent exit; a tap that sends nothing says why under the box.
  if (!id || (!text && !images.length)) { note(!id ? 'Not sent: no chat is open.' : 'Nothing to send: the box is empty.'); return false; }
  note(); one<HTMLElement>('#slash').hidden = true; // an earlier why is not about this send
  // O246: "As set" sends the mode it shows when pressed, as the desktop does (sentMode), the lock's too, so neither a wider
  // mode another sender's message sets just ahead of this one nor an unlock before its turn is what it runs in. The live lock
  // still narrows it at its turn. None reported yet: none.
  // Round 4: what it shows is what was drawn (dataset.shown), not the events read since: a mode event polled with a turn's end
  // is in the events while the relist before the redraw is still on its way.
  const shown = one<HTMLSelectElement>('#mode'), drawn = shown.dataset.for === id ? shown.dataset.shown || undefined : picksOf(id).set?.name;
  const mode = shown.value || sentMode(provider(id), drawn), model = one<HTMLSelectElement>('#model');
  const config = Object.fromEntries([...document.querySelectorAll<HTMLSelectElement>('#pickers select')].filter((pick) => pick.value !== pick.dataset.current).map((pick) => [pick.dataset.config!, pick.value]));
  const body = { text, ...(mode && { mode }), ...(model.value && model.value !== model.dataset.current && { model: model.value }), ...(Object.keys(config).length && { config }) };
  const picked = new Map([...chosen.get(id) ?? []].map(([key, pick]) => [key, pick.value])); // what goes with this send; a pick made while it is on its way is the next message's
  // O206, O209: which picks this send carries, each by its pid, so a refusal clears those and not newer ones of the same value.
  const pids = Object.fromEntries([...chosen.get(id) ?? []].map(([key, pick]) => [key, pick.pid ?? ''])), sentPick = pids.model;
  // Behind a queued message it queues too, so they go in the order typed. Attachments are not queued (up to 12 MiB does not
  // fit this phone's storage): they stay attached and the box says why.
  if (!navigator.onLine || asking(id) || queued(id).length) {
    if (images.length) { note('Not sent: attachments go only with a message sent now. Send again when the agent is free' + (navigator.onLine ? '.' : ' and the phone is online.')); return; }
    if (!keepQueue(id, [...queued(id), { qid: crypto.randomUUID(), at: Date.now(), ...(sentPick && { pick: sentPick }), ...body }])) { note('Not queued: this phone\'s storage is full. Your message is still in the box.'); return; }
    spend(id, picked); if (art === null) input.value = ''; dropQuotes(id, qs); renderQueue(); label(); void drain(); return true;
  }
  // P18: Interrupt goes as when 'now': the daemon stops the turn and sends this first (O255), in one request, so there is no
  // wait here for the turn to end that a reload could cut in two. Mid-turn the default is Steer.
  const when = running(id) ? (submitter?.dataset.when ?? 'steer') : undefined;
  // O262: from the tap on, this send is its own record (its own key, written now) and the box is the next message. The record is
  // written first, then the emptied box, in the same task, so no code runs between them; either refused (storage full), nothing
  // is sent and the box is as it was.
  const artOf = art !== null && ART.state ? { state: ART.state, sent: [...ART.state.comments ?? []] } : undefined;
  const kept: Sending = { op: crypto.randomUUID(), body: { ...body, ...(when && { when }) }, typed, files: images.map((image) => image.id!), pids, picked: [...picked], qs, ...(art !== null && { art: true }), ...(artOf && { artOf }) };
  const full = () => note('Not sent: this phone\'s storage for P9 is full, so the message could not be kept while it is on its way. It is still in the box.');
  // O262 round 3: another window's send in this chat is never written over: its card is shown, and this message stays in the box.
  if (!keepSending(id, kept, null)) { if (fresh(id)) { label(); renderAttached(); note('Not sent: another window has a message on its way in this chat, shown above. Yours is still in the box.'); } else full(); return false; }
  sending.set(id, kept);
  if (art === null) { const was = id === boxFor ? input.value : drafts.get(id) ?? ''; setDraft(id, ''); if (!keepDraft()) { setDraft(id, was); sending.delete(id); keepSending(id, undefined, kept.op); full(); return false; } if (id === boxFor) input.value = ''; }
  if (art === null) dropQuotes(id, qs);
  label(); renderAttached(); return post(id, kept, true);
}
// O262: a send on its way, or one that got no answer, kept apart from the box: in memory, and in its own storage key per chat
// (p9-sending:<chat>, keepSending), written at once whenever it changes, so no other tab's write and no timer can drop it or
// bring it back. op: its operation ID, the same on every try, so the daemon replays a try that did arrive ('' for one kept by
// the build before: legacyOp). files: the ids of the attached files that go with it; they stay in the chat's attached list
// (and its IndexedDB) but are not the box's (boxFiles) until it is answered. qs, artOf: in memory only (its quotes; an
// artifact's comments as they were sent). expired: the daemon no longer knows if it arrived, so it can only be taken back.
// login: a sign-in ended it; sigs: the build before's files, by size and end, until the file store is read (adoptSigs).
type Sending = { op: string; body: Json; typed: string; files: string[]; pids: Record<string, string>; picked: [string, string][]; qs?: Quote[]; art?: true;
  artOf?: { state: { comments?: unknown[]; sel?: string; refresh?: () => void }; sent: unknown[] }; expired?: true; login?: true; sigs?: string[] };
type Picks = [string, { base: string; value: string; pid?: string }][];
const sendKey = (id: string) => 'p9-sending:' + id;
// O262 round 3: a write or a removal goes only over the record it expects (expect: that send's operation ID, null for none), so a late
// answer for an old send never erases or writes over a newer one, another tab's included. false: refused (storage full, or not that record).
function keepSending(id: string, kept: Sending | undefined, expect: string | null = kept?.op ?? null) {
  try {
    if ((readSending(localStorage.getItem(sendKey(id)))?.op ?? null) !== expect) return false;
    if (!kept) localStorage.removeItem(sendKey(id));
    else { const { qs: _, artOf: __, ...stored } = kept; localStorage.setItem(sendKey(id), JSON.stringify({ ...stored, picks: [...chosen.get(id) ?? []] })); }
    return true;
  } catch { return false; }
}
function readSending(raw: string | null) {
  let kept: (Sending & { picks?: Picks }) | null = null; try { kept = JSON.parse(raw ?? 'null'); } catch {}
  if (typeof kept?.op !== 'string' || !kept.body || typeof kept.body !== 'object') return undefined;
  return { ...kept, typed: String(kept.typed ?? ''), files: Array.isArray(kept.files) ? kept.files : [], pids: kept.pids ?? {}, picked: Array.isArray(kept.picked) ? kept.picked : [] };
}
// The chat's send as storage has it now: another tab may have settled it, or made one this tab missed (a frozen page misses the
// storage event). This tab's memory-only parts of the same send stay with it.
function fresh(id: string) {
  if (going.has(id)) return sending.get(id);
  let raw: string | null; try { raw = localStorage.getItem(sendKey(id)); } catch { return sending.get(id); }
  const now = readSending(raw), was = sending.get(id);
  if (!now) sending.delete(id);
  else { const { picks: _, ...send } = now; sending.set(id, was?.op === send.op ? { ...send, qs: was.qs, artOf: was.artOf } : send); }
  return sending.get(id);
}
addEventListener('storage', (event) => {
  if (event.key === null) for (const id of [...sending.keys()]) fresh(id);
  else if (event.key.startsWith('p9-sending:')) fresh(event.key.slice('p9-sending:'.length));
  else return;
  label(); renderAttached();
});
function boxFiles(id: string) { const out = new Set(sending.get(id)?.files); return (attached.get(id) ?? []).filter((image) => !out.has(image.id ?? '')); }
const EXPIRED = 'P9 no longer knows whether this message arrived. Check the chat: if it is not there, take it back and send it again.';
// Only an answer ends a send: accepted, it leaves; refused, its text goes back in the box above what is there now (nothing is
// ever taken out of the box); no answer, it stays, shown over the box with Send again and Take back.
async function post(id: string, kept: Sending, first = false) {
  if (kept.sigs) { if (!attachedRead) { note('Its files are still loading on this phone. Send again in a moment.'); return false; } adoptSigs(); }
  const files = kept.files.map((file) => (attached.get(id) ?? []).find((image) => image.id === file));
  if (files.some((file) => !file)) return lookUp(id, kept, files);
  if (!kept.op && !await legacyOp(id, kept, files as Attached[])) return false;
  if (kept.login) { delete kept.login; keepSending(id, kept); }
  going.add(id); label();
  let result: { status: number; body: Json };
  try { result = await mutate('/chat/' + encodeURIComponent(id) + '/prompt', { ...kept.body, ...attachBody(files as Attached[]) }, SEND_DEADLINE, kept.op); }
  // A 401 never reaches the daemon's operations, so on a send's first try it never ran: the message goes back in the box, for after
  // the sign-in. O262 review: on a retry it is not "never ran" (an earlier try may have landed and lost its answer), so the send
  // stays, with its operation ID, for Send again after the sign-in: the daemon replays it if it did land, and runs it once if not.
  catch (error) {
    if ((error as Error).message === 'login-required' && !(first && settle(id, kept.op, () => giveBack(id, kept)))) { kept.login = true; keepSending(id, kept); }
    throw error;
  }
  finally { going.delete(id); label(); }
  // O262 round 3: on a retry, a refusal from in front of the daemon's operations (403, the lock's 423) or a 5xx, which a proxy gives
  // too, says nothing of an earlier try that may have landed: the send stays, with its ID, as after a 401. A first try never landed.
  if (!first && (result.status === 403 || result.status === 423 || result.status >= 500)) { note(`Not sent yet: P9 did not take this try (${result.body.error ?? result.status}). It stays on its card; tap Send again later. It will not go twice.`); return false; }
  return answered(id, kept, files, result);
}
// O262 review: a file the send carries is gone from this phone (a reload before the file store took it, or another tab sent it),
// so its body cannot be built again. The daemon says what became of its operation: an answer settles it as a replay would; one
// that never arrived can only be taken back (and its files attached again).
async function lookUp(id: string, kept: Sending, files: (Attached | undefined)[]) {
  if (!kept.op && !await legacyOp(id, kept)) return false;
  going.add(id); label();
  let found: Json;
  try { found = await request('/operation/' + encodeURIComponent(kept.op), deadline(SEND_DEADLINE)).catch((error) => { if (error?.status === 404) return { state: 'unknown' }; throw error; }); }
  finally { going.delete(id); label(); }
  if (found.state === 'done') { let body: Json = {}; try { body = JSON.parse(String(found.body ?? '{}')) ?? {}; } catch {} return answered(id, kept, files, { status: Number(found.status), body }); }
  if (found.state === 'expired' || found.state === 'running') return answered(id, kept, files, { status: 409, body: { error: found.state === 'expired' ? 'operation-expired' : 'outcome-unknown' } });
  note(GONE); return false;
}
// A send kept by the build before O262 (p9-inflight) has no operation ID of its own: that build's mutate kept it in p9-pending under
// the body's key, so the same body finds the same ID, and the daemon replays the first try if it arrived.
// O262 round 3: its ID is kept even marked used (a 401 on a retry; an earlier try may have landed). O262 round 4: only the same body
// names it. The chat's one other kept prompt ID can be an earlier send that landed (that build dropped it only after a 202), so with no
// body to match (a file gone: files undefined) the send stays on its card to be taken back; with its files and no match, a new ID.
const GONE = 'P9 has no answer for this message yet. It may still arrive; check the chat before sending again. Its files are gone from this phone: take it back and attach them again.';
async function legacyOp(id: string, kept: Sending, files?: Attached[]) {
  const path = '/chat/' + encodeURIComponent(id) + '/prompt';
  const known = files && keepPending('')[await opKey(path, JSON.stringify({ ...kept.body, ...attachBody(files) }))];
  if (!known && !files) { note(GONE); return false; }
  kept.op = known?.id ?? crypto.randomUUID();
  if (keepSending(id, kept, '')) return true;
  kept.op = ''; note('Not sent: this phone\'s storage for P9 is full. Your message stays on its card.'); return false;
}
function answered(id: string, kept: Sending, files: (Attached | undefined)[], result: { status: number; body: Json }) {
  // O262 round 5: a late 202 still means its files went, so they are tombstoned even when another tab owns the card now (the
  // storage event takes them out of that tab's box); nothing else of the card, draft or queue is touched.
  if (stale(id, kept.op)) { if (result.status === 202) markSent(kept.files); return false; }
  const error = result.body.error;
  // 'outcome-unknown' is the daemon still running the first try: not an answer, so the send stays as it is.
  if (error === 'outcome-unknown') { note('Not sent yet: P9 is still working on your first try. Tap Send again in a moment; it will not go twice.'); return false; }
  // O262 review: the daemon has this operation but no answer to replay (dropped after a week, or another body under its ID), so it
  // may have arrived. Send again cannot tell; it stays, to be taken back once the chat shows whether it is there.
  if (error === 'operation-expired' || error === 'operation-reused') { kept.expired = true; keepSending(id, kept); note(EXPIRED); label(); return false; }
  const picked = new Map(kept.picked), lost = files.some((file) => !file);
  // O61, O62: the picks that went with it are no longer unsent: what the agent reports is the setting again.
  // O264: its files are marked sent before the send leaves, so a page killed in between cannot send them again.
  if (result.status === 202) {
    if (!settle(id, kept.op, () => markSent(kept.files))) { note('Sent, but this phone\'s storage for P9 is full, so it could not note its files as sent. Free some space, then tap Send again; it will not go twice.'); return false; }
    spend(id, picked);
    const left = (attached.get(id) ?? []).filter((image) => !kept.files.includes(image.id ?? '')); if (left.length) attached.set(id, left); else attached.delete(id);
    // An artifact's comments sent from the card's Send again leave the artifact too, as its own send's answer takes them.
    if (kept.artOf) { const { state, sent } = kept.artOf; state.comments = (state.comments ?? []).filter((comment) => !sent.includes(comment)); state.refresh?.(); }
    note(); renderAttached(); void fetchEvents().then(render, () => {}); return true; // the read is not awaited: the guard releases when the send is settled
  }
  // Refused mid-turn (the agent takes no steering, or the turn is stopping or just ended): the message waits for the turn's end in the
  // phone's own queue, as the desktop does. Attachments do not queue, so a send with files comes back to the box instead.
  if (result.status === 409 && error === 'turn-running' && !kept.art && !kept.files.length) {
    const { when: _, ...plain } = kept.body;
    if (!settle(id, kept.op, () => keepQueue(id, [...queued(id), { qid: crypto.randomUUID(), at: Date.now(), ...(kept.pids.model && { pick: kept.pids.model }), spends: Object.fromEntries(picked), ...plain as { text: string } }]))) { note('Not queued: this phone\'s storage for P9 is full. Your message stays on its card.'); return false; }
    spend(id, picked, kept.pids); note(); renderQueue(); void drain(); return true;
  }
  const why = result.status === 409 && error === 'turn-running' ? 'Not sent: attachments go only when the agent is free. Your message is back in the box; send it again when the turn has ended.'
    : error === 'updating' ? 'Not sent: P9 is updating and restarts in a moment. Send again in a minute.' : chatFailed('prompt', result.body, 0) ?? `Not sent: ${error ?? result.status}`;
  if (!settle(id, kept.op, () => giveBack(id, kept))) { note(why + ' This phone\'s storage for P9 is full, so it stays on its card for now.'); return false; }
  note(why + (lost ? ' Its files were not kept on this phone: attach them again.' : ''));
  dropRefused(id, (kept.body as { model?: string }).model, kept.pids.model); render();
}
// Ends a send only once where its message goes now is stored: put writes that at once (the box's draft, the queue, or the sent
// files' tombstones) and says whether storage took it. Refused, the send stays, so a message is never in neither place.
function settle(id: string, op: string, put: () => boolean) {
  if (stale(id, op) || !put()) { label(); return false; }
  // O262 round 3: only this operation's record goes; a newer send (another tab's) stays, and this tab shows it (fresh).
  keepSending(id, undefined, op); if (sending.get(id)?.op === op) sending.delete(id); fresh(id); label(); if (id === openId) renderAttached(); return true;
}
// O262 round 4: whose the card is comes first. Another tab took this send back, or made a newer one: this answer is not its to end, so
// nothing goes to the box, the queue or the sent files, and the card is redrawn from storage. Read here, not by fresh (on its way, fresh
// keeps this tab's copy); no await between this and the write, so no other tab's change falls in between.
function stale(id: string, op: string) {
  let now: string | undefined; try { now = readSending(localStorage.getItem(sendKey(id)))?.op; } catch {}
  if (now === op) return false;
  if (sending.get(id)?.op === op) sending.delete(id);
  fresh(id); label(); if (id === openId) renderAttached(); return true;
}
// A send that did not go, back in its chat's box above anything typed since, written at once; its files are the box's again (they
// were never out of the chat's list), its quotes chips again. An artifact's comments stay with the artifact.
function giveBack(id: string, kept: Sending) {
  if (kept.art && kept.artOf) return true; // O262 round 3: with its editor state gone (a reload), its comments' text goes to the box
  const text = kept.qs ? kept.typed : String(kept.body.text ?? '');
  if (text) {
    const box = one<HTMLTextAreaElement>('#prompt'), before = id === boxFor ? box.value : drafts.get(id) ?? '', after = text + (before ? '\n' + before : '');
    setDraft(id, after); if (!keepDraft()) { setDraft(id, before); return false; }
    if (id === boxFor) box.value = after;
  }
  if (kept.qs?.length) quotes.set(id, [...kept.qs, ...quotes.get(id) ?? []]);
  return true;
}
// The send over the box: what it is and whether it is on its way. With no answer, Send again (any send button does the same) and
// Take back, which puts it in the box.
function renderSending() {
  const kept = sending.get(openId), box = one<HTMLElement>('#sending'), on = going.has(openId);
  const what = kept ? kept.typed || (kept.files.length ? `${kept.files.length} file${kept.files.length === 1 ? '' : 's'}` : String(kept.body.text ?? '')) : '';
  const title = on ? 'Sending' : kept?.expired ? 'Check the chat' : kept?.login ? 'Sign-in ended' : 'No answer yet';
  const again = on || kept?.expired ? '' : '<button type="submit" form="composer" class="quiet" data-retry>Send again</button>';
  const html = !kept ? '' : `<article class="event tool"><b>${title}</b><p>${escape(what)}</p>${again}${on ? '' : '<button type="button" class="quiet" data-take>Take back</button>'}</article>`;
  box.hidden = !kept; if (html !== sendingSig) box.innerHTML = sendingSig = html;
}
// Its buttons keep the box's focus as the send button does (P4), so a tap does not close the keyboard.
for (const type of ['pointerdown', 'mousedown']) one<HTMLElement>('#sending').addEventListener(type, (event) => { if ((event.target as Element).closest('button')) event.preventDefault(); });
one<HTMLElement>('#sending').addEventListener('click', (event) => {
  if (!(event.target as Element).closest('[data-take]') || going.has(openId)) return;
  const id = openId, kept = fresh(id);
  if (!kept) { label(); note('That message was already settled in another window.'); return; }
  if (!settle(id, kept.op, () => giveBack(id, kept))) { note('Not taken back: this phone\'s storage for P9 is full. It stays on its card.'); return; }
  note('Taken back. If it reached P9 before, it is in the chat, or held there to go in when the current step or turn ends; sending it again would send it twice.');
});
// O204 review 1: a send refused for good took no model, so its pick is not pending any more and the select goes back to the running
// model. A newer pick made while it was on its way is the user's next choice: it stays, pending, even when it names the same
// model again (O206: matched by the pick's own pid, not its value).
function dropRefused(id: string, value: string | undefined, pid: string | undefined) {
  if (!value) return;
  const own = chosen.get(id), model = one<HTMLSelectElement>('#model');
  if (pid && own?.get('model')?.pid === pid) { own.delete('model'); if (!own.size) chosen.delete(id); }
  if (id === openId && !chosen.get(id)?.has('model') && model.value === value) model.value = model.dataset.current ?? '';
  barSig = '';
}
// Round 1 review: two taps while the first send is still in flight both read the same box and sent the message twice (also
// through the queue fallback above). One submit at a time; a second tap does nothing until the first has settled.
// Round 2 review: the guard must always let go, so a send has a deadline (SEND_DEADLINE, in mutate) and the read after it is not awaited.
// A send that gets no answer keeps its text, files and operation ID (O262: its own record, Sending); Send again is the same operation.
const SEND_DEADLINE = 30000;
// Round 5 review: the picks hold the settings the user chose, never the adapter's own redraws (they set values, not choices).
// Per chat and setting: `base` is what it was before the user's first change, so a setting changed back to it is as if never touched.
// O206: pid names this one pick, so a refused send clears the pick it carried, never a later pick of the same value.
const chosen = new Map<string, Map<string, { base: string; value: string; pid?: string }>>();
function choose(id: string, key: string, value: string, base: string) {
  const own = chosen.get(id) ?? chosen.set(id, new Map()).get(id)!;
  own.set(key, { base: own.get(key)?.base ?? base, value, pid: crypto.randomUUID() });
}
// The picks that went with a send are no longer unsent; one changed since (another value) stays chosen.
// O209: a send moved to the queue has not been taken yet, so each pick it carries (model, mode, config) is spent by its pid: a newer
// pick of the same value (made while it was on its way, or before its retry) stays, and a later refusal of the queued send leaves it.
function spend(id: string, picked: Map<string, string>, queued?: Record<string, string>) {
  const own = chosen.get(id); if (!own) return;
  for (const [key, value] of picked) if (queued ? own.get(key)?.pid === queued[key] : own.get(key)?.value === value) own.delete(key);
  if (!own.size) chosen.delete(id);
}
// O262: the sends kept over a reload, each in its own key, with the picks chosen when last written, so a refusal still clears its own.
// A send kept by the build before (p9-inflight: its text was still in the box, its files still attached) becomes one first, with no
// operation ID yet (legacyOp finds its old one) and its files known by size and end until the file store is read (adoptSigs).
try {
  type Old = { draft: string; sent: Json; pick?: string; pids?: Record<string, string>; picks?: Picks };
  const old = JSON.parse(localStorage.getItem('p9-inflight') ?? '{}') as Record<string, Old>;
  for (const [id, kept] of Object.entries(old && typeof old === 'object' ? old : {})) {
    if (!kept?.sent || typeof kept.sent !== 'object') { delete old[id]; continue; }
    let draft: unknown[] = []; try { draft = JSON.parse(String(kept.draft)); } catch {}
    const text = String(kept.sent.text ?? ''), there = readSending(localStorage.getItem(sendKey(id)));
    // O262 round 3: a move cut short (its record written, its draft not cleared) is finished on the next load; another send's record is left alone.
    if (there && String(there.body.text ?? '') !== text) { delete old[id]; continue; }
    if (!there) {
      // O206: a send kept before picks had a pid gets one here, and that one is the pick it carried, so its refusal still clears it.
      if (kept.picks?.length) chosen.set(id, new Map(kept.picks.map(([key, pick]) => [key, { ...pick, pid: pick.pid ?? crypto.randomUUID() }])));
      // O209: a send kept before pids were kept per key carries its restored picks' pids (the model's own pid if O206 kept one).
      const pids = kept.pids ?? { ...Object.fromEntries([...chosen.get(id) ?? []].map(([key, pick]) => [key, pick.pid!])), ...(kept.pick && { model: kept.pick }) };
      const sigs = Array.isArray(draft[1]) ? draft[1].map(String) : [];
      const send: Sending = { op: '', body: kept.sent, typed: text, files: [], pids, picked: [...chosen.get(id) ?? []].map(([key, pick]) => [key, pick.value]), ...(sigs.length && { sigs }) };
      if (!keepSending(id, send, null)) continue;
    }
    if ((drafts.get(id) ?? '').trim() === text.trim() || (drafts.get(id) ?? '').trim() === String(draft[0] ?? '').trim()) { setDraft(id, ''); if (!keepDraft()) continue; }
    delete old[id]; // moved whole: only a move cut short is tried again, so a send settled since is never made again
  }
  if (old && Object.keys(old).length) localStorage.setItem('p9-inflight', JSON.stringify(old)); else localStorage.removeItem('p9-inflight');
} catch {}
try {
  for (let i = 0; i < localStorage.length; i++) {
    const key = localStorage.key(i) ?? ''; if (!key.startsWith('p9-sending:')) continue;
    const kept = readSending(localStorage.getItem(key)); if (!kept) continue;
    const id = key.slice('p9-sending:'.length), { picks, ...send } = kept;
    if (Array.isArray(picks) && picks.length && !chosen.has(id)) chosen.set(id, new Map(picks));
    sending.set(id, send);
  }
} catch {}
// The build before's files of a send, matched to the attached ones by size and end once the file store is read; one not found is
// missing (post then asks the daemon what became of the send).
function adoptSigs() {
  for (const [id, kept] of sending) {
    if (!kept.sigs) continue;
    const left = [...attached.get(id) ?? []];
    kept.files = kept.sigs.map((sig) => { const at = left.findIndex((image) => image.data.length + ':' + image.data.slice(-64) === sig); return at < 0 ? 'missing:' + sig : left.splice(at, 1)[0].id!; });
    delete kept.sigs; keepSending(id, kept);
  }
}
// The model and the agent's own pickers have no warning: a change is accepted when it fires. (Mode is recorded in its own handler, once its warning is confirmed.)
document.addEventListener('change', (event) => {
  const pick = event.target as HTMLSelectElement;
  if (pick.matches?.('#model, #pickers select')) choose(openId, pick.id === 'model' ? 'model' : 'config:' + pick.dataset.config, pick.value, pick.dataset.current ?? '');
}, true);
let submitting = false;
one<HTMLFormElement>('#composer').onsubmit = async (event) => {
  // O21: a tap while the last send is on its way did nothing and said nothing (a send can wait up to SEND_DEADLINE). A note
  // already there ("Stopping this turn, then sending.") is kept; it says more.
  if (submitting) { event.preventDefault(); if (one<HTMLElement>('#composerNote').hidden) note('Still sending your last message. Wait for it to finish.'); return false; }
  submitting = true;
  // What the tapped button was at the tap: a failed send's redraw can turn it into Stop (O262 round 3: Stop stays with a send kept).
  const stop = ((event as SubmitEvent).submitter as HTMLButtonElement | null)?.dataset.stop === 'true';
  try { return await submitFromBox(event); }
  catch (error) {
    // O62: every failure says why under the box. Only a timeout did; the rest left the text in the box and no word.
    const why = (error as Error).message;
    if (why === 'login-required') return false; // the sign-in page is opening; the text is kept for after it
    const cause = why === 'timeout' ? `no answer from P9 after ${SEND_DEADLINE / 1000} seconds` : why === 'offline' ? 'the phone is offline'
      : (error as Error).name === 'QuotaExceededError' ? "this phone's storage for P9 is full" : 'P9 could not be reached';
    note(stop ? `Not stopped: ${cause}. Tap Stop to try again.` : `Not sent yet: ${cause}. Tap Send again to try again; it will not go twice.`);
    return false;
  }
  finally { submitting = false; }
};
// Why a message or image did not go, under the box (a line in the chat was wiped by the next redraw); a send clears it.
function note(text = '') { const line = one<HTMLElement>('#composerNote'); line.textContent = text; line.hidden = !text; }
// P8: images attach as on the desktop: the + sheet (Photo library, Take photo, File) or a paste, up to four, checked
// and scaled by the desktop's own readImage; 48 px chips with ✕ above the box; A2 step 1: any other file is a chip with its name. Kept per chat until sent; K9: also in this
// phone's IndexedDB (localStorage holds about 5 MB, four images can be 8), so a reload or sign-in keeps them.
function attachedStore(mode: IDBTransactionMode, use: (store: IDBObjectStore) => void) {
  const open = indexedDB.open('p9-attached', 1);
  open.onupgradeneeded = () => open.result.createObjectStore('chats');
  open.onerror = () => { attachedRead = true; };
  open.onsuccess = () => { const db = open.result, tx = db.transaction('chats', mode); use(tx.objectStore('chats')); tx.oncomplete = tx.onerror = () => db.close(); };
}
// A2 step 6b: quote a reply on the phone with the desktop's box and button (quote.mjs, loaded on first use). Quote under a
// reply quotes all of it; text selected in one reply gets a small Comment button beside it (Copy still works). The box's
// Comment adds a chip above the message box: its comment, else the quote's start. The pencil edits the comment, a tap on
// the chip scrolls to its reply and marks it, ✕ removes it. A comment typed and not added is kept as the chip when the box
// closes by leaving (another screen or chat, a tap outside); Cancel drops it. Kept per chat until sent.
// ponytail: in memory only, so a reload drops them (the message box's own text is the only thing a reload keeps).
// The chat it was asked from is still the one on screen, with no sheet over it.
const quoteAlive = (id: string) => () => openId === id && document.body.dataset.view === 'chat' && !one<HTMLDialogElement>('#sheet').open && !document.hidden;
function dropQuotes(id: string, sent: Quote[]) {
  if (!sent.length) return;
  const left = (quotes.get(id) ?? []).filter((q) => !sent.includes(q));
  if (left.length) quotes.set(id, left); else quotes.delete(id);
  if (id === openId) { renderAttached(); label(); }
}
// was: the chip being edited, replaced where it is; read as it is now (quoteNow), after a comment still being added (settle).
function openQuote(id: string, rect: DOMRect, text: string, raw: string, key: string, was?: Quote) {
  import('./quote.mjs').then((m) => {
    const alive = quoteAlive(id); if (!alive()) return;
    m.settle(was); const at = quoteNow(was); if (was && !at) return; was = at ?? undefined; // the chip as it is now
    m.quoteBox({ rect, text, raw, comment: was?.comment, edit: was, alive, back: () => one<HTMLTextAreaElement>('#prompt').focus(),
      add: (q: { text: string; comment: string }, away?: boolean) => {
        const list = [...quotes.get(id) ?? []], n = { text: was?.text ?? q.text, comment: q.comment, key }; // a new list: a send on its way keeps its own
        const now = quoteNow(was); if (was && !now) return; // its ✕ was tapped meanwhile: it stays gone (another edit may have replaced it)
        const i = now ? list.indexOf(now) : -1; if (now) quoteFate.set(now, n);
        if (i >= 0) list[i] = n; else list.push(n); // gone without its ✕ (a send took it): the edit comes back as a chip
        quotes.set(id, list); if (id === openId) { renderAttached(); label(); if (!away) one<HTMLTextAreaElement>('#prompt').focus(); }
      } });
  }, () => note('The quote box did not load. Try again.'));
}
// The reply a chip came from; earlier replies are drawn first if it is above them, up to 600 more (as the desktop's bound:
// the window stays that size while the chat is open, so every redraw would carry them). mark: the marked reply, drawn
// with quote-src again after every patch (render), as a block that changes is drawn afresh. Each jump has its own mark, and a
// second tap restarts it.
const keyed = (key: string) => [...one('#events').children as HTMLCollectionOf<HTMLElement>].find((el) => el.dataset.key === key);
function showQuoted(q: Quote) {
  let el = keyed(q.key);
  // Not drawn: as many earlier blocks as reach it, up to 600 more.
  const all = el || !openId ? [] : itemsOf(build(openId).blocks), at = all.findIndex((item) => item.key === q.key), need = at < 0 ? 0 : all.length - at;
  if (!el && need > windowSize && need - windowSize <= 600) { windowSize = need; render(); el = keyed(q.key); }
  if (!el) { note(need - windowSize > 600 ? 'The reply this quote came from is too far up to jump to.' : 'The reply this quote came from is not on screen any more.'); return; }
  if (mark && mark.key !== q.key) keyed(mark.key)?.classList.remove('quote-src'); // the last jump's mark goes with it
  const m = mark = { key: q.key }; window.setTimeout(() => { if (mark === m) { mark = null; keyed(m.key)?.classList.remove('quote-src'); } }, 1600);
  el.scrollIntoView({ block: 'center', behavior: 'instant' }); el.classList.remove('quote-src'); void el.offsetWidth; el.classList.add('quote-src');
}
one('#events').addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-quote-reply]'), key = button?.closest<HTMLElement>('[data-key]')?.dataset.key;
  const text = key && openId ? build(openId).blocks.find((block) => block.kind === 'agent' && 'b' + block.at === key)?.text : '';
  if (button && key && text) openQuote(openId, button.getBoundingClientRect(), text, text, key);
});
// A selection inside one reply, once it has settled (a long press, then its handles), gets the Comment button.
let selectionWait = 0;
document.addEventListener('selectionchange', () => { clearTimeout(selectionWait); selectionWait = window.setTimeout(commentOnSelection, 300); });
function commentOnSelection() {
  const selection = getSelection(); if (!selection || selection.isCollapsed || !selection.rangeCount || !openId) return;
  const range = selection.getRangeAt(0), from = range.startContainer, reply = (from instanceof Element ? from : from.parentElement)?.closest<HTMLElement>('#events article[data-kind="agent"][data-key]');
  const raw = selection.toString(), text = raw.trim(), id = openId, key = reply?.dataset.key, copy = range.cloneRange();
  if (!reply || !key || !reply.contains(range.endContainer) || !text) return;
  import('./quote.mjs').then((m) => { const alive = quoteAlive(id); if (alive()) m.commentButton({ range: copy, raw, view: body, alive, above: true, pick: (rect: DOMRect) => openQuote(id, rect, text, raw, key) }); }, () => {});
}
let attachedRead = false; // until the kept images are read back, a redraw must not overwrite them with none
// O264: the store's rewrite after an accepted send is not waited for, so a page killed before it lands brought the sent files back
// on reload, and send sent them again. A sent file's id is a tombstone, kept in localStorage first (synchronous) and never retired:
// the launch, every rewrite of the store and every send leave tombstoned files out, and another tab drops them when it hears of
// them (the storage event), so a tab that still held one can neither write it back nor send it. Every localStorage access has
// its own try, so the store never waits on it.
// ponytail: the newest 200 ids across all chats (about 8 KB); an id older than 200 sends has had that long for its removal to land.
const SENT = 'p9-attached-sent', SENT_CAP = 200;
function sentIds(): string[] { let all: unknown = null; try { all = JSON.parse(localStorage.getItem(SENT) ?? 'null'); } catch {} return Array.isArray(all) ? all.filter((one) => typeof one === 'string') : []; }
const unsent = (list: Attached[]) => { const gone = new Set(sentIds()); return list.filter((image) => !gone.has(image.id ?? '')); };
// Read, add, cap and write in one synchronous step. ponytail: two tabs marking at the same instant can still lose one's ids.
function markSent(ids: string[]) {
  if (ids.length) try { localStorage.setItem(SENT, JSON.stringify([...new Set([...sentIds(), ...ids])].slice(-SENT_CAP))); } catch { return false; }
  return true;
}
// Takes what another tab sent out of this tab's lists. A send on its way here keeps its own copy (submitFromBox's sending).
function forgetSent() {
  let changed = false;
  for (const [chat, list] of attached) { const left = unsent(list); if (left.length === list.length) continue; changed = true; if (left.length) attached.set(chat, left); else attached.delete(chat); }
  if (changed) renderAttached();
}
addEventListener('storage', (event) => { if (event.key === SENT || event.key === null) forgetSent(); });
function keepAttached() { if (!attachedRead) return; try { attachedStore('readwrite', (store) => { store.clear(); for (const [id, list] of attached) { const left = unsent(list); if (left.length) store.put(left, id); } }); } catch {} }
// A file kept before files had ids gets one made from where it is kept, the same on every launch and in every tab until a
// rewrite stores it, so a send of it is left out on the next launch too.
try { attachedStore('readonly', (store) => { const all = store.openCursor(); all.onerror = () => { attachedRead = true; }; all.onsuccess = () => { const at = all.result;
  if (!at) { attachedRead = true; adoptSigs(); return renderAttached(); }
  const id = String(at.key), list = unsent((at.value as Attached[]).map((image, i) => image.id ? image : { ...image, id: `old:${id}:${i}:${image.data?.length}` })); if (!attached.has(id) && list.length) attached.set(id, list); at.continue(); }; }); } catch {}
const chipName = (q: Quote) => q.comment ? escape(q.comment.slice(0, 60)) : `“${escape(q.text.replace(/\s+/g, ' ').trim().slice(0, 40))}”`;
// The chips' HTML as last drawn: a redraw that changes nothing keeps the buttons, so a tap or the focus on one is not lost.
let attachedHtml = '';
function renderAttached() {
  const list = boxFiles(openId), qs = quotes.get(openId) ?? [], box = one<HTMLElement>('#attached');
  box.hidden = !list.length && !qs.length; keepAttached();
  const html = qs.map((q, i) => `<span class="chip-quote" title="${escape(q.text + (q.comment ? '\n\n' + q.comment : ''))}"><button type="button" class="quote-go" data-quote-go="${i}" aria-label="Show the reply quoted: ${chipName(q)}"><span>${chipName(q)}</span></button><button type="button" class="quote-edit" data-quote-edit="${i}" aria-label="Edit the comment on ${chipName(q)}">✎</button><button type="button" data-unquote="${i}" aria-label="Remove the quote ${chipName(q)}">✕</button></span>`).join('') + list.map((image, i) => image.file ? `<span class="chip-file"><span>${escape(image.name)}</span><button type="button" data-unattach="${i}" aria-label="Remove ${escape(image.name)}">✕</button></span>` : `<span class="chip-img"><img src="data:${escape(image.mimeType)};base64,${escape(image.data)}" alt="${escape(image.name)}"><button type="button" data-unattach="${i}" aria-label="Remove ${escape(image.name)}">✕</button></span>`).join('');
  if (html !== attachedHtml) box.innerHTML = attachedHtml = html;
  label();
}
// One attach at a time per chat (paste, + sheet or drop), and no send while one runs: two at once both passed the four-file
// check, and a send went without a file still being read. Notes only for the chat on screen.
const adding = new Map<string, Promise<boolean>>(); // chat id -> its attach now
function addImages(files: Iterable<File>): Promise<boolean> {
  const id = openId; if (!id) return Promise.resolve(false);
  const run = (adding.get(id) ?? Promise.resolve(true)).catch(() => true).then(() => attachNow(id, files)); adding.set(id, run);
  void run.finally(() => { if (adding.get(id) === run) adding.delete(id); }).catch(() => {}); return run;
}
async function attachNow(id: string, files: Iterable<File>) {
  const say = (text = '') => { if (openId === id) note(text); };
  say(); let ok = true; // true: every file attached
  for (const file of files) {
    const full = attachFull(file, boxFiles(id)); if (full) { ok = false; say('Not attached: ' + full.toLowerCase() + '.'); continue; }
    // the list as it is now: a send answered meanwhile took its own files from it
    try { const got: Attached = { ...await readAttachment(file, boxFiles(id), true), id: crypto.randomUUID() }; attached.set(id, [...attached.get(id) ?? [], got]); } catch (error) { ok = false; say(`Not attached: ${file.name}: ${(error as Error)?.message ?? error}.`); }
  }
  renderAttached(); return ok;
}
one<HTMLElement>('#attached').onclick = (event) => {
  const at = (event.target as Element).closest<HTMLButtonElement>('[data-unquote], [data-quote-edit], [data-quote-go]'), q = at && quotes.get(openId)?.[Number(at.dataset.unquote ?? at.dataset.quoteEdit ?? at.dataset.quoteGo)];
  if (at && q) { if (at.dataset.unquote !== undefined) { quoteFate.set(q, null); dropQuotes(openId, [q]); } else if (at.dataset.quoteEdit !== undefined) openQuote(openId, at.getBoundingClientRect(), q.text, q.text, q.key, q); else showQuoted(q); return; }
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-unattach]'); if (!button) return;
  const list = attached.get(openId), gone = boxFiles(openId)[Number(button.dataset.unattach)]; // the box's files: a send's own are not drawn
  if (list && gone) list.splice(list.indexOf(gone), 1); renderAttached();
};
const picker = one<HTMLInputElement>('#attachInput');
const opts = (rows: [string, string, string, boolean?][]) => rows.map(([key, value, text, on]) => `<button type="button" class="opt" data-${key}="${escape(value)}"${on === undefined ? '' : ` role="radio" aria-checked="${on}"`}>${escape(text)}</button>`).join('');
// O68: + opens the phone's own chooser, which already offers the library, the camera and the files; P9 does not ask first.
// A2 step 1: any file attaches, so the chooser has no filter and greys nothing out; addImages() says why one is refused.
one<HTMLElement>('#attach').onclick = () => picker.click();
// The pill reads the mode in use ("Auto ▾"); its sheet lists the modes, then the agent's effort, fast mode and plan
// (the model is the top bar's Model sheet), which live in #modeHome and go back there when the sheet closes (the next sheet's HTML would wipe them).
function pill() {
  const name = (one<HTMLSelectElement>('#mode').selectedOptions[0]?.text ?? '').replace(/^Mode: /, ''), button = one('#modePill');
  button.textContent = (name === 'as set' ? 'Mode' : name) + ' ▾'; button.setAttribute('aria-label', 'Mode: ' + (name || 'as set'));
}
one<HTMLElement>('#modePill').onclick = () => {
  const mode = one<HTMLSelectElement>('#mode');
  // The first row sends no mode: the chat stays in the one it is set to.
  const name = (o: HTMLOptionElement) => o.value ? o.value : 'As set' + (o.text === 'Mode: as set' ? '' : ': ' + o.text.replace(/^Mode: /, ''));
  openSheet('Mode', opts([...mode.options].map((o): [string, string, string, boolean] => ['mode', o.value, name(o), o.value === mode.value])));
  one('#sheetBody').append(one('#more'));
};
sheet.addEventListener('close', () => { if (!one('#modeHome').contains(one('#more'))) one('#modeHome').append(one('#more')); });
one('#sheetBody').addEventListener('click', (event) => {
  const row = (event.target as Element).closest<HTMLButtonElement>('[data-mode]'); if (!row) return;
  sheet.close();
  // A mode goes through the select's change, so a loosened one still asks first (the warning opens as the sheet closes).
  const mode = one<HTMLSelectElement>('#mode'); mode.value = row.dataset.mode!; mode.dispatchEvent(new Event('change'));
});
picker.onchange = () => { void addImages([...picker.files ?? []]); picker.value = ''; };
one<HTMLTextAreaElement>('#prompt').addEventListener('paste', (event) => {
  const box = event.currentTarget as HTMLTextAreaElement, files = event.clipboardData ? pastedFiles(event.clipboardData, box.selectionStart !== box.selectionEnd) : [];
  if (!files.length) return; // over a selection it stays text, so it replaces what was selected as any paste does
  const id = openId, was = box.value, at = box.selectionStart, text = event.clipboardData?.files.length ? '' : event.clipboardData?.getData('text/plain') ?? '';
  // Round 9 review: a file does not queue, so while this message would queue (agent busy or asking, a queue, offline) a big paste stays text.
  if (text && (!navigator.onLine || running(id) || asking(id) || queued(id).length)) { note('A big paste stays as text while the agent is busy or the phone is offline, so it can wait in the queue.'); return; }
  event.preventDefault();
  void addImages(files).then((ok) => { // a refused big paste (four files already, or over 6 MiB) goes back into its own chat's box as text, not lost:
    if (!text || !id) return; if (ok) { if (openId === id) note('A big paste went in as pasted.txt. Remove it with ✕.'); return; }
    editDraft(id, (now) => now === was ? now.slice(0, at) + text + now.slice(at) : now + (now ? '\n' : '') + text); // where it was pasted, or after what was typed since
  });
}); // A2 step 1: a big paste of text attaches as a file
// A dropped file attaches the same way (spec §4); dropped text still goes into the box.
one<HTMLTextAreaElement>('#prompt').addEventListener('drop', (event) => {
  const files = [...event.dataTransfer?.files ?? []]; if (files.length) { event.preventDefault(); void addImages(files); }
});
// A screen of the chat's own scroller ahead; 'not-found' (request's error for a 404): the picture is gone, not fetched again.
function watchShots(id: string, list: HTMLElement) {
  if (id !== shotsOf) {
    const drawn = new Set([...list.querySelectorAll<HTMLElement>('[data-shot]')].map((img) => 'shot:' + img.dataset.shot));
    for (const [key, src] of shots) if (src !== undefined && !drawn.has(key)) shots.delete(key);
    shotsOf = id;
  }
  (shotWatch ??= shotWatcher(one('#chatBody'), (chat: string, place: string) => request('/chat/' + encodeURIComponent(chat) + '/shots/' + place, AbortSignal.timeout?.(120000))
    .catch((error: Error) => { if (error?.message === 'not-found') return null; throw error; }), () => { sentLanded += 1; render(); }))(id, shots, list);
}
// A photo already sent shows in its message, fetched once by hash from the daemon (CP3: only one this chat's messages name).
function sentImgs(id: string, hashes?: string[]) {
  if (!hashes?.length) return '';
  for (const hash of hashes) if (!sentCache.has(hash)) {
    sentCache.set(hash, '');
    request('/chat/' + encodeURIComponent(id) + '/images/' + hash).then((image) => {
      const src = imgSrc({ type: 'image', mimeType: image.mimeType, data: image.data });
      if (src) { sentCache.set(hash, src); sentLanded += 1; render(); }
    }, () => {});
  }
  return `<div class="user-imgs">${hashes.map((hash) => sentCache.get(hash) ? `<img src="${sentCache.get(hash)}" alt="Sent image">` : '').join('')}</div>`;
}
// P10: slash commands, the agent's own list (its newest available_commands_update, this chat's or else the same
// agent's), while the box holds only "/name", as on the desktop. A tap fills one in; the agent runs it.
function showSlash() {
  const input = one<HTMLTextAreaElement>('#prompt'), slash = one<HTMLElement>('#slash'), typed = /^\/(\S*)$/.exec(input.value), id = openId;
  const lists = typed ? state.events.filter((event) => (event.data as Json)?.sessionUpdate === 'available_commands_update' && (event.conversation === id || provider(String(event.conversation)) === provider(id))) : [];
  const newest = lists.findLast((event) => event.conversation === id) ?? lists.at(-1), all = ((newest?.data as Json | undefined)?.availableCommands ?? []) as Json[];
  const name = (command: Json) => String(command?.name ?? ''), word = typed?.[1] ?? '';
  const list = [...all.filter((c) => name(c).startsWith(word)), ...all.filter((c) => !name(c).startsWith(word) && name(c).includes(word))].slice(0, 60);
  slash.hidden = !list.length;
  slash.innerHTML = list.map((c) => `<button type="button" class="quiet" data-cmd="${escape(name(c))}"><b>/${escape(name(c))}</b> <small>${escape(c.description)}</small></button>`).join('');
}
one<HTMLTextAreaElement>('#prompt').addEventListener('input', showSlash);
one<HTMLTextAreaElement>('#prompt').addEventListener('input', label);
one<HTMLElement>('#slash').onclick = (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-cmd]'), input = one<HTMLTextAreaElement>('#prompt'); if (!button) return;
  input.value = '/' + button.dataset.cmd + ' '; showSlash(); input.focus();
};
one<HTMLSelectElement>('#conversation').onchange = () => { linkWaits = ''; render(); }; // a stub's history loads from render
// P10: a question's Answer and Decline, the same POST /chat/:id/answer.
async function answerQuestion(form: HTMLFormElement, decline: boolean) {
  const id = openId, request = form.dataset.question!;
  const asked = state.events.find((event) => event.type === 'question' && (event.data as Json)?.request === request)?.data as Json | undefined;
  const fields = (asked?.form as Json | null)?.fields as Json[] | undefined;
  if (!decline && !fields) return;
  form.querySelectorAll('button').forEach((item) => { item.disabled = true; });
  const result = await mutate('/chat/' + encodeURIComponent(id) + '/answer', { request, answer: decline ? { action: 'decline' } : { action: 'accept', content: questionAnswer(form, fields!) } });
  if (result.status === 200) { await fetchEvents(); render(); }
  else { form.querySelectorAll('button').forEach((item) => { item.disabled = false; }); one('#events').insertAdjacentHTML('beforeend', `<div class="empty">Not answered: ${escape(result.body.error ?? result.status)}</div>`); }
}
one<HTMLElement>('#events').addEventListener('submit', (event) => { event.preventDefault(); void answerQuestion(event.target as HTMLFormElement, false); });
// Phase 17 row 2: an approval answered from the phone, the same POST /chat/:id/answer the desktop uses.
one<HTMLElement>('#events').onclick = async (event) => {
  const decline = (event.target as Element).closest<HTMLButtonElement>('button[data-decline]');
  if (decline) return answerQuestion(decline.form!, true);
  const button = (event.target as Element).closest<HTMLButtonElement>('button[data-request]'); if (!button) return;
  const id = openId;
  button.parentElement!.querySelectorAll('button').forEach((item) => { item.disabled = true; });
  const result = await mutate('/chat/' + encodeURIComponent(id) + '/answer', { request: button.dataset.request, answer: { optionId: button.dataset.option } });
  if (result.status === 200) { await fetchEvents(); render(); }
  else { button.parentElement!.querySelectorAll('button').forEach((item) => { item.disabled = false; }); one('#events').insertAdjacentHTML('beforeend', `<div class="empty">Not answered: ${escape(result.body.error ?? result.status)}</div>`); }
};
// P6: Bypass permissions and Full access ask first, in the desktop's words; Cancel puts the pick back. "Don't show again"
// is kept per mode on this phone, as the desktop keeps it on its computer.
const loose = one<HTMLDialogElement>('#looseDlg');
// Chromium fires the dialog's close a frame later, so the last warning's close can land after the next one opened:
// it answers only a warning that is closed, and opening a new one settles the old one as Cancel.
let answer: ((value: string) => void) | undefined;
loose.addEventListener('close', () => { if (!loose.open) { answer?.(loose.returnValue); answer = undefined; } });
one<HTMLSelectElement>('#mode').onchange = async (event) => {
  const mode = event.target as HTMLSelectElement, pick = mode.value, id = openId, agent = provider(id);
  if (pick in LOOSE && !localStorage.getItem('p9-mode-ok:' + pick)) {
    one('#looseT').textContent = `Turn on ${pick} for ${agentName(agent)}?`; one('#looseP').textContent = (LOOSE as Record<string, string>)[pick];
    answer?.('no');
    const value = await new Promise<string>((done) => { answer = done; loose.returnValue = ''; loose.showModal(); });
    if (value === 'never') localStorage.setItem('p9-mode-ok:' + pick, '1');
    else if (value !== 'yes') { mode.value = mode.dataset.was ?? ''; pill(); return; }
  }
  choose(id, 'mode', pick, mode.dataset.was ?? ''); // accepted: after the warning was confirmed, never on Cancel
  mode.value = mode.dataset.was = pick; pill();
  if (pick && agent) localStorage.setItem('p9-mode:' + agent, pick);
};
// Phase 17 rows 4-5: the phone's terminal; terminal.mjs holds the part the desktop dock shares (leases, size, output).
const KEYS: Record<string, string> = { esc: '\x1b', tab: '\t', ctrlc: '\x03', up: '\x1b[A', down: '\x1b[B', left: '\x1b[D', right: '\x1b[C' };
function termView(text: string, live: boolean) {
  const waiting = text === 'Connecting' || text === LOADING_TERMINAL;
  // The bar is one short line; the full words (where to install tmux) are across the screen below.
  one('#termState').textContent = text.startsWith('Terminals need tmux') ? 'tmux not installed' : text;
  // P14: not connected is red in the bar and written across the screen, so a tap that cannot open a keyboard is not a mystery.
  one<HTMLElement>('section[data-view="terminal"]').dataset.live = live ? 'yes' : waiting ? 'wait' : 'no';
  one<HTMLElement>('#screen').dataset.off = live ? '' : text === 'Connecting' ? 'Connecting…' : waiting ? text : 'Not connected\n' + text;
  document.querySelectorAll<HTMLButtonElement>('#keys button').forEach((button) => { button.disabled = !live; });
}
// Phone open speed (item 2): terminal.mjs (the terminal and its renderer, about a third of the app) is not in the first
// load. It loads when the phone is idle after the first chat screen, or on a Terminal tap before that, which shows
// Loading terminal… Until then term is a closed stand-in, so the handlers below need no checks.
type Term = ReturnType<typeof import('./terminal.mjs').createTerminal>;
const LOADING_TERMINAL = 'Loading terminal…';
let term = { open: false, show: (text: string) => termView(text, false), close: () => false, attach() {}, sendKeys() {}, paste() {}, focus() {}, text: () => '', fit() {} } as unknown as Term;
let termLoad: Promise<Term> | undefined;
const loadTerm = () => termLoad ??= import('./terminal.mjs').then(({ createTerminal }) => term = createTerminal({ screen: one('#screen'),
  connect: (id: string) => new WebSocket(location.origin.replace(/^http/, 'ws') + '/terminals/' + encodeURIComponent(id) + '/socket'), state: termView }),
  (error) => { termLoad = undefined; throw error; }); // a failed load (offline) is tried again on the next tap
const termState = (text: string, live?: boolean) => term.show(text, live);
function attach() {
  const picked = one<HTMLSelectElement>('#terminal'), id = picked.value;
  // Spec §6: "Terminal · 11:39" in the bar (the full date was cut at 390 wide); the sheet keeps the date.
  one('#termTitle').textContent = id ? picked.selectedOptions[0].dataset.short! : 'Terminal';
  if (!id) { term.close(); return termState('No terminal open'); }
  if (!navigator.onLine) { term.close(); return termState('Offline: terminal closed'); }
  term.attach(id);
}
async function loadTerminals() {
  if (!termLoad) termState(LOADING_TERMINAL);
  try { await loadTerm(); } catch { return termState('Terminal did not load. Tap Terminal to try again'); }
  const { TMUX_MISSING, unavailableText } = await import('./terminal.mjs');
  try {
    const list = ((await request('/terminals')).terminals ?? []) as Json[];
    const select = one<HTMLSelectElement>('#terminal'), was = select.value;
    const running = list.filter((item) => item.state === 'running').reverse();
    // The bar's title: 24-hour today ("Terminal · 14:35"; with AM/PM it is cut at 390 wide), the date before.
    const short = (ms: unknown) => new Date(Number(ms)).toDateString() === new Date().toDateString() ? new Date(Number(ms)).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }) : clock(ms);
    select.innerHTML = running.map((item) => `<option value="${escape(item.id)}" data-short="${escape('Terminal · ' + short(item.created))}">${escape('Terminal · ' + when(item.created))}</option>`).join('') || '<option value="">No terminals yet</option>';
    if (running.some((item) => item.id === was)) select.value = was;
    attach();
  } catch (error) {
    const { message, body } = error as Error & { body?: Json };
    termState(message === 'tmux-not-found' ? TMUX_MISSING : message === 'terminal-unavailable' ? unavailableText(body?.reason) : 'Terminals are unavailable');
  }
}
one<HTMLSelectElement>('#terminal').onchange = attach;
one<HTMLElement>('#pickTerminal').onclick = () => {
  const select = one<HTMLSelectElement>('#terminal'), options = [...select.options].filter((option) => option.value);
  if (options.length) openSheet('Terminals', options.map((option) => `<button type="button" class="opt" role="menuitemradio" aria-checked="${option.value === select.value}" data-term="${escape(option.value)}">${escape(option.textContent)}</button>`).join(''));
};
one<HTMLButtonElement>('#refreshTerminal').onclick = (event) => void refreshing(event.currentTarget as HTMLButtonElement, loadTerminals);
one<HTMLButtonElement>('#newTerminal').onclick = async () => {
  const { TMUX_MISSING, unavailableText } = await import('./terminal.mjs'); await loadTerm();
  const result = await mutate('/terminals', {});
  if (result.status !== 201) return termState(result.body.error === 'tmux-not-found' ? TMUX_MISSING
    : result.body.error === 'terminal-unavailable' ? unavailableText(result.body.reason) : 'Not started: ' + String(result.body.error ?? result.status));
  await openTerminal(String(result.body.terminal));
};
// A terminal the daemon just made (New terminal, Sprint's Open tmux): the picker reloads and attaches to it.
async function openTerminal(id: string) {
  one<HTMLSelectElement>('#terminal').value = ''; await loadTerminals();
  one<HTMLSelectElement>('#terminal').value = id; attach();
}
one<HTMLButtonElement>('#stopTerminal').onclick = async () => {
  const id = one<HTMLSelectElement>('#terminal').value; if (!id) return;
  const result = await mutate('/terminals/' + encodeURIComponent(id) + '/stop', {});
  if (result.status !== 200) return termState('Stop failed: ' + String(result.body.error ?? result.body.result ?? result.status));
  await loadTerminals();
};
document.querySelectorAll<HTMLButtonElement>('#keys button:not([data-key="paste"])').forEach((button) => { button.onclick = () => { term.sendKeys(KEYS[button.dataset.key!]); term.focus(); }; });
// T2: Paste reads the clipboard on this tap only (threat model row 19) and sends it under the tap's lease. The browser
// may ask first; past 4 s the daemon could drop it as late (5 s lease), so the page asks for another tap instead.
one<HTMLButtonElement>('[data-key="paste"]').onclick = async (event) => {
  const at = event.timeStamp;
  let text: string;
  try { text = await navigator.clipboard.readText(); } catch { return termState('Paste not allowed: the browser did not share the clipboard', term.open); }
  if (performance.now() - at > 4000) return termState('Paste took too long: tap Paste again', term.open);
  if (text) term.paste(text, at);
  term.focus();
};
// T2: a tap on the terminal opens the keyboard. A finger's touchend on xterm's screen never becomes a click (the click this
// line used to wait for did not come), so a tap is read from the touch itself: lifted within 10 px and 600 ms of going down.
// Focus has to happen inside that event for a phone to raise its keyboard. The click stays for a mouse.
one('#screen').addEventListener('click', () => term.focus());
// P13: xterm has no touch selection, so a press and hold (half a second) or a double tap opens the terminal's text in a
// sheet, where the phone's own selection and Copy work, with Copy all under it.
let tapFrom: { x: number; y: number; at: number } | null = null, lastTap: { x: number; y: number; at: number } | null = null, hold = 0;
function copyTerminal() {
  clearTimeout(hold); tapFrom = lastTap = null;
  const text = term.text();
  openSheet('Copy from terminal', text ? `<pre class="termcopy" tabindex="0">${escape(text)}</pre><button type="button" data-termcopy>Copy all</button>` : '<p class="empty">Nothing on the screen to copy.</p>');
  const pre = document.querySelector<HTMLElement>('#sheetBody .termcopy'); if (pre) pre.scrollTop = pre.scrollHeight;
}
one('#sheetBody').addEventListener('click', (event) => { const button = (event.target as Element).closest<HTMLButtonElement>('[data-termcopy]'); if (button) void copy(one('#sheetBody .termcopy').textContent ?? '', button); });
one('#screen').addEventListener('touchstart', (event) => {
  const touch = (event as TouchEvent).touches[0]; clearTimeout(hold);
  tapFrom = (event as TouchEvent).touches.length === 1 ? { x: touch.clientX, y: touch.clientY, at: event.timeStamp } : null;
  if (tapFrom) hold = window.setTimeout(copyTerminal, 500);
}, { passive: true });
one('#screen').addEventListener('touchmove', (event) => { const touch = (event as TouchEvent).touches[0]; if (tapFrom && Math.hypot(touch.clientX - tapFrom.x, touch.clientY - tapFrom.y) >= 10) clearTimeout(hold); }, { passive: true });
one('#screen').addEventListener('touchend', (event) => {
  const touch = (event as TouchEvent).changedTouches[0];
  clearTimeout(hold);
  if (tapFrom && Math.hypot(touch.clientX - tapFrom.x, touch.clientY - tapFrom.y) < 10 && event.timeStamp - tapFrom.at < 600) {
    const second = lastTap && event.timeStamp - lastTap.at < 350 && Math.hypot(touch.clientX - lastTap.x, touch.clientY - lastTap.y) < 30;
    lastTap = second ? null : { x: touch.clientX, y: touch.clientY, at: event.timeStamp };
    if (second) copyTerminal(); else term.focus();
  }
  tapFrom = null;
}, { passive: true });
addEventListener('resize', () => term.fit()); window.visualViewport?.addEventListener('resize', () => term.fit()); // the screen fills the column, which follows a keyboard
addEventListener('offline', () => { if (term.close()) termState('Offline: terminal closed'); });
termState('No terminal open');
// P19: a code block's Copy, as on the desktop.
one('#events').addEventListener('click', (event) => { const button = (event.target as Element).closest<HTMLButtonElement>('[data-copycode]'); if (button) void copy(button.nextElementSibling?.textContent ?? '', button); });
// F10 b: a path in a reply is a link once the daemon finds it (chat-paths.mjs pathLinks). The phone opens a workspace text file,
// picture (an svg too) or folder in its Files screen; a project's own files and other kinds are not opened here yet.
type PathFound = { text: string; type: string; rel?: string; project?: boolean };
Object.assign(pathAsk, {
  ask: (id: string, paths: string[]) => mutate('/chat/' + id + '/paths', { paths }, 8000).then((r) => (r.status === 200 ? r.body.found : null), () => null),
  usable: (f: PathFound) => typeof f.rel === 'string' && !f.project && ['text', 'image', 'svg', 'dir'].includes(f.type),
  redraw: (id: string) => { if (openId === id) render(); },
});
async function openPath(text: string) {
  const f = await askAgain(openId, text) as PathFound | 'gone' | null;
  if (!f || f === 'gone') return; // no answer: the link stays, a tap tries again; gone: the link drops
  // An unsaved draft is never replaced by a link: its file stays open, with its save and discard.
  if (dirty()) { show('files'); one('#fileState').textContent = 'Save or discard this file first'; return; }
  if (state.file) toBrowser();
  place = null; // a path is the workspace's, not the outside folder's
  if (f.type === 'dir') { await loadFolder(f.rel); show('files'); return; }
  await loadFolder(f.rel!.split('/').slice(0, -1).join('/'));
  if (await openFile(f.rel!)) show('files');
}
one('#events').addEventListener('click', (event) => { const link = (event.target as Element).closest<HTMLElement>('[data-path-link]'); if (link) void openPath(link.dataset.path!); });
// P9: a tap on an agent's image opens it full screen; any tap closes it.
const picture = document.body.appendChild(Object.assign(document.createElement('dialog'), { className: 'picture', onclick: () => picture.close() }));
addEventListener('click', (event) => {
  const image = (event.target as Element).closest?.('.agent-imgs img[src], .user-imgs img') as HTMLImageElement | null; if (!image) return;
  picture.replaceChildren(Object.assign(document.createElement('img'), { src: image.src, alt: image.alt })); picture.showModal();
});
one<HTMLElement>('#gap').onclick = () => { one<HTMLElement>('#gap').hidden = true; void loadChat(); };

// Mission: the same daemon routes the desktop uses. Native <details> rows open in place; scripts stream output from
// /runs/:id. Terminal scripts and laptop apps open windows on the laptop, so the phone lists them as laptop-only.
type Item = { id: string; title: string; desc: string; group: string; section?: string; args: string[]; confirm: boolean; terminal: boolean; url: string };
type Waiting = { name: string; title: string; project: string; age: string; updated?: number; hash: string; content: string; answerable: boolean };
// P21: Waiting on you sorts like the desktop's (controller.mjs reviewSort): Newest first by default, or Project (by file
// name, <project>-<what>.md); the pick is kept on this phone.
const queueBy = () => { try { return localStorage.getItem('p9-queue-sort') === 'project' ? 'project' : 'updated'; } catch { return 'updated'; } };
const sortQueue = (items: Waiting[]) => items.sort(queueBy() === 'project' ? (a, b) => a.name.localeCompare(b.name) : (a, b) => (b.updated || 0) - (a.updated || 0));
let mission: { queue: Waiting[]; scripts: Item[]; empty?: boolean; spaces?: string[]; space?: { id: string; widget?: string; widgets?: string[]; refs?: { id: string; kind?: string }[] }[] } = { queue: [], scripts: [] };
// P9's built-in tiles a section may name (W-D); naming any decides which show. The phone has no editor, so edit is the desktop's alone.
const TILE_WIDGETS = WIDGETS.filter((w) => w.tile).map((w) => w.id); // packages/protocol WIDGETS (CAT-2)
const naming = (s: { widget?: string; widgets?: string[] }, w: string) => s.widget === w || !!s.widgets?.includes(w);
const checklists: Record<string, unknown> = {};
// O67: the closed row's line, as a folder row has its count: what the list holds, once it was read.
const checklistLine = (r: unknown) => { const got = r as { error?: string; files?: unknown[] } | undefined; return !got ? '…' : got.error ? 'not read' : !got.files?.length ? 'nothing to review' : got.files.length === 1 ? '1 file' : got.files.length + ' files'; };
const row = (summary: string, body: string, attrs = '') => `<details class="row"${attrs}><summary>${summary}</summary><div class="body">${body}</div></details>`;
// Each section is a small tile that opens it as a full-screen window (each section
// opens in a window of its own). Callers escape title and line.
const win = (id: string, title: string, count: number | string, line: string, body: string, bad = false) => {
  // Rows needing attention (a red one, or something waiting) lead the list; a zero count is drawn muted (spec §6).
  const attn = bad || (id === 'queue' && Number(count) > 0), zero = /^(0( .*)?)?$/.test(String(count));
  const word = typeof count === 'string' && /[A-Za-z]{2}/.test(count); // O67: a name in the count's place is text, not a number
  return `<button type="button" class="tile${bad ? ' bad' : ''}"${attn ? ' data-attn' : ''}${zero ? ' data-zero' : ''} data-open="${id}"><span>${title}</span><b${word ? ' data-word' : ''}>${count}</b><small>${line}</small></button>`
    + `<dialog class="window" id="w-${id}"><header class="bar"><button type="button" class="back" data-close aria-label="Back to Mission">${ICON.back}Mission</button><div class="title"><h1>${title}</h1></div></header><div class="wbody">${body}</div></dialog>`;
};
// A reload rebuilds the tiles; the window Builder had open opens
// again, with the rows he had expanded (matched by the summary's title, not its <small>, which can change; reopening
// fires toggle, which reloads lazy text).
// Kept across renders.
let openWindow = '', expanded = new Set<string | null | undefined>();
function keepOpen(render: () => void) {
  const rows = (dialog: HTMLElement | null) => [...dialog?.querySelectorAll<HTMLDetailsElement>('details.row') ?? []];
  const title = (d: HTMLDetailsElement) => d.querySelector('summary')!.firstChild?.textContent;
  const windowNow = () => openWindow ? document.getElementById('w-' + openWindow) : null;
  if (windowNow()) expanded = new Set(rows(windowNow()).filter((d) => d.open).map(title));
  holdTyped(); render(); putTyped();
  const again = windowNow() as HTMLDialogElement | null;
  if (again && !again.open) again.showModal();
  if (again) void loadFolders(again);
  rows(again).forEach((d) => { if (!d.open && expanded.has(title(d))) d.open = true; });
}
// T7: the last Mission answer is kept here and in localStorage (threat model row 56; a 401 forgets it). A tap on Mission
// draws it at once, then the route refreshes behind.
const kept = (key: string) => { try { return JSON.parse(localStorage.getItem(key) ?? 'null'); } catch { return null; } };
const keep = (key: string, value: unknown) => { try { localStorage.setItem(key, JSON.stringify(value)); } catch {} }; // storage full: no cache
// P2: Mission text typed and not sent. A redraw (Refresh, a save) rebuilds the forms, so keepOpen() reads
// it before and puts it back after; toLogin() keeps the same record through a sign-in. An answer is matched by its item's
// name (its place in the list can change); a sent answer or a saved idea leaves the record.
type MissionDraft = { answers: Record<string, string>; idea: { name: string; text: string; needs: boolean } | null };
const typed: MissionDraft = { answers: {}, idea: null };
// Quick note: title, body and the last answer, kept by folder; the window redraws on every poll.
const quickTyped: Record<string, { title?: string; body?: string; status?: string }> = {};
const answerForms = () => [...document.querySelectorAll<HTMLFormElement>('#mission form[data-answer]')].map((form) => ({ form, name: mission.queue[Number(form.dataset.answer)]?.name, box: form.querySelector('textarea')! }));
const ideaField = (form: HTMLFormElement, name: string) => form.elements.namedItem(name) as HTMLInputElement;
function holdTyped() {
  for (const { name, box } of answerForms()) if (name) { if (box.value.trim()) typed.answers[name] = box.value; else delete typed.answers[name]; }
  const form = document.querySelector<HTMLFormElement>('#mission form[data-idea]');
  if (form) typed.idea = ideaField(form, 'name').value.trim() || ideaField(form, 'text').value.trim()
    ? { name: ideaField(form, 'name').value, text: ideaField(form, 'text').value, needs: ideaField(form, 'needs').checked } : null;
}
function putTyped() { // the row holding text put back opens, so the text is in sight
  const opened = (form: HTMLFormElement) => { const row = form.closest('details'); if (row) row.open = true; };
  for (const { form, name, box } of answerForms()) if (name && typed.answers[name] && !box.value) { box.value = typed.answers[name]; opened(form); }
  const form = document.querySelector<HTMLFormElement>('#mission form[data-idea]');
  if (form && typed.idea && !ideaField(form, 'name').value && !ideaField(form, 'text').value) {
    ideaField(form, 'name').value = typed.idea.name; ideaField(form, 'text').value = typed.idea.text; ideaField(form, 'needs').checked = typed.idea.needs; opened(form);
  }
}
function keptMission(part: 'answers' | 'idea') {
  const draft = kept('p9-mission-draft');
  if (!draft || typeof draft !== 'object') return;
  const shown = (form: HTMLFormElement) => {
    form.querySelector<HTMLElement>('[data-note]')!.textContent = 'Kept through sign-in, not sent';
    const dialog = form.closest('dialog') as HTMLDialogElement, row = form.closest('details');
    if (row) { row.open = true; expanded.add(row.querySelector('summary')!.firstChild?.textContent); }
    openWindow = dialog.id.slice(2); if (!dialog.open) dialog.showModal();
  };
  if (part === 'answers') {
    const answers: Record<string, unknown> = draft.answers && typeof draft.answers === 'object' ? draft.answers : {};
    document.querySelectorAll<HTMLFormElement>('#mission form[data-answer]').forEach((form) => {
      const name = mission.queue[Number(form.dataset.answer)]?.name ?? '', text = answers[name];
      if (typeof text === 'string') { form.querySelector('textarea')!.value = text; delete answers[name]; shown(form); }
    });
    // An item answered or removed elsewhere meanwhile has no box: its text is shown to copy, not dropped.
    const left = Object.entries(answers).filter(([, text]) => typeof text === 'string');
    const queue = document.querySelector<HTMLDialogElement>('#w-queue');
    if (left.length && queue) {
      queue.querySelector('.wbody')!.insertAdjacentHTML('afterbegin', '<article class="card" data-kept><h2>Kept from before sign-in</h2><p class="muted">Answered or removed elsewhere since; copy your text if you still need it.</p>'
        + left.map(([name, text]) => `<p><b>${escape(name)}</b></p><pre>${escape(String(text))}</pre>`).join('') + '</article>');
      openWindow = 'queue'; if (!queue.open) queue.showModal();
    }
    draft.answers = {};
  } else {
    const form = document.querySelector<HTMLFormElement>('#mission form[data-idea]'), idea = draft.idea;
    if (!form || !idea || typeof idea.name !== 'string' || typeof idea.text !== 'string') return;
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement;
    field('name').value = idea.name; field('text').value = idea.text; field('needs').checked = idea.needs === true;
    shown(form); draft.idea = null;
  }
  try { if (draft.idea) localStorage.setItem('p9-mission-draft', JSON.stringify(draft)); else localStorage.removeItem('p9-mission-draft'); } catch {}
}
const forgetMission = () => { try { localStorage.removeItem('p9-mission'); localStorage.removeItem('p9-mission-hub'); } catch {} };
// Bento on the phone: Mission shows the desktop's widget board (k9-board.mjs), read-only, when Settings turns it on on this
// phone (off by default). Off, nothing of the board loads or runs. It sits beside #mission, so Mission's own handlers never see it.
const bentoOn = () => { try { return localStorage.getItem('p9-bento') === '1'; } catch { return false; } };
// With Bento on, Mission is shown as Bento (missionName): its tab, its top bar and its Settings heading, renamed in place.
const bentoHelp = () => missionName(bentoOn(), false, true) + ' shows the widget board, read-only. Kept on this phone.';
const nameMission = () => {
  const help = document.querySelector('#setBento + span .muted'); if (help) help.textContent = bentoHelp();
  one('[data-nav="mission"]').lastChild!.textContent = one('[data-bar="mission"] h1').textContent = missionName(bentoOn(), false, true);
  const files = document.getElementById('missionFilesHead'); if (files) files.textContent = missionName(bentoOn()) + ' files';
};
nameMission();
// The board's reads, on the routes the desktop maps them to; every other action (a save, a run, an answer) is refused here.
const BOARD_READS: Record<string, (p: Record<string, string>) => string> = {
  overview: () => '/mission', data: (p) => '/mission/data?' + new URLSearchParams({ id: p.id }), card: (p) => '/mission/card?' + new URLSearchParams({ id: p.id }),
  folder: (p) => '/mission/folder?' + new URLSearchParams({ id: p.id }), folderFile: (p) => '/mission/folder/file?' + new URLSearchParams({ id: p.id, path: p.path }),
  checklist: (p) => '/mission/checklist?' + new URLSearchParams({ id: p.id }),
};
const boardRead = (path: string) => request(path, deadline(20000)).then((body) => ({ status: 200, body }), (e) => ({ status: e.status ?? 503, body: e.body ?? { error: e.message } }));
const boardBridge = {
  mission: (action: string, p: Record<string, string> = {}) => BOARD_READS[action] ? boardRead(BOARD_READS[action](p)) : Promise.resolve({ status: 403, body: { error: 'read-only' } }),
  usage: () => boardRead('/usage'),
  openLink: (url: string) => { // web links only, as on the desktop; a throw makes the board say the link did not open
    const u = String(url ?? '').trim();
    if (!/^https?:\/\//i.test(u)) throw new Error('only web links open');
    open(u, '_blank', 'noopener'); return { status: 200, body: {} };
  },
};
let board: { stop(): void } | null = null;
async function showBoard() {
  let box = document.getElementById('missionBoard');
  if (box?.firstElementChild) return void box.firstElementChild.dispatchEvent(new Event('k9:refresh')); // up already: read it again now
  if (!box) { box = Object.assign(document.createElement('div'), { id: 'missionBoard', className: 'phone-board' }); one<HTMLElement>('#mission').hidden = true; one('#mission').after(box); }
  const mine = board = { stop() {} };
  try {
    const m = await import('./k9-board.mjs');
    if (board === mine) Object.assign(mine, m.startBoard({}, box, { bridge: boardBridge, framePage: '/frame/', readOnly: true, openChat: null, startChat: null, openFolder: null, openFile: null,
      shown: () => awake('mission') }));
  } catch (e) { console.error('the board did not load', e); if (board === mine) box.textContent = 'The widget board did not load. Open Mission again to try again, or turn Bento off in Settings for the Mission list.'; }
}
function boardOff() {
  const was = board; board = null; was?.stop();
  document.getElementById('missionBoard')?.remove(); one<HTMLElement>('#mission').hidden = false;
}
let lastMission: any = kept('p9-mission'), missionDrawn = false;
async function loadMission(cached = false) {
  if (bentoOn()) return showBoard();
  try {
    const data = cached ? lastMission : await request('/mission');
    mission = data;
    sortQueue(data.queue as Waiting[]); // in place: an answer form's index is its place in mission.queue
    const by = queueBy(), sortPick = data.queue.length > 1 ? `<label class="queue-sort">Sort<select data-queue-sort aria-label="Sort"><option value="updated"${by === 'updated' ? ' selected' : ''}>Newest</option><option value="project"${by === 'project' ? ' selected' : ''}>Project</option></select></label>` : '';
    const queue = (data.queue as Waiting[]).map((item, index) => row(`${escape(item.title)}<small>${item.project ? escape(item.project) + ' · ' : ''}${escape(item.age)}</small>`,
      `<div class="md" data-waiting-text>${md.parse(item.content)}</div>` + (item.answerable
        ? `<form data-answer="${index}"><label>Your answer<textarea rows="3" required maxlength="4000"></textarea></label><button type="submit">Send answer</button><p class="muted" data-note></p></form>`
        : '<p class="muted">Open this one on the desktop: it has no empty answer line.</p>'))).join('');
    const groups = new Map<string, string[]>(), names = new Map<string, string[]>(); // a section's rows, and their titles for its detail line
    const scriptParts = new Map<string, [string, string]>(); // a script's summary and body by id, for a space section that references it
    // W-C, W-J: keyed by section id (titles may repeat). A space button names its section; a registry group named like a section joins
    // the first with that title; any other is 'g:' + its name (an id has no ':'). titles: what each key is called.
    const titles = new Map<string, string>(), byTitle = new Map<string, string>();
    for (const s of (data.space ?? []) as { id: string; title: string }[]) { titles.set(s.id, s.title); if (!byTitle.has(s.title)) byTitle.set(s.title, s.id); }
    const keyOf = (item: Item) => { const name = item.group || 'Scripts', key = item.section ?? byTitle.get(name) ?? 'g:' + name; if (!titles.has(key)) titles.set(key, name); return key; };
    (data.scripts as Item[]).forEach((item, index) => {
      const inputs = (item.args as unknown as (string | { label: string; choices?: string[] })[]).map((arg) => typeof arg === 'string'
        ? `<label>${escape(arg)}<input maxlength="8000" autocomplete="off" /></label>`
        : `<label>${escape(arg.label)}<select><option value="">(none)</option>${(arg.choices ?? []).map((choice) => `<option>${escape(choice)}</option>`).join('')}</select></label>`).join('');
      const body = `${item.desc ? `<p>${escape(item.desc)}</p>` : ''}` + (item.terminal
        ? '<p class="muted">Laptop only: this script opens a terminal window.</p>'
        : `<form data-run="${index}">${inputs}${inputs ? `<button type="submit">${item.confirm ? 'Run (asks first)' : 'Run'}</button>` : ''}</form><pre data-output hidden></pre><button type="button" data-copy hidden>Copy</button>`);
      // Spec §6: the closed row has a Run pill at its right. A script with fields keeps its Run button by them; the pill opens the row there.
      const pill = item.terminal ? '' : `<button type="button" class="pill" data-run-now>${item.confirm ? 'Run…' : 'Run'}</button>`;
      scriptParts.set(item.id, [escape(item.title) + pill, body]);
      const key = keyOf(item);
      groups.set(key, [...(groups.get(key) ?? []), row(escape(item.title) + pill, body)]);
      names.set(key, [...(names.get(key) ?? []), item.title]);
    });
    // The free-form space: a section's buttons arrived with the scripts above; its text and log views join the same group.
    const notes = new Map<string, string>(), counts = new Map<string, number>();
    // The phone's own order of a section's parts (information first, its buttons last). A widget is a row opening the phone's own window
    // for it (W-I on the phone); one the phone has none for says where it is.
    const PHONE_PARTS = ['text', 'quick_note', 'notes', 'logs', 'data', 'cards', 'links', 'folders', 'checklists', 'refs', 'widgets', 'buttons'];
    // The phone window each widget opens; its words are packages/protocol WIDGETS' labels (CAT-2).
    const PHONE_WIDGET: Record<string, string> = { waiting: 'queue', primary: 'primary', idea: 'idea', sprint: 'sprint', apps: 'pages' };
    const widgetLabel = (w: string) => WIDGETS.find((x) => x.id === w)?.label ?? w;
    const widgetRow = (w: string) => PHONE_WIDGET[w] ? `<p class="tile-row" data-widget="${escape(w)}"><button type="button" class="link" data-open="${PHONE_WIDGET[w]}">${escape(widgetLabel(w))}</button></p>`
      : `<p class="muted tile-row" data-widget="${escape(w)}">${w === 'usage' ? 'Usage has its own tab.' : w === 'notifications' ? 'Notifications show on the desktop.' : 'Edit names and icons on the desktop.'}</p>`;
    type Ref = { id: string; kind?: 'scripts' | 'apps' | 'pages'; title?: string; missing?: true };
    for (const space of (data.space ?? []) as { id: string; title: string; text: string; widget?: string; widgets?: string[]; order?: string[]; logs: { id: string; title: string }[]; notes?: string; data?: { id: string; title: string }[]; cards?: { id: string; title: string }[]; links?: { url: string; title: string }[]; folders?: { id: string; title: string; root?: string }[]; quick_note?: { root: string; path: string }; refs?: Ref[]; checklists?: { id: string; title: string }[] }[]) {
      const text = space.text ? [`<p class="muted" data-space-text>${escape(space.text)}</p>`] : [];
      // Notes (threat model row 34): the list loads when the row opens; a note opens in the file editor below.
      const folder = space.notes ? [row(`Notes<small>${escape(space.notes)}</small>`, `<div data-notes="${escape(space.notes)}"><p class="muted">Loading…</p></div>`)] : [];
      // Data tiles (threat model row 70) run while their row is open; links are http(s) only (the daemon refused the rest).
      const tiles = (space.data ?? []).map((tile) => row(escape(tile.title), `<div data-tile="${escape(tile.id)}">${tileHtml(null, escape)}</div>`));
      // Cards (threat model row M5): the card's HTML in the artifact frame, its script's JSON posted in as data (feedCard).
      const cards = (space.cards ?? []).map((card) => row(escape(card.title), `<div data-tile="${escape(card.id)}" data-card="${escape(card.title)}"><div class="card-frame"></div><div class="card-note" role="status">${tileHtml(null, escape)}</div></div>`));
      const webLinks = (space.links ?? []).map((link) => `<p class="tile-row">${linkHtml(link, escape, false)}</p>`);
      // Folder lists (threat model row M2-a): the count fills when the window opens; each file opens read-only in its row.
      const lists = (space.folders ?? []).map((list) => row(`${escape(list.title)}<small><span data-folder-count="${escape(list.id)}">…</span><span data-folder-unit></span></small>`,
        `<div data-folder="${escape(list.id)}"${list.root ? ` data-root="${escape(list.root)}"` : ''}><p class="muted">Loading…</p></div>`));
      // Checklists (threat model row M4-a): read when the window opens; each press is one mark or one review line.
      const checks = (space.checklists ?? []).map((list) => row(`${escape(list.title)}<small data-ck-count="${escape(list.id)}">${escape(checklistLine(checklists[list.id]))}</small>`, `<div data-ck="${escape(list.id)}">${checklistHtml(list.id, null, escape)}</div>`));
      // References: a script is its own row (Run included), a page its link, an app is the laptop's; an ID nothing has says so.
      // A section naming sprint: its buttons and script refs are the sprint window's (W-M), so they are not rows here too.
      const sprint = space.widget === 'sprint';
      const refs = (space.refs ?? []).filter((ref) => !(sprint && ref.kind === 'scripts')).map((ref) => {
        if (ref.missing || !ref.title) return `<div class="row missing" data-ref-missing aria-disabled="true"><span>${escape(ref.id)}</span><small>not found</small></div>`;
        const attrs = ` data-ref="${escape(ref.id)}"`, part = ref.kind === 'scripts' ? scriptParts.get(ref.id) : undefined;
        if (part) return row(part[0], part[1], attrs);
        const page = ref.kind === 'pages' ? (data.pages as Item[]).find((item) => item.id === ref.id) : undefined;
        if (page) return row(`${escape(ref.title)}<small>link</small>`, /^https?:\/\//i.test(page.url)
          ? `<a class="link" href="${escape(page.url)}" target="_blank" rel="noopener noreferrer">${escape(page.url)}</a>`
          : `<button type="button" class="link" data-open-page="${escape(page.id)}" data-url="${escape(page.url)}">Open on the laptop</button>`, attrs);
        return row(`${escape(ref.title)}<small>app · on the laptop</small>`, '<p class="muted">Apps start on the laptop: open it from Mission there.</p>', attrs);
      });
      const quick = space.quick_note ? [`<div class="tile-row" data-qn="${escape(JSON.stringify(space.quick_note))}">${quickNoteHtml(escape, space.quick_note, quickTyped[space.quick_note.root + '/' + space.quick_note.path])}</div>`] : [];
      // What the section shows comes first and its buttons after them (actions under the information).
      // The section's order field (the desktop's too) moves these; the text is not a row, so it is not counted.
      const parts: Record<string, string[]> = { text, quick_note: quick, notes: folder, logs: space.logs.map((log) => row(escape(log.title), lazy({ name: log.id }))), data: tiles, cards, links: webLinks,
        folders: lists, checklists: checks, refs, widgets: (space.widgets ?? []).map(widgetRow), buttons: sprint ? [] : groups.get(space.id) ?? [] };
      const ordered = partOrder(space.order, PHONE_PARTS).flatMap((part) => parts[part]);
      // A widget section is the phone's own window for it: it draws a window of its own only for the other things it holds, the widget's row first.
      // A section with nothing to draw (widget or not) draws no empty window here, whatever it is named.
      if (!ordered.length) { groups.delete(space.id); names.delete(space.id); continue; }
      if (ordered[0] === text[0] && text.length) { notes.set(space.id, text[0]); ordered.shift(); }
      if (space.widget) ordered.unshift(widgetRow(space.widget));
      groups.set(space.id, ordered);
      counts.set(space.id, ordered.length - (ordered.includes(text[0]) ? 1 : 0));
      names.set(space.id, [...(names.get(space.id) ?? []), ...(space.notes ? ['Notes'] : []), ...space.logs.map((log) => log.title), ...(space.data ?? []).map((tile) => tile.title), ...(space.links ?? []).map((link) => link.title),
        ...(space.folders ?? []).map((list) => list.title), ...(space.checklists ?? []).map((list) => list.title), ...(space.refs ?? []).map((ref) => ref.title ?? ref.id)]);
    }
    const links = [...data.pages, ...data.apps.filter((item: Item) => item.url)].map((item: Item) => (/^https?:\/\//i.test(item.url)
      ? `<li><a class="link" href="${escape(item.url)}" target="_blank" rel="noopener noreferrer">${escape(item.title)}</a></li>`
      // M6: another program's link opens on the laptop only after the full link was shown and confirmed.
      : `<li><button type="button" class="link" data-open-page="${escape(item.id)}" data-url="${escape(item.url)}">${escape(item.title)} (opens on the laptop)</button></li>`)).join('');
    const laptopApps = data.apps.filter((item: Item) => !item.url).length;
    const status = escape(String(data.primary?.status ?? '').replace(/\*\*/g, ''));
    // A panel named anywhere is the ICM rule's signal; a built-in tile is not a panel. Once a section names a tile, only the named ones show.
    const space = (data.space ?? []) as { id: string; widget?: string; widgets?: string[] }[], panel = (w?: string) => !!w && !TILE_WIDGETS.includes(w);
    const widgets = space.some((s) => panel(s.widget) || s.widgets?.some(panel)), tiles = TILE_WIDGETS.some((w) => space.some((s) => naming(s, w)));
    const icm = tiles ? space.some((s) => naming(s, 'idea')) : widgets || (!!data.icmFiles && !widgets), sprintOn = !tiles || space.some((s) => naming(s, 'sprint'));
    const order = space.map((s) => s.id), spaceRank = (key: string) => { const i = order.indexOf(key); return i < 0 ? order.length : i; };
    // Item 14: a laptop is updating this server's P9; it restarts once no chat is mid-turn (apps/server/update.mjs).
    // A fresh profile shows only the onboarding card (M4, threat model row 72).
    if (data.empty) {
      const shown = tplPreview ? guide?.templates.find((entry) => entry.name === tplPreview) : undefined;
      one('#mission').innerHTML = shown ? previewCard(shown, escape) : onboardCard({ templates: guide?.templates ?? [], spaces: data.spaces ?? [], current: data.spaceName ?? null, protect: data.fileProtection === true }, escape);
      if (shown && chooseArmed) say(ARMED);
      if (!guide) void loadGuide();
    } else keepOpen(() => { one('#mission').innerHTML = spacePicker(data.spaces ?? [], data.spaceName ?? null, escape) + (data.update ? `<article class="card warn" data-update><h2>P9 is updating to ${escape(data.update.version)}</h2><p>${data.update.phase === 'waiting-turns' ? `It restarts when ${data.update.turns} chat${data.update.turns === 1 ? ' finishes its' : 's finish their'} turn. New messages wait until it is back.` : data.update.phase === 'restarting' ? 'It is restarting now; this page reconnects by itself.' : 'Building the new version beside the running one. Chats keep working.'}</p></article>` : '') + (data.restart?.needed ?`<article class="card warn"><h2>Restart P9 to apply</h2><p>The workspace folder ${escape(data.restart.folder)} was not there when P9 started, so it is using the default folder. Restart P9 on the computer.</p></article>` : '') + (data.settingsError ? `<article class="card warn"><h2>Settings</h2><p>settings.json has a problem, so the last good settings are in use: ${escape(data.settingsError)}</p></article>` : '') + (data.invalid.length ? `<article class="card warn"><h2>Registry</h2><p>${data.invalid.length} entries are malformed and hidden.</p></article>` : '')
      + '<div class="tiles"><h2 class="grp a">Needs attention</h2><h2 class="grp b">Everything else</h2>'
      + win('queue', 'Waiting on you', data.queue.length, data.queue[0] ? escape(data.queue[0].title) : 'Nothing is waiting on you.', queue ? sortPick + queue : '<div class="empty">Nothing is waiting on you.</div>')
      + win('primary', 'Main project', escape(data.primary?.name ?? 'None'), status, `<article class="card"><h2>${escape(data.primary?.name ?? 'No primary project')}</h2><small>${status}</small></article>`)
      // + New idea writes to _ideas: an ICM widget, shown only where the desktop shows the ICM widgets (finding 3a).
      + (icm ? win('idea', 'New idea', '+', 'Saved to _ideas/', row('+ New idea', '<form data-idea><p class="muted">Saved to _ideas/, or _ideas/needs-done/ for a fix to something that already exists.</p><input name="name" placeholder="short-name" required><textarea name="text" rows="6"></textarea><label><input type="checkbox" name="needs"> A fix for an existing project (needs-done)</label><button type="submit">Save idea</button><p class="muted" data-note></p></form>')) : '')
      + (sprintOn ? '<div id="sprint"></div>' : '')
      // The space's sections come first, in the order of its file (so Reviews sits under Sprint), then the other groups.
      + [...groups].sort(([a], [b]) => spaceRank(a) - spaceRank(b)).map(([group, rows], index) => win('g' + index, escape(titles.get(group) ?? group), counts.get(group) ?? rows.length, escape((names.get(group) ?? []).join(' · ')),(notes.get(group) ?? '') + rows.join(''))).join('')
      + win('pages', 'Pages', data.pages.length, escape(data.pages.map((item: Item) => item.title).join(' · ')) || 'No pages.',`<ul class="list">${links}</ul>` + (laptopApps ? `<p class="muted">${laptopApps} laptop apps open from the desktop.</p>` : ''))
      + '</div>'; });
    missionDrawn = true;
    if (!cached) { lastMission = data; keep('p9-mission', data); keptMission('answers'); keptMission('idea'); }
  } catch { if (cached) lastMission = null; else if (!missionDrawn) one('#mission').innerHTML = '<div class="empty">Mission Control is unavailable.</div>'; return; }
  if (!cached) void loadSprint();
}
// Sprint tracker: a tile while the computer has a sprint status file (404 = none, so no tile); one ring per chunk, the
// sprint scripts (registry ids sprint-start, sprint-close, sprint-heavy; they ask first like any script) and Open tmux.
type Sprint = { sprint: string; updatedAt: string; cutoff: string; overall?: number; chunks: { id: string; title: string; state: string; percent: number; waitingOn: string; steps?: string; activity?: string }[] };
const SPRINT_SCRIPTS = [['sprint-start', 'Sprint start'], ['sprint-close', 'Sprint close'], ['sprint-heavy', 'Heavy services']];
async function loadSprint() {
  const target = document.querySelector<HTMLElement>('#sprint');
  if (!target) return;
  let data: Sprint | null = null, error = '';
  try { data = await request('/mission/sprint'); } catch (failed) {
    const body = (failed as { body?: { error?: string; reason?: string } }).body;
    if (!body || body.error === 'no-sprint' || body.error === 'settings-missing') { target.innerHTML = ''; return; }
    error = body.reason ?? body.error ?? 'unreadable';
  }
  const rings = data ? data.chunks.map((c) => `<div class="spr" data-state="${escape(['running', 'waiting', 'merged', 'blocked'].includes(c.state) ? c.state : 'unknown')}"><div class="ring" role="img" aria-label="${escape(c.id)} ${escape(c.state)} ${c.percent}%" style="--p:${Number(c.percent)}"><b>${Number(c.percent)}%</b></div>`
    + `<div class="spt"><b>${escape(c.id)} · ${escape(c.title)}</b><small class="st">${escape(c.state)}${c.activity ? ` · <span data-activity="${escape(c.activity)}">${escape(c.activity)}</span>` : ''}${c.steps ? ` · <span data-steps>${escape(c.steps)}</span>` : ''}</small>${c.waitingOn && (c.state === 'waiting' || c.state === 'blocked') ? `<small class="muted">Waiting on: ${escape(c.waitingOn)}</small>` : ''}</div></div>`).join('') || '<div class="empty">No chunks in the status file yet.</div>' : '';
  const overall = data && Number.isFinite(data.overall) ? `<div class="spall"><div class="ring" role="img" aria-label="Whole sprint ${Number(data.overall)}%" style="--p:${Number(data.overall)}" data-overall><b>${Number(data.overall)}%</b></div><div class="spt"><b>Whole sprint</b><small class="muted">${data.chunks.filter((c) => c.state === 'merged').length} of ${data.chunks.length} merged</small></div></div>` : '';
  // W-M: the section naming sprint runs its own buttons and script refs, and only those; the three above are the unnamed window's.
  const sec = mission.space?.find((s) => naming(s, 'sprint')), own = sec ? [...mission.scripts.filter((item) => item.section === sec.id).map((item) => item.id),
    ...(sec.refs ?? []).filter((ref) => ref.kind === 'scripts').map((ref) => ref.id)] : [];
  const scripts = (sec ? own.map((id) => [id, mission.scripts.find((item) => item.id === id)?.title ?? id]) : SPRINT_SCRIPTS).map(([id, label]) => { const index = mission.scripts.findIndex((item) => item.id === id);
    return index < 0 ? `<p class="muted">${escape(label)}: add a ${escape(id)} button to the registry.</p>` : `<form data-run="${index}"><button type="submit">${escape(label)} (asks first)</button></form><pre data-output hidden></pre><button type="button" data-copy hidden>Copy</button>`; }).join('');
  const merged = data ? data.chunks.filter((c) => c.state === 'merged').length : 0;
  keepOpen(() => { target.innerHTML = win('sprint', data ? 'Sprint · ' + escape(data.sprint || 'unnamed') : 'Sprint', data ? `${merged}/${data.chunks.length}` : '!',
    data ? `merged · updated ${escape(data.updatedAt || 'unknown')}` : 'status file unreadable',
    (data ? `${overall}<p class="muted" data-sprint-times>${escape(sprintTimes(data))}</p><div class="springs">${rings}</div>`
      : `<article class="card warn"><p>The sprint status file is there but P9 cannot read it (${escape(error)}).</p></article>`)
    + `<div class="sprint-acts">${scripts}<button type="button" class="quiet" data-sprint-tmux>Open tmux</button><p class="muted" data-tmux-note></p></div>`, !data); });
}
one('#mission').addEventListener('click', async (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-sprint-tmux]');
  if (!button) return;
  const result = await mutate('/mission/sprint/tmux', {});
  if (result.status !== 201) { button.parentElement!.querySelector<HTMLElement>('[data-tmux-note]')!.textContent = 'Not opened: ' + String(result.body.error ?? result.status); return; }
  button.closest('dialog')?.close();
  show('terminal'); await openTerminal(String(result.body.terminal));
});
// A row's text loads when it is opened.
const ago = (min: number) => min < 60 ? `${min} min` : min < 2880 ? `${Math.round(min / 60)} h` : `${Math.round(min / 1440)} d`;
const lazy = (query: Record<string, string>) => `<pre data-text="${escape(new URLSearchParams(query).toString())}">Loading…</pre>`;
one('#mission').addEventListener('click', (event) => {
  const target = event.target as Element;
  const open = target.closest<HTMLElement>('[data-open]');
  // A Run pill runs a script with no fields at once and opens one with fields at its first field; the row opens either way, for the output.
  const now = target.closest<HTMLElement>('[data-run-now]');
  if (now) {
    const details = now.closest('details')!, form = details.querySelector<HTMLFormElement>('form[data-run]')!, field = form.querySelector<HTMLElement>('input, select');
    details.open = true;
    if (field) field.focus(); else form.requestSubmit();
  }
  else if (open) { const box = document.getElementById('w-' + open.dataset.open) as HTMLDialogElement | null; if (!box) return; openWindow = open.dataset.open!; box.showModal(); void loadFolders(box); }
  else if (target.closest('[data-close]')) target.closest('dialog')!.close();
});
// Close button or Escape; a dialog removed by a reload is outside #mission by then, so it never clears this.
one('#mission').addEventListener('close', () => { openWindow = ''; expanded = new Set(); }, true);
// A window's folder lists, once per drawing: the count in the row, the files (newest first) in its body, each a row whose
// text loads read-only from the folder's own list (a path the list does not hold is refused by the daemon).
// Checklists: the daemon's last reply per ID, and the Apply pressed once (it runs on the second press).
let checklistArmed = '';
async function loadChecklist(list: HTMLElement) {
  const id = list.dataset.ck!;
  try { checklists[id] = await request('/mission/checklist?' + new URLSearchParams({ id })); }
  catch (error) { checklists[id] = checklistAnswer(0, (error as { body?: unknown }).body ?? { error: (error as Error).message }); }
  list.innerHTML = checklistHtml(id, checklists[id], escape, checklistArmed);
  const line = document.querySelector(`#mission [data-ck-count="${CSS.escape(id)}"]`); if (line) line.textContent = checklistLine(checklists[id]);
}
one('#mission').addEventListener('click', async (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-ck] button');
  if (!button) return;
  const list = button.closest<HTMLElement>('[data-ck]')!, id = list.dataset.ck!, act = checklistAction(button, checklists[id], checklistArmed);
  if (!act) return;
  checklistArmed = act.arm ?? '';
  if (act.arm) { list.innerHTML = checklistHtml(id, checklists[id], escape, checklistArmed); return; }
  button.disabled = true;
  let refused = '';
  try { const done = await mutate('/mission/checklist', act.body as Json); if (done.status >= 300) refused = String((done.body as { error?: string })?.error ?? done.status); }
  catch (error) { refused = (error as Error).message; }
  await loadChecklist(list);
  const reply = checklists[id] as { error?: string; note?: string };
  if (refused && !reply.error) { reply.note = refused; list.innerHTML = checklistHtml(id, reply, escape, checklistArmed); }
});
async function loadFolders(box: HTMLElement) {
  for (const list of box.querySelectorAll<HTMLElement>('div[data-ck]:not([data-loaded])')) { list.dataset.loaded = '1'; void loadChecklist(list); }
  // Quick note (threat model row 76): the phone's write goes through mutate (session, CSRF, one-use op ID); typed text stays on a refusal.
  for (const form of box.querySelectorAll<HTMLFormElement>('form[data-quicknote]:not([data-loaded])')) {
    form.dataset.loaded = '1';
    const qn = JSON.parse((form.parentElement as HTMLElement).dataset.qn!), status = form.querySelector<HTMLElement>('[data-qn-status]')!;
    const kept = quickTyped[qn.root + '/' + qn.path] ??= {};
    const say = (words: string) => { status.textContent = kept.status = words; };
    form.oninput = () => { kept.title = (form.elements.namedItem('title') as HTMLInputElement).value; kept.body = (form.elements.namedItem('body') as HTMLTextAreaElement).value; };
    form.onsubmit = async (event) => {
      event.preventDefault();
      const title = (form.elements.namedItem('title') as HTMLInputElement), text = (form.elements.namedItem('body') as HTMLTextAreaElement);
      const file = quickNotePath(qn.path, title.value);
      if (!file) { say('Type a title first.'); return; }
      let r: { status: number; body: any };
      try { r = await mutate('/mission/notes/create', { root: qn.root, path: file, content: text.value.replace(/\s+$/, '') + '\n' }); }
      catch (error) { say('Not saved (' + (error as Error).message + '). Your text is still here.'); return; }
      say(quickNoteWords(r, file, qn));
      if (r.status === 201) { form.reset(); kept.title = kept.body = ''; }
    };
  }
  await Promise.all([...box.querySelectorAll<HTMLElement>('div[data-folder]:not([data-loaded])')].map(async (list) => {
    list.dataset.loaded = '1';
    const id = list.dataset.folder!, count = box.querySelector<HTMLElement>(`[data-folder-count="${CSS.escape(id)}"]`), unit = count?.nextElementSibling as HTMLElement | null;
    try {
      const { files, total, partial } = await request('/mission/folder?' + new URLSearchParams({ id })) as { files: { path: string; name: string; modified: number }[]; total: number; partial: boolean };
      if (count) count.textContent = String(total);
      if (unit) unit.textContent = total === 1 ? ' file' : ' files';
      list.innerHTML = (files.length < total || partial ? `<p class="muted">${files.length < total ? `The newest ${files.length} of ${total}` : ''}${partial ? ' · a very big folder: some subfolders were not read' : ''}</p>` : '')
        + (files.length ? files.map((f) => row(`${escape(f.name)}<small>${ago(Math.max(0, Math.round((Date.now() - f.modified) / 60000)))} ago</small>`,
          `<${/\.md$/i.test(f.name) ? 'div class="md"' : 'pre'} data-src="/mission/folder/file" data-text="${escape(new URLSearchParams({ id, path: f.path }).toString())}">Loading…</${/\.md$/i.test(f.name) ? 'div' : 'pre'}>`)).join('') : '<p class="muted">No files match.</p>');
    } catch (error) {
      const code = (error as Error).message, refused = code === 'root-refused';
      if (count) count.textContent = refused ? 'refused' : 'unreadable';
      if (unit) unit.textContent = refused ? ': it holds the workspace or P9\'s own files' : '';
      list.innerHTML = `<p class="muted">${refused ? 'Mission does not list this folder: it holds the workspace or P9\'s own files.' : code === 'unknown-root' && list.dataset.root === 'vault' ? 'Pick the vault folder in the P9 desktop app.' : `Could not list this folder (${escape(code)}).`}</p>`;
    }
  }));
}
one('#mission').addEventListener('toggle', async (event) => {
  const tile = (event.target as HTMLDetailsElement).open && (event.target as HTMLElement).querySelector<HTMLElement>(':scope > .body > div[data-tile]');
  if (tile && !tile.dataset.timer) {
    tile.dataset.timer = String(setInterval(() => {
      if (!tile.isConnected || !tile.closest('details')?.open || !tile.closest('dialog')?.open) { clearInterval(Number(tile.dataset.timer)); delete tile.dataset.timer; return; }
      if (!document.hidden) void pullTile(tile);
    }, 30000));
    void pullTile(tile);
  }
  const list = (event.target as HTMLElement).querySelector<HTMLElement>(':scope > .body > div[data-notes]');
  if (list && !list.dataset.loaded) {
    list.dataset.loaded = '1';
    const root = list.dataset.notes!;
    try {
      const { files, total, partial } = await request('/mission/notes?' + new URLSearchParams({ root })) as { files: { path: string; modified: number }[]; total: number; partial: boolean };
      list.innerHTML = `<p class="muted">${files.length < total ? `Showing the newest ${files.length} of ${total} notes` : `${total} notes`}${partial ? ' · a very big folder: some subfolders were not read' : ''}</p>`
        + `<ul class="list">${files.map((f) => `<li><button type="button" class="quiet" data-note-root="${escape(root)}" data-note="${escape(f.path)}">${escape(f.path)} <small class="muted">${ago(Math.max(0, Math.round((Date.now() - f.modified) / 60000)))} ago</small></button></li>`).join('')}</ul>`;
    } catch (error) { list.innerHTML = `<p class="muted">Could not list the notes (${escape((error as Error).message)})</p>`; }
  }
  const pre = (event.target as HTMLElement).querySelector<HTMLElement>(':scope > .body > [data-text]');
  if (!pre || pre.dataset.loaded) return;
  pre.dataset.loaded = '1';
  // O67: a Markdown file's box is a div and reads rendered (md: raw HTML, links and images as text); a log stays as it was written.
  try { const got = String((await request((pre.dataset.src ?? '/mission/space-log') + '?' + pre.dataset.text)).text); if (pre.tagName === 'PRE') pre.textContent = got; else pre.innerHTML = md.parse(got) as string; } catch (error) { pre.textContent = `Could not read it (${(error as Error).message})`; }
}, true);
// A data tile's answer (threat model row 70), drawn as text by the same code as the desktop's.
async function pullTile(tile: HTMLElement) {
  const response = await fetch('/mission/data?' + new URLSearchParams({ id: tile.dataset.tile! }), { cache: 'no-store' }).catch(() => null);
  if (response?.status === 401) return toLogin();
  drawTile(tile, response ? tileAnswer(response.status, await response.json().catch(() => ({}))) : { error: 'no connection' });
}
const drawTile = (tile: HTMLElement, answer: Json) => tile.dataset.card === undefined ? void (tile.innerHTML = tileHtml(answer, escape)) : void feedCard(tile, answer);
// A card (M5, threat model row M5): its HTML is read once into the artifact frame; each answer's JSON goes in as data,
// anything else (Allow, a bad run, an unreadable file) shows under the frame as text.
const cardJson = new WeakMap<HTMLElement, unknown>();
async function feedCard(tile: HTMLElement, answer: Json) {
  const note = tile.querySelector<HTMLElement>('.card-note')!, box = tile.querySelector<HTMLElement>('.card-frame')!;
  const send = () => { const frame = box.querySelector('iframe'); if (cardJson.has(tile) && tile.dataset.rendered === 'rendered') frame?.contentWindow?.postMessage({ p9: 'data', json: cardJson.get(tile) }, '*'); };
  // A card that stopped with an error keeps saying so: the 30 s refresh brings new JSON but never runs the card again. The
  // error's own text is kept (the frame says 'rendered' right after it), and a JSON answer puts it back over a tile error.
  const stopped = () => 'The card stopped with an error: ' + tile.dataset.cardError;
  if (answer.json !== undefined) { cardJson.set(tile, answer.json); if (tile.dataset.cardError !== undefined) note.textContent = stopped(); else note.replaceChildren(); }
  else note.innerHTML = tileHtml(answer, escape, 'card');
  if (box.dataset.read) return send();
  box.dataset.read = '1';
  const response = await fetch('/mission/card?' + new URLSearchParams({ id: tile.dataset.tile! }), { cache: 'no-store' }).catch(() => null);
  const body = await response?.json().catch(() => ({}));
  if (response?.status !== 200 || typeof body?.html !== 'string') { note.innerHTML = `<p class="tile-note">Could not read the card: ${escape(body?.detail || body?.error || 'no connection')}</p>`; return; }
  mountCard(box, tile.dataset.card, body.html, { page: '/frame/', base: '/frame/', onState: (kind: string, text: string) => {
    tile.dataset.rendered = kind;
    if (kind === 'rendered') send();
    if (kind === 'error') { tile.dataset.cardError = text; note.textContent = stopped(); }
  } });
}
// Onboarding (M4): the shipped guide and templates, fetched once. The phone has no edit form, so Build it yourself is the guide.
let guide: { guide: string; templates: { name: string; title: string; about: string; sections: { title: string; icon?: string; text?: string }[] }[] } | null = null;
// Finding 4: a template tap previews it; Choose template writes a new space. File protection's second tap is remembered here.
let tplPreview: string | null = null, chooseArmed = false;
const ARMED = 'File protection is on. Tap Choose template again to add it.';
const say = (text: string) => { const note = document.querySelector('#mission [data-onboard-note]'); if (note) note.textContent = text; };
async function loadGuide() {
  try { guide = await request('/mission/guide'); } catch { return; }
  if (mission?.empty) void loadMission(true);
}
one('#mission').addEventListener('click', async (event) => {
  const target = event.target as Element, build = target.closest<HTMLButtonElement>('[data-build]'), template = target.closest<HTMLButtonElement>('[data-template]');
  if (target.closest('[data-open-protect]')) { await openSettings(); const input = document.getElementById('setProtect'); input?.scrollIntoView({ block: 'center' }); input?.focus(); }
  if (target.closest('[data-yourself]')) openSheet('Build it yourself', `<div class="notes-md" data-guide>${guide ? md.parse(guide.guide) : 'Loading the guide…'}</div>`);
  if (build) {
    build.disabled = true;
    const result = await mutate('/mission/build', { provider: build.dataset.build });
    build.disabled = false;
    if (result.status === 201) openChat(result.body.conversation as string); else say(build.textContent + ': ' + (result.body?.error ?? result.status));
  }
  if (template) { tplPreview = template.dataset.template ?? null; chooseArmed = false; void loadMission(true); }
  if (target.closest('[data-preview-back]')) { tplPreview = null; chooseArmed = false; void loadMission(true); }
  const choose = target.closest<HTMLButtonElement>('[data-choose]');
  if (choose) {
    const name = choose.dataset.choose!, space = freeName(name, mission?.spaces ?? []);
    choose.disabled = true;
    const result = await mutate('/mission/template', { name, space, ...(chooseArmed ? { confirm: true } : {}) });
    choose.disabled = false;
    if (result.status === 403 && !chooseArmed) { chooseArmed = true; say(ARMED); return; }
    if (result.status !== 201) { say(templateWords(result.status, result.body)); return; }
    await mutate('/mission/space', { name: space });
    tplPreview = null; chooseArmed = false; void loadMission();
  }
});
one('#mission').addEventListener('change', (event) => {
  const sort = (event.target as Element).closest<HTMLSelectElement>('[data-queue-sort]');
  if (!sort) return;
  try { localStorage.setItem('p9-queue-sort', sort.value); } catch {}
  void loadMission(true);
});
one('#mission').addEventListener('change', async (event) => {
  const pick = (event.target as Element).closest<HTMLSelectElement>('[data-space-pick]');
  if (!pick) return;
  // O67: a change that did not happen says so under the picker, which the reload has put back on the space still shown.
  let failed = '';
  pick.disabled = true; // one change at a time: the picker shows the asked-for space until the reload below
  try { const result = await mutate('/mission/space', { name: pick.value || null }); if (result.status >= 300) failed = String(result.body?.reason ?? result.body?.error ?? result.status); }
  catch (error) { failed = (error as Error).message; }
  await loadMission();
  pick.disabled = false;
  if (failed) document.querySelector('#mission [data-space-picker]')?.insertAdjacentHTML('afterend', `<p class="tile-note" data-space-failed role="status">The space was not changed (${escape(failed)}).</p>`);
});
one('#mission').addEventListener('click', async (event) => {
  const allow = (event.target as Element).closest<HTMLButtonElement>('[data-tile-allow]');
  if (!allow) return;
  const tile = allow.closest<HTMLElement>('[data-tile]')!;
  const result = await mutate('/mission/data/allow', { id: tile.dataset.tile });
  if (result.status === 200) await pullTile(tile); else drawTile(tile, tileAnswer(result.status, result.body));
});
// O67: one follow per output, ended for good when its window closes (reopening does not bring it back) or a newer run takes the output.
const following = new WeakMap<HTMLElement, object>();
async function follow(output: HTMLElement, start: () => Promise<string | null>) {
  const me = {}; following.set(output, me);
  let from = 0, closed = false;
  // The close is watched from before the run is asked for: a window closed while that request is out is closed all the same.
  const dialog = output.closest('dialog'), shut = () => { closed = true; };
  dialog?.addEventListener('close', shut, { once: true });
  // Nobody reads a closed window. ponytail: the run goes on; its later output is not shown on reopening.
  const over = () => following.get(output) !== me /* a newer run has this output */ || ((closed || !output.isConnected) && ((output.textContent += '\n[window closed: later output not shown]'), true));
  try {
    const run = await start();
    if (run === null) return;
    for (;;) {
      if (over()) return;
      const part = await request(`/runs/${encodeURIComponent(run)}?from=${from}`);
      if (over()) return;
      output.textContent += part.output; from = part.next;
      if (part.done) { output.textContent += part.code === 0 ? '' : `\n[exit ${part.code}]`; return; }
      await new Promise((resolve) => setTimeout(resolve, 700));
    }
  } finally { dialog?.removeEventListener('close', shut); }
}
one('#mission').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target as HTMLFormElement;
  if (form.dataset.run !== undefined) {
    const item = mission.scripts[Number(form.dataset.run)];
    if (item.confirm && !confirm(`Run "${item.title}"?`)) return;
    const output = form.nextElementSibling as HTMLElement; output.hidden = false; output.textContent = '';
    // Copy (approved for the phone): a plain-text write from this tap only; the page never reads the clipboard (threat model row 19).
    const copy = output.nextElementSibling as HTMLButtonElement; copy.hidden = false; copy.textContent = 'Copy';
    copy.onclick = () => navigator.clipboard.writeText(output.textContent ?? '').then(() => 'Copied', () => 'Copy failed').then((said) => { copy.textContent = said; });
    const args = [...form.querySelectorAll<HTMLInputElement | HTMLSelectElement>('input, select')].map((input) => input.value).filter((_, index, all) => all.slice(index).some(Boolean));
    await follow(output, async () => {
      const result = await mutate(`/scripts/${encodeURIComponent(item.id)}/run`, { args, ...(item.confirm && { confirm: true }) });
      if (result.status === 202) return String(result.body.run);
      output.textContent = result.body.launched ? 'Started.' : `Could not run: ${result.body.reason ?? result.body.error ?? result.status}`;
      return null;
    }).catch(() => { output.textContent += '\n[lost the run output]'; });
  } else if (form.dataset.idea !== undefined) {
    const field = (name: string) => form.elements.namedItem(name) as HTMLInputElement, note = form.querySelector<HTMLElement>('[data-note]')!;
    const result = await mutate('/mission/idea', { name: field('name').value, text: field('text').value, needs_done: field('needs').checked });
    note.textContent = result.status === 201 ? `Saved ${result.body.path}.` : `Not saved: ${result.body.error ?? result.status}`;
    if (result.status === 201) { form.reset(); typed.idea = null; }
  } else if (form.dataset.answer !== undefined) {
    const item = mission.queue[Number(form.dataset.answer)], note = form.querySelector<HTMLElement>('[data-note]')!;
    const result = await mutate('/mission/answer', { name: item.name, hash: item.hash, answer: form.querySelector('textarea')!.value.replace(/\s+/g, ' ').trim() });
    if (result.status === 200) { note.textContent = 'Answer saved.'; form.querySelector('textarea')!.value = ''; delete typed.answers[item.name]; setTimeout(() => void loadMission(), 900); }
    else note.textContent = result.status === 409 ? 'The file changed since it loaded. Refresh and answer again.' : `Not saved: ${result.body.error ?? result.status}`;
  }
});
one('#mission').addEventListener('click', async (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>('[data-open-page]');
  if (!button || !confirm(`Open this link on the laptop?\n\n${button.dataset.url}`)) return;
  const result = await mutate(`/pages/${encodeURIComponent(button.dataset.openPage!)}/launch`, { confirm: true });
  button.textContent = result.status === 200 ? 'Opened on the laptop' : `Not opened: ${result.body.reason ?? result.body.error ?? result.status}`;
});
one<HTMLButtonElement>('#refreshMission').onclick = (event) => void refreshing(event.currentTarget as HTMLButtonElement, loadMission);

// P5: a used-% ring with the % inside and when it resets under it: cyan, amber from 75%, red from 90%; a window that
// already reset shows empty ("new window").
// Spec §6, P5: the cost is what the agent reports, which is the API price of the tokens; on a subscription it is not what
// was paid, so it says so. A cost under a cent is not shown as $0.00.
const cents = (usd: number) => usd > 0 && usd < 0.005 ? '< $0.01' : '$' + usd.toFixed(2);
// P6: a refresh button turns while its load runs (at least half a second, so a fast answer is still seen) and the bar
// says when the screen last loaded.
async function refreshing(button: HTMLButtonElement, load: () => Promise<unknown>) {
  button.setAttribute('aria-busy', 'true'); button.disabled = true;
  try { await Promise.all([load(), new Promise((resolve) => setTimeout(resolve, 500))]); } finally { button.removeAttribute('aria-busy'); button.disabled = false; }
}
// P9 (threat model row 31): sign in to Claude or Codex from the phone, the wizard's own login on the daemon's machine. The
// daemon hands over only a vendor's sign-in URL and Codex's code; the link is set as a property and opens only on a tap.
type SignIn = { signedIn: boolean; running: boolean; url: string | null; code: string | null; unsupported: boolean; exit: number | null;
  external?: true; name?: string; how?: string }; // review 670 #10: external, an agent signed in to in its own program (no start here)
const SIGN_IN: [agent: 'claude' | 'codex', name: string, page: string][] = [['claude', 'Claude', 'Claude'], ['codex', 'Codex', 'OpenAI']];
let signInShown = '', signInTimer = 0, signInAsked = 0, signInData: Record<string, SignIn> | null = null;
const signInNote: Record<string, string> = {};
async function loadSignIn() {
  clearTimeout(signInTimer);
  const box = one('#signIn'), asked = ++signInAsked;
  // Unreachable after a first answer: the cards stay as last seen (a code typed in the box with them) and say so.
  let stale = false, answer: Record<string, SignIn> | undefined;
  try { answer = await request('/phone/sign-in'); }
  catch { stale = true; }
  // O68 c: answers can come back out of order (the page's first-load ask can land after a later one), and an older
  // answer drew over a newer one. Only the newest ask is drawn; it also sets the next poll.
  if (asked !== signInAsked) return;
  if (answer) signInData = answer;
  const data = signInData;
  if (!data) { box.innerHTML = '<article class="card warn"><h2>Sign-in unavailable</h2><p>The daemon did not answer.</p></article>'; signInShown = ''; return; }
  const key = JSON.stringify([data, signInNote, stale]);
  if (key !== signInShown) {
    signInShown = key;
    const typed = box.querySelector<HTMLInputElement>('[data-sign-code]')?.value ?? '';
    box.innerHTML = (stale ? '<p class="muted card">The daemon did not answer: this is the last sign-in state it sent.</p>' : '') + SIGN_IN.map(([agent, name, page]) => {
      const s = data[agent], note = signInNote[agent];
      const ended = !s.running && s.exit !== null && !s.signedIn;
      const said = s.unsupported ? `This Codex has no sign-in with a code (P9 was built with Codex 0.172.0, which has one). Sign in from the desktop's Sign in in a terminal and follow what Codex prints there.`
        : ended ? `${name} sign-in ended without signing in. Sign in starts it again; finish on ${page}'s page before it ends.` : '';
      const running = !s.running ? '' : !s.url ? '<p class="muted">Starting sign-in…</p>'
        : `<p><a data-sign-link="${agent}" target="_blank" rel="noopener noreferrer"></a></p>`
          + (agent === 'codex' ? (s.code ? `<p class="muted">Enter this one-time code there. It lasts 15 minutes.</p><p class="sign-code"><code>${escape(s.code)}</code></p>` : '<p class="muted">Getting a code…</p>')
            : `<p class="muted">After you sign in, Claude shows a code. Paste it here.</p><form class="sign-form" data-sign-send="${agent}"><input data-sign-code autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="Claude's code" placeholder="Code from Claude" maxlength="512"><button type="submit">Send code</button></form>`);
      const act = s.running ? `<button type="button" data-sign="stop:${agent}">Cancel</button>`
        : `<button type="button" data-sign="start:${agent}">${s.signedIn || ended ? 'Sign in again' : 'Sign in'}</button>`;
      // O68: an account that is signed in and has nothing to say is one line; a card is for one that needs something.
      if (s.signedIn && !s.running && !said && !note) return `<p class="sign-line" data-agent="${agent}"><span>${name} · Signed in</span>${act}</p>`;
      return `<article class="card sign-in${said || note ? ' warn' : ''}" data-agent="${agent}"><h2>${name} <small>${s.signedIn ? 'Signed in' : 'Not signed in'}</small></h2>${running}`
        + (said ? `<p>${escape(said)}</p>` : '') + (note ? `<p>${escape(note)}</p>` : '') + `<div class="sign-acts">${act}</div></article>`;
    }).join('') + Object.entries(data).filter(([, s]) => s.external).map(([agent, s]) => s.signedIn
      ? `<p class="sign-line" data-agent="${escape(agent)}"><span>${escape(s.name ?? agent)} · Signed in</span></p>`
      : `<article class="card sign-in" data-agent="${escape(agent)}"><h2>${escape(s.name ?? agent)} <small>Not signed in</small></h2><p>${escape(s.how ?? '')} Do it on the computer P9 runs on.</p></article>`).join('');
    for (const link of box.querySelectorAll<HTMLAnchorElement>('[data-sign-link]')) {
      const agent = link.dataset.signLink as 'claude' | 'codex';
      link.href = data[agent].url!;
      link.textContent = `Open ${SIGN_IN.find(([a]) => a === agent)![2]}'s sign-in page`;
    }
    const input = box.querySelector<HTMLInputElement>('[data-sign-code]');
    if (input) input.value = typed;
    one('#usage')[box.querySelector('.card') ? 'before' : 'after'](box); // lines only: under the plan bars; a card that needs something stays on top
  }
  if (SIGN_IN.some(([agent]) => data[agent].running) && !one<HTMLElement>('[data-view="usage"]').hidden) signInTimer = window.setTimeout(() => void loadSignIn(), 2000);
}
async function signIn(path: string, body: Json, agent: string) {
  try {
    const { status, body: result } = await mutate(path, body);
    signInNote[agent] = status < 300 ? '' : result.error === 'login-running' ? 'A sign-in is already running.' : result.error === 'login-not-running' ? 'That sign-in has ended. Sign in starts a new one.'
      : 'The daemon refused that (' + String(result.error ?? status) + ').';
    return status < 300;
  } catch (error) {
    signInNote[agent] = (error as Error).message === 'offline' ? 'You are offline. Nothing was sent; try again when back online.' : 'The daemon did not answer. Try again.';
    return false;
  } finally { void loadSignIn(); }
}
one('#signIn').addEventListener('click', (event) => {
  const [act, agent] = ((event.target as Element).closest<HTMLElement>('[data-sign]')?.dataset.sign ?? '').split(':');
  if (act) void signIn(act === 'start' ? '/phone/sign-in' : '/phone/sign-in/stop', { agent }, agent);
});
one('#signIn').addEventListener('submit', async (event) => {
  event.preventDefault();
  const form = event.target as HTMLFormElement, agent = form.dataset.signSend!, input = form.querySelector<HTMLInputElement>('[data-sign-code]')!;
  const code = input.value.trim();
  if (!code) return;
  // The typed code stays in the box until the daemon takes it.
  if (await signIn('/phone/sign-in/code', { agent, code }, agent)) input.value = '';
});
// A3 (3): the Usage screen's tabs, as in the desktop's Usage window (mission-view.mjs): Limits is the lines loadUsage draws;
// Tokens and Cost read /usage/turns and are drawn by usage-history.mjs, loaded the first time one opens. None while the
// daemon's telemetry-tab pref is off (the desktop's Settings > General). The answer is read again when the range changes,
// on the 20 s redraw once it is a minute old, and 5 s after a 'rebuilding' answer (the daemon's first replay).
const UH: { tab: string; days: number; by: string; page: Json | null; at: number; reading: number | null; failed: boolean; shown: boolean; more: boolean; limits: string; html: string;
  draw: ((u: Json, esc: (v: unknown) => string, names: Record<string, string>) => string) | null; load: Promise<void> | null } =
  { tab: 'limits', days: 7, by: 'model', page: null, at: 0, reading: null, failed: false, shown: false, more: false, limits: '', html: '', draw: null, load: null };
const UTABS = [['limits', 'Limits'], ['tokens', 'Tokens'], ['cost', 'Cost']];
// The strip stays mounted, so a press on it or the focus in it survives a redraw; the panel is replaced only when what it
// shows changed (the 20 s redraw of an unchanged view touches nothing).
function drawUsage() {
  const root = one('#usage');
  if (!UH.shown) { UH.tab = 'limits'; UH.html = ''; root.innerHTML = UH.limits; keepMore(root); return; }
  if (!root.querySelector('.utabs')) {
    root.innerHTML = `<div class="utabs" role="tablist" aria-label="Usage views">${UTABS.map(([id, label]) => `<button type="button" role="tab" id="utab-${id}" aria-controls="upanel" data-utab="${id}">${label}</button>`).join('')}</div><div id="upanel" role="tabpanel"></div>`;
    UH.html = '';
  }
  root.querySelectorAll<HTMLElement>('[data-utab]').forEach((tab) => { const on = tab.dataset.utab === UH.tab; tab.setAttribute('aria-selected', String(on)); tab.tabIndex = on ? 0 : -1; });
  const panel = one('#upanel'), html = UH.tab === 'limits' ? UH.limits : turnsHtml();
  panel.setAttribute('aria-labelledby', 'utab-' + UH.tab);
  if (html !== UH.html) {
    // The range and breakdown buttons are inside the panel: the one focused comes back focused (a key press on 30 days).
    const was = panel.contains(document.activeElement) ? (document.activeElement as HTMLElement).dataset : {};
    panel.innerHTML = html; UH.html = html; keepMore(panel);
    const key = (['uhDays', 'uhBy'] as const).find((k) => was[k]);
    if (key) panel.querySelector<HTMLElement>(`[data-${key === 'uhDays' ? 'uh-days' : 'uh-by'}="${was[key]}"]`)?.focus();
  }
}
// Details (the sample counts) opens as it was left, whatever the Limits HTML was drawn with.
function keepMore(root: Element) { const more = root.querySelector<HTMLDetailsElement>('details.more'); if (more) more.open = UH.more; }
let turnsRead = 0, usageRead = 0; // the newest read of each; an older answer that lands later is dropped
async function readTurns() {
  const days = UH.days, seq = ++turnsRead; UH.reading = days;
  // A deadline, so a stalled read cannot hold the reading mark. This page comes from the daemon it reads, so the route is
  // there; a failed read, or an answer that is not one (cut short), is unavailable and is tried again in a minute.
  const page = await request('/usage/turns?days=' + days, deadline(20000)).catch(() => null) as Json | null;
  if (seq !== turnsRead) return;
  UH.reading = null; UH.at = Date.now();
  UH.page = typeof page?.state === 'string' ? { ...page, days } : { state: 'unavailable', days };
  if (UH.page.state === 'rebuilding') setTimeout(() => { if (seq !== turnsRead) return; UH.at = 0; if (UH.tab !== 'limits' && document.body.dataset.view === 'usage') drawUsage(); }, 5000);
  if (UH.tab !== 'limits') drawUsage();
}
function turnsHtml() {
  // A range picked while another is being read is read at once (the older answer is dropped when it lands).
  if (UH.reading !== UH.days && (Date.now() - UH.at > 60000 || UH.page?.days !== UH.days)) void readTurns();
  // A failed load (an update replaced the files under the open page) offers a reload, which reads the new names.
  if (!UH.draw && !UH.failed) UH.load ??= import('./usage-history.mjs').then((m) => { UH.draw = m.historyHtml; drawUsage(); }, () => { UH.load = null; UH.failed = true; drawUsage(); });
  return UH.draw ? UH.draw(UH, esc, names) : UH.failed
    ? '<p class="muted">This view could not load. P9 may have been updated. <button type="button" data-uh-reload>Reload</button></p>' : '<p class="muted">Loading…</p>';
}
one('#usage').addEventListener('click', (event) => {
  const d = (event.target as HTMLElement).closest<HTMLElement>('[data-utab],[data-uh-days],[data-uh-by],[data-uh-reload]')?.dataset;
  if (!d) return;
  if ('uhReload' in d) return location.reload();
  if (d.utab) UH.tab = d.utab; if (d.uhDays) UH.days = +d.uhDays; if (d.uhBy) UH.by = d.uhBy;
  drawUsage();
});
// Details (the sample counts) stays as it was left across redraws and tab changes.
one('#usage').addEventListener('toggle', (event) => { const more = event.target as HTMLDetailsElement; if (more.matches('details.more')) UH.more = more.open; }, true);
// Arrow keys, Home and End move between the tabs and open the one reached (the tablist pattern).
one('#usage').addEventListener('keydown', (event) => {
  const at = UTABS.findIndex(([id]) => id === (event.target as HTMLElement).dataset.utab), to = at < 0 ? undefined : ({ ArrowRight: at + 1, ArrowLeft: at + 2, Home: 0, End: 2 } as Record<string, number>)[(event as KeyboardEvent).key];
  if (to === undefined) return;
  event.preventDefault(); UH.tab = UTABS[to % 3][0]; drawUsage(); document.getElementById('utab-' + UH.tab)?.focus();
});
async function loadUsage() {
  void loadSignIn();
  const seq = ++usageRead;
  try {
    const data = await request('/usage', deadline(20000)) as Usage;
    if (seq !== usageRead) return;
    // request() turns a body it could not parse (cut short, stalled) into {}: that is a failed read, not an empty one.
    if (!data || !Object.keys(data).length) throw new Error('cut short');
    usageLines(data); usageData = data; // kept once drawn: a malformed answer throws in usageLines and is not kept, nor timed
    one('#usageWhen').textContent = 'Updated ' + new Date().toLocaleTimeString([], { hour: 'numeric', minute: '2-digit', second: '2-digit' });
  } catch { if (seq === usageRead) { usageData = undefined; UH.limits = '<article class="card warn"><h2>Usage unavailable</h2><p>The daemon did not answer.</p></article>'; drawUsage(); } }
}
// The Usage screen's Limits from one read: also drawn again from the last good one when the agents' names arrive (#547 review).
// usageData: the newest read, only while it drew; a failed one clears it, so the names never paint old cards over its error.
let usageData: Usage | undefined;
function usageLines(data: Usage) {
  // Plan limits (5 h and week used %): one card per agent in /usage limits (USE-1, helpers limitLines), named from GET /agents
  // (as text): its age, then a row per window with the pace tick (helpers.mjs paceRow).
  const plan = (l: Json, window: Limits | null) => `<article class="plan${l.stale ? ' muted' : ''}" data-agent="${escape(l.id)}"><h2>${escape(l.name)} plan</h2><small>${escape(window && !(window as Json).notReported ? 'Last read ' + (l.text as string).split(' · ').at(-1)!.replace(/ old$/, ' ago') + (l.shared ? ' · shared plan with ' + l.shared : '') : l.text)}${escape(l.spent as string)}</small>${window && !(window as Json).notReported ? planWindows(window).map(([label, w, mins]: [string, Window | null, number]) => paceRow(label, w, mins)).join('') : ''}</article>`;
  const limits = data.limits ? `<div class="plans" data-limits>${limitLines(data.limits, names).map((l: Json) => plan(l, (data.limits as Json)[l.id as string] as Limits | null)).join('')}</div>` : '';
  const shown = data.telemetryTab !== false; // set once the Limits below are built, so a malformed answer changes nothing
  if (data.state === 'unavailable') { UH.limits = limits + '<article class="card"><h2>No chat token records yet</h2><p>Token counts arrive when a P9 chat turn ends.</p></article>' + profileLines(data, 'muted'); UH.shown = shown; drawUsage(); return; }
  const stale = data.state === 'stale' ? '<article class="card warn"><h2>Stale usage</h2><p>The latest record is more than 15 minutes old.</p></article>' : '';
  // Context fill per open chat (from usage_update), named by the chat's title, so a chat close to its limit shows before
  // it stalls (P5). A stopped chat's last fill is history and is left out.
  const chat = (id: string) => state.conversations.find((item) => item.id === id);
  const contexts = data.contexts.filter((item) => { const c = chat(item.conversation); return c && isOpen(c); }).map((item) => { const pct = Math.round(item.used / item.size * 100), c = chat(item.conversation); return `<div class="ctx"><span>${escape(c?.title || agentName(item.provider) + ' chat')}${c ? ` <small>${escape(agentName(String(c.provider)) + ' · ' + when(c.created))}</small>` : ''}</span><b>${pct}%</b><div class="track"><i${pct >= 90 ? ' class="bad"' : pct >= 75 ? ' class="warn"' : ''} style="width:${Math.min(100, pct)}%"></i></div><small>${item.used.toLocaleString()} of ${item.size.toLocaleString()} tokens</small></div>`; }).join('');
  const none = data.samples ? '' : '<article class="card"><h2>No finished turns yet</h2><p>Token counts arrive when a chat turn ends; cost and context are already recorded.</p></article>';
  UH.limits = limits + stale + none + `<p class="sum"><b>${data.totals.inputTokens.toLocaleString()}</b> in · <b>${data.totals.outputTokens.toLocaleString()}</b> out · <b>${cents(data.totals.costUsd)}</b> at API prices</p>${data.tokens ? `<p class="muted" data-tokens>Tokens counted: ${escape(data.tokens)}</p>` : ''}<p class="muted">What these tokens would cost on the pay-per-use API. A plan subscription is billed by its own price, not this.</p>` + profileLines(data, 'muted')
    + (contexts ? `<div class="ctxs">${contexts}</div>` : '') + `<details class="more"><summary>Details</summary><p>${data.samples} samples · ${data.discarded} malformed discarded</p></details>`;
  UH.shown = shown; drawUsage();
}
// Refresh reads what is shown: on Tokens or Cost their history too (superseding a read still out), and spins until it
// answers; on Limits the history is marked old, so opening Tokens or Cost reads it again.
one<HTMLButtonElement>('#refreshUsage').onclick = (event) => {
  // On Limits a history read still out is dropped too, or its older answer would count as fresh.
  if (UH.tab === 'limits') { turnsRead++; UH.reading = null; UH.at = 0; }
  void refreshing(event.currentTarget as HTMLButtonElement, () => Promise.all([loadUsage(), UH.tab !== 'limits' && readTurns()]));
};
// P7: the Usage screen reads again every 20 s while it is shown (the plan limits move with every turn anywhere).
setInterval(() => { if (document.body.dataset.view === 'usage' && !document.hidden && navigator.onLine) void loadUsage(); }, 20000);

// The file browser: one workspace folder at a time ('' is the root), folders first; tapping a file opens the editor.
// P10: the title is the folder shown. Only the newest load draws (a slow answer for the folder left must not put its name
// back), and an open file's name is not left beside it (phone.css shows #openPath only while a file is open).
let folder = '', listing = 0;
// P15: the folder the Files tab works in: null is the workspace, else the outside folder the daemon checked and returned.
let place: string | null = null;
const at = (path: string) => 'path=' + encodeURIComponent(path) + (place ? '&root=' + encodeURIComponent(place) : '');
const placeName = () => place ? place.split('/').filter(Boolean).pop() || place : 'Workspace';
async function loadFolder(path = folder) {
  const mine = ++listing;
  try {
    const { entries } = await request('/files/list?' + at(path)) as { entries: { name: string; dir?: boolean }[] };
    if (mine !== listing) return;
    folder = path;
    one('#dirPath').textContent = path.split('/').pop() || placeName(); one<HTMLElement>('#dirPath').title = place ?? '';
    one<HTMLButtonElement>('#up').disabled = !path;
    const sorted = [...entries.filter((entry) => entry.dir), ...entries.filter((entry) => !entry.dir)];
    one('#fileList').innerHTML = sorted.map((entry) => `<li><button class="quiet" data-name="${escape(entry.name)}" data-dir="${entry.dir ? 1 : ''}">${entry.dir ? ICON.folder : ICON.file}${escape(entry.name)}</button></li>`).join('') || '<li class="empty">This folder is empty.</li>';
    one('#fileState').textContent = 'Pick a file';
  } catch (error) {
    if (mine !== listing) return;
    // The daemon forgot the outside folder (it restarted): back to the workspace, and say so.
    if (place && /^dev-root-(unset|changed)$/.test((error as Error).message)) { place = null; folder = ''; void loadFolder('').then(() => { one('#fileState').textContent = 'Outside folder closed: back in the workspace'; }); return; }
    one('#fileState').textContent = 'Folder unavailable'; one('#fileList').innerHTML = `<li class="empty">Could not list this folder (${escape((error as Error).message)}).</li>`; }
}
one('#fileList').addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button[data-name]');
  if (!button) return;
  const path = folder ? folder + '/' + button.dataset.name : button.dataset.name!;
  void (button.dataset.dir ? loadFolder(path) : openFile(path));
});
one<HTMLButtonElement>('#up').onclick = () => void loadFolder(folder.split('/').slice(0, -1).join('/'));
// P15: change the folder, as the desktop's Open Folder: a full path on the server, which the daemon checks (not P9's own
// folders, not one holding the home folder or the workspace); Back to workspace returns. Saves go through the same guarded writer.
one<HTMLButtonElement>('#pickFolder').onclick = () => {
  openSheet('Folder', `<form class="pickfolder" data-pickfolder><label for="folderPath">A folder on the computer P9 runs on, by its full path</label><input id="folderPath" name="path" autocomplete="off" autocapitalize="off" spellcheck="false" placeholder="/srv/projects/site" value="${escape(place ?? '')}"><p class="muted" data-folder-note>${place ? 'Working in ' + escape(place) : 'Working in the workspace'}</p><div class="actions start"><button type="submit">Open folder</button>${place ? '<button type="button" class="quiet" data-folder-home>Back to workspace</button>' : ''}</div></form>`);
};
const FOLDER_REFUSED: Record<string, string> = { 'root-not-found': 'No folder there.', 'root-refused': 'Not that folder: it holds P9\'s own files or your home folder.', 'inside-workspace': 'That folder is in the workspace: open it from the list.', 'request-refused': 'Type the full path, starting with /.' };
async function setPlace(path: string | null) {
  const result = await mutate('/files/root', { path });
  if (result.status !== 200) { const note = document.querySelector('[data-folder-note]'); if (note) note.textContent = FOLDER_REFUSED[String(result.body.error)] ?? 'Not opened: ' + (result.body.error ?? result.status); return; }
  place = (result.body.root as string | null) ?? null; sheet.close(); await loadFolder('');
}
one('#sheetBody').addEventListener('submit', (event) => { const form = (event.target as Element).closest<HTMLFormElement>('[data-pickfolder]'); if (!form) return; event.preventDefault(); const path = (new FormData(form).get('path') as string).trim(); void setPlace(path || null); });
one('#sheetBody').addEventListener('click', (event) => { if ((event.target as Element).closest('[data-folder-home]')) void setPlace(null); });
// The daemon keeps the phone's folder until it restarts; a reload picks it up.
void request('/files/root').then((body) => { place = (body as { root: string | null }).root ?? null; if (place && document.body.dataset.view === 'files' && one<HTMLElement>('#fileView').hidden) void loadFolder(''); }, () => {});
one('#mission').addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('button[data-note]');
  if (!button) return;
  // opened first, so show() finds state.file set and does not load the workspace list over it; a note that cannot be
  // read says why on its own row
  void openFile(button.dataset.note!, button.dataset.noteRoot).then((opened) => {
    if (opened) { button.closest('dialog')?.close(); show('files'); } else button.lastElementChild!.textContent = one('#fileState').textContent;
  });
});
// The open file closes and the folder list shows; a load still out is stale now.
function toBrowser() { state.file = null; opening++; showImage(false); one<HTMLElement>('#fileView').hidden = true; one<HTMLElement>('#browser').hidden = false; online(); }
one<HTMLButtonElement>('#closeFile').onclick = () => { const back = state.file?.root; toBrowser(); if (back) show('mission'); else void loadFolder(); };
// A .md file can be read rendered: md shows raw HTML as text and links and images as plain text (threat model row 18).
const preview = (on: boolean) => {
  one<HTMLElement>('#rendered').hidden = !on; one<HTMLElement>('#editor').hidden = on;
  if (on) one('#rendered').innerHTML = md.parse(text()) as string;
};
// The Discard and Preview/Edit choices live in the bar's more menu (the shared sheet).
const discard = () => { if (state.file) void putText(state.file.content); };
one<HTMLButtonElement>('#moreFile').onclick = () => openSheet('File', (state.file && /\.md$/i.test(state.file.path) ? `<button type="button" class="opt" data-file="preview">${one<HTMLElement>('#rendered').hidden ? 'Preview' : 'Edit'}</button>` : '') + '<button type="button" class="opt" data-file="discard">Discard changes</button>');
one('#sheetBody').addEventListener('click', (event) => {
  const button = (event.target as Element).closest<HTMLButtonElement>('[data-file], [data-term]'); if (!button) return;
  if (button.dataset.term) { one<HTMLSelectElement>('#terminal').value = button.dataset.term; attach(); }
  else if (button.dataset.file === 'preview') preview(!!one<HTMLElement>('#rendered').hidden); else discard();
  sheet.close();
});
// A workspace image (rows 23/26/27 adds; as on the desktop): read-only, through GET /files/image under the
// phone's own root, with the desktop's words and check (helpers.mjs). No editor, no Save, no file menu.
function showImage(on: boolean) {
  const view = one<HTMLElement>('#imageView'), file = one<HTMLElement>('#fileView');
  view.hidden = !on; one<HTMLElement>('#editor').hidden = on; if (on) one<HTMLElement>('#rendered').hidden = true;
  if (on) file.dataset.image = ''; else { delete file.dataset.image; view.replaceChildren(); }
}
// #580 r1 (O293): each open takes a number; a load that settles after a newer open (resolved or rejected) changes nothing.
let opening = 0;
async function openImage(path: string) {
  const mine = ++opening;
  const view = one<HTMLElement>('#imageView'), name = path.split('/').pop()!, note = (text: string) => { view.innerHTML = '<p class="note">' + esc(text) + '</p>'; };
  state.file = null; showImage(true); note('Loading…');
  one('#openPath').textContent = name; one<HTMLElement>('#openPath').title = path; one<HTMLElement>('#browser').hidden = true; one<HTMLElement>('#fileView').hidden = false;
  one('#fileState').textContent = 'Read-only'; one<HTMLElement>('#conflict').hidden = true;
  try {
    const src = fileImageSrc(await request('/files/image?' + at(path)));
    if (mine !== opening) return false;
    if (src) view.innerHTML = '<img src="' + src + '" alt="' + esc(name) + '">'; else note(fileImageError['not-an-image']);
    online();
  } catch (error) { if (mine !== opening) return false; const code = (error as Error).message; note((fileImageError as Record<string, string>)[code] ?? 'Not readable: ' + code); }
  return true;
}
async function openFile(path: string, root?: string) {
  if (!root && FILE_IMAGE.test(path)) return openImage(path);
  showImage(false);
  const mine = ++opening;
  let opened: typeof state.file = null;
  try {
    const file = await request(root ? '/mission/notes/file?' + new URLSearchParams({ root, path }) : '/files?' + at(path));
    if (mine !== opening) return false; // a newer open started while this request was out: its file is the open one
    opened = state.file = { path, hash: file.hash, content: file.content, root, ...(!root && place && { place }), ...(file.readOnly && { readOnly: true }) };
    await putText(file.content);
    // #578 r1, #580 r2: the file was closed or replaced, or a newer open started, while the editor loaded; no "Loaded"
    // for a file that is not the open one.
    if (state.file !== opened || mine !== opening) throw new Error('file-changed');
    one('#openPath').textContent = path.split('/').pop()!; one<HTMLElement>('#openPath').title = path; one<HTMLElement>('#browser').hidden = true; one<HTMLElement>('#fileView').hidden = false;
    preview(!!root || /\.md$/i.test(path)); // O67: a Markdown file opens to read; Edit is in the bar's menu
    // review 3 L2: a _private note with File protection on reads, but its save would be refused
    one('#fileState').textContent = opened!.readOnly ? 'Read-only: File protection is on' : 'Loaded'; one<HTMLElement>('#conflict').hidden = true;
    online(); syncSave();
    return true;
  } catch (error) {
    // #578 r2, #580 r1 (O293): the file changed while the editor loaded, or a newer open started while this one's request
    // was out (and it failed); the status belongs to the file now open, so leave it.
    if ((error as Error).message === 'file-changed' || mine !== opening) {
      // #580 r3 (O293): a newer open (refused) or a Close came in while the editor loaded this one; it is not the open file.
      if (mine !== opening && opened && state.file === opened) state.file = null;
      return false;
    }
    // Binary, oversize, symlinked or locked files are refused by the daemon (request-refused); say so instead of "Unavailable".
    one('#fileState').textContent = (error as Error).message === 'request-refused' ? 'Cannot open this file here' : 'File unavailable';
    return false;
  }
}
async function saveFile(hash: string) {
  if (!state.file || state.file.readOnly) return;
  const { path, root } = state.file, content = text();
  const result = await mutate(root ? '/mission/notes/save' : '/files', root ? { root, path, hash, content } : { path, hash, content, ...(state.file.place && { root: state.file.place }) });
  if (result.status === 200) {
    // the daemon's text when it wrote another than the one sent, into the editor unless it was typed in meanwhile
    const got = typeof result.body.content === 'string' ? result.body.content : content;
    if (got !== content && text() === content) await putText(got);
    state.file = { ...state.file, hash: String(result.body.hash), content: got, disk: undefined }; one('#fileState').textContent = 'Saved'; one<HTMLElement>('#conflict').hidden = true; syncSave(); }
  else if (result.status === 409) {
    // the disk version, when the file is still there, so the draft can be kept or the disk loaded (as on the desktop)
    state.file.disk = typeof result.body.diskHash === 'string' ? { content: String(result.body.diskContent), hash: result.body.diskHash } : undefined;
    one<HTMLElement>('#loadDisk').hidden = one<HTMLElement>('#saveMine').hidden = !state.file.disk;
    one('#fileState').textContent = 'Conflict'; one<HTMLElement>('#conflict').hidden = false;
  }
}
one<HTMLButtonElement>('#save').onclick = () => void saveFile(state.file?.hash ?? '');
one<HTMLButtonElement>('#saveMine').onclick = () => { if (state.file?.disk) void saveFile(state.file.disk.hash); };
one<HTMLButtonElement>('#loadDisk').onclick = async () => {
  const disk = state.file?.disk; if (!state.file || !disk) return;
  state.file = { ...state.file, hash: disk.hash, content: disk.content, disk: undefined };
  await putText(disk.content);
  one('#fileState').textContent = 'Loaded'; one<HTMLElement>('#conflict').hidden = true; if (!one<HTMLElement>('#rendered').hidden) preview(true);
};

// ---- c18: the theme picker, Settings and Rebuild + reload, as on the desktop ----
// The Chats list's page-level actions, as the desktop's top bar has them: New chat, Theme and Settings (its icons, its ids).
function chatsBar(): BarOptions {
  return { title: 'Chats', acts: [{ id: 'newChat', label: 'New chat', icon: ICON.plus },
    { id: 'themeBtn', label: 'Theme', icon: desktopIcons.palette }, { id: 'setBtn', label: 'Settings', icon: desktopIcons.gear }] };
}
// The look is DUWOP's, saved on this phone (localStorage p9-look) the way the desktop saves its own, so each keeps its pick.
// The browser's own bar follows it: theme-color takes a plain colour and the themes are oklch, so it is read back from a canvas.
function paintBar() {
  const ctx = document.createElement('canvas').getContext('2d'); if (!ctx) return;
  ctx.fillStyle = '#080b10'; ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue('--background').trim() || '#080b10'; ctx.fillRect(0, 0, 1, 1);
  one<HTMLMetaElement>('meta[name="theme-color"]').content = '#' + [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3).map((n) => n.toString(16).padStart(2, '0')).join('');
}
DUWOP.init(); paintBar(); onLookChange(paintBar);
function openTheme() { openSheet('Theme', '<div id="themeMenu"></div>'); DUWOP.menu(one('#themeMenu')); }
// Settings: Security settings and Mission Control files (c18, threat model row 66), as the desktop's Settings has them
// (security.mjs and mission-files.mjs: the same rows and words), through the desktop's own routes behind this phone's
// session, CSRF and op ID; then Maintenance. Rebuild + reload is offered only when the daemon runs from a source checkout.
const REBUILD = MAINTENANCE.find((item) => item.id === 'mtRebuild')!;
const START = 'p9-mode:'; // a new chat on the phone starts in its last pick for the agent (row 25)
type Build = { available: boolean; running: boolean } | null;
const sec: { lock: boolean | null; protect: boolean | null; settings: Record<string, unknown> | null; build: Build } = { lock: null, protect: null, settings: null, build: null };
async function openSettings() {
  openSheet('Settings', '<div id="phoneSettings" class="stack"><p class="muted">Loading…</p></div>');
  // Review 12: the agents' modes are read again too, so a failed first read does not leave Unrestricted waiting for good.
  // Review 13: on their own, so a hung read leaves only the switches that need them disabled; when they land the sheet is
  // drawn again, unless something in it has focus (a Mission row being typed in; the next draw then shows them).
  void loadAgents().then(() => { const box = document.getElementById('phoneSettings');
    if (box?.querySelector('#setFree') && !box.contains(document.activeElement)) drawSettings(box.querySelector('#secNote')?.textContent ?? ''); });
  const [build, lock, protect, files] = await Promise.all(['/rebuild', '/agent-lock', '/file-protection', '/setup/settings'].map((path) => request(path).catch(() => null)));
  Object.assign(sec, { build, lock: lock?.on ?? null, protect: protect?.on ?? null, settings: files?.settings ?? null });
  drawSettings();
}
const toggle = (id: string, [label, note]: string[], checked: boolean, disabled = false) => `<label class="set"><input type="checkbox" id="${id}"${checked ? ' checked' : ''}${disabled ? ' disabled' : ''}><span><strong>${escape(label)}</strong><span class="muted">${escape(note)}</span></span></label>`;
function drawSettings(note = '') {
  const box = document.getElementById('phoneSettings'); if (!box) return;
  const { lock, protect, settings, build } = sec;
  box.innerHTML = '<h2 class="eyebrow">Security settings</h2>'
    + toggle('setLock', lock === null ? [SECURITY.lock[0], SECURITY.unknown] : SECURITY.lock, lock === true, lock === null)
    + toggle('setProtect', protect === null ? [SECURITY.protect[0], SECURITY.unknown] : protect ? SECURITY.protect : [SECURITY.protect[0], SECURITY.protectOff], protect !== false, protect === null)
    // Review 13: with no loosened mode known, the warnings have nothing to change: disabled, as Unrestricted.
    + toggle('setWarn', modesKnown() ? SECURITY.warn : [SECURITY.warn[0], modesNote()], warnsLoose(), !modesKnown())
    + toggle('setFree', modesKnown() ? SECURITY.unrestricted : [SECURITY.unrestricted[0], modesNote()], unrestricted(lock, protect, START), freeLocked(lock, protect))
    + `<p class="muted" id="secNote" role="status">${escape(note)}</p>`
    + '<h2 class="eyebrow">Bento</h2>' + toggle('setBento', ['Bento board', bentoHelp()], bentoOn())
    + (settings ? `<h2 class="eyebrow" id="missionFilesHead">${missionName(bentoOn())} files</h2>` + missionKeys().map(([k, name]) => `<label class="mission-file"><strong>${escape(name)}</strong>`
      + (k === 'notes_roots' ? `<textarea class="mono" data-mission="${k}" rows="2" maxlength="8000" spellcheck="false">${escape(missionShown(k, settings[k]))}</textarea>`
        : `<input class="mono" data-mission="${k}" value="${escape(missionShown(k, settings[k]))}" maxlength="400" autocomplete="off" spellcheck="false">`) + '</label>').join('')
      + '<p class="muted">Each row saves when you leave it. The old file is kept as settings.json.bak.</p>' : '')
    + '<h2 class="eyebrow">Maintenance</h2>' + (build?.available
    ? `<button type="button" class="quiet" id="mtRebuild"${build.running ? ' disabled' : ''}>${build.running ? 'Rebuilding…' : REBUILD.label}</button>`
      + '<p class="muted" id="mtRebuildNote" role="status">Source checkouts only: rebuilds P9\'s pages from its source code (pnpm build), then reloads this page with the new build. Chats keep running; nothing restarts.</p>'
    : '<p class="muted">Rebuild + reload is for a P9 that runs from its source code. This machine runs an installed build.</p>');
  const button = document.getElementById('mtRebuild') as HTMLButtonElement | null;
  if (button) button.onclick = () => void rebuildUi(button);
  const input = (id: string) => one<HTMLInputElement>('#' + id);
  input('setLock').onchange = (event) => void setSecurity({ lock: (event.target as HTMLInputElement).checked });
  input('setProtect').onchange = (event) => void setSecurity({ protect: (event.target as HTMLInputElement).checked });
  input('setWarn').onchange = (event) => { setWarnsLoose((event.target as HTMLInputElement).checked); drawSettings(); };
  input('setFree').onchange = (event) => void setFree((event.target as HTMLInputElement).checked);
  input('setBento').onchange = (event) => {
    try { if ((event.target as HTMLInputElement).checked) localStorage.setItem('p9-bento', '1'); else localStorage.removeItem('p9-bento'); } catch {}
    boardOff(); nameMission(); if (document.body.dataset.view === 'mission') void loadMission();
  };
  box.querySelectorAll<HTMLInputElement>('[data-mission]').forEach((field) => { field.onchange = () => void saveMission(field); });
}
const said = (result: { status: number; body: Record<string, unknown> }) => String(result.body.detail ?? result.body.error ?? result.status);
const sent = (path: string, body: Json) => mutate(path, body).catch((error: Error) => ({ status: 0, body: { error: error.message } as Record<string, unknown> }));
// The lock and protection are the daemon's, for every device; protection off asks first, in the desktop's warning words.
async function setSecurity(change: { lock?: boolean; protect?: boolean }) {
  if (change.protect === false && !confirm('Turn off file protection?\n\n' + FILE_PROTECTION_RISK)) return drawSettings();
  const [path, key, on] = change.lock === undefined ? ['/file-protection', 'protect', change.protect!] as const : ['/agent-lock', 'lock', change.lock] as const;
  const result = await sent(path, { on });
  if (result.status === 200) sec[key] = result.body.on as boolean;
  drawSettings(result.status === 200 ? '' : 'Not changed: ' + said(result));
}
// Unrestricted mode: one confirm, then every restriction off; off puts the defaults back (the lock stays off).
async function setFree(on: boolean) {
  if (on && freeLocked(sec.lock, sec.protect)) return drawSettings(); // review 12: no loosest mode known, nothing changes
  if (on && !confirm('Turn on Unrestricted mode?\n\n' + SECURITY.unrestricted[1] + '\n\n' + FILE_PROTECTION_RISK)) return drawSettings();
  // Review 14: the daemon's two settings change as one (security.mjs changeFree): anything refused, or the modes gone once
  // they are written, puts both back first and says so.
  const where = (key: string) => key === 'protect' ? '/file-protection' : '/agent-lock';
  const write = (key: string, want: boolean, rev?: string) => sent(where(key), { on: want, ...(rev ? { rev } : {}) })
    .then((result) => result.status === 200 ? result.body : { error: said(result) });
  const read = (key: string) => request(where(key)).catch(() => null);
  const { ok, state: now, note } = await changeFree(on, { lock: sec.lock, protect: sec.protect }, write, read);
  Object.assign(sec, { lock: now.lock, protect: now.protect });
  if (!ok) return drawSettings(note);
  setWarnsLoose(!on); setStarts(on, START);
  drawSettings();
}
// One row at a time, as on the desktop: the daemon checks it as it checks the file at start; a refusal stays with its reason.
async function saveMission(field: HTMLInputElement) {
  const result = await sent('/setup/settings', { [field.dataset.mission!]: missionValue(field.dataset.mission!, field.value) });
  if (result.status === 200) { sec.settings = result.body.settings as Record<string, unknown>; return drawSettings(); }
  field.setAttribute('aria-invalid', 'true'); field.closest('label')?.querySelector('[data-mission-err]')?.remove();
  field.closest('label')?.insertAdjacentHTML('beforeend', `<small class="field-err" data-mission-err role="alert">Not saved: ${escape(said(result))}</small>`);
}
// The desktop's mtRebuild: the button says Rebuilding… until the daemon answers, then the page loads the new build.
async function rebuildUi(button: HTMLButtonElement) {
  button.disabled = true; button.textContent = 'Rebuilding…';
  const result = await mutate('/rebuild', {}).catch((error: Error) => ({ status: 0, body: { error: error.message } as Record<string, unknown> }));
  if (result.status === 200 && result.body.rebuilt) { location.reload(); return; }
  button.disabled = false; button.textContent = REBUILD.label;
  one('#mtRebuildNote').textContent = 'Could not rebuild P9 (' + String(result.body.error ?? 'no-answer') + (result.body.detail ? ': ' + String(result.body.detail) : '') + ')';
}
one('[data-bar="chat"]').addEventListener('click', (event) => {
  const id = (event.target as Element).closest('button')?.id;
  if (id === 'themeBtn') openTheme(); else if (id === 'setBtn') void openSettings();
});

addEventListener('offline', online);
addEventListener('online', () => { online(); void loadChat().then(drain); });
// L2: the loading mark (phone.astro #boot) goes when the first load has answered, or failed (offline: the stale banner says so).
// Load timing: 'p9-chat-painted' is the first chat screen drawn, from the page's start; each request is in the browser's
// own resource timing (performance.getEntriesByType('resource')). phone-speed.test.mjs reads both.
online(); const first = loadChat(); void first.finally(() => {
  performance.mark('p9-chat-painted'); document.getElementById('boot')?.remove();
  const idle = (window as { requestIdleCallback?: (run: () => void) => void }).requestIdleCallback ?? ((run: () => void) => setTimeout(run, 1500));
  idle(() => { void loadTerm().catch(() => {}); void loadEditor().catch(() => {}); });
});
// P2: coming back to the app asks the daemon at once, so a session that ended meanwhile goes to the login now (request()),
// with the drafts kept, not on the next Save, Send or Stop.
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible' && navigator.onLine) void request('/agent-lock').catch(() => {}); });
// P2: the file text kept by toLogin() comes back in the editor over the version it was read as, so Save still refuses
// to overwrite a file that changed on disk meanwhile.
void (async function keptFile() {
  let kept: { path?: unknown; root?: unknown; hash?: unknown; content?: unknown; text?: unknown } | null = null;
  try { kept = JSON.parse(localStorage.getItem('p9-file-draft') ?? 'null'); } catch {}
  if (!kept || typeof kept.path !== 'string' || typeof kept.hash !== 'string' || typeof kept.text !== 'string') return;
  const root = typeof kept.root === 'string' ? kept.root : undefined;
  if (!await openFile(kept.path, root)) return;
  localStorage.removeItem('p9-file-draft');
  state.file = { path: kept.path, hash: kept.hash, content: typeof kept.content === 'string' ? kept.content : '', root };
  await putText(kept.text); preview(false); // unsaved text comes back in the editor, not behind the read view
  one('#fileState').textContent = 'Kept through sign-in, not saved'; show('files');
})();
if (localStorage.getItem('p9-mission-draft')) show('mission'); // P2: put back by keptMission() when Mission draws

// O5: usage is drawn after the first chat list, so its per-chat context lines name chats (a draw before it had none, and
// a tap on Usage showed that draw until its own reload came back).
void first.then(listen); void first.finally(loadUsage);
// A page that opened while the worker was still activating missed its clients.claim() and stayed uncontrolled until the
// next open (seen in CI, 2026-11-10); a hard reload is the same. So the page asks the active worker to take it over.
if ('serviceWorker' in navigator) void navigator.serviceWorker.register('/sw.js?v=' + encodeURIComponent(new URL(import.meta.url).pathname.split('/').pop()!))
  .then(() => navigator.serviceWorker.ready).then((r) => { if (!navigator.serviceWorker.controller) r.active?.postMessage('claim'); });
// Item 19 (threat model row 65): on the phone an artifact opens in the full-screen sheet, the side panel's phone form
// (specs/side-panel.md). A chip in an agent reply opens it; so does Open on the plan (the Plan chip's sheet) or on Claude's
// plan-mode plan. The frame page is the server's /frame/ (its own CSP); comments go through the composer's send above.
// ponytail: nothing opens by itself on the phone (a sheet over the chat at every turn's end would bury the reply); the chip does.
const ART: { state: { art: Json; comments?: unknown[] } | null } = { state: null };
function artPlan(data: Json) { // Claude's plan-mode plan (the adapter's "Approve Plan" call, kind switch_mode), kept whole
  return data.kind === 'switch_mode' ? toolText(data).slice(0, 200000) || undefined : undefined;
}
async function artSend(text: string) {
  artSending = text;
  const sent = await (one<HTMLFormElement>('#composer').onsubmit as unknown as (event: unknown) => Promise<boolean | undefined>)({ preventDefault() {}, submitter: null });
  artSending = null;
  if (!sent) note('Comments not sent.');
  return !!sent;
}
function artOpen(art: Json) {
  if (!ART.state || noteKind(ART.state.art.kind) !== noteKind(art.kind) || ['src', 'title'].some((key) => ART.state!.art[key] !== art[key])) ART.state = { art };
  else if (ART.state.art.kind !== art.kind) ART.state.art = art; // same text as Plan or Markdown: keep the comments, render the one opened
  dispatchEvent(new CustomEvent('p9-sheet', { detail: { title: String(art.title), html: '<div class="art-host"></div>', full: true } }));
  artifactView(one('#sheetBody .art-host'), ART.state, { page: '/frame/', base: '/frame/', send: artSend, modes: [] });
}
function artPlanOpen(src: string) { artOpen({ kind: 'plan', lang: 'md', mode: 'full', title: 'Plan', src }); } // kind plan: finished entries struck (artifact.mjs)
one('#events').addEventListener('click', (event) => {
  const target = event.target as Element, chip = target.closest<HTMLElement>('[data-artifact]'), plan = target.closest<HTMLElement>('[data-art-plan]');
  if (chip) artOpen(chipArtifact(chip));
  if (plan) artPlanOpen(plan.dataset.artPlan ?? '');
});
one('#sheetBody').addEventListener('click', (event) => {
  if (!(event.target as Element).closest('[data-open-plan="entries"]')) return;
  artPlanOpen(artEntries.map(([status, text]) => `- [${status === 'completed' ? 'x' : ' '}] ${text}${status === 'in_progress' ? ' *(in progress)*' : ''}`).join('\n'));
});
