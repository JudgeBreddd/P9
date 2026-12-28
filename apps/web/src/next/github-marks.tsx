// Likely personal info in a pull request, marked in amber in its description, comments and the diff's added lines, with
// a count beside the tabs that leads to them. It only marks: it blocks nothing and sends nothing to GitHub. One can be
// dismissed for this pull request, which P9 keeps by a hash of it and its line: a line changed since is flagged again. The
// count comes from the text as read; the marks are drawn over whatever of it is on the page (CSS highlights), so no
// Markdown, comment or code is drawn differently for them.
import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { STAY, TOP } from "./view-frame"
import { TAP } from "./github-review"
import { finder, linesOf } from "./personal-info.mjs"
import { ownCall } from "./phone-chat.mjs"

type Place = { tab: "overview" | "comments" | "diff"; id?: string; file?: string; line?: number }
/** nth: which one it is of the same text in the same place. key: the same for the same one in a list read again.
 * on: which of the lines read it stands on. n, alike: which it is of the same text on lines alike in its place, and how many.
 * mark: the hash of what it is, "" where none can be made. Its line's number is not in it, as a push above moves that. */
type Hit = Place & { text: string; kind: string; where: string; nth: number; key: string; on: number; n: number; alike: { count: number }; mark: string }
const spot = (a: Place & { text: string }) => JSON.stringify([a.tab, a.id, a.file, a.line, a.text])
// Only a page on https or on this machine can hash; elsewhere nothing can be dismissed and everything stays flagged.
const markOf = async (is: string) => crypto.subtle ? [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(is)))].map((b) => b.toString(16).padStart(2, "0")).join("") : ""
const short = (text: string) => text.length > 80 ? text.slice(0, 80) + "…" : text
// Dismiss and Undo leave the next one under the same button: a double click or a held key must not take that one too.
const once = (act: () => void) => ({ onClick: (e: React.MouseEvent) => { if (e.detail < 2) act() }, onKeyDown: (e: React.KeyboardEvent) => { if (e.repeat) e.preventDefault() } })
const ALL = "p9-personal", ONE = "p9-personal-one"
// One list of marks for the page, which every open view adds its own to and takes only its own from.
function marksOf(name: string) {
  let h = CSS.highlights.get(name)
  if (!h) { h = new Highlight(); h.priority = name === ONE ? 1 : 0; CSS.highlights.set(name, h) }
  return h
}

// An element's text as a reader sees it, a line break between two blocks, and where each of its text nodes starts in it.
const BLOCK = "p,li,td,th,h1,h2,h3,h4,h5,h6,pre,div,blockquote,summary,button,article"
function textOf(root: Element) {
  const walk = document.createTreeWalker(root, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT), nodes: { node: Text; at: number }[] = []
  let text = "", block: Element | null = null
  while (walk.nextNode()) {
    const n = walk.currentNode
    if (!(n instanceof Text)) { if (n.nodeName === "BR") text += "\n"; continue }
    const own = n.parentElement!.closest(BLOCK)
    if (block && own !== block) text += "\n"
    block = own; nodes.push({ node: n, at: text.length }); text += n.data
  }
  return { text, nodes }
}
function rangeOf(nodes: { node: Text; at: number }[], from: number, to: number) {
  const first = nodes.findLast((n) => n.at <= from)!, last = nodes.findLast((n) => n.at < to)!, r = document.createRange()
  r.setStart(first.node, Math.min(from - first.at, first.node.length)); r.setEnd(last.node, Math.min(to - last.at, last.node.length))
  return r
}

export function PersonalMarks({ repo, number, children, body, comments, waiting, old, textCut, files, diffCut, diffFailed, retry, panel, tab, show }: {
  repo: string
  number: number
  /** The tabs: the count stands on their line, whichever is open. */
  children: React.ReactNode
  body: string
  comments: { id: string | number; body: string; author: string }[]
  /** More comments may still come. */
  waiting: boolean
  /** They could not be read again: these are the ones from before. */
  old: boolean
  /** Some comments were not read, or a long text was cut (git-actions.mjs reference). */
  textCut: boolean
  /** The diff's files; null until it is read. */
  files: { path: string; rows: { kind: string; text: string; line?: number }[] }[] | null
  diffCut: boolean
  diffFailed: boolean
  retry: () => void
  /** Where the tabs are drawn: each piece of text to mark in it has data-pr-text, its tab's name. */
  panel: React.RefObject<HTMLDivElement | null>
  tab: string
  show: (at: Place) => void
}) {
  const [words, setWords] = React.useState<string | null>(null)
  const [noWords, setNoWords] = React.useState(false)
  const [gone, setGone] = React.useState<Set<string> | null>(null) // the marks dismissed here; null until they are read
  const [keeps, setKeeps] = React.useState<"" | "yes" | "failed">("") // whether this P9 keeps them
  React.useEffect(() => {
    let on = true
    // His own list, on this machine. A P9 too old to keep one, or a window that is not on one, has none to check.
    ownCall("prWords").catch(() => ({})).then((r: { status?: number; body?: { words?: unknown } }) => { if (!on) return
      setWords(r.status === 200 && typeof r.body?.words === "string" ? r.body.words : ""); setNoWords(r.status !== 200 && r.status !== 404) })
    ownCall("prDismissed", { repo, number }).catch(() => ({})).then((r: { status?: number; body?: { keys?: unknown } }) => { if (!on) return
      const keys = r.status === 200 && Array.isArray(r.body?.keys) ? r.body.keys : null
      setGone(new Set(keys)); setKeeps(keys ? "yes" : r.status === 404 ? "" : "failed") })
    return () => { on = false }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const find = React.useMemo(() => words === null ? null : finder(words), [words])
  const found = React.useMemo(() => {
    const out: Hit[] = [], lines = new Map<string, number>(), alike = new Map<string, { count: number }>()
    if (!find) return { out, lines }
    const add = (text: string, where: string, at: Place) => {
      const seen = new Map<string, number>(), its = find(text), rows = linesOf(text, its)
      for (const [i, x] of its.entries()) { const nth = seen.get(x.text) ?? 0; seen.set(x.text, nth + 1)
        // The same text twice on one line, or on two lines alike, is told apart by its order: each is dismissed alone.
        const on = lines.get(rows[i]) ?? lines.size; lines.set(rows[i], on)
        const is = JSON.stringify([at.tab, at.id ?? at.file, on, x.text]), same = alike.get(is) ?? { count: 0 }; alike.set(is, same)
        out.push({ ...at, text: x.text, kind: x.kind, where, nth, key: spot({ ...at, text: x.text }) + nth, on, n: same.count++, alike: same, mark: "" }) }
    }
    add(body, "the description", { tab: "overview" })
    for (const c of comments) add(c.body, `a comment by ${c.author || "a GitHub user"}`, { tab: "comments", id: String(c.id) })
    for (const f of files ?? []) for (const r of f.rows) if (r.kind === "add") add(r.text, `${f.path}:${r.line}`, { tab: "diff", file: f.path, line: r.line })
    return { out, lines }
  }, [find, body, comments, files])
  const [marked, setMarked] = React.useState<{ of: typeof found | null; hits: Hit[] }>({ of: null, hits: [] })
  React.useEffect(() => {
    let on = true
    // A line is hashed once, however many stand on it. How many are alike is in the hash too: when one of them goes, which
    // one it was cannot be told, so all of them are flagged again.
    void Promise.all([...found.lines.keys()].map(markOf)).then((line) => Promise.all(found.out.map(async (h) =>
      ({ ...h, mark: await markOf(JSON.stringify([h.tab, h.id ?? h.file, line[h.on], h.text, h.n, h.alike.count])) })))).then((hits) => { if (on) setMarked({ of: found, hits }) })
    return () => { on = false }
  }, [found])
  const { hits } = marked
  const [open, away] = React.useMemo(() => gone ? [hits.filter((h) => !gone.has(h.mark)), hits.filter((h) => gone.has(h.mark))] : [[], []], [hits, gone])
  const [back, setBack] = React.useState(false) // stepping through the dismissed ones instead
  const over = back && away.length > 0, list = over ? away : open

  // Kept by its key, not its place: what is read later goes before it in the list, and the step stays on what it named.
  const [step, setStep] = React.useState({ key: "", press: 0 })
  const [shown, setShown] = React.useState<"" | "not" | "maybe">("")
  const at = list.findIndex((h) => h.key === step.key), hit = list[at] as Hit | undefined
  const goTo = React.useRef("") // the key of the one to scroll to once it is on the page
  const twins = hit ? hits.filter((h) => spot(h) === spot(hit)).length : 0
  React.useEffect(() => {
    const root = panel.current
    if (!root || !find || !CSS.highlights) return // ponytail: a browser without highlights has the count and the steps, no amber
    let frame = 0, late: ReturnType<typeof setTimeout> | undefined, mine: [string, Range][] = []
    const clear = () => { for (const [name, r] of mine) CSS.highlights.get(name)?.delete(r); mine = [] }
    const draw = () => {
      frame = 0
      const ranges: Range[] = [], drawn = new Map<string, Range[]>(), read = new Map<string, Hit[]>()
      for (const el of root.querySelectorAll<HTMLElement>("[data-pr-text]")) {
        if (el.closest("[hidden]")) continue // a tab kept while another shows
        const { text, nodes } = textOf(el), its = find(text)
        if (!its.length) continue
        const line = el.closest<HTMLElement>("[data-line]")?.dataset.line
        const place = { tab: el.dataset.prText as Place["tab"], id: el.dataset.prId, file: el.closest<HTMLElement>("[data-file]")?.dataset.file, line: line ? Number(line) : undefined }
        for (const x of its) { const k = spot({ ...place, text: x.text }); drawn.set(k, [...drawn.get(k) ?? [], rangeOf(nodes, x.at, x.at + x.text.length)]) }
      }
      for (const h of hits) if (drawn.has(spot(h))) read.set(spot(h), [...read.get(spot(h)) ?? [], h])
      // A dismissed one is not marked. Where the page shows fewer copies than were read, all of them must be dismissed.
      for (const [k, rs] of drawn) { const own = read.get(k) ?? [], off = (h: Hit) => !!gone?.has(h.mark)
        ranges.push(...rs.filter((_, i) => own.length === rs.length ? !off(own[i]) : !own.length || !own.every(off))) }
      const here = hit ? drawn.get(spot(hit)) ?? [] : []
      // The source can hold a copy the page does not show (a link's address): then which one it is cannot be told.
      const one = hit && (here[hit.nth] ?? here.at(-1))
      clear(); mine = ranges.map((r) => [ALL, r]); if (one) mine.push([ONE, one])
      for (const [name, r] of mine) marksOf(name).add(r)
      if (one) setShown(here.length === twins ? "" : "maybe")
      if (!one || goTo.current !== hit.key) return
      goTo.current = ""
      const target = one.startContainer.parentElement
      const closed = "details:not([open])"
      for (let section = target?.closest<HTMLDetailsElement>(closed); section && root.contains(section); section = section.closest<HTMLDetailsElement>(closed)) section.open = true
      const middle = (a: number, size: number, b: number, whole: number) => a + size / 2 - b - whole / 2
      const scroller = root.closest("[data-keep-scroll]") ?? root // in a tab and on a phone, the whole view
      for (let e = target; e && scroller.contains(e); e = e.parentElement) {
        const r = one.getBoundingClientRect(), b = e.getBoundingClientRect()
        e.scrollTop += middle(r.top, r.height, b.top, b.height)
        if (r.right > b.right || r.left < b.left) e.scrollLeft += middle(r.left, r.width, b.left, b.width)
      }
    }
    const again = () => { frame ||= requestAnimationFrame(draw) }
    const watch = new MutationObserver(again)
    watch.observe(root, { childList: true, subtree: true, characterData: true })
    again()
    if (hit && goTo.current === hit.key) late = setTimeout(() => { if (goTo.current === hit.key) setShown("not") }, 1500)
    return () => { watch.disconnect(); cancelAnimationFrame(frame); clearTimeout(late); clear() }
  }, [find, step, !hit, twins, tab, hits, gone]) // eslint-disable-line react-hooks/exhaustive-deps

  const go = (h: Hit) => { goTo.current = h.key; setShown(""); setStep((s) => ({ key: h.key, press: s.press + 1 })); show(h) }
  const by = (n: number) => go(list[(at + n + list.length) % list.length])
  const [note, setNote] = React.useState("")
  const last = React.useRef("") // the newest one dismissed here: what a slip would want back first
  const keep = async (h: Hit, on: boolean) => {
    const put = (is: boolean) => setGone((was) => { const now = new Set(was); if (is) now.add(h.mark); else now.delete(h.mark); return now })
    setNote(""); put(on)
    const r = await ownCall("prDismissed", { repo, number, key: h.mark, on }).catch(() => null)
    if (r?.status !== 200) { put(!on); setNote(`${on ? "Not dismissed" : "Still dismissed"}: ${short(h.text)}. P9 did not take it. Try again in a moment.`) }
  }
  const dismiss = (h: Hit) => { const rest = open.filter((x) => x !== h); last.current = h.mark; void keep(h, true); if (rest.length) go(rest[at % rest.length]) }
  const reading = !find || !gone || marked.of !== found || waiting || (!files && !diffFailed)
  const not = [diffCut && "The diff is longer than P9 reads, so the rest of it was not checked.", diffFailed && "The diff could not be read, so it was not checked.",
    old && "Newer comments could not be read, so they were not checked.", textCut && "Some comments, or the end of a long text, were not read, so they were not checked.", noWords && "Your own words could not be read, so they were not checked.", keeps === "failed" && "What you dismissed could not be read, so all of it shows."].filter(Boolean).join(" ")
  return <>
    <div className={cn("flex shrink-0 items-center gap-2 border-b border-border", TOP)}>
      {children}
      {open.length > 0 && <Button type="button" variant="ghost" size="xs" data-slot="pr-marks-count" title="Likely personal info: show it" onClick={() => { setBack(false); go((!over && hit) || open[0]) }}
        className={cn("shrink-0 px-0 hover:bg-transparent", TAP)}>
        <b className="rounded-full border border-(--status-amber-line) bg-(--status-amber-bg) px-2 py-0.5 font-medium text-(--status-amber)">{open.length}{reading && "+"} <span className="max-sm:hidden">{open.length === 1 ? "thing " : "things "}</span>to check</b>
      </Button>}
    </div>
    {(!open.length || hit || away.length > 0 || not || note) && <section aria-label="Personal info check" data-slot="pr-marks" className={cn("flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground pointer-coarse:gap-y-2", (hit?.tab === tab || (note && tab !== "checks")) && STAY)}>
      {hit ? <>
        {list.length > 1 && <Button type="button" variant="outline" size="icon-xs" className={TAP} aria-label="Previous thing to check" onClick={() => by(-1)}><ChevronLeft /></Button>}
        {list.length > 1 && <Button type="button" variant="outline" size="icon-xs" className={TAP} aria-label="Next thing to check" onClick={() => by(1)}><ChevronRight /></Button>}
        {over ? <Button type="button" variant="outline" size="xs" className={TAP} {...once(() => { setBack(false); void keep(hit, false) })}>Undo</Button>
          : keeps && hit.mark && <Button type="button" variant="outline" size="xs" className={TAP} {...once(() => dismiss(hit))}>Dismiss</Button>}
        <span role="status" className="min-w-0 wrap-anywhere">{over && "Dismissed, "}{at + 1} of {list.length}. {hit.kind} in {hit.where}: <code className="font-mono text-foreground">{short(hit.text)}</code>
          {shown === "not" && " It is not on the page as shown: it may be in a link, a hidden note or a folded thread. Open on GitHub shows the source."}
          {shown === "maybe" && " The page does not show every copy of it, so the one marked may be another. Open on GitHub shows the source."}</span>
      </> : !open.length && <span role="status">{reading ? "Checking for personal info…" : away.length ? "Nothing left to check. It can miss things." : "Nothing found in the description, comments or added lines. It can miss things."}</span>}
      {away.length > 0 && <Button type="button" variant="ghost" size="xs" className={TAP} aria-pressed={over} onClick={() => { setBack(!over); if (!over) go(away.find((h) => h.mark === last.current) ?? away[0]) }}>{away.length} dismissed</Button>}
      {note && <span role="alert" className="text-destructive">{note}</span>}
      {not && <span data-slot="pr-marks-not">{not}</span>}
      {diffFailed && <Button type="button" variant="ghost" size="xs" className={TAP} onClick={retry}>Read the diff again</Button>}
    </section>}
  </>
}
