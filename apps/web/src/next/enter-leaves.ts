import * as React from "react"

// Android's keyboard underlines any word as it is typed, so Enter there looks like one that accepts a word. It then
// enters a line break, which accepting a word does not: that Enter leaves the box too, unless newLine says to add one.
export function useEnterLeaves(box: React.RefObject<HTMLElement | null>, newLine?: React.RefObject<boolean>) {
  React.useEffect(() => {
    const el = box.current, enter = (e: InputEvent) => { if (!newLine?.current && (e.inputType === "insertLineBreak" || e.inputType === "insertParagraph")) { e.preventDefault(); el?.blur() } }
    el?.addEventListener("beforeinput", enter)
    return () => el?.removeEventListener("beforeinput", enter)
  }, [box, newLine])
}
