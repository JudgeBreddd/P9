// The setup wizard's routes (/setup*, /terminal-greeting, /telemetry-tab) on the desktop app and api. Split out of server.mjs's createListener (F9) with no change in behaviour; names that stay in createListener come in through outer.
import { parseSettings, createMission } from './mission.mjs';
import path from 'node:path';
import { agentDirs } from './limits.mjs';
import { CATALOG, COMMANDS, CLI as CLI_OF, BINARY as BIN_OF, WHY as WHY_OF } from './agents.mjs';
import os from 'node:os';
import { readdir, access, stat, mkdir, open } from 'node:fs/promises';
import { constants as fsConstants } from 'node:fs';
import { found as onPath, wizardDependencies, agentCli, latestCli, updateCli, pathless, AGENTS, adminCommand } from './deps.mjs';
import { createDirectory, createFile } from '../../packages/files/index.mjs';
import { SETTINGS } from './mission-fields.mjs';
import { ARCHIVE_HOURS } from './auto-archive.mjs';
import { DELETE_DAYS } from './retention.mjs';
import { STOP_MINUTES } from './idle-stop.mjs';
import { prefsOf } from './prefs.mjs';
import { fits, json, refused, reply, send, sendTo, takes } from './routes.mjs';
import { digest, flag, listOf, maybe, object, oneOf, text, yes } from '../desktop/route.mjs';

export function setupRoutes(outer) {
  // Made once, before these routes; what changes while P9 runs (settings, mission, remote) is read from outer each time.
  const { app, api, autoArchive, chat, deleteArchived, existing, greeting, idleStop, ledger, mcp, planFor, present, reloadSettings, replaceSettings,
    settingsFile, settingsOnDisk, telemetryTab, terminals, workspace } = outer;
  const prefs = prefsOf(ledger.db);
  // The wizard's own paths, checked as settings.json would be: only the four keys, each workspace-relative.
  const wizardPaths = (input) => {
    if (!object(input) || !Object.keys(input).every((key) => outer.WIZARD_KEYS.includes(key))) return null;
    try { return parseSettings(JSON.stringify(input)); } catch { return null; }
  };
  // Settings are per machine, not per workspace: after "Change workspace" they can name starter paths this folder lacks while
  // the folder has its own layout. What it has that the settings do not name; non-empty means Create must not lay a starter.
  // Settings that name none of Mission's three files (the first-run {}): the wizard finds and offers what is there, as with none.
  const names = (loaded) => ['primary', 'registry', 'waiting'].some((key) => loaded?.[key] !== undefined);
  const differing = async (loaded, empty) => {
    if (!names(loaded)) return empty ? {} : existing();
    if (empty || !(await planFor(loaded, false)).length) return {};
    const own = await existing();
    return Object.fromEntries(Object.entries(own).filter(([key, value]) => loaded[key] !== value));
  };
  // Whether each agent is signed in: its credentials file exists (never read). Review 670 #5: an agent P9 does not ship
  // (sign-in kind external: AGY) also needs its binary found, or setup, the chat picker and the usage meter call it ready while no chat can start.
  const signedIn = async () => Object.fromEntries(await Promise.all(CATALOG.map(async ({ id, signIn, binary }) => [id,
    await present(path.join(agentDirs(os.homedir())[signIn.dir], signIn.file)) && (signIn.kind !== 'external' || await onPath(binary))])));
  app.get('/setup', async (c) => {
    const disk = await settingsOnDisk(), empty = !(await readdir(workspace)).length;
    // A settings file (loaded or on disk) decides the paths. Without one: an empty folder gets the starter paths, any other
    // gets what it already has, filled in with the starter paths, which the wizard shows and lets the owner change.
    const loaded = outer.settings ?? disk.parsed;
    const found = (outer.settings || disk.text !== undefined || empty) && !loaded ? {} : await differing(loaded, empty);
    const query = c.req.query(), asked = Object.keys(query).length ? wizardPaths(query) : null;
    const proposed = loaded && (Object.keys(found).length || !names(loaded)) ? asked ?? { ...loaded, ...found } : outer.settings ?? disk.parsed ?? asked ?? { ...outer.STARTER_SETTINGS, ...found };
    const paths = outer.settings ?? disk.parsed ?? outer.STARTER_SETTINGS;
    return c.json({ workspace, settingsFile: settingsFile ?? null, settings: Boolean(outer.settings), settingsPresent: disk.text !== undefined,
      settingsInvalid: Boolean(disk.error), settingsError: disk.error ?? null,
      writable: await access(workspace, fsConstants.W_OK).then(() => true, () => false), workspaceEmpty: empty,
      found, conflict: Boolean(loaded && Object.keys(found).length), proposed,
      creates: disk.error ? [] : await planFor(proposed, empty), ...(Object.keys(query).length && !asked ? { pathsInvalid: true } : {}),
      // null: settings.json leaves that key out (all three are optional).
      agentsFile: paths.primary === undefined ? null : await stat(path.join(workspace, paths.primary)).then(() => true, () => false), // a file or a folder
      registryFile: paths.registry === undefined ? null : await present(path.join(workspace, paths.registry)),
      // null off Linux: only the tmux backend has a socket, and only it needs a binary installed.
      tmux: terminals.socket ? await terminals.list().then(() => true, (error) => error.message !== 'tmux-not-found') : null,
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
  app.post('/setup/starter', async (c) => {
    const body = await json(c);
    if (!object(body)) return refused(c);
    const chosen = Object.keys(body).length ? wizardPaths(body) : null;
    if (Object.keys(body).length && !chosen) return refused(c);
    if (!settingsFile) return c.json({ error: 'settings-file-unknown' }, 409);
    const disk = await settingsOnDisk();
    if (disk.error) return c.json({ error: 'settings-invalid', detail: disk.error }, 409);
    const old = disk.parsed ?? outer.settings, empty = !(await readdir(workspace)).length;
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
    const folders = async (relative) => { for (let i = 1; i < relative.length; i++) await made(createDirectory(workspace, relative.slice(0, i).join('/'))); };
    const created = [], plan = await planFor(paths, empty);
    // BL1: a file where a planned folder goes (waiting named a file) failed mid-create as ENOTDIR, a 400 request-refused.
    // Checked before anything is made, so nothing is half laid.
    for (const relative of plan) {
      const parts = relative.replace(/\/$/, '').split('/');
      for (let i = 1; i < parts.length; i++) {
        const segment = parts.slice(0, i).join('/');
        if (await stat(path.join(workspace, segment)).then((s) => !s.isDirectory(), () => false)) return c.json({ error: 'path-is-a-file', detail: segment }, 409);
      }
    }
    for (const [relative, content] of [[paths.primary, outer.STARTER_AGENTS], [paths.registry, '{"scripts":[],"apps":[],"pages":[]}\n'], [paths.waiting + '/AGENTS.md', outer.STARTER_WAITING]]) {
      if (!plan.includes(relative)) continue;
      await folders(relative.split('/'));
      if (await made(createFile(workspace, relative, content))) created.push(relative);
    }
    if (plan.includes('_ideas/') && await made(createDirectory(workspace, '_ideas'))) created.push('_ideas/');
    if (repoint) {
      await replaceSettings(disk.text, paths);
      created.push(settingsFile);
    } else if (disk.text === undefined) {
      await mkdir(path.dirname(settingsFile), { recursive: true, mode: 0o700 });
      const file = await open(settingsFile, 'wx', 0o600).catch((error) => { if (error.code === 'EEXIST') return null; throw error; });
      if (!file) return c.json({ error: 'settings-changed' }, 409); // written by someone else meanwhile: Retry re-reads it
      try { await file.writeFile(JSON.stringify(paths, null, 2) + '\n'); await file.sync(); } finally { await file.close(); }
      created.push(settingsFile);
    }
    if (!outer.settings) {
      outer.settings = disk.parsed ?? paths;
      outer.settingsInvalid = false;
      outer.server.mission = outer.mission = createMission({ workspace, recovery: outer.recovery, settings: outer.settings, instance: outer.instance, lifecycle: outer.lifecycle, allowed: outer.allowed, drafts: outer.drafts, lastRuns: outer.lastRuns, loose: outer.loose });
    }
    return c.json({ created, settings: true }, 201);
  });
  // ST1/ST2: Settings → Mission Control files edits the loaded settings.json; the phone too since c18 (row 66), unlike the rest of /setup. The body
  // names only settings.json keys (null removes one); the result is checked by parseSettings, the same rules as at start, so
  // this route has none of its own. Notes folders keep their read-time refusals (home, workspace, recovery).
  // ponytail: read-change-write with no lock; the one caller saves one row at a time.
  api.get('/setup/settings', async (c) => {
    const disk = await settingsOnDisk();
    // remoteOrigin: this daemon's own phone address (address.mjs, or --remote-origin), for "Continue on phone"; absent with remote logins off.
    return c.json({ settings: disk.parsed ?? null, error: disk.error ?? null, ...(outer.remote && !c.get('device') ? { remoteOrigin: outer.remote.origin } : {}) });
  });
  api.post('/setup/settings', async (c) => {
    const body = await json(c);
    if (!object(body) || !Object.keys(body).length || !Object.keys(body).every((key) => Object.hasOwn(SETTINGS, key))) return refused(c);
    if (!settingsFile) return c.json({ error: 'settings-file-unknown' }, 409);
    // One save at a time: each reads the file the one before it wrote, so quick saves of different keys all land.
    const turn = outer.settingsSaves.then(async () => {
      await reloadSettings();
      const disk = await settingsOnDisk();
      if (disk.error) return c.json({ error: 'settings-invalid', detail: disk.error }, 409);
      if (!disk.parsed || !outer.settings) return c.json({ error: 'settings-missing' }, 409);
      const next = { ...disk.parsed };
      for (const [key, value] of Object.entries(body)) { if (value === null) delete next[key]; else next[key] = value; }
      let parsed;
      try { parsed = parseSettings(JSON.stringify(next)); } catch (error) { return c.json({ error: 'settings-refused', detail: error.detail ?? error.message }, 400); }
      await replaceSettings(disk.text, parsed);
      return c.json({ settings: parsed });
    });
    outer.settingsSaves = turn.then(() => {}, () => {});
    return turn;
  });
  // Wizard sign-in (threat model row 31), desktop only: main is the only caller, and opens the URL only after its origin check.
  app.get('/setup/login', (c) => reply(c, chat.login.state()));
  app.post('/setup/login', send(chat.login.start));
  app.post('/setup/login/code', send(chat.login.code));
  app.post('/setup/login/stop', send(chat.login.stop));
  // D7/D8 (threat model row 53): an agent's official install or sign-in command, typed into a new P9 terminal and never run:
  // the owner reads it and presses Enter, and the terminal shows its output. The command comes from this table only; the
  // credentials the CLI saves stay in its own folder and never pass through P9.
  const typed = async (c, command) => {
    const made = await terminals.create({}, { cwd: workspace, typed: command });
    return reply(c, made.terminal ? { status: 201, terminal: made.terminal, command } : { ...made, command });
  };
  app.post('/setup/agent-terminal', takes({ agent: text, action: text }, (c, { agent, action }) => {
    const commands = Object.hasOwn(COMMANDS, agent) ? COMMANDS[agent] : {};
    return Object.hasOwn(commands, action) ? typed(c, commands[action]) : refused(c);
  }));
  // CAT-1d: the body names catalog agents only, each true or false, at least one true. Review 670 #3: an agent left out is
  // false, so a desktop or wizard that knows fewer agents (an older one) still installs.
  const picked = (body) => object(body) && Object.keys(body).every((agent) => AGENTS.includes(agent)) && Object.values(body).every(flag) && AGENTS.some((agent) => body[agent]);
  // An older desktop asks a slim remote to download its agents here; P9 downloads none now (each chat runs the computer's
  // own Claude Code or Codex), so the answer is that nothing needed fetching, not a 404 it would show as a failed download.
  app.post('/setup/agents-fetch', (c) => reply(c, { status: 200, fetched: [] }));
  // The wizard's Continue for the agents the user picked, one boolean per catalog agent: each picked agent's own
  // program must be installed (and, for Claude and Codex, new enough). P9 installs none; a missing or old one is named with
  // its official install or update command (deps.mjs agentCli), which the user runs.
  app.post('/setup/agents', async (c) => {
    const body = await json(c);
    if (!picked(body)) return refused(c);
    const checks = await Promise.all(AGENTS.filter((agent) => body[agent]).map(async (agent) => [agent,
      CLI_OF[agent] ? await agentCli(agent) : await onPath(BIN_OF[agent]) ? {} : { error: 'not-installed', message: WHY_OF[agent] }]));
    const missing = checks.filter(([, check]) => check.error);
    if (missing.length) return reply(c, { status: 409, error: 'agents-not-installed', detail: missing.map(([, check]) => check.message).join(' ') });
    return reply(c, { status: 200, installed: checks.map(([agent]) => agent) });
  });
  // The Updates popover and p9 doctor: each agent program P9 runs (Claude Code, Codex), its version here, the newest on npm,
  // and its official install and update commands. Update runs the program's own update command (one at a time per agent)
  // and answers the version it reads afterwards. On api, so the phone has them too (unlike the rest of /setup; SECURITY.md).
  // The phone gets no file paths (as /setup/settings): its messages drop " at <path>" and an update's output is left out.
  // ?latest=0 (the sidebar arrow, read on every page load): npm is not asked and latest is null.
  const program = async (agent, phone, ask) => {
    const [cli, latest] = await Promise.all([agentCli(agent), ask ? latestCli(agent) : null]);
    return { id: agent, name: CATALOG.find((a) => a.id === agent).name, version: cli.version ?? null, latest, error: cli.error ?? null, message: phone ? pathless(cli) : cli.message ?? null,
      install: process.platform === 'win32' ? CLI_OF[agent].installWindows : CLI_OF[agent].install, update: CLI_OF[agent].update };
  };
  api.get('/setup/programs', async (c) => reply(c, { status: 200, programs: await Promise.all(AGENTS.filter((agent) => CLI_OF[agent]).map((agent) => program(agent, !!c.get('device'), c.req.query('latest') !== '0'))) }));
  const updating = new Set();
  api.post('/setup/programs/update', takes({ agent: (id) => Object.hasOwn(CLI_OF, id) && !!CLI_OF[id] }, async (c, { agent }) => {
    if (updating.has(agent)) return reply(c, { status: 409, error: 'update-running' });
    updating.add(agent);
    try {
      const done = await updateCli(agent);
      const phone = !!c.get('device'), program_ = await program(agent, phone, true);
      if (done.error === 'not-installed' || done.error === 'no-version') return reply(c, { status: 409, error: 'agent-not-installed', detail: phone ? pathless(done) : done.message });
      const { path: _, ...answer } = done;
      return reply(c, { status: 200, ...answer, message: phone ? pathless(done) : done.message ?? null, ...(phone ? { output: undefined } : {}), program: program_ });
    } finally { updating.delete(agent); }
  }));
  // Item 15 (threat model row 61): a system package P9 cannot carry, installed with the admin password. The command comes
  // from deps.mjs's table for a dependency that is missing now, typed into a new P9 terminal and never run: the owner reads
  // the reason first (the wizard's screen), then the command, and presses Enter; sudo asks for the password there.
  app.post('/setup/admin-terminal', takes({ id: text }, async (c, { id }) => {
    const command = await adminCommand(id);
    return command ? typed(c, command) : reply(c, { status: 409, error: 'nothing-to-install' });
  }));
  // { show: boolean }, for terminals made from then on (a running shell keeps what it printed).
  const shows = (key, shown) => {
    api.get('/' + key, (c) => c.json({ show: shown() }));
    api.post('/' + key, takes({ show: flag }, (c, { show }) => { prefs.set(key, show ? 'on' : 'off'); return c.json({ show: shown() }); }));
  };
  shows('terminal-greeting', greeting);
  // Settings > General: { show: boolean }, whether the Usage window and the phone's Usage screen have the
  // Tokens and Cost tabs (A3). Recording is not touched.
  shows('telemetry-tab', telemetryTab);
  // Chat settings, Who may start workers, on the desktop and a paired phone.
  api.get('/delegation', (c) => c.json(chat.delegation()));
  // An older window's save still sends max, workers and setup: taken, and only start is kept (no rows are read).
  const any = () => true;
  api.post('/delegation', takes({ start: oneOf('off', 'ask', 'agent'), max: any, workers: any, setup: any }, (c, { start }) => c.json(chat.setDelegation({ start }))));
  // Settings > New chats start in (O133): each agent's Default model and Default effort; O137: and Default mode
  // ('' clears it; else one of that agent's own mode names), which a worker started under Unrestricted starts in.
  const startsOrder = new Map(); // window id -> the n of the last save applied from it (POST below)
  api.get('/start-defaults', (c) => c.json({ ...chat.newChatDefaults(), rev: chat.startDefaultsRev() })); // N6-2b: rev, the count of saves
  // Body { set: { <agent>: { model?, effort? } }, onlyEmpty?: true }: only the fields named change (see setNewChatDefaults).
  // Query ?window=<id>&n=<count>, both or neither: the window's own id and its count of saves sent. A save the window gave up
  // on (no answer in 10 s) can still arrive after the one it sent next; one numbered below the last applied from that window
  // is not applied, and is answered with what is kept (stale: true), never an error. Per window, as only a window knows its
  // own send order: two windows share no clock, and between them the last save to arrive wins, which rev lets each see.
  api.post('/start-defaults', async (c) => {
    const body = await json(c), agents = Object.keys(chat.newChatDefaults()), str = (x) => typeof x === 'string' && x.length <= 200, set = body?.set;
    const win = c.req.query('window'), n = c.req.query('n'), order = win !== undefined || n !== undefined;
    if (!fits(body, { set: object, onlyEmpty: maybe(yes) }) || (order && (!win || win.length > 80 || !/^\d{1,15}$/.test(n ?? '')))
        || !Object.keys(set).length
        || !Object.entries(set).every(([a, f]) => agents.includes(a) && f && typeof f === 'object' && Object.keys(f).length && Object.entries(f).every(([k, x]) => (k === 'model' || k === 'effort' ? str(x) : k === 'mode' && (x === '' || chat.modeNames?.(a)?.includes(x)))))) return refused(c);
    if (order) {
      if (Number(n) < (startsOrder.get(win) ?? -1)) return c.json({ ...chat.newChatDefaults(), rev: chat.startDefaultsRev(), stale: true });
      startsOrder.delete(win); startsOrder.set(win, Number(n));
      // ponytail: kept in memory, one entry per window opened; a restart drops it, and with it any request still on its way.
      if (startsOrder.size > 200) startsOrder.delete(startsOrder.keys().next().value);
    }
    return c.json({ ...chat.setNewChatDefaults(set, body.onlyEmpty === true), rev: chat.startDefaultsRev() });
  });
  // Settings > Git: who writes commit and PR text (chat.mjs gitWriter). Body { provider, model, effort, style }, any of them: only
  // what is named changes. provider null is the chat's own agent.
  api.get('/git-writer', (c) => c.json(chat.gitWriter()));
  api.post('/git-writer', async (c) => { const r = chat.setGitWriter(await json(c).catch(() => null)); return c.json(r.body ?? { error: r.error }, r.status); });
  // Settings > Notices (O197): how each kind of P9 notice reaches a parent chat, 'note' or 'message'.
  api.get('/notices', (c) => c.json(chat.notices()));
  // Body { set: { <kind>: 'note' | 'message' } }: only the kinds named change.
  api.post('/notices', async (c) => {
    const body = await json(c), kinds = Object.keys(chat.notices()), set = body?.set;
    if (!fits(body, { set: object }) || !Object.keys(set).length || !Object.entries(set).every(([k, x]) => kinds.includes(k) && (x === 'note' || x === 'message'))) return refused(c, 'bad-request');
    return c.json(chat.setNotices(set));
  });
  // Settings > Chats (O302): the hours a chat goes unused before it is archived, one of ARCHIVE_HOURS (0 never).
  // A save runs the check at once and says how many chats it archived. checks: the newest checks that archived any
  // ([{ hours, at, ids, count? }], oldest first; count: an older P9's record, which names no chats), which a window that was not open then says once each; last: the newest as
  // { hours, at, count } (or null), for a window from before checks.
  api.get('/auto-archive', (c) => { const checks = chat.archiveChecks(), n = checks.at(-1);
    return c.json({ hours: chat.archiveAfter(), choices: ARCHIVE_HOURS, days: chat.deleteAfter(), dayChoices: DELETE_DAYS, checks, last: n ? { hours: n.hours, at: n.at, count: Math.max(n.ids.length, n.count ?? 0) } : null }); });
  // The same group's "Delete archived chats after" (retention.mjs): { days }, one of DELETE_DAYS. Its save answers at once;
  // the deletes run after, in steps.
  api.post('/auto-archive', async (c) => {
    const body = await json(c);
    if (!fits(body, { hours: oneOf(...ARCHIVE_HOURS) }) && !fits(body, { days: oneOf(...DELETE_DAYS) })) return refused(c, 'bad-request');
    if ('days' in body) { const days = chat.setDeleteAfter(body.days); void deleteArchived(); return c.json({ hours: chat.archiveAfter(), choices: ARCHIVE_HOURS, days, dayChoices: DELETE_DAYS }); }
    const hours = chat.setArchiveAfter(body.hours);
    let archived = 0;
    try { archived = autoArchive().length; } catch { /* saved all the same: the hourly check tries again */ }
    return c.json({ hours, choices: ARCHIVE_HOURS, days: chat.deleteAfter(), dayChoices: DELETE_DAYS, archived });
  });
  // Settings > Chats (#646): the minutes a running chat sits unused before it is stopped quietly, one of
  // STOP_MINUTES (0 never). A save runs the check at once and says how many it stopped.
  api.get('/idle-stop', (c) => c.json({ minutes: chat.stopAfter(), choices: STOP_MINUTES }));
  api.post('/idle-stop', async (c) => {
    const body = await json(c);
    if (!fits(body, { minutes: oneOf(...STOP_MINUTES) })) return refused(c, 'bad-request');
    const minutes = chat.setStopAfter(body.minutes);
    let stopped = 0;
    try { stopped = idleStop().length; } catch { /* saved all the same: the next check tries again */ }
    return c.json({ minutes, choices: STOP_MINUTES, stopped });
  });
  // Desktop only (SECURITY.md § Worker folders, "Who cleans up"): one sprint's worker folders, by the store's own rules
  // (worker-folders.mjs clean). Refused while a worker the lead started is not stopped, and while the lead is in a turn or
  // has a message waiting: it may be making a worker folder, which has nothing of its own yet and would read as merged.
  // Same refusal for apply (SECURITY.md § Sprint from a folder with no remote): nothing runs while a worker or the lead is busy.
  const idle = (id) => {
    const lead = chat.info(id);
    const running = chat.family().filter((x) => x.parent === id && !['stopped', 'moved'].includes(x.state)).map((x) => x.title || x.id);
    if (running.length || lead?.state === 'turn' || lead?.busy) {
      return { error: 'sprint-running', running, detail: running.length ? 'Stop its workers first: ' + running.join(', ') + '.' : 'Its lead is working; wait for its turn to end.' };
    }
    return null;
  };
  app.post('/sprints/:id/clean', async (c) => {
    const id = c.req.param('id'), busy = idle(id);
    if (busy) return c.json(busy, 409);
    // Close bundles: a closed sprint's Clean up (a chat of it closed it, so Close cleaned nothing) bundles as Close does.
    const result = await chat.workers.clean(id, { bundle: Boolean(chat.projects?.closed?.(id)) });
    return c.json(result, result.error === 'request-refused' ? 400 : result.error ? 500 : 200);
  });
  // Desktop only (SECURITY.md § Sprint from a folder with no remote, "Applying to your folder is a yes"): the change the
  // owner is shown, then the owner's yes for exactly that change. Not on the phone routes, and no agent tool calls these.
  app.get('/sprints/:id/apply', async (c) => c.json(await chat.workers.preview(c.req.param('id'))));
  app.get('/sprints', async (c) => c.json(await chat.workers.copies()));
  app.get('/sprints/:id/close', async (c) => {
    const result = await chat.workers.close(c.req.param('id'));
    return c.json(result, result.error === 'request-refused' ? 400 : result.error === 'not-applied' ? 404 : 200);
  });
  app.post('/sprints/:id/apply', takes({ yes, shown: text }, async (c, body) => {
    const id = c.req.param('id'), busy = idle(id);
    if (busy) return c.json(busy, 409);
    const result = await chat.workers.apply(id, body);
    // A change that landed whose result could not be recorded is not a success: 500, and the close view reads it as unknown.
    const status = result.recordError ? 500 : !result.refused ? 200 : result.refused === 'no-owner-yes' ? 400 : result.refused === 'already-applied' || result.refused === 'changed-since-shown' ? 409 : result.refused === 'no-copy' ? 404 : 422;
    return c.json(result, status);
  }));
  // Desktop only (SECURITY.md § Start sprint): a sprint to prepare, and the owner's Start press, which is the approval
  // record of its plan. No phone route and no agent reaches these; an agent's start_sprint asks the user in its chat.
  app.post('/projects/:id/sprints', sendTo(chat.projects.newSprint));
  // A sprint call's answer: its error's status by name, or other for one with no name here.
  const answered = (c, result, statuses, other) => c.json(result, !result.error ? 200 : result.error === 'unknown-sprint' ? 404
    : Number(Object.keys(statuses).find((status) => statuses[status].includes(result.error)) ?? other));
  // hooks: the SHA-256 of the hooks.json the page showed (SECURITY.md § Sprint scripts); nothing else is taken.
  app.post('/sprints/:id/start', takes({ hooks: maybe(digest) }, async (c, { hooks }) => answered(c, await mcp.ownerStart(c.req.param('id'), undefined, hooks), {
    409: ['sprint-starting', 'scripts-changed', 'project-archived'],
    400: ['role-refused', 'too-many-roles', 'request-refused', 'delegate-off', 'scripts-refused', 'script-refused'] }, 500)));
  // Desktop only (SECURITY.md § Close sprint): the Sprint View's Close sprint button, the owner's press. An agent's
  // close_sprint asks the user in its chat. No phone route.
  app.post('/sprints/:id/close', takes({}, async (c) => answered(c, await mcp.ownerClose(c.req.param('id')), {
    409: ['sprint-closed', 'sprint-not-started', 'sprint-starting'], 400: ['request-refused', 'script-refused'] }, 500)));
  // Desktop only (O164 part (3), Role: owner on a v line): the Sprint View's click that closes the owner's own item.
  // No merge is involved and no agent tool does this — it is the owner's own call, recorded by P9.
  app.post('/sprints/:id/owner-done', takes({ item: text }, (c, { item }) => answered(c, mcp.ownerDone(c.req.param('id'), item), {
    409: ['sprint-not-started', 'sprint-closed'], 422: ['not-the-owners'] }, 400)));
  // Desktop only (SECURITY.md § Sprint scripts, "The library"): the owner's script library and a run of one approved
  // script. No phone route. An agent has the tools instead (sprint_script_save, _remove, _add, run_sprint_script).
  const scripted = (c, result) => answered(c, result, { 404: ['unknown-script'], 500: ['not-saved'],
    409: ['script-not-approved', 'sprint-file-changed', 'scripts-changed', 'sprint-not-started', 'too-many-scripts'] }, 400);
  // Sprint View's numbers, desktop only: the answer the sprint_status tool gives an agent.
  // A closed sprint's page also gets its copy's change and the yes's digest; the tool's answer does not.
  app.get('/sprints/:id/status', async (c) => { const id = c.req.param('id'), result = await mcp.ownerScripts.status(id);
    if (result?.closed) result.copy = await chat.workers.change(id, (result.items ?? []).map((i) => i.review?.commit)).catch(() => ({ applied: false, refused: 'copy-unreadable' }));
    return scripted(c, result); });
  app.get('/sprint-scripts', (c) => c.json(mcp.ownerScripts.library(c.req.query('sprint'))));
  // The owner's switch and Approve (S20, "Scripts added after Start"): desktop only, and no agent tool does either.
  app.post('/sprint-scripts/allow', async (c) => {
    const body = await json(c);
    return scripted(c, fits(body, { on: () => true }) && 'on' in body ? mcp.ownerScripts.allow(body.on) : { error: 'request-refused' });
  });
  app.post('/sprints/:id/approve-scripts', takes({ hash: () => true, names: maybe((names) => listOf(text)(names) && names.length > 0) },
    (c, { hash, names }) => scripted(c, mcp.ownerScripts.approve(c.req.param('id'), hash, names))));
  app.post('/sprint-scripts', async (c) => {
    // One of save (a row), remove (a name) or add (a library name, into a sprint); sprint: that sprint's hooks.json instead of the library.
    const body = await json(c), { save, remove, add, sprint } = object(body) ? body : {}, scripts = mcp.ownerScripts, into = { sprint: maybe(text) };
    return scripted(c, fits(body, { save: object, ...into }) ? scripts.save(save, sprint) : fits(body, { remove: text, ...into }) ? scripts.remove(remove, sprint)
      : fits(body, { add: text, sprint: text }) ? scripts.add(add, sprint) : { error: 'request-refused' });
  });
  app.post('/sprints/:id/run-script', takes({ name: text }, async (c, { name }) => scripted(c, await mcp.ownerScripts.run(c.req.param('id'), name))));
  // Desktop only (SECURITY.md § Pause sprint): the project page's Pause and Resume, the owner's press. No body.
  for (const [verb, call] of [['pause', 'ownerPause'], ['resume', 'ownerResume']]) app.post(`/sprints/:id/${verb}`, takes({}, async (c) => {
    const result = await mcp[call](c.req.param('id'));
    return c.json(result, result.error ? 404 : 200);
  }));
  // Desktop only (SECURITY.md § Standing merge): the owner's standing-merge switch on Sprint Setup. No phone route and no
  // agent tool sets it.
  app.post('/sprints/:id/merge', takes({ on: () => true }, async (c, { on }) => reply(c, await chat.projects.setMerge(c.req.param('id'), on))));
  // Desktop only, the project page: a project's sprint source (an address) and its own setup command. Never on the
  // routes the phone reaches, and no agent tool calls it (SECURITY.md § Worker folders).
  // Desktop only (H2): the owner's Seen press on a Setup file an agent wrote. No phone route and no agent tool does it.
  app.post('/sprints/:id/seen', sendTo(chat.projects.seen));
  app.post('/projects/:id/sprint-settings', sendTo(chat.projects.setSprintSet));
  return { signedIn };
}
