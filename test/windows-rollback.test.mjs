import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn, spawnSync } from 'node:child_process';
import { existsSync, realpathSync } from 'node:fs';
import { copyFile, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { root } from './helpers.mjs';

// O710: ending the task ends only conhost.exe. A launcher the installer started a moment before has no node.exe yet, so a
// rollback that ended node.exe alone let it start the daemon afterwards, over a p9.db being put back.
test('Windows rollback: a launcher that has not started its daemon yet is stopped before p9.db is put back', {
  skip: process.platform !== 'win32' && 'runs p9-launch.ps1 in Windows PowerShell',
  timeout: 180_000,
}, async (t) => {
  const base = realpathSync.native(await mkdtemp(path.join(os.tmpdir(), 'p9-rollback-')));
  const daemon = path.join(base, 'daemon', '1.0.0'), launch = path.join(base, 'launcher', 'p9-launch.ps1');
  for (const dir of [path.join(daemon, 'apps', 'server'), path.join(daemon, 'scripts'), path.dirname(launch), path.join(base, 'installers')]) await mkdir(dir, { recursive: true });
  await copyFile(path.join(root, 'scripts', 'launcher', 'p9-launch.ps1'), launch);
  await copyFile(process.execPath, path.join(daemon, 'node.exe'));
  await writeFile(path.join(base, 'daemon', 'current'), '1.0.0');
  await writeFile(path.join(daemon, '.complete'), '');
  await writeFile(path.join(daemon, 'package.json'), '{"type":"module"}');
  await writeFile(path.join(daemon, 'apps', 'server', 'ledger.mjs'), "export const rollbackLedger = () => 'the kept copy';\n");
  // The host as it is while it still compiles: running, with no node.exe.
  await writeFile(path.join(daemon, 'scripts', 'windows-host.ps1'), "[IO.File]::WriteAllText((Join-Path $PSScriptRoot 'starting'), ''); Start-Sleep 600\n");
  // A pwsh 7 step's module folders break Windows PowerShell; the real task has none of them.
  const env = { ...process.env, PSModulePath: (process.env.PSModulePath || '').split(';').filter((dir) => !/\\PowerShell\\/.test(dir)).join(';') };
  const shell = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const flags = ['-NoLogo', '-NoProfile', '-NonInteractive', '-ExecutionPolicy', 'Bypass'];
  const q = (text) => "'" + text.replaceAll("'", "''") + "'";
  // The kept installer and the app: a program that ends at once with 0.
  const installer = path.join(base, 'installers', '1.0.0.exe'), app = path.join(base, 'P9 Event Horizon.exe');
  const made = spawnSync(shell, [...flags, '-Command', `Add-Type -TypeDefinition 'public class P { public static int Main() { return 0; } }' -OutputType ConsoleApplication -OutputAssembly ${q(installer)}`], { env, encoding: 'utf8' });
  assert.ok(existsSync(installer), 'no stand-in installer: ' + made.stdout + made.stderr);
  await copyFile(installer, app);

  const payload = Buffer.from(JSON.stringify({ argv: ['node', 'main'] })).toString('base64');
  const starting = spawn(shell, [...flags, '-File', launch, '-Log', path.join(base, 'daemon.log'), '-Payload', payload], { env, stdio: 'ignore' });
  const ended = new Promise((resolve) => starting.once('exit', () => resolve(true)));
  t.after(async () => { starting.kill(); await ended; await rm(base, { recursive: true, force: true, maxRetries: 20, retryDelay: 250 }); });
  for (let i = 0; i < 600 && !existsSync(path.join(daemon, 'scripts', 'starting')); i++) await new Promise((resolve) => setTimeout(resolve, 100));
  assert.ok(existsSync(path.join(daemon, 'scripts', 'starting')), 'the launcher never reached its host');

  // The task commands do nothing here, so a P9 installed on this machine is left alone.
  const gone = spawnSync(shell, [...flags, '-Command', 'exit 0'], { env }).pid;
  const back = spawnSync(shell, [...flags, '-Command', 'function Stop-ScheduledTask {}; function Start-ScheduledTask {}; '
    + `& ${q(launch)} -Rollback -To 1.0.0 -From 1.1.0 -Arch x64 -App ${q(app)} -AppPid ${gone}; exit $LASTEXITCODE`], { env, encoding: 'utf8', timeout: 90_000 });
  const log = await readFile(path.join(base, 'rollback.log'), 'utf8');
  assert.equal(back.status, 0, log + back.stdout + back.stderr);
  const stopped = await Promise.race([ended, new Promise((resolve) => setTimeout(resolve, 5000, false))]);
  assert.ok(stopped, 'the starting launcher outlived the rollback and would start its daemon: ' + log);
  assert.match(log, /stopping powershell\.exe \d+[\s\S]*p9\.db rolled back from the kept copy/);
});
