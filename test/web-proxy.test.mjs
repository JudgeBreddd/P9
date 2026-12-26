// The home network rule of a web page's tab (apps/desktop/web-proxy.mjs; SECURITY.md § Web pages), by itself: which addresses are
// public, and that the proxy connects only to the address it checked. In the app with a hostile page: web-page.test.mjs.
import test from 'node:test';
import assert from 'node:assert/strict';
import dns from 'node:dns';
import { EventEmitter } from 'node:events';
import net from 'node:net';
import os from 'node:os';
import { endSession, homeName, publicAddress, webProxy } from '../apps/desktop/web-proxy.mjs';
import { TOOLS } from '../apps/server/mcp.mjs';
import { previewUrl, pageUrl } from '../packages/protocol/index.mjs';

test('web page proxy: only a public address is one', (t) => {
  for (const no of ['0.0.0.0', '10.1.2.3', '100.64.0.1', '100.127.255.254', '127.0.0.1', '127.9.9.9', '169.254.169.254', '172.16.0.1', '172.31.255.255', '192.168.1.1', '198.18.0.1', '224.0.0.1', '255.255.255.255',
    '::', '::1', '::ffff:127.0.0.1', '::ffff:192.168.1.1', '64:ff9b::7f00:1', 'fe80::1', 'fe80::1%eth0', 'fc00::1', 'fd7a:115c:a1e0::1', 'ff02::1', '2002:7f00:1::1', '2001::1', '2001:db8::1', 'good.example.com', '', '127.1'])
    assert.equal(publicAddress(no), false, no);
  for (const yes of ['93.184.216.34', '1.1.1.1', '100.63.0.1', '100.128.0.1', '172.15.0.1', '172.32.0.1', '2606:4700:4700::1111']) assert.equal(publicAddress(yes), true, yes);
  // A network this computer is on is home, also where its addresses are public ones.
  t.mock.method(os, 'networkInterfaces', () => ({ lo: [{ address: '127.0.0.1', family: 'IPv4', cidr: '127.0.0.1/8' }, { address: '::1', family: 'IPv6', cidr: '::1/128' }], eth0: [{ address: '93.184.216.5', family: 'IPv4', cidr: '93.184.216.5/24' }, { address: '2606:4700:4700:9::5', family: 'IPv6', cidr: '2606:4700:4700:9::5/64' }] }));
  assert.deepEqual(['93.184.216.34', '2606:4700:4700::1111', '2606:4700:4700:77::1', '1.1.1.1'].map(publicAddress), [false, false, false, true]);
});

test('web page proxy: names only a home network answers, and the addresses a tab takes', () => {
  for (const h of ['localhost', 'nas', 'nas.', 'printer.local', 'PRINTER.LOCAL.', 'a.localhost', 'router.lan', 'box.home.arpa', 'x.internal', 'pc.tail1.ts.net', '1.168.192.in-addr.arpa']) assert.equal(homeName(h), true, h);
  for (const h of ['example.com', 'local.example.com', 'lan.dev']) assert.equal(homeName(h), false, h);
  for (const u of ['http://example.com/', 'file:///etc/passwd', 'javascript:alert(1)', 'data:text/html,x', 'https://bank.com@evil.example/', 'https://u:p@example.com/', 'https://example.com/\u202egpj', 'https://exa\u200bmple.com/', 'https://example.com/a b', 'https://example.com:0/', 'https://example.com/' + 'a'.repeat(2048), 'example.com', null, {}])
    assert.equal(pageUrl(u), null, String(u).slice(0, 60));
  assert.equal(pageUrl('https://\u0430pple.com/').hostname, 'xn--pple-43d.com', 'a look-alike letter is shown as what it is');
});

// Asks the proxy for host:port as Chromium does. -> the SOCKS reply code, and the socket when it is 0.
const through = (port, host, to = 443) => new Promise((resolve, reject) => {
  const s = net.connect(port, '127.0.0.1'); let step = 0;
  s.on('error', reject).on('connect', () => s.write(Buffer.from([5, 1, 0])));
  s.on('data', (d) => {
    if (step++ === 0) {
      const v = net.isIP(host), at = v === 4 ? [1, ...host.split('.').map(Number)] : host === '::1' ? [4, ...Array(15).fill(0), 1] : [3, host.length, ...Buffer.from(host)];
      return s.write(Buffer.from([5, 1, 0, ...at, to >> 8, to & 255]));
    }
    s.removeAllListeners('data'); resolve({ code: d[1], s });
  });
});

test('web page proxy: it looks a name up once and connects to the address it checked', async (t) => {
  let breaks = false; const site = net.createServer((s) => { s.on('error', () => {}); if (breaks) setTimeout(() => s.resetAndDestroy(), 100); else s.end('hello'); }); await new Promise((r) => site.listen(0, '127.0.0.1', r)); t.after(() => site.close());
  const answers = { 'good.example.com': [['93.184.216.34']], 'home.example.com': [['192.168.1.10']], 'here.example.com': [['127.0.0.1']], 'mixed.example.com': [['93.184.216.34', '10.0.0.7']],
    'flip.example.com': [['93.184.216.34'], ['127.0.0.1']], 'gone.example.com': [[]] };
  const looked = [], went = [], refused = [], { connect } = net, { lookup } = dns;
  t.mock.method(dns, 'lookup', (host, o, done) => { if (!answers[host]) return lookup(host, o, done); looked.push(host); const all = answers[host], list = all.length > 1 ? all.shift() : all[0]; done(list.length ? null : new Error('ENOTFOUND'), list.map((address) => ({ address, family: net.isIP(address) }))); });
  t.mock.method(net, 'connect', (o, ...rest) => {
    if (typeof o !== 'object') return connect(o, ...rest);
    if (o.lookup) o.lookup(o.host, {}, (_e, list) => went.push(...list.map((a) => a.address)));
    return connect({ host: '127.0.0.1', port: site.address().port });
  });
  const proxy = await webProxy((h) => refused.push(h)); t.after(() => proxy.close());
  const ask = async (host) => { const { code, s } = await through(proxy.port, host); s.destroy(); return code; };
  const good = await through(proxy.port, 'good.example.com');
  assert.equal(good.code, 0); assert.equal(String(await new Promise((r) => good.s.once('data', r))), 'hello'); good.s.destroy();
  assert.deepEqual([looked, went], [['good.example.com'], ['93.184.216.34']]);
  for (const host of ['home.example.com', 'here.example.com', 'mixed.example.com', '127.0.0.1', '::1', '192.168.1.1', '169.254.169.254', 'localhost', 'nas']) assert.equal(await ask(host), 2, host);
  assert.deepEqual(went, ['93.184.216.34'], 'nothing refused was connected to'); assert.ok(!looked.includes('nas') && !looked.includes('localhost'), 'a home name is not even looked up');
  // A name that changes where it leads: the connection goes to the address that was checked, and the next look is checked too.
  assert.equal(await ask('flip.example.com'), 0); assert.equal(await ask('flip.example.com'), 2);
  assert.deepEqual(went, ['93.184.216.34', '93.184.216.34']); assert.equal(looked.filter((h) => h === 'flip.example.com').length, 2, 'one look for each connection');
  assert.equal(await ask('gone.example.com'), 4); assert.ok(refused.some((h) => h === 'mixed.example.com') && !refused.some((h) => h === 'gone.example.com'));
  // A connection that breaks later puts no word of the proxy's into the page's own bytes.
  breaks = true; const broken = await through(proxy.port, 'good.example.com'), got = []; broken.s.on('data', (d) => got.push(d)); await new Promise((r) => broken.s.on('close', r)); assert.equal(Buffer.concat(got).length, 0); breaks = false;
  // Its end cuts what it carried.
  const held = await through(proxy.port, 'good.example.com'), cut = new Promise((r) => held.s.on('close', r).resume()); proxy.close(); await cut;
  await assert.rejects(through(proxy.port, 'good.example.com'));
});

test('web page: no agent tool opens one, and no address is both a macro\'s preview and a web page an agent could mean', () => {
  const names = TOOLS.map((tool) => tool[0] ?? tool.name);
  assert.ok(names.includes('add_macro') && names.includes('run_macro'), 'the list is the tools\' names');
  assert.deepEqual(names.filter((n) => /web|browse|url|link|navigate|screenshot/.test(n)), []);
  for (const u of ['https://example.com/', 'https://93.184.216.34/', 'https://localhost.example.com/']) assert.deepEqual([!!pageUrl(u), previewUrl(u)], [true, null], u);
});

const NOWHERE = { proxyRules: 'socks5://255.255.255.255:1', proxyBypassRules: '<-loopback>' };
test('web page proxy: closes only once the session is cleared, its last service worker has stopped and it is sent nowhere', async () => {
  for (const clear of [() => Promise.resolve(), () => Promise.reject(new Error('no'))]) {
    let cleared, sent, running = { 1: {}, 2: {} }; const order = [], tick = () => new Promise(setImmediate), workers = Object.assign(new EventEmitter(), { getAllRunning: () => running });
    endSession({ serviceWorkers: workers, clearStorageData: () => new Promise((r) => { cleared = r; }).then(clear), setProxy: (to) => { order.push(to); return new Promise((r) => { sent = r; }); }, closeAllConnections: async () => { order.push('cut'); } }, { close: () => { order.push('closed'); } });
    await tick(); assert.deepEqual(order, [], 'before it is cleared'); cleared(); await tick(); assert.deepEqual(order, [], 'two still run');
    running = { 2: {} }; workers.emit('running-status-changed'); await tick(); assert.deepEqual(order, [], 'one still runs');
    running = {}; workers.emit('running-status-changed'); workers.emit('running-status-changed'); await tick(); assert.deepEqual(order, [NOWHERE], 'its page can still ask');
    sent(); await tick(); assert.deepEqual(order, [NOWHERE, 'cut', 'closed']); assert.equal(workers.listenerCount('running-status-changed'), 0);
  }
});

test('web page proxy: a session that cannot be cleared, or a worker that never stops, is cut off at the limit; refused until then', async () => {
  const never = new Promise(() => {}), no = () => Promise.reject(new Error('no'));
  for (const [what, clear, setProxy] of [['a clear that fails', no, () => Promise.resolve()], ['a clear that never ends', () => never, () => Promise.resolve()], ['a worker that never stops', () => Promise.resolve(), () => Promise.resolve()], ['and no way to cut it off', () => never, no], ['nor an answer to that', () => never, () => never], ['calls that throw', () => { throw new Error('gone'); }, () => { throw new Error('gone'); }]]) {
    const proxy = await webProxy(), order = [], workers = Object.assign(new EventEmitter(), { getAllRunning: () => ({ 1: {} }) }), from = Date.now();
    const ending = endSession({ serviceWorkers: workers, clearStorageData: clear, setProxy: (to) => { order.push(to); return setProxy(); } }, { close: () => { order.push('closed'); proxy.close(); } }, 1000);
    await new Promise((r) => setTimeout(r, 100)); workers.emit('running-status-changed');
    for (const host of ['127.0.0.1', '192.168.1.1', 'nas']) { const { s, code } = await through(proxy.port, host); assert.equal(code, 2, `${what}: ${host}`); s.destroy(); }
    assert.deepEqual(order, [], what); await ending; assert.ok(Date.now() - from < 5000, what);
    assert.deepEqual(order, [NOWHERE, 'closed'], what);
    await assert.rejects(through(proxy.port, 'good.example.com'), what); assert.equal(workers.listenerCount('running-status-changed'), 0);
  }
});
