import { spawnSync } from 'node:child_process';
import { readFile, readdir, writeFile } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));
// Dependency updates merge by themselves when CI is green (owner, 2026-12-03), so this checks rules, not a frozen list:
// every installed package must state a licence and every licence must be on this list. A version bump never fails here;
// a package that brings a licence not listed does, and adding it below is the owner's call (LICENSES.md says what ships).
export const ALLOWED = new Set([
  'MIT', 'MIT-0', 'ISC', '0BSD', 'BSD-2-Clause', 'BSD-3-Clause', 'Apache-2.0', 'BlueOak-1.0.0', 'Unlicense', 'CC0-1.0',
  'CC-BY-4.0', 'Zlib', 'Python-2.0', 'OFL-1.1', 'MPL-2.0', 'EPL-2.0', 'LGPL-2.1+', 'LGPL-2.1-or-later', 'LGPL-3.0-or-later',
]);
// A package whose package.json states no SPDX licence: the licence its own file states, checked by hand. Keyed by name, not
// version, so a version bump keeps the decision; the check below still fails when that file goes missing or the package
// starts stating a licence itself (then the override is not needed and comes out). Anthropic's agent SDK (and its per-platform binaries) is under Anthropic's
// own terms, run locally with the user's login and not redistributed (LICENSES.md).
const overrides = { khroma: { license: 'MIT', file: 'license' } };
const custom = name => name === '@anthropic-ai/claude-agent-sdk' || name.startsWith('@anthropic-ai/claude-agent-sdk-');

// An SPDX expression, AND binding tighter than OR, brackets first: "(MIT OR GPL-3.0) AND Apache-2.0" passes, "MIT AND
// GPL-3.0" does not. A bracket group is worked out and replaced by its answer until none is left.
const flat = text => text.split(/\s+OR\s+/).some(group => group.split(/\s+AND\s+/).every(term => term.trim() === '\u0001' || ALLOWED.has(term.trim())));
export function licenseAllowed(name, license) {
  if (typeof license !== 'string' || !license.trim()) return false;
  if (custom(name) && /^SEE LICENSE IN /.test(license)) return true;
  let text = license.trim();
  while (/\([^()]*\)/.test(text)) text = text.replace(/\(([^()]*)\)/g, (_, inner) => flat(inner) ? '\u0001' : '\u0002');
  return !/[()]/.test(text) && flat(text);
}

export async function licenseInventory() {
  const listing = spawnSync('pnpm', ['list', '--depth', 'Infinity', '--json'], { cwd: root, encoding: 'utf8' });
  if (listing.status !== 0) throw new Error('dependency-list-failed');
  const dependencies = new Map();
  const walked = new Set();
  async function collect(item) {
    const manifest = JSON.parse(await readFile(path.join(item.path, 'package.json'), 'utf8'));
    for (const field of ['dependencies', 'devDependencies', 'optionalDependencies']) {
      for (const [name, dependency] of Object.entries(item[field] ?? {})) {
        const key = name + '@' + dependency.version;
        const optional = field === 'optionalDependencies' || Object.hasOwn(manifest.optionalDependencies ?? {}, name);
        const prior = dependencies.get(key);
        if (!prior) dependencies.set(key, { ...dependency, name, optional });
        else if (!optional) prior.optional = false;
        // pnpm lists a repeat as a childless deduped stub, which can come before the full entry: walk the full one.
        if (!walked.has(key) && !dependency.deduped) {
          walked.add(key);
          try { await collect(dependency); } catch (error) { if (!(optional && error.code === 'ENOENT')) throw error; }
        }
      }
    }
  }
  for (const item of JSON.parse(listing.stdout)) await collect(item);
  const records = [];
  for (const [key, dependency] of [...dependencies].sort(([a], [b]) => a.localeCompare(b))) {
    let manifest;
    try { manifest = JSON.parse(await readFile(path.join(dependency.path, 'package.json'), 'utf8')); }
    catch (error) { if (error.code === 'ENOENT' && dependency.optional) { records.push({ name: key, installed: false }); continue; } throw error; }
    const files = {};
    for (const file of (await readdir(dependency.path)).filter(f => /^(license|licence|copying|notice|ofl)(\.|$)/i.test(f)).sort()) {
      const data = await readFile(path.join(dependency.path, file));
      files[file] = createHash('sha256').update(data).digest('hex');
    }
    const override = overrides[dependency.name];
    if (override && typeof manifest.license === 'string') throw new Error('override-not-needed: ' + key);
    if (override && !files[override.file]) throw new Error('override-file-missing: ' + key);
    const license = override?.license ?? manifest.license;
    records.push({ name: key, license, files });
  }
  return records;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const records = await licenseInventory();
  const bad = records.filter(record => record.installed !== false && !licenseAllowed(record.name.replace(/@[^@]+$/, ''), record.license));
  for (const record of bad) console.error('licence not allowed: ' + record.name + ' (' + (record.license ?? 'none stated') + ')');
  // --write keeps a full inventory (installed graph, SPDX and notice hashes) for a release audit; it is not committed.
  if (process.argv.includes('--write')) await writeFile(path.join(root, 'dependency-licenses.json'), JSON.stringify(records, null, 2) + '\n');
  if (bad.length) process.exit(1);
  console.log('PASS dependency licences: ' + records.length + ' installed packages, every licence allowed');
}
