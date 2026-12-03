import * as React from "react"
import {
  ChevronDownIcon,
  ChevronRightIcon,
  FileTextIcon,
  FolderIcon,
  LayersIcon,
  ListChecksIcon,
  MonitorIcon,
  PanelLeftIcon,
  PaperclipIcon,
  PlusIcon,
  SearchIcon,
  SlidersHorizontalIcon,
  SquareIcon,
  XIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { AskCard } from "@/components/ui/ask-card"
import { Button } from "@/components/ui/button"
import {
  Composer,
  ComposerFooter,
} from "@/components/ui/composer"
import { FocusSwitcher, type FocusMode } from "@/components/ui/focus-switcher"
import { GoalBar } from "@/components/ui/goal-bar"
import { Input } from "@/components/ui/input"
import { Kbd } from "@/components/ui/kbd"
import { MacroCard } from "@/components/ui/macro-card"
import {
  ModelMenu,
  type ModelAgent,
  type ModelConfig,
  type ModelOption,
} from "@/components/ui/model-menu"
import { Panel, PanelRow } from "@/components/ui/panel"
import { ProjectSwitcher } from "@/components/ui/project-switcher"
import {
  ResizableHandle,
  ResizablePanel,
  ResizablePanelGroup,
} from "@/components/ui/resizable"
import { ServerPicker } from "@/components/ui/server-picker"
import { SidebarFooter, SidebarNav } from "@/components/ui/sidebar-nav"
import { StatusGlyph } from "@/components/ui/status-glyph"
import { Tag } from "@/components/ui/tag"
import { StepGroup, type Step } from "@/components/ui/tool-steps"
import { TooltipProvider } from "@/components/ui/tooltip"
import { UsagePace } from "@/components/ui/usage-pace"
import { WorkspacePanel, type WorkspaceInfo } from "@/components/ui/workspace-panel"
import { createSeededFakeStore } from "./fake-store.mjs"

const SIDEBAR_STORAGE_KEY = "p9-next-sidebar-width"
const SIDEBAR_DEFAULT = 256
const SIDEBAR_MIN = 200
const SIDEBAR_MAX = 420
const READING_MAX_WIDTH = 760

type FileNode = {
  id: string
  name: string
  kind: "folder" | "file"
  size?: string
  children?: FileNode[]
}

type ChatMessage = {
  id: string
  role: "user" | "assistant" | "steps"
  author?: string
  time?: string
  divider?: string
  text?: string
  attached?: string[]
  steps?: Step[]
  ask?: {
    question: string
    detail?: string
    options: string[]
    chosen?: string
  }
}

type ChatThread = {
  id: string
  title: string
  agent: string
  model: string
  projectId: string | null
  projectName: string
  branch: string
  updated: string
  elapsed?: string
  state: "running" | "idle" | "stopped" | "needs-review"
  pinned: boolean
  archived: boolean
  goal: { title: string; steps: { id: string; label: string; done: boolean }[] } | null
  messages: ChatMessage[]
}

function readSavedSidebarWidth(): number {
  if (typeof window === "undefined") return SIDEBAR_DEFAULT
  try {
    const raw = window.localStorage.getItem(SIDEBAR_STORAGE_KEY)
    const num = Number(raw)
    if (Number.isFinite(num) && num >= SIDEBAR_MIN && num <= SIDEBAR_MAX) return Math.round(num)
  } catch {}
  return SIDEBAR_DEFAULT
}

function writeSavedSidebarWidth(px: number) {
  if (typeof window === "undefined") return
  try {
    const clamped = Math.max(SIDEBAR_MIN, Math.min(SIDEBAR_MAX, Math.round(px)))
    window.localStorage.setItem(SIDEBAR_STORAGE_KEY, String(clamped))
  } catch {}
}

function useMediaQuery(query: string): boolean {
  const [matches, setMatches] = React.useState(true)
  React.useEffect(() => {
    const mql = window.matchMedia(query)
    const update = () => setMatches(mql.matches)
    update()
    mql.addEventListener("change", update)
    return () => mql.removeEventListener("change", update)
  }, [query])
  return matches
}

export default function NextApp() {
  const storeRef = React.useRef<ReturnType<typeof createSeededFakeStore> | null>(null)
  if (!storeRef.current) storeRef.current = createSeededFakeStore()
  const store = storeRef.current

  const [snap, setSnap] = React.useState(() => store.getState())
  React.useEffect(() => {
    const unsub = store.subscribe(setSnap)
    return () => { unsub() }
  }, [store])

  const isDesktop = useMediaQuery("(min-width: 48rem)")
  const [sidebarWidth] = React.useState<number>(() => readSavedSidebarWidth())
  const [mobileDrawer, setMobileDrawer] = React.useState<"nav" | "right" | null>(null)

  const [searchQuery, setSearchQuery] = React.useState("")
  const [fileQuery, setFileQuery] = React.useState("")
  const [openFolders, setOpenFolders] = React.useState<Record<string, boolean>>({ apps: true, scripts: false })
  const [settingsOpen, setSettingsOpen] = React.useState(false)

  // Right-side floating overlay panels: Macros anchored in top slot; Workspace, Files, Artifacts, Tasks stack below it.
  const [showFiles, setShowFiles] = React.useState(false)
  const [showArtifacts, setShowArtifacts] = React.useState(false)
  const [showTasks, setShowTasks] = React.useState(false)
  const [showMacros, setShowMacros] = React.useState(true)
  const [showWorkspace, setShowWorkspace] = React.useState(false)

  // Composer state
  const [draft, setDraft] = React.useState("")
  const [chips, setChips] = React.useState<string[]>(["plan.md · L14-19", "#655 · beta.21"])

  const sidebarElRef = React.useRef<HTMLDivElement>(null)
  const chatMainRef = React.useRef<HTMLElement>(null)
  const threadScrollRef = React.useRef<HTMLDivElement>(null)
  // Reading column geometry is written straight to the DOM (no React state) so a sidebar drag never lags a frame and snaps back.
  const breadcrumbColRef = React.useRef<HTMLDivElement>(null)
  const threadColRef = React.useRef<HTMLDivElement>(null)
  const dockColRef = React.useRef<HTMLDivElement>(null)
  const colAnimTimer = React.useRef<number | null>(null)

  const chats = snap.chats as ChatThread[]
  const activeChat = chats.find((c) => c.id === snap.activeChatId) ?? chats[0]
  const messageCount = activeChat?.messages.length ?? 0
  const hasRightPanel = showMacros || showFiles || showArtifacts || showTasks || showWorkspace

  React.useLayoutEffect(() => {
    const el = threadScrollRef.current
    if (el) el.scrollTop = el.scrollHeight
  }, [activeChat?.id, messageCount, snap.focus])

  // Keep the 760px reading column anchored to the viewport centre; the sidebar width changes its x only when free space is too small.
  // When a floating right panel overlaps it, pull ONLY the right edge in. Width animates only on panel open/close, never during a drag.
  const hasRightPanelRef = React.useRef(hasRightPanel)
  hasRightPanelRef.current = hasRightPanel
  const computeSteadyColumn = React.useCallback(() => {
    const el = chatMainRef.current
    if (!el || typeof window === "undefined") return
    const cols = [breadcrumbColRef.current, threadColRef.current, dockColRef.current].filter(
      (c): c is HTMLDivElement => Boolean(c)
    )
    const rect = el.getBoundingClientRect()
    const vw = window.innerWidth
    if (vw < 768) {
      for (const c of cols) {
        c.style.width = ""
        c.style.marginLeft = ""
      }
      return
    }
    const pad = 32
    const avail = Math.max(0, rect.width - pad * 2)
    const baseWidth = Math.min(READING_MAX_WIDTH, avail)
    const idealViewportLeft = (vw - baseWidth) / 2
    const minViewportLeft = rect.left + pad
    const maxViewportLeft = rect.left + rect.width - pad - baseWidth
    const clampedViewportLeft = Math.max(minViewportLeft, Math.min(maxViewportLeft, idealViewportLeft))
    const marginLeft = Math.max(0, Math.round(clampedViewportLeft - rect.left - pad))

    let width = baseWidth
    if (hasRightPanelRef.current) {
      const panelLeft = rect.right - 300
      const maxRight = panelLeft - 20
      if (clampedViewportLeft + width > maxRight) {
        width = Math.max(300, Math.floor(maxRight - clampedViewportLeft))
      }
    }

    const w = `${Math.round(width)}px`
    const ml = `${marginLeft}px`
    for (const c of cols) {
      if (c.style.width !== w) c.style.width = w
      if (c.style.marginLeft !== ml) c.style.marginLeft = ml
    }
  }, [])

  // Resize observer + window resize: no transition, written in the same frame as the layout change.
  React.useLayoutEffect(() => {
    computeSteadyColumn()
    const el = chatMainRef.current
    if (!el || typeof ResizeObserver === "undefined") return
    const ro = new ResizeObserver(() => computeSteadyColumn())
    ro.observe(el)
    window.addEventListener("resize", computeSteadyColumn)
    return () => {
      ro.disconnect()
      window.removeEventListener("resize", computeSteadyColumn)
    }
  }, [computeSteadyColumn, isDesktop, snap.focus, settingsOpen])

  // Panel open/close: the only time the column width animates.
  const firstPanelRun = React.useRef(true)
  React.useLayoutEffect(() => {
    const cols = [threadColRef.current, dockColRef.current, breadcrumbColRef.current].filter(
      (c): c is HTMLDivElement => Boolean(c)
    )
    if (firstPanelRun.current) {
      firstPanelRun.current = false
      computeSteadyColumn()
      return
    }
    for (const c of cols) c.dataset.colAnim = "on"
    computeSteadyColumn()
    if (colAnimTimer.current !== null) window.clearTimeout(colAnimTimer.current)
    colAnimTimer.current = window.setTimeout(() => {
      for (const c of cols) delete c.dataset.colAnim
    }, 240)
  }, [hasRightPanel, computeSteadyColumn])

  const q = searchQuery.trim().toLowerCase()
  const matchesQuery = (c: ChatThread) => !q || c.title.toLowerCase().includes(q) || c.projectName.toLowerCase().includes(q)
  const matchesProject = (c: ChatThread) =>
    snap.selectedProjectId === "all" || c.projectId === snap.selectedProjectId

  const visibleChats = chats.filter((c) => matchesProject(c) && matchesQuery(c))
  const workingThreads = visibleChats.filter((c) => !c.archived && c.state === "running")
  const settledThreads = visibleChats.filter((c) => !c.archived && c.state !== "running")
  const archivedThreads = visibleChats.filter((c) => c.archived)

  const handleSend = (text: string) => {
    const trimmed = text.trim()
    if (!trimmed || !activeChat) return
    store.sendMessage(activeChat.id, trimmed, "user", { attached: chips.length ? [...chips] : undefined })
    setDraft("")
    store.sendMessage(
      activeChat.id,
      "Recorded in the in-memory fake controller. Wiring to the live daemon happens in Phase 3 Part 2.",
      "assistant",
      { author: "Primary Agent · Model Large" }
    )
  }

  const handleSelectThread = (id: string) => {
    store.selectChat(id)
    setMobileDrawer(null)
  }

  const handleAttachChip = (label: string) => {
    setChips((prev) => (prev.includes(label) ? prev : [...prev, label]))
  }

  const renderSidebarContent = () => (
    <div
      ref={sidebarElRef}
      data-slot="next-sidebar-surface"
      className="flex h-full min-h-0 flex-col gap-3 rounded-[20px] border border-border bg-panel p-3 shadow-[0_12px_32px_rgba(0,0,0,0.6)]"
    >
      <Button
        type="button"
        variant="default"
        size="sm"
        onClick={() => {
          const targetProject =
            snap.selectedProjectId === "all"
              ? snap.projects[0]
              : snap.projects.find((p: { id: string }) => p.id === snap.selectedProjectId) ?? snap.projects[0]
          store.addChat({
            title: "New chat",
            projectId: targetProject?.id ?? "proj-p9",
            projectName: targetProject?.name ?? "P9 · Event Horizon",
          })
          setMobileDrawer(null)
        }}
        className="h-9 w-full justify-center gap-1.5 rounded-xl bg-primary text-[13px] font-medium text-primary-foreground hover:bg-primary/90"
      >
        <PlusIcon className="size-4" />
        New chat
      </Button>

      <ProjectSwitcher
        value={snap.selectedProjectId}
        projects={snap.projects}
        onValueChange={(id) => store.setSelectedProject(id)}
        onAddProject={() => {
          const created = store.addProject({ name: `Project ${snap.projects.length + 1}` })
          store.setSelectedProject(created.id)
        }}
      />

      <SidebarNav
        activeId={activeChat?.id ?? ""}
        workingThreads={workingThreads}
        settledThreads={settledThreads}
        archivedThreads={archivedThreads}
        onSelect={handleSelectThread}
      />

      <SidebarFooter
        usageActive={showMacros}
        onOpenUsage={() => {
          setShowMacros((v) => !v)
          if (!isDesktop) setMobileDrawer("right")
        }}
        onOpenSettings={() => {
          setSettingsOpen((v) => !v)
          setMobileDrawer(null)
        }}
      />
    </div>
  )

  const renderFileNodes = (nodes: FileNode[], depth = 0): React.ReactNode =>
    nodes.map((node) => {
      const fq = fileQuery.trim().toLowerCase()
      if (node.kind === "folder") {
        const children = node.children ?? []
        const open = fq ? true : Boolean(openFolders[node.id])
        const renderedChildren = renderFileNodes(children, depth + 1)
        return (
          <div key={node.id} className="flex flex-col">
            <PanelRow
              onClick={() => setOpenFolders((prev) => ({ ...prev, [node.id]: !prev[node.id] }))}
              style={{ paddingLeft: `${depth * 12 + 8}px` }}
              className="gap-1.5 py-1 text-[12.5px]"
            >
              {open ? (
                <ChevronDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
              ) : (
                <ChevronRightIcon className="size-3.5 shrink-0 text-muted-foreground" />
              )}
              <FolderIcon className="size-3.5 shrink-0 text-ring/80" />
              <span className="truncate">{node.name}</span>
            </PanelRow>
            {open && renderedChildren}
          </div>
        )
      }
      if (fq && !node.name.toLowerCase().includes(fq) && !node.id.toLowerCase().includes(fq)) {
        return null
      }
      return (
        <PanelRow
          key={node.id}
          onClick={() => handleAttachChip(node.name)}
          style={{ paddingLeft: `${depth * 12 + 24}px` }}
          className="gap-2 py-1 text-[12.5px]"
        >
          <FileTextIcon className="size-3.5 shrink-0 text-muted-foreground" />
          <span className="min-w-0 flex-1 truncate">{node.name}</span>
          {node.size && <span className="text-[11px] text-muted-foreground tabular-nums">{node.size}</span>}
        </PanelRow>
      )
    })

  const renderRightStack = (floating = false) => {
    const workspaceProjectId: string =
      activeChat?.projectId ?? (snap.selectedProjectId !== "all" ? snap.selectedProjectId : "proj-p9")
    const workspaceInfo: WorkspaceInfo =
      (snap.workspaces as Record<string, WorkspaceInfo>)[workspaceProjectId] ?? {
        folder: "~/workspace",
        hasGit: false,
        branch: null,
        status: "No git repository",
        scripts: [],
      }
    const wrapClass = cn("pointer-events-auto relative", floating && "next-fade-edge-l")
    const panelClass = floating
      ? "rounded-[20px] border border-glass-rim bg-panel/90 backdrop-blur-md shadow-[0_12px_32px_rgba(0,0,0,0.65)]"
      : "rounded-[20px] border border-glass-rim bg-panel shadow-[0_12px_32px_rgba(0,0,0,0.6)]"
    const macrosClass = floating
      ? "rounded-[22px] border border-glass-rim bg-panel/90 backdrop-blur-md shadow-[0_12px_32px_rgba(0,0,0,0.65)]"
      : "rounded-[22px] border border-glass-rim bg-panel shadow-[0_12px_32px_rgba(0,0,0,0.6)]"

    return (
      <div data-slot="right-panel-stack" className="flex flex-col gap-3">
        {showMacros && (
          <div className={wrapClass}>
            <Panel
              title="Usage & Macros"
              data-slot="macros-panel"
              className={macrosClass}
            >
              <div className="flex flex-col gap-4 px-3.5 pt-1 pb-3.5">
                <UsagePace
                  contextPercent={snap.usage.contextPercent}
                  windows={snap.usage.windows}
                />
                <div className="border-t border-border pt-3">
                  <MacroCard
                    macros={snap.macros}
                    onRun={(id) => store.toggleMacro(id)}
                    onStop={(id) => store.toggleMacro(id)}
                    onNew={() =>
                      store.addMacro({
                        title: `Check ${snap.macros.length + 1}`,
                        shortcut: `Alt ${snap.macros.length + 1}`,
                      })
                    }
                    sessionLabel={`Session · ${(activeChat?.branch ?? "main").split("·").pop()?.trim()}`}
                    artifactCount={snap.artifacts.length}
                    onOpenSession={() => setShowTasks((v) => !v)}
                    onOpenArtifacts={() => setShowArtifacts((v) => !v)}
                  />
                </div>
              </div>
            </Panel>
          </div>
        )}

        {showWorkspace && (
          <div className={wrapClass}>
            <WorkspacePanel
              serverLabel={snap.servers.find((s: { id: string; label: string }) => s.id === snap.serverId)?.label ?? "home-server"}
              serverOnline={snap.servers.find((s: { id: string; status: string }) => s.id === snap.serverId)?.status !== "offline"}
              workspace={workspaceInfo}
              onClose={() => setShowWorkspace(false)}
              onOpenFolder={() => setShowFiles(true)}
              onOpenDev={() => store.setFocus("dev")}
              onToggleScript={(id) => store.toggleWorkspaceScript(workspaceProjectId, id)}
              onAddScript={() =>
                store.addWorkspaceScript(workspaceProjectId, {
                  name: `Script ${workspaceInfo.scripts.length + 1}`,
                  command: "pnpm check",
                })
              }
              onInitGit={() => store.initWorkspaceGit(workspaceProjectId)}
              className={panelClass}
            />
          </div>
        )}

        {showFiles && (
          <div className={wrapClass}>
            <Panel
              data-slot="files-panel"
              title="Files"
              onClose={() => setShowFiles(false)}
              className={panelClass}
            >
              <div className="flex flex-col gap-2 px-3 pt-1 pb-3">
                <Input
                  value={fileQuery}
                  onChange={(e) => setFileQuery(e.target.value)}
                  placeholder="Search files..."
                  aria-label="Search files"
                  className="h-7 rounded-lg border-border bg-card px-2 text-[12px]"
                />
                <div className="next-scroll next-fade-b flex max-h-[196px] flex-col overflow-y-auto pb-5">
                  {renderFileNodes(snap.files as FileNode[])}
                </div>
              </div>
            </Panel>
          </div>
        )}

        {showArtifacts && (
          <div className={wrapClass}>
            <Panel
              data-slot="artifacts-panel"
              title="Artifacts"
              onClose={() => setShowArtifacts(false)}
              className={panelClass}
            >
              <div className="flex flex-col gap-1 px-3 pt-1 pb-3">
                {snap.artifacts.map((art: { id: string; title: string; kind: string; detail: string }) => (
                  <PanelRow
                    key={art.id}
                    onClick={() => handleAttachChip(art.title)}
                    className="items-center justify-between gap-2 py-1.5"
                  >
                    <span className="flex min-w-0 items-center gap-2">
                      <FileTextIcon className="size-3.5 shrink-0 text-ring" />
                      <span className="truncate text-[12.5px] font-medium">{art.title}</span>
                    </span>
                    <Tag className="shrink-0 text-[10.5px]">{art.kind}</Tag>
                  </PanelRow>
                ))}
              </div>
            </Panel>
          </div>
        )}

        {showTasks && (
          <div className={wrapClass}>
            <Panel
              data-slot="tasks-panel"
              title="Background tasks"
              onClose={() => setShowTasks(false)}
              className={panelClass}
            >
              <div className="flex flex-col gap-1.5 px-3 pt-1 pb-3">
                {snap.tasks.map((task: { id: string; title: string; kind: string; status: string; elapsed: string; detail: string }) => (
                  <div
                    key={task.id}
                    className="flex items-start justify-between gap-2 rounded-xl border border-border bg-card px-2.5 py-2"
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5 text-[12.5px] font-medium text-foreground">
                        {task.status === "running" ? (
                          <StatusGlyph activity="running" />
                        ) : (
                          <span
                            className={cn(
                              "size-1.5 shrink-0 rounded-full",
                              task.status === "done" ? "bg-success" : "bg-status-interrupted"
                            )}
                            aria-hidden="true"
                          />
                        )}
                        <span className="truncate">{task.title}</span>
                      </div>
                      <div className="mt-0.5 truncate font-mono text-[11px] text-muted-foreground">
                        {task.kind} · {task.elapsed}
                      </div>
                    </div>
                    {task.status === "running" && (
                      <Button
                        type="button"
                        variant="ghost"
                        size="icon-xs"
                        aria-label={`Stop ${task.title}`}
                        onClick={() => store.stopTask(task.id)}
                        className="size-6 shrink-0 text-muted-foreground hover:text-destructive"
                      >
                        <SquareIcon className="size-3 fill-current" />
                      </Button>
                    )}
                  </div>
                ))}
              </div>
            </Panel>
          </div>
        )}
      </div>
    )
  }

  const renderChatStage = () => (
    <div className="relative flex h-full min-h-0 min-w-0 flex-1 overflow-hidden">
      <main
        ref={chatMainRef}
        data-slot="chat-main"
        className="relative flex h-full min-h-0 min-w-0 flex-1 flex-col bg-background"
      >
        {/* Breadcrumb row: clean title + Resume only when stopped */}
        <div className="flex h-11 shrink-0 items-center justify-between gap-3 px-4 md:px-8">
          <div
            ref={breadcrumbColRef}
            data-slot="breadcrumb-column"
            className="next-col flex w-full min-w-0 items-center justify-between gap-3"
          >
            <div className="flex min-w-0 items-center gap-2.5">
              {!isDesktop && (
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  aria-label="Open threads sidebar"
                  onClick={() => setMobileDrawer((d) => (d === "nav" ? null : "nav"))}
                  className="size-7 text-muted-foreground hover:text-foreground"
                >
                  <PanelLeftIcon className="size-4" />
                </Button>
              )}
              <div className="truncate text-[13.5px] font-medium text-foreground">
                <span className="text-muted-foreground">{activeChat?.projectName ?? "P9 · Event Horizon"}</span>
                <span className="mx-1.5 text-muted-foreground/50">/</span>
                <span>{activeChat?.title ?? "New chat"}</span>
              </div>
              {activeChat?.state === "stopped" && (
                <Button
                  type="button"
                  variant="default"
                  size="xs"
                  onClick={() => store.toggleThreadState(activeChat.id)}
                  className="h-7 shrink-0 rounded-full bg-primary px-3 text-[12px] font-medium text-primary-foreground hover:bg-primary/90"
                >
                  Resume
                </Button>
              )}
            </div>

            {!isDesktop && (
              <Button
                type="button"
                variant="ghost"
                size="icon-sm"
                aria-label="Open workspace panels"
                onClick={() => setMobileDrawer((d) => (d === "right" ? null : "right"))}
                className="size-7 shrink-0 text-muted-foreground hover:text-foreground"
              >
                <SlidersHorizontalIcon className="size-4" />
              </Button>
            )}
          </div>
        </div>

        {/* Reading column with stable scrollbar gutters and top/bottom gradient fade */}
        <div className="relative flex min-h-0 flex-1 flex-col">
          <div
            data-slot="thread-fade-top"
            aria-hidden="true"
            className="next-fade-edge-t pointer-events-none absolute inset-x-0 top-0 z-10 h-12"
          />
          <div
            ref={threadScrollRef}
            data-slot="thread-scroll"
            className="next-scroll next-gutter-stable min-h-0 flex-1 overflow-y-auto px-4 pt-8 pb-8 md:px-8"
          >
          <div
            ref={threadColRef}
            data-slot="thread-column"
            className="next-col mx-auto flex w-full max-w-[760px] flex-col gap-5"
          >
            {settingsOpen ? (
              <div className="mt-6 rounded-2xl border border-border bg-panel p-5">
                <div className="flex items-center justify-between">
                  <div className="text-[14px] font-medium text-foreground">Settings (placeholder)</div>
                  <Button type="button" variant="ghost" size="xs" onClick={() => setSettingsOpen(false)}>
                    Done
                  </Button>
                </div>
                <p className="mt-2 text-[12.5px] text-muted-foreground">
                  Tool step visibility, Anymouse, Guard status, and daemon preferences wire in Phase 3 Part 2.
                </p>
              </div>
            ) : snap.focus !== "chat" ? (
              <div className="mt-12 rounded-2xl border border-border bg-panel p-6 text-center">
                <div className="text-[14px] font-medium text-foreground">
                  {snap.focus === "dev" ? "Dev Focus" : "Mission / Bento"} migrates in a later phase
                </div>
                <p className="mt-1 text-[12.5px] text-muted-foreground">
                  Phase 3 Part 1 covers the Chat Focus layout on /next. Switch back to Chat to inspect the workspace.
                </p>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  onClick={() => store.setFocus("chat")}
                  className="mt-4"
                >
                  Back to Chat
                </Button>
              </div>
            ) : (
              (activeChat?.messages ?? []).map((msg) => {
                if (msg.role === "steps") {
                  return (
                    <div key={msg.id} className="flex flex-col gap-3">
                      {msg.divider && (
                        <div className="text-center text-[11.5px] text-muted-foreground/80">
                          {msg.divider}
                        </div>
                      )}
                      {msg.steps && <StepGroup steps={msg.steps} />}
                    </div>
                  )
                }

                if (msg.role === "user") {
                  return (
                    <div key={msg.id} className="flex justify-end">
                      <div className="max-w-[85%] rounded-2xl border border-glass-rim/60 bg-popover px-4 py-3 text-[13.5px] leading-relaxed text-foreground">
                        <div className="mb-1 text-[11px] text-muted-foreground">
                          You{msg.time ? ` · ${msg.time}` : ""}
                        </div>
                        <div className="whitespace-pre-wrap">{msg.text}</div>
                        {msg.attached && msg.attached.length > 0 && (
                          <div className="mt-2 flex flex-wrap gap-1.5">
                            {msg.attached.map((item) => (
                              <Tag key={item} className="text-[11px]">
                                {item}
                              </Tag>
                            ))}
                          </div>
                        )}
                      </div>
                    </div>
                  )
                }

                return (
                  <div key={msg.id} className="flex flex-col gap-2">
                    <div className="flex items-baseline gap-2 text-[12px]">
                      <span className="font-medium text-ring">
                        {msg.author ?? "Primary Agent · Model Large"}
                      </span>
                      {msg.time && <span className="text-muted-foreground">· {msg.time}</span>}
                    </div>
                    <div className="whitespace-pre-wrap text-[14px] leading-relaxed text-foreground">
                      {msg.text}
                    </div>
                    {msg.ask && (
                      <div className="mt-1">
                        {msg.ask.chosen ? (
                          <Tag className="border-success/40 bg-card text-[12px] text-success">
                            Decision recorded: {msg.ask.chosen}
                          </Tag>
                        ) : (
                          <AskCard
                            eyebrow="Needs your decision"
                            question={msg.ask.question}
                            options={msg.ask.options}
                            onAnswer={(choice: string) =>
                              activeChat && store.answerApproval(activeChat.id, msg.id, choice)
                            }
                          />
                        )}
                      </div>
                    )}
                  </div>
                )
              })
            )}
            </div>
          </div>
          <div
            data-slot="thread-fade-bottom"
            aria-hidden="true"
            className="next-fade-edge-b pointer-events-none absolute inset-x-0 bottom-0 z-10 h-7"
          />
        </div>

        {/* Bottom dock: Goal bar + taller floating Composer on pure black void */}
        {snap.focus === "chat" && (
          <div
            data-slot="chat-dock"
            className="shrink-0 bg-background px-4 pt-2 pb-4 md:px-8"
          >
            <div
              ref={dockColRef}
              data-slot="dock-column"
              className="next-col next-composer-tall mx-auto flex w-full max-w-[760px] flex-col gap-2"
            >
              {activeChat?.goal && (
                <GoalBar title={activeChat.goal.title} steps={activeChat.goal.steps} />
              )}

              <Composer
                value={draft}
                onValueChange={setDraft}
                onSubmit={handleSend}
                running={activeChat?.state === "running"}
                onStop={() => activeChat && store.toggleThreadState(activeChat.id)}
                placeholder={
                  isDesktop
                    ? "Message agent… (@ thread, # PR, / command, $ skill)"
                    : "Message agent…"
                }
                textareaProps={{ "aria-label": "Message composer" }}
                above={
                  chips.length > 0 ? (
                    <div className="flex flex-wrap items-center gap-1.5">
                      {chips.map((chip) => (
                        <Tag
                          key={chip}
                          onRemove={() => setChips((prev) => prev.filter((c) => c !== chip))}
                          className="rounded-md border-border bg-card text-[11.5px] text-ring"
                        >
                          {chip}
                        </Tag>
                      ))}
                    </div>
                  ) : undefined
                }
                leading={
                  <Button
                    type="button"
                    variant="ghost"
                    size="icon-xs"
                    aria-label="Attach file"
                    onClick={() => setShowFiles(true)}
                    className="size-7 text-muted-foreground hover:text-foreground"
                  >
                    <PaperclipIcon className="size-3.5" />
                  </Button>
                }
              />

              <ComposerFooter className="flex-wrap gap-x-1 gap-y-1 px-1">
                <ModelMenu
                  agents={snap.agents as ModelAgent[]}
                  models={snap.models as ModelOption[]}
                  config={snap.modelConfig as ModelConfig}
                  onChange={(patch) => store.setModelConfig(patch)}
                  onToggleFavorite={(id) => store.toggleFavoriteModel(id)}
                />
              </ComposerFooter>
            </div>
          </div>
        )}
      </main>

      {/* Desktop right-side floating glass overlay: sits above everything in main area */}
      {isDesktop && hasRightPanel && (
        <aside
          data-slot="right-panel-column"
          aria-label="Workspace panels"
          className="pointer-events-none absolute top-0 right-0 bottom-0 z-30 flex w-[332px] flex-col overflow-hidden"
        >
          <div className="next-scroll next-scroll-hover next-fade-b flex h-full w-full flex-col overflow-y-auto pt-3 pr-3 pb-8 pl-8">
            {renderRightStack(true)}
          </div>
        </aside>
      )}
    </div>
  )

  return (
    <TooltipProvider>
    <div
      data-slot="next-app-shell"
      className="flex h-dvh w-screen flex-col overflow-hidden bg-background text-foreground"
    >
      {/* Calm 48px borderless top bar */}
      <header className="flex h-12 shrink-0 items-center justify-between gap-2 px-3">
        <div className="flex min-w-0 items-center gap-2.5">
          <div className="flex items-center gap-2">
            <span className="flex size-6 shrink-0 items-center justify-center rounded-md bg-primary font-mono text-[11px] font-bold text-primary-foreground">
              P9
            </span>
            <span className="hidden text-[13.5px] font-semibold tracking-tight text-foreground sm:inline">
              Event Horizon
            </span>
          </div>
          <FocusSwitcher
            value={snap.focus as FocusMode}
            onValueChange={(next) => store.setFocus(next)}
          />
        </div>

        <div className="relative hidden w-full max-w-sm items-center lg:flex">
          <SearchIcon className="pointer-events-none absolute left-2.5 size-3.5 text-muted-foreground" />
          <Input
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search chats, files, macros, commands..."
            aria-label="Search workspace"
            className="h-8 rounded-lg border-border bg-panel pr-14 pl-8 text-[12px] placeholder:text-muted-foreground/75"
          />
          <Kbd className="pointer-events-none absolute right-2 bg-secondary px-1.5 text-[10.5px]">
            Ctrl K
          </Kbd>
        </div>

        {/* Right side: compact server picker + one quiet icon group */}
        <div className="flex shrink-0 items-center gap-2">
          <ServerPicker
            value={snap.serverId}
            options={snap.servers}
            onValueChange={(id) => store.setServer(id)}
            className="hidden h-7 px-2 text-[12px] sm:inline-flex"
          />

          <div
            data-slot="panel-toggle-group"
            role="group"
            aria-label="Workspace panel toggles"
            className="hidden items-center gap-0.5 rounded-lg border border-border bg-panel p-0.5 md:inline-flex"
          >
            <Button
              type="button"
              variant={showFiles ? "secondary" : "ghost"}
              size="icon-xs"
              aria-label="Toggle Files panel"
              aria-pressed={showFiles}
              onClick={() => setShowFiles((v) => !v)}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              <FolderIcon className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant={showArtifacts ? "secondary" : "ghost"}
              size="icon-xs"
              aria-label="Toggle Artifacts panel"
              aria-pressed={showArtifacts}
              onClick={() => setShowArtifacts((v) => !v)}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              <LayersIcon className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant={showTasks ? "secondary" : "ghost"}
              size="icon-xs"
              aria-label="Toggle Background tasks panel"
              aria-pressed={showTasks}
              onClick={() => setShowTasks((v) => !v)}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              <ListChecksIcon className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant={showWorkspace ? "secondary" : "ghost"}
              size="icon-xs"
              aria-label="Toggle Workspace panel"
              aria-pressed={showWorkspace}
              onClick={() => setShowWorkspace((v) => !v)}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              <MonitorIcon className="size-3.5" />
            </Button>
            <Button
              type="button"
              variant={showMacros ? "secondary" : "ghost"}
              size="icon-xs"
              aria-label="Toggle Macros panel"
              aria-pressed={showMacros}
              onClick={() => setShowMacros((v) => !v)}
              className="size-6 rounded-md text-muted-foreground hover:text-foreground"
            >
              <SlidersHorizontalIcon className="size-3.5" />
            </Button>
          </div>
        </div>
      </header>

      {/* Main body: Desktop uses shadcn ResizablePanelGroup; <48rem uses phone drawers */}
      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {isDesktop ? (
          <ResizablePanelGroup
            orientation="horizontal"
            onLayoutChanged={() => {
              const rect = sidebarElRef.current?.getBoundingClientRect()
              if (rect && rect.width > 0) writeSavedSidebarWidth(rect.width)
              computeSteadyColumn()
            }}
            className="h-full w-full"
          >
            <ResizablePanel
              id="next-sidebar"
              defaultSize={sidebarWidth}
              minSize={SIDEBAR_MIN}
              maxSize={SIDEBAR_MAX}
              className="h-full p-3 pr-1.5"
            >
              {renderSidebarContent()}
            </ResizablePanel>
            <ResizableHandle
              withHandle
              aria-label="Resize sidebar"
              className="w-1.5 bg-transparent transition-colors hover:bg-ring/30"
            />
            <ResizablePanel id="next-main" minSize={420} className="h-full min-w-0">
              {renderChatStage()}
            </ResizablePanel>
          </ResizablePanelGroup>
        ) : (
          <>
            {renderChatStage()}
            {mobileDrawer && (
              <div className="fixed inset-0 z-40 flex bg-black/70 backdrop-blur-xs">
                {mobileDrawer === "nav" && (
                  <div className="flex h-full w-[min(86vw,320px)] flex-col p-3">
                    {renderSidebarContent()}
                  </div>
                )}
                <div
                  className="flex-1"
                  onClick={() => setMobileDrawer(null)}
                  aria-hidden="true"
                />
                {mobileDrawer === "right" && (
                  <div className="next-scroll flex h-full w-[min(88vw,320px)] flex-col gap-2 overflow-y-auto p-3">
                    <div className="flex justify-end">
                      <Button
                        type="button"
                        variant="outline"
                        size="icon-xs"
                        aria-label="Close panels"
                        onClick={() => setMobileDrawer(null)}
                      >
                        <XIcon className="size-3.5" />
                      </Button>
                    </div>
                    {renderRightStack()}
                  </div>
                )}
              </div>
            )}
          </>
        )}
      </div>
    </div>
    </TooltipProvider>
  )
}
