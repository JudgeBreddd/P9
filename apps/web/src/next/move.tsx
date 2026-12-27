// Send to remote on /next: the press's steps (the plan, the Send files ask, main's answer), the chat falling into the black
// hole with its progress, "Open it on <host>?" after it lands and "Finish the move?" for a move a reload left; and the Files
// panel's Send files, through the same ask. The old screen's words; main
// moves the chat and sends the files (desktop/send-ipc.mjs). Loaded on first use.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Checkbox } from "@/components/ui/checkbox"
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogTitle } from "@/components/ui/dialog"
import { createSky } from "../landing-sky.mjs"
import mark from "../move-mark.html?raw"
import RemoteFolders, { type FolderAsk, type FolderPick } from "./remote-folders"
import "../styles/move-fx.css"

type Skips = { protectedSkipped?: number; unverifiedSkipped?: number }
export type MoveEvent = Skips & { id: string; phase: string; host: string; percent?: number; bytes?: { sent: number; total: number }; message?: string }
export type MoveView = { session: string | null; state: string; moves: boolean; movedTo: string; carried?: boolean; profile: boolean; title: string; folder: string; busy: boolean; leaving: boolean }
export type MoveStore = {
  moveOf: (id: string) => MoveView | undefined
  moveNote: (id: string, text: string, on?: boolean) => void
  setLeaving: (id: string, on: boolean) => void
  selectChat: (id: string) => boolean
  chatCall?: (id: string, action: string, body: object) => Promise<{ status: number; body: { to?: unknown } }>
}
// Move events come before this file loads (a window reloaded mid-move): NextApp keeps them here until take is set.
export type MoveBus = { q: MoveEvent[]; take: ((m: MoveEvent) => void) | null }
type Plan = Skips & {
  id: string; error?: string; message?: string; host: string; folder?: string; to?: string; kind?: "first" | "conflict"
  asked: number; deletes: number; send: number; sendBytes: number; same: number
  syncthing: { laptop: string[]; server: string[] }; summary: { laptopNewer: number; serverNewer: number }
  list: { path: string; text: string }[]; deleteList: string[]
}
const skipWords = ({ protectedSkipped: locked, unverifiedSkipped: unknown }: Skips, during = 0) => {
  const count = (locked ?? 0) + during
  return [count ? n(count) + " protected file" + (count === 1 ? "" : "s") + " skipped" : "",
    unknown ? n(unknown) + " file" + (unknown === 1 ? "" : "s") + " could not be compared" : ""].filter(Boolean)
}
type Answer = { status?: number; body?: { error?: string; message?: string; setting?: string } }
type Refused = { message?: string; error?: string; setting?: string }
type Ran = Refused & { sent?: number; received?: number; deletedOnServer?: number; deletedHere?: number; kept?: number; skipped?: number }
type Progress = { id: string; sent: number; total: number }
type Bridge = {
  xferPlan?: (folder: string, to?: string, chat?: string) => Promise<Plan>
  xferRun?: (id: string, choice: string | null, deleteToo: boolean) => Promise<Ran>
  onXfer?: (fn: (p: Progress) => void) => void
  xferFolders?: FolderAsk
  sendToServer: (id: string, ...files: (string | boolean | null)[]) => Promise<Answer>
  cancelMove: (id: string) => Promise<unknown>
  server: (host: string) => Promise<{ ok?: boolean } | null>
}
type Ask = { title: string; text: string; yes: string; no: string; never?: boolean; done: (a: { yes: boolean; never: boolean }) => void }
type Fx = { id: string; host: string; pct: number; what: string; bytes: string; cancel: boolean; wait: boolean }

const WHAT: Record<string, (h: string, files: boolean) => string> = {
  stopping: () => "Pausing the chat here…", connecting: (h) => "Connecting to " + h + "…",
  uploading: (h, files) => "Sending " + (files ? "the files and the chat" : "the chat") + " to " + h,
  landing: (h) => h + " is setting it up…", syncing: () => "Waiting for the files…",
}
const mb = (n: number) => n < 1048576 ? Math.max(1, Math.round(n / 1024)) + " KB" : (n / 1048576).toFixed(1) + " MB"
const bytes = (n: number) => n >= 1024 ** 3 ? (n / 1024 ** 3).toFixed(1) + " GiB" : n >= 1024 ** 2 ? (n / 1024 ** 2).toFixed(1) + " MiB" : Math.ceil(n / 1024) + " KiB"
const n = (x: number) => x.toLocaleString()
const failed = () => ({ error: "no-answer", message: "P9 did not answer." }) as Plan
const still = matchMedia("(prefers-reduced-motion: reduce)").matches // reduced motion: the bar without its sky
// Storage off: the answer is not kept, and the move still ends on screen.
const keep = (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* storage off */ } }
const pane = () => document.querySelector<HTMLElement>('[data-slot="chat-main"]')
// main's send progress (p9:xfer) goes to the mounted Move; heard once, as preload adds a listener per call.
let xferHeard = false, onProgress: ((p: Progress) => void) | null = null

// files: the Files panel's Send files press, for its folder; done says whether a send ran (the panel reads its tree again).
export default function Move({ store, press, files, last, active, ids, bus, openSetting }: {
  store: MoveStore; press: { id: string; n: number } | null; files?: { folder: string; done: (ran: boolean) => void } | null; last: string; active: string | undefined; ids: string[]; bus: MoveBus; openSetting: (k: string) => void
}) {
  const p9 = (window as unknown as { p9: Bridge }).p9
  const [fx, setFx] = React.useState<Fx | null>(null)
  const [ask, setAsk] = React.useState<Ask | null>(null)
  const [never, setNever] = React.useState(false)
  // The Send files ask (one choice for the whole list; a delete is asked), a refusal, and a Files send's running and end words.
  // moving: the ask is for a chat's move (it moves once the files are there). sending: the plan whose bar shows.
  const [xfer, setXfer] = React.useState<{ p: Plan; moving: boolean; done: (a: [string | null, boolean] | null) => void } | { refused: Refused }
    | { said: { title: string; text: string; more?: string; sending?: string } } | null>(null)
  const [progress, setProgress] = React.useState<Progress | null>(null)
  const [deleteToo, setDeleteToo] = React.useState(false)
  const [folders, setFolders] = React.useState<FolderPick | null>(null)
  const pickRemote = (o: Omit<FolderPick, "done">) => new Promise<string | undefined>((done) => setFolders({ ...o, done: (f) => { setFolders(null); done(f) } }))
  const live = React.useRef({ fx: null as Fx | null, files: null as string | null, at: 0, t0: 0, drawn: 0, spin: 0, dist: 30, raf: 0, asking: false })
  const root = React.useRef<HTMLDivElement>(null), sky = React.useRef<ReturnType<typeof createSky> | null>(null)
  const props = React.useRef({ last, ids }); props.current = { last, ids }

  const moveAsk = (a: Omit<Ask, "done">) => new Promise<{ yes: boolean; never: boolean }>((done) => {
    live.current.asking = true; setNever(false)
    setAsk({ ...a, done: (r) => { live.current.asking = false; setAsk(null); done(r) } })
  })
  const xferAsk = (p: Plan, moving = true) => new Promise<[string | null, boolean] | null>((done) => { setDeleteToo(false); setXfer({ p, moving, done: (a) => { setXfer(null); done(a) } }) })

  // From the press until main answers (the plan alone can take half a minute): one notice says what is happening and the
  // button stays off, so a second press cannot start a second send.
  const leave = async (id: string, pressed = false) => {
    const v = store.moveOf(id)
    if (!v || v.leaving && !pressed) return
    const note = "Moving this chat to " + (props.current.last || "the remote") + ". This takes about 30 seconds; don't type in this chat or close P9 until it finishes."
    store.setLeaving(id, true); store.moveNote(id, note)
    try { await sendAway(id, v.folder) } finally { store.setLeaving(id, false); store.moveNote(id, note, false) }
  }
  // Main's plan for a folder. U4: a folder outside the workspace that the remote does not have (or may not use): pick where
  // it lands there, then plan again (again: what shows while it does). null: the pick was cancelled, nothing frozen, nothing sent.
  const plan = async (folder: string, title: string, again?: () => void, chat?: string): Promise<Plan | null> => {
    const p = await (chat ? p9.xferPlan!(folder, undefined, chat) : p9.xferPlan!(folder)).catch(failed)
    if (p.error === 'cancelled') return null
    if (p.error !== "pick-folder" || !p9.xferFolders) return p
    setXfer(null)
    const to = await pickRemote({ ask: p9.xferFolders, title, note: p.message, verb: "Lands in" })
    if (to === undefined) return null
    again?.()
    const picked = await (chat ? p9.xferPlan!(folder, to, chat) : p9.xferPlan!(folder, to)).catch(failed)
    return picked.error === 'cancelled' ? null : picked
  }
  const sendAway = async (id: string, folder: string) => {
    let files: [string, string | null, boolean] | [] = []
    if (p9.xferPlan) {
      const p = await plan(folder, "Choose where the chat goes on the remote", undefined, id)
      if (!p) return
      if (p.error) return store.moveNote(id, "Not sent to the remote: " + (p.message || p.error))
      if (!p.syncthing.laptop.length && !p.syncthing.server.length) {
        const answer = !p.asked && !p.deletes ? [null, false] as [null, boolean] : await xferAsk(p)
        if (!answer) return // Cancel: nothing frozen, nothing sent
        files = [p.id, ...answer]
      } else if (p.to !== undefined) files = [p.id, null, false] // synced: the files wait for Syncthing; the plan carries where it lands
    }
    live.current.files = files.length ? id : null
    const r = await p9.sendToServer(id, ...files).catch(() => ({ status: 503, body: { error: "daemon-unavailable" } }) as Answer)
    if (r.body?.error === "limit") return setXfer({ refused: r.body })
    // busy: main is moving it already (a window reloaded mid-move); its events draw it.
    if (r.status !== 200 && !["move-failed", "busy"].includes(r.body?.error ?? "")) store.moveNote(id, "Not sent to the remote: " + (r.body?.message || r.body?.error || "no answer"))
  }

  // The Files panel's Send files: a plan with nothing to ask sends at once, one press.
  // While main plans (up to half a minute, and again after a remote folder is picked) a dialog says so; the plan's own dialog takes its place.
  const sendFiles = async (folder: string): Promise<boolean> => {
    const checking = () => setXfer({ said: { title: "Checking " + (folder || "the workspace") + "…", text: "P9 compares it with the remote. This can take half a minute." } })
    checking()
    const p = await plan(folder, "Choose where the files go on the remote", checking)
    if (!p) return false
    if (p.error) return setXfer({ refused: p }), false
    const where = (p.folder || "The workspace") + " on " + p.host
    const skipped = skipWords(p).join(", ")
    let answer: [string | null, boolean] | null = [null, false]
    if (p.asked || p.deletes || p.syncthing.laptop.length || p.syncthing.server.length) answer = await xferAsk(p, false)
    else if (!p.send) return setXfer({ said: { title: "Nothing to send", text: skipped ? "No eligible files need sending. " + skipped + "." : where + " already matches this computer (" + n(p.same) + " files the same)." } }), false
    if (!answer) return false // Cancel
    setProgress(null)
    setXfer({ said: { title: "Sending to " + p.host, text: (p.folder || "The workspace") + ". Closing this leaves the send running.", sending: p.id } })
    const r = await p9.xferRun!(p.id, ...answer).catch((): Ran => ({ error: "no-answer", message: "P9 did not answer." }))
    if (r.error === "limit" || r.error && !r.sent && !r.received && !r.deletedOnServer && !r.deletedHere) return setXfer({ refused: r }), false
    const done = [...skipWords(p, r.skipped), r.sent && n(r.sent) + " sent", r.received && n(r.received) + " taken from the remote", r.deletedOnServer && n(r.deletedOnServer) + " deleted on the remote",
      r.deletedHere && n(r.deletedHere) + " deleted here", r.kept && n(r.kept) + " old cop" + (r.kept === 1 ? "y" : "ies") + " kept in recovery"].filter(Boolean)
    setXfer({ said: { title: r.error ? "Partly sent" : "Sent", text: (done.join(", ") || "Nothing needed sending") + ".", more: r.message } })
    return true
  }

  const place = () => {
    const el = pane(), box = root.current
    if (!el || !box) return
    // The pull scales and turns the pane about its centre: the centre stays, the size is its layout size (not the shrunk box).
    const r = el.getBoundingClientRect(), w = el.offsetWidth, h = el.offsetHeight
    Object.assign(box.style, { left: r.left + r.width / 2 - w / 2 + "px", top: r.top + r.height / 2 - h / 2 + "px", width: w + "px", height: h + "px" })
  }
  const frame = (now: number) => {
    const L = live.current
    L.raf = requestAnimationFrame(frame)
    // Out of sight behind another chat, nothing is drawn.
    if (now - L.drawn < 33 || !L.fx || !sky.current || root.current?.hidden !== false) return
    const dt = L.drawn ? Math.min(0.1, (now - L.drawn) / 1000) : 0, k = Math.min(1, (now - L.t0) / 2400), e = 1 - (1 - k) ** 5
    L.drawn = now
    // The hole draws closer as the chat goes in.
    L.dist += (30 - 8 * L.fx.pct / 100 - L.dist) * Math.min(1, dt * 2)
    L.spin += dt * (0.8 + L.fx.pct / 100)
    place()
    sky.current.size(0.6)
    sky.current.set({ uDist: L.dist, uShift: 0, uIgnite: e, uStars: e, uDim: 1 - 0.38 * e, uSpin: L.spin, uTime: now / 1000 })
    sky.current.frame()
  }
  const show = (f: Fx | null) => { live.current.fx = f; setFx(f) }
  const end = () => { cancelAnimationFrame(live.current.raf); live.current.raf = 0; show(null) }

  // "Don't show again" keeps the answer it was ticked with: always open on the remote, or always stay.
  const afterMove = async (m: MoveEvent) => {
    let kept = null; try { kept = localStorage.getItem("p9-after-move-ask") } catch { /* storage off: ask */ }
    const skipped = skipWords(m).join(", "), summary = skipped ? " " + skipped + "." : ""
    if (summary && (kept === "open" || kept === "stay")) store.moveNote(m.id, "Files for this move." + summary)
    const pick = kept === "open" || kept === "stay" ? { yes: kept === "open", never: false } : await moveAsk({ title: "Open it on " + m.host + "?", yes: "Open it", no: "Stay here", never: true,
      text: "The chat is on " + m.host + " now. Opening it switches this window to the remote; your chats on this computer stay here for when you switch back." + summary })
    if (pick.never) keep("p9-after-move-ask", pick.yes ? "open" : "stay")
    if (!pick.yes) return end()
    keep("p9-after-move", JSON.stringify({ id: m.id }))
    const r = await p9.server(m.host).catch(() => null) // main reloads the window onto the remote's P9
    if (!r?.ok) { keep("p9-after-move", null); end(); store.moveNote(m.id, "Could not switch to " + m.host + ". Settings > Remote Connect switches by hand.") }
  }
  const onMove = (m: MoveEvent) => {
    const L = live.current
    if (!m?.id || (L.fx && L.fx.id !== m.id)) return
    if (!L.fx) { Object.assign(L, { t0: performance.now(), drawn: 0, spin: 0, dist: 30 }); if (!still && sky.current?.ok) L.raf = requestAnimationFrame(frame) }
    L.at = performance.now()
    const pct = Number.isFinite(m.percent) ? m.percent! : L.fx?.pct ?? 0
    show({ id: m.id, host: m.host, pct, wait: false, cancel: ["stopping", "connecting", "uploading"].includes(m.phase),
      what: WHAT[m.phase]?.(m.host, L.files === m.id) || "Moving the chat to " + m.host, bytes: m.bytes?.total ? " · " + mb(m.bytes.sent) + " of " + mb(m.bytes.total) : "" })
    if (m.phase === "done") void afterMove(m)
    // failed: the ledger's move-failed notice says why. unknown: the chat's Send to remote finishes it, with main's words.
    if (m.phase === "failed") end()
    if (m.phase === "unknown") { if (m.message) store.moveNote(m.id, m.message); end() }
  }

  React.useEffect(() => {
    if (root.current) sky.current = createSky(root.current.querySelector("canvas")!)
    bus.take = onMove
    for (const m of bus.q.splice(0)) onMove(m)
    onProgress = setProgress
    if (!xferHeard && p9.onXfer) { xferHeard = true; p9.onXfer((e) => onProgress?.(e)) }
    // Three missed heartbeats (5 s each): the move is not touched, the label says so.
    const tick = setInterval(() => {
      openAfter()
      const f = live.current.fx
      if (!f) return
      place()
      if (performance.now() - live.current.at > 15000 && !f.wait) show({ ...f, wait: true, what: "Waiting for the remote…" })
    }, 1000)
    // After a reload: the chat a move took here opens; a chat left moving with no move event in 6 s is not being moved by
    // main, so ask to finish it.
    // The remote's chat list can come after this file loads, so the mark is kept and looked for each second, for 30 s.
    let after: string | null = null, tries = 0; try { after = JSON.parse(localStorage.getItem("p9-after-move") ?? "null")?.id ?? null } catch { /* none */ }
    const openAfter = () => {
      if (!after) return
      const m = store.moveOf(after)
      if (!m && ++tries < 30) return
      if (m && m.state !== "moved") store.selectChat(after)
      after = null; keep("p9-after-move", null)
    }
    openAfter()
    const wait = setTimeout(async () => {
      const left = props.current.ids.find((id) => store.moveOf(id)?.state === "moving")
      if (!left || live.current.fx || live.current.asking) return
      // One a page carries to a linked machine is finished or kept from the strip above its box (carry-ui.tsx).
      if ((await store.chatCall?.(left, "moveState", { id: left }).catch(() => null))?.body?.to) return
      const r = await moveAsk({ title: "Finish the move?", yes: "Finish the move", no: "Not now",
        text: "\"" + (store.moveOf(left)?.title || "This chat") + "\" was moving to " + (props.current.last || "the remote") + " when the window closed. It stays paused here until the move finishes; its Send to remote button finishes it later." })
      if (r.yes) void leave(left)
    }, 6000)
    return () => { bus.take = null; onProgress = null; clearInterval(tick); clearTimeout(wait); cancelAnimationFrame(live.current.raf) }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])
  // A press: NextApp has set leaving already, so nothing is sent while this file loads.
  React.useEffect(() => { if (press) void leave(press.id, true) }, [press]) // eslint-disable-line react-hooks/exhaustive-deps
  React.useEffect(() => { if (files) void sendFiles(files.folder).catch(() => false).then(files.done) }, [files]) // eslint-disable-line react-hooks/exhaustive-deps
  // The chat shown falls into the hole while its move runs.
  const pulled = !!fx && fx.id === active
  React.useEffect(() => {
    const el = pane()
    el?.toggleAttribute("data-pulled", pulled)
    // Another chat shown: the move runs on, out of sight; back on its chat, the hole is drawn again.
    let raf = 0
    if (pulled) raf = requestAnimationFrame(() => { place(); root.current?.toggleAttribute("data-on", true) })
    else root.current?.removeAttribute("data-on")
    return () => { cancelAnimationFrame(raf); el?.removeAttribute("data-pulled") }
  }, [pulled]) // eslint-disable-line react-hooks/exhaustive-deps

  const x = xfer && "p" in xfer ? xfer.p : null, said = xfer && "said" in xfer ? xfer.said : null
  const synced = x ? [...x.syncthing.laptop.map((d) => [d, "laptop"]), ...x.syncthing.server.map((d) => [d, "server"])] : []
  const choices: [string, "default" | "outline", string][] = !x?.asked ? [["go", "default", "Send"]] : x.kind === "first" ? [["laptop", "default", "Laptop wins"], ["newer", "outline", "Keep the newer of each"]]
    : [["laptop", "default", "Keep the laptop's"], ["server", "outline", "Keep the remote's"], ["newer", "outline", "Keep the newer of each"]]
  const list = (items: React.ReactNode[], more: number) => (
    <ul className="m-0 max-h-[30vh] overflow-auto pl-5 font-mono text-xs">{items}{more > 0 && <li className="text-muted-foreground">and {n(more)} more</li>}</ul>
  )
  const closeXfer = () => { if (xfer && "done" in xfer) xfer.done(null); else setXfer(null) }

  return (
    <>
      {/* z-40: the asks below (z-50) open over it. */}
      <div ref={root} data-slot="move-fx" className="move-fx" style={{ zIndex: 40 }} hidden={!pulled} data-wait={fx?.wait || undefined}>
        <canvas id="moveSky" aria-hidden="true" />
        <span className="contents" dangerouslySetInnerHTML={{ __html: mark }} />
        <div className="move-info">
          <p id="moveWhat" role="status">{fx?.what}</p>
          <div className="move-bar" role="progressbar" aria-labelledby="moveWhat" aria-valuemin={0} aria-valuemax={100} aria-valuenow={fx?.pct ?? 0} style={{ ["--p" as string]: (fx?.pct ?? 0) + "%" }}><i /></div>
          <p className="move-pct"><b>{fx?.pct ?? 0}%</b><span>{fx?.bytes}</span></p>
          {fx?.cancel && <Button type="button" variant="outline" size="sm" onClick={() => void p9.cancelMove(fx.id)}>Cancel</Button>}
        </div>
      </div>
      {/* "Open it on <host>?" and "Finish the move?": Esc is no. */}
      <Dialog open={!!ask} onOpenChange={(open) => { if (!open) ask?.done({ yes: false, never: false }) }}>
        <DialogContent data-slot="move-ask" showCloseButton={false} className="sm:max-w-md">
          <DialogTitle>{ask?.title}</DialogTitle>
          <DialogDescription>{ask?.text}</DialogDescription>
          {ask?.never && <label className="flex items-center gap-2 text-sm"><Checkbox checked={never} onCheckedChange={(v) => setNever(!!v)} /> Don't show again</label>}
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => ask?.done({ yes: false, never: !!ask.never && never })}>{ask?.no}</Button>
            <Button type="button" autoFocus onClick={() => ask?.done({ yes: true, never: !!ask.never && never })}>{ask?.yes}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {/* The Send files ask (for a chat's folder, before the chat is frozen, or the Files panel's folder); main's refusal; a Files send. */}
      <Dialog open={!!xfer} onOpenChange={(open) => { if (!open) closeXfer() }}>
        <DialogContent data-slot="xfer-ask" showCloseButton={false} className="sm:max-w-2xl">
          {x ? <>
            <DialogTitle>{x.kind === "first" ? "First send to " + x.host : x.kind === "conflict" ? "Files changed on both sides" : "Send files to " + x.host}</DialogTitle>
            <DialogDescription>{(x.folder || "The workspace") + " on " + x.host + ": " + n(x.send) + " file" + (x.send === 1 ? "" : "s") + " to send (" + bytes(x.sendBytes) + ")." + (xfer && "moving" in xfer && xfer.moving ? " The chat moves once they are there." : "") + (skipWords(x).length ? " " + skipWords(x).join(", ") + "." : "")}</DialogDescription>
            <div className="grid gap-3 text-sm">
              {synced.length > 0 && <p data-xfer-syncthing><strong>Syncthing already syncs this folder</strong><br />
                <span className="text-muted-foreground">Two copiers on one folder fight: each undoes the other. Found .stfolder at {synced.map(([d, side]) => (d === ".." ? "a folder above the workspace" : d || "the workspace") + " (" + side + ")").join(", ")}. Send only if Syncthing is off for it.</span></p>}
              {!!x.asked && <div data-xfer-asked>
                <p><strong>{x.kind === "first" ? "Nothing was sent to this folder from here before, and " + n(x.asked) + " file" + (x.asked === 1 ? " differs" : "s differ") + " between the two." : n(x.asked) + " file" + (x.asked === 1 ? "" : "s") + " changed on both sides since your last send."}</strong><br />
                  <span className="text-muted-foreground">{n(x.summary.laptopNewer)} newer on the laptop, {n(x.summary.serverNewer)} newer on the remote.</span></p>
                {list(x.list.map((i) => <li key={i.path}><span>{i.path}</span> <span className="text-muted-foreground">{i.text}</span></li>), x.asked - x.list.length)}
              </div>}
              {!!x.deletes && <div data-xfer-deletes>
                <label className="flex items-start gap-2"><Checkbox checked={deleteToo} onCheckedChange={(v) => setDeleteToo(!!v)} /><span><strong>Delete on the remote too</strong><br /><span className="text-muted-foreground">{n(x.deletes)} file{x.deletes === 1 ? " was" : "s were"} deleted on the laptop since your last send. Unticked, the remote keeps {x.deletes === 1 ? "it" : "them"}.</span></span></label>
                {list(x.deleteList.map((d) => <li key={d}>{d}</li>), x.deletes - x.deleteList.length)}
              </div>}
              <p className="text-muted-foreground">Every file replaced or deleted, on either side, is kept in that computer's P9 recovery folder.</p>
            </div>
            <DialogFooter className="flex-wrap">
              <Button type="button" variant="outline" autoFocus onClick={closeXfer}>Cancel</Button>
              {choices.map(([v, look, label]) => <Button key={v} type="button" variant={look} data-xfer-choice={v} onClick={() => xfer && "done" in xfer && xfer.done([v === "go" ? null : v, deleteToo])}>{label}</Button>)}
            </DialogFooter>
          </> : said ? <>
            <DialogTitle>{said.title}</DialogTitle>
            <DialogDescription>{said.text}</DialogDescription>
            {said.sending && <div className="grid gap-1">
              <progress className="w-full" value={progress?.id === said.sending ? progress.sent : 0} max={progress?.id === said.sending ? progress.total || 1 : 1} />
              {progress?.id === said.sending && <p className="font-mono text-xs text-muted-foreground">{bytes(progress.sent) + " of " + bytes(progress.total)}</p>}
            </div>}
            {said.more && <p className="text-sm">{said.more}</p>}
            <DialogFooter><Button type="button" variant="outline" autoFocus onClick={closeXfer}>Close</Button></DialogFooter>
          </> : <>
            <DialogTitle>Not sent</DialogTitle>
            <DialogDescription>{xfer && "refused" in xfer ? xfer.refused.message || xfer.refused.error || "No answer." : ""}</DialogDescription>
            <DialogFooter>
              {xfer && "refused" in xfer && xfer.refused.setting && <Button type="button" onClick={() => { const k = (xfer as { refused: { setting: string } }).refused.setting; setXfer(null); openSetting(k) }}>Open Settings</Button>}
              <Button type="button" variant="outline" autoFocus onClick={closeXfer}>Close</Button>
            </DialogFooter>
          </>}
        </DialogContent>
      </Dialog>
      <RemoteFolders pick={folders} />
    </>
  )
}
