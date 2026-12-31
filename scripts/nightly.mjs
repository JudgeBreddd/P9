import { fileURLToPath, pathToFileURL } from 'node:url';
import pkg from '../package.json' with { type: 'json' };
import { SUFFIX, MAX_N } from './candidate-version.mjs';
import { updateFiles } from './merge-latest.mjs';

// The scheduled nightly (nightly.yaml) decides here, from what gh and git report, whether to cut and which version.
// It reads nothing itself: the workflow passes every fact in, so the decision is a pure function the tests can drive.

const betaN = (core, name) => {
  const m = new RegExp('^v' + core.replaceAll('.', '\\.') + `-beta\\.(${SUFFIX})$`).exec(name);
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

// A push that changes only Markdown starts no Tests run (test.yaml's paths: everything but **.md, except these).
const testedMarkdown = /^(LICENSES\.md|contracts\.md|docs\/guide\.md|third-party\/.*)$/;
export const docsOnly = files => files.length > 0 && files.every(f => f.endsWith('.md') && !testedMarkdown.test(f));

// Main's commits since the last nightly, newest first, from `git log --name-only --format='>%H %s'`.
export const parseLog = text => text.split(/^(?=>[0-9a-f]{40} )/m).filter(Boolean).map(part => {
  const [first, ...files] = part.split('\n');
  return { sha: first.slice(1, 41), subject: first.slice(42), files: files.filter(Boolean) };
});

// The commit to build: the newest one whose code passed its Tests push run. A Markdown-only commit has no run, so the code
// under it answers for it. commits: parseLog. runs: main's Tests push runs ({ headSha, status, conclusion }), newest first.
// main: main's head, given back when nothing passed, so nextNightly names what is wrong with it.
// wait: a newer commit's Tests are unfinished, or the newest code's are not listed yet. docs: no commit changed code.
// left: the commits newer than the one to build.
export function pickCommit(commits, runs, main) {
  const code = commits.map((_, i) => commits.slice(i).find(c => !docsOnly(c.files)));
  const testsOf = c => runs.find(r => r.headSha === c?.sha) ?? null;
  const passed = code.findIndex(c => testsOf(c)?.conclusion === 'success'), at = Math.max(passed, 0);
  const newer = passed < 0 ? code : code.slice(0, passed);
  return {
    wait: newer.some(c => c && (testsOf(c) ? testsOf(c).status !== 'completed' : c === code[0])),
    head: commits[at]?.sha ?? main, code: code[at]?.sha ?? main, tests: testsOf(code[at]), docs: !code[0],
    left: commits.slice(0, at).map(({ sha, subject }) => ({ sha, subject })),
  };
}

// The newest published nightly of this version's x.y.z, or null.
export function lastNightly(version, released) {
  const core = version.replace(/-.*$/, '');
  return released.map(name => [betaN(core, name), name]).filter(([n]) => n).sort((a, b) => b[0] - a[0])[0]?.[1] ?? null;
}

// A release tag as [major, minor, patch, n], a stable release's n above all its betas; or null. The newest published.
const releaseKey = name => {
  const m = new RegExp(`^v(\\d+)\\.(\\d+)\\.(\\d+)(?:-beta\\.(${SUFFIX}))?$`).exec(name);
  return m ? [...m.slice(1, 4).map(Number), m[4] ? Number(m[4]) : Infinity] : null;
};
const later = (a, b) => { const i = a.findIndex((x, j) => x !== b[j]); return i >= 0 && a[i] > b[i]; };
export const newestRelease = released => released.filter(releaseKey).reduce((a, b) => (!a || later(releaseKey(b), releaseKey(a)) ? b : a), null);
// The newest published release below version, or null: what a build of version updates over. A release branch's patch
// (0.1.10) is below main's newer betas (0.2.0-beta.n). Main's own x.y.z-beta.0 is above its x.y.z's betas (the nightly it
// is about to cut follows them); an x.y.z-rc.n or other prerelease is below them.
export const newestBelow = (released, version) => {
  const key = releaseKey('v' + version) ?? [...version.replace(/-.*$/, '').split('.').map(Number), /-beta\.0$/.test(version) ? Infinity : 0];
  return newestRelease(released.filter(name => releaseKey(name) && later(key, releaseKey(name))));
};

// Right before a draft goes public, from live answers: a rerun of failed jobs keeps the gate's old ones, so an older
// build could otherwise go out after a newer nightly. tag/head: this build. released: published tag names now.
// A stable release outranks every beta of its x.y.z and below. compare: head against the newest of them; onMain: head against main now. Returns the refusal, or null to publish.
export function publishCheck({ tag, head, released, compare = null, onMain = null }) {
  if (!['ahead', 'identical'].includes(onMain)) return `${head} is ${onMain ?? 'not compared'} against main, so it is no longer main's code`;
  const newest = newestRelease(released);
  if (!newest) return null;
  if (newest === tag) return `${tag} is already published`;
  if (later(releaseKey(newest), releaseKey(tag))) return `${newest}, newer than ${tag}, is already published`;
  // A stable patch of an older x.y.z is cut from its tag, off main, so main has diverged from it (v0.1.10 off v0.1.9).
  const [n, t] = [releaseKey(newest), releaseKey(tag)];
  if (compare === 'diverged' && n[3] === Infinity && later(t.slice(0, 3), n.slice(0, 3))) return null;
  if (compare !== 'ahead') return `${tag}'s commit ${head} is ${compare ?? 'not compared'} against ${newest}, not ahead of it`;
  return null;
}

// head: the commit to build (pickCommit), main's head or an older one. code: the newest commit up to it that changed more than Markdown (pickCommit finds it), head itself unless
// Markdown was merged on top. tests: code's Tests push run ({ headSha, status, conclusion }) after the wait, or null.
// docs: no commit since the last nightly changed more than Markdown. tags: Map from parseTags. released: the tag names of published releases; drafts: of draft
// ones, whose tag may not exist yet. compare: GitHub's compare status of head against the last nightly's commit
// ('ahead', 'behind', 'identical', 'diverged'). full: main's last finished full Tests run ({ headSha, conclusion }, fullRun),
// the only kind with the editor host, so the only one that runs the Dev Focus tests (a push run skips them). fullHere: the last one
// on head or a commit under it: a green one on newer code says nothing about head. left: the newer commits left out. Returns { version, tag, last }
// to cut, or { stop } with the reason; missed: true when main has code no nightly has, and it gets none until its Tests pass or its version is raised (the gate then fails).
// A full Tests run: the scheduled one, or one run by hand on main with evidence and no files, bare or windows (test.yaml
// names it FULL_TITLE), so a red scheduled run fixed on main is cleared by a run by hand, not the next night's.
export const FULL_TITLE = 'Tests full';
export const fullRun = (runs) => runs.find((r) => r.event === 'schedule' || (r.event === 'workflow_dispatch' && r.displayTitle === FULL_TITLE)) ?? null;

export function nextNightly({ version = pkg.version, head, code = head, tests, docs = false, tags, released, drafts = [], compare = null, full, fullHere = full, left = [] }) {
  const core = version.replace(/-.*$/, '');
  if (!/^\d+\.\d+\.\d+$/.test(core) || !/^[0-9a-f]{40}$/.test(head ?? '')) throw new Error('bad-input: version or head');
  const last = lastNightly(version, released);
  // identical: the last nightly's tag is a version commit on top of head (compared from its main commit, nightly.yaml).
  const unchanged = last && (tags.get(last) === head || compare === 'identical');
  const missed = stop => (!left.length && (unchanged || (last && compare === 'behind')) ? { stop } : { stop, missed: true });
  if (docs) return { stop: unchanged ? `main is unchanged since ${last} (${head})` : `only Markdown changed since ${last}: the next code merge cuts` };
  if (!tests) return missed(`no Tests push run for main's newest code ${code} appeared within the hour`);
  if (tests.headSha !== code) throw new Error('bad-input: the Tests run is not for main\'s newest code');
  if (tests.status && tests.status !== 'completed') return missed(`Tests on main's newest code ${code} is still ${tests.status} after an hour`);
  if (tests.conclusion !== 'success') return missed(`main is not green: Tests ${tests.conclusion} on ${code}`);
  if (!full) return missed('main has no finished full Tests run (the scheduled one, or one run by hand with evidence and no files)');
  if (full.conclusion !== 'success') return missed(`main's last full Tests run is not green: ${full.conclusion} on ${full.headSha}`);
  if (!fullHere) return missed(`no finished full Tests run is on ${head} or a commit under it`);
  if (fullHere.conclusion !== 'success') return missed(`the last full Tests run up to ${head} is not green: ${fullHere.conclusion} on ${fullHere.headSha}`);
  if (released.includes(`v${core}`)) return missed(`v${core} is out, and its betas come before it: raise package.json's version`);
  if (unchanged) return left.length ? missed(`no code newer than ${last} passed its Tests`) : { stop: `main is unchanged since ${last} (${head})` };
  // A nightly never carries older code than the one before it under a higher number.
  if (last && compare !== 'ahead') return { stop: `${head} is ${compare ?? 'not compared'} against ${last}, not ahead of it`, ...(left.length && { missed: true }) };
  const all = [...tags.keys(), ...drafts].map(name => betaN(core, name)).filter(Boolean);
  const n = Math.max(0, betaN(core, 'v' + version) ?? 0, ...all) + 1;
  if (n > MAX_N) return missed(`the ${core}-beta numbers are used up (${MAX_N}): raise package.json's version`);
  return { version: `${core}-beta.${n}`, tag: `v${core}-beta.${n}`, last };
}

// Every file a nightly's draft must hold before it is published; chips: the Mac builds that passed. The
// Mac's .dmg is what a person downloads, its .zip what P9's updater takes; the .dmg says its chip in words (package-mac.mjs).
const CHIPS = { x64: 'intel', arm64: 'apple-chip' };
const chipsOn = assets => Object.keys(CHIPS).filter(arch => assets.some(a => new RegExp(`-mac-(${arch}|${CHIPS[arch]})(\\.|$)`).test(a.name)));
const macFiles = (version, arch) => updateFiles(version, `mac-${arch}`);
export const draftFiles = (version, chips = ['x64', 'arm64']) => [
  ...['x64', 'arm64'].flatMap(arch => [`p9-event-horizon-${version}-windows-${arch}.exe`, `p9-event-horizon-${version}-windows-${arch}.exe.blockmap`]),
  `p9-event-horizon-${version}-linux-x86_64.AppImage`, 'SHA256SUMS-x64', 'SHA256SUMS-arm64', 'SHA256SUMS-linux-x64', 'latest.yml', 'latest-linux.yml',
  ...(chips.length ? [...chips.flatMap(arch => [...macFiles(version, arch), `p9-event-horizon-${version}-mac-${arch}.zip.blockmap`, `SHA256SUMS-mac-${arch}`]), 'latest-mac.yml'] : []),
];

// The draft as an installed app would take it: every file there (a Mac chip's all or none) and no other, each feed naming this version
// and only attached files, each with the size attached and the sha512 of the installer itself, and each SHA256SUMS line
// its sha256.
// assets: [{ name, size }]. files: { name: text } for the feeds and the SHA256SUMS files. hashes: { installer:
// { sha256 (hex), sha512 (base64) } } of the downloaded installers. Returns the problems.
export function checkDraft(version, assets, files, hashes) {
  const problems = [], byName = new Map(assets.map(a => [a.name, a]));
  const chips = chipsOn(assets);
  // merge-latest.mjs: what keeps an older P9 off the other chip's app.
  if (chips.length === 1 && !/^minimumSystemVersion: 99\.0\.0$/m.test(files['latest-mac.yml'] ?? '')) problems.push('latest-mac.yml names one chip and does not hold older apps back');
  const whole = draftFiles(version, chips);
  for (const name of whole) if (!byName.has(name)) problems.push(`${name} is not on the draft`);
  for (const name of byName.keys()) if (!whole.includes(name)) problems.push(`${name} is on the draft, and nothing checks it`);
  const feeds = {
    'latest.yml': ['x64', 'arm64'].map(arch => `p9-event-horizon-${version}-windows-${arch}.exe`),
    'latest-linux.yml': [`p9-event-horizon-${version}-linux-x86_64.AppImage`],
    ...(chips.length && { 'latest-mac.yml': chips.flatMap(arch => macFiles(version, arch)) }),
  };
  const sha512 = (feed, name, given) => {
    if (given !== hashes[name]?.sha512) problems.push(`${feed}'s sha512 for ${name} is ${given ?? 'missing'}, not the file's ${hashes[name]?.sha512 ?? '(not downloaded)'}`);
  };
  for (const [feed, want] of Object.entries(feeds)) {
    const text = files[feed] ?? '', urls = [];
    if (!text.split(/\r?\n/).includes(`version: ${version}`)) problems.push(`${feed} does not say version: ${version}`);
    for (const [, url, block] of text.matchAll(/^ *- url: (\S+)\n((?: {4,}\S.*(?:\n|$))*)/gm)) {
      const size = /^ +size: (\d+)$/m.exec(block)?.[1];
      urls.push(url);
      if (!byName.has(url)) problems.push(`${feed} names ${url}, which is not on the draft`);
      else if (byName.get(url).size !== Number(size)) problems.push(`${feed} gives ${url} ${size ?? 'no'} bytes; the draft's has ${byName.get(url).size}`);
      sha512(feed, url, /^ +sha512: (\S+)$/m.exec(block)?.[1]);
    }
    if (urls.sort().join() !== [...want].sort().join()) problems.push(`${feed} lists ${urls.join(', ') || 'no files'}, not ${want.join(', ')}`);
    const target = /^path: (\S+)$/m.exec(text)?.[1];
    if (!want.includes(target) || target.endsWith('.dmg')) problems.push(`${feed}'s path is ${target ?? 'missing'}`);
    else sha512(feed, target, /^sha512: (\S+)$/m.exec(text)?.[1]);
  }
  const sums = { 'SHA256SUMS-x64': [feeds['latest.yml'][0]], 'SHA256SUMS-arm64': [feeds['latest.yml'][1]], 'SHA256SUMS-linux-x64': feeds['latest-linux.yml'],
    ...Object.fromEntries(chips.map(arch => [`SHA256SUMS-mac-${arch}`, macFiles(version, arch)])) };
  for (const [file, installer] of Object.entries(sums).flatMap(([file, installers]) => installers.map(installer => [file, installer]))) {
    const line = (files[file] ?? '').split('\n').map(l => l.trim().split(/\s+\*?/)).find(([, name]) => name === installer);
    if (!line) problems.push(`${file} does not list ${installer}`);
    else if (line[0] !== hashes[installer]?.sha256) problems.push(`${file}'s ${installer} is not the file on the draft (${hashes[installer]?.sha256 ?? 'not downloaded'})`);
  }
  return problems;
}

// The lines a nightly brings: each line of the coming list that the last nightly's list did not have, in order.
export function nightlyNotes(before, now) {
  const had = new Set(before);
  return now.filter(line => !had.has(line));
}

// The notes when whats-new.mjs gained no lines: the dispatch's notes input (the server writes it from the merged PRs),
// else main's commit subjects since the last nightly (squash merges: the PR titles), so a release never says nothing. A revert
// stays listed (the build lacks what it names); a dependency bump is dropped (its @scope would render as a mention).
// ponytail: 8 given lines and 15 subjects, 200 characters each; the app's update popup shows a short list.
export function notesOr(changes, given = '', subjects = []) {
  if (changes.length) return changes;
  const clip = (line) => (line.length > 200 ? line.slice(0, 199) + '…' : line);
  const lines = given.split('\n').map((l) => l.trim().replace(/^[-*•]\s+/, '')).filter(Boolean);
  if (lines.length) return lines.slice(0, 8).map(clip);
  return subjects.map((l) => l.trim()).filter((l) => l && !/^(nightly version commit for |Merge |Update dependency )/.test(l)).slice(0, 15).map(clip);
}

// whats-new.mjs as one nightly build carries it: its own version, so the popup shows its lines.
export function whatsNewSource(version, changes) {
  return `// Written by the nightly for this build only (scripts/nightly.mjs); the repo's copy lists what is coming.\n`
    + `export const WHATS_NEW = ${JSON.stringify({ version, changes }, null, 2)};\n`;
}

// The release body: the lines as a list (the app's update popup reads the list items up to the first heading), then where it
// came from, then under a heading the newer commits it does not hold. A subject is shown as code, so an @name in it is no mention.
// ponytail: 20 commits by name, the rest as a count.
export function releaseBody(changes, head, left = []) {
  const names = left.slice(0, 20).map(({ sha, subject }) => `- \`${subject.replaceAll('`', "'")}\` (${sha.slice(0, 9)})`);
  if (left.length > names.length) names.push(`- and ${left.length - names.length} more`);
  return (changes.length ? changes.map(line => '- ' + line).join('\n') : 'No new lines in the update list.') + `\n\nBuilt from ${head} by the nightly.\n`
    + (left.length ? `\n## Left out\n\nMain's newest code had not passed its tests, so this build is of an older commit. It does not have:\n\n${names.join('\n')}\n` : '');
}

// The release body with one plain line for the Mac chips whose files are not on the draft, and none when both are. A line an
// earlier try left goes first, so a rerun never adds a second, or keeps one for files that have come since.
const NO_MAC = 'This beta has no download for ';
export function macNote(body, assets) {
  const there = chipsOn(assets), missing = Object.entries({ x64: 'Intel Macs', arm64: 'Apple chip Macs' }).filter(([arch]) => !there.includes(arch)).map(([, name]) => name);
  const own = body.split('\n').filter(line => !line.startsWith(NO_MAC)).join('\n').trimEnd();
  return own + (missing.length ? `\n\n${NO_MAC}${missing.join(' or ')}. The next beta should have it.` : '') + '\n';
}

// The commit lists come on standard input: they can be longer than one argument may be.
const input = async () => (await process.stdin.setEncoding('utf8').toArray()).join('');

const listOf = async file => file ? (await import(pathToFileURL(file).href)).WHATS_NEW.changes : [];

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const [command, ...args] = process.argv.slice(2);
  if (command === 'last') {
    // last <releases json, [{ tagName, isDraft }]>: the newest published nightly's tag, or nothing.
    console.log(lastNightly(pkg.version, JSON.parse(args[0]).filter(r => !r.isDraft).map(r => r.tagName)) ?? '');
  } else if (command === 'pick') {
    // pick <main's head> <main's Tests push runs json> < git log of main since the last nightly: pickCommit's answer, a line each.
    // names: the left-out commits as the run's warning shows them, the newest five.
    const picked = pickCommit(parseLog(await input()), JSON.parse(args[1]), args[0]), more = picked.left.length - 5;
    picked.names = picked.left.slice(0, 5).map(c => `${c.sha.slice(0, 9)} ${c.subject}`).join('; ') + (more > 0 ? `; and ${more} more` : '');
    for (const [key, value] of Object.entries(picked)) console.log(`${key}=${typeof value === 'string' ? value : JSON.stringify(value)}`);
  } else if (command === 'next') {
    // next <head> <code> <code's Tests run json, or null> <no code since the last nightly> <ls-remote text> <releases json> <compare status or ''>
    // <main's finished Tests runs json, newest first> <the commits left out, json> < head and every commit under it, one a line: GITHUB_OUTPUT lines.
    const [head, code, tests, docs, lsRemote, releases, compare, full, left] = args;
    const runs = JSON.parse(full), here = new Set((await input()).split('\n'));
    const list = JSON.parse(releases), names = draft => list.filter(r => r.isDraft === draft).map(r => r.tagName);
    const answer = nextNightly({ head, code, tests: JSON.parse(tests), docs: docs === 'true', tags: parseTags(lsRemote),
      released: names(false), drafts: names(true), compare: compare || null, full: fullRun(runs), fullHere: fullRun(runs.filter(r => here.has(r.headSha))), left: JSON.parse(left) });
    console.log(answer.stop ? `go=false\nstop=${answer.stop}${answer.missed ? '\nmissed=true' : ''}` : `go=true\nversion=${answer.version}\ntag=${answer.tag}\nlast=${answer.last ?? ''}`);
  } else if (command === 'newest') {
    // newest <releases json> [version]: the newest published release's tag (stable or nightly, any x.y.z), or with a
    // version the newest below it; or nothing.
    const released = JSON.parse(args[0]).filter(r => !r.isDraft).map(r => r.tagName);
    console.log((args[1] ? newestBelow(released, args[1]) : newestRelease(released)) ?? '');
  } else if (command === 'publish-check') {
    // publish-check <tag> <head> <releases json> <compare to newest, or ''> <compare to main>: the refusal, exit 1; or nothing.
    const [tag, head, releases, compare, onMain] = args;
    const refusal = publishCheck({ tag, head, released: JSON.parse(releases).filter(r => !r.isDraft).map(r => r.tagName), compare: compare || null, onMain: onMain || null });
    if (refusal) { console.log(refusal); process.exitCode = 1; }
  } else if (command === 'check-draft') {
    // check-draft <version> <assets json> <sha256sum out> <sha512sum out> <latest.yml> <latest-linux.yml> <SHA256SUMS-x64>
    // <-arm64> <-linux-x64> <latest-mac.yml> <SHA256SUMS-mac-x64> <-mac-arm64>: the sums of the downloaded installers, then the files' text.
    const [version, assets, sums256, sums512, ...texts] = args, hashes = {};
    const sums = text => text.split('\n').map(l => /^([0-9a-f]+) [ *](.+)$/.exec(l.trim())).filter(Boolean);
    for (const [, hex, name] of sums(sums256)) (hashes[name] ??= {}).sha256 = hex;
    for (const [, hex, name] of sums(sums512)) (hashes[name] ??= {}).sha512 = Buffer.from(hex, 'hex').toString('base64');
    const names = ['latest.yml', 'latest-linux.yml', 'SHA256SUMS-x64', 'SHA256SUMS-arm64', 'SHA256SUMS-linux-x64', 'latest-mac.yml', 'SHA256SUMS-mac-x64', 'SHA256SUMS-mac-arm64'];
    const problems = checkDraft(version, JSON.parse(assets), Object.fromEntries(names.map((name, i) => [name, texts[i] ?? ''])), hashes);
    for (const problem of problems) console.log(`::error::${problem}`);
    if (problems.length) process.exitCode = 1;
  } else if (command === 'notes') {
    // notes <last nightly's whats-new.mjs, or ''> <the coming whats-new.mjs> [given lines] [commit subjects, one a line]: the JSON list.
    console.log(JSON.stringify(notesOr(nightlyNotes(await listOf(args[0]), await listOf(args[1])), args[2] ?? '', (args[3] ?? '').split('\n'))));
  } else if (command === 'whats-new') {
    console.log(whatsNewSource(args[0], JSON.parse(args[1])));
  } else if (command === 'body') {
    // body <notes json> <the commit built> <the commits left out, json>
    console.log(releaseBody(JSON.parse(args[0]), args[1], JSON.parse(args[2])));
  } else if (command === 'mac-note') {
    // mac-note <the draft's { assets, body } json>: its body with the missing Mac chips named, or nothing when it is right as it is.
    const { assets, body } = JSON.parse(args[0]), noted = macNote(body, assets);
    if (noted.trimEnd() !== body.trimEnd()) console.log(noted.trimEnd());
  } else {
    throw new Error('usage: nightly.mjs last|newest|pick|next|notes|whats-new|body|mac-note|check-draft|publish-check ...');
  }
}
