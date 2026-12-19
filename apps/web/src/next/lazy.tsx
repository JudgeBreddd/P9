import * as React from "react"
import { Button } from "@/components/ui/button"

// React.lazy keeps a failed import for good, and /next has no error boundary, so a part whose code did not load (a
// dropped connection, a phone holding an older build) used to take the whole window down. With this lazy a failed load
// shows a line with Try again in that part's place; Try again loads the code again, and once it loads every later use
// of the part gets it.
export function lazy<T extends React.ComponentType<any>>(load: () => Promise<{ default: T }>): React.LazyExoticComponent<T> {
  let got: T | null = null
  const again = () => load().then((m) => (got = m.default))
  return React.lazy(() => load().catch((e) => {
    console.error("a part of P9 did not load", e)
    return { default: ((props: React.ComponentProps<T>) => <Retry again={again} got={() => got} props={props} />) as unknown as T }
  }))
}

function Retry({ again, got, props }: { again: () => Promise<React.ComponentType<any>>; got: () => React.ComponentType<any> | null; props: object }) {
  const [Part, setPart] = React.useState(() => got())
  const [busy, setBusy] = React.useState(false)
  if (Part) return <Part {...props} />
  return (
    <div role="alert" data-slot="part-failed" className="flex flex-wrap items-center gap-2 p-2 text-sm text-muted-foreground">
      This part of P9 did not load.
      <Button type="button" variant="outline" size="xs" disabled={busy}
        onClick={() => { setBusy(true); again().then((c) => setPart(() => c), () => setBusy(false)) }}>Try again</Button>
    </div>
  )
}
