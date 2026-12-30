#!/usr/bin/env node
// `node --test` for CI's Linux shards, except that the files start in the order given. Node's command line sorts
// them by name, so a long file that came late ran on beside two empty slots, up to 100 s on a shard. test/shard.mjs prints
// a shard's files longest first; node:test's run({ files }) keeps that order. It is the same run() the command line calls,
// with the same slots (one less than the processors) and a process per file. Flags as in test.yaml's run(); any other is refused.
// node scripts/test-in-order.mjs --test [flags] files
import path from 'node:path';
import { run } from 'node:test';
import * as builtin from 'node:test/reporters';
import { finished } from 'node:stream/promises';
import { pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

const list = { type: 'string', multiple: true, default: [] };
const { values, positionals: files } = parseArgs({ allowPositionals: true, options: {
  test: { type: 'boolean' }, 'test-timeout': { type: 'string' }, 'test-force-exit': { type: 'boolean' }, 'test-concurrency': { type: 'string' },
  'test-reporter': list, 'test-reporter-destination': list, 'test-name-pattern': list, 'test-skip-pattern': list } });
const reporters = values['test-reporter'], to = values['test-reporter-destination'];
if (!files.length || !reporters.length || reporters.length !== to.length || to.some((d) => d !== 'stdout' && d !== 'stderr')) {
  console.error('test-in-order: needs test files, and --test-reporter with a --test-reporter-destination of stdout or stderr each');
  process.exit(2);
}
process.argv.splice(1, 1); // as under `node --test`: test/file-limit.mjs reads the files from here, and this script is none
// Each file's own process gets the flags as they were given, as the command line hands them on.
const execArgv = [...(values['test-force-exit'] ? ['--test-force-exit'] : []),
  ...['test-name-pattern', 'test-skip-pattern'].flatMap((flag) => values[flag].map((pattern) => `--${flag}=${pattern}`))];
process.exitCode = 1; // until the whole run's own summary says success
let written;
const setup = async (stream) => { // run() waits for this before it starts a file, so file-limit.mjs sees every file start
  const loaded = await Promise.all(reporters.map(async (name) => builtin[name] ?? (await import(pathToFileURL(path.resolve(name)).href)).default));
  written = Promise.all(loaded.map((reporter, i) => {
    const out = stream.compose(reporter);
    out.pipe(process[to[i]], { end: false });
    return finished(out);
  }));
};
const stream = run({ files, concurrency: Number(values['test-concurrency']) || true,
  timeout: Number(values['test-timeout']) || undefined, execArgv, setup });
stream.on('test:summary', ({ file, success }) => { if (!file) process.exitCode = success ? 0 : 1; });
for (const signal of ['SIGINT', 'SIGTERM']) process.on(signal, () => process.exit(1)); // the reporter's exit handler names what was left
await finished(stream, { writable: false });
await written;
// --test-force-exit ends this process too, once all it wrote is out.
if (values['test-force-exit']) {
  await Promise.all([process.stdout, process.stderr].map((s) => new Promise((resolve) => s.write('', resolve))));
  process.exit();
}
