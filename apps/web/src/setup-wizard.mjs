// The first-run setup wizard's screens and the wiring of its dialog (v0.1.3 C1; threat model rows 17, 31, 32), moved
// here from controller.mjs so the shell's startup JS does not carry the wizard: this chunk loads on first
// use, from settings-view's welcome (the one door every open goes through). The dialog's
// close handling lives in the shell (settings-view), so it works with no chunk loaded at all. Everything it reads from the shell comes
// in as arguments — outer (controller.mjs mountShell's live state) and api (settings-view's wizard state and helpers) —
// and its render goes back through outer.wizRender, which settings-view's wizRefresh calls. No new globals.
import { esc, copy, PING_NOTE } from './helpers.mjs';
import { morph } from './morph.mjs';
import { PATH_KEYS } from './mission-files.mjs';
export function install(outer, api) {
  const { saveSettings, setupDone, AGENTS_PICK, wizRemote, wizPicked, wizReady, W, wizSteps, wizRefresh, WIZ_ERR, STEP_NAMES, ADMIN_NAMES, skipWelcome, tour, wizChoosing, wizPaths } = api;
  const { $, files, live, liveChat, setFocus, renderMission, renderTree, loadMission, showTerminal, wsChanged, setTimeout } = outer;
  // An agent P9 does not ship (sign-in kind external: AGY) is installed by hand, outside P9; one line while it is missing.
  const notInstalled = (name) => `<p class="warn sm" data-external-missing>${esc(name)} is not installed. It does not come with P9: install it, then sign in once in a terminal.</p>`;
  // Seven screens (approved before they shipped). It opens itself once, on the first start, before the walkthrough.
  // Skip, or the Set up card's x, moves the card into the Notification Center until all four checks pass ("4 auto and if its
  // skipped, add it to notifications that goes away when its completed"). Nothing is stored but the skip: an open re-reads
  // /setup and the sign-in state every 2 s and starts at the first step not done. A failure shows its cause, one fix and Retry.
  // The last status's mode: the wizard's in-app admin password is for this computer only (row 61).
  function wizRender() {
    const s = W.s, steps = wizSteps(), key = steps[Math.min(W.i, steps.length - 1)], d = s ? setupDone(s) : {};
    W.i = steps.indexOf(key);
    const yes = (ok, good, bad) => `<span class="${ok ? 'ok' : 'warn'}">${ok ? '✓ ' + good : bad}</span>`;
    const btn = (act, label, variant = 'outline') => `<button data-slot="button" data-variant="${variant}" data-act="${act}"${W.busy ? ' disabled' : ''}>${label}</button>`;
    const PW_ERR = ['wrong-password', 'password-empty']; // fixed by Install again, not Retry
    const fail = (error, detail = '') => { const [cause, fix] = WIZ_ERR[error] || ['That did not work (' + error + ').', 'Retry.']; return `<div class="wiz-fail" role="alert"><strong>${esc(cause)}</strong>${detail ? `<span class="mono sm">${esc(detail)}</span>` : ''}<span class="muted sm">${esc(fix)}</span>${PW_ERR.includes(error) ? '' : btn('retry', 'Retry')}</div>`; };
    const row = (name, note, status, actions = '') => `<div class="set-row"><span><strong>${name}</strong>${note ? `<span class="muted sm">${note}</span>` : ''}</span><span class="spacer"></span>${status}${actions}</div>`;
    const note = W.note[key];
    let title, body, next = btn('next', 'Next', 'default');
    if (!s && key !== 'welcome') { title = 'Setup'; body = fail('daemon-unavailable'); }
    else if (key === 'welcome') {
      title = 'Welcome to Event Horizon'; next = btn('next', window.p9?.server ? 'Set up this computer' : 'Start', 'default');
      // D1: P9 can also be this window onto a P9 that runs on another machine (Server mode, Settings > Server).
      body = `<p>A few checks make P9 yours: a workspace folder it can write to${s?.tmux === null ? ' and' : ','} an agent you are signed in to${s?.tmux === null ? '' : ' and the terminal'}. About five minutes.</p><p class="muted sm">Skip any time. The Set up card then waits in the Notification Center until every check passes.</p>`
        + (window.p9?.server ? row('Work on a remote over ssh?', 'This window can use P9 on another machine. Once connected, you choose how P9 runs there: kept running, so your phone and this desktop reach it any time, or only while you are connected. A remote with no P9 yet gets it installed when you say so.', '', btn('remote', W.remote ? 'Hide' : 'Connect to a remote')) : '')
        + (W.remote ? wizRemote(btn) : '');
    } else if (key === 'workspace') {
      title = 'Your workspace';
      body = row('Folder', `<span class="mono" id="welWs">${esc(s.workspace)}</span>`, yes(s.writable, 'P9 can write here', 'P9 cannot write here'))
        + `<p class="muted sm">This is your main working folder while you use P9. You can change it any time in Settings. If you have no workspace or project folder you prefer, P9 makes one for you. Changing it restarts P9's background service: running chats, scripts and terminals stop.</p>`
        + (window.p9.workspaceChange ? `<div class="set-row">${btn('change', 'Change the folder')}</div>` : '')
        + (s.writable ? '' : fail('workspace-unwritable'))
        + (note?.error ? fail(note.error, note.detail) : '');
    } else if (key === 'pick') {
      // Item 15: which agent, why P9 asks, then Continue puts the CLI P9 ships where its terminals find it (no download, no
      // admin password; a no-op when it is there) and goes on to sign in to the ones picked. D16: always Continue, since a CLI the
      // owner installed may be outside the background service's PATH; when setting up fails, the reason shows and the button
      // goes on without it (chats run on the CLI the adapter ships; only P9 terminals need the launcher).
      const on = wizPicked(), all = AGENTS_PICK(), short = a => all.find(x => x.id === a)?.short, shipped = on.filter(a => all.find(x => x.id === a)?.signIn !== 'external');
      title = all.map(x => x.short).join(', ') + (all.length > 2 ? ' or several?' : ' or both?');
      body = '<p data-why>P9\'s chats run on an agent, and you need an account with the one you pick: pick the one you already have.</p>'
        + all.map(({ id: a, short: name, pick: sub }) => row(name, sub, on.includes(a) ? yes(true, 'Picked') : '', btn('choose:' + a, on.includes(a) ? 'Remove' : 'Pick', on.includes(a) ? 'outline' : 'default'))).join('')
        // Only the agents P9 ships are set up from its own copy; an external one (AGY) is installed by hand, outside P9.
        + (shipped.length || !on.length ? `<p class="muted sm">Continue sets up ${shipped.length > 1 ? (shipped.length > 2 ? 'all ' + shipped.length : 'both') : shipped.length ? short(shipped[0]) : 'the one you pick'} from the copy that comes with P9: nothing is downloaded and no admin password is needed. You can add another later in Settings → Setup.</p>` : '')
        // An agent P9 does not ship (sign-in kind external: AGY) is installed by hand, outside P9; say so while it is missing.
        + all.filter(({ id, signIn }) => signIn === 'external' && on.includes(id) && !s[id + 'Cli']).map(({ short: name }) => notInstalled(name)).join('')
        + (note?.error ? fail(note.error, note.detail) : '');
      next = on.length ? btn('install', note?.error ? 'Continue without it' : 'Continue', 'default') : '<span class="muted sm">Pick one to go on, or Skip.</span>' + btn('install', 'Continue', 'default').replace('<button', '<button disabled');
    } else if (key === 'agents') {
      title = 'Sign in to an agent';
      const all = AGENTS_PICK(), shown = W.picked || (all.some(({ id }) => s[id + 'Cli'] || s[id]) ? wizPicked() : all.map(({ id }) => id));
      body = '<p class="muted sm">Chats need at least one agent signed in. Sign in starts the agent\'s own sign-in; in a terminal types the agent\'s own command into a P9 terminal for you to run.</p>'
        + all.filter(({ id }) => shown.includes(id)).map(({ id: a, short: name, account: sub, signIn }) => {
          const l = W.login[a] || {}, on = s[a] && W.stale !== a, ended = !on && !l.running && l.exit !== null && l.exit !== undefined;
          // D17: a login that expired still reads as signed in here, so Sign in again is always offered.
          // D8: Codex signs in with a one-time code on OpenAI's page, which P9 opens when asked (nothing opens by itself).
          const device = signIn === 'device-code', external = signIn === 'external';
          return row(name, sub, l.running ? `<span class="muted sm">${device ? (l.code ? '' : 'Getting a code…') : 'Waiting for the browser…'}</span>` : on ? yes(true, 'Signed in') : yes(false, '', s[a] ? 'Sign-in expired' : 'Not signed in'),
            external ? '' : l.running ? (l.url ? btn('open:' + a, device ? 'Open the sign-in page' : "Browser didn't open?", device ? 'default' : undefined) : '') + btn('stop:' + a, 'Cancel') : btn('start:' + a, ended ? 'Retry' : on ? 'Sign in again' : 'Sign in', on ? undefined : 'default'))
            + (l.running && device && l.code ? `<div class="set-row" data-device-code><span class="muted sm">Your one-time code, for 15 minutes</span><span class="spacer"></span><code style="font:600 18px ui-monospace,monospace;letter-spacing:.08em;user-select:all">${esc(l.code)}</code></div>` : '')
            + (l.running && !device ? `<div class="set-row"><input data-slot="input" id="welCode" value="${esc(W.code)}" placeholder="Paste the code from the browser" maxlength="512" autocomplete="off" spellcheck="false" aria-label="Sign-in code">${btn('code:' + a, 'Send')}</div>` : '')
            // O71: the note goes below the code box: the redraw matches nodes by position, so a note above it replaced the box
            // and lost what was being typed.
            + (l.running && W.note[a]?.info ? `<p class="muted sm">${esc(W.note[a].info)}</p>` : '')
            + (l.unsupported && !l.running ? '<p class="warn sm">This Codex has no sign-in with a code (P9 was built with Codex 0.172.0, which has one). Use Sign in in a terminal below and follow what Codex prints there.</p>'
              : ended ? `<p class="warn sm">${name} sign-in ended without signing in. Retry starts it again; finish in the browser before closing it.</p>` : '')
            // D8: its own sign-in command in a P9 terminal, run by the CLI P9 ships (item 15). Nothing runs before Enter.
            + (s[a + 'Cli'] && !on && !l.running && !external ? `<div class="set-row"><span class="muted sm">Or sign in with ${name}'s own command in a P9 terminal.</span><span class="spacer"></span>${btn('term:' + a + ':login', 'Sign in in a terminal')}</div>` : '')
            + (external && !s[a + 'Cli'] ? notInstalled(name) : '')
            + (W.note[a]?.error ? fail(W.note[a].error, W.note[a].detail) : '');
        }).join('');
      if (!d.agents) next = '<span class="muted sm">Sign in to one to go on, or Skip.</span>' + btn('next', 'Next', 'default').replace('<button', '<button disabled');
    } else if (key === 'mission') {
      title = 'Mission Control'; next = outer.settings.focus.mission ? btn('mission-open', 'Open Mission Control', 'default') : '';
      // Fresh-install findings 1 and 2: Mission starts empty and is built there; the daemon writes its own empty settings file
      // (a finished step, unless the workspace already has a registry or a waiting folder: then this step opens with them filled in), from its onboarding card (with an agent or a
      // template). Files from an older setup sit under "I already have Mission files", every path optional. A folder with
      // things in it keeps them (needs-done p9-wizard-respects-existing-workspace): Use these files writes only settings.json,
      // plus any path typed here that is not there yet, listed first.
      const choosing = wizChoosing(s), paths = wizPaths(), open = W.have ?? Boolean(s.found?.registry || s.found?.waiting || (s.conflict && (s.agentsFile !== null || s.registryFile !== null)));
      body = '<p data-mission-empty>Last, build Mission Control: your control room for scripts, live numbers, logs, notes and links. It starts empty. Open Mission Control takes you to its own wizard, where an agent builds it with you or you start from a template.</p>'
        + (s.settings && !(s.agentsFile === null && s.registryFile === null) ? `<p class="muted sm">Mission already uses your settings file, <span class="mono" id="welFile">${esc(s.settingsFile || '')}</span>.</p>` : '')
        + (choosing ? `<details class="wiz-have" data-have${open ? ' open' : ''}><summary>I already have Mission files</summary>`
          + `<div class="set-row"><span class="muted sm">Point P9 at the files you already have. Every path is optional: leave out any you do not use.</span>${btn('docs', 'How these files work')}</div>`
          + '<div class="wiz-paths">' + PATH_KEYS.map(([k, name, kind]) =>`<label class="set-row"><span><strong>${esc(name)}</strong></span><span class="spacer"></span><input data-slot="input" class="mono" data-path="${k}" value="${esc(paths[k] || '')}" maxlength="400" autocomplete="off" spellcheck="false">${window.p9.pickFolder && kind ? btn('pick:' + k + ':' + kind, 'Pick') : ''}</label>`).join('') + '</div>'
          + (s.pathsInvalid ? fail('paths-invalid') : '')
          + (s.conflict ? `<p class="sm" data-conflict>This folder has its own files (${Object.values(s.found).map(esc).join(', ')}) that your settings file does not name. The paths above are what P9 found; change any, then press Use these files. Your old settings file is kept as settings.json.bak.</p>` : '')
          + (W.paths && s.creates?.length ? `<p class="sm">These are not there yet, and Use these files makes them empty: <span class="mono" data-creates>${s.creates.map(esc).join(', ')}</span></p>` : '')
          + (Object.keys(paths).length && !s.pathsInvalid ? `<div class="set-row">${btn('starter', 'Use these files')}<span class="muted sm">Saves these paths in your settings file.</span></div>` : '')
          + '</details>' : '')
        + (s.settingsInvalid ? fail('settings-invalid', s.settingsError) : '')
        + (note?.created ? `<p class="ok sm">Saved.${note.created.length ? ' Created: ' + note.created.map(esc).join(', ') : ''}</p>` : '')
        + (note?.error ? fail(note.error, note.detail) : '')
        + (outer.settings.focus.mission && (outer.settings.focus.chat || outer.settings.focus.dev) ? `<div class="set-row">${btn('mission-off', 'Turn Mission off for now')}</div>` : '');
    } else if (key === 'terminal') {
      // Item 15 (threat model row 61): what P9 cannot carry. The reason comes first, then why it needs the admin password,
      // then the command. In the desktop app on its own computer, the admin password field and Install run it (desktop main,
      // p9:admin-install); elsewhere Run in a terminal types it into a P9 terminal and sudo asks there (tmux: Copy, since P9's terminals are tmux).
      const admin = (s.dependencies || []).filter(x => x.admin), here = !!window.p9?.adminInstall && outer.setupMode !== 'server',
        there = !!window.p9?.remoteDeps && !!outer.adminAsk && outer.setupMode === 'server', fixable = admin.some(x => ['tmux', 'ssh'].includes(x.id));
      title = admin.length ? 'Admin password required' : 'Terminal';
      body = admin.length ? admin.map(x => `<div class="wiz-admin" data-admin="${esc(x.id)}">${row(ADMIN_NAMES[x.id] || esc(x.id), esc(x.why), yes(false, '', 'Not installed'))}`
          + `<p class="sm" data-admin-why>Everything else P9 needs comes with it or goes into your own folders. This one goes into the system itself, and only an admin can change that, so ${there ? 'the remote asks for your admin password there' : 'your computer asks for your password'}.</p>`
          + (x.command && here && ['tmux', 'ssh'].includes(x.id) ? `<div class="set-row"><code class="mono" data-command>${esc(x.command)}</code></div>`
            + `<label class="sm wiz-pw-label" for="wizPw-${esc(x.id)}">Admin password for your account on this computer</label>`
            + `<div class="set-row"><input data-slot="input" type="password" id="wizPw-${esc(x.id)}" data-admin-pw="${esc(x.id)}" autocomplete="off" spellcheck="false" maxlength="1024">${btn('pw:' + x.id, 'Install', 'default')}</div>`
            + '<p class="muted sm">P9 runs the command above as admin with it. It goes once to sudo on this computer; never saved, never shown in any log.</p>'
          : there && ['tmux', 'ssh'].includes(x.id) ? '' : x.command ? `<div class="set-row"><code class="mono" data-command>${esc(x.command)}</code><span class="spacer"></span>`
            + (x.id === 'tmux' ? btn('copy:' + x.id, 'Copy') + '</div><p class="muted sm">P9\'s terminals need tmux, so run it in your own terminal app, then Retry.</p>'
              : btn('admin:' + x.id, 'Run in a terminal') + '</div><p class="muted sm">Types it into a P9 terminal. Read it, press Enter, then type your password there.</p>')
            : '<p class="muted sm">Install it with your system\'s package manager, then Retry.</p>')
          + (W.note[x.id]?.error ? fail(W.note[x.id].error, W.note[x.id].detail) : '') + '</div>').join('')
          // Row 61 on a remote: one button for all of it; the remote computes the command and the admin window shows it.
          + (there && fixable ? `<div class="set-row">${btn('rdeps', 'Install with admin password', 'default')}</div>`
            + '<p class="muted sm">P9 asks for your admin password on this remote and shows the command it runs there. Never saved, never shown in any log.</p>'
            + (W.note.rdeps?.error ? fail(W.note.rdeps.error) : '') : '')
          + `<div class="set-row">${btn('retry', 'Retry')}</div>`
        : row('tmux', 'The terminal dock runs real shells in tmux.', yes(s.tmux, 'Found', 'Not found')) + (s.tmux ? '' : fail('tmux-not-found'));
    } else if (key === 'you') {
      title = 'You';
      body = `<label class="set-row"><span><strong>Your name</strong><span class="muted sm">Cards waiting on you put this name after "needs". Empty: no name.</span></span><span class="spacer"></span><input data-slot="input" id="welName" maxlength="40" autocomplete="off" spellcheck="false" value="${esc(W.name ?? outer.settings.name ?? '')}"></label>`
        // Issue #4 item 4, option C: Skipper ships as the default; petdex.dev has more.
        + row('Pets', 'Skipper is your System pet. Find more at <a id="welPetdex" href="https://petdex.dev" target="_blank" rel="noopener">petdex.dev</a>, then add them in Settings → Pets.', '', btn('pets', 'Open Settings → Pets'))
        // The usage ping, asked here once and off unless ticked; Settings → Privacy changes it later. No address in this build: no row.
        + (outer.ping?.address ? `<label class="set-row"><input type="checkbox" id="welPing" ${outer.ping.on ? 'checked' : ''}><span><strong>Send a usage ping</strong><span class="muted sm">${PING_NOTE}</span></span></label>` : '');
    } else {
      title = Object.values(d).includes(false) ? 'Almost there' : 'You are set';
      body = Object.entries(STEP_NAMES).filter(([k]) => k !== 'mission' && (k !== 'terminal' || s.tmux !== null)).map(([k, name]) => row(name[0].toUpperCase() + name.slice(1), '', yes(d[k], 'Done', 'Not done yet'))).join('')
        + row('Tour', 'Each focus in about two minutes.', '', btn('tour', 'Take the tour'))
        + '<p class="muted sm">Settings → Setup opens this again.</p>';
    }
    $('#welT').textContent = title;
    $('#welStep').textContent = `Step ${W.i + 1} of ${steps.length}`;
    morph($('#welBody'), body);
    morph($('#welFoot'), (W.i ? btn('back', 'Back') : '') + '<span class="spacer"></span>' + (W.i === steps.length - 1 ? btn('close', 'Close') : btn('skip', 'Skip')) + next);
  }
  $('#welDlg').addEventListener('input', e => { if (e.target.id === 'welCode') W.code = e.target.value; if (e.target.id === 'welName') W.name = e.target.value;
    if (e.target.dataset.path) W.paths = { ...wizPaths(), [e.target.dataset.path]: e.target.value.trim() }; });
  $('#welDlg').addEventListener('change', e => { if (e.target.dataset.path) wizRefresh(); });
  $('#welDlg').addEventListener('toggle', e => { if (e.target.matches?.('[data-have]')) W.have = e.target.open; }, true);
  $('#welDlg').addEventListener('change', async e => { if (e.target.id === 'welPing') { outer.ping = await window.p9.ping(e.target.checked).catch(() => outer.ping); wizRender(); } });
  $('#welDlg').addEventListener('change', e => { if (e.target.id === 'welName') saveSettings({ ...outer.settings, name: e.target.value.replace(/[\p{Cc}\p{Cf}]/gu, '').trim().slice(0, 40) }); });
  $('#welDlg').addEventListener('click', async e => {
    if (e.target.id === 'welPetdex' && window.p9?.openPetdex) { e.preventDefault(); return window.p9.openPetdex(); }
    const b = e.target.closest('[data-act]'); if (!b || b.disabled) return;
    const [act, agent, kind] = b.dataset.act.split(':');
    const run = async (fn) => { W.busy = act; wizRender(); try { return await fn(); } finally { W.busy = ''; } };
    if (act === 'next' || act === 'back') { W.i += act === 'next' ? 1 : -1; return wizRender(); }
    if (act === 'skip' || act === 'mission-off') {
      if (act === 'mission-off') saveSettings({ ...outer.settings, focus: { ...outer.settings.focus, mission: false } });
      skipWelcome(); return $('#welDlg').close();
    }
    if (act === 'close') return $('#welDlg').close();
    if (act === 'mission-open') { $('#welDlg').close(); setFocus('mission'); if (!live.empty) { live.adding = true; live.preview = null; } return renderMission(); }
    if (act === 'docs') return window.p9.openDocs('buttons-apps-and-pages').catch(() => {}); // RH2
    if (act === 'remote' || act === 'remote-retry') { W.remote = act === 'remote-retry' || !W.remote; if (W.remote) W.hosts = await window.p9.server().catch(() => null); return wizRender(); }
    if (act === 'connect') {
      const host = $('#welHost')?.value.trim() ?? '';
      if (!/^[A-Za-z0-9_][A-Za-z0-9_.@-]{0,252}$/.test(host)) { W.note.remote = { error: 'host' }; return wizRender(); } // remote.mjs HOST
      // A new name joins the remote list first, as Settings > Remote's Add remote does; then main reloads the window onto it.
      const r = await run(() => (W.hosts?.remotes?.includes(host) ? Promise.resolve() : window.p9.remotes('add', host)).then(() => window.p9.server(host)).catch(() => ({ error: 'ipc-refused' })));
      W.note.remote = r?.ok ? null : { error: r?.error || 'refused' };
      return wizRender();
    }
    if (act === 'tour') { W.then = tour; return $('#welDlg').close(); }
    if (act === 'pets') { W.then = null; $('#welDlg').close(); await $('#setBtn').onclick(); return [...$('#setBody').querySelectorAll('legend')].find(l => l.textContent === 'Pets')?.scrollIntoView(); }
    if (act === 'retry') W.note = {};
    if (act === 'change') {
      const r = await run(() => window.p9.workspaceChange().catch(() => ({ error: 'daemon-unavailable' })));
      W.note.workspace = r.error ? r : null;
      if (!r.error) { W.paths = null; files.dirs = {}; renderTree(); loadMission(); } // the tree and Mission show the new folder; paths typed for the old folder are dropped
      // A real change (not a cancel): a workspace file's clean copy belongs to the old folder and is dropped; an edited one
      // is kept, marked, and opens read-only until set aside, so no text is lost and a same-named file in the new folder
      // never shows or saves over it (a project file's copy goes with its project, not the workspace).
      if (r.changed) for (const [key, d] of Object.entries(outer.S.docs)) if (key.startsWith('live:') && !key.startsWith('live::project-files/')) { if (outer.dirty(key)) d.before = true; else delete outer.S.docs[key]; }
      wsChanged(r.workspace); // the folder the daemon has now, error or not (the old one on a cancel or refusal)
    }
    if (act === 'pick') {
      const picked = await window.p9.pickFolder(kind).catch(() => undefined);
      if (picked === null || picked === '') W.note.mission = { error: picked === '' ? 'pick-root' : 'pick-outside' }; // BL6
      else if (picked !== undefined) { W.paths = { ...wizPaths(), [agent]: picked }; W.note.mission = null; }
    }
    if (act === 'starter') {
      const body = wizChoosing(W.s) ? wizPaths() : {};
      const r = await run(() => liveChat.call('starter', body).catch(() => ({ status: 503, body: { error: 'daemon-unavailable' } })));
      W.note.mission = r.status === 201 ? { created: r.body.created } : { error: r.body?.error || String(r.status), detail: r.body?.detail };
      if (r.status === 201) { files.dirs = {}; renderTree(); loadMission(); }
    }
    // choose, not pick: pick is the folder picker's.
    if (act === 'choose') { const on = wizPicked(); W.picked = on.includes(agent) ? on.filter(a => a !== agent) : [...on, agent]; W.note.pick = null; return wizRender(); }
    if (act === 'install') {
      if (W.note.pick?.error || wizReady()) { W.note.pick = null; W.i += 1; return wizRender(); }
      const on = wizPicked();
      const r = await run(() => liveChat.call('installAgents', Object.fromEntries(AGENTS_PICK().map(({ id }) => [id, on.includes(id)]))).catch(() => ({ status: 503, body: { error: 'daemon-unavailable' } })));
      W.picked = on;
      W.note.pick = r.status === 200 ? null : { error: r.body?.error || String(r.status), detail: r.body?.detail };
      if (r.status === 200) W.i += 1;
    }
    // Row 61: the password goes to desktop main once; the field is emptied first.
    if (act === 'pw') {
      const field = $('#welDlg').querySelector(`[data-admin-pw="${agent}"]`), password = field?.value ?? '';
      if (field) field.value = '';
      const r = password ? await run(() => window.p9.adminInstall(agent, password).catch(() => ({ error: 'admin-failed' }))) : { error: 'password-empty' };
      W.note[agent] = r?.ok ? null : { error: r?.error || 'admin-failed' };
    }
    if (act === 'rdeps') {
      // Row 61 on a remote: the remote computes the command (its start script's deps); the admin window shows it and takes only the password.
      const host = outer.serverInfo?.host || 'this remote', need = (W.s?.dependencies || []).filter(x => x.admin && ['tmux', 'ssh'].includes(x.id)).map(x => (ADMIN_NAMES[x.id] || x.id) + ': ' + x.why);
      const ask = async (error = '') => {
        const r = await run(() => window.p9.remoteDepsCheck().catch(() => ({ error: 'remote-deps-failed' })));
        if (!r?.command) { W.note.rdeps = { error: r?.error || 'remote-deps-failed' }; return wizRefresh(); }
        outer.adminAsk(host, 'Install what P9 needs on ' + host, host + ' is missing what P9 needs, and only an admin can add it:', need, r.command, 'Install', error,
          res => { if (res?.error === 'wrong-password') return void ask('That password did not work. Check it and try again.'); W.note.rdeps = res?.ok ? null : { error: res?.error || 'admin-failed' }; void wizRefresh(); }, window.p9.remoteDeps);
      };
      W.note.rdeps = null;
      await ask();
    }
    if (act === 'copy') { const x = W.s?.dependencies?.find(d => d.id === agent); if (x?.command) copy(x.command, b); return; }
    if (act === 'admin') {
      const r = await run(() => liveChat.call('adminTerminal', { id: agent }).catch(() => ({ status: 503, body: { error: 'daemon-unavailable' } })));
      if (r.body?.terminal) { W.then = () => showTerminal(r.body.terminal); return $('#welDlg').close(); }
      W.note[agent] = { error: r.body?.error || String(r.status), detail: r.body?.command ? 'Run it yourself in a terminal: ' + r.body.command : '' };
    }
    if (act === 'term') {
      const r = await run(() => liveChat.call('agentTerminal', { agent, action: kind }).catch(() => ({ status: 503, body: { error: 'daemon-unavailable' } })));
      if (r.body?.terminal) { W.then = () => showTerminal(r.body.terminal); return $('#welDlg').close(); }
      W.note[agent] = { error: r.body?.error || String(r.status), detail: r.body?.command ? 'Run it yourself in a terminal: ' + r.body.command : '' };
    }
    if (['start', 'open', 'code', 'stop'].includes(act)) {
      const r = await run(() => (act === 'code' ? window.p9.agentLogin('code', agent, W.code.trim()) : window.p9.agentLogin(act, agent)).catch(() => ({ status: 503, body: { error: 'daemon-unavailable' } })));
      // D8: the window says a page opened only when main opened it.
      W.note[agent] = r.status >= 400 ? { error: r.body?.error || String(r.status) } : act === 'open' && r.body?.opened ? { info: 'Opened the sign-in page in your browser. Sign in there, then enter the code.' } : null;
      if (act === 'code' && r.status < 400) W.code = '';
      if (act === 'start' && r.status < 400) { W.began = agent; for (const ms of [1500, 4000]) setTimeout(wizRefresh, ms); } // the page and code come a moment after
    }
    await wizRefresh();
  });

  outer.wizRender = wizRender;
}
