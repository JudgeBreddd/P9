import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
// In Vite's resolve order, so an extensionless import reads the file the build loads.
const EXTS = ['.mjs', '.js', '.ts', '.jsx', '.tsx'];
const SCANNED = [...EXTS, '.astro'];
const RAW = new Set(['button', 'dialog', 'input', 'select', 'textarea']);
const ATTRS = new Set(['role', 'popover', 'aria-haspopup']); // the attributes the rules read
const OVERLAY_ROLES =new Set(['menu', 'menuitem', 'listbox', 'tooltip', 'dialog', 'alertdialog']);

// The parsed source, not its lines: a tag or attribute split over lines, after a string with two slashes, or passed as a
// spread object reads as it runs; text that only looks like markup (a string, a comment) is not markup.
function scan(file, source) {
  if (file.endsWith('.astro')) {
    // A bundled <script> is a module the page loads. The markup's own parse finds the tags (not a string or comment that
    // looks like one). Astro bundles a script whose only attributes are src and type="module"; any other leaves it
    // inline. Its src is imported; its body is read as TS, everything before it blanked so it keeps the page's lines and
    // columns. astro() keeps every offset after its prefix, so a parse offset less the prefix is a page offset.
    const { text, shift } = astro(source), out = scan(file + '.tsx', text);
    for (const { attrs, from, to } of out.scripts) {
      if (Object.entries(attrs).some(([k, v]) => k !== 'src' && !(k === 'type' && v === 'module'))) continue;
      if (attrs.src) { out.imports.push(attrs.src); continue; }
      const s2 = scan(file + '.ts', blank(source.slice(0, from - shift)) + source.slice(from - shift, to - shift));
      out.findings.push(...s2.findings); out.imports.push(...s2.imports);
    }
    return out;
  }
  const kind = /\.(tsx|jsx|astro)$/.test(file) ? ts.ScriptKind.TSX : file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const findings = [], imports = [], scripts = [];
  // What a name holds where it is used, by TypeScript's own scope lookup: a const, or a let/var whose every later write
  // is that same string, read through `as`, `satisfies` and parentheses. A parameter, import, loop or catch binding holds
  // something unknown.
  const host = { getSourceFile: (n) => (n === file ? sf : undefined), fileExists: (n) => n === file, readFile: () => undefined, writeFile() {},
    getDefaultLibFileName: () => 'lib.d.ts', useCaseSensitiveFileNames: () => true, getCanonicalFileName: (f) => f, getCurrentDirectory: () => '', getNewLine: () => '\n' };
  const checker = ts.createProgram([file], { noLib: true, noResolve: true, allowJs: true, jsx: ts.JsxEmit.Preserve }, host).getTypeChecker();
  // `{ x }` names the variable x, not the property.
  const decl = (id) => (ts.isShorthandPropertyAssignment(id.parent) && id.parent.name === id
    ? checker.getShorthandAssignmentValueSymbol(id.parent) : checker.getSymbolAtLocation(id))?.valueDeclaration;
  const unwrap = (e) => {
    while (e && (ts.isAsExpression(e) || ts.isSatisfiesExpression(e) || ts.isParenthesizedExpression(e) || ts.isTypeAssertionExpression(e)
      || ts.isNonNullExpression(e) || ts.isJsxExpression(e))) e = e.expression;
    return e;
  };
  const lit = (n) => n && (ts.isStringLiteral(n) || ts.isNoSubstitutionTemplateLiteral(n)) ? n.text : undefined;
  // Every write to a variable after its declaration: the value of a plain `name = value`, null for any other write (a
  // compound operator, ++, a destructuring, a loop target, or a write to one of its properties).
  const written = new Map();
  const target = (t, value) => {
    t = unwrap(t);
    if (!t) return;
    if (ts.isIdentifier(t)) { const d = decl(t); if (d) written.set(d, [...written.get(d) ?? [], value]); }
    else if (ts.isPropertyAccessExpression(t) || ts.isElementAccessExpression(t)) {
      // Only a write to an attribute the rules read, or by a computed key, changes what the object spreads; a deeper path
      // (o.s.role) changes a nested object, not o's own attributes.
      const key = ts.isPropertyAccessExpression(t) ? t.name.text : lit(unwrap(t.argumentExpression));
      if (key === undefined || ATTRS.has(key)) target(t.expression, null);
    }
    else if (ts.isArrayLiteralExpression(t)) for (const e of t.elements) target(ts.isSpreadElement(e) ? e.expression : e, null);
    else if (ts.isObjectLiteralExpression(t)) for (const p of t.properties) {
      target(ts.isShorthandPropertyAssignment(p) ? p.name : ts.isPropertyAssignment(p) ? p.initializer : ts.isSpreadAssignment(p) ? p.expression : undefined, null);
    } else if (ts.isBinaryExpression(t) && t.operatorToken.kind === ts.SyntaxKind.EqualsToken) target(t.left, null); // a default in a destructuring
  };
  const writes = (n) => {
    const op = ts.isBinaryExpression(n) ? n.operatorToken.kind : undefined;
    if (op >= ts.SyntaxKind.FirstAssignment && op <= ts.SyntaxKind.LastAssignment) target(n.left, op === ts.SyntaxKind.EqualsToken ? n.right : null);
    else if ((ts.isPrefixUnaryExpression(n) || ts.isPostfixUnaryExpression(n)) && [ts.SyntaxKind.PlusPlusToken, ts.SyntaxKind.MinusMinusToken].includes(n.operator)) target(n.operand, null);
    else if (ts.isDeleteExpression(n)) target(n.expression, null);
    else if (ts.isVariableDeclaration(n) && n.initializer && ts.isIdentifier(n.name) && decl(n.name) !== n) target(n.name, n.initializer); // var redeclared
    else if ((ts.isForOfStatement(n) || ts.isForInStatement(n)) && !ts.isVariableDeclarationList(n.initializer)) target(n.initializer, null);
    ts.forEachChild(n, writes);
  };
  writes(sf);
  const bound = (id) => {
    const d = decl(id);
    if (!d || !ts.isVariableDeclaration(d) || !ts.isIdentifier(d.name)) return undefined;
    const e = unwrap(d.initializer), v = lit(e);
    return (written.get(d) ?? []).every((w) => v !== undefined && lit(unwrap(w)) === v) ? e : undefined;
  };
  const reported = new Set(); // one finding per node and rule, however many spreads reach it
  const add = (node, rule) => {
    const at = `${node.getStart(sf)}:${rule}`;
    if (reported.has(at)) return;
    reported.add(at);
    const { line } = sf.getLineAndCharacterOfPosition(node.getStart(sf));
    findings.push({ line: line + 1, rule, snippet: node.getText(sf).replace(/\s+/g, ' ').slice(0, 100) });
  };
  // A string, or a name bound to one.
  const str = (n) => { n = unwrap(n); return lit(n) ?? (n && ts.isIdentifier(n) ? lit(bound(n)) : undefined); };
  const attr = (node, name, value) => {
    if (name === 'role' && OVERLAY_ROLES.has(value)) add(node, 'hand-rolled-overlay-role');
    else if (name === 'popover') add(node, 'hand-rolled-popover');
    else if (name === 'aria-haspopup') add(node, 'hand-rolled-haspopup');
  };
  // An object literal's attributes, or a name bound to one; a spread inside it is read too (a few levels deep, so a
  // spread of itself ends).
  const props = (o, depth = 0) => {
    o = unwrap(o);
    if (o && ts.isIdentifier(o)) o = bound(o);
    if (!o || !ts.isObjectLiteralExpression(o) || depth > 4) return;
    for (const p of o.properties) {
      if (ts.isPropertyAssignment(p)) attr(p, lit(p.name) ?? p.name.getText(sf), str(p.initializer));
      else if (ts.isShorthandPropertyAssignment(p)) attr(p, p.name.text, str(p.name));
      else if (ts.isSpreadAssignment(p)) props(p.expression, depth + 1);
    }
  };
  const tag = (node, name) => { if (RAW.has(name)) add(node, `raw-${name}`); };
  const visit = (node) => {
    const el = ts.isJsxElement(node) ? node.openingElement : ts.isJsxSelfClosingElement(node) ? node : undefined;
    if (el?.tagName.getText(sf) === 'script') {
      const attrs = {}, end = ts.isJsxElement(node) ? node.closingElement.getStart(sf) : el.end;
      for (const a of el.attributes.properties) attrs[ts.isJsxAttribute(a) ? a.name.getText(sf) : '...'] = ts.isJsxAttribute(a) ? str(a.initializer) ?? true : true;
      scripts.push({ attrs, from: el.end, to: end });
    }
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const t = node.tagName;
      // A capitalised tag held in a constant (const T = 'button'; <T />) is the tag it holds; a lowercase tag is always
      // the element it names.
      const name = ts.isIdentifier(t) ? (/^[A-Z]/.test(t.text) ? str(bound(t)) ?? t.text : t.text) : ts.isPropertyAccessExpression(t) ? t.name.text : undefined;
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
  return { findings, imports, scripts };
}

// `import type` / `export type` is gone at run time. An inline `{ type T }` is not: under verbatimModuleSyntax the
// import stays and loads the module.
function typeOnly(node) {
  return ts.isExportDeclaration(node) ? node.isTypeOnly : !!node.importClause?.isTypeOnly;
}

const blank = (t) => t.replace(/[^\r\n]/g, ' ');

// An .astro file as TSX, offset for offset after a prefix of `shift` characters: its frontmatter as code, then its
// markup as one fragment, with the doctype, HTML comments and style/script bodies blanked (they are not markup the rules
// read). One pass, so whichever starts first wins: a `<!--` inside a script is script, a `<script>` inside a comment is
// comment. An opening tag reads quoted attribute values whole, and a self-closing `<script … />` has no body.
function astro(source) {
  const m = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(source);
  const markup = (m ? source.slice(m[0].length) : source).replace(
    /<!--[\s\S]*?-->|<!doctype[^>]*>|(<(style|script)\b(?:[^>"']|"[^"]*"|'[^']*')*?(?<!\/)>)([\s\S]*?)(<\/\2\s*>)/gi,
    (all, open, _t, body, close) => (open ? open + blank(body) + close : blank(all)));
  // The fences become `// ` and `;<>`, the same lengths, so the frontmatter adds no shift.
  const head = m ? m[0].replace(/^---/, '// ').replace(/---(\r?\n?)$/, ';<>$1') : ';<>';
  return { text: head + markup + '\n</>', shift: m ? 0 : 3 };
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
