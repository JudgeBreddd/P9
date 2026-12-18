// The black box: one JSON line per event (start, stop, crash, gone, hang, recovered) in p9-events.jsonl, so a crash, a
// kill or a hang leaves a record that the next start and doctor can read. CommonJS with only fs, path and os, so
// start.cjs loads it before anything that could fail at import. Nothing here throws, whatever the file holds.
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');

// lastSeen: on a crash no-stop, the time of the dead run's last line, which dates a kill no one saw.
// exe: an escaped process's program name, never its path. cap: an agent tree's memory cap, so a missed agent-mem
// pressure line can be told from a cap that was never read.
const FIELDS = ['at', 'proc', 'pid', 'version', 'kind', 'reason', 'exitCode', 'stack', 'chat', 'turn', 'tool', 'mem', 'cap', 'cpu', 'freeMem', 'lastSeen', 'exe'];
const LOG_MAX = 5 * 1024 * 1024;
// The home folder as ~, as written natively, with forward slashes, and in a file URL (Windows stacks: file:///C:/Users/...).
const hide = (text) => {
  try {
    const home = os.homedir(), forward = home.replaceAll('\\', '/');
    if (typeof text !== 'string' || !home) return text;
    for (const form of new Set([home, forward, encodeURI(forward)])) text = text.split(form).join('~');
  } catch {}
  return text;
};
// A quoted run with a space or a slash in it, or a long one, becomes '…': an error can quote what it read (JSON.parse
// quotes its input, so an agent's words, apostrophes and all) or a path in the workspace, never a line here. A short
// one-word quote (a module name, a code) is kept for the cause; the stack still names P9's own files.
const unquote = (text) => typeof text !== 'string' ? text
  : text.replace(/(^|[\s(,:=[])(["'`])((?:(?!\2)[^\n])*)\2/g, (all, before, mark, inner) => /[\s/\\]/.test(inner) || inner.length > 80 ? before + mark + '…' + mark : all);
let version = null, writes = 0;
// This process's start lines, by file and proc: a file moved to .1 mid-run gets them again, so the next start still finds the run.
const starts = new Map();

// Over LOG_MAX the file moves to .1 and the next line starts a new one, as trimLog keeps daemon.log.
// ponytail: a rename, not trimLog's copy and truncate: sync, and only this process writes the file.
function trim(file) {
  try { if (fs.statSync(file).size > LOG_MAX) { fs.renameSync(file, file + '.1'); return true; } } catch {}
  return false;
}

// Never throws: a full disk or a locked file must not take P9 down with it. The line is dropped instead.
function record(file, event) {
  try {
    const line = { at: new Date().toISOString(), pid: process.pid, version };
    for (const key of FIELDS) if (event[key] !== undefined) line[key] = key === 'stack' || key === 'reason' ? unquote(hide(event[key])) : event[key];
    let text = JSON.stringify(line) + '\n';
    if (++writes % 100 === 0 && trim(file)) for (const [key, start] of starts) if (key.startsWith(file + '\n')) text = JSON.stringify(start) + '\n' + text;
    if (line.kind === 'start' && line.pid === process.pid) starts.set(file + '\n' + line.proc, line);
    if (line.kind === 'stop' && line.pid === process.pid) starts.delete(file + '\n' + line.proc);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.appendFileSync(file, text);
  } catch {}
}

// The file as events; a torn line or one that is not an object is skipped.
// ponytail: the whole file (at most LOG_MAX), so a run that wrote a lot is still found by its start.
function read(file) {
  try {
    return fs.readFileSync(file, 'utf8').split('\n').flatMap((text) => {
      try { const event = JSON.parse(text); return event && typeof event === 'object' ? [event] : []; } catch { return []; }
    });
  } catch { return []; }
}

// This run's start. Before it: a crash for the last run of this proc that never wrote stop (or its own crash), and a
// crash for each dump file in dumps newer than that run's start. Electron writes a dump for any of its processes.
// hosted: a host process waits on this one and writes gone when it dies (the Windows task's windows-host.ps1). A run with
// no stop and no gone there means the host was ended with it (a service restart, an update, a logoff or a shutdown end
// the whole task), so it is a stop with reason host-ended, not a crash: a throw writes its own crash, a kill leaves gone.
function open(file, { proc, version: own = null, dumps = null, hosted = false } = {}) {
  version = own;
  try {
    let last = null, lastSeen = null;
    for (const event of read(file)) {
      if (event.proc === proc && event.kind === 'start') { last = event; lastSeen = event.at; } else if (last && event.proc === proc && event.kind === 'gone') {
        last = { ...last, gone: true };
      } else if (last && event.pid === last.pid) {
        // Any line of that pid dates the run (desktop main writes window, gpu and utility lines too).
        lastSeen = event.at;
        if (event.proc === proc && (event.kind === 'stop' || event.kind === 'crash')) last = { ...last, ended: true };
      }
    }
    trim(file);
    if (last && !last.ended) record(file, hosted && !last.gone ? { proc, kind: 'stop', reason: 'host-ended', pid: last.pid, version: last.version, lastSeen }
      : { proc, kind: 'crash', reason: 'no-stop', exitCode: null, pid: last.pid, version: last.version, lastSeen });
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
  } catch {}
  record(file, { proc, kind: 'start' });
}

module.exports = { record, open, LOG_MAX };

// A service killed outright cannot write: whoever waited on it does, as `node events.cjs gone <file> [exitCode]`. On
// Linux that is the unit's ExecStopPost, which systemd gives SERVICE_RESULT and EXIT_STATUS (a clean stop is skipped);
// on Windows the Daemon-mode host (windows-host.ps1), with the exit code it read. Run as a file, by argv, not
// require.main: the daemon bundle inlines this module into an ES module, where require may not exist.
if (path.basename(process.argv[1] ?? '') === 'events.cjs' && process.argv[2] === 'gone' && process.argv[3]) {
  const result = process.env.SERVICE_RESULT, status = process.env.EXIT_STATUS, given = process.argv[4];
  if (result !== 'success') {
    const code = given !== undefined && /^-?\d+$/.test(given) ? Number(given) : /^\d+$/.test(status ?? '') ? Number(status) : null;
    record(process.argv[3], { proc: 'daemon', kind: 'gone', pid: null, exitCode: code, reason: result ? (result + ' ' + (status ?? '')).trim() : 'exit' });
  }
}
