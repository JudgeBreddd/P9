// What the window lists after an update, one short line per change. Each change that a user sees appends its line here,
// with version left at package.json's (test/whats-new.test.mjs). A nightly build carries only the lines added since the
// last published nightly, under its own version (scripts/nightly.mjs); the popup links to the release page for the rest.
export const WHATS_NEW = {
  version: '0.1.9',
  changes: [
    "A new look everywhere: Chat, Dev and Mission on the desktop use the same screen as the phone.",
    "Bento: a fourth focus mode (Ctrl 4), off by default: tiles you drag, resize, hide and group into layouts.",
    "Bento's layouts are kept in the space file, so they follow the space and agents can arrange them.",
    "Bento: add the same widget more than once, each copy with its own place and settings.",
    "Settings: pick a colour theme for the whole app.",
    "Antigravity (agy) is a chat agent: install agy and sign in once in a terminal; P9 shows its models, modes and usage.",
    "Mission and Bento: archive a listed file, attach a file (up to 8 MiB) to a Quick note, link an app's repo and folder.",
    "P9 acts before its memory limit and tells you, on the desktop and the phone.",
    "Linux: a chat that runs without its memory cap (no session bus) says so once, with the fix; install.sh can warn too.",
    "Agents that support it reach P9's tools over loopback HTTP, with no helper process per chat (less memory).",
  ],
};
