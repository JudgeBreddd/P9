// Settings > General's Earlier chats, a lazy chunk so /next's startup carries none of it: bring the chats from before P9 in,
// take them out, what was left out and why, and the folders P9 may not open.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { settle, type Import } from "./import-ask"
import { plural } from "../plural.mjs"
import { broughtText, leftText, outsideText, USE, usedText, useNote, WAITS } from "./import-words.mjs"
import { ownCall, ownChat } from "./phone-chat.mjs"
import type { FolderPick } from "./remote-folders"
import { lazy } from "./lazy"
import { notices } from "./say"
import { Row } from "./settings"

const RemoteFolders = lazy(() => import("./remote-folders"))

const RUNNING = { find: "Looking for chats…", bring: "Bringing them in…", remove: "Removing them…", use: "Moving the chats in…" }
const NOTE = "Copies your chats with Claude Code and Codex from before P9 into P9. It looks in their folders to sort them into projects. Whichever of the two you use next reads them to learn from them, even if that sends them to another company. That uses your plan or API key. They show on their project's page and in search. Your originals aren't changed."
export default function EarlierChats() {
  const [now, setNow] = React.useState<Import | null>(null)
  const [bad, setBad] = React.useState("")
  const [asking, setAsking] = React.useState(false)
  const [folders, setFolders] = React.useState(false)
  const [looking, setLooking] = React.useState(false)
  const [checking, setChecking] = React.useState(false)
  const [pick, setPick] = React.useState<FolderPick | null>(null)
  const [used, setUsed] = React.useState("")
  const gone = React.useRef(false)
  const watch = () => settle(() => gone.current, setNow).then((end) => { if (!gone.current && !end) setBad("P9 did not answer; try again in a moment."); return end })
  React.useEffect(() => { gone.current = false; if (ownChat()) void watch(); return () => { gone.current = true } }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const none = !!now && !now.running && !now.outside.length
  React.useEffect(() => { if (none) notices.forget(WAITS) }, [none])
  if (!ownChat()) return null
  const begin = async (what: "bring" | "remove") => {
    setAsking(false); setBad(""); setUsed("")
    setChecking(true)
    const call = (body: object) => ownCall("importChats", body).catch(() => null)
    try {
      const r: any = await call({ do: what })
      if (r?.status === 202) setNow(r.body); else if (r?.status !== 409) return setBad("P9 did not answer; try again in a moment.")
      await watch() // 409: another window started something, which is shown to its end
    } finally { if (!gone.current) setChecking(false) }
  }
  // Always asked, for one folder by name: its yes is the project's, for all of its chats (server.mjs /import-chats/use).
  const use = (o: { folder: string; chats: number }) => setPick({ exact: o.folder, title: `${USE}?`, verb: USE, note: useNote(o.chats), ask: async () => null,
    authorize: (path, token) => ownCall("allowProjectFolder", { path, ...(token ? { token } : { check: true }) }),
    done: async (folder) => {
      setPick(null)
      if (folder === undefined) return
      setBad(""); setUsed(""); setChecking(true)
      const r: any = await ownCall("importChats", { folder: o.folder }).catch(() => null)
      if (gone.current) return
      setChecking(false)
      if (r?.status === 200) { setNow(r.body); setUsed(usedText(r.body.used.chats, r.body.used.name)) } else setBad("P9 could not use that folder; try again in a moment.")
    } })
  // Their real names are looked up on this press only: a Mac may ask the user about a folder P9 looks up.
  // Until the answer a row may still change its name, so none can be used yet.
  const showFolders = () => {
    setFolders(!folders)
    if (folders) return
    setLooking(true)
    void ownCall("importChats", { do: "folders" }).then((r: any) => { if (r?.status === 200 && !gone.current) setNow(r.body) }, () => {})
      .finally(() => { if (!gone.current) setLooking(false) })
  }
  if (!now) return bad ? <p role="status" className="py-2 text-xs text-destructive">Earlier chats: {bad}</p> : null
  const running = now.running ?? null, ended = running ? null : now.ended
  const said = bad || used || (ended?.error ? "That did not work; try again in a moment."
    : ended?.do === "bring" ? broughtText(ended)
      : ended?.do === "remove" ? `${plural(ended.chats ?? 0, "chat")} removed.${ended.kept ? ` ${plural(ended.kept, "chat")} you used since ${ended.kept === 1 ? "stays" : "stay"}.` : ""}` : "")
  const left = leftText(now.last?.left)
  return (
    <div data-slot="settings-import" className="flex flex-col">
      <Row title="Earlier chats" note={NOTE}>
        <Button variant="outline" size="sm" disabled={checking || !!running} onClick={() => begin("bring")}>{now.imported ? "Check for new ones" : "Bring them in"}</Button>
      </Row>
      <div role="status" className="text-xs text-muted-foreground empty:hidden">
        {running ? <p className="pb-2">{RUNNING[running]}{running === "bring" && !!now.imported && ` ${now.imported.toLocaleString("en-US")} so far.`}</p> : said && <p className={bad || (!used && ended?.error) ? "pb-2 text-destructive" : "pb-2"}>{said}</p>}
      </div>
      {!running && left && <p className="pb-2 text-xs text-muted-foreground">{left}</p>}
      {!running && !!now.outside.length && (
        <div data-slot="import-outside" className="pb-2 text-xs">
          <p><b className="font-medium">{outsideText(now.outside)}</b>{" "}
            <Button variant="link" size="xs" className="h-auto p-0" aria-expanded={folders} onClick={showFolders}>{folders ? "Hide folders" : "Show folders"}</Button></p>
          <p className="text-muted-foreground">They are in P9 and in search, with no project. To give them one, press {USE}.</p>
          {folders && <ul className="mt-1 flex flex-col gap-1">{now.outside.map((o) => (
            <li key={o.folder} className="flex flex-wrap items-center gap-x-3 gap-y-1"><span className="min-w-0 flex-1 basis-48 font-mono break-all">{o.folder}</span><span className="shrink-0 text-muted-foreground">{plural(o.chats, "chat")}</span>
              <Button variant="outline" size="xs" className="pointer-coarse:h-11" disabled={checking || looking} aria-label={`${USE}: ${o.folder}`} onClick={() => use(o)}>{USE}</Button></li>
          ))}</ul>}
        </div>
      )}
      {!!now.imported && !running && !checking && (
        <Row title="Remove imported chats" note={asking ? `Removes ${plural(now.imported, "imported chat")}, the projects made for them and what P9 learned from them. Chats and projects you have used since then stay. Your originals aren't touched.` : `${plural(now.imported, "chat")} from before P9.`}>
          {asking ? <><Button variant="ghost" size="sm" onClick={() => setAsking(false)}>Cancel</Button><Button variant="destructive" size="sm" onClick={() => begin("remove")}>Remove</Button></>
            : <Button variant="outline" size="sm" onClick={() => setAsking(true)}>Remove…</Button>}
        </Row>
      )}
      {pick && <React.Suspense fallback={null}><RemoteFolders pick={pick} /></React.Suspense>}
    </div>
  )
}
