// D13: what the window lists after an update, one line per change. The full list is the message of the release's commit
// (tag v<version>), which the popup links to. A release updates this list with package.json's version
// (test/whats-new.test.mjs fails while the two differ); for another version the popup shows only the link.
export const WHATS_NEW = {
  version: '0.1.9-beta.19',
  changes: [
    "Setup: Which remote starts with your last remote, or stays empty if you haven't connected before.",
    "A click outside the command palette closes it.",
    "Open on GitHub closes Anymouse if the full note fits and you haven't edited it.",
    "Anymouse keeps text you type while a note is sending.",
    "+ New idea can use a single _ideas folder one level down when there's none at the workspace root.",
    "Dev Focus: no stray text in the gap between the file list and the chat when no file is open.",
    "Dev Focus: with the side panel off, the empty Editor tab row no longer shows.",
    "Dev Focus: the file list keeps its width when you switch focus, open a dialog, or reload the editor pane.",
    "Phone: closing a file or trying to open another keeps the earlier load from taking over.",
  ],
};
