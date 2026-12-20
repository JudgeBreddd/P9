// Dev Focus: Monaco + VS Code services (the phase-2 editor, docs/spike-decision.md) against the desktop's loopback editor host.
// Every write P9's editor makes inside the workspace goes through window.p9dev.save, which the desktop sends to the daemon's
// guarded save (packages/files). Writes extensions, terminals or language servers make on the host are "runs as you, not guarded".
import { initialize, getService, IFileService, IThemeService, IExtensionService, ITextFileService, IFileDialogService, IStorageService, IWorkbenchLayoutService } from '@codingame/monaco-vscode-api';
import getWorkbench from '@codingame/monaco-vscode-workbench-service-override';
import { explorerWords, deletedWords, folderError } from '../desktop/dev-folder.mjs';
import { MAX_BYTES } from '../../packages/protocol/index.mjs';
import getModel from '@codingame/monaco-vscode-model-service-override';
import getAuthentication from '@codingame/monaco-vscode-authentication-service-override';
import getTesting from '@codingame/monaco-vscode-testing-service-override';
import getTask from '@codingame/monaco-vscode-task-service-override';
import getGallery from '@codingame/monaco-vscode-extension-gallery-service-override';
import { createIndexedDBProviders } from '@codingame/monaco-vscode-files-service-override';
import getConfiguration, { initUserConfiguration } from '@codingame/monaco-vscode-configuration-service-override';
import getExtensions from '@codingame/monaco-vscode-extensions-service-override';
import getRemote from '@codingame/monaco-vscode-remote-agent-service-override';
import getSearch from '@codingame/monaco-vscode-search-service-override';
import getTerminal from '@codingame/monaco-vscode-terminal-service-override';
import getScm from '@codingame/monaco-vscode-scm-service-override';
import getDebug from '@codingame/monaco-vscode-debug-service-override';
import getStorage from '@codingame/monaco-vscode-storage-service-override';
import getWorkingCopy from '@codingame/monaco-vscode-working-copy-service-override';
import getKeybindings from '@codingame/monaco-vscode-keybindings-service-override';
import getTextmate from '@codingame/monaco-vscode-textmate-service-override';
import getLanguages from '@codingame/monaco-vscode-languages-service-override';
import getTheme from '@codingame/monaco-vscode-theme-service-override';
import getNotifications from '@codingame/monaco-vscode-notifications-service-override';
import getOutput from '@codingame/monaco-vscode-output-service-override';
import getTrust from '@codingame/monaco-vscode-workspace-trust-service-override';
import getExplorer from '@codingame/monaco-vscode-explorer-service-override';
import { registerExtension, ExtensionHostKind } from '@codingame/monaco-vscode-api/extensions';
import { URI } from '@codingame/monaco-vscode-api/vscode/vs/base/common/uri';
import { RemoteFileSystemProviderClient } from '@codingame/monaco-vscode-remote-agent-service-override/vscode/vs/workbench/services/remote/common/remoteFileSystemProviderClient';
import 'vscode/localExtensionHost';
import { DEFAULT_EDITOR_MIN_DIMENSIONS } from '@codingame/monaco-vscode-api/vscode/vs/workbench/browser/parts/editor/editor';
import '@codingame/monaco-vscode-theme-defaults-default-extension';
import '@codingame/monaco-vscode-typescript-basics-default-extension';
import '@codingame/monaco-vscode-python-default-extension';
import '@codingame/monaco-vscode-markdown-basics-default-extension';
import '@codingame/monaco-vscode-json-default-extension';
import '@codingame/monaco-vscode-css-default-extension';
import '@codingame/monaco-vscode-shellscript-default-extension';
import EditorWorker from '@codingame/monaco-vscode-editor-api/esm/vs/editor/editor.worker?worker';
import TextmateWorker from '@codingame/monaco-vscode-textmate-service-override/worker?worker';

const status = document.querySelector('#status');
const config = await window.p9dev.config();
if (config.error) { status.textContent = 'Dev Focus is unavailable: ' + config.error; throw new Error(config.error); }
window.MonacoEnvironment = { getWorker: (_, label) => (label === 'TextMateWorker' ? new TextmateWorker() : new EditorWorker()) };
const authority = '127.0.0.1:' + config.port;
// Windows: remote URIs carry C:\Users\x as /c:/Users/x, and the REH and the workbench do not agree on the drive letter's
// case. Paths are compared in URI form with it lower-cased, and handed to main as Windows paths again.
const win = /^[A-Za-z]:\\/.test(config.workspace);
const uriPath = file => (win ? '/' + file.replaceAll('\\', '/') : file);
const same = file => (win ? file.replace(/^\/([A-Za-z]):/, (_, drive) => '/' + drive.toLowerCase() + ':') : file);
const hostFile = file => (win ? file.slice(1).replaceAll('/', '\\') : file);
// The folder shown: Open Folder's choice, or the workspace. Saves are relative to config.workspace (the workspace, or the
// folder outside it that main set as the daemon's Dev root).
const root = URI.from({ scheme: 'vscode-remote', authority, path: uriPath(config.folder ?? config.workspace) });
const guardRoot = URI.from({ scheme: 'vscode-remote', authority, path: uriPath(config.workspace) });
await createIndexedDBProviders();
const heavy = Object.fromEntries(['node_modules', '.venv', 'venv', '__pycache__', '.cache', 'dist', 'build', '.astro', '.git/objects', '.git/subtree-cache']
  .map(folder => ['**/' + folder + '/**', true]));
await initUserConfiguration(JSON.stringify({ 'workbench.colorTheme': 'P9 Prime', 'workbench.startupEditor': 'none', 'workbench.editor.enablePreview': false,
  'files.hotExit': 'onExitAndWindowClose', 'workbench.localHistory.enabled': false, 'security.workspace.trust.enabled': false,
  'extensions.autoUpdate': false, 'telemetry.telemetryLevel': 'off', 'remote.extensionKind': { 'openai.codex-audio': ['workspace'] },
  // The watcher takes one inotify watch per folder and search walks every folder, so generated and dependency folders cost
  // memory for nothing. Generated and dependency folders only (packages/files HEAVY);
  // since item 23 (kept out of P9's file crawler) the tree leaves them out too.
  'files.watcherExclude': heavy, 'search.exclude': heavy, 'files.exclude': heavy, 'search.followSymlinks': false }));
const theme = registerExtension({ name: 'prime', publisher: 'p9', version: '0.0.1', engines: { vscode: '*' },
  contributes: { themes: [{ id: 'P9 Prime', label: 'P9 Prime', uiTheme: 'vs-dark', path: './prime-theme.json' },
    // The shell's Event Horizon Azure look (p9-event-horizon-azure): its own editor colours and syntax colours.
    { id: 'P9 Event Horizon Azure', label: 'P9 Event Horizon Azure', uiTheme: 'vs-dark', path: './event-horizon-azure-theme.json' }],
    // Defaults, not user settings: initUserConfiguration skips a settings file that already exists, and Alt Z still toggles wrap.
    // files.autoSave: the web workbench defaults to afterDelay, which wrote every edit a second after the last key (saving is
    // only on Ctrl S or the Save button). Off: an edit stays in the editor, with the unsaved dot on its tab, until Save.
    // terminal.integrated.gpuAcceleration (O268): the GPU renderer draws each letter tiny and faded in its wide cell, whatever the
    // font size; the page renderer draws them right. ponytail: off by default (page renderer: slower only on floods of output, and
    // no inline terminal images, which need GPU drawing);
    // a user setting can still turn it on. Revisit when the workbench's xterm GPU add-on moves past 0.20.0-beta.218.
    configurationDefaults: { 'editor.wordWrap': 'on', 'files.autoSave': 'off', 'terminal.integrated.gpuAcceleration': 'off' } } }, ExtensionHostKind.LocalProcess);
theme.registerFileUrl('./prime-theme.json', new URL('./prime-theme.json', location.href).href);
theme.registerFileUrl('./event-horizon-azure-theme.json', new URL('./event-horizon-azure-theme.json', location.href).href);

// The guard boundary, installed on the remote file provider's class before the workbench starts, so no instance of it
// ever runs unguarded. Inside the workspace: reads remember the sha256 of the bytes they got, and writes send the hash the
// editor's own text was loaded from to the guarded save, which refuses if the disk changed since. The editor host's own
// data folder (settings, extension state): unchanged, once main confirms the real path is a plain file inside it. Any other
// path fails closed, so another name for a workspace file (a symlink, a bind mount) cannot skip the guard.
const prefix = same(uriPath(config.workspace)) + '/', hostData = same(uriPath(config.data)) + '/';
const relative = uri => (same(uri.path).startsWith(prefix) ? same(uri.path).slice(prefix.length) : null);
const passThrough = uri => {
  if (uri.path.split('/').some(part => part === '.' || part === '..')) throw new Error('P9 refused a path with . or .. in it.');
  // Windows: a backslash is another separator, and a colon after the drive names an NTFS alternate stream (a.txt:x).
  if (win && /[\\:]/.test(uri.path.slice(3))) throw new Error('P9 refused a path with \\ or : in it.');
  if (relative(uri) !== null) return false;
  if (same(uri.path).startsWith(hostData)) return true;
  throw new Error('P9 writes only inside the workspace (' + config.workspace + '); ' + uri.path + ' is outside it.');
};
const sha256 = async bytes => [...new Uint8Array(await crypto.subtle.digest('SHA-256', bytes))].map(b => b.toString(16).padStart(2, '0')).join('');
// pending: the last few reads of each file (hash and text). loaded: the hash a save is based on, set only when the editor's
// own clean model resolves (below) or a save lands, so a diff, compare or extension read never moves it.
const pending = new Map(), loaded = new Map();
const lines = text => text.replace(/\r\n?/g, '\n');
const guarded = RemoteFileSystemProviderClient.prototype, base = Object.getPrototypeOf(guarded);
const baseCapabilities = Object.getOwnPropertyDescriptor(base, 'capabilities').get;
// No open/read/write handles (4), folder copy (8), read streams (16) or clones (131072): every workspace read and write uses
// readFile/writeFile below. Trash (4096) on: the explorer's Delete asks Move to Trash and Shift+Delete asks Delete
// permanently, and delete below sends which (the daemon's system trash, or its recovery folder where there is none).
Object.defineProperty(guarded, 'capabilities', { get() { return (baseCapabilities.call(this) | 4096) & ~4 & ~8 & ~16 & ~131072; }, configurable: true });
for (const op of ['open', 'write', 'readFileStream', 'copy', 'cloneFile']) guarded[op] = () => { throw new Error('P9 turned off ' + op + ' for editor files.'); };
guarded.readFile = async function (uri, ...rest) {
  const bytes = await base.readFile.call(this, uri, ...rest), name = relative(uri);
  if (name !== null) {
    let text = null;
    try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch {} // not UTF-8: P9 cannot save it anyway
    pending.set(name, [...(pending.get(name) ?? []).slice(-3), { hash: await sha256(bytes), text }]);
  }
  return bytes;
};
guarded.writeFile = async function (uri, bytes, options) {
  if (passThrough(uri)) {
    if (!(await window.p9dev.hostPath(hostFile(uri.path), 'write'))) throw new Error('P9 refused ' + uri.path + ': not a plain file inside the editor host folder.');
    return base.writeFile.call(this, uri, bytes, options);
  }
  const name = relative(uri);
  let text;
  try { text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes); } catch { throw new Error('P9 saves UTF-8 text only.'); } // a BOM stays
  // New File and Save As (create flag) go through the create-only route. A name already on disk (Save As after VS Code's
  // Replace prompt; replace or rename, as a file explorer does) is replaced by a
  // guarded save on the bytes read here, so a change on disk in between still conflicts.
  let basis = loaded.get(name);
  if (basis === undefined) {
    if (!options?.create) throw new Error('P9 saves only files it has opened.');
    const made = await window.p9dev.create(name, text);
    if (made.kind === 'created') { loaded.set(name, made.hash); return; }
    if (made.error !== 'file-exists') throw failed('create the file', made);
    basis = await sha256(await base.readFile.call(this, uri));
  }
  const result = await window.p9dev.save(name, basis, text);
  if (result.kind === 'saved') { loaded.set(name, result.hash); return; }
  if (result.kind === 'conflict') throw new Error(`P9 refused the save: the file changed on disk (${result.reason}). Your edit is kept here and in the recovery folder (${result.conflict}).`);
  throw new Error('P9 could not save: ' + (result.error ?? result.code ?? result.reason ?? 'daemon unavailable'));
};
// The file explorer's New Folder, rename (or move) and delete inside the workspace go to the daemon's guarded routes
// (packages/files: locked names refused, no link followed, the real folder inside the root, never over a name that exists).
// Delete asks first (VS Code's own question) and goes to the system trash, or the recovery folder where there is none;
// Delete permanently (useTrash false) keeps nothing. A whole folder renames or deletes only in a folder opened outside the
// workspace (the daemon refuses it in the workspace, where a folder may hold names File protection locks).
const failed = (what, result, code = result.error ?? result.kind ?? 'daemon-unavailable') => new Error(`P9 could not ${what}: ` + explorerWords(code, result.locked));
// Where a delete went, in the status bar for a few seconds.
const deleted = (name, done) => v.window.setStatusBarMessage(name.split('/').pop() + ': ' + deletedWords(done.where), 8000);
for (const op of ['rename', 'delete', 'mkdir']) guarded[op] = async function (uri, ...rest) {
  const paths = op === 'rename' ? [uri, rest[0]] : [uri], host = paths.map(passThrough);
  if (host.every(Boolean)) {
    // The editor host's data folder: these act on the last name itself (a link is renamed or deleted, never followed), so only its real folder is checked.
    for (const { path } of paths) if (!(await window.p9dev.hostPath(hostFile(path), 'name'))) throw new Error('P9 refused ' + path + ': its real folder is outside the editor host folder.');
    return base[op].call(this, uri, ...rest);
  }
  if (host.some(Boolean)) throw new Error('P9 moves files only within the workspace.');
  const name = relative(uri);
  if (op === 'mkdir') {
    const made = await window.p9dev.mkdir(name);
    if (made.kind !== 'created') throw failed('make the folder', made);
    return;
  }
  const { type, size } = await base.stat.call(this, uri);
  if (type & 2) {
    const to = op === 'rename' && relative(rest[0]), done = to ? await window.p9dev.renameFolder(name, to) : await window.p9dev.removeFolder(name, rest[0]?.useTrash === false);
    if (done.kind !== (to ? 'moved' : 'removed')) throw failed(to ? 'rename the folder' : 'delete the folder', done);
    if (!to) deleted(name, done);
    // The editor's saved hashes of files inside follow the folder (rename) or go (delete).
    for (const file of [...loaded.keys()].filter((file) => file.startsWith(name + '/'))) {
      if (to) loaded.set(to + file.slice(name.length), loaded.get(file));
      loaded.delete(file);
    }
    return;
  }
  // Delete reads the file to hash it and keeps a recovery copy: the editor's own file limit, as the daemon refuses past it.
  if (op === 'delete' && size > MAX_BYTES) throw failed('delete', { kind: 'too-big' });
  if (op === 'rename') {
    const to = relative(rest[0]), moved = await window.p9dev.rename(name, to);
    if (moved.kind !== 'moved') throw failed('rename', moved);
    if (loaded.has(name)) { loaded.set(to, loaded.get(name)); loaded.delete(name); }
    return;
  }
  // The hash of the bytes on disk now: a file changed between this read and the delete is refused, not lost.
  const removed = await window.p9dev.remove(name, await sha256(await base.readFile.call(this, uri)), rest[0]?.useTrash === false);
  if (removed.kind !== 'removed') throw failed('delete', removed);
  deleted(name, removed);
  loaded.delete(name);
};

// Open Folder: main's picker (and its confirm for a folder outside the workspace); main loads this page again on the folder it took.
// Server mode: the picker would list this computer's folders, so this lists the server's and main checks the pick (rows 41/50).
// VS Code's own remote Open Folder dialog is not in this build (no dialogs override), so this is its shape: a quick pick of
// the server's folders, read through the editor's remote file provider; type a path, or walk into folders, then Open.
const pickServerFolder = start => new Promise(resolve => {
  const pick = v.window.createQuickPick();
  Object.assign(pick, { title: 'Open Folder on the server', placeholder: 'A folder\'s full path on the server', ignoreFocusOut: true });
  let dir = null, folders = [], read = 0;
  const show = () => {
    const typed = pick.value, part = typed.slice(typed.lastIndexOf('/') + 1).toLowerCase();
    const matches = folders.filter(name => name.toLowerCase().startsWith(part)).map(name => ({ label: '$(folder) ' + name, name, alwaysShow: true }));
    pick.items = part ? (matches.length ? matches : [{ label: '$(folder-opened) Open ' + typed, path: typed, alwaysShow: true }])
      : [{ label: '$(folder-opened) Open this folder', path: dir, description: dir, alwaysShow: true },
        ...(dir === '/' ? [] : [{ label: '$(arrow-up) ..', name: '..', alwaysShow: true }]), ...matches];
  };
  const load = async next => {
    dir = next; folders = [];
    const mine = ++read;
    pick.busy = true;
    const stat = await service.resolve(URI.from({ scheme: 'vscode-remote', authority, path: next })).catch(() => null);
    if (mine !== read) return;
    pick.busy = false;
    folders = (stat?.children ?? []).filter(child => child.isDirectory).map(child => child.name).sort((a, b) => a.localeCompare(b));
    pick.validationMessage = stat ? undefined : 'P9 cannot read ' + next + ' on the server.';
    show();
  };
  const go = next => { pick.value = next === '/' ? '/' : next + '/'; load(next); };
  pick.onDidChangeValue(typed => {
    const at = typed.lastIndexOf('/');
    if (at < 0) return show();
    const folder = at === 0 ? '/' : typed.slice(0, at);
    if (folder !== dir) load(folder); else show();
  });
  pick.onDidAccept(() => {
    const [item] = pick.activeItems;
    if (!item) return;
    if (item.path) { resolve(item.path); pick.hide(); return; }
    go(item.name === '..' ? (dir.slice(0, dir.lastIndexOf('/')) || '/') : (dir === '/' ? '' : dir) + '/' + item.name);
  });
  pick.onDidHide(() => { resolve(undefined); pick.dispose(); });
  pick.show();
  go(start.replace(/\/+$/, '') || '/');
});
const openFolder = async () => {
  let result = await window.p9dev.openFolder();
  if (result.pathNeeded) {
    const typed = await pickServerFolder(result.value);
    if (!typed) return false;
    result = await window.p9dev.openFolder(typed);
  }
  if (result.error) v.window.showErrorMessage(folderError(result.error, result.server));
  return Boolean(result.ok);
};
await initialize({ ...getAuthentication(), ...getTesting(), ...getTask(), ...getGallery({ webOnly: false }), ...getConfiguration(), ...getModel(),
  ...getExtensions(), ...getRemote({ scanRemoteExtensions: true }), ...getSearch(), ...getTerminal(), ...getScm(), ...getDebug(), ...getStorage(),
  ...getWorkingCopy(), ...getKeybindings(), ...getTextmate(), ...getLanguages(), ...getTheme(), ...getNotifications(), ...getOutput(), ...getTrust(),
  // Extension pages (webviews) load from p9://webview, an origin walled off from this page and window.p9dev (threat model row 5).
  ...getExplorer(), ...getWorkbench(undefined, 'p9://webview') }, document.querySelector('#workbench'), {
  remoteAuthority: authority, connectionToken: config.token,
  // The Extensions view browses Open VSX, the same gallery the editor host installs from.
  productConfiguration: { commit: config.commit, quality: 'stable', nameShort: 'P9', nameLong: 'P9 Event Horizon',
    extensionsGallery: { serviceUrl: 'https://open-vsx.org/vscode/gallery', itemUrl: 'https://open-vsx.org/vscode/item',
      resourceUrlTemplate: 'https://open-vsx.org/vscode/unpkg/{publisher}/{name}/{version}/{path}' } },
  // Open Folder (threat model row 41): main's native picker; main loads the page again on the folder it took.
  workspaceProvider: { workspace: { folderUri: root }, trusted: true, open: async () => openFolder() }, enableWorkspaceTrust: false,
});
// The workbench stays inert (no keys, no clicks, so no Ctrl+S) until the save basis below is tracked.
const extension = registerExtension({ name: 'dev-focus', publisher: 'p9', version: '0.0.1', engines: { vscode: '*' },
  contributes: { commands: [{ command: 'p9.openInVSCode', title: 'Open in VS Code' }, { command: 'p9.sendToChat', title: 'Send to chat' },
    { command: 'p9.sendSelectionToChat', title: 'Send selection to chat' }],
  // F10 PR C2: Send to chat on a file in the list, on an editor tab, and in the editor: the whole file, or with lines picked in
  // the editor, those lines (the shell checks the message stays under what one can hold).
  menus: { 'explorer/context': [{ command: 'p9.sendToChat', when: '!explorerResourceIsFolder', group: '7_p9' }],
    'editor/title/context': [{ command: 'p9.sendToChat', group: '7_p9' }],
    'editor/context': [{ command: 'p9.sendSelectionToChat', when: 'editorHasSelection', group: '9_p9' }, { command: 'p9.sendToChat', when: '!editorHasSelection', group: '9_p9' }] } } },
  ExtensionHostKind.LocalProcess);
const v = await extension.getApi();
const service = await getService(IFileService);
await service.activateProvider(root.scheme);
if (!(service.getProvider(root.scheme) instanceof RemoteFileSystemProviderClient)) throw new Error('remote-file-provider-unguarded');
// A read becomes the save basis only when the editor's own clean model resolves from disk (open, revert, reload after a
// disk change), and only the read whose bytes are the ones the model shows (its text, line ending and BOM), so another read
// landing in between never wins. A file with mixed line endings never matches exactly; then a read with the same text counts
// only if every such read had the same bytes. No match (not UTF-8, a guessed legacy encoding, more than 4 reads in between):
// no basis, so the save is refused. A dirty model (a restored hot-exit draft) keeps its basis; with none it cannot save.
const textFiles = await getService(ITextFileService);
const promote = model => {
  const name = relative(model.resource), editor = model.textEditorModel;
  if (name === null || model.isDirty() || !editor) return;
  const reads = (pending.get(name) ?? []).filter(entry => entry.text !== null);
  const exact = (model.getEncoding() === 'utf8bom' ? '﻿' : '') + editor.getValue(1).replace(/\n/g, editor.getEOL());
  const same = lines(editor.getValue()), loose = reads.filter(entry => lines(entry.text.replace(/^﻿/, '')) === same);
  const read = reads.findLast(entry => entry.text === exact) ?? (new Set(loose.map(entry => entry.hash)).size === 1 ? loose[0] : null);
  if (read) loaded.set(name, read.hash); else loaded.delete(name);
};
textFiles.files.onDidResolve(({ model }) => promote(model));
textFiles.files.models.forEach(promote);

// "Open in VS Code": every click asks why and is logged (the Phase 8 retirement gate counts them).
// F10 PR C2: the file's name as the guard reads it (relative to the folder served, its own case kept) goes to main, which
// makes it whole and hands it to the shell's side chat. ponytail: a multi-pick in the file list sends the one clicked.
const sendToChat = async (uri, lines) => {
  const name = uri && relative(uri) !== null ? uri.path.slice(prefix.length) : null;
  if (!name) return v.window.showInformationMessage('Open a workspace file first.');
  const result = await window.p9dev.toChat(lines ? { name, ...lines } : { name }).catch(() => null);
  if (!result?.ok) v.window.showErrorMessage(result?.error === 'too-long' ? 'Selection too long for one message.' : 'Could not put it in the chat.');
};
v.commands.registerCommand('p9.sendToChat', uri => sendToChat(uri?.scheme ? uri : v.window.activeTextEditor?.document.uri));
v.commands.registerCommand('p9.sendSelectionToChat', () => {
  const editor = v.window.activeTextEditor, s = editor?.selection;
  // #637 r1: one range of lines. The command list offers this with nothing picked (no menu's condition there), and the editor
  // can hold several ranges: neither falls back to the whole file or to the first range. The notice is not returned: its
  // promise ends only when it is closed, and the command would wait on it.
  const say = text => { v.window.showInformationMessage(text); };
  if (!editor) return say('Open a workspace file first.');
  if (editor.selections.length > 1) return say('Pick one range of lines to send.');
  if (s.isEmpty) return say('Pick the lines to send first.');
  // A pick ending at the start of a line does not take that line.
  const to = s.end.line + (s.end.character === 0 && s.end.line > s.start.line ? 0 : 1);
  return sendToChat(editor.document.uri, { text: editor.document.getText(s), from: s.start.line + 1, to });
});
v.commands.registerCommand('p9.openInVSCode', async () => {
  const editor = v.window.activeTextEditor, name = editor && relative(editor.document.uri);
  if (name === null || !editor) return v.window.showInformationMessage('Open a workspace file first.');
  const reason = await v.window.showInputBox({ prompt: 'Why VS Code for this? (logged for the retirement gate)', ignoreFocusOut: true });
  if (!reason?.trim()) return;
  const result = await window.p9dev.openInCode(name, editor.selection.active.line + 1, reason.trim());
  if (!result.ok) v.window.showErrorMessage('Could not open VS Code: ' + result.error);
});
// File > Open Folder and the Explorer's button: the workbench's own dialog service is a stub here, so both go to main.
const dialogs = await getService(IFileDialogService);
// Its methods are prototype getters with a no-op setter (missing-services.js), so a plain assignment is dropped: define them here.
// Closing a dirty tab asks Save / Don't Save / Cancel. The stub's showSaveConfirm throws, and the dialog service behind modal
// messages is the standalone one (window.confirm: two buttons, only the first runs), so the three-way choice is a <dialog>.
// It answers the workbench's ConfirmResult: 0 save, 1 don't save (the tab reverts to disk), 2 cancel (the draft stays open; also Escape).
// One dialog at a time: a second close request waits for the first answer, then asks about its own files.
let confirming = Promise.resolve();
const saveConfirm = names => {
  const answer = confirming.then(() => new Promise(done => {
    const box = document.createElement('dialog');
    box.className = 'p9-save-confirm';
    box.innerHTML = '<p></p><p class="detail">Your changes will be lost if you don\'t save them.</p>'
      + '<div><button value="0">Save</button><button value="1">Don\'t Save</button><button value="2">Cancel</button></div>';
    box.firstChild.textContent = names.length === 1 ? `Save changes to ${names[0]}?` : `Save changes to ${names.length} files?`;
    box.addEventListener('click', event => { if (event.target.value) box.close(event.target.value); });
    box.addEventListener('close', () => { box.remove(); done(Number(box.returnValue || 2)); });
    (document.querySelector('.monaco-workbench') ?? document.body).append(box);
    box.showModal();
    box.querySelector('button').focus();
  }));
  confirming = answer.catch(() => {});
  return answer;
};
Object.defineProperties(dialogs, { pickFolderAndOpen: { value: () => openFolder() }, pickFileFolderAndOpen: { value: () => openFolder() },
  showSaveConfirm: { value: saveConfirm } });
// Revert, in sight: shown while the open file has unsaved changes, it puts the tab back to what is on disk.
v.commands.registerCommand('p9.revert', async () => {
  const doc = v.window.activeTextEditor?.document;
  if (doc?.isDirty) await textFiles.revert(URI.parse(doc.uri.toString()));
});
const revert = v.window.createStatusBarItem(v.StatusBarAlignment.Right, 101);
Object.assign(revert, { text: '$(discard) Revert', tooltip: 'Throw away unsaved changes and show the file as it is on disk', command: 'p9.revert' });
const showRevert = () => { if (v.window.activeTextEditor?.document.isDirty) revert.show(); else revert.hide(); };
v.window.onDidChangeActiveTextEditor(showRevert);
v.workspace.onDidChangeTextDocument(showRevert);
v.workspace.onDidSaveTextDocument(showRevert);
showRevert();
const button = v.window.createStatusBarItem(v.StatusBarAlignment.Right, 100);
Object.assign(button, { text: '$(link-external) Open in VS Code', tooltip: 'Open this file at this line in VS Code (logged)', command: 'p9.openInVSCode' });
button.show();
document.querySelector('#workbench').inert = false;

// The editor follows the shell's DUWOP look, live: P9 Prime (dark) or Light Modern under the theme's own colours.
// Event Horizon Azure has a full editor theme of its own, so it is used as it is, with no colours laid over it, except
// with AMOLED on: then its surfaces go black like the shell's, as in every other look, and its syntax colours stay.
const AZURE = 'p9-event-horizon-azure';
const THEMED = 'p9-dev-theme-colours';
const themeService = await getService(IThemeService);
// setColorTheme looks a name up as the theme's internal id, which a contributed theme's label or settings name is not, so
// every theme is passed as the theme itself, found by its settings name. Light Modern's is "Light Modern" (theme-defaults 33.0.9).
const named = async name => (await themeService.getColorThemes()).find(theme => theme.settingsId === name);
const surfaces = (bg, card) => ({ 'editor.background': bg, 'editorGutter.background': bg, 'tab.activeBackground': bg,
  'sideBar.background': card, 'sideBarSectionHeader.background': card, 'activityBar.background': card, 'panel.background': card,
  'statusBar.background': card, 'titleBar.activeBackground': card, 'editorGroupHeader.tabsBackground': card, 'tab.inactiveBackground': card,
  'editorWidget.background': card });
const followLook = async look => {
  document.documentElement.dataset.look = look?.theme ?? '';
  if (look?.theme === AZURE) {
    // AMOLED is the only thing that turns the shell's background pure black (duwop.css), so black here means AMOLED on.
    // ponytail: the look payload (p9:look) carries no AMOLED flag; a look that is pure black without AMOLED would also get
    // black surfaces here. Add the flag to the payload if such a look ever ships.
    const amoled = /^#000000/.test(look.colors.background);
    await v.workspace.getConfiguration().update('workbench.colorCustomizations', amoled ? surfaces(look.colors.background, look.colors.card) : undefined, v.ConfigurationTarget.Global);
    await themeService.setColorTheme(await named('P9 Event Horizon Azure'), 2);
    return;
  }
  await themeService.setColorTheme(await named(look?.dark === false ? 'Light Modern' : 'P9 Prime'), 2);
  // No look, or /next's own colours (no theme id): P9 Prime as it ships, without the colours a theme put over it. Only a theme's
  // own are cleared (THEMED marks them): the user's own colorCustomizations stay.
  if (!look?.theme) {
    if (localStorage.getItem(THEMED)) await v.workspace.getConfiguration().update('workbench.colorCustomizations', undefined, v.ConfigurationTarget.Global);
    return localStorage.removeItem(THEMED);
  }
  localStorage.setItem(THEMED, '1');
  const c = look.colors, bg = c.background, card = c.card, fg = c.foreground, dim = c['muted-foreground'], accent = c.primary;
  await v.workspace.getConfiguration().update('workbench.colorCustomizations', { ...surfaces(bg, card),
    'editor.foreground': fg, foreground: fg, descriptionForeground: dim,
    'editorLineNumber.foreground': dim, 'editorLineNumber.activeForeground': fg, 'editorCursor.foreground': accent,
    'editor.selectionBackground': accent.slice(0, 7) + '40', 'editor.lineHighlightBackground': c.muted.slice(0, 7) + '80',
    'statusBar.foreground': dim,
    'tab.activeBorderTop': accent,
    'input.background': c.muted, 'dropdown.background': c.muted, 'list.activeSelectionBackground': c.accent, 'list.hoverBackground': c.accent,
    'focusBorder': c.ring, 'button.background': accent, 'button.foreground': c['primary-foreground'], 'activityBar.activeBorder': accent,
    'activityBarBadge.background': accent, 'textLink.foreground': accent,
    'statusBarItem.remoteBackground': accent, 'statusBarItem.remoteForeground': c['primary-foreground'],
    'sideBar.border': c.border, 'panel.border': c.border, 'editorGroup.border': c.border, 'statusBar.border': c.border,
  }, v.ConfigurationTarget.Global);
};
// The focused editor's language picks the accent of its cursor, tab line and border (index.html): violet in Markdown, azure in code.
const markLanguage = editor => { document.documentElement.dataset.lang = editor?.document.languageId === 'markdown' ? 'markdown' : 'code'; };
markLanguage(v.window.activeTextEditor);
v.window.onDidChangeActiveTextEditor(markLanguage);
await followLook(config.look);
// One look at a time, in the order they arrived: a slower earlier change can never land after a later one.
let looking = Promise.resolve();
window.p9dev.onLook(look => { looking = looking.then(() => followLook(look)).catch(error => console.error('p9: editor look failed:', error.message)); });
await (await getService(IExtensionService)).whenInstalledExtensionsRegistered();
// O294: with no editor tab open and a panel (the chat) beside this view, the shell shows the view files-only: the icon strip and
// the file list, no editor area. Nothing in the workbench moves or hides. The workbench keeps an empty editor area at least
// 220 px wide; it reads that number each time it lays out, so while files-only it is 0 and the file list is given whatever
// width the editor area gets (fill). The shell owns the view's width then (its divider is the drag handle; the workbench's own
// edge has no room to move and rests), and this page says what it shows: { tabs, list, rest } (dev-ipc.mjs).
// Leaving files-only, the 220 px comes back once the view is wide again (or after 500 ms), so the file list is not squeezed.
// test/dev.test.mjs 'O294' fails if a workbench update stops reading the number live.
const layout = await getService(IWorkbenchLayoutService), LIST = 'workbench.parts.sidebar', EDITOR = 'workbench.parts.editor';
const EDITOR_MIN = DEFAULT_EDITOR_MIN_DIMENSIONS.width;
let only = false, said = '', settle = 0;
const tabCount = () => v.window.tabGroups.all.reduce((n, group) => n + group.tabs.length, 0);
const wide = part => (layout.isVisible(part) ? Math.round(layout.getSize(part).width) : 0);
// The panel (the editor's terminal) holds the editor column at its own minimum width, so files-only cannot shrink it away:
// a shown panel counts like an open tab, here and in what the shell is told, and the view stays whole with its edge live.
const held = () => tabCount() + (layout.isVisible('workbench.parts.panel') ? 1 : 0);
const filling = () => only !== false && held() === 0;
// only: the width the shell gives this view while files-only. The list is filled only at that width: a view already resized
// for the next state (the chat closed) is left alone, whichever of the resize and the word about it comes first.
const fill = () => {
  if (!filling() || Math.abs(innerWidth - only) > 2 || !layout.isVisible(LIST)) return;
  const list = layout.getSize(LIST), spare = layout.getSize(EDITOR).width;
  if (spare > 0) layout.setSize(LIST, { width: list.width + spare, height: list.height });
};
const unfill = force => {
  if (filling() || DEFAULT_EDITOR_MIN_DIMENSIONS.width !== 0 || !(force === true || layout.getSize(EDITOR).width >= EDITOR_MIN)) return;
  DEFAULT_EDITOR_MIN_DIMENSIONS.width = EDITOR_MIN; layout.layout();
};
const tell = () => {
  const state = { tabs: held(), list: wide(LIST), rest: wide('workbench.parts.activitybar') + wide('workbench.parts.auxiliarybar') }, now = JSON.stringify(state);
  if (now === said) return;
  said = now;
  window.p9dev.files(state).then(answer => { if (answer.only !== only) { only = answer.only; filesOnly(); } }).catch(error => console.error('p9: the shell was not told what the editor shows:', error.message));
};
function filesOnly() {
  clearTimeout(settle);
  document.body.classList.toggle('p9-files', filling());
  if (!filling()) settle = setTimeout(unfill, 500, true);
  else { if (DEFAULT_EDITOR_MIN_DIMENSIONS.width !== 0) { DEFAULT_EDITOR_MIN_DIMENSIONS.width = 0; layout.layout(); } fill(); }
  tell();
}
window.p9dev.onOnly(value => { only = value; filesOnly(); });
v.window.tabGroups.onDidChangeTabs(filesOnly);
v.window.tabGroups.onDidChangeTabGroups(filesOnly); // a group added, removed or restored whole brings its tabs without a tab event
layout.onDidChangePartVisibility(filesOnly);
const sized = new ResizeObserver(() => { fill(); unfill(); tell(); });
for (const part of document.querySelectorAll('.part.sidebar, .part.editor')) sized.observe(part);
filesOnly();
// Hooks for the Electron tests (test/dev.test.mjs); the page's own code already holds this API.
window.devFocus = { v, root, layout, open: async name => v.window.showTextDocument(await v.workspace.openTextDocument(v.Uri.joinPath(v.Uri.parse(guardRoot.toString()), name)), { preview: false }) };
// p9 edit / p9 diff (threat model row 14): main sends only checked workspace-relative names, once this page can open them.
const fileUri = name => v.Uri.joinPath(v.Uri.parse(guardRoot.toString()), name);
window.p9dev.onOpen(async request => {
  try {
    if (request.open === 'diff') await v.commands.executeCommand('vscode.diff', fileUri(request.a), fileUri(request.b), request.a + ' ↔ ' + request.b, { preview: false });
    else {
      const at = new v.Position(request.line - 1, 0);
      await v.window.showTextDocument(await v.workspace.openTextDocument(fileUri(request.name)), { preview: false, selection: new v.Range(at, at) });
    }
  } catch (error) { v.window.showErrorMessage('P9 could not open it: ' + error.message); }
});
// O258: the open files are saved when they change, not only every few seconds when the workbench is idle, so a quit, a
// restart, an update or a switch of machines right after an open still finds them at the next start (the file tree saves
// itself on each expand or collapse). 100 ms groups the several tab changes of one open; the gap is that plus the write.
const storage = await getService(IStorageService);
let saving = null;
const saveSoon = () => { clearTimeout(saving); saving = setTimeout(() => storage.flush().catch(error => console.error('p9: the editor place was not saved:', error.message)), 100); };
v.window.tabGroups.onDidChangeTabs(saveSoon);
v.window.tabGroups.onDidChangeTabGroups(saveSoon);
window.devFocusReady = true;
