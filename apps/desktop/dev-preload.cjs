const { contextBridge, ipcRenderer } = require('electron');

// Dev Focus page (p9://dev/): the editor's guarded save and "Open in VS Code"; main checks every sender.
contextBridge.exposeInMainWorld('p9dev', Object.freeze({
  config: () => ipcRenderer.invoke('p9dev:config'),
  save: (path, hash, content) => ipcRenderer.invoke('p9dev:save', { path, hash, content }),
  create: (path, content) => ipcRenderer.invoke('p9dev:create', { path, content }),
  mkdir: (path) => ipcRenderer.invoke('p9dev:mkdir', { path }),
  rename: (path, to) => ipcRenderer.invoke('p9dev:rename', { path, to }),
  remove: (path, hash, permanent) => ipcRenderer.invoke(permanent ? 'p9dev:deletePermanently' : 'p9dev:delete', { path, hash }),
  renameFolder: (path, to) => ipcRenderer.invoke('p9dev:renameFolder', { path, to }),
  removeFolder: (path, permanent) => ipcRenderer.invoke(permanent ? 'p9dev:deleteFolderPermanently' : 'p9dev:deleteFolder', { path }),
  hostPath: (path, kind) => ipcRenderer.invoke('p9dev:host-path', path, kind),
  openInCode: (name, line, reason) => ipcRenderer.invoke('p9dev:open-in-code', { name, line, reason }),
  openFolder: (folder) => folder === undefined ? ipcRenderer.invoke('p9dev:open-folder') : ipcRenderer.invoke('p9dev:open-folder', folder),
  installEditor: () => ipcRenderer.invoke('p9dev:install-editor'),
  // O294: the page says what it shows ({ tabs, list, rest }); main answers and later says whether the shell shows it files-only (the view's width then, or false).
  files: (state) => ipcRenderer.invoke('p9dev:files', state),
  toChat: (item) => ipcRenderer.invoke('p9dev:to-chat', item),
  onOnly: (callback) => { ipcRenderer.on('p9dev:only', (_event, only) => callback(only)); },
  onLook: (callback) => { ipcRenderer.on('p9dev:look', (_event, look) => callback(look)); },
  // p9 edit / p9 diff: the page says when it can open files, then main sends each checked request.
  onOpen: (callback) => { ipcRenderer.on('p9dev:open', (_event, request) => callback(request)); return ipcRenderer.invoke('p9dev:open-ready'); },
}));
