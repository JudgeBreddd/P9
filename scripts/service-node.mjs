// The Node an installed source checkout's service runs. An update swaps the checkout, but the unit names one Node binary
// by its version, so without this the new P9 would keep running on the old Node (CVE-2026-143945, fixed in 26.15.1).
//   node scripts/service-node.mjs             point this checkout's service at the Node install.sh pins
//   node scripts/service-node.mjs --restart   the same, then restart P9 and say which Node the running server is on
// An in-app update runs moveServiceNode() from the new version before its swap (scripts/deps.mjs ensureDependencies).
// Only a Node P9 itself downloaded (~/.local/share/p9/node-v<version>-linux-<arch>) is ever replaced, and only by a newer
// one; one the person chose is left and named, and so is a p9 command or start script they changed. The old Node stays on
// disk, and so does the pnpm install.sh put beside it.
import { execFile, execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, realpathSync } from 'node:fs';
import { chmod, readFile, readdir, rename, rm, stat, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { NODE_FIXED as FIXED, older } from '../apps/server/deps.mjs';
import { health } from '../apps/server/daemon-client.mjs';
import { unitPath } from './teh.mjs';

const here = fileURLToPath(new URL('..', import.meta.url)).replace(/\/$/, '');
const real = (file) => { try { return realpathSync(file); } catch { return path.resolve(file); } };
const run = (file, args, timeout) => new Promise((resolve) => execFile(file, args, { timeout, encoding: 'utf8' },
  (error, stdout, stderr) => resolve({ ok: !error, stdout, stderr })));
const versionOf = async (node) => /^v(\d+\.\d+\.\d+)/.exec((await run(node, ['--version'], 15_000)).stdout)?.[1] ?? null;
const reloadUnits = () => execFileSync('systemctl', ['--user', 'daemon-reload'], { stdio: ['ignore', 'ignore', 'inherit'], timeout: 30_000 });
// What an ExecStart line runs, quoted or not (a person writes their own drop-ins): { node, main }, or null when it is not P9.
// ponytail: one line, no \ continuation; node is the last word before main.mjs that is not an option.
function execStart(line, home) {
  const words = [...(/^\s*ExecStart\s*=\s*[-@:+!|]*(.*)$/.exec(line)?.[1] ?? '').matchAll(/"((?:[^"\\]|\\.)*)"|'([^']*)'|(\S+)/g)]
    .map(([, double, single, bare]) => unitPath((double ?? single ?? bare).replace(/(?<!%)%h/g, () => home)));
  const at = words.findIndex((word) => word.endsWith('/apps/server/main.mjs'));
  return at < 0 ? null : { main: words[at], node: words.slice(0, at).findLast((word) => !word.startsWith('-')) ?? null };
}
// The one that counts: systemd runs the last ExecStart, the unit first, then its drop-ins by name.
const runs = (texts, home) => texts.join('\n').split('\n').map((line) => execStart(line, home)).findLast(Boolean) ?? null;
const literal = (text) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// install.sh holds the one pin (version and SHA-256) and the download: it puts Node in P9's folder, checked, and prints
// where on its last line. Nothing is trusted until that Node has answered with the pinned version.
async function placeNode(source, pinned) {
  const placed = await run('bash', [path.join(source, 'scripts', 'install.sh'), '--place-node'], 8 * 60_000);
  const node = placed.stdout.trim().split('\n').at(-1);
  if (!placed.ok || !node.endsWith('/bin/node')) throw new Error((placed.stdout + placed.stderr).trim().split('\n').slice(-2).join(' ') || 'the download did not finish');
  if (await versionOf(node) !== pinned) throw new Error(`the Node at ${node} does not start`);
  return node;
}

// The text with P9's own older Node replaced by node: the program on Exec lines (not on a line that runs another P9 that is
// still there), and node's folder put before the old one on PATH, which keeps the pnpm beside the old one found.
function moved(text, { home, node, pinned, ours }) {
  const share = path.join(home, '.local', 'share', 'p9'), escaped = (value) => value.replaceAll('\\', '\\\\').replaceAll('"', '\\"').replaceAll('%', '%%').replaceAll('$', () => '$$');
  const prefixes = [...new Set([escaped(share), share, '%h/.local/share/p9'])].map(literal).join('|');
  const name = path.basename(path.dirname(path.dirname(node)));
  const swap = (line) => { let put = false; return line.replace(new RegExp(`(${prefixes})/node-v(\\d+\\.\\d+\\.\\d+)-linux-(?:x64|arm64)/bin(/node)?(?=["':\\s]|$)`, 'g'),
    (all, prefix, version, program) => !older(version, pinned) ? all : program ? `${prefix}/${name}/bin/node`
      : put || line.includes(`${prefix}/${name}/bin:`) ? all : (put = true, `${prefix}/${name}/bin:${all}`)); };
  return text.split('\n').map((line) => {
    if (/^\s*[#;]/.test(line)) return line;
    const main = execStart(line, home)?.main;
    return main && !ours(main) && existsSync(main) ? line : swap(line);
  }).join('\n');
}

// Whether a file is still exactly what install.sh wrote (write_command, write_start), whatever the values in it. The start
// script ends in tools.sh + background.sh: this version's, or the ones of an older release, by their SHA-256.
const STARTS = ['fe1496d6469d2d53293fda46dfc45cd08a52b7ea7997e1c2acf841f9611d2346', // 0.1.6 to 0.1.8
  '8a5efcf0e5da5eee58eab3500ccbde25d33060d7d8196829aa0807f16ec06678']; // from 0.1.9
const Q = String.raw`'(?:[^']|'\\'')*'`; // install.sh's q()
const COMMAND = new RegExp(String.raw`^#!/bin/sh\n# Written by P9's install\.sh: p9 doctor and P9's other commands\. P9's uninstall removes it\.\nexec ${Q} ${Q} "\$@"\n$`);
const START = new RegExp(String.raw`^#!/bin/sh\n# Written by P9's install\.sh: sh start \[up \| keep \| release \| deps \| stop \| restart\] \(scripts/background\.sh\)\.\nr=${Q} node=${Q} checkout=${Q}\n(?:slim=1\n)?workspace=${Q} recovery=${Q}\nPATH=${Q}; export PATH\n`);
const sum = (text) => createHash('sha256').update(text).digest('hex');
async function asWritten(name, text, source) {
  if (name === 'p9') return COMMAND.test(text);
  const head = START.exec(text)?.[0];
  if (!head) return false;
  const now = await Promise.all(['apps/desktop/tools.sh', 'scripts/background.sh'].map((file) => readFile(path.join(source, file), 'utf8').catch(() => '')));
  return [...STARTS, sum(now.join(''))].includes(sum(text.slice(head.length)));
}

// Whole or not at all: a full disk fails the copy beside the file, never the file itself.
async function replace(at, text, mode) {
  try { await writeFile(at + '.new', text, { mode }); await chmod(at + '.new', mode); await rename(at + '.new', at); }
  catch (error) { await rm(at + '.new', { force: true }).catch(() => {}); throw error; }
}

// root: the checkout the service runs (an update's new tree is built elsewhere: source). -> { units: [names], moved: [file names], node, own:
// [{ unit, node, version }] a Node the person chose that has the flaw FIXED names, edited: [{ file, node }] a p9 command or
// start script the person changed that still names P9's old Node, and the Node the service runs }. Throws, with every file
// as it was, when Node cannot be placed or a file cannot be written: the caller stops there and the running P9 is untouched.
export async function moveServiceNode({ root = here, source = here, home = os.homedir(), place = placeNode, reload = reloadUnits } = {}) {
  const pinned = JSON.parse(await readFile(path.join(source, 'package.json'), 'utf8')).engines.node;
  const directory = path.join(home, '.config', 'systemd', 'user'), files = [], own = [], units = [], edited = [];
  const mine = real(path.join(root, 'apps', 'server', 'main.mjs')), ours = (main) => real(main) === mine;
  for (const file of (await readdir(directory).catch(() => [])).filter((name) => name.endsWith('.service'))) {
    const unit = file.slice(0, -'.service'.length), dropins = file + '.d';
    const names = [file, ...(await readdir(path.join(directory, dropins)).catch(() => [])).filter((name) => name.endsWith('.conf')).sort().map((name) => path.join(dropins, name))];
    const texts = await Promise.all(names.map(async (name) => ({ name, file: path.join(directory, name), text: await readFile(path.join(directory, name), 'utf8').catch(() => '') })));
    const main = runs(texts.map((each) => each.text), home)?.main;
    if (main && ours(main)) { units.push({ unit, texts }); files.push(...texts); }
  }
  if (!units.length) return { units: [], moved: [], node: null, pinned, own, edited };
  const arch = process.arch === 'arm64' ? 'arm64' : 'x64', target = path.join(home, '.local', 'share', 'p9', `node-v${pinned}-linux-${arch}`, 'bin', 'node');
  const next = (text) => moved(text, { home, node: target, pinned, ours });
  // The other two files install.sh writes with a Node in them: the p9 command and a server's start script. Changed only while
  // they are P9's own text: one the person edited is theirs, and named.
  for (const [name, file] of [['p9', path.join(home, '.local', 'bin', 'p9')], ['start', path.join(home, '.local', 'share', 'p9', 'run', 'start')]]) {
    const text = await readFile(file, 'utf8').catch(() => '');
    if (next(text) === text || ![root, real(root)].some((folder) => text.includes(folder))) continue;
    if (await asWritten(name, text, source)) files.push({ name, file, text }); else edited.push({ file });
  }
  const changes = files.map((each) => ({ ...each, next: next(each.text) })).filter((each) => each.next !== each.text);
  if (changes.length) {
    const node = await place(source, pinned);
    if (node !== target) throw new Error(`Node was placed at ${node}, not ${target}`);
    const written = [];
    try {
      for (const { file, text, next } of changes) {
        const mode = (await stat(file)).mode & 0o777, at = real(file); // a linked drop-in stays a link
        await replace(at, next, mode);
        written.push({ at, text, mode });
      }
      // Here, not left to the update's swap: the swaps of 0.1.6 to 0.1.9 restart without a reload, so systemd would start the old line.
      await reload();
    } catch (error) {
      for (const { at, text, mode } of written) await replace(at, text, mode).catch(() => {});
      try { await reload(); } catch {} // back to the old lines
      throw error;
    }
  }
  // What each service runs now.
  let service = null;
  for (const { unit, texts } of units) {
    const { node } = runs(texts.map((each) => changes.find((change) => change.file === each.file)?.next ?? each.text), home);
    service ??= node;
    const version = node === target ? pinned : node && await versionOf(node);
    if (!version || older(version, FIXED)) own.push({ unit, node, version });
  }
  return { units: units.map((each) => each.unit), moved: changes.map((each) => each.name), node: changes.length ? target : null, pinned, own, edited: edited.map((each) => ({ ...each, node: service ?? target })) };
}
// What a person with their own Node, or their own version of one of P9's files, is told by the update's setup notice and by
// install.sh: the reason once, then what to do for each. The update keeps 1000 characters of it.
export const leftWords = ({ own, edited, pinned }) => own.length + edited.length
  ? [`Node 26 before ${FIXED} has a critical security flaw (CVE-2026-143945).`, ...own.map((each) => ownWords(each, pinned)), ...edited.map(editedWords)] : [];
const editedWords = ({ file, node }) => `You changed ${file}, so P9 left it as it is, and it still names an older Node. `
  + `In that file, put the Node P9's service runs: ${node}.`;
const ownWords = ({ unit, node, version }, pinned) => `P9's service ${unit} runs your own Node ${version ?? '(its version could not be read)'}${node ? ` at ${node}` : ''}. `
  + `P9 left your Node as it is: update it to ${pinned} or newer, then restart P9.`;

if (import.meta.main) {
  const result = await moveServiceNode().catch((error) => {
    console.log(`P9 was not moved to its new Node, and nothing was changed: ${error.message.replace(/\.$/, '')}. The P9 that is running was not restarted.`);
    process.exit(1);
  });
  for (const line of leftWords(result)) console.log(line);
  if (result.moved.length) {
    console.log(`P9's service now names Node ${result.pinned} (${result.node}). Changed: ${result.moved.join(', ')}. P9 uses it from its next restart.`);
  }
  if (process.argv.includes('--restart') && !result.units.length) {
    console.log(`No service of yours runs the P9 in ${here}, so nothing was restarted. Run this, with your workspace folder at the end if it is not ~/work: bash ${path.join(here, 'scripts', 'install.sh')}`
      + (existsSync(path.join(os.homedir(), '.local', 'share', 'p9', 'run', 'background')) ? ' --headless --background' : ''));
    process.exit(1);
  }
  for (const unit of process.argv.includes('--restart') ? result.units : []) {
    const state = path.join(process.env.XDG_RUNTIME_DIR ?? `/run/user/${process.getuid()}`, unit);
    const before = (await health(state).catch(() => null))?.boot;
    execFileSync('systemctl', ['--user', 'restart', unit], { stdio: 'inherit', timeout: 120_000 });
    let now = null;
    for (const end = Date.now() + 5 * 60_000; Date.now() < end && !now; await new Promise((resolve) => setTimeout(resolve, 500))) {
      const answer = await health(state).catch(() => null);
      if (answer && answer.boot !== before) now = answer;
    }
    if (!now) { console.log(`P9 restarted but does not answer yet. See: journalctl --user -u ${unit}`); process.exit(1); }
    console.log(`P9 ${now.version} is running on Node ${now.node ?? '(not reported)'}.`);
  }
}
