// The text editor a file opens in (CodeMirror 6), the same on the phone and the desktop: colours while typing, line numbers,
// wrapped lines, brackets, indent, undo, find and replace. Loaded when a file opens; each language is its own chunk.
import * as React from "react"
import { createPortal } from "react-dom"
import { closeBrackets, closeBracketsKeymap, insertBracket } from "@codemirror/autocomplete"
import { cursorCharLeft, cursorCharRight, cursorLineDown, cursorLineUp, defaultKeymap, history, historyKeymap, indentLess, indentMore, insertTab, undo } from "@codemirror/commands"
import { StreamLanguage, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language"
import { closeSearchPanel, highlightSelectionMatches, openSearchPanel, search, searchKeymap, searchPanelOpen } from "@codemirror/search"
import { Annotation, Compartment, EditorState, Text, type Extension } from "@codemirror/state"
import { EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, type KeyBinding } from "@codemirror/view"
import { tagHighlighter, tags } from "@lezer/highlight"
import { SearchIcon, Undo2Icon } from "lucide-react"

import { Button } from "@/components/ui/button"
import { colourRules } from "../code-colours.mjs"

const js = (config: { typescript?: boolean; jsx?: boolean }) => () => import("@codemirror/lang-javascript").then((m) => m.javascript(config))
// The shell mode's own style names, as the tags that get the classes a reply's shell block gives them.
const SHELL: Record<string, string> = { builtin: "variableName.function", def: "typeName", attribute: "typeName", quote: "string" }
// Keyed by lib/code-languages' names; a language not here is edited plain.
const LANGUAGES: Record<string, () => Promise<Extension>> = {
  javascript: js({ jsx: true }), jsx: js({ jsx: true }), typescript: js({ typescript: true }), tsx: js({ typescript: true, jsx: true }),
  python: () => import("@codemirror/lang-python").then((m) => m.python()),
  markdown: () => import("@codemirror/lang-markdown").then((m) => m.markdown({ base: m.markdownLanguage })),
  json: () => import("@codemirror/lang-json").then((m) => m.json()),
  css: () => import("@codemirror/lang-css").then((m) => m.css()),
  bash: () => import("@codemirror/legacy-modes/mode/shell").then(({ shell }) => StreamLanguage.define({
    ...shell, token: (stream, state) => { const style = shell.token(stream, state); return style ? SHELL[style] ?? style : null },
  })),
}

const theme = EditorView.theme({
  "&": { flex: "1", minWidth: "0", height: "100%", color: "var(--foreground)" },
  "&.cm-focused": { outline: "none" },
  ".cm-scroller": { fontFamily: "var(--font-mono)", lineHeight: "inherit", overscrollBehavior: "contain" },
  ".cm-content": { padding: "0.5rem 0", caretColor: "var(--foreground)" },
  ".cm-line": { padding: "0 0.5rem" },
  ".cm-gutters": { backgroundColor: "var(--background)", color: "var(--muted-foreground)", borderRight: "1px solid var(--border)" },
  ".cm-lineNumbers .cm-gutterElement": { minWidth: "2rem", padding: "0 0.5rem" },
  ".cm-activeLine, .cm-activeLineGutter": { backgroundColor: "color-mix(in oklch, var(--muted) 50%, transparent)", color: "inherit" },
  "&.cm-focused .cm-matchingBracket": { backgroundColor: "color-mix(in oklch, var(--ring) 25%, transparent)", outline: "1px solid var(--muted-foreground)" },
  "&.cm-focused .cm-nonmatchingBracket": { backgroundColor: "color-mix(in oklch, var(--destructive) 25%, transparent)" },
  ".cm-searchMatch, .cm-selectionMatch": { backgroundColor: "color-mix(in oklch, var(--ring) 30%, transparent)" },
  ".cm-searchMatch-selected": { outline: "2px solid var(--ring)" },
  ".cm-specialChar": { color: "var(--destructive)" },
  ".cm-panels": { backgroundColor: "var(--card)", color: "var(--card-foreground)", fontFamily: "var(--font-sans)" },
  ".cm-panels.cm-panels-top": { borderBottom: "1px solid var(--border)" },
  ".cm-panels.cm-panels-bottom": { borderTop: "1px solid var(--border)" },
  ".cm-panel.cm-search, .cm-panel.cm-goto-line": { display: "flex", flexWrap: "wrap", alignItems: "center", gap: "0.375rem", padding: "0.5rem 2.75rem 0.5rem 0.5rem" },
  ".cm-panel.cm-search :is(input, button, label)": { margin: "0" },
  ".cm-panel .cm-textfield": { flex: "1 1 8rem", minWidth: "0", height: "2rem", fontSize: "0.875rem", padding: "0 0.625rem", border: "1px solid var(--input)", borderRadius: "var(--radius-md)", backgroundColor: "transparent", color: "inherit" },
  ".cm-panel .cm-textfield:focus-visible": { outline: "2px solid var(--ring)" },
  ".cm-panel .cm-button": { height: "2rem", padding: "0 0.625rem", border: "1px solid var(--border)", borderRadius: "var(--radius-md)", background: "var(--muted)", color: "inherit", fontSize: "inherit" },
  ".cm-panel.cm-search label, .cm-panel.cm-goto-line label": { display: "inline-flex", alignItems: "center", gap: "0.25rem", fontSize: "inherit" },
  ".cm-panel [name=close], .cm-panel .cm-dialog-close": { top: "0.375rem", right: "0.375rem", width: "2rem", height: "2rem", fontSize: "1.25rem", color: "inherit" },
  // Finding by pattern and selecting every match are left to a wider screen, where Replace gets a row of its own.
  "@media (width < 40rem)": {
    ".cm-panel.cm-search [name=select], .cm-panel.cm-search label:has([name=re])": { display: "none" },
    ".cm-content": { padding: "0.25rem 0" },
    ".cm-line": { padding: "0 0.25rem" },
    ".cm-lineNumbers .cm-gutterElement": { minWidth: "1.5rem", padding: "0 0.25rem" },
  },
  "@media (width >= 40rem)": { ".cm-panel.cm-search .cm-textfield[name=replace]": { flexBasis: "50%" } },
  // The page's own rule for phone fields (next.css) loses to this theme's selectors.
  "@media (width < 48rem), (pointer: coarse)": { ".cm-panel .cm-textfield": { fontSize: "1rem" } },
})

/** Indents a selection, or moves in by the file's own indent; false where the text can't change, so Tab moves the focus on. */
const tab = (view: EditorView) => {
  const { state } = view
  if (state.readOnly) return false
  if (!state.selection.main.empty) return indentMore(view)
  const unit = state.facet(indentUnit)
  if (unit === "\t") return insertTab(view)
  view.dispatch(state.replaceSelection(unit), { scrollIntoView: true, userEvent: "input" })
  return true
}
const keys: KeyBinding[] = [
  { key: "Tab", run: tab, shift: (view) => !view.state.readOnly && indentLess(view) },
  // With Find open Escape closes only Find; otherwise it is the window's.
  { key: "Escape", run: closeSearchPanel, scope: "editor search-panel", stopPropagation: true },
  ...[...closeBracketsKeymap, ...defaultKeymap, ...searchKeymap, ...historyKeymap].filter((k) => k.key !== "Escape"),
]

// A phone's keys for what its keyboard hides or lacks. A bracket or quote brings its partner and wraps what is selected, as a
// typed one does. With the cursor in a Find field every key acts there, never on the text behind it.
const findField = (view: EditorView) => view.dom.querySelector<HTMLInputElement>(".cm-panel .cm-textfield:focus")
const typed = (ch: string) => (view: EditorView) => {
  const field = findField(view)
  if (field) {
    document.execCommand("insertText", false, ch)
    // Find reads its fields on a key or a change, and this is neither.
    return field.dispatchEvent(new Event("change"))
  }
  view.dispatch(insertBracket(view.state, ch) ?? view.state.update(view.state.replaceSelection(ch), { scrollIntoView: true, userEvent: "input.type" }))
  view.focus()
  return true
}
const onText = (run: (view: EditorView) => boolean, inFind?: (field: HTMLInputElement) => void) => (view: EditorView) => {
  const field = findField(view)
  if (field) { inFind?.(field); return true }
  view.focus()
  return run(view)
}
/** Puts a Find field's own cursor where to says, from where it is. */
const caret = (to: (at: number, end: number) => number) => (field: HTMLInputElement) => {
  const at = Math.max(0, to(field.selectionStart ?? 0, field.value.length))
  field.setSelectionRange(at, at)
}
const otherField = (field: HTMLInputElement) =>
  field.closest(".cm-panel")?.querySelector<HTMLInputElement>(`.cm-textfield[name=${field.name === "search" ? "replace" : "search"}]`)?.focus()
const KEYS: { name: string; face: React.ReactNode; run: (view: EditorView) => boolean; hold?: boolean }[] = [
  { name: "Tab", face: "Tab", run: onText(tab, otherField) },
  ...([["(", "Bracket"], ["[", "Square bracket"], ["{", "Brace"], ['"', "Double quote"], ["'", "Quote"]] as const).map(([face, name]) => ({ name, face, run: typed(face) })),
  { name: "Left", face: "←", run: onText(cursorCharLeft, caret((at) => at - 1)), hold: true },
  { name: "Right", face: "→", run: onText(cursorCharRight, caret((at) => at + 1)), hold: true },
  { name: "Up", face: "↑", run: onText(cursorLineUp, caret(() => 0)), hold: true },
  { name: "Down", face: "↓", run: onText(cursorLineDown, caret((_, end) => end)), hold: true },
  { name: "Undo", face: <Undo2Icon />, run: onText(undo) },
  { name: "Find", face: <SearchIcon />, run: (view) => searchPanelOpen(view.state) ? closeSearchPanel(view) : openSearchPanel(view) },
]

/** Shown while a touch screen's keyboard is up (body.kbd, next.astro). An arrow repeats while it is held. */
function KeyRow({ editor }: { editor: React.RefObject<EditorView | null> }) {
  const timer = React.useRef(0), held = React.useRef(false)
  const stop = () => window.clearTimeout(timer.current)
  React.useEffect(() => stop, [])
  const press = (key: (typeof KEYS)[number]) => { if (editor.current) key.run(editor.current) }
  const repeat = (key: (typeof KEYS)[number], wait: number) => { timer.current = window.setTimeout(() => { held.current = true; press(key); repeat(key, 60) }, wait) }
  return (
    // A press that reached the page would take the focus, and with it the keyboard.
    <div role="toolbar" aria-label="Editing keys" data-slot="editor-keys" onMouseDown={(e) => e.preventDefault()} onContextMenu={(e) => e.preventDefault()}
      className="hidden touch-manipulation gap-1 px-1 pb-1 select-none [-webkit-touch-callout:none] pointer-coarse:[.kbd_&]:flex">
      {KEYS.map((key) => (
        <Button key={key.name} type="button" variant="secondary" tabIndex={-1} aria-label={key.name} className={"h-10 min-w-0 flex-1 px-0 text-base" + (key.name === "Tab" ? " grow-[1.4] text-xs" : " font-mono")}
          onPointerDown={() => { stop(); held.current = false; if (key.hold) repeat(key, 350) }} onPointerUp={stop} onPointerCancel={stop} onPointerLeave={stop}
          onClick={() => { stop(); if (!held.current) press(key); held.current = false }}>{key.face}</Button>
      ))}
    </div>
  )
}

export type Lines = { from: number; to: number; text: string }
/** The whole lines a selection touches; one that ends at a line's start does not touch that line. */
const linesOf = ({ doc, selection: { main } }: EditorState): Lines => {
  const first = doc.lineAt(main.from), end = doc.lineAt(main.to)
  const last = end.from === main.to && end.number > first.number ? doc.line(end.number - 1) : end
  return { from: first.number, to: last.number, text: doc.sliceString(first.from, last.to) }
}

/** The file's own indent: its first line in by a tab or 2, 4 or 8 spaces, else the language's usual one. */
const indentOf = (text: string, language: string) => {
  const first = /^(\t| {2}| {4}| {8})(?=\S)/m.exec(text)?.[1]
  return first ?? (language === "python" ? "    " : "  ")
}
// CodeMirror keeps text with \n line ends: a file written with \r\n all through gets them back in what onChange gives.
const lineEnd = (text: string) => /\r\n/.test(text) && !/(?<!\r)\n|\r(?!\n)/.test(text) ? "\r\n" : "\n"
const fromOutside = Annotation.define<boolean>()
const access = (readOnly: boolean): Extension =>
  readOnly ? [EditorState.readOnly.of(true), EditorView.editable.of(false), EditorView.contentAttributes.of({ tabindex: "0" })] : []

/** Changes only the part that differs, so the cursor stays where it was. */
function setText(view: EditorView, value: string) {
  const old = view.state.doc.toString(), next = value.replace(/\r\n?/g, "\n")
  if (old === next) return
  let from = 0, to = old.length, end = next.length
  while (from < to && from < end && old[from] === next[from]) from++
  while (to > from && end > from && old[to - 1] === next[end - 1]) { to--; end-- }
  view.dispatch({ changes: { from, to, insert: Text.of(next.slice(from, end).split("\n")) }, annotations: fromOutside.of(true) })
}

/**
 * One file's text. Give it the file's key, so another file starts a new editor. line: put the cursor on that line and show it,
 * then call onJumped. A touch screen does not get the focus with it: its keyboard would cover what the reader came for.
 * onPick: what reads the selected lines, null once nothing is selected. keysAt: where the phone's key row goes.
 */
export default function CodeEditor({ value, language, label, readOnly = false, line, onJumped, onChange, onPick, keysAt }: {
  value: string; language: string; label: string; readOnly?: boolean; line?: number; onJumped?: () => void; onChange: (text: string) => void
  onPick?: (lines: (() => Lines) | null) => void; keysAt?: HTMLElement | null
}) {
  const box = React.useRef<HTMLDivElement>(null), editor = React.useRef<EditorView | null>(null)
  const text = React.useRef({ value, eol: lineEnd(value) }), change = React.useRef(onChange), pick = React.useRef(onPick)
  const [lock] = React.useState(() => new Compartment())
  change.current = onChange; pick.current = onPick
  React.useLayoutEffect(() => {
    const grammar = new Compartment(), prose = language === "markdown"
    const view = editor.current = new EditorView({
      parent: box.current!,
      state: EditorState.create({
        doc: text.current.value,
        extensions: [
          // No drawSelection: a phone draws its own cursor, selection and drag handles.
          lineNumbers(), highlightActiveLine(), highlightActiveLineGutter(), highlightSpecialChars(), history(), EditorView.lineWrapping,
          indentOnInput(), bracketMatching(), closeBrackets(), highlightSelectionMatches(), search({ top: true }),
          syntaxHighlighting(tagHighlighter(colourRules(tags))), indentUnit.of(indentOf(text.current.value, language)), theme, keymap.of(keys),
          grammar.of([]), lock.of(access(readOnly)),
          // Spelling, autocorrect and capitals help prose and break code.
          EditorView.contentAttributes.of({
            "data-slot": "file-text", "aria-label": label, spellcheck: String(prose), autocorrect: prose ? "on" : "off", autocapitalize: prose ? "sentences" : "off",
          }),
          EditorView.updateListener.of((u) => {
            if (u.selectionSet || u.docChanged) pick.current?.(u.state.selection.main.empty ? null : () => linesOf(u.state))
            if (!u.docChanged || u.transactions.some((t) => t.annotation(fromOutside))) return
            text.current.value = u.state.doc.sliceString(0, undefined, text.current.eol)
            change.current(text.current.value)
          }),
        ],
      }),
    })
    // Go to line closes on Escape but lets the key through, and the window would close with it.
    box.current!.addEventListener("keydown", (e) => { if (e.key === "Escape" && (e.target as Element).closest(".cm-dialog")) e.stopPropagation() })
    // A language that does not load leaves the text plain.
    if (Object.hasOwn(LANGUAGES, language)) LANGUAGES[language]().then((l) => { if (editor.current === view) view.dispatch({ effects: grammar.reconfigure(l) }) }, () => {})
    // The keyboard opening makes the text shorter: the line being typed stays in sight, if it was.
    let height = 0
    const shorter = new ResizeObserver(() => {
      const now = view.scrollDOM.clientHeight
      if (now < height && view.hasFocus) {
        const { head } = view.state.selection.main, line = view.lineBlockAt(head), top = view.scrollDOM.scrollTop - view.documentPadding.top
        if (line.bottom > top && line.top < top + height) view.dispatch({ effects: EditorView.scrollIntoView(head) })
      }
      height = now
    })
    shorter.observe(view.scrollDOM)
    return () => { shorter.disconnect(); editor.current = null; view.destroy(); pick.current?.(null) }
  }, [language, label, lock])
  React.useLayoutEffect(() => { editor.current?.dispatch({ effects: lock.reconfigure(access(readOnly)) }) }, [readOnly, lock])
  // The text changed under the editor: the version on disk loaded over it, or a save that wrote other text than it was sent.
  React.useLayoutEffect(() => {
    if (value === text.current.value || !editor.current) return
    text.current = { value, eol: lineEnd(value) }
    setText(editor.current, value)
  }, [value])
  React.useEffect(() => {
    const view = editor.current
    if (!line || !view) return
    const at = view.state.doc.line(Math.min(line, view.state.doc.lines)).from
    view.dispatch({ selection: { anchor: at }, effects: EditorView.scrollIntoView(at, { y: "start", yMargin: 2 * view.defaultLineHeight }) })
    if (!matchMedia("(pointer: coarse)").matches) view.focus()
    onJumped?.()
  }, [line])
  return (
    <>
      <div ref={box} data-slot="code-editor" className="flex min-w-0 flex-1 text-xs/5 max-md:text-sm/normal pointer-coarse:text-sm/normal" />
      {!readOnly && keysAt && createPortal(<KeyRow editor={editor} />, keysAt)}
    </>
  )
}
