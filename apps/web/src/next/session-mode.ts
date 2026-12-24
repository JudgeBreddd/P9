// Persistent or dies-with-the-app, kept under the old screen's key so both screens share one choice. The desktop's main
// process holds it for the quit (p9:lifecycle mode): told at the start and on each change. No lifecycle: a phone or browser.
import { keepKey, readKey } from "../browser.mjs"
const KEY = "p9-session-mode"
const tell = (persistent: boolean) => { void window.p9?.lifecycle?.("mode", { persistent })?.catch(() => {}) }
export const persistentNow = () => readKey(KEY) !== "dies-with-app"
export const setPersistent = (on: boolean) => { keepKey(KEY, on ? "persistent" : "dies-with-app"); tell(on) }
export const tellMode = () => tell(persistentNow())
