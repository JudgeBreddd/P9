// Small pure helpers of the desktop shell, kept out of main.mjs so a test can load them without Electron.
// What every window and view P9 opens is made with, and the ways out of it that are closed: no new windows, no webviews.
export const LOCKED = Object.freeze({ sandbox: true, contextIsolation: true, nodeIntegration: false, webSecurity: true, allowRunningInsecureContent: false, webviewTag: false });
export function noPopups(webContents) {
  webContents.setWindowOpenHandler(() => ({ action: 'deny' }));
  webContents.on('will-attach-webview', event => event.preventDefault());
}
// The right-click menu: in a text box Cut, Copy, Paste, Select All (a misspelled word adds its
// suggestions on top); on selected text Copy; on an image Copy Image, on a link Copy Link Address (016 cC: both were missing);
// elsewhere nothing, so the page's own handlers see the click. copyImage/copyLink come from windowMenu (webContents, clipboard).
export function contextMenu({ isEditable, selectionText, editFlags = {}, misspelledWord, dictionarySuggestions = [], mediaType, hasImageContents, linkURL }, replace, learn, { copyImage, copyLink } = {}) {
  if (isEditable) {
    const spelling = misspelledWord ? [...dictionarySuggestions.slice(0, 5).map(label => ({ label, click: () => replace(label) })),
      { label: 'Add to dictionary', click: () => learn(misspelledWord) }, { type: 'separator' }] : [];
    return [...spelling, { role: 'cut', enabled: editFlags.canCut !== false }, { role: 'copy', enabled: editFlags.canCopy !== false },
      { role: 'paste', enabled: editFlags.canPaste !== false }, { type: 'separator' }, { role: 'selectAll' }];
  }
  const items = selectionText ? [{ role: 'copy' }] : [];
  if (mediaType === 'image' && hasImageContents !== false && copyImage) items.push({ label: 'Copy Image', click: copyImage });
  if (linkURL && copyLink) items.push({ label: 'Copy Link Address', click: () => copyLink(linkURL) });
  return items;
}
// A window's right-click menu (main.mjs's context-menu handler): contextMenu with that window's own calls.
export const windowMenu = (webContents, clipboard, params) => contextMenu(params, word => webContents.replaceMisspelling(word),
  word => webContents.session.addWordToSpellCheckerDictionary(word), { copyImage: () => webContents.copyImageAt(params.x, params.y), copyLink: url => clipboard.writeText(url) });
// Windows prints the full name in "net user <login>" as "Full Name   <name>"; the label is localized, so another language gets ''.
export const windowsFullName = text => /^[ \t]*Full Name[ \t]{2,}([^\r\n]*?)[ \t]*\r?$/m.exec(text)?.[1] ?? '';
