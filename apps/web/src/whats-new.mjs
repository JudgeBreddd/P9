// Written by the nightly for this build only (scripts/nightly.mjs); the repo's copy lists what is coming.
export const WHATS_NEW = {
  "version": "0.2.0-beta.20",
  "changes": [
    "P9 on a phone shows the open chat's new messages first when you come back to it",
    "Asks now have working links, and agent Asks have a Dismiss button to close them without answering",
    "Stopping or restarting P9 with a window open no longer waits about 10 seconds for a forced exit",
    "A front chat's worker now gets its goal and reports back even after the front chat's turn ends",
    "Moving a front chat to another project now moves its background handling of worker events too",
    "Worker events that arrive together are now all handled",
    "A Stop that can't reach the agent no longer blocks your next messages as if it had worked",
    "Stop pressed while a worker is starting now holds back its prompt, even if the agent can't be told"
  ]
};

