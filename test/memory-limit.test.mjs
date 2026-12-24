// The memory P9 may use (apps/server/memory-limit.mjs): the shares at each machine size, which slice files P9 brings up to
// date and which it leaves alone, and the setting's own rules.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { AUTOMATIC, limitText, parseLimit, readLimit, reserveOf, setLimit, shareOf, updateLimit } from '../apps/server/memory-limit.mjs';
import { chatCap, hardCap, managerDir, poolCaps } from '../apps/server/process-tree.mjs';
import { chatSlice } from '../apps/server/idle-stop.mjs';

const G = 2 ** 30, near = (a, b) => assert.ok(Math.abs(a - b) < 0.06, `${a} is not ${b}`);
const old = (high, max) => `[Unit]\nDescription=P9: daemon, chats, terminals and editor host\n[Slice]\nMemoryHigh=${high}\nMemoryMax=${max}\n`;
const box = (t, text) => {
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-limit-')), file = path.join(home, '.config', 'systemd', 'user', 'p9.slice');
  t.after(() => fs.rmSync(home, { recursive: true, force: true }));
  fs.mkdirSync(path.dirname(file), { recursive: true });
  if (text != null) fs.writeFileSync(file, text);
  let reloads = 0;
  return { home, file, total: 16 * G, reload: async () => { reloads += 1; }, reloads: () => reloads, text: () => fs.readFileSync(file, 'utf8') };
};

test('the shares at 8, 16, 32 and 64 GB: half as the hard cap, the old cap as the normal share, 15% (at least 2 GB) left free', () => {
  for (const [ram, cap, share, free] of [[8, 4, 4, 2], [16, 8, 5.3, 2.4], [32, 16, 10.6, 4.8], [64, 32, 21.1, 9.6]]) {
    near((AUTOMATIC / 100) * ram, cap); near(shareOf(ram * G, cap * G) / G, share); near(reserveOf(ram * G) / G, free);
  }
  near(reserveOf(4 * G) / G, 1); // a quarter at most, so a 4 GB machine is not half held back
  near(shareOf(16 * G, 4 * G) / G, 4); // never over the cap itself
});

test('a chat gets 4 GB but at most 3/4 of P9\'s cap, a process with many chats 80%, from the cap the kernel really holds', (t) => {
  assert.deepEqual([4, 6, 8, 16].map((hard) => chatCap(hard * G) / G), [3, 4, 4, 4]);
  for (const hard of [2, 4, 8, 16, 32]) { const pool = poolCaps(hard * G); near(pool.max / G, 0.8 * hard); near(pool.high / pool.max, 0.75); }
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'p9-cap-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  assert.equal(hardCap(dir, 16 * G), 8 * G, 'no slice yet: the automatic share');
  fs.writeFileSync(path.join(dir, 'memory.max'), `${6 * G}\n`); assert.equal(hardCap(dir, 16 * G), 6 * G);
  fs.writeFileSync(path.join(dir, 'memory.max'), 'max\n'); assert.equal(hardCap(dir, 16 * G), 16 * G);
});

test('a slice file with one of P9\'s own past values becomes Automatic, its other lines kept; any other value is left alone', async (t) => {
  for (const [ram, high, max] of [[32, '25%', '33%'], [32, 'infinity', '33%'], [12, '25%', '4096M'], [8, '3072M', '4096M'], [7.7, '3072M', '3942M'], [4, '1638M', '2048M'], [4, 'infinity', '2000M'], [16, 'infinity', '4096M']]) {
    const b = box(t, old(high, max)), was = await updateLimit({ ...b, total: ram * G });
    assert.deepEqual(was, { high, max }, `${ram} GB ${high}/${max}`);
    assert.match(b.text(), /\[Slice\]\n# P9 limit: automatic\nMemoryHigh=infinity\nMemoryMax=50%\n$/);
    assert.match(b.text(), /^\[Unit\]\nDescription=P9: daemon/);
    assert.equal(b.reloads(), 1);
    assert.equal(await updateLimit({ ...b, total: ram * G }), null, 'a second start changes nothing');
    assert.equal(b.reloads(), 1);
  }
  const extra = box(t, old('infinity', '33%') + 'CPUWeight=50\n');
  await updateLimit(extra);
  assert.match(extra.text(), /MemoryMax=50%\nCPUWeight=50\n$/);
  for (const text of [old('infinity', '40%'), old('infinity', '6G'), old('5G', '33%'), old('infinity', '3000M'), old('infinity', '33%') + 'MemoryMax=9G\n', limitText(null, { percent: 60 }),
    limitText(null, { max: '33%', mark: 'P9_MEMORY_MAX' }), limitText(null).replace('50%', '70%')]) {
    const b = box(t, text);
    assert.equal(await updateLimit(b), null, text); assert.equal(b.text(), text); assert.equal(b.reloads(), 0);
  }
  const none = box(t);
  assert.equal(await updateLimit(none), null); assert.ok(!fs.existsSync(none.file), 'no slice file is ever made at a start');
});

test('when systemd does not reload, the old text goes back, so the next start brings it up to date', async (t) => {
  const b = box(t, old('infinity', '33%'));
  await assert.rejects(updateLimit({ ...b, reload: async () => { throw new Error('no systemd'); } }), /no systemd/);
  assert.equal(b.text(), old('infinity', '33%'));
  assert.deepEqual(await updateLimit(b), { high: 'infinity', max: '33%' });
});

test('a drop-in that sets the memory, or a linked file, is a person\'s own value', async (t) => {
  for (const folder of ['user/p9.slice.d', 'user.control/p9.slice.d']) {
    const b = box(t, old('infinity', '33%')), dir = path.join(b.home, '.config', 'systemd', folder);
    fs.mkdirSync(dir, { recursive: true }); fs.writeFileSync(path.join(dir, '50-x.conf'), '[Slice]\nCPUWeight=10\n');
    assert.equal((await readLimit(b)).kind, 'automatic', 'one that sets something else does not count');
    fs.writeFileSync(path.join(dir, '60-x.conf'), '[Slice]\nMemoryMax=6G\n');
    assert.equal((await readLimit(b)).kind, 'other'); assert.equal(await updateLimit(b), null);
  }
  const b = box(t, old('infinity', '33%')); fs.renameSync(b.file, b.file + '.real'); fs.symlinkSync(b.file + '.real', b.file);
  assert.equal(await updateLimit(b), null);
});

test('the setting: Automatic or 25 to 80%, refused under what P9 uses now, never over a value set another way, put back when systemd refuses', async (t) => {
  const b = box(t, limitText(null));
  assert.deepEqual(await setLimit(60, b), {});
  assert.deepEqual([(await readLimit(b)).kind, (await readLimit(b)).percent], ['percent', 60]);
  for (const bad of [24, 81, 50.5, '60', null, -1]) assert.deepEqual(await setLimit(bad, b), { error: 'bad-request' }, String(bad));
  assert.deepEqual(await setLimit(25, { ...b, used: 3.9 * G }), { error: 'limit-in-use' });
  assert.equal((await readLimit(b)).percent, 60);
  assert.deepEqual(await setLimit(0, b), {});
  assert.equal((await readLimit(b)).kind, 'automatic');
  assert.deepEqual(await setLimit(70, { ...b, reload: async () => { throw new Error('no bus'); } }), { error: 'limit-not-applied' });
  assert.equal((await readLimit(b)).kind, 'automatic', 'the old text is back');
  assert.equal(fs.statSync(b.file).mode & 0o777, 0o600);
  assert.deepEqual(fs.readdirSync(path.dirname(b.file)), ['p9.slice'], 'no half-written file is left');
  for (const text of [limitText(null, { max: '8G', mark: 'P9_MEMORY_MAX' }), old('infinity', '6G'), null]) assert.deepEqual(await setLimit(60, box(t, text)), { error: 'limit-not-ours' });
  assert.equal(parseLimit(limitText(null, { high: '5G', mark: 'P9_MEMORY_MAX' })).kind, 'env');
});

test('the chats\' slice is found from the daemon\'s own cgroup, or from the user manager when the daemon runs outside it', { skip: process.platform !== 'linux' }, () => {
  assert.equal(chatSlice({ slice: '/own/p9.slice' }, false), '/own/p9.slice');
  assert.equal(chatSlice({ reason: 'no-user-manager' }, true), path.join(managerDir(), 'p9.slice'));
  assert.equal(chatSlice({ reason: 'no-user-manager' }, false), null);
});
