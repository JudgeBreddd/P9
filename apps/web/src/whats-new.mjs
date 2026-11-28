// D13: what the window lists after an update, one line per change. The full list is the message of the release's commit
// (tag v<version>), which the popup links to. A release updates this list with package.json's version
// (test/whats-new.test.mjs fails while the two differ); for another version the popup shows only the link.
export const WHATS_NEW = {
  version: '0.1.9-beta.19',
  changes: [
    "Setup: the Which remote box starts empty instead of on the first host in your SSH config.",
    "A click outside the command palette closes it.",
    "Anymouse closes once GitHub has the whole note; a note too long for the link keeps the box open.",
    "+ New idea finds an _ideas folder one level down when the workspace has none at its root.",
    "Dev Focus: no stray text in the gap between the file list and the chat when no file is open.",
    "Dev Focus: with the side panel off, the empty Editor tab row no longer shows.",
    "Dev Focus: the file list keeps its width after a focus change, a dialog or a reload.",
    "Phone: a file closed or replaced while it loads no longer puts File unavailable over the file now open.",
    "Phone: a file whose open was overtaken by another file's refused open no longer stays half-open.",
  ],
};
