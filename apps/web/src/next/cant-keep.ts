import * as React from "react"
import { cantKeep } from "./phone-chat.mjs"

/** Words typed here are gone with the window, so an update names them first (what: in words, or null when there are none). */
export function useCantKeep(what: string | null) {
  const now = React.useRef(what); now.current = what
  React.useEffect(() => { const left = () => now.current; cantKeep.add(left); return () => { cantKeep.delete(left) } }, [])
}

/** What was typed or ticked in an Ask and not sent, by Ask id: it outlives the Ask's block (ask-block.tsx). */
export const askDrafts = new Map<string, { text?: string; picked?: string[] }>()
