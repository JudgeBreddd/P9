// The colour theme on /next: P9's own colours, or a DUWOP theme's (lib/duwop.css and its packs). A theme changes colour
// tokens only (data-theme on <html>); the font, effects and layout stay P9's. /next is dark only, so a light-only theme is
// not offered and a light-and-dark one shows its dark colours. Kept per device (localStorage). The Dev Focus editor gets
// the colours too (desktop only: window.p9.look).
// The list of themes is in theme-choices.ts, loaded by Settings only: it is not in the JS /next parses at start.

const KEY = "p9-next-theme"
export function savedTheme(): string {
  try { return localStorage.getItem(KEY) ?? "" } catch { return "" }
}

// The space art in the left bar (space-art.tsx): on until turned off, per device. It is drawn for P9's own colours, so a theme hides it.
const ART = "p9-next-space-art", artWatchers = new Set<() => void>()
let art = true
try { art = localStorage.getItem(ART) !== "off" } catch { /* a private window: on */ }
const artChanged = () => artWatchers.forEach((f) => f())
export const spaceArt = {
  on: () => art,
  shown: () => art && !document.documentElement.dataset.theme,
  subscribe: (f: () => void) => { artWatchers.add(f); return () => { artWatchers.delete(f) } },
  set(on: boolean) {
    art = on
    try { localStorage.setItem(ART, on ? "on" : "off") } catch { /* a private window: this visit only */ }
    artChanged()
  },
}

// The editor cannot read oklch tokens: each one is painted on a 1x1 canvas and read back as #rrggbbaa.
const EDITOR_TOKENS = ["background", "foreground", "card", "primary", "primary-foreground", "muted", "muted-foreground", "accent", "border", "ring"]
function editorLook() {
  const css = getComputedStyle(document.documentElement), ctx = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!
  const hex = (token: string) => {
    ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = "#000"; ctx.fillStyle = css.getPropertyValue("--" + token).trim(); ctx.fillRect(0, 0, 1, 1)
    return "#" + [...ctx.getImageData(0, 0, 1, 1).data].map((n) => n.toString(16).padStart(2, "0")).join("")
  }
  return { dark: true, theme: document.documentElement.dataset.theme ?? "", colors: Object.fromEntries(EDITOR_TOKENS.map((t) => [t, hex(t)])) }
}

export function applyTheme(id: string, save = true) {
  const html = document.documentElement, set = () => { const c = getComputedStyle(html); return EDITOR_TOKENS.every((t) => c.getPropertyValue("--" + t).trim()) }
  delete html.dataset.theme
  // An id /next does not offer (no theme by that name, or one with no dark colours in next-themes.css) is dropped: DUWOP's shared
  // dark rule builds the colours from a theme's own --nc and --nh, so under an unknown id they come out empty.
  if (id && set()) { html.dataset.theme = id; if (!set()) { delete html.dataset.theme; id = "" } }
  if (save) try { localStorage.setItem(KEY, id) } catch { /* a private window: this visit only */ }
  artChanged()
  ;(window as any).p9?.look?.(editorLook()).catch(() => {})
}
