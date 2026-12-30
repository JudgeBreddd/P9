import * as React from "react"
import { Button } from "@/components/ui/button"
import { loadNew, newBuild } from "./new-build"

// React.lazy keeps a failed import for good, and /next has no error boundary, so a part whose code did not load (a
// dropped connection, a phone holding an older build) used to take the whole window down. With this lazy a failed load
// shows a line with Try again in that part's place; Try again loads the code again, and once it loads every later use
// of the part gets it. A page older than the server's build loads the new one instead (new-build.ts), or says that it can.
// name: which of the file's exports is the part; left out, its default one.
export function lazy<M, K extends keyof M = "default" & keyof M>(load: () => Promise<M>, name = "default" as K) {
  type T = M[K] extends React.ComponentType<any> ? M[K] : never
  let got: T | null = null, seen = false
  const seenBefore = () => seen || !(seen = true)
  const get = () => load().then((m) => (got = m[name] as T))
  return React.lazy<T>(() => get().then((part) => ({ default: part }), async (e) => {
    console.error("a part of P9 did not load", e)
    const lost = await newBuild()
    return { default: ((props: React.ComponentProps<T>) => <Retry first={lost} seenBefore={seenBefore} again={get} got={() => got} props={props} />) as unknown as T }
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

const SAID = "flex flex-wrap items-center gap-2 p-2 text-left text-sm text-muted-foreground"
/** A new build is there and only the user loads it. lost: what that loses, in words; then: what the user does, and why. */
export function Updated({ lost, then, children }: { lost: string[]; then: string; children?: React.ReactNode }) {
  return <div role="alert" data-slot="p9-updated" className={SAID}>
    <span>P9 was updated. {then}.{lost.length > 0 && ` A reload loses ${lost.join(", and ")}.`}</span>
    <Button type="button" variant="outline" size="xs" onClick={() => void loadNew()}>Reload</Button>
    {children}
  </div>
}

function Retry({ first, seenBefore, again, got, props }: { first: string[] | null; seenBefore: () => boolean; again: () => Promise<React.ComponentType<any>>; got: () => React.ComponentType<any> | null; props: object }) {
  const [Part, setPart] = React.useState(() => got())
  const [busy, setBusy] = React.useState(false)
  const [lost, setLost] = React.useState(first) // a new build is there: what loading it would lose
  // Shown again later, what stood in the way may be saved or sent: then the new build loads after all.
  React.useEffect(() => { if (first && seenBefore()) void newBuild().then(setLost) }, []) // eslint-disable-line react-hooks/exhaustive-deps
  const unask = React.useContext(Unask)
  if (Part) return <Part {...props} />
  const close = unask && <Button type="button" variant="outline" size="xs" onClick={unask}>Close</Button>
  if (lost) return <Updated lost={lost} then="Reload to open this part">{close}</Updated>
  return (
    <div role="alert" data-slot="part-failed" className={SAID}>
      This part of P9 did not load.
      <Button type="button" variant="outline" size="xs" disabled={busy}
        onClick={() => { setBusy(true); again().then((c) => setPart(() => c), async () => { setLost(await newBuild()); setBusy(false) }) }}>Try again</Button>
      {close}
    </div>
  )
}
