// The themes Settings offers on /next: P9's own colours, then every DUWOP theme with a dark look (/next is dark only).
// Its own file so the theme list loads with Settings' Theme row, not with /next's start (look.ts).
import { allowedThemes } from "@/lib/theme"

export const themeChoices: [string, string][] = [["", "P9"], ...allowedThemes().filter((t) => t.dark !== false).map((t) => [t.id, t.name] as [string, string])]
