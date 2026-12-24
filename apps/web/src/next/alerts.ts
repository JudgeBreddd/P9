// Alerts (Web Push) on this device: turning them on and off, the one offer when a chat first waits on you, the app icon's
// number, and the tap that opens an alert's chat (public/sw.js shows them). Settings > Alerts is settings-alerts.tsx. A
// paired device's page only: the daemon keeps one subscription for each (server push.mjs), and the desktop window has its own notices.
import * as React from "react"
import { toast } from "@/components/ui/toast"
import { onIOS } from "./settings-core"
import { phoneRequest } from "./phone-chat.mjs"

type State = { key: string; on: boolean; waiting: number; needs: boolean; asks: boolean; finished: boolean }
type Answer = { status: number; body: any }
// What this browser was last subscribed as: alerts are wanted here, so a subscription it lost is made again.
const MINE = "p9-push", OFFERED = "p9-push-offered"
const kept = (k: string) => { try { return localStorage.getItem(k) } catch { return null } }
const keep = (k: string, v: string | null) => { try { if (v === null) localStorage.removeItem(k); else localStorage.setItem(k, v) } catch { /* a private window: this visit only */ } }

export const able = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window
export const NOT_HERE = onIOS() ? "Add P9 to your Home Screen first: tap Share, then Add to Home Screen. Open P9 from its new icon and come back here."
  : "This browser cannot show alerts."
export const SAID_NO = onIOS() ? "Alerts are off for P9 on this device. Open the Settings app, then Notifications, then P9, and turn on Allow Notifications."
  : "This browser blocks alerts from P9. Allow notifications for this address in the browser's site settings."
// Which alerts come is P9's to change; how the device shows them is not.
export const PICKED_HERE = "Choose which alerts you get in P9, under Settings > Alerts."
export const SHOWN_BY = onIOS() ? "Not in P9: open this device's own Settings app, then Notifications, then P9."
  : "Not in P9: they are in this device's or browser's own notification settings."
const WHY: Record<string, string> = { "push-host-refused": "This browser uses a push company P9 does not send to. Apple's, Google's and Mozilla's work.",
  "push-gone": "The push company no longer knows this device. Turn alerts on again.", "push-off": "Alerts are off on this device.",
  "too-many": "That is enough tests for now. Try again in a minute.", "push-failed": "The push company did not take the alert. Check this machine's internet connection and try again." }
export const why = (r: Answer) => WHY[r.body?.error] ?? "P9 did not answer. Try again in a moment."

let state: State | null = null
const listeners = new Set<() => void>()
export const alerts = { get: () => state, subscribe: (fn: () => void) => (listeners.add(fn), () => void listeners.delete(fn)) }
export const take = (r: Answer) => {
  if (r.status !== 200) return r
  state = r.body as State
  listeners.forEach((fn) => fn())
  const nav = navigator as { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> }
  void (state.waiting ? nav.setAppBadge?.(state.waiting) : nav.clearAppBadge?.())?.catch(() => {})
  return r
}

const bytes = (key: string) => Uint8Array.from(atob(key.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0))
const same = (sub: PushSubscription, key: string) => { const own = new Uint8Array(sub.options.applicationServerKey ?? new ArrayBuffer(0)), want = bytes(key); return own.length === want.length && own.every((b, i) => b === want[i]) }
async function subscribe(key: string): Promise<Answer> {
  const push = (await navigator.serviceWorker.ready).pushManager, old = await push.getSubscription()
  // One made for another key, or one the daemon has dropped, would take no alerts: only a new one does.
  if (old && (!same(old, key) || !state?.on)) await old.unsubscribe()
  const sub = await push.subscribe({ userVisibleOnly: true, applicationServerKey: bytes(key) })
  const r = take(await phoneRequest("POST", "/push/save", { subscription: { endpoint: sub.endpoint, keys: sub.toJSON().keys } }))
  if (r.status === 200) keep(MINE, sub.endpoint)
  return r
}

// Call it inside the tap: iOS asks its question only there, so nothing may be waited for before it. Answers what went wrong, or null.
export async function turnOn(): Promise<string | null> {
  const said = await Notification.requestPermission()
  if (said !== "granted") return said === "denied" ? SAID_NO : "Alerts stay off until you allow them."
  try {
    if (!state) { const r = take(await phoneRequest("GET", "/push")); if (r.status !== 200) return why(r) }
    const r = await subscribe(state!.key)
    return r.status === 200 ? null : why(r)
  } catch { return "This device could not sign up for alerts. Check its internet connection and try again." }
}
export async function turnOff(): Promise<string | null> {
  const r = take(await phoneRequest("POST", "/push/off", {}))
  if (r.status !== 200) return why(r)
  keep(MINE, null)
  await navigator.serviceWorker.ready.then((w) => w.pushManager.getSubscription()).then((s) => s?.unsubscribe()).catch(() => {})
  return null
}

// The daemon's word on this device, read on opening and whenever P9 is shown again; a subscription the browser changed or
// lost is made again with no question, since the user already said yes here.
let reading: Promise<unknown> | null = null
const refresh = () => (reading ??= (async () => {
  const r = take(await phoneRequest("GET", "/push")), mine = kept(MINE)
  if (r.status !== 200 || !mine || !able() || Notification.permission !== "granted") return
  const sub = await (await navigator.serviceWorker.ready).pushManager.getSubscription()
  if (!state!.on || !sub || sub.endpoint !== mine || !same(sub, state!.key)) await subscribe(state!.key)
})().catch(() => {}).finally(() => { reading = null }))

// open answers false for a chat the list does not have yet; the address opens it once it is there.
export function Alerts({ chats, open }: { chats: { state: string; asks?: number }[]; open: (chat: string) => boolean }) {
  // How many things wait, as this page counts them: a change reads the daemon's own count for the icon again.
  const needs = chats.reduce((n, c) => n + (c.state === "needs-review" ? 1 : 0) + (c.asks ?? 0), 0)
  const go = React.useRef(open)
  go.current = open
  React.useEffect(() => {
    const tapped = (e: MessageEvent) => { const id = e.data?.p9Open; if (typeof id === "string" && go.current(id) === false) location.hash = "chat=" + id }
    const back = () => { if (!document.hidden) void refresh() }
    navigator.serviceWorker?.addEventListener("message", tapped)
    document.addEventListener("visibilitychange", back)
    return () => { navigator.serviceWorker?.removeEventListener("message", tapped); document.removeEventListener("visibilitychange", back) }
  }, [])
  React.useEffect(() => { void refresh() }, [needs])
  const s = React.useSyncExternalStore(alerts.subscribe, alerts.get)
  React.useEffect(() => {
    if (!s?.waiting || s.on || !able() || Notification.permission !== "default" || kept(OFFERED)) return
    keep(OFFERED, "1")
    const id = toast.add({ title: "Get an alert when a chat needs you?", description: "This device shows a notification, even with P9 closed. " + PICKED_HERE, timeout: 0,
      actionProps: { children: "Turn on", onClick: () => { void turnOn().then((bad) => toast.update(id, { title: bad ?? "Alerts are on", description: bad ? undefined : `${PICKED_HERE} Sound and banners: ${SHOWN_BY[0].toLowerCase()}${SHOWN_BY.slice(1)}`, timeout: bad ? 6000 : 15000, actionProps: undefined })) } } })
  }, [s])
  return null
}
