// Dev Focus's Open Folder (threat model rows 41 and 50): the shape check main runs on a server path typed in Server mode, and the
// words the editor page shows for each refusal. One module for both, so they never disagree; no node imports (the page bundles it).

// A typed server path: absolute, POSIX, at most 4096 characters, no NUL; normalised with the server's rules (slash), whatever
// this computer runs. Whether it is inside the workspace is the server's answer on its real path (POST /dev/root, check).
export function serverPath(typed) {
  if (typeof typed !== 'string' || !typed.trim() || typed.length > 4096 || typed.includes('\0')) return { error: 'request-refused' };
  if (!typed.trim().startsWith('/')) return { error: 'path-not-absolute' };
  const parts = [];
  for (const part of typed.trim().split('/')) if (part === '..') parts.pop(); else if (part && part !== '.') parts.push(part);
  return { real: '/' + parts.join('/') };
}

// The page's words for an Open Folder refusal. server: the reply came from Server mode, so "there" is the server.
export function folderError(error, server) {
  const there = server ? ' on the server' : '';
  return {
    'root-refused': 'P9 keeps that folder private' + there + '. Choose a project folder or use Recovery for saved copies.',
    'folder-confirmation-required': 'This folder changed while you were reviewing it' + there + '. Pick it again to review its current path.',
    'root-not-found': 'No folder at that path' + there + '.',
    'path-not-absolute': 'Type the folder\'s full path on the server, starting with /.',
    'request-refused': 'That is not a folder path P9 can open.',
    'daemon-unavailable': server ? 'The server is not answering through the tunnel. P9 reconnects on its own; try again in a few seconds.'
      : 'P9\'s background service is not answering. Try again in a few seconds.',
    'daemon-outdated': 'The P9' + (server ? ' on the server' : '') + ' is older than this app and cannot open other folders yet. Update it first.',
  }[error] ?? 'P9 could not open that folder' + there + ' (' + error + ').';
}

// The words for a refusal from the guarded New folder, rename and delete routes (POST /files, PATCH /files, POST
// /files/remove), by the reply's error or kind: Dev Focus's explorer and the /next Files panel show the same ones.
const EXPLORER_WORDS = {
  'sign-in-file': 'P9 keeps the usual sign-in and key files closed on the phone; a folder named .docker or .config counts by its name alone, and the terminal can move or delete it', 'request-refused': 'a locked name, a link, or a folder outside this one', 'unsafe-file': 'it is a link or has another name (a hard link)',
  'network-path': 'on the phone, a network path opens only in the workspace, your home folder, the chat\'s folders or a mapped drive whose computer can be found',
  gone: 'it is no longer there', 'not-found': 'it is no longer there', changed: 'it changed on disk since it was read', 'private-folder': "it is in P9's own folders",
  'file-exists': 'that name is taken', 'registry-read-only': 'File protection keeps it read-only', 'too-big': 'it is over 2 MB; use the terminal',
  'daemon-unavailable': 'P9 did not answer; try again', 'dev-root-changed': 'the folder changed; open it again', 'dev-root-unset': 'the outside folder closed; open it again',
  'folder-in-workspace': 'P9 renames and deletes whole folders only in a folder you opened outside the workspace, and never the workspace or a folder holding it; use the terminal here',
  'into-itself': 'a folder cannot move into itself', 'file-open': 'a file inside is open in another program; close it and try again', 'recovery-elsewhere': "P9's recovery folder is on another drive, so it cannot keep a copy; use the terminal",
  'other-drive': 'that folder is on another drive; use the terminal' };
// Where a delete went, by the reply's where: Dev Focus's status bar and the /next Files panel say the same.
export const deletedWords = (where) => ({ trash: 'Moved to the trash', recovery: "Kept in P9's recovery folder for 2 hours (no system trash here)",
  gone: 'Deleted permanently' })[where] ?? 'Deleted';
// locked: the name File protection refused (the reply's locked), said by name with the setting that turns it off.
export const explorerWords = (code, locked) => typeof locked === 'string'
  ? `"${locked}" is a name File protection locks (_private, .env files, .git, secrets); File protection is in Settings, Security`
  : EXPLORER_WORDS[code] ?? code;

// A name typed for a new file or folder or a rename: one name in the shown folder, as the routes take each part of a path.
// null when it may be sent; the routes check it again (locked names, links, the folder). The limit is in bytes, as file
// systems count it.
export const explorerName = (typed) => typeof typed !== 'string' || !typed || typed === '.' || typed === '..' || /[\\/\0]/.test(typed)
  || new TextEncoder().encode(typed).length > 255 ? 'Type one name, with no / or \\ (not . or ..), at most 255 bytes long.' : null;

// "Don't ask again" on Trust this folder? (U2; review 2 L4): kept per place, 'local' or the server's host, in p9-trust.json's
// text. A check that finds the mode off drops that place's flag, so turning the mode on again asks again. An older file with
// one global trustOutside: true trusts nowhere.
const places = (text) => { try { const all = JSON.parse(text)?.trustOutside; return all && typeof all === 'object' && !Array.isArray(all) ? all : {}; } catch { return {}; } };
export const trusted = (text, place) => places(text)[place] === true;
// The file's new text, or null when nothing changes.
export function setTrust(text, place, on) {
  const all = { ...places(text) };
  if ((all[place] === true) === on) return null;
  if (on) all[place] = true; else delete all[place];
  return JSON.stringify({ trustOutside: all }) + '\n';
}

// Unrestricted mode (v0.1.6 U2/U4): the daemon's own predicate, agent lock off and File protection off. Any failure reads as off,
// and off drops this place's "Don't ask again" (L4). get(path) is a GET to this window's daemon; untrust() drops the flag.
export async function unrestricted(get, untrust) {
  const [lock, files] = await Promise.all([get('/agent-lock'), get('/file-protection')]).catch(() => []);
  const loose = lock?.body?.on === false && files?.body?.on === false;
  if (!loose) await untrust();
  return loose;
}

// The same checked target and warning are shown by the native desktop dialog and the web clients.
export function wideFolderWarning(path, machine, kind, agent) {
  const target = kind ?? (path === '/' || /^[a-z]:[/\\]$/i.test(path) ? 'drive' : /^[/\\]{2}[^/\\]+[/\\][^/\\]+[/\\]?$/u.test(path) ? 'share' : 'folder');
  const name = path.split(/[/\\]/).filter(Boolean).at(-1) ?? path;
  const title = `Open all of ${path} on ${machine ?? 'this computer'}?`;
  const body = `P9 can show and change files throughout this ${target}. P9's file views hide protected files. Terminals and editor extensions have their own access.`;
  const volume = target === 'drive' ? 'This is a whole drive.' : '';
  const risk = agent ? `The agent works in this whole ${target}. In some modes it can change files anywhere in it without asking. P9 can't stop its commands from reading or changing your keys and saved logins.` : '';
  const open = { drive: 'Open whole drive', share: 'Open share', folder: `Open ${name}` }[target];
  return { title, body, volume, risk, open };
}

// New chat folder (threat model row 24), after the system dialog: an inside folder relative to the workspace, or an outside one
// only for a new chat (setup false): in Unrestricted mode, or once the user allows that one folder (allow:
// allowFolder below, given for the chat's own folder pick alone). The daemon checks it again when the chat is made.
export async function chatFolder(root, real, sep, setup, loose, allow = async () => null) {
  if (real === root) return '';
  if (real?.startsWith(root + sep)) return real.slice(root.length + 1).split(sep).join('/');
  if (!real || setup) return null;
  return await loose() ? real : allow(real);
}

// The question for a chat's folder outside the workspace, with both restrictions on: the folder's daemon-checked path, or null when P9
// may not use it (refused before the question), { failed: true } when the daemon could not say, or undefined on Cancel, which changes
// nothing. The yes is for that folder and the chat that replaces the empty one, chat; the daemon keeps it (POST /chat-folder), and the page is never asked or told how.
export const PROJECT_YES = 'Every chat in this project can work in this folder until you take it back on the project\'s page.';
export async function allowFolder(o, real, chat, use = 'work') {
  const project = use === 'project', scope = project ? {} : { chat, use };
  const send = body => o.request('POST', project ? '/project-folder' : '/chat-folder', { ...body, ...scope }).catch(o.failedReply);
  const found = await send({ path: real, check: true });
  const no = r => [403, 404].includes(r.status) && /^root-/.test(r.body?.error) ? null : { failed: true };
  if (found.status !== 200) return no(found);
  if (!found.body.bypass) { // a project's folder is asked about here only when it is wide: picking it is the yes
    const wide = found.body.wide && wideFolderWarning(found.body.folder, found.body.machine, found.body.wideKind, true);
    const { response } = await o.ask({ type: wide ? 'error' : 'warning', title: wide ? wide.title : 'Use a folder outside the workspace?',
      message: wide ? wide.title : 'Let this chat work in ' + found.body.folder + '?',
      detail: wide ? [wide.body, wide.volume, wide.risk, project && PROJECT_YES].filter(Boolean).join('\n\n') : 'This lets this chat and copies you make of it use this folder.',
      buttons: wide ? ['Cancel', 'Choose a folder instead', wide.open] : ['Cancel', 'Use this folder'],
      defaultId: 0, cancelId: 0, noLink: true });
    if (wide && response === 1) return o.chooseAgain?.();
    if (response !== (wide ? 2 : 1)) return undefined;
  }
  const set = await send({ path: found.body.folder, token: found.body.token });
  if (set.status !== 200) return no(set);
  return set.body.folder === found.body.folder ? set.body.folder : null; // only the folder the question named
}

// Dev Focus's Open Folder (threat model row 41): the native picker, then a folder inside the workspace opens at once; one outside
// it asks first, naming the folder, and the daemon checks it (POST /dev/root) before the editor shows it. Server mode (rows 41/50
// adds): the picker would list this computer's folders, so the page asks for the server path (one string, only then) and
// serverPath checks it with the server's rules; the rest is the same, through the tunnel. A refusal names its own reason.
// o is main's side, read when used: server (the host or null), health(), request(method, path, body) to the daemon, failedReply,
// realpath, pick(options) and ask(options) (the native dialogs), folder and setFolder (Dev Focus's folder), loose(), trustAll(),
// trust(on), platform, sep, and reopen() (the new folder's editor page, after the reply).
// given: a folder already chosen (the project menu's Open in Dev Focus: the chat's folder, absolute on the daemon's machine) in
// place of the picker or the typed path; the rest is the same. Dev Focus already on that folder opens nothing again.
export async function openFolder(o, args, given = null) {
  const fail = error => ({ error, server: Boolean(o.server) });
  const status = await o.health().catch(() => null);
  if (!status?.workspace) return fail('daemon-unavailable');
  let workspace, real, checked, key = p => p, sep = '/';
  if (o.server) {
    if (!args.length && !given) return { pathNeeded: true, value: o.folder?.path ?? status.workspace };
    const typed = serverPath(given ?? args[0]);
    if (typed.error) return fail(typed.error);
    // Where it really is, from the server (a link inside the workspace may point outside); the check sets nothing.
    const found = await o.request('POST', '/dev/root', { path: typed.real, check: true }).catch(o.failedReply);
    if (found.status !== 200) return fail(found.body?.error === 'request-refused' ? 'daemon-outdated' : found.body?.error ?? 'daemon-unavailable');
    checked = found.body;
    ({ workspace, root: real } = checked);
  } else {
    workspace = await o.realpath(status.workspace);
    const pick = given ? { filePaths: [given] } : await o.pick({ title: 'Open Folder', buttonLabel: 'Open', properties: ['openDirectory'], defaultPath: o.folder?.path ?? workspace });
    if (pick.canceled || !pick.filePaths[0]) return { ok: false };
    real = await o.realpath(pick.filePaths[0]).catch(() => null);
    if (!real) return fail('root-not-found');
    key = p => o.platform === 'win32' ? p.toLowerCase() : p; sep = o.sep; // Windows paths compare without case.
  }
  const outside = key(real) !== key(workspace) && !key(real).startsWith(key(workspace) + sep);
  const open = o.folder ? key(o.folder.outside ? o.folder.path : workspace + o.folder.tail) : key(workspace);
  if (given && key(real) === open) return { ok: true };
  let set; // the daemon's answer: the root as it stores it, which saves must name exactly
  if (outside) {
    if (!checked) {
      const found = await o.request('POST', '/dev/root', { path: real, check: true }).catch(o.failedReply);
      if (found.status !== 200) return fail(found.body?.error === 'request-refused' ? 'daemon-outdated' : found.body?.error ?? 'daemon-unavailable');
      checked = found.body;
    }
    const trusted = await o.trustAll();
    if (!trusted && !checked.remembered) {
      const machine = checked.machine ?? o.server ?? 'this computer';
      const wide = checked.wide && wideFolderWarning(checked.root, machine, checked.wideKind, false);
      const { response } = await o.ask({
        type: wide ? 'error' : 'warning',
        title: wide ? wide.title : 'Open a folder outside the workspace?',
        message: wide ? wide.title : 'Open ' + checked.root + ' on ' + machine + '?',
        detail: wide ? [wide.body, wide.volume].filter(Boolean).join('\n\n')
          : "It is outside the workspace. Saves there still go through P9's guarded save.",
        buttons: wide ? ['Cancel', 'Choose a folder instead', wide.open] : ['Cancel', 'Open folder'],
        defaultId: 0, cancelId: 0, noLink: true,
      });
      if (wide && response === 1 && !given) return o.server ? { pathNeeded: true, value: checked.root } : openFolder(o, []);
      if (response !== (wide ? 2 : 1)) return { ok: false };
    }
    set = await o.request('POST', '/dev/root', { path: checked.root, ...(trusted ? { trusted: true } : checked.grant ? { grant: checked.grant } : {}) }).catch(o.failedReply);
    if (set.status !== 200) return fail(set.body?.error ?? 'daemon-unavailable');
  } else if (o.folder?.outside) await o.request('POST', '/dev/root', { path: null }).catch(() => null);
  // Inside: kept as the part after the workspace, so the page gets the daemon's own spelling of it (Windows case, a linked workspace).
  o.setFolder(key(real) === key(workspace) ? null : { path: outside ? set.body.root : real, outside, tail: real.slice(workspace.length) });
  o.reopen();
  return { ok: true };
}
