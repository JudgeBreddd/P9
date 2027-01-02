// The network shares Windows has mapped to a drive letter, for a signed-in phone's files: a real path there starts with the
// share's name, not the letter. A share of this computer is left out, as its folders open by their own path.
import { lookup } from 'node:dns/promises';
import os from 'node:os';
import { quietFfi } from '../../packages/files/index.mjs';
import { inReach } from './path-links.mjs';

let mpr;
// Windows' own list, which contacts no other computer: the share of each letter that has one, also while it is not connected (1201).
export async function connections() {
  mpr ??= quietFfi(async () => process.getBuiltinModule('node:ffi').dlopen('mpr.dll', {
    WNetGetConnectionW: { return: 'uint32', arguments: ['buffer', 'buffer', 'buffer'] },
  }).functions);
  const { WNetGetConnectionW } = await mpr;
  return [...'ABCDEFGHIJKLMNOPQRSTUVWXYZ'].flatMap((letter) => {
    const name = Buffer.alloc(4096), size = Buffer.alloc(4); size.writeUInt32LE(name.length / 2);
    const answer = WNetGetConnectionW(Buffer.from(letter + ':\0', 'utf16le'), name, size), share = name.toString('utf16le').split('\0')[0];
    return share && [0, 1201].includes(answer) ? [share] : [];
  });
}
// A name that cannot be looked up counts as this computer: its share stays closed. One lookup at a time for a name: a message may
// link many files of a drive whose computer is off, and each lookup holds one of the few threads that read the disk.
const looking = new Map();
function addresses(name) {
  if (!looking.has(name)) looking.set(name, lookup(name, { all: true }).catch(() => []).finally(() => looking.delete(name)));
  return looking.get(name);
}
async function thisComputer(share) {
  const bare = (address) => address.split('%')[0], own = Object.values(os.networkInterfaces()).flat().map((at) => bare(at.address));
  const at = await addresses(/^\\\\([^\\]+)/.exec(share)?.[1].toLowerCase() ?? '');
  return !at.length || at.some(({ address }) => address.startsWith('127.') || own.includes(bare(address)));
}
// Only the share this path lies in, so a drive whose computer is off slows no other. list: a test's stand-in for Windows' own.
export async function mappedShares(file, list = process.platform === 'win32' ? connections : () => []) {
  const shares = (await Promise.resolve().then(list).catch(() => [])).filter((share) => inReach(file, [share]));
  const own = await Promise.all(shares.map(thisComputer));
  return shares.filter((_, i) => !own[i]);
}
