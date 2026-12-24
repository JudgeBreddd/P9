// Stop command on a memory notice: ends the one program it names; the chat goes on. The program may have ended by itself
// since. Loaded on the press, so the bell costs the page's start nothing for it.
import { notices, say, type Notice } from "./say"
import { ownCall } from "./phone-chat.mjs"

export async function stopCommand(a: Notice) {
  const { pid, start, text } = a.command!
  const r = await ownCall("stopCommand", { id: a.chat, pid, start }).catch(() => null)
  const gone = r?.body?.error === "command-gone"
  if (r?.status !== 200 && !gone) return say({ kind: "memory", level: "bad", txt: `${text} could not be stopped. Open the chat and stop it there.` }, true)
  notices.dismiss(a)
  say(gone ? { kind: "memory", txt: `${text} had already ended.` } : { kind: "memory", level: "ok", txt: `Stopped ${text}.` }, true)
}
