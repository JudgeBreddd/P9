// A bare window that answers, on a real Mac, what P9's Mac build depends on: does a free signature open, does an update
// the app downloads itself open with no new approval, what does macOS ask, and can a background job read a saved login.
// With an `auto` file in its data folder it runs every step itself and quits (GitHub's Mac machines).
import { app, BrowserWindow, clipboard, ipcMain } from 'electron';
import { execFile } from 'node:child_process';
import { createHash } from 'node:crypto';
import { createReadStream, existsSync, openSync, readFileSync } from 'node:fs';
import { appendFile, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { bundleOf, swapAfterQuit, swapBlock, unpackApp } from './mac-swap.mjs';

const build = app.getVersion().split('.').pop(), here = import.meta.dirname, data = app.getPath('userData');
const bundle = bundleOf(process.execPath), log = path.join(data, 'report.jsonl'), LABEL = 'com.judgebreddd.p9.mac-test';
const payload = path.join(process.resourcesPath, 'next.zip');
const exec = (file, args) => new Promise((resolve) => execFile(file, args, { timeout: 120_000 }, (error, stdout, stderr) =>
  resolve({ code: error ? error.code ?? 1 : 0, out: String(stdout).trim(), err: String(stderr).trim() })));
const mark = async (file) => { const r = await exec('/usr/bin/xattr', ['-p', 'com.apple.quarantine', file]); return r.code ? 'none' : 'marked ' + r.out.split(';')[0]; };
const note = (step, fields) => appendFile(log, JSON.stringify({ build, step, ...fields }) + '\n');
const report = () => (existsSync(log) ? readFileSync(log, 'utf8') : '');

const steps = {
  read: async () => {},
  async folders() {
    const seen = {};
    for (const name of ['Desktop', 'Documents', 'Downloads']) {
      const at = Date.now();
      const result = await readdir(path.join(os.homedir(), name)).then(() => 'ok', (error) => error.code);
      seen[name] = { result, ms: Date.now() - at }; // a question holds the read until it is answered
    }
    await note('folders', seen);
  },
  async background() {
    const plist = path.join(os.homedir(), 'Library', 'LaunchAgents', LABEL + '.plist'), result = path.join(data, 'job.json');
    const domain = 'gui/' + process.getuid(), xml = (s) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;');
    await rm(result, { force: true });
    await mkdir(path.dirname(plist), { recursive: true });
    const added = await exec('/usr/bin/security', ['add-generic-password', '-U', '-a', 'p9', '-s', 'P9 Mac Test', '-w', 'test']);
    await writeFile(plist, `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict><key>Label</key><string>${LABEL}</string><key>ProgramArguments</key><array>${[process.execPath,
  path.join(here, 'job.mjs'), result].map((arg) => `<string>${xml(arg)}</string>`).join('')}</array>
<key>EnvironmentVariables</key><dict><key>ELECTRON_RUN_AS_NODE</key><string>1</string></dict><key>RunAtLoad</key><true/></dict></plist>\n`);
    try {
      const started = await exec('/bin/launchctl', ['bootstrap', domain, plist]);
      let job = null; // read until it parses: the file exists a moment before it is whole
      for (let i = 0; i < 480 && !job; i++) { await new Promise((resolve) => setTimeout(resolve, 250)); job = await readFile(result, 'utf8').then(JSON.parse).catch(() => null); }
      await note('background', { saved: added.code, started: started.code, startError: started.err || undefined, job: job ?? 'no answer in 2 minutes' });
    } finally {
      await exec('/bin/launchctl', ['bootout', domain + '/' + LABEL]);
      await rm(plist, { force: true });
      await exec('/usr/bin/security', ['delete-generic-password', '-s', 'P9 Mac Test']);
    }
  },
  async update() {
    const block = await swapBlock(bundle);
    if (block) throw new Error(block);
    // One real file from GitHub, then build 2 from this app's own copy over HTTP: publishing build 2 as a release could
    // offer it to every P9 on Nightly.
    const sample = path.join(data, 'sample.txt'), zip = path.join(data, 'build-2.zip');
    const get = async (url, file) => { const res = await fetch(url); if (!res.ok) throw new Error('download ' + res.status); await writeFile(file, Buffer.from(await res.arrayBuffer())); };
    const github = await get('https://github.com/JudgeBreddd/P9/releases/latest/download/SHA256SUMS-linux-x64', sample).then(() => mark(sample), (error) => error.message);
    const server = createServer((_, res) => createReadStream(payload).pipe(res));
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
    try { await get('http://127.0.0.1:' + server.address().port, zip); } finally { server.close(); }
    const sha = createHash('sha256').update(await readFile(zip)).digest('hex');
    if (sha !== (await readFile(path.join(process.resourcesPath, 'next.sha256'), 'utf8')).trim()) throw new Error('checksum');
    const next = await unpackApp(zip, path.join(data, 'update'));
    await note('update', { github, zip: await mark(zip), next: await mark(next) });
    swapAfterQuit({ app: bundle, next, old: path.join(data, 'previous.app'), log: openSync(path.join(data, 'swap.log'), 'a') });
    setTimeout(() => app.quit(), 300);
  },
  copy: async () => clipboard.writeText(report()),
};
const view = async () => ({ build, report: report(), blocked: Boolean(await swapBlock(bundle)), canUpdate: existsSync(payload) });

if (!app.requestSingleInstanceLock()) app.exit();
ipcMain.handle('step', async (_, name) => {
  let error;
  if (Object.hasOwn(steps, name)) await steps[name]().catch((e) => { error = 'Stopped: ' + e.message; return note(name, { error: e.message }); });
  return { ...await view(), error };
});
app.on('window-all-closed', () => app.quit());
// In a function: Electron is ready only once this file has loaded, so waiting for it at the top level waits forever.
async function start() {
  await app.whenReady();
  await mkdir(data, { recursive: true });
  const signature = (await exec('/usr/bin/codesign', ['-dv', bundle ?? process.execPath])).err;
  await note('open', { macOS: process.getSystemVersion(), chip: process.arch, translated: app.runningUnderARM64Translation, place: await swapBlock(bundle) ?? 'ok',
    mark: bundle && await mark(bundle), signature: /^Signature=.*$/m.exec(signature)?.[0], previousKept: existsSync(path.join(data, 'previous.app')),
    swap: await readFile(path.join(data, 'swap.log'), 'utf8').then((text) => text.trim(), () => undefined) });
  const window = new BrowserWindow({ width: 760, height: 720, webPreferences: { preload: path.join(here, 'preload.cjs'), sandbox: true } });
  await window.loadFile(path.join(here, 'index.html'));
  if (existsSync(path.join(data, 'auto'))) {
    const step = async (name) => { await steps[name]().catch((e) => note(name, { error: e.message })); };
    await step('folders'); await step('background');
    if (existsSync(payload)) await step('update');
    else {
      await window.webContents.executeJavaScript("window.proof.run('read').then(show)");
      await writeFile(path.join(data, 'window.png'), (await window.webContents.capturePage()).toPNG());
      await writeFile(path.join(data, 'finished'), '');
      app.quit();
    }
  }
}
start().catch((error) => { console.error(error); app.exit(1); });
