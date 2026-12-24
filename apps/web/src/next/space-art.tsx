// The picture behind the left bar's chats, with a second, brighter one fading in and out over it. next.css holds the bar's own
// changes, which apply only while this is on the page: with it off, the bar is as it was.
// The fade is one small step every 2 s, 40 s up and 40 s down: a smooth animation redraws the window on every frame, which took
// over a quarter of a CPU core without a GPU. The two pictures are so close (22 of 255 levels at most) that a step does not show.
import * as React from "react"
import { spaceArt } from "./look"
import still from "./gold-threads.webp?url"
import glow from "./gold-threads-glow.webp?url"

export function SpaceArt() {
  const shown = React.useSyncExternalStore(spaceArt.subscribe, spaceArt.shown)
  const [missing, setMissing] = React.useState(false)
  const top = React.useRef<HTMLImageElement>(null)
  React.useEffect(() => {
    if (!shown) return
    const calm = matchMedia("(prefers-reduced-motion: reduce)")
    let n = 0
    const timer = setInterval(() => {
      const img = top.current
      if (!img || document.hidden) return
      n = calm.matches ? 0 : (n + 1) % 40
      img.style.opacity = String((1 - Math.cos(n / 20 * Math.PI)) / 2)
    }, 2000)
    return () => clearInterval(timer)
  }, [shown])
  if (!shown || missing) return null
  return (
    <div data-slot="space-art" aria-hidden="true" className="pointer-events-none absolute inset-0 -z-10 overflow-hidden rounded-[inherit]">
      <img src={still} alt="" onError={() => setMissing(true)} className="absolute inset-0 size-full object-cover" />
      <img ref={top} src={glow} alt="" onError={() => setMissing(true)} data-slot="space-art-glow" className="absolute inset-0 size-full object-cover opacity-0 will-change-[opacity]" />
    </div>
  )
}
