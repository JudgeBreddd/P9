// A phone's Bento tab: the widget board, read-only, as the phone page's (k9-board.mjs phoneBoard). The board's code loads
// the first time the tab opens; the board stops when the tab closes. DeskBento below is the desktop's Bento focus.
import * as React from "react"

import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"

import { phoneRequest } from "./phone-chat.mjs"

export function PhoneBento() {
  const pane = React.useRef<HTMLDivElement>(null)
  const [failed, setFailed] = React.useState(false)
  React.useEffect(() => {
    let live = true, board: { stop(): void } | null = null
    import("../k9-board.mjs").then((m) => {
      if (live && pane.current) board = m.phoneBoard(pane.current, (path: string) => phoneRequest("GET", path), () => !document.hidden)
    }, (e) => { console.error("the board did not load", e); if (live) setFailed(true) })
    return () => { live = false; board?.stop() }
  }, [])
  return (
    <div data-slot="phone-bento" className="min-h-0">
      {failed && <p className="text-sm text-muted-foreground">The widget board did not load. Reload the page to try again.</p>}
      <div ref={pane} />
    </div>
  )
}

type P9Mission = (action: string, body: object) => Promise<{ status: number; body?: { text?: string; fix?: unknown; error?: string; conversation?: string } } | null>
const mission = (): P9Mission => (window as unknown as { p9: { mission: P9Mission } }).p9.mission

// The desktop's Bento focus: the full, editable board, as the old screen's (k9-board.mjs startBoard, window.p9 its bridge).
// openChat shows a chat the board made; openFolder opens the Files panel on that workspace folder; a card's p9open(path)
// opens its folder file here, as the old screen's file window (mission-view.mjs hubtext). An empty space's setup button
// says where the setup is: Mission Control on the old screen, as /next has none.
// startChat makes Build with an agent's chat as New chat does (the saved New chats model, effort and mode, as the old
// screen's liveChat.create), and sends its prompt as the chat box does.
const SETUP_WHERE = "Pick this space's files in Settings, on the Bento page, or ask a chat to build it with the P9 tools."
type StartChat = (ask: { agent: string; title: string; text: string }) => Promise<{ how: "sent" | "copy"; chat?: string }>
export function DeskBento({ openChat, openFolder, startChat }: { openChat: (id: string) => void; openFolder: (folder: string) => void; startChat: StartChat }) {
  const pane = React.useRef<HTMLDivElement>(null)
  const [failed, setFailed] = React.useState(false)
  const [file, setFile] = React.useState<{ id: string; path: string; text: string | null; fix: boolean } | null>(null)
  const keep = React.useRef({ openChat, openFolder, startChat })
  keep.current = { openChat, openFolder, startChat }
  React.useEffect(() => {
    let live = true, board: { stop(): void } | null = null
    const openFile = (id: string, path: string) => {
      setFile({ id, path, text: null, fix: false })
      void mission()("folderFile", { id, path }).catch(() => null).then((r) => setFile((f) => f?.id === id && f.path === path
        ? { ...f, text: r?.status === 200 ? r.body?.text ?? "" : "Could not read it (" + (r?.body?.error ?? r?.status ?? "no answer from P9") + ").", fix: r?.status === 200 && !!r.body?.fix } : f))
    }
    import("../k9-board.mjs").then((m) => {
      if (live && pane.current) board = m.startBoard({}, pane.current, { framePage: "p9://frame/", startChat: (ask: Parameters<StartChat>[0]) => keep.current.startChat(ask), openSetup: () => SETUP_WHERE, openFile,
        openChat: (id: string) => keep.current.openChat(id), openFolder: (folder: string) => keep.current.openFolder(folder), shown: () => !document.hidden })
    }, (e) => { console.error("the board did not load", e); if (live) setFailed(true) })
    return () => { live = false; board?.stop() }
  }, [])
  const fix = async () => {
    if (!file) return
    const r = await mission()("fix", { id: file.id, path: file.path }).catch(() => null)
    if (r?.status === 201 && r.body?.conversation) { setFile(null); keep.current.openChat(r.body.conversation) }
    else setFile({ ...file, text: (file.text ?? "") + "\n\nFix with Claude did not start: " + (r?.body?.error ?? r?.status ?? "no answer from P9") + "." , fix: false })
  }
  return (
    <div data-slot="desk-bento" className="min-h-0">
      {failed && <p className="text-sm text-muted-foreground">The widget board did not load. Reload P9 (Ctrl R) to try again.</p>}
      <div ref={pane} />
      <Dialog open={!!file} onOpenChange={(o) => { if (!o) setFile(null) }}>
        <DialogContent data-slot="bento-file" className="sm:max-w-2xl">
          <DialogTitle>{file?.path.split("/").pop()}</DialogTitle>
          <DialogDescription className="sr-only">A file in this card's folder</DialogDescription>
          <pre className="max-h-[60vh] overflow-auto whitespace-pre-wrap rounded-lg bg-muted p-3 font-mono text-xs">{file?.text ?? "Loading…"}</pre>
          <div className="flex justify-end gap-2">
            {file?.fix && <Button type="button" size="sm" onClick={fix}>Fix with Claude</Button>}
            <Button type="button" size="sm" variant="outline" disabled={file?.text == null} onClick={() => void navigator.clipboard.writeText(file?.text ?? "")}>Copy</Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  )
}
