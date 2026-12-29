// The small mark on something whose chat is archived: a chat search hit, a schedule in the Library.
import { Badge } from "@/components/ui/badge"
import { cn } from "@/lib/utils"

export const ArchivedMark = ({ children = "Archived", className }: { children?: string; className?: string }) =>
  <Badge variant="ghost" className={cn("h-4.5 rounded px-1.25 py-0 font-normal text-muted-foreground ring-1 ring-border ring-inset hover:bg-transparent dark:hover:bg-transparent", className)}>{children}</Badge>
