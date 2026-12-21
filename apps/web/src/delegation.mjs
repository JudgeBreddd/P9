// Settings > Delegation, Sprints, Notices and Chats: the words /next shows (next/settings.tsx).
// The settings themselves are the daemon's (GET and POST /delegation); Sprints is text only.
export const DELEGATION = {
  info: 'Delegate: your agent starts worker chats to help with the job in front of it.',
  what: 'Delegate is for everyday work. While your agent builds something, it can start a few workers to take parts of it: on the same agent, or on any agent or provider profile set up in P9. Each worker is an ordinary chat, listed in the sidebar under the chat that started it; you can open it, read what it is doing and send it a message. A worker never runs in a wider mode than the chat that started it, and its approvals and questions also show in that chat, so you answer them from one place. The agent decides what each worker does. There is no plan, no fixed roles and no review step unless the agent sets one up.',
  who: "Off: agents cannot start workers. Ask me first: P9 asks you in the chat before a chat's first worker. Agent decides: no question beyond the mode's own.",
  starts: [['off', 'Off'], ['ask', 'Ask me first'], ['agent', 'Agent decides']],
  rows: "Each worker runs on a row below: a chat's first worker on Worker 1, the next on Worker 2. A row is free again when its worker is stopped. A row left empty, and any worker past the last row, runs on the parent chat's agent. A chat may have up to 20 workers running.",
  roles: 'Worker 1, Worker 2 and on are for Delegate. A sprint sets each of its chats\' agent, model and effort in its own roles.',
  empty: name => 'Start one ' + name + ' chat first: its models and efforts are listed here after that.',
  notSaved: 'Not saved: P9 did not take it. Try again in a moment.',
};
export const SPRINTS = {
  info: 'A sprint: a planned build with set roles, a written plan and a review, run by a lead chat, meant to keep going for days with nobody watching.',
  intro: 'A sprint is for a big build that runs over days or weeks, often while you are away. Unlike Delegate, it is set up before anything runs and kept on rails while it runs: a written plan, fixed roles, rules sent with every message from the lead, and a review before any work counts. You start it on purpose: an agent prepares it with you, and P9 asks you before it starts, in every mode. Your yes is the approval of its plan.',
  rows: [
    ['Roles', 'The lead runs the sprint: it hands out the work, reads the checks and merges. The reviewer only reviews. Each worker has one job. Each role names its own provider, model and effort; P9 starts every chat exactly on them, or names the role it cannot start before any chat is made.'],
    ['A plan written down', 'P9 keeps the sprint\'s files in its folder: the plan, the roles, the rules sent with every message from the lead, and each role\'s instructions, first task and notes. You, the lead and the workers can all edit them. When the sprint is in a project, they are on that project\'s page under the sprint\'s name.'],
    ['A branch per worker', 'A worker given its own folder works on its own git branch, in a copy of the repository that P9 keeps. Your own folder is only read, never changed by the agents. Each worker has its own folder and its own branch, and its work arrives as that branch to review.'],
    ['Ready means checked', 'A worker marks its task ready only with a result for every check and its weakest part, and only when everything in its folder is committed. A review counts only from a chat that did not do the work.'],
    ['Where you follow it', 'The lead chat shows a sprint card with each worker, its task and its state. The workers are listed under the lead in the sidebar; click one to open its chat.'],
    ['Sprint settings', 'A project\'s source to clone from and its own setup command: that project\'s page, under Sprints.']
  ],
};

// Settings > Chat Focus, Notices and Chats (next/settings-chat.tsx and the old screen): the daemon's GET and POST /notices,
// /auto-archive and /idle-stop. Here, not in a file of their own, so startup carries no extra chunk.
const NOT_SAVED = DELEGATION.notSaved;
export const NOTICES = {
  info: 'How P9 tells a chat about its workers: a note, or a message that starts the chat\'s turn.',
  what: 'Note: a line in the chat that starts no turn. Message: it starts the chat\'s turn, or joins the one running. A chat that is stopped gets a note.',
  rows: [['ready', 'Ready report', 'A worker marked its task ready.'], ['approval', 'Approval', 'A worker waits on an approval.'],
    ['question', 'Question', 'A worker waits on an answer to a question.'], ['compacting', 'Compacting', 'A worker is compacting and will go on.'],
    ['ended', 'Turn ended', 'A worker ended its turn.'], ['sprint', 'Sprint paused or resumed', 'You paused or resumed a sprint; its lead is told.']],
  kinds: [['note', 'Note'], ['message', 'Message']],
  failed: 'Could not read from P9.', notSaved: NOT_SAVED,
};
export const minutesText = m => !m ? 'Never' : m < 120 ? m + ' minutes' : m < 1440 ? m / 60 + ' hours' : m / 1440 + ' day' + (m === 1440 ? '' : 's');
export const hoursText = h => !h ? 'Never' : h < 168 ? h + ' hours' : h / 24 + ' days';
export const CHATS = {
  info: 'Archive unused chats after: a chat unused that long moves to Archived, which brings it back. Delete archived chats after: an archived chat left that long is deleted.',
  deleteOld: 'An archived chat unused this long is deleted. Pinned and scheduled chats are kept.',
  archive: 'Checked every hour, on the chats of the P9 this window is connected to. Used means a message or the agent\'s work, not opening the chat. A chat and its workers count as one. Never archived: a chat that is working or waiting on you, or one with a scheduled prompt.',
  idle: 'Frees the memory a running chat\'s agent holds. Its next message starts it again where it left off. Checked every 5 minutes. Claude chats only for now. A chat and its workers stop together, once none of them is working, waiting on you, running a background task or set for a scheduled prompt. An archived chat stops once it is idle, whatever this is set to.',
  none: 'The P9 this window is on does not have this setting yet. Update it, then open Settings again.',
  failed: 'P9 did not answer. Open Settings again to retry.',
  idleNone: 'Stop idle chats: the P9 this window is on does not have it yet.',
  asks: 'An agent asks you a question and keeps working; your answer goes to the chat that asked. Off: agents ask in their reply, or with a question that waits.',
  asksNone: 'Asks: the P9 this window is on does not have it yet.',
  asksFailed: 'Asks: P9 did not answer. Open Settings again to retry.',
  // The front chat's switch: name is what P9 calls it (GET /front), so the words follow its one constant.
  front: name => `Shows the headset button beside New chat. It starts a ${name} chat: you talk to it, and it starts, briefs and finishes worker chats in any of your projects. One ${name} chat is open at a time. Off: no button, and P9 starts no ${name} chat.`,
  frontNone: 'The P9 this window is on does not have this switch yet.',
  frontFailed: 'P9 did not answer. Open Settings again to retry.',
  idleFailed: 'Stop idle chats: P9 did not answer. Open Settings again to retry.',
  archived: (n, h) => `Archived ${n} chat${n === 1 ? '' : 's'} unused for ${hoursText(h)}. They are on the Archived page.`,
  stopped: n => `Stopped ${n} idle chat${n === 1 ? '' : 's'}. A message starts one again.`,
  notSaved: NOT_SAVED,
};
