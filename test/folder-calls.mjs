// Loaded before the daemon by a test (NODE_OPTIONS --import): writes down each file call and each program start that names a
// folder under P9_WATCH_FOLDER, in the file P9_WATCH_LOG, with the P9 code that made it. With P9_WATCH_HANG, a named pipe
// nobody writes to, opening such a folder waits there and holds its file thread, as a question of the system's left open does.
import cp from 'node:child_process';
import fs from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';
import { fileURLToPath } from 'node:url';

const folder = process.env.P9_WATCH_FOLDER, pipe = process.env.P9_WATCH_HANG, log = process.env.P9_WATCH_LOG, append = fs.appendFileSync;
const text = (value) => (value instanceof URL ? fileURLToPath(value) : Buffer.isBuffer(value) ? String(value) : value);
const under = (value) => { const at = text(value); return typeof at === 'string' && (at === folder || at.startsWith(folder + '/')); };
const note = (call, at) => append(log, JSON.stringify({ call, at: text(at), from: new Error().stack.split('\n').slice(3).filter((line) => line.includes('/apps/') || line.includes('/packages/')).slice(0, 6).map((line) => line.trim().replace(/^at /, '').replace(/file:\/\/\S*?\/(apps|packages)\//, '$1/')) }) + '\n');
const watched = (name, real) => Object.assign(function (...args) {
  const at = args.slice(0, 2).find(under);
  if (at !== undefined) note(name, at);
  return Reflect.apply(real, this, at !== undefined && pipe && name === 'promises.open' ? [pipe, 'r'] : args);
}, real);
for (const [where, calls] of [['', fs], ['promises.', fs.promises]]) for (const [name, real] of Object.entries(calls)) {
  if (typeof real !== 'function' || /^[A-Z_]/.test(name) || name === 'appendFileSync') continue;
  calls[name] = watched(where + name, real);
  if (real.native) calls[name].native = watched(where + name + '.native', real.native);
}
for (const name of ['spawn', 'spawnSync', 'execFile', 'execFileSync', 'exec', 'execSync', 'fork']) {
  const real = cp[name];
  cp[name] = Object.assign(function (...args) {
    const named = [args[0], ...args.flatMap((arg) => (Array.isArray(arg) ? arg : arg?.cwd ? [arg.cwd] : []))].find(under);
    if (named !== undefined) note(name, named);
    return Reflect.apply(real, this, args);
  }, real);
}
syncBuiltinESMExports();
