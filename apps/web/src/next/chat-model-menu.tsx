import * as React from "react"
import { ModelMenu } from "@/components/ui/model-menu"

type Props = React.ComponentProps<typeof ModelMenu> & {
  readP9Permissions?: () => Promise<string>
  p9Chat?: string
}

export function ChatModelMenu({ readP9Permissions, p9Chat, ...menu }: Props) {
  const [summary, setSummary] = React.useState<{ chat?: string; mode: string; hint: string }>()
  const read = React.useRef(readP9Permissions)
  read.current = readP9Permissions
  const request = React.useRef(0)
  const mode = menu.config.permission ?? ""
  const available = !!readP9Permissions

  const refresh = React.useCallback(async () => {
    if (!read.current) return
    const seq = ++request.current
    const hint = await read.current().catch(() => "P9 permissions could not be checked.")
    if (seq === request.current) setSummary({ chat: p9Chat, mode, hint })
  }, [p9Chat, mode])

  const refreshOnTrigger = (event: React.SyntheticEvent) => {
    if (event.target instanceof Element && event.target.closest('[data-slot="model-menu-trigger"], [data-slot="permissions-trigger"]')) void refresh()
  }
  const hint = summary?.chat === p9Chat && summary?.mode === mode ? summary.hint : "Checking P9 permissions…"
  const permissions = available ? menu.permissions?.map((choice) =>
    choice.value === mode ? { ...choice, hint: [choice.hint, hint].filter(Boolean).join(" ") } : choice) : menu.permissions
  return (
    <div className="contents" onPointerDownCapture={refreshOnTrigger} onKeyDownCapture={(e) => {
      if (e.key === "Enter" || e.key === " ") refreshOnTrigger(e)
    }}>
      <ModelMenu {...menu} permissions={permissions} />
    </div>
  )
}
