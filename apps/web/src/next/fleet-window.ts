// Same settings on all my machines, the page's half (server fleet-settings.mjs): the settings only a window or a browser keeps
// (WINDOW there) and the mode new chats start in, kept the same as the daemon's while the switch is on.
// seen: each value as it was after the last look. Changed here since: an edit, sent to the daemon. Else the daemon's is taken.
// While it is off nothing is taken; the computer's own window still tells its daemon, so a P9 with its window closed, or
// a phone that turns the switch on, has this machine's values. Loaded with the first events reply that counts fleet changes.
import { ownCall } from "./phone-chat.mjs"
import { save, settings } from "./settings-core"
import { modes } from "../helpers.mjs"
import { modesKnown, setWarnsLoose, warnsLoose } from "../security.mjs"

type Values = Record<string, unknown>
const SEEN = "p9-fleet-seen", MODE = "mode:", START = "p9-mode-default:"
const p9 = () => (window as any).p9
const text = (v: unknown) => JSON.stringify(v)
const asIs = (s: string | null) => { try { return JSON.parse(s ?? "{}") as Values } catch { return {} } }
const keep = (key: string, v: string | false) => (v ? localStorage.setItem(key, v) : localStorage.removeItem(key))

// What this page has now. A key it does not keep (a phone has no name, a source build no updates) is left out.
async function mine(on: boolean) {
  const v: Values = {}, saved = settings.get(), up = p9()?.updates ? await p9().updates().catch(() => null) : null
  if (saved) { v.name = saved.name; if (saved.focus) v.focus = saved.focus }
  if (up && up.state !== "off") v.nightly = !!up.nightly
  if (modesKnown()) v["warn-loose"] = warnsLoose()
  if (p9()?.openLink) v["ask-links"] = !localStorage.getItem("p9-link-ok")
  if (on) for (const a of Object.keys(modes)) v[MODE + a] = localStorage.getItem(START + a) ?? ""
  return v
}
const take = (key: string, v: any): unknown => key === "name" || key === "focus" ? save({ [key]: v })
  : key === "nightly" ? p9().updates({ nightly: v })
  : key === "warn-loose" ? setWarnsLoose(v)
  : key === "ask-links" ? keep("p9-link-ok", !v && "1")
  : keep(START + key.slice(MODE.length), v)

// press: the user turns the switch on here. In the computer's own window what this page has goes to the daemon first,
// whatever that had; a phone takes the daemon's: the computer's
// last told ones, without modes Unrestricted mode set in that window alone.
async function look(press = false) {
  const [now, starts] = await Promise.all([ownCall("machineLink", { settings: null }), ownCall("newChatDefaults", {})])
  if (now?.status !== 200 || !now.body?.window) return false
  const on = press || now.body.on === true
  if (!on && !p9()?.chat) { localStorage.removeItem(SEEN); return true }
  // Modes are not told while off, so one seen before would make a pick made meanwhile look like an edit once it is on again.
  const seen = Object.fromEntries(Object.entries(asIs(localStorage.getItem(SEEN))).filter(([key]) => on || !key.startsWith(MODE)))
  const own = await mine(on), taken: string[] = [], window_: Values = {}, set: Record<string, { mode: string }> = {}
  const theirs: Values = { ...now.body.window }
  if (starts?.status === 200) for (const a of Object.keys(modes)) theirs[MODE + a] = starts.body?.[a]?.mode ?? ""
  for (const [key, v] of Object.entries(own)) {
    const isMode = key.startsWith(MODE), was = seen[key]
    if (isMode && starts?.status !== 200) { delete own[key]; continue }
    if (text(v) === text(theirs[key])) continue
    if (!on || theirs[key] === undefined || (press && p9()?.chat && !(isMode && v === "")) || (was !== undefined && text(was) !== text(v))) {
      if (isMode) set[key.slice(MODE.length)] = { mode: v as string }; else window_[key] = v
    } else { await take(key, theirs[key]); taken.push(key) }
  }
  const sent = await Promise.all([Object.keys(window_).length ? ownCall("machineLink", { window: window_ }) : null, Object.keys(set).length ? ownCall("newChatDefaults", { set }) : null])
  if (sent.some((r) => r && r.status !== 200)) return false
  // What was sent, so an edit made meanwhile is still one. A taken value is read again: one this page could not take is no edit.
  const after = taken.length ? await mine(on) : {}
  for (const key of taken) own[key] = after[key]
  localStorage.setItem(SEEN, text({ ...seen, ...own }))
  // The open chats' menus and buttons show what the daemon has.
  if (on && starts?.status === 200) dispatchEvent(new CustomEvent("p9-new-chat-defaults", { detail: sent[1]?.body ?? starts.body }))
  if (on) for (const name of ["p9:front", "p9:next-message", "p9:shared"]) dispatchEvent(new Event(name))
  return true
}

let last: number | null = null, turn: Promise<unknown> = Promise.resolve(), waiting = false
// count: the daemon's, which goes up at each change of a shared setting. The same count and nothing edited here: no call.
export function follow(count: number) {
  if (waiting) return
  waiting = true
  turn = turn.then(async () => {
    waiting = false
    if (p9()?.getSettings && !settings.get()) await new Promise<void>((done) => { const off = settings.subscribe(() => { off(); done() }) })
    const seen = localStorage.getItem(SEEN), was = asIs(seen)
    if (count === last && (seen === null || Object.entries(await mine(true)).every(([k, v]) => was[k] === undefined || text(was[k]) === text(v)))) return
    if (await look()) last = count
  }).catch(() => { /* the next reply looks again */ })
}
// The switch. On: resolves to what the daemon answered.
export const turnSettings = (on: boolean) => {
  const done = turn.then(async () => { if (on && !(await look(true))) return null; return ownCall("machineLink", { settings: on }) })
  turn = done.catch(() => {})
  return done
}
