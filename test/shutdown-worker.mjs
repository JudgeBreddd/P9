// A disk-sync barrier in a disposable real daemon; no production fault controls.
import fs from 'node:fs/promises';
import { syncBuiltinESMExports } from 'node:module';

// Linux saves through fs/promises itself, a Mac through darwin.mjs's calls.
const pauseSaves = (calls) => {
  const originalOpen = calls.open;
  calls.open = async (...args) => {
    const handle = await originalOpen(...args);
    if (String(args[0]).includes('/.p9-save-')) {
      const sync = handle.sync.bind(handle);
      handle.sync = async () => {
        await new Promise((resolve) => {
          process.once('message', resolve);
          process.send('save-paused');
        });
        await sync();
      };
    }
    return handle;
  };
};
pauseSaves(fs);
if (process.platform === 'darwin') pauseSaves((await import('../packages/files/darwin.mjs')).calls);
syncBuiltinESMExports();
process.on('SIGTERM', () => process.send('signal-seen'));
await import('../apps/server/main.mjs');
