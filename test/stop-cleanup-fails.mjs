// O300: a stop whose cleanup throws while desktop.json's unlink is still pending; no production fault controls.
// The unlink waits 1.5 s, and the close callback's closeAllConnections (before the unlink is awaited) throws once.
import fs from 'node:fs/promises';
import http from 'node:http';
import { syncBuiltinESMExports } from 'node:module';

const originalUnlink = fs.unlink;
fs.unlink = async (file, ...rest) => {
  if (String(file).endsWith('desktop.json')) await new Promise((resolve) => setTimeout(resolve, 1500));
  return originalUnlink(file, ...rest);
};
syncBuiltinESMExports();
const originalClose = http.Server.prototype.closeAllConnections;
let thrown = false;
http.Server.prototype.closeAllConnections = function (...args) {
  if (!thrown) { thrown = true; throw new Error('test: cleanup fails'); }
  return originalClose.apply(this, args);
};
await import('../apps/server/main.mjs');
