// B10: the daemon ships as two bundles plus the adapters' packages (no agent program: P9 runs the user's own), not a hoisted install of the whole workspace
// (0.1.3 unpacked 26,028 files under daemon/node_modules, every web dependency included). Each bundle sits at its old
// path, so every lookup relative to import.meta.url still resolves: windows-host.ps1 and adapterEntry from
// apps/server, and claude-agent-acp's import.meta.resolve('@anthropic-ai/claude-agent-sdk').
import { existsSync } from 'node:fs';
import { access, cp, mkdtemp, readFile, readdir, realpath, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { rolldown } from 'rolldown';

// Node's own lookup: the nearest node_modules/<name> above the package's real (pnpm store) folder.
async function packageDir(from, name) {
  for (let dir = await realpath(from); ; dir = path.dirname(dir)) {
    const candidate = path.join(dir, 'node_modules', name);
    if (await access(candidate).then(() => true, () => false)) return realpath(candidate);
    if (dir === path.dirname(dir)) throw new Error(`package-not-found:${name}`);
  }
}

async function bundle(input, file) {
  const warnings = [];
  const build = await rolldown({ input, platform: 'node', onLog: (level, log) => { if (level === 'warn') warnings.push(log.code + ': ' + log.message); } });
  // A warning (an import it could not resolve, say) fails the package instead of shipping a daemon that throws at runtime.
  if (warnings.length) throw new Error('bundle-warnings:\n' + warnings.join('\n'));
  const { output: [chunk] } = await build.write({ file, format: 'esm', codeSplitting: false });
  await build.close();
  return chunk.moduleIds;
}

// U8: what the slim Temporary P9 needs beside the bundles (remote-install.mjs SLIM): its install and start scripts, tmux's
// and the editor server's installers. Each imports only Node's standard library and these.
const SLIM_FILES = ['scripts/install.sh', 'scripts/background.sh', 'scripts/deps.mjs', 'scripts/install-editor.mjs',
  'apps/desktop/tools.sh', 'apps/desktop/editor-host.mjs', 'apps/server/process-tree.mjs', 'package.json', 'LICENSE'];

// Returns the notices of every package inlined into a bundle, which lose their
// own licence files; out/NOTICES.md gets them too.
export async function bundleDaemon(root, out) {
  for (const folder of ['apps', 'node_modules']) await rm(path.join(out, folder), { recursive: true }).catch((error) => { if (error.code !== 'ENOENT') throw error; });
  const modules = await bundle(path.join(root, 'apps', 'server', 'main.mjs'), path.join(out, 'apps', 'server', 'main.mjs'));
  // The P9 MCP relay runs as its own process beside main.mjs (chat.mjs). The daemon's teh.mjs (doctor, and the AppImage's
  // install-service.mjs) imports windows.mjs, daemon-client.mjs and child-env.mjs from here, and child-env.mjs imports deps.mjs (run8 caught
  // its absence: the doctor could not start). telemetry.mjs, memory.mjs and old-chats.mjs are worker threads, loaded by path (memory.mjs imports secret-rules.mjs, both import failures.mjs; old-chats.mjs imports memory.mjs). events.cjs runs on
  // its own when the daemon is gone (the unit's ExecStopPost, windows-host.ps1). All of them import
  // only Node's standard library and each other.
  for (const file of ['mcp-relay.mjs', 'windows.mjs', 'child-env.mjs', 'daemon-client.mjs', 'deps.mjs', 'agents.mjs', 'telemetry.mjs', 'memory.mjs', 'old-chats.mjs', 'checkpoint.mjs', 'failures.mjs', 'secret-rules.mjs', 'anymouse.mjs', 'update.mjs', 'pieces.mjs', 'ledger.mjs', 'process-tree.mjs', 'memory-limit.mjs', 'heartbeat.mjs', 'launchd.mjs', 'events.cjs']) await cp(path.join(root, 'apps', 'server', file), path.join(out, 'apps', 'server', file));
  // p9 doctor (scripts/doctor.mjs) runs from the daemon copy: it compares versions with update.mjs (which imports pieces.mjs,
  // windows.mjs and child-env.mjs) and reads the update state through rollback.mjs, which links an
  // issue through anymouse.mjs. Both import only Node's standard library and each other. It also reads the chat database's
  // schema (ledger.mjs, inlined in main.mjs, so copied whole), the slice name and limit (process-tree.mjs, memory-limit.mjs, which import only child-env.mjs and heartbeat.mjs) and
  // tests Server mode (desktop/remote.mjs, imports daemon-client.mjs). It updates the
  // server as the app does (desktop/server-update.mjs, imports daemon-client.mjs, update.mjs and pieces.mjs).
  for (const file of ['rollback.mjs', 'mac-swap.mjs', 'remote.mjs', 'server-update.mjs']) await cp(path.join(root, 'apps', 'desktop', file), path.join(out, 'apps', 'desktop', file));
  const modulesDir = path.join(out, 'node_modules');
  const claudeAcp = await packageDir(root, '@agentclientprotocol/claude-agent-acp');
  modules.push(...await bundle(path.join(claudeAcp, 'dist', 'index.js'), path.join(modulesDir, '@agentclientprotocol', 'claude-agent-acp', 'dist', 'index.js')));
  const sdk = await packageDir(claudeAcp, '@anthropic-ai/claude-agent-sdk');
  const codexAcp = await packageDir(root, '@agentclientprotocol/codex-acp');
  // codex-acp is already one bundle and runs the user's codex (CODEX_PATH); claude-agent-acp runs the user's claude
  // (CLAUDE_CODE_EXECUTABLE) and resolves the SDK, reading only its package.json (sdk.mjs itself is inlined).
  // claude-usage.mjs imports sdk.mjs at run time by path (the Claude 5 h meter), so it ships too; 0.3.293's sdk.mjs
  // imports only Node's standard library.
  const copies = [
    [claudeAcp, '@agentclientprotocol/claude-agent-acp', ['package.json', 'LICENSE']],
    [sdk, '@anthropic-ai/claude-agent-sdk', ['package.json', 'LICENSE.md', 'sdk.mjs']],
    [codexAcp, '@agentclientprotocol/codex-acp'],
  ];
  for (const [from, name, files] of copies) {
    if (!files) await cp(from, path.join(modulesDir, name), { recursive: true });
    else for (const file of files) await cp(path.join(from, file), path.join(modulesDir, name, file));
  }
  for (const file of SLIM_FILES) await cp(path.join(root, file), path.join(out, file));
  const packages = new Set(modules.flatMap((id) => /^(.*[\\/]node_modules[\\/](?:@[^\\/]+[\\/])?[^\\/]+)[\\/]/.exec(id)?.[1] ?? []));
  let notices = '# Packages bundled into the P9 daemon\n\nEach package below is inlined into resources/daemon; its notices follow.\n';
  for (const dir of [...packages].sort()) {
    const { name, version, license } = JSON.parse(await readFile(path.join(dir, 'package.json'), 'utf8'));
    notices += `\n## ${name}@${version} (${license ?? 'no licence field'})\n`;
    const own = (await readdir(dir)).filter((file) => /^(licen[cs]e|notice|copying)/i.test(file)).sort().map((file) => path.join(dir, file));
    // A package that ships without its licence file: its project's text, kept in third-party/.
    const kept = path.join(root, 'third-party', name + '-LICENSE.md');
    for (const file of own.length || !existsSync(kept) ? own : [kept]) notices += `\n### ${path.basename(file)}\n\n${(await readFile(file, 'utf8')).trim()}\n`;
  }
  await writeFile(path.join(out, 'NOTICES.md'), notices);
  return notices;
}

// U8: a slim Temporary P9 built from this checkout (an unpackaged app; a packaged one has its resources/daemon), in a new
// folder under parent. -> the folder, for remote-install.mjs slimArchive; the caller removes it.
export async function slimBundle(root, parent) {
  const out = await mkdtemp(path.join(parent, 'p9-slim-'));
  await bundleDaemon(root, out);
  await cp(path.join(root, 'packages'), path.join(out, 'packages'), { recursive: true });
  return out;
}

