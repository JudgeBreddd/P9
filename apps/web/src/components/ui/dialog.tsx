import * as React from "react"
import { Dialog as DialogPrimitive } from "@base-ui/react/dialog"
import { cn } from "@/lib/utils"

import { Button } from "@/components/ui/button"
import { XIcon } from "lucide-react"

const Closing = React.createContext(false)

/**
 * The ref of a window that leaves the focus where the user put it. When a pressed button goes, Base UI gives the focus to
 * the window, and a frame later once more without asking where it is by then: on a slow phone that takes it from the text
 * just tapped, and the browser drops all but the first line of what is typed in then.
 */
export function useKeepFocus(ref?: React.Ref<HTMLDivElement>) {
  return React.useCallback((el: HTMLDivElement | null) => {
    if (el) el.focus = (o) => { if (document.activeElement === el || !el.contains(document.activeElement)) HTMLElement.prototype.focus.call(el, o) }
    if (typeof ref === "function") return ref(el)
    if (ref) ref.current = el
  }, [ref])
}

function Dialog({ onOpenChange, ...props }: DialogPrimitive.Root.Props) {
  // A window drawn as `{at && <Dialog open>}` is taken away while it is open and never closes, so its own return of the
  // focus does not run: the keyboard goes back to where it was, unless something else has it by then.
  const [from] = React.useState(() => (props.open ? (document.activeElement as HTMLElement | null) : null))
  React.useEffect(() => () => {
    if (from) requestAnimationFrame(() => { if (from.isConnected && document.activeElement === document.body) from.focus() })
  }, [from])
  // Escape with the focus on nothing (a button that turned off as it was pressed) reaches the window and a popover open
  // over it at once: it is the popover's.
  const change: typeof onOpenChange = (open, details) => {
    if (details.reason === "escape-key" && details.event.target === document.body && document.querySelector('[data-slot="popover-positioner"][data-open]')) return details.cancel()
    onOpenChange?.(open, details)
  }
  return (
    <Closing.Provider value={props.open === false}>
      <DialogPrimitive.Root data-slot="dialog" onOpenChange={change} {...props} />
    </Closing.Provider>
  )
}

function DialogTrigger({ ...props }: DialogPrimitive.Trigger.Props) {
  return <DialogPrimitive.Trigger data-slot="dialog-trigger" {...props} />
}

function DialogPortal({ ...props }: DialogPrimitive.Portal.Props) {
  return <DialogPrimitive.Portal data-slot="dialog-portal" {...props} />
}

function DialogClose({ ...props }: DialogPrimitive.Close.Props) {
  return <DialogPrimitive.Close data-slot="dialog-close" {...props} />
}

function DialogOverlay({
  className,
  ...props
}: DialogPrimitive.Backdrop.Props) {
  return (
    <DialogPrimitive.Backdrop
      data-slot="dialog-overlay"
      className={cn(
        "fixed inset-0 isolate z-50 bg-black/10 duration-100 supports-backdrop-filter:backdrop-blur-xs data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
        className
      )}
      {...props}
    />
  )
}

function DialogContent(now: DialogPrimitive.Popup.Props & {
  showCloseButton?: boolean
}) {
  // What a window shows is often cleared by the same click that closes it, so while it fades out it keeps what it last
  // showed. That is only a picture by then: inert, so a second click or key cannot run its buttons again.
  const closing = React.useContext(Closing)
  const last = React.useRef(now)
  if (!closing) last.current = now
  const { className, children, showCloseButton = true, ref, ...props } = last.current
  const box = useKeepFocus(ref)
  return (
    <DialogPortal>
      <DialogOverlay />
      {/* It fades with no zoom: a zoom moves its buttons from under a press made as it opens. */}
      <DialogPrimitive.Popup
        ref={box}
        data-slot="dialog-content"
        inert={closing}
        className={cn(
          "fixed top-1/2 left-1/2 z-50 grid w-full grid-cols-1 max-w-[calc(100%-2rem)] -translate-x-1/2 -translate-y-1/2 gap-4 rounded-xl bg-popover p-4 text-sm text-popover-foreground ring-1 ring-foreground/10 duration-100 outline-none sm:max-w-sm data-open:animate-in data-open:fade-in-0 data-closed:animate-out data-closed:fade-out-0",
          className
        )}
        {...props}
      >
        {children}
        {showCloseButton && (
          <DialogPrimitive.Close
            data-slot="dialog-close"
            render={
              <Button
                variant="ghost"
                className="absolute top-2 right-2"
                size="icon-sm"
              />
            }
          >
            <XIcon
            />
            <span className="sr-only">Close</span>
          </DialogPrimitive.Close>
        )}
      </DialogPrimitive.Popup>
    </DialogPortal>
  )
}

function DialogHeader({ className, ...props }: React.ComponentProps<"div">) {
  return (
    <div
      data-slot="dialog-header"
      className={cn("flex flex-col gap-2", className)}
      {...props}
    />
  )
}

function DialogFooter({
  className,
  showCloseButton = false,
  children,
  ...props
}: React.ComponentProps<"div"> & {
  showCloseButton?: boolean
}) {
  return (
    <div
      data-slot="dialog-footer"
      className={cn(
        "-mx-4 -mb-4 flex flex-col-reverse gap-2 rounded-b-xl border-t bg-muted/50 p-4 sm:flex-row sm:justify-end",
        className
      )}
      {...props}
    >
      {children}
      {showCloseButton && (
        <DialogPrimitive.Close render={<Button variant="outline" />}>
          Close
        </DialogPrimitive.Close>
      )}
    </div>
  )
}

function DialogTitle({ className, ...props }: DialogPrimitive.Title.Props) {
  return (
    <DialogPrimitive.Title
      data-slot="dialog-title"
      className={cn(
        "font-heading text-base leading-none font-medium",
        className
      )}
      {...props}
    />
  )
}

function DialogDescription({
  className,
  ...props
}: DialogPrimitive.Description.Props) {
  return (
    <DialogPrimitive.Description
      data-slot="dialog-description"
      className={cn(
        "text-sm text-muted-foreground *:[a]:underline *:[a]:underline-offset-3 *:[a]:hover:text-foreground",
        className
      )}
      {...props}
    />
  )
}

export {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogOverlay,
  DialogPortal,
  DialogTitle,
  DialogTrigger,
}
