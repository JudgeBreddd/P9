// Persistent machine identity and hold state for this daemon, stored in the ledger prefs table.
import { randomUUID } from 'node:crypto';
import os from 'node:os';
import { MULTI_MACHINE_PROTOCOL, MACHINE_KINDS, MACHINE_KIND_ICON, MACHINE_ICON_SLUG, parseMachinePatch } from '../../packages/protocol/machine.mjs';

const inferKind = () => (process.platform === 'linux' && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY ? 'server' : 'desktop');

export function createMachine({ db, version, hostname = os.hostname(), defaultKind = inferKind() }) {
  db.exec('CREATE TABLE IF NOT EXISTS prefs (key TEXT PRIMARY KEY, value TEXT NOT NULL)');
  const getPref = (key) => db.prepare('SELECT value FROM prefs WHERE key = ?').get(key)?.value;
  const setPref = (key, value) => db.prepare('INSERT INTO prefs (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value').run(key, value);
  const delPref = (key) => db.prepare('DELETE FROM prefs WHERE key = ?').run(key);

  let id = getPref('machine-id');
  if (!id) {
    id = randomUUID();
    setPref('machine-id', id);
  }

  const read = () => {
    const savedKind = getPref('machine-kind');
    const kind = MACHINE_KINDS.includes(savedKind) ? savedKind : (MACHINE_KINDS.includes(defaultKind) ? defaultKind : 'desktop');
    const customName = getPref('machine-name') ?? '';
    const savedIcon = getPref('machine-icon') ?? '';
    const customIcon = savedIcon && MACHINE_ICON_SLUG.test(savedIcon) ? savedIcon : '';
    const hold = getPref('machine-hold') === 'on';
    return {
      id,
      name: customName || hostname,
      customName,
      hostname,
      kind,
      icon: customIcon || MACHINE_KIND_ICON[kind],
      customIcon,
      hold,
      version,
      protocol: MULTI_MACHINE_PROTOCOL,
    };
  };

  const update = (body) => {
    const patch = parseMachinePatch(body);
    if (!patch) return { status: 400, error: 'invalid-machine' };
    if ('hold' in patch) setPref('machine-hold', patch.hold ? 'on' : 'off');
    if ('name' in patch) {
      if (patch.name) setPref('machine-name', patch.name);
      else delPref('machine-name');
    }
    if ('kind' in patch) setPref('machine-kind', patch.kind);
    if ('icon' in patch) {
      if (patch.icon) setPref('machine-icon', patch.icon);
      else delPref('machine-icon');
    }
    return { status: 200, machine: read() };
  };

  return { read, update };
}
