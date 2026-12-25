// The agents' logins for the real-agent tests: linked into the test's own home, never copied, and unlinked by name.
import fs from 'node:fs';
import path from 'node:path';

export const LOGINS = ['.claude', '.claude.json', '.codex', '.gemini', path.join('.config', 'antigravity')];
// The agents read the logins, and write their sessions and refreshed sign-ins, in the folder given.
export const linkLogins = (real, home) => {
  for (const name of LOGINS) if (fs.existsSync(path.join(real, name))) {
    fs.mkdirSync(path.dirname(path.join(home, name)), { recursive: true });
    fs.symlinkSync(path.join(real, name), path.join(home, name));
  }
};
// The links go first when a test ends, each by its own name, so removing the test's home never reaches a login folder.
export const unlinkLogins = (t, instance) => t.after(() => {
  for (const name of LOGINS) try { if (fs.lstatSync(path.join(instance.directory, name)).isSymbolicLink()) fs.unlinkSync(path.join(instance.directory, name)); } catch {}
});
