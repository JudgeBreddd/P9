// The languages a code block offers, in the picker's order. Kept apart from lib/highlighter.tsx so the picker never
// loads Shiki; "text" and any name not listed draw plain.
export const codeLanguages = [
  ["text", "Plain text"], ["ansi", "Terminal (ANSI)"], ["bash", "Bash"], ["css", "CSS"], ["diff", "Diff"],
  ["go", "Go"], ["html", "HTML"], ["javascript", "JavaScript"], ["json", "JSON"], ["jsx", "JSX"], ["markdown", "Markdown"],
  ["python", "Python"], ["rust", "Rust"], ["sql", "SQL"], ["tsx", "TSX"], ["typescript", "TypeScript"],
  ["yaml", "YAML"],
] as const

const aliases: Record<string, string> = {
  js: "javascript", mjs: "javascript", cjs: "javascript", md: "markdown", py: "python", sh: "bash", shell: "bash",
  shellscript: "bash", zsh: "bash", console: "bash", ts: "typescript", mts: "typescript", cts: "typescript",
  yml: "yaml", golang: "go", rs: "rust", jsonc: "json", patch: "diff", txt: "text", plaintext: "text",
}

/** A fence's language as one of codeLanguages' keys, or "text". */
export function codeLanguage(name: string | undefined) {
  const n = (name || "").toLowerCase().match(/^\S*/)![0]
  const key = aliases[n] ?? n
  return codeLanguages.some(([k]) => k === key) ? key : "text"
}
