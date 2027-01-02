// The parent folders the user allowed in Settings > Chat Focus: in Auto, a front chat's worker starts in any folder under one
// without asking. Kept in the daemon's database, never in settings.json, which an agent may edit.
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { lockedName, touchesPrivate } from '../../packages/files/index.mjs';
import { wideFolderKind, inside } from './mission.mjs';
import { networkPath } from './path-links.mjs';
import { FRONT_NAME } from './agents.mjs';

const MOST = 16, WAIT_MS = 2 * 60000, LOOK_MS = 3000;
const WHY = {
  gone: 'P9 could not open that folder. Check that it is there.',
  network: 'A folder on another computer cannot be allowed here. P9 asks for each one.',
  private: 'That folder is, holds or is inside one of P9\'s own folders, or a place for sign-ins and keys. Choose a folder that only holds projects.',
  wide: 'That is a whole drive, your home folder, or a folder that holds the workspace. Choose a smaller one.',
  workspace: 'That folder is in the workspace, where workers start without this.',
  shared: 'Every user of this computer may write in that folder. Choose one that only you can write in.',
  slow: 'The disk of that folder, or of one asked about before it, does not answer. Try again later.',
};
const refused = (status, error, why) => ({ status, error, ...(why && { why }) });
// One look at a time: a disk that does not answer holds one of the daemon's few file threads, not all of them. Gives { value }, or
// null when this look, or the one before it, has not ended in LOOK_MS.
const oneLook = () => {
  let open = null;
  const ends = (look) => {
    let timer;
    return Promise.race([look.then(() => true), new Promise((done) => { timer = setTimeout(done, LOOK_MS, false); })]).finally(() => clearTimeout(timer));
  };
  return async (look) => {
    while (open) if (!await ends(open)) return null;
    let got = { value: null };
    const mine = open = look().then((value) => { got = { value }; }, () => {}).finally(() => { open = null; });
    return await ends(mine) ? got : null;
  };
};

// check: the daemon's look at a folder outside the workspace (chat.mjs outsideCheck). real and look: its realpath and stat; this file reads no
// disk itself. disk: other path rules and looks, for a test of Windows'.
export function createWorkerParents({ db, workspace, check, real: realpath, look: stat, machine, stillAuthorized = () => {}, disk = {} }) {
  const { p, real, look, kind, network, closed } = { p: path, real: realpath, look: stat, kind: wideFolderKind, network: networkPath, closed: touchesPrivate, ...disk };
  const listed = oneLook(), chosen = oneLook(); // apart, so a parent whose disk is away does not stop another from being added
  const previews = new Map(); // a folder shown to the user, until they confirm it once
  const saved = () => { try { const v = JSON.parse(db.prepare("SELECT value FROM prefs WHERE key = 'worker-parents'").get()?.value ?? '[]'); return Array.isArray(v) ? v : []; } catch { return []; } };
  const save = (list) => db.prepare("INSERT INTO prefs (key, value) VALUES ('worker-parents', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(JSON.stringify(list));
  // A folder that may be a parent: its real path and identity, or why not. A path on another computer is refused before any look at it.
  async function parentAt(folder) {
    if (network(folder)) return { why: WHY.network };
    const at = await real(folder).catch(() => null);
    if (!at) return { why: WHY.gone };
    if (network(at)) return { why: WHY.network };
    const found = await check(at).catch(() => null);
    if (found?.wideKind) return { why: WHY.wide };
    if (closed(at)) return { why: WHY.private };
    if (!found) return { why: WHY.gone };
    // Windows keeps no such bit: its rights are in lists that Node does not read.
    if (process.platform !== 'win32' && (await look(at, { bigint: true })).mode & 0o2n) return { why: WHY.shared };
    return inside(await real(workspace), at) ? { why: WHY.workspace } : { folder: at, identity: found.identity };
  }
  const holds = async (parent) => { const now = await parentAt(parent.folder); return now.folder === parent.folder && now.identity === parent.identity; };
  // Whether a worker's folder (its real path) is under a parent: 'yes'; 'changed', when the parent above it is not the folder
  // that was allowed any more; else null. Every folder from it up to the parent is looked at, so a mount on the way is not covered.
  async function covers({ folder }) {
    const list = saved();
    if (!list.length || network(folder)) return null;
    const between = [folder];
    let changed = false;
    for (let at = p.dirname(folder); ; at = p.dirname(at)) {
      const info = await look(at, { bigint: true }).catch(() => null), identity = info && String(info.dev) + ':' + String(info.ino);
      const named = list.find((one) => one.folder === at);
      if (named && await holds(named)) {
        if (between.some((one) => lockedName(p.basename(one)))) return null;
        for (const one of between) if (await kind(one, workspace)) return null;
        return 'yes';
      }
      changed ||= Boolean(named) || list.some((one) => one.identity === identity);
      between.push(at);
      if (p.dirname(at) === at) return changed ? 'changed' : null;
    }
  }
  // Whether a parent allowed in Settings would spare the user this folder's card: none that counts is above it, or is it, and the
  // folder it is in could be one.
  async function helps({ folder }) {
    if (network(folder) || lockedName(p.basename(folder))) return false;
    for (const one of saved()) if (inside(one.folder, folder) && await holds(one)) return false;
    return !(await parentAt(p.dirname(folder))).why;
  }
  return {
    covers, helps,
    // For Settings: each parent, and whether it still counts. One whose disk does not answer is shown as not found.
    async list() {
      const parents = [];
      let away = false; // a disk did not answer: the rest are not looked at
      for (const one of saved()) {
        const got = away ? null : await listed(() => holds(one));
        away ||= !got;
        parents.push({ folder: one.folder, ok: got?.value === true });
      }
      return { status: 200, name: FRONT_NAME, parents };
    },
    // { path, check: true } shows the real folder with a token; { path, token } saves that folder, once, on the same device; { remove } takes one back.
    async change(body, device = '') {
      const fields = body && typeof body === 'object' && !Array.isArray(body) ? Object.keys(body).sort().join() : '';
      if (fields === 'remove' && typeof body.remove === 'string') {
        save(saved().filter((one) => one.folder !== body.remove));
        return this.list();
      }
      if (!(fields === 'check,path' && body.check === true || fields === 'path,token' && typeof body.token === 'string')
        || typeof body.path !== 'string' || body.path.length > 4096 || body.path.includes('\0') || !p.isAbsolute(body.path)) return refused(400, 'request-refused');
      const got = await chosen(() => parentAt(body.path)), now = got ? got.value ?? { why: WHY.gone } : { why: WHY.slow };
      if (now.why) return refused(403, 'root-refused', now.why);
      stillAuthorized();
      for (const [token, one] of previews) if (one.until < Date.now()) previews.delete(token);
      if (body.check) {
        const token = randomUUID();
        previews.set(token, { ...now, device, until: Date.now() + WAIT_MS });
        return { status: 200, folder: now.folder, machine, token };
      }
      const shown = previews.get(body.token);
      if (!shown || shown.device !== device || shown.folder !== now.folder || shown.identity !== now.identity) return refused(409, 'folder-changed', 'That folder changed, or the question is too old. Choose it again.');
      const others = saved().filter((one) => one.folder !== now.folder);
      if (others.length >= MOST) return refused(409, 'too-many-folders', 'At most ' + MOST + ' folders. Remove one first.');
      previews.delete(body.token);
      save([...others, now]);
      return { status: 200, folder: now.folder };
    },
  };
}
