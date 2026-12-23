// The language logos in a code block's header (simple-icons, CC0): one path each, drawn in the header's muted colour,
// never a brand's. Keys are codeLanguages' keys; a language with none shows its name alone. Loaded with the first code
// block shown (components/ui/code-view.tsx), never with the app.
import { siCss, siGnubash, siGo, siHtml5, siJavascript, siJson, siMarkdown, siPython, siReact, siRust, siTypescript, siYaml } from "simple-icons"

export const codeLogos: Record<string, string> = {
  bash: siGnubash.path, css: siCss.path, go: siGo.path, html: siHtml5.path, javascript: siJavascript.path, json: siJson.path,
  jsx: siReact.path, markdown: siMarkdown.path, python: siPython.path, rust: siRust.path, tsx: siReact.path,
  typescript: siTypescript.path, yaml: siYaml.path,
}
