// The daemon's refusals of Write it, as both screens say them (git-write.mjs, /next's git dialogs).
// Its own file: both load it only when Write it is pressed or drawn, so it counts against no startup.
export const WRITE_WHY = {
  'writer-unavailable': 'The writer in Settings > Git could not start: it is not installed, signed out, or offers no read-only mode. Pick another there, or write it yourself.',
  'writer-timeout': 'The writer took longer than 3 minutes. Nothing was filled in; try again or write it yourself.',
  'writer-failed': 'The writer stopped before it answered. Nothing was filled in; try again or write it yourself.',
  'writer-empty': 'The writer answered with no text. Try again or write it yourself.',
  'agent-lock-on': 'The agent lock is on, so no agent starts. Write it yourself, or turn the lock off.',
  'nothing-to-write': 'There are no changes to write about.',
  'no-base': 'P9 cannot tell which branch this one goes into, so it has nothing to compare. Write it yourself.',
  'base-unfetched': 'This clone has no copy of the branch the PR goes into, so there is nothing to compare. Fetch it, then press Write it again.',
  'writing': 'Already writing for this chat; wait for that one.',
};
