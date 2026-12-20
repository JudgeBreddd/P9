import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));

// Every pinned vendor file, repo-relative: duwop-source.json lists them with targets relative to apps/web.
export async function pinnedFiles(directory = root) {
  const manifest = JSON.parse(await readFile(path.join(directory, 'duwop-source.json'), 'utf8'));
  return manifest.files.map((f) => ({ path: `apps/web/${f.target}`, sha256: f.sha256 }));
}

export async function checkComponentPins(directory = root) {
  const files = await pinnedFiles(directory);
  const mismatches = [];
  for (const entry of files) {
    const full = path.join(directory, entry.path);
    let bytes;
    try { bytes = await readFile(full); }
    catch (err) {
      if (err.code === 'ENOENT') {
        mismatches.push({ path: entry.path, reason: 'missing' });
        continue;
      }
      throw err;
    }
    const actual = createHash('sha256').update(bytes).digest('hex');
    if (actual !== entry.sha256) {
      mismatches.push({ path: entry.path, reason: 'sha256-mismatch', expected: entry.sha256, actual });
    }
  }
  return { count: files.length, mismatches };
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { count, mismatches } = await checkComponentPins(root);
  if (mismatches.length) {
    for (const m of mismatches) {
      console.error(`component-pin-mismatch: ${m.path} (${m.reason})`);
    }
    process.exit(1);
  }
  console.log(`PASS component-pins: all ${count} pinned registry files match sha256`);
}
