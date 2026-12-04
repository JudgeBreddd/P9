import { readFile, readdir, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const root = fileURLToPath(new URL('../', import.meta.url));
const EXTS = ['.tsx', '.ts', '.jsx', '.js', '.mjs'];
const RAW = new Set(['button', 'dialog', 'input', 'select', 'textarea']);
const OVERLAY_ROLES = new Set(['menu', 'menuitem', 'listbox', 'tooltip', 'dialog', 'alertdialog']);

// The parsed source, not its lines: a tag or attribute split over lines, after a string with two slashes, or passed as a
// spread object reads as it runs; text that only looks like markup (a string, a comment) is not markup.
function scan(file, source) {
  const kind = /\.(tsx|jsx)$/.test(file) ? ts.ScriptKind.TSX : file.endsWith('.ts') ? ts.ScriptKind.TS : ts.ScriptKind.JSX;
  const sf = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true, kind);
  const findings = [], imports = [], aliases = new Map();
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
  const tag = (node, name) => { if (RAW.has(name)) add(node, `raw-${name}`); };
  // A capitalised tag held in a constant (const T = 'button'; <T />) is the tag it holds; a lowercase tag is always the
  // element it names, whatever a constant of that name holds.
  const collect = (node) => {
    if (ts.isVariableDeclaration(node) && ts.isIdentifier(node.name) && str(node.initializer) !== undefined) aliases.set(node.name.text, str(node.initializer));
    ts.forEachChild(node, collect);
  };
  collect(sf);
  const visit = (node) => {
    if (ts.isJsxOpeningElement(node) || ts.isJsxSelfClosingElement(node)) {
      const t = node.tagName;
      const name = ts.isIdentifier(t) ? (/^[A-Z]/.test(t.text) ? aliases.get(t.text) ?? t.text : t.text) : ts.isPropertyAccessExpression(t) ? t.name.text : undefined;
      if (name) tag(node, name);
      for (const a of node.attributes.properties) {
        if (ts.isJsxAttribute(a)) attr(a, a.name.getText(sf), str(a.initializer));
        else if (ts.isJsxSpreadAttribute(a) && ts.isObjectLiteralExpression(a.expression)) {
          for (const p of a.expression.properties) if (ts.isPropertyAssignment(p)) attr(p, str(p.name) ?? p.name.getText(sf), str(p.initializer));
        }
      }
    } else if (ts.isCallExpression(node)) {
      const callee = node.expression.getText(sf);
      if (/^(?:React\.)?createElement$|^_?jsx(?:s|DEV)?$/.test(callee)) // React's, not document.createElement
        { const n = str(node.arguments[0]); if (n) tag(node, n); }
      if (node.expression.kind === ts.SyntaxKind.ImportKeyword && str(node.arguments[0])) imports.push(str(node.arguments[0]));
    } else if ((ts.isImportDeclaration(node) || ts.isExportDeclaration(node)) && node.moduleSpecifier && str(node.moduleSpecifier)) {
      imports.push(str(node.moduleSpecifier));
    }
    ts.forEachChild(node, visit);
  };
  visit(sf);
  return { findings, imports };
}

async function isFile(p) { try { return (await stat(p)).isFile(); } catch { return false; } }

// A local import (relative or the '@/' alias for apps/web/src) to the file it loads; a package import is not followed.
async function resolveImport(from, spec, src) {
  const base = spec.startsWith('@/') ? path.join(src, spec.slice(2)) : spec.startsWith('.') ? path.resolve(path.dirname(from), spec) : null;
  if (!base) return null;
  for (const p of [base, ...EXTS.map((e) => base + e), ...EXTS.map((e) => path.join(base, 'index' + e))]) if (await isFile(p)) return p;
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
    else if (entry.isFile() && EXTS.includes(path.extname(entry.name))) out.push(full);
  }
  return out;
}

// Every module /next loads from this repo is checked, wherever it lives: moving a raw control out of src/next does not
// hide it. A components/ui file is exempt only when the pin manifest lists it (check-component-pins.mjs checks its hash).
export async function checkNextDrift(directory = root) {
  const src = path.resolve(directory, 'apps/web/src');
  const uiDir = path.join(src, 'components/ui') + path.sep;
  let pinned = new Set();
  try { pinned = new Set(JSON.parse(await readFile(path.join(directory, 'solid-glass-source.json'), 'utf8')).files.map((f) => path.resolve(directory, f.path))); }
  catch (err) { if (err.code !== 'ENOENT') throw err; }
  const findings = [], seen = new Set();
  const queue = await walk(path.join(src, 'next'));
  const page = path.join(src, 'pages/next.astro');
  // The page's frontmatter imports start the walk; its markup is plain HTML around one island.
  try {
    const front = /^---\n([\s\S]*?)\n---/.exec(await readFile(page, 'utf8'))?.[1] ?? '';
    for (const spec of scan(page + '.ts', front).imports) { const r = await resolveImport(page, spec, src); if (r) queue.push(r); }
  } catch (err) { if (err.code !== 'ENOENT') throw err; }
  while (queue.length) {
    const file = path.resolve(queue.shift());
    if (seen.has(file)) continue;
    seen.add(file);
    const rel = path.relative(directory, file);
    if (file.startsWith(uiDir)) {
      if (!pinned.has(file)) findings.push({ file: rel, line: 1, rule: 'unpinned-ui', snippet: 'a components/ui file /next loads must be listed in solid-glass-source.json' });
      continue;
    }
    if (!EXTS.includes(path.extname(file))) continue;
    const { findings: found, imports } = scan(file, await readFile(file, 'utf8'));
    for (const f of found) findings.push({ file: rel, ...f });
    for (const spec of imports) { const r = await resolveImport(file, spec, src); if (r && r.startsWith(src + path.sep)) queue.push(r); }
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
