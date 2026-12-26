import * as React from "react"

import { settings } from "./settings-core"
import { welcomeWords } from "./welcome-words.mjs"

// An empty chat's greeting, and the slide its message box makes when the first message comes (or that one is refused).
// known: the chat is read, so none in it is known; one seen empty stays so while it is read again.
// room: the box may sit in the middle (a desktop, the thread shown).
// userName: the name the daemon has, for a phone, which has no Settings of its own; null: not read yet.
// moved: an empty chat made again (another folder, project or agent) by its old id: still the same chat to the reader.
export function useWelcome(id: string, count: number, known: boolean, loading: boolean, room: boolean, userName: string | null, moved: Map<string, string>) {
  const saved = React.useSyncExternalStore(settings.subscribe, settings.get)
  const seen = React.useRef(new Set<string>()).current
  if (count) seen.delete(id)
  else if (known) seen.add(id)
  const empty = !count && (known || (loading && seen.has(id))), middle = empty && room
  // Held while the chat is open, whatever the clock or Settings do. It waits for the name (the desktop's saved one, the
  // daemon's on a phone), so it never changes on screen.
  const same = (was: string) => was === id || (!!was && moved.get(was) === id)
  const held = React.useRef({ id: "", seed: "", at: new Date(), text: "" })
  if (held.current.id !== id) held.current = same(held.current.id) ? { ...held.current, id } : { id, seed: id, at: new Date(), text: "" }
  const name = saved ? saved.name ?? "" : (window as any).p9?.getSettings ? null : userName
  if (!held.current.text && name !== null) held.current.text = welcomeWords(held.current.at, name, held.current.seed)

  const dock = React.useRef<HTMLDivElement>(null)
  const drawn = React.useRef({ id, middle, sent: count > 0 })
  // Read before the new layout is drawn: where the box is now.
  const from = drawn.current.middle !== middle && drawn.current.sent !== count > 0 && room && same(drawn.current.id) ? dock.current?.getBoundingClientRect().top : undefined
  React.useLayoutEffect(() => {
    drawn.current = { id, middle, sent: count > 0 }
    const el = dock.current
    if (!el || from === undefined || matchMedia("(prefers-reduced-motion: reduce)").matches) return
    el.animate([{ transform: `translateY(${from - el.getBoundingClientRect().top}px)` }, { transform: "none" }], { duration: 260, easing: "cubic-bezier(0.2, 0, 0, 1)" })
  }, [id, middle, count > 0]) // eslint-disable-line react-hooks/exhaustive-deps
  return { empty, middle, greeting: held.current.text, dock }
}
