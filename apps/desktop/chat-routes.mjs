// The window's chat actions (main.mjs p9:chat): each names a daemon route and passes the body on; the daemon checks every
// field again. Its own module so a phone's /next can name the same routes over HTTP. agentIds: the agent catalog's ids.
// NEXT_MISSION is the other channel's list (p9:mission), kept here so a test can import it without Electron.
import { webLink } from '../../packages/protocol/web-link.mjs';
import { TAIL_MAX, LINK_PREVIEW_ROUTE } from '../../packages/protocol/index.mjs';
import { projectRoutes } from './project-routes.mjs';

// A file named inside a machine's workspace, as a reply's link opens it there: never a full path of any system, so a chat's
// machine is asked only for what a signed-in device may have.
const inWorkspace = file => typeof file === 'string' && file.length > 0 && file.length <= 1000 && !/^[\\/:]|^~([\\/]|$)|^[a-z]:|\0/i.test(file) && !file.split(/[\\/]/).includes('..');
// A read of a file a chat links: a workspace path, or one outside it named by its chat, project or full path (the
// machine that has it lets only its own signed-in phone read those).
const fullPath = file => typeof file === 'string' && file.length <= 4096 && /^(?:[\\/]|[a-z]:[\\/])/i.test(file) && !file.includes('\0');
const linkedFile = body => only(body, 'path') ? inWorkspace(body.path) : only(body, 'path,project') ? uuid(body.project) && inWorkspace(body.path)
  : (only(body, 'path,source') && uuid(body.source) || only(body, 'chat,path') && uuid(body.chat)) && fullPath(body.path);
const only = (body, keys) => Object.keys(body).sort().join() === keys;
export const uuid = value => typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/.test(value);
const uuids = value => Array.isArray(value) && value.length <= 32 && value.every(uuid);
const lookOf = look => { const ids = Array.isArray(look) ? look.filter(uuid).slice(0, 16) : []; return ids.length ? '&look=' + ids.join(',') : ''; };
// The p9:mission actions /next may ask for (main.mjs): the server folder picker, the waiting folder, the Files panel,
// and the Bento board (k9/, k9-board.mjs). An action not here is refused
// (test/next-live-2.test.mjs checks the list).
export const NEXT_MISSION = [
  'folders', 'list', 'overview', 'answer', 'projectList', 'read', 'projectRead', 'image', 'projectImage', 'save', 'fileMake', 'fileRename', 'fileRemove', 'fileRun', 'scratch',
  // Bento: tiles, cards, lists, runs, Allow, notes, Archive, Fix with Claude, the saved layout and community widgets.
  'data', 'dataAllow', 'card', 'checklist', 'checklistSet', 'run', 'output', 'launch', 'folder', 'folderFile', 'folderArchive',
  'noteCreate', 'noteAttach', 'fix', 'board', 'community',
];
// The actions /next may ask for: its chats (list, read, send, stop, answer, pictures, New chat, the row's menu), a project's page (read, edit, delete), the card's
// macros, runs, folder and git, and its Settings (provider profiles, devices, notices, archive, idle stop, the git writer).
// missionFiles: settings.json's paths and, on the desktop only, the remote address Continue on phone links to.
// New chat's saved defaults are read with no fields and saved one field at a time with set.
// One action per line: add a new one beside related actions, not at the end, so two PRs that each add one do not conflict.
export const NEXT_ACTIONS = [
  'list',
  'machine',
  'machineLink',
  'machinePeer',
  'moveState', 'moveAway', 'movePart', 'moveDone', 'movePut', 'moveCancel', 'moveLand',
  'handoff',
  'fork',
  'switch', 'skipHandover',
  'asks',
  'answerAsk',
  'withdrawAsk',
  'chatSafety',
  'asksSetting',
  'front',
  'frontSetting',
  'frontReload',
  'nextMessage',
  'chatNotes',
  'memory', 'memoryIdeas', 'memoryLines', 'projectMemory',
  'events',
  'search',
  'notes',
  'projects',
  'project',
  'updateProject', 'locateProject', 'projectFolder', 'projectGithub',
  'deleteProject',
  'addProjectFile',
  'removeProjectFile',
  'skills',
  'addSkill',
  'skillText',
  'setSkill',
  'removeSkill',
  'prompt',
  'upload',
  'cancel',
  'stop',
  'stopAll',
  'unhold',
  'heldText',
  'answer',
  'image',
  'shot',
  'fileRead', 'fileImage', 'fileSave', 'filePiece',
  'agents',
  'setup',
  'agentTerminal',
  'adminTerminal',
  'missionFiles',
  'saveMissionFiles',
  'installAgents',
  'programs',
  'updateProgram',
  'fleetUpdates',
  'create',
  'deleteChat',
  'profiles',
  'macros',
  'macroRuns',
  'goalLine',
  'quickNote',
  'goal',
  'runMacro',
  'stopMacro',
  'macroOutput',
  'chatFolder', 'allowFolder', 'allowProjectFolder',
  'gitStatus',
  'newChatDefaults',
  'moveChat',
  'renameChat',
  'pinChat',
  'repoChat',
  'archiveChat',
  'askableChat',
  'prWakeChat',
  'unlinkChat',
  'gitAct',
  'saveMacro',
  'deleteMacro',
  'gitPr',
  'gitWorktrees',
  'gitBranches',
  'gitDiff',
  'githubReference',
  'githubReview',
  'githubManage',
  'githubIssue',
  'githubComments',
  'githubChecks',
  'githubFiles',
  'githubPulls',
  'githubArtifacts',
  'lock',
  'setLock',
  'delegation', 'workerParents',
  'notices',
  'autoArchive',
  'importChats',
  'idleStop',
  'prWake',
  'memoryLimit',
  'stopCommand',
  'limitResume',
  'idleCompact',
  'limitAct',
  'gitWriter',
  'prWords',
  'prDismissed',
  'profileSave',
  'profileRemove',
  'devices',
  'deviceApprove',
  'deviceRefuse',
  'deviceRemove',
  'chatPaths',
  'linkPreview',
  'schedules',
  'saveSchedule',
  'removeSchedule',
  'jobs',
  'jobRuns',
  'allSchedules', 'clearSchedules', 'runSchedule',
  'createProject',
  'startedIn',
  // The Sprint scripts window (next/sprint-scripts.tsx), the old window's calls.
  'scriptLibrary',
  'saveScript',
  'removeScript',
  'addScript',
  'allowScripts',
  'approveScripts',
  'runSprintScript',
  // The Sprint page (next/sprint-page.tsx): its status, Close, closing an owner's item, a note to one of its chats
  // (Details) and Clean up worker folders.
  'sprintStatus',
  'closeSprint',
  'ownerDone',
  'note',
  'cleanSprint',
  // Sprint Setup (next/sprint-setup.tsx) and the Sprint page's switches. The merge switch stays the
  // owner's: no agent tool sets it.
  'sprintFile',
  'sprintSeen',
  'newSprint',
  'sprintSettings',
  'startSprint',
  'pauseSprint',
  'resumeSprint',
  'standingMerge',
  // Folder sprints (next/folder-sprints.tsx) and a closed sprint's folder copy on its page.
  'sprintCopies',
  'sprintPreview',
  'sprintClose',
  'sprintApply',
];

export const chatRoutes = (AGENT_IDS) => {
  const wizardPaths = body => Object.entries(body).every(([key, value]) => ['primary', 'registry', 'waiting', 'scripts_root'].includes(key) && typeof value === 'string' && value.length <= 400);
  // Settings → Mission Control files (ST1/ST2): settings.json keys only, small values (null removes one); the daemon checks
  // the rest as it checks the file itself.
  const SETTINGS_KEYS = ['primary', 'registry', 'waiting', 'scripts_root', 'space', 'page_schemes', 'notes_roots'];
  const short = value => typeof value === 'string' && value.length <= 400;
  const settingsChange = body => Object.keys(body).length > 0 && Object.entries(body).every(([key, value]) => SETTINGS_KEYS.includes(key) && (value === null || short(value)
    || (Array.isArray(value) && value.length <= 16 && value.every(short))
    || (key === 'notes_roots' && typeof value === 'object' && Object.keys(value).length <= 16 && Object.entries(value).every(([name, folder]) => name.length <= 64 && short(folder)))));
  return {
    list: () => ['GET', '/chat?lists=fresh'], // with each agent's model lists
    // Machine identity and hold switch: {} reads it, anything else updates it (the daemon checks the shape).
    machine: body => !Object.keys(body).length ? ['GET', '/machine'] : ['POST', '/machine', body],
    // Linked machines (address is the desktop's alone): list, request, complete, cancel, approve, refuse, unlink, sync, the tailnet's suffix, or this machine's own
    // private https address: address: null reads it, true and false turn it on and off.
    machineLink: b => {
      const k = Object.keys(b);
      if (!k.length) return ['GET', '/machines/links'];
      // Link over ssh: { ssh: null } reads how far it is, with cancel: true it stops; a host starts it, with that machine's password when it asked for one.
      if (b.ssh === null && k.length === 1) return ['GET', '/machines/links/ssh'];
      if (b.ssh === null) return k.length === 2 && b.cancel === true && ['POST', '/machines/links/ssh/cancel', {}];
      if (typeof b.ssh === 'string') return k.every(x => ['ssh', 'password', 'update', 'with'].includes(x)) && (b.with === undefined || uuids(b.with)) && ['POST', '/machines/links/ssh', b];
      // What that machine's agents may do here: read, tasks or full.
      if (uuid(b.level) && ['read', 'tasks', 'full'].includes(b.to)) return k.length === 2 && ['POST', `/machines/links/${b.level}/level`, { level: b.to }];
      // with: the other machines the card named, linked by the same yes. Gone from every machine: also, what it had added.
      if (uuid(b.approve) && k.length === 2) return uuids(b.with) && ['POST', `/machines/links/requests/${b.approve}/approve`, { with: b.with }];
      if (uuid(b.remove)) return k.every(x => ['remove', 'also'].includes(x)) && uuids(b.also ?? []) && ['POST', `/machines/links/${b.remove}/remove`, { also: b.also ?? [] }];
      if (uuid(b.join)) return k.length === 2 && uuids(b.with) && ['POST', `/machines/links/${b.join}/join`, { with: b.with }];
      if (k.length !== 1) return false;
      // Add this machine to my others (the window's alone): null reads how far it is, true or a machine's address starts it, false stops it.
      if (b.add === null) return ['GET', '/machines/links/add'];
      if (b.add === true || typeof b.add === 'string') return ['POST', '/machines/links/add', b.add === true ? {} : { to: b.add }];
      if (b.add === false) return ['POST', '/machines/links/add/cancel', {}];
      if (b.nearby === true) return ['GET', '/machines/links/nearby'];
      if (typeof b.origin === 'string') return ['POST', '/machines/links/request', { origin: b.origin }];
      if (uuid(b.complete)) return ['POST', '/machines/links/complete', { requestId: b.complete }];
      if (uuid(b.approve)) return ['POST', `/machines/links/requests/${b.approve}/approve`, {}];
      if (uuid(b.refuse)) return ['POST', `/machines/links/requests/${b.refuse}/refuse`, {}];
      if (uuid(b.cancel)) return ['POST', `/machines/links/requests/${b.cancel}/cancel`, {}];
      if (uuid(b.unlink)) return ['POST', `/machines/links/${b.unlink}/unlink`, {}];
      if (b.tailnet === true) return ['GET', '/machines/tailnet'];
      if (b.address === null) return ['GET', '/machines/address'];
      if (typeof b.address === 'boolean') return ['POST', '/machines/address', { on: b.address }];
      // Same settings on all my machines: null reads the switch, true and false turn it; window: what this window keeps itself.
      if (b.settings === null) return ['GET', '/machines/links/settings'];
      if (typeof b.settings === 'boolean') return ['POST', '/machines/links/settings', { on: b.settings }];
      if (b.window && typeof b.window === 'object') return ['POST', '/machines/links/settings', { window: b.window }];
      return b.sync === true && ['POST', '/machines/links/sync', {}];
    },
    // Linked peer discovery and one-time pass relay for phone sessions.
    machinePeer: b => !Object.keys(b).length ? ['GET', '/machines/peers'] : Object.keys(b).join() === 'machineId' && uuid(b.machineId) && ['POST', '/machines/pass-for', { machineId: b.machineId }],
    // only/until (E2): one chat's history, or the chats still running at launch; the daemon checks them again.
    // look: the chats a focused window has on screen, so no alert is sent about them; one the daemon could not know is left out, and the read goes on.
    // tail (P20, with only): the newest tail blocks of each of those chats. shots: images as places.
    // github: sent while the page is on screen, the count of GitHub changes it last heard (-1: none yet).
    // far: this page reads the state as it is now when it is a full page behind, so P9 says that (far) and sends no events.
    events: ({ after = 0, wait = 0, only, until, tail, github, look, far }) => Number.isSafeInteger(after) && after >= 0 && Number.isSafeInteger(wait) && wait >= 0 && wait <= 8000
      && (only === undefined || Array.isArray(only) && only.length <= 100 && only.every(uuid)) && (until === undefined || Number.isSafeInteger(until) && until >= 0)
      && (tail === undefined || only !== undefined && Number.isSafeInteger(tail) && tail >= 1 && tail <= TAIL_MAX)
      && (github === undefined || Number.isSafeInteger(github) && github >= -1)
      && ['GET', `/chat/events?shots=1&after=${after}&wait=${wait}${only ? '&only=' + only.join(',') : ''}${until === undefined ? '' : '&until=' + until}${tail === undefined ? '' : '&tail=' + tail}${github === undefined ? '' : '&github=' + github}${far === true ? '&far=1' : ''}${lookOf(look)}`],
    create: body => ['POST', '/chat', body],
    allowFolder: (body) => ['POST', '/chat-folder', body],
    allowProjectFolder: (body) => ['POST', '/project-folder', body],
    chatFolder: ({ id: item }) => uuid(item) && ['GET', `/chat/${item}/folder`],
    linkPreview: ({ url }) => webLink(url) && ['POST', LINK_PREVIEW_ROUTE, { url }],
    // F10 b: which written paths this chat could read (the daemon checks each again; at most 100, as it allows).
    // look: the path on another computer the user said yes to, as P9's question showed it.
    chatPaths: ({ id: item, paths, look }) => uuid(item) && Array.isArray(paths) && paths.length >= 1 && paths.length <= 100 && paths.every(p => typeof p === 'string' && p.length <= 1024) && (look === undefined || typeof look === 'string' && look.length <= 1024) && ['POST', `/chat/${item}/paths`, { paths, look }],
    prompt: ({ id: chat, ...body }) => uuid(chat) && ['POST', `/chat/${chat}/prompt`, body],
    upload: ({ id: chat, ...body }) => uuid(chat) && ['POST', `/chat/${chat}/upload`, body], // a big file's pieces, before its prompt (attach.mjs)
    answer: ({ id: chat, ...body }) => uuid(chat) && ['POST', `/chat/${chat}/answer`, body],
    // reason: what sent the stop ('escape-key', 'stop-button', ...); the daemon writes it on the turn's end.
    cancel: ({ id: chat, reason }) => uuid(chat) && (reason === undefined || typeof reason === 'string' && /^[a-z][a-z0-9-]{0,39}$/.test(reason)) && ['POST', `/chat/${chat}/cancel`, reason ? { reason } : {}],
    note: ({ id: chat, text, ...rest }) => uuid(chat) && typeof text === 'string' && text.length <= 20000 && !Object.keys(rest).length && ['POST', `/chat/${chat}/note`, { text }], // I3: the Sprint View's Note
    unhold: ({ id: chat, held, now, drop }) => uuid(chat) && uuid(held) && (now === undefined || now === true) && (drop === undefined || drop === true) && ['POST', `/chat/${chat}/unhold`, { held, ...(now && { now }), ...(drop && { drop }) }], // now: the bolt, send it now; drop: /next's bin
    goal: ({ id: chat, action, ...rest }) => uuid(chat) && (action === 'set' || action === 'clear') && !Object.keys(rest).length && ['POST', `/chat/${chat}/goal`, { action }], // the goal line's buttons
    heldText: ({ id: chat, held, text, was }) => uuid(chat) && uuid(held) && typeof text === 'string' && text.length <= 100000 && typeof was === 'string' && was.length <= 100000 && ['POST', `/chat/${chat}/held-text`, { held, text, was }], // A2 step 3: edit a queued one
    stop: ({ id: chat, close, ...rest }) => uuid(chat) && (close === undefined || close === true) && !Object.keys(rest).length && ['POST', `/chat/${chat}/stop`, ...(close ? [{ close }] : [])],
    handoff: ({ id: chat }) => uuid(chat) && ['POST', `/chat/${chat}/handoff`],
    fork: ({ id: chat, at }) => uuid(chat) && Number.isSafeInteger(at) && ['POST', `/chat/${chat}/fork`, { at }], // a new chat up to the reply holding event at
    // The chat goes on with another agent, or with a provider profile's model (named only with a profile). The daemon checks the rest.
    // mode: the mode the window's Mode menu shows, so one picked and not sent yet counts.
    switch: ({ id: chat, provider, profile, model, mode, ...rest }) => uuid(chat) && typeof provider === 'string' && provider.length <= 100 && !Object.keys(rest).length
      && (profile === undefined ? model === undefined : typeof profile === 'string' && profile.length <= 100 && typeof model === 'string' && model.length <= 200)
      && (mode === undefined || (typeof mode === 'string' && mode.length <= 100))
      && ['POST', `/chat/${chat}/switch`, { provider, ...(profile !== undefined && { profile, model }), ...(mode !== undefined && { mode }) }],
    // Skip, while the agent a switched chat left writes its handover: the message goes on with P9's own record.
    skipHandover: ({ id: chat, ...rest }) => uuid(chat) && !Object.keys(rest).length && ['POST', `/chat/${chat}/handover/skip`],
    // Provider profiles (threat model "Provider profiles"): the daemon checks the body and never sends a key back.
    profiles: () => ['GET', '/profiles'],
    profileSave: body => ['POST', '/profiles', body],
    profileRemove: ({ id, ...rest }) => uuid(id) && !Object.keys(rest).length && ['DELETE', '/profiles/' + id],
    // Settings > Devices: the phones that asked and the ones signed in; the page names an id, never a route.
    devices: body => !Object.keys(body).length && ['GET', '/devices'],
    deviceApprove: ({ id, ...rest }) => uuid(id) && !Object.keys(rest).length && ['POST', `/devices/enrollments/${id}/approve`],
    deviceRefuse: ({ id, ...rest }) => uuid(id) && !Object.keys(rest).length && ['POST', `/devices/enrollments/${id}/refuse`],
    deviceRemove: ({ id, ...rest }) => uuid(id) && !Object.keys(rest).length && ['POST', `/devices/${id}/revoke`],
    ...projectRoutes(uuid), // N1: projects and a chat's project, title, archive and delete
    // D7/D8: an agent's sign-in command typed into a new terminal; the daemon holds the commands, the page only names one.
    agentTerminal: ({ agent, action, ...rest }) => AGENT_IDS.includes(agent) && action === 'login' && !Object.keys(rest).length
      && ['POST', '/setup/agent-terminal', { agent, action }],
    // The wizard's check of the agents picked (each one's own program installed), and a system package's admin
    // command typed into a terminal (row 61); the daemon holds the commands, the page only names a dependency.
    // Review 670 #3: the agents the connected daemon names (an older remote names two), each a boolean; the daemon checks the rest.
    installAgents: body => body && typeof body === 'object' && !Array.isArray(body) && Object.keys(body).length > 0
      && Object.keys(body).every(a => AGENT_IDS.includes(a) && typeof body[a] === 'boolean')
      && ['POST', '/setup/agents', Object.fromEntries(Object.keys(body).map(a => [a, body[a]]))],
    // The Updates popover: the agents' own programs, and one's own update command run by the daemon. latest false: the
    // sidebar arrow's read, which does not ask npm.
    programs: ({ latest, ...rest }) => (latest === undefined || latest === false) && !Object.keys(rest).length && ['GET', latest === false ? '/setup/programs?latest=0' : '/setup/programs'],
    // An agent id's shape only (a phone has no catalog here); the daemon updates only the programs it lists.
    updateProgram: ({ agent, ...rest }) => typeof agent === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(agent) && !Object.keys(rest).length && ['POST', '/setup/programs/update', { agent }],
    // One press for every linked machine: how each one is, or a product to update (all: every one). The daemon picks the versions.
    fleetUpdates: ({ product, ...rest }) => !Object.keys(rest).length && (product === undefined ? ['GET', '/machines/updates']
      : typeof product === 'string' && /^[a-z][a-z0-9-]{0,31}$/.test(product) && ['POST', '/machines/updates', { product }]),
    adminTerminal: ({ id, ...rest }) => ['tmux', 'ssh'].includes(id) && !Object.keys(rest).length && ['POST', '/setup/admin-terminal', { id }],
    // A worker's notes file (SECURITY.md § Sprint files): read-only; the daemon builds the name from the chat's parent and key.
    notes: ({ id: chat, ...rest }) => uuid(chat) && !Object.keys(rest).length && ['GET', `/chat/${chat}/notes`],
    image: ({ id: chat, hash }) => uuid(chat) && typeof hash === 'string' && /^[0-9a-f]{64}$/.test(hash) && ['GET', `/chat/${chat}/images/${hash}`],
    // An agent's picture by its place in the events (the daemon's shot: "cursor/n"), fetched when it scrolls into view.
    shot: ({ id: chat, shot, ...rest }) => uuid(chat) && !Object.keys(rest).length && typeof shot === 'string' && /^\d{1,15}\/\d{1,2}$/.test(shot) && ['GET', `/chat/${chat}/shots/${shot}`],
    // A file linked in a chat of a linked machine (multi-store.mjs chatFile): read, picture and save, the same guarded routes a
    // signed-in phone uses there. A read or a save may name a file outside the workspace; nothing here makes, moves, deletes or runs.
    fileRead: body => linkedFile(body) && ['GET', '/files?' + new URLSearchParams(body)],
    fileImage: body => linkedFile(body) && ['GET', '/files/image?' + new URLSearchParams(body)],
    filePiece: ({ id, text, offset, ...rest }) => uuid(id) && !Object.keys(rest).length && typeof text === 'string' && text.length > 0 && text.length <= 1024 && Number.isSafeInteger(offset) && offset >= 0 && ['POST', `/chat/${id}/found-piece`, { text, offset }],
    fileSave: ({ hash, content, ...file }) => (only(file, 'path') || only(file, 'path,source')) && linkedFile(file) && typeof hash === 'string' && /^[a-f0-9]{64}$/.test(hash)
      && typeof content === 'string' && new TextEncoder().encode(content).length <= 2 * 1024 * 1024 && ['PUT', '/files', { ...file, hash, content }],
    lock: () => ['GET', '/agent-lock'],
    agents: (body) => !Object.keys(body).length && ['GET', '/agents'], // CAT-1e: the catalog the setup wizard reads
    // The wizard's paths ride as plain text (the daemon parses them as settings.json would): GET /setup's plan for them;
    // {} is the settings file's paths, or the starter set in an empty folder.
    setup: body => wizardPaths(body) && ['GET', '/setup' + (Object.keys(body).length ? '?' + new URLSearchParams(body) : '')],
    missionFiles: body => !Object.keys(body).length && ['GET', '/setup/settings'],
    saveMissionFiles: ({ _confirm, ...body }) => settingsChange(body) && (_confirm === undefined || uuid(_confirm) && Object.hasOwn(body, 'notes_roots'))
      && ['POST', '/setup/settings', { ...body, ...(_confirm && { _confirm }) }],
    setLock: body => ['POST', '/agent-lock', body],
    stopAll: body => !Object.keys(body).length && ['POST', '/stop-all', body],
    // Who may start workers (Settings > Chat Focus): {} reads it, anything else saves it (the daemon checks the shape).
    delegation: body => !Object.keys(body).length ? ['GET', '/delegation'] : ['POST', '/delegation', body],
    // The folders a front chat's workers start under: {} reads them, anything else shows, saves or removes one (the daemon checks the shape).
    workerParents: body => !Object.keys(body).length ? ['GET', '/worker-parents'] : ['POST', '/worker-parents', body],
    // Settings > New chats start in: {} reads them, anything else saves them (the daemon checks the shape).
    newChatDefaults: body => !Object.keys(body).length ? ['GET', '/start-defaults'] : ['POST', '/start-defaults', body],
    // Settings > Git: {} reads the words marked as personal in a pull request, { words } saves them.
    prWords: body => !Object.keys(body).length ? ['GET', '/pr-words'] : typeof body.words === 'string' && Object.keys(body).length === 1 && ['POST', '/pr-words', body],
    // A pull request's view: what was dismissed in it, or with key and on, one more or one less (the daemon checks the shape).
    prDismissed: ({ repo, number, key, on, ...rest }) => typeof repo === 'string' && Number.isSafeInteger(number) && !Object.keys(rest).length
      && (key === undefined && on === undefined ? ['GET', `/pr-dismissed?repo=${encodeURIComponent(repo)}&number=${number}`] : ['POST', '/pr-dismissed', { repo, number, key, on }]),
    // Settings > Git: {} reads who writes commit and PR text, anything else saves it (the daemon checks the shape).
    gitWriter: body => !Object.keys(body).length ? ['GET', '/git-writer'] : ['POST', '/git-writer', body],
    // Settings > Notices: {} reads them, anything else saves them (the daemon checks the shape).
    notices: body => !Object.keys(body).length ? ['GET', '/notices'] : ['POST', '/notices', body],
    // Settings > Chats: {} reads the hours, anything else saves them (the daemon checks the shape).
    autoArchive: body => !Object.keys(body).length ? ['GET', '/auto-archive'] : ['POST', '/auto-archive', body],
    // The chats from before P9: {} reads where the import stands, anything else acts (the daemon checks the shape).
    importChats: body => !Object.keys(body).length ? ['GET', '/import-chats'] : ['POST', '/import-chats' + ('folder' in body ? '/use' : ''), body],
    // Asks (asks.mjs): the open ones (one chat's with chat; answered and withdrawn too with all), an answer, a dismiss, the switch.
    asks: ({ chat: item, all }) => (item === undefined || uuid(item)) && ['GET', '/asks' + (item || all ? '?' + [item && 'chat=' + item, all && 'state=all'].filter(Boolean).join('&') : '')],
    answerAsk: ({ id: item, text, via }) => uuid(item) && ['POST', `/asks/${item}/answer`, { text, via }],
    withdrawAsk: ({ id: item }) => uuid(item) && ['POST', `/asks/${item}/withdraw`, {}],
    chatSafety: b => !Object.keys(b).length ? ['GET', '/chat-safety']
      : Object.keys(b).join() === 'id' && uuid(b.id) ? ['GET', '/chat-safety?chat=' + b.id]
      : (Object.keys(b).join() === 'keepAsking' && typeof b.keepAsking === 'boolean' || Object.keys(b).join() === 'notice' && b.notice === false)
        && ['POST', '/chat-safety', b],
    asksSetting: ({ on, warm }) => (typeof warm === 'boolean' ? on === undefined && ['POST', '/asks/setting', { warm }] : typeof on === 'boolean' && ['POST', '/asks/setting', { on }]),
    // The front chat (chat.mjs): its switch, name and the open one; and the switch saved.
    front: () => ['GET', '/front'],
    // Or one of its two prompts (the front chat's settings): text, or null for the shipped one.
    // Or whether it may wake stopped chats.
    frontSetting: ({ on, wake, prompt, text }) => (typeof on === 'boolean' ? ['POST', '/front/setting', { on }]
      : typeof wake === 'boolean' ? ['POST', '/front/setting', { wake }]
      : ['front', 'lane'].includes(prompt) && (text === null || typeof text === 'string') && ['POST', '/front/setting', { prompt, text }]),
    // The notes every chat keeps: {} reads the setting, anything else saves it (the daemon checks the shape).
    chatNotes: body => !Object.keys(body).length ? ['GET', '/chat-notes'] : ['POST', '/chat-notes', body],
    // Rules for every chat, learned rules and whether P9 learns: {} reads them, anything else saves (the daemon checks the shape).
    memory: body => !Object.keys(body).length ? ['GET', '/work-memory'] : ['POST', '/work-memory', body],
    // The open front chat goes on with its saved prompt, once it is idle.
    frontReload: () => ['POST', '/front/reload', {}],
    // Suggest my next message: {} reads it, anything else saves it (the daemon checks the shape).
    nextMessage: body => !Object.keys(body).length ? ['GET', '/next-message'] : ['POST', '/next-message', body],
    // Compact long idle chats: {} reads the switch, on saves it.
    idleCompact: ({ on }) => on === undefined ? ['GET', '/idle-compact'] : typeof on === 'boolean' && ['POST', '/idle-compact', { on }],
    // Resume chats when usage resets: {} reads the switch, on saves it; and one chat's own buttons.
    limitResume: ({ on }) => on === undefined ? ['GET', '/limit-resume'] : typeof on === 'boolean' && ['POST', '/limit-resume', { on }],
    limitAct: ({ id: item, action }) => uuid(item) && ['at-reset', 'now', 'cancel'].includes(action) && ['POST', `/chat/${item}/limit`, { action }],
    idleStop: body => !Object.keys(body).length ? ['GET', '/idle-stop'] : ['POST', '/idle-stop', body],
    prWake: body => !Object.keys(body).length ? ['GET', '/pr-wake'] : ['POST', '/pr-wake', body],
    memoryLimit: body => !Object.keys(body).length ? ['GET', '/memory-limit'] : ['POST', '/memory-limit', body],
    stopCommand: ({ id: chat, pid, start, ...rest }) => uuid(chat) && Number.isSafeInteger(pid) && typeof start === 'string' && !Object.keys(rest).length && ['POST', `/chat/${chat}/stop-command`, { pid, start }],
  };
};
