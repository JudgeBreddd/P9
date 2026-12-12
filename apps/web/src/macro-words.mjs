// Macro words shared by the old macro card (macro-card.mjs) and /next's live card. Their own file, not helpers.mjs, so the
// old shell loads them with its macro card, not in its startup JS (/next imports them at its start through its live store).
// Why a macro did not start or stop, by the daemon's error: the old card and /next's (next/live-card.mjs) say the same.
export const NEED_TMUX = 'Command macros need P9\'s terminal service, which runs only on Linux and is not running here. Prompt macros still work.';
// A macro run's state in words (macro-card.mjs's rows and /next's live card).
export const RUN_LABEL = { starting: 'Starting', running: 'Running', ending: 'Stopping', exited: 'Finished', failed: 'Failed', stopped: 'Stopped', lost: 'Lost' };
export const MACRO_WHY = { 'goal-refused': 'it has a character P9 does not keep, such as a tab. Your text is still in the box.', 'macros-need-tmux': NEED_TMUX, 'too-many-runs': 'P9 is already running 8 macros. Stop one first.', 'macro-changed': 'This macro changed since the card read it. Try again.',
  'unknown-macro': 'This macro is gone from the project. Try again.', 'folder-unavailable': 'This chat\'s folder is not there now.', 'chat-moving': 'This chat is moving to another computer.',
  'no-project': 'This chat has no project.', starting: 'It is still starting.', running: 'It is already running.', ending: 'It is still stopping.', 'not-running': 'It is not running now.',
  'output-at-end': 'Its output shows here once it ends.' };
