// A P9 on a Windows machine, reached through the user's own ssh. Its daemon listens on a named pipe that lets in only its own
// user (windows.mjs lockPipe), and Windows' ssh server forwards no pipe. So each connection here runs one ssh whose far end is
// a few lines of PowerShell that copy between that ssh and the pipe: no port is opened on either machine.
// PowerShell gets its lines as -EncodedCommand (base64), so cmd, PowerShell or a Unix shell as the login shell there reads
// them the same. Nothing the other machine said goes into them but the pipe's name, checked against PIPE.
import { spawn, execFile } from 'node:child_process';
import { chmod, mkdir, rm, writeFile } from 'node:fs/promises';
import net from 'node:net';
import path from 'node:path';
import { health } from '../server/daemon-client.mjs';
import { HOST, forwardPath, sshCall, sshOptions } from './remote.mjs';

const PIPE = /^\\\\\.\\pipe\\(p9-foundation-[0-9a-f]{20})$/;
export const powershell = (script) => 'powershell.exe -NoLogo -NoProfile -NonInteractive -InputFormat None -EncodedCommand ' + Buffer.from(script, 'utf16le').toString('base64');
// A first line that says it is Windows, then the desktop credentials of the P9 there, if one runs.
export const READ = "$ProgressPreference='SilentlyContinue'; 'P9_WINDOWS'; $f=Join-Path $env:LOCALAPPDATA 'P9\\runtime\\desktop.json'; if(Test-Path -LiteralPath $f){[IO.File]::ReadAllText($f)}";
// P9's own scheduled task (install-windows.ps1). It runs only while its user is signed in there.
export const START = "$ProgressPreference='SilentlyContinue'; $t=Get-ScheduledTask -TaskName 'P9 Foundation' -ErrorAction SilentlyContinue; "
  + "if(-not $t){'P9_START none'} else {try{$t|Start-ScheduledTask -ErrorAction Stop; 'P9_START ok'}catch{'P9_START failed'}}";
// The pipe's end stops it: the copy the other way may still wait on ssh, so it leaves without waiting for that one.
export const RELAY = (name) => "$ErrorActionPreference='Stop'; $p=New-Object IO.Pipes.NamedPipeClientStream('.','" + name + "',[IO.Pipes.PipeDirection]::InOut,[IO.Pipes.PipeOptions]::Asynchronous); $p.Connect(5000); "
  + "$in=[Console]::OpenStandardInput(); $out=[Console]::OpenStandardOutput(); $up=$in.CopyToAsync($p); $b=New-Object byte[] 65536; "
  + "while(($n=$p.Read($b,0,$b.Length)) -gt 0){$out.Write($b,0,$n); $out.Flush()}; [Environment]::Exit(0)";

const ask = (host, ssh, script, signal) => new Promise((resolve) => sshCall(execFile, ssh, host, [...sshOptions(), host, powershell(script)],
  { timeout: 60_000, maxBuffer: 65536, signal }, (error, out) => resolve(error ? '' : String(out).replaceAll('\r', ''))));

// 'ok' | 'none' (no P9 installed there) | 'failed'
export const startWindows = async (host, ssh = 'ssh') => /^P9_START (ok|none)$/m.exec(await ask(host, ssh, START))?.[1] ?? 'failed';

// -> { state, host, windows: true, close(), check() } as connectServer's, or null when the machine is not Windows. folder: where
// the credentials and the socket here go, removed by close(). Throws server-no-p9 or server-not-answering.
export async function connectWindows({ host, ssh = 'ssh', folder, signal }) {
  if (typeof host !== 'string' || !HOST.test(host)) throw new Error('server-host-refused');
  const said = await ask(host, ssh, READ, signal);
  if (!said.startsWith('P9_WINDOWS\n')) return null;
  let credentials;
  try { credentials = JSON.parse(said.slice(said.indexOf('\n'))); } catch { throw new Error('server-no-p9'); }
  const pipe = PIPE.exec(credentials?.socketPath)?.[1];
  if (!pipe || typeof credentials.cookie !== 'string' || typeof credentials.csrf !== 'string') throw new Error('server-no-p9');

  await mkdir(folder, { recursive: true, mode: 0o700 });
  await chmod(folder, 0o700);
  const socketPath = forwardPath(folder, 'daemon'), children = new Set(), ended = new AbortController();
  const relay = net.createServer({ pauseOnConnect: true }, async (client) => {
    client.on('error', () => {});
    const child = await sshCall(spawn, ssh, host, [...sshOptions(), host, powershell(RELAY(pipe))], { stdio: ['pipe', 'pipe', 'ignore'], signal: ended.signal }).catch(() => null);
    if (!child) return client.destroy();
    children.add(child);
    child.on('error', () => client.destroy()).once('close', () => { children.delete(child); client.destroySoon(); });
    child.stdin.on('error', () => {});
    client.once('close', () => child.kill());
    if (client.destroyed) return child.kill();
    client.pipe(child.stdin);
    child.stdout.pipe(client);
  });
  const close = async () => {
    ended.abort();
    const gone = [...children].map((child) => new Promise((resolve) => child.once('close', resolve)));
    relay.close();
    await Promise.all(gone);
    await rm(folder, { recursive: true, force: true });
  };
  const check = (ms = 10_000) => health(folder, ms);
  try {
    await new Promise((resolve, reject) => relay.once('error', reject).listen(socketPath, resolve));
    await writeFile(path.join(folder, 'desktop.json'), JSON.stringify({ cookie: credentials.cookie, csrf: credentials.csrf, socketPath }), { mode: 0o600 });
    // One try, with time for a login and PowerShell's own start.
    if ((await check(30_000).catch(() => null))?.status !== 'ok' || signal?.aborted) throw new Error('server-not-answering');
  } catch (error) { await close(); throw error; }
  return { state: folder, host, windows: true, close, check };
}
