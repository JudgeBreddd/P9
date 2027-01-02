// Loaded into a test's daemon (NODE_OPTIONS --import): while <P9_HOLD_OPEN>.on is there, opening a file named held.* says so
// (.waiting) and waits for .go, so a test can change the disk or remove a device between P9's check and its read. Looking up
// a folder named held-folder waits the same way.
import fsp from 'node:fs/promises';
import { existsSync, writeFileSync } from 'node:fs';
import { syncBuiltinESMExports } from 'node:module';

const { open, realpath } = fsp, at = process.env.P9_HOLD_OPEN;
const held = (real, name) => async (file, ...rest) => {
  if (name.test(String(file)) && existsSync(at + '.on')) {
    writeFileSync(at + '.waiting', '');
    while (!existsSync(at + '.go')) await new Promise((resolve) => setTimeout(resolve, 20));
  }
  return real(file, ...rest);
};
fsp.open = held(open, /[\\/]held\.\w+$/);
fsp.realpath = held(realpath, /[\\/]held-folder$/);
syncBuiltinESMExports();
