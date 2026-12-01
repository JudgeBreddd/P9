// D13: what the window lists after an update, one line per change. The full list is the message of the release's commit
// (tag v<version>), which the popup links to. A release updates this list with package.json's version
// (test/whats-new.test.mjs fails while the two differ); for another version the popup shows only the link.
export const WHATS_NEW = {
  version: '0.1.9-beta.21',
  changes: [
    "Claude chats idle 61 minutes stop with their workers to free memory; a message resumes them. Settings > Chat Focus.",
    "Archiving a chat stops its agent once it is idle, never mid-turn, and removes its temp folder.",
    "Each chat has its own temp folder on disk, so agents no longer fill /tmp (memory on some servers).",
    "A chat's temp folder goes when the chat is deleted; leftover folders are cleared at start and every hour.",
    "Changes tab: Open in Dev opens a changed file at its first changed line; Send to chat puts it in the message box.",
    "Changes tab: Create PR asks the chat's agent to commit the listed files on a new branch and open the pull request.",
    "Dev: Send to chat, or Send selection to chat, puts the file or the picked lines in the side chat's message box.",
    "The agent's plan shows above the message box as it works; finished plan entries are struck through.",
    "A chat's folder line shows the folder's git branch, on the desktop and the phone.",
    "Macros: a card on every chat pane runs the project's macros. Add or edit them there, set keys, find them in Ctrl K.",
    "A project's settle macro runs on its own when a chat is stopped, archived or deleted.",
    "The goal line follows the agent's own goal; /goal status typed during a turn no longer replaces it.",
    "Phone: the Comment button sits above a selection, clear of the phone's own Copy menu.",
    "Quick zoom key presses each take a step; a settings change made during a save is no longer lost.",
  ],
};
