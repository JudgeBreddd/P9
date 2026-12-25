import { useEffect, useRef, useState } from "react"
import { Popover, PopoverContent } from "@/components/ui/popover"
import { CHECKS, span } from "./github-rows.mjs"
import { refStateWord, refTone } from "./github-ref-state.mjs"
import { getChatRef, getChatRefs, lookupChatRef, readChatRefs, RefSymbol, subscribeChatRefs, type GithubRef } from "./github-refs-store"

type Preview = { title: string; site: string }
export type PreviewStore = { linkPreview?: (chat: string, url: string) => Promise<Preview | null> }

type Card =
  | { kind: "url"; anchor: HTMLElement; preview: Preview }
  | { kind: "ref"; anchor: HTMLElement; ref: GithubRef }

// Hover card for web links in messages and #N GitHub links in chat, Asks and the row under the box.
// Also keeps every #N link's colour and state label in sync with the GitHub cache without re-parsing replies.
export default function LinkPreview({ container, chat, store, github }: {
  container: HTMLElement
  chat: string
  store: PreviewStore
  github?: boolean
}) {
  const [result, setResult] = useState<Card | null>(null)
  const [, bump] = useState(0)
  const dismiss = useRef(() => {})

  // Paint every [data-github-reference] in container from the cache without re-parsing replies.
  // Only reads from GitHub once at least one #N link is actually on screen.
  useEffect(() => {
    if (!github) return
    let asked = false
    const paint = () => {
      const els = container.querySelectorAll<HTMLElement>("[data-github-reference]")
      if (!els.length) return
      const storeRefs = getChatRefs(chat)
      if (!asked) { asked = true; void readChatRefs(chat) }
      const by = storeRefs?.byNumber
      for (const el of els) {
        if (el.dataset.slot === "pr-chip") continue // PrRow sets its own tone and label
        const n = Number(el.dataset.githubReference)
        const item = by?.get(n)
        const tone = refTone(item, false)
        if (el.dataset.prTone !== tone) el.dataset.prTone = tone
        const label = item ? `#${n} (${refStateWord(item)})` : `#${n}`
        if (el.getAttribute("aria-label") !== label) el.setAttribute("aria-label", label)
      }
    }
    const off = subscribeChatRefs(chat, () => { bump((n) => n + 1); paint() })
    paint()
    const obs = new MutationObserver(paint)
    obs.observe(container, { childList: true, subtree: true })
    return () => { off(); obs.disconnect() }
  }, [container, chat, github])

  useEffect(() => {
    const listeners = new AbortController()
    const { signal } = listeners
    let target: HTMLElement | null = null
    let timer: number
    const close = () => { clearTimeout(timer); target = null; setResult(null) }
    const hover = (el: Element) => {
      // A toast is a dialog too, but not a modal one: a link beside it still shows its card.
      if (document.querySelector('[role="dialog"]:not([aria-modal="false"]):not([data-slot="link-preview"])')) return
      const refEl = github ? el.closest<HTMLElement>("[data-github-reference]") : null
      if (refEl && container.contains(refEl) && refEl.matches(":hover")) {
        if (refEl === target) return
        close()
        target = refEl
        const num = Number(refEl.dataset.githubReference)
        const refChat = refEl.dataset.githubChat || chat
        if (!Number.isInteger(num) || num <= 0) return
        timer = window.setTimeout(async () => {
          if (target !== refEl || !refEl.matches(":hover")) return
          const item = getChatRef(refChat, num) ?? await lookupChatRef(refChat, num)
          if (item && target === refEl && refEl.matches(":hover")) setResult({ kind: "ref", anchor: refEl, ref: item })
        }, 300)
        return
      }
      const anchor = el.closest<HTMLAnchorElement>("[data-msg] a.link[href]")
      if (!anchor || anchor === target || !container.contains(anchor) || !anchor.matches(":hover")) return
      close()
      target = anchor
      const url = anchor.href
      timer = window.setTimeout(async () => {
        if (target !== anchor || !anchor.matches(":hover") || anchor.href !== url) return
        const preview = await store.linkPreview?.(chat, url)
        if (preview && target === anchor && anchor.matches(":hover") && anchor.href === url) setResult({ kind: "url", anchor, preview })
      }, 500)
    }
    dismiss.current = close
    container.addEventListener("pointerover", (e) => {
      if (e.pointerType === "mouse" && !e.buttons && e.target instanceof Element) hover(e.target)
    }, { signal })
    container.addEventListener("pointerout", (e) => {
      if (target && !(e.relatedTarget instanceof Node && target.contains(e.relatedTarget))) close()
    }, { signal })
    container.addEventListener("pointerdown", close, { signal })
    container.addEventListener("scroll", close, { signal, capture: true })
    return () => { listeners.abort(); clearTimeout(timer); target = null; setResult(null) }
  }, [container, chat, store, github])

  if (!result) return null
  if (result.kind === "ref") {
    const r = getChatRef(result.anchor.dataset.githubChat || chat, result.ref.number) ?? result.ref
    const tone = refTone(r, false)
    const state = refStateWord(r)
    const checkWord = r.kind === "pull" ? (CHECKS[r.checks ?? ""]?.[0] ?? "none") : null
    const age = r.opened ? span(Date.now() - Date.parse(r.opened)) : null
    return (
      <Popover open onOpenChange={(open) => { if (!open) dismiss.current() }}>
        <PopoverContent anchor={result.anchor} side="top" align="start" initialFocus={false} finalFocus={false}
          data-slot="link-preview" data-pr-preview={r.number} aria-label={`#${r.number} preview`}
          className="pointer-events-none max-w-[calc(100vw-2rem)] gap-1">
          <div className="flex items-start gap-1.5">
            <RefSymbol item={r} className="mt-0.5 size-4" />
            <p className="line-clamp-2 break-words font-medium leading-snug">
              <span data-pr-tone={tone} className="mr-1.5 font-semibold tabular-nums">#{r.number}</span>{" "}
              {r.title}
            </p>
          </div>
          <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
            <span className="capitalize">{state}</span>
            {checkWord && <span>Checks: {checkWord}</span>}
            {r.mergeable === "CONFLICTING" && <span className="text-(--status-red)">Conflicts</span>}
            {r.author && <span>{r.author}</span>}
            {age && <span>{age} ago</span>}
          </p>
        </PopoverContent>
      </Popover>
    )
  }
  return (
    <Popover open onOpenChange={(open) => { if (!open) dismiss.current() }}>
      <PopoverContent anchor={result.anchor} side="top" align="start" initialFocus={false} finalFocus={false}
        data-slot="link-preview" aria-label="Link preview"
        className="pointer-events-none max-w-[calc(100vw-2rem)] gap-1">
        <p className="line-clamp-2 break-words font-medium leading-snug">{result.preview.title}</p>
        <p className="truncate text-xs text-muted-foreground">{result.preview.site}</p>
      </PopoverContent>
    </Popover>
  )
}
