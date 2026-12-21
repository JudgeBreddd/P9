// What the window lists after an update, one short line per change. Each change that a user sees appends its line here,
// with version left at package.json's (test/whats-new.test.mjs). A nightly build carries only the lines added since the
// last published nightly, under its own version (scripts/nightly.mjs); the popup links to the release page for the rest.
export const WHATS_NEW = {
  version: '0.1.10',
  changes: [
    'A message, prompt or draft the 0.1.8 phone kept offline comes through once, not lost and not sent twice.',
    "Add skill refuses a source in a folder File protection locks or in P9's own folders.",
    "A chat P9 kept across a restart can't use its old tool address once P9 listens on another port.",
    "Rolling the desktop back also rolls P9's data back to what that version reads (to 0.1.10 or later).",
    'A desktop rollback counts a launcher that fails to start as a failed start.',
    "The AppImage checks the new node runs before switching to it, so a reboot doesn't start one that can't.",
    'A server update cut off mid-swap is put right on the next run.',
    "Idle stop leaves a chat running a job its agent left in the background, until P9's memory is at its limit.",
    'With idle stop at Never, P9 stops a chat for memory only at its limit, not before.',
    'Stop ends every process a chat started, also without a user session manager, and says if one survives.',
  ],
};
