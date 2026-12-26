import * as React from "react"
import {
  CheckIcon,
  ChevronRightIcon,
  ChevronsUpDownIcon,
  FolderIcon,
  LayersIcon,
  PlusIcon,
} from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  Command,
  CommandEmpty,
  CommandGroup,
  CommandInput,
  CommandItem,
  CommandList,
  CommandSeparator,
  defaultFilter,
  useCommandState,
} from "@/components/ui/command"
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from "@/components/ui/popover"

export type SwitcherProject = {
  id: string
  name: string
  icon?: React.ReactNode // the project's own icon (its picked one); the folder without it
}

// A finger gets a row, and the page button on it, tall enough to hit.
const ROW = "gap-2 rounded-lg px-2 py-1.5 text-[12.5px] pointer-coarse:min-h-11"

// Opens a project's page. Beside its row, not in it, so a press does not also pick the row. Tab from the search box reaches
// the highlighted row's button only; any other key there goes back to the search box, which moves and filters the rows.
function OpenPage({ id, name, onOpen }: { id: string; name: string; onOpen: () => void }) {
  const at = useCommandState((s) => s.value === id)
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon"
      data-slot="project-open-page"
      aria-label={`Open ${name}'s page`}
      title={`Open ${name}'s page`}
      tabIndex={at ? 0 : -1}
      onClick={onOpen}
      onKeyDown={(e) => {
        if (e.key === "Enter" || e.key === " ") e.stopPropagation() // the list would pick the row
        else if (!e.ctrlKey && !e.altKey && !e.metaKey && !["Tab", "Shift", "Escape", "Control", "Alt", "Meta"].includes(e.key)) e.currentTarget.closest("[cmdk-root]")?.querySelector("input")?.focus()
      }}
      className="text-muted-foreground pointer-coarse:size-11"
    >
      <ChevronRightIcon />
    </Button>
  )
}

// cmdk sorts a search by moving the rows' own elements and never moves them back, so a cleared search draws them anew.
function ProjectRows({ children }: { children: React.ReactNode }) {
  const searching = useCommandState((s) => !!s.search)
  const [seen, setSeen] = React.useState({ searching, clears: 0 })
  if (seen.searching !== searching) setSeen({ searching, clears: seen.clears + (searching ? 0 : 1) })
  return <CommandGroup key={seen.clears}>{children}</CommandGroup>
}

export function ProjectSwitcher({
  value,
  projects,
  onValueChange,
  onAddProject,
  onOpenPage,
  className,
}: {
  value: string
  projects: SwitcherProject[]
  onValueChange: (projectId: string) => void
  // No Add project row without it (the live chats, until it is wired to the daemon).
  onAddProject?: () => void
  // No page button on the projects without it (sample chats have no project page).
  onOpenPage?: (projectId: string) => void
  className?: string
}) {
  const [open, setOpen] = React.useState(false)
  const current = value === "all" ? null : projects.find((p) => p.id === value) ?? null

  return (
    <Popover open={open} onOpenChange={setOpen}>
      <PopoverTrigger
        render={
          <Button
            type="button"
            variant="ghost"
            size="sm"
            data-slot="project-switcher-trigger"
            aria-label="Switch project"
            className={cn(
              "h-8 w-full justify-between gap-2 rounded-xl border border-border bg-card px-2.5 text-left text-[12.5px] font-medium text-foreground hover:bg-accent/70",
              className
            )}
          />
        }
      >
        <span className="flex min-w-0 items-center gap-2">
          {current ? (
            current.icon ?? <FolderIcon className="size-3.5 shrink-0 text-ring" />
          ) : (
            <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" />
          )}
          <span className="truncate">{current ? current.name : "All projects"}</span>
        </span>
        <ChevronsUpDownIcon className="size-3.5 shrink-0 text-muted-foreground" />
      </PopoverTrigger>

      <PopoverContent
        data-slot="project-switcher-popover"
        side="bottom"
        align="start"
        sideOffset={6}
        className="max-h-(--available-height) w-[var(--anchor-width)] min-w-[228px] gap-0 overflow-hidden rounded-xl border border-glass-rim bg-popover p-0 shadow-[0_14px_40px_rgba(0,0,0,0.8)]"
      >
        {/* Every project shows; the list scrolls only once the window's room below the button runs out. */}
        {/* A project's row goes by its id, since two can share a name; the search reads the name. */}
        <Command filter={(row, text, names) => defaultFilter(names?.[0] ?? row, text)} className="min-h-0 rounded-none! bg-transparent p-1">
          <CommandInput placeholder="Search projects..." aria-label="Search projects" />
          <CommandList className="next-scroll max-h-none min-h-0">
            <CommandEmpty className="py-4 text-xs text-muted-foreground">
              No projects found.
            </CommandEmpty>
            <CommandGroup>
              {onAddProject && (
                <CommandItem
                  value="Add project"
                  onSelect={() => {
                    onAddProject()
                    setOpen(false)
                  }}
                  className={cn(ROW, "text-ring")}
                >
                  <PlusIcon className="size-3.5 shrink-0" />
                  <span>Add project</span>
                </CommandItem>
              )}
            </CommandGroup>
            <CommandSeparator />
            <ProjectRows>
              <CommandItem
                value="All projects"
                onSelect={() => {
                  onValueChange("all")
                  setOpen(false)
                }}
                className={ROW}
              >
                <LayersIcon className="size-3.5 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate">All projects</span>
                {value === "all" && <CheckIcon className="size-3.5 shrink-0 text-ring" />}
              </CommandItem>
              {projects.map((p) => {
                const selected = value === p.id
                return (
                  // A row the search leaves out draws nothing, and its button goes with it.
                  <div key={p.id} className="hidden items-center has-[[cmdk-item]]:flex">
                    <CommandItem
                      value={p.id}
                      keywords={[p.name]}
                      onSelect={() => {
                        onValueChange(p.id)
                        setOpen(false)
                      }}
                      className={cn(ROW, "min-w-0 flex-1")}
                    >
                      {p.icon ?? <FolderIcon className="size-3.5 shrink-0 text-muted-foreground" />}
                      <span className="min-w-0 flex-1 truncate">{p.name}</span>
                      {selected && <CheckIcon className="size-3.5 shrink-0 text-ring" />}
                    </CommandItem>
                    {onOpenPage && (
                      <OpenPage
                        id={p.id}
                        name={p.name}
                        onOpen={() => {
                          setOpen(false)
                          onOpenPage(p.id)
                        }}
                      />
                    )}
                  </div>
                )
              })}
            </ProjectRows>
          </CommandList>
        </Command>
      </PopoverContent>
    </Popover>
  )
}
