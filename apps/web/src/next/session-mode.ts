// Persistent or dies-with-the-app, kept under the old screen's key so both screens share one choice. The desktop's main
// process holds it for the quit (p9:lifecycle mode): told at the start and on each change. No lifecycle: a phone or browser.
const KEY = "p9-session-mode"
const tell = (persistent: boolean) => { void (window as { p9?: { lifecycle?: (a: string, p: object) => Promise<unknown> } }).p9?.lifecycle?.("mode", { persistent })?.catch(() => {}) }
export const persistentNow = () => { try { return localStorage.getItem(KEY) !== "dies-with-app" } catch { return true } }
export const setPersistent = (on: boolean) => { try { localStorage.setItem(KEY, on ? "persistent" : "dies-with-app") } catch { /* private window */ } tell(on) }
export const tellMode = () => tell(persistentNow())
