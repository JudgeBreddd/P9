// What the window lists after an update, one short line per change. Each change that a user sees appends its line here,
// with version left at package.json's (test/whats-new.test.mjs). A nightly build carries only the lines added since the
// last published nightly, under its own version (scripts/nightly.mjs); the popup links to the release page for the rest.
export const WHATS_NEW = {
  version: '0.1.11-beta.0',
  changes: [
    "Prime is now Capcom, with a headset button. It is off until you turn it on in Settings > Chat Focus, and one Capcom chat is open at a time.",
    "Capcom: workers report to Capcom in a back lane, and its goal bar ticks each worker off once it is archived.",
  ],
};
