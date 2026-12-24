// Likely personal info in a pull request, marked in amber in its description, comments and the diff's added lines, with
// a count at the top that steps through them. It only marks: it blocks nothing, changes nothing and sends nothing. The
// count comes from the text as read; the marks are drawn over whatever of it is on the page (CSS highlights), so no
// Markdown, comment or code is drawn differently for them.
import * as React from "react"
import { ChevronLeft, ChevronRight } from "lucide-react"
import { Button } from "@/components/ui/button"
import { finder } from "./personal-info.mjs"
import { ownCall } from "./phone-chat.mjs"

type Place = { tab: "overview" | "comments" | "diff"; id?: string; file?: string; line?: number }
/** nth: which one it is of the same text in the same place. */
type Hit = Place & { text: string; kind: string; where: string; nth: number }
const same = (a: Place & { text: string }, b: Place & { text: string }) => a.tab === b.tab && a.text === b.text && a.id === b.id && a.file === b.file && a.line === b.line
const ALL = "p9-personal", ONE = "p9-personal-one"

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

export function PersonalMarks({ body, comments, waiting, textCut, files, diffCut, diffFailed, retry, panel, tab, show }: {
  body: string
  comments: { id: string | number; body: string; author: string }[]
  /** More comments may still come. */
  waiting: boolean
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
  React.useEffect(() => {
    let on = true
    // His own list, on this machine. A P9 too old to keep one, or a window that is not on one, has none to check.
    ownCall("prWords").catch(() => ({})).then((r: { status?: number; body?: { words?: unknown } }) => { if (!on) return
      setWords(r.status === 200 && typeof r.body?.words === "string" ? r.body.words : ""); setNoWords(r.status !== 200 && r.status !== 404) })
    return () => { on = false }
  }, [])
  const find = React.useMemo(() => words === null ? null : finder(words), [words])
  const hits = React.useMemo(() => {
    if (!find) return []
    const out: Hit[] = [], add = (text: string, where: string, at: Place) => {
      const seen = new Map<string, number>()
      for (const x of find(text)) { const nth = seen.get(x.text) ?? 0; seen.set(x.text, nth + 1); out.push({ ...at, text: x.text, kind: x.kind, where, nth }) }
    }
    add(body, "the description", { tab: "overview" })
    for (const c of comments) add(c.body, `a comment by ${c.author || "a GitHub user"}`, { tab: "comments", id: String(c.id) })
    for (const f of files ?? []) for (const r of f.rows) if (r.kind === "add") add(r.text, `${f.path}:${r.line}`, { tab: "diff", file: f.path, line: r.line })
    return out
  }, [find, body, comments, files])

  const [at, setAt] = React.useState(-1)
  const [unseen, setUnseen] = React.useState(false)
  const hit = hits[at] as Hit | undefined
  const goTo = React.useRef<Hit | null>(null) // the one to scroll to once it is on the page
  const key = hit && `${hit.tab} ${hit.id} ${hit.file} ${hit.line} ${hit.nth} ${hit.text}`
  React.useEffect(() => {
    const root = panel.current
    if (!root || !find || !CSS.highlights) return // ponytail: a browser without highlights has the count and the steps, no amber
    let frame = 0, late: ReturnType<typeof setTimeout> | undefined, mine: Highlight[] = []
    const clear = () => { for (const [name, h] of [[ALL, mine[0]], [ONE, mine[1]]] as const) if (h && CSS.highlights.get(name) === h) CSS.highlights.delete(name) }
    const draw = () => {
      frame = 0
      const ranges: Range[] = [], here: Range[] = []
      for (const el of root.querySelectorAll<HTMLElement>("[data-pr-text]")) {
        if (el.closest("[hidden]")) continue // a tab kept while another shows
        const { text, nodes } = textOf(el), found = find(text)
        if (!found.length) continue
        const line = el.closest<HTMLElement>("[data-line]")?.dataset.line
        const place = { tab: el.dataset.prText as Place["tab"], id: el.dataset.prId, file: el.closest<HTMLElement>("[data-file]")?.dataset.file, line: line ? Number(line) : undefined }
        for (const x of found) { const r = rangeOf(nodes, x.at, x.at + x.text.length); ranges.push(r); if (hit && same({ ...place, text: x.text }, hit)) here.push(r) }
      }
      const one = hit && here[hit.nth]
      clear(); mine = [new Highlight(...ranges), new Highlight(...(one ? [one] : []))]; mine[1].priority = 1
      CSS.highlights.set(ALL, mine[0]); CSS.highlights.set(ONE, mine[1])
      if (one) setUnseen(false)
      if (!one || goTo.current !== hit) return
      goTo.current = null
      const middle = (a: number, size: number, b: number, whole: number) => a + size / 2 - b - whole / 2
      for (let e = one.startContainer.parentElement; e && root.contains(e); e = e.parentElement) {
        const r = one.getBoundingClientRect(), b = e.getBoundingClientRect()
        e.scrollTop += middle(r.top, r.height, b.top, b.height)
        if (r.right > b.right || r.left < b.left) e.scrollLeft += middle(r.left, r.width, b.left, b.width)
      }
    }
    const again = () => { frame ||= requestAnimationFrame(draw) }
    const watch = new MutationObserver(again)
    watch.observe(root, { childList: true, subtree: true, characterData: true })
    again()
    if (hit && goTo.current === hit) late = setTimeout(() => { if (goTo.current === hit) setUnseen(true) }, 1500)
    return () => { watch.disconnect(); cancelAnimationFrame(frame); clearTimeout(late); clear() }
  }, [find, key, tab]) // eslint-disable-line react-hooks/exhaustive-deps

  const step = (by: number) => { const n = at < 0 ? 0 : (at + by + hits.length) % hits.length, h = hits[n]; goTo.current = h; setUnseen(false); setAt(n); show(h) }
  const reading = !find || waiting || (!files && !diffFailed)
  const not = [diffCut && "The diff is longer than P9 reads, so the rest of it was not checked.", diffFailed && "The diff could not be read, so it was not checked.",
    textCut && "Some comments, or the end of a long text, were not read, so they were not checked.", noWords && "Your own words could not be read, so they were not checked."].filter(Boolean).join(" ")
  return <section aria-label="Personal info check" data-slot="pr-marks" className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground pointer-coarse:*:data-[slot=button]:size-11">
    {hits.length > 0 ? <>
      <b className="rounded-full border border-(--status-amber-line) bg-(--status-amber-bg) px-2 py-0.5 font-medium text-(--status-amber)">{hits.length === 1 ? "1 thing" : `${hits.length} things`} to check{reading && " so far"}</b>
      {hits.length > 1 && <Button type="button" variant="outline" size="icon-xs" aria-label="Previous thing to check" onClick={() => step(-1)}><ChevronLeft /></Button>}
      <Button type="button" variant="outline" size="icon-xs" aria-label="Next thing to check" onClick={() => step(1)}><ChevronRight /></Button>
      {hit ? <span role="status" className="min-w-0 wrap-anywhere">{at + 1} of {hits.length}. {hit.kind} in {hit.where}: <code className="font-mono text-foreground">{hit.text.length > 80 ? hit.text.slice(0, 80) + "…" : hit.text}</code>
        {unseen && " It is not on the page as shown: it may be in a link, a hidden note or a folded thread. Open on GitHub shows the source."}</span> : <span>Likely personal info.</span>}
    </> : <span role="status">{reading ? "Checking for personal info…" : "Nothing found by the check. It can miss things."}</span>}
    {not && <span data-slot="pr-marks-not">{not}</span>}
    {diffFailed && <Button type="button" variant="ghost" size="xs" className="pointer-coarse:w-auto!" onClick={retry}>Read the diff again</Button>}
  </section>
}
