// Item 15 (v0.1.6 c13, threat model rows 60, 61): install.sh's dependency check, at install and at every update. Prints
// what this machine still needs, each with the reason, and never runs sudo itself: install.sh shows this, asks, then
// runs the --command line.
//   node scripts/deps.mjs [--headless]             the missing ones with their reasons; exit 3 if P9 cannot run without one
//   node scripts/deps.mjs [--headless] --command   the one command that installs them all (needs the admin password)
//   --update: an existing install; the window's needs count when this clone has an Electron (a headless one has none)
//   --place: first, a missing tmux comes from P9's own pinned build (row 60), no admin password; if that fails it is asked
// A server update (apps/server/update.mjs) imports this file for ensureDependencies(), so the check runs only when this
// file is the program node started.
import { cloneElectron, dependencies, ensureDependencies as systemDependencies, found, packageManager, placeTmux } from '../apps/server/deps.mjs';

// The update's whole check. First the service's Node (service-node.mjs, not in the slim bundle, so loaded here): if it cannot
// be moved this throws, the update stops before its swap, and the old P9 keeps running on its old Node.
export async function ensureDependencies(options = {}) {
  const { moveServiceNode, leftWords } = await import('./service-node.mjs');
  const root = (options.electron ?? cloneElectron()).replace(/\/node_modules\/electron\/dist\/electron$/, '');
  const node = process.platform === 'linux' ? await moveServiceNode({ root }).catch((error) => {
    const why = `Node was not updated, so P9 was not either: ${error.message.replace(/\.$/, '')}. Nothing changed; the P9 you have keeps running.`;
    throw Object.assign(new Error(why), { stack: why });
  }) : { moved: [], own: [], edited: [] };
  if (node.moved.length) console.log(`The service now names Node ${node.pinned}: ${node.moved.join(', ')}.`);
  const { placed, missing } = await systemDependencies(options);
  const why = leftWords(node).join(' '); // one item: the setup notice keeps one per id
  return { placed: [...node.moved.length ? ['node'] : [], ...placed],
    missing: [...why ? [{ id: 'node', why, command: '' }] : [], ...missing] };
}

if (import.meta.main) {
  const headless = process.argv.includes('--headless');
  if (process.argv.includes('--place') && process.platform === 'linux' && !await found('tmux')) {
    const placed = await placeTmux();
    console.error(placed === 'placed' ? "Downloaded tmux 3.8 for P9 into P9's own folder (checked against its pinned SHA-256)."
      : `P9's own tmux was not placed (${placed}); the system's tmux is asked for instead.`);
  }
  const manager = await packageManager();
  // A new install runs this before pnpm install, so there is no Electron yet: a desktop install asks for the window's
  // needs up front.
  const desktop = headless ? false : process.argv.includes('--update') ? undefined : true;
  const missing = (await dependencies({ manager, desktop })).filter((dependency) => dependency.admin);
  // ssh is for Server mode and Send to server only; everything else here stops P9 (tmux) or its window (sandbox).
  const required = missing.filter((dependency) => dependency.id !== 'ssh');

  if (process.argv.includes('--command')) {
    const packages = missing.filter((dependency) => dependency.package).map((dependency) => dependency.package);
    const commands = [...packages.length ? [manager.command + ' ' + packages.join(' ')] : [],
      ...missing.filter((dependency) => !dependency.package && dependency.command).map((dependency) => dependency.command)];
    // --root: the same command with no sudo in it, for install.sh's admin step, which runs it as admin (threat model row I2).
    // ponytail: drops "sudo " only where a command starts; MANAGERS and the sandbox line put it nowhere else.
    if (commands.length) console.log(process.argv.includes('--root') ? commands.join(' && ').replace(/(^|; |&& |\| )sudo /g, '$1') : commands.join(' && '));
  } else {
    for (const dependency of missing) {
      console.log(`- ${dependency.id}: ${dependency.why}` + (dependency.command ? '' : ' Install it with your package manager.'));
    }
    // 3, not 1: install.sh tells "P9 cannot run without these" (3) from the check itself failing (any other code).
    process.exitCode = required.length ? 3 : 0;
  }
}
