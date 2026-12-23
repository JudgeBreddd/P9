// The PR view's Artifacts tab: what GitHub holds beside a pull request (its screenshots, its notes), drawn in P9's own
// Markdown. The page loads pictures from P9 only, so each one is asked of the daemon by its place in the artifact
// (git-actions.mjs artifactPicture), when it comes near the view, and put where the Markdown marked it.
import * as React from "react"
import { createPortal } from "react-dom"
import { ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { imgSrc, webLink } from "../helpers.mjs"
import type { GithubAnswer, MarkdownView } from "./github-reference-dialog"
import type { PictureAt } from "./picture-view"

const PictureView = React.lazy(() => import("./picture-view").then((m) => ({ default: m.PictureView })))

/** pictures: the ids of the GitHub pictures in body, in order; commit: the one it was published for. */
export type Artifact = { number: number; name: string; markdown: boolean; body: string; cut: boolean; commit: string | null; pictures: string[] }
type Shared = { url: string; picture: (artifact: number, n: number) => Promise<GithubAnswer>; why: (error?: string) => string; openLink: (url: string) => void; Markdown: MarkdownView }
type Pic = { src?: string; why?: string }

export function Artifacts({ list, head, ...shared }: { list: Artifact[]; head?: string } & Shared) {
  const order = React.useMemo(() => [...list].sort((a, b) => Number(b.name === "screenshots") - Number(a.name === "screenshots")), [list])
  const [number, setNumber] = React.useState<number | null>(null)
  const a = order.find((x) => x.number === number) ?? order[0]
  if (!a) return <p className="text-muted-foreground">No artifacts.</p>
  return <div data-slot="pr-artifacts" className="flex flex-col gap-3">
    {order.length > 1 && <div role="group" aria-label="Artifacts" className="flex flex-wrap gap-1 pointer-coarse:*:h-11">
      {order.map((x) => <Button key={x.number} type="button" variant={x === a ? "secondary" : "ghost"} size="sm" aria-pressed={x === a} className="max-w-full" onClick={() => setNumber(x.number)}>
        <span className="truncate">{x.name}</span></Button>)}
    </div>}
    {a.commit && head && a.commit !== head && <p className="text-xs text-muted-foreground">From an older commit, <code>{a.commit.slice(0, 7)}</code></p>}
    {/* body in the key: a changed artifact starts over, so no picture of the old one stays under the new text. */}
    {a.markdown ? <Page key={a.number + a.body} a={a} {...shared} /> : <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 break-words">{a.name}</span>
      <Button type="button" variant="outline" size="sm" onClick={() => shared.openLink(`${shared.url}/artifacts/${a.number}`)}>Open on GitHub<ExternalLink /></Button>
    </div>}
  </div>
}

function Page({ a, picture, why, openLink, Markdown }: { a: Artifact } & Shared) {
  const root = React.useRef<HTMLDivElement>(null)
  // The Markdown's places for pictures (helpers.mjs mdReply image), found again whenever it draws anew. Each keeps its
  // words in data-alt, and the picture is drawn into it.
  const [slots, setSlots] = React.useState<HTMLElement[]>([])
  React.useLayoutEffect(() => {
    const el = root.current
    if (!el) return
    const find = () => {
      const now = [...el.querySelectorAll<HTMLElement>("[data-md-image]")]
      for (const s of now) if (s.dataset.alt === undefined) { s.dataset.alt = s.textContent ?? ""; s.textContent = "" }
      setSlots((was) => was.length === now.length && was.every((s, i) => s === now[i]) ? was : now)
    }
    find()
    const o = new MutationObserver(find)
    o.observe(el, { childList: true, subtree: true })
    return () => o.disconnect()
  }, [])
  const [pics, setPics] = React.useState<Record<number, Pic>>({})
  const asked = React.useRef(new Set<number>())
  const load = (n: number) => {
    if (asked.current.has(n)) return
    asked.current.add(n)
    setPics((p) => ({ ...p, [n]: {} }))
    void picture(a.number, n).then((r) => {
      const b = r.body as { asset?: string; mimeType?: string; data?: string; error?: string } | undefined
      const src = r.status === 200 && b?.asset === a.pictures[n] ? imgSrc({ type: "image", mimeType: b.mimeType, data: b.data }) : null
      if (!src) asked.current.delete(n)
      setPics((p) => ({ ...p, [n]: src ? { src } : { why: r.status === 200 ? "This artifact changed on GitHub. Open the pull request again to see it." : why(b?.error) } }))
    })
  }
  const placeOf = (s: HTMLElement) => a.pictures.findIndex((id) => s.dataset.mdImage === "https://github.com/user-attachments/assets/" + id)
  const shown = [...new Set(slots.map(placeOf).filter((n) => n >= 0))]
  const [open, setOpen] = React.useState<PictureAt | null>(null)
  const go = (at: number) => { load(shown[at]); setOpen({ keys: shown.map(String), at, open: true }) }
  return <div ref={root}>
    <Markdown text={a.body} github />
    {a.cut && <p className="text-xs text-muted-foreground">Showing the first part. Open on GitHub shows the rest.</p>}
    {slots.map((s, i) => {
      const n = placeOf(s), alt = s.dataset.alt ?? ""
      return createPortal(n < 0 ? <Elsewhere href={s.dataset.mdImage ?? ""} alt={alt} openLink={openLink} />
        : <Picture slot={s} alt={alt || "Picture " + (n + 1)} pic={pics[n]} load={() => load(n)} view={() => go(shown.indexOf(n))} />, s, String(i))
    })}
    {open && <React.Suspense fallback={null}><PictureView label="Picture" over at={open} srcOf={(k) => pics[Number(k)]?.src ?? ""} onAt={go} onClose={() => setOpen((p) => p && { ...p, open: false })} /></React.Suspense>}
  </div>
}

// A picture P9 does not fetch (any other address): its words as a plain link.
function Elsewhere({ href, alt, openLink }: { href: string; alt: string; openLink: (url: string) => void }) {
  const u = webLink(href)
  return u ? <><Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => openLink(u.href)}>{alt || u.href}</Button>{alt && <span className="link-host"> ({u.host})</span>}</> : <>{alt}</>
}

function Picture({ slot, alt, pic, load, view }: { slot: HTMLElement; alt: string; pic?: Pic; load: () => void; view: () => void }) {
  const loadRef = React.useRef(load)
  loadRef.current = load
  React.useEffect(() => {
    if (pic) return
    if (typeof IntersectionObserver === "undefined") return loadRef.current()
    const o = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting)) loadRef.current() }, { root: slot.closest('[role="tabpanel"]'), rootMargin: "1000px 0px" })
    o.observe(slot)
    return () => o.disconnect()
  }, [slot, !pic]) // eslint-disable-line react-hooks/exhaustive-deps
  if (pic?.src) return <Button type="button" variant="ghost" data-slot="pr-picture" className="my-1 block h-auto max-w-full cursor-zoom-in p-0 pointer-coarse:h-auto"
    onClick={(e) => { e.preventDefault(); e.stopPropagation(); view() }}><img src={pic.src} alt={alt} className="max-w-full rounded-md border border-border" /></Button>
  return <span className="my-1 flex min-h-40 flex-col items-start justify-center gap-2 rounded-md border border-border p-3 text-xs text-muted-foreground">
    <span>{alt}</span>
    {pic?.why ? <><span role="alert" className="text-destructive">{pic.why}</span><Button type="button" variant="outline" size="sm" onClick={load}>Retry</Button></> : <span role="status">Reading the picture…</span>}
  </span>
}
