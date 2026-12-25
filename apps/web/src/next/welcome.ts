import * as React from "react"

import { settings } from "./settings-core"
import { welcomeWords } from "./welcome-words.mjs"

// An empty chat's greeting, and the slide its message box makes from the middle to the bottom on the first message.
// moved: an empty chat made again (another folder, project or agent) by its old id: still the same chat to the reader.
export function useWelcome(id: string, empty: boolean, middle: boolean, moved: Map<string, string>) {
  const saved = React.useSyncExternalStore(settings.subscribe, settings.get)
  // Held while the chat is open, whatever the clock or Settings do. On the desktop it waits for the saved name, so it never
  // changes on screen. ponytail: a phone cannot read Settings, so it greets without the name until a daemon route has it.
  const held = React.useRef({ id: "", seed: "", at: new Date(), text: "" })
  if (held.current.id !== id) held.current = moved.get(held.current.id) === id ? { ...held.current, id } : { id, seed: id, at: new Date(), text: "" }
  if (!held.current.text && (saved || !(window as any).p9?.getSettings)) held.current.text = welcomeWords(held.current.at, saved?.name ?? "", held.current.seed)

  const dock = React.useRef<HTMLDivElement>(null)
  const drawn = React.useRef({ id, middle })
  // Read before the new layout is drawn: where the box is now.
  const from = drawn.current.middle && !empty && (drawn.current.id === id || moved.get(drawn.current.id) === id) ? dock.current?.getBoundingClientRect().top : undefined
  React.useLayoutEffect(() => {
    drawn.current = { id, middle }
    const el = dock.current
    if (!el || from === undefined || matchMedia("(prefers-reduced-motion: reduce)").matches) return
    el.animate([{ transform: `translateY(${from - el.getBoundingClientRect().top}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(0.2, 0, 0, 1)" })
  }, [id, middle])
  return { greeting: held.current.text, dock }
}
