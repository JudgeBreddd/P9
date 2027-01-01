// The Updates popover's words for linked machines (GET /machines/updates, the daemon's fleet-update.mjs view): one line a
// product, and under it one row a machine while there is something to tell.
const WHY = {
  'local-changes': 'its source folder has changes of its own', 'not-a-release': 'that version is not on GitHub Releases', 'turn-never-ended': 'a running chat did not finish in time',
  'no-answer': 'it stopped answering', 'install-not-finished': 'the install did not finish', 'nothing-changed': 'its update command changed nothing', 'update-failed': 'its update command failed',
  'no-way-to-update': 'P9 cannot update itself there', 'download-failed': 'the download failed', 'unpack-failed': 'the update could not be unpacked. Try again. If it still fails, free some disk space there or install P9 from its GitHub releases page', 'not-offered': 'its updater did not find that version', 'update-running': 'another update is running there', 'does-not-finish': 'it does not finish. Its P9 needs a restart', 'press-stopped': 'stopped, or replaced by a newer one',
  'swap-failed': 'the new version could not be put in place', 'start-failed': 'the new version did not start', 'rollback-failed': 'the old version could not be put back', 'rollback-start-failed': 'neither version starts',
};
const why = (code) => WHY[code] ?? (code ? code.replaceAll('-', ' ') : 'no reason given');
const count = (n, one) => `${n} ${one}${n === 1 ? '' : 's'}`;
const BUSY = new Set(['waiting', 'downloading', 'building', 'waiting-turns', 'restarting', 'asking']);
// Past its limit, but a restart would break off work that may still end well.
const STILL = { downloading: () => 'Still downloading.', building: () => 'Still building.', 'waiting-turns': (s) => (s.turns ? `Still waiting for ${count(s.turns, 'chat')}.` : 'Still waiting for chats.') };
const SYSTEM = { mac: 'Mac', windows: 'Windows', linux: 'Linux' };
// The system a release has no file for; with its chip when another chip of that system has one.
const without = ({ file, none }) => { const [system, chip] = file.split('-'); return (none.other ? (chip === 'arm64' ? (system === 'mac' ? 'Apple silicon ' : 'Arm ') : 'Intel ') : '') + SYSTEM[system]; };

// One machine's words for one product. tone: good, bad, busy or plain. retry: it ended without the update.
function machineRow(m, id, view, going) {
  const s = m.products[id], pressed = !!view.approved[id], held = id === 'p9' && view.press, was = s?.version ? ` (has ${s.version})` : '';
  const say = (text, tone = 'plain', more = {}) => ({ id: m.id, name: m.here ? 'This machine' : m.name, text, tone, ...more });
  if (m.old) return say(id === 'p9' ? 'Its P9 is too old. Update it on that machine once.' : 'Its P9 is too old for this.');
  if (s?.none && !BUSY.has(s.state)) return say(`No ${without(s)} version of ${s.none.version} yet`);
  if (!m.on) return s?.state === 'current' && !s.behind ? say('Offline, up to date') : say(pressed && held?.phase !== 'stopped' ? "Offline. Updates when it's back." : 'Offline');
  if (!s) return say('No answer yet');
  if (s.state === 'not-installed') return say('Not installed');
  // The first machine did not make it, so the others were left alone.
  if (held?.phase === 'stopped' && m.id === held.first && !BUSY.has(s.state) && s.behind) return say(s.state === 'rolled-back' || held.state === 'rolled-back' ? `Went back to ${s.version}: ${why(held.error)}` : `Did not update: ${why(held.error)}`, 'bad', { retry: true });
  if (m.products.p9?.files && (BUSY.has(s.state) || s.error === 'does-not-finish')) return say('Its files do not answer. Look for an open question from the system' + (m.here ? '.' : ' there.'), 'bad');
  if (s.state === 'failed') return say(`Did not update: ${why(s.error)}`, 'bad', { retry: true });
  if (s.state === 'rolled-back') return say(`Went back to ${s.version ?? 'its old copy'}: ${why(s.error)}`, 'bad', { retry: true });
  if (s.state === 'skipped') return say(`Skipped: ${why(s.error)}`, 'bad', { retry: true });
  if (id === 'p9' && s.stuck) return say('Does not finish. ' + (STILL[s.state]?.(s) ?? (m.here ? 'Restart P9.' : 'Restart P9 on that machine.')), 'bad');
  if (s.state === 'waiting-turns') return say(s.turns ? `Waiting for ${count(s.turns, 'chat')}` : 'Waiting for chats', 'busy');
  if (s.state === 'downloading' || s.state === 'building') return say('Updating…', 'busy');
  if (s.state === 'restarting') return say('Restarting…', 'busy');
  if (s.state === 'asking') return say('Asking on that machine', 'busy');
  if (s.state === 'later') return say('Put off there. Asks again within the hour.');
  if (s.state === 'waiting-open') return say('Updates when P9 is opened there');
  if (held?.phase === 'stopped' && s.behind) return say(`Not started${was}`);
  if (s.state === 'waiting' && s.leads?.stopped && s.leads.at === s.at) return say(`Not started${was}`); // pressed there, and it stopped
  if (s.state === 'waiting' || (going && s.behind)) return say(m.here && held && going ? 'Updates last' : 'Waiting its turn', 'busy');
  return s.behind ? say(`Has ${s.version}`) : say('Up to date', 'good');
}

// -> [{ id, name, note, bad, need, busy, locked, action, rows }]. action: the button's word, or null. locked: under way, and nothing
// newer came out since, which a press would go to instead.
export function fleetLines(view) {
  const products = [{ id: 'p9', name: 'P9', newest: view.newest?.stable ?? null }, ...view.programs];
  return products.flatMap(({ id, name, newest }) => {
    const all = view.machines, have = all.filter((m) => m.products[id] && m.products[id].state !== 'not-installed');
    if (id !== 'p9' && !have.length) return [];
    const going = id === 'p9' && !!view.press && !['stopped', 'done'].includes(view.press.phase);
    const rows = all.map((m) => machineRow(m, id, view, going)), behind = have.filter((m) => m.products[id].behind);
    // The version named is the newest a machine is missing, so a fleet on Nightly reads Nightly's.
    const nightly = id === 'p9' && (behind.length ? behind : have).some((m) => m.products.p9.nightly) ? view.newest?.nightly : null, to = nightly ?? newest;
    const busy = going || rows.some((r) => r.tone === 'busy'), bad = rows.some((r) => r.tone === 'bad');
    const yes = view.approved[id], locked = busy && !(behind.length && to && (yes ? ![yes.stable, yes.nightly].includes(to) : rows.every((r, i) => r.tone !== 'busy' || (all[i].products[id].to ?? to) !== to)));
    const stopped = id === 'p9' && view.press?.phase === 'stopped' && behind.length;
    const note = stopped ? `P9 ${to ?? ''} stopped after the first machine. No other machine was touched.`
      : behind.length ? `${name} ${to} is out. ${count(behind.length, 'machine')} need${behind.length === 1 ? 's' : ''} it.`
      : busy ? `${name} is updating.`
      : !to ? `Could not check for a newer ${name}.`
      : `${name} ${to} is the newest.`;
    const none = have.some((m) => m.products[id].none);
    const quiet = !behind.length && !busy && !bad && !none && !rows.some((r, i) => (!all[i].on && view.approved[id] && !r.text.endsWith('up to date')) || ['later', 'waiting-open'].includes(all[i].products[id]?.state));
    return [{ id, name, note, bad: !!stopped, need: behind.length, busy, locked, action: locked ? 'Updating…' : behind.length ? 'Update' : null, done: !busy && !behind.length && !bad && !none && !!newest, rows: quiet ? [] : rows }];
  });
}
