// What the window lists after an update, one short line per change. Each change that a user sees appends its line here,
// with version left at package.json's (test/whats-new.test.mjs). A nightly build carries only the lines added since the
// last published nightly, under its own version (scripts/nightly.mjs); the popup links to the release page for the rest.
export const WHATS_NEW = {
  version: '0.2.0-beta.0',
  changes: [
    "Rest the pointer on a link in chat to see the page title and site.",
    "Prime is now Capcom: a headset button, off until you turn it on in Settings > Chat Focus. One Capcom chat at a time.",
    "Capcom: workers report in a back lane, and its goal bar ticks each one off once it is archived.",
    "Settings > Delegation is gone: Who may start workers is in Chat Focus, and agents pick each worker's provider and model.",
    "The usage ping is now on by default (a random ID, the version, the system). Untick it here to keep it off.",
    "An Ask you have not answered shows what the agent went with: keep it, or pick another.",
    "A pull request's view can explain it, take your question, or have its review findings fixed.",
    "A pull request's screenshots and reports show in its view, under Artifacts.",
    "Files has a real editor on the phone and desktop: colours as you type, line numbers, undo, and find and replace.",
    "Back lane turns are now one line above the newest reply, not a row each; open it to see the last 10.",
    "New GitHub page: every linked project's open pull requests and issues, the ones that need you first, and main's checks.",
    "Quick note: a note per chat in the Workspace card, on every device. Right-click the card to turn it on.",
    "In a file on the phone, a key row has Tab, brackets, arrows, undo and find. Select lines to Ask the agent about them.",
    "Run a Python, TypeScript or JavaScript file from Files, on the phone too. Scratch makes a new file to try things in.",
    "On the phone, Files shows what the open chat changed: read each file's changes, then Commit and Push from there.",
    "Move to… in a file's menu puts it in another folder. Open scratch folder, in the Scratch menu, shows your scratch files.",
    "A long Claude chat waiting on your answer keeps its cache warm. Turn it off in Settings > Chat Focus.",
    "A #number in an Ask now opens that pull request or issue in P9, on the phone too.",
    "Claude's guess at your next message shows in grey in the empty box: Tab, or a tap on the phone, puts it in.",
    "Blue is running, amber waits on you, a chat's Stop reddens when pointed at, and the Updates arrow fills as P9 downloads.",
    "A pull request's news wakes its chat: checks finished, a conflict or a review. Turn it off in Settings > Chat Focus.",
  ],
};
