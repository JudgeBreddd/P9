// The PR view's Artifacts tab: what GitHub holds beside a pull request (its screenshots, its notes), drawn in P9's own
// Markdown. The page loads pictures from P9 only, so each one is asked of the daemon by its place in the artifact
// (git-actions.mjs artifactPicture), when it comes near the view, and put where the Markdown marked it.
import * as React from "react"
import { createPortal } from "react-dom"
import { ExternalLink } from "lucide-react"
import { Button } from "@/components/ui/button"
import { cn } from "@/lib/utils"
import { imgSrc, webLink } from "../helpers.mjs"
import type { GithubAnswer, MarkdownView } from "./github-reference-dialog"
import { TAP, TAPS } from "./github-review"
import type { PictureAt } from "./picture-view"

const PictureView = React.lazy(() => import("./picture-view").then((m) => ({ default: m.PictureView })))

/** pictures: the ids of the GitHub pictures in body, in order; commit: the one it was published for. */
export type Artifact = { number: number; name: string; markdown: boolean; body: string; cut: boolean; commit: string | null; pictures: string[] }
type Shared = { url: string; pictures: Pictures; openLink: (url: string) => void; Markdown: MarkdownView }
type Pic = { src?: string; why?: string }
type Wanted = { asset: string; artifact: number; n: number; pressed?: boolean }
type Pictures = { of: Record<string, Pic | undefined>; load: (w: Wanted) => void; drop: () => void }

// Pictures asked for at once, so the app's other reads keep free connections, and how much is loaded without a press.
const AT_ONCE = 3, KEEP = 100 * 1024 * 1024

/** The view's pictures by asset id, kept while it is open, so another tab or artifact and back asks for nothing again. */
export function usePictures(picture: (artifact: number, n: number) => Promise<GithubAnswer>, why: (error?: string) => string): Pictures {
  const [of, setOf] = React.useState<Pictures["of"]>({})
  const q = React.useRef({ waiting: [] as Wanted[], open: new Set<string>(), done: new Set<string>(), size: 0 }).current
  const set = (asset: string, pic?: Pic) => setOf((p) => ({ ...p, [asset]: pic }))
  const next = () => {
    while (q.open.size < AT_ONCE && q.waiting.length) {
      const w = q.waiting.shift()!
      if (!w.pressed && q.size >= KEEP) { set(w.asset, { why: "Not loaded: this pull request has a lot of large pictures." }); continue }
      q.open.add(w.asset)
      void picture(w.artifact, w.n).catch((): GithubAnswer => ({})).then((r) => {
        const b = r.body as { asset?: string; mimeType?: string; data?: string; error?: string } | undefined
        const src = r.status === 200 && b?.asset === w.asset ? imgSrc({ type: "image", mimeType: b.mimeType, data: b.data }) : null
        q.open.delete(w.asset)
        if (src) { q.done.add(w.asset); q.size += src.length }
        set(w.asset, src ? { src } : { why: r.status === 200 ? "This artifact changed on GitHub. Open the pull request again to see it." : why(b?.error) })
        next()
      })
    }
  }
  return { of,
    // One the person pressed for goes first, then the highest on the page: the browser says which are near the view in no
    // order, so all of those are let in before the first is asked for.
    load: (w) => {
      if (q.open.has(w.asset) || q.done.has(w.asset)) return
      q.waiting = [...q.waiting.filter((x) => x.asset !== w.asset), w].sort((x, y) => Number(!!y.pressed) - Number(!!x.pressed) || x.n - y.n)
      set(w.asset, {}); setTimeout(next)
    },
    // Their artifact is no longer shown: the ones still waiting are not asked for.
    drop: () => { for (const w of q.waiting.splice(0)) set(w.asset) } }
}

export function Artifacts({ list, head, number, choose, ...shared }: { list: Artifact[]; head?: string; number: number | null; choose: (n: number) => void } & Shared) {
  const order = React.useMemo(() => [...list].sort((a, b) => Number(b.name === "screenshots") - Number(a.name === "screenshots")), [list])
  const a = order.find((x) => x.number === number) ?? order[0]
  if (!a) return <p className="text-muted-foreground">No artifacts.</p>
  return <div data-slot="pr-artifacts" className="flex flex-col gap-3">
    {order.length > 1 && <div role="group" aria-label="Artifacts" className={cn("flex flex-wrap gap-1 pointer-coarse:gap-2 pointer-coarse:pt-1", TAPS)}>
      {order.map((x) => <Button key={x.number} type="button" variant={x === a ? "secondary" : "ghost"} size="sm" aria-pressed={x === a} className="max-w-full" onClick={() => choose(x.number)}>
        <span className="truncate">{x.name}</span></Button>)}
    </div>}
    {a.commit && head && a.commit !== head && <p className="text-xs text-muted-foreground">From an older commit, <code>{a.commit.slice(0, 7)}</code></p>}
    {/* body in the key: a changed artifact starts over, so no picture of the old one stays under the new text. */}
    {a.markdown ? <Page key={a.number + a.body} a={a} {...shared} /> : <div className="flex flex-wrap items-center gap-2">
      <span className="min-w-0 break-words">{a.name}</span>
      <Button type="button" variant="outline" size="sm" className={TAP} onClick={() => shared.openLink(`${shared.url}/artifacts/${a.number}`)}>Open on GitHub<ExternalLink /></Button>
    </div>}
  </div>
}

function Page({ a, pictures, openLink, Markdown }: { a: Artifact } & Shared) {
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
  const pic = (n: number) => pictures.of[a.pictures[n]]
  const load = (n: number, pressed?: boolean) => pictures.load({ asset: a.pictures[n], artifact: a.number, n, pressed })
  const drop = React.useRef(pictures.drop)
  React.useEffect(() => () => drop.current(), [])
  const placeOf = (s: HTMLElement) => a.pictures.findIndex((id) => s.dataset.mdImage === "https://github.com/user-attachments/assets/" + id)
  const shown = [...new Set(slots.map(placeOf).filter((n) => n >= 0))]
  const [open, setOpen] = React.useState<PictureAt | null>(null)
  const go = (at: number) => { load(shown[at], true); setOpen({ keys: shown.map(String), at, open: true }) }
  return <div ref={root}>
    <Markdown text={a.body} github />
    {a.cut && <p className="text-xs text-muted-foreground">Showing the first part. Open on GitHub shows the rest.</p>}
    {slots.map((s, i) => {
      const n = placeOf(s), alt = s.dataset.alt ?? ""
      return createPortal(n < 0 ? <Elsewhere linked={!!s.closest("a")} href={s.dataset.mdImage ?? ""} alt={alt} openLink={openLink} />
        : <Picture slot={s} alt={alt || "Picture " + (n + 1)} pic={pic(n)} load={(pressed) => load(n, pressed)} view={() => go(shown.indexOf(n))} />, s, String(i))
    })}
    {open && <React.Suspense fallback={null}><PictureView label="Picture" over at={open} srcOf={(k) => pic(Number(k))?.src ?? ""} onAt={go} onClose={() => setOpen((p) => p && { ...p, open: false })} /></React.Suspense>}
  </div>
}

// A picture can sit inside a link: a press on it shows or retries the picture and does not open the link as well.
const only = (e: React.MouseEvent, act: () => void) => { e.preventDefault(); e.stopPropagation(); act() }

// A picture P9 does not fetch (any other address): its words as a plain link. In a link, such as a build badge, they are that
// link's words, so a press opens where it leads.
function Elsewhere({ href, alt, linked, openLink }: { linked: boolean; href: string; alt: string; openLink: (url: string) => void }) {
  const u = webLink(href)
  if (linked) return <>{alt || u?.href}</>
  return u ? <><Button type="button" variant="link" size="sm" className="h-auto p-0" onClick={() => openLink(u.href)}>{alt || u.href}</Button>{alt && <span className="link-host"> ({u.host})</span>}</> : <>{alt}</>
}

function Picture({ slot, alt, pic, load, view }: { slot: HTMLElement; alt: string; pic?: Pic; load: (pressed?: boolean) => void; view: () => void }) {
  const loadRef = React.useRef(load)
  loadRef.current = load
  React.useEffect(() => {
    if (pic) return
    if (typeof IntersectionObserver === "undefined") return loadRef.current()
    const o = new IntersectionObserver((hits) => { if (hits.some((h) => h.isIntersecting)) loadRef.current() }, { root: slot.closest('[data-keep-scroll]'), rootMargin: "1000px 0px" })
    o.observe(slot)
    return () => o.disconnect()
  }, [slot, !pic]) // eslint-disable-line react-hooks/exhaustive-deps
  if (pic?.src) return <Button type="button" variant="ghost" data-slot="pr-picture" className="my-1 block h-auto max-w-full cursor-zoom-in p-0 pointer-coarse:h-auto"
    onClick={(e) => only(e, view)}><img src={pic.src} alt={alt} className="max-w-full rounded-md border border-border" /></Button>
  return <span className="my-1 flex min-h-40 flex-col items-start justify-center gap-2 rounded-md border border-border p-3 text-xs text-muted-foreground">
    <span>{alt}</span>
    {pic?.why ? <><span role="alert" className="text-destructive">{pic.why}</span><Button type="button" variant="outline" size="sm" onClick={(e) => only(e, () => load(true))}>Retry</Button></> : <span role="status">Reading the picture…</span>}
  </span>
}
