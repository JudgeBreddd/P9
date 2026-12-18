// Written by the nightly for this build only (scripts/nightly.mjs); the repo's copy lists what is coming.
export const WHATS_NEW = {
  "version": "0.1.9-beta.45",
  "changes": [
    "Test: Dev Focus's sender check expects one refusal per channel it tries, so new channels do not turn main's full run red (#1292)",
    "Main fits the startup budget again: the Delete archived chats note drops 'for good' (#1291)",
    "Delete archived chats left 30 days (Settings > Chats), in steps, and give the space back unattended (#1250 step 9) (#1290)",
    "Open windows learn a sprint closed from its sprint-state event, not by re-reading the chat list each second (#1250 item 2) (#1275)",
    "A chat delete subtracts its spend from the usage totals instead of folding the ledger again (#1250 item 4) (#1277)",
    "Chat delete clears the chat's goal, stop/turn counts, fetch time, folder queue and act count (#1284)",
    "A chat delete looks for still-named photos only when the chat named some, and parses only rows that name images (#1250 item 5) (#1279)",
    "Web: a chat grown past one page drops to its newest page when you leave it (#1287)",
    "Log a request slower than 500 ms with its listener, route and start (#1250 item 14) (#1281)",
    "Quarantine the Notices failed-first-read test: red after the retry on main, not touched by the merge (O433) (#1288)",
    "Test: list(plans, only) and liveFamily (#1274)",
    "Chat list: index renamed events, the daemon's loop stalls (#1250) (#1253)",
    "Idle stop: an idle sprint lead stops on its own clock too; drop a history word from the header (#1271)",
    "The chat's mode follows the agent's own mode change (#1268) (#1269)",
    "Phone /next: the goal line fits one row, opens full width, and the message box stays above the keyboard (#1266) (#1267)"
  ]
};

