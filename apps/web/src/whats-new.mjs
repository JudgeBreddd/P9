// D13: what the window lists after an update, one line per change. The full list is the message of the release's commit
// (tag v<version>), which the popup links to. A release updates this list with package.json's version
// (test/whats-new.test.mjs fails while the two differ); for another version the popup shows only the link.
export const WHATS_NEW = {
  version: '0.1.9-beta.20',
  changes: [
    "Chats (desktop): the chat you wrote in last is first in the list; the agent's work no longer moves a row.",
    "Chats: Pin in a chat's row menu keeps it above unpinned chats and out of the unused-chats check.",
    "Settings > Chat Focus: Archive unused chats after a set time. Off until you choose one; nothing is deleted.",
    "The Comment button for selected reply text sits under the selection's left edge, in the theme's colour.",
    "A remote's update notice is easier to read, and its setup item is told once until its command changes.",
    "Command palette: rows with a keyboard shortcut show it. New rows: zoom, Collapse the panel, Previous chat.",
    "A P9 service forced to stop, or failing as it stops, no longer leaves behind a file saying it runs.",
  ],
};
