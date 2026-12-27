// A machine asking to join this one's group, and one that was added, each a notice in the Notification Center. Read from this
// page's own P9 (the window's or the phone's) while the page is on screen. An answer on any other machine takes the notice away.
// ponytail: asked every 10 s; have the daemon push it if a request ever has to show faster.
import { ownCall } from "./phone-chat.mjs"
import { alertWindow, notices, say } from "./say"
import type { Ask, Group } from "./join-machine"

const EVERY_MS = 10_000, SEEN = "p9-added-machines:", KEY = "machine-ask:"
type Link = { machineId: string; name: string; introducedBy?: string | null }

const told = new Set<string>()
async function look() {
  const r = await ownCall("machineLink", {}).catch(() => null), group = r?.body?.group as Group | undefined
  // An older P9 has no group. A linked machine's window here may only look (see your-machines.tsx).
  if (r?.status !== 200 || !group?.me || r.body.self?.startsWith("link:")) return
  const asks = [...r.body.requests, ...group.asks].filter((ask: Ask) => (ask.state ?? "pending") === "pending") as Ask[]
  const now = new Set(asks.map((ask) => KEY + ask.id))
  for (const ask of asks) {
    if (told.has(KEY + ask.id)) continue
    told.add(KEY + ask.id)
    say({ kind: "Your machines", txt: `${ask.name} wants to join your machines. Code ${ask.code}`, key: KEY + ask.id, join: ask.id })
  }
  for (const key of told) if (!now.has(key)) {
    told.delete(key)
    notices.forget(key)
    if (alertWindow.get()?.a.key === key) alertWindow.close()
  }
  const links = r.body.links as Link[], ids = links.map((l) => l.machineId)
  // One list for each P9 this window works on.
  const key = SEEN + group.me.id
  let seen: unknown = null
  try { seen = JSON.parse(localStorage.getItem(key) ?? "null") } catch { /* as if never written */ }
  // The first look only writes down what is linked already.
  if (Array.isArray(seen)) for (const l of links) {
    if (seen.includes(l.machineId)) continue
    const by = l.introducedBy && links.find((other) => other.machineId === l.introducedBy)?.name
    say({ kind: "Your machines", level: "ok", txt: `${l.name} was added to your machines${by ? `, through ${by}` : ""}.`, key: "machine-added:" + l.machineId })
  }
  try { localStorage.setItem(key, JSON.stringify(ids)) } catch { /* full: told again later */ }
}

export function watchMachines() {
  let busy = false
  const ask = () => {
    if (busy || document.hidden) return
    busy = true
    void look().catch(() => {}).finally(() => { busy = false })
  }
  ask()
  const t = setInterval(ask, EVERY_MS)
  document.addEventListener("visibilitychange", ask)
  return () => { clearInterval(t); document.removeEventListener("visibilitychange", ask) }
}
