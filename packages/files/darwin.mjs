// The Mac form of the file guard's walk. Linux anchors every step on /proc/self/fd with O_NOFOLLOW; macOS has no such
// folder, so each name is opened, listed, linked, renamed and deleted relative to its parent's open handle, with openat
// and its family. index.mjs talks to `calls`, which has the names of the node:fs/promises functions it uses on Linux.
// ponytail: node:ffi is experimental in Node 26.15 and these calls are synchronous; each one is a single name. The bytes go
// through Node's own file handles, off the main thread.
import { closeSync, constants } from 'node:fs';
import { open as openPath } from 'node:fs/promises';
import os from 'node:os';

// Loaded here, not imported: the installed daemon is one bundle, which hoists a static import above index.mjs's quietFfi.
const ffi = process.getBuiltinModule('node:ffi');

// openat and fcntl take their last argument through "...". An Apple chip passes those on the stack, never in a register,
// so the eight argument registers are filled first; an Intel chip passes them like any other argument.
const arm = process.arch === 'arm64';
const filler = (named) => (arm ? Array(8 - named).fill('int64') : []);
const zeros = (named) => (arm ? Array(8 - named).fill(0) : []);
// An Intel Mac keeps the calls with 64-bit file numbers under a second name.
const wide = (name) => (arm ? name : name + '$INODE64');

const libc = ffi.dlopen('/usr/lib/libSystem.B.dylib', {
  openat: { return: 'int32', arguments: ['int32', 'buffer', 'int32', ...filler(3), 'int32'] },
  fcntl: { return: 'int32', arguments: ['int32', 'int32', ...filler(2), 'buffer'] },
  [wide('fstatat')]: { return: 'int32', arguments: ['int32', 'buffer', 'buffer', 'int32'] },
  mkdirat: { return: 'int32', arguments: ['int32', 'buffer', 'uint16'] },
  linkat: { return: 'int32', arguments: ['int32', 'buffer', 'int32', 'buffer', 'int32'] },
  unlinkat: { return: 'int32', arguments: ['int32', 'buffer', 'int32'] },
  renameat: { return: 'int32', arguments: ['int32', 'buffer', 'int32', 'buffer'] },
  renameatx_np: { return: 'int32', arguments: ['int32', 'buffer', 'int32', 'buffer', 'uint32'] },
  [wide('fdopendir')]: { return: 'pointer', arguments: ['int32'] },
  [wide('readdir')]: { return: 'pointer', arguments: ['pointer'] },
  closedir: { return: 'int32', arguments: ['pointer'] },
  __error: { return: 'pointer', arguments: [] },
  clock_gettime_nsec_np: { return: 'uint64', arguments: ['int32'] },
}).functions;

const O_CLOEXEC = 0x1000000, AT_SYMLINK_NOFOLLOW = 0x20, RENAME_EXCL = 0x4, F_GETPATH = 50, PATH_MAX = 1024;

function failed(call, errno = ffi.getInt32(libc.__error())) {
  const code = Object.keys(os.constants.errno).find((key) => os.constants.errno[key] === errno) ?? 'EIO';
  return Object.assign(new Error(`${call}: ${code}`), { code, errno });
}
const check = (call, result) => { if (result === -1) throw failed(call); return result; };
// One name, never a path: a "/" would walk on from the handle with no check on the way.
const cString = (name) => {
  if (!name || name.includes('/') || name.includes('\0') || name === '..') throw new Error('unsafe-path');
  return Buffer.from(name + '\0');
};
const openAt = (folder, name, flags, mode = 0) =>
  check('openat', libc.openat(folder.fd, cString(name), flags | O_CLOEXEC, ...zeros(3), mode));

// A name inside an open folder. As text it reads /<name>, for a message or a test's fault.
export const at = (folder, name) => ({ folder, name, toString: () => '/' + name });

// Milliseconds on a clock that never jumps and counts through sleep (CLOCK_MONOTONIC_RAW), for the terminal's leases.
export const boot = () => Number(libc.clock_gettime_nsec_np(4)) / 1e6;

// The path an open file or folder has now, spelled as the disk spells it.
export async function where(handle) {
  const buffer = Buffer.alloc(PATH_MAX);
  check('fcntl', libc.fcntl(handle.fd, F_GETPATH, ...zeros(2), buffer));
  return buffer.toString('utf8', 0, buffer.indexOf(0));
}

export const calls = {
  // Opening /dev/fd/N copies the handle N, so this is one of Node's file handles on the file openat opened.
  async open({ folder, name }, flags, mode) {
    const fd = openAt(folder, name, flags, mode);
    try { return await openPath('/dev/fd/' + fd, flags & (constants.O_WRONLY | constants.O_RDWR)); }
    finally { closeSync(fd); }
  },
  async lstat({ folder, name }) {
    const stat = Buffer.alloc(144);
    check('fstatat', libc[wide('fstatat')](folder.fd, cString(name), stat, AT_SYMLINK_NOFOLLOW));
    const mode = stat.readUInt16LE(4), kind = mode & constants.S_IFMT;
    return { dev: Number(BigInt.asUintN(64, BigInt(stat.readInt32LE(0)))), mode, nlink: stat.readUInt16LE(6),
      ino: Number(stat.readBigUInt64LE(8)), uid: stat.readUInt32LE(16), size: Number(stat.readBigInt64LE(96)),
      mtimeMs: Number(stat.readBigInt64LE(48)) * 1000 + Number(stat.readBigInt64LE(56)) / 1e6,
      isFile: () => kind === constants.S_IFREG, isDirectory: () => kind === constants.S_IFDIR };
  },
  async mkdir({ folder, name }, mode) { check('mkdirat', libc.mkdirat(folder.fd, cString(name), mode)); },
  async link(from, to) { check('linkat', libc.linkat(from.folder.fd, cString(from.name), to.folder.fd, cString(to.name), 0)); },
  async unlink({ folder, name }) { check('unlinkat', libc.unlinkat(folder.fd, cString(name), 0)); },
  async rename(from, to) { check('renameat', libc.renameat(from.folder.fd, cString(from.name), to.folder.fd, cString(to.name))); },
};

// One atomic move that fails with EEXIST rather than replace a name.
export async function renameNoReplace(fromFolder, from, toFolder, to) {
  check('renameatx_np', libc.renameatx_np(fromFolder.fd, cString(from), toFolder.fd, cString(to), RENAME_EXCL));
}

// The names in an open folder. "." is opened again so the listing has its own place in the folder; closedir closes it.
export async function list(folder) {
  const fd = openAt(folder, '.', constants.O_RDONLY | constants.O_DIRECTORY);
  const dir = libc[wide('fdopendir')](fd);
  if (!dir) { const error = failed('fdopendir'); closeSync(fd); throw error; }
  const names = [];
  try {
    for (;;) {
      // readdir says "the end" and "it failed" alike with a null, told apart by errno.
      ffi.setInt32(libc.__error(), 0, 0);
      const entry = libc[wide('readdir')](dir);
      if (!entry) {
        const errno = ffi.getInt32(libc.__error());
        if (errno) throw failed('readdir', errno);
        return names;
      }
      const name = ffi.toBuffer(entry + 21n, ffi.getUint16(entry, 18)).toString('utf8');
      if (name !== '.' && name !== '..') names.push(name);
    }
  } finally { libc.closedir(dir); }
}
