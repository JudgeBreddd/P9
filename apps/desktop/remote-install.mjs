// Install P9 on a remote that has none (D15a, threat model row 67), at the first Connect
// to it. Since U6, pressing Connect is the yes (main.mjs setUp, threat model row 50 U6); updates stay with server-update.mjs (K1).
// One fixed script over the user's own ssh (BatchMode: keys or an agent, never a password prompt): it unpacks P9's source
// into ~/p9 there and runs install.sh --headless. Where an admin is needed it stops with what is missing, why, and the one
// command (P9_ADMIN lines); the window asks for the admin password and runs it again with that (threat model row I2).
import { execFile, spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, statSync } from 'node:fs';
import path from 'node:path';
import { stat } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { names } from './server-update.mjs';
// PASSWORD: one line, so the remote's read takes exactly it and the archive after it is untouched.
import { HOST, sshOptions, sshCall, PASSWORD } from './remote.mjs';
export { PASSWORD };
// Row 61 (commit C): a system package missing on this computer, installed with the admin password typed into the wizard.
// command: deps.mjs's own (adminCommand), run as admin without its leading sudo; the password is stdin's first line,
// as row I2's. -> { ok } | { error: 'wrong-password' | 'not-allowed' | 'admin-failed' | 'admin-refused' }.
// p9:admin-install's arguments: the package (tmux or ssh) and the password, nothing else.
export const adminArgs = (args) => Array.isArray(args) && args.length === 2 && ['tmux', 'ssh'].includes(args[0]) && PASSWORD(args[1]);
export function adminLocal(command, password, sh = 'sh') {
  if (typeof command !== 'string' || !command.startsWith('sudo ') || !PASSWORD(password)) return Promise.resolve({ error: 'admin-refused' });
  const root = command.replace(/(^|; |&& |\| )sudo /g, '$1');
  return new Promise((resolve) => {
    const child = execFile(sh, ['-c', TOOLS + '\nIFS= read -r p9_pw || true\nexec </dev/null\np9_admin "$1"', 'p9', root], { timeout: 600000 }, (error, out) => {
      const said = /^P9_ADMIN (wrong-password|not-allowed)$/m.exec(out ?? '')?.[1];
      resolve(error ? { error: said ?? 'admin-failed' } : { ok: true });
    });
    child.stdin.on('error', () => {});
    child.stdin.end(password + '\n');
  });
}

// The same release archives a packaged app's update downloads (apps/server/update.mjs ARCHIVE).
const ARCHIVE = 'https://github.com/JudgeBreddd/P9/archive/refs/tags/';
const VERSION = /^\d{1,4}\.\d{1,4}\.\d{1,4}(-[0-9A-Za-z.]{1,40})?$/;
const LIMIT_MS = 30 * 60_000, KEEP = 64 * 1024;
const quote = (text) => "'" + text.replace(/'/g, "'\\''") + "'";
// The tools needed before Node, their reasons and the admin step (apps/desktop/tools.sh, shared with install.sh).
const TOOLS = readFileSync(new URL('./tools.sh', import.meta.url), 'utf8');
// p9_newer A B: A is a later version than B (U8: an older app never replaces a newer P9 there). sort -V for the numbers; with
// the same numbers a release is later than its pre-release, as semver says and sort -V does not.
const NEWER = 'p9_newer() { [ "$1" != "$2" ] || return 1; if [ "${1%%-*}" = "${2%%-*}" ]; then case $1 in *-*) case $2 in *-*) ;; *) return 1 ;; esac ;; *) return 0 ;; esac; fi; '
  + '[ "$(printf \'%s\\n%s\\n\' "$1" "$2" | sort -V | tail -n 1)" = "$1" ]; }';
// The admin flow before anything is unpacked, shared by both scripts: the tools first (P9_ADMIN need and command, exit 5,
// or with the password, the command run as admin).
const toolsStep = (admin, slim) => [
  'p9_tools' + (slim ? ' slim' : '') + '; if [ -n "$P9_TOOLS_NEED" ]; then c=$(p9_install_command "$P9_TOOLS_PACKAGES")',
  admin ? '  if [ -n "$c" ]; then p9_admin "$c" || true; fi'
    : '  printf "%s" "$P9_TOOLS_NEED" | while IFS= read -r l; do echo "P9_ADMIN need $l"; done; if [ -n "$c" ]; then echo "P9_ADMIN command $c"; exit 5; fi',
  '  p9_tools' + (slim ? ' slim' : '') + '; [ -z "$P9_TOOLS_NEED" ] || { echo "P9_INSTALL missing-tools"; exit 4; }; fi',
];
// A slim P9 there (U8) runs as start's background daemon; stopped before a full install takes over its state folder.
// Its background marker goes too, so a connect meanwhile does not start it again (READ); a failed install puts it back.
const STOP_SLIM = 'z=; if [ -f "$s/run/start" ] && grep -qx slim=1 "$s/run/start"; then sh "$s/run/start" stop || { echo "P9_INSTALL busy"; exit 1; }; rm -f -- "$s/run/background"; z=1; fi';
const SLIM_BACK = ' || { if [ -n "$z" ]; then : > "$s/run/background"; fi; exit 1; }';

// The remote's script. version: null when this app's source comes over ssh's stdin, else the release to download there.
// A ~/p9 this install made (its marker file) gets the source unpacked over it and install.sh again; any other ~/p9 is left alone.
// keep: the remembered Yes to Keep P9 running there (keep.mjs): linger and the service. Otherwise --background (row I1): no
// linger, no service, until the person answers after the first connect.
// admin: stdin's first line is the admin password (row I2), read before anything else; install.sh gets it the same way.
// Tools a fresh install needs first (tar and gzip unpack the source) are checked here, before the unpack, with the same
// reasons install.sh gives: no command line or file ever holds the password.
// stdin: the source comes over stdin (this app's own); version then is only what it is, for the marker and the downgrade
// check (U8: ~/p9's marker holds the version it has; an older one stops with P9_INSTALL newer-there, exit 8, unless force).
// Files an earlier install unpacked that this source no longer has are removed (the marker's list, .p9-files), so nothing a
// newer version left stays; what install.sh built (node_modules, dist) was never in a list and stays.
export function script(version, keep = false, admin = false, { stdin = version === null, force = false } = {}) {
  if (version !== null && !VERSION.test(version)) throw new Error('remote-install-version');
  const source = stdin ? 'cat > "$t/p9.tar.gz"'
    : 'u=' + quote(ARCHIVE + 'v' + version + '.tar.gz') + '; if command -v curl >/dev/null; then curl -fsSL --proto =https -o "$t/p9.tar.gz" "$u"; '
      + 'elif command -v wget >/dev/null; then wget -q -O "$t/p9.tar.gz" "$u"; else echo "P9_INSTALL missing curl"; exit 4; fi';
  const flags = '--headless' + (keep ? '' : ' --background');
  return [
    'set -eu', 'd="$HOME/p9" s="$HOME/.local/share/p9" v=' + quote(version ?? '') + ' f=' + (force ? 1 : 0) + ' p9_pw=', TOOLS, NEWER,
    admin ? 'IFS= read -r p9_pw || true' : '',
    // A service that runs a P9 from another folder (the self-updated ~/.local/share/p9/source, a packaged app's) is the
    // install there. It is started if it is not running and never stopped; no second copy goes into ~/p9, so ~/.local/bin/p9 stays
    // on the copy the service runs. The connect after this updates it the normal way (server-update.mjs). The source this app
    // sent is read and dropped, so its sender ends. Done only once the service stays up for 3 s: one that does not (a node or
    // folder its unit or a drop-in names is gone) says service-broken (exit 10) after a line naming the journal, never done.
    // The window shows that line, so the label needs no text of its own (the shell budget ratchets). A service whose main.mjs is gone
    // owns nothing (p9_runs_other is false), so the install below goes on as on a machine with no P9.
    // XDG_RUNTIME_DIR as remote.mjs's startServer sets it: a non-tty ssh session can come without it.
    'if p9_runs_other "$d"; then echo "P9_INSTALL in-place"; ' + (stdin ? 'cat > /dev/null; ' : ''),
    '  export XDG_RUNTIME_DIR="${XDG_RUNTIME_DIR:-/run/user/$(id -u)}"; systemctl --user start p9-foundation.service || true',
    '  for i in 1 2 3; do sleep 1; systemctl --user is-active --quiet p9-foundation.service || { echo "The P9 already installed here does not stay running. See: journalctl --user -u p9-foundation"; echo "P9_INSTALL service-broken"; exit 10; }; done',
    '  echo "P9_INSTALL done"; exit 0; fi',
    'if [ -e "$d" ] || [ -L "$d" ]; then [ -f "$d/.p9-remote-install" ] || { echo "P9_INSTALL already-there"; exit 3; }',
    '  o=$(head -n 1 "$d/.p9-remote-install"); if [ -n "$o" ] && [ -n "$v" ] && [ "$f" != 1 ] && p9_newer "$o" "$v"; then echo "P9_INSTALL newer-there $o"; exit 8; fi',
    'else', ...toolsStep(admin, false).map((l) => '  ' + l), 'fi',
    // Our own ~/p9 gets this app's source over it every time, so a retry after an update runs the new install.sh, not the
    // one an older app left there.
    't=$(mktemp -d); trap \'rm -rf "$t"\' EXIT; ' + source + '; [ -d "$d" ] || { mkdir "$d"; : > "$d/.p9-remote-install"; }',
    // Only sh, cat, tar and grep: a remote missing tools gets here before an admin installs them (row I2), so no sed, sort, comm or cp.
    // Review 2 L1: the listing first, on its own: a bad or cut-short archive stops here, before the sweep removes anything.
    'tar -tzf "$t/p9.tar.gz" > "$t/list" || exit 1',
    // A running full P9 there is stopped before its files are replaced: its enabled unit otherwise restarts it from a half-built
    // ~/p9 (no node, no node_modules) and it can start before the build ends, on old code (fixed in 0.1.7). install.sh's
    // service step starts it again.
    'if command -v systemctl >/dev/null && systemctl --user is-active --quiet p9-foundation.service 2>/dev/null; then systemctl --user stop p9-foundation.service || { echo "P9_INSTALL busy"; exit 1; }; fi',
    'while IFS= read -r x; do x=${x#*/}; case $x in "" | */) ;; *) printf "%s\\n" "$x" ;; esac; done < "$t/list" > "$t/files"',
    'if [ -f "$d/.p9-files" ]; then grep -vxF -f "$t/files" -- "$d/.p9-files" | while IFS= read -r x; do case "/$x/" in */../* | //*) ;; *) rm -f -- "$d/$x" ;; esac; done; fi',
    'tar -xzf "$t/p9.tar.gz" -C "$d" --strip-components=1; cat "$t/files" > "$d/.p9-files"; echo "P9_INSTALL unpacked"',
    STOP_SLIM,
    (admin ? 'printf "%s\\n" "$p9_pw" | bash "$d/scripts/install.sh" ' + flags + ' --admin-stdin' : 'bash "$d/scripts/install.sh" ' + flags + ' </dev/null') + SLIM_BACK,
    // The version once its install worked; the slim P9 (U8) it replaced goes.
    'if [ -n "$v" ]; then printf "%s\\n" "$v" > "$d/.p9-remote-install"; fi; rm -rf -- "$s/remote"',
    'echo "P9_INSTALL done"',
  ].join('\n');
}

// U8 (threat model row 50 U8 and U9): the small Temporary P9. stdin is slimArchive's tar.gz (after the admin password line
// with admin). It goes into ~/.local/share/p9/remote, a hidden folder: no ~/p9, no source. Unpacked into a new folder beside
// the old one, install.sh --slim there (Node, the agents for this machine, tmux, the editor server, start), and only then
// swapped in whole, so nothing an earlier version had stays; then the old daemon stops and the next connect starts the new one.
// A remote with the full P9 (our ~/p9, or a start that is not slim) says P9_INSTALL full-there (exit 9): main runs the full
// install. An installed version newer than this one: P9_INSTALL newer-there (exit 8), unless force.
export function slimScript(version, admin = false, force = false) {
  if (!VERSION.test(version ?? '')) throw new Error('remote-install-version');
  const run = 'bash "$t/new/scripts/install.sh" --headless --background --slim "$d"';
  return [
    'set -eu', 's="$HOME/.local/share/p9"; d="$s/remote" v=' + quote(version) + ' f=' + (force ? 1 : 0) + ' p9_pw=', TOOLS, NEWER,
    admin ? 'IFS= read -r p9_pw || true' : '',
    // So is a P9 service unit (an install from a clone or a packaged app writes one, and no run/start without --headless).
    'if [ -f "$HOME/p9/.p9-remote-install" ] || [ -f "$HOME/.config/systemd/user/p9-foundation.service" ] || { [ -f "$s/run/start" ] && ! grep -qx slim=1 "$s/run/start"; }; then echo "P9_INSTALL full-there"; exit 9; fi',
    'o=$(cat "$d/.p9-version" 2>/dev/null || true); if [ -n "$o" ] && [ "$f" != 1 ] && p9_newer "$o" "$v"; then echo "P9_INSTALL newer-there $o"; exit 8; fi',
    ...toolsStep(admin, true),
    'mkdir -p -- "$s"; t=$(mktemp -d "$s/.remote-XXXXXX"); trap \'rm -rf "$t"\' EXIT; mkdir "$t/new"',
    'cat > "$t/p9.tar.gz"; tar -xzf "$t/p9.tar.gz" -C "$t/new"; rm -f -- "$t/p9.tar.gz"; printf "%s\\n" "$v" > "$t/new/.p9-version"; echo "P9_INSTALL unpacked"',
    admin ? 'printf "%s\\n" "$p9_pw" | ' + run + ' --admin-stdin' : run + ' </dev/null',
    'if [ -d "$d" ]; then mv -- "$d" "$t/old"; fi; mv -- "$t/new" "$d"',
    // The daemon the old folder ran (its files are in $t/old until this script ends); the next connect starts the new one.
    'sh "$s/run/start" stop || echo "The P9 running there stops on its own 5 minutes after its last client; the new one starts then."',
    'echo "P9_INSTALL done"',
  ].join('\n');
}

// U8: the files of a daemon folder (bundle-daemon.mjs bundleDaemon's out, or a packaged app's resources/daemon) that make the
// slim Temporary P9, as tar.gz with no top folder. Named one by one: never the folder's own node binary, the agents' native
// packages of this computer's platform (the remote fetches its own, agents.mjs), or anything else in it.
export const SLIM = ['apps/server', 'apps/desktop/tools.sh', 'apps/desktop/editor-host.mjs', 'scripts/install.sh', 'scripts/background.sh',
  'scripts/deps.mjs', 'scripts/install-editor.mjs', 'scripts/agents.mjs', 'node_modules/@agentclientprotocol', 'node_modules/@openai/codex',
  'node_modules/@anthropic-ai/claude-agent-sdk', 'packages', 'package.json', 'agents.json', 'LICENSE', 'NOTICES.md'];
// Inside them, only what runs: no package's README, changelog or other notes, type declarations or source maps (the slim
// P9 carries only what chat and the ssh editor need). Licence and notice files stay.
const NOT_RUN = /(^|\/)(readme|changelog|history|contributing)[^/]*$|\.(d\.[cm]?ts|map)$/i;
const DOC = /\.(md|markdown)$/i, LEGAL = /(^|\/)(licen[cs]e|notice|copying)[^/]*$/i;
// U8: the folder the slim archive is made from. A packaged app has it (resources/daemon, bundleDaemon's out, with agents.json);
// an unpackaged one builds it from this checkout (bundle-daemon.mjs slimBundle; rolldown is a dev dependency) into temp, and
// main.mjs removes it after (built). null: neither, so the full install runs, as before U8. main.mjs passes its app's facts:
// packaged (app.isPackaged or P9_PACKAGED=1), resources (process.resourcesPath) and temp, a function giving
// app.getPath('temp'), read inside the try as before (a throw there means the full install).
export async function slimSource({ packaged, resources, temp }) {
  const folder = path.join(resources ?? '', 'daemon');
  if (packaged) return await stat(path.join(folder, 'agents.json')).then(() => ({ folder }), () => null);
  try {
    const { slimBundle } = await import('../../scripts/bundle-daemon.mjs');
    return { folder: await slimBundle(fileURLToPath(new URL('../../', import.meta.url)), temp()), built: true };
  } catch { return null; }
}
export function slimArchive(folder) {
  const present = SLIM.filter((name) => existsSync(path.join(folder, name)));
  if (!present.includes('agents.json') || !present.includes('apps/server')) throw new Error('slim-bundle-incomplete');
  // Named file by file, so the platform's tar (GNU, or bsdtar on Windows and macOS) never matches a pattern of its own. The names
  // go on tar's stdin, NUL-separated (review item 28): on the command line about 3000 of them passed Windows' 32 K limit.
  const files = present.flatMap((name) => statSync(path.join(folder, name)).isDirectory()
    ? readdirSync(path.join(folder, name), { recursive: true, withFileTypes: true }).filter((e) => !e.isDirectory())
      .map((e) => path.relative(folder, path.join(e.parentPath, e.name)).split(path.sep).join('/')) : [name])
    .filter((name) => LEGAL.test(name) || !(NOT_RUN.test(name) || DOC.test(name)));
  return run('tar', ['-czf', '-', '-C', folder, '--null', '-T', '-'], files.map((name) => name + '\0').join(''));
}

// This app's source as tar.gz for the script's stdin, one top folder (the script strips it). A git checkout sends its
// committed HEAD less its .gitattributes export-ignore files; a copy without .git (a synced folder) sends only what neither its
// .gitignore nor those export-ignore lines exclude (threat model row 67):
// private notes and agent files sit beside the source there and never go to a remote.
// ponytail: each .gitignore line becomes a plain tar --exclude, matched at any depth (a leading / is dropped, so an anchored
// line excludes more, never less); ! lines are skipped, so a re-included file stays out. Only the folder's top .gitignore.
export function sourceArchive(folder) {
  folder = path.resolve(folder);
  if (existsSync(path.join(folder, '.git'))) return run('git', ['-C', folder, 'archive', '--format=tar.gz', '--prefix=p9/', 'HEAD']);
  let ignored = [];
  try { ignored = readFileSync(path.join(folder, '.gitignore'), 'utf8').split('\n').map(l => l.trim().replace(/^\/+|\/+$/g, '')).filter(l => l && !l.startsWith('#') && !l.startsWith('!')); } catch {}
  // .gitattributes' export-ignore lines (tests, build notes, agent files): what git archive and GitHub's tag archive leave out.
  try { ignored.push(...readFileSync(path.join(folder, '.gitattributes'), 'utf8').split('\n').map(l => l.trim().split(/\s+/))
    .filter(([p, ...a]) => p && !p.startsWith('#') && a.includes('export-ignore')).map(([p]) => p.replace(/^\/+|\/+$/g, ''))); } catch {}
  const excludes = [...new Set(['node_modules', '.git', 'dist', '.env', '.env.*', '.cursor', ...ignored])].map(p => '--exclude=' + p);
  return run('tar', ['-czf', '-', ...excludes, '-C', path.dirname(folder), path.basename(folder)]);
}
function run(command, args, input) {
  const child = spawn(command, args, { stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'ignore'], windowsHide: true });
  child.on('error', (error) => child.stdout.destroy(error)); // no git or tar: installRemote stops ssh and the install fails
  if (input !== undefined) { child.stdin.on('error', () => {}); child.stdin.end(input); } // a tar that stopped early fails on its own
  return child.stdout;
}

// tell(event): { phase: 'running' | 'done' | 'failed' | 'already-there' | 'admin', line?, tail?, need?, command?, error? } for
// the window. archive: a readable stream of this app's source as tar.gz (a checkout's git archive), or null to have the
// remote download version. admin: the admin password (PASSWORD), written to ssh's stdin first; no event ever carries it.
// 'admin': an admin must install need (["name: reason"]) with command (no sudo in it, run as admin as shown); error
// 'wrong-password' after a password that sudo refused.
// slim (U8): archive is slimArchive's, version this app's; force: install over a newer version there.
// 'full-there' (U8): the remote has the full P9, so the slim one is not put beside it; main installs the full one instead.
// error 'newer-there' with server: the version there is newer than this one (U8).
export function installRemote({ host, ssh = 'ssh', version = null, archive = null, keep = false, admin = null, tell = () => {}, limit = LIMIT_MS, slim = false, force = false }) {
  if (typeof host !== 'string' || !HOST.test(host)) throw new Error('server-host-refused');
  if (admin !== null && !PASSWORD(admin)) throw new Error('remote-install-password');
  if (slim && !archive) throw new Error('slim-needs-archive');
  const command = 'sh -c ' + quote(slim ? slimScript(version, admin !== null, force === true)
    : script(version, keep === true, admin !== null, { stdin: !!archive, force: force === true }));
  return sshCall(spawn, ssh, host, [...sshOptions(), host, command], { stdio: ['pipe', 'pipe', 'pipe'] }).then((child) => new Promise((resolve) => {
    let tail = '', done = false;
    const finish = (event) => { if (done) return; done = true; clearTimeout(timer); tell(event); resolve(event); };
    const timer = setTimeout(() => { child.kill(); finish({ phase: 'failed', error: 'timed-out', tail: names(tail.split('\n')).join('\n') }); }, limit);
    const take = (chunk) => {
      tail = (tail + chunk).slice(-KEEP);
      const line = tail.trimEnd().split('\n').pop();
      if (line && !done) tell({ phase: 'running', line: names([line])[0] });
    };
    child.stdout.setEncoding('utf8'); child.stderr.setEncoding('utf8');
    child.stdout.on('data', take); child.stderr.on('data', take);
    child.once('error', () => finish({ phase: 'failed', error: 'ssh-failed' }));
    child.stdin.on('error', () => {});
    if (admin !== null) child.stdin.write(admin + '\n');
    if (archive) { archive.on('error', () => child.kill()); archive.pipe(child.stdin); } else child.stdin.end();
    child.once('close', (code) => {
      const shown = names(tail.trimEnd().split('\n').slice(-12)).join('\n');
      const need = [...tail.matchAll(/^P9_ADMIN need (.+)$/gm)].map((m) => m[1]).slice(-20), said = /^P9_ADMIN command (.+)$/m.exec(tail)?.[1];
      if (code === 0 && tail.includes('P9_INSTALL done')) finish({ phase: 'done', tail: shown });
      else if (code === 3 && tail.includes('P9_INSTALL already-there')) finish({ phase: 'already-there' });
      else if (code === 8 && /^P9_INSTALL newer-there \S+$/m.test(tail)) finish({ phase: 'failed', error: 'newer-there', server: /^P9_INSTALL newer-there (\S+)$/m.exec(tail)[1].slice(0, 60) });
      else if (code === 9 && tail.includes('P9_INSTALL full-there')) finish({ phase: 'full-there' });
      else if (code === 5 && said) finish({ phase: 'admin', need, command: said });
      else if (code === 6 && tail.includes('P9_ADMIN wrong-password')) finish({ phase: 'admin', error: 'wrong-password' });
      else if (code === 7 && tail.includes('P9_ADMIN not-allowed')) finish({ phase: 'failed', error: 'not-allowed', tail: shown });
      else if (code === 10 && tail.includes('P9_INSTALL service-broken')) finish({ phase: 'failed', error: 'service-broken', tail: shown });
      else finish({ phase: 'failed', error: code === 255 ? 'server-unreachable' : 'install-failed', tail: shown });
    });
  }));
}
