import * as React from "react"
import { panelTabs } from "./panel-tabs.mjs"
import { cantKeep } from "./phone-chat.mjs"
import { useTabStore } from "./view-frame"

// A side panel tab behind another draws nothing, so what its view typed is named from the tab's own store.
cantKeep.add(() => panelTabs.unsaved())

/**
 * Words typed here are gone with the window, so an update names them first (what: in words, or null when there are none).
 * kept: the useKept name of words that a side panel tab holds while another is in front; they are named then too.
 */
export function useCantKeep(what: string | null, kept?: string) {
  const store = useTabStore(), tab = kept ? store : null
  const now = React.useRef(what); now.current = what
  React.useLayoutEffect(() => { tab?.set("cant-keep:" + kept, what) }, [tab, kept, what])
  React.useEffect(() => { if (tab) return; const left = () => now.current; cantKeep.add(left); return () => { cantKeep.delete(left) } }, [tab])
}

/** What was typed or ticked in an Ask and not sent, by Ask id: it outlives the Ask's block (ask-block.tsx). */
export const askDrafts = new Map<string, { text?: string; picked?: string[] }>()
