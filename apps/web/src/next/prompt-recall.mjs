// Up and Down in /next's box bring back your own prompts, as the old screen's chat-view.mjs does inline.
// Your own prompts in a chat's events, oldest first: no worker's, note, answer or P9 message.
export const ownPrompts = events => events.filter(v => v.t === 'user' && v.text && !v.from && !v.info && !v.ask && !v.text.startsWith('[P9: '));
// Where Up or Down in the box starts from: past the newest with the box empty, on the prompt brought back (kept as the
// event itself, so older prompts loaded in front or a new one sent meanwhile leave it in place), or -1 when the box holds
// other words.
export const recalled = (sent, draft, ev) => !draft ? sent.length : ev?.text === draft ? sent.indexOf(ev) : -1;
