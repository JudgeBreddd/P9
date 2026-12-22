import * as React from "react"
import { GIT_WHY, METHOD } from "../git-state.mjs"
import { liveCall } from "../live-call.mjs"
import { Button } from "@/components/ui/button"
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog"

export type ReferenceResult = {
  repo: string
  number: number
  kind: "issue" | "pull"
  url: string
  title: string
  state: string
  body: string
  draft: boolean
  canMerge?: boolean
  head?: string
  checks: { name: string; state: string }[] | null
  comments: { id: number; body: string; author: string; path?: string }[]
  commentsIncomplete: boolean
}

export type GithubMerge = { repo: string; prHead: string; confirm?: string }
type MergeConfirmation = { token: string; title: string; repo: string; prHead: string; base: string; method: keyof typeof METHOD }
export type GithubAnswer = { status?: number; body?: Partial<ReferenceResult> & Partial<MergeConfirmation> & {
  error?: string; diff?: string; truncated?: boolean; merged?: boolean
} }

const messages: Record<string, string> = {
  "github-reference-unavailable": "GitHub could not find this reference or the current login cannot read it.",
  "gh-missing": "Install the GitHub CLI on the machine running P9.",
  "gh-signed-out": "Sign in to the GitHub CLI on the machine running P9.",
  "github-not-linked": "This project has no linked GitHub repository.",
  "github-link-changed": "The project’s GitHub link changed. Reopen the reference to see the current repository.",
}

function GithubReferenceDialog({ number, read, merge, close, openLink }: {
  number: number
  read: (diff?: true) => Promise<GithubAnswer>
  merge: (action: GithubMerge) => Promise<GithubAnswer>
  close: () => void
  openLink: (url: string) => void
}) {
  const readRef = React.useRef(read)
  readRef.current = read
  const [answer, setAnswer] = React.useState<GithubAnswer | null>(null)
  const [patch, setPatch] = React.useState<GithubAnswer | null>(null)
  const [loadingDiff, setLoadingDiff] = React.useState(false)
  const [mergeAsk, setMergeAsk] = React.useState<MergeConfirmation | null>(null)
  const [merging, setMerging] = React.useState(false)
  const [mergeError, setMergeError] = React.useState("")
  const [merged, setMerged] = React.useState(false)
  const [attempt, setAttempt] = React.useState(0)
  React.useEffect(() => {
    let current = true
    readRef.current().then((reply) => { if (current) setAnswer(reply) })
    return () => { current = false }
  }, [attempt])
  const item = answer?.status === 200 ? answer.body as ReferenceResult : null
  const error = answer?.body?.error
  const loadDiff = async () => {
    setLoadingDiff(true)
    setPatch(await readRef.current(true))
    setLoadingDiff(false)
  }
  const sendMerge = async (confirmation?: MergeConfirmation) => {
    if (!item?.head) return
    setMerging(true)
    setMergeError("")
    const reply = await merge({ repo: item.repo, prHead: item.head, ...(confirmation && { confirm: confirmation.token }) })
    setMerging(false)
    if (reply.body?.error === "confirm-merge") {
      setMergeAsk(reply.body as MergeConfirmation)
    } else {
      setMergeAsk(null)
      if (reply.status === 200 && reply.body?.merged) {
        setMerged(true)
        setAttempt((n) => n + 1)
      } else {
        const why = reply.body?.error ?? ""
        setMergeError(messages[why] ?? (GIT_WHY as Record<string, string>)[why] ?? "GitHub did not confirm the merge.")
        // new commits since this was read: read the PR again so the next Merge pins the new head
        if (why === "pr-moved") setAttempt((n) => n + 1)
      }
    }
  }
  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent className="max-h-[85dvh] overflow-y-auto sm:max-w-2xl">
        <DialogHeader>
          <DialogTitle className="break-words">{item ? `#${number} ${item.title}` : `GitHub reference #${number}`}</DialogTitle>
          <DialogDescription>{item && `${item.repo} · ${item.draft ? "Draft" : item.state.toLowerCase()}`}</DialogDescription>
        </DialogHeader>
        {!answer && <p role="status">Reading GitHub…</p>}
        {answer && !item && <div>
          <p role="alert">{messages[error ?? ""] ?? "GitHub did not answer."}</p>
          <Button type="button" variant="outline" size="sm" onClick={() => { setAnswer(null); setAttempt((n) => n + 1) }}>Retry</Button>
        </div>}
        {item && <>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" size="sm" onClick={() => openLink(item.url)}>Open on GitHub</Button>
            {item.canMerge && !mergeAsk && !merged && <Button type="button" variant="outline" size="sm" disabled={merging}
              onClick={() => void sendMerge()}>{merging ? "Checking merge…" : "Merge pull request…"}</Button>}
          </div>
          {mergeAsk && <section aria-label="Confirm merge" className="flex flex-col gap-2 rounded-lg border border-border p-3">
            <p className="text-sm">{METHOD[mergeAsk.method]} #{number} into <b>{mergeAsk.base}</b> on <b>{mergeAsk.repo}</b>.</p>
            <p className="text-xs text-muted-foreground">GitHub will merge commit <code>{mergeAsk.prHead.slice(0, 7)}</code> if it is still the pull request’s head.</p>
            <div className="flex gap-2">
              <Button type="button" size="sm" disabled={merging} onClick={() => void sendMerge(mergeAsk)}>{merging ? "Merging…" : "Confirm merge"}</Button>
              <Button type="button" variant="ghost" size="sm" disabled={merging} onClick={() => setMergeAsk(null)}>Cancel</Button>
            </div>
          </section>}
          {mergeError && <p role="alert" className="text-sm text-destructive">{mergeError}</p>}
          {merged && <p role="status" className="text-sm">Merged pull request #{number}.</p>}
          {item.body && <p className="whitespace-pre-wrap break-words text-sm">{item.body}</p>}
          {item.kind === "pull" && <>
            <section aria-label="Checks" className="flex flex-col gap-1">
              <h3 className="text-sm font-medium">Checks</h3>
              {!item.checks ? <p className="text-sm text-muted-foreground">Checks unavailable.</p>
                : item.checks.length === 0 ? <p className="text-sm text-muted-foreground">No checks.</p>
                : <ul className="text-sm">{item.checks.map((c, i) => <li key={`${c.name}-${i}`}>{c.name} · {c.state.toLowerCase().replaceAll("_", " ")}</li>)}</ul>}
            </section>
            <section aria-label="Diff">
              {patch?.status === 200 ? <>
                <pre className="max-h-[40dvh] overflow-auto rounded-lg border border-border p-2 text-xs">{patch.body?.diff || "No diff."}</pre>
                {patch.body?.truncated && <p className="text-xs text-muted-foreground">Showing the first part of the diff.</p>}
              </> : <>
                <Button type="button" variant="outline" size="sm" disabled={loadingDiff} onClick={() => void loadDiff()}>{loadingDiff ? "Loading diff…" : "View diff"}</Button>
                {patch && <p role="alert" className="text-sm">The diff could not be loaded.</p>}
              </>}
            </section>
          </>}
          <section aria-label="Comments" className="flex flex-col gap-2">
            <h3 className="text-sm font-medium">Comments</h3>
            {item.commentsIncomplete && <p className="text-xs text-muted-foreground">Some comments may be missing.</p>}
            {item.comments.length === 0 && !item.commentsIncomplete && <p className="text-sm text-muted-foreground">No comments.</p>}
            {item.comments.map((comment) => <div key={`${comment.path ? "inline" : "thread"}-${comment.id}`} className="rounded-lg border border-border p-2 text-sm">
              <p className="break-words font-medium">{comment.author || "GitHub user"}{comment.path && <span className="ml-2 font-mono text-xs text-muted-foreground">{comment.path}</span>}</p>
              <p className="whitespace-pre-wrap break-words">{comment.body}</p>
            </div>)}
          </section>
        </>}
      </DialogContent>
    </Dialog>
  )
}

type GithubStore = {
  githubReference: (chat: string, number: number, diff?: true) => Promise<GithubAnswer>
  /** Marks the open chat's git stale and reads its PR again (after a merge). */
  gitPr: () => void
}

// Mounted by NextApp only while a desktop chat of a linked project is open (keyed by chat and repository, so either
// changing closes the view). A #N reference button in the chat, or the Git card's View PR (the "p9-github" event),
// opens that number here; kept out of NextApp so none of it is parsed before /next is usable.
// The merge call goes from here, not from the store, so /next parses none of it at start (sprint-page.tsx's way); a merge
// that went through marks the chat's git stale and reads its PR again.
const mergeOn = (id: string, number: number, merge: GithubMerge, store: GithubStore): Promise<GithubAnswer> =>
  liveCall((a: string, b: object) => (window as any).p9.chat(a, b), "githubMerge", { id, number, merge })
    .then((x: { r: GithubAnswer }) => { if (x.r?.status === 200) store.gitPr(); return x.r }, () => ({}))

export default function GithubReferences({ chat, store, openLink }: { chat: string; store: GithubStore; openLink: (url: string) => void }) {
  const [number, setNumber] = React.useState<number | null>(null)
  React.useEffect(() => {
    const click = (event: MouseEvent) => {
      const button = (event.target as Element | null)?.closest?.<HTMLElement>("[data-github-reference]")
      if (button) setNumber(Number(button.dataset.githubReference))
    }
    const ask = (event: Event) => setNumber((event as CustomEvent<number>).detail)
    document.addEventListener("click", click)
    window.addEventListener("p9-github", ask)
    return () => { document.removeEventListener("click", click); window.removeEventListener("p9-github", ask) }
  }, [])
  return number ? <GithubReferenceDialog key={number} number={number} close={() => setNumber(null)}
    read={(diff) => store.githubReference(chat, number, diff)} merge={(merge) => mergeOn(chat, number, merge, store)} openLink={openLink} /> : null
}
