// The black box: one JSON line per event (start, stop, crash, gone, hang, recovered) in p9-events.jsonl, so a crash, a
// kill or a hang leaves a record that the next start and doctor can read. CommonJS with only fs, path and os, so
// start.cjs loads it before anything that could fail at import.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// lastSeen: on a crash no-stop, the time of the dead run's last line, which dates a kill no one saw.
const FIELDS = ['at', 'proc', 'pid', 'version', 'kind', 'reason', 'exitCode', 'stack', 'chat', 'turn', 'tool', 'mem', 'cpu', 'freeMem', 'lastSeen'];
const LOG_MAX = 5 * 1024 * 1024, TAIL = 64 * 1024;
const home = os.homedir();
const hide = (text) => typeof text === 'string' && home ? text.split(home).join('~') : text;
let version = null, writes = 0;

// Over LOG_MAX the file moves to .1 and the next line starts a new one, as trimLog keeps daemon.log.
// ponytail: a rename, not trimLog's copy and truncate: sync, and only this process writes the file.
function trim(file) {
  try { if (fs.statSync(file).size > LOG_MAX) fs.renameSync(file, file + '.1'); } catch {}
}

// Never throws: a full disk or a locked file must not take P9 down with it. The line is dropped instead.
function record(file, event) {
  try {
    const line = { at: new Date().toISOString(), pid: process.pid, version };
    for (const key of FIELDS) if (event[key] !== undefined) line[key] = key === 'stack' || key === 'reason' ? hide(event[key]) : event[key];
    if (++writes % 100 === 0) trim(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, JSON.stringify(line) + '\n');
  } catch {}
}

// The file's last 64 KB as events; a torn or foreign line is skipped.
function tail(file) {
  try {
    const fd = fs.openSync(file, 'r');
    try {
      const size = fs.fstatSync(fd).size, length = Math.min(size, TAIL), buffer = Buffer.alloc(length);
      fs.readSync(fd, buffer, 0, length, size - length);
      const lines = buffer.toString('utf8').split('\n');
      if (size > length) lines.shift();
      return lines.flatMap((text) => { try { return [JSON.parse(text)]; } catch { return []; } });
    } finally { fs.closeSync(fd); }
  } catch { return []; }
}

// This run's start. Before it: a crash for the last run of this proc that never wrote stop (or its own crash), and a
// crash for each dump file in dumps newer than that run's start. Electron writes a dump for any of its processes.
function open(file, { proc, version: own = null, dumps = null } = {}) {
  version = own;
  let last = null, lastSeen = null;
  for (const event of tail(file)) {
    if (event.proc !== proc) continue;
    if (event.kind === 'start') { last = event; lastSeen = event.at; } else if (last && event.pid === last.pid) {
      lastSeen = event.at;
      if (event.kind === 'stop' || event.kind === 'crash') last = { ...last, ended: true };
    }
  }
  trim(file);
  if (last && !last.ended) record(file, { proc, kind: 'crash', reason: 'no-stop', exitCode: null, pid: last.pid, version: last.version, lastSeen });
  if (last && dumps) {
    let names = [];
    try { names = fs.readdirSync(dumps, { recursive: true }).filter((name) => String(name).endsWith('.dmp')); } catch {}
    for (const name of names) {
      try {
        const at = fs.statSync(path.join(dumps, name)).mtime;
        if (at > new Date(last.at)) record(file, { proc, kind: 'crash', reason: 'dump ' + path.basename(name), at: at.toISOString() });
      } catch {}
    }
  }
  record(file, { proc, kind: 'start' });
}

module.exports = { record, open, LOG_MAX };
