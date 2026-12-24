// The words of Settings > Git (next/settings-git.tsx).
export const GIT_WRITER = {
  info: 'Write it, in a chat\'s git card, fills the commit message or the PR\'s title and body for you to read and change before you commit or open the PR.',
  what: 'The writer is started on its own for each Write it, in its read-only mode with no tools from P9: it sees only the changes and this page\'s instructions, not the chat. Nothing is committed or opened until you press Commit or Open PR.',
  own: 'The chat\'s own agent', ownNote: 'The chat\'s own agent: the agent, model and effort the chat is on.',
  every: (n) => `${n}, for every chat's Write it.`, empty: (n) => `Start one ${n} chat first: its models and efforts are listed here after that.`,
  style: 'Your own words, for example "Conventional commits, present tense". Empty: a short first line, then why if it helps.',
  notSaved: 'Not saved: P9 did not take it. Try again in a moment.',
};
