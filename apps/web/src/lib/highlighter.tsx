import * as React from "react"
import {
  createCssVariablesTheme,
  createHighlighterCore,
  type GrammarState,
  type HighlighterCore,
} from "shiki/core"
import { createJavaScriptRegexEngine } from "shiki/engine/javascript"

import { codeLanguage } from "@/lib/code-languages"

// Add the languages you need. Each one loads the first time it is used.
const languages = {
  bash: () => import("shiki/langs/shellscript.mjs"),
  css: () => import("shiki/langs/css.mjs"),
  diff: () => import("shiki/langs/diff.mjs"),
  go: () => import("shiki/langs/go.mjs"),
  html: () => import("shiki/langs/html.mjs"),
  javascript: () => import("shiki/langs/javascript.mjs"),
  json: () => import("shiki/langs/json.mjs"),
  jsx: () => import("shiki/langs/jsx.mjs"),
  markdown: () => import("shiki/langs/markdown.mjs"),
  python: () => import("shiki/langs/python.mjs"),
  rust: () => import("shiki/langs/rust.mjs"),
  sql: () => import("shiki/langs/sql.mjs"),
  tsx: () => import("shiki/langs/tsx.mjs"),
  typescript: () => import("shiki/langs/typescript.mjs"),
  yaml: () => import("shiki/langs/yaml.mjs"),
}

// Shiki's css-variables theme puts several kinds of word in one colour. These rules give each meaning one colour, as the
// editor does (code-colours.mjs): plain names and keys stay text, symbols are punctuation, self is a keyword.
const rule = (colour: string, ...scope: string[]) => ({ scope, settings: { foreground: `var(--shiki-${colour})` } })
const base = createCssVariablesTheme({ name: "p9" })
const theme = {
  ...base,
  tokenColors: [
    ...(base.tokenColors ?? []),
    rule("foreground", "meta.function-call.arguments", "variable.other.object", "variable.other.class", "variable.other.constant",
      "support.type.property-name", "support.type.property-name.json", "support.type.vendored.property-name", "entity.name.tag.yaml",
      "entity.other.attribute-name.js", "entity.other.attribute-name.tsx", "entity.other.attribute-name.html"),
    rule("token-function", "support.type", "support.class", "entity.name.tag"),
    rule("token-constant", "keyword.other.unit"),
    rule("token-keyword", "variable.language", "variable.language.this"),
    rule("token-punctuation", "keyword.operator", "punctuation.separator.key-value", "punctuation.definition.tag",
      "punctuation.section", "punctuation.terminator", "punctuation.accessor", "meta.brace"),
    rule("token-keyword", "keyword.operator.new", "keyword.operator.expression", "keyword.operator.logical.python",
      "keyword.operator.logical.and", "keyword.operator.logical.not", "keyword.operator.logical.only", "keyword.operator.logical.feature",
      "keyword.operator.type.asserts",
      "keyword.operator.type.modifier"),
  ],
}

let highlighter: Promise<HighlighterCore> | undefined

function getHighlighter() {
  highlighter ??= createHighlighterCore({
    // P9: one theme of CSS variables, so the colours are the look's own (next.css --shiki-*), never a second palette.
    themes: [theme],
    langs: [],
    engine: createJavaScriptRegexEngine({ forgiving: true }),
  })

  return highlighter
}

function getLanguage(language: string) {
  const name = codeLanguage(language)
  return name === "ansi" ? name : name in languages ? (name as keyof typeof languages) : null
}

// Loads a language and returns a highlighter for it, or null for a language
// that is not listed.
export async function loadHighlighter(language: string) {
  const lang = getLanguage(language)

  if (!lang) {
    return null
  }

  const shiki = await getHighlighter()

  if (lang !== "ansi" && !shiki.getLoadedLanguages().includes(lang)) {
    await shiki.loadLanguage(languages[lang])
  }

  return {
    // Returns one React node per line, and the grammar state after the last
    // line. Pass that state back to continue where the code left off.
    highlight(code: string, state?: GrammarState) {
      const tokenize = (text: string) =>
        shiki.codeToTokens(text, {
          lang,
          theme: "p9",
          grammarState: state,
        }).tokens

      // P9: ANSI is tokenized whole, so a colour opened on one line carries to the next (a block is
      // coloured only once its fence closes, so it never streams in pieces).
      const tokens = tokenize(code)

      return {
        lines: tokens.map((line) =>
          line.map((token, index) => (
            <span
              key={index}
              style={{
                color: token.color,
                fontStyle: token.fontStyle && token.fontStyle & 1 ? "italic" : undefined,
                fontWeight: token.fontStyle && token.fontStyle & 2 ? 700 : undefined,
              }}
            >
              {token.content}
            </span>
          ))
        ),
        state: shiki.getLastGrammarState(tokens),
      }
    },
  }
}

// Returns one React node per line, or null for a language that is not listed.
export async function highlightCode(code: string, language: string) {
  const highlighter = await loadHighlighter(language)

  return highlighter ? highlighter.highlight(code).lines : null
}
