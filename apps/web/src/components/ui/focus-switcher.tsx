import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"

export type FocusMode = "chat" | "dev" | "mission"

export type FocusItem = {
  id: FocusMode
  label: string
  shortcut?: string
}

const DEFAULT_ITEMS: FocusItem[] = [
  { id: "chat", label: "Chat", shortcut: "Ctrl 1" },
  { id: "dev", label: "Dev", shortcut: "Ctrl 2" },
  { id: "mission", label: "Mission", shortcut: "Ctrl 3" },
]

export function FocusSwitcher({
  value,
  onValueChange,
  items = DEFAULT_ITEMS,
  className,
}: {
  value: FocusMode
  onValueChange: (next: FocusMode) => void
  items?: FocusItem[]
  className?: string
}) {
  return (
    <div
      data-slot="focus-switcher"
      role="group"
      aria-label="Focus mode"
      className={cn(
        "inline-flex items-center gap-0.5 rounded-lg border border-ring bg-panel p-0.5",
        className
      )}
    >
      {items.map((item) => {
        const active = item.id === value
        return (
          <Button
            key={item.id}
            type="button"
            variant={active ? "default" : "ghost"}
            size="xs"
            aria-pressed={active}
            title={item.shortcut ? `${item.label} (${item.shortcut})` : item.label}
            onClick={() => onValueChange(item.id)}
            className={cn(
              "h-6 rounded-md px-3 text-[12.5px] font-medium transition-colors",
              active
                ? "bg-primary text-primary-foreground shadow-none hover:bg-primary/90"
                : "text-muted-foreground hover:bg-accent hover:text-foreground"
            )}
          >
            {item.label}
          </Button>
        )
      })}
    </div>
  )
}
