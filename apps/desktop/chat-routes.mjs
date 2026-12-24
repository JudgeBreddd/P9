// The window's chat actions (main.mjs p9:chat): each names a daemon route and passes the body on; the daemon checks every
// field again. Its own module so a phone's /next can name the same routes over HTTP. agentIds: the agent catalog's ids.
// NEXT_MISSION is the other channel's list (p9:mission), kept here so a test can import it without Electron.
import { webLink } from '../../packages/protocol/web-link.mjs';
import { TAIL_MAX, LINK_PREVIEW_ROUTE } from '../../packages/protocol/index.mjs';
import { projectRoutes } from './project-routes.mjs';
import { count, digest, flag, listOf, makeRoute, matching, maybe, oneOf, orNull, readOrSave, text, upTo, uuid, yes } from './route.mjs';

export { uuid };
// The p9:mission actions /next may ask for (main.mjs): the server folder picker, the waiting folder, the Files panel,
// and the Bento board (k9/, k9-board.mjs). An action not here is refused
// (test/next-live-2.test.mjs checks the list).
export const NEXT_MISSION = [
  'folders', 'list', 'overview', 'answer', 'projectList', 'read', 'projectRead', 'image', 'projectImage', 'save', 'fileMake', 'fileRename', 'fileRemove', 'fileRun', 'scratch',
  // Bento: tiles, cards, lists, runs, Allow, notes, Archive, Fix with Claude, the saved layout and community widgets.
  'data', 'dataAllow', 'card', 'checklist', 'checklistSet', 'run', 'output', 'launch', 'folder', 'folderFile', 'folderArchive',
  'noteCreate', 'noteAttach', 'fix', 'board', 'community',
];
export const chatRoutes = (AGENT_IDS) => {
  // Settings → Mission Control files: settings.json keys only, small values (null removes one); the daemon checks
  // the rest as it checks the file itself.
  const SETTINGS_KEYS = ['primary', 'registry', 'waiting', 'scripts_root', 'space', 'page_schemes', 'notes_roots'];
  const short = upTo(400);
  const settingsChange = body => Object.keys(body).length > 0 && Object.entries(body).every(([key, value]) => SETTINGS_KEYS.includes(key) && (value === null || short(value)
    || (Array.isArray(value) && value.length <= 16 && value.every(short))
    || (key === 'notes_roots' && typeof value === 'object' && Object.keys(value).length <= 16 && Object.entries(value).every(([name, folder]) => name.length <= 64 && short(folder)))));
  const route = makeRoute();
  return {
    list: route('GET /chat?lists=fresh'), // with each agent's model lists
    machine: readOrSave('/machine'), // Machine identity and hold switch.
    // Linked machines (address is the desktop's alone): list, request, complete, cancel, approve, refuse, unlink, sync, the tailnet's suffix, or this machine's own
    // private https address: address: null reads it, true and false turn it on and off.
    machineLink: b => {
      const k = Object.keys(b);
      if (!k.length) return ['GET', '/machines/links'];
      // Link over ssh: { ssh: null } reads how far it is, with cancel: true it stops; a host starts it, with that machine's password when it asked for one.
      if (b.ssh === null && k.length === 1) return ['GET', '/machines/links/ssh'];
      if (b.ssh === null) return k.length === 2 && b.cancel === true && ['POST', '/machines/links/ssh/cancel', {}];
      if (typeof b.ssh === 'string') return k.every(x => ['ssh', 'password', 'update'].includes(x)) && ['POST', '/machines/links/ssh', b];
      if (k.length !== 1) return false;
      if (typeof b.origin === 'string') return ['POST', '/machines/links/request', { origin: b.origin }];
      if (uuid(b.complete)) return ['POST', '/machines/links/complete', { requestId: b.complete }];
      if (uuid(b.approve)) return ['POST', `/machines/links/requests/${b.approve}/approve`, {}];
      if (uuid(b.refuse)) return ['POST', `/machines/links/requests/${b.refuse}/refuse`, {}];
      if (uuid(b.cancel)) return ['POST', `/machines/links/requests/${b.cancel}/cancel`, {}];
      if (uuid(b.unlink)) return ['POST', `/machines/links/${b.unlink}/unlink`, {}];
      if (b.tailnet === true) return ['GET', '/machines/tailnet'];
      if (b.address === null) return ['GET', '/machines/address'];
      if (typeof b.address === 'boolean') return ['POST', '/machines/address', { on: b.address }];
      return b.sync === true && ['POST', '/machines/links/sync', {}];
    },
    // Linked peer discovery and one-time pass relay for phone sessions.
    machinePeer: body => (Object.keys(body).length ? route('POST /machines/pass-for', { machineId: uuid }) : route('GET /machines/peers'))(body),
    // only/until: one chat's history, or the chats still running at launch; the daemon checks them again.
    // tail (with only): the newest tail blocks of each of those chats. shots: images as places.
    // github: sent while the page is on screen, the count of GitHub changes it last heard (-1: none yet).
    events: ({ after = 0, wait = 0, only, until, tail, github }) => count(after) && count(wait) && wait <= 8000 && maybe(listOf(uuid, 100))(only) && maybe(count)(until)
      && (tail === undefined || only && count(tail) && tail >= 1 && tail <= TAIL_MAX) && (github === -1 || maybe(count)(github))
      && ['GET', `/chat/events?shots=1&after=${after}&wait=${wait}${only ? '&only=' + only.join(',') : ''}${until === undefined ? '' : '&until=' + until}${tail === undefined ? '' : '&tail=' + tail}${github === undefined ? '' : '&github=' + github}`],
    create: route('POST /chat', null),
    chatFolder: route('GET /chat/:id/folder'),
    linkPreview: route('POST ' + LINK_PREVIEW_ROUTE, { url: webLink }),
    // Which written paths this chat could read (the daemon checks each again; at most 100, as it allows).
    chatPaths: body => body.paths?.length > 0 && route('POST /chat/:id/paths', { paths: listOf(upTo(1024), 100) })(body),
    prompt: route('POST /chat/:id/prompt', null),
    upload: route('POST /chat/:id/upload', null), // a big file's pieces, before its prompt (attach.mjs)
    answer: route('POST /chat/:id/answer', null),
    // reason: what sent the stop ('escape-key', 'stop-button', ...); the daemon writes it on the turn's end.
    cancel: route('POST /chat/:id/cancel', { reason: maybe(matching(/^[a-z][a-z0-9-]{0,39}$/)) }),
    note: route('POST /chat/:id/note', { text: upTo(20000) }), // the Sprint View's Note
    unhold: route('POST /chat/:id/unhold', { held: uuid, now: maybe(yes), drop: maybe(yes) }), // now: the bolt, send it now; drop: the bin
    goal: route('POST /chat/:id/goal', { action: oneOf('set', 'clear') }), // the goal line's buttons
    heldText: route('POST /chat/:id/held-text', { held: uuid, text: upTo(100000), was: upTo(100000) }), // edit a queued one
    stop: route('POST /chat/:id/stop', { close: maybe(yes) }),
    handoff: route('POST /chat/:id/handoff'),
    // Provider profiles (threat model "Provider profiles"): the daemon checks the body and never sends a key back.
    profiles: route('GET /profiles'),
    profileSave: route('POST /profiles', null),
    profileRemove: route('DELETE /profiles/:id'),
    // Settings > Devices: the phones that asked and the ones signed in; the page names an id, never a route.
    devices: route('GET /devices'),
    deviceApprove: route('POST /devices/enrollments/:id/approve'),
    deviceRefuse: route('POST /devices/enrollments/:id/refuse'),
    deviceRemove: route('POST /devices/:id/revoke'),
    ...projectRoutes(uuid),
    // An agent's sign-in command typed into a new terminal; the daemon holds the commands, the page only names one.
    agentTerminal: route('POST /setup/agent-terminal', { agent: oneOf(...AGENT_IDS), action: oneOf('login') }),
    // The wizard's check of the agents picked: each agent this P9 knows, on or off.
    installAgents: body => Object.keys(body).length > 0 && route('POST /setup/agents', Object.fromEntries(AGENT_IDS.map(agent => [agent, maybe(flag)])))(body),
    // The Updates popover: the agents' own programs, and one's own update command run by the daemon. latest false: the
    // sidebar arrow's read, which does not ask npm.
    programs: route('GET /setup/programs', { latest: oneOf(undefined, false) }),
    // An agent id's shape only (a phone has no catalog here); the daemon updates only the programs it lists.
    updateProgram: route('POST /setup/programs/update', { agent: matching(/^[a-z][a-z0-9-]{0,31}$/) }),
    // A system package's admin command typed into a terminal; the daemon holds the commands, the page only names one.
    adminTerminal: route('POST /setup/admin-terminal', { id: oneOf('tmux', 'ssh') }),
    // A worker's notes file (SECURITY.md § Sprint files): read-only; the daemon builds the name from the chat's parent and key.
    notes: route('GET /chat/:id/notes'),
    image: route('GET /chat/:id/images/:hash', { hash: digest }),
    // An agent's picture by its place in the events (the daemon's shot: "cursor/n"), fetched when it scrolls into view.
    shot: route('GET /chat/:id/shots/:shot', { shot: matching(/^\d{1,15}\/\d{1,2}$/) }),
    lock: route('GET /agent-lock'),
    agents: route('GET /agents'), // the catalog the setup wizard reads
    // The wizard's paths ride as plain text (the daemon parses them as settings.json would): GET /setup's plan for them;
    // {} is the settings file's paths, or the starter set in an empty folder.
    setup: route('GET /setup', Object.fromEntries(['primary', 'registry', 'waiting', 'scripts_root'].map(key => [key, maybe(short)]))),
    missionFiles: route('GET /setup/settings'),
    saveMissionFiles: body => settingsChange(body) && ['POST', '/setup/settings', body],
    setLock: route('POST /agent-lock', null),
    stopAll: route('POST /stop-all'),
    // Settings, each checked by the daemon: who may start workers, what new chats start in, who writes commit and PR text,
    // the notices, the hours until a chat is archived, Suggest my next message, and the idle stop.
    delegation: readOrSave('/delegation'),
    newChatDefaults: readOrSave('/start-defaults'),
    gitWriter: readOrSave('/git-writer'),
    notices: readOrSave('/notices'),
    autoArchive: readOrSave('/auto-archive'),
    nextMessage: readOrSave('/next-message'),
    idleStop: readOrSave('/idle-stop'),
    memoryLimit: readOrSave('/memory-limit'),
    stopCommand: route('POST /chat/:id/stop-command', { pid: Number.isSafeInteger, start: text }),
    // Asks (asks.mjs): the open ones (one chat's with chat; answered and withdrawn too with all), an answer, a dismiss, the switch.
    asks: ({ all, ...rest }) => route('GET /asks', { chat: maybe(uuid), state: maybe(text) })({ ...rest, ...(all && { state: 'all' }) }),
    answerAsk: route('POST /asks/:id/answer', null),
    withdrawAsk: route('POST /asks/:id/withdraw'),
    asksSetting: body => route('POST /asks/setting', 'warm' in body ? { warm: flag } : { on: flag })(body),
    // The front chat (chat.mjs): its switch, name and the open one. Saved one at a time: the switch, whether it may wake
    // stopped chats, or one of its two prompts (text null: the shipped one).
    front: route('GET /front'),
    frontSetting: body => route('POST /front/setting', 'on' in body ? { on: flag } : 'wake' in body ? { wake: flag } : { prompt: oneOf('front', 'lane'), text: orNull(text) })(body),
  };
};
// The actions the page and a phone may ask for: every one in the table, and the chat moves (move-routes.mjs, by name: a phone
// loads that module only when a chat is sent).
export const NEXT_ACTIONS = [...Object.keys(chatRoutes([])), 'moveState', 'moveAway', 'movePart', 'moveDone', 'movePut', 'moveCancel', 'moveLand'];
