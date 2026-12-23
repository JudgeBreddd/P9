import * as React from "react"
import { ChevronsUpDownIcon, Maximize2Icon } from "lucide-react"
import { Button } from "@/components/ui/button"
import { mountVisual, KIND_NAMES } from "../artifact.mjs"

type Artifact = { kind: string; lang: string; mode: string; title: string; src: string }

// ponytail: one cap for every visual, desktop and phone (the spec's default); Show all lifts it for this one.
const CAP = 640

// A visual reply: an artifact block with no placement word, drawn where it sits in the reply at the chat's full width, in
// the same sandboxed frame as every artifact (artifact.mjs mountVisual: P9's theme, type and table style put in). Its height
// follows its content up to CAP; Show all lifts the cap, the full-screen button opens it in the artifact view (Esc returns).
// Loaded on its own, only when a reply has one, so it adds nothing to the page's startup.
export default function InlineVisual({ a, onFull }: { a: Artifact; onFull: () => void }) {
  const box = React.useRef<HTMLDivElement>(null)
  const [height, setHeight] = React.useState(0)
  const [all, setAll] = React.useState(false)
  const [error, setError] = React.useState("")
  React.useEffect(() => {
    const el = box.current
    if (!el) return
    setError("")
    const page = location.protocol === "p9:" ? "p9://frame/" : "/frame/"
    const frame = mountVisual(el, a, { page, base: new URL("/frame/", location.href).href, onHeight: (h: number) => setHeight(Math.ceil(h)),
      onState: (kind: string, text: string) => { if (kind === "error") setError(text || "It drew nothing.") } }) // a later "rendered" keeps it
    frame.className = "visual-frame block size-full"
    return () => frame.remove()
  }, [a])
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
