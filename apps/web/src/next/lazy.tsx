import * as React from "react"
import { Button } from "@/components/ui/button"

// React.lazy keeps a failed import for good, and /next has no error boundary, so a part whose code did not load (a
// dropped connection, a phone holding an older build) used to take the whole window down. With this lazy a failed load
// shows a line with Try again in that part's place; Try again loads the code again, and once it loads every later use
// of the part gets it.
// name: which of the file's exports the part is, when it is not the default one.
export function lazy<M, K extends keyof M = "default" & keyof M>(load: () => Promise<M>, name = "default" as K): M[K] {
  type Part = React.ComponentType<any>
  let got: Part | null = null
  const fetch = () => load().then((m) => ({ default: m[name] as Part }))
  const again = () => fetch().then((m) => (got = m.default))
  return React.lazy(() => fetch().catch((e) => {
    console.error("a part of P9 did not load", e)
    return { default: ((props: object) => <Retry again={again} got={() => got} props={props} />) as Part }
  })) as M[K]
}

// A part that shows nothing in its place while it loads.
export function part<M, K extends keyof M = "default" & keyof M>(load: () => Promise<M>, name?: K): M[K] {
  const Part = lazy(load, name) as React.ComponentType<any>
  return ((props: object) => <React.Suspense fallback={null}><Part {...props} /></React.Suspense>) as M[K]
}

function Retry({ again, got, props }: { again: () => Promise<React.ComponentType<any>>; got: () => React.ComponentType<any> | null; props: object }) {
  const [Part, setPart] = React.useState(() => got())
  const [busy, setBusy] = React.useState(false)
  if (Part) return <Part {...props} />
  return (
    <div role="alert" data-slot="part-failed" className="flex flex-wrap items-center gap-2 p-2 text-sm text-muted-foreground">
      This part of P9 did not load.
      <Button variant="outline" size="xs" disabled={busy}
        onClick={() => { setBusy(true); again().then((c) => setPart(() => c), () => setBusy(false)) }}>Try again</Button>
    </div>
  )
}
