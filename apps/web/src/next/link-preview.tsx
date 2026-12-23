import { useEffect, useRef, useState } from "react"
import { Popover, PopoverContent } from "@/components/ui/popover"

type Preview = { title: string; site: string }
export type PreviewStore = { linkPreview?: (chat: string, url: string) => Promise<Preview | null> }

export function LinkPreview({ target, container, chat, store }: {
  target: Element
  container: HTMLElement
  chat: string
  store: PreviewStore
}) {
  const [result, setResult] = useState<{ link: HTMLAnchorElement; preview: Preview } | null>(null)
  const dismiss = useRef(() => {})
  useEffect(() => {
    const listeners = new AbortController()
    const { signal } = listeners
    let link: HTMLAnchorElement | null = null
    let timer: number
    const close = () => { clearTimeout(timer); link = null; setResult(null) }
    const hover = (target: Element) => {
      const anchor = target.closest<HTMLAnchorElement>("[data-msg] a.link[href]")
      if (!anchor || anchor === link || !container.contains(anchor) || !anchor.matches(":hover")) return
      close()
      link = anchor
      const url = anchor.href
      timer = window.setTimeout(async () => {
        if (link !== anchor || !anchor.matches(":hover") || anchor.href !== url) return
        const preview = await store.linkPreview?.(chat, url)
        if (preview && link === anchor && anchor.matches(":hover") && anchor.href === url) setResult({ link: anchor, preview })
      }, 500)
    }
    dismiss.current = close
    container.addEventListener("pointerover", (e) => {
      if (e.pointerType === "mouse" && !e.buttons && e.target instanceof Element) hover(e.target)
    }, { signal })
    container.addEventListener("pointerout", (e) => {
      if (link && !(e.relatedTarget instanceof Node && link.contains(e.relatedTarget))) close()
    }, { signal })
    container.addEventListener("pointerdown", close, { signal })
    container.addEventListener("scroll", close, { signal })
    hover(target)
    return () => { listeners.abort(); clearTimeout(timer); link = null; setResult(null) }
  }, [target, container, chat, store])

  if (!result) return null
  return (
    <Popover open onOpenChange={(open) => { if (!open) dismiss.current() }}>
      <PopoverContent anchor={result.link} side="top" align="start" initialFocus={false} finalFocus={false}
        data-slot="link-preview" aria-label="Link preview"
        className="pointer-events-none max-w-[calc(100vw-2rem)] gap-1">
        <p className="line-clamp-2 break-words font-medium leading-snug">{result.preview.title}</p>
        <p className="truncate text-xs text-muted-foreground">{result.preview.site}</p>
      </PopoverContent>
    </Popover>
  )
}
