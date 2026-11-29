// D13: what the window lists after an update, one line per change. The full list is the message of the release's commit
// (tag v<version>), which the popup links to. A release updates this list with package.json's version
// (test/whats-new.test.mjs fails while the two differ); for another version the popup shows only the link.
export const WHATS_NEW = {
  version: '0.1.9-beta.20',
  changes: [
    "Chats: the chat you wrote in last is first in the list; the agent's work no longer moves a row.",
    "Chats: Pin in a chat's row menu keeps it first in its project and out of the unused-chats check.",
    "Settings > Chats: Archive unused chats after a set time. Off until you choose one; nothing is deleted.",
    "The Comment button for selected reply text sits under the selection's left edge, in the theme's colour.",
    "A remote's update notice is easier to read, and its setup item is told once until its command changes.",
    "Command palette: each row shows its keyboard shortcut.",
    "A P9 service that did not stop cleanly no longer looks as if it still runs.",
  ],
};
