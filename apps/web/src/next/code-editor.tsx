// The text editor a file opens in (CodeMirror 6), the same on the phone and the desktop: colours while typing, line numbers,
// wrapped lines, brackets, indent, undo, find and replace. Loaded when a file opens; each language is its own chunk.
import * as React from "react"
import { closeBrackets, closeBracketsKeymap } from "@codemirror/autocomplete"
import { defaultKeymap, history, historyKeymap, indentLess, indentMore, insertTab } from "@codemirror/commands"
import { StreamLanguage, bracketMatching, indentOnInput, indentUnit, syntaxHighlighting } from "@codemirror/language"
import { closeSearchPanel, highlightSelectionMatches, search, searchKeymap } from "@codemirror/search"
import { Annotation, Compartment, EditorState, Text, type Extension } from "@codemirror/state"
import { EditorView, highlightActiveLine, highlightActiveLineGutter, highlightSpecialChars, keymap, lineNumbers, type KeyBinding } from "@codemirror/view"
import { tagHighlighter, tags } from "@lezer/highlight"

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
  "@media (width < 40rem)": { ".cm-panel.cm-search [name=select], .cm-panel.cm-search label:has([name=re])": { display: "none" } },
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
 */
export default function CodeEditor({ value, language, label, readOnly = false, line, onJumped, onChange }: {
  value: string; language: string; label: string; readOnly?: boolean; line?: number; onJumped?: () => void; onChange: (text: string) => void
}) {
  const box = React.useRef<HTMLDivElement>(null), editor = React.useRef<EditorView | null>(null)
  const text = React.useRef({ value, eol: lineEnd(value) }), change = React.useRef(onChange)
  const [lock] = React.useState(() => new Compartment())
  change.current = onChange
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
    return () => { editor.current = null; view.destroy() }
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
  return <div ref={box} data-slot="code-editor" className="flex min-w-0 flex-1 text-xs/5 max-md:text-sm/normal pointer-coarse:text-sm/normal" />
}
