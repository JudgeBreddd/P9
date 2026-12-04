import { fileURLToPath, pathToFileURL } from 'node:url';
import pkg from '../package.json' with { type: 'json' };

// The scheduled nightly (nightly.yaml) decides here, from what gh and git report, whether to cut and which version.
// It reads nothing itself: the workflow passes every fact in, so the decision is a pure function the tests can drive.

const betaN = (core, name) => {
  const m = new RegExp('^v' + core.replaceAll('.', '\\.') + '-beta\\.([1-9]\\d{0,3})$').exec(name);
  return m ? Number(m[1]) : null;
};

// `git ls-remote --tags` text -> Map tag -> commit; an annotated tag's peeled line (^{}) wins over the tag object.
export function parseTags(text) {
  const tags = new Map();
  for (const line of text.split('\n')) {
    const [sha, ref] = line.trim().split(/\s+/);
    if (!ref?.startsWith('refs/tags/')) continue;
    const name = ref.slice(10).replace(/\^\{\}$/, '');
    if (ref.endsWith('^{}') || !tags.has(name)) tags.set(name, sha);
  }
  return tags;
}

// tests: main's head's Tests push run ({ headSha, status, conclusion }) or null. tags: Map from parseTags. released:
// the tag names of published releases; drafts: of draft ones, whose tag may not exist yet. Returns { version, tag, last }
// to cut, or { stop } with the reason.
export function nextNightly({ version = pkg.version, head, tests, tags, released, drafts = [] }) {
  const core = version.replace(/-.*$/, '');
  if (!/^\d+\.\d+\.\d+$/.test(core) || !/^[0-9a-f]{40}$/.test(head ?? '')) throw new Error('bad-input: version or head');
  if (!tests) return { stop: `main's head ${head} has no Tests push run (a merge of only Markdown runs none): the next code merge cuts` };
  if (tests.headSha !== head) throw new Error('bad-input: the Tests run is not for main\'s head');
  if (tests.status && tests.status !== 'completed') return { stop: `Tests on main's head ${head} is still ${tests.status} after an hour` };
  if (tests.conclusion !== 'success') return { stop: `main is not green: Tests ${tests.conclusion} on ${head}` };
  const all = [...tags.keys(), ...drafts].map(name => betaN(core, name)).filter(Boolean);
  const own = betaN(core, 'v' + version);
  const shipped = released.map(name => [betaN(core, name), name]).filter(([n]) => n).sort((a, b) => b[0] - a[0]);
  const last = shipped[0]?.[1] ?? null;
  if (last && tags.get(last) === head) return { stop: `main is unchanged since ${last} (${head})` };
  const n = Math.max(0, own ?? 0, ...all) + 1;
  return { version: `${core}-beta.${n}`, tag: `v${core}-beta.${n}`, last };
}

// The lines a nightly brings: each line of the coming list that the last nightly's list did not have, in order.
export function nightlyNotes(before, now) {
  const had = new Set(before);
  return now.filter(line => !had.has(line));
}

// whats-new.mjs as one nightly build carries it: its own version, so the popup shows its lines.
export function whatsNewSource(version, changes) {
  return `// Written by the nightly for this build only (scripts/nightly.mjs); the repo's copy lists what is coming.\n`
    + `export const WHATS_NEW = ${JSON.stringify({ version, changes }, null, 2)};\n`;
}

// The release body: the lines as a list (the app's update popup reads the list items), then where it came from.
export function releaseBody(changes, head) {
  return (changes.length ? changes.map(line => '- ' + line).join('\n') : 'No new lines in the update list.') + `\n\nBuilt from ${head} by the nightly.\n`;
}

const listOf = async file => file ? (await import(pathToFileURL(file).href)).WHATS_NEW.changes : [];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'next') {
    // next <head> <tests json or ''> <ls-remote text> <releases json, [{ tagName, isDraft }]>: GITHUB_OUTPUT lines.
    const [head, tests, lsRemote, releases] = args;
    const tested = tests ? JSON.parse(tests)[0] ?? null : null;
    const list = JSON.parse(releases), names = draft => list.filter(r => r.isDraft === draft).map(r => r.tagName);
    const answer = nextNightly({ head, tests: tested, tags: parseTags(lsRemote ?? ''), released: names(false), drafts: names(true) });
    console.log(answer.stop ? `go=false\nstop=${answer.stop}` : `go=true\nversion=${answer.version}\ntag=${answer.tag}\nlast=${answer.last ?? ''}`);
  } else if (command === 'notes') {
    // notes <last nightly's whats-new.mjs, or ''> <the coming whats-new.mjs>: the JSON list.
    console.log(JSON.stringify(nightlyNotes(await listOf(args[0]), await listOf(args[1]))));
  } else if (command === 'whats-new') {
    console.log(whatsNewSource(args[0], JSON.parse(args[1])));
  } else if (command === 'body') {
    console.log(releaseBody(JSON.parse(args[0]), args[1]));
  } else {
    throw new Error('usage: nightly.mjs next|notes|whats-new|body ...');
  }
}
