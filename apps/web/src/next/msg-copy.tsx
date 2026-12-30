// Copy a message's text as it was written (a reply's markdown). For a moment it shows and says how it went: a tick
// once the text is on the clipboard, a cross with the reason when it is not.
import * as React from "react"
import { CheckIcon, CopyIcon, XIcon } from "lucide-react"
import { Button } from "@/components/ui/button"

export default function MsgCopy({ text, what = "this message" }: { text: string; what?: string }) {
  const [said, setSaid] = React.useState("")
  const timer = React.useRef(0)
  const say = (s: string) => { setSaid(s); clearTimeout(timer.current); timer.current = window.setTimeout(() => setSaid(""), 2000) }
  return (<>
    <Button type="button" variant="ghost" size="icon-xs" aria-label={`Copy ${what}`} title={said || "Copy"}
      onClick={() => void Promise.resolve().then(() => navigator.clipboard.writeText(text)).then(() => say("Copied"), (e) => say(`Copy failed: ${e?.message || e}`))}>
      {said === "Copied" ? <CheckIcon data-slot="copied" /> : said ? <XIcon data-slot="copy-failed" className="text-destructive" /> : <CopyIcon />}
    </Button>
    <span className="sr-only" aria-live="polite">{said}</span>
  </>)
}
