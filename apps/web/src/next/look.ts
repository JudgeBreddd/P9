// The colour theme on /next: P9's own colours, or a DUWOP theme's (lib/duwop.css and its packs). A theme changes colour
// tokens only (data-theme on <html>); the font, effects and layout stay P9's. /next is dark only, so a light-only theme is
// not offered and a light-and-dark one shows its dark colours. Kept per device (localStorage). The Dev Focus editor gets
// the colours too (desktop only: window.p9.look).
import { allowedThemes } from "@/lib/theme"

const KEY = "p9-next-theme"
export const themeChoices: [string, string][] = [["", "P9"], ...allowedThemes().filter((t) => t.dark !== false).map((t) => [t.id, t.name] as [string, string])]

export function savedTheme(): string {
  try {
    const id = localStorage.getItem(KEY) ?? ""
    return themeChoices.some(([v]) => v === id) ? id : ""
  } catch { return "" }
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
  const html = document.documentElement
  if (id) html.dataset.theme = id
  else delete html.dataset.theme
  if (save) try { localStorage.setItem(KEY, id) } catch { /* a private window: this visit only */ }
  ;(window as any).p9?.look?.(editorLook()).catch(() => {})
}
