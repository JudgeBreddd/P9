import * as React from "react"
import { ChevronsUpDownIcon, Maximize2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { KIND_NAMES } from "../artifact.mjs"
import { mountVisual } from "../artifact-frame.mjs"

type Artifact = { kind: string; lang: string; mode: string; title: string; src: string; closed?: boolean }

// ponytail: one cap for every visual, desktop and phone (the spec's default); Show all lifts it for this one.
const CAP = 640, MAX = 8000

// A visual reply: an artifact block with no placement word, drawn where it sits in the reply at the chat's full width, in
// the same sandboxed frame as every artifact (artifact.mjs mountVisual: P9's theme, type and table style put in). Its height
// follows its content up to CAP; Show all lifts the cap, the full-screen button opens it in the artifact view (Esc returns).
// Loaded on its own, only when a reply has one, so it adds nothing to the page's startup.
// onError, when given, hears its error once it has one (so a visual that broke mid-turn reports when the turn ends).
// pics: the daemon's copies of local pictures the visual names, by src (chat.mjs visualImages); srcOf draws one (a data:
// address, or '' while a shot: is read). Each <img src> named there is drawn from its copy: the frame loads nothing itself.
export default function InlineVisual({ a: given, pics, srcOf, onFull, onError }: { a: Artifact; pics?: Record<string, string>; srcOf?: (key: string) => string; onFull: () => void; onError?: (error: string) => void }) {
  const drawn = pics && srcOf ? Object.values(pics).map(srcOf).join() : "" // which copies are read yet: '' while a shot: loads
  const a = React.useMemo(() => pics && srcOf ? { ...given, src: given.src.replace(/(<img\b[^>]*?\bsrc\s*=\s*)(["'])([^"'<>]+)\2/gi, (m, at, q, src) => (pics[src] && srcOf(pics[src])) ? at + q + srcOf(pics[src]) + q : m) } : given, [given, drawn]) // eslint-disable-line react-hooks/exhaustive-deps
  const box = React.useRef<HTMLDivElement>(null)
  const [height, setHeight] = React.useState(0)
  const [all, setAll] = React.useState(false)
  const [error, setError] = React.useState("")
  const [fault, setFault] = React.useState("")
  React.useEffect(() => {
    const el = box.current
    if (!el || a.closed === false) return // a block still being written: drawn once it closes (half a graph would fail)
    setError(""), setFault("")
    const page = location.protocol === "p9:" ? "p9://frame/" : "/frame/"
    let grew = { over: 0, at: 0 } // per frame: a new one starts over
    const frame = mountVisual(el, a, { page, base: new URL("/frame/", location.href).href, onHeight: (h: number) => {
        // A page as tall as its window reports the frame's height plus its margins, so following it grows without end: the
        // same overshoot again, answering our own resize at once, stops it. A page that grows by the same step on a click
        // answers later, so it still grows. MAX bounds any other page that grows with its frame.
        const over = Math.ceil(h) - frame.clientHeight, now = performance.now()
        if (over > 0 && over === grew.over && now - grew.at < 200) return
        grew = { over, at: now }
        setHeight(Math.min(Math.ceil(h), MAX))
      },
      // a later "rendered" keeps it. Only the page's own error is the agent's to fix: P9's own lines (a link that left the
      // frame, a runtime or the style kit that did not load) show here but are not reported.
      onState: (kind: string, text: string, own?: boolean) => { if (kind === "error") setError(text || "It drew nothing."), setFault(own ? text || "It drew nothing." : "") } })
    frame.className = "visual-frame block size-full"
    return () => frame.remove()
  }, [a.kind, a.lang, a.src, a.closed]) // eslint-disable-line react-hooks/exhaustive-deps -- a new object per streamed chunk, the same visual
  const report = React.useRef(onError)
  report.current = onError
  React.useEffect(() => { if (fault) report.current?.(fault) }, [fault, !!onError])
  const tall = height > CAP
  return (
    <figure data-slot="visual" data-no-quote className="my-3 w-full min-w-0">
      <figcaption className="flex min-w-0 items-center gap-2 pb-1.5 text-xs text-muted-foreground">
        <span className="min-w-0 truncate font-medium text-foreground">{a.title}</span>
        <span className="shrink-0">{(KIND_NAMES as Record<string, string>)[a.kind] ?? a.kind}</span>
        <span className="flex-1" />
        {tall && (
          <Button type="button" variant="ghost" size="xs" aria-pressed={all} onClick={() => setAll(!all)} className="h-6 gap-1 px-1.5 text-muted-foreground hover:text-foreground">
            <ChevronsUpDownIcon className="size-3.5" /> {all ? "Show less" : "Show all"}
          </Button>
        )}
        <Button type="button" variant="ghost" size="icon-xs" onClick={onFull} aria-label={`Full screen: ${a.title}`} title="Full screen" className="text-muted-foreground hover:text-foreground">
          <Maximize2Icon className="size-3.5" />
        </Button>
      </figcaption>
      <div ref={box} className="min-h-16 overflow-hidden rounded-lg border border-border" style={{ height: height ? (all ? height : Math.min(height, CAP)) + 2 : undefined }} />
      {error && <p role="alert" className="mt-1.5 text-xs text-destructive">This visual failed: {error}</p>}
    </figure>
  )
}
