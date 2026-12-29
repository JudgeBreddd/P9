import * as React from "react"
import { flushSync } from "react-dom"
import { Later, lazy } from "./lazy"
import {
  ArchiveIcon,
  ArchiveRestoreIcon,
  BotIcon,
  HandIcon,
  CheckIcon,
  CalendarClockIcon,
  ClockIcon,
  ChevronDownIcon,
  ChevronRightIcon,
  ChartNoAxesColumnIcon,
  FileTextIcon,
  FolderIcon,
  LayoutGridIcon,
  LibraryIcon,
  MessageCircleQuestionIcon,
  MessageSquareIcon,
  MoreHorizontalIcon,
  PanelLeftIcon,
  PanelRightIcon,
  AppWindowIcon,
  Columns2Icon,
  PaperclipIcon,
  PencilIcon,
  SquarePenIcon,
  Undo2Icon,
  ZapIcon,
  PinIcon,
  QuoteIcon,
  PlusIcon,
  RefreshCwIcon,
  Loader2Icon,
  SearchIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  SquareTerminalIcon,
  Trash2Icon,
  XIcon,
  SettingsIcon,
  RadioTowerIcon,
  ServerIcon,
  ArrowDownIcon,
  HeadsetIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { AskCard } from "@/components/ui/ask-card"
import type { QuestionField } from "./question-form"
import type { Artifact } from "./artifact-view"
import type { SideTab, SideTabs } from "./side-panel"
const QuestionForm = lazy(() => import("./question-form"), "QuestionForm")
const QUEUED_HINT = "A message sent now waits on this phone and goes once you answer this."
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import type { PictureAt } from "./picture-view"
import {
  Composer,
} from "@/components/ui/composer"
import { FocusSwitcher, type FocusItem, type FocusMode } from "@/components/ui/focus-switcher"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { MacroCard, type MacroItem } from "@/components/ui/macro-card"
import {
  type ModelAgent,
  type ModelConfig,
  type ModelOption,
} from "@/components/ui/model-menu"
import { ChatModelMenu } from "./chat-model-menu"
import { Panel, PanelRow } from "@/components/ui/panel"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { ProjectIcon } from "./project-icon"
import { KeepState } from "./view-frame"
import { ProjectSwitcher } from "@/components/ui/project-switcher"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import { CHAT_DRAG, LIBRARY, SidebarFooter, SidebarNav, type SidebarFooterAction, type UpdateArrow } from "@/components/ui/sidebar-nav"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible"
import { Tag } from "@/components/ui/tag"
import { Textarea } from "@/components/ui/textarea"
import { CodeView } from "@/components/ui/code-view"
import { StepGroup, type Step } from "@/components/ui/tool-steps"
import { KeepPlace, LaneLine } from "./lane-line"
import { TooltipProvider } from "@/components/ui/tooltip"
import { UsagePace } from "@/components/ui/usage-pace"
import { WorkspacePanel, type WorkspaceInfo, type WorkspaceSection } from "@/components/ui/workspace-panel"
import type { WorkerSprint } from "./workers"
const WorkersSection = lazy(() => import("./workers"), "WorkersSection")
import {
  ContextMenu,
  ContextMenuCheckboxItem,
  ContextMenuContent,
  ContextMenuGroup,
  ContextMenuItem,
  ContextMenuLabel,
  ContextMenuSeparator,
  ContextMenuTrigger,
} from "@/components/ui/context-menu"
import {
  DropdownMenu,
  DropdownMenuCheckboxItem,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"
import { createFakeStore } from "./fake-store.mjs"
import { createLiveStore, quoteContext, nearestAt } from "./live-store.mjs"
import type { UserAsk } from "./ask-block"
import { SpaceArt } from "./space-art"
const AskBlock = lazy(() => import("./ask-block"), "AskBlock")
const PhoneUpdates = lazy(() => import("./server-update"), "UpdatesButton")
const InlineVisual = lazy(() => import("./visual"))
import { beforeLogin, cantKeep, openTab, phoneChat, phoneRequest, phoneUsage, shownChat } from "./phone-chat.mjs"
import { askDrafts, useCantKeep } from "./cant-keep"
import { holdPlace, showTop } from "./hold-place.mjs"
import { atEnd, blank, columnHeight, follow, gap, movedUp as movedUpFrom, readAt, restTop, trim } from "./stick.mjs"
import { displayMachineName, machineLine, machineName, remoteHosts, type Machine } from "./machine"
import { keyText, noLocal } from "./keys.mjs"
import { fromEdge, isEdgeSwipe } from "./edge-swipe.mjs"
import { pastedFiles, quoted, sentParts, overCap, overLimit, MAX_TEXT, mdReply, mdParts, esc, copyCode, copy, pathAsk, cacheClock, CACHE_WHY, ageOf, touchScreen } from "../helpers.mjs"
import { pickFiles } from "../pick-files.mjs"
import { referenceParts } from "./github-reference.mjs"
import { ESC_AGAIN, STOP_AGAIN, STOP_GUARD, escapeDoes, msSince, stamp } from "../composer.mjs"
import { recalled } from "./prompt-recall.mjs"
import { DEV_WHY } from "../dev-why.mjs"
import { artSig, changeDiff, turnEnded } from "./live-card.mjs"
import { LOCAL, artifactTab, changeTab, farMachine, fileHome, fileTab, localTab, panelTabs, previewTab, refTab, treeTab, webTab } from "./panel-tabs.mjs"
import { wsPath, prText, fwd } from "../chat-files.mjs"
import { useNow } from "@/components/ui/use-now"
import { readDrafts } from "../draft-list.mjs"
import { onCodeColours, codeColoursVersion } from "../code-colours.mjs"
import { KIND_NAMES } from "../artifact.mjs"
import { commands } from "../commands.mjs"
const GoalBar = lazy(() => import("@/components/ui/goal-bar"), "GoalBar")
// A switch to another agent: its divider, the handover line above the box and the question before it (switch-ui.tsx).
const SwitchLazy = lazy(() => import("./switch-ui"))
const SwitchPart = (p: React.ComponentProps<typeof SwitchLazy>) => <React.Suspense fallback={null}><SwitchLazy {...p} /></React.Suspense>
let switchAsked = false
const AgentGoal = lazy(() => import("./goal-line"), "AgentGoal")
const GoalLine = lazy(() => import("./goal-line"), "GoalLine")
import type { Limit } from "./limit-line"
const LimitLine = lazy(() => import("./limit-line"), "LimitLine")
const LimitClock = lazy(() => import("./limit-line"), "LimitClock")
const QuickNote = lazy(() => import("./quick-note"), "QuickNote")
const NoteDot = lazy(() => import("./quick-note"), "NoteDot")
import { canonKey } from "../../../../packages/protocol/index.mjs"
import type { RemoteStatus } from "./remote-connect"
import type { MoveBus, MoveEvent, MoveStore } from "./move"

// Remote mode's connecting layer and asks: loaded the first time getStatus says mode: 'server'.
// Send to chat from the editor: main's listener is added once for the page's life, and always calls the newest handler.
type ToChat = { path: string; lines?: string; text?: string }
let toChatNow: (x: ToChat) => void = () => {}, toChatWired = false, focusWired = false
// The sidebar rows' hover card loads the first time one opens (it is never on screen at startup).
// A project's page loads the first time one opens (never on screen at startup; pays for the hover card's bytes).
const ProjectPage = lazy(() => import("./project-page"), "ProjectPage")
import { agentColour, nameParts, namesIn } from "./at-names.mjs"
import { respan, typedInput, typedOf } from "./typed-text.mjs"
import type { PreviewStore } from "./link-preview"
const LinkPreview = lazy(() => import("./link-preview"))
const ThreadPeek = lazy(() => import("./thread-peek"), "ThreadPeek")
const CarryDialog = lazy(() => import("./carry-ui"), "CarryDialog")
const CarryStrip = lazy(() => import("./carry-ui"), "CarryStrip")
const RemoteConnect = lazy(() => import("./remote-connect"))
const MacWelcome = lazy(() => import("./mac-welcome"))
const RemoteFolders = lazy(() => import("./remote-folders"))
const MachineChip = lazy(() => import("./machine-chip"), "MachineChip")
const ServerMenu = lazy(() => import("./server-menu"))
const NewProject = lazy(() => import("./new-project"))
const GithubReferences = lazy(() => import("./github-reference-dialog"))
const HashPicker = lazy(() => import("./hash-picker"))
const AtPicker = lazy(() => import("./at-picker"))
const LinkRow = lazy(() => import("./link-row"))
const GitActions = lazy(() => import("./git-actions"))
import type { GitAnswer, GitPr, GitStatus } from "./git-actions"
import { Toaster } from "@/components/ui/toast"
import { MODAL } from "./over-view"
import { Bell, restart as restartP9 } from "./bell"
import { wireRemoteNotices } from "./remote-notices"
import { ChatSearch, type SearchHit } from "./chat-search"
import { useWelcome } from "./welcome"
import { focusOn, settings, zoomNow, zoomTo, type Focus, type Runners, type SettingsAt } from "./settings-core"
const SettingsWindow = lazy(() => import("./settings"), "SettingsWindow")
const SafetyUpdateNote = lazy(() => import("./safety-update"), "SafetyUpdateNote")
import { tellMode } from "./session-mode"
import { oldFileDraft, readKept, writeKept } from "./kept-drafts.mjs"
const ChatPet = lazy(() => import("./pets"))
import { SetupHost, firstStart, openSetup, setupStore } from "./setup-open"
// The add/edit macro form: loaded on the first New or edit press.
const MacroForm = lazy(() => import("./macro-form"))
const ScheduleDialog = lazy(() => import("./schedule"))
const Library = lazy(() => import("./library"))
const Updates = lazy(() => import("./updates-popover"))
const MsgCopy = lazy(() => import("./msg-copy"))
const MsgFork = lazy(() => import("./msg-fork"))
const TooOld = lazy(() => import("./updates-popover"), "TooOld")
const WhatsNew = lazy(() => import("./updates-popover"), "WhatsNew")
const UpdateAsk = lazy(() => import("./update-ask"), "default")
const ImportAsk = lazy(() => import("./import-ask"), "default")
// The picture viewer: loaded the first time a picture is opened.
const PictureView = lazy(() => import("./picture-view"), "PictureView")
const ScheduledSection = lazy(() => import("./schedule"), "ScheduledSection")
const SprintScripts = lazy(() => import("./sprint-scripts"))
const SprintPage = lazy(() => import("./sprint-page"))
const SprintSetup = lazy(() => import("./sprint-setup"))
const MacroInputs = lazy(() => import("./macro-form"), "MacroInputs")
const MacroOutput = lazy(() => import("./macro-form"), "MacroOutput")
const PreviewPanel = lazy(() => import("./preview"), "PreviewPanel")
const WebOffer = lazy(() => import("./web-page"), "WebOffer")
// Dev Focus (the editor view, its files-only width and the terminal drawer): loaded on the first switch to Dev.
const DevFocus = lazy(() => import("./dev"), "DevFocus")
const loadFiles = () => import("./files")
const LiveFiles = lazy(() => loadFiles(), "LiveFiles")
const PhoneFiles = lazy(() => loadFiles(), "PhoneFiles")
const ArtifactShown = lazy(() => import("./artifact-view"), "ArtifactShown")
const SidePanel = lazy(() => import("./side-panel"), "SidePanel")
const Terminal = lazy(() => import("./dev"), "TerminalDrawer")
// The machine a worker runs on, before its title when it is listed under a chat of another machine.
type OnMachine = { machineIcon?: string; machineKind?: string; machineName?: string }
const FarIcon = React.lazy<React.ComponentType<{ c: OnMachine }>>(() => import("./machine-icon").then((m) => ({ default: ({ c }) => <m.MachineIcon icon={c.machineIcon} kind={c.machineKind} label={"On " + c.machineName} /> }), () => ({ default: () => null })))
// Draws nothing, so a load that failed shows nothing either: the next opening tries again.
const Alerts = React.lazy(() => import("./alerts").then((m) => ({ default: m.Alerts }), () => ({ default: () => null })))
const PhoneBento = lazy(() => import("./phone-board"), "PhoneBento")
const DeskBento = lazy(() => import("./phone-board"), "DeskBento")
const ReplyFile = lazy(() => loadFiles(), "ReplyFile")
const Anymouse = lazy(() => import("./anymouse"))
const CommandListDialog = lazy(() => import("./command-list"))
const GithubPage = lazy(() => import("./github-page"))
const UsagePage = lazy(() => import("./usage-page"), "UsagePage")
const ChatDialogs = lazy(() => import("./chat-dialogs"))
// Send to remote (move.tsx) loads on first use: a press, a move event, or a reload that left a move. Main's move events
// wait here until it has loaded; heard is once a window, as the bridge's listener cannot be removed.
const moveBus: MoveBus = { q: [], take: null }
let moveHeard = false
const NO_LOAD = keyText("Reload P9 (Ctrl R) to finish loading it.")
// The ways to send while a turn runs: label, how handleSend sends it, its key in the box, what it does. The old screen's
// keys: Enter steers, as the send mark does; Tab queues; Ctrl or Cmd Enter interrupts. Steer reaches the agent between
// its tool calls without stopping it (the daemon's steering, which Claude and Codex both take).
const MID_TURN = [
  ["Steer", "steer", "Enter", "Send into this turn when its current step ends"],
  ["Queue", undefined, "Tab", "Send when this turn ends"],
  ["Interrupt", "now", keyText("Ctrl Enter"), "Stop this turn and send this now"],
] as const

const SIDEBAR_STORAGE_KEY = "p9-next-sidebar-width"
const SIDEBAR_DEFAULT = 256
const SIDEBAR_MIN = 200
const SIDEBAR_MAX = 420
const READING_MAX_WIDTH = 760
const SIDE_STORAGE_KEY = "p9-next-side-width"
const SIDE_MIN = 360, STAGE_MIN = 420 // the side panel's own least width, and the chat's beside it
const GITHUB_MAX_WIDTH = 1080 // the GitHub page: its rows have a column on the right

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
    plan?: string // Claude's plan-mode plan an approval asks about, Markdown (Open plan)
    at?: number // when it was asked (the card's Waiting on you says how long)
  }
}

// back: the text a live chat put back at the top of the box (onPutBack), so the next put-back goes after it.
// files: what a live chat's box carries to send (attach.mjs readAttachment: pictures, and files with file: true); back marks one
// a live chat handed back, kept on the file so removing or adding a chip cannot lose count (attachBody never sends it).
type Att = { name: string; data: string; mimeType?: string; file?: true; back?: true }
// A reply's words as its text nodes, leaving out an artifact chip's label (marked data-no-quote), each with its place in
// full, the reply's text with its parts a blank line apart (as it reads): what a quote's text, its place and its context
// are read from, and where its flash is drawn.
// A reply is drawn as Markdown, so one sentence can be several text nodes (a bold word): nodes in the same block run on,
// a line break is one newline, and a new block (paragraph, list item, cell, code block) starts after a blank line. The
// newlines the renderer puts between tags are not words.
const BLOCK = "p,li,td,th,pre,h1,h2,h3,h4,h5,h6,blockquote,[data-part]"
// A Code Block draws each line as its own span with no newline in its text; an empty line holds one.
const codeLineBreak = (e: Element) => e.matches('[data-slot="code-block-line"]') && !!e.previousElementSibling && e.previousElementSibling.textContent !== "\n"
const replyNodes = (el: Element) => {
  const w = document.createTreeWalker(el, NodeFilter.SHOW_TEXT | NodeFilter.SHOW_ELEMENT, {
    acceptNode: (n) => (n.nodeType === 1 ? ((n as Element).closest("[data-no-quote]") ? NodeFilter.FILTER_REJECT : (n as Element).tagName === "BR" || codeLineBreak(n as Element) ? NodeFilter.FILTER_ACCEPT : NodeFilter.FILTER_SKIP) : n.parentElement?.closest("[data-no-quote]") || (/^\s*\n\s*$/.test((n as Text).data) && !n.parentElement?.closest("pre")) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
  })
  const nodes: { n: Text; at: number }[] = []
  let full = "", block: Element | null = null
  for (let n = w.nextNode(); n; n = w.nextNode()) {
    if (n.nodeType === 1) { full += "\n"; continue }
    const b = n.parentElement?.closest(BLOCK) ?? el
    if (full && b !== block && !full.endsWith("\n\n")) full += full.endsWith("\n") ? "\n" : "\n\n"
    block = b
    nodes.push({ n: n as Text, at: full.length }); full += (n as Text).data
  }
  return { nodes, full }
}
// A reply's text as Markdown (helpers.mjs mdReply: escaped text, raw HTML shown as text, links only plain http(s)), drawn
// again when a late code colour, the path marks or the daemon's found paths arrive. Parsed once per text, so a streaming
// reply re-parses only the part that changed. chat: a live chat's id, so a path the daemon finds in it is a link
// (chat-paths.mjs pathLinks; pathAsk is set by NextApp for a live store only).
const colourSubs = new Set<() => void>()
const redrawReplies = () => colourSubs.forEach((f) => f())
onCodeColours(redrawReplies)
const subscribeColours = (f: () => void) => (colourSubs.add(f), () => { colourSubs.delete(f) })
let pathsSeen = 0
const repliesVersion = () => codeColoursVersion() + "/" + pathsSeen
// A text with each linked chat's name in its provider's colour. In the box it is drawn over the words themselves (composer.tsx
// marks), so there only a look that keeps the letters' widths: a stroke, no weight.
const named = (text: string, names: { title: string; agent?: string }[], box?: boolean, github?: boolean) => nameParts(text, names).map((p, k) =>
  typeof p !== "string" ? <span key={k} data-slot="at-name" className={box ? undefined : "font-semibold"} style={{ color: agentColour(p.agent), WebkitTextStroke: box ? "0.5px" : undefined }}>@{p.title}</span>
    : github ? <GitHubText key={k} text={p} /> : p)
const markBox = (text: string, names: { title: string; agent?: string }[], prTones?: Record<number, string>) =>
  prTones ? referenceParts(text).map((p, k) => typeof p === "number" && prTones[p]
    ? <span key={k} data-slot="pr-mark" data-mark-click={String(p)} data-pr-tone={prTones[p]} className="underline">#{p}</span>
    : <React.Fragment key={k}>{named(typeof p === "number" ? `#${p}` : p, names, true)}</React.Fragment>)
    : named(text, names, true)
// The words beside a quote's pick, on one line and cut at a word, so a quote stays a line or two long.
const NEAR = 40
const nearBefore = (t: string) => { const s = t.replace(/\s+/g, " "); return s.length > NEAR ? "…" + s.slice(-NEAR).replace(/^\S*\s(?=\S)/, "") : s }
const nearAfter = (t: string) => { const s = t.replace(/\s+/g, " "); return s.length > NEAR ? s.slice(0, NEAR).replace(/(\S)\s\S*$/, "$1") + "…" : s }
// A sent message: each quote in its own box, the pick marked among the dim words around it, and what was typed as text.
const sentBody = (text: string, words: (text: string) => React.ReactNode) => sentParts(text).map((p, k) => typeof p === "string" ? <div key={k}>{words(p)}</div> : (
  <blockquote key={k} data-slot="sent-quote" title={p.before || p.after ? p.before + p.text + p.after : undefined} className="my-1.5 max-h-60 overflow-y-auto rounded-lg bg-foreground/5 px-2.5 py-1.5 wrap-anywhere text-muted-foreground dark:bg-black/35">
    {nearBefore(p.before)}<mark className="rounded-sm bg-foreground/15 box-decoration-clone px-0.5 text-foreground">{p.text}</mark>{nearAfter(p.after)}
  </blockquote>
))
function GitHubText({ text }: { text: string }) {
  const v = React.useSyncExternalStore(subscribeColours, repliesVersion)
  return React.useMemo(() => <span dangerouslySetInnerHTML={{ __html: pathAsk.links(esc(text), undefined, true) }} />, [text, v])
}
const mdCache = new Map<string, any[]>()
function parseMarkdown(text: string, colours: string) {
  const key = colours + "\0" + text
  const hit = mdCache.get(key)
  if (hit) { mdCache.delete(key); mdCache.set(key, hit); return hit }
  const out = mdParts(mdReply, text).map((p: any) => p.html === undefined ? p : { html: copyCode(p.html.trim()).replaceAll("data-copycode>", "data-copycode data-no-quote>") })
  mdCache.set(key, out)
  if (mdCache.size > 400) mdCache.delete(mdCache.keys().next().value!)
  return out
}
function Markdown({ text, chat, github, local }: { text: string; chat?: string; github?: boolean; local?: import("./web-page").LocalAt }) {
  const v = React.useSyncExternalStore(subscribeColours, repliesVersion)
  // a found path only re-marks links; the parse waits for a new text or a late code colour.
  const colours = v.slice(0, v.lastIndexOf("/"))
  // Top-level fences are CodeView parts (Phase 8); a fence inside a list or quote stays in the HTML with its Copy button.
  const parsed = React.useMemo(() => parseMarkdown(text, colours), [text, colours])
  const parts = React.useMemo(() => parsed.map((p: any) => p.html === undefined
    ? p : { html: pathAsk.links(p.html, chat, github) }), [parsed, chat, v, github])
  return (
    <div data-part data-md>
      {parts.map((p: any, i: number) => p.html === undefined
        ? p.lang === "web-page" && p.closed ? <React.Suspense key={i} fallback={null}><WebOffer text={p.code} local={local} /></React.Suspense>
        : <CodeView key={i} code={p.code} language={p.lang} closed={p.closed} className="my-2" />
        : <div key={i} data-run className="contents" dangerouslySetInnerHTML={{ __html: p.html }} />)}
    </div>
  )
}
// key: the chip's own, so the pencil and x act on it wherever chips move; back: handed back by a refused send.
// at: where the pick starts in its reply's text; before/after: the sentence around it, sent as context (helpers.mjs quoted).
type Quote = { key: number; msg: string; text: string; comment: string; at?: number; before?: string; after?: string; back?: true; file?: string } // file: a saved draft's file chip, kept so it goes back on the list as it came
// waiting: hand-backs that would put the box over what one message may carry (attach.mjs overLimit, the text cap), each kept
// whole in the order handed back; the first comes into the box once the box's send is taken (handleSend).
type Back = { sentText: string; files: Att[]; kept?: Kept }
type Kept = { typed?: string; quotes?: Quote[]; names?: AtName[] }
// Why a dropped folder did not go in (dropped-folder.mjs's refusals).
// The start of the message a failed visual sends the agent (a reply to one never reports again).
const VISUAL_FAILED = "A visual in your reply failed to draw. Fix it and send it again:"
const STARTING = "Starting a chat for your message…"
const NEW_AWAY = "Offline: New chat waits until this phone is online"
const FOLDER_CAP = `Not added: with what is in the box, it would be over the ${MAX_TEXT.toLocaleString()} characters one message can hold.`
const FOLDER_SAY: Record<string, string> = {
  remote: "This folder is on this computer; the agent runs on the server and cannot read it.",
  "not-folder": "Not added: that is not a folder.",
  missing: "Not added: that folder is not there any more.",
  "no-path": "Not added: P9 could not read where that folder is.",
}
// A saved draft as the old screen stores it: one list for both screens.
type Saved = { id?: string; text: string; at?: number; quotes?: { text: string; comment: string; file?: string }[] }
const DRAFTS = "p9-drafts"
const asSaved = (d: Draft): Saved => ({ id: Date.now().toString(36) + Math.random().toString(36).slice(2), text: d.text, at: Date.now(), ...(d.quotes?.length ? { quotes: d.quotes.map(({ text, comment, file }) => ({ text, comment, ...(file ? { file } : {}) })) } : {}) })
// names: the chats picked from the @ list in this box; a send links the ones its text still names. They go with
// it and come back with it (kept): the same name typed by hand links nothing.
type Draft = { text: string; chips: string[]; back?: string; files?: Att[]; quotes?: Quote[]; waiting?: Back[]; names?: AtName[]; mine?: import("./typed-text.mjs").Mine }
type AtName = { id: string; title: string; agent?: string }

// A hand-back put in a box: its words at the top, after the ones handed back before; files and quote chips likewise.
// kept: the typed words and quotes of a refused send (handleSend gives them with it): the words come back as typed and
// the quotes as chips, after chips handed back before and ahead of ones added since, as handed-back files go.
function mergeBack(was: Draft, { sentText, files: back_files, kept }: Back): Draft {
  const text = kept?.typed ?? sentText, names = kept?.names
  const keep = !!was.back && was.text.startsWith(was.back), broke = !!was.back && !keep
  const files = broke ? (was.files ?? []).map(({ back: _, ...f }): Att => f) : was.files ?? [], n = files.findIndex((f) => !f.back)
  const at = n < 0 ? files.length : n, came = back_files.map((f): Att => ({ ...f, back: true }))
  const qs = broke ? (was.quotes ?? []).map(({ back: _, ...q }): Quote => q) : was.quotes ?? [], m = qs.findIndex((q) => !q.back)
  const qat = m < 0 ? qs.length : m, qcame = (kept?.quotes ?? []).map((q): Quote => ({ ...q, back: true }))
  const d = { ...was, files: [...files.slice(0, at), ...came, ...files.slice(at)], quotes: [...qs.slice(0, qat), ...qcame, ...qs.slice(qat)], ...(broke ? { back: undefined } : {}), ...(names?.length && { names: [...names.filter((n) => !was.names?.some((o) => o.id === n.id)), ...(was.names ?? [])] }) }
  if (!text) return d
  // A line of the block the user went on typing stays whole: the next comes after the end of that line.
  const end = keep ? (d.text.indexOf("\n", d.back!.length) + 1 || d.text.length + 1) - 1 : 0
  const back = keep ? `${d.text.slice(0, end)}\n${text}` : text
  const rest = keep ? d.text.slice(end) : d.text ? `\n${d.text}` : ""
  return { ...d, text: back + rest, back }
}

// How many wait for the turn's end and how long the oldest has (a stuck queue shows), ticking on its own.
// A queued message edited where it waits (the old screen's pencil): Enter saves, Shift+Enter is a new line, Esc cancels;
// a touch screen has Save and Cancel instead, and its Enter is a new line. Read-only while its save is out. Drawn again from the store's words when another window's save moves them along.
type HeldEdits = {
  heldEdit?: (held: string) => { text: string; was: string; saving: string | null } | null
  editHeld?: (chat: string, held: string, text: string | null) => void
  editText?: (held: string, text: string) => void
  saveHeld?: (held: string) => Promise<void>
}
// A picture the daemon holds is read only when it comes within 1000 px of its scroller's view, so a long chat over a slow
// remote link does not fetch every picture at once; until then it is the "picture" tag.
function NearView({ children }: { children: () => React.ReactNode }) {
  const [near, setNear] = React.useState(false)
  const ref = React.useRef<HTMLSpanElement>(null)
  React.useEffect(() => {
    const el = ref.current
    if (near || !el) return
    if (typeof IntersectionObserver === "undefined") return void setNear(true)
    const o = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting)) setNear(true) }, { root: el.closest(".next-scroll"), rootMargin: "1000px 0px" })
    o.observe(el)
    return () => o.disconnect()
  }, [near])
  return near ? <>{children()}</> : <span ref={ref} data-picture-far><Tag className="text-xs">picture</Tag></span>
}

function HeldEdit({ store, chat, held, edit }: { store: HeldEdits; chat: string; held: string; edit: { text: string; was: string; saving: string | null } }) {
  const [text, setText] = React.useState(edit.text)
  const saving = edit.saving != null, [touch] = React.useState(touchScreen)
  return (
    <>
    <Textarea data-slot="held-edit" rows={2} autoFocus readOnly={saving} value={saving ? (edit.saving as string) : text}
      aria-label={saving ? "Saving this edit" : touch ? "Edit this queued message" : "Edit this queued message (Enter saves, Esc cancels)"} title={saving ? "Saving…" : undefined}
      className="min-h-0 text-sm"
      onFocus={(e) => e.currentTarget.setSelectionRange(1e6, 1e6)}
      onChange={(e) => { setText(e.target.value); store.editText?.(held, e.target.value) }}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return
        if (e.key === "Escape") { e.preventDefault(); e.stopPropagation(); store.editHeld?.(chat, held, null) }
        else if (e.key === "Enter" && !e.shiftKey && !touch) { e.preventDefault(); e.stopPropagation(); void store.saveHeld?.(held) }
      }} />
    {touch && (
      <div className="mt-2 flex justify-end gap-2">
        <Button type="button" variant="outline" className="h-11" disabled={saving} onClick={() => store.editHeld?.(chat, held, null)}>Cancel</Button>
        <Button type="button" className="h-11" disabled={saving} onClick={() => void store.saveHeld?.(held)}>{saving ? "Saving…" : "Save"}</Button>
      </div>
    )}
    </>
  )
}

function QueuedLine({ held }: { held: { at?: number }[] }) {
  const now = useNow(true), at = Math.min(...held.map((h) => h.at || Infinity))
  return <div data-slot="queued-status" role="status" className="text-center text-xs text-muted-foreground">{held.length} queued{at < Infinity ? `, oldest waiting ${ageOf(at, now)}` : ""}</div>
}
// The message box in root: a window in split view has two, one in each pane's chat-main.
const keepBoxFocus = (e: React.SyntheticEvent) => { if ((e.target as Element).closest?.('button[aria-label="Send"], button[aria-label="Stop"]')) e.preventDefault() }
const composerIn = (root: ParentNode | null = document) => (root ?? document).querySelector<HTMLTextAreaElement>('[data-slot="chat-dock"] textarea[aria-label="Message composer"]')

// Copy under a message (the row's look: next.css msg-controls). It is not needed to draw the screen, so its code loads
// with the first message; until then its room is held.
const copyOf = (text: string) => <React.Suspense fallback={<span className="size-6" />}><MsgCopy text={text} /></React.Suspense>
// The comment box for a quote, opened from its trigger (a reply's Quote, the Comment button over a selection, or a quote
// chip's pencil): Enter adds it, Shift+Enter is a new line, Esc or Cancel closes it adding nothing. Clicking away keeps
// what was typed (a new quote with no comment typed is not added). onAdd returns false to keep it open.
// Add, Save, Cancel and Esc hand the cursor back to the message box, as the old screen does; clicking away leaves it where
// the click put it.
function QuoteBox({ trigger, start, onAdd, onOpenChange, box = composerIn }: {
  trigger: React.ReactElement; start?: string; onAdd: (comment: string) => boolean; onOpenChange?: (open: boolean) => void
  box?: () => HTMLTextAreaElement | null
}) {
  const [open, setOpen] = React.useState(false)
  const [text, setText] = React.useState(start ?? "")
  useCantKeep(open && text.trim() !== (start ?? "").trim() ? "your comment on a quote" : null)
  const back = React.useRef(false)
  const set = (o: boolean, toBox = false) => { back.current = toBox; setOpen(o); if (o) setText(start ?? ""); onOpenChange?.(o) }
  const add = () => { if (onAdd(text.trim())) set(false, true) }
  const change = (o: boolean, d?: { reason?: string; cancel?: () => void }) => {
    const typed = text.trim(), kept = start === undefined ? typed !== "" : typed !== start.trim()
    if (!o && d?.reason !== "escape-key" && kept && !onAdd(typed)) return d?.cancel?.()
    set(o, d?.reason === "escape-key")
  }
  return (
    <Popover open={open} onOpenChange={change}>
      <PopoverTrigger render={trigger} />
      <PopoverContent align="start" sticky data-slot="quote-box" finalFocus={() => (back.current ? box() ?? true : true)} className="max-h-(--available-height) w-72 gap-2 overflow-y-auto p-2">
        <Textarea
          autoFocus
          rows={3}
          value={text}
          aria-label="Comment on the quote"
          placeholder="Add a comment (optional)"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) { e.preventDefault(); add() } }}
          className="min-h-16 text-[13px]"
        />
        <div className="flex justify-end gap-1.5">
          <Button type="button" variant="ghost" size="xs" onClick={() => set(false, true)}>Cancel</Button>
          <Button type="button" size="xs" onClick={add}>{start === undefined ? "Add" : "Save"}</Button>
        </div>
      </PopoverContent>
    </Popover>
  )
}

// The old screen's cache clock (helpers.mjs cacheClock): minutes left of a Claude chat's 1-hour prompt cache since its
// last output, on the shared 1 s clock. from: that output's time; null, a chat with no output yet. Only the clock shows, its
// colour the state: green while warm, orange under 10 minutes left, red once expired; the time left is its hover and its label.
const CACHE_TONE: Record<string, string> = { warm: "text-success", cooling: "text-status-interrupted", cold: "text-destructive", "": "text-muted-foreground" }
function CacheClock({ from }: { from: number | null }) {
  const now = useNow(from !== null)
  const [text, old] = cacheClock(from === null ? null : Math.floor((now - from) / 60000))
  const state = old === "cooling" && parseInt(text) >= 10 ? "warm" : old
  const label = state === "" ? "Prompt cache: no output yet" : state === "cold" ? "Prompt cache expired" : `Prompt cache: ${text} left`
  return (
    <span data-slot="cache-clock" data-s={state} role="img" aria-label={label} title={`${label}. ${CACHE_WHY}`} className={cn("inline-flex items-center", CACHE_TONE[state])}>
      <ClockIcon className="size-3.5" aria-hidden="true" />
    </span>
  )
}

const NO_NAMES: AtName[] = []
type ChatThread = {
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

function readSavedSidebarWidth(): number {
  if (typeof window === "undefined") return SIDEBAR_DEFAULT
  try {
    const raw = window.localStorage.getItem(SIDEBAR_STORAGE_KEY)
    const num = Number(raw)
    if (Number.isFinite(num) && num >= SIDEBAR_MIN && num <= SIDEBAR_MAX) return Math.round(num)
  } catch {}
  return SIDEBAR_DEFAULT
}

// The Workspace card's sections, in the card's order. Right-clicking the card switches each on or off; the choice is kept.
const CARD_SECTIONS = [
  { id: "machine", label: "Machine and folder" },
  { id: "dev", label: "Open in Dev" },
  { id: "tasks", label: "Background tasks" },
  { id: "git", label: "Git" },
  { id: "macros", label: "Macros" },
  { id: "goal", label: "Goal line" },
  { id: "note", label: "Quick note" },
  { id: "workers", label: "Workers" },
  { id: "artifacts", label: "Artifacts" },
  { id: "asks", label: "Asks" },
  { id: "scheduled", label: "Scheduled" },
  { id: "usage", label: "Usage (5h, 7d)" },
  { id: "context", label: "Context" },
] as const
type CardSection = (typeof CARD_SECTIONS)[number]["id"]
const CARD_STORAGE_KEY = "p9-next-workspace-card"
// The kept list holds the sections changed from how they start: shown, except these.
const offAtFirst = (id: CardSection) => id === "note"
// The switcher's own list (focus-switcher.tsx is pinned), for dropping the modes switched off in Settings.
const FOCUS_ITEMS: FocusItem[] = [{ id: "chat", label: "Chat", shortcut: keyText("Ctrl 1") }, { id: "dev", label: "Dev", shortcut: keyText("Ctrl 2") }, { id: "bento", label: "Bento", shortcut: keyText("Ctrl 3") }]
// A phone's /next (the daemon marks the page it serves one; no desktop bridge): Dev is the desktop's
// screen, so that section leaves its card and its checklist.
const onPhone = () => !(window as { p9?: { chat?: unknown } }).p9?.chat && !!document.querySelector('meta[name="p9-remote"]')
const PHONE_OFF: CardSection[] = ["dev"]
// The phone's bottom nav, in order; a tab other than Chat is a footer page.
const PHONE_TABS: { id: "chat" | "usage" | "library" | "files" | "terminal" | "bento"; label: string; Icon: React.ComponentType }[] = [
  { id: "chat", label: "Chat", Icon: MessageSquareIcon },
  { id: "usage", label: "Usage", Icon: ChartNoAxesColumnIcon },
  { id: "library", label: LIBRARY, Icon: LibraryIcon },
  { id: "files", label: "Files", Icon: FolderIcon },
  { id: "terminal", label: "Terminal", Icon: SquareTerminalIcon },
  { id: "bento", label: "Bento", Icon: LayoutGridIcon },
]

function readCardHidden(): CardSection[] {
  if (typeof window === "undefined") return []
  try {
    const ids = JSON.parse(window.localStorage.getItem(CARD_STORAGE_KEY) ?? "[]")
    return Array.isArray(ids) ? CARD_SECTIONS.map((c) => c.id).filter((id) => ids.includes(id)) : []
  } catch {
    return []
  }
}

function writeCardHidden(ids: CardSection[]) {
  try {
    if (ids.length) window.localStorage.setItem(CARD_STORAGE_KEY, JSON.stringify(ids))
    else window.localStorage.removeItem(CARD_STORAGE_KEY)
  } catch {}
}

function readSavedSideWidth(): number {
  if (typeof window === "undefined") return SIDE_MIN
  let saved = 0
  try { saved = Number(window.localStorage.getItem(SIDE_STORAGE_KEY)) } catch {}
  return saved >= SIDE_MIN ? Math.round(saved) : Math.round(Math.max(SIDE_MIN, Math.min(720, window.innerWidth * 0.36)))
}

function writeSavedSidebarWidth(px: number) {
  if (typeof window === "undefined") return
  try {
    const clamped = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(px)))
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(clamped))
  } catch {}
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = React.useState(true)
  React.useEffect(() => {
    const mql = window.matchMedia(query)
    const update = () => setMatches(mql.matches)
    update()
    mql.addEventListener("change", update)
    return () => mql.removeEventListener("change", update)
  }, [query])
  return matches
}

// Settings is its own window (settings.tsx); Files and Bento are the phone's tabs, and a phone's Terminal is its real one.
// Split view is not a page: it opens a second chat beside the first.
type FooterPage = Exclude<SidebarFooterAction, "settings" | "updates" | "split"> | "files" | "bento"
// A Mission focus left from before shows Bento, and keeps Bento's terminal.
const termFocus = (f: string) => (f === "mission" ? "bento" : f)
const PAGE_COPY: Record<Exclude<FooterPage, "usage" | "github" | "library" | "files" | "bento">, { title: string; body: string }> = { // usage: usage-page.tsx, github: github-page.tsx, library: library.tsx, files: files.tsx
  terminal: { title: "Terminal", body: "The terminal opens in the P9 desktop app." },
}

// In the app (the window's bridge is there) the chats are live, and on a phone (the daemon marks the page it serves one) they
// are live over HTTP; in a plain browser and the layout tests, the sample chats the page loaded (demo).
function makeStore(demo?: Store): Store {
  const fake = demo ?? createFakeStore()
  if ((window as { p9?: { chat?: unknown } }).p9?.chat) return createLiveStore(fake).start()
  return document.querySelector('meta[name="p9-remote"]') ? createLiveStore(fake, phoneChat(), undefined, undefined, phoneUsage).start() : fake
}

type Store = ReturnType<typeof createFakeStore>
// pane: split view's right pane, a whole chat (its steps, artifacts, queue, Stop and box) drawn by this same component on
// the store as that chat sees it (store.view). It draws only the chat stage; the window's sidebar, top bar, cards, keys and
// page-wide listeners stay the main pane's. clear: the main pane's cards float over it, so its column keeps clear of them.
// pane: split view's right pane, a chat on its own store view. drafts: the window's boxes, one per chat, kept by the main
// pane, so a chat's unsent words stay with it in either pane and a handed-back message goes in its box once.
type Drafts = [Record<string, Draft>, React.Dispatch<React.SetStateAction<Record<string, Draft>>>]
export default function NextApp({ pane, demo }: { pane?: { store: Store; clear: boolean; drafts: Drafts }; demo?: Store } = {}) {
  const [own, setStore] = React.useState<Store>(() => pane?.store ?? makeStore(demo))
  const store = pane?.store ?? own // a pane whose chat is replaced is handed the new chat's
  const storeRef = React.useRef(store)
  storeRef.current = store
  const [isPhone] = React.useState(onPhone)
  // The window's first draw is on screen and its buttons answer: test/next-bundle.test.mjs counts the JS parsed before it.
  React.useEffect(() => { if (!pane) performance.mark("p9-next-usable") }, [])
  const noticeMachine = React.useRef<Machine | null | undefined>(undefined) // undefined: main has not answered yet
  // Load multi-machine client support after first paint so startup JS stays unchanged.
  React.useEffect(() => {
    if (pane) return
    const p9 = (window as { p9?: { chat?: unknown; server?: unknown; machineChat?: (addr: string, a: string, b?: unknown) => Promise<unknown> } }).p9
    const primaryChat = p9?.chat ? p9.chat : document.querySelector('meta[name="p9-remote"]') ? phoneChat() : null
    if (!primaryChat) return
    // P9's own notices wait for multi-store to know which machine they are from.
    const { setNoticeFormatter } = store as { setNoticeFormatter?: (fn: (n: unknown, now?: boolean) => unknown) => void }
    setNoticeFormatter?.((n, now) => now ? n : null)
    let dead = false
    let multi: { stop?: () => void } | null = null
    import("./multi-store.mjs").then(({ attachMultiMachine }) => {
      if (dead) return
      multi = attachMultiMachine(store, primaryChat, { isDesktop: !!p9?.chat, usage: p9?.chat ? undefined : phoneUsage, machineChat: p9?.machineChat, desktopMachine: (entry: { local?: boolean; name: string }) => {
        const m = noticeMachine.current ?? null
        return { count: m ? remoteHosts({ ...m, hosts: Object.keys(m.names ?? {}) }).length + Number(!noLocal()) : 0, name: displayMachineName(entry, m) }
      }, named: () => !p9?.server || noticeMachine.current !== undefined })
      setStore(multi as unknown as Store)
    }).catch(() => { setNoticeFormatter?.((n) => n) })
    return () => { dead = true; multi?.stop?.() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const [snap, setSnap] = React.useState(() => store.getState())
  React.useEffect(() => {
    // A streaming reply sends many updates per frame; drawing each one laid the whole thread out several times a frame.
    // The first update draws at once (a click shows in its own frame); more in that frame wait and the newest draws on the
    // next one. A hidden page gets no frames, so it takes each update as it comes.
    let next: ReturnType<Store["getState"]> | null = null, frame = 0
    const unsub = store.subscribe((s: ReturnType<Store["getState"]>) => {
      if (typeof document !== "undefined" && document.hidden) { cancelAnimationFrame(frame); frame = 0; next = null; setSnap(s); return }
      if (frame) { next = s; return }
      setSnap(s)
      frame = requestAnimationFrame(() => { frame = 0; const n = next; next = null; if (n) setSnap(n) })
    })
    // What the store took before this effect ran (a live daemon can answer before the first paint) is read once here.
    setSnap(store.getState())
    return () => { unsub(); cancelAnimationFrame(frame) }
  }, [store])
  // Once per start: /setup for the bell's Set up row, and the wizard on the first start while a check fails (setup-open.tsx).
  const [settled, setSettled] = React.useState(false) // the first start's setup is read: the next question may come
  React.useEffect(() => { if (!pane) void firstStart().finally(() => setSettled(true)) }, []) // eslint-disable-line react-hooks/exhaustive-deps

  const isDesktop = useMediaQuery("(min-width: 48rem)")
  const isWide = useMediaQuery("(min-width: 64rem)")
  const [sidebarWidth, setSidebarWidth] = React.useState<number>(() => readSavedSidebarWidth())
  const [mobileDrawer, setMobileDrawer] = React.useState<"nav" | null>(null)
  // The side cards' one open state. null = the width's default: open where they float, closed where they would be a drawer.
  const [cardsPref, setCardsPref] = React.useState<boolean | null>(null)
  // The Preview card: a macro's preview address with no room for its tab, from its row's Open preview or a run with Open preview on run.
  // Each open is a new one (n), so a run of the same macro loads its page again.
  const [preview, setPreview] = React.useState<(import("./preview").PreviewAt & { n: number }) | null>(null)
  // A window under 1400px at start opens with the cards closed, so the chat has the full width; the header button opens them.
  const [roomy] = React.useState(() => typeof window === "undefined" || window.innerWidth >= 1400)
  // The side cards float only while the chat keeps its 300px minimum beside them; otherwise they open as a drawer.
  const [stackFits, setStackFits] = React.useState(true)
  const floatStack = isDesktop && stackFits
  // A drawer exists only in the mode that needs it, so widening the window can never leave one open over its desktop twin
  // Narrowing from floating to drawer width puts open cards back to the drawer's default (closed), so a drawer never pops over a window the user shrank
  const [prevFloat, setPrevFloat] = React.useState(floatStack)
  if (prevFloat !== floatStack) {
    setPrevFloat(floatStack)
    if (!floatStack && cardsPref) setCardsPref(null)
  }
  // Footer pages: Settings, Usage, Terminal and Split view open in the reading column; real pages wire in Part 2.
  // A phone back from a sign-in with drafts kept opens on Files, where they come back (files.tsx KEPT; not imported, files.tsx loads on first use).
  const [page, setPage] = React.useState<FooterPage | null>(() => (isPhone && (localStorage.getItem("p9-next-file-drafts") || oldFileDraft()) ? "files" : null))
  // A project's page (its id), opened from the chat's breadcrumb; it stands where the chat's messages are.
  const [projectPage, setProjectPage] = React.useState<string | null>(null)
  const chats = snap.chats as ChatThread[]
  const past = (snap as { past?: ChatThread[] }).past, withPast = past?.length ? [...chats, ...past].sort((a: any, b: any) => +!!b.pinned - +!!a.pinned || b.saidAt - a.saidAt) : chats // for a project's page and search
  // Split view (desktop): a second chat (id) in a right pane beside the open one. Off keeps id, so turning it on again
  // shows the same chat. The two panes share the stage left of the floating cards evenly: the right pane keeps clear of
  // them (pane.clear), so neither column runs under them.
  // next: the chat that replaces it (another agent picked while it was empty), shown once the list has it; key: the pane
  // stays the same one through that, its open menu too.
  const [splitAt, setSplit] = React.useState<{ on: boolean; id: string | null; next?: string; key?: string | null }>({ on: false, id: null })
  const split = chats.some((c) => c.id === splitAt.next) ? { ...splitAt, id: splitAt.next! } : splitAt
  const splitShown = !pane && isDesktop && !isPhone && snap.focus === "chat" && split.on && chats.some((c) => c.id === split.id)
  // The side panel (side-panel.tsx): the open chat's tabs beside it, on a desktop in Chat with room for both. Without that
  // room, in split view and under a page, what would open there opens in its window. While it shows, the side cards are
  // hidden, not closed: they come back as they were.
  const panelChat = !pane && isDesktop && !isPhone && snap.focus === "chat" && !splitShown && !page && !projectPage && chats.some((c) => c.id === snap.activeChatId) ? snap.activeChatId as string : null
  const side = React.useSyncExternalStore(panelTabs.subscribe, () => panelTabs.of(panelChat)) as SideTabs
  const [panelFits, setPanelFits] = React.useState(true)
  const panelShown = !!panelChat && panelFits && side.open && side.tabs.length > 0
  const [sideWidth, setSideWidth] = React.useState(readSavedSideWidth), sideRef = React.useRef<HTMLDivElement>(null), stageRef = React.useRef(0)
  const panelRoom = React.useRef<string | null>(null) // read by listeners made once
  panelRoom.current = panelFits ? panelChat : null
  // Whether the panel took it. quiet: an agent opened it. From the keyboard, focus goes to its tab.
  const openSide = (tab: SideTab, quiet?: boolean, chat = panelRoom.current) => {
    if (!chat || chat !== panelRoom.current) return false
    const at = document.activeElement
    if (!quiet && at?.matches(":focus-visible") && !at.matches("input, textarea, [contenteditable=true]")) panelTabs.wantFocus(tab.id)
    panelTabs.show(chat, tab, quiet)
    return true
  }
  const openSideRef = React.useRef(openSide)
  openSideRef.current = openSide
  const showCards = () => { panelTabs.shut(storeRef.current.getState().activeChatId); setCardsPref(true) }
  // Files: a tab where there is room, else its card. dir: a folder shown open in it.
  const showTree = (dir?: string) => {
    if (isLive && openSide(treeTab(dir) as SideTab)) return
    if (dir !== undefined) setFilesAt((was) => ({ dir, n: (was?.n ?? 0) + 1 }))
    setShowFiles(true); showCards()
  }
  // A tab where there is room, else its card; one at a time. chat: whose run opened it, which may no longer be the one shown.
  const showPreview = (at: import("./preview").PreviewAt & { id: string }, chat?: string) => {
    const tab = previewTab(at.id, at.url, at.name) as SideTab
    if (chat && panelRoom.current && chat !== panelRoom.current) return panelTabs.show(chat, tab)
    if (openSide(tab)) return setPreview(null)
    showTop(); setPreview((p) => ({ url: at.url, name: at.name, n: (p?.n ?? 0) + 1 })); showCards()
  }
  const cardsOpen = !pane && !panelShown && (cardsPref ?? (floatStack && roomy))
  // Moving to Dev or Bento closes the chats sidebar and the cards; moving to Chat opens them
  // (the cards as on first open: closed on a narrow window). Each still opens and closes there by its button.
  const lastFocus = React.useRef(snap.focus)
  React.useEffect(() => {
    if (lastFocus.current === snap.focus) return
    lastFocus.current = snap.focus
    const chat = snap.focus === "chat"
    // Only what is shown: the saved sidebar choice stays the user's own (Ctrl B or its button), so P9 starts in Chat as they
    // left it. A true cards choice made in the same click (Bento's open folder) is kept.
    setSidebarOn(chat)
    setCardsPref((p) => (chat ? p || null : false))
  }, [snap.focus])
  // Ctrl K's Toggle files pane reads it (its rows are made once).
  const filesShown = React.useRef<"tab" | boolean>(false)
  const navOpen = mobileDrawer === "nav" && !isDesktop
  const cardsDrawer = cardsOpen && !floatStack
  const drawerOpen = navOpen || cardsDrawer
  React.useEffect(() => {
    if (mobileDrawer && !navOpen) setMobileDrawer(null)
  }, [mobileDrawer, navOpen])
  // A phone's Back (Android's button, iOS's edge swipe) on a chat opens the Chats list, as the old phone page did, rather
  // than leaving P9: the chat on screen holds one history entry, and going back past it opens the drawer. Back from the
  // list leaves.
  const phoneBack = !isDesktop && !pane
  React.useEffect(() => {
    if (!phoneBack) return
    // The Chats list opened with the menu button is closed by Back instead (the entry comes back with the chat), and so is
    // an open Settings window.
    const pop = () => {
      if (history.state?.p9chat) return
      if (settingsOpenRef.current) { setSettingsOpen(false); setSettingsAt(null); history.pushState({ ...(history.state ?? {}), p9chat: true }, "") }
      else setMobileDrawer((d) => d ? null : "nav")
    }
    window.addEventListener("popstate", pop)
    return () => window.removeEventListener("popstate", pop)
  }, [phoneBack])
  // The entry is added once the page has had a tap: Safari and Chrome skip, on Back, an entry a page added before any, so
  // Back left /next and loaded it again (seen on an iPhone).
  React.useEffect(() => {
    if (!phoneBack || navOpen) return
    const add = () => { if (!history.state?.p9chat) history.pushState({ ...(history.state ?? {}), p9chat: true }, "") }
    // Not every touchend, click or key is a gesture (a scroll's end, Escape): wait for one that is.
    const active = () => (navigator as { userActivation?: { hasBeenActive: boolean } }).userActivation?.hasBeenActive ?? true
    if (active()) { add(); return }
    const on = ["touchend", "click", "keydown"], once = () => { if (!active()) return; on.forEach((n) => window.removeEventListener(n, once, true)); add() }
    on.forEach((n) => window.addEventListener(n, once, true))
    return () => on.forEach((n) => window.removeEventListener(n, once, true))
  }, [phoneBack, navOpen])
  // On a phone in Chat Focus, a swipe right from the left half of the screen opens the Chats list (edge-swipe.mjs). Not while a window is over the page (a
  // picture, a menu, an ask: its backdrop reaches the edge too), nor on something scrolled sideways (a code block, a table:
  // the drag scrolls it back), nor on a toast (the drag dismisses it; one elsewhere on the page does not count).
  const chatFocus = snap.focus === "chat"
  React.useEffect(() => {
    if (isDesktop || !chatFocus || navOpen) return
    let start: { x: number; y: number } | null = null
    const down = (e: TouchEvent) => {
      const t = e.touches[0]
      let sideways = false
      for (let el = e.target as Element | null; el && !sideways; el = el.parentElement) sideways = el.scrollLeft > 0
      start = e.touches.length === 1 && fromEdge(t.clientX, window.innerWidth) && !sideways && !(e.target as Element).closest("[data-slot=toast]") && !document.querySelector(MODAL + ",[role=menu]") ? { x: t.clientX, y: t.clientY } : null
    }
    const move = (e: TouchEvent) => {
      const t = e.touches[0]
      // A drag that grows a text selection is not a swipe.
      if (start && t && isEdgeSwipe(start, { x: t.clientX, y: t.clientY }, window.innerWidth) && document.getSelection()?.isCollapsed !== false) { start = null; setMobileDrawer("nav") }
    }
    const up = () => { start = null }
    window.addEventListener("touchstart", down, { passive: true })
    window.addEventListener("touchmove", move, { passive: true })
    window.addEventListener("touchend", up, { passive: true })
    window.addEventListener("touchcancel", up, { passive: true })
    return () => { window.removeEventListener("touchstart", down); window.removeEventListener("touchmove", move); window.removeEventListener("touchend", up); window.removeEventListener("touchcancel", up) }
  }, [isDesktop, chatFocus, navOpen])

  const [phoneSearch, setPhoneSearch] = React.useState(false) // the search box under the header, below 64rem
  React.useEffect(() => { if (isWide) setPhoneSearch(false) }, [isWide]) // the header's own box takes over
  const searchChats = (store as { searchChats?: React.ComponentProps<typeof ChatSearch>["search"] }).searchChats
  const [fileQuery, setFileQuery] = React.useState("")
  const [openFolders, setOpenFolders] = React.useState<Record<string, boolean>>({ apps: true, scripts: false })
  // The desktop terminal, as the old screen's: each focus remembers whether it shows it, and Chat and Bento float it
  // until it is docked (Dev docks it only). A browser has no terminal, so its footer Terminal stays the page that says so.
  const termHere = !isPhone && !pane && !!(window as { p9?: { terminalOpen?: unknown } }).p9?.terminalOpen
  const [term, setTerm] = React.useState<Record<string, boolean>>({}), [termDocked, setTermDocked] = React.useState<Record<string, boolean>>({})
  const toggleTerm = () => { const f = termFocus(storeRef.current.getState().focus); setTerm((t) => ({ ...t, [f]: !t[f] })) }
  const usageNames = React.useMemo(() => ({ claude: "Claude", codex: "Codex", ...Object.fromEntries((snap.agents as ModelAgent[]).map((a) => [a.id, a.name])) }), [snap.agents])
  const [sprintScripts, setSprintScripts] = React.useState<{ project: string; lead: string | null } | null>(null)
  // The sprint whose Setup (prep: not started yet; setup: a started one's, opened from its page) or page shows in the
  // project page's place; leaving or changing the project page leaves it too.
  const [sprintOpen, setSprintOpen] = React.useState<{ lead: string; prep: boolean; setup?: boolean } | null>(null)
  const sprintLead = sprintOpen?.lead
  // Sprint view on the card opens the page and the sprint together, so that one change keeps it.
  const sprintWith = React.useRef<string | null>(null)
  React.useEffect(() => { if (sprintWith.current === null || sprintWith.current !== projectPage) setSprintOpen(null); sprintWith.current = null }, [projectPage])
  // Any chat opened (the bell, New chat, a row) closes it; the bell also when it opens the chat already shown.
  React.useEffect(() => setProjectPage(null), [snap.activeChatId])
  const [settingsOpen, setSettingsOpen] = React.useState(false)
  const [settingsUp, setSettingsUp] = React.useState(false) // stays true until the closed window has faded out
  if (settingsOpen && !settingsUp) setSettingsUp(true)
  const [updatesOpen, setUpdatesOpen] = React.useState(false)
  // The chat beside the editor in Dev Focus: off by default, kept where the old screen kept it.
  const [devChat, setDevChatNow] = React.useState(() => { try { return localStorage.getItem("eh-dan-chat:dev") === "on" } catch { return false } })
  const setDevChat = (on: boolean) => { setDevChatNow(on); try { localStorage.setItem("eh-dan-chat:dev", on ? "on" : "off") } catch {} }
  // Which side that chat sits on, under the old screen's key for the Dev side panel's edge: right unless moved.
  const [devLeft, setDevLeftNow] = React.useState(() => { try { return localStorage.getItem("eh-side-edge:dev") === "left" } catch { return false } })
  const setDevLeft = (left: boolean) => { setDevLeftNow(left); try { localStorage.setItem("eh-side-edge:dev", left ? "left" : "right") } catch {} }
  // In Dev, what the user sends to the chat column (a footer page, a chat picked or made, Send to chat) turns Chat beside
  // on, so it is seen. Only their actions: a chat the store opens in place of a deleted one leaves it as it was.
  const showChat = () => { const f = store.getState().focus; if (f === "dev") setDevChat(true); else if (f === "bento" || f === "mission") store.setFocus("chat") }
  // The chats sidebar in Chat and Dev: one state for both, open by default, closed and opened by its header button or
  // Ctrl B, kept over reloads. A choice saved under Dev's own key before both shared it still counts.
  const [sidebarOn, setSidebarOn] = React.useState(() => { try { return (localStorage.getItem("p9-next-sidebar") ?? localStorage.getItem("p9-next-sidebar:dev")) !== "off" } catch { return true } })
  const flipSidebar = () => setSidebarOn((on) => { try { localStorage.setItem("p9-next-sidebar", on ? "off" : "on") } catch {} return !on })
  const [settingsAt, setSettingsAt] = React.useState<SettingsAt | null>(null)
  const settingsOpenRef = React.useRef(settingsOpen)
  settingsOpenRef.current = settingsOpen
  // The sidebar's Updates arrow: blue and filling while P9 downloads (main pushes each step), green once P9 is ready to
  // install, amber while an agent program is older than P9 needs (programs.ts, loaded after the page), else grey. P9's own
  // state wins. It opens the Updates popover in every window on a daemon; undefined hides it (a page with no daemon).
  // Read on open, then every 30 minutes and when Settings or the popover closes.
  type P9Update = { state?: string; available?: string | null; percent?: number | null } | null
  const [p9Update, setP9Update] = React.useState<P9Update | undefined>(undefined)
  const [oldProgram, setOldProgram] = React.useState<string | undefined>(undefined)
  // A slow read answering after a push must not move the fill back.
  const takeUpdate = React.useCallback((u: P9Update) => setP9Update((was) => was?.state === "downloading" && u?.state === "downloading"
    && was.available === u.available && (was.percent ?? -1) > (u.percent ?? -1) ? was : u), [])
  React.useEffect(() => { if (!pane) (window as any).p9?.onUpdates?.(takeUpdate) }, [])
  React.useEffect(() => {
    const w = (window as any).p9
    if (pane) return // the main pane reads it
    if (!w && !onPhone()) return
    const p9 = (): Promise<P9Update> => w?.updates ? w.updates().catch(() => null) : Promise.resolve(null)
    // P9's answer shows the arrow at once; a slow or unanswered programs read only colors it later.
    const read = () => p9().then((u) => {
      takeUpdate(u)
      import("./programs").then((m) => m.programsWaiting()).then(setOldProgram, () => {})
    })
    if (!settingsOpen && !updatesOpen) read() // read again when Settings or the Updates popover closes: a check may have run there
    const t = setInterval(read, 30 * 60_000)
    addEventListener("p9:programs", read) // updated beside a message that said it is too old
    return () => { clearInterval(t); removeEventListener("p9:programs", read) }
  }, [settingsOpen, updatesOpen])
  const update: UpdateArrow | null | undefined = p9Update === undefined ? undefined
    : p9Update?.state === "downloading" ? { tone: "downloading", label: `Downloading P9 ${p9Update.available}`, percent: p9Update.percent }
    : p9Update?.state === "ready" ? { tone: "ready", label: `P9 ${p9Update.available} is ready. Click to update` }
    : oldProgram ? { tone: "waiting", label: `${oldProgram} needs an update` } : null
  // The Workspace card's machine line: main's p9:server on the desktop, read again when its menu opens, a name changes in
  // Settings > Remote Connect, or the remote comes up (remote-connect.tsx); a phone or browser on the daemon has its hostname in the page.
  const [machine, setMachine] = React.useState<Machine | null>(null)
  const readMachine = React.useCallback(() => { (window as { p9?: { server?: () => Promise<Machine> } }).p9?.server?.().then((m) => { noticeMachine.current = m ?? noticeMachine.current ?? null; if (m) setMachine(m) }, () => { noticeMachine.current ??= null }) }, [])
  React.useEffect(() => {
    readMachine()
    for (const e of ["p9:machine-names", "p9:remote-up"]) addEventListener(e, readMachine)
    return () => { for (const e of ["p9:machine-names", "p9:remote-up"]) removeEventListener(e, readMachine) }
  }, [readMachine])
  // A Mac with no P9 of its own and no machine picked: the welcome covers the window, and no shortcut works behind it.
  const noMachine = !pane && !!machine && !machine.host && noLocal()
  const noMachineRef = React.useRef(false)
  noMachineRef.current = noMachine
  const [amOpen, setAmOpen] = React.useState(false)
  // Ctrl+K: one registry for the command list's rows and their keys (commands.mjs), as on the old screen.
  const [cmdsOpen, setCmdsOpen] = React.useState(false)
  // The desktop's quit keeps or stops the sessions as last chosen (Settings → General's Persistent), told once at the start.
  React.useEffect(() => { if (!pane) tellMode() }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // The project a new chat starts in: the picked one, none for All projects.
  const pickedProject = () => { const id = store.getState().selectedProjectId; return id === "all" ? null : id }
  // New Claude or Codex chat from Ctrl K: in the picked project, as the New chat button (none for All projects).
  const newAgentChat = (agent: string) => {
    store.addChat({ agent, projectId: pickedProject() } as Parameters<typeof store.addChat>[0])
    setPage(null); showChat()
  }
  // The chat shown now and the one before it, for Ctrl Tab.
  const chatsSeen = React.useRef<string[]>([])
  React.useEffect(() => { const id = snap.activeChatId; if (id && id !== chatsSeen.current[0]) chatsSeen.current = [id, chatsSeen.current[0]] }, [snap.activeChatId])
  // Split view's toggle, set once it is made below (the commands are made once).
  const splitRef = React.useRef<() => void>(() => {})
  // U8: the slim Temporary P9 on a remote has no Mission Control, which Bento stands for here: no Bento while on it.
  const slimRef = React.useRef(false)
  const focusHere = (s: Parameters<typeof focusOn>[0], f: Focus) => focusOn(s, f) && !(f === "bento" && slimRef.current)
  const cmds = React.useMemo(() => {
    const c = commands()
    c.add(["Command list", () => setCmdsOpen((v) => !v), { hint: "Ctrl K", key: (e: KeyboardEvent) => (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key?.toLowerCase() === "k", palette: false }],
      // Ctrl B in Chat and Dev, as the old screen's panel; the terminal keeps its own Ctrl B (tmux's prefix). The message
      // box has no Ctrl B of its own, so the key works from it too. The phone keeps its drawer, so neither the key nor the row is there.
      ["Chats sidebar", flipSidebar, { hint: "Ctrl B", key: (e: KeyboardEvent) => e.ctrlKey && !e.shiftKey && !e.altKey && e.key?.toLowerCase() === "b",
        when: (e?: KeyboardEvent) => ["chat", "dev", "bento"].includes(store.getState().focus) && matchMedia("(min-width: 48rem)").matches && !(e?.target as Element | null)?.closest?.('[data-slot="dev-terminal"], [contenteditable]:not([data-slot="file-text"])') }],
      ["Toggle terminal", toggleTerm, { hint: "Ctrl `", key: (e: KeyboardEvent) => e.ctrlKey && e.code === "Backquote", when: () => termHere }],
      // Ctrl or Alt 1-3 switch focus from anywhere (Alt for a browser, where Chrome keeps Ctrl 1-8 for its tabs), each while
      // its mode is on. Ctrl Tab goes back to the chat shown before this one, in Chat. Ctrl =, - and 0 zoom: the window has
      // no menu, so nothing else answers them, and a browser keeps its own.
      ...([["chat", "Chat Focus"], ["dev", "Dev Focus"], ["bento", "Bento"]] as const).map(([f, label], i) => [label, () => { setPage(null); storeRef.current.setFocus(f) },
        { hint: `Ctrl ${i + 1}`, key: (e: KeyboardEvent) => e.code === `Digit${i + 1}` && e.ctrlKey !== e.altKey && !e.shiftKey, when: () => focusHere(settings.get(), f) && !(isPhone && f === "dev") }] as const),
      ["Previous chat", () => { const id = chatsSeen.current[1]; storeRef.current.selectChat(id); setPage(null); setProjectPage(null) },
        { hint: "Ctrl Tab", key: (e: KeyboardEvent) => e.ctrlKey && e.key === "Tab",
          when: (e?: KeyboardEvent) => storeRef.current.getState().focus === "chat" && storeRef.current.getState().chats.some((c: ChatThread) => c.id === chatsSeen.current[1] && !c.archived) && !(e?.target as Element | null)?.closest?.('[data-slot="dev-terminal"]') }],
      ...([["Zoom in", "Equal", 0.1, "="], ["Zoom out", "Minus", -0.1, "-"], ["Reset zoom", "Digit0", 0, "0"]] as const).map(([label, code, step, k]) => [label, () => zoomTo(step ? zoomNow() + step : 1),
        { hint: `Ctrl ${k}`, key: (e: KeyboardEvent) => e.code === code && e.ctrlKey && !e.altKey, when: () => !!(window as any).p9?.setSettings && !!settings.get() }] as const),
      ["Settings", () => setSettingsOpen(true)], ["Usage", () => { setPage("usage"); showChat() }], ["GitHub", () => { setPage("github"); showChat() }], [LIBRARY, () => { setPage("library"); showChat() }], ...((window as any).p9?.anymouse ? [["Anymouse", () => setAmOpen(true)] as const] : []),
      // Only where Settings has a Stop all to show: none in sample data.
      ...((store as any).stopAll ? [["Stop all sessions", () => { setSettingsAt({ page: "General", id: "session-controls" }); setSettingsOpen(true) }] as const] : []),
      // The Files card on a desktop; a phone's Files page.
      // Files counts as open only while the cards show it: else the row opens both.
      ["Toggle files pane", () => {
        if (!matchMedia("(min-width: 48rem)").matches) return setPage("files")
        if (filesShown.current === "tab") return panelTabs.close(panelRoom.current, "tree")
        if (filesShown.current) return setShowFiles(false)
        showTree()
      }],
      ...((window as any).p9?.preview ? [["Open a localhost page", () => { if (!openSideRef.current(localTab() as SideTab)) setAttachSay("No room beside the chat. Make the window wider or leave split view.") }] as const] : []),
      // Files open with its search box ready to type in (the old screen's Browse files).
      ["Browse files", () => {
        if (!matchMedia("(min-width: 48rem)").matches) setPage("files"); else showTree()
        setFindFiles(true)
      }],
      ["Toggle chat split", () => splitRef.current(), { when: () => storeRef.current.getState().focus === "chat" && matchMedia("(min-width: 48rem)").matches }])
    return c
  }, [])
  React.useEffect(() => {
    if (pane) return
    const onKey = (e: KeyboardEvent) => { if (!noMachineRef.current) cmds.key(e) }
    window.addEventListener("keydown", onKey)
    return () => window.removeEventListener("keydown", onKey)
  }, [cmds])

  // A macro's own key runs it on the open chat, as the old card's macroKeys: in the 'macros' group, after the built-in keys
  // so those win. Not in Ctrl K twice: the palette already lists this chat's macros.
  const coverRef = React.useRef(false)
  coverRef.current = !!page || !!projectPage
  const macroKeys = ((snap.macros ?? []) as { id: string; title: string; key?: string }[]).filter((m) => m.key).map((m) => m.id + "=" + m.key).join("\n")
  React.useEffect(() => {
    const keyed = ((storeRef.current.getState().macros ?? []) as { id: string; title: string; key?: string }[]).filter((m) => m.key)
    cmds.set("macros", keyed.map((m) => [m.title, () => (storeRef.current as unknown as { toggleMacro: (id: string, w: string, how: string) => void }).toggleMacro(m.id, "run", "key"), {
      palette: false, key: (e: KeyboardEvent) => canonKey(e) === canonKey(m.key), when: (e?: KeyboardEvent) => {
        // As the old chatAt: pressed in the open chat (its pane, or nothing focused), never in a dialog, another box, an archived
        // chat or with a page (Usage, a project's) over the chat.
        const st = storeRef.current.getState(), c = st.chats.find((x: ChatThread) => x.id === st.activeChatId) as (ChatThread & { archived?: boolean }) | undefined
        const at = e?.target as Element | null
        return st.focus === "chat" && !!c && !c.archived && !coverRef.current && !document.querySelector(MODAL) && (!at || at === document.body || !!at.closest?.('[data-slot="chat-main"]') && !at.closest('[data-slot="split-pane"]'))
      } }]))
  }, [macroKeys, cmds, store]) // eslint-disable-line react-hooks/exhaustive-deps

  // Right-side floating overlay panels: Macros anchored in top slot; Workspace, Files, Artifacts, Tasks stack below it.
  const [showFiles, setShowFiles] = React.useState(false)
  // What is open and searched in the Files card, for when a resize draws it in its other place (drawer or beside the chat);
  // dropped once the card or the cards are closed by hand, or the mode (Chat, Dev, Bento) changes. Another chat keeps it.
  const filesKept = React.useMemo(() => new Map<string, unknown>(), [showFiles, snap.focus, cardsPref === false]) // eslint-disable-line react-hooks/exhaustive-deps
  filesShown.current = panelShown ? side.front === "tree" && "tab" : showFiles && cardsOpen
  const [showArtifacts, setShowArtifacts] = React.useState(false)
  // ponytail: the Artifacts/Changes tab is one choice for every chat and resets on reload (the old screen kept it per chat in
  // localStorage p9-chat-files:<id>); keep it per chat if switching chats on the wrong tab turns out to cost clicks.
  const [artTab, setArtTab] = React.useState<"artifacts" | "changes">("artifacts")
  const changes = ((snap as { changes?: Change[] }).changes ?? [])
  // Open in Dev shows where the desktop can open a file, Dev Focus is on in Settings and the file is inside the workspace /setup
  // reports (the old screen's CF.ws: none known yet, no button). Send to chat and Create PR show while the chat takes messages
  // (not moving or moved: the box's own rule).
  const savedSettings = React.useSyncExternalStore(settings.subscribe, settings.get)
  const ws = React.useSyncExternalStore(setupStore.subscribe, () => setupStore.get()?.workspace ?? null) as string | null
  const devOn = !!(window as { p9?: { openInDev?: unknown } }).p9?.openInDev && focusOn(savedSettings, "dev")
  const inWs = (p: string) => !!ws && /^(\/|[A-Za-z]:[\\/])/.test(p) && wsPath({ ws }, p, "") !== null
  const [showAsks, setShowAsks] = React.useState(false)
  // The Asks list opens under the card, which many workers make taller than the window: once its first Ask is drawn
  // (AskBlock may still be loading), or its empty line, the list scrolls into view, once for each time it is opened.
  const asksDue = React.useRef(false)
  const asksIn = React.useCallback((el: HTMLElement | null) => {
    if (!el || !asksDue.current) return
    asksDue.current = false
    el.closest('[data-slot="asks-panel"]')?.scrollIntoView({ block: "nearest" })
  }, [])
  const openAsksList = () => {
    asksDue.current = true
    setShowAsks(true)
    asksIn(document.querySelector<HTMLElement>("[data-asks-first]"))
  }
  // This chat's open Asks, oldest first (a live store only), and an answer to one: from its block ('chat') or the list ('list').
  const openAsks = ((snap as { openAsks?: UserAsk[] }).openAsks ?? [])
  const answerAsk = (id: string, text: string, via: "chat" | "list") => (store as { answerAsk?: (id: string, text: string, via: string) => boolean }).answerAsk?.(id, text, via)
  const [cardHidden, setCardHidden] = React.useState<CardSection[]>(readCardHidden)
  // The Git rows; a row opens the side cards and the Git card runs it.
  const [gitAsk, setGitAsk] = React.useState<string | null>(null)
  const gitNow = React.useRef<{ st: GitStatus | null; run: string | null; pr: GitPr; shown: boolean } | null>(null)
  const gitSnap = "live" in snap ? (snap as { git?: { st: GitStatus | null; run: string | null; pr: GitPr } }).git : undefined
  const gitLive = !!gitSnap?.st
  // Shown: the Git section is one the person keeps on the card (a hidden or not-yet-live one has no card to run in).
  gitNow.current = gitSnap ? { ...gitSnap, shown: !cardHidden.includes("git") } : null
  React.useEffect(() => {
    if (!gitLive) return void cmds.set("git", [])
    let on = true
    void import("../git-state.mjs").then(({ menuItems }) => on && cmds.set("git", ([["Git: Commit…", "commit"], ["Git: Push", "push"], ["Git: Pull", "pull"],
      ["Git: View pull request", "view-pr"], ["Git: Open pull request…", "open-pr"]] as const).map(([label, action]) => [label, () => { openCards(); setShowWorkspace(true); setGitAsk(action) }, {
      hint: "Git", when: () => { const g = gitNow.current; return !!g?.st && g.shown && !g.run && !menuItems(g.st, g.pr).find((i: { action: string; disabled: boolean }) => i.action === action)?.disabled } }])))
    return () => { on = false }
  }, [gitLive, cmds]) // eslint-disable-line react-hooks/exhaustive-deps
  const setCardSection = (id: CardSection, on: boolean) =>
    setCardHidden((h) => { const rest = h.filter((x) => x !== id); return on !== offAtFirst(id) ? rest : [...rest, id] })
  React.useEffect(() => writeCardHidden(cardHidden), [cardHidden])
  const [showWorkspace, setShowWorkspace] = React.useState(true)

  // Composer state
  // Composer state, kept per chat so an unsent draft never follows the user into another chat
  // The preview's sample chips; a live chat never holds text chips, so no made-up name reaches a real agent.
  const ownDrafts = React.useState<Record<string, Draft>>(() => pane ? {} : "live" in store.getState() ? {} : ({
    [store.getState().activeChatId]: { text: "", chips: ["plan.md · L14-19", "#655 · beta.21"] },
  }))
  const [drafts, setDrafts] = pane?.drafts ?? ownDrafts

  const sidebarElRef = React.useRef<HTMLDivElement | null>(null)
  const chatMainRef = React.useRef<HTMLElement>(null)
  const composerBox = () => composerIn(chatMainRef.current)
  const threadScrollRef = React.useRef<HTMLDivElement>(null)
  const [scrollEl, setScrollEl] = React.useState<HTMLDivElement | null>(null)
  const scrollMount = React.useCallback((el: HTMLDivElement | null) => { threadScrollRef.current = el; setScrollEl(el) }, [])
  // Reading column geometry is written straight to the DOM (no React state) so a sidebar drag never lags a frame and snaps back.
  const threadColRef = React.useRef<HTMLDivElement>(null)
  const dockColRef = React.useRef<HTMLDivElement>(null)
  const colAnimTimer = React.useRef<number | null>(null)

  // The live store's word on the daemon (live-store.mjs): set while it cannot be reached.
  const liveError = (snap as { live?: { error: string | null } }).live?.error ?? null
  // Live: false until the daemon's first chat list is in, so an empty list is not drawn as "no chats".
  const liveReady = (snap as { live?: { ready?: boolean } }).live?.ready ?? true
  // Live: the daemon itself not reached (a refused New chat also fills liveError, and is not offline): offline at once, lost
  // once the user is told P9 is down or refuses, slow once told it is being reached again. saved: the phone's saved list and chat are drawn, the first list is not in yet.
  const { offline: liveOffline = false, lost: liveLost = false, slow: liveSlow = false, saved: liveSaved = false } = (snap as { live?: { offline?: boolean; lost?: boolean; slow?: boolean; saved?: boolean } }).live ?? {}
  const listShown = liveReady || liveSaved
  // The phone's own connection gone (navigator.onLine), and P9 near its memory cap: each a banner under the top bar while it
  // lasts, as on the old phone page (#stale, #memory). Offline, New chat waits too.
  const liveAway = isPhone && !!(snap as { live?: { away?: boolean } }).live?.away
  const liveMemory = isPhone ? (snap as { live?: { memory?: string | null } }).live?.memory ?? null : null
  // Live: chats come from the daemon. Add project opens the old screen's New project dialog (next/new-project.tsx).
  const isLive = "live" in snap
  // The front chat's switch, name and the open one (live-store.mjs front), null until P9 answers: its button and marks read it.
  const front = (snap as { front?: { on: boolean; name: string; open: string | null } | null }).front ?? null
  const [newProject, setNewProject] = React.useState(false)
  // The new chat whose Project line asked for New project: it joins the project once made.
  const projectFor = React.useRef<ChatThread | null>(null)
  // A path in a live chat's reply: the daemon finds it (the store's paths), it becomes a link, and a click or Enter on it
  // opens the file in the editor, a workspace folder in Files, and a pdf or other kind in main where the app is (files.tsx
  // openReplyPath; a toast where it cannot open here). The phone and a browser have no main: there a workspace pdf or other
  // kind comes over and opens, shares or downloads there (files.tsx openHere).
  const [replyFile, setReplyFile] = React.useState<{ name: string; line?: number; chat: string; home: { on: string; name?: string } } | null>(null)
  const [filesAt, setFilesAt] = React.useState<{ dir: string; n: number } | null>(null)
  // Browse files: Files focuses its own search box (its code may still be loading when asked).
  const [findFiles, setFindFiles] = React.useState(false)
  // Files closed: opened again by its button, it is at its own scope, not the last linked folder.
  React.useEffect(() => { if (!showFiles && page !== "files") setFilesAt(null) }, [showFiles, page])
  React.useEffect(() => {
    const paths = (store as { paths?: (id: string, list: string[]) => Promise<unknown[] | null> }).paths
    if (!paths || pane) return // the main pane's listener opens a pane's path links too
    const main = !!(window as { p9?: { openFound?: unknown } }).p9?.openFound
    Object.assign(pathAsk, { ask: paths, redraw: () => { pathsSeen++; redrawReplies() },
      usable: (f: { type?: string; rel?: unknown; real?: unknown; project?: unknown }) => f.type === "dir" ? typeof f.rel === "string" && !f.project
        : ["pdf", "other"].includes(f.type ?? "") ? main ? typeof f.rel === "string" || typeof f.real === "string" : typeof f.rel === "string" && !f.project
        : ["text", "image", "svg"].includes(f.type ?? "") && (typeof f.rel === "string" || typeof f.real === "string") })
    const go = (e: MouseEvent | KeyboardEvent) => {
      const a = (e.target as Element).closest?.<HTMLElement>("[data-path-link]")
      if (!a || (e.type === "keydown" && (e as KeyboardEvent).key !== "Enter")) return
      e.preventDefault()
      const chat = a.dataset.pathChat ?? "", now = store.getState() as { chats: { id: string; projectId?: string }[]; machines?: unknown[] }
      const row = now.chats.find((c) => c.id === chat), home = () => { const s = store.getState() as typeof now; return fileHome(s.chats.find((c) => c.id === chat), s.machines) }
      void loadFiles().then((m) => m.openReplyPath(chat, a.dataset.path ?? "", row?.projectId, isPhone, home)).then((open) => {
        if (!open) return
        if (!("dir" in open)) { if (!openSide(fileTab(open.name, open.line, open.home) as SideTab, false, chat)) setReplyFile({ ...open, chat }); return }
        // The cards open too, as the paperclip's Files does: below 1400 px they start closed, and Files would not show.
        if (!isPhone) return showTree(open.dir)
        setFilesAt((was) => ({ dir: open.dir, n: (was?.n ?? 0) + 1 })); setPage("files")
      })
    }
    document.addEventListener("click", go); document.addEventListener("keydown", go)
    return () => { pathAsk.ask = null; document.removeEventListener("click", go); document.removeEventListener("keydown", go) }
  }, [store, isPhone])
  const readProject = React.useCallback((id: string) => (store as unknown as { readProject: (id: string) => Promise<{ status?: number; body?: { project?: never } }> }).readProject(id), [store])
  const updateProject = React.useCallback((id: string, body: Record<string, string>) => (store as unknown as { updateProject: (id: string, body: Record<string, string>) => Promise<{ status?: number; body?: { project?: never } }> }).updateProject(id, body), [store])
  const addProjectFile = React.useCallback((id: string, name: string, data: string) => (store as unknown as { addProjectFile: (id: string, name: string, data: string) => Promise<{ status?: number; body?: { files?: { name: string; size: number }[] } }> }).addProjectFile(id, name, data), [store])
  const removeProjectFile = React.useCallback((id: string, name: string) => (store as unknown as { removeProjectFile: (id: string, name: string) => Promise<{ status?: number; body?: { files?: { name: string; size: number }[] } }> }).removeProjectFile(id, name), [store])
  // The Skills block (project-skills.tsx): a project's on its page, the all-chats ones in Settings.
  const skillsApi = React.useMemo(() => {
    const st = store as unknown as Record<string, (...a: unknown[]) => Promise<any>>
    if (!st.skills) return undefined
    return { list: (id: string | null) => st.skills(id), text: (id: string | null, n: string) => st.skillText(id, n), set: (id: string | null, n: string, on: boolean, digest?: string) => st.setSkill(id, n, on, digest),
      remove: (id: string | null, n: string) => st.removeSkill(id, n), add: (id: string | null, f: string) => st.addSkill(id, f),
      pick: () => st.pickDir("Choose the skill's folder", "Add", "skill"), here: (id: string | null) => (st as unknown as { skillsHere?: (id: string | null) => boolean }).skillsHere?.(id) ?? true }
  }, [store])
  const deleteProject = React.useCallback((id: string) => (store as unknown as { deleteProject: (id: string) => Promise<{ status?: number; body?: { moved?: string[] } }> }).deleteProject(id), [store])
  const runners = React.useCallback(() => (store as { runners?: () => Runners }).runners?.() ?? { agents: [], profiles: [] }, [store])
  // Words typed with no chat open keep their box when another window's chat comes in: it is shown once it is picked. The chat
  // New chat made has the words already (onReplaced), so it is shown at once.
  const movedRef = React.useRef(new Map<string, string>()), typedRef = React.useRef(false)
  typedRef.current = !snap.activeChatId && (typedRef.current || !!drafts[""]?.text)
  const activeChat = chats.find((c) => c.id === (snap.activeChatId ?? movedRef.current.get(""))) ?? (typedRef.current ? undefined : chats[0])
  // A send would wait on this phone (the store's sendMessage test): offline, or behind a message already waiting.
  const queuedHere = liveAway || !!activeChat?.messages?.some((m) => m.held?.id.startsWith("local:"))
  shownChat.id = activeChat?.id ?? null
  if (!pane) shownChat.typed = typedRef.current
  if (!pane) shownChat.call = (store as unknown as { chatCall?: typeof shownChat.call }).chatCall ?? null
  if (!pane) shownChat.file = (store as { chatFile?: typeof shownChat.file }).chatFile ?? null
  // The worker reports slid up in this window; a new report comes folded. ponytail: window memory only, as the old screen's.
  const [reportsUp, setReportsUp] = React.useState<Set<string>>(() => new Set())
  // The status bar's daemon line: the old bar's words (daemon-label.mjs) for window.p9.getStatus(), asked as the old bar
  // asks: every 5 s until the daemon answers; on a remote every 5 s while connected and every 1 s while not. A remote
  // already shown connected keeps its line through a slow poll, as main reconnects on its own. No bridge (the browser
  // build): no line.
  type Status = RemoteStatus
  const [daemon, setDaemon] = React.useState<{ text: string; title: string; remote?: string; background?: boolean } | null>(null)
  const [leaving, setLeaving] = React.useState(false)
  // Remote mode: each answer, for the connecting layer and its asks; askNow asks at once after one of them is answered.
  const [remote, setRemote] = React.useState<Status | null>(null)
  // remote keeps the last remote answer after a switch home; daemon.remote is set only while connected there.
  const slim = !!(daemon?.remote && remote?.slim)
  slimRef.current = slim
  // The macro form open on a project (macro null: a new one). ask: on its Delete question; run: Save and run's, from the
  // Library, where the person picks the chat.
  const [macroEdit, setMacroEdit] = React.useState<{ project: any; macro: any; ask?: boolean; run?: (m: any) => void } | null>(null)
  // A macro row's Output (live-store macroOutput): an ended run's kept end, a running one's terminal, or why not.
  const [macroOut, setMacroOut] = React.useState<import("./macro-form").MacroOut | null>(null)
  // The schedule dialog for a live chat, started from the box's text (the old card's Schedule a prompt…).
  const [sched, setSched] = React.useState<{ id: string; start: string; editing?: string } | null>(null)
  // The card's Scheduled list and the Library's rows read again when a form over them closes or a row changed something.
  const [schedStamp, setSchedStamp] = React.useState(0)
  const openMacro = (id: string | null) => {
    const project = (store as any).macroProject?.()
    if (!project) return
    setMacroEdit({ project, macro: id ? project.macros.find((m: { id: string }) => m.id === id) ?? null : null })
  }
  // The machine this window was loaded from (the first answer): its chats say nothing of a remote being switched to.
  const loadedFrom = React.useRef<string | null>(null)
  const readyNow = React.useRef(liveReady)
  React.useEffect(() => { readyNow.current = liveReady }, [liveReady])
  const askNow = React.useRef(() => {})
  React.useEffect(() => {
    const bridge = (window as { p9?: { getStatus?: () => Promise<Status> } }).p9
    if (!bridge?.getStatus || pane) return
    let timer: ReturnType<typeof setTimeout> | undefined, gone = false, shown = ""
    const ask = () => void bridge.getStatus!().catch(() => null).then(async (answer) => {
      const r = answer ?? ({ status: "unavailable" } as Status)
      const words = await import("../daemon-label.mjs").catch(() => null) // its own file, so the first draw does not wait for it
      if (gone) return
      const ok = r.status === "ok", remote = r.mode === "server"
      if (answer) loadedFrom.current ??= remote ? r.host ?? "" : "" // a failed ask names no machine
      // Main stopped there until Try again: the line says why, also on a remote shown connected.
      const stopped = remote && !!words?.STOPPED.test(r.error ?? "")
      // Its chats are in: it was reached, whatever an older status still says.
      const up = ok || (remote && !stopped && !!r.host && r.host === loadedFrom.current && readyNow.current)
      if (words && (!remote || ok || stopped || shown !== r.host)) {
        const [text, title] = words.daemonLabel(remote && up ? { ...r, status: "ok" } : r)
        setDaemon({ text, title, remote: remote && up ? r.host : undefined, background: r.background })
      }
      if (remote && up) shown = r.host ?? ""
      // One timer: an ask now that answers while a timed ask is out does not start a second loop.
      clearTimeout(timer)
      if (remote) setRemote(r)
      if (remote) timer = setTimeout(ask, ok ? 5000 : 1000)
      else if (!ok) timer = setTimeout(ask, 5000)
    })
    askNow.current = () => { clearTimeout(timer); ask() }
    ask()
    return () => { gone = true; clearTimeout(timer) }
  }, [])
  // Send to remote: the remote used last (main's p9:server), the loaded move.tsx and the latest press.
  const moves = store as unknown as Partial<MoveStore>
  const [lastRemote, setLastRemote] = React.useState("")
  const [MoveFx, setMoveFx] = React.useState<null | typeof import("./move").default>(null)
  const [movePress, setMovePress] = React.useState<{ id: string; n: number } | null>(null)
  const [filesPress, setFilesPress] = React.useState<{ folder: string; done: (ran: boolean) => void } | null>(null)
  const moveLoad = React.useRef<Promise<boolean> | null>(null)
  const loadMove = () => (moveLoad.current ??= import("./move").then((m) => { setMoveFx(() => m.default); return true }, () => false))
  type MoveBridge = { sendToServer?: unknown; xferPlan?: unknown; server?: () => Promise<{ last?: string } | null>; onMove?: (fn: (m: MoveEvent) => void) => void }
  const moveBridge = (window as { p9?: MoveBridge }).p9
  React.useEffect(() => {
    if (!isLive || !moveBridge?.sendToServer) return
    void moveBridge.server?.().then((r) => setLastRemote(r?.last ?? ""), () => {})
    if (!moveHeard) { moveHeard = true; moveBridge.onMove?.((m) => { if (moveBus.take) moveBus.take(m); else { moveBus.q.push(m); void loadMove() } }) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLive])
  const leftMoving = isLive && !!moveBridge?.sendToServer && chats.some((c) => moves.moveOf?.(c.id)?.state === "moving")
  React.useEffect(() => {
    let after = null; try { after = localStorage.getItem("p9-after-move") } catch { /* storage off */ }
    if (leftMoving || after && isLive) void loadMove()
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leftMoving, isLive])
  const sendAway = (id: string) => {
    moves.setLeaving?.(id, true) // the button is off while move.tsx loads
    void loadMove().then((ok) => { if (ok) setMovePress({ id, n: Date.now() }); else { moves.setLeaving?.(id, false); moves.moveNote?.(id, NO_LOAD) } })
  }
  // The Files panel's Send files: the local desktop window only (the old screen's #xferBtn); move.tsx asks and sends.
  const sendFiles = moveBridge?.xferPlan && !daemon?.remote
    ? (folder: string) => loadMove().then((ok) => ok ? new Promise<boolean>((done) => setFilesPress({ folder, done })) : null) : undefined
  const moveView = isLive && activeChat && moveBridge?.sendToServer && !remote ? moves.moveOf?.(activeChat.id) : undefined
  // A chat moving to the remote, or moved there, is frozen here with the old screen's words: it carries on
  // on the remote. Read without the move bridge's gate, so a moved chat stays frozen however this window was opened.
  const away = isLive && activeChat ? moves.moveOf?.(activeChat.id) : undefined
  const awayLine = away?.state === "moved" ? "Moved to " + (away.movedTo || "the remote") : away?.state === "moving" || away?.leaving ? "Moving to " + (away.movedTo || "the remote") + "…" : ""
  const disconnect = () => {
    setLeaving(true)
    const p9 = (window as { p9?: { serverOff?: () => Promise<unknown>; server?: (h: null) => Promise<unknown> } }).p9
    void (p9?.serverOff ? p9.serverOff() : p9?.server?.(null))
  }
  const messageCount = activeChat?.messages.length ?? 0
  // Opening a chat draws its newest FIRST_ROWS rows, enough to fill the screen, so they show in one frame; the rest go in
  // just after that frame is painted (a chat of 50 long replies took about 220 ms to draw in one go).
  const FIRST_ROWS = 12
  const [drawnWhole, setDrawnWhole] = React.useState<string | undefined>()
  const shortDraw = !!activeChat && drawnWhole !== activeChat.id && messageCount > FIRST_ROWS
  React.useEffect(() => {
    if (!activeChat || drawnWhole === activeChat.id || activeChat.loading || !messageCount) return
    const id = activeChat.id
    let t = 0
    const f = requestAnimationFrame(() => { t = window.setTimeout(() => setDrawnWhole(id), 0) })
    return () => { cancelAnimationFrame(f); clearTimeout(t) }
  }, [activeChat?.id, activeChat?.loading, messageCount > 0, drawnWhole]) // not the count: each new row would put the full draw off
  // One switch hides or restores the whole stack; the per-card flags keep what it holds
  // An artifact in its own window: one its fence names full, or any without room for the side panel. It stays while the
  // window fades out. n: which opening it is; list: opened from the Artifacts panel, so Back to list returns there; tab: it
  // is a tab of the side panel too, shown full screen.
  const [artifact, setArtifact] = React.useState<{ a: Artifact; chat: string; open: boolean; n: number; full?: boolean; list?: boolean; tab?: boolean } | null>(null)
  const anyCard = showFiles || showArtifacts || showAsks || showWorkspace || !!preview
  const hasRightPanel = cardsOpen && floatStack && anyCard
  const clearCards = !pane && floatStack && hasRightPanel && !splitShown
  // The plan windows are read only while the card's usage section is drawn, floating or in the drawer, and not behind a phone's Chats list (watchUsage).
  const usageShown = cardsOpen && !navOpen && showWorkspace && !cardHidden.includes("usage")
  React.useEffect(() => (usageShown ? store.watchUsage?.() : undefined), [usageShown, store])
  // Every control opens and closes the cards through these two, so the drawer and the floating stack never disagree
  const openCards = () => {
    showCards()
    if (!anyCard) setShowWorkspace(true)
  }
  const closeCards = () => { if (!panelShown) setCardsPref(false) } // under the side panel they are hidden already
  const activeId = activeChat?.id ?? ""
  const draft = drafts[activeId]?.text ?? ""
  const chips = drafts[activeId]?.chips ?? []
  const files = drafts[activeId]?.files ?? []
  const quotes = drafts[activeId]?.quotes ?? []
  const waitingN = drafts[activeId]?.waiting?.length ?? 0
  const draftsRef = React.useRef(drafts)
  const overBox = (d: Draft) => overCap(d.quotes ?? [], d.text.trim()) || overLimit(d.files ?? [])
  // An empty box (text, files and quote chips all none) takes the next waiting one whole, even over a limit, so a
  // refused send too big on its own comes back to be cut, and nothing waits behind a box that cannot be sent.
  const empty = (d: Draft) => !d.text && !d.files?.length && !d.quotes?.length
  const promote = (d: Draft): Draft => {
    let n: Draft = { ...d, waiting: undefined }
    const w = [...(d.waiting ?? [])]
    while (w.length) { const t = mergeBack(n, w[0]); if (!empty(n) && overBox(t)) break; n = t; w.shift() }
    return w.length ? { ...n, waiting: w } : n
  }
  draftsRef.current = drafts
  // A live window's unsent boxes are kept in this browser (kept-drafts.mjs): read once at start into the boxes still empty,
  // written a moment after a change, and at once when the page is hidden or left (a phone may never come back to it).
  const keepDrafts = !pane && isLive
  // The kept boxes' chats, until the first chat list says which of them still exist (a gone chat's box is then dropped).
  // With machines linked, that waits for every machine's chats (chatsIn): a box may be for a chat on one not read yet.
  const chatsIn = (snap as { chatsIn?: boolean }).chatsIn
  const [keptIds, setKeptIds] = React.useState<string[] | null>(null)
  React.useEffect(() => {
    if (!keepDrafts) return
    let on = true
    void (readKept() as Promise<Record<string, Draft>>).then((kept) => {
      if (on) setKeptIds(Object.keys(kept))
      // A kept quote chip takes a new key: this window's count started again at 0.
      const back = Object.entries(kept).map(([id, d]): [string, Draft] => [id, { ...d, quotes: d.quotes?.map((q) => ({ ...q, key: ++quoteNo.current })) }])
      if (on) setDrafts((all) => ({ ...all, ...Object.fromEntries(back.filter(([id]) => !all[id] || empty(all[id]))) }))
    })
    const now = () => { if (document.visibilityState === "hidden") void writeKept(draftsRef.current) }
    const left = () => void writeKept(draftsRef.current)
    document.addEventListener("visibilitychange", now)
    window.addEventListener("pagehide", left)
    // A 401 leaves for the login page: the boxes are written, a send it refused back in its box first (the next task), and
    // the write is waited for, as a page being left may not finish it.
    const signIn = () => new Promise((r) => setTimeout(r)).then(() => writeKept(draftsRef.current))
    beforeLogin.add(signIn)
    return () => { on = false; beforeLogin.delete(signIn); document.removeEventListener("visibilitychange", now); window.removeEventListener("pagehide", left) }
  }, [keepDrafts]) // eslint-disable-line react-hooks/exhaustive-deps
  // A queued message's changed edit, in any chat, and an answer typed in an Ask still open. One settled elsewhere is no longer the user's to send, so it holds up nothing.
  React.useEffect(() => {
    if (pane) return
    const s = store as unknown as { allOpenAsks?: () => { id: string; state: string }[]; editsLeft?: () => boolean }
    const left = () => [s.allOpenAsks?.().some((a) => a.state === "open" && (askDrafts.get(a.id)?.text?.trim() || askDrafts.get(a.id)?.picked?.length)) ? "your answer to an Ask" : null,
      s.editsLeft?.() ? "your edit of a queued message" : null]
    cantKeep.add(left)
    return () => { cantKeep.delete(left) }
  }, [pane, store])
  // Words typed (or kept) with no chat open go to the chat the first list opens, after its own draft, in the draw that
  // shows it. Once: with none opened (no chats, or a New chat waits for them) they stay in the box of no chat.
  const listDrawn = React.useRef(false)
  React.useLayoutEffect(() => {
    if (listDrawn.current || !keptIds || !liveReady) return
    listDrawn.current = true
    const w = drafts[""], id = snap.activeChatId
    if (w && id) setDrafts(({ "": _, ...all }) => {
      const was = all[id]
      return { ...all, [id]: !was || empty(was) ? { ...was, ...w } : { ...was, text: [was.text, w.text].filter(Boolean).join("\n"), names: [...(was.names ?? []), ...(w.names ?? [])] } }
    })
  })
  // The chat shown because it is the only one, or the first, is opened, so the next one to come in does not take its place.
  // Not under a project's page, which opening a chat closes.
  const showsUnopened = !pane && isLive && liveReady && !snap.activeChatId && !projectPage && activeChat?.id
  React.useEffect(() => { if (showsUnopened) store.selectChat(showsUnopened) }, [showsUnopened, store])
  // A chat with a box that is not empty stays in the list: one stopped before anything was sent is left out of it otherwise.
  React.useEffect(() => {
    if (!keepDrafts || !liveReady) return
    const keepListed = (store as unknown as { keepListed?: (id: string) => boolean }).keepListed
    const lost = Object.keys(drafts).filter((id) => id && !empty(drafts[id]) && !chats.some((c) => c.id === id) && !keepListed?.(id))
    if (!keptIds || liveOffline || liveError || chatsIn === false) return
    setKeptIds(null)
    const gone = keptIds.filter((id) => lost.includes(id))
    if (gone.length) setDrafts((all) => { const next = { ...all }; for (const id of gone) delete next[id]; return next })
  }, [keepDrafts, keptIds, liveReady, liveOffline, liveError, chatsIn, chats, drafts, store])
  const keptWas = React.useRef<Record<string, Draft>>({})
  React.useEffect(() => {
    if (!keepDrafts) return
    // A box just emptied (a send) is written at once, so a reload right after Send cannot bring the words back.
    const was = keptWas.current
    keptWas.current = drafts
    if (Object.keys(was).some((id) => !empty(was[id]) && (!drafts[id] || empty(drafts[id])))) return void writeKept(drafts)
    const t = window.setTimeout(() => void writeKept(drafts), 400)
    return () => clearTimeout(t)
  }, [drafts, keepDrafts])
  // The linked project's repository: #N references, View PR and the phone's PRs open GitHubReferences.
  const githubRepo = (snap.projects as { id: string; github?: { repo: string } }[]).find((p) => p.id === activeChat?.projectId)?.github?.repo
  const activeIdRef = React.useRef(activeId)
  activeIdRef.current = activeId
  // A sidebar row's PR number or Ask jump: its chat opens, then the PR view (GithubReferences takes it on mount, as that
  // chat's repository reads it) or the chat scrolls to its oldest open Ask, else its newest open approval or question.
  // A target not on screen within 5 s is dropped, checked first, so a chat left before then and opened again later does
  // not jump. A front chat's open Asks list its workers' first: the target is one of its own, or, with only workers' open,
  // the Asks list itself.
  const [rowGo, setRowGo] = React.useState<{ id: string; pr?: number; at: number } | null>(null)
  const githubOf = (t: ChatThread) => (snap.projects as { id: string; github?: { repo: string } }[]).find((p) => p.id === t.projectId)?.github
  // A chat opened from a notice (the bell, an alert), whatever page is shown. Answers false for one the list does not have yet.
  const openNoticed = (id: string) => { store.setFocus("chat"); setPage(null); setProjectPage(null); return store.selectChat(id) as unknown as boolean }
  const goRow = (t: ChatThread, pr?: number) => {
    if (pr && t.id === activeId) return void window.dispatchEvent(new CustomEvent("p9-github", { detail: pr }))
    handleSelectThread(t.id); setRowGo({ id: t.id, pr, at: Date.now() })
  }
  React.useEffect(() => {
    if (!rowGo) return
    if (Date.now() - rowGo.at > 5000) return void setRowGo(null)
    if (rowGo.pr || rowGo.id !== activeId) return
    const ask = openAsks.find((a) => !a.from)?.id
    const m = activeChat?.messages.findLast((x: ChatMessage) => x.ask && !x.ask.chosen && !x.ask.sending)
    const el = ask ? document.querySelector(`[data-ask-block="${CSS.escape(ask)}"]`) : m && document.querySelector(`[data-msg="${CSS.escape(m.id)}"]`)
    if (el) requestAnimationFrame(() => el.scrollIntoView({ block: "center" }))
    else if (!ask && !m && activeChat?.front && activeChat.asks && !activeChat.loading) { openCards(); openAsksList() }
    else return
    setRowGo(null)
  })
  const rowPr = rowGo?.id === activeId && Date.now() - rowGo.at <= 5000 ? rowGo.pr : undefined
  // An Ask's #N is the PR of the asking chat's repository. The open chat's view reads that same repository: it opens here.
  // Another one (a worker's, listed in a front chat): that chat opens, then its view, as a sidebar row's PR number does.
  const askProse = (ask: UserAsk) => {
    const t = chats.find((c) => c.id === ask.chat), repo = t && githubOf(t)?.repo
    if (!t || !repo) return undefined
    // Another machine's chat reads through its own machine.
    return (text: string) => repo === githubRepo && t.machineId === activeChat?.machineId ? <GitHubText text={text} /> : <span onClick={(e) => {
      const number = (e.target as Element).closest<HTMLElement>("[data-github-reference]")?.dataset.githubReference
      if (!number) return
      e.stopPropagation() // the open chat's view would read its own repository
      if (!floatStack) closeCards()
      goRow(t, Number(number))
    }}><GitHubText text={text} /></span>
  }
  // Why a file was not attached (the old screen's words), under the box until the next send or another chat. A send clears
  // it, so one shown is newer than the chat's sendError and is said first.
  const [attachSay, setAttachSay] = React.useState<string | null>(null)
  // When this window last sent (the Stop guard, STOP_GUARD): another chat opened starts clean.
  const sentAt = React.useRef<ReturnType<typeof stamp> | null>(null)
  React.useEffect(() => { setAttachSay(null); sentAt.current = null }, [activeId])
  // A reply's link opens outside P9 through main (p9:open-link checks the address again), after the old screen's question
  // showing the whole address (an agent wrote it); "don't ask again" is the same p9-link-ok on this computer. A browser with
  // no preload follows it. A code block's Copy copies the block and says so on the button.
  const [linkAsk, setLinkAsk] = React.useState<string | null>(null)
  const linkFromGithub = React.useRef(false)
  const openLink = (href: string) => Promise.resolve().then(() => ((window as any).p9?.openLink ?? openTab)(href)).catch(() => setAttachSay("Link not opened."))
  // What the side panel's web tab takes (pageUrl, web-page.tsx): https, no user or password in it; or a page on localhost.
  // The preview reaches the localhost of this window's own P9, so not one named in a chat on another linked machine.
  const far = farMachine(activeChat, (snap as { machines?: { id: string; local: boolean }[] }).machines), farRef = React.useRef(far)
  farRef.current = far
  const elsewhere = (href: string) => LOCAL.test(href) && !!farRef.current
  const localAt = { host: loadedFrom.current && machineName(machine, loadedFrom.current), far }
  const besideOk = (href: string) => LOCAL.test(href) ? !!(window as any).p9?.preview && !elsewhere(href) : !!(window as any).p9?.webPage && href.length <= 2048 && /^https:\/\/[^/?#@]+([/?#]|$)/.test(href)
  const answerLink = (a: "no" | "yes" | "never") => {
    const href = linkAsk
    setLinkAsk(null)
    if (!href || a === "no") return
    if (a === "never") localStorage.setItem("p9-link-ok", "1")
    openLink(href)
  }
  // An update started on another machine asks here (update-ask.tsx); main says it again every few seconds while it waits.
  const [updateAsk, setUpdateAsk] = React.useState<import("./update-ask").Question | null>(null)
  React.useEffect(() => { if (!pane) (window as any).p9?.onUpdateAsk?.((q: import("./update-ask").Question | null) => setUpdateAsk((was) => (was?.id === q?.id ? was : q))) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // After an update, the old screen's What's new: main answers once per start, so a reload does not show it again. The list
  // ships with the app (only when it is this version's); Full list of changes opens the release's page.
  const [news, setNews] = React.useState<import("./updates-popover").News | null>(null)
  // The list is loaded only when there is news: a kilobyte or more of sentences, out of what every start parses.
  React.useEffect(() => { if (!pane) (window as any).p9?.whatsNew?.().then(async (w: any) => { if (!w) return; const { WHATS_NEW } = await import("../whats-new.mjs"); setNews({ ...w, changes: WHATS_NEW.version === w.version ? WHATS_NEW.changes : [] }) }).catch(() => {}) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => {
    if (pane) return
    const follow = (e: Event) => void import("./fleet-window").then((m) => m.follow((e as CustomEvent<number>).detail), () => {})
    addEventListener("p9-fleet", follow)
    return () => removeEventListener("p9-fleet", follow)
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => pane ? undefined : wireRemoteNotices(), []) // eslint-disable-line react-hooks/exhaustive-deps -- a remote's update steps, its dropped connection and missing setup, in the bell
  React.useEffect(() => {
    if (pane) return
    let stop = () => {}, over = false
    void import("./machine-notices").then((m) => { if (!over) stop = m.watchMachines() }, () => {})
    return () => { over = true; stop() }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  // Split view's pane leaves these to the main pane's: one listener per window, or a click would copy or ask twice.
  React.useEffect(() => {
    if (pane) return
    const click = (e: MouseEvent) => {
      const t = e.target as Element | null
      const btn = t?.closest?.("[data-md] [data-copycode]") as HTMLElement | null
      if (btn) return void copy(btn.parentElement?.querySelector("code")?.textContent ?? "", btn)
      const a = t?.closest?.("[data-md] a.link[href]") as HTMLAnchorElement | null
      if (!a || !(window as any).p9?.openLink) return
      e.preventDefault()
      if (localStorage.getItem("p9-link-ok")) openLink(a.href)
      else {
        linkFromGithub.current = !!a.closest("[data-pr-text]")
        setLinkAsk(a.href)
      }
    }
    // An agent's offered page (web-page.tsx), opened by the user's click: taken where the side panel has room.
    const web = (e: Event) => { const url = (e as CustomEvent<string>).detail; if (!elsewhere(url) && openSideRef.current(webTab(url) as SideTab)) e.preventDefault() }
    document.addEventListener("click", click)
    addEventListener("p9-web-open", web)
    return () => { document.removeEventListener("click", click); removeEventListener("p9-web-open", web) }
  }, [])
  // Continue on phone, as the old screen: the daemon's own remote address (missionFiles remoteOrigin; none with remote logins
  // off) and phone-link.mjs's body, loaded the first time Phone is clicked, since it carries the QR code library. A failed load offers Try again.
  const [phone, setPhone] = React.useState<{ id: string; html: string | null } | null>(null)
  // A worker's notes file, read-only, as it is now: read again each time Notes opens it (the daemon's notes call), in the old screen's words.
  const [workerNotes, setWorkerNotes] = React.useState<{ id: string; title: string; text: string } | null>(null)
  const openNotes = async (c: ChatThread) => {
    setWorkerNotes({ id: c.id, title: c.title, text: "Reading the notes…" })
    const r = await Promise.resolve().then(() => (window as any).p9.chat("notes", { id: c.id })).catch(() => null)
    const text = r?.status === 200 ? r.body.text || "(empty)" : r?.status === 404 ? "This worker has no notes file yet." : "The notes could not be read."
    setWorkerNotes((n) => n && n.id === c.id ? { ...n, text } : n) // an answer for a dialog closed since is dropped
  }
  const openPhone = async (id: string) => {
    const r = await Promise.resolve().then(() => (window as any).p9.chat("missionFiles", {})).catch(() => null)
    const mod = await import("../phone-link.mjs").catch(() => null)
    setPhone({ id, html: mod ? mod.phoneDialogBody(r?.status === 200 ? r.body.remoteOrigin : "", id) : null })
  }
  const patchDraft = (fn: (d: Draft) => Draft, id = activeId) => {
    while (movedRef.current.has(id)) id = movedRef.current.get(id)! // a key pressed after its box moved and before the page drew that
    setDrafts((all) => ({ ...all, [id]: fn(all[id] ?? { text: "", chips: [] }) }))
  }
  const setDraft = (text: string) => patchDraft((d) => ({ ...d, text }))
  // mine: which of the box's words the user typed. What the app put there since the last key is not.
  const typedKey = React.useRef(false)
  const typeDraft = (text: string) => {
    const typed = typedKey.current
    typedKey.current = false
    patchDraft((d) => ({ ...d, text, mine: respan(respan(d.mine, d.text), text, typed) }))
  }
  const addText = (t: string, id?: string) => patchDraft((d) => ({ ...d, text: d.text ? d.text + "\n" + t : t }), id)
  // A closing dialog holds the cursor until it has faded, then gives it back to what opened it: the box takes it after that,
  // behind its text (one drawn just now starts in front). A toast is a dialog too, but not a modal one: it holds no cursor.
  const typeIn = (box: () => HTMLTextAreaElement | null, frames = 60) => {
    requestAnimationFrame(() => {
      if (frames && document.querySelector('[role="dialog"]:not([aria-modal="false"])')) return typeIn(box, frames - 1)
      const b = box()
      b?.focus()
      b?.setSelectionRange(b.value.length, b.value.length)
    })
  }
  /** Text for the open chat's message box, after what is typed there; nothing is sent. */
  const toComposer = (t: string) => { addText(t); typeIn(composerBox) }
  /** Start a chat on an issue: its number in the new chat's box. */
  const issueChat = (id: string, n: number) => { handleSelectThread(id); addText(`#${n} `, id); typeIn(composerBox) }
  // From an open file: what hides or covers the message box goes (a page, Bento, Dev without its chat, the cards' drawer).
  const askFromFile = activeId ? (t: string) => { setPage(null); setProjectPage(null); showChat(); if (!floatStack) closeCards(); toComposer(t) } : undefined
  const readPr = () => (store as unknown as { gitPr: () => void }).gitPr()
  // The open chat's git actions: on its Workspace card, and in the phone's Changes view.
  const gitActions = (more: Partial<React.ComponentProps<typeof GitActions>>) => isLive && gitSnap?.st && snap.activeChatId && (
    <React.Suspense fallback={null}>
      <GitActions key={snap.activeChatId} chatId={snap.activeChatId} st={gitSnap.st} run={gitSnap.run} pr={gitSnap.pr ?? null}
        act={(a, label) => (store as unknown as { gitAct: (a: object, l: string) => Promise<GitAnswer> }).gitAct(a, label)}
        write={(a) => (store as unknown as { gitWrite: (a: object) => Promise<GitAnswer> }).gitWrite(a)}
        wantPr={readPr}
        viewPr={() => (store as unknown as { viewPr: () => Promise<{ url?: string; why?: string }> }).viewPr()}
        github={!!githubRepo}
        toComposer={toComposer}
        {...more} />
    </React.Suspense>
  )
  // A file opened from the right pane's chat asks that chat.
  const askFromReply = splitShown && replyFile?.chat === split.id
    ? (t: string) => { addText(t, replyFile.chat); typeIn(() => composerIn(document.querySelector('[data-slot="split-pane"]'))) } : askFromFile
  // Text a live chat hands back (a refused send, or a held one Stop returned) goes in front of what was typed since, after
  // what came back before it (back: the put-back block at the top of the box), so two come back in the order sent.
  // Its files come back the same way: after the files marked back at the front, in front of any attached since. The marks
  // belong to that block: an edit that breaks it unmarks them too, so the next text and its files both go first. A message
  // of files alone puts back no text, so no edit can break its marks.
  // A chat replaced by one on another agent: its box (text, chips, files) moves over once every file still being read is in
  // (one dropped while waiting joins the chain, so it is waited for too). The old chat stays open until then.
  // An empty chat's folder button with the agent on the server: the server folder picker (the old screen's pickRemoteFolder).
  // A macro with inputs: the store asks here before it runs it (the old screen's askInputs).
  const [inputsAsk, setInputsAsk] = React.useState<{ macro: { name: string; args: import("./macro-form").MacroArg[] }; done: (v: string[] | null) => void } | null>(null)
  // The store keeps one of each of these handlers: the main pane's, which a split view's pane uses too.
  React.useEffect(() => pane ? undefined : (store as { onAskInputs?: (fn: (m: any) => Promise<string[] | null>) => () => void }).onAskInputs?.((macro) => new Promise((done) =>
    setInputsAsk({ macro, done: (v) => { setInputsAsk(null); done(v) } }))), [store])
  React.useEffect(() => pane ? undefined : (store as { onOpenPreview?: (fn: (m: { id: string; url: string; name: string }, chat: string) => void) => () => void }).onOpenPreview?.(showPreview), [store]) // eslint-disable-line react-hooks/exhaustive-deps
  const [serverFolders, setServerFolders] = React.useState<import("./remote-folders").FolderPick | null>(null)
  React.useEffect(() => pane ? undefined : (store as { onPickRemote?: (fn: (title?: string, verb?: string, authorize?: import("./remote-folders").FolderAuthorize, exact?: string, note?: string) => Promise<string | undefined>) => () => void }).onPickRemote?.((title, verb, authorize, exact, note) => new Promise((done) => setServerFolders({
    // A phone asks its own listener's routes, the ones the window's bridge asks for it.
    ask: (kind, path) => isPhone ? phoneRequest("GET", `/files/${kind}?` + new URLSearchParams({ path })) : (window as any).p9.mission(kind, { path }),
    title: title ?? (isPhone ? "Start chat in" : undefined), verb, authorize, exact, note, workspaceRelative: true,
    done: (f) => { setServerFolders(null); done(f) },
  }))), [store])
  const counted = React.useRef(new Map<string, { st: import("./library-rows").LibStore; line: string }[]>())
  React.useEffect(() => store.onReplaced?.(async (old: string, id: string) => {
    if (!pane) setSplit((s) => (s.id === old || s.next === old ? { ...s, id: old, next: id, key: s.key ?? s.id } : s)) // a replaced right-pane chat stays in the right pane
    chatsSeen.current = chatsSeen.current.map((x) => (x === old ? id : x))
    for (let p; (p = addingRef.current.get(old)); ) await p.catch(() => {})
    const move = (all: Record<string, Draft>) => { const { [old]: was, ...rest } = all; return was ? { ...rest, [id]: was } : all }
    draftsRef.current = move(draftsRef.current)
    setDrafts(move)
    movedRef.current.set(old, id); panelTabs.moveChat(old, id)
    const ideas = counted.current.get(old) ?? []
    if (counted.current.delete(old)) counted.current.set(id, ideas)
    for (const { st, line } of ideas) void st.memoryLines({ line, chat: id, title: "New chat", was: old }).catch(() => {})
  }), [store])
  const quoteNo = React.useRef(0)
  // One that would put the box over a limit waits whole behind it (waiting), as does every one after it.
  React.useEffect(() => pane ? undefined : store.onPutBack?.((id: string, sentText: string, files: Att[] = [], kept?: Kept) =>
    setDrafts((all) => {
      const was0 = all[id] ?? { text: "", chips: [] }, was = empty(was0) && was0.waiting?.length ? promote(was0) : was0
      const b = { sentText, files, kept }, d = mergeBack(was, b)
      return { ...all, [id]: !empty(was) && (was.waiting?.length || overBox(d)) ? { ...was, waiting: [...(was.waiting ?? []), b] } : d }
    })), [store])
  // A box emptied by hand (or by a send) takes the next waiting one.
  React.useEffect(() => {
    if (!pane && Object.values(drafts).some((d) => empty(d) && d.waiting?.length))
      setDrafts((all) => Object.fromEntries(Object.entries(all).map(([k, d]) => [k, empty(d) && d.waiting?.length ? promote(d) : d])))
  }, [drafts])
  const setChips = (fn: (prev: string[]) => string[]) => patchDraft((d) => ({ ...d, chips: fn(d.chips) }))
  // Quote a reply, or the part of it selected, with a comment: a chip over the box, sent as '> ' lines and the comment
  // (helpers.mjs quoted, as the old screen sends it). ponytail: one length, 8000 characters, cut with an ellipsis.
  const addQuote = (msg: string, raw: string, comment: string, around?: { at: number; before?: string; after?: string }) => {
    const text = raw.length > 8000 ? `${raw.slice(0, 8000)}…` : raw
    if (overCap([...quotes, { msg, text, comment, ...around }], draft.trim())) {
      setAttachSay(FOLDER_CAP)
      return false
    }
    patchDraft((d) => ({ ...d, quotes: [...(d.quotes ?? []), { key: ++quoteNo.current, msg, text, comment, ...around }] }))
    setAttachSay(null)
    window.getSelection()?.removeAllRanges()
    return true
  }
  // a row drawn for a message is drawn again only when the store hands a new message object (live-store.mjs keep)
  // or Hide steps, the chat or the machine an offered localhost page is on changes; React skips a row whose element is the same. Not kept: a row whose drawing reads
  // more than its message (an ask, a held message, pictures still loading). Its Quote reads the box as it is now.
  const quoteNow = React.useRef(addQuote)
  quoteNow.current = addQuote
  const rows = React.useRef(new WeakMap<object, { deps: string; el: React.ReactNode }>())
  const keepRow = (msg: { userAsk?: unknown; ask?: unknown; held?: unknown; images?: unknown[] }, draw: () => React.ReactNode) => {
    if (msg.userAsk || msg.ask || msg.held || msg.images?.length) return draw()
    const deps = `${hideSteps}\n${activeChat?.id}\n${localAt.host}\n${far}`, was = rows.current.get(msg)
    if (was?.deps === deps) return was.el
    const el = draw()
    rows.current.set(msg, { deps, el })
    return el
  }
  // The editor's Send to chat: the file, or the lines picked with their text, goes in the box as a file chip (nothing is
  // sent), Chat beside turned on so it is seen. Main sends it to the window's page; the old screen took it the same way.
  toChatNow = (x) => {
    if (!activeChat) return setRowNote({ text: "No chat yet. Start one first." })
    showChat()
    const file = x.lines ? `${x.path}:${x.lines}` : x.path, text = x.lines ? `${file}\n${x.text ?? ""}` : file
    if (quotes.some((q) => q.file === file && q.text === text)) return
    if (overCap([...quotes, { text }], draft.trim())) return setAttachSay(FOLDER_CAP)
    patchDraft((d) => ({ ...d, quotes: [...(d.quotes ?? []), { key: ++quoteNo.current, msg: "", text, comment: "", file }] }))
    setAttachSay(null)
    requestAnimationFrame(() => composerBox()?.focus())
  }
  // Open in Dev Focus: the chat's folder becomes Dev's folder (the desktop's Open Folder checks), then Dev shows. Without the
  // bridge (the browser, the samples) it only switches; a cancelled outside-folder ask stays put.
  const openChatInDev = async () => {
    const devOpen = (window as { p9?: { devOpenChat?: (id: string) => Promise<{ ok?: boolean; error?: string }> } }).p9?.devOpenChat
    if (!devOpen || !isLive || !activeChat) return store.setFocus("dev")
    const r = await devOpen(activeChat.id).catch(() => ({ ok: false, error: "daemon-unavailable" }))
    if (r?.ok) return store.setFocus("dev")
    if (r?.error) setRowNote({ text: `Dev Focus did not open this chat's folder: ${DEV_WHY[r.error as keyof typeof DEV_WHY] ?? r.error}.` })
  }
  // A changed file in Dev at its newest write's first changed line (the desktop checks it is a file inside the workspace).
  // The desktop's own Dev switch reaches only a mounted Dev Focus, so the page switches itself.
  const say = (btn: HTMLButtonElement, text: string) => { btn.textContent = text; setTimeout(() => { btn.textContent = "Open in Dev" }, 2000) }
  const openFileInDev = async (c: Change, btn: HTMLButtonElement) => {
    const toDev = (window as { p9?: { openInDev?: (path: string, line: number) => Promise<{ ok?: boolean }> } }).p9?.openInDev
    // Dev turned off in Settings since the list was drawn: said on the button, nothing asked (the old screen's dev-off).
    if (!focusOn(settings.get(), "dev")) return say(btn, "Dev is off in Settings")
    const r = toDev ? await toDev(c.path, c.line).catch(() => null) : null
    if (r?.ok) return store.setFocus("dev")
    say(btn, "Could not open")
  }
  // Create PR (the old screen's): this chat's agent is asked, in a message of its own, to commit the Changes list on a new
  // branch and open the pull request. Sent 'idle' (the daemon refuses it while a turn runs or an ask waits). The box is not
  // read or changed; a refusal is said under the list, in the old screen's words, and only while the same chat is shown.
  const [prSay, setPrSay] = React.useState<string | null>(null)
  const prChat = React.useRef<string | null>(null)
  React.useEffect(() => { prChat.current = activeChat?.id ?? null; setPrSay(null) }, [activeChat?.id])
  const prBusy = React.useRef(false) // a double click asks once
  const clearing = React.useRef(new Set<string>()) // chats whose Clear N stopped still runs: a second press sends nothing
  const createPr = async (list: Change[]) => {
    const id = activeChat?.id
    if (!id || prBusy.current) return
    const t = prText(list)
    if (t.length > MAX_TEXT) return setPrSay(`Not sent: the list of ${list.length} files is ${t.length.toLocaleString()} characters, over the ${MAX_TEXT.toLocaleString()} one message can hold.`)
    setPrSay(null)
    prBusy.current = true
    const r = store.sendMessage(id, t, "user", { when: "idle" }) as Promise<string | null> | null
    const code = r ? await r.finally(() => { prBusy.current = false }) : (prBusy.current = false, "no-messages")
    if (!code || prChat.current !== id) return
    setPrSay(code === "no-messages" ? "Not sent: this chat takes no messages."
      : code === "turn-running" || code === "sprint-paused" ? "Not sent: the chat is working. Press Create PR when it is done."
      : code === "outcome-unknown" ? "The chat did not confirm the pull request request. It may still have reached it: check the chat before pressing Create PR again."
      : `Not sent: the chat refused it (${code}).`)
  }
  React.useEffect(() => {
    if (toChatWired) return
    toChatWired = true
    ;(window as { p9?: { onToChat?: (cb: (x: ToChat) => void) => void } }).p9?.onToChat?.((x) => toChatNow(x))
  }, [])
  // Main names the focus to show: Dev for p9 edit and p9 diff, or Ctrl or Alt 1 to 4 pressed inside the editor. Heard on every
  // focus: on Chat the Dev pane is not mounted, so a listener there missed p9 edit. Bento replaces Mission.
  React.useEffect(() => {
    if (focusWired) return
    focusWired = true
    ;(window as { p9?: { onFocus?: (cb: (f: string) => void) => void } }).p9?.onFocus?.((f) => {
      const to = (f === "mission" ? "bento" : f) as Focus
      // The same check as the switcher and Ctrl K: Ctrl 3 inside the editor opens no Bento where it is hidden.
      if (["chat", "dev", "bento"].includes(to) && focusHere(settings.get(), to)) store.setFocus(to as FocusMode)
    })
  }, [store])
  const editQuote = (key: number, comment: string) => {
    const next = quotes.map((q) => (q.key === key ? { ...q, comment } : q))
    if (overCap(next, draft.trim())) {
      setAttachSay(`Not saved: with what is in the box, it would be over the ${MAX_TEXT.toLocaleString()} characters one message can hold.`)
      return false
    }
    patchDraft((d) => ({ ...d, quotes: (d.quotes ?? []).map((q) => (q.key === key ? { ...q, comment } : q)) }))
    setAttachSay(null)
    return true
  }
  // Saved drafts, the old screen's menu as it is (drafts.mjs) on the same list, so one saved on either screen is taken back
  // on the other. Ctrl+S in the box puts its words and quote chips aside and empties it; in an empty box it opens the menu.
  // Files stay in the box. Which reply each quote came from is kept on this page by draft id (draftLinks); a draft from the
  // other screen or after a reload comes back with its words and comments only. ponytail: page memory, lost on a reload.
  const [draftsN, setDraftsN] = React.useState(() => readDrafts(DRAFTS).length)
  const draftLinks = React.useRef(new Map<string, Quote[]>())
  React.useEffect(() => {
    const on = (e: StorageEvent) => { if (e.key === DRAFTS) setDraftsN(readDrafts(DRAFTS).length) } // another window
    window.addEventListener("storage", on)
    return () => window.removeEventListener("storage", on)
  }, [])
  // The whole list in one write, so a full store changes nothing. false: not written.
  const putDrafts = (list: Saved[], add?: [string, Quote[] | undefined]) => {
    const keep = list.slice(0, 20)
    try { localStorage.setItem(DRAFTS, JSON.stringify(keep)) } catch { return false }
    if (add?.[1]?.length) draftLinks.current.set(add[0], add[1])
    const ids = new Set(keep.map((x) => x.id))
    for (const id of draftLinks.current.keys()) if (!ids.has(id)) draftLinks.current.delete(id)
    setDraftsN(keep.length)
    return true
  }
  const filesStay = (d: Draft) => (d.files?.length ? "Saved as a draft; the attached files stay in the box." : null)
  const saveAside = () => {
    const d = draftsRef.current[activeId] ?? { text: "", chips: [] }, nd = asSaved(d)
    if (!putDrafts([nd, ...readDrafts(DRAFTS)], [nd.id!, d.quotes])) return setAttachSay("The window storage is full, so the draft stays in the box.")
    patchDraft((x) => ({ ...x, text: "", back: undefined, quotes: [] }))
    setAttachSay(filesStay(d))
  }
  // Bound to the chat it was opened from: nothing is taken once another chat shows.
  const openDrafts = async () => {
    const id = activeId, menu = await import("../drafts.mjs").catch(() => null)
    if (activeIdRef.current !== id) return // they went to another chat while the menu's code loaded
    if (!menu) return setAttachSay("Could not load the saved drafts. Try again.")
    const root = chatMainRef.current ?? document, at = root.querySelector('[data-slot="drafts-button"]') ?? root.querySelector('[data-slot="chat-dock"] [aria-label="Attach file"]')
    if (!at || !activeChat || activeChat.loading) return // as the button: nothing is taken into a chat still loading
    menu.draftsMenu({
      // drafts.mjs lines the menu's right edge up with rect.right (the old button sat by Send); here the button is at the
      // left, so the menu starts at it: its width past the button's left edge.
      rect: (({ top, left }) => ({ top, right: left + Math.min(360, innerWidth - 16) }))(at.getBoundingClientRect()), key: DRAFTS, alive: () => activeIdRef.current === id && !!composerBox(),
      // The box's own words and quotes go on the list in the same write as the pick leaves it.
      take: (x: Saved, rest: Saved[]) => {
        const links = draftLinks.current.get(x.id ?? ""), d = draftsRef.current[id] ?? { text: "", chips: [] }
        const cur = d.text.trim() || d.quotes?.length ? asSaved(d) : null
        if (!putDrafts(cur ? [cur, ...rest] : rest, cur ? [cur.id!, d.quotes] : undefined)) {
          setAttachSay("The window storage is full, so nothing changed: the box and the drafts are as they were.")
          return false
        }
        const quotes = (x.quotes ?? []).map((q, i): Quote => ({ ...(links?.[i] ?? { msg: "" }), text: q.text, comment: q.comment, ...(q.file ? { file: q.file } : {}), key: ++quoteNo.current, back: undefined }))
        setDrafts((all) => ({ ...all, [id]: { ...(all[id] ?? { text: "", chips: [] }), text: x.text, back: undefined, quotes } }))
        setAttachSay(cur && filesStay(d))
        requestAnimationFrame(() => { const b = composerBox(); b?.focus(); b?.setSelectionRange(x.text.length, x.text.length) })
        return true
      },
      remove: (rest: Saved[]) => {
        if (putDrafts(rest)) return true
        setAttachSay("The window storage is full, so the draft was not deleted.")
        return false
      },
      back: () => composerBox()?.focus(),
    })
  }
  // A reply keeps its id through Show earlier (live-store.mjs toMessages); one not drawn now (above what is loaded, or the
  // chat read again) says so instead.
  // The quoted text flashes for about a second (the page's own highlight, nothing added to the reply), at the match nearest
  // where it was picked; a reply changed since so the text is gone just scrolls into view.
  const jumpTo = (q: Quote) => {
    const at = document.querySelector(`[data-reply="${CSS.escape(q.msg)}"]`)
    if (!at) return setAttachSay("The quoted reply is not on screen. Show earlier may bring it back.")
    at.scrollIntoView({ block: "center", behavior: "smooth" })
    const { nodes, full } = replyNodes(at), want = q.text.endsWith("…") ? q.text.slice(0, -1) : q.text
    flash(nodes, nearestAt(full, want, q.at ?? 0), want.length, 1100)
  }
  // The words at i in a message's text (replyNodes) flash for ms.
  const flash = (nodes: { n: Text; at: number }[], i: number, size: number, ms: number) => {
    if (i < 0 || typeof Highlight === "undefined") return
    const range = document.createRange()
    let started = false
    for (const { n, at: seen } of nodes) {
      const len = n.data.length
      if (!started && i < seen + len) { range.setStart(n, Math.max(0, i - seen)); started = true }
      if (started && i + size <= seen + len) { range.setEnd(n, Math.max(0, i + size - seen)); break }
    }
    const mark = new Highlight(range)
    CSS.highlights.set("p9-quote-flash", mark)
    setTimeout(() => { if (CSS.highlights.get("p9-quote-flash") === mark) CSS.highlights.delete("p9-quote-flash") }, ms)
  }
  // A search pick (chat-search.tsx): the chat opens in Chat focus and earlier pages load until its message is in (live-store
  // reveal); the message scrolls to the middle with the words flashing. A title match just opens the chat.
  const pickHit = async (h: SearchHit, words: string) => {
    store.setFocus("chat"); setPage(null); setProjectPage(null); setMobileDrawer(null); setPhoneSearch(false)
    const reveal = (store as { reveal?: (id: string, cursor: number) => Promise<boolean | "left"> }).reveal
    if (h.cursor === undefined || !reveal) return void store.selectChat(h.chat)
    const shown = await reveal(h.chat, h.cursor)
    if (shown === "left") return // another chat was opened meanwhile
    if (!shown) return setAttachSay("That message could not be loaded. Show earlier may bring it back.")
    return (await import("./chat-search-results")).showHit(h, words, h.cursor, () => threadScrollRef.current, replyNodes, flash)
  }

  // Text selected inside one reply gets a Comment button over its first line. The selection is left alone until the
  // button is pressed, so Copy still works; it goes when the selection does, or the history scrolls.
  // A touch selection is made and moved with the screen's handles, which fire no mouse or key up: it is read once it has
  // settled. Its button goes under the last line instead, as the phone's own Copy menu sits over the selection.
  // below: where that touch button goes, and the thread's edges it stays inside.
  const [sel, setSel] = React.useState<{ msg: string; text: string; top: number; left: number; at: number; before?: string; after?: string; below?: { top: number; left: number; right: number; bottom: number } } | null>(null)
  const boxOpenRef = React.useRef(false)
  const touchRef = React.useRef(touchScreen())
  const readSel = () => {
    if (boxOpenRef.current) return
    const s = window.getSelection(), text = s?.toString() ?? ""
    if (!s || s.isCollapsed || !s.rangeCount || !text.trim()) return setSel(null)
    const r = s.getRangeAt(0)
    const reply = (n: Node) => (n.nodeType === 1 ? (n as Element) : n.parentElement)?.closest("[data-reply]")
    const a = reply(r.startContainer)
    if (!a || a !== reply(r.endContainer)) return setSel(null)
    const at = [...r.getClientRects()].find((x) => x.width) ?? r.getBoundingClientRect()
    const view = threadScrollRef.current?.getBoundingClientRect()
    if (view && (at.bottom < view.top || at.top > view.bottom)) return setSel(null) // scrolled out of sight
    // The pick's words, where they start in the reply's text, and the sentence around them (live-store.mjs quoteContext).
    const { nodes, full } = replyNodes(a)
    // Cut from full, so the words read as drawn (a bold word runs on, a new block is a blank line away).
    let start = -1, end = -1
    for (const { n, at: place } of nodes) {
      if (r.intersectsNode(n)) {
        const from = n === r.startContainer ? r.startOffset : 0, to = n === r.endContainer ? r.endOffset : n.data.length
        if (from < to) { if (start < 0) start = place + from; end = place + to }
      }
    }
    const words = start < 0 ? "" : full.slice(start, end)
    if (!words.trim()) return setSel(null)
    const last = [...r.getClientRects()].filter((x) => x.width).at(-1) ?? at, gap = last.height / 2
    const below = touchRef.current && view ? { top: last.bottom + gap, left: last.left, right: view.right - gap, bottom: view.bottom - gap } : undefined
    setSel({ msg: a.getAttribute("data-reply")!, text: words, top: at.top, left: at.left, at: start, below, ...quoteContext(full, start, words.length) })
  }
  const readSelRef = React.useRef(readSel)
  readSelRef.current = readSel
  React.useEffect(() => {
    let settle = 0
    const off = () => {
      // Touch: read once the handles stop (a tap that clears it reads as no selection then); a Comment tap lands first.
      if (touchRef.current) { clearTimeout(settle); settle = window.setTimeout(() => readSelRef.current(), 250); return }
      if (!boxOpenRef.current && window.getSelection()?.isCollapsed) setSel(null)
    }
    document.addEventListener("selectionchange", off)
    return () => { document.removeEventListener("selectionchange", off); clearTimeout(settle) }
  }, [])
  React.useEffect(() => setSel(null), [activeId])
  // Paperclip, paste and drop on a live chat: each file read and checked as the old screen does (attach.mjs), against the
  // box as it is when that file is read; a refused one says why and the rest still attach.
  // One chat's picks attach one after another (the old screen's adding): a send waits for none of them, it is refused
  // while one reads, so no message leaves without the file just picked. true: every file attached.
  // A picker opened before its chat was replaced attaches to the chat that took its box.
  const addingRef = React.useRef(new Map<string, Promise<boolean>>())
  // Opening a chat again (an old one a lost delete left in the list) ends its hand-over: what is added there now stays there.
  React.useLayoutEffect(() => { movedRef.current.delete(activeId) }, [activeId])
  const addFiles = (picked: File[]): Promise<boolean> => !picked.length ? Promise.resolve(false) : queueAdd((id) => attachNow(id, picked))
  // A dropped folder waits in the same line, so a send or a chat swap made while its path is looked up waits for it too.
  const queueAdd = (job: (id: string) => Promise<boolean>): Promise<boolean> => {
    if (!isLive || !activeChat) return Promise.resolve(false)
    let id = activeChat.id
    while (movedRef.current.has(id)) id = movedRef.current.get(id)!
    const adding = addingRef.current
    const run = (adding.get(id) ?? Promise.resolve(true)).catch(() => true).then(() => job(id))
    adding.set(id, run)
    run.finally(() => adding.get(id) === run && adding.delete(id)).catch(() => {})
    return run
  }
  const attachNow = async (id: string, picked: File[]) => {
    // Said only while the user is still on this chat: a read that ends after they went to another says nothing there.
    const say = (words: string | null) => { if (activeIdRef.current === id) setAttachSay(words) }
    const m = await import("../attach.mjs").catch(() => null)
    if (!m) return say("Could not load attaching; nothing was attached. Try again."), false
    const now = () => draftsRef.current[id]?.files ?? [], why: string[] = [], kept: string[] = []
    say(null) // an older message is not about this pick
    const slow = setTimeout(() => say("Adding…"), 300)
    let reads = false // this browser made a picture of a HEIC in this pick, so the ones over the limit are refused unread
    for (const one of picked) {
      const over = reads && m.isHeic(one) && m.attachFull({ type: "image/jpeg" }, now())
      if (over) { why.push(over + "."); continue }
      const file = m.isHeic(one) ? await m.fromHeic(one) : one
      if (file !== one) reads = true
      const full = m.attachFull(file, now())
      if (full) { why.push(full + "."); continue }
      try {
        const got = (await m.readAttachment(file, now())) as Att, late = m.attachFull(file, now()) || m.tooBig(got, now())
        if (late) throw new Error(late)
        draftsRef.current = { ...draftsRef.current, [id]: { ...(draftsRef.current[id] ?? { text: "", chips: [] }), files: [...now(), got] } }
        setDrafts((all) => ({ ...all, [id]: { ...(all[id] ?? { text: "", chips: [] }), files: [...(all[id]?.files ?? []), got] } }))
        if (m.isHeic(file)) kept.push(`${file.name} is attached as a file, not a picture: it could not be read as a picture here.`)
      } catch (e) { why.push(`${file.name}: ${(e as Error)?.message || e}.`) }
    }
    clearTimeout(slow)
    say([...(why.length ? [`Not attached: ${why.join(" ")}`] : []), ...kept].join(" ") || null)
    return !why.length
  }
  // The quick note as a file in the box, where the person can read or remove it before sending. Adding it again replaces
  // the copy there. ponytail: any attached file of this name is replaced, one of the person's own included.
  const attachNote = (text: string) => queueAdd((id) => {
    const drop = (d: Draft): Draft => ({ ...d, files: d.files?.filter((f) => f.name !== "quick-note.md") })
    const d = draftsRef.current[id]
    if (d?.files) {
      draftsRef.current = { ...draftsRef.current, [id]: drop(d) }
      setDrafts((all) => (all[id] ? { ...all, [id]: drop(all[id]) } : all))
    }
    return attachNow(id, [new File([text], "quick-note.md", { type: "text/markdown" })])
  })
  // A paste of pictures or files, or a very long text, attaches it (helpers.mjs pastedFiles: over its size a paste is
  // pasted.txt); a paste over selected text, or with Ctrl+Shift+V, stays text. A big paste that cannot attach (four files
  // already, or too big) goes into the box as text where it was pasted, or after what was typed since: never lost.
  const plainPaste = React.useRef(false)
  const onDockKey = (e: React.KeyboardEvent) => {
    plainPaste.current = e.type === "keydown" && !e.nativeEvent.isComposing && e.shiftKey && (e.ctrlKey || e.metaKey) && e.code === "KeyV"
    // Ctrl+S in the box: words or quotes are saved aside; an empty box opens the saved drafts.
    if (e.type === "keydown" && !e.nativeEvent.isComposing && (e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.code === "KeyS" && e.target === composerBox()) {
      e.preventDefault()
      if (activeChat) void (draft.trim() || quotes.length ? saveAside() : openDrafts())
    }
  }
  const onPasteFiles = (e: React.ClipboardEvent) => {
    const ta = e.target as HTMLTextAreaElement, plain = plainPaste.current
    plainPaste.current = false
    if (!isLive || !activeChat || ta.tagName !== "TEXTAREA") return
    const got = pastedFiles(e.clipboardData, plain || ta.selectionStart !== ta.selectionEnd) as File[]
    if (!got.length) return
    e.preventDefault()
    const id = activeChat.id, text = e.clipboardData.files.length ? "" : e.clipboardData.getData("text/plain"), was = ta.value, at = ta.selectionStart
    void addFiles(got).then((ok) => {
      if (ok || !text) return
      setDrafts((all) => {
        const d = all[id] ?? { text: "", chips: [] }, now = d.text
        return { ...all, [id]: { ...d, text: now === was ? was.slice(0, at) + text + was.slice(at) : now + (now ? "\n" : "") + text } }
      })
    })
  }
  // A dropped folder goes in the box as one line, "Folder: <path>", so the agent reads it where it is (no upload, no size
  // limit). Only the desktop app can read a drop's path (preload droppedFolder); main says no in Server mode, where the
  // agent cannot see this computer's folders. Dropped files keep the upload.
  const addFolder = async (id: string, f: File) => {
    const bridge = (window as { p9?: { droppedFolder?: (f: File) => Promise<{ path?: string; error?: string }> } }).p9
    // Said only on this chat; a folder that goes in clears an older folder refusal, never a file's from the same drop.
    const say = (words: React.SetStateAction<string | null>) => { if (activeIdRef.current === id) setAttachSay(words) }
    const r = await bridge!.droppedFolder!(f).catch(() => ({ error: "no-path" } as { path?: string; error?: string }))
    if (!r.path) return say(FOLDER_SAY[r.error ?? ""] ?? FOLDER_SAY["no-path"])
    const line = `Folder: ${r.path}`, d0 = draftsRef.current[id] ?? { text: "", chips: [] }
    if (overCap(d0.quotes ?? [], (d0.text + "\n" + line).trim()))
      return say(FOLDER_CAP)
    const add = (all: Record<string, Draft>) => {
      const d = all[id] ?? { text: "", chips: [] }
      return { ...all, [id]: { ...d, text: d.text + (d.text && !d.text.endsWith("\n") ? "\n" : "") + line } }
    }
    draftsRef.current = add(draftsRef.current) // a chat swap moves draftsRef's box, so the line is there before it moves
    setDrafts(add)
    say((w) => (w && (w === FOLDER_CAP || Object.values(FOLDER_SAY).includes(w)) ? null : w))
  }
  const onDropFiles = (e: React.DragEvent) => {
    if (!isLive || !activeChat || !e.dataTransfer?.files?.length) return
    e.preventDefault()
    const got = [...e.dataTransfer.items].filter((i) => i.kind === "file").map((i) => ({ dir: !!i.webkitGetAsEntry?.()?.isDirectory, file: i.getAsFile() }))
    const files = got.filter((g) => !g.dir && g.file).map((g) => g.file!)
    if (files.length) void addFiles(files)
    for (const g of got) if (g.dir && g.file) void queueAdd((id) => addFolder(id, g.file!).then(() => true))
  }

  // Hide steps, kept on this computer under the old screen's key (both screens share it).
  const [hideSteps, setHideSteps] = React.useState(() => { try { return localStorage.getItem("p9-hide-steps") === "1" } catch { return false } })
  // The transcript follows its newest line only while the reader is at the bottom (a new row or a reply growing in
  // place); scrolled up to read, it stays put. Opening a chat starts at the bottom.
  const followRef = React.useRef(true)
  // A phone scrolled well up a chat shows Jump to latest over the box (the old phone page's button): one tap back down.
  const [farUp, setFarUp] = React.useState(false)
  // Opening or closing the back lane's line: the reader follows the newest line only if they are still at the end after it.
  const laneToggled = () => requestAnimationFrame(() => {
    const el = threadScrollRef.current
    if (!el) return
    followRef.current = atEnd(el)
    readTopRef.current = restTop(el)
    if (isPhone) setFarUp(gap(el) > 400)
  })
  // The back lane's line with its gap: an older page's events join it below the button that asked for them.
  const laneHeight = (el: HTMLElement) => {
    const line = el.querySelector<HTMLElement>('[data-slot="lane-line"]')
    return line ? line.offsetHeight + (parseFloat(getComputedStyle(threadColRef.current!).rowGap) || 0) : 0
  }
  // The chat's text: the column without the back lane's line (an older page can add to it) and without a kept blank.
  const textHeight = (el: HTMLElement) => columnHeight(el, threadColRef.current!) - laneHeight(el)
  const textRef = React.useRef(0) // its height when the view was last placed on a blank
  // Show earlier pressed: how far the view's top was from the chat's last line, kept until the older page is drawn.
  const earlierRef = React.useRef<{ below: number; pages?: number } | null>(null)
  // Show earlier's page went in above (the store counted one more page): the reader stays where they were (the old screen's
  // rule), not at the top. A live event or a failed read meanwhile leaves it waiting for the page.
  const landEarlier = (el: HTMLElement) => {
    const pressed = earlierRef.current
    if (!pressed || activeChat?.pages === pressed.pages) return false
    earlierRef.current = null
    textRef.current = textHeight(el)
    readTopRef.current = readAt(el, threadColRef.current!, textRef.current - pressed.below)
    return true
  }
  // Where the scroller was last seen at rest: set by the reader's scroll (onScroll) and by each scroll made here, so a scroll
  // made here is never read later as the reader's own. movedUp: the reader scrolled up since then, and its scroll event has
  // not come yet (a new line drawn in the same frame as the wheel); a view at the bottom (a shorter page clamped it) did not.
  const readTopRef = React.useRef(0)
  const movedUp = (el: HTMLElement) => movedUpFrom(el, readTopRef.current)
  // The scroller shows the chat: Chat Focus, or Dev with the chat beside the editor. Mission (and a phone's Dev) draw their
  // page in it, and Dev without the chat hides it; either way the reader's place waits for the chat to show again.
  const chatShown = snap.focus === "dev" && !isPhone ? devChat : snap.focus === "chat"
  // The project whose page is shown with no chat open: the header names it. An open chat keeps its header, the way back to it.
  const pageOnly = projectPage && isLive && !page && !snap.activeChatId ? snap.projects.find((x: { id: string }) => x.id === projectPage) : undefined
  const threadShown = chatShown && !page && !projectPage // a page drawn in the scroller keeps its own place
  // An empty chat greets; on a desktop its message box waits in the middle, under the greeting.
  const { empty: emptyChat, middle: boxMiddle, greeting, dock: dockRef } = useWelcome(activeChat?.id ?? "", messageCount,
    isLive && !!activeChat && !activeChat.loading && !activeChat.loadError && !activeChat.more, !!activeChat?.loading, threadShown && isDesktop && !isPhone, isLive ? (snap as { userName?: string | null }).userName ?? null : "", movedRef.current)
  React.useLayoutEffect(() => {
    followRef.current = true
    setFarUp(false)
    readTopRef.current = 0 // the chat left behind's place stops nothing here
    earlierRef.current = null // a page still loading for the chat left behind does not move this one
    blank(threadColRef.current) // nor does the blank kept under it
  }, [activeChat?.id])
  React.useLayoutEffect(() => {
    const el = threadScrollRef.current, column = threadColRef.current!
    if (!el || !threadShown || landEarlier(el)) return
    if (followRef.current) {
      if (movedUp(el)) followRef.current = false
      else {
        // The blank never outlasts the place it keeps: shorter text (a reload, steps hidden) brings the view up with its last line.
        if (column.style.minHeight) { const less = Math.max(0, textRef.current - textHeight(el)); textRef.current -= less; readAt(el, column, restTop(el) - less) }
        readTopRef.current = follow(el)
      }
    }
    if (earlierRef.current) earlierRef.current.below = textHeight(el) - el.scrollTop // lines new below while the page loads
  }, [activeChat?.id, activeChat?.messages, messageCount, chatShown, shortDraw, hideSteps])
  // A footer page (Usage, Terminal, Split view), Mission or a hidden chat clamps the scroll to the top; showing the chat
  // again puts the reader back where they were, or at the bottom when they were following.
  React.useLayoutEffect(() => {
    const el = threadScrollRef.current
    if (!threadShown) blank(threadColRef.current) // a page drawn here has no blank under it
    else if (el && !landEarlier(el)) { if (followRef.current) readTopRef.current = follow(el); else { el.scrollTop = readTopRef.current; readTopRef.current = restTop(el) } }
  }, [threadShown])
  // The scroller itself got shorter (a phone's pinned cards opened above the box, the box grew): no redraw runs the follow
  // above, so a reader at the end would sit short of the last line until the next event.
  React.useEffect(() => {
    const el = scrollEl
    if (!el || typeof ResizeObserver === "undefined") return
    // A scroller drawn anew starts at its top: a reader who was following starts at the end (the old one's place means nothing here).
    if (followRef.current && threadShown) readTopRef.current = follow(el)
    const ro = new ResizeObserver(() => {
      if (followRef.current && threadShown && !movedUp(el)) readTopRef.current = follow(el)
    })
    ro.observe(el, { box: "border-box" }) // its own size; its content is the follow above's
    return () => ro.disconnect()
  }, [threadShown, scrollEl]) // the scroller mounted now: a phone's first chat, or a window crossing 48rem

  // Keep the 760px reading column anchored to the viewport centre; the sidebar width changes its x only when free space is too small.
  // When a floating right panel overlaps it, pull ONLY the right edge in. Width animates only on panel open/close, never during a drag.
  const hasRightPanelRef = React.useRef(hasRightPanel)
  hasRightPanelRef.current = clearCards
  // Dev Focus with the chat beside the editor: the cards stay the drawer, so they never run over the chat.
  const besideRef = React.useRef(false)
  besideRef.current = snap.focus === "dev" && devChat
  const wideRef = React.useRef(false)
  wideRef.current = page === "github"
  const computeSteadyColumn = React.useCallback(() => {
    const el = chatMainRef.current
    if (!el || typeof window === "undefined") return
    const cols = [threadColRef.current, dockColRef.current].filter(
      (c): c is HTMLDivElement => Boolean(c)
    )
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    // 300px reading minimum + 2x32 padding + 320px card column, measured on the whole stage: in Dev Focus with the chat off
    // the chat is hidden, and the cards float beside the editor.
    const stage = (el.parentElement ?? el).getBoundingClientRect().width + (sideRef.current?.getBoundingClientRect().width ?? 0) // the side panel's share too
    stageRef.current = stage
    setStackFits(!besideRef.current && stage >= 684)
    setPanelFits(stage >= STAGE_MIN + SIDE_MIN)
    if (vw < 768) {
      for (const c of cols) {
        c.style.width = ""
        c.style.marginLeft = ""
      }
      return
    }
    const pad = 32
    const avail = Math.max(0, rect.width - pad * 2)
    for (const c of cols) {
      const baseWidth = Math.min(c === threadColRef.current && wideRef.current ? GITHUB_MAX_WIDTH : READING_MAX_WIDTH, avail)
      const idealViewportLeft = (vw - baseWidth) / 2
      const minViewportLeft = rect.left + pad
      const maxViewportLeft = rect.left + rect.width - pad - baseWidth
      const clampedViewportLeft = Math.max(minViewportLeft, Math.min(maxViewportLeft, idealViewportLeft))
      const marginLeft = Math.max(0, Math.round(clampedViewportLeft - rect.left - pad))
      let width = baseWidth
      if (hasRightPanelRef.current) {
        const maxRight = rect.right - 300 - 20
        if (clampedViewportLeft + width > maxRight) width = Math.max(300, Math.floor(maxRight - clampedViewportLeft))
      }
      const w = `${Math.round(width)}px`, ml = `${marginLeft}px`
      if (c.style.width !== w) c.style.width = w
      if (c.style.marginLeft !== ml) c.style.marginLeft = ml
    }
  }, [])
  // A column drawn again (the chat back from a project page, say) starts with no width of its own; it is measured as it
  // mounts, since nothing it sits in changed size.
  const threadColMount = React.useCallback((el: HTMLDivElement | null) => { threadColRef.current = el; if (el) computeSteadyColumn() }, [computeSteadyColumn])
  const dockColMount = React.useCallback((el: HTMLDivElement | null) => { dockColRef.current = el; if (el) computeSteadyColumn() }, [computeSteadyColumn])

  // Resize observer + window resize: no transition, written in the same frame as the layout change.
  React.useLayoutEffect(() => {
    computeSteadyColumn()
    const el = chatMainRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => computeSteadyColumn())
    ro.observe(el)
    if (el.parentElement) ro.observe(el.parentElement)
    window.addEventListener("resize", computeSteadyColumn)
    return () => {
      ro.disconnect()
      window.removeEventListener("resize", computeSteadyColumn)
    }
  }, [computeSteadyColumn, isDesktop, floatStack, snap.focus, page, devChat])

  // Panel open/close: the only time the column width animates.
  const firstPanelRun = React.useRef(true)
  React.useLayoutEffect(() => {
    const cols = [threadColRef.current, dockColRef.current].filter(
      (c): c is HTMLDivElement => Boolean(c)
    )
    if (firstPanelRun.current) {
      firstPanelRun.current = false
      computeSteadyColumn()
      return
    }
    for (const c of cols) c.dataset.colAnim = "on"
    computeSteadyColumn()
    if (colAnimTimer.current !== null) window.clearTimeout(colAnimTimer.current)
    colAnimTimer.current = window.setTimeout(() => {
      for (const c of cols) delete c.dataset.colAnim
    }, 240)
  }, [clearCards, computeSteadyColumn])

  const matchesProject = (c: ChatThread) =>
    snap.selectedProjectId === "all" || c.projectId === snap.selectedProjectId

  // A worker on a linked machine is in a project there, so it is listed with the chat that started it here.
  const visibleChats = chats.filter((c) => matchesProject(c) || (c.far && chats.some((p) => p.id === c.parentId && matchesProject(p)))) // the top search opens a dropdown (chat-search.tsx); it never filters this list
  // One list in the store's order (pinned first, then the last message sent). A chat another chat started sits right
  // under it, one step in, so a child is never listed above its parent. A chat
  // whose parent is not listed here (archived, another project, filtered out) stands on its own.
  // More than three workers under a chat start folded, as the old screen's: the user's own Show or Hide is kept for the
  // session, and a group holding the chat on screen, a pinned chat or one waiting on the user stays open. 8 steps deep at most.
  const open = visibleChats.filter((c) => !c.archived)
  const listed = new Set(open.map((c) => c.id))
  const [opened, setOpened] = React.useState<Record<string, boolean>>({})
  const kidsOf = (c: ChatThread) => open.filter((k) => k.parentId === c.id && k.id !== c.id)
  const holds = (c: ChatThread, d = 0): boolean => d < 8 && kidsOf(c).some((k) => k.id === snap.activeChatId || k.pinned || k.state === "needs-review" || holds(k, d + 1))
  const folds: Record<string, { n: number; open: boolean; held: boolean }> = {}
  const under = (c: ChatThread, depth: number): ChatThread[] => {
    const kids = depth > 8 ? [] : kidsOf(c)
    if (kids.length > 3) { const held = holds(c); folds[c.id] = { n: kids.length, held, open: held || !!opened[c.id] } }
    return folds[c.id] && !folds[c.id].open ? [] : kids.flatMap((k) => [{ ...k, depth }, ...under(k, depth + 1)])
  }
  const families = open
    .filter((c) => !c.parentId || c.parentId === c.id || !listed.has(c.parentId))
    .map((c) => [{ ...c, depth: 0 }, ...under(c, 1)])
  // A project's picked icon before its name on a chat row and in the title, at the text's own size; none picked, none drawn.
  // Until the projects are read, a phone's saved chat brings its own (projectIcon, projectColor).
  const projectMark = (icon?: string, color?: string) => <ProjectIcon icon={icon} color={color} className="mr-1 inline size-[1em] align-[-0.125em] text-muted-foreground" />
  const projectIcons = React.useMemo(() => new Map((snap.projects as { id: string; icon?: string; color?: string }[]).filter((p) => p.icon || p.color)
    .map((p) => [p.id, projectMark(p.icon, p.color)])), [snap.projects])
  const rowProjectIcon = (id?: string | null, c?: ChatThread) => (id ? projectIcons.get(id) ?? (c?.projectIcon || c?.projectColor ? projectMark(c.projectIcon, c.projectColor) : undefined) : undefined)
  // A sidebar row says its machine's name only once 2+ machines are paired: the chosen name or the hostname, never "This
  // computer" (what the list calls this P9 until it answers) and never a whole tailnet address.
  const rowMachines = (snap as { machines?: { id: string; local?: boolean; name: string }[] }).machines ?? []
  const showMachineIcons = rowMachines.length >= 2
  const rowMachineIcon = (c: { machineId?: string; machineName?: string }) => {
    // A row with no machineId is this P9's own.
    const m = showMachineIcons ? rowMachines.find((x) => (c.machineId ? x.id === c.machineId : x.local)) : undefined
    return displayMachineName(m, machine)
  }
  // A chat waiting for its usage limit to reset wears a clock (limit-line.tsx).
  const resting = (t: ChatThread) => !!t.limit?.waiting && t.state !== "running" && t.state !== "needs-review"
  const nameOf = (id: string) => usageNames[id as keyof typeof usageNames] ?? id
  // The front chat's row wears the headset (sidebar-nav's titleIcon), labelled with its name.
  const headset = <HeadsetIcon data-slot="thread-front" role="img" aria-label={front?.name || undefined} />
  const threads = families.sort((a, b) => Number(b[0].pinned) - Number(a[0].pinned)).flat() // pinned first in either store
    .map((c) => ({ ...c, ...((c.front || resting(c) || (c.far && c.depth)) && { titleIcon: <>{!!c.far && !!c.depth && <React.Suspense fallback={null}><FarIcon c={c as OnMachine} /></React.Suspense>}{resting(c) && <React.Suspense fallback={null}><LimitClock at={c.limit!.at} name={nameOf(c.limit!.provider)} /></React.Suspense>}{c.front && headset}</> }), projectIcon: rowProjectIcon(c.projectId, c), machineIcon: rowMachineIcon(c as OnMachine), peek: () => <React.Suspense fallback={null}><ThreadPeek c={c} /></React.Suspense> }))
  const archivedThreads = visibleChats.filter((c) => c.archived).map((c) => ({ ...c, projectIcon: rowProjectIcon(c.projectId, c), machineIcon: rowMachineIcon(c as OnMachine), peek: () => <React.Suspense fallback={null}><ThreadPeek c={c} /></React.Suspense> }))

  // The chat row's ⋯ menu (live): the old screen's items and words. Move and Archive say so with an Undo for 6 s.
  const [rowNote, setRowNote] = React.useState<{ text: string; undo?: () => void } | null>(null)
  const [renaming, setRenaming] = React.useState<{ id: string; title: string } | null>(null)
  // A picture shown full size, with the chat's others to step through; it stays while the dialog fades out.
  const [picture, setPicture] = React.useState<PictureAt | null>(null)
  // auto: a turn's end opened it, not a press, so it never takes the place of a tab someone is reading.
  const openArtifact = (a: Artifact, list?: boolean, auto?: boolean) => {
    if (a.mode !== "full" && openSide(artifactTab(a) as SideTab, auto)) return setArtifact((v) => v && { ...v, open: false })
    setArtifact((v) => ({ a, chat: activeChat?.id ?? "", open: true, n: (v?.n ?? 0) + 1, full: a.mode === "full", list }))
  }
  // The Plan view: kind plan is Markdown whose finished entries are struck (artifact.mjs), sharing a Markdown copy's comments.
  const planView = (src: string): Artifact => ({ kind: "plan", lang: "md", mode: "panel", title: "Plan", src })
  const workerHint = (from?: string) => from && <p data-ask-from className="mt-1.5 text-xs text-muted-foreground">Asked by the worker “{from}”. Your answer goes to it.</p>
  const versionsOf = (title?: string) => (snap.artifacts as { title: string; versions?: Artifact[] }[]).find((r) => r.title === title)?.versions ?? []
  // A turn of the chat on screen ended: the newest artifact of its reply opens by itself (else its chip waits). Each artifact
  // opens once: every other time the chat is looked at (opened, its history read, a turn ending off screen) its artifacts
  // count as seen, but those of a turn still going (running or waiting on an answer). An open artifact window is left
  // as it is, and so is the side panel's front tab: the new one waits as a chip, or as a tab with a dot. A new version of the
  // one shown (a checklist re-sent each turn) takes its place, unless comments wait to be sent (artifact-view.tsx).
  // A turn ended on screen: seen going and now not, or a new message of the user's with the chat not going (a quick turn whose
  // start and end came in one update). A reply drawn after its turn's end still opens: open waits until something opened
  // or the next message of the user's. Earlier messages put in front (Show earlier) only count as seen.
  const turnSeen = React.useRef<{ id?: string; going?: boolean; users?: number; first?: string; open?: boolean }>({}), artSeen = React.useRef(new Map<string, Set<string>>())
  React.useEffect(() => {
    const c = activeChat, was = turnSeen.current, going = !!c && !["idle", "stopped"].includes(c.state)
    const msgs = c?.messages ?? [], users = c && !c.loading ? msgs.filter((m) => m.role === "user").length : undefined, first = msgs.find((m) => m.role !== "lane")?.id // the lane's line moves
    const now = { id: c?.id, going, users, first }, ended = turnEnded(was, now, chatShown)
    turnSeen.current = { ...now, open: ended }
    if (!isLive || !c || c.loading) return // seen is filled from the chat's history once it is read
    const from = msgs.findLastIndex((m) => m.role === "user") + 1
    const arts = (list: typeof msgs) => list.flatMap((m) => (m.role === "assistant" && m.parts ? m.parts.flatMap((p) => ("artifact" in p && p.artifact.mode !== "inline" ? [p.artifact] : [])) : []))
    const seen = artSeen.current.get(c.id) ?? new Set<string>()
    artSeen.current.set(c.id, seen)
    if (!ended) return void arts(going ? msgs.slice(0, from) : msgs).forEach((a) => seen.add(artSig(a)))
    const found = arts(msgs.slice(from)).filter((a) => !seen.has(artSig(a)))
    found.forEach((a) => seen.add(artSig(a)))
    const last = found.at(-1)
    if (last && !artifact?.open) { openArtifact(last, undefined, true); turnSeen.current.open = false }
  }, [activeChat?.id, activeChat?.state, activeChat?.loading, activeChat?.messages?.[0], activeChat?.messages?.at(-1)]) // eslint-disable-line react-hooks/exhaustive-deps
  // A visual reply (no placement word): inline at full width; its full-screen button opens the artifact view full screen.
  // A visual that fails in the newest reply of a finished turn tells the agent, as one message, so it can fix it. Once per
  // chat and visual on this device (a reload or a second look sends nothing), and never for a reply to such a report, so a
  // visual the agent cannot fix ends after one retry instead of looping.
  // ponytail: kept per device, so a phone and a desktop both open on that chat can each send it once; the daemon would dedupe.
  const lastReply = isLive && activeChat?.state !== "running" ? activeChat?.messages?.findLast((m) => m.role === "assistant") : undefined
  const asked = activeChat?.messages?.findLast((m) => m.role === "user")?.text ?? ""
  const reportVisual = (chat: string, a: Artifact) => (error: string) => {
    const key = `${chat}:${artSig(a)}`
    let sent: string[] = []
    try { sent = JSON.parse(localStorage.getItem("p9.visualFailed") ?? "[]") } catch {}
    if (sent.includes(key)) return
    try { localStorage.setItem("p9.visualFailed", JSON.stringify([...sent, key].slice(-200))) } catch {} // full storage: sent anyway
    store.sendMessage(chat, `${VISUAL_FAILED} "${a.title}": ${error}`)
  }
  const visual = (a: Artifact, key: React.Key, msgId?: string, pics?: Record<string, string>) => (
    <React.Suspense key={key} fallback={null}>
      <InlineVisual a={a} pics={pics} srcOf={(key) => store.imageOf?.(activeId, key) ?? ""} onFull={() => openArtifact({ ...a, mode: "full" })}
        onError={activeChat && msgId && msgId === lastReply?.id && !asked.startsWith(VISUAL_FAILED) ? reportVisual(activeChat.id, a) : undefined} />
    </React.Suspense>
  )
  const chip = (a: Artifact, key: React.Key) => (
    <Button key={key} type="button" variant="outline" size="sm" onClick={() => openArtifact(a)} aria-label={`Open the artifact ${a.title}`} data-no-quote className="my-1 h-auto max-w-full shrink justify-start gap-2 py-1.5">
      <FileTextIcon className="size-3.5 shrink-0 text-ring" />
      <span className="min-w-0 truncate text-[12.5px] font-medium">{a.title}</span>
      <Tag className="shrink-0 text-[10.5px]">{(KIND_NAMES as Record<string, string>)[a.kind] ?? a.kind}</Tag>
    </Button>
  )
  // A message's pictures, any sender's: a click opens one full size, among every picture of the chat in order; one
  // still reading (or gone) is a "picture" tag here and a note in the viewer.
  const pictures = (keys: string[] | undefined, alt: string) => keys && keys.length > 0 && (
    <div className="mt-2 flex flex-wrap gap-1.5">
      {keys.map((key, k) => {
        const id = `${key.slice(0, 80)}-${k}`
        const one = () => {
          const src = store.imageOf?.(activeId, key)
          const open = () => {
            const all = (activeChat?.messages ?? []).flatMap((m) => (m.images ?? []).map((i, j) => ({ key: i, isClicked: m.images === keys && j === k })))
            setPicture({ keys: all.map((p) => p.key), at: Math.max(0, all.findIndex((p) => p.isClicked)), open: true })
          }
          return src ? (
            <Button key={id} type="button" variant="ghost" aria-label="Show the picture full size" onClick={open} className="h-auto cursor-zoom-in p-0 hover:bg-transparent">
              <img src={src} alt={alt} className="max-h-40 max-w-60 rounded-md border border-border object-contain" />
            </Button>
          ) : (
            <Tag key={id} className="text-xs">picture</Tag>
          )
        }
        return key.startsWith("data:") ? one() : <NearView key={id}>{one}</NearView>
      })}
    </div>
  )
  const [deleting, setDeleting] = React.useState<ChatThread | null>(null)
  const [carried, setCarried] = React.useState<ChatThread | null>(null)
  React.useEffect(() => { if (!rowNote) return; const t = window.setTimeout(() => setRowNote(null), 6000); return () => window.clearTimeout(t) }, [rowNote])
  const chatAct = async (t: { id: string; title: string }, what: string, v?: unknown, done?: { text: string; undo?: () => void }) => {
    const e = await (store as unknown as { chatAction: (id: string, what: string, v?: unknown) => Promise<string | null> }).chatAction(t.id, what, v)
    // A phone's Chats drawer is modal: close it so the note and its Undo are reachable.
    if (e || done) setMobileDrawer(null)
    if (e) setRowNote({ text: e === "not-found" ? "That chat is gone." : `That did not work (${e}).` })
    else if (done) setRowNote(done)
    return !e
  }
  // Hand off to Claude Code Remote Control: the chat stops here and its session goes on in a terminal (claude.ai or the Claude app).
  const handOff = async (t: ChatThread) => {
    const b = await (store as unknown as { handoff?: (id: string) => Promise<{ terminal?: string; command?: string; message?: string; error?: string }> }).handoff?.(t.id)
    if (!b) return
    setMobileDrawer(null)
    if (b.terminal) setMacroOut({ name: "Hand off to Remote Control", terminal: b.terminal, say: `${t.title} stopped here. Press Enter in the terminal to go on in Claude Code Remote Control (claude.ai or the Claude app).` })
    else setRowNote({ text: b.command ? `The terminal did not open. Run this in a terminal in the chat's folder to go on: ${b.command}`
      : b.message ?? (b.error === "handoff-unavailable" ? "This chat cannot be handed off: it needs a Claude session that has started." : b.error === "stop-failed" ? "The chat did not stop, so it was not handed off. Try again in a moment." : `That did not work (${b.error}).`) })
  }
  const projectName = (id: string | null) => snap.projects.find((p: { id: string }) => p.id === id)?.name ?? "the project"
  // L167: the empty chat's Project line starts the chat over in the project (its work folder); any other chat just moves.
  const joinProject = async (t: ChatThread, to: string | null) => {
    if (!await (store as { pickProject?: (id: string, p: string | null) => Promise<boolean> }).pickProject?.(t.id, to)) moveChat(t, to)
  }
  const moveChat = (t: ChatThread, to: string | null, undo?: boolean) =>
    chatAct(t, "move", to, undo ? undefined : { text: to ? `Moved to ${projectName(to)}` : `Removed from ${projectName(t.projectId)}`, undo: () => moveChat(t, t.projectId, true) })
  const archiveChat = (t: ChatThread, on: boolean) =>
    chatAct(t, "archive", on, on ? { text: `Archived ${t.title}`, undo: () => archiveChat(t, false) } : undefined)
  // Sprint Setup, as the old card's menu: the project's page, and the scripts of the sprint this chat leads or works in, else
  // the project's newest open one; with none, the library alone over the project page, where a sprint starts.
  const openSprintSetup = async (t: ChatThread) => {
    const pid = t.projectId; if (!pid) return
    setProjectPage(pid)
    const r = await readProject(pid) as { status?: number; body?: { project?: { sprints?: { lead: string; closed?: unknown }[] } } }
    const all = r.status === 200 ? r.body?.project?.sprints ?? [] : []
    const sp = all.find((x) => x.lead === t.id || x.lead === t.parentId) ?? all.filter((x) => !x.closed).at(-1)
    // No sprint, or the project not read: the library alone, as the old window's (it is for any sprint in any project).
    setSprintScripts({ project: pid, lead: sp?.lead ?? null })
  }
  // Clear N stopped, as the old card's: each archived in turn, a refused one skipped (the card keeps it, so Clear can be
  // pressed again); a closed sprint's lead goes last, only once every worker went. One note says what went, with Undo,
  // and why one did not.
  const clearWorkers = async (from: string, ts: ChatThread[], lead: ChatThread | null) => {
    if (clearing.current.has(from)) return
    clearing.current.add(from)
    try { await clearEach(ts, lead) } finally { clearing.current.delete(from) }
  }
  const clearEach = async (ts: ChatThread[], lead: ChatThread | null) => {
    const act = (store as unknown as { chatAction: (id: string, what: string, v?: unknown) => Promise<string | null> }).chatAction
    const done: ChatThread[] = []; let why = "", left = 0
    for (const t of ts) { const e = await act(t.id, "archive", true); if (e) { left++; why = e === "not-found" ? "a chat is gone" : e } else done.push(t) }
    const kept = !!lead && left > 0 // a worker is left, so the lead was not tried
    if (lead && !left) { const e = await act(lead.id, "archive", true); if (e) { left++; why = e === "not-found" ? "a chat is gone" : e } else done.push(lead) }
    setMobileDrawer(null)
    const went = done.length === 1 ? `Archived ${done[0].title}` : done.length ? `Archived ${done.length} chats` : ""
    const not = left ? `${left === 1 ? "One chat was" : `${left} chats were`} not archived (${why}).${kept ? " This lead chat stays while a worker is left." : ""}` : ""
    setRowNote({ text: went && not ? `${went}. ${not}` : went || "That did not work: " + not, undo: done.length ? () => { for (const t of done) void act(t.id, "archive", false) } : undefined })
  }
  // A project archived from its page (or put back from Archived projects), as the old screen's: its chats keep it; Undo for 6 s.
  const archiveProject = async (p: { id: string; name: string }, on: boolean) => {
    setMobileDrawer(null) // a phone's modal Chats drawer would cover the note and its Undo, as chatAct
    const r = await (store as unknown as { updateProject: (id: string, b: object) => Promise<{ status?: number; body?: { error?: string } } | null> }).updateProject(p.id, { archived: on })
    if (r?.status !== 200) return setRowNote({ text: `That did not work (${r?.body?.error ?? (r?.status ? "P9 answered " + r.status : "no answer from P9")}).` })
    if (on) { setProjectPage((cur) => (cur === p.id ? null : cur)); if (store.getState().selectedProjectId === p.id) store.setSelectedProject("all") }
    setRowNote(on ? { text: `Archived ${p.name}`, undo: () => archiveProject(p, false) } : { text: `${p.name} is back in the projects` })
  }
  const archivedProjects: { id: string; name: string; icon?: string; color?: string }[] = (snap as { archivedProjects?: { id: string; name: string; icon?: string; color?: string }[] }).archivedProjects ?? []
  // The bots strip, with the sidebar closed (the old panel's collapsed strip): every chat not stopped, and a stopped one with a
  // result not seen yet or waiting for its usage limit, across all projects, in the list's order. Its mark says waiting on you, failed or finished unread.
  const stripThreads = (snap.chats as ChatThread[]).filter((c) => !c.archived && (c.state !== "stopped" || c.unseen || resting(c)))
  const stripLabel = (c: ChatThread) => c.state === "needs-review" ? "Waiting on you" : c.state === "running" ? "Running" : resting(c) ? "Waiting for its usage limit to reset" : c.unseen === "failed" ? "Failed" : c.unseen === "done" ? "Finished, not read yet" : "Idle"
  // Right-click on a row opens its ⋯ menu, as the old row's right-click did (the row itself is a pinned part).
  const rowRightClick = (e: React.MouseEvent) => {
    const more = (e.target as Element).closest('[data-slot="sidebar-thread"]')?.querySelector<HTMLElement>('[data-slot="thread-more"]')
    if (more) { e.preventDefault(); more.click() }
  }
  // Beside the ⋯ menu on a row: its unread or failed mark, Stop while a turn runs, and a big family's Show/Hide N workers.
  const rowExtras = (t: ChatThread) => {
    const f = folds[t.id]
    return (
      <>
        {/* A chat waiting for its usage limit to reset has its clock, not the failed mark that limit left. */}
        {!resting(t) && t.state !== "running" && t.state !== "needs-review" && t.unseen && (
          <span data-slot="thread-unseen" data-unseen={t.unseen} role="img" aria-label={t.unseen === "failed" ? "Failed" : "Finished, not read yet"} title={t.unseen === "failed" ? "Failed" : "Finished, not read yet"}
            className="pointer-events-none absolute top-1.5 left-1 grid size-2 place-items-center">
            {t.unseen === "failed" ? <XIcon className="size-2 stroke-4 text-destructive" /> : <span className="size-1.5 rounded-full bg-foreground" />}
          </span>
        )}
        {/* One action on hover or focus (Part 4): go to the Ask while it waits on you, else Stop while it works, else Archive. */}
        {(t.state === "needs-review" || !!t.asks) ? (
          <Button variant="ghost" size="icon-xs" data-slot="thread-go-ask" aria-label={`Go to the Ask in ${t.title}`} title="Go to the Ask" onClick={() => goRow(t)}
            className="absolute top-1 right-8 bg-card text-(--status-amber) opacity-0 hover:text-(--status-amber) focus-visible:opacity-100 group-hover/thread:opacity-100 [@media(hover:none)]:hidden">
            <HandIcon className="size-3" />
          </Button>
        ) : t.canStop ? (
          <Button variant="ghost" size="icon-xs" data-slot="thread-stop" aria-label={`Stop ${t.title}`} title={`Stop ${usageNames[t.agent as keyof typeof usageNames] ?? t.agent} in this chat`}
            onClick={() => store.toggleThreadState(t.id)}
            className="absolute top-1 right-8 bg-card text-muted-foreground opacity-0 hover:text-destructive focus-visible:text-destructive focus-visible:opacity-100 group-hover/thread:opacity-100 [@media(hover:none)]:hidden">
            <SquareIcon className="size-3" />
          </Button>
        ) : t.state !== "running" && !t.archived && (
          <Button variant="ghost" size="icon-xs" data-slot="thread-archive" aria-label={`Archive ${t.title}`} title="Archive" onClick={() => archiveChat(t, true)}
            className="absolute top-1 right-8 bg-card text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/thread:opacity-100 [@media(hover:none)]:hidden">
            <ArchiveIcon className="size-3" />
          </Button>
        )}
        {f && (
          <Button variant="ghost" size="xs" data-slot="thread-workers" aria-expanded={f.open} aria-disabled={f.held || undefined}
            title={f.held ? "Stays open: a worker here is on screen, pinned or waiting on you" : undefined}
            onClick={() => { if (!f.held) setOpened((o) => ({ ...o, [t.id]: !f.open })) }}
            className="mt-0.5 ml-3 h-6 justify-start gap-1 px-2 text-xs text-muted-foreground hover:text-foreground aria-expanded:bg-transparent aria-disabled:opacity-50 aria-disabled:hover:text-muted-foreground">
            <ChevronRightIcon className={cn("size-3.5", f.open && "rotate-90")} />{f.open ? "Hide" : "Show"} {f.n} workers
          </Button>
        )}
        {rowMenu(t)}
      </>
    )
  }
  const rowMenu = (t: ChatThread, move = moves.moveOf?.(t.id), going = move?.state?.startsWith("mov")) => (
    <DropdownMenu>
      <DropdownMenuTrigger
        render={
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={`More for ${t.title}`}
            data-slot="thread-more"
            className="absolute top-1 right-1.5 bg-card text-muted-foreground opacity-0 hover:text-foreground focus-visible:opacity-100 group-hover/thread:opacity-100 data-[popup-open]:opacity-100 [@media(hover:none)]:opacity-100"
          />
        }
      >
        <MoreHorizontalIcon className="size-3.5" />
      </DropdownMenuTrigger>
      <DropdownMenuContent data-slot="thread-menu" align="end" className="w-60">
        {/* Split view: the chat in a right pane; once split, in the left or right pane, replacing the chat there. */}
        {!isPhone && isDesktop && (
          <>
            {splitShown ? (
              <DropdownMenuGroup>
                <DropdownMenuLabel>Open in</DropdownMenuLabel>
                <DropdownMenuItem data-slot="chat-split-left" disabled={t.id === activeId} onClick={() => openIn("left", t.id)}><PanelLeftIcon />Left</DropdownMenuItem>
                <DropdownMenuItem data-slot="chat-split-right" disabled={t.id === split.id} onClick={() => openIn("right", t.id)}><PanelRightIcon />Right</DropdownMenuItem>
              </DropdownMenuGroup>
            ) : (
              <DropdownMenuItem data-slot="chat-split" onClick={() => openIn("right", t.id)}><Columns2Icon />Split view</DropdownMenuItem>
            )}
            <DropdownMenuSeparator />
          </>
        )}
        {/* Stop session (the old side bar's Stop): the chat's agent and everything it started, as the daemon's Stop. The
            composer's Stop ends only the turn. */}
        {isLive && (t.canStop || t.canHalt || t.halting) && (
          <>
            <DropdownMenuItem data-slot="chat-halt" disabled={t.halting} onClick={() => (store as unknown as { haltChat: (id: string) => boolean }).haltChat(t.id)}>
              <SquareIcon />{t.halting ? "Stopping…" : "Stop session"}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
          </>
        )}
        {/* The row's quick actions, for a phone's long press and the keyboard. */}
        {(t.state === "needs-review" || !!t.asks) && <DropdownMenuItem data-slot="chat-go-ask" onClick={() => goRow(t)}><HandIcon />Go to the Ask</DropdownMenuItem>}
        {t.pr && githubOf(t) && <DropdownMenuItem data-slot="chat-open-pr" onClick={() => goRow(t, t.pr!.number)}><FileTextIcon />Open PR #{t.pr.number}</DropdownMenuItem>}
        {t.canStop && <DropdownMenuItem data-slot="chat-stop-turn" onClick={() => store.toggleThreadState(t.id)}><SquareIcon />Stop the turn</DropdownMenuItem>}
        {snap.projects.length > 0 && (
          <DropdownMenuGroup>
            <DropdownMenuLabel>Move to project</DropdownMenuLabel>
            {snap.projects.map((p: { id: string; name: string; icon?: string; color?: string }) => (
              <DropdownMenuItem key={p.id} disabled={t.projectId === p.id} onClick={() => moveChat(t, p.id)}>
                <ProjectIcon icon={p.icon} color={p.color} /><span className="min-w-0 flex-1 truncate">{p.name}</span>{t.projectId === p.id && <CheckIcon />}
              </DropdownMenuItem>
            ))}
            {t.projectId && <DropdownMenuItem onClick={() => moveChat(t, null)}><XIcon />Remove from project</DropdownMenuItem>}
          </DropdownMenuGroup>
        )}
        <DropdownMenuSeparator />
        <DropdownMenuItem onClick={() => setRenaming({ id: t.id, title: t.title })}><PencilIcon />Rename…</DropdownMenuItem>
        <DropdownMenuItem onClick={() => chatAct(t, "pin", !t.pinned)}><PinIcon />{t.pinned ? "Unpin" : "Pin"}</DropdownMenuItem>
        {(store as { canHandOff?: (id?: string) => boolean }).canHandOff?.(t.agentId) && !t.archived && !going && <DropdownMenuItem onClick={() => void handOff(t)}><RadioTowerIcon />Hand off to Remote Control</DropdownMenuItem>}
        {showMachineIcons && !t.archived && !going && move?.moves !== false && <DropdownMenuItem data-slot="chat-carry" onClick={() => setCarried(t)}><ServerIcon />Send to another machine…</DropdownMenuItem>}
        <DropdownMenuItem onClick={() => archiveChat(t, !t.archived)}><ArchiveIcon />{t.archived ? "Unarchive" : "Archive"}</DropdownMenuItem>
        <DropdownMenuItem onClick={() => chatAct(t, "askable", !t.askable, { text: !t.askable ? `${t.title} is open to questions from other chats in its project. It answers them read-only.` : `${t.title} no longer takes questions from other chats.` })}>
          <MessageCircleQuestionIcon />{t.askable ? "Close to questions" : "Open to questions"}
        </DropdownMenuItem>
        {githubOf(t) && <DropdownMenuItem data-slot="chat-pr-wake" onClick={() => chatAct(t, "prWake", t.prWake === false)}>
          <ZapIcon />{t.prWake === false ? "Wake on PR news" : "Don't wake on PR news"}
        </DropdownMenuItem>}
        <DropdownMenuItem variant="destructive" onClick={() => setDeleting(t)}><Trash2Icon />Delete…</DropdownMenuItem>
        {snap.projects.length > 0 && <p className="px-1.5 py-1 text-[11.5px] leading-snug text-muted-foreground">It reads a project's instructions and files from its next message; its folder and files stay where they are.</p>}
      </DropdownMenuContent>
    </DropdownMenu>
  )

  const replyAuthor = () => {
    const st = store.getState()
    const model = st.models.find((m: { id: string }) => m.id === st.modelConfig.modelId)
    const agent = st.agents.find((a: { id: string }) => a.id === st.modelConfig.agentId)
    return `${agent?.name ?? "Agent"} · ${model?.name ?? "Model"}`
  }

  // The agent's slash commands while the box holds only "/name", as the old screen lists them: prefix matches first, then
  // anywhere, 60 at most, the first one marked. Tab, Enter (unless the box is that command already) or a click fills it in;
  // the keys stay in the box (more letters narrow the list), so the rows take no focus.
  const slashFor = /^\/(\S*)$/.exec(draft)?.[1]
  const slashAll = slashFor === undefined ? [] : activeChat?.commands ?? []
  const slashList = [...slashAll.filter((c) => c.name.startsWith(slashFor!)), ...slashAll.filter((c) => !c.name.startsWith(slashFor!) && c.name.includes(slashFor!))].slice(0, 60)
  // ponytail: the # list reads the draft's end, not the caret; a #word typed mid-text gets no list.
  const hashFor = githubRepo ? /(?:^|\s)#(\w*)$/.exec(draft)?.[1] : undefined
  const hashKey = React.useRef<((e: React.KeyboardEvent) => void) | null>(null)
  // The @ list, read from the draft's end as the # list is; a name just picked gets none.
  const names = drafts[activeId]?.names ?? NO_NAMES
  const atWord = isLive ? /(?:^|\s)@([^\s@]*)$/.exec(draft)?.[1] : undefined
  const atFor = atWord !== undefined && names.some((n) => n.title === atWord) ? undefined : atWord
  const inBox = namesIn(draft, names)
  const [prRefs, setPrRefs] = React.useState<{ chat: string; tones: Record<number, string> }>({ chat: "", tones: {} })
  const onPrRefs = React.useCallback((tones: Record<number, string>) => setPrRefs({ chat: activeId, tones }), [activeId])
  const activePrTones = githubRepo && draft.includes("#") && prRefs.chat === activeId ? prRefs.tones : undefined
  const hasPrMarks = !!activePrTones && Object.keys(activePrTones).length > 0
  const boxMarks = inBox.length || hasPrMarks ? markBox(draft, inBox, hasPrMarks ? activePrTones : undefined) : undefined
  const linked = (activeChat?.links ?? []).flatMap((id) => chats.find((c) => c.id === id) ?? [])
  const onSlashKey = (e: React.KeyboardEvent) => {
    const first = slashList[0]
    if (!first || e.shiftKey || e.nativeEvent.isComposing || (e.target as HTMLElement).getAttribute("aria-label") !== "Message composer") return
    if (e.key === "Tab" || (e.key === "Enter" && draft !== `/${first.name}`)) { e.preventDefault(); e.stopPropagation(); setDraft(`/${first.name} `) }
  }
  // Steer, Queue and Interrupt show while a live chat's turn runs and something waits in the box to go.
  const midTurn = isLive && activeChat?.state === "running" && !!activeChat.canStop && !activeChat.stopping && (!!draft.trim() || quotes.length > 0 || files.length > 0)
  // Their keys in the box (MID_TURN), ahead of the box's own Enter: Tab queues, Ctrl or Cmd Enter interrupts. Enter itself is
  // the box's send, which steers while they show (onSubmit). With nothing to send, Tab moves the focus on as anywhere else.
  const midTurnKey = (e: React.KeyboardEvent) => {
    if (!midTurn || e.shiftKey || e.altKey || e.nativeEvent.isComposing || e.target !== composerBox()) return
    const mod = e.ctrlKey || e.metaKey
    if (e.key === "Tab" && !mod) { e.preventDefault(); e.stopPropagation(); handleSend(draft) }
    else if (e.key === "Enter" && mod) { e.preventDefault(); e.stopPropagation(); handleSend(draft, "now") }
  }
  // The agent's guess at the next message, grey in the empty box: Tab (on a phone, a tap on its line above the box) puts it
  // in the box and never sends it, since a guess can be an approval. Esc drops it.
  const guess = activeChat?.guess && !draft && !files.length && !quotes.length && !chips.length && !activeChat.canStop && !activeChat.handedOff && !awayLine ? activeChat.guess : null
  const tapGuess = isPhone || touchRef.current
  const takeGuess = () => {
    if (!guess) return
    flushSync(() => setDraft(guess))
    const ta = composerBox(); ta?.focus(); ta?.setSelectionRange(guess.length, guess.length) // in the tap itself: iOS opens the keyboard for nothing later
  }
  const guessKey = (e: React.KeyboardEvent) => {
    if (!guess || (e.key !== "Tab" && e.key !== "Escape") || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || e.target !== composerBox()) return
    e.preventDefault(); e.stopPropagation()
    if (e.key === "Tab") takeGuess(); else (store as unknown as { dropGuess: (id: string) => void }).dropGuess(activeId)
  }
  // Up in an empty box (or on a prompt it brought back) brings back your earlier prompts, Down the later ones: Up only with
  // the caret at the very start and Down at the very end, so the caret still moves through a long prompt. Typing ends it.
  const recall = React.useRef<{ chat: string; ev: { text: string } } | null>(null)
  const recallKey = (e: React.KeyboardEvent) => {
    const ta = composerBox(), sent = activeChat?.prompts ?? [], up = e.key === "ArrowUp"
    if (!activeChat || !ta || e.target !== ta || (e.key !== "ArrowUp" && e.key !== "ArrowDown") || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || e.nativeEvent.isComposing || ta.selectionStart !== ta.selectionEnd) return
    const r = recall.current, at = recalled(sent, draft, r?.chat === activeChat.id ? r.ev : null), to = at + (up ? -1 : 1)
    if (at < 0 || to < 0 || (up ? ta.selectionStart !== 0 : at >= sent.length || ta.selectionStart !== ta.value.length)) return
    e.preventDefault(); e.stopPropagation()
    recall.current = to < sent.length ? { chat: activeChat.id, ev: sent[to] } : null
    const text = sent[to]?.text ?? "", c = up ? 0 : text.length
    // Drawn now and the caret placed now: placed a frame later, a key pressed inside that frame (End, Up again) lands
    // on the caret the draw left and is then undone.
    flushSync(() => setDraft(text))
    composerBox()?.setSelectionRange(c, c)
  }
  // Esc in the box stops a running turn. Pressed with nobody acting in this window lately (a key sent from elsewhere), it
  // first asks for a second press. With the slash list showing, Esc is left to it.
  const acted = React.useRef<ReturnType<typeof stamp> | null>(null)
  React.useEffect(() => {
    const on = (e: Event) => { if ((e as KeyboardEvent).key !== "Escape") acted.current = stamp() }
    window.addEventListener("keydown", on, true); window.addEventListener("pointerdown", on, true)
    return () => { window.removeEventListener("keydown", on, true); window.removeEventListener("pointerdown", on, true) }
  }, [])
  const escKey = (e: React.KeyboardEvent) => {
    if (e.key !== "Escape" || e.shiftKey || e.altKey || e.ctrlKey || e.metaKey || !activeChat || e.target !== composerBox()) return
    if (!(isLive ? activeChat.canStop && !activeChat.stopping : activeChat.state === "running")) return
    const does = escapeDoes(e.nativeEvent, { popup: slashList.length > 0 || !!hashKey.current, idle: msSince(acted.current) })
    if (does === "pass") return
    e.preventDefault(); e.stopPropagation()
    if (does === "stop") { setAttachSay((s) => (s === ESC_AGAIN || s === STOP_AGAIN ? null : s)); store.toggleThreadState(activeChat.id, "escape-key"); return }
    acted.current = stamp(); setAttachSay(ESC_AGAIN) // this press is the act, so a second one stops
  }
  // The turn the hint was about is over.
  const stoppable = !!activeChat && (isLive ? !!activeChat.canStop : activeChat.state === "running")
  React.useEffect(() => { if (!stoppable) setAttachSay((s) => (s === ESC_AGAIN || s === STOP_AGAIN ? null : s)) }, [stoppable])
  // The composer's Stop: a tap just after this window sent was meant for Send (STOP_GUARD).
  const guarded = (stop: () => void) => () => {
    if (msSince(sentAt.current) < STOP_GUARD) { setAttachSay(STOP_AGAIN); return }
    setAttachSay((s) => (s === STOP_AGAIN || s === ESC_AGAIN ? null : s)); stop()
  }
  const onBoxKeyCapture = (e: React.KeyboardEvent) => {
    if (e.target === composerBox()) hashKey.current?.(e)
    if (!e.isPropagationStopped()) onSlashKey(e)
    for (const f of [midTurnKey, guessKey, escKey, recallKey]) if (!e.isPropagationStopped()) f(e)
    // A touch screen's return adds a new line; its Send button sends. Stopped here, the box's own Enter-sends never sees it
    // and the key does what a text box does. Before this it sent unless the keyboard was mid-word (a suggestion showing:
    // keyCode 229, which the box leaves alone), so it sent only sometimes. A mouse screen keeps Enter sends.
    if (!e.isPropagationStopped() && e.key === "Enter" && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey && e.target === composerBox()
      && touchScreen()) e.stopPropagation()
  }
  // Send with no chat open: its words, and the chat made for them once there is one.
  const [firstSend, setFirstSend] = React.useState<{ words: string; chat: string | null } | null>(null)
  // how: Steer (Enter, the send mark, its button) or Interrupt; none queues it (Tab, Queue) or, with no turn running, sends it.
  const handleSend = (text: string, how?: "steer" | "now") => {
    const trimmed = text.trim()
    if (!trimmed && !quotes.length && !(isLive && files.length)) return
    if (!activeChat) {
      // While the list loads the words stay in the box, for the chat that opens.
      if (!isLive || pane || !liveReady) return
      if (liveAway) return setAttachSay(NEW_AWAY)
      if (overCap([], trimmed)) return setAttachSay(`Not sent: it is over the ${MAX_TEXT.toLocaleString()} characters one message can hold.`)
      const wait = { words: trimmed, chat: null }
      setAttachSay(null); setFirstSend(wait)
      void (store.addChat({ projectId: pickedProject(), join: true } as Parameters<typeof store.addChat>[0]) as unknown as Promise<string | null>).then((chat) => {
        setFirstSend((now) => (now !== wait ? now : chat ? { ...wait, chat } : null)) // Send pressed again since: that one waits
        if (!chat) setAttachSay("Not sent: the chat was not started. Press Send to try again.")
      })
      return
    }
    // A slash command the agent (or P9: /goal) answers goes alone, its quotes left in the box, as the old screen sends it.
    const cmd = /^\/(\S+)/.exec(trimmed)?.[1], bare = !!cmd && (cmd === "goal" || !!activeChat.commands?.some((c) => c.name === cmd))
    const going = bare ? [] : quotes
    if (going.length && overCap(going, trimmed))
      return setAttachSay(`Not sent: with its quotes it is over the ${MAX_TEXT.toLocaleString()} characters one message can hold.`)
    const body = quoted(going, trimmed)
    if (isLive && addingRef.current.has(activeChat.id)) return setAttachSay("Still adding a file or folder. Send again in a moment.")
    // A live chat's send answers with a promise (truthy: the box clears); its own daemon event draws it.
    const linking = namesIn(trimmed, names)
    const sent = store.sendMessage(activeChat.id, body, "user", { attached: chips.length ? [...chips] : undefined, ...(isLive && { files: [...files] }), ...(isLive && (going.length || linking.length) && { keep: { ...(going.length && { typed: trimmed, quotes: going }), ...(linking.length && { names: linking }) } }), ...(how && { when: how }), links: linking.map((n) => n.id), typed: typedOf(drafts[activeId]?.mine, text, body), ...(isPhone && { phone: true }) })
    if (!sent) return false
    followRef.current = true // the reader's own message: the thread follows it down, as on the old screen
    sentAt.current = stamp()
    // A live send's files go with it (a refusal hands them back with the text); the fake store's chips are its own.
    setAttachSay(null)
    // The hand-backs waiting come in now, as many as fit together; the rest wait for the next send.
    patchDraft((d) => promote({ text: "", chips: [], files: [], quotes: bare ? d.quotes : [], waiting: d.waiting }))
    if (isLive) return true // a refusal comes back through onPutBack

    store.sendMessage(
      activeChat.id,
      "Recorded in the in-memory fake controller. In the P9 app, the agent answers here.",
      "assistant",
      { author: replyAuthor() }
    )
  }

  // Send with no chat open: the words wait in the box for the chat being made (one New chat already had out, too), which
  // takes the box (onReplaced), and go once it is open and read. They leave the box only when the send was taken. What was
  // typed after them stays; words changed meanwhile are not sent, nor is anything once another chat was opened.
  React.useEffect(() => {
    if (!firstSend?.chat) return
    if (store.getState().activeChatId !== firstSend.chat) return setFirstSend(null)
    if (activeChat?.id !== firstSend.chat || drafts[""]?.text) return
    const typed = draft.trimStart()
    if (!typed.startsWith(firstSend.words)) return setFirstSend(null)
    if (handleSend(firstSend.words) !== true) return
    setFirstSend(null)
    const rest = typed.slice(firstSend.words.length).trimStart()
    if (rest) setDraft(rest)
  })
  React.useEffect(() => {
    if (!firstSend?.chat) return
    const t = setTimeout(() => { setFirstSend(null); setAttachSay("Not sent: the new chat did not open in time. Press Send to try again.") }, 20000)
    return () => clearTimeout(t)
  }, [firstSend])

  // The newest chat other than not, as the old toggleSplit's: archived ones left out, the pinned ones (listed first) last.
  const newestBut = (not: string) => { const o = chats.filter((c) => !c.archived && c.id !== not); return (o.find((c) => !c.pinned) ?? o[0])?.id ?? null }
  // A chat put in the left (the open chat) or right pane. One already in the other pane swaps the two, so a chat is never
  // in both; split view with nothing to put on the left stays off.
  const openIn = (side: "left" | "right", id: string) => {
    const right = splitShown ? split.id : null
    if (side === "left") {
      if (id === right) setSplit({ on: true, id: activeId })
      return handleSelectThread(id)
    }
    if (id === activeId) {
      const left = right ?? (split.id && split.id !== id && chats.some((c) => c.id === split.id) ? split.id : newestBut(id))
      if (!left) return
      handleSelectThread(left)
    }
    setSplit({ on: true, id })
    setPage(null); setProjectPage(null); store.setFocus("chat")
  }
  const openInRef = React.useRef(openIn)
  openInRef.current = openIn
  const toggleSplit = splitRef.current = () => {
    if (splitShown) return setSplit({ ...split, on: false })
    const id = split.id && split.id !== activeId && chats.some((c) => c.id === split.id && !c.archived) ? split.id : newestBut(activeId)
    if (id) openIn("right", id)
  }
  // The right pane's store; a chat it opens (a worker's link, a drop on it) replaces its chat, through openIn.
  const splitStore = React.useMemo(() => (!pane && split.on && split.id ? (store as Store & { view: (id: string, pick: (c: string) => void) => Store }).view(split.id, (c: string) => openInRef.current("right", c)) : null), [store, pane, split.on, split.id])
  // A chat dragged from the sidebar (sidebar-nav's CHAT_DRAG) and dropped on a pane opens there.
  const chatDrop = {
    onDragOver: (e: React.DragEvent) => { if (!isPhone && e.dataTransfer?.types?.includes(CHAT_DRAG)) { e.preventDefault(); e.dataTransfer.dropEffect = "move" } },
    onDrop: (e: React.DragEvent) => {
      const id = e.dataTransfer?.getData(CHAT_DRAG)
      if (!id) return false
      e.preventDefault()
      if (pane) store.selectChat(id); else openIn("left", id)
      return true
    },
  }
  const handleSelectThread = (id: string) => {
    if (!pane && splitShown && id === split.id && id !== activeId) setSplit({ on: true, id: activeId }) // the right pane's chat, clicked: the two swap
    store.selectChat(id)
    setPage(null)
    setProjectPage(null)
    setMobileDrawer(null)
    showChat()
  }
  // A project's page from the picker, the command list or the Library, with no chat of it open; over its sprint's page too.
  const openProjectPage = (id: string) => { store.setFocus("chat"); setPage(null); setSprintOpen(null); setProjectPage(id); setMobileDrawer(null) }
  const newChatFor = async (projectId: string | null) => {
    store.setFocus("chat"); setPage(null); setProjectPage(null)
    return (await (store.addChat(projectId ? { projectId } : {}) as unknown as Promise<string | null> | string | null)) || null
  }
  // A macro run from the Library: its chat opens, and once that chat has read its macros the macro runs there as its card's
  // Run does, with the same questions. Another chat opened first drops it.
  const [macroWait, setMacroWait] = React.useState<{ chat: string; macro: { id: string; name: string } } | null>(null)
  const runMacroIn = async (project: string, macro: { id: string; name: string }, chat: string | null) => {
    if (chat) handleSelectThread(chat)
    const id = chat ?? (await newChatFor(project)) // not made: the chat screen says why, as for New chat
    if (id) setMacroWait({ chat: id, macro })
  }
  React.useEffect(() => {
    if (!macroWait) return
    if (store.getState().activeChatId !== macroWait.chat || store.toggleMacro(macroWait.macro.id, "run")) setMacroWait(null)
  }, [macroWait, snap, store])
  React.useEffect(() => {
    if (!macroWait) return
    const t = setTimeout(() => { setMacroWait(null); setRowNote({ text: `${macroWait.macro.name} did not run: this chat did not open in time. Run it from the chat's Macros card.` }) }, 20000)
    return () => clearTimeout(t)
  }, [macroWait])
  // An idea goes in a chat's box, after what is there, and that chat is counted with it. counted: which idea each was
  // counted for, as an empty chat started again under another id takes its count along (onReplaced).
  const sendIdea: import("./library-rows").Lib["sendIdea"] = async (m, project, { store: st }, to, text) => {
    if (to && !(store.selectChat(to) as unknown as boolean)) return setRowNote({ text: "That chat could not be opened. The idea is still in your list." })
    if (to) { store.setFocus("chat"); handleSelectThread(to) }
    const chat = to ?? (await newChatFor(project)) // not made: the chat screen says why, as for New chat
    if (!chat) return
    addText(text, chat); typeIn(composerBox)
    if (!m.sent || !st) return // its P9 is too old to count
    counted.current.set(chat, [...(counted.current.get(chat) ?? []), { st, line: m.id }])
    const r = await st.memoryLines({ line: m.id, chat, title: chats.find((c) => c.id === chat)?.title ?? "New chat" }).catch(() => null)
    if (r?.status !== 200) setRowNote({ text: "The idea is in the box, but this chat could not be counted with it." })
    setSchedStamp((n) => n + 1)
  }
  // What the Library, a project's page and Settings read and open. Undefined in sample data, which keeps none of it.
  const lib: import("./library-rows").Lib | undefined = !isLive || pane || !(page === "library" || projectPage || settingsUp) ? undefined : {
    machines: (store as any).machineStores?.() ?? [{ id: null, name: "This computer", local: true, store, down: liveOffline, lost: liveLost }],
    projects: (snap.projects as { id: string; name: string; archived?: boolean }[]).filter((p) => !p.archived), archived: archivedProjects,
    chats: chats as any, chatsIn: liveReady && chatsIn !== false, skills: skillsApi, stamp: schedStamp, bump: () => setSchedStamp((n) => n + 1),
    openProject: openProjectPage, openChat: (id) => { setSettingsOpen(false); setSettingsAt(null); store.setFocus("chat"); handleSelectThread(id) },
    newChat: (id) => void newChatFor(id), startChat: (id, text) => void newChatFor(id).then((chat) => { if (chat) { addText(text, chat); typeIn(composerBox) } }), sendIdea, newProject: () => { projectFor.current = null; setNewProject(true) }, archive: (p) => void archiveProject(p, true),
    macroForm: setMacroEdit, schedForm: (id, editing) => setSched({ id, start: "", editing }), runMacro: (p, m, chat) => void runMacroIn(p, m, chat),
  }
  // Bento's Omakase: a New chat on that agent (the saved New chats defaults), its prompt sent as the chat box
  // sends one. Not made or not sent: the board offers the prompt to copy (and the chat to paste it in, if there is one).
  const startBoardChat = async ({ text, ...ask }: { agent: string; title: string; text: string; mode?: string }) => {
    const chat = await (store.addChat({ ...ask, quiet: true }) as unknown as Promise<string | null>)
    if (!chat) return { how: "copy" as const }
    const sent = store.sendMessage(chat, text) as unknown as Promise<string | null> | null
    return sent && !(await sent) ? { how: "sent" as const, chat } : { how: "copy" as const, chat }
  }
  const handleAttachChip = (label: string) => {
    setChips((prev) => (prev.includes(label) ? prev : [...prev, label]))
  }

  // Where New chat starts: the picked project; for All projects none when live (as the old New button), else the first.
  const picked = snap.projects.find((p: { id: string }) => p.id === snap.selectedProjectId)
  const newChatIn: { id: string; name: string } | undefined = picked ?? (isLive ? undefined : snap.projects[0])
  // The status bar's line: under the window on a desktop, at the foot of the Chats drawer on a phone.
  const statusLine = (
    <>
      <span data-slot="chat-feed">{!isLive ? "Sample data" : liveLost ? "Chat offline" : liveSlow ? "Reconnecting…" : liveReady ? "Chat live" : "Connecting…"}</span>
      <span data-slot="run-count">{chats.filter((c) => c.running ?? c.state === "running").length} running</span>
      <span className="flex-1" />
      {daemon && <span data-slot="daemon-status" title={daemon.title} className="truncate">{daemon.text}</span>}
      {daemon?.remote && (
        <Button type="button" variant="ghost" size="xs" disabled={leaving} onClick={disconnect}
          title={(noLocal() ? "Turns P9 off on " : "Back to this computer, and turns P9 off on ") + daemon.remote + (daemon.background ? "." : " until you connect again or it restarts.")}>Disconnect</Button>
      )}
    </>
  )
  const renderSidebarContent = () => (
    <div
      ref={(el) => { if (el) sidebarElRef.current = el }} // the drawer's copy, still fading out, must not clear the wide one's
      data-slot="next-sidebar-surface"
      className="flex h-full min-h-0 flex-col gap-3 rounded-[20px] border border-border bg-panel p-3 shadow-[0_12px_32px_rgba(0,0,0,0.6)]"
    >
      {listShown && <SpaceArt />}
      <div className="flex items-center gap-1.5">
      <div className="min-w-0 flex-1">
      <Button
        type="button"
        variant="default"
        size="sm"
        disabled={liveAway}
        title={liveAway ? NEW_AWAY : undefined}
        onClick={() => {
          // Live: the daemon makes it, in the picked project (none for All projects, as the old New button).
          if (isLive) store.addChat({ projectId: pickedProject() })
          else
            store.addChat({
              title: "New chat",
              projectId: newChatIn?.id ?? "proj-p9",
              projectName: newChatIn?.name ?? "P9 · Event Horizon",
            })
          setPage(null)
          setMobileDrawer(null)
          showChat()
        }}
        className="h-9 w-full justify-center gap-1.5 rounded-xl bg-primary text-[13px] font-medium text-primary-foreground hover:bg-primary/90"
      >
        <PlusIcon className="size-4 shrink-0" />
        {/* It says where the chat starts, so a picked project is one obvious tap away (the phone's drawer most of all). */}
        <span className="min-w-0 truncate">{newChatIn ? `New chat in ${newChatIn.name}` : "New chat"}</span>
      </Button>
      </div>
      {/* The front chat (CAPCOM-PLAN phases 3 and 8): a chat that starts, briefs and finishes worker chats in any project. Chosen
          only here, at its start; shown while its switch is on (Settings > Chat Focus), and while one is open it opens that one. */}
      {isLive && front?.on && (
        <Button type="button" variant="ghost" size="icon" data-slot="front-button" data-open={front.open ? "true" : undefined}
          aria-label={front.open ? "Open " + front.name : "New " + front.name + " chat"} title={front.open ? "Open " + front.name : "New " + front.name + " chat"} disabled={liveAway && !front.open}
          className="size-9 shrink-0 rounded-xl"
          onClick={() => {
            if (front.open) store.selectChat(front.open)
            else store.addChat({ projectId: pickedProject(), title: front.name, front: true } as Parameters<typeof store.addChat>[0])
            setPage(null); setMobileDrawer(null); showChat()
          }}>
          <HeadsetIcon className="size-4" />
        </Button>
      )}
      {/* Live: the list and the open chat read again, for a window (a phone back from sleep) that looks out of date. */}
      {isLive && (
        <Button type="button" variant="ghost" size="icon" aria-label="Reload chats" title="Reload chats"
          className="size-9 shrink-0 rounded-xl" onClick={() => (store as { reload?: () => unknown }).reload?.()}>
          <RefreshCwIcon className="size-4" />
        </Button>
      )}
      </div>

      <ProjectSwitcher
        value={snap.selectedProjectId}
        projects={snap.projects.map((p: { id: string; name: string; icon?: string; color?: string }) => (p.icon || p.color ? { id: p.id, name: p.name, icon: <ProjectIcon icon={p.icon} color={p.color} className="size-3.5 text-ring" /> } : p))}
        onValueChange={(id) => store.setSelectedProject(id)}
        onOpenPage={isLive ? openProjectPage : undefined}
        onAddProject={
          isLive
            ? () => { setMobileDrawer(null); setNewProject(true) }
            : () => {
                const created = store.addProject({ name: `Project ${snap.projects.length + 1}` })
                store.setSelectedProject(created.id)
              }
        }
      />

      {/* Live: P9 not reached says so here too, where a phone with the list open looks; before the first list, a loader. */}
      {liveError && <div data-slot="sidebar-live-status" role="alert" className="px-1 text-xs text-muted-foreground">{liveError}</div>}
      {!listShown ? !liveError && (
        <div data-slot="sidebar-loading" role="status" className="mb-auto flex items-center gap-2 px-1 text-xs text-muted-foreground">
          <Loader2Icon className="size-4 animate-spin" aria-hidden="true" />Loading chats…
        </div>
      ) : (
      <div onContextMenu={isLive ? rowRightClick : undefined} className="flex min-h-0 flex-1 flex-col">
      <SidebarNav
        activeId={activeChat?.id ?? ""}
        threads={threads}
        archivedThreads={archivedThreads}
        onSelect={handleSelectThread}
        menu={isLive ? (t) => rowExtras(t as ChatThread) : undefined}
        onPr={isLive ? (t) => githubOf(t as ChatThread) ? goRow(t as ChatThread, t.pr!.number) : handleSelectThread(t.id) : undefined}
        drag={!isPhone && isDesktop}
      />
      </div>
      )}
      {/* Archived projects (the old screen's Archived page): only while there is one; Unarchive puts it back. */}
      {isLive && archivedProjects.length > 0 && (
        <Collapsible data-slot="sidebar-archived-projects" className="border-t border-border pt-2">
          <CollapsibleTrigger render={<Button type="button" variant="ghost" size="xs" className="group/ap h-7 w-full justify-between rounded-lg px-1.5 text-[12px] text-muted-foreground hover:bg-accent/50 hover:text-foreground" />}>
            <span className="flex items-center gap-1.5"><ChevronRightIcon className="size-3.5 group-data-[panel-open]/ap:rotate-90" />Archived projects</span>
            <span className="tabular-nums">{archivedProjects.length}</span>
          </CollapsibleTrigger>
          <CollapsibleContent className="mt-1 flex flex-col gap-0.5">
            {archivedProjects.map((p) => (
              <div key={p.id} data-slot="archived-project" className="flex items-center gap-2 px-1.5 text-[12.5px]">
                <ProjectIcon icon={p.icon} color={p.color} className="size-3.5 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">{p.name}</span>
                <Button type="button" variant="ghost" size="xs" onClick={() => void archiveProject(p, false)}><ArchiveRestoreIcon />Unarchive</Button>
              </div>
            ))}
          </CollapsibleContent>
        </Collapsible>
      )}

      {/* A phone's drawer foot: Usage, the Library and Terminal are its bottom tabs, and it has no room to split. */}
      {isPhone ? (
        <div data-slot="sidebar-footer" className="flex shrink-0 flex-wrap items-center gap-1 border-t border-border pt-2.5">
          <Button type="button" variant="ghost" size="sm" data-slot="sidebar-footer-settings" aria-pressed={settingsOpen}
            onClick={() => { setSettingsOpen(true); setMobileDrawer(null) }} className="text-muted-foreground">
            <SettingsIcon />Settings
          </Button>
          <Button variant="ghost" size="sm" data-slot="sidebar-footer-github" onClick={() => { setPage("github"); showChat(); setMobileDrawer(null) }} className="text-muted-foreground">GitHub</Button>
          <React.Suspense fallback={null}><PhoneUpdates fallback={update} aria-pressed={updatesOpen} onClick={() => setUpdatesOpen(!updatesOpen)} /></React.Suspense>
        </div>
      ) : <SidebarFooter
        update={update}
        active={settingsOpen ? "settings" : page && page !== "files" && page !== "bento" ? page : termHere && term[termFocus(snap.focus)] ? "terminal" : splitShown ? "split" : null}
        onAction={(action) => {
          if (action === "settings") setSettingsOpen(true)
          else if (action === "updates") setUpdatesOpen(!updatesOpen)
          else if (action === "split") toggleSplit()
          else if (action === "terminal" && termHere) toggleTerm()
          else { setPage((cur) => (cur === action ? null : action)); if (page !== action) showChat() }
          // The Updates arrow stays in the page (the narrow window's drawer stays open) so the popover sits on it.
          action === "updates" || setMobileDrawer(null)
        }}
      />}
      {isPhone && <div data-slot="status-bar" className="next-status px-1">{statusLine}</div>}
    </div>
  )

  const renderFileNodes = (nodes: FileNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      const fq = fileQuery.trim().toLowerCase()
      if (node.kind === "folder") {
        const children = node.children ?? []
        const open = fq ? true : Boolean(openFolders[node.id])
        const renderedChildren = renderFileNodes(children, depth + 1)
        return (
          <div key={node.id} className="flex flex-col">
            <PanelRow
              onClick={() => setOpenFolders((prev) => ({ ...prev, [node.id]: !prev[node.id] }))}
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
              className="gap-1.5 py-1 text-[12.5px]"
            >
              {open ? (
                <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <FolderIcon className="size-3.5 shrink-0 text-ring/80" />
              <span className="truncate">{node.name}</span>
            </PanelRow>
            {open && renderedChildren}
          </div>
        )
      }
      if (fq && !node.name.toLowerCase().includes(fq) && !node.id.toLowerCase().includes(fq)) {
        return null
      }
      return (
        <PanelRow
          key={node.id}
          onClick={() => handleAttachChip(node.name)}
          style={{ paddingLeft: `${depth * 12 + 24}px` }}
          className="gap-2 py-1 text-[12.5px]"
        >
          <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          {node.size && <span className="text-[11px] text-muted-foreground tabular-nums">{node.size}</span>}
        </PanelRow>
      )
    })

  const renderRightStack = (floating = false) => {
    const workspaceProjectId: string =
      activeChat?.projectId ?? (snap.selectedProjectId !== "all" ? snap.selectedProjectId : "proj-p9")
    // A live chat's own folder (live-card.mjs); the preview's seeded project otherwise.
    const workspaceInfo: WorkspaceInfo =
      (snap as { workspace?: WorkspaceInfo }).workspace ?? (snap.workspaces as Record<string, WorkspaceInfo>)[workspaceProjectId] ?? {
        folder: "~/workspace",
        hasGit: false,
        branch: null,
        status: "No git repository",
        scripts: [],
      }
    const wrapClass = cn("pointer-events-auto relative", floating && "next-fade-edge-l")
    const panelClass = floating
      ? "rounded-[20px] border border-glass-rim bg-panel/90 backdrop-blur-md shadow-[0_12px_32px_rgba(0,0,0,0.65)]"
      : "rounded-[20px] border border-glass-rim bg-panel shadow-[0_12px_32px_rgba(0,0,0,0.6)]"
    const live = "live" in snap
    const on = (id: CardSection) => cardHidden.includes(id) === offAtFirst(id) && !(isPhone && PHONE_OFF.includes(id))
    // A part switched off still shows while it is in use (a running macro, an unanswered Ask), until that ends. A list
    // switched off keeps only its rows in use (rowsOf): one busy worker of thirty does not bring the other 29 back.
    const shows = (id: CardSection, inUse: boolean) => on(id) || (inUse && !(isPhone && PHONE_OFF.includes(id)))
    const rowsOf = <T,>(id: CardSection, all: T[], inUse: (row: T) => boolean) => all.filter((r) => shows(id, inUse(r)))
    // The chats this one started, under it in the list: the card's Workers.
    const allWorkers = snap.chats.filter((c: ChatThread) => c.parentId && c.parentId === snap.activeChatId && !c.archived)
    const workers = rowsOf("workers", allWorkers, (c: ChatThread) => c.state === "running" || c.state === "needs-review" || !!c.asks)
    const askOpen = openAsks.filter((a) => a.state === "open").length
    const asksShown = shows("asks", askOpen > 0)
    const macroRows = rowsOf("macros", snap.macros as MacroItem[], (m) => !!m.running)
    const macrosShown = on("macros") || macroRows.length > 0
    const showUsage = on("usage") || on("context")
    const noteStamp = (snap as { noteStamp?: number }).noteStamp ?? 0
    const noteCall = (chatId: string) => (args: { text?: string; rev?: number }) => (store as unknown as { quickNote: (id: string, a: typeof args) => Promise<unknown> }).quickNote(chatId, args)
    const repoSet = typeof activeChat?.repo === "string"
    const github = (snap.projects as { id: string; github?: { repo: string } }[]).find((p) => p.id === activeChat?.projectId)?.github
    const pickRepo = (clear?: boolean) => void (store as { pickRepo?: (id: string, clear?: boolean) => Promise<void> }).pickRepo?.(snap.activeChatId!, clear)
    // One checklist, opened by right-clicking the card or by the button in its header (keyboard users).
    const cardChecklist = (M: {
      Group: React.ElementType
      Label: React.ElementType
      CheckboxItem: React.ElementType
      Separator: React.ElementType
      Item: React.ElementType
    }) => (
      <>
        <M.Group>
          <M.Label>Show in this card</M.Label>
          {CARD_SECTIONS.filter((c) => !(isPhone && PHONE_OFF.includes(c.id))).map((c) => (
            <M.CheckboxItem
              key={c.id}
              checked={on(c.id)}
              closeOnClick={false}
              onCheckedChange={(v: boolean) => setCardSection(c.id, v)}
              className="text-[12.5px]"
            >
              {c.label}
              {c.id === "note" && live && snap.activeChatId && <React.Suspense fallback={null}><NoteDot chatId={snap.activeChatId} stamp={noteStamp} call={noteCall(snap.activeChatId)} /></React.Suspense>}
            </M.CheckboxItem>
          ))}
        </M.Group>
        <M.Separator />
        <M.Item onClick={() => setCardHidden([])} className="text-[12.5px]">
          Reset to default
        </M.Item>
        {isLive && snap.activeChatId && github && (
          <>
            <M.Separator />
            <M.Item onClick={() => setProjectPage(activeChat!.projectId)} className="text-xs">
              GitHub repository: {github.repo}
            </M.Item>
          </>
        )}
        {isLive && snap.activeChatId && !github && (
          <>
            <M.Separator />
            <M.Item onClick={() => pickRepo()} className="text-xs">
              {repoSet ? `Git repository: ${activeChat!.repo || "Workspace"}. Change…` : "Different git repository folder…"}
            </M.Item>
            {repoSet && (
              <M.Item onClick={() => pickRepo(true)} className="text-xs">
                Use the chat's folder for git
              </M.Item>
            )}
          </>
        )}
      </>
    )

    return (
      <div ref={holdPlace} data-slot="right-panel-stack" className="flex flex-col gap-3">
        {/* First, so a page is read whole at the top of the stack, not under the cards. */}
        {preview && (
          <div className={wrapClass}>
            <React.Suspense fallback={null}><PreviewPanel key={preview.n} at={preview} onClose={() => setPreview(null)} className={panelClass} /></React.Suspense>
          </div>
        )}
        {showWorkspace && (
          <ContextMenu>
            {/* select-text: the card's text (a branch name) stays selectable inside the right-click area. */}
            <ContextMenuTrigger className={cn(wrapClass, "select-text")} render={<div />}>
              <WorkspacePanel
                serverLabel={!live ? snap.servers.find((s: { id: string; label: string }) => s.id === snap.serverId)?.label ?? ""
                  : machine ? machineLine(machine) : document.querySelector<HTMLMetaElement>('meta[name="p9-host"]')?.content || "This computer"}
                serverOnline={!live ? snap.servers.find((s: { id: string; status: string }) => s.id === snap.serverId)?.status !== "offline" : !machine?.host || machine.connected !== false}
                server={live && machine && (
                  <React.Suspense fallback={<span className="truncate font-medium">{machineLine(machine)}</span>}>
                    <ServerMenu line={machineLine(machine)} machine={machine} reread={readMachine}
                      addMachine={() => { setSettingsAt({ page: "Remote Connect", id: "remote-add" }); setSettingsOpen(true) }} />
                  </React.Suspense>
                )}
                workspace={workspaceInfo}
                // Project scripts are the Macros below, so the card never shows its own scripts list.
                hidden={["scripts", ...(["machine", "dev", "tasks", "git"] as const).filter((id) => !shows(id, id === "tasks" && snap.tasks.some((t: { status: string }) => t.status === "running")))] as WorkspaceSection[]}
                // A phone has no side panel for Files: its Files tab.
                onOpenFolder={isPhone ? () => { closeCards(); setPage("files") } : () => { if (!isLive || !openSide(treeTab() as SideTab)) setShowFiles((v) => !v) }}
                // A live chat's git actions; the preview's fake rows have none.
                git={gitActions({ ask: gitAsk, asked: () => setGitAsk(null),
                  trees: { chats, openChat: (id) => { store.selectChat(id); setPage(null); setProjectPage(null) } } })}
                tasks={snap.tasks}
                // No agent takes a stop for one background task; the side bar's Stop session ends them on a live chat.
                onStopTask={live ? undefined : (id) => store.stopTask(id)}
                onOpenDev={() => void openChatInDev()}
                onToggleScript={(id) => store.toggleWorkspaceScript(workspaceProjectId, id)}
                onAddScript={() =>
                  store.addWorkspaceScript(workspaceProjectId, {
                    name: `Script ${workspaceInfo.scripts.length + 1}`,
                    command: "pnpm check",
                  })
                }
                onInitGit={live ? undefined : () => store.initWorkspaceGit(workspaceProjectId)}
                actions={
                  <DropdownMenu>
                    <DropdownMenuTrigger
                      render={
                        <Button
                          variant="ghost"
                          size="icon-xs"
                          aria-label="Show in this card"
                          className="text-muted-foreground hover:text-foreground"
                        />
                      }
                    >
                      <SlidersHorizontalIcon className="size-3.5" />
                    </DropdownMenuTrigger>
                    <DropdownMenuContent data-slot="card-sections-menu" align="end" className="w-56">
                      {cardChecklist({ Group: DropdownMenuGroup, Label: DropdownMenuLabel, CheckboxItem: DropdownMenuCheckboxItem, Separator: DropdownMenuSeparator, Item: DropdownMenuItem })}
                    </DropdownMenuContent>
                  </DropdownMenu>
                }
                className={panelClass}
              >
                {(workers.length > 0 || (live && !!activeChat?.sprintClosed && !activeChat.archived)) && <React.Suspense fallback={null}><WorkersSection className="border-t border-border pt-3" workers={workers}
                  // Waiting on you (the old card's sp-asks): the workers' open asks, oldest first; a row goes to the ask in this chat.
                  asks={workers.length ? (activeChat?.messages ?? []).filter((m: ChatMessage) => m.ask?.from && !m.ask.chosen && !m.ask.sending)
                    .sort((a: ChatMessage, b: ChatMessage) => (a.ask!.at ?? Infinity) - (b.ask!.at ?? Infinity))
                    .map((m: ChatMessage) => ({ id: m.id, kind: m.ask!.options ? "Approval" : "Question", text: `${m.ask!.from}: ${m.ask!.question}`, at: m.ask!.at })) : []}
                  onAsk={(id) => document.querySelector(`[data-msg="${CSS.escape(id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })}
                  onOpen={(id) => { store.selectChat(id); setProjectPage(null) }}
                  onClear={live ? (id) => { const t = workers.find((w: ChatThread) => w.id === id); if (t) archiveChat(t, true) } : undefined}
                  // With Workers hidden the list is empty, not done: no Clear this chat then.
                  closed={(on("workers") || workers.length > 0) && live && !!activeChat?.sprintClosed && !activeChat.archived}
                  onClearAll={live && activeChat ? (ids, self) => void clearWorkers(activeChat.id, ids.map((id) => workers.find((w: ChatThread) => w.id === id)).filter(Boolean) as ChatThread[], self ? activeChat : null) : undefined}
                  onSprintView={live && activeChat?.projectId ? () => { const pid = activeChat.projectId as string; sprintWith.current = pid; setProjectPage(pid); setSprintOpen({ lead: activeChat.id, prep: false }) } : undefined} /></React.Suspense>}
                {live && shows("goal", !!snap.goal) && typeof snap.goal === "string" && snap.activeChatId && (chatId => <React.Suspense fallback={null}><GoalLine key={chatId} chatId={chatId} className="border-t border-border pt-3" goal={snap.goal}
                  // key: each chat its own box, so a draft never moves to another chat; the save names the chat it was typed in.
                  onSave={(t) => (store as unknown as { saveGoal: (id: string, t: string) => Promise<boolean> }).saveGoal(chatId, t)} /></React.Suspense>)(snap.activeChatId as string)}
                {live && on("note") && snap.activeChatId && (chatId => <React.Suspense fallback={null}><QuickNote key={chatId} chatId={chatId} className="border-t border-border pt-3" phone={isPhone}
                  stamp={noteStamp} call={noteCall(chatId)} onAttach={attachNote} /></React.Suspense>)(snap.activeChatId as string)}
                {(macrosShown || on("artifacts") || asksShown) && (
                  <MacroCard
                    className="border-t border-border pt-3 pointer-coarse:[&_[data-slot=macro-edit]]:opacity-100"
                    macros={macrosShown ? macroRows : undefined}
                    onRun={(id) => store.toggleMacro(id, "run")}
                    onStop={(id) => store.toggleMacro(id, "stop")}
                    onEdit={live ? (id) => openMacro(id) : undefined}
                    onOutput={live ? (id) => void (store as any).macroOutput(id).then((r: import("./macro-form").MacroOut | null) => { if (r) setMacroOut(r) }) : undefined}
                    onPreview={(id) => { const m = snap.macros.find((x: { id: string }) => x.id === id) as { title: string; url?: string } | undefined; if (m?.url) showPreview({ id, url: m.url, name: m.title }) }}
                    // Macros belong to a project, so a live chat outside one has no New (it would open nothing).
                    onNew={live && !(activeChat as { projectId?: string } | undefined)?.projectId ? undefined : live ? () => openMacro(null) : () =>
                      store.addMacro({
                        title: `Check ${snap.macros.length + 1}`,
                        shortcut: "",
                      })
                    }
                    artifactCount={on("artifacts") ? snap.artifacts.length : undefined}
                    onOpenArtifacts={() => setShowArtifacts((v) => !v)}
                    askCount={asksShown ? askOpen : undefined}
                    onOpenAsks={() => showAsks ? setShowAsks(false) : openAsksList()}
                  />
                )}
                {live && on("macros") && activeChat && (((snap as { macroNotes?: string[] }).macroNotes ?? []).length > 0 || !activeChat.archived) && (
                  // The old card's notes under its macros, and its menu's Sprint Setup (a sprint's scripts and the script library).
                  <div data-slot="macro-extras" className="-mt-2 flex flex-col gap-1.5">
                    {((snap as { macroNotes?: string[] }).macroNotes ?? []).map((n) => <p key={n} data-slot="macro-note" className="text-xs text-muted-foreground">{n}</p>)}
                    {!activeChat.archived && (
                      <Button type="button" variant="ghost" size="xs" data-slot="macro-sprint-setup" aria-disabled={!activeChat.projectId || undefined}
                        title={activeChat.projectId ? "Sprint scripts and your script library" : "This chat has no project"}
                        onClick={() => void openSprintSetup(activeChat)} className="self-start gap-1 text-xs text-muted-foreground hover:text-foreground aria-disabled:opacity-50 aria-disabled:hover:text-muted-foreground">
                        <SettingsIcon className="size-3" />Sprint Setup
                      </Button>
                    )}
                    {/* The old card menu's last line: where its macros run (the server P9 is connected to, else this computer). */}
                    {!isPhone && <p data-slot="macro-host" className="text-xs text-muted-foreground">Runs on {daemon?.remote ? machineName(machine, daemon.remote) : "this computer"}</p>}
                  </div>
                )}
                {live && activeChat && !activeChat.archived && (
                  <React.Suspense fallback={null}>
                    <ScheduledSection key={activeChat.id} chatId={activeChat.id} calls={store as any} stamp={schedStamp} pending={!on("scheduled")}
                      edit={(id) => setSched({ id: activeChat.id, start: "", editing: id })} className="border-t border-border pt-3"
                      add={isPhone && on("scheduled") ? () => setSched({ id: activeChat.id, start: "" }) : undefined} />
                  </React.Suspense>
                )}
                {showUsage && (
                  <UsagePace
                    className="border-t border-border pt-3"
                    contextPercent={on("context") ? snap.usage.contextPercent : undefined}
                    windows={on("usage") ? snap.usage.windows : []}
                    cache={(f => f !== undefined && <CacheClock from={f} />)((snap.usage as { cacheFrom?: number | null }).cacheFrom)}
                  />
                )}
              </WorkspacePanel>
            </ContextMenuTrigger>
            <ContextMenuContent data-slot="card-sections-menu" className="w-56">
              {cardChecklist({ Group: ContextMenuGroup, Label: ContextMenuLabel, CheckboxItem: ContextMenuCheckboxItem, Separator: ContextMenuSeparator, Item: ContextMenuItem })}
            </ContextMenuContent>
          </ContextMenu>
        )}

        {showFiles && isLive && (
          <div className={wrapClass}>
            <React.Suspense fallback={null}>
              <KeepState value={filesKept}><LiveFiles at={fileRoot} host={daemon?.remote} send={sendFiles} last={lastRemote} onClose={() => setShowFiles(false)} className={panelClass} openAt={filesAt} find={findFiles} found={() => setFindFiles(false)} ask={askFromFile} onOpen={(name) => openSide(fileTab(name) as SideTab)} /></KeepState>
            </React.Suspense>
          </div>
        )}

        {showFiles && !isLive && (
          <div className={wrapClass}>
            <Panel
              data-slot="files-panel"
              title="Files"
              onClose={() => setShowFiles(false)}
              className={panelClass}
            >
              <div className="flex flex-col gap-2 px-3 pt-1 pb-3">
                <Input
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                  placeholder="Search files..."
                  aria-label="Search files"
                  className="h-7 rounded-lg border-border bg-card px-2 text-[12px]"
                />
                <div className="next-scroll next-fade-b flex max-h-[196px] flex-col overflow-y-auto pb-5">
                  {renderFileNodes(snap.files as FileNode[])}
                </div>
              </div>
            </Panel>
          </div>
        )}

        {showAsks && (
          <div className={wrapClass}>
            <Panel data-slot="asks-panel" title="Asks" onClose={() => setShowAsks(false)} className={panelClass}>
              <div className="flex flex-col gap-2 px-3 pt-1 pb-3">
                {openAsks.length ? openAsks.map((ask, i) => {
                  // Its block in the chat, when the chat's loaded page holds it (Show earlier may not have reached it).
                  const inChat = activeChat?.messages.some((m) => m.userAsk?.id === ask.id)
                  const otherChat = !inChat && ask.chat && ask.chat !== activeChat?.id ? ask.chat : null
                  return (
                    <div key={ask.id} className="flex flex-col gap-1">
                    {ask.from && <p data-slot="ask-from" className="truncate text-xs text-muted-foreground">From {ask.from}</p>}
                    <React.Suspense fallback={null}>
                    <div ref={i ? undefined : asksIn} data-asks-first={i ? undefined : ""}>
                    <AskBlock ask={ask} prose={askProse(ask)} early={liveSaved} onAnswer={(text) => answerAsk(ask.id, text, "list")}
                      onJump={inChat ? () => {
                        if (!floatStack) closeCards()
                        document.querySelector(`[data-ask-block="${CSS.escape(ask.id)}"]`)?.scrollIntoView({ block: "center", behavior: "smooth" })
                      } : otherChat ? () => {
                        if (!floatStack) closeCards()
                        store.selectChat(otherChat)
                      } : undefined} />
                    </div>
                    </React.Suspense>
                    </div>
                  )
                }) : <p ref={asksIn} data-asks-first="" className="text-xs text-muted-foreground">No open Asks in this chat.</p>}
              </div>
            </Panel>
          </div>
        )}

        {showArtifacts && (
          <div className={wrapClass}>
            <Panel
              data-slot="artifacts-panel"
              title="Artifacts"
              onClose={() => setShowArtifacts(false)}
              className={panelClass}
            >
              <div role="tablist" className="flex gap-1 px-3 pt-1">
                {(["artifacts", "changes"] as const).map((t) => (
                  <Button key={t} role="tab" aria-selected={artTab === t} variant={artTab === t ? "secondary" : "ghost"} size="xs" onClick={() => setArtTab(t)}>
                    {t === "artifacts" ? "Artifacts" : "Changes"}
                    <span className="text-muted-foreground tabular-nums">{t === "artifacts" ? snap.artifacts.length : changes.length}</span>
                  </Button>
                ))}
              </div>
              {artTab === "changes" ? (
                <div role="tabpanel" data-slot="changes-list" className="flex flex-col gap-1 px-3 pt-1 pb-3">
                  {changes.length ? changes.map((c) => (
                    <div key={c.id} className="flex flex-col">
                      <PanelRow title={`Show the changes to ${c.name} (read-only)`} className="items-center justify-between gap-2 py-1.5"
                        onClick={() => openSide(changeTab(c.path) as SideTab) || openArtifact({ kind: "diff", lang: "diff", mode: "panel", title: c.name, src: changeDiff(c.diffs) })}>
                        <span className="flex min-w-0 items-center gap-2">
                          <Tag className="shrink-0">Diff</Tag>
                          <span className="truncate text-sm font-medium">{c.name}</span>
                        </span>
                        <span className="flex shrink-0 items-center gap-1.5 text-xs tabular-nums">
                          {(c.add > 0 || c.del > 0) && <span title={`${c.add} line${c.add === 1 ? "" : "s"} added, ${c.del} removed, over ${c.diffs.length} write${c.diffs.length === 1 ? "" : "s"} in this chat`}><span className="text-success">+{c.add}</span> <span className="text-destructive">-{c.del}</span></span>}
                          <Tag>{c.kind}</Tag>
                        </span>
                      </PanelRow>
                      <span className="flex flex-wrap gap-1 pl-2">
                        <Button variant="ghost" size="xs" title={`Copy ${c.path}`} onClick={(e) => void copy(c.path, e.currentTarget)}>Copy path</Button>
                        {devOn && inWs(c.path) && !c.deleted && (
                          <Button variant="ghost" size="xs" title={`Open ${c.name} in Dev at the first changed line`} onClick={(e) => void openFileInDev(c, e.currentTarget)}>Open in Dev</Button>
                        )}
                        {!c.deleted && isLive && !awayLine && <Button variant="ghost" size="xs" title={`Add ${c.name} to this chat's message`} onClick={() => toChatNow({ path: c.path })}>Send to chat</Button>}
                      </span>
                    </div>
                  )) : <p className="text-xs text-muted-foreground">No changes yet. The files this chat edits show here; click one to read its diff.</p>}
                  {changes.length > 0 && isLive && !awayLine && (
                    <Button variant="outline" size="sm" className="mt-1 self-start" disabled={activeChat?.state === "running"}
                      title={activeChat?.state === "running" ? "The chat is working. Create PR when it is done." : "Ask this chat's agent to commit these files on a new branch and open a pull request"}
                      onClick={() => void createPr(changes)}>Create PR</Button>
                  )}
                  {prSay && <p role="status" className="text-xs text-destructive">{prSay}</p>}
                  {changes.length > 0 && <p className="text-xs text-muted-foreground">Files changed through the shell are listed only when this chat's folder is in a normal git repository, not a linked worktree or submodule.</p>}
                </div>
              ) : (
              <div role="tabpanel" className="flex flex-col gap-1 px-3 pt-1 pb-3">
                {snap.artifacts.map((art: { id: string; title: string; kind: string; detail: string; open?: Artifact; versions?: Artifact[] }) => (
                  // A live chat's row opens its artifact, as its chip in the reply does; a sample row attaches a chip.
                  <PanelRow
                    key={art.id}
                    onClick={() => (art.open ? openArtifact(art.open, true) : handleAttachChip(art.title))}
                    className="items-center justify-between gap-2 py-1.5 disabled:opacity-50"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <FileTextIcon className="size-3.5 shrink-0 text-ring" />
                      <span className="truncate text-[12.5px] font-medium">{art.title}</span>
                      {(art.versions?.length ?? 0) > 1 && <span className="shrink-0 text-xs text-muted-foreground">· {art.versions!.length} versions</span>}
                    </span>
                    <span className="flex shrink-0 items-center gap-1">
                      <Tag className="text-[10.5px]">{art.kind}</Tag>
                    </span>
                  </PanelRow>
                ))}
              </div>
              )}
            </Panel>
          </div>
        )}

      </div>
    )
  }

  // A phone has no editor view: its Dev stays the placeholder with the way back to the old screen (Terminal is there).
  const dev = snap.focus === "dev" && !isPhone && !pane
  // Bento replaces Mission (MIGRATION-PLAN Phase 6): a Mission focus left from before shows Bento too.
  const deskBento = (snap.focus === "bento" || snap.focus === "mission") && !isPhone && !pane
  // Whether Chat, Dev or Bento on a desktop-width window has its chats sidebar closed; null where it cannot close (the phone).
  const sidebarShut = isDesktop && (dev || deskBento || snap.focus === "chat") ? !sidebarOn : null
  // Pets: off until turned on in Settings; a window without pets (a phone) never loads the chunk.
  const saved = React.useSyncExternalStore(settings.subscribe, settings.get)
  const petFocus = (saved?.pet as Record<string, { on?: boolean }> | undefined)?.[dev ? "dev" : "chat"]
  // The focus modes switched off in Settings leave the top bar; a window left on one goes to the first still on.
  const foci = FOCUS_ITEMS.filter((f) => focusHere(saved, f.id as Focus))
  const shownFocus = (snap.focus === "mission" ? "bento" : snap.focus) as Focus
  // Only when the on/off set changes (or loads): a chat opened later from the Bell, search or Ctrl 1 still shows.
  const fociKey = foci.map((f) => f.id).join()
  React.useEffect(() => { if (!pane && !focusHere(saved, shownFocus) && foci[0]) store.setFocus(foci[0].id) }, [fociKey]) // eslint-disable-line react-hooks/exhaustive-deps
  // No Dev on a phone: a phone left on it (a focus saved on a desktop) shows the chat, which its Chat tab marks.
  React.useEffect(() => { if (isPhone && snap.focus === "dev") store.setFocus("chat") }, [isPhone, snap.focus]) // eslint-disable-line react-hooks/exhaustive-deps
  const renderChatStage = () => (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col">
    <div className={cn("relative flex min-h-0 min-w-0 flex-1 overflow-hidden", dev && devChat && devLeft && "flex-row-reverse")}>
      {dev && (
        <React.Suspense fallback={null}>
          <DevFocus chat={devChat} setChat={setDevChat} left={devLeft} setLeft={setDevLeft} clear={floatStack && hasRightPanel ? 300 : 0}
            term={!!term.dev} setTerm={(on) => setTerm((t) => ({ ...t, dev: on }))} />
        </React.Suspense>
      )}
      {deskBento && (
        // Beside the chat, as Dev is: the board takes the whole stage, and the hidden chat keeps its place.
        // The cards float over the stage's right side: the board keeps clear of them, as the chat column does.
        <div className="min-h-0 min-w-0 flex-1 overflow-y-auto" style={clearCards ? { paddingRight: 300 } : undefined}>
          <React.Suspense fallback={null}><DeskBento openChat={handleSelectThread} startChat={startBoardChat}
            openFolder={(dir) => { store.setFocus("chat"); setFilesAt((was) => ({ dir, n: (was?.n ?? 0) + 1 })); setShowFiles(true); showCards() }} /></React.Suspense>
        </div>
      )}
      <main
        ref={chatMainRef}
        data-slot="chat-main"
        onDragOver={(e) => { if (isLive && e.dataTransfer?.types?.includes("Files")) e.preventDefault(); else chatDrop.onDragOver(e) }}
        onDrop={(e) => { if (!chatDrop.onDrop(e)) onDropFiles(e) }}
        hidden={(dev && !devChat) || deskBento}
        className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        {petFocus?.on && activeChat && !isPhone && !!(window as { p9?: { loadPet?: unknown } }).p9?.loadPet && (
          <React.Suspense fallback={null}><ChatPet chat={activeChat} f={petFocus as React.ComponentProps<typeof ChatPet>["f"]} main={chatMainRef} /></React.Suspense>
        )}
        {/* Breadcrumb row: clean title + Resume only when stopped */}
        <div className="flex h-11 shrink-0 items-center justify-between gap-3 px-3 max-md:h-10 md:px-8">
          <div
            data-slot="breadcrumb-column"
            className="flex w-full min-w-0 items-center justify-between gap-3"
            style={clearCards ? { paddingRight: 300 } : undefined}
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {!isDesktop && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Open threads sidebar"
                  onClick={() => setMobileDrawer((d) => (d === "nav" ? null : "nav"))}
                  className="size-7 text-muted-foreground hover:text-foreground"
                >
                  <PanelLeftIcon className="size-4" />
                </Button>
              )}
              <div className="truncate text-[13.5px] font-medium text-foreground">
                {pageOnly ? <span data-slot="project-crumb">{rowProjectIcon(pageOnly.id)}{pageOnly.name}</span> : <>
                {isLive && activeChat?.projectId ? (
                  <Button type="button" variant="link" size="xs" title="Open this project's page" onClick={() => { setPage(null); setProjectPage(activeChat.projectId) }} className="h-auto gap-0 p-0 text-sm font-medium text-muted-foreground hover:text-foreground">
                    {rowProjectIcon(activeChat.projectId, activeChat)}{activeChat.projectName}
                  </Button>
                ) : (
                  <span className="text-muted-foreground">{activeChat?.projectName ?? "P9 · Event Horizon"}</span>
                )}
                <span className="mx-1.5 text-muted-foreground/50">/</span>
                {activeChat?.front && <HeadsetIcon data-slot="chat-front" className="mr-1 inline size-3.5 align-[-2px] text-muted-foreground" role="img" aria-label={front?.name || undefined} />}
                <span>{activeChat?.title ?? "New chat"}</span>
                </>}
              </div>
              {/* A phone's narrow header keeps its room for the title: Idle and Compacting are said only on a wider screen. A moved chat says where instead (away-label). */}
              {isLive && activeChat && !pageOnly && !activeChat.loading && !awayLine && (isDesktop || activeChat.state !== "idle") && (
                <span data-slot="chat-state" data-state={activeChat.state} className={cn("shrink-0 text-xs", activeChat.state === "needs-review" ? "text-(--status-amber)" : activeChat.state === "running" ? "text-ring" : "text-muted-foreground")}>
                  {activeChat.state === "needs-review" ? "Waiting on you" : activeChat.state === "running" ? "Running" : activeChat.state === "stopped" ? "Stopped" : activeChat.compacting ? "Compacting" : "Idle"}
                </span>
              )}
              {awayLine && !pageOnly && <span data-slot="away-label" className="shrink-0 text-xs text-muted-foreground">{awayLine}</span>}
              {activeChat?.state === "stopped" && !isLive && (
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  onClick={() => store.toggleThreadState(activeChat.id)}
                  className="h-7 shrink-0 rounded-full bg-primary px-3 text-[12px] font-medium text-primary-foreground hover:bg-primary/90"
                >
                  Resume
                </Button>
              )}
              {isLive && !pageOnly && activeChat?.worker && (
                <Button type="button" variant="ghost" size="xs" data-slot="notes-button" title="This worker's notes file, read-only" onClick={() => openNotes(activeChat)} className="h-7 shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground">
                  Notes
                </Button>
              )}
              {isPhone && githubRepo && (
                <Button type="button" variant="ghost" size="xs" title="The linked repository's open pull requests" onClick={() => window.dispatchEvent(new CustomEvent("p9-github", { detail: 0 }))} className="h-7 shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground">
                  PRs
                </Button>
              )}
              {activeChat && !pageOnly && (
                <Button type="button" variant="ghost" size="xs" data-slot="steps-button" aria-pressed={hideSteps} title="Shows or hides the agent's tool calls and thinking in this chat"
                  onClick={() => setHideSteps((h) => { try { localStorage.setItem("p9-hide-steps", h ? "0" : "1") } catch { /* private window */ } return !h })}
                  className="h-7 shrink-0 px-2 text-xs text-muted-foreground hover:text-foreground">
                  {hideSteps ? "Show steps" : "Hide steps"}
                </Button>
              )}
              {isLive && !pageOnly && activeChat && !isPhone && (
                <Button type="button" variant="ghost" size="xs" data-slot="phone-button" title="Open this chat on your phone" onClick={() => openPhone(activeChat.id)} className="h-7 shrink-0 px-2 text-[12px] text-muted-foreground hover:text-foreground">
                  Phone
                </Button>
              )}
              {!pageOnly && moveView?.session && moveView.state !== "moved" && moveView.moves && !(moveView.carried && moveView.state === "moving") && (
                <Button type="button" variant="ghost" size="xs" data-slot="send-remote" onClick={() => sendAway(activeChat!.id)}
                  disabled={moveView.profile || moveView.leaving || moveView.state !== "moving" && moveView.busy}
                  title={moveView.profile ? "A chat on a provider profile stays on this computer: its key is not sent to a remote" : moveView.leaving ? "Moving this chat to the remote"
                    : moveView.state === "moving" ? "The move did not finish: press to finish it" : moveView.busy ? "Finish or stop the turn first"
                    : "Move this chat to " + (lastRemote || "your remote (Settings > Remote Connect)") + " and carry on there: it stops here, and the remote picks it up where it left off"}
                  className="h-7 shrink-0 px-2 text-[12px] text-muted-foreground hover:text-foreground">
                  Send to remote
                </Button>
              )}
            </div>

            {!isDesktop && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Open workspace panels"
                onClick={() => (cardsOpen ? closeCards() : openCards())}
                className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <SlidersHorizontalIcon className="size-4" />
              </Button>
            )}
          </div>
        </div>

        {/* Reading column with stable scrollbar gutters and top/bottom gradient fade */}
        <div className={cn("relative flex min-h-0 flex-1 flex-col", boxMiddle && "basis-48")}>
          <div
            data-slot="thread-fade-top"
            aria-hidden="true"
            className="next-fade-edge-t pointer-events-none absolute inset-x-0 top-0 z-10 h-12"
          />
          <div
            ref={scrollMount}
            data-slot="thread-scroll"
            data-thread-chat={activeChat?.id}
            onPointerDown={(e) => { touchRef.current = e.pointerType === "touch" }}
            onMouseUp={readSel}
            onKeyUp={readSel}
            onScroll={(e) => {
              // The Comment button follows its selection, and goes only once the selection scrolls out of sight: a scroll
              // the follow makes after a send must not drop it while the words are still selected.
              if (!boxOpenRef.current) readSel()
              const el = e.currentTarget
              if (!threadShown) return // the page's own scroll is not where the chat was read
              // The reader wins over the follow: any move up stops it (else the next line pulls the view back down mid-scroll and
              // it jumps), and only the end itself starts it again: a redraw that shifts a view short of the end down a little
              // is not the reader going back. A move up that only shrinking content made sits at the bottom, so it does not count.
              if (restTop(el) < readTopRef.current) trim(el, threadColRef.current!)
              if (movedUp(el)) followRef.current = false
              else if (atEnd(el)) followRef.current = true
              readTopRef.current = restTop(el)
              if (isPhone) setFarUp(gap(el) > 400)
            }}
            className={cn("next-scroll min-h-0 flex-1 overflow-y-auto px-3 pt-6 pb-6 md:px-8 md:pt-8 md:pb-8", !boxMiddle && "next-gutter-stable")} // the gutter would put the greeting off the box's centre
          >
          {scrollEl && activeChat && isLive && <React.Suspense fallback={null}>
            <LinkPreview container={chatMainRef.current ?? scrollEl} store={store as PreviewStore} chat={activeChat.id} github={!!githubRepo} />
          </React.Suspense>}
          <div
            ref={threadColMount}
            data-slot="thread-column"
            data-middle={boxMiddle || undefined}
            className="next-col mx-auto flex w-full max-w-[760px] flex-col gap-5"
            style={page === "github" ? { maxWidth: "none" } : undefined} // computeSteadyColumn sets its width
          >
            {projectPage && isLive && !page && sprintLead ? (
              <React.Suspense fallback={null}>
                {sprintOpen?.prep || sprintOpen?.setup ? (
                  <SprintSetup
                    project={projectPage}
                    name={sprintOpen.setup ? "Sprint View" : snap.projects.find((x: { id: string }) => x.id === projectPage)?.name ?? "Project"}
                    lead={sprintLead}
                    read={readProject}
                    runners={runners}
                    titleOf={(id) => chats.find((c) => c.id === id)?.title}
                    onBack={() => setSprintOpen(sprintOpen.setup ? { lead: sprintLead, prep: false } : null)}
                    onStarted={sprintOpen.setup ? undefined : () => setSprintOpen({ lead: sprintLead, prep: false })}
                    onScripts={() => setSprintScripts({ project: projectPage, lead: sprintLead })}
                  />
                ) : (
                  <SprintPage
                    lead={sprintLead}
                    projectId={projectPage}
                    project={snap.projects.find((x: { id: string }) => x.id === projectPage)?.name ?? "Project"}
                    onBack={() => setSprintOpen(null)}
                    onOpenChat={handleSelectThread}
                    onSetup={() => setSprintOpen({ lead: sprintLead, prep: false, setup: true })}
                    onScripts={() => setSprintScripts({ project: projectPage, lead: sprintLead })}
                  />
                )}
              </React.Suspense>
            ) : projectPage && isLive && !page ? (
              <React.Suspense fallback={null}><ProjectPage
                key={projectPage} // a page per project: switching closes the old one, which sends its unsaved text to its own project
                id={projectPage}
                onArchive={isLive ? (p) => void archiveProject(p, true) : undefined}
                read={readProject}
                update={updateProject}
                remove={deleteProject}
                addFile={addProjectFile}
                removeFile={removeProjectFile}
                skills={skillsApi}
                lib={lib}
                onSprint={(lead, prep) => setSprintOpen({ lead, prep })}
                onScripts={(lead) => setSprintScripts({ project: projectPage, lead })}
                newSprint={"live" in snap ? (id, title) => (store as unknown as { newSprint: (id: string, t: string) => Promise<{ status?: number; body?: { sprint?: string; error?: string } }> }).newSprint(id, title) : undefined}
                sprintSettings={"live" in snap ? (id, source, setup) => (store as unknown as { sprintSettings: (id: string, s: string, u: string) => Promise<any> }).sprintSettings(id, source, setup) : undefined}
                projectGithub={isLive ? (id, unlink) => (store as unknown as {
                  projectGithub: (id: string, unlink: boolean) => Promise<{ status?: number; body?: { project?: never; error?: string } } | null | undefined>
                }).projectGithub(id, unlink) : undefined}
                chats={withPast}
                onOpenChat={handleSelectThread}
                onNewChat={() => { store.addChat({ projectId: projectPage }); setProjectPage(null) }}
                onClose={() => setProjectPage(null)}
                locate={isLive ? async (pid) => {
                  const live = store as unknown as { pickDir: (title: string, verb: string, kind: string) => Promise<string | null | undefined>; locateProject: (id: string, folder: string) => Promise<{ status?: number; body?: { project?: never; error?: string } }> }
                  const f = await live.pickDir("Locate the project's folder", "Use", "project")
                  return typeof f === "string" ? live.locateProject(pid, f) : f
                } : undefined}
                folderYes={isLive ? (pid, folder) => (store as unknown as { projectFolder: (id: string, folder: string | null) => Promise<{ status?: number; body?: { project?: never; error?: string } } | null | undefined> }).projectFolder(pid, folder) : undefined}
                onOpenFolder={(dir) => {
                  setFilesAt((was) => ({ dir, n: (was?.n ?? 0) + 1 }))
                  // As a reply's folder link opens: the Files page on a phone (it takes the page), the Files pane beside the page here.
                  if (isPhone) { setProjectPage(null); setPage("files") } else { setShowFiles(true); showCards() }
                }}
              /></React.Suspense>
            ) : page === "usage" ? (
              <React.Suspense fallback={null}><UsagePage names={usageNames} onClose={() => setPage(null)} /></React.Suspense>
            ) : page === "github" ? (
              <React.Suspense fallback={null}><GithubPage projects={snap.projects as any} chats={chats as any} store={store} openLink={openLink} Markdown={Markdown} onChat={handleSelectThread} onIssue={issueChat} onClose={() => setPage(null)} /></React.Suspense>
            ) : page === "library" ? (
              <React.Suspense fallback={null}><Library lib={lib ?? null} onClose={() => setPage(null)} /></React.Suspense>
            ) : page === "files" ? (
              <React.Suspense fallback={null}><PhoneFiles openAt={filesAt} find={findFiles} found={() => setFindFiles(false)} ask={askFromFile}
                changes={isLive && snap.activeChatId && activeChat ? { chatId: snap.activeChatId, title: activeChat.title, st: gitSnap?.st ?? null, refresh: () => (store as unknown as { gitRead: () => void }).gitRead(),
                  actions: gitActions({ className: "mt-0 pl-0", toComposer: askFromFile }) } : undefined} /></React.Suspense>
            ) : page === "terminal" && isPhone ? (
              <React.Suspense fallback={null}><Terminal /></React.Suspense>
            ) : page === "bento" ? (
              <React.Suspense fallback={null}><PhoneBento /></React.Suspense>
            ) : page ? (
              <div data-slot="footer-page" className="mt-6 rounded-2xl border border-border bg-panel p-5">
                <div className="flex items-center justify-between">
                  <div className="text-[14px] font-medium text-foreground">{PAGE_COPY[page].title}</div>
                  <Button type="button" variant="ghost" size="xs" onClick={() => setPage(null)}>
                    Done
                  </Button>
                </div>
                <p className="mt-2 text-[12.5px] text-muted-foreground">{PAGE_COPY[page].body}</p>
              </div>
            ) : snap.focus === "bento" || snap.focus === "mission" ? (
              // A phone shows its board here, as its Bento tab does; the desktop's sits beside the chat.
              isPhone ? <React.Suspense fallback={null}><PhoneBento /></React.Suspense> : null
            ) : snap.focus !== "chat" && !dev ? (
              <div className="mt-12 rounded-2xl border border-border bg-panel p-6 text-center">
                <div className="text-[14px] font-medium text-foreground">
                  Dev Focus opens in the P9 desktop app
                </div>
                <p className="mt-1 text-[12.5px] text-muted-foreground">
                  This browser shows Chat and Bento. Switch back to Chat to keep working.
                </p>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={() => store.setFocus("chat")}
                  className="mt-4"
                >
                  Back to Chat
                </Button>
              </div>
            ) : (
              <div data-slot="thread-messages" className="contents wrap-anywhere">
              {/* A long path or word wraps anywhere rather than run out of its bubble; ordinary words still wrap at spaces. */}
              {activeChat?.more && !shortDraw && (
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-slot="show-earlier"
                  onClick={() => {
                    const el = threadScrollRef.current
                    if (el) earlierRef.current = { below: textHeight(el) - el.scrollTop, pages: activeChat.pages }
                    ;(store as { showEarlier?: (id: string) => void }).showEarlier?.(activeChat.id)
                  }}
                  className="self-center text-muted-foreground"
                >
                  Show earlier
                </Button>
              )}
              {/* An empty live chat says where it works, as the old screen does; outside a project the folder is a button. */}
              {emptyChat && activeChat && (() => {
                const folder = (snap as { workspace?: WorkspaceInfo }).workspace?.folder || "the workspace"
                return (
                  <div data-slot="chat-welcome" className={cn("flex max-w-full flex-col items-center gap-1.5 self-center text-center", boxMiddle ? "mt-auto" : "pt-10")}>
                  <h2 className={cn("max-w-full font-medium text-balance text-foreground", boxMiddle ? "text-2xl" : "text-lg")}>{greeting || "\u00a0"}</h2>
                  <p data-slot="chat-folder" className="flex max-w-full items-center gap-1 self-center text-[12.5px] text-muted-foreground">
                    <span className="shrink-0">Working directory ·</span>
                    {activeChat.folderPick ? (
                      <Button type="button" variant="link" size="xs" title="Click to start this chat in another folder" onClick={() => void (store as { pickFolder?: (id: string) => Promise<void> }).pickFolder?.(activeChat.id)} className="h-auto min-w-0 max-w-full shrink p-0 text-[12.5px]">
                        <span className="truncate">{folder}</span>
                      </Button>
                    ) : <span className="truncate">{folder}</span>}
                  </p>
                  {/* L167: the project under the folder: pick one the chat joins, or make one, before the first message. */}
                  <p data-slot="chat-project" className="flex max-w-full items-center gap-1 self-center text-xs text-muted-foreground">
                    <span className="shrink-0">Project ·</span>
                    <DropdownMenu>
                      <DropdownMenuTrigger render={
                        <Button type="button" variant="link" size="xs" title="Click to pick this chat's project" className="h-auto min-w-0 max-w-full shrink p-0 text-xs" />
                      }>
                        <span className="truncate">{activeChat.projectId ? projectName(activeChat.projectId) : "Choose project"}</span>
                      </DropdownMenuTrigger>
                      <DropdownMenuContent align="center" className="w-60">
                        {/* With machines linked, only the projects on this chat's machine: a chat joins a project where it runs. */}
                        {snap.projects.filter((p: { machineId?: string }) => !activeChat.machineId || !p.machineId || p.machineId === activeChat.machineId).map((p: { id: string; name: string; icon?: string; color?: string }) => (
                          <DropdownMenuItem key={p.id} disabled={activeChat.projectId === p.id} onClick={() => void joinProject(activeChat, p.id)}>
                            <ProjectIcon icon={p.icon} color={p.color} /><span className="min-w-0 flex-1 truncate">{p.name}</span>{activeChat.projectId === p.id && <CheckIcon />}
                          </DropdownMenuItem>
                        ))}
                        {activeChat.projectId && <DropdownMenuItem onClick={() => void joinProject(activeChat, null)}><XIcon />No project</DropdownMenuItem>}
                        {snap.projects.length > 0 && <DropdownMenuSeparator />}
                        <DropdownMenuItem onClick={() => { projectFor.current = activeChat; setNewProject(true) }}><PlusIcon />New project…</DropdownMenuItem>
                      </DropdownMenuContent>
                    </DropdownMenu>
                  </p>
                  <p data-slot="start-hint" className="text-xs text-muted-foreground">Type your first message below to start.</p>
                  </div>
                )
              })()}
              {(shortDraw ? activeChat!.messages.filter((m) => !m.other).slice(-FIRST_ROWS) : activeChat?.messages ?? []).map((msg) => keepRow(msg, () => {
                if (msg.userAsk) {
                  const ask = msg.userAsk
                  return (
                    <div key={msg.id} data-ask-block={ask.id} className="min-w-0">
                      <React.Suspense fallback={null}><AskBlock ask={ask} prose={askProse(ask)} early={liveSaved} onAnswer={(text) => answerAsk(ask.id, text, "chat")} /></React.Suspense>
                    </div>
                  )
                }
                // Hide steps takes the back lane's turns with the steps and keeps what other chats and P9 sent.
                // The line's entries; one from another chat or P9 opens to its words as chat text, as a sent message is drawn.
                if (msg.role === "lane") {
                  const shown = (hideSteps ? msg.events!.filter((e) => e.other) : msg.events!).map((e) => e.other && e.detail ? { ...e, detail: undefined, body: (
                    <div data-slot="lane-said" data-cur={e.cur} className="whitespace-pre-wrap font-sans text-[13.5px] leading-relaxed text-foreground">
                      {sentBody(e.detail ?? "", (t) => named(t, activeChat?.names ?? NO_NAMES, false, !!githubRepo))}
                      <div data-slot="msg-controls">{copyOf(e.detail ?? "")}</div>
                    </div>) } : e)
                  return shown.length ? <LaneLine key={msg.id} events={shown} dropped={!hideSteps && msg.dropped} phone={isPhone} onToggle={laneToggled} /> : null
                }
                if (msg.role === "steps") {
                  // Hide steps: the tool calls and thinking go; a notice and a tool's pictures stay.
                  if (hideSteps && msg.steps && !msg.divider && !msg.images?.length) return null
                  return (
                    <div key={msg.id} className="flex flex-col gap-3">
                      {msg.switched && <SwitchPart sw={msg.switched} time={msg.time} timeFull={msg.timeFull} />}
                      {msg.divider && (
                        <div data-slot="chat-notice" data-level={msg.level} className={cn("text-center text-xs", msg.level === "error" ? "text-destructive" : msg.level === "warn" ? "text-(--status-amber)" : "text-muted-foreground/80")}>
                          {msg.divider}
                          {msg.signIn && <Button type="button" variant="outline" size="xs" className="ms-2" onClick={() => openSetup("agents", activeChat?.agentId)}>Sign in</Button>}
                          {/* Update runs on this window's own P9, so a chat on a linked machine names that machine instead. */}
                          {msg.tooOld && (far => far ? ` Update it from P9 on ${far.name}.` : <span className="ms-2 inline-block"><React.Suspense fallback={null}><TooOld text={msg.divider} /></React.Suspense></span>)(
                            (snap as { machines?: { id: string; local: boolean; name: string }[] }).machines?.find((m) => m.id === activeChat?.machineId && !m.local))}
                          {msg.origin && <React.Suspense><MsgFork store={store} from={msg.origin} /></React.Suspense>}
                          {msg.restart && !!(window as { p9?: { restartService?: unknown } }).p9?.restartService && <Button type="button" variant="outline" size="xs" className="ms-2" onClick={() => void restartP9()}>Restart P9</Button>}
                        </div>
                      )}
                      {msg.steps && !hideSteps && <StepGroup steps={msg.steps} summary={msg.summary} />}
                      {/* An answered plan approval's step keeps its Open plan, as the old screen's tool row (the card is gone). */}
                      {!hideSteps && (plan => plan && (
                        <Button type="button" variant="outline" size="xs" data-slot="step-open-plan" className="self-start" onClick={() => openArtifact(planView(plan))}>
                          <FileTextIcon /> Open plan
                        </Button>
                      ))((msg.steps as { plan?: string }[] | undefined)?.findLast(s => s.plan)?.plan)}
                      {pictures(msg.images, "Picture from a tool")}
                    </div>
                  )
                }

                if (msg.role === "user") {
                  if (msg.other) return null
                  return (
                    <div key={msg.id} className="flex flex-col items-end gap-1">
                      <div className="max-w-[85%] rounded-2xl border border-glass-rim/60 bg-popover px-4 py-3 text-[13.5px] leading-relaxed text-foreground">
                        <div className="mb-1 text-[11px] text-muted-foreground">
                          <div className="flex items-center gap-1">
                          <span className="min-w-0 flex-1">{msg.author ?? "You"}{msg.time && <span title={msg.timeFull}>{` · ${msg.time}`}</span>}</span>
                          {msg.held && activeChat && (() => {
                            const { id, back, now, edit } = msg.held, unhold = (store as { unhold?: (chat: string, held: string, drop?: boolean, now?: boolean) => Promise<unknown> }).unhold
                            const edits = store as HeldEdits
                            const held = "-my-1 pointer-coarse:h-11 pointer-coarse:w-9" // big enough for a finger, and the four still fit beside the label
                            return (
                              <>
                                {edit && edits.editHeld && !edits.heldEdit?.(id) && (
                                  <Button type="button" variant="ghost" size="icon-xs" className={held} aria-label="Edit it where it waits" title="Edit it where it waits" onClick={() => edits.editHeld?.(activeChat.id, id, msg.text ?? "")}>
                                    <SquarePenIcon />
                                  </Button>
                                )}
                                {now && (
                                  <Button type="button" variant="ghost" size="icon-xs" className={held} aria-label="Send this now" title="Send this now (stops this turn)" onClick={() => void unhold?.(activeChat.id, id, false, true)}>
                                    <ZapIcon />
                                  </Button>
                                )}
                                {back && (
                                  <Button type="button" variant="ghost" size="icon-xs" className={held} aria-label="Take it back into the box" title="Take it back into the box" onClick={() => void unhold?.(activeChat.id, id)}>
                                    <Undo2Icon />
                                  </Button>
                                )}
                                {(back || !id.startsWith("local:")) && (
                                  <Button type="button" variant="ghost" size="icon-xs" className={held} aria-label="Drop it" title="Drop it (not sent)" onClick={() => void unhold?.(activeChat.id, id, true)}>
                                    <Trash2Icon />
                                  </Button>
                                )}
                              </>
                            )
                          })()}
                          </div>
                        </div>
                        {(() => {
                          const edit = msg.held && activeChat && (store as HeldEdits).heldEdit?.(msg.held.id)
                          return edit && msg.held && activeChat
                            ? <HeldEdit key={edit.was} store={store as HeldEdits} chat={activeChat.id} held={msg.held.id} edit={edit} />
                            : <div className="whitespace-pre-wrap" data-cur={msg.cur}>{sentBody(msg.text ?? "", (t) => named(t, activeChat?.names ?? NO_NAMES, false, !!githubRepo))}</div>
                        })()}
                        {pictures(msg.images, "Sent picture")}
                        {msg.attached && msg.attached.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {msg.attached.map((item) => (
                              <Tag key={item} className="text-[11px]">
                                {item}
                              </Tag>
                            ))}
                          </div>
                        )}
                      </div>
                      {msg.text && !msg.held && <div data-slot="msg-controls">{copyOf(msg.text)}</div>}
                    </div>
                  )
                }

                return (
                  <div key={msg.id} data-msg={msg.id} className="flex flex-col gap-2">
                    <div className="flex items-baseline gap-2 text-[12px]">
                      <span className="font-medium text-ring" style={activeChat?.agentId && msg.author === activeChat.agent ? { color: agentColour(activeChat.agentId) } : undefined}>
                        {msg.author ?? "Primary Agent · Model Large"}
                      </span>
                      {msg.time && <span className="text-muted-foreground" title={msg.timeFull}>· {msg.time}</span>}
                    </div>
                    <div data-reply={msg.ask ? undefined : msg.id} data-cur={msg.cur} className={cn("text-sm leading-relaxed text-foreground", msg.ask && "whitespace-pre-wrap")}>
                      {msg.ask ? msg.text : msg.parts ? msg.parts.map((p, k) => ("artifact" in p ? p.artifact.mode === "inline" ? visual(p.artifact, k, msg.id, msg.pics) : chip(p.artifact, k)
                        : <Markdown key={k} text={p.text} chat={activeChat?.id} github={!!githubRepo} local={localAt} />))
                        : <Markdown text={msg.text ?? ""} chat={activeChat?.id} github={!!githubRepo} local={localAt} />}
                    </div>
                    {pictures(msg.images, `Picture from ${msg.author ?? "the agent"}`)}
                    {msg.text && !msg.ask && (
                      <div data-slot="msg-controls" className={cn("-mt-1", msg.writing && "invisible")}>
                        {copyOf(msg.text)}
                        {msg.fork && activeChat && <React.Suspense fallback={<span className="size-6" />}><MsgFork store={store} chat={activeChat.id} at={msg.forkAt ?? msg.cur} /></React.Suspense>}
                        <QuoteBox box={composerBox}
                          onAdd={(c) => quoteNow.current(msg.id, msg.text ?? "", c)}
                          trigger={
                            <Button type="button" variant="ghost" size="icon-xs" aria-label="Quote this reply" title="Quote">
                              <QuoteIcon />
                            </Button>
                          }
                        />
                      </div>
                    )}
                    {msg.ask && (
                      <div className="mt-1">
                        {msg.ask.chosen ? (
                          <Tag className="border-success/40 bg-card text-[12px] text-success">
                            Decision recorded: {msg.ask.chosen}
                          </Tag>
                        ) : (
                          msg.ask.fields ? (
                            <AskCard eyebrow={msg.ask.sending ? "Sending your answer…" : msg.ask.from ? "Worker asks" : "Needs your answer"} question={msg.ask.question}>
                              {workerHint(msg.ask.from)}
                              <React.Suspense fallback={null}><QuestionForm
                                key={msg.id}
                                draft={[msg.id, msg.ask.question, ...msg.ask.fields.map((f) => f.key)].join("\n")}
                                sending={msg.ask.sending}
                                early={liveSaved}
                                queued={queuedHere && !msg.ask.from}
                                fields={msg.ask.fields}
                                unsupported={msg.ask.unsupported}
                                onAnswer={(vals, touched) =>
                                  activeChat && store.answerQuestion(activeChat.id, msg.id, vals, touched)
                                }
                              /></React.Suspense>
                            </AskCard>
                          ) : (
                            <AskCard
                              eyebrow={msg.ask.sending ? "Sending your answer…" : msg.ask.from ? "Worker needs approval" : "Needs your decision"}
                              question={msg.ask.question}
                              options={msg.ask.options}
                              onAnswer={
                                msg.ask.sending || liveSaved
                                  ? undefined
                                  : (choice: string) => activeChat && store.answerApproval(activeChat.id, msg.id, choice)
                              }
                            >
                              {workerHint(msg.ask.from)}
                              {msg.ask.plan && !msg.ask.from && (
                                <Button type="button" variant="outline" size="xs" className="mt-1.5" onClick={() => openArtifact(planView(msg.ask!.plan!))}>
                                  <FileTextIcon /> Open plan
                                </Button>
                              )}
                              {isLive && !msg.ask.sending && !msg.ask.from && (
                                <p className="mt-1.5 text-[11.5px] text-muted-foreground">
                                  {queuedHere ? QUEUED_HINT : "Sending a message declines this and sends the message instead."}
                                </p>
                              )}
                            </AskCard>
                          )
                        )}
                      </div>
                    )}
                  </div>
                )
              }))}
              {activeChat?.limit && activeChat.state !== "running" && !activeChat.loading && (
                <React.Suspense fallback={null}>
                  <LimitLine key={activeChat.id} drawn={() => { const el = threadScrollRef.current; if (el && followRef.current && !movedUp(el)) readTopRef.current = follow(el) }} limit={activeChat.limit} name={nameOf(activeChat.limit.provider)} phone={isPhone} act={(a) => (store as unknown as { limitAct: (id: string, a: string) => Promise<unknown> }).limitAct(activeChat.id, a)} />
                </React.Suspense>
              )}
              {(() => {
                const ms = activeChat?.messages ?? [], at = ms.findIndex((m) => m.role === "lane")
                return <KeepPlace key={activeChat?.id} line={ms[at]} next={at < 0 ? undefined : ms[at + 1]?.id} scroller={() => threadScrollRef.current} follows={() => { const el = threadScrollRef.current; if (el && followRef.current && movedUp(el)) followRef.current = false; return followRef.current }} kept={(el) => { readTopRef.current = restTop(el) }} />
              })()}
            </div>
            )}
            </div>
          </div>
          <div
            data-slot="thread-fade-bottom"
            aria-hidden="true"
            className="next-fade-edge-b pointer-events-none absolute inset-x-0 bottom-0 z-10 h-7"
          />
          {isPhone && farUp && threadShown && (
            <Button
              type="button"
              variant="secondary"
              size="icon-sm"
              data-slot="jump-latest"
              aria-label="Jump to the latest message"
              title="Jump to the latest message"
              onClick={() => { const el = threadScrollRef.current; if (el) el.scrollTo({ top: el.scrollHeight, behavior: matchMedia("(prefers-reduced-motion: reduce)").matches ? "auto" : "smooth" }) }}
              className="absolute right-3 bottom-3 z-20 rounded-full shadow-md"
            >
              <ArrowDownIcon />
            </Button>
          )}
        </div>

        {sel && (
          <div
            className="fixed z-40"
            style={sel.below ? { top: sel.below.top, left: sel.below.left } : { top: Math.max(8, sel.top - 34), left: sel.left }}
            ref={(el) => {
              // Kept inside the thread: moved back over its right and bottom edges by the button's own size.
              const b = sel.below, r = el?.getBoundingClientRect()
              if (!el || !b || !r) return
              el.style.left = Math.min(b.left, b.right - r.width) + "px"
              el.style.top = Math.min(b.top, b.bottom - r.height) + "px"
            }}
          >
            <QuoteBox box={composerBox}
              key={`${sel.msg}:${sel.top}:${sel.left}`}
              onAdd={(c) => addQuote(sel.msg, sel.text, c, { at: sel.at, before: sel.before, after: sel.after })}
              onOpenChange={(o) => { boxOpenRef.current = o; if (!o) setSel(null) }}
              trigger={
                <Button
                  type="button"
                  size="xs"
                  data-slot="comment-pop"
                  title="Comment on the selected text"
                  onMouseDown={(e) => e.preventDefault()}
                  className="h-7 gap-1 rounded-lg px-2 text-[12px] shadow-md"
                >
                  <QuoteIcon className="size-3" /> Comment
                </Button>
              }
            />
          </div>
        )}
        {/* Bottom dock: Goal bar + taller floating Composer on pure black void */}
        {/* A project's page has no message box: what is typed belongs to a chat, and the page names none. */}
        {/* A phone's Usage and Files tabs are their own screens, as on the old phone page. */}
        {(snap.focus === "chat" || (dev && devChat)) && !(projectPage && isLive && !page) && !(isPhone && page) && (
          <div
            ref={dockRef}
            data-slot="chat-dock"
            onPaste={onPasteFiles}
            onInputCapture={(e) => { typedKey.current = typedInput(e.nativeEvent as InputEvent) }}
            onKeyDown={onDockKey}
            onKeyDownCapture={onBoxKeyCapture}
            onKeyUp={onDockKey}
            onBlur={() => { plainPaste.current = false }}
            // One tap sends with the phone's keyboard open: the send mark never takes the focus (it moves on pointer and
            // mouse down), so the box keeps it, the keyboard stays up and the layout does not jump under the finger.
            onPointerDownCapture={keepBoxFocus}
            onMouseDownCapture={keepBoxFocus}
            className="shrink-0 bg-background px-3 pt-1.5 pb-3 md:px-8 md:pt-2 md:pb-4"
          >
            <div
              ref={dockColMount}
              data-slot="dock-column"
              className="next-col next-composer-tall mx-auto flex w-full max-w-[760px] flex-col gap-2"
            >
              {/* A phone's running turn shows its latest step over the box, one line, so a long turn reads without scrolling the
                  chat (the old phone page's now-step). It stays between steps, the spinner only while one runs: a line that
                  went and came back at each step moved the whole chat up and down a line every few seconds. */}
              {(() => {
                if (!isPhone || activeChat?.state !== "running") return null
                // Only this turn's steps (after its last sent message; a held one waits behind the turn): a step a stopped turn left
                // running is not this one's.
                const ms = activeChat.messages, from = ms.findLastIndex((m) => m.role === "user" && !m.held)
                // A step still running wins over a later one that already ended (calls made side by side).
                const steps = ms.slice(from + 1).findLast((m) => m.role === "steps")?.steps
                const last = steps?.findLast((s) => s.status === "running") ?? steps?.at(-1)
                return last ? (
                  <div data-slot="now-step" data-running={last.status === "running" || undefined} role="status" className="truncate px-1 text-xs text-ring">
                    {last.status === "running" && <Loader2Icon className="mr-1.5 inline size-3 animate-spin align-[-2px] text-ring" aria-hidden="true" />}{last.label}
                  </div>
                ) : null
              })()}
              {/* The live store's word, above the composer so it stays in view at any scroll: P9 not reached (what is
                  drawn stays), this chat still loading, Show earlier's read failed, a send, Stop or answer refused, or Sending….
                  A chat known to be empty has nothing to load, so its box in the middle stays put. */}
              {(liveError || !listShown || activeChat?.loadError || (activeChat?.loading && !emptyChat) || activeChat?.earlierError || activeChat?.sendError || attachSay || firstSend || activeChat?.sending || activeChat?.stopping) && (
                <div data-slot="live-status" role="status" className="text-center text-[12.5px] text-muted-foreground">
                  {liveError ?? (!listShown ? "Loading chats…" : null) ?? activeChat?.loadError ?? attachSay ?? (firstSend ? STARTING : null) ?? activeChat?.sendError ?? activeChat?.earlierError ?? (activeChat?.loading ? "Loading this chat…" : activeChat?.stopping ? "Stopping…" : `Sending…${activeChat?.sendShare != null ? ` ${activeChat.sendShare}%` : ""}`)}
                </div>
              )}
              {/* A send refused because the chat was handed off to Remote Control. Taking it back is a choice made on
                  purpose: the next send then resumes the session here. */}
              {activeChat?.handedOff && (
                <div data-slot="take-back" className="flex justify-center">
                  <Button type="button" variant="outline" size="xs" className="text-xs" onClick={() => (store as unknown as { takeBack: (id: string) => void }).takeBack(activeChat.id)}>
                    Take it back
                  </Button>
                </div>
              )}
              {activeChat?.takingBack && (
                <div data-slot="taking-back" role="status" className="text-center text-xs text-muted-foreground">
                  Taken back: your next message resumes this session here. Close it in the terminal first.
                </div>
              )}
              {/* Its own line, so a refusal's reason above never hides that more wait. */}
              {waitingN > 0 && (
                <div data-slot="waiting-status" role="status" className="text-center text-[12.5px] text-muted-foreground">
                  {waitingN === 1 ? "1 more handed-back message waits. It goes in the box after this one is sent." : `${waitingN} more handed-back messages wait. Each goes in the box after the one before it is sent.`}
                </div>
              )}
              {(() => { const held = activeChat?.messages.flatMap((m) => (m.held ? [m.held] : [])) ?? []; return held.length > 0 && <QueuedLine held={held} /> })()}
              {/* A pick no longer offered gets its own line, so an error or Sending… never hides what the next message goes without. */}
              {activeChat?.folderToConfirm && <Button type="button" size="sm" variant="outline" className="self-center"
                title={activeChat.folderToConfirm} onClick={() => void (store as { confirmSavedFolder?: (id: string) => Promise<void> }).confirmSavedFolder?.(activeChat.id)}>
                Confirm working folder
              </Button>}
              {activeChat?.pickNote && <div data-slot="pick-note" role="status" className="text-center text-[12.5px] text-muted-foreground">{activeChat.pickNote}</div>}
              {activeChat?.handoverTo && <SwitchPart to={activeChat.handoverTo} cancel={activeChat.handoverBack ? () => (store as { cancelSwitch?: (id: string) => void }).cancelSwitch?.(activeChat.id) : undefined} />}
              {activeChat?.goal && (
                <div className="group/goal flex flex-wrap items-start justify-end gap-1">
                  {/* Open, the bar takes the whole line on a phone, and the agent's goal buttons move into its Open plan row, small. */}
                  <div className="min-w-0 flex-1 basis-60 max-md:has-[[data-slot=goal-bar-open]]:basis-full">
                    <React.Suspense fallback={null}><GoalBar title={activeChat.goal.title} label={activeChat.goal.label} steps={activeChat.goal.steps} onOpenPlan={activeChat.goal.plan ? () => openArtifact(planView(activeChat.goal!.plan!)) : undefined}
                      actions={activeChat.goal.agent && <React.Suspense fallback={null}><AgentGoal key={activeChat.id} small className="md:hidden" chatId={activeChat.id} goal={activeChat.goal.agent} running={activeChat.state === "running"} act={(id, a) => (store as unknown as { goalAct: (id: string, a: string) => Promise<void> }).goalAct(id, a)} /></React.Suspense>} /></React.Suspense>
                  </div>
                  {activeChat.goal.agent && <React.Suspense fallback={null}><AgentGoal key={activeChat.id} className="max-md:group-has-[[data-slot=goal-bar-open]]/goal:hidden" chatId={activeChat.id} goal={activeChat.goal.agent} running={activeChat.state === "running"} act={(id, a) => (store as unknown as { goalAct: (id: string, a: string) => Promise<void> }).goalAct(id, a)} /></React.Suspense>}
                </div>
              )}
              {/* What the agent pinned stays in view above the box (the old screen's pinned strip); a long one scrolls in its place. */}
              {!!activeChat?.cards?.length && (() => {
                const cards = (
                  <div data-slot="pinned-cards" aria-label="Pinned" className="flex max-h-[35vh] flex-col gap-2 overflow-y-auto">
                    {activeChat.cards.map((c) => (
                      <div key={c.id} data-slot="pinned-card" data-card={c.id} className="rounded-xl border border-border bg-panel/95 px-3 py-2 text-sm">
                        <div className="text-xs tracking-wide text-muted-foreground uppercase">{c.id} · {c.kind}</div>
                        <Markdown text={c.text} chat={activeChat.id} local={localAt} />
                      </div>
                    ))}
                  </div>
                )
                // A phone keeps the box's room: the cards fold to one line, a tap opens them; each chat starts folded.
                return isPhone ? (
                  <details key={activeChat.id} data-slot="pinned-fold" className="group">
                    <summary className="flex cursor-pointer list-none items-center gap-1 rounded-xl border border-border bg-panel/95 px-3 py-1.5 text-sm text-muted-foreground">
                      <ChevronRightIcon className="size-4 group-open:rotate-90" />{activeChat.cards.length} pinned
                    </summary>
                    <div className="pt-2">{cards}</div>
                  </details>
                ) : cards
              })()}
              {/* The open worker report, folded to its title: the title slides it up and down, its x closes it. */}
              {activeChat?.report && (() => {
                const rep = activeChat.report, up = reportsUp.has(rep.key)
                return (
                  <div data-slot="worker-report" className="rounded-xl border border-border bg-panel/95 text-sm">
                    <div className="flex items-center gap-1 pr-1">
                      <Button type="button" variant="ghost" size="sm" className="flex-1 justify-start" aria-expanded={up} title={up ? "Slide the report down" : "Slide the report up"}
                        onClick={() => setReportsUp((v) => { const n = new Set(v); if (up) n.delete(rep.key); else n.add(rep.key); return n })}>
                        {up ? <ChevronDownIcon /> : <ChevronRightIcon />}
                        <span className="truncate">Worker report{rep.worker ? ` · ${rep.worker}` : ""}</span>
                      </Button>
                      <Button type="button" variant="ghost" size="icon-xs" aria-label="Close the worker report" title="Close this report: it stays in the chat, and the next one shows here"
                        onClick={() => (store as unknown as { closeReport?: (id: string) => void }).closeReport?.(activeChat.id)}>
                        <XIcon />
                      </Button>
                    </div>
                    {up && <div className="max-h-[45vh] overflow-y-auto px-3 pb-2"><Markdown text={rep.text} chat={activeChat.id} local={localAt} /></div>}
                  </div>
                )
              })()}

              {away?.state === "moving" && <React.Suspense fallback={null}><CarryStrip key={activeChat!.id} store={store as never} chat={activeChat!} /></React.Suspense>}
              {hashFor !== undefined && activeId && <React.Suspense fallback={null}>
                <HashPicker key={activeId} chat={activeId} draft={draft} word={hashFor} setDraft={setDraft} keys={hashKey} />
              </React.Suspense>}
              {atFor !== undefined && activeChat && <React.Suspense fallback={null}>
                <AtPicker key={activeId} me={activeChat} chats={chats} draft={draft} word={atFor} patch={patchDraft} keys={hashKey} />
              </React.Suspense>}
              {slashList.length > 0 && (
                <div className="relative">
                  <div data-slot="slash-list" role="group" aria-label="Commands" className="absolute inset-x-0 bottom-0 z-10 flex max-h-[260px] flex-col overflow-auto rounded-lg border border-border bg-popover p-1 text-popover-foreground shadow-md">
                    {slashList.map((c, k) => (
                      <Button
                        key={c.name}
                        type="button"
                        variant="ghost"
                        size="sm"
                        aria-current={k === 0 || undefined}
                        tabIndex={-1}
                        onMouseDown={(e) => { e.preventDefault(); setDraft(`/${c.name} `) }}
                        className={cn("h-auto shrink-0 justify-start gap-2 truncate px-2.5 py-1.5 text-[13px] font-normal", k === 0 && "bg-foreground/10")}
                      >
                        <b className="font-semibold">/{c.name}</b>
                        <span className="truncate text-muted-foreground">{c.desc}</span>
                      </Button>
                    ))}
                  </div>
                </div>
              )}
              {guess && tapGuess && (
                <Button type="button" variant="ghost" data-slot="next-guess" aria-label={"Put in the box: " + guess} onClick={takeGuess}
                  className="mb-1 h-10 w-full min-w-0 justify-start gap-2 px-3 text-sm font-normal text-muted-foreground">
                  <PencilIcon className="size-3.5 shrink-0" /><span className="truncate">{guess}</span>
                </Button>
              )}
              <Composer
                value={draft}
                ghost={guess && !tapGuess ? <><span className="truncate">{guess}</span><Kbd className="shrink-0">Tab</Kbd></> : undefined}
                // Typing clears what the box said (a refused add or send), as the old screen's box did.
                onValueChange={(t) => { setAttachSay(null); typeDraft(t) }}
                onSubmit={(text) => handleSend(text, midTurn ? "steer" : undefined)}
                canSubmit={draft.trim().length > 0 || quotes.length > 0 || (isLive && files.length > 0)}
                running={isLive ? !!activeChat?.canStop && !activeChat?.stopping : activeChat?.state === "running"}
                // Text the box holds without an input event (a phone keyboard's late commit) still says Stop: the tap
                // sends it rather than ending the turn, as the old phone's Send does.
                onStop={() => {
                  const typed = composerBox()?.value ?? ""
                  if (typed.trim() && !draft.trim()) { setDraft(typed); handleSend(typed, "steer"); return } // Stop shows only mid-turn
                  guarded(() => activeChat && store.toggleThreadState(activeChat.id))()
                }}
                disabled={!!awayLine}
                placeholder={
                  away?.state === "moved" && !away.carried ? "This chat carries on at " + (away.movedTo || "the remote") + ": open it there (the title-bar badge switches to it)"
                  : awayLine ? awayLine
                  : guess && !tapGuess ? guess + " (Tab to use)"
                  : isDesktop
                    ? isLive ? "Message agent… (/ for commands, @ for chats)" : "Message agent… (/ for commands)"
                    : "Message agent…"
                }
                textareaProps={{ "aria-label": "Message composer" }}
                marks={boxMarks}
                onMarkClick={hasPrMarks ? (v) => window.dispatchEvent(new CustomEvent(pane ? "p9-github-pane" : "p9-github", { detail: Number(v) })) : undefined}
                className="border border-transparent focus-within:border-ring/50"
                trailing={
                  <>
                  <ChatModelMenu
                    agents={snap.agents as ModelAgent[]}
                    models={snap.models as ModelOption[]}
                    config={snap.modelConfig as ModelConfig}
                    onChange={(patch) => store.setModelConfig(patch)}
                    onToggleFavorite={(id) => store.toggleFavoriteModel(id)}
                    className="min-w-0 shrink" // a long model name cuts short instead of wrapping the row on a phone
                    {...(snap as { modelMenu?: Partial<React.ComponentProps<typeof ChatModelMenu>> }).modelMenu}
                  />
                  {/* The paperclip sits by the send mark. */}
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Attach file"
                    onClick={() => {
                      // A live chat attaches from disk; the fake store's paperclip opens its Files panel.
                      if (isLive) return pickFiles(addFiles, setAttachSay)
                      setShowFiles(true)
                      setCardsPref(true)
                    }}
                    className="size-7 text-muted-foreground hover:text-foreground"
                  >
                    <PaperclipIcon className="size-3.5" />
                  </Button>
                  </>
                }
                above={
                  chips.length > 0 || files.length > 0 || quotes.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {files.map((f, k) => (
                        <Tag
                          key={`${k}:${f.name}`}
                          data-slot="attach-chip"
                          icon={f.file ? undefined : <img src={`data:${f.mimeType};base64,${f.data}`} alt="" className="size-4 rounded-sm object-cover" />}
                          removeLabel={`Remove ${f.name}`}
                          onRemove={() => patchDraft((d) => ({ ...d, files: (d.files ?? []).filter((_, j) => j !== k) }))}
                          className="rounded-md border-border bg-card text-[11.5px]"
                        >
                          {f.name}
                        </Tag>
                      ))}
                      {quotes.map((q) => (
                        <Tag
                          key={q.key}
                          data-slot="quote-chip"
                          icon={<QuoteIcon />}
                          removeLabel="Remove quote"
                          onRemove={() => patchDraft((d) => ({ ...d, quotes: (d.quotes ?? []).filter((x) => x.key !== q.key) }))}
                          className="max-w-72 rounded-md border-border bg-card text-[11.5px]"
                        >
                          <span className="flex min-w-0 items-center">
                          {q.file && (q.text === q.file || q.text.startsWith(q.file + "\n")) ? (
                            // A file from Send to chat (its text starts with its path): its name, its path on hover; there is
                            // no reply to show. A quote that only names its file (the old screen's) shows its words.
                            <span title={q.file} className="min-w-0 truncate">{`${fwd(q.file, { ws }).split("/").pop()}${q.comment ? ` · ${q.comment.replace(/\s+/g, " ")}` : ""}`}</span>
                          ) : (
                          <Button type="button" variant="ghost" size="xs" title="Show the quoted reply" onClick={() => jumpTo(q)} className="block h-auto min-w-0 shrink truncate p-0 text-[11.5px] font-normal hover:bg-transparent">
                            {`“${q.text.replace(/\s+/g, " ").trim().slice(0, 60)}”${q.comment ? ` · ${q.comment.replace(/\s+/g, " ")}` : ""}`}
                          </Button>
                          )}
                          <QuoteBox box={composerBox}
                            start={q.comment}
                            onAdd={(c) => editQuote(q.key, c)}
                            trigger={
                              <Button type="button" variant="ghost" size="icon-xs" aria-label="Edit the comment" className="ml-0.5 size-5 shrink-0 text-muted-foreground hover:text-foreground">
                                <PencilIcon className="size-3" />
                              </Button>
                            }
                          />
                          </span>
                        </Tag>
                      ))}
                      {chips.map((chip) => (
                        <Tag
                          key={chip}
                          onRemove={() => setChips((prev) => prev.filter((c) => c !== chip))}
                          className="rounded-md border-border bg-card text-[11.5px] text-ring"
                        >
                          {chip}
                        </Tag>
                      ))}
                    </div>
                  ) : undefined
                }
                leading={
                  <>
                  {/* With two or more machines, the one this chat is on; on an empty chat, a menu to start it on another (not in split view's other pane, which only says it). */}
                  {activeChat?.machineId && ((snap as { machines?: unknown[] }).machines?.length ?? 0) >= 2 && (
                    <React.Suspense fallback={null}>
                      <MachineChip machines={(snap as unknown as { machines: import("./machines.mjs").MachineEntry[] }).machines} at={activeChat.machineId} pick={!pane && !!activeChat.fresh && !activeChat.loading}
                        onPick={(id) => void (store as unknown as { pickMachine?: (chat: string, machine: string) => Promise<boolean> }).pickMachine?.(activeChat.id, id)} />
                    </React.Suspense>
                  )}
                  {/* Its own calendar icon keeps it apart from the cache light's clock. */}
                  {isLive && activeChat && (
                    <Button type="button" variant="ghost" size="icon-xs" aria-label="Schedule a prompt" title="A prompt P9 sends here later, once or on repeat" disabled={!!activeChat.loading}
                      onClick={() => setSched({ id: activeChat.id, start: draft })} className="size-7 text-muted-foreground hover:text-foreground">
                      <CalendarClockIcon className="size-3.5" />
                    </Button>
                  )}
                  {draftsN > 0 && (
                    <Button type="button" variant="ghost" size="xs" data-slot="drafts-button" title={keyText("Saved drafts (Ctrl+S in the box saves one)")} disabled={!activeChat || !!activeChat.loading} onClick={openDrafts} className="h-7 px-2 text-xs text-muted-foreground hover:text-foreground">
                      Drafts {draftsN}
                    </Button>
                  )}
                  {/* Sending while the agent works, the old screen's three ways, in the box's own row so nothing above it
                      moves when they come; each with its key (midTurnKey), the hint left off a phone. */}
                  {midTurn && (
                    <div role="group" aria-label="Send while the agent works" data-slot="mid-turn" className="flex min-w-0 flex-wrap items-center gap-0.5">
                      {MID_TURN.map(([label, how, key, title]) => (
                        <Button key={label} type="button" variant="ghost" size="xs" title={`${title} (${key})`} onClick={() => handleSend(draft, how)} className="h-7 gap-1 px-1.5 text-muted-foreground hover:text-foreground">
                          {label}<Kbd aria-hidden className="max-md:hidden">{key}</Kbd>
                        </Button>
                      ))}
                    </div>
                  )}
                  </>
                }
              />
              {(linked.length > 0 || (githubRepo && draft.includes("#"))) && activeChat && <React.Suspense fallback={null}>
                <LinkRow links={linked} compact={isPhone} onOpen={handleSelectThread}
                  pr={githubRepo && draft.includes("#") ? { chat: activeChat.id, draft, pane: !!pane, onRemove: setDraft, onRefs: onPrRefs } : undefined}
                  onUnlink={(c) => {
                  patchDraft((d) => ({ ...d, names: d.names?.filter((n) => n.id !== c.id) })) // still in the box: words now, no link
                  void chatAct(activeChat, "unlink", c.id)
                }} />
              </React.Suspense>}
            </div>
          </div>
        )}
        {/* The room under a box in the middle: a fixed share, so the box grows upward as at the bottom and an open menu on it
            stays put. In a short window this gives way first, so the greeting stays in sight. */}
        {boxMiddle && <div aria-hidden="true" className="shrink-[999] basis-2/5" />}
      </main>
      {splitShown && splitStore && <NextApp key={split.key ?? split.id} pane={{ store: splitStore, clear: floatStack && hasRightPanel, drafts: [drafts, setDrafts] }} />}

      {/* Desktop right-side floating glass overlay: sits above everything in main area */}
      {floatStack && hasRightPanel && (
        <aside
          data-slot="right-panel-column"
          aria-label="Workspace panels"
          className="pointer-events-none absolute top-0 right-0 bottom-0 z-30 flex w-[332px] flex-col overflow-hidden"
        >
          <div className="next-scroll next-scroll-hover next-fade-b flex h-full w-full flex-col overflow-y-auto pt-3 pr-3 pb-8 pl-8">
            {renderRightStack(true)}
          </div>
        </aside>
      )}
    </div>
    {termHere && !dev && term[termFocus(snap.focus)] && (
      <React.Suspense fallback={null}>
        <Terminal onHide={toggleTerm} float={!termDocked[termFocus(snap.focus)]} onFloat={() => setTermDocked((d) => ({ ...d, [termFocus(snap.focus)]: !d[termFocus(snap.focus)] }))} />
      </React.Suspense>
    )}
    </div>
  )

  // The PR view and its list. What its buttons send goes to this chat, queued behind a turn or an open ask; Ask a question
  // adds #N to what the box holds and sends nothing.
  const fileRoot = (snap as { fileRoot?: { root: string; label: string } }).fileRoot ?? { root: "", label: "Workspace" }
  // The plan as the chat holds it now, for its tab after a reload.
  const planSrc = panelShown ? activeChat?.goal?.plan ?? activeChat?.messages?.findLast((m) => m.ask?.plan || (m.steps as { plan?: string }[] | undefined)?.some((x) => x.plan)) : undefined
  const planText = typeof planSrc === "object" ? planSrc.ask?.plan ?? (planSrc.steps as { plan?: string }[]).findLast((x) => x.plan)?.plan : planSrc
  const planNow = planText ? planView(planText) : undefined
  const githubPlace = {
    chat: activeId, project: activeChat?.projectId, store, openLink, Markdown, onChat: handleSelectThread, onIssue: issueChat, pane: !!pane,
    say: async (text: string) => {
      const sent = store.sendMessage(activeId, text, "user", { when: "queue", ...(isPhone && { phone: true }) }) as Promise<string | null> | null
      if (!sent) return "Not sent: this chat takes no messages now."
      const why = await sent
      if (!why && activeIdRef.current === activeId) followRef.current = true
      return why
    },
    ask: (n: number) => {
      if (!floatStack) closeCards() // opened from the Asks drawer, the box it writes into is under it
      patchDraft((d) => ({ ...d, text: `${d.text}${/\S$/.test(d.text) ? " " : ""}#${n} ` }))
      requestAnimationFrame(() => { const box = composerBox(); box?.focus(); box?.setSelectionRange(box.value.length, box.value.length) })
    },
  }
  const githubView = githubRepo && activeId && <React.Suspense fallback={null}>
    <GithubReferences key={activeId + githubRepo} first={rowPr} took={() => setRowGo(null)} take={pane ? undefined : (n) => openSide(refTab(n) as SideTab)} {...githubPlace} />
  </React.Suspense>

  // Split view's pane is this shell without the top bar, banners and status bar: the chat stage and the dialogs its chat opens.
  const shell = (
    <div
      data-slot={pane ? "split-pane" : "next-app-shell"}
      className={pane ? "relative flex h-full min-h-0 min-w-0 flex-1 flex-col overflow-hidden border-l border-border bg-background text-foreground"
        : "fixed inset-x-0 top-[var(--vvtop,0px)] flex h-[var(--vvh,100dvh)] w-screen flex-col overflow-hidden bg-background text-foreground"}
      style={pane?.clear ? { marginRight: 300 } : undefined}
    >
      {/* Calm 48px borderless top bar */}
      {pane && githubView}
      {!pane && <header className="next-topbar relative flex h-12 shrink-0 items-center justify-between gap-2 px-3 max-md:h-11 max-md:px-2">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex items-center gap-2">
            {/* The white P9 square (the app icon's look), in the theme's colour: a theme with a second tone (--glow2) makes
                it two-toned; P9's own colours keep it white. Its corners are the app icon's share of its size, so a theme's
                large radius never rounds it into a circle. */}
            <span data-slot="brand-mark" aria-hidden className="flex size-6 shrink-0 items-center justify-center rounded-[23%] bg-[linear-gradient(135deg,var(--primary),var(--glow2,var(--primary)))] font-mono text-xs font-bold text-primary-foreground">
              P9
            </span>
            <span className="hidden text-[13.5px] font-semibold tracking-tight text-foreground sm:inline">
              Event Horizon
            </span>
          </div>
          {/* A phone has no top switcher: its bottom tabs are the one way between Chat, Usage, Files, Terminal and Bento. */}
          {!isPhone && <FocusSwitcher items={foci}
            value={shownFocus as FocusMode}
            onValueChange={(next) => store.setFocus(next)}
          />}
          {sidebarShut !== null && (
            <Button type="button" variant="ghost" size="icon-sm" aria-label="Chats sidebar" aria-pressed={sidebarOn} title={keyText("Chats sidebar (Ctrl B)")}
              onClick={flipSidebar} className="size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-accent/60 hover:text-foreground">
              <PanelLeftIcon className="size-4" />
            </Button>
          )}
        </div>

        {isWide && <ChatSearch className="max-w-sm" chats={withPast} search={searchChats} pick={pickHit} />}
        {!isWide && phoneSearch && (
          <ChatSearch className="absolute inset-x-2 top-full w-auto z-50 mt-1 rounded-lg border border-border bg-popover pb-1 shadow-lg" autoFocus chats={withPast} onClose={() => setPhoneSearch(false)}
            search={searchChats} pick={pickHit} />
        )}

        {/* Right side: the bell, and one toggle for the side cards (the Workspace card, Files, Artifacts) */}
        <div className="flex shrink-0 items-center gap-1">
        {(window as any).p9?.anymouse && <Button type="button" variant="ghost" size="sm" className="text-muted-foreground" title="Anymouse: a note to P9's makers (an idea, a bug or a gripe)" onClick={() => setAmOpen(true)}>Anymouse</Button>}
        {!isWide && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Search chats" aria-pressed={phoneSearch} title="Search chats"
            onClick={() => setPhoneSearch((on) => !on)} className="size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-accent/60 hover:text-foreground">
            <SearchIcon className="size-4" />
          </Button>
        )}
        <SetupHost />
        {amOpen && <React.Suspense fallback={null}><Anymouse open={amOpen} close={() => setAmOpen(false)} page={snap.focus} /></React.Suspense>}
        {(() => { // Who is working: the old top bar's line while an agent works or waits on you.
          const waiting = chats.filter((c) => !c.archived && c.state === "needs-review").length, working = chats.filter((c) => !c.archived && c.state === "running").length
          if (!waiting && !working) return null
          const text = waiting ? (waiting > 1 ? `${waiting} agents wait on you` : "An agent waits on you") : working > 1 ? `${working} agents working…` : "Working…"
          return (
            <span data-slot="agent-ind" data-state={waiting ? "waiting" : "working"} role="status" title={text} className={cn("inline-flex shrink-0 items-center gap-1.5 px-1 text-xs", waiting ? "text-muted-foreground" : "text-ring")}>
              {waiting ? <span className="size-2 rounded-full bg-(--status-amber)" aria-hidden="true" /> : <Loader2Icon className="size-3.5 animate-spin text-ring" aria-hidden="true" />}
              <span className="max-lg:sr-only">{text}</span>
            </span>
          )
        })()}
        <Bell chats={snap.chats} cmds={cmds} open={openNoticed} clear={(id) => (store as { dismissUnseen?: (id: string) => void }).dismissUnseen?.(id)} />
        {isPhone && <React.Suspense fallback={null}><Alerts chats={snap.chats}
          open={(id) => { setSettingsOpen(false); setSettingsAt(null); setMobileDrawer(null); setRowGo({ id, at: Date.now() }); return openNoticed(id) }} /></React.Suspense>}
        {githubView}
        {replyFile && <React.Suspense fallback={null}><ReplyFile name={replyFile.name} line={replyFile.line} host={daemon?.remote} phone={isPhone} chat={replyFile.chat} home={replyFile.home} onClose={() => setReplyFile(null)} ask={askFromReply} /></React.Suspense>}
        {cmdsOpen && <React.Suspense fallback={null}><CommandListDialog open={cmdsOpen} setOpen={setCmdsOpen} from={{ cmds, snap, store, project: pickedProject(), chats, all: withPast, newChat: newAgentChat, openProject: openProjectPage, openChat: (id) => { store.setFocus("chat"); handleSelectThread(id) } }} /></React.Suspense>}
        {updatesOpen && <React.Suspense fallback={null}><Updates close={() => setUpdatesOpen(false)} /></React.Suspense>}
        {settingsUp && <React.Suspense fallback={null}><SettingsWindow lib={lib} closed={() => setSettingsUp(false)} skills={skillsApi} projects={snap.projects} machines={(snap as { machines?: import("./settings").SkillMachine[] }).machines} open={settingsOpen} close={() => { setSettingsOpen(false); setSettingsAt(null) }} at={settingsAt}
          runners={runners}
          reloadProfiles={() => (store as { reloadProfiles?: () => unknown }).reloadProfiles?.()}
          stop={(store as { stopAll?: () => void }).stopAll} /></React.Suspense>}
        {panelChat && panelFits && side.tabs.length > 0 && (
          <Button type="button" variant="ghost" size="icon-sm" aria-label="Toggle side panel" aria-pressed={panelShown} title="Side panel: this chat's tabs"
            onClick={() => panelTabs.shut(panelChat, !panelShown)} className="size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-accent/60 hover:text-foreground">
            <AppWindowIcon className="size-4" />
          </Button>
        )}
        <Button
          type="button"
          variant="ghost"
          size="icon-sm"
          aria-label="Toggle side cards"
          aria-pressed={floatStack ? hasRightPanel : cardsDrawer}
          onClick={() => ((floatStack ? hasRightPanel : cardsDrawer) ? closeCards() : openCards())}
          className="hidden size-8 shrink-0 rounded-lg text-muted-foreground hover:bg-accent/60 hover:text-foreground md:inline-flex"
        >
          <PanelRightIcon className="size-4" />
        </Button>
        </div>
      </header>}
      {!pane && liveAway && <div data-slot="offline-banner" role="status" className="shrink-0 border-y border-(--status-amber-line) bg-(--status-amber-bg) px-4 py-1.5 text-sm font-semibold text-(--status-amber)">Offline: showing stale data</div>}
      {!pane && liveMemory && <div data-slot="memory-banner" role="status" className="shrink-0 border-y border-(--status-amber-line) bg-(--status-amber-bg) px-4 py-1.5 text-sm font-semibold text-(--status-amber)">{liveMemory}</div>}

      {isLive && !pane && <React.Suspense fallback={null}><SafetyUpdateNote /></React.Suspense>}

      {/* Main body: Desktop uses shadcn ResizablePanelGroup; <48rem uses phone drawers */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {pane ? renderChatStage() : isDesktop ? (
          <ResizablePanelGroup
            orientation="horizontal"
            onLayoutChanged={(_layout, meta) => {
              // Save the whole panel (not the inner card), and only when the library says the user moved it, so reloads and window resizes never overwrite it.
              if (meta?.isUserInteraction) {
                const panel = sidebarElRef.current?.closest('[data-slot="resizable-panel"]')
                const w = panel?.getBoundingClientRect().width
                if (w && w > 0) {
                  writeSavedSidebarWidth(w)
                  setSidebarWidth(Math.round(w)) // the panel remounts after a phone-width trip; keep the dragged width
                }
                const sw = Math.round(sideRef.current?.getBoundingClientRect().width ?? 0)
                if (sw) { setSideWidth(sw); try { localStorage.setItem(SIDE_STORAGE_KEY, String(sw)) } catch {} }
              }
              computeSteadyColumn()
            }}
            // A drag over a tab's page or artifact would end in its frame.
            className="h-full w-full has-[[data-separator=active]]:[&_iframe]:pointer-events-none"
          >
            {!sidebarShut && (
              <ResizablePanel
                id="next-sidebar"
                defaultSize={sidebarWidth}
                minSize={SIDEBAR_MIN}
                maxSize={SIDEBAR_MAX}
                className="h-full p-3 pr-1.5"
              >
                {renderSidebarContent()}
              </ResizablePanel>
            )}
            {!sidebarShut && (
              <ResizableHandle
                withHandle
                aria-label="Resize sidebar"
                className="w-1.5 bg-transparent transition-colors hover:bg-ring/30"
              />
            )}
            <ResizablePanel id="next-main" minSize={STAGE_MIN} className="flex h-full min-w-0">
              {sidebarShut && isLive && stripThreads.length > 0 && (
                <nav data-slot="bots-strip" aria-label="Chats going" className="next-scroll flex shrink-0 flex-col items-center gap-1.5 overflow-y-auto border-r border-border px-1.5 py-3">
                  {stripThreads.map((c) => (
                    <Button key={c.id} type="button" variant="ghost" size="icon-sm" data-slot="bots-strip-chat" data-state={c.state} title={`${c.title} · ${stripLabel(c)}`}
                      aria-label={`${c.title} · ${stripLabel(c)}`} aria-current={c.id === activeChat?.id || undefined} onClick={() => handleSelectThread(c.id)}
                      className={cn("relative text-muted-foreground aria-[current]:bg-accent aria-[current]:text-foreground", c.state === "running" && "text-ring")}>
                      <BotIcon className={cn(c.state === "running" && "animate-pulse")} />
                      {c.state === "needs-review" ? <HandIcon className="absolute -right-0.5 -bottom-0.5 size-3 text-(--status-amber)" aria-hidden="true" />
                        : c.state === "running" ? null : resting(c) ? <ClockIcon className="absolute -right-0.5 -bottom-0.5 size-3" aria-hidden="true" /> : c.unseen === "failed" ? <XIcon className="absolute -right-0.5 -bottom-0.5 size-3 text-destructive" aria-hidden="true" />
                        : c.unseen === "done" ? <span className="absolute top-0.5 right-0.5 size-1.5 rounded-full bg-ring" aria-hidden="true" /> : null}
                    </Button>
                  ))}
                </nav>
              )}
              <div className="h-full min-w-0 flex-1">{renderChatStage()}</div>
            </ResizablePanel>
            {panelShown && <ResizableHandle withHandle aria-label="Resize side panel" className="w-1.5 bg-transparent transition-colors hover:bg-ring/30" />}
            {panelShown && (
              <ResizablePanel id="next-side" defaultSize={Math.max(SIDE_MIN, Math.min(sideWidth, stageRef.current - STAGE_MIN - 6))} minSize={SIDE_MIN} className="h-full">
                <div ref={sideRef} className="h-full">
                  <React.Suspense fallback={null}>
                    <SidePanel chat={panelChat!} side={side} home={fileHome(activeChat, (snap as { machines?: unknown[] }).machines)!} own={fileHome({}, (snap as { machines?: unknown[] }).machines)!} loading={!!activeChat?.loading} github={githubRepo ? githubPlace : null} repo={githubRepo}
                      files={{ at: fileRoot, host: daemon?.remote, send: sendFiles, last: lastRemote, find: findFiles, found: () => setFindFiles(false), ask: askFromFile }}
                      artifacts={snap.artifacts} changes={changes} plan={planNow} macros={snap.macros as MacroItem[]} macrosRead={(snap as { macrosRead?: boolean }).macrosRead !== false}
                      full={(a) => setArtifact((v) => ({ a, chat: activeId, open: true, n: (v?.n ?? 0) + 1, full: true, tab: true }))}
                      send={(text) => !!store.sendMessage(activeId, text)} openLink={openLink} toBox={() => composerBox()?.focus()} showCards={openCards} />
                  </React.Suspense>
                </div>
              </ResizablePanel>
            )}
          </ResizablePanelGroup>
        ) : (
          <>
            {renderChatStage()}
          </>
        )}
        {/* A loosened mode asks first, in red, with the old screen's words and buttons (the live store's modeAsk): a red edge
            and a solid red Turn on, as the old phone's and desktop's warning (threat model row 25). */}
        {(() => { const ask = (snap as { modeAsk?: { title: string; text: string } | null }).modeAsk, answer = (a: string) => (store as { answerMode?: (a: string) => void }).answerMode?.(a)
          return (
            <Dialog open={!!ask} onOpenChange={(open) => { if (!open) answer("no") }}>
              {/* "!": the glass look takes every popover's border and shadow, unlayered; this warning keeps its red edge and glow. */}
              <DialogContent data-slot="mode-ask" showCloseButton={false} className="border-2! border-destructive shadow-[0_0_24px_color-mix(in_oklch,var(--destructive)_35%,transparent)]! sm:max-w-md">
                <DialogTitle className="text-destructive">{ask?.title}</DialogTitle>
                <DialogDescription>{ask?.text}</DialogDescription>
                <p className="text-[12px] text-muted-foreground">The agent lock in Settings still overrides it. Mode changes back at any time.</p>
                <DialogFooter>
                  <Button variant="outline" autoFocus onClick={() => answer("no")}>Cancel</Button>
                  <Button variant="outline" onClick={() => answer("never")}>Turn on, don't show again</Button>
                  <Button variant="destructive" className="bg-destructive text-background hover:bg-destructive/90 dark:bg-destructive dark:hover:bg-destructive/90" onClick={() => answer("yes")}>Turn on</Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>
          ) })()}
        {/* The question before a switch (the live store's switchAsk): loaded at the first one, then kept, so it closes as it opened. */}
        {(switchAsked ||= !!(snap as { switchAsk?: unknown }).switchAsk) && <SwitchPart ask={(snap as { switchAsk?: { title: string; text: string } | null }).switchAsk ?? null} answer={(a) => (store as { answerSwitch?: (a: string) => void }).answerSwitch?.(a)} />}
        {settled && isLive && <React.Suspense fallback={null}><ImportAsk /></React.Suspense>}
        {updateAsk && <React.Suspense fallback={null}><UpdateAsk key={updateAsk.id} q={updateAsk} done={() => setUpdateAsk((was) => (was?.id === updateAsk.id ? null : was))} /></React.Suspense>}
        {news && <React.Suspense fallback={null}><WhatsNew news={news} openLink={openLink} close={() => setNews(null)} /></React.Suspense>}
        <Dialog open={!!linkAsk} onOpenChange={(open) => { if (!open) answerLink("no") }}>
          <DialogContent data-slot="link-ask" showCloseButton={false} className="sm:max-w-md">
            <DialogTitle>Open this link in your browser?</DialogTitle>
            <DialogDescription className="break-all font-mono text-[12.5px] text-foreground">{linkAsk}</DialogDescription>
            <p className="text-xs text-muted-foreground">{linkFromGithub.current ? "The link came from GitHub." : "An agent wrote it."} Check the address before you open it.</p>
            <DialogFooter className="flex-wrap">
              <Button variant="outline" autoFocus onClick={() => answerLink("no")}>Cancel</Button>
              <Button variant="outline" onClick={() => answerLink("never")}>Open, don't ask again</Button>
              {linkAsk && besideOk(linkAsk) && panelRoom.current && <Button variant="outline" onClick={() => { openSide(webTab(linkAsk) as SideTab); setLinkAsk(null) }}>Open beside the chat</Button>}
              <Button onClick={() => answerLink("yes")}>Open</Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
        <Later asked={!!(workerNotes || renaming || deleting || phone)} unask={() => { setWorkerNotes(null); setRenaming(null); setDeleting(null); setPhone(null) }}><ChatDialogs phone={phone} setPhone={setPhone} openPhone={openPhone} workerNotes={workerNotes} setWorkerNotes={setWorkerNotes} renaming={renaming} setRenaming={setRenaming} deleting={deleting} setDeleting={setDeleting} chatAct={chatAct} /></Later>
        {/* A picture full size, centred: a click anywhere or Esc closes it; arrows and swipes step through the chat's. */}
        {picture && <React.Suspense fallback={null}><PictureView at={picture} srcOf={(key) => store.imageOf?.(activeId, key) ?? ""} onAt={(at) => setPicture((p) => p && { ...p, at })} onClose={() => setPicture((p) => p && { ...p, open: false })} /></React.Suspense>}
        {/* An artifact, in its frame; Esc or the close button closes it (after a click in the frame, only the button). */}
        {artifact && <React.Suspense fallback={null}><ArtifactShown chat={artifact.chat} a={artifact.a} n={artifact.n} versions={artifact.chat === activeChat?.id ? versionsOf(artifact.a.title) : []} open={artifact.open}
          close={() => setArtifact((v) => v && { ...v, open: false })} full={artifact.full} send={(text) => !!store.sendMessage(artifact.chat, text)}
          toList={artifact.list ? () => { setArtifact({ ...artifact, open: false }); setShowArtifacts(true); showCards() } : undefined}
          // Out of full screen it goes to its tab, or without room for the side panel to the smaller window.
          setFull={(now) => setArtifact({ ...artifact, full: !artifact.full, ...(artifact.full && (artifact.tab || openSide(artifactTab(now) as SideTab, false, artifact.chat)) && { open: false, full: true }) })} /></React.Suspense>}
        {carried && <React.Suspense fallback={null}><CarryDialog store={store as never} chat={carried} onClose={(sent) => { setCarried(null); if (sent) handleSelectThread(carried.id) }} /></React.Suspense>}
        {rowNote && (
          <div data-slot="row-note" role="status" className="fixed right-4 bottom-4 z-50 flex max-w-sm items-center gap-3 rounded-lg border border-border bg-popover px-3 py-2 text-[12.5px] text-popover-foreground shadow-md">
            <span className="min-w-0 flex-1">{rowNote.text}</span>
            {rowNote.undo && <Button size="sm" variant="ghost" onClick={() => { const u = rowNote.undo; setRowNote(null); u?.() }}>Undo</Button>}
          </div>
        )}
        {/* Not drawn while the cards float: a closing drawer still shows its last cards, beside the floating ones. */}
        {!floatStack && <Dialog open={drawerOpen} onOpenChange={(open) => { if (!open) { if (navOpen) setMobileDrawer(null); else closeCards() } }}>
          <DialogContent
            showCloseButton={false}
            aria-label={navOpen ? "Chats" : "Workspace panels"}
            className={cn(
              "top-0 h-full max-h-none translate-x-0 translate-y-0 gap-2 overflow-y-auto rounded-none bg-transparent p-3 ring-0 next-scroll sm:max-w-none",
              // The Chats drawer's panel fills the height however short its list (loading, no chats); the cards stack from the top.
              // The cards hold a text box (the quick note): their drawer is the visible part, so it stays above the keyboard.
              navOpen ? "left-0 w-[min(86vw,320px)]" : "top-[var(--vvtop,0px)] right-0 left-auto h-[var(--vvh,100%)] w-[min(88vw,320px)] content-start"
            )}
          >
            {navOpen && <div className="flex h-full flex-col">{renderSidebarContent()}</div>}
            {!navOpen && cardsDrawer && (
              <>
                <div className="flex justify-end">
                  <Button type="button" variant="outline" size="icon-xs" aria-label="Close panels" onClick={closeCards}>
                    <XIcon className="size-3.5" />
                  </Button>
                </div>
                {renderRightStack()}
              </>
            )}
          </DialogContent>
        </Dialog>}
      </div>
      {/* The status bar: what feeds the chats, how many run, and the daemon or remote's state. A phone shows it at the
          foot of its Chats drawer instead, so the chat screen keeps the room; the footer still holds the dialogs below. */}
      {!pane && <footer data-slot={isPhone ? undefined : "status-bar"} className={isPhone ? "contents" : "next-status"}>
        {!isPhone && statusLine}
        {noMachine && <React.Suspense fallback={null}><MacWelcome /></React.Suspense>}
        {remote && <React.Suspense fallback={null}><RemoteConnect status={remote} loaded={liveReady && !!remote.host && remote.host === loadedFrom.current} ask={() => askNow.current()} /></React.Suspense>}
        {serverFolders && <React.Suspense fallback={null}><RemoteFolders pick={serverFolders} /></React.Suspense>}
        {newProject && (
          <React.Suspense fallback={null}>
            <NewProject store={store as unknown as import("./new-project").NewProjectStore} projects={snap.projects} chats={chats}
              made={(id) => {
                setNewProject(false)
                // Made from a new chat's Project line: the chat joins it and stays open; else the project's page opens.
                const t = projectFor.current; projectFor.current = null
                if (t) void joinProject(t, id); else { setPage(null); setProjectPage(id) }
              }} close={() => { projectFor.current = null; setNewProject(false) }} />
          </React.Suspense>
        )}
        {inputsAsk && <React.Suspense fallback={null}><MacroInputs macro={inputsAsk.macro} done={inputsAsk.done} /></React.Suspense>}
        {macroOut && <React.Suspense fallback={null}><MacroOutput out={macroOut} phone={isPhone} close={() => setMacroOut(null)} /></React.Suspense>}
        {macroEdit && (
          <React.Suspense fallback={null}>
            <MacroForm
              project={macroEdit.project}
              macro={macroEdit.macro}
              save={(id, rev, fields) => (store as any).saveMacro(macroEdit.project.id, id, rev, fields)}
              remove={(id, rev) => (store as any).deleteMacro(macroEdit.project.id, id, rev)}
              ask={macroEdit.ask}
              pickChat={!!macroEdit.run}
              run={macroEdit.run ?? ((m) => store.toggleMacro(m.id, "run"))}
              close={() => { setMacroEdit(null); setSchedStamp((n) => n + 1) }}
            />
          </React.Suspense>
        )}
        {sprintScripts && (
          <React.Suspense fallback={null}>
            <SprintScripts project={sprintScripts.project} lead={sprintScripts.lead} read={readProject} close={() => setSprintScripts(null)} />
          </React.Suspense>
        )}
        {sched && (
          <React.Suspense fallback={null}>
            <ScheduleDialog chatId={sched.id} start={sched.start} calls={store as any} editing={sched.editing}
              close={(sent) => { if (sent && sched.start && activeIdRef.current === sched.id) setDraft(""); setSched(null); setSchedStamp((n) => n + 1) }} />
          </React.Suspense>
        )}
        {MoveFx && <MoveFx store={moves as MoveStore} press={movePress} files={filesPress} last={lastRemote} active={activeChat?.id} ids={chats.map((c) => c.id)} bus={moveBus}
          openSetting={(k) => { setSettingsAt({ page: "Remote Connect", id: "xfer-" + k }); setSettingsOpen(true) }} />}
      </footer>}
      {/* A phone's bottom nav: Chat is the chat (no page), the others are pages drawn in the reading column. Hidden while a
          keyboard is up (next.astro's fit). */}
      {isPhone && (
        <nav data-slot="phone-nav" aria-label="Phone workspace" className="next-phone-nav">
          {PHONE_TABS.map(({ id, label, Icon }) => (
            <Button key={id} type="button" variant="ghost" aria-current={(id === "chat" ? !page && snap.focus === "chat" : page === id) ? "page" : undefined}
              onClick={() => { if (id === "chat") { setPage(null); setProjectPage(null); store.setFocus("chat") } else setPage(id) }}>
              <Icon />{label}
            </Button>
          ))}
        </nav>
      )}
    </div>
  )
  return pane ? shell : <TooltipProvider><Toaster>{shell}</Toaster></TooltipProvider>
}
