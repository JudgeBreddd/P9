// The setup wizard's routes, the settings kept in P9's own store, and a sprint's buttons. What they share with server.mjs comes in through outer.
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
import { describeLimit, setLimit } from './memory-limit.mjs';
import { call, fits, id, json, refused, reply, send, sendTo, soft, takes } from './routes.mjs';
import { digest, flag, listOf, maybe, object, oneOf, text, upTo, yes } from '../desktop/route.mjs';

const any = () => true;
const isEmpty = (value) => !Object.keys(value).length;
// An object with at least one entry, every one passing check(key, value).
const each = (check) => (value) => object(value) && !isEmpty(value) && Object.entries(value).every(([key, one]) => check(key, one));
// The folders above a planned path, outermost first.
const parents = (relative) => relative.replace(/\/$/, '').split('/').slice(0, -1).map((_, i, all) => all.slice(0, i + 1).join('/'));
const made = (promise) => promise.then(() => true, (error) => { if (error.code === 'EEXIST') return false; throw error; });
// The status a table { status: [names] } gives a name, or other for one it does not have.
const statusOf = (name, statuses, other) => Number(Object.keys(statuses).find((status) => statuses[status].includes(name)) ?? other);
const answered = (c, result, statuses, other) => c.json(result, result.error ? statusOf(result.error, { 404: ['unknown-sprint'], ...statuses }, other) : 200);

export function setupRoutes(outer) {
  // Made once, before these routes; what changes while P9 runs (settings, mission, remote) is read from outer each time.
  const { app, api, autoArchive, chat, deleteArchived, existing, greeting, idleStop, mcp, memoryRoom, planFor, prefs, present, reloadSettings, replaceSettings,
    settingsFile, settingsOnDisk, telemetryTab, terminals, workspace } = outer;
  // The wizard's own paths, checked as settings.json would be: only the four keys, each workspace-relative.
  const wizardPaths = (input) => {
    if (!object(input) || !Object.keys(input).every((key) => outer.WIZARD_KEYS.includes(key))) return null;
    try { return parseSettings(JSON.stringify(input)); } catch { return null; }
  };
  // Settings that name none of Mission's three files (the first-run {}): the wizard finds and offers what is there, as with none.
  const names = (loaded) => ['primary', 'registry', 'waiting'].some((key) => loaded?.[key] !== undefined);
  // Settings are per machine, not per workspace: after "Change workspace" they can name starter paths this folder lacks while
  // the folder has its own layout. What it has that the settings do not name; non-empty means Create must not lay a starter.
  const differing = async (loaded, empty) => {
    if (!names(loaded)) return empty ? {} : existing();
    if (empty || !(await planFor(loaded, false)).length) return {};
    return Object.fromEntries(Object.entries(await existing()).filter(([key, value]) => loaded[key] !== value));
  };
  // Whether each agent is signed in: its credentials file exists (never read). An agent P9 does not ship (sign-in kind external)
  // also needs its program found, or setup, the chat picker and the usage meter call it ready while no chat can start.
  const signedIn = async () => Object.fromEntries(await Promise.all(CATALOG.map(async ({ id: agent, signIn, binary }) => [agent,
    await present(path.join(agentDirs(os.homedir())[signIn.dir], signIn.file)) && (signIn.kind !== 'external' || await onPath(binary))])));
  app.get('/setup', async (c) => {
    const disk = await settingsOnDisk(), empty = !(await readdir(workspace)).length, wanted = c.req.query();
    // A settings file (loaded or on disk) decides the paths. Without one: an empty folder gets the starter paths, any other
    // gets what it already has, filled in with the starter paths, which the wizard shows and lets the owner change.
    const loaded = outer.settings ?? disk.parsed, paths = loaded ?? outer.STARTER_SETTINGS;
    const found = !loaded && disk.text !== undefined ? {} : await differing(loaded, empty);
    const asked = isEmpty(wanted) ? null : wizardPaths(wanted);
    const proposed = loaded && names(loaded) && isEmpty(found) ? loaded : asked ?? { ...paths, ...found };
    return c.json({ workspace, settingsFile: settingsFile ?? null, settings: Boolean(outer.settings), settingsPresent: disk.text !== undefined,
      settingsInvalid: Boolean(disk.error), settingsError: disk.error ?? null,
      writable: await access(workspace, fsConstants.W_OK).then(() => true, () => false), workspaceEmpty: empty,
      found, conflict: Boolean(loaded && !isEmpty(found)), proposed,
      creates: disk.error ? [] : await planFor(proposed, empty), ...(!isEmpty(wanted) && !asked ? { pathsInvalid: true } : {}),
      // null: settings.json leaves that key out (all three are optional).
      agentsFile: paths.primary === undefined ? null : await stat(path.join(workspace, paths.primary)).then(() => true, () => false), // a file or a folder
      registryFile: paths.registry === undefined ? null : await present(path.join(workspace, paths.registry)),
      // null off Linux: only the tmux backend has a socket, and only it needs a binary installed.
      tmux: terminals.socket ? await terminals.list().then(() => true, (error) => error.message !== 'tmux-not-found') : null,
      ...await signedIn(),
      // Each agent's own CLI, which its chats, a terminal and Hand off all run.
      claudeCli: await onPath('claude'), codexCli: await onPath('codex'), agyCli: await onPath('agy'),
      dependencies: await wizardDependencies() });
  });
  // "Create my starter files": create-only, so an existing file or folder counts as done and is never replaced. An invalid
  // settings file is never touched; the wizard shows its error. The new settings load live: with no settings every Mission
  // route answered 503, so no run exists to lose here. The body is {} (the settings file's paths, or the starter paths in an
  // empty folder) or the wizard's chosen paths, which a folder with things in it always needs: starter paths never land there unshown.
  app.post('/setup/starter', async (c) => {
    const body = await json(c);
    if (!object(body)) return refused(c);
    const chosen = isEmpty(body) ? null : wizardPaths(body);
    if (!isEmpty(body) && !chosen) return refused(c);
    if (!settingsFile) return refused(c, 'settings-file-unknown', 409);
    const disk = await settingsOnDisk();
    if (disk.error) return c.json({ error: 'settings-invalid', detail: disk.error }, 409);
    const old = disk.parsed ?? outer.settings, empty = !(await readdir(workspace)).length;
    // Settings are replaced only when the owner confirms other paths for a folder whose own layout they do not name.
    const repoint = Boolean(chosen && old);
    if (repoint && names(old) && isEmpty(await differing(old, empty))) return refused(c, 'settings-exist', 409);
    if (!chosen && !outer.settings && disk.text === undefined && !empty) return refused(c, 'paths-required', 409);
    // The wizard's keys are the chosen ones; every other key of the old file (space, notes_roots, server_host ...) carries over.
    const paths = repoint ? parseSettings(JSON.stringify({ ...Object.fromEntries(Object.entries(old).filter(([key]) => !outer.WIZARD_KEYS.includes(key))), ...chosen }))
      : outer.settings ?? disk.parsed ?? chosen ?? outer.STARTER_SETTINGS;
    // The settings name starter paths this folder lacks, and it has its own: nothing is laid beside them unshown.
    if (!repoint && old && !isEmpty(await differing(paths, empty))) return refused(c, 'layout-differs', 409);
    const created = [], plan = await planFor(paths, empty);
    // A file where a planned folder goes is refused before anything is made, so nothing is half laid.
    for (const folder of plan.flatMap(parents)) {
      if (await stat(path.join(workspace, folder)).then((s) => !s.isDirectory(), () => false)) return c.json({ error: 'path-is-a-file', detail: folder }, 409);
    }
    for (const [relative, content] of [[paths.primary, outer.STARTER_AGENTS], [paths.registry, '{"scripts":[],"apps":[],"pages":[]}\n'], [paths.waiting + '/AGENTS.md', outer.STARTER_WAITING]]) {
      if (!plan.includes(relative)) continue;
      for (const folder of parents(relative)) await made(createDirectory(workspace, folder));
      if (await made(createFile(workspace, relative, content))) created.push(relative);
    }
    if (plan.includes('_ideas/') && await made(createDirectory(workspace, '_ideas'))) created.push('_ideas/');
    if (repoint) {
      await replaceSettings(disk.text, paths);
      created.push(settingsFile);
    } else if (disk.text === undefined) {
      await mkdir(path.dirname(settingsFile), { recursive: true, mode: 0o700 });
      const file = await open(settingsFile, 'wx', 0o600).catch((error) => { if (error.code === 'EEXIST') return null; throw error; });
      if (!file) return refused(c, 'settings-changed', 409); // written by someone else meanwhile: Retry re-reads it
      try { await file.writeFile(JSON.stringify(paths, null, 2) + '\n'); await file.sync(); } finally { await file.close(); }
      created.push(settingsFile);
    }
    if (!outer.settings) {
      outer.settings = disk.parsed ?? paths;
      outer.settingsInvalid = false;
      const { recovery, settings, instance, lifecycle, allowed, drafts, lastRuns, loose } = outer;
      outer.server.mission = outer.mission = createMission({ workspace, recovery, settings, instance, lifecycle, allowed, drafts, lastRuns, loose });
    }
    return c.json({ created, settings: true }, 201);
  });
  // Settings, Mission Control files, on the desktop and the phone: edits the loaded settings.json. The body names only its keys
  // (null removes one); the result is checked by parseSettings, the same rules as at start, so this route has none of its own.
  api.get('/setup/settings', async (c) => {
    const disk = await settingsOnDisk();
    // remoteOrigin: this daemon's own phone address, for "Continue on phone"; absent with remote logins off.
    return c.json({ settings: disk.parsed ?? null, error: disk.error ?? null, ...(outer.remote && !c.get('device') ? { remoteOrigin: outer.remote.origin } : {}) });
  });
  api.post('/setup/settings', async (c) => {
    const body = await json(c);
    if (!each((key) => Object.hasOwn(SETTINGS, key))(body)) return refused(c);
    if (!settingsFile) return refused(c, 'settings-file-unknown', 409);
    // One save at a time: each reads the file the one before it wrote, so quick saves of different keys all land.
    return outer.inTurn(async () => {
      await reloadSettings();
      const disk = await settingsOnDisk();
      if (disk.error) return c.json({ error: 'settings-invalid', detail: disk.error }, 409);
      if (!disk.parsed || !outer.settings) return refused(c, 'settings-missing', 409);
      const next = Object.fromEntries(Object.entries({ ...disk.parsed, ...body }).filter(([key, value]) => value !== null || !Object.hasOwn(body, key)));
      let settings;
      try { settings = parseSettings(JSON.stringify(next)); } catch (error) { return c.json({ error: 'settings-refused', detail: error.detail ?? error.message }, 400); }
      await replaceSettings(disk.text, settings);
      return c.json({ settings });
    });
  });
  // Wizard sign-in, desktop only: main is the only caller, and opens the URL only after its origin check.
  app.get('/setup/login', call(() => chat.login.state()));
  for (const [route, step] of [['', 'start'], ['/code', 'code'], ['/stop', 'stop']]) app.post('/setup/login' + route, send((body) => chat.login[step](body)));
  // An agent's official install or sign-in command, typed into a new P9 terminal and never run: the owner reads it and presses
  // Enter, and the terminal shows its output. The command comes from this table only; the credentials the CLI saves stay in its
  // own folder and never pass through P9.
  const typed = async (c, command) => {
    const { terminal, ...rest } = await terminals.create({}, { cwd: workspace, typed: command });
    return reply(c, terminal ? { status: 201, terminal, command } : { ...rest, command });
  };
  app.post('/setup/agent-terminal', takes({ agent: text, action: text }, (c, { agent, action }) => {
    const commands = Object.hasOwn(COMMANDS, agent) ? COMMANDS[agent] : {};
    return Object.hasOwn(commands, action) ? typed(c, commands[action]) : refused(c);
  }));
  // An older desktop asks a slim remote to download its agents here; P9 downloads none now (each chat runs the computer's
  // own Claude Code or Codex), so the answer is that nothing needed fetching, not a 404 it would show as a failed download.
  app.post('/setup/agents-fetch', call(() => ({ status: 200, fetched: [] })));
  // The wizard's Continue for the agents the user picked, at least one, each named true or false; one left out is false, so a
  // window that knows fewer agents still installs. Each picked agent's own program must be installed (and, for Claude and
  // Codex, new enough). P9 installs none; a missing or old one is named with its official command, which the user runs.
  app.post('/setup/agents', async (c) => {
    const body = await json(c);
    if (!each((agent, on) => AGENTS.includes(agent) && flag(on))(body) || !Object.values(body).includes(true)) return refused(c);
    const checks = await Promise.all(AGENTS.filter((agent) => body[agent]).map(async (agent) => [agent,
      CLI_OF[agent] ? await agentCli(agent) : await onPath(BIN_OF[agent]) ? {} : { error: 'not-installed', message: WHY_OF[agent] }]));
    const missing = checks.filter(([, check]) => check.error);
    if (missing.length) return c.json({ error: 'agents-not-installed', detail: missing.map(([, check]) => check.message).join(' ') }, 409);
    return c.json({ installed: checks.map(([agent]) => agent) });
  });
  // The Updates popover and p9 doctor, on the phone too: each agent program P9 runs, its version here, the newest on npm, and
  // its official install and update commands. Update runs the program's own update command (one at a time per agent) and
  // answers the version it reads afterwards. The phone gets no file paths: its messages drop " at <path>" and an update's
  // output is left out. A too-old program's message is only its version and what P9 needs: the row's Update button does the
  // rest. ?latest=0 (the sidebar arrow, read on every page load): npm is not asked and latest is null.
  const program = async (agent, phone, ask) => {
    const [cli, latest] = await Promise.all([agentCli(agent), ask ? latestCli(agent) : null]);
    const name = CATALOG.find((a) => a.id === agent).name;
    const message = cli.short ?? (phone ? pathless(cli) : cli.message ?? null);
    return { id: agent, name, version: cli.version ?? null, latest, error: cli.error ?? null, message,
      install: process.platform === 'win32' ? CLI_OF[agent].installWindows : CLI_OF[agent].install, update: CLI_OF[agent].update };
  };
  api.get('/setup/programs', async (c) => c.json({ programs: await Promise.all(AGENTS.filter((agent) => CLI_OF[agent]).map((agent) => program(agent, !!c.get('device'), c.req.query('latest') !== '0'))) }));
  const updating = new Set();
  api.post('/setup/programs/update', takes({ agent: (agent) => Object.hasOwn(CLI_OF, agent) && !!CLI_OF[agent] }, async (c, { agent }) => {
    if (updating.has(agent)) return refused(c, 'update-running', 409);
    updating.add(agent);
    try {
      const done = await updateCli(agent), phone = !!c.get('device'), now = await program(agent, phone, true);
      if (done.error === 'not-installed' || done.error === 'no-version') return c.json({ error: 'agent-not-installed', detail: phone ? pathless(done) : done.message }, 409);
      return reply(c, { status: 200, ...done, path: undefined, message: now.message, ...(phone ? { output: undefined } : {}), program: now });
    } finally { updating.delete(agent); }
  }));
  // A system package P9 cannot carry, installed with the admin password. The command comes from deps.mjs's table for a
  // dependency that is missing now, typed into a new P9 terminal and never run: the owner reads the reason first (the wizard's
  // screen), then the command, and presses Enter; sudo asks for the password there.
  app.post('/setup/admin-terminal', takes({ id: text }, async (c, body) => {
    const command = await adminCommand(body.id);
    return command ? typed(c, command) : refused(c, 'nothing-to-install', 409);
  }));
  // { show: boolean }. The greeting is for terminals made from then on (a running shell keeps what it printed); the telemetry
  // tab is the Tokens and Cost tabs of Usage, on the phone too, and recording is not touched.
  for (const [key, shown] of [['terminal-greeting', greeting], ['telemetry-tab', telemetryTab]]) {
    const now = () => ({ show: shown() });
    api.get('/' + key, call(now));
    api.post('/' + key, takes({ show: flag }, (c, { show }) => { prefs.set(key, show ? 'on' : 'off'); return c.json(now()); }));
  }
  // Chat settings, Who may start workers, on the desktop and a paired phone.
  api.get('/delegation', (c) => c.json(chat.delegation()));
  // An older window's save still sends max, workers and setup: taken, and only start is kept (no rows are read).
  api.post('/delegation', takes({ start: oneOf('off', 'ask', 'agent'), max: any, workers: any, setup: any }, (c, { start }) => c.json(chat.setDelegation({ start }))));
  // Settings, New chats start in: each agent's default model, effort and mode ('' clears it; else one of that agent's own mode
  // names), which a worker started under Unrestricted starts in. rev: the count of saves.
  const startsOrder = new Map(); // window id -> the n of the last save applied from it
  const starts = () => ({ ...chat.newChatDefaults(), rev: chat.startDefaultsRev() });
  api.get('/start-defaults', (c) => c.json(starts()));
  // Body { set: { <agent>: { model?, effort?, mode? } }, onlyEmpty?: true }: only the fields named change.
  // Query ?window=<id>&n=<count>, both or neither: the window's own id and its count of saves sent. A save the window gave up
  // on (no answer in 10 s) can still arrive after the one it sent next; one numbered below the last applied from that window
  // is not applied, and is answered with what is kept (stale: true), never an error. Per window, as only a window knows its
  // own send order: two windows share no clock, and between them the last save to arrive wins, which rev lets each see.
  api.post('/start-defaults', async (c) => {
    const body = await json(c), agents = Object.keys(chat.newChatDefaults()), { window: win, n } = c.req.query(), order = win !== undefined || n !== undefined;
    const value = (agent) => each((key, x) => (key === 'mode' ? x === '' || chat.modeNames?.(agent)?.includes(x) : (key === 'model' || key === 'effort') && upTo(200)(x)));
    if (!fits(body, { set: each((agent, wanted) => agents.includes(agent) && value(agent)(wanted)), onlyEmpty: maybe(yes) })
      || (order && (!win || win.length > 80 || !/^\d{1,15}$/.test(n ?? '')))) return refused(c);
    if (order) {
      if (Number(n) < (startsOrder.get(win) ?? -1)) return c.json({ ...starts(), stale: true });
      startsOrder.delete(win); startsOrder.set(win, Number(n));
      // ponytail: kept in memory, one entry per window opened; a restart drops it, and with it any request still on its way.
      if (startsOrder.size > 200) startsOrder.delete(startsOrder.keys().next().value);
    }
    chat.setNewChatDefaults(body.set, body.onlyEmpty === true);
    return c.json(starts());
  });
  // Settings, Git: who writes commit and PR text. Body { provider, model, effort, style }, any of them: only what is named
  // changes. provider null is the chat's own agent.
  api.get('/git-writer', (c) => c.json(chat.gitWriter()));
  api.post('/git-writer', async (c) => { const { status, body, error } = chat.setGitWriter(await soft(c)); return c.json(body ?? { error }, status); });
  // Settings, Notices: how each kind of P9 notice reaches a parent chat. Body { set: { <kind>: 'note' | 'message' } }: only
  // the kinds named change.
  api.get('/notices', (c) => c.json(chat.notices()));
  api.post('/notices', async (c) => {
    const body = await json(c), kinds = Object.keys(chat.notices());
    if (!fits(body, { set: each((kind, how) => kinds.includes(kind) && oneOf('note', 'message')(how)) })) return refused(c, 'bad-request');
    return c.json(chat.setNotices(body.set));
  });
  // How many chats a check run at a save touched; one that fails is tried again by the timed check.
  const ran = (check) => { try { return check().length; } catch { return 0; } };
  // Settings, Chats: the hours a chat goes unused before it is archived (0 never), and the days an archived one is kept. A
  // save of hours runs the check at once and says how many chats it archived; one of days answers at once and deletes after, in
  // steps. checks: the newest checks that archived any (oldest first; count: a record that names no chats), which a window that
  // was not open then says once each; last: the newest, for a window from before checks.
  const archiving = () => ({ hours: chat.archiveAfter(), choices: ARCHIVE_HOURS, days: chat.deleteAfter(), dayChoices: DELETE_DAYS });
  api.get('/auto-archive', (c) => { const checks = chat.archiveChecks(), n = checks.at(-1);
    return c.json({ ...archiving(), checks, last: n ? { hours: n.hours, at: n.at, count: Math.max(n.ids.length, n.count ?? 0) } : null }); });
  api.post('/auto-archive', async (c) => {
    const body = await json(c);
    if (fits(body, { days: oneOf(...DELETE_DAYS) })) { chat.setDeleteAfter(body.days); void deleteArchived(); return c.json(archiving()); }
    if (!fits(body, { hours: oneOf(...ARCHIVE_HOURS) })) return refused(c, 'bad-request');
    chat.setArchiveAfter(body.hours);
    const archived = ran(autoArchive);
    return c.json({ ...archiving(), archived });
  });
  // The minutes a running chat sits unused before it is stopped quietly (0 never). A save runs the check at once and says how
  // many it stopped.
  const stopping = () => ({ minutes: chat.stopAfter(), choices: STOP_MINUTES });
  api.get('/idle-stop', (c) => c.json(stopping()));
  api.post('/idle-stop', async (c) => {
    const body = await json(c);
    if (!fits(body, { minutes: oneOf(...STOP_MINUTES) })) return refused(c, 'bad-request');
    chat.setStopAfter(body.minutes);
    const stopped = ran(idleStop);
    return c.json({ ...stopping(), stopped });
  });
  // Settings > Chats, "Memory P9 may use": { percent }, 0 for Automatic. The p9.slice file is the one record.
  api.get('/memory-limit', async (c) => c.json(await describeLimit(await memoryRoom())));
  api.post('/memory-limit', async (c) => {
    const body = await json(c);
    if (!fits(body, { percent: any })) return refused(c, 'bad-request');
    const room = await memoryRoom(), { error } = await setLimit(body.percent, room);
    return error ? refused(c, error, { 'bad-request': 400, 'limit-not-applied': 500 }[error] ?? 409) : c.json(await describeLimit(room));
  });
  // Every sprint route is the user's own, on a signed-in phone as on the desktop; no agent tool calls any of them.
  // Cleaning and applying are refused while a worker the lead started is not stopped, and while the lead is in a turn or has a
  // message waiting: it may be making a worker folder, which has nothing of its own yet and would read as merged.
  const whenIdle = (run) => async (c, body) => {
    const sprint = id(c), lead = chat.info(sprint);
    const running = chat.family().filter((x) => x.parent === sprint && !['stopped', 'moved'].includes(x.state)).map((x) => x.title || x.id);
    if (!running.length && lead?.state !== 'turn' && !lead?.busy) return run(c, sprint, body);
    return c.json({ error: 'sprint-running', running, detail: running.length ? 'Stop its workers first: ' + running.join(', ') + '.' : 'Its lead is working; wait for its turn to end.' }, 409);
  };
  // One sprint's worker folders, by the store's own rules. A closed sprint's Clean up (a chat of it closed it, so Close
  // cleaned nothing) bundles as Close does.
  api.post('/sprints/:id/clean', whenIdle(async (c, sprint) => answered(c, await chat.workers.clean(sprint, { bundle: Boolean(chat.projects?.closed?.(sprint)) }), { 400: ['request-refused'] }, 500)));
  // The change the owner is shown, then the owner's yes for exactly that change.
  api.get('/sprints/:id/apply', async (c) => c.json(await chat.workers.preview(id(c))));
  api.get('/sprints', async (c) => c.json(await chat.workers.copies()));
  api.get('/sprints/:id/close', async (c) => answered(c, await chat.workers.close(id(c)), { 400: ['request-refused'], 404: ['not-applied'] }, 200));
  api.post('/sprints/:id/apply', takes({ yes, shown: text }, whenIdle(async (c, sprint, body) => {
    const result = await chat.workers.apply(sprint, body);
    // A change that landed whose result could not be recorded is not a success: 500, and the close view reads it as unknown.
    return c.json(result, result.recordError ? 500 : !result.refused ? 200
      : statusOf(result.refused, { 400: ['no-owner-yes'], 409: ['already-applied', 'changed-since-shown'], 404: ['no-copy'] }, 422));
  })));
  // A sprint to prepare, and the owner's Start press, which is the approval record of its plan; an agent's start_sprint asks
  // the user in its chat.
  api.post('/projects/:id/sprints', sendTo(chat.projects.newSprint));
  // hooks: the SHA-256 of the hooks.json the page showed; nothing else is taken.
  api.post('/sprints/:id/start', takes({ hooks: maybe(digest) }, async (c, { hooks }) => answered(c, await mcp.ownerStart(id(c), undefined, hooks), {
    409: ['sprint-starting', 'scripts-changed', 'project-archived'],
    400: ['role-refused', 'too-many-roles', 'request-refused', 'delegate-off', 'scripts-refused', 'script-refused'] }, 500)));
  // The Sprint View's Close sprint button; an agent's close_sprint asks the user in its chat.
  api.post('/sprints/:id/close', takes({}, async (c) => answered(c, await mcp.ownerClose(id(c)), {
    409: ['sprint-closed', 'sprint-not-started', 'sprint-starting'], 400: ['request-refused', 'script-refused'] }, 500)));
  // The Sprint View's click that closes the owner's own item: no merge is involved, it is the owner's own call, recorded by P9.
  api.post('/sprints/:id/owner-done', takes({ item: text }, (c, { item }) => answered(c, mcp.ownerDone(id(c), item), {
    409: ['sprint-not-started', 'sprint-closed'], 422: ['not-the-owners'] }, 400)));
  // The owner's script library and a run of one approved script; an agent has tools of its own for these.
  const scripted = (c, result) => answered(c, result, { 404: ['unknown-sprint', 'unknown-script'], 500: ['not-saved'],
    409: ['script-not-approved', 'sprint-file-changed', 'scripts-changed', 'sprint-not-started', 'too-many-scripts'] }, 400);
  // Sprint View's numbers: the answer the sprint_status tool gives an agent. A closed sprint's page also gets its copy's change
  // and the yes's digest; the tool's answer does not.
  api.get('/sprints/:id/status', async (c) => {
    const result = await mcp.ownerScripts.status(id(c));
    if (result?.closed) result.copy = await chat.workers.change(id(c), (result.items ?? []).map((i) => i.review?.commit)).catch(() => ({ applied: false, refused: 'copy-unreadable' }));
    return scripted(c, result);
  });
  api.get('/sprint-scripts', (c) => c.json(mcp.ownerScripts.library(c.req.query('sprint'))));
  // The owner's switch and Approve, for scripts added after Start.
  api.post('/sprint-scripts/allow', async (c) => {
    const body = await json(c);
    return scripted(c, fits(body, { on: any }) && 'on' in body ? mcp.ownerScripts.allow(body.on) : { error: 'request-refused' });
  });
  api.post('/sprints/:id/approve-scripts', takes({ hash: any, names: maybe((given) => listOf(text)(given) && given.length > 0) },
    (c, { hash, names: given }) => scripted(c, mcp.ownerScripts.approve(id(c), hash, given))));
  api.post('/sprint-scripts', async (c) => {
    // One of save (a row), remove (a name) or add (a library name, into a sprint); sprint: that sprint's hooks.json instead of the library.
    const body = await json(c), scripts = mcp.ownerScripts;
    const [does] = Object.entries({ save: [object, maybe(text)], remove: [text, maybe(text)], add: [text, text] }).filter(([key, [ok, sprint]]) => fits(body, { [key]: ok, sprint }));
    return scripted(c, does ? scripts[does[0]](body[does[0]], body.sprint) : { error: 'request-refused' });
  });
  api.post('/sprints/:id/run-script', takes({ name: text }, async (c, { name }) => scripted(c, await mcp.ownerScripts.run(id(c), name))));
  // The project page's Pause and Resume.
  for (const [verb, press] of [['pause', 'ownerPause'], ['resume', 'ownerResume']]) api.post(`/sprints/:id/${verb}`, takes({}, async (c) => answered(c, await mcp[press](id(c)), {}, 404)));
  // The standing-merge switch on Sprint Setup.
  api.post('/sprints/:id/merge', takes({ on: any }, async (c, { on }) => reply(c, await chat.projects.setMerge(id(c), on))));
  // The owner's Seen press on a Setup file an agent wrote.
  api.post('/sprints/:id/seen', sendTo(chat.projects.seen));
  // A project's sprint source (an address) and its own setup command.
  api.post('/projects/:id/sprint-settings', sendTo(chat.projects.setSprintSet));
  return { signedIn };
}
