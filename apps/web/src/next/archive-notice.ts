// The unused-chats check archived chats (each live 'archived' event carries auto: { hours, at }): one quiet line in the
// bell per check, never a toast, as on the old screen. Each check counts its chats once
// (ids), or an older P9's record's count, which names none. A line closed stays closed while its check's last events come
// in. The checks said are kept on this machine (p9-archived-said, the newest 50, shared with the old screen), so a reload
// does not say them again.
import { notices } from "./say"

// The unused-chats check's line: how many it archived, after how long unused, and that nothing was deleted.
const archivedWords = (n: number, hours: number) => `Archived ${n} chat${n === 1 ? '' : 's'} unused for ${hours < 168 ? hours + ' hours' : hours / 24 + ' days'}. Nothing was deleted: the Archived page brings them back.`

type Check = { hours: number; at: number; ids?: string[]; count?: number }
const checks = new Map<number, { ids: Set<string>; count: number; shown: boolean }>()
const said = (): number[] => { try { return JSON.parse(localStorage.getItem("p9-archived-said") || "[]") } catch { return [] } }

export function autoArchived({ hours, at, ids, count }: Check, machine?: string) {
  const key = "archived:" + at
  let c = checks.get(at)
  if (c?.shown && !notices.get().some((x) => x.key === key)) return
  if (!c) checks.set(at, (c = { ids: new Set(), count: 0, shown: false }))
  for (const id of ids ?? []) c.ids.add(id)
  c.count = Math.max(c.count, count ?? 0)
  c.shown = true
  notices.keep({ kind: "archived", level: "ok", key, at, machine, txt: archivedWords(Math.max(c.ids.size, c.count), hours) })
  const s = said()
  if (!s.includes(at)) try { localStorage.setItem("p9-archived-said", JSON.stringify([...s, at].slice(-50))) } catch { /* no storage: said again after a reload */ }
}

// The daemon's checks this window has not said: read when the chats first load and after a catch-up, which skips the
// events in between. p9-archived-seen: the newest check an older window said. A read with no answer, or a P9 that failed
// it (5xx), is tried again; a P9 with no such setting (4xx) is not.
// ponytail: 5 tries 3 s apart; a P9 down longer says it at the next catch-up or reload.
export function readArchived(call: (action: string, body: object) => Promise<any>, machine?: string, tries = 0) {
  call("autoArchive", {}).then((r) => {
    if (r?.status !== 200) { if ((!r?.status || r.status >= 500) && tries < 4) setTimeout(() => readArchived(call, machine, tries + 1), 3000); return }
    let seen = 0; try { seen = +(localStorage.getItem("p9-archived-seen") ?? 0) || 0 } catch { /* no storage */ }
    const s = said()
    for (const c of Array.isArray(r.body?.checks) ? r.body.checks : r.body?.last ? [r.body.last] : [])
      if (checks.has(c.at) || (c.at > seen && !s.includes(c.at))) autoArchived(c, machine)
  })
}
