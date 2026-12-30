// How a message's text is drawn: Markdown, linked chats' names, quotes, and the small parts under and around it.
import * as React from "react"
import { lazy } from "./lazy"
import { Button } from "@/components/ui/button"
import { CodeView } from "@/components/ui/code-view"
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover"
import { Tag } from "@/components/ui/tag"
import { Textarea } from "@/components/ui/textarea"
import { useNow } from "@/components/ui/use-now"
import { ageOf, copyCode, esc, mdParts, mdReply, pathAsk, sentParts, touchScreen } from "../helpers.mjs"
import { codeColoursVersion, onCodeColours } from "../code-colours.mjs"
import { agentColour, nameParts } from "./at-names.mjs"
import { useCantKeep } from "./cant-keep"
import type { AtName } from "./chat-types"
import { referenceParts } from "./github-reference.mjs"
const WebOffer = lazy(() => import("./web-page"), "WebOffer")
const MsgCopy = lazy(() => import("./msg-copy"))
const NO_NAMES: AtName[] = []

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
// The daemon found paths in a reply: every reply marks its links again.
const sawPaths = () => { pathsSeen++; redrawReplies() }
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
// One line of an agent's words outside a message (an Ask's texts, a tick box's label): a message's own inline Markdown and
// links, by the same rules, for the chat that wrote it. No chat: its paths stay text. The inner span keeps [data-md]'s block spacing off it.
function ReplyLine({ text, chat, github }: { text: string; chat?: string; github?: boolean }) {
  const v = React.useSyncExternalStore(subscribeColours, repliesVersion)
  const html = React.useMemo(() => pathAsk.links(mdReply.parseInline(text) as string, chat, github), [text, chat, github, v])
  return <span data-md><span dangerouslySetInnerHTML={{ __html: html }} /></span>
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

// How many wait for the turn's end and how long the oldest has (a stuck queue shows), ticking on its own.
function QueuedLine({ held }: { held: { at?: number }[] }) {
  const now = useNow(true), at = Math.min(...held.map((h) => h.at || Infinity))
  return <div data-slot="queued-status" role="status" className="text-center text-xs text-muted-foreground">{held.length} queued{at < Infinity ? `, oldest waiting ${ageOf(at, now)}` : ""}</div>
}
// The message box in root: a window in split view has two, one in each pane's chat-main.
const keepBoxFocus = (e: React.SyntheticEvent) => { if ((e.target as Element).closest?.('button[aria-label="Send"], button[aria-label="Stop"]')) e.preventDefault() }
const composerIn = (root: ParentNode | null = document) => (root ?? document).querySelector<HTMLTextAreaElement>('[data-slot="chat-dock"] textarea[aria-label="Message composer"]')

// Copy under a message (the row's look: next.css msg-controls). It is not needed to draw the screen, so its code loads
// with the first message; until then its room is held.
const copyOf = (text: string, what?: string) => <React.Suspense fallback={<span className="size-6" />}><MsgCopy text={text} what={what} /></React.Suspense>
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

export { composerIn, copyOf, HeldEdit, keepBoxFocus, markBox, Markdown, named, NearView, NO_NAMES, QueuedLine, QuoteBox, ReplyLine, replyNodes, sawPaths, sentBody }
export type { HeldEdits }
