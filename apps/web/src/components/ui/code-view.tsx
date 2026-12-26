import * as React from "react"
import { flushSync } from "react-dom"
import { ChevronDown, Database, WrapText } from "lucide-react"

import { Button } from "@/components/ui/button"
import { CodeBlock, CodeBlockActions, CodeBlockTitle, CodeBlockContent, CodeBlockCopyButton, CodeBlockFooter, CodeBlockHeader, CodeBlockLine } from "@/components/ui/code-block"
import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu"
import { useHighlightedCode } from "@/hooks/use-highlighted-code"
import { codeLanguage, codeLanguages } from "@/lib/code-languages"

// A block that takes more rows than this starts folded to this many, with Show more. One number for both, so a block that
// is still streaming in grows to the fold and stops there.
const FOLD = 16

/** Copies the drawn lines with each colour written in, so a paste into rich text keeps the highlighting. */
const richCopy = (pre: HTMLElement | null) => {
  if (!pre) return ""
  const copy = pre.cloneNode(true) as HTMLElement
  const from = pre.querySelectorAll<HTMLElement>("span[style]"), to = copy.querySelectorAll<HTMLElement>("span[style]")
  from.forEach((s, i) => { to[i].style.color = getComputedStyle(s).color })
  return `<pre style="font-family: ui-monospace, monospace; white-space: pre">${copy.querySelector("code")?.innerHTML ?? ""}</pre>`
}

/** The language's logo. SQL is no brand's, so it gets a database. */
function CodeLogo({ lang }: { lang: string }) {
  const [logos, setLogos] = React.useState<Record<string, string> | null>(null)
  React.useEffect(() => {
    let current = true
    import("@/lib/code-logos").then((m) => { if (current) setLogos(m.codeLogos) }).catch(() => {})
    return () => { current = false }
  }, [])
  if (lang === "sql") return <Database data-slot="code-logo" />
  const path = logos?.[lang]
  return path ? <svg data-slot="code-logo" data-lang={lang} aria-hidden viewBox="0 0 24 24" fill="currentColor"><path d={path} /></svg> : null
}

/**
 * A block of code (MIGRATION-PLAN Phase 8): the shadcn Code Block with the language picked from a preset list, a wrap
 * toggle, Copy that keeps the colours, and Show more on a long one. closed=false (a fence still streaming in) draws
 * it plain, so it is highlighted once, when it is whole. Highlighting loads Shiki with the first block shown.
 */
export function CodeView({ code, language, closed = true, title, size, tone, fold = true, className }: {
  code: string
  /** A name before the language, as a tool step's Input or Output. */
  title?: string
  language?: string
  closed?: boolean
  size?: "default" | "sm"
  tone?: "error"
  fold?: boolean
  className?: string
}) {
  const [picked, setPicked] = React.useState<string | null>(null)
  const lang = picked ?? codeLanguage(language)
  const [wrap, setWrap] = React.useState(true)
  const [open, setOpen] = React.useState(false)
  const lines = useHighlightedCode(code, closed ? lang : "text")
  const pre = React.useRef<HTMLPreElement>(null)
  const id = React.useId()
  // More lines than FOLD always fold. Fewer may still wrap to more rows, which only the drawn block tells: tall, null until
  // it is measured. The first draw has to be right already, since the thread places its scroll by it: until then a block is
  // held to the fold's height, and one line this long counts as tall.
  const [tall, setTall] = React.useState<boolean | null>(null)
  const folds = fold && (lines.length > FOLD || (tall ?? code.length > 1500))
  const folded = fold && !open && (folds || tall === null)
  // The <code> keeps its full height inside a folded block, so this reads the same open or folded. Both run before the
  // paint: new text (the effect) and a new width (the observer) never show unfolded.
  React.useLayoutEffect(() => {
    const el = fold ? pre.current?.querySelector("code") : null
    if (!el) return
    const count = () => {
      if (el.offsetHeight) setTall(el.offsetHeight > FOLD * parseFloat(getComputedStyle(el).lineHeight) + 1) // 0: not on screen
    }
    count()
    const seen = new ResizeObserver(() => flushSync(count))
    seen.observe(el)
    return () => seen.disconnect()
  }, [fold, lines, wrap])
  const label = codeLanguages.find(([k]) => k === lang)?.[1] ?? "Plain text"

  return (
    <CodeBlock size={size} variant={tone === "error" ? "destructive" : "default"} className={className}>
      <CodeBlockHeader data-no-quote>
        {title && <CodeBlockTitle>{title}</CodeBlockTitle>}
        <DropdownMenu>
          <DropdownMenuTrigger render={<Button variant="ghost" size="xs" className="-ms-1.5 text-muted-foreground" />} aria-label={`Language: ${label}`}>
            <CodeLogo lang={lang} />{label}<ChevronDown />
          </DropdownMenuTrigger>
          <DropdownMenuContent align="start">
            <DropdownMenuRadioGroup value={lang} onValueChange={(v) => setPicked(v as string)}>
              {codeLanguages.map(([k, name]) => <DropdownMenuRadioItem key={k} value={k} closeOnClick>{name}</DropdownMenuRadioItem>)}
            </DropdownMenuRadioGroup>
          </DropdownMenuContent>
        </DropdownMenu>
        <CodeBlockActions>
          <Button variant="ghost" size="icon-xs" aria-label="Wrap lines" title="Wrap lines" aria-pressed={wrap} onClick={() => setWrap(!wrap)} className="aria-pressed:bg-accent aria-pressed:text-foreground">
            <WrapText />
          </Button>
          <CodeBlockCopyButton value={code.replace(/\n$/, "")} html={() => richCopy(pre.current)} />
        </CodeBlockActions>
      </CodeBlockHeader>
      <CodeBlockContent ref={pre} id={id} wrap={wrap} className={folded ? "scroll-fade-y overflow-y-hidden" : undefined}
        style={folded ? { maxHeight: `calc(${FOLD}lh + 1.25rem)` } : undefined /* the rows and the padding of a block with no footer */}>
        {lines.map((line, i) => <CodeBlockLine key={i}>{line}</CodeBlockLine>)}
      </CodeBlockContent>
      {folds && (
        <CodeBlockFooter data-no-quote className="justify-center">
          <Button variant="ghost" size="xs" aria-expanded={open} aria-controls={id} onClick={() => setOpen(!open)}>
            <ChevronDown className="transition-transform in-aria-expanded:rotate-180" />
            {open ? "Show less" : "Show more"}
          </Button>
        </CodeBlockFooter>
      )}
    </CodeBlock>
  )
}
