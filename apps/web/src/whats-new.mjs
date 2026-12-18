// What the window lists after an update, one short line per change. Each change that a user sees appends its line here,
// with version left at package.json's (test/whats-new.test.mjs). A nightly build carries only the lines added since the
// last published nightly, under its own version (scripts/nightly.mjs); the popup links to the release page for the rest.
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
    "Bento's own names are back: Omakase, and Makunouchi, Tezukuri and Ekiben in Add widget. Hover one for the English.",
  ],
};
