import * as React from "react"
import { CircleDot, GitMerge, GitPullRequest, GitPullRequestClosed, GitPullRequestDraft } from "lucide-react"
import { cn } from "@/lib/utils"
import { call, messages, onGithub, type GithubAnswer } from "./github-reference-dialog"
import { refSymbolKind, refTone } from "./github-ref-state.mjs"

export type GithubRef = {
  number: number
  title: string
  kind: "pull" | "issue"
  state: string
  draft?: boolean
  checks?: string | null
  mergeable?: string | null
  author?: string
  opened?: string | null
  updated?: string | null
  mergedAt?: string | null
  branch?: string | null
}

export type ChatRefs = {
  repo?: string
  byNumber: Map<number, GithubRef>
  list: GithubRef[]
  error?: string
  missing: Set<number>
  version: number
}

const stores = new Map<string, ChatRefs>()
const inflight = new Map<string, Promise<ChatRefs>>()
const lookups = new Map<string, Promise<GithubRef | null>>()
const subs = new Map<string, Set<() => void>>()

const empty = (): ChatRefs => ({ byNumber: new Map(), list: [], missing: new Set(), version: 0 })
const ensure = (chat: string): ChatRefs => stores.get(chat) ?? (stores.set(chat, empty()), stores.get(chat)!)
const notify = (chat: string) => {
  const s = stores.get(chat)
  if (s) s.version += 1
  subs.get(chat)?.forEach((fn) => fn())
}

// Keep every subscriber for active chats fresh when the daemon reports a GitHub cache change.
let listening = false
function ensureListener() {
  if (listening || typeof window === "undefined") return
  listening = true
  onGithub(() => {
    for (const chat of subs.keys()) if ((subs.get(chat)?.size ?? 0) > 0) void readChatRefs(chat)
  })
}

export function getChatRefs(chat: string): ChatRefs | null {
  return stores.get(chat) ?? null
}

export function getChatRef(chat: string, number: number): GithubRef | null {
  return stores.get(chat)?.byNumber.get(number) ?? null
}

// Read the chat's linked repository's open PRs, open issues, recently merged and closed PRs from P9's cache.
// Order for the # list: open PRs, then issues, then recently merged ones.
export function readChatRefs(chat: string): Promise<ChatRefs> {
  const existing = inflight.get(chat)
  if (existing) return existing
  const job = call("githubPulls", { id: chat, refs: true }).then((r: GithubAnswer) => {
    const b = r.body as unknown as {
      repo?: string
      pulls?: Partial<GithubRef>[]
      issues?: Partial<GithubRef>[]
      merged?: Partial<GithubRef>[]
      closed?: Partial<GithubRef>[]
      error?: string
    } | undefined
    const s = ensure(chat)
    if (r.status === 409) {
      s.repo = undefined; s.byNumber.clear(); s.list = []; s.missing.clear(); s.error = messages[b?.error ?? ""] ?? b?.error ?? "GitHub did not answer."
      notify(chat)
      return s
    }
    if (r.status !== 200 || !b?.pulls) {
      if (!s.list.length) s.error = messages[b?.error ?? ""] ?? b?.error ?? "GitHub did not answer."
      notify(chat)
      return s
    }
    if (b.repo && s.repo && b.repo.toLowerCase() !== s.repo.toLowerCase()) {
      s.byNumber.clear()
      s.missing.clear()
    }
    if (b.repo) s.repo = b.repo
    const norm = (x: Partial<GithubRef>, kind: "pull" | "issue", fallbackState: string): GithubRef => ({
      number: Number(x.number),
      title: String(x.title ?? ""),
      kind,
      state: x.state ?? fallbackState,
      draft: !!x.draft,
      checks: x.checks ?? null,
      mergeable: x.mergeable ?? null,
      author: x.author ?? "",
      opened: x.opened ?? null,
      updated: x.updated ?? null,
      mergedAt: x.mergedAt ?? null,
      branch: x.branch ?? null,
    })
    const openPulls = b.pulls.map((p) => norm(p, "pull", "OPEN"))
    const openIssues = (b.issues ?? []).map((i) => norm(i, "issue", "OPEN"))
    const mergedPulls = (b.merged ?? []).map((p) => norm(p, "pull", "MERGED"))
    const closedPulls = (b.closed ?? []).map((p) => norm(p, "pull", "CLOSED"))
    const fresh = new Set([...openPulls, ...openIssues, ...mergedPulls, ...closedPulls].map((item) => item.number))
    // Drop previously OPEN items that disappeared from every fresh list (e.g. a closed issue).
    for (const [n, prev] of s.byNumber) {
      if (prev.state === "OPEN" && !fresh.has(n)) s.byNumber.delete(n)
    }
    // Keep any single-ref lookups already resolved, overlaid by the fresh list.
    for (const item of [...closedPulls, ...mergedPulls, ...openIssues, ...openPulls]) {
      s.byNumber.set(item.number, item)
      s.missing.delete(item.number)
    }
    s.list = [...openPulls, ...openIssues, ...mergedPulls]
    s.error = undefined
    notify(chat)
    return s
  }).finally(() => inflight.delete(chat))
  inflight.set(chat, job)
  return job
}

// Look up a single #N once when the cached list does not have it; confirmed misses are remembered.
export function lookupChatRef(chat: string, number: number): Promise<GithubRef | null> {
  const s = ensure(chat)
  const hit = s.byNumber.get(number)
  if (hit) return Promise.resolve(hit)
  if (s.missing.has(number)) return Promise.resolve(null)
  const key = `${chat}#${number}`
  const existing = lookups.get(key)
  if (existing) return existing
  const job = call("githubReference", { id: chat, number, summary: true }).then((r: GithubAnswer) => {
    const b = r.body as unknown as Partial<GithubRef> & { error?: string } | undefined
    if (r.status === 200 && b?.number) {
      const ref: GithubRef = {
        number: Number(b.number),
        title: String(b.title ?? ""),
        kind: b.kind === "issue" ? "issue" : "pull",
        state: b.state ?? "OPEN",
        draft: !!b.draft,
        checks: b.checks ?? null,
        mergeable: b.mergeable ?? null,
        author: b.author ?? "",
        opened: b.opened ?? null,
        updated: b.updated ?? null,
        mergedAt: b.mergedAt ?? null,
        branch: b.branch ?? null,
      }
      s.byNumber.set(ref.number, ref)
      s.missing.delete(number)
      notify(chat)
      return ref
    }
    if (r.status === 404) {
      s.missing.add(number)
      notify(chat)
    }
    return null
  }).catch(() => null).finally(() => lookups.delete(key))
  lookups.set(key, job)
  return job
}

export function subscribeChatRefs(chat: string, fn: () => void): () => void {
  ensureListener()
  let set = subs.get(chat)
  if (!set) { set = new Set(); subs.set(chat, set) }
  set.add(fn)
  return () => {
    set?.delete(fn)
    if (set?.size === 0) subs.delete(chat)
  }
}

export function useChatRefs(chat: string | null | undefined): ChatRefs | null {
  const [, bump] = React.useState(0)
  React.useEffect(() => {
    if (!chat) return
    const off = subscribeChatRefs(chat, () => bump((n) => n + 1))
    void readChatRefs(chat)
    return off
  }, [chat])
  return chat ? stores.get(chat) ?? null : null
}

const ICONS = {
  open: GitPullRequest,
  draft: GitPullRequestDraft,
  merged: GitMerge,
  closed: GitPullRequestClosed,
  issue: CircleDot,
} as const

export function RefSymbol({ item, inList = false, className }: {
  item: { kind?: string; state?: string | null; draft?: boolean; checks?: string | null; mergeable?: string | null }
  inList?: boolean
  className?: string
}) {
  const Icon = ICONS[refSymbolKind(item) as keyof typeof ICONS] ?? GitPullRequest
  return <Icon aria-hidden="true" data-pr-tone={refTone(item, inList)} className={cn("size-3.5 shrink-0", className)} />
}
