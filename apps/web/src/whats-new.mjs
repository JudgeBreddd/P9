// What the window lists after an update, one short line per change. Each change that a user sees appends its line here,
// with version left at package.json's (test/whats-new.test.mjs). A nightly build carries only the lines added since the
// last published nightly, under its own version (scripts/nightly.mjs); the popup links to the release page for the rest.
export const WHATS_NEW = {
  version: '0.1.11',
  changes: [
    'Security: P9 runs on Node 26.15.1, which fixes CVE-2026-143945.',
    'Updating a Linux server installed from source also moves its service to that Node.',
    'p9 doctor names the Node the server runs on, and says when it is one with that flaw.',
  ],
};
