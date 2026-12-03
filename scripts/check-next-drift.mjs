import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const EXTS = new Set(['.tsx', '.jsx', '.ts', '.js', '.mjs', '.astro']);

const RULES = [
  { name: 'raw-button', re: /<button(?=[\s/>])/g },
  { name: 'raw-dialog', re: /<dialog(?=[\s/>])/g },
  { name: 'raw-input', re: /<input(?=[\s/>])/g },
  { name: 'raw-select', re: /<select(?=[\s/>])/g },
  { name: 'raw-textarea', re: /<textarea(?=[\s/>])/g },
  { name: 'hand-rolled-overlay-role', re: /\brole\s*=\s*["'](?:menu|menuitem|listbox|tooltip|dialog|alertdialog)["']/g },
  { name: 'hand-rolled-popover', re: /(?<![-\w])popover(?:\s*=|(?=\s|\/?>))/g },
  { name: 'hand-rolled-haspopup', re: /\baria-haspopup\s*=/g },
];

function stripComments(source) {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '))
    .replace(/(^|[^:\\])\/\/[^\n]*/g, (m, prefix) => prefix + ' '.repeat(m.length - prefix.length));
}

async function walk(dir) {
  let entries;
  try { entries = await readdir(dir, { withFileTypes: true }); }
  catch (err) { if (err.code === 'ENOENT') return []; throw err; }
  const out = [];
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...await walk(full));
    else if (entry.isFile() && EXTS.has(path.extname(entry.name))) out.push(full);
  }
  return out;
}

export async function checkNextDrift(directory = root) {
  const uiDir = path.resolve(directory, 'apps/web/src/components/ui') + path.sep;
  const targets = [
    path.join(directory, 'apps/web/src/pages/next.astro'),
    ...await walk(path.join(directory, 'apps/web/src/next')),
  ];
  const findings = [];
  for (const file of targets) {
    const resolved = path.resolve(file);
    if (resolved.startsWith(uiDir)) continue;
    let raw;
    try { raw = await readFile(resolved, 'utf8'); }
    catch (err) { if (err.code === 'ENOENT') continue; throw err; }
    const cleaned = stripComments(raw);
    const lines = cleaned.split('\n');
    for (let i = 0; i < lines.length; i++) {
      for (const rule of RULES) {
        rule.re.lastIndex = 0;
        if (rule.re.test(lines[i])) {
          findings.push({
            file: path.relative(directory, resolved),
            line: i + 1,
            rule: rule.name,
            snippet: lines[i].trim().slice(0, 100),
          });
        }
      }
    }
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
  console.log('PASS next-drift: no raw controls or hand-rolled overlays outside components/ui');
}
