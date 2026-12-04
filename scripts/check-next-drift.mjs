import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
// In Vite's resolve order, so an extensionless import reads the file the build loads.
const EXTS = ['.mjs', '.js', '.ts', '.jsx', '.tsx'];
const SCANNED = [...EXTS, '.astro'];
const RAW = new Set(['button', 'dialog', 'input', 'select', 'textarea']);
const OVERLAY_ROLES = new Set(['menu', 'menuitem', 'listbox', 'tooltip', 'dialog', 'alertdialog']);

// The parsed source, not its lines: a tag or attribute split over lines, after a string with two slashes, or passed as a
// spread object reads as it runs; text that only looks like markup (a string, a comment) is not markup.
function scan(file, source) {
  if (file.endsWith('.astro')) {
    // A bundled <script> is a module the page loads: read it as TS on its own lines. Astro bundles one with no
    // attributes (or only type="module"); any other attribute leaves it inline. One inside an HTML comment is not code.
    const out = scan(file + '.tsx', astro(source)), live = source.replace(/<!--[\s\S]*?-->/g, (c) => c.replace(/[^\n]/g, ' '));
    for (const m of live.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script>/gi)) {
      if (m[1].trim() && !/^type\s*=\s*["']module["']$/i.test(m[1].trim())) continue;
      const at = m.index + m[0].indexOf('>') + 1, s2 = scan(file + '.ts', source.slice(0, at).replace(/[^\n]/g, '') + m[2]);
      out.findings.push(...s2.findings); out.imports.push(...s2.imports);
    }
    return out;
  }
  const kind = /\.(tsx|jsx|astro)$/.test(file) ? ts.ScriptKind.TSX : file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const findings = [], imports = [];
  const add = (node, rule) => {
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    findings.push({ line: line + 1, rule, snippet: node.getText(sf).replace(/\s+/g, ' ').slice(0, 100) });
  };
  const str = (n) => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text
    : n && ts.isJsxExpression(n) ? str(n.expression) : n && ts.isParenthesizedExpression(n) ? str(n.expression) : undefined;
  const attr = (node, name, value) => {
    if (name === 'role' && OVERLAY_ROLES.has(value)) add(node, 'hand-rolled-overlay-role');
    else if (name === 'popover') add(node, 'hand-rolled-popover');
    else if (name === 'aria-haspopup') add(node, 'hand-rolled-haspopup');
  };
  const props = (o) => {
    if (o && ts.isIdentifier(o)) o = bound(o, o.text);
    if (o && ts.isObjectLiteralExpression(o)) for (const p of o.properties) if (ts.isPropertyAssignment(p)) attr(p, str(p.name) ?? p.name.getText(sf), str(p.initializer));
  };
  const tag = (node, name) => { if (RAW.has(name)) add(node, `raw-${name}`); };
  // What a name is bound to where it is used: the nearest enclosing block, function or file that declares it (a
  // parameter or a binding pattern shadows it with something unknown). Only a const/let/var initializer is read.
  const binds = (n, name) => ts.isIdentifier(n) ? n.text === name
    : (ts.isObjectBindingPattern(n) || ts.isArrayBindingPattern(n)) && n.elements.some((e) => !ts.isOmittedExpression(e) && binds(e.name, name));
  const bound = (at, name) => {
    for (let p = at.parent; p; p = p.parent) {
      if (ts.isFunctionLike(p) && p.parameters?.some((q) => binds(q.name, name))) return undefined;
      const stmts = ts.isBlock(p) || ts.isSourceFile(p) || ts.isModuleBlock(p) || ts.isCaseClause(p) || ts.isDefaultClause(p) ? p.statements : [];
      for (const st of stmts) {
        if (ts.isVariableStatement(st)) { const d = st.declarationList.declarations.find((x) => binds(x.name, name)); if (d) return ts.isIdentifier(d.name) ? d.initializer : undefined; }
        if ((ts.isFunctionDeclaration(st) || ts.isClassDeclaration(st)) && st.name?.text === name) return undefined;
        const c = ts.isImportDeclaration(st) && st.importClause;
        if (c && (c.name?.text === name || (c.namedBindings && (ts.isNamespaceImport(c.namedBindings) ? c.namedBindings.name.text === name : c.namedBindings.elements.some((e) => e.name.text === name))))) return undefined;
      }
    }
    return undefined;
  };
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const t = node.tagName;
      // A capitalised tag held in a constant (const T = 'button'; <T />) is the tag it holds; a lowercase tag is always
      // the element it names.
      const name = ts.isIdentifier(t) ? (/^[A-Z]/.test(t.text) ? str(bound(node, t.text)) ?? t.text : t.text) : ts.isPropertyAccessExpression(t) ? t.name.text : undefined;
      if (name) tag(node, name);
      for (const a of node.attributes.properties) {
        if (ts.isJsxAttribute(a)) attr(a, a.name.getText(sf), str(a.initializer));
        else if (ts.isJsxSpreadAttribute(a)) props(a.expression);
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(sf);
      if (/^(?:React\.)?createElement$|^_?jsx(?:s|DEV)?$/.test(callee)) { // React's, not document.createElement
        const n = str(node.arguments[0]); if (n) tag(node, n);
        props(node.arguments[1]);
      }
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && str(node.arguments[0])) imports.push(str(node.arguments[0]));
    } else if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && str(node.moduleSpecifier) && !typeOnly(node)) {
      imports.push(str(node.moduleSpecifier));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { findings, imports };
}

// `import type` / `export type` is gone at run time. An inline `{ type T }` is not: under verbatimModuleSyntax the
// import stays and loads the module.
function typeOnly(node) {
  return ts.isExportDeclaration(node) ? node.isTypeOnly : !!node.importClause?.isTypeOnly;
}

// An .astro file as TSX, line for line: its frontmatter as code, then its markup as one fragment, with the doctype,
// HTML comments and style/script bodies blanked (they are not markup the rules read).
function astro(source) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  const blank = (t) => t.replace(/[^\n]/g, ' ');
  const markup = (m ? source.slice(m[0].length) : source)
    .replace(/<!--[\s\S]*?-->|<!doctype[^>]*>/gi, blank)
    .replace(/(<(style|script)\b[^>]*>)([\s\S]*?)(<\/\2>)/gi, (_, open, _t, body, close) => open + blank(body) + close);
  return (m ? `//\n${m[1]}\n;<>\n` : ';<>') + markup + '\n</>';
}

async function isFile(p) { try { return (await stat(p)).isFile(); } catch { return false; } }

// A local import (relative or the '@/' alias for apps/web/src) to the file it loads; an import by package name is not
// followed (ponytail: a workspace package /next imports by name would need the build's resolver).
async function resolveImport(from, spec, src) {
  const base = spec.startsWith('@/') ? path.join(src, spec.slice(2)) : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const p of [base, ...SCANNED.map((e) => base + e), ...SCANNED.map((e) => path.join(base, 'index' + e))]) if (await isFile(p)) return p;
  return null;
}

async function walk(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full));
    else if (entry.isFile() && SCANNED.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
}

// Every module /next loads from this repo is checked, wherever it lives (the page itself and .astro components too):
// moving a raw control out of src/next does not hide it. A components/ui file is exempt only when the pin manifest lists it (check-component-pins.mjs checks its hash).
export async function checkNextDrift(directory = root) {
  const src = path.resolve(directory, 'apps/web/src');
  const uiDir = path.join(src, 'components/ui') + path.sep;
  let pinned = new Set();
  try { pinned = new Set(JSON.parse(await readFile(path.join(directory, 'solid-glass-source.json'), 'utf8')).files.map((f) => path.resolve(directory, f.path))); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  const findings = [], seen = new Set();
  const page = path.join(src, 'pages/next.astro');
  const queue = [...await isFile(page) ? [page] : [], ...await walk(path.join(src, 'next'))];
  const repo = path.resolve(directory) + path.sep, deps = path.sep + 'node_modules' + path.sep;
  while (queue.length) {
    const file = path.resolve(queue.shift());
    if (seen.has(file)) continue;
    seen.add(file);
    const rel = path.relative(directory, file);
    if (!SCANNED.includes(path.extname(file))) continue;
    const ui = file.startsWith(uiDir);
    if (ui && !pinned.has(file)) findings.push({ file: rel, line: 1, rule: 'unpinned-ui', snippet: 'a components/ui file /next loads must be listed in solid-glass-source.json' });
    const { findings: found, imports } = scan(file, await readFile(file, 'utf8'));
    // A components/ui file draws its own controls; what it loads is still /next's.
    if (!ui) for (const f of found) findings.push({ file: rel, ...f });
    for (const spec of imports) { const r = await resolveImport(file, spec, src); if (r && r.startsWith(repo) && !r.includes(deps)) queue.push(r); }
  }
  return findings;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const findings = await checkNextDrift(root);
  if (findings.length) {
    for (const f of findings) {
      console.error(`next-drift: ${f.file}:${f.line} [${f.rule}] ${f.snippet}`);
    }
    process.exit(1);
  }
  console.log('PASS next-drift: no raw controls or hand-rolled overlays in what /next loads, outside pinned components/ui');
}
