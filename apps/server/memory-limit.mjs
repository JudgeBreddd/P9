// How much memory P9 may use on this machine, as shares of its RAM, and the one record of the user's pick: the p9.slice
// file systemd enforces. The installer writes that file and every daemon on this user account shares it, so the daemon
// reads and changes the file itself and keeps no second copy of the setting.
import { chmod, lstat, mkdir, readFile, readdir, rename, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import path from 'node:path';
import os from 'node:os';
import { childEnv } from './child-env.mjs';

const GiB = 2 ** 30;
export const AUTOMATIC = 50, LEAST = 25, MOST = 80;
// The least RAM left free for every other program. The quarter bound keeps a machine under 8 GB from holding back half of it.
export const reserveOf = (total) => Math.max(0.15 * total, Math.min(2 * GiB, 0.25 * total));
// P9's normal share: under it, another program's need for memory stops no chat.
export const shareOf = (total, cap = Infinity) => Math.min(cap, Math.max(0.33 * total, Math.min(4 * GiB, 0.5 * total)));

// Under the test home both the file and the reload are that home's: a test never touches this account's own limit.
export const sliceFile = (home = process.env.P9_TEST_HOME || os.homedir()) => path.join(home, '.config', 'systemd', 'user', 'p9.slice');
export const ENV_MARK = 'P9_MEMORY_MAX';
// The comment that tells P9's own value from one a person wrote: it counts only while it matches the MemoryMax under it.
const MARK = /^# P9 limit: (automatic|\d+%|P9_MEMORY_MAX)[ \t]*$/m;
const LINES = /^(?:# P9 limit: .*|Memory(?:High|Max)\s*=.*)\n?/gm;
const mega = (text) => (/^\d+M$/.test(text ?? '') ? Number.parseInt(text, 10) * 2 ** 20 : null);

// A pair of values an older P9 wrote for itself: 25% or no throttle with 33%, or a small machine's floors in megabytes.
// RAM reads a little differently between kernels, so a floor that was half of a small machine's RAM matches within 5%.
function past(high, max, total) {
  const near = (text, most, share) => { const n = mega(text); return n != null && (n === most || (share * total < most && Math.abs(n - share * total) <= 0.05 * share * total)); };
  return (high === 'infinity' || high === '25%' || near(high, 3 * GiB, 0.4)) && (max === '33%' || near(max, 4 * GiB, 0.5));
}

// What a slice file's text says. kind: automatic, percent (the user's pick), env (P9_MEMORY_MAX at the install) or other (a
// person's own value, never changed). past: one of P9's own older values, so it may be brought up to date.
export function parseLimit(text, total = os.totalmem()) {
  const values = (key) => [...text.matchAll(new RegExp(`^${key}\\s*=\\s*(.*?)\\s*$`, 'gm'))].map((m) => m[1]);
  const highs = values('MemoryHigh'), maxes = values('MemoryMax'), high = highs[0] ?? 'infinity', max = maxes[0] ?? 'infinity';
  const own = highs.length < 2 && maxes.length === 1, mark = MARK.exec(text)?.[1];
  if (own && mark === ENV_MARK) return { kind: 'env', high, max };
  if (own && mark && high === 'infinity') {
    if (mark === 'automatic' && max === AUTOMATIC + '%') return { kind: 'automatic', high, max };
    if (mark === max) return { kind: 'percent', percent: Number.parseInt(max, 10), high, max };
  }
  if (own && !mark && past(high, max, total)) return { kind: 'automatic', past: true, high, max };
  return { kind: 'other', high, max };
}

// The file's text with only P9's three lines changed; every other line stays. percent: 0 is Automatic.
export function limitText(text, { percent = 0, high = 'infinity', max = (percent || AUTOMATIC) + '%', mark = percent ? percent + '%' : 'automatic' } = {}) {
  const base = text ?? '[Unit]\nDescription=P9: daemon, chats, terminals and editor host\n[Slice]\n';
  const rest = base.replace(LINES, ''), lines = `# P9 limit: ${mark}\nMemoryHigh=${high}\nMemoryMax=${max}\n`;
  return /^\[Slice\][ \t]*$/m.test(rest) ? rest.replace(/^\[Slice\][ \t]*\n?/m, () => `[Slice]\n${lines}`) : `${rest.replace(/\n*$/, '\n')}[Slice]\n${lines}`;
}

// The limit this machine's file gives, or { kind: 'none' } with no file. A drop-in that sets the memory wins over the file,
// and a linked file belongs to whatever made the link: both are a person's own value.
export async function readLimit({ file = sliceFile(), total = os.totalmem() } = {}) {
  const text = await readFile(file, 'utf8').catch(() => null);
  if (text == null) return { kind: 'none', text };
  const limit = { ...parseLimit(text, total), text };
  if ((await lstat(file)).isSymbolicLink()) return { ...limit, kind: 'other', past: false };
  for (const folder of [file + '.d', path.join(path.dirname(path.dirname(file)), 'user.control', path.basename(file) + '.d')])
    for (const name of await readdir(folder).catch(() => [])) {
      const drop = name.endsWith('.conf') ? await readFile(path.join(folder, name), 'utf8').catch(() => '') : '';
      if (/^\s*Memory(High|Max)\s*=/m.test(drop)) return { ...limit, kind: 'other', past: false, dropIn: path.join(folder, name) };
    }
  return limit;
}

// Whole or not at all: a half-written file would leave P9 with no limit at the next start.
export async function writeLimit(file, text) {
  await mkdir(path.dirname(file), { recursive: true });
  const next = `${file}.${process.pid}.new`;
  try { await writeFile(next, text, { mode: 0o600 }); await chmod(next, 0o600); await rename(next, file); }
  catch (error) { await rm(next, { force: true }).catch(() => {}); throw error; }
}

// systemd reads the file again, then puts it on the running slice. The reload alone does not: the kernel keeps the old limit
// until something starts in the slice, so an empty scope starts and ends there. Nothing of P9's restarts.
const ran = (...argv) => new Promise((resolve, reject) => execFile(argv[0], argv.slice(1), { env: childEnv(), timeout: 20_000 }, (error) => (error ? reject(error) : resolve())));
export async function reloadUnits() {
  if (process.env.P9_TEST_HOME) return;
  await ran('systemctl', '--user', 'daemon-reload');
  await ran('systemd-run', '--user', '--scope', '--quiet', '--collect', '--slice=p9.slice', '--', 'true');
}

// At the daemon's start: an update swaps P9's own files and never runs the installer, so a value an older P9 wrote is
// brought up to date here. Returns the values it replaced, or null when there was nothing to change. A failed reload puts the
// old text back, so the next start tries again.
export async function updateLimit({ file = sliceFile(), total = os.totalmem(), reload = reloadUnits } = {}) {
  const now = await readLimit({ file, total });
  if (!now.past) return null;
  await writeLimit(file, limitText(now.text));
  try { await reload(); } catch (error) { await writeLimit(file, now.text); throw error; }
  return { high: now.high, max: now.max };
}

// The user's pick. used: what P9 holds now that cannot be dropped, in bytes; a limit under it would make the kernel stop
// P9's programs at once, so it is refused. A failed reload puts the old text back, so the file and the slice agree.
export async function setLimit(percent, { file = sliceFile(), total = os.totalmem(), used = 0, reload = reloadUnits } = {}) {
  if (percent !== 0 && !(Number.isInteger(percent) && percent >= LEAST && percent <= MOST)) return { error: 'bad-request' };
  const now = await readLimit({ file, total });
  if (now.kind === 'none' || now.kind === 'env' || now.kind === 'other') return { error: 'limit-not-ours' };
  if (used * 1.1 > ((percent || AUTOMATIC) / 100) * total) return { error: 'limit-in-use' };
  await writeLimit(file, limitText(now.text, { percent }));
  try { await reload(); } catch { await writeLimit(file, now.text).catch(() => {}); return { error: 'limit-not-applied' }; }
  return {};
}

// What Settings shows. max: the file's own words for a limit P9 did not set; choices: each percentage a person can pick with what it gives here.
export async function describeLimit({ file = sliceFile(), total = os.totalmem() } = {}) {
  const { kind, percent = 0, max } = await readLimit({ file, total });
  const choices = [];
  for (let share = LEAST; share <= MOST; share += 5) choices.push({ percent: share, bytes: Math.round((share / 100) * total) });
  return { kind, percent, max: max ?? null, total, automatic: { percent: AUTOMATIC, bytes: Math.round((AUTOMATIC / 100) * total) }, choices };
}
