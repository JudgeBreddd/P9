import { readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

// Each Windows runner writes a latest.yml naming only its own installer, each Mac a latest-mac.yml, and a release holds one of each. This keeps
// the first file's top level (version, path, sha512, releaseDate) and lists every installer under files:, where
// electron-updater picks the file whose name holds its own process.arch (findFile in its Provider.js, filterFilesForArch in
// its MacUpdater.js).

// What each build's file may name, the one the updater takes first: a Mac's .zip; its .dmg says the chip in words (package-mac.mjs).
const BUILDS = { 'windows-x64': ['windows-x64.exe'], 'windows-arm64': ['windows-arm64.exe'], 'linux-x64': ['linux-x86_64.AppImage'],
  'mac-x64': ['mac-x64.zip', 'mac-intel.dmg'], 'mac-arm64': ['mac-arm64.zip', 'mac-apple-chip.dmg'] };
export const updateFiles = (version, build) => BUILDS[build].map((name) => `p9-event-horizon-${version}-${name}`);

// electron-builder writes the file with js-yaml's dump, always in these lines. Any other line stops the release: an
// updater reads all of YAML, so a line nobody expected could send another chip's P9 to another file.
function read(version, build, text) {
  const lines = text.split('\n'), names = updateFiles(version, build);
  const next = (want) => {
    const line = lines.shift() ?? '';
    if (typeof want === 'string' ? line === want : want.test(line)) return line;
    throw new Error(`update-feed-refused: ${build} says ${JSON.stringify(line)}, not ${want}`);
  };
  next(`version: ${version}`); next('files:');
  const files = names.map((name) => {
    const entry = [next(`  - url: ${name}`), next(/^    sha512: [A-Za-z0-9+/]{86}==$/), next(/^    size: [1-9]\d*$/)];
    if (lines[0]?.startsWith('    blockMapSize:')) entry.push(next(/^    blockMapSize: [1-9]\d*$/));
    return entry;
  });
  const top = [next(`path: ${names[0]}`), next(files[0][1].trim()), next(/^releaseDate: '\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z'$/)];
  next('');
  if (lines.length) throw new Error(`update-feed-refused: ${build} goes on after its last line`);
  return { files: files.flat(), top };
}

// parts: { build: its file's text }, the build whose top level is kept first.
export function mergeLatest(version, parts) {
  const all = Object.entries(parts).map(([build, text]) => read(version, build, text));
  // One Mac chip's feed alone. A P9 from before mac.mjs asked for its own chip's zip would put the Intel app on an
  // Apple chip Mac, or show an error on an Intel one; a system version no Mac has makes it see no update. Newer ones do not read it.
  // ponytail: such an old P9 on the chip that did pass waits for a release with both; drop this line once none is left.
  const hold = all.length === 1 && Object.keys(parts)[0].startsWith('mac-') ? ['minimumSystemVersion: 99.0.0'] : [];
  return [`version: ${version}`, 'files:', ...all.flatMap((part) => part.files), ...all[0].top, ...hold, ''].join('\n');
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [out, version, ...inputs] = process.argv.slice(2);
  const build = (file) => path.basename(path.dirname(file)).replace(/^feed-/, '');
  if (!inputs.length || !inputs.every((file) => Object.hasOwn(BUILDS, build(file)))) throw new Error('usage: merge-latest.mjs <out> <version> <feed-<build>/latest.yml>...');
  await writeFile(out, mergeLatest(version, Object.fromEntries(await Promise.all(inputs.map(async (file) => [build(file), await readFile(file, 'utf8')])))));
}
