import * as React from "react"
import {
  CheckIcon,
  ChevronDownIcon,
  EyeIcon,
  FlameIcon,
  ShieldAlertIcon,
  ShieldCheckIcon,
  StarIcon,
  ZapIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  Collapsible,
  CollapsibleContent,
} from "@/components/ui/collapsible"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandShortcut,
} from "@/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export type ModelAgent = {
  id: string
  name: string
  // Why its rows cannot be picked now: its rail button is dimmed, and its list says this in one line.
  off?: string
}

export type ModelOption = {
  id: string
  name: string
  agentId: string
  favorite: boolean
  shortcut: string
  extra?: boolean
  // A row that cannot be picked now (its agent's off says why): shown greyed.
  off?: boolean
}

export type EffortLevel = "low" | "medium" | "high" | "xhigh" | "max"
export type SpeedLevel = "standard" | "fast"

export type ModelConfig = {
  agentId: string
  modelId: string
  effort: string
  speed: string
  permission: string
}

// A live agent's own choices for a picker (value, label); the fixed lists below are the menu's own when none are given.
export type MenuChoice = { value: string; label: string; hint?: string }

const SPEEDS: MenuChoice[] = [
  { value: "standard", label: "Standard" },
  { value: "fast", label: "Fast" },
]

const EFFORTS: (MenuChoice & { value: EffortLevel })[] = [
  { value: "low", label: "Low" },
  { value: "medium", label: "Medium", hint: "Default" },
  { value: "high", label: "High" },
  { value: "xhigh", label: "Extra High" },
  { value: "max", label: "Max" },
]

// A mode's tier (the agent catalog's: 0 reads only, 1 asks before each action, 2 edits files, 3 acts with a reviewer, 4 acts
// unasked) picks its icon; the fixed four below are the menu's own when a live agent gives none.
const TIER_ICON = [EyeIcon, ShieldAlertIcon, ShieldCheckIcon, ZapIcon, FlameIcon]
export type PermissionChoice = MenuChoice & { tier: number; off?: string } // off: why it cannot be picked now

const PERMISSIONS: PermissionChoice[] = [
  { value: "read-only", label: "Read only", hint: "Inspect files and answer questions without making edits.", tier: 0 },
  { value: "ask", label: "Ask before edits", hint: "Confirm with you before modifying files or running commands.", tier: 1 },
  { value: "auto", label: "Auto edits", hint: "Apply workspace file edits automatically; confirm risky runs.", tier: 2 },
  { value: "full", label: "Full access", hint: "Run edits and shell commands freely without pausing.", tier: 4 },
]

export function ModelMenu({
  agents,
  models,
  config,
  onChange,
  onToggleFavorite,
  efforts = EFFORTS,
  speeds = SPEEDS,
  permission = true,
  permissions = PERMISSIONS,
  readP9Permissions,
  p9Chat,
  note,
  byName = false,
  leaving = false,
  className,
}: {
  agents: ModelAgent[]
  models: ModelOption[]
  config: ModelConfig
  onChange: (patch: Partial<ModelConfig>) => void
  onToggleFavorite: (modelId: string) => void
  // An agent without an effort or speed picker passes an empty list: that part of the menu is left out.
  efforts?: MenuChoice[]
  speeds?: MenuChoice[]
  // false: no Permission control (an agent that lists no modes).
  permission?: boolean
  // A live agent's own modes; a value none of them is (a mode not listed yet) shows as it is.
  permissions?: PermissionChoice[]
  readP9Permissions?: () => Promise<string>
  p9Chat?: string
  // One line over the lists: a list still loading or failed, or a pick that takes effect with the next message.
  note?: string
  // An empty chat: the click on another agent's name moves the chat there.
  byName?: boolean
  // An empty chat is being replaced (another agent, profile, folder or project): Reasoning, Speed and Permission are hidden,
  // since most picks made now would go with the old chat, and keep their room, so that no name moves under the pointer.
  leaving?: boolean
  className?: string
}) {
  const [open, setOpen] = React.useState(false)
  const [railFilter, setRailFilter] = React.useState<string>("favorites")
  const [showMore, setShowMore] = React.useState(false)
  const [permOpen, setPermOpen] = React.useState(false)
  const [p9Hint, setP9Hint] = React.useState<string | null>(null)
  const readP9 = React.useRef(readP9Permissions)
  readP9.current = readP9Permissions
  React.useEffect(() => {
    setP9Hint(null)
    if (!open || !permOpen || !readP9.current) return
    let current = true, timer: ReturnType<typeof setTimeout>
    const review = async () => {
      const hint = await readP9.current?.().catch(() => "P9 permissions could not be checked.")
      if (!current) return
      setP9Hint(hint ?? null)
      timer = setTimeout(review, 2500)
    }
    void review()
    return () => { current = false; clearTimeout(timer) }
  }, [open, permOpen, p9Chat, config.permission])
  // The menu opens on the chat's own agent, which scrolls its name into view in a long list.
  const own = React.useRef<HTMLButtonElement>(null)

  // A value no row offers (a model the agent no longer lists) is named as it is, never as another row.
  const currentModel = models.find((m) => m.id === config.modelId) ?? (config.modelId ? { name: config.modelId } : undefined)
  const currentEffort = efforts.find((e) => e.value === config.effort) ?? (config.effort ? { label: config.effort } : undefined)
  const currentPerm = permissions.find((p) => p.value === config.permission) ?? (config.permission ? { label: config.permission, hint: "", tier: 1 } : { label: "Mode", hint: "the chat keeps its saved mode until you pick one.", tier: 1 })
  const PermIcon = TIER_ICON[currentPerm.tier] ?? ShieldAlertIcon

  // A rail with nothing in it (no stars yet, or an agent this chat's menu does not list) opens on the chat's own agent.
  // An agent whose name is the pick (byName) looks selected only once the chat is on it.
  const picksByName = (id: string) => byName && id !== config.agentId
  const railHas = railFilter === "favorites" ? models.some((m) => m.favorite) : !picksByName(railFilter) && models.some((m) => m.agentId === railFilter)
  const rail = !railHas && config.agentId ? config.agentId : railFilter
  const filteredByRail = models.filter((m) => {
    if (rail === "favorites") return m.favorite
    return m.agentId === rail
  })
  const railAgent = agents.find((a) => a.id === rail)
  const baseModels = filteredByRail.filter((m) => !m.extra)
  const extraModels = filteredByRail.filter((m) => m.extra)
  const visibleModels = showMore ? filteredByRail : baseModels.length > 0 ? baseModels : filteredByRail
  // Favorites lists rows of several agents: it says each reason its greyed rows are off, once.
  const railOff = rail === "favorites"
    ? [...new Set(visibleModels.filter((m) => m.off).map((m) => agents.find((a) => a.id === m.agentId)?.off).filter(Boolean))].join(" ")
    : agents.find((a) => a.id === rail)?.off

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="xs"
            data-slot="model-menu-trigger"
            aria-label="Model and reasoning menu"
            className={cn(
              "h-7 gap-1.5 rounded-lg border border-border bg-panel px-2.5 text-[12px] font-medium text-foreground/90 hover:bg-accent hover:text-foreground",
              className
            )}
          />
        }
      >
        <span className="max-w-[200px] truncate">
          {currentModel?.name ?? "Model"}
          {currentEffort && ` · ${currentEffort.label}`}
        </span>
        <ChevronDownIcon className="size-3 shrink-0 text-muted-foreground" />
      </PopoverTrigger>

      <PopoverContent
        data-slot="model-menu-popover"
        initialFocus={own}
        side="top"
        align="start"
        sideOffset={8}
        className="w-[min(calc(100vw-16px),540px)] max-w-[calc(100vw-16px)] gap-0 overflow-hidden rounded-2xl border border-glass-rim bg-popover p-0 shadow-[0_16px_48px_rgba(0,0,0,0.85)]"
      >
        {/* Main 3-column body on sm+, stacked on narrow phone viewports */}
        {note && (
          <div data-slot="model-menu-note" role="status" className="border-b border-border px-3 py-1.5 text-[11.5px] text-muted-foreground">
            {note}
          </div>
        )}
        <div className={cn("grid max-h-[min(62vh,380px)] grid-cols-1 overflow-y-auto", efforts.length ? "sm:grid-cols-[7.5rem_minmax(0,1fr)_148px]" : "sm:grid-cols-[7.5rem_minmax(0,1fr)]")}>
          {/* Left rail: Favorites star + each agent by name, a long one scrolling beside the models; on a phone the names wrap */}
          <div
            data-slot="model-agent-rail"
            className="flex min-w-0 flex-row flex-wrap items-center gap-1 border-b border-border bg-panel/70 p-1.5 sm:max-h-[min(62vh,380px)] sm:flex-col sm:flex-nowrap sm:items-start sm:overflow-y-auto sm:border-r sm:border-b-0"
          >
            <Button
              type="button"
              variant="ghost"
              size="icon-xs"
              aria-label="Favorite models"
              aria-pressed={rail === "favorites"}
              onClick={() => setRailFilter("favorites")}
              className={cn(
                "size-8 rounded-lg",
                rail === "favorites"
                  ? "bg-accent text-ring"
                  : "text-muted-foreground hover:text-foreground"
              )}
            >
              <StarIcon className={cn("size-3.5", rail === "favorites" && "fill-current")} />
            </Button>
            {agents.map((ag) => {
              const selected = rail === ag.id
              return (
                <Button
                  key={ag.id}
                  ref={ag.id === config.agentId ? own : undefined}
                  type="button"
                  variant="ghost"
                  size="xs"
                  title={ag.name}
                  aria-pressed={selected}
                  onClick={() => {
                    if (!picksByName(ag.id)) return setRailFilter(ag.id)
                    // The rail then follows the chat: a click the store does not take must not move it later.
                    setRailFilter("")
                    onChange({ modelId: "", agentId: ag.id })
                  }}
                  className={cn(
                    "h-8 max-w-full rounded-lg sm:w-full sm:justify-start",
                    selected
                      ? "bg-accent text-foreground"
                      : "text-muted-foreground hover:text-foreground",
                    ag.off && ag.id !== config.agentId && "opacity-50"
                  )}
                >
                  <span className="truncate">{ag.name}</span>
                </Button>
              )
            })}
          </div>

          {/* Middle: searchable model list */}
          <div className="flex min-w-0 flex-col border-b border-border sm:border-r sm:border-b-0">
            {railOff && (
              <div data-slot="model-menu-off" role="status" className="border-b border-border px-3 py-1.5 text-[11.5px] text-muted-foreground">
                {railOff}
              </div>
            )}
            <Command className="rounded-none! bg-transparent p-1">
              <CommandInput placeholder="Search models..." aria-label="Search models" />
              <CommandList className="next-scroll max-h-[220px]">
                <CommandEmpty className="px-3 py-4 text-xs text-muted-foreground">
                  {railAgent && !filteredByRail.length
                    ? `${railAgent.name}'s models are not listed yet.`
                    : "No matching models."}
                </CommandEmpty>
                <CommandGroup>
                  {visibleModels.map((m) => {
                    const isCurrent = m.id === config.modelId
                    return (
                      <CommandItem
                        key={m.id}
                        value={`${m.name} ${m.shortcut}`}
                        data-checked={isCurrent ? "true" : "false"}
                        disabled={m.off}
                        onSelect={() => {
                          onChange({ modelId: m.id, agentId: m.agentId })
                        }}
                        className={cn(
                          "gap-2 rounded-lg px-2 py-1.5 text-[12.5px]",
                          isCurrent && "bg-accent/80 font-medium text-foreground"
                        )}
                      >
                        <button
                          type="button"
                          aria-label={m.favorite ? `Unfavorite ${m.name}` : `Favorite ${m.name}`}
                          aria-pressed={Boolean(m.favorite)}
                          onClick={(e) => {
                            e.stopPropagation()
                            onToggleFavorite(m.id)
                          }}
                          onKeyDown={(e) => {
                            // Keep Enter/Space on the star from also choosing the model
                            if (e.key !== "Enter" && e.key !== " ") return
                            e.preventDefault()
                            e.stopPropagation()
                            onToggleFavorite(m.id)
                          }}
                          className={cn(
                            "pointer-events-auto inline-flex size-5 shrink-0 items-center justify-center rounded hover:bg-muted",
                            m.favorite ? "text-status-interrupted" : "text-muted-foreground/50 hover:text-muted-foreground"
                          )}
                        >
                          <StarIcon className={cn("size-3", m.favorite && "fill-current")} />
                        </button>
                        <span title={m.name} className="min-w-0 flex-1 truncate">{m.name}</span>
                        <CommandShortcut className="font-mono text-[10.5px] text-muted-foreground">
                          {m.shortcut}
                        </CommandShortcut>
                      </CommandItem>
                    )
                  })}
                </CommandGroup>
              </CommandList>
            </Command>
            {extraModels.length > 0 && (
              <div className="border-t border-border/60 px-2 py-1">
                <Button
                  type="button"
                  variant="ghost"
                  size="xs"
                  onClick={() => setShowMore((v) => !v)}
                  className="h-6 w-full justify-start px-1.5 text-[11.5px] text-muted-foreground hover:text-foreground"
                >
                  {showMore ? "Show fewer" : `Show more (${extraModels.length})`}
                </Button>
              </div>
            )}
          </div>

          {/* Right column: Reasoning levels */}
          {efforts.length > 0 && <div data-slot="model-reasoning-column" className={cn("flex flex-col gap-0.5 p-2", leaving && "invisible")}>
            <div className="px-2 pb-1 text-[10.5px] font-medium uppercase tracking-[0.07em] text-muted-foreground">
              Reasoning
            </div>
            {efforts.map((eff) => {
              const selected = config.effort === eff.value
              return (
                <Button
                  key={eff.value}
                  type="button"
                  variant="ghost"
                  size="xs"
                  data-effort={eff.value}
                  aria-pressed={selected}
                  onClick={() => onChange({ effort: eff.value })}
                  className={cn(
                    "h-7 w-full justify-between rounded-lg px-2 text-left text-[12px]",
                    selected
                      ? "bg-accent font-medium text-foreground"
                      : "font-normal text-muted-foreground hover:bg-accent/50 hover:text-foreground"
                  )}
                >
                  <span className="flex items-center gap-1.5">
                    <span>{eff.label}</span>
                    {eff.hint && (
                      <span className="text-[10.5px] text-muted-foreground/80">{eff.hint}</span>
                    )}
                  </span>
                  {selected && <CheckIcon className="size-3.5 shrink-0 text-ring" />}
                </Button>
              )
            })}
          </div>}
        </div>

        {/* Footer: Speed toggle on left, Permissions control on right */}
        {(speeds.length > 0 || permission) && <div className={cn("border-t border-border bg-panel/80 px-2.5 py-2", leaving && "invisible")}>
          <div className="flex flex-wrap items-center justify-between gap-2">
            {speeds.length > 0 && <ToggleGroup
              value={[config.speed]}
              onValueChange={(vals) => {
                const next = vals[0] as string | undefined
                if (next) onChange({ speed: next })
              }}
              variant="outline"
              size="sm"
              spacing={0}
              aria-label="Response speed"
              className="rounded-lg border border-border bg-card p-0.5"
            >
              {speeds.map((sp) => (
                <ToggleGroupItem
                  key={sp.value}
                  value={sp.value}
                  className="h-6 rounded-md border-0 px-2 text-[11.5px] text-muted-foreground data-[pressed]:bg-accent data-[pressed]:text-foreground"
                >
                  {sp.label}
                </ToggleGroupItem>
              ))}
            </ToggleGroup>}

            {permission && <Button
              type="button"
              variant="ghost"
              size="xs"
              data-slot="permissions-trigger"
              aria-expanded={permOpen}
              onClick={() => setPermOpen((v) => !v)}
              className={cn(
                "h-7 gap-1.5 rounded-lg border px-2 text-[11.5px]",
                permOpen
                  ? "border-ring/50 bg-accent text-foreground"
                  : "border-border bg-card text-muted-foreground hover:text-foreground"
              )}
            >
              <PermIcon className="size-3.5 text-ring" />
              <span>{currentPerm.label}</span>
              <ChevronDownIcon className={cn("size-3 transition-transform", permOpen && "rotate-180")} />
            </Button>}
          </div>

          {permission && <Collapsible open={permOpen} onOpenChange={setPermOpen}>
            <CollapsibleContent className="pt-2">
              <div
                data-slot="permissions-panel"
                className="flex flex-col gap-1.5 rounded-xl border border-border bg-card p-2"
              >
                <ToggleGroup
                  value={[config.permission]}
                  onValueChange={(vals) => {
                    const next = vals[0] as string | undefined
                    if (next) onChange({ permission: next })
                  }}
                  variant="outline"
                  size="sm"
                  spacing={0}
                  aria-label="Permission mode"
                  style={{ gridTemplateColumns: `repeat(${permissions.length}, minmax(0, 1fr))` }}
                  className="grid w-full rounded-lg border border-border bg-panel p-0.5"
                >
                  {permissions.map((p) => {
                    const Icon = TIER_ICON[p.tier] ?? ShieldAlertIcon
                    return (
                      <ToggleGroupItem
                        key={p.value}
                        value={p.value}
                        aria-label={p.label}
                        title={p.off || p.label}
                        disabled={!!p.off}
                        className="h-7 rounded-md border-0 px-2 text-muted-foreground data-[pressed]:bg-accent data-[pressed]:text-foreground"
                      >
                        <Icon className="size-3.5" />
                      </ToggleGroupItem>
                    )
                  })}
                </ToggleGroup>
                <div className="px-0.5 text-[11.5px] text-muted-foreground">
                  <span className="font-medium text-foreground">{currentPerm.label}:</span>{" "}
                  {currentPerm.hint}
                  {readP9Permissions && <div className="mt-1">{p9Hint ?? "Checking P9 permissions…"}</div>}
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>}
        </div>}
      </PopoverContent>
    </Popover>
  )
}
