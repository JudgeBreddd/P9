// Pets on /next, the old screen's (cards-modal.mjs tickPets, settings-view.mjs petSettings), in a lazy chunk: the page loads
// it only once a focus on screen has pets on (ChatPet) or Settings opens in a window that keeps pets (PetsGroup). Pets
// start off, so a fresh install loads no pet code and no sheet.
import * as React from "react"
import { Button } from "@/components/ui/button"
import { Input } from "@/components/ui/input"
import { Box, Pick, Row, save, settings, type Runners } from "./settings"
import { say } from "./say"
import { petLook, drawFrame, PET_W, PET_H, PET_WHY, PETS } from "../pets.mjs"

const p9 = () => (window as any).p9
type Look = Awaited<ReturnType<typeof petLook>>
export type PetFocus = { on: boolean; size: number; system: string | null; top: unknown; pane: unknown } & Record<string, unknown>
type Pets = Record<string, PetFocus>
// One decode per sheet for the window's life; a removed pet is forgotten so a new one by its name loads again.
const looks = new Map<string, Promise<Look>>()
const lookOf = (name: string) => { if (!looks.has(name)) looks.set(name, petLook(name)); return looks.get(name)! }
// undefined: still loading; null: none picked, or it could not be loaded.
function useLook(name: string | null) {
  const [look, setLook] = React.useState<{ name: string | null; look: Look | undefined }>({ name, look: undefined })
  React.useEffect(() => {
    let live = true
    if (name) lookOf(name).then((l) => { if (live) setLook({ name, look: l }) })
    return () => { live = false }
  }, [name])
  return !name ? null : look.name === name ? look.look : undefined
}

// The old screen's spot store: a chat's pet spot in px from its message box's top-left, kept for the last 200 dragged.
const SPOTS = "p9-pet-spots"
const spots = (): Record<string, { box: [number, number] }> => { try { return JSON.parse(localStorage.getItem(SPOTS) || "{}") } catch { return {} } }
type Chat = { id: string; agentId?: string; state: string; lastEvent?: string | null }

// A chat's pet acts out its state: waiting on you, thinking, working, failed after an error, a jump for 4 s when a turn
// ends, else idle. Rows: 0 idle, 4 jump, 5 failed, 6 waiting, 7 running, 8 thinking.
const rowsOf = (c: Chat, ended: number) => c.state === "needs-review" ? "6" : c.state === "running" ? (c.lastEvent === "thought" ? "8" : "7")
  : c.lastEvent === "error" ? "5" : Date.now() - ended < 4000 ? "4" : "0"

// The open chat's pet, beside its message box in main. Its agent's pet, else System's; a pick that cannot be loaded
// counts as none ("Same as System" in Settings).
export default function ChatPet({ chat, f, main }: { chat: Chat; f: PetFocus; main: React.RefObject<HTMLElement | null> }) {
  const own = typeof f[chat.agentId ?? ""] === "string" ? (f[chat.agentId!] as string) : null
  const ownLook = useLook(own), sysLook = useLook(f.system)
  const [name, look] = own && ownLook !== null ? [own, ownLook] : [f.system, sysLook]
  const ref = React.useRef<HTMLCanvasElement>(null)
  const now = React.useRef({ chat, ended: 0, drag: null as [number, number] | null })
  if (now.current.chat.id === chat.id && now.current.chat.state === "running" && chat.state !== "running") now.current.ended = Date.now()
  now.current.chat = chat
  const key = "next:" + chat.id
  const box = () => main.current?.querySelector<HTMLElement>('[data-slot="chat-dock"] [data-slot="composer"]')?.getBoundingClientRect()
  // ponytail: one 125 ms timer draws the frame and places the pet (the box moves with panels and the window); fine for one pet.
  React.useEffect(() => {
    if (!look) return
    let n = 0
    const tick = () => {
      const cv = ref.current, m = main.current, b = box()
      if (!cv || !m) return
      if (!document.hidden) drawFrame(cv.getContext("2d")!, look, rowsOf(now.current.chat, now.current.ended), n++)
      const r = m.getBoundingClientRect(), w = cv.offsetWidth, h = cv.offsetHeight
      if (!b || !r.width) return void (cv.hidden = true)
      cv.hidden = false
      // Until dragged: left of the message box's column, standing on the box's top edge; with no room there, just above its left end.
      const c = m.querySelector('[data-slot="dock-column"]')?.getBoundingClientRect() ?? b, beside = c.left - r.left >= w + 16
      const [x, y] = now.current.drag ?? spots()[key]?.box ?? [(beside ? c.left - 8 - w / 2 : c.left + w / 2) - b.left, (beside ? b.top - h / 2 : c.top - h / 2 - 4) - b.top]
      cv.style.left = Math.min(r.width, Math.max(0, b.left - r.left + x)) + "px"
      cv.style.top = Math.min(r.height, Math.max(0, b.top - r.top + y)) + "px"
    }
    tick()
    const t = setInterval(tick, 125)
    return () => clearInterval(t)
  }, [look, key, main])
  // Drag it anywhere in the chat; the spot is saved for this chat on release.
  const down = (e: React.PointerEvent) => {
    if (e.button) return
    e.preventDefault()
    const move = (ev: PointerEvent) => {
      const r = main.current?.getBoundingClientRect(), b = box(); if (!r || !b) return
      now.current.drag = [Math.round(Math.min(r.right, Math.max(r.left, ev.clientX)) - b.left), Math.round(Math.min(r.bottom, Math.max(r.top, ev.clientY)) - b.top)]
    }
    const up = () => {
      removeEventListener("pointermove", move); removeEventListener("pointerup", up)
      const at = now.current.drag; now.current.drag = null
      if (!at) return
      const all = spots(); delete all[key]; all[key] = { box: at } // newest last, so the trim drops the oldest
      for (const k of Object.keys(all).slice(0, -200)) delete all[k]
      localStorage.setItem(SPOTS, JSON.stringify(all))
    }
    addEventListener("pointermove", move); addEventListener("pointerup", up)
  }
  if (!look || !name) return null
  return (
    <canvas ref={ref} data-slot="chat-pet" data-pet-name={name} width={PET_W} height={PET_H} title="Drag to move" onPointerDown={down}
      className="absolute z-20 -translate-x-1/2 -translate-y-1/2 cursor-grab touch-none [image-rendering:pixelated]"
      style={{ height: f.size, width: Math.round(f.size * PET_W / PET_H) }} />
  )
}

function Thumb({ name }: { name: string }) {
  const look = useLook(name), ref = React.useRef<HTMLCanvasElement>(null)
  React.useEffect(() => { if (look && ref.current) drawFrame(ref.current.getContext("2d")!, look, "0", 0) }, [look])
  return <canvas ref={ref} width={PET_W} height={PET_H} className="h-12 w-11 [image-rendering:pixelated]" />
}

const FOCUS: [string, string][] = [["chat", "Chat Focus"], ["dev", "Dev Focus"], ["mission", "Mission Control"]]
type Library = { pets: { name: string; displayName: string }[]; importable?: number }
// Settings > General > Pets: the library (install from petdex.dev, add from a folder, remove), then one focus mode's pets
// at a time: shown or not, size, and a pet for System and for each agent.
export function PetsGroup({ runners }: { runners: () => Runners }) {
  const s = React.useSyncExternalStore(settings.subscribe, settings.get)
  const [lib, setLib] = React.useState<Library | null>(null)
  const [mode, setMode] = React.useState("chat")
  const [size, setSize] = React.useState<number | null>(null)
  const [installing, setInstalling] = React.useState(false)
  const refresh = React.useCallback(() => p9().listPets().then(setLib, () => {}), [])
  React.useEffect(() => { refresh() }, [refresh])
  const all = (s?.pet ?? {}) as Pets, f = all[mode]
  if (!lib) return null
  const setPet = (change: Partial<PetFocus>) => save((now) => ({ pet: { ...(now.pet as Pets), [mode]: { ...(now.pet as Pets)[mode], ...change } } }))
  const roles = [["system", "System"] as [string, string], ...runners().agents.map((a) => [a.id, a.name] as [string, string])]
  const add = (go: () => Promise<any>) => async () => {
    const r = await go().catch(() => null)
    if (!r) return say({ kind: "pets", txt: "Pets not added", level: "bad" }, true)
    if (r.added.length || r.refused.length) say({ kind: "pets", level: r.refused.length ? "warn" : "ok", txt: [r.added.length && "Added " + r.added.map((p: any) => p.name).join(", ") + ".",
      ...r.refused.map((p: any) => `${p.name} not added: ${(PET_WHY as Record<string, string>)[p.why] || p.why}.`)].filter(Boolean).join(" ") }, true)
    refresh()
  }
  const install = async (cmd: FormDataEntryValue | null) => {
    setInstalling(true)
    await add(() => p9().installPets(cmd))()
    setInstalling(false)
  }
  const remove = async (name: string, shown: string) => {
    if (!confirm(`Remove ${shown} from P9? Any copy in ~/.codex/pets stays.`)) return
    if (!(await p9().removePet(name).catch(() => null))) return say({ kind: "pets", txt: shown + " not removed", level: "bad" }, true)
    looks.delete(name)
    const clear = (x: PetFocus) => Object.fromEntries(Object.entries(x).map(([k, v]) => [k, v === name ? null : v]))
    await save((now) => ({ pet: Object.fromEntries(Object.entries(now.pet as Pets).map(([m, x]) => [m, clear(x)])) }))
    refresh()
  }
  // Copy this focus's picks (System and one per agent) to every focus; show, size and positions stay per focus.
  const picks = (x: PetFocus) => Object.fromEntries(roles.map(([r]) => [r, x[r] ?? null]))
  const same = f && Object.values(all).every((x) => roles.every(([r]) => (x[r] ?? null) === (f[r] ?? null)))
  const docs = (e: React.MouseEvent) => { if (p9()?.openPetdex) { e.preventDefault(); p9().openPetdex() } }
  return (
    <div data-slot="settings-pets" className="flex flex-col divide-y divide-border">
      <span className="pt-3 pb-1 text-xs font-medium text-muted-foreground" title={PETS.info}>Pets</span>
      <p className="py-2 text-xs text-muted-foreground">{PETS.info} Find a pet at <a className="underline" href="https://petdex.dev" target="_blank" rel="noreferrer" onClick={docs}>petdex.dev</a>, copy its install command and paste it below.</p>
      {p9().installPets && (
        <form className="flex gap-2 py-2" onSubmit={(e) => { e.preventDefault(); void install(new FormData(e.currentTarget).get("cmd")) }}>
          <Input name="cmd" aria-label="Pet install command" placeholder="npx petdex@latest install boba" autoComplete="off" spellCheck={false} className="flex-1" />
          <Button type="submit" size="sm" disabled={installing}>{installing ? "Installing…" : "Install"}</Button>
        </form>
      )}
      <div className="grid grid-cols-[repeat(auto-fill,minmax(6rem,1fr))] gap-2 py-2">
        {lib.pets.map((p) => (
          <figure key={p.name} className="relative m-0 grid justify-items-center gap-0.5 rounded-md border border-border px-1 py-1.5 text-center text-xs">
            <Thumb name={p.name} />
            <figcaption className="max-w-full truncate">{p.displayName}</figcaption>
            <Button variant="ghost" size="icon-xs" className="absolute top-0.5 right-0.5" title={"Remove " + p.displayName} aria-label={"Remove " + p.displayName}
              onClick={() => remove(p.name, p.displayName)}>×</Button>
          </figure>
        ))}
        {!lib.pets.length && <p className="text-xs text-muted-foreground">No pets yet.</p>}
      </div>
      {p9().addPets && (
        <div className="flex gap-2 py-2">
          {!!lib.importable && <Button size="sm" onClick={add(() => p9().importPets())}>Import {lib.importable} new petdex pet{lib.importable === 1 ? "" : "s"}</Button>}
          <Button variant="outline" size="sm" onClick={add(() => p9().addPets())}>Add pets…</Button>
        </div>
      )}
      <div role="group" aria-label="Focus mode" className="flex gap-1 py-2">
        {FOCUS.filter(([m]) => all[m]).map(([m, n]) => (
          <Button key={m} variant={m === mode ? "default" : "outline"} size="sm" aria-pressed={m === mode} onClick={() => { setMode(m); setSize(null) }}>{n}</Button>
        ))}
      </div>
      {f && <>
        <Box title={"Show pets in " + FOCUS.find(([m]) => m === mode)![1]} note={PETS.show} on={f.on} busy={false} change={(on) => setPet({ on })} />
        <Row title="Size" note={PETS.size}>
          <Input type="range" aria-label="Pet size" min={24} max={128} step={4} value={size ?? f.size} className="w-32 border-0 px-0 accent-primary dark:bg-transparent"
            onChange={(e) => setSize(+e.target.value)} onPointerUp={() => size != null && setPet({ size })} onKeyUp={() => size != null && setPet({ size })} />
          <span className="w-12 font-mono text-xs">{size ?? f.size}px</span>
        </Row>
        {/* A pick whose folder is gone shows as none, as the chat does (it falls back to System, or the spinner). */}
        {roles.map(([r, label]) => (
          <Row key={r} title={label} note={`The pet shown while ${r === "system" ? "P9 itself" : label} is working.`}>
            <Pick label={label + " pet"} value={lib.pets.some((p) => p.name === f[r]) ? (f[r] as string) : ""} off={false} change={(v) => setPet({ [r]: v || null })}
              choices={[["", r === "system" ? "None (spinner)" : "Same as System"], ...lib.pets.map((p) => [p.name, p.displayName] as [string, string])]} />
          </Row>
        ))}
        <Row title={PETS.perFocus}>
          <Button variant="outline" size="sm" disabled={same} onClick={() => save((now) => ({ pet: Object.fromEntries(Object.entries(now.pet as Pets).map(([m, x]) => [m, { ...x, ...picks(f) }])) }))}>
            Use these pets in all focus modes
          </Button>
        </Row>
        <Row title={PETS.drag}>
          <Button variant="ghost" size="sm" onClick={() => { localStorage.removeItem(SPOTS); setPet({ top: null, pane: null }) }}>Reset positions</Button>
        </Row>
      </>}
    </div>
  )
}
