// Opens the installed Windows app as a person would, with its network blocked, and uses Dev Focus: the editor server the
// installer carries is put in place at the first start, Ctrl+2 opens the editor, its terminal runs a command, and closing P9
// leaves no editor behind. For a throwaway Windows machine (GitHub's), P9 installed: windows-installer.yaml runs it on a
// fresh install and after an update. It turns the firewall on and adds a rule, and puts both back. Argument: a name for this run's screenshots.
import { execFileSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { mkdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { EDITOR_COMMIT, EDITOR_DIR } from '../apps/desktop/editor-host.mjs';

if (process.platform !== 'win32' || !process.env.RUNNER_TEMP) throw new Error('for-a-throwaway-windows');
const name = process.argv[2] ?? 'fresh', out = path.join(process.env.RUNNER_TEMP, 'editor-check');
const exe = path.join(process.env.LOCALAPPDATA, 'Programs', 'P9 Event Horizon', 'P9 Event Horizon.exe');
const server = path.join(EDITOR_DIR, 'codium-server'), typed = path.join(out, name + '-terminal.txt'), RULE = 'P9 editor check';
const powershell = (script) => execFileSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', "$ErrorActionPreference = 'Stop'; " + script], { encoding: 'utf8' }).trim();
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const until = async (what, ok, ms = 60000) => {
  const began = Date.now();
  let last;
  for (; Date.now() - began < ms; await sleep(500)) {
    try { if (await ok()) return console.log(`ok   ${what} (${Math.round((Date.now() - began) / 1000)} s)`); } catch (error) { last = error; }
  }
  throw new Error(`${what}: not in ${ms / 1000} s${last ? ', last: ' + last.message : ''}`);
};
const SITE = 'https://github.com/VSCodium/vscodium/releases';

await mkdir(out, { recursive: true });
if (existsSync(server)) throw new Error('the editor server is already here, so this would prove nothing: ' + server);
const off = powershell("(Get-NetFirewallProfile | Where-Object { $_.Enabled -ne 'True' }).Name -join ','");
powershell(`Set-NetFirewallProfile -All -Enabled True; $null = New-NetFirewallRule -DisplayName '${RULE}' -Direction Outbound -Action Block -Program '${exe}'`);
let app;
try {
  // A profile of its own, so the workflow's later steps start from the one they expect.
  app = await _electron.launch({ executablePath: exe, args: ['--user-data-dir=' + path.join(out, name + '-profile')], timeout: 120000 });
  for (const stream of ['stdout', 'stderr']) app.process()[stream]?.on('data', (chunk) => process.stdout.write('     p9: ' + chunk));
  const page = await app.firstWindow({ timeout: 120000 });
  await until('the editor server came with the app', async () => JSON.parse(await readFile(path.join(server, 'product.json'), 'utf8')).commit === EDITOR_COMMIT, 300000);
  // The machine is online and the app is not: nothing above can have come from the network.
  if (!(await fetch(SITE)).ok) throw new Error('this machine is offline, so the block below proves nothing');
  const reached = await app.evaluate(async ({ net }, url) => {
    const tries = { node: () => fetch(url, { signal: AbortSignal.timeout(15000) }), electron: () => net.fetch(url, { signal: AbortSignal.timeout(15000) }) };
    const got = [];
    for (const [each, go] of Object.entries(tries)) await go().then((r) => got.push(each + ' ' + r.status), () => {});
    return got.join();
  }, SITE);
  if (reached) throw new Error('the app reached the network: ' + reached);
  console.log('ok   the app has no network, and this machine has');

  // The wizard opens by itself with no agent signed in; skipped here as its own button does.
  await until('the window is on P9\'s daemon', async () => (await page.evaluate(() => window.p9.getStatus())).status === 'ok', 120000);
  await page.evaluate(() => localStorage.setItem('p9-welcome-skipped', '1'));
  await page.reload();
  await sleep(3000);
  await page.keyboard.press('Control+2');
  const devPage = () => app.windows().find((each) => each.url().startsWith('p9://dev/'));
  await until('Ctrl+2 opens Dev Focus', () => devPage()?.evaluate(() => !!window.devFocusReady && !!document.querySelector('.monaco-workbench')), 180000);
  await devPage().evaluate((file) => {
    const { v } = window.devFocus, terminal = v.window.createTerminal({ name: 'P9 check', shellPath: 'powershell.exe' });
    terminal.show();
    terminal.sendText(`Set-Content -LiteralPath '${file}' -Value ('p9-' + (40 + 2)); 'p9-' + (40 + 2) + '-done'`);
  }, typed);
  await until("the editor's terminal runs a command", async () => (await readFile(typed, 'utf8')).trim() === 'p9-42', 120000);
  await sleep(2000);
  await devPage().screenshot({ path: path.join(out, name + '-dev-focus.png') });
  const editors = () => powershell(`@(Get-CimInstance Win32_Process | Where-Object { $_.ExecutablePath -like '${server}\\*' }).Count`);
  if (editors() === '0') throw new Error('no editor server runs from ' + server);
  await app.close();
  app = null;
  await until('closing P9 leaves no editor behind', () => editors() === '0');
} catch (error) {
  for (const [i, each] of (app?.windows() ?? []).entries()) await each.screenshot({ path: path.join(out, `${name}-failed-${i}.png`), timeout: 10000 }).catch(() => {});
  throw error;
} finally {
  await Promise.race([app?.close().catch(() => {}), sleep(30000)]);
  powershell(`Remove-NetFirewallRule -DisplayName '${RULE}'` + (off ? `; Set-NetFirewallProfile -Name ${off} -Enabled False` : ''));
}
process.exit(0);
