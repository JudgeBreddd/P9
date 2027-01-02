// What a signed-in phone's linked file goes through, on the real disk: found by path-links.mjs, checked by server.mjs's own absTarget and
// devCheck (cut from its source), then read and saved by packages/files. A share of this computer never counts as a mapped drive, so
// here the lookup of a computer's name answers an address that is not this one's. list: the shares with a letter, Windows' own if left out.
import dns from 'node:dns/promises';
import { syncBuiltinESMExports } from 'node:module';
import { readFileSync } from 'node:fs';
import { realpath, stat } from 'node:fs/promises';
import path from 'node:path';
import * as links from '../apps/server/path-links.mjs';
import { connections, mappedShares } from '../apps/server/mapped-drives.mjs';
import { inside, rootRefused, wideFolderKind } from '../apps/server/mission.mjs';
import { guardedSave, isGuarded, lockedOn, namesOf, readFile } from '../packages/files/index.mjs';

export function notThisComputer() {
  const real = dns.lookup;
  dns.lookup = async () => [{ address: '192.0.2.7', family: 4 }]; syncBuiltinESMExports();
  return () => { dns.lookup = real; syncBuiltinESMExports(); };
}
export function phoneFile({ workspace, home, recovery, state, list = connections, server = new URL('../apps/server/server.mjs', import.meta.url) }) {
  const text = readFileSync(server, 'utf8').replaceAll('\r\n', '\n');
  const cut = (from) => { const at = text.indexOf(from), end = text.indexOf('\n  };\n', at); if (at < 0 || end < 0) throw new Error('not in server.mjs: ' + from); return text.slice(at, end + 6); };
  const mapped = (file) => mappedShares(file, list), given = { ...links, mappedShares: mapped, path, realpath, stat, isGuarded, lockedOn, namesOf, inside, rootRefused, wideFolderKind, workspace, recovery, state, ownership: null, ownProjectFiles: async () => false };
  const absTarget = new Function(...Object.keys(given), cut('const devCheck = async') + cut('const absTarget = async') + 'return absTarget;')(...Object.values(given));
  const o = { workspace, named: workspace, home, bases: [workspace], own: null, mine: [], loose: () => true, phone: true, mapped };
  const at = async (file, then) => { const target = await absTarget(file, links.linkFolders(o)); return target.error ? { error: target.error } : then(target, { privateRoot: target.privateRoot, opened: target.opened, workspace, wide: target.wide }); };
  return {
    find: (file) => links.resolvePath(file, o),
    read: (file) => at(file, (target, more) => readFile(target.root, target.file, more)),
    save: (file, hash, content) => at(file, (target, more) => guardedSave(target.root, target.file, hash, content, recovery, () => {}, more)),
  };
}
