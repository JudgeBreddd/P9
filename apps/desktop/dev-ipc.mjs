// Dev Focus's IPC: config, guarded save and create, host paths, Open in VS Code, and opening files from the p9 command. Split out of main.mjs's createDesktop (F9) with no change in behaviour; names that stay in createDesktop come in through outer.
import { ipcMain, app } from 'electron';
import { daemonRequest, health } from '../../scripts/teh.mjs';
import { hostWritable, openInCode } from './editor-host.mjs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';

export function devIpc(outer) {
  ipcMain.handle('p9dev:config', async (event, ...args) => {
    if (!outer.fromDev(event) || args.length) throw new Error('ipc-sender-refused');
    return { ...(await outer.openDev()), look: outer.look };
  });
  // A folder outside the workspace: the write names the root this page was opened on, so the daemon refuses it once Dev Focus has
  // moved on. A restarted daemon has forgotten the root: set it again once, while it is still the open folder.
  const devWrite = async (method, body, route = '/files') => {
    const served = outer.devServing, write = () => daemonRequest(outer.state, method, route, served?.outside ? { ...body, root: served.path } : body);
    const result = await write();
    if (result.body?.error !== 'dev-root-unset' || served !== outer.devFolder) return result;
    if ((await daemonRequest(outer.state, 'POST', '/dev/root', { path: served.path })).status !== 200) return result;
    return write();
  };
  // Every editor save is the daemon's guarded save: the expected hash is what the editor loaded, so a disk change is a conflict.
  ipcMain.handle('p9dev:save', async (event, ...args) => {
    const [input] = args;
    if (!outer.fromDev(event) || args.length !== 1 || !input || typeof input.path !== 'string' || !/^[0-9a-f]{64}$/.test(input.hash ?? '') || typeof input.content !== 'string') throw new Error('ipc-sender-refused');
    if (!outer.state) return { kind: 'failed', error: 'daemon-unavailable' };
    try { return (await devWrite('PUT', { path: input.path, hash: input.hash, content: input.content })).body; }
    catch { return { kind: 'failed', error: 'daemon-unavailable' }; }
  });
  ipcMain.handle('p9dev:create', async (event, ...args) => {
    const [input] = args;
    if (!outer.fromDev(event) || args.length !== 1 || !input || typeof input.path !== 'string' || typeof input.content !== 'string') throw new Error('ipc-sender-refused');
    if (!outer.state) return { kind: 'failed', error: 'daemon-unavailable' };
    try {
      const result = await devWrite('POST', { path: input.path, content: input.content });
      return result.status === 201 ? result.body : { kind: 'failed', error: result.body?.error ?? String(result.status), locked: result.body?.locked };
    } catch { return { kind: 'failed', error: 'daemon-unavailable' }; }
  });
  // The file explorer's New Folder, rename and delete: the daemon's guarded /files routes, as save and create. Keys sorted.
  const explorer = { mkdir: ['POST', ['path'], (input) => ({ path: input.path, folder: true })], rename: ['PATCH', ['path', 'to']], delete: ['POST', ['hash', 'path'], undefined, '/files/remove'],
    // A whole folder, only in a folder opened outside the workspace (the daemon refuses it in the workspace).
    renameFolder: ['PATCH', ['path', 'to'], (input) => ({ ...input, folder: true })], deleteFolder: ['POST', ['path'], (input) => ({ path: input.path, folder: true }), '/files/remove'],
    // Delete permanently (VS Code's Shift+Delete): the same routes with permanent, no trash or recovery copy.
    deletePermanently: ['POST', ['hash', 'path'], (input) => ({ ...input, permanent: true }), '/files/remove'],
    deleteFolderPermanently: ['POST', ['path'], (input) => ({ path: input.path, folder: true, permanent: true }), '/files/remove'] };
  for (const [op, [method, keys, shape = (input) => input, route]] of Object.entries(explorer)) ipcMain.handle('p9dev:' + op, async (event, ...args) => {
    const [input] = args;
    if (!outer.fromDev(event) || args.length !== 1 || !input || Object.keys(input).sort().join() !== keys.join() || keys.some((key) => typeof input[key] !== 'string')) throw new Error('ipc-sender-refused');
    if (!outer.state) return { kind: 'failed', error: 'daemon-unavailable' };
    try {
      const result = await devWrite(method, shape(input), route);
      return result.status < 300 ? result.body : { kind: 'failed', error: result.body?.error ?? result.body?.kind ?? String(result.status), locked: result.body?.locked };
    } catch { return { kind: 'failed', error: 'daemon-unavailable' }; }
  });
  ipcMain.handle('p9dev:host-path', async (event, ...args) => {
    if (!outer.fromDev(event) || args.length !== 2 || typeof args[0] !== 'string' || !['write', 'name'].includes(args[1])) throw new Error('ipc-sender-refused');
    if (outer.serverHost) {
      // The editor's data folder is on the server: its daemon checks the path there.
      const answer = await daemonRequest(outer.state, 'POST', '/dev/editor/writable', { path: args[0], kind: args[1] }).catch(() => null);
      return answer?.status === 200 && answer.body?.ok === true;
    }
    const host = await outer.editorHost?.catch(() => null);
    return Boolean(host) && hostWritable(host.data, args[0], args[1]);
  });
  ipcMain.handle('p9dev:open-in-code', async (event, ...args) => {
    const [input] = args;
    if (!outer.fromDev(event) || args.length !== 1 || !input) throw new Error('ipc-sender-refused');
    const config = await outer.openDev();
    if (config.error) return { ok: false, error: config.error };
    if (config.server) return { ok: false, error: 'server-mode' };
    return openInCode({ workspace: config.workspace, name: input.name, line: input.line, reason: input.reason });
  });
  // p9 edit / p9 diff (threat model row 14). Anything running under the same user account can start a second instance, so this is the boundary:
  // exact shape, absolute paths, real path a regular file inside the workspace's real path. It only opens; saving stays guarded.
  const checkOpen = async data => {
    if (!outer.state || !data || typeof data !== 'object' || Array.isArray(data)) return null;
    const keys = Object.keys(data).sort().join(',');
    const edit = data.open === 'edit' && keys === 'line,open,path' && Number.isSafeInteger(data.line) && data.line >= 1 && data.line <= 10000000;
    if (!edit && !(data.open === 'diff' && keys === 'a,b,open')) return null;
    const root = (await realpath((await health(outer.state)).workspace)) + path.sep;
    const name = async file => {
      if (typeof file !== 'string' || !path.isAbsolute(file)) return null;
      try {
        const real = await realpath(file);
        return real.startsWith(root) && (await stat(real)).isFile() ? real.slice(root.length).split(path.sep).join('/') : null;
      } catch { return null; }
    };
    const names = await Promise.all(edit ? [name(data.path)] : [name(data.a), name(data.b)]);
    if (names.includes(null)) return null;
    return edit ? { open: 'edit', name: names[0], line: data.line } : { open: 'diff', a: names[0], b: names[1] };
  };
  const deliver = () => { while (outer.devReady && outer.queued.length) outer.devView.webContents.send('p9dev:open', outer.queued.shift()); };
  // F10 PR B on a remote: the files are there, so its daemon is asked. The path must be in its workspace, and the folder listing
  // there (its own checks: no .., no locked folder) must have the name as a file. Answers what checkOpen answers.
  const checkRemote = async ({ path: file, line }) => {
    if (typeof file !== 'string' || !Number.isSafeInteger(line) || line < 1 || line > 10000000) return null;
    const ws = String((await health(outer.state)).workspace).replace(/\/$/, '');
    file = path.posix.normalize(file); // round 2: a chat in a subfolder may name ./kept.md; the daemon's listing refuses . and .. (an absolute path keeps no ..)
    if (!file.startsWith(ws + '/')) return null;
    const name = file.slice(ws.length + 1), cut = name.lastIndexOf('/');
    const listed = await daemonRequest(outer.state, 'GET', '/files/list?path=' + encodeURIComponent(cut < 0 ? '' : name.slice(0, cut)));
    return listed.status === 200 && listed.body?.entries?.some(e => e.name === name.slice(cut + 1) && !e.dir) ? { open: 'edit', name, line } : null;
  };
  // The checked request, or null when refused.
  const request = async (data, check = checkOpen) => {
    const checked = await check(data).catch(() => null);
    if (!checked) { console.error('p9: open request refused'); return null; }
    outer.queued.push(checked);
    // Names are workspace-relative: a folder outside it goes back to the workspace first (the new page's open-ready delivers).
    if (outer.devFolder?.outside) { daemonRequest(outer.state, 'POST', '/dev/root', { path: null }).catch(() => null); outer.devToWorkspace(); }
    if (outer.window.isMinimized()) outer.window.restore();
    outer.window.show();
    outer.window.focus();
    outer.window.webContents.send('p9:focus', 'dev');
    deliver();
    return checked;
  };
  app.on('second-instance', (_event, _argv, _cwd, data) => { if (data && Object.keys(data).length) request(data); });
  // Changes > Open in Dev, from the loaded page (the old screen or /next), through the same checks as p9 edit (checkOpen: an absolute path whose
  // real path is a regular file inside the workspace, a line from 1), or on a remote its daemon's (checkRemote).
  ipcMain.handle('p9:open-in-dev', async (event, ...args) => {
    const [input] = args;
    if (!outer.fromPage(event) || args.length !== 1 || !input || typeof input !== 'object') throw new Error('ipc-sender-refused');
    const checked = await request({ open: 'edit', path: input.path, line: input.line }, outer.serverHost ? checkRemote : checkOpen);
    return checked ? { ok: true, name: checked.name, line: checked.line } : { ok: false };
  });
  ipcMain.handle('p9dev:open-ready', (event, ...args) => {
    if (!outer.fromDev(event) || args.length) throw new Error('ipc-sender-refused');
    outer.devReady = true;
    deliver();
    return { ok: true };
  });
  // O294: what the editor page shows: tabs (open editor tabs), list (the side bar's width, 0 when hidden) and rest (the width
  // of what stays beside it: the icon strip, the secondary bar). Three bounded whole numbers, rebuilt here, go on to the shell,
  // which sizes the view from them. The answer says whether the shell now shows the view files-only: the view's width then, or false.
  ipcMain.handle('p9dev:files', (event, ...args) => {
    const s = args[0], whole = n => Number.isSafeInteger(n) && n >= 0 && n <= 100000;
    if (!outer.fromDev(event) || args.length !== 1 || !s || typeof s !== 'object' || !whole(s.tabs) || !whole(s.list) || !whole(s.rest)) throw new Error('ipc-sender-refused');
    outer.devFiles = { tabs: s.tabs, list: s.list, rest: s.rest };
    outer.window.webContents.send('p9:dev-files', outer.devFiles);
    return { ok: true, only: outer.devOnly };
  });
  // F10 PR C2: Send to chat from Dev. The page names a workspace file, relative to the folder it was served (and the lines picked,
  // with their text); main makes the path whole from that folder, as the agent reads it, and hands it to the shell, which puts
  // it in the side chat's box as a chip. Nothing is sent from here.
  ipcMain.handle('p9dev:to-chat', async (event, ...args) => {
    const x = args[0], keys = x && typeof x === 'object' && !Array.isArray(x) ? Object.keys(x).sort().join(',') : '', name = x?.name;
    const line = n => Number.isSafeInteger(n) && n >= 1 && n <= 10000000;
    // #612 r1: the folder the Dev page was served from, kept by main when it served it (no wait, so the chip goes to the chat
    // picked when Send to chat was), and that folder's own platform's rules: a Windows folder (a drive or a \\server share)
    // splits names on both slashes and refuses a drive, any other splits on / only (a backslash is part of a name).
    const base = outer.devRoot, win = typeof base === 'string' && /^([a-zA-Z]:[\\/]|\\\\)/.test(base);
    const plain = typeof name === 'string' && name && name.length <= 4096 && !name.includes('\0') && !(win ? /^([\\/]|[a-zA-Z]:)/ : /^\//).test(name)
      && !name.split(win ? /[\\/]/ : '/').some(part => part === '' || part === '.' || part === '..');
    // The lines picked, with their text. The message's real cap is checked in the shell, on the message as it is built (helpers
    // overCap); here only the bound no message can pass: text over 100,000 characters (the daemon's MAX_TEXT) never fits.
    const lines = keys === 'from,name,text,to' && typeof x.text === 'string' && line(x.from) && line(x.to) && x.from <= x.to;
    if (!outer.fromDev(event) || args.length !== 1 || !plain || !(keys === 'name' || lines)) throw new Error('ipc-sender-refused');
    if (lines && x.text.length > 100000) return { ok: false, error: 'too-long' };
    if (!base) return { ok: false, error: 'no-workspace' };
    const file = (win ? path.win32 : path.posix).join(base, name);
    outer.window.webContents.send('p9:to-chat', lines ? { path: file, lines: x.from === x.to ? String(x.from) : x.from + '-' + x.to, text: x.text } : { path: file });
    return { ok: true };
  });
  return { request };
}
