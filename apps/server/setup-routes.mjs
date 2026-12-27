// The setup wizard's routes (/setup*, /terminal-greeting, /telemetry-tab) on the desktop app and api. Split out of server.mjs's createListener (F9) with no change in behaviour; names that stay in createListener come in through outer.
import { OFFERED } from './import-run.mjs';
import { parseSettings, createMission } from './mission.mjs';
import path from 'node:path';
import { agentDirs } from './limits.mjs';
import { updatingPrograms } from './fleet-engine.mjs';
import { CATALOG, CLI as CLI_OF } from './agents.mjs';
import os from 'node:os';
import { readdir, access, stat, mkdir, open } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { found as onPath, wizardDependencies, agentCli, latestCli, updateCli, pathless, AGENTS, adminCommand } from './deps.mjs';
import { createDirectory, createFile } from '../../packages/files/index.mjs';
import { SETTINGS } from './mission-fields.mjs';
import { ARCHIVE_HOURS } from './auto-archive.mjs';
import { DELETE_DAYS } from './retention.mjs';
import { STOP_MINUTES } from './idle-stop.mjs';
import { describeLimit, setLimit } from './memory-limit.mjs';

export function setupRoutes(outer) {
  // The wizard's own paths, checked as settings.json would be: only the four keys, each workspace-relative.
  const wizardPaths = (input) => {
    if (!input || typeof input !== 'object' || Array.isArray(input) || !Object.keys(input).every((key) => outer.WIZARD_KEYS.includes(key))) return null;
    try { return parseSettings(JSON.stringify(input)); } catch { return null; }
  };
  // Settings are per machine, not per workspace: after "Change workspace" they can name starter paths this folder lacks while
  // the folder has its own layout. What it has that the settings do not name; non-empty means Create must not lay a starter.
  // Settings that name none of Mission's three files (the first-run {}): the wizard finds and offers what is there, as with none.
  const names = (loaded) => ['primary', 'registry', 'waiting'].some((key) => loaded?.[key] !== undefined);
  const differing = async (loaded, empty) => {
    if (!names(loaded)) return empty ? {} : outer.existing();
    if (empty || !(await outer.planFor(loaded, false)).length) return {};
    const own = await outer.existing();
    return Object.fromEntries(Object.entries(own).filter(([key, value]) => loaded[key] !== value));
  };
  // Whether each agent is signed in: its credentials file exists (never read). Review 670 #5: an agent P9 does not ship
  // (sign-in kind external: AGY) also needs its binary found, or setup, the chat picker and the usage meter call it ready while no chat can start.
  const signedIn = async () => Object.fromEntries(await Promise.all(CATALOG.map(async ({ id, signIn, binary }) => [id,
    await outer.present(path.join(agentDirs(os.homedir())[signIn.dir], signIn.file)) && (signIn.kind !== 'external' || await onPath(binary))])));
  outer.app.get('/setup', async (c) => {
    const disk = await outer.settingsOnDisk(), empty = !(await readdir(outer.workspace)).length;
    // A settings file (loaded or on disk) decides the paths. Without one: an empty folder gets the starter paths, any other
    // gets what it already has, filled in with the starter paths, which the wizard shows and lets the owner change.
    const loaded = outer.settings ?? disk.parsed;
    const found = (outer.settings || disk.text !== undefined || empty) && !loaded ? {} : await differing(loaded, empty);
    const query = c.req.query(), asked = Object.keys(query).length ? wizardPaths(query) : null;
    const proposed = loaded && (Object.keys(found).length || !names(loaded)) ? asked ?? { ...loaded, ...found } : outer.settings ?? disk.parsed ?? asked ?? { ...outer.STARTER_SETTINGS, ...found };
    const paths = outer.settings ?? disk.parsed ?? outer.STARTER_SETTINGS;
    return c.json({ workspace: outer.workspace, settingsFile: outer.settingsFile ?? null, settings: Boolean(outer.settings), settingsPresent: disk.text !== undefined,
      settingsInvalid: Boolean(disk.error), settingsError: disk.error ?? null,
      writable: await access(outer.workspace, fsConstants.W_OK).then(() => true, () => false), workspaceEmpty: empty,
      found, conflict: Boolean(loaded && Object.keys(found).length), proposed,
      creates: disk.error ? [] : await outer.planFor(proposed, empty), ...(Object.keys(query).length && !asked ? { pathsInvalid: true } : {}),
      // null: settings.json leaves that key out (all three are optional).
      agentsFile: paths.primary === undefined ? null : await stat(path.join(outer.workspace, paths.primary)).then(() => true, () => false), // a file or a folder
      registryFile: paths.registry === undefined ? null : await outer.present(path.join(outer.workspace, paths.registry)),
      // null off Linux: only the tmux backend has a socket, and only it needs a binary installed.
      tmux: outer.terminals.socket ? await outer.terminals.list().then(() => true, (error) => error.message !== 'tmux-not-found') : null,
      ...await signedIn(),
      // D8, each agent's own CLI, which its chats, a terminal and Hand off all run.
      claudeCli: await onPath('claude'), codexCli: await onPath('codex'), agyCli: await onPath('agy'),
      // Item 15: every dependency, its reason and, for a system package, the admin command (deps.mjs).
      dependencies: await wizardDependencies() });
  });
  // "Create my starter files" (threat model row 17): create-only, so an existing file or
  // folder counts as done and is never replaced. An invalid settings file is never touched; the wizard shows its error.
  // The new settings load live: with no settings every Mission route answered 503, so no run exists to lose here.
  // The body is {} (the settings file's paths, or the starter paths in an empty folder) or the wizard's chosen paths, which
  // a folder with things in it always needs: the fixed starter paths never land there unshown.
  outer.app.post('/setup/starter', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Array.isArray(body)) return c.json({ error: 'request-refused' }, 400);
    const chosen = Object.keys(body).length ? wizardPaths(body) : null;
    if (Object.keys(body).length && !chosen) return c.json({ error: 'request-refused' }, 400);
    if (!outer.settingsFile) return c.json({ error: 'settings-file-unknown' }, 409);
    const disk = await outer.settingsOnDisk();
    if (disk.error) return c.json({ error: 'settings-invalid', detail: disk.error }, 409);
    const old = disk.parsed ?? outer.settings, empty = !(await readdir(outer.workspace)).length;
    // Settings are replaced only when the owner confirms other paths for a folder whose own layout they do not name.
    const repoint = Boolean(chosen && old);
    if (repoint && names(old) && !Object.keys(await differing(old, empty)).length) return c.json({ error: 'settings-exist' }, 409);
    if (!chosen && !outer.settings && disk.text === undefined && !empty) return c.json({ error: 'paths-required' }, 409);
    // The wizard's keys are the chosen ones; every other key of the old file (space, notes_roots, server_host ...) carries over.
    const paths = repoint ? parseSettings(JSON.stringify({ ...Object.fromEntries(Object.entries(old).filter(([key]) => !outer.WIZARD_KEYS.includes(key))), ...chosen }))
      : outer.settings ?? disk.parsed ?? chosen ?? outer.STARTER_SETTINGS;
    // The settings name starter paths this folder lacks, and it has its own: nothing is laid beside them unshown.
    if (!repoint && (outer.settings || disk.parsed) && Object.keys(await differing(paths, empty)).length) return c.json({ error: 'layout-differs' }, 409);
    const made = (promise) => promise.then(() => true, (error) => { if (error.code === 'EEXIST') return false; throw error; });
    const folders = async (relative) => { for (let i = 1; i < relative.length; i++) await made(createDirectory(outer.workspace, relative.slice(0, i).join('/'))); };
    const created = [], plan = await outer.planFor(paths, empty);
    // BL1: a file where a planned folder goes (waiting named a file) failed mid-create as ENOTDIR, a 400 request-refused.
    // Checked before anything is made, so nothing is half laid.
    for (const relative of plan) {
      const parts = relative.replace(/\/$/, '').split('/');
      for (let i = 1; i < parts.length; i++) {
        const segment = parts.slice(0, i).join('/');
        if (await stat(path.join(outer.workspace, segment)).then((s) => !s.isDirectory(), () => false)) return c.json({ error: 'path-is-a-file', detail: segment }, 409);
      }
    }
    for (const [relative, content] of [[paths.primary, outer.STARTER_AGENTS], [paths.registry, '{"scripts":[],"apps":[],"pages":[]}\n'], [paths.waiting + '/AGENTS.md', outer.STARTER_WAITING]]) {
      if (!plan.includes(relative)) continue;
      await folders(relative.split('/'));
      if (await made(createFile(outer.workspace, relative, content))) created.push(relative);
    }
    if (plan.includes('_ideas/') && await made(createDirectory(outer.workspace, '_ideas'))) created.push('_ideas/');
    if (repoint) {
      await outer.replaceSettings(disk.text, paths);
      created.push(outer.settingsFile);
    } else if (disk.text === undefined) {
      await mkdir(path.dirname(outer.settingsFile), { recursive: true, mode: 0o700 });
      const file = await open(outer.settingsFile, 'wx', 0o600).catch((error) => { if (error.code === 'EEXIST') return null; throw error; });
      if (!file) return c.json({ error: 'settings-changed' }, 409); // written by someone else meanwhile: Retry re-reads it
      try { await file.writeFile(JSON.stringify(paths, null, 2) + '\n'); await file.sync(); } finally { await file.close(); }
      created.push(outer.settingsFile);
    }
    if (!outer.settings) {
      outer.settings = disk.parsed ?? paths;
      outer.settingsInvalid = false;
      outer.server.mission = outer.mission = createMission({ workspace: outer.workspace, recovery: outer.recovery, settings: outer.settings, instance: outer.instance, lifecycle: outer.lifecycle, allowed: outer.allowed, drafts: outer.drafts, lastRuns: outer.lastRuns, notesRootAllowed: outer.notesRootAllowed });
    }
    return c.json({ created, settings: true }, 201);
  });
  // ST1/ST2: Settings → Mission Control files edits the loaded settings.json; the phone too since c18 (row 66), unlike the rest of /setup. The body
  // names only settings.json keys (null removes one); the result is checked by parseSettings, the same rules as at start, so
  // this route has none of its own. Notes folders keep their read-time refusals (home, workspace, recovery).
  // ponytail: read-change-write with no lock; the one caller saves one row at a time.
  outer.api.get('/setup/settings', async (c) => {
    const disk = await outer.settingsOnDisk();
    // remoteOrigin: this daemon's own phone address (address.mjs, or --remote-origin), for "Continue on phone"; absent with remote logins off.
    return c.json({ settings: disk.parsed ?? null, error: disk.error ?? null, ...(outer.remote && !c.get('device') ? { remoteOrigin: outer.remote.origin } : {}) });
  });
  outer.api.post('/setup/settings', async (c) => {
    const input = await outer.json(c);
    if (!input || typeof input !== 'object' || Array.isArray(input)) return c.json({ error: 'request-refused' }, 400);
    const { _confirm, ...body } = input;
    if (!Object.keys(body).length || !Object.keys(body).every((key) => Object.hasOwn(SETTINGS, key))
        || (_confirm !== undefined && (typeof _confirm !== 'string' || !Object.hasOwn(body, 'notes_roots')))) return c.json({ error: 'request-refused' }, 400);
    if (!outer.settingsFile) return c.json({ error: 'settings-file-unknown' }, 409);
    // One save at a time: each reads the file the one before it wrote, so quick saves of different keys all land.
    const turn = outer.settingsSaves.then(async () => {
      await outer.reloadSettings();
      const disk = await outer.settingsOnDisk();
      if (disk.error) return c.json({ error: 'settings-invalid', detail: disk.error }, 409);
      if (!disk.parsed || !outer.settings) return c.json({ error: 'settings-missing' }, 409);
      const next = { ...disk.parsed };
      for (const [key, value] of Object.entries(body)) { if (value === null) delete next[key]; else next[key] = value; }
      let parsed;
      try { parsed = parseSettings(JSON.stringify(next)); } catch (error) { return c.json({ error: 'settings-refused', detail: error.detail ?? error.message }, 400); }
      const roots = Object.hasOwn(body, 'notes_roots')
        ? await outer.approveNotesRoots(disk.parsed.notes_roots, parsed.notes_roots, _confirm, c.get('device')) : {};
      if (roots.error) return outer.reply(c, roots);
      await outer.replaceSettings(disk.text, parsed, roots.keep);
      return c.json({ settings: parsed });
    });
    outer.settingsSaves = turn.then(() => {}, () => {});
    return turn;
  });
  // Wizard sign-in (threat model row 31), desktop only: main is the only caller, and opens the URL only after its origin check.
  outer.app.get('/setup/login', (c) => outer.reply(c, outer.chat.login.state()));
  outer.app.post('/setup/login', async (c) => outer.reply(c, await outer.chat.login.start(await outer.json(c))));
  outer.app.post('/setup/login/code', async (c) => outer.reply(c, outer.chat.login.code(await outer.json(c))));
  outer.app.post('/setup/login/stop', async (c) => outer.reply(c, await outer.chat.login.stop(await outer.json(c))));
  // D7/D8 (threat model row 53): an agent's official install or sign-in command, typed into a new P9 terminal and never run:
  // the owner reads it and presses Enter, and the terminal shows its output. The command comes from this table only; the
  // credentials the CLI saves stay in its own folder and never pass through P9.
  outer.app.post('/setup/agent-terminal', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).sort().join() !== 'action,agent' || typeof body.agent !== 'string' || typeof body.action !== 'string'
        || !Object.hasOwn(outer.AGENT_COMMANDS, body.agent) || !Object.hasOwn(outer.AGENT_COMMANDS[body.agent], body.action)) return outer.reply(c, { status: 400, error: 'request-refused' });
    const command = outer.AGENT_COMMANDS[body.agent][body.action];
    const made = await outer.terminals.create({}, { cwd: outer.workspace, typed: command });
    return outer.reply(c, made.terminal ? { status: 201, terminal: made.terminal, command } : { ...made, command });
  });
  // CAT-1d: the body names catalog agents only, each true or false, at least one true. Review 670 #3: an agent left out is
  // false, so a desktop or wizard that knows fewer agents (an older one) still installs.
  const picked = (body) => !!body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every((agent) => AGENTS.includes(agent))
    && Object.values(body).every((on) => typeof on === 'boolean') && AGENTS.some((agent) => body[agent] === true);
  // An older desktop asks a slim remote to download its agents here; P9 downloads none now (each chat runs the computer's
  // own Claude Code or Codex), so the answer is that nothing needed fetching, not a 404 it would show as a failed download.
  outer.app.post('/setup/agents-fetch', (c) => outer.reply(c, { status: 200, fetched: [] }));
  // The wizard's Continue for the agents the user picked, one boolean per catalog agent: each picked agent's own
  // program must be installed (and say its version; for Claude and Codex, new enough). P9 installs none; a missing one is named with
  // its official install command (deps.mjs agentCli), which the user runs. A too-old one gets the wizard's Update button.
  outer.app.post('/setup/agents', async (c) => {
    const body = await outer.json(c);
    if (!picked(body)) return outer.reply(c, { status: 400, error: 'request-refused' });
    const checks = await Promise.all(AGENTS.filter((agent) => body[agent]).map(async (agent) => [agent,
      await agentCli(agent)]));
    const missing = checks.filter(([, check]) => check.error);
    if (missing.length) return outer.reply(c, { status: 409, error: 'agents-not-installed', detail: missing.map(([, check]) => check.short ?? check.message).join(' ') });
    return outer.reply(c, { status: 200, installed: checks.map(([agent]) => agent) });
  });
  // The Updates popover and p9 doctor: each agent program P9 runs (Claude Code, Codex, Antigravity), its version here, the newest,
  // and its official install and update commands. Update runs the program's own update command (one at a time per agent)
  // and answers the version it reads afterwards. On api, so the phone has them too (unlike the rest of /setup; SECURITY.md).
  // The phone gets no file paths (as /setup/settings): its messages drop " at <path>" and an update's output is left out.
  // A too-old program's message is only its version and what P9 needs: the row's Update button does the rest.
  // ?latest=0 (the sidebar arrow, read on every page load): no newest version is asked for and latest is null.
  const program = async (agent, phone, ask) => {
    const [cli, latest] = await Promise.all([agentCli(agent), ask ? latestCli(agent) : null]);
    const name = CATALOG.find((a) => a.id === agent).name;
    const message = phone ? pathless(cli) : cli.short ?? cli.message ?? null;
    return { id: agent, name, version: cli.version ?? null, latest, error: cli.error ?? null, message,
      install: process.platform === 'win32' ? CLI_OF[agent].installWindows : CLI_OF[agent].install, update: CLI_OF[agent].update };
  };
  outer.api.get('/setup/programs', async (c) => outer.reply(c, { status: 200, programs: await Promise.all(AGENTS.filter((agent) => CLI_OF[agent]).map((agent) => program(agent, !!c.get('device'), c.req.query('latest') !== '0'))) }));
  outer.api.post('/setup/programs/update', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'agent' || !Object.hasOwn(CLI_OF, body.agent) || !CLI_OF[body.agent]) return outer.reply(c, { status: 400, error: 'request-refused' });
    if (updatingPrograms.has(body.agent)) return outer.reply(c, { status: 409, error: 'update-running' });
    updatingPrograms.add(body.agent);
    try {
      const done = await updateCli(body.agent);
      const phone = !!c.get('device'), program_ = await program(body.agent, phone, true);
      if (done.error === 'not-installed' || done.error === 'no-version') return outer.reply(c, { status: 409, error: 'agent-not-installed', detail: phone ? pathless(done) : done.message });
      const { path: _, ...answer } = done;
      return outer.reply(c, { status: 200, ...answer, message: program_.message, ...(phone ? { output: undefined } : {}), program: program_ });
    } finally { updatingPrograms.delete(body.agent); }
  });
  // Item 15 (threat model row 61): a system package P9 cannot carry, installed with the admin password. The command comes
  // from deps.mjs's table for a dependency that is missing now, typed into a new P9 terminal and never run: the owner reads
  // the reason first (the wizard's screen), then the command, and presses Enter; sudo asks for the password there.
  outer.app.post('/setup/admin-terminal', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'id' || typeof body.id !== 'string') return outer.reply(c, { status: 400, error: 'request-refused' });
    const command = await adminCommand(body.id);
    if (!command) return outer.reply(c, { status: 409, error: 'nothing-to-install' });
    const made = await outer.terminals.create({}, { cwd: outer.workspace, typed: command });
    return outer.reply(c, made.terminal ? { status: 201, terminal: made.terminal, command } : { ...made, command });
  });
  // { show: boolean }, for terminals made from then on (a running shell keeps what it printed).
  outer.api.get('/terminal-greeting', (c) => c.json({ show: outer.greeting() }));
  outer.api.post('/terminal-greeting', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'show' || typeof body.show !== 'boolean') return c.json({ error: 'request-refused' }, 400);
    outer.ledger.db.prepare("INSERT INTO prefs (key, value) VALUES ('terminal-greeting', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(body.show ? 'on' : 'off');
    return c.json({ show: outer.greeting() });
  });
  // Settings > General: { show: boolean }, whether the Usage window and the phone's Usage screen have the
  // Tokens and Cost tabs (A3). Recording is not touched.
  outer.api.post('/telemetry-tab', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'show' || typeof body.show !== 'boolean') return c.json({ error: 'request-refused' }, 400);
    outer.ledger.db.prepare("INSERT INTO prefs (key, value) VALUES ('telemetry-tab', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(body.show ? 'on' : 'off');
    return c.json({ show: outer.telemetryTab() });
  });
  // Chat settings, Who may start workers, on the desktop and a paired phone.
  outer.api.get('/delegation', (c) => c.json(outer.chat.delegation()));
  outer.api.post('/delegation', async (c) => {
    // An older window's save still sends max, workers and setup: taken, and only start is kept (no rows are read).
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => !['start', 'max', 'workers', 'setup'].includes(k)) || !['off', 'ask', 'agent'].includes(body.start)) return c.json({ error: 'request-refused' }, 400);
    return c.json(outer.chat.setDelegation({ start: body.start }));
  });
  // Settings > New chats start in (O133): each agent's Default model and Default effort; O137: and Default mode
  // ('' clears it; else one of that agent's own mode names), which a worker started under Unrestricted starts in.
  const startsOrder = new Map(); // window id -> the n of the last save applied from it (POST below)
  outer.api.get('/start-defaults', (c) => c.json({ ...outer.chat.newChatDefaults(), rev: outer.chat.startDefaultsRev() })); // N6-2b: rev, the count of saves
  // Body { set: { <agent>: { model?, effort? } }, onlyEmpty?: true }: only the fields named change (see setNewChatDefaults).
  // Query ?window=<id>&n=<count>, both or neither: the window's own id and its count of saves sent. A save the window gave up
  // on (no answer in 10 s) can still arrive after the one it sent next; one numbered below the last applied from that window
  // is not applied, and is answered with what is kept (stale: true), never an error. Per window, as only a window knows its
  // own send order: two windows share no clock, and between them the last save to arrive wins, which rev lets each see.
  outer.api.post('/start-defaults', async (c) => {
    const body = await outer.json(c), agents = Object.keys(outer.chat.newChatDefaults()), str = (x) => typeof x === 'string' && x.length <= 200, set = body?.set;
    const win = c.req.query('window'), n = c.req.query('n'), order = win !== undefined || n !== undefined;
    if (!body || typeof body !== 'object' || Object.keys(body).some((k) => k !== 'set' && k !== 'onlyEmpty') || (body.onlyEmpty !== undefined && body.onlyEmpty !== true)
        || (order && (!win || win.length > 80 || !/^\d{1,15}$/.test(n ?? '')))
        || !set || typeof set !== 'object' || Array.isArray(set) || !Object.keys(set).length
        || !Object.entries(set).every(([a, f]) => agents.includes(a) && f && typeof f === 'object' && Object.keys(f).length && Object.entries(f).every(([k, x]) => (k === 'model' || k === 'effort' ? str(x) : k === 'mode' && (x === '' || outer.chat.modeNames?.(a)?.includes(x)))))) return c.json({ error: 'request-refused' }, 400);
    if (order) {
      if (Number(n) < (startsOrder.get(win) ?? -1)) return c.json({ ...outer.chat.newChatDefaults(), rev: outer.chat.startDefaultsRev(), stale: true });
      startsOrder.delete(win); startsOrder.set(win, Number(n));
      // ponytail: kept in memory, one entry per window opened; a restart drops it, and with it any request still on its way.
      if (startsOrder.size > 200) startsOrder.delete(startsOrder.keys().next().value);
    }
    return c.json({ ...outer.chat.setNewChatDefaults(set, body.onlyEmpty === true), rev: outer.chat.startDefaultsRev() });
  });
  // Settings > Git: who writes commit and PR text (chat.mjs gitWriter). Body { provider, model, effort, style }, any of them: only
  // what is named changes. provider null is the chat's own agent.
  outer.api.get('/git-writer', (c) => c.json(outer.chat.gitWriter()));
  outer.api.post('/git-writer', async (c) => { const r = outer.chat.setGitWriter(await outer.json(c).catch(() => null)); return c.json(r.body ?? { error: r.error }, r.status); });
  // Settings > Git: the words the pull request view marks as personal (chat.mjs prWords). Body { words }.
  outer.api.get('/pr-words', (c) => c.json(outer.chat.prWords()));
  outer.api.post('/pr-words', async (c) => { const r = outer.chat.setPrWords(await outer.json(c).catch(() => null)); return c.json(r.body ?? { error: r.error }, r.status); });
  // What was dismissed in one pull request's view (chat.mjs prDismissed). Body { repo, number, key, on }.
  outer.api.get('/pr-dismissed', (c) => { const r = outer.chat.prDismissed({ repo: c.req.query('repo'), number: Number(c.req.query('number')) }); return c.json(r.body ?? { error: r.error }, r.status); });
  outer.api.post('/pr-dismissed', async (c) => { const r = outer.chat.setPrDismissed(await outer.json(c).catch(() => null)); return c.json(r.body ?? { error: r.error }, r.status); });
  // Settings > Notices (O197): how each kind of P9 notice reaches a parent chat, 'note' or 'message'.
  outer.api.get('/notices', (c) => c.json(outer.chat.notices()));
  // Body { set: { <kind>: 'note' | 'message' } }: only the kinds named change.
  outer.api.post('/notices', async (c) => {
    const body = await outer.json(c), kinds = Object.keys(outer.chat.notices()), set = body?.set;
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'set') || !set || typeof set !== 'object' || Array.isArray(set)
        || !Object.keys(set).length || !Object.entries(set).every(([k, x]) => kinds.includes(k) && (x === 'note' || x === 'message'))) return c.json({ error: 'bad-request' }, 400);
    return c.json(outer.chat.setNotices(set));
  });
  // Settings > Chats (O302): the hours a chat goes unused before it is archived, one of ARCHIVE_HOURS (0 never).
  // A save runs the check at once and says how many chats it archived. checks: the newest checks that archived any
  // ([{ hours, at, ids, count? }], oldest first; count: an older P9's record, which names no chats), which a window that was not open then says once each; last: the newest as
  // { hours, at, count } (or null), for a window from before checks.
  outer.api.get('/auto-archive', (c) => { const checks = outer.chat.archiveChecks(), n = checks.at(-1);
    return c.json({ hours: outer.chat.archiveAfter(), choices: ARCHIVE_HOURS, days: outer.chat.deleteAfter(), dayChoices: DELETE_DAYS, checks, last: n ? { hours: n.hours, at: n.at, count: Math.max(n.ids.length, n.count ?? 0) } : null }); });
  // The same group's "Delete archived chats after" (retention.mjs): { days }, one of DELETE_DAYS. Its save answers at once;
  // the deletes run after, in steps.
  outer.api.post('/auto-archive', async (c) => {
    const body = await outer.json(c);
    const ok = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length === 1
      && (ARCHIVE_HOURS.includes(body.hours) || DELETE_DAYS.includes(body.days));
    if (!ok) return c.json({ error: 'bad-request' }, 400);
    if ('days' in body) { const days = outer.chat.setDeleteAfter(body.days); void outer.deleteArchived(); return c.json({ hours: outer.chat.archiveAfter(), choices: ARCHIVE_HOURS, days, dayChoices: DELETE_DAYS }); }
    const hours = outer.chat.setArchiveAfter(body.hours);
    let archived = 0;
    try { archived = outer.autoArchive().length; } catch { /* saved all the same: the hourly check tries again */ }
    return c.json({ hours, choices: ARCHIVE_HOURS, days: outer.chat.deleteAfter(), dayChoices: DELETE_DAYS, archived });
  });
  // The chats from before P9 (import-run.mjs): where it stands, and { do: 'find' | 'bring' | 'remove' | 'later' } or
  // { opened: <chat> }. Finding, bringing and removing answer at once and run on; a window reads this again for the end.
  // Not offered (OFFERED): { off: true }, and nothing can be started.
  outer.api.get('/import-chats', (c) => c.json(OFFERED ? outer.chat.importRun.state(c.get('device') ?? '') : { off: true }));
  outer.api.post('/import-chats', async (c) => {
    if (!OFFERED) return c.json({ error: 'not-found' }, 404);
    const body = await outer.json(c), keys = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).join() : '';
    const approved = body?.do === 'bring' && keys.split(',').length === 2 && Object.hasOwn(body, 'tokens')
      && Array.isArray(body.tokens) && body.tokens.every((token) => typeof token === 'string');
    const r = keys === 'do' || approved ? outer.chat.importRun.act(body.do, c.get('device') ?? '', body.tokens) : keys === 'opened' && typeof body.opened === 'string' ? outer.chat.importRun.opened(body.opened) : null;
    return r ? c.json(r.body, r.status) : c.json({ error: 'bad-request' }, 400);
  });
  // Settings > Chats (#646): the minutes a running chat sits unused before it is stopped quietly, one of
  // STOP_MINUTES (0 never). A save runs the check at once and says how many it stopped.
  outer.api.get('/idle-stop', (c) => c.json({ minutes: outer.chat.stopAfter(), choices: STOP_MINUTES }));
  outer.api.post('/idle-stop', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'minutes') || !STOP_MINUTES.includes(body.minutes)) return c.json({ error: 'bad-request' }, 400);
    const minutes = outer.chat.setStopAfter(body.minutes);
    let stopped = 0;
    try { stopped = outer.idleStop().length; } catch { /* saved all the same: the next check tries again */ }
    return c.json({ minutes, choices: STOP_MINUTES, stopped });
  });
  // Settings > Chats: "Wake a chat when its PR has news" (pr-wake.mjs), on unless turned off.
  outer.api.get('/pr-wake', (c) => c.json({ on: outer.prWake.on() }));
  outer.api.post('/pr-wake', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Object.keys(body).join() !== 'on') return c.json({ error: 'bad-request' }, 400);
    const r = outer.prWake.setOn(body.on);
    return r.error ? c.json({ error: 'bad-request' }, 400) : c.json(r);
  });
  // Settings > Chats, "Memory P9 may use": { percent }, 0 for Automatic. The p9.slice file is the one record.
  outer.api.get('/memory-limit', async (c) => c.json(await describeLimit(await outer.memoryRoom())));
  outer.api.post('/memory-limit', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'percent')) return c.json({ error: 'bad-request' }, 400);
    const room = await outer.memoryRoom(), { error } = await setLimit(body.percent, room);
    return error ? c.json({ error }, error === 'bad-request' ? 400 : error === 'limit-not-applied' ? 500 : 409) : c.json(await describeLimit(room));
  });
  // The sprint routes below are the user's own, on a signed-in phone as on the desktop; no agent tool calls any of them.
  // SECURITY.md § Worker folders, "Who cleans up": one sprint's worker folders, by the store's own rules
  // (worker-folders.mjs clean). Refused while a worker the lead started is not stopped, and while the lead is in a turn or
  // has a message waiting: it may be making a worker folder, which has nothing of its own yet and would read as merged.
  // Same refusal for apply (SECURITY.md § Sprint from a folder with no remote): nothing runs while a worker or the lead is busy.
  const idle = (id) => {
    const lead = outer.chat.info(id);
    const running = outer.chat.family().filter((x) => x.parent === id && !['stopped', 'moved'].includes(x.state)).map((x) => x.title || x.id);
    if (running.length || lead?.state === 'turn' || lead?.busy) {
      return { error: 'sprint-running', running, detail: running.length ? 'Stop its workers first: ' + running.join(', ') + '.' : 'Its lead is working; wait for its turn to end.' };
    }
    return null;
  };
  outer.api.post('/sprints/:id/clean', async (c) => {
    const id = c.req.param('id'), busy = idle(id);
    if (busy) return c.json(busy, 409);
    // Close bundles: a closed sprint's Clean up (a chat of it closed it, so Close cleaned nothing) bundles as Close does.
    const result = await outer.chat.workers.clean(id, { bundle: Boolean(outer.chat.projects?.closed?.(id)) });
    return c.json(result, result.error === 'request-refused' ? 400 : result.error ? 500 : 200);
  });
  // SECURITY.md § Sprint from a folder with no remote, "Applying to your folder is a yes": the change shown, then the
  // user's yes for exactly that change.
  outer.api.get('/sprints/:id/apply', async (c) => c.json(await outer.chat.workers.preview(c.req.param('id'))));
  outer.api.get('/sprints', async (c) => c.json(await outer.chat.workers.copies()));
  outer.api.get('/sprints/:id/close', async (c) => {
    const result = await outer.chat.workers.close(c.req.param('id'));
    return c.json(result, result.error === 'request-refused' ? 400 : result.error === 'not-applied' ? 404 : 200);
  });
  outer.api.post('/sprints/:id/apply', async (c) => {
    const id = c.req.param('id'), body = await outer.json(c);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).sort().join() !== 'shown,yes' || body.yes !== true || typeof body.shown !== 'string') {
      return c.json({ error: 'request-refused' }, 400);
    }
    const busy = idle(id);
    if (busy) return c.json(busy, 409);
    const result = await outer.chat.workers.apply(id, { yes: body.yes, shown: body.shown });
    // A change that landed whose result could not be recorded is not a success: 500, and the close view reads it as unknown.
    const status = result.recordError ? 500 : !result.refused ? 200 : result.refused === 'no-owner-yes' ? 400 : result.refused === 'already-applied' || result.refused === 'changed-since-shown' ? 409 : result.refused === 'no-copy' ? 404 : 422;
    return c.json(result, status);
  });
  // SECURITY.md § Start sprint: a sprint to prepare, and the user's Start press, which is the approval record of its
  // plan. An agent's start_sprint asks the user in its chat.
  outer.api.post('/projects/:id/sprints', async (c) => outer.reply(c, await outer.chat.projects.newSprint(c.req.param('id'), await outer.json(c))));
  outer.api.post('/sprints/:id/start', async (c) => {
    const body = await outer.json(c);
    // hooks: the SHA-256 of the hooks.json the page showed (SECURITY.md § Sprint scripts); nothing else is taken.
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some((k) => k !== 'hooks') || (body.hooks !== undefined && !/^[0-9a-f]{64}$/.test(body.hooks))) return c.json({ error: 'request-refused' }, 400);
    const result = await outer.mcp.ownerStart(c.req.param('id'), undefined, body.hooks);
    const status = !result.error ? 200 : result.error === 'unknown-sprint' ? 404 : ['sprint-starting', 'scripts-changed', 'project-archived'].includes(result.error) ? 409
      : ['role-refused', 'too-many-roles', 'request-refused', 'delegate-off', 'scripts-refused', 'script-refused'].includes(result.error) ? 400 : 500;
    return c.json(result, status);
  });
  // SECURITY.md § Close sprint: the Sprint View's Close sprint button. An agent's close_sprint asks the user in its chat.
  outer.api.post('/sprints/:id/close', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return c.json({ error: 'request-refused' }, 400);
    const result = await outer.mcp.ownerClose(c.req.param('id'));
    return c.json(result, !result.error ? 200 : result.error === 'unknown-sprint' ? 404 : ['sprint-closed', 'sprint-not-started', 'sprint-starting'].includes(result.error) ? 409 : ['request-refused', 'script-refused'].includes(result.error) ? 400 : 500);
  });
  // Role: owner on a plan line: the Sprint View's click that closes the owner's own item.
  // No merge is involved and no agent tool does this — it is the owner's own call, recorded by P9.
  outer.api.post('/sprints/:id/owner-done', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'item' || typeof body.item !== 'string') return c.json({ error: 'request-refused' }, 400);
    const result = outer.mcp.ownerDone(c.req.param('id'), body.item);
    return c.json(result, !result.error ? 200 : result.error === 'unknown-sprint' ? 404 : ['sprint-not-started', 'sprint-closed'].includes(result.error) ? 409 : result.error === 'not-the-owners' ? 422 : 400);
  });
  // SECURITY.md § Sprint scripts, "The library": the user's script library and a run of one approved script. An
  // agent has the tools instead (sprint_script_save, _remove, _add, run_sprint_script).
  const scriptStatus = (r) => (!r.error ? 200 : r.error === 'unknown-sprint' || r.error === 'unknown-script' ? 404 : ['script-not-approved', 'sprint-file-changed', 'scripts-changed', 'sprint-not-started', 'too-many-scripts'].includes(r.error) ? 409 : r.error === 'not-saved' ? 500 : 400);
  // Sprint View's numbers: the answer the sprint_status tool gives an agent.
  // A closed sprint's page also gets its copy's change and the yes's digest; the tool's answer does not.
  outer.api.get('/sprints/:id/status', async (c) => { const id = c.req.param('id'), result = await outer.mcp.ownerScripts.status(id);
    if (result?.closed) result.copy = await outer.chat.workers.change(id, (result.items ?? []).map((i) => i.review?.commit)).catch(() => ({ applied: false, refused: 'copy-unreadable' }));
    return c.json(result, scriptStatus(result)); });
  outer.api.get('/sprint-scripts', (c) => c.json(outer.mcp.ownerScripts.library(c.req.query('sprint'))));
  // The owner's switch and Approve ("Scripts added after Start"): no agent tool does either.
  outer.api.post('/sprint-scripts/allow', async (c) => {
    const body = await outer.json(c), result = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).join() === 'on' ? outer.mcp.ownerScripts.allow(body.on) : { error: 'request-refused' };
    return c.json(result, scriptStatus(result));
  });
  outer.api.post('/sprints/:id/approve-scripts', async (c) => {
    const body = await outer.json(c), ok = body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).every((k) => ['hash', 'names'].includes(k))
      && (body.names === undefined || (Array.isArray(body.names) && body.names.length > 0 && body.names.every((n) => typeof n === 'string')));
    const result = ok ? outer.mcp.ownerScripts.approve(c.req.param('id'), body.hash, body.names) : { error: 'request-refused' };
    return c.json(result, scriptStatus(result));
  });
  outer.api.post('/sprint-scripts', async (c) => {
    // One of save (a row), remove (a name) or add (a library name, into a sprint); sprint: that sprint's hooks.json instead of the library.
    const body = await outer.json(c), { sprint, ...rest } = body && typeof body === 'object' && !Array.isArray(body) ? body : {}, keys = Object.keys(rest).join();
    const result = sprint !== undefined && typeof sprint !== 'string' ? { error: 'request-refused' }
      : keys === 'save' && rest.save && typeof rest.save === 'object' && !Array.isArray(rest.save) ? outer.mcp.ownerScripts.save(rest.save, sprint)
      : keys === 'remove' && typeof rest.remove === 'string' ? outer.mcp.ownerScripts.remove(rest.remove, sprint)
      : keys === 'add' && typeof rest.add === 'string' && sprint !== undefined ? outer.mcp.ownerScripts.add(rest.add, sprint) : { error: 'request-refused' };
    return c.json(result, scriptStatus(result));
  });
  outer.api.post('/sprints/:id/run-script', async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).join() !== 'name' || typeof body.name !== 'string') return c.json({ error: 'request-refused' }, 400);
    const result = await outer.mcp.ownerScripts.run(c.req.param('id'), body.name);
    return c.json(result, scriptStatus(result));
  });
  // SECURITY.md § Pause sprint: the project page's Pause and Resume, the owner's press. No body.
  for (const [verb, call] of [['pause', 'ownerPause'], ['resume', 'ownerResume']]) outer.api.post(`/sprints/:id/${verb}`, async (c) => {
    const body = await outer.json(c);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).length) return c.json({ error: 'request-refused' }, 400);
    const result = await outer.mcp[call](c.req.param('id'));
    return c.json(result, result.error ? 404 : 200);
  });
  // SECURITY.md § Standing merge: the user's standing-merge switch on Sprint Setup.
  outer.api.post('/sprints/:id/merge', async (c) => { const body = await outer.json(c);
    return outer.reply(c, !body || typeof body !== 'object' || Object.keys(body).join() !== 'on' ? { status: 400, error: 'request-refused' } : outer.chat.projects.setMerge(c.req.param('id'), body.on)); });
  // The user's Seen press on a Setup file an agent wrote.
  outer.api.post('/sprints/:id/seen', async (c) => outer.reply(c, outer.chat.projects.seen(c.req.param('id'), await outer.json(c))));
  // The project page: a project's sprint source (an address) and its own setup command (SECURITY.md § Worker folders).
  outer.api.post('/projects/:id/sprint-settings', async (c) => outer.reply(c, await outer.chat.projects.setSprintSet(c.req.param('id'), await outer.json(c))));
  return { signedIn };
}
