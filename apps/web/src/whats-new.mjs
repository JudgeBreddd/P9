// D13: what the window lists after an update, one line per change. The full list is the message of the release's commit
// (tag v<version>), which the popup links to. A release updates this list with package.json's version
// (test/whats-new.test.mjs fails while the two differ); for another version the popup shows only the link.
export const WHATS_NEW = {
  version: '0.1.9-beta.22',
  changes: [
    "Antigravity (agy) is a chat agent: install agy and sign in once in a terminal; P9 shows its models, modes and usage.",
    "Antigravity's default mode is Default (asks before editing) for your chats, and Accept edits for sprint workers.",
    "Bento: a fourth focus mode (Ctrl 4), off by default: tiles you drag, resize, hide and group into layouts.",
    "Bento's layouts are kept in the space file, so they follow the space and agents can arrange them.",
    "Bento > Add widget > Ekiben lists community widgets: Clock, Focus timer, Moon, This month and Time left.",
    "Mission and Bento: archive a listed file, attach a file (up to 8 MiB) to a Quick note, link an app's repo and folder.",
    "Linux: a chat that runs without its memory cap (no session bus) says so once, with the fix; install.sh can warn too.",
    "Agents that support it reach P9's tools over loopback HTTP, with no helper process per chat (less memory).",
  ],
};
