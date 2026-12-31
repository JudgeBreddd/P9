import * as React from "react"
import { Button } from "@/components/ui/button"

// React.lazy keeps a failed import for good, and /next has no error boundary, so a part whose code did not load (a
// dropped connection, a phone holding an older build) used to take the whole window down. With this lazy a failed load
// shows a line with Try again in that part's place; Try again loads the code again, and once it loads every later use
// of the part gets it.
// name: which of the file's exports is the part; left out, its default one.
export function lazy<M, K extends keyof M = "default" & keyof M>(load: () => Promise<M>, name = "default" as K) {
  type T = M[K] extends React.ComponentType<any> ? M[K] : never
  let got: T | null = null
  const get = () => load().then((m) => (got = m[name] as T))
  return React.lazy<T>(() => get().then((part) => ({ default: part }), (e) => {
    console.error("a part of P9 did not load", e)
    return { default: ((props: React.ComponentProps<T>) => <Retry again={get} got={() => got} props={props} />) as unknown as T }
  }))
}

// A part whose windows a click opens: loaded after the page's first draw and kept drawn, so they open and close as if
// they had been there. Its box is seen only while one is asked for and its code did not load (loaded windows draw outside
// it): then it says so, above where a notice shows, with Try again, and Close, which takes back what was asked for.
const Unask = React.createContext<(() => void) | null>(null)
export function Later({ asked, unask, children }: { asked: boolean; unask: () => void; children: React.ReactNode }) {
  const [late, setLate] = React.useState(false)
  React.useEffect(() => setLate(true), [])
  return late && <Unask.Provider value={unask}><div className={asked ? "fixed right-4 bottom-28 z-50" : "hidden"}><React.Suspense fallback={null}>{children}</React.Suspense></div></Unask.Provider>
}

// A press that opens a pull request: a #N reference in the chat, or the "p9-github" event (View PR, the phone's button: 0 is
// the list). One listener for the PR view and for what stands in while its code loads, which keeps the press for it.
export function useGithubPress(pane: boolean | "page" | undefined, open: (n: number) => void) {
  const now = React.useRef(open)
  now.current = open
  React.useLayoutEffect(() => { // layout: the view takes over from its stand-in in one step, with no press lost between
    const click = (event: MouseEvent) => {
      const button = (event.target as Element | null)?.closest?.<HTMLElement>("[data-github-reference]")
      const at = button?.closest<HTMLElement>('[data-slot="split-pane"], [data-github-pane]')
      if (button && String(at?.dataset.githubPane ?? !!at) === String(pane ?? false)) now.current(Number(button.dataset.githubReference))
    }
    const asked = (event: Event) => now.current((event as CustomEvent<number>).detail)
    const ev = pane ? "p9-github-pane" : "p9-github"
    document.addEventListener("click", click)
    if (pane !== "page") window.addEventListener(ev, asked)
    return () => { document.removeEventListener("click", click); if (pane !== "page") window.removeEventListener(ev, asked) }
  }, []) // eslint-disable-line react-hooks/exhaustive-deps
}
export function GithubSoon({ pane, open }: { pane: boolean; open: (n: number) => void }) {
  useGithubPress(pane, open)
  return null
}

function Retry({ again, got, props }: { again: () => Promise<React.ComponentType<any>>; got: () => React.ComponentType<any> | null; props: object }) {
  const [Part, setPart] = React.useState(() => got())
  const [busy, setBusy] = React.useState(false)
  const unask = React.useContext(Unask)
  if (Part) return <Part {...props} />
  return (
    <div role="alert" data-slot="part-failed" className="flex flex-wrap items-center gap-2 p-2 text-sm text-muted-foreground">
      This part of P9 did not load.
      <Button type="button" variant="outline" size="xs" disabled={busy}
        onClick={() => { setBusy(true); again().then((c) => setPart(() => c), () => setBusy(false)) }}>Try again</Button>
      {unask && <Button type="button" variant="outline" size="xs" onClick={unask}>Close</Button>}
    </div>
  )
}
