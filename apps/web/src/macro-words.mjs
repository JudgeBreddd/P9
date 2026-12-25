// Macro words used by /next's live card. Their own file, not helpers.mjs, so the
// old shell loads them with its macro card, not in its startup JS (/next imports them at its start through its live store).
// Its other words, why one did not start or stop, are in next/store-clicks.mjs, loaded with the click.
export const NEED_TMUX = 'Command macros need P9\'s terminal service, which runs only on Linux and is not running here. Prompt macros still work.';
// A macro run's state in words (/next's live card).
export const RUN_LABEL = { starting: 'Starting', running: 'Running', ending: 'Stopping', exited: 'Finished', failed: 'Failed', stopped: 'Stopped', lost: 'Lost' };
