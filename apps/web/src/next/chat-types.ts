// The shapes of a chat, its messages and what its box holds, shared by the page and the parts that draw it.
import type { Step } from "@/components/ui/tool-steps"
import type { Artifact } from "./artifact-view"
import type { UserAsk } from "./ask-block"
import type { Limit } from "./limit-line"
import type { QuestionField } from "./question-form"
import type { WorkerSprint } from "./workers"

type FileNode = {
  id: string
  name: string
  kind: "folder" | "file"
  size?: string
  children?: FileNode[]
}

// A file this chat changed (live-card.mjs changesOf): one row per file, at its newest write.
type Change = { id: string; path: string; name: string; kind: string; add: number; del: number; line: number; deleted: boolean; from?: string; diffs: unknown[] }

type ChatMessage = {
  id: string
  role: "user" | "assistant" | "steps" | "lane" // lane: the back lane's line (lane-line.tsx)
  events?: (Step & { other?: boolean; cur?: number })[] // the line's newest back-lane turns and what other chats sent (other), oldest first
  dropped?: boolean // older ones are not in it
  other?: boolean // another chat's message: its turn starts here, and it is drawn in the lane's line, not as a row
  author?: string
  time?: string
  timeFull?: string // the full date and time, on hover
  divider?: string
  // live: the chat went on with another agent here (live-store toMessages): who to whom, who asked, the mode line when
  // the mode had to narrow, and the handover the new agent is given
  switched?: { from: string; to: string; fromModel?: string; toModel?: string; by: string; mode?: string; handover?: string }
  tooOld?: boolean // the divider says the agent's program is too old for P9: it has Update (live-store toMessages)
  signIn?: boolean // the divider says the agent is not signed in here: it has Sign in (live-store toMessages)
  level?: "notice" | "warn" | "error" // the divider's kind: an error is red, a warning amber
  restart?: boolean // an agent asked for a restart of P9: the divider has Restart P9
  origin?: { id: string; working: boolean; history?: boolean } // the line where a fork begins: the chat it was forked from, and whether that one was working then
  fork?: boolean // live: a new chat can be forked at this reply (live-store toMessages)
  forkAt?: number // live: where in it, when the agent added to it after its turn ended (chat-events.mjs turn-end); else cur
  text?: string
  writing?: boolean // live: the agent may still be adding to this reply (live-store toMessages)
  cur?: number // live: the ledger cursor of its first event, where a search hit scrolls to (live-store toMessages)
  attached?: string[]
  parts?: ({ text: string } | { artifact: Artifact })[] // a live reply cut at its artifact blocks (live-store partsOf)
  pics?: Record<string, string> // its visuals' local pictures, by src: data: or shot: (chat.mjs visualImages)
  images?: string[] // a live chat's pictures: sent ones by hash, the agent's and tools' as data: or shot: (store.imageOf draws them)
  steps?: Step[]
  summary?: string // the folded line of the steps, when it says more than a count
  held?: { id: string; back: boolean; at?: number; now?: boolean; edit?: boolean } // a live message waiting for the turn's end: back, Take back puts it in the box; now, Send now sends it at once
  userAsk?: UserAsk // an Ask an agent put without stopping (ask-block.tsx), drawn where it was asked
  ask?: {
    question: string
    detail?: string
    options?: string[]
    fields?: QuestionField[] // a question asked as a form (live chats), answered with store.answerQuestion
    unsupported?: boolean
    sending?: boolean // its answer is on its way: the card takes no other
    chosen?: string
    from?: string // a worker's ask drawn in the chat that started it: the worker's title (the answer goes to the worker)
    said?: { by: string; text: string; missing?: boolean } // the chat that started this one left the approval to the user, with its one sentence; missing: P9 was not told all of what it would do
    why?: string // an approval: the tool's own description of the call, then why the agent asked
    reason?: string // the second of those alone: what it quotes picks the lines a long command shows
    input?: string // the command or input, when the title does not show it
    isCommand?: boolean // what is asked is a command, not a tool's input
    more?: string // the fields sent with a command, one a line
    files?: string[] // every file the request names
    left?: number | true // lines of the change left out; true: not counted
    missing?: boolean // an edit whose change P9 was not given
    plan?: string // Claude's plan-mode plan an approval asks about, Markdown (Open plan)
    at?: number // when it was asked (the card's Waiting on you says how long)
  }
}

// back: the text a live chat put back at the top of the box (onPutBack), so the next put-back goes after it.
// files: what a live chat's box carries to send (attach.mjs readAttachment: pictures, and files with file: true); back marks one
// a live chat handed back, kept on the file so removing or adding a chip cannot lose count (attachBody never sends it).
type Att = { name: string; data: string; mimeType?: string; file?: true; back?: true }
// key: the chip's own, so the pencil and x act on it wherever chips move; back: handed back by a refused send.
// at: where the pick starts in its reply's text; before/after: the sentence around it, sent as context (helpers.mjs quoted).
type Quote = { key: number; msg: string; text: string; comment: string; at?: number; before?: string; after?: string; back?: true; file?: string } // file: a saved draft's file chip, kept so it goes back on the list as it came
// waiting: hand-backs that would put the box over what one message may carry (attach.mjs overLimit, the text cap), each kept
// whole in the order handed back; the first comes into the box once the box's send is taken (handleSend).
type Back = { sentText: string; files: Att[]; kept?: Kept }
type Kept = { typed?: string; quotes?: Quote[]; names?: AtName[] }
// names: the chats picked from the @ list in this box; a send links the ones its text still names. They go with
// it and come back with it (kept): the same name typed by hand links nothing.
type Draft = { text: string; chips: string[]; back?: string; files?: Att[]; quotes?: Quote[]; waiting?: Back[]; names?: AtName[]; mine?: import("./typed-text.mjs").Mine }
type AtName = { id: string; title: string; agent?: string }

type ChatThread = {
  /** Why its machine cannot be asked now (multi-store.mjs); it is shown as last read. */
  away?: string
  /** Its wait after a usage limit stopped it (limit-line.tsx). */
  limit?: Limit
  compacting?: boolean // P9 is compacting it while idle
  id: string
  title: string
  asks?: number // its open Asks (the live store's row)
  pr?: { number: number; draft: boolean; checks: string | null; title: string } | null
  agent: string
  agentId?: string // live: its runner's id, for its own pet
  lastEvent?: string | null // live: its newest event's kind (a pet thinks on "thought", looks failed on "error")
  model: string
  projectId: string | null
  projectName: string
  projectIcon?: string // a phone's saved chat, until the projects are read: its project's icon and colour
  projectColor?: string
  branch: string
  updated: string
  elapsed?: string
  since?: number // live: when its turn began, so its row counts up
  state: "running" | "idle" | "stopped" | "needs-review"
  unseen?: "done" | "failed" | null // live: a turn ended off screen (done) or it errored, not yet seen
  pinned: boolean
  archived: boolean
  askable?: boolean // live: other chats in its project may ask it a question
  prWake?: boolean // live: false once its menu turned off waking for its PR's news
  links?: string[] // live: the chats it is linked to, the newest first
  names?: { title: string; agent?: string }[] // live, the open chat: linked chats' names its messages may hold
  usedAt?: number
  machineId?: string // live, several machines: the one it is on
  front?: boolean // live: the front chat, marked at its start
  repo?: string | null // live: the git repository folder the user set for it, when not its own folder
  worker?: boolean // live: a sprint worker (it has a parent chat), so it has a notes file
  sprint?: WorkerSprint // live: a worker's review record and work queue, for its row on the card
  parentId?: string | null // live: the chat that started this one; the list puts it right under that chat
  far?: boolean // live: the chat that started it is on a linked machine
  sprintClosed?: boolean // live: it leads a sprint that was closed
  depth?: number // the list's: how many steps in under its parent (0 for a chat on its own)
  goal: { title: string; label?: string; steps: { id: string; label: string; done: boolean; needs?: string; link?: string }[]; plan?: string; agent?: { status: string; checks: number; lastCheck: string | null; fixed: boolean } } | null // plan: the entries as Markdown (Open)
  cards?: { id: string; kind: string; text: string }[] // live: what its agent pinned with pin_card
  report?: { key: string; text: string; worker: string | null } | null // live: the newest worker report not closed
  messages: ChatMessage[]
  loading?: boolean
  loadError?: string | null
  prompts?: { text: string }[] // live: the user's own prompts in this chat, oldest first (Up and Down in the box)
  guess?: string | null // live: the agent's guess at the user's next message
  more?: boolean
  earlierError?: string | null
  pages?: number
  sending?: boolean
  sendShare?: number | null // live: the share of a big file's bytes sent so far (Sending… n%)
  sendError?: string | null
  handedOff?: boolean // live: a send was refused because the chat runs in a terminal (Remote Control)
  takingBack?: boolean // live: taken back, so the next send resumes the session here
  canStop?: boolean // live: a turn the daemon confirmed (working or an ask open)
  stopping?: boolean
  running?: boolean // live: its turn, an ask it waits on, or background tasks past the turn: the status line's count
  canHalt?: boolean // live: anything still running (the turn, background tasks, a worker it started): the side bar's Stop session
  halting?: boolean
  commands?: { name: string; desc: string }[]
  pickNote?: string | null
  handoverBack?: boolean // live: the x on that line can still take the switch back whole
  handoverTo?: string | { writing: string; to: string } | null // live: a switched chat's new agent, still owed its handover: it goes with the next message; both agents while the old one writes its own
  folderToConfirm?: string
  folderPick?: boolean // live: an empty chat outside a project, which can start again in another folder
  fresh?: boolean // live: an empty chat, which can start again on another machine (the box's machine chip)
}

export type { FileNode, Change, ChatMessage, Att, Quote, Back, Kept, AtName, Draft, ChatThread }
