import { cn } from "@/lib/utils"
import { ToggleGroup, ToggleGroupItem } from "@/components/ui/toggle-group"

export type FocusMode = "chat" | "dev" | "mission" | "bento"

export type FocusItem = {
  id: FocusMode
  label: string
  shortcut?: string
}

const DEFAULT_ITEMS: FocusItem[] = [
  { id: "chat", label: "Chat", shortcut: "Ctrl 1" },
  { id: "dev", label: "Dev", shortcut: "Ctrl 2" },
  { id: "bento", label: "Bento" },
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
  // The one Tab stop is the shown mode: Base UI would leave it on the first item until one is focused.
  const current = items.some((item) => item.id === value) ? value : items[0]?.id

  return (
    <ToggleGroup
      data-slot="focus-switcher"
      aria-label="Focus mode"
      value={[value]}
      className={cn(
        "inline-flex items-center gap-0.5 rounded-lg border border-ring bg-panel p-0.5",
        className
      )}
    >
      {items.map((item) => {
        const active = item.id === value
        return (
          <ToggleGroupItem
            key={item.id}
            value={item.id}
            tabIndex={item.id === current ? 0 : -1}
            title={item.shortcut ? `${item.label} (${item.shortcut})` : item.label}
            onClick={() => onValueChange(item.id)}
            className={cn(
              "h-6 min-w-0 rounded-md border-1 border-transparent bg-clip-padding px-3 text-[12.5px] font-medium transition-colors select-none active:translate-y-px",
              active
                ? "bg-primary text-primary-foreground shadow-none hover:bg-primary/90 hover:text-primary-foreground aria-pressed:bg-primary"
                : "text-muted-foreground hover:bg-accent hover:text-foreground"
            )}
          >
            {item.label}
          </ToggleGroupItem>
        )
      })}
    </ToggleGroup>
  )
}
