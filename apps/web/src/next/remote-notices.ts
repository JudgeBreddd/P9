// A remote's update steps and its connection dropping (main's p9:server-update), each a notice in the Notification
// Center (words from the protocol's serverUpdateNotice). What the remote still lacks after an update is its own notice, told
// once per item per remote until its command changes, from the `eh-setup:<host>` record both screens keep, so a reload or
// the other screen draws the same one.
import { AFTER_CHECK, setupNotice, setupShown, setupStep } from "../helpers.mjs"
import { serverUpdateNotice } from "../../../../packages/protocol/index.mjs"
import { alertWindow, notices, say, type Notice } from "./say"

const read = (host: string) => { try { const r = JSON.parse(localStorage.getItem("eh-setup:" + host) as string); return r && typeof r === "object" && !Array.isArray(r) ? r : {} } catch { return {} } }
function draw(host: string, record: object, tell: boolean) {
  const items = setupShown(record), key = "setup:" + host
  if (!items.length) return notices.forget(key)
  const a: Notice = { kind: "remote setup", txt: setupNotice(items).txt, level: "ok", setup: items, host, key }
  if (tell) say(a); else notices.keep(a)
}
// The record first, then the notice: a reload between draws it from the record, late but not lost.
export function setupApply(host: string, ev: object) {
  const was = read(host), { record, told } = setupStep(was, ev)
  if (JSON.stringify(record) !== JSON.stringify(was)) try { localStorage.setItem("eh-setup:" + host, JSON.stringify(record)) } catch { /* full: told again later */ }
  draw(host, record, told.length > 0)
}
function onUpdate(u: any) {
  const n = serverUpdateNotice(u)
  if (!n) return
  say(n.a as Notice, !n.keep)
  // A remote too old to update itself: its steps at once, in the window of the kept notice, so its Dismiss clears that row.
  if (n.a.steps) alertWindow.show(notices.get().at(-1)!)
  if (typeof u.host === "string" && AFTER_CHECK.has(u.phase) && Array.isArray(u.missing)) setupApply(u.host, { type: "update", phase: u.phase, missing: u.missing })
}
const p9 = () => (window as any).p9
let wired = false
export function wireRemoteNotices() {
  if (wired || !p9()?.onServerUpdate) return
  wired = true
  for (let i = 0; i < localStorage.length; i++) { const k = localStorage.key(i); if (k?.startsWith("eh-setup:")) draw(k.slice(9), read(k.slice(9)), false) }
  p9()?.onServerUpdate?.(onUpdate)
  // The last event, for a window that loads after it (a saved remote reconnecting at launch, a reload mid-update).
  p9()?.serverUpdate?.().then(onUpdate, () => {})
}
