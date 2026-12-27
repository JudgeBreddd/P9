import { readFile, writeFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';

// Each Windows runner writes a latest.yml naming only its own installer, each Mac a latest-mac.yml, and a release holds one of each. This keeps
// the first file's top level (version, path, sha512, releaseDate) and lists every installer under files:, where
// electron-updater picks the file whose name holds its own process.arch (findFile in its Provider.js, filterFilesForArch in
// its MacUpdater.js).
// electron-builder writes the file with js-yaml's dump, so files: is a block of lines indented two spaces.
export function mergeLatest(texts) {
  const parts = texts.map((text) => ({ version: /^version: (.+)$/m.exec(text)?.[1], files: /^files:\n((?: {2}.*\n)+)/m.exec(text)?.[1] }));
  if (parts.some((part) => !part.version || !part.files)) throw new Error('latest-yml-unreadable');
  if (parts.some((part) => part.version !== parts[0].version)) throw new Error('latest-yml-versions-differ');
  const merged = texts[0].replace(parts[0].files, parts.map((part) => part.files).join(''));
  // One Mac chip's feed alone. A P9 from before mac.mjs asked for its own chip's zip would put the Intel app on an
  // Apple chip Mac, or show an error on an Intel one; a system version no Mac has makes it see no update. Newer ones do not read it.
  // ponytail: such an old P9 on the chip that did pass waits for a release with both; drop this line once none is left.
  return texts.length > 1 ? merged : `${merged.trimEnd()}\nminimumSystemVersion: 99.0.0\n`;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, ...inputs] = process.argv.slice(2);
  if (inputs.length < 1) throw new Error('usage: merge-latest.mjs <out> <latest.yml>...');
  await writeFile(out, mergeLatest(await Promise.all(inputs.map((file) => readFile(file, 'utf8')))));
}
