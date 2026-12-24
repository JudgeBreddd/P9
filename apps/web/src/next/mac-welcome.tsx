// A Mac whose P9 is not in Applications (start.cjs macApp), so it has no P9 of its own, and no machine picked yet. The window has nothing to show until one is, so this covers
// it. The rows are Settings > Remote Connect's; Connect there loads the window again on that machine.
import * as React from "react"
import { Dialog, DialogContent, DialogDescription, DialogTitle } from "@/components/ui/dialog"
import { Remote } from "./settings-remote"

export default function MacWelcome() {
  return (
    <Dialog open onOpenChange={() => {}}>
      <DialogContent data-slot="mac-welcome" showCloseButton={false}
        className="inset-0 top-0 left-0 flex h-screen w-screen max-w-none translate-x-0 translate-y-0 flex-col items-center overflow-y-auto rounded-none border-0 bg-background ring-0 sm:max-w-none">
        <div className="my-auto flex w-full max-w-2xl flex-col gap-2 py-10">
          <DialogTitle className="text-xl font-medium">Which machine should P9 work on?</DialogTitle>
          <DialogDescription>To run P9 on this Mac, quit it, move it to Applications and open it from there. Or pick another machine: your chats, files and terminals run there, over ssh. If that machine has no P9 yet, P9 sets it up when you connect.</DialogDescription>
          <Remote />
        </div>
      </DialogContent>
    </Dialog>
  )
}
