import * as React from "react"
import { ArrowUp, ChevronDown, Square } from "lucide-react"

import { cn } from "@/lib/utils"
import { Button } from "@/components/ui/button"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuLabel,
  DropdownMenuRadioGroup,
  DropdownMenuRadioItem,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu"

// The text's own look, shared by the box and the marks drawn over it, so the two break lines at the same letters.
const TEXT =
  "scrollbar-thin block max-h-50 max-md:max-h-[min(12.5rem,calc(var(--vvh,100dvh)*0.25))] w-full resize-none bg-transparent px-1.5 py-1 text-sm leading-6 text-foreground outline-none"

/**
 * Where a message is written: a pane of glass holding the text across its
 * whole width, and under it one line of controls: whatever is offered on the
 * left (`leading`), whatever is attached (`tags`), and on the right the
 * `trailing` controls and the mark that sends it.
 *
 * The send mark has no block behind it in any state: the button is its mark,
 * and the mark's brightness says what it will do. Ready to send it is as
 * bright as the text being typed; with nothing to send it is dim; while a
 * turn runs (`running`) it is the quiet square that stops it.
 *
 * Enter sends, Shift+Enter breaks the line. Backspace at the very start of
 * the text is handed to `onBackspaceAtStart`, for reaching the tag before it.
 */
function Composer({
  value,
  onValueChange,
  onSubmit,
  onStop,
  running = false,
  placeholder,
  ghost,
  textareaProps,
  marks,
  onMarkClick,
  leading,
  trailing,
  tags,
  above,
  canSubmit,
  onBackspaceAtStart,
  sendLabel = "Send",
  stopLabel = "Stop",
  disabled = false,
  className,
  ...props
}: Omit<React.ComponentProps<"div">, "onSubmit"> & {
  value: string
  onValueChange: (value: string) => void
  onSubmit?: (value: string) => void
  onStop?: () => void
  running?: boolean
  placeholder?: string
  /** Drawn in the placeholder's place while the box is empty; the placeholder is then only read out, so it says the same. */
  ghost?: React.ReactNode
  /** Names and describes the input; other HTML attributes belong to the wrapper. */
  textareaProps?: Pick<React.ComponentProps<"textarea">, "id" | "aria-label" | "aria-labelledby" | "aria-describedby">
  /** The same text again with parts of it coloured, drawn over the box letter for letter: nothing that changes a width. */
  marks?: React.ReactNode
  /** Called when a `[data-mark-click]` span inside `marks` is clicked without dragging or selecting text. */
  onMarkClick?: (value: string) => void
  leading?: React.ReactNode
  /** Sits between the text and the send mark: the model chip. */
  trailing?: React.ReactNode
  tags?: React.ReactNode
  /** Stands above the line of text: pictures going with the message. */
  above?: React.ReactNode
  /** Whether there is something to send. Defaults to there being text. */
  canSubmit?: boolean
  /** Return true when the key was used, so it does not also reach the text. */
  onBackspaceAtStart?: () => boolean
  sendLabel?: string
  stopLabel?: string
  /** Nothing can be written or sent (the placeholder says why). */
  disabled?: boolean
}) {
  const textarea = React.useRef<HTMLTextAreaElement>(null)
  const over = React.useRef<HTMLDivElement>(null)
  const down = React.useRef<{ x: number; y: number } | null>(null)
  const clickTimer = React.useRef(0)
  const clearClick = () => { if (clickTimer.current) { window.clearTimeout(clickTimer.current); clickTimer.current = 0 } }
  React.useEffect(() => clearClick, [])
  const hitMark = (x: number, y: number): HTMLElement | null => {
    const box = over.current
    if (!box) return null
    if (textarea.current) box.scrollTop = textarea.current.scrollTop
    const clip = box.getBoundingClientRect()
    if (x < clip.left || x > clip.right || y < clip.top || y > clip.bottom) return null
    for (const el of box.querySelectorAll<HTMLElement>("[data-mark-click]")) {
      for (const r of el.getClientRects()) {
        if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return el
      }
    }
    return null
  }
  const ready = !disabled && (canSubmit ?? value.trim().length > 0)
  // While a turn runs the mark stops it — unless something has been typed,
  // which is then queued behind the turn like any other message.
  const stops = running && !ready && !disabled
  const Icon = stops ? Square : ArrowUp

  const resize = React.useCallback(() => {
    const el = textarea.current
    if (!el) return
    el.style.height = "auto"
    el.style.height = `${el.scrollHeight}px`
  }, [])
  React.useLayoutEffect(resize, [value, resize])
  React.useLayoutEffect(() => {
    if (over.current && textarea.current) over.current.scrollTop = textarea.current.scrollTop
    if (textarea.current && (!marks || !onMarkClick) && textarea.current.style.cursor) textarea.current.style.cursor = ""
  })
  React.useLayoutEffect(() => {
    const el = textarea.current
    if (!el || typeof ResizeObserver === "undefined") return
    // Side panels and attachments change wrapping without changing the text.
    // Observe width alone so writing the new height cannot feed back into it.
    let width = -1
    const observer = new ResizeObserver(([entry]) => {
      if (entry.contentRect.width === width) return
      width = entry.contentRect.width
      resize()
    })
    observer.observe(el)
    return () => observer.disconnect()
  }, [resize])

  const submit = () => {
    if (!ready) return
    onSubmit?.(value)
  }

  return (
    <div
      data-slot="composer"
      className={cn(
        "group/composer relative rounded-xl bg-card py-2 pr-1 pl-2 transition-colors focus-within:border-ring/60",
        className
      )}
      {...props}
    >
      {above && <div className="flex flex-wrap gap-1.5 px-1 pt-0.5 pb-2">{above}</div>}
      {/* The text has the box's whole width on its own line; every control sits on the line under it, so a control
          that comes and goes (one that only shows while a turn runs) never changes the box's height. */}
      <div className="relative">
      <textarea
        {...textareaProps}
        ref={textarea}
        rows={1}
        value={value}
        placeholder={placeholder}
        disabled={disabled}
        onChange={(event) => { clearClick(); onValueChange(event.target.value) }}
        onKeyDown={(event) => {
          clearClick()
          // Enter that picks a candidate in an input method belongs to the
          // input method, not to sending. Safari reports that key after
          // composition has ended, with keyCode 229 as the only sign.
          if (event.nativeEvent.isComposing || event.keyCode === 229) return
          if (
            event.key === "Backspace" &&
            event.currentTarget.selectionStart === 0 &&
            event.currentTarget.selectionEnd === 0 &&
            onBackspaceAtStart?.()
          ) {
            event.preventDefault()
            return
          }
          if (event.key === "Enter" && !event.shiftKey) {
            event.preventDefault()
            submit()
          }
        }}
        onScroll={(event) => { if (over.current) over.current.scrollTop = event.currentTarget.scrollTop }}
        onPointerDown={(event) => { clearClick(); down.current = { x: event.clientX, y: event.clientY } }}
        onPointerMove={(event) => {
          if (!onMarkClick || !marks || event.pointerType !== "mouse") return
          const next = hitMark(event.clientX, event.clientY) ? "pointer" : ""
          if (event.currentTarget.style.cursor !== next) event.currentTarget.style.cursor = next
        }}
        onPointerLeave={(event) => { if (event.currentTarget.style.cursor) event.currentTarget.style.cursor = "" }}
        onClick={(event) => {
          const start = down.current; down.current = null
          if (event.detail > 1) { clearClick(); return }
          if (!onMarkClick || !marks || event.button !== 0 || event.shiftKey || event.altKey) return
          if (event.currentTarget.selectionStart !== event.currentTarget.selectionEnd) return
          if (start && Math.hypot(event.clientX - start.x, event.clientY - start.y) > 4) return
          const val = hitMark(event.clientX, event.clientY)?.dataset.markClick
          if (!val) return
          clearClick()
          // Wait past a double-click so double-clicking #N selects it instead of opening the PR view.
          clickTimer.current = window.setTimeout(() => { clickTimer.current = 0; onMarkClick(val) }, 220)
        }}
        className={cn(
          // The placeholder keeps to one line: wrapped, it makes an empty box two lines tall.
          TEXT, "placeholder:overflow-hidden placeholder:text-ellipsis placeholder:whitespace-nowrap placeholder:text-muted-foreground", ghost && "placeholder:text-transparent"
        )}
      />
      {ghost && !value && <div aria-hidden data-slot="composer-ghost" className={cn(TEXT, "pointer-events-none absolute inset-0 flex items-center gap-2 text-muted-foreground")}>{ghost}</div>}
      {marks && <div ref={over} aria-hidden data-slot="composer-marks" className={cn(TEXT, "pointer-events-none absolute inset-0 overflow-y-auto break-words whitespace-pre-wrap text-transparent [scrollbar-color:transparent_transparent]")}>{marks}{"\u200b"}</div>}
      </div>
      {/* Under the text: what goes before it on the left (`leading`, `tags`); the model pick and the send mark on the
          right. When the left side is too wide for the box (a split pane mid-turn), the right side wraps to a line of its
          own. A narrow box cuts what can shrink (a long model name) before it wraps. */}
      <div className="flex min-w-0 flex-wrap items-center gap-1">
        {leading}
        {tags}
        {/* Wraps by its smallest useful width (min-w-28: the send mark and a cut model name), not its whole width. It takes
            the room it needs before anything on the left that can grow, so a long name there is cut before the model's. */}
        <div className="ml-auto flex max-w-max min-w-28 grow-[999] basis-0 items-center justify-end gap-1">
          {trailing}
          <Button
            size="icon"
            aria-label={stops ? stopLabel : sendLabel}
            disabled={!stops && !ready}
            onClick={stops ? onStop : submit}
            className={cn(
              "shrink-0 rounded-md bg-transparent transition-colors hover:bg-accent",
              stops
                ? "text-muted-foreground hover:text-foreground"
                : ready
                  ? "text-foreground"
                  : "text-muted-foreground/50 hover:bg-transparent disabled:opacity-100"
            )}
          >
            <Icon className={cn("size-4", stops && "size-2.5 fill-current")} />
          </Button>
        </div>
      </div>
    </div>
  )
}

/**
 * The line under the composer rather than in it: settings for the message,
 * not part of what is being written. What decides how the assistant works on
 * the left, what the next message is sent with on the right.
 */
function ComposerFooter({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="composer-footer"
      className={cn("mt-1 flex items-center gap-1 pr-[9px] pl-2.5 [&>[data-slot=composer-footer-end]]:ml-auto", className)}
      {...props}
    />
  )
}

function ComposerFooterEnd({ className, ...props }: React.ComponentProps<"div">) {
  return <div data-slot="composer-footer-end" className={cn("flex items-center gap-0.5", className)} {...props} />
}

/**
 * A choice among a few, shown as its current value: the mode, the model, how
 * hard it thinks. Held lit while its menu is open, like every other control
 * that has one. With a `hint`, an option says under its name what choosing it
 * means.
 */
function ComposerPick<T extends string>({
  label,
  value,
  options,
  onValueChange,
  shown,
  align = "end",
}: {
  label: string
  value: T
  options: { value: T; label: string; hint?: string }[]
  onValueChange: (value: T) => void
  /** What the trigger says. Defaults to the chosen option's label. */
  shown?: string
  align?: "start" | "end"
}) {
  const explained = options.some((option) => option.hint)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        aria-label={label}
        className="glass-held flex h-6 items-center gap-1 rounded-sm px-1.5 text-[12px] text-muted-foreground transition-colors outline-none hover:text-foreground focus-visible:text-foreground aria-expanded:text-foreground"
      >
        <span className="max-w-40 truncate">{shown ?? options.find((option) => option.value === value)?.label}</span>
        <ChevronDown className="size-3 opacity-60" />
      </DropdownMenuTrigger>
      <DropdownMenuContent side="top" align={align} className={explained ? "w-72" : "min-w-36"}>
        <DropdownMenuRadioGroup value={value} onValueChange={(next) => onValueChange(next as T)}>
          {/* Inside the group: a label outside one has nothing to name. */}
          <DropdownMenuLabel className="text-[11px]">{label}</DropdownMenuLabel>
          {options.map((option) => (
            <DropdownMenuRadioItem
              key={option.value}
              value={option.value}
              closeOnClick
              className={cn("text-[13px]", option.hint && "items-start py-1.5")}
            >
              {option.hint ? (
                <span className="flex min-w-0 flex-col gap-0.5">
                  <span>{option.label}</span>
                  <span className="text-[12px] leading-snug whitespace-normal text-muted-foreground">{option.hint}</span>
                </span>
              ) : (
                option.label
              )}
            </DropdownMenuRadioItem>
          ))}
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

export { Composer, ComposerFooter, ComposerFooterEnd, ComposerPick }
