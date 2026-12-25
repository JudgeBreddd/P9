// Likely personal info in a pull request (apps/web/src/next/personal-info.mjs): what is marked and what is not, and the
// person's own words, which the daemon keeps for that view alone (SECURITY.md § Pull request marks).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { finder, linesOf, wordList } from '../apps/web/src/next/personal-info.mjs';
import { chatRoutes } from '../apps/desktop/chat-routes.mjs';
import { agent, call, fake } from './delegate-helpers.mjs';
import { daemon } from './helpers.mjs';

// Joined here, so the repository's own scans do not read them as someone's.
const HOME = '/ho' + 'me/', KEY = 'gh' + 'p_' + 'a1B2'.repeat(9), MAIL = 'sam@' + 'shop.dev', VALUE = 'q8Zk3Lm9' + 'Xc2Vb7Nn4T', find = finder('');
const found = (text, f = find) => f(text).map((x) => { assert.equal(text.slice(x.at, x.at + x.text.length), x.text, 'at its place'); return [x.kind, x.text]; });

test('each shape is found, whole and at its place', () => {
  for (const [kind, text, want] of [
    ['Home folder', `See ${HOME}sam/shop/a.txt.`, `${HOME}sam/shop/a.txt`], ['Home folder', `cd ${HOME}sam.`, `${HOME}sam`], ['Home folder', 'at file://' + HOME + 'sam', HOME + 'sam'],
    ['Home folder', 'open /Us' + 'ers/sam/shop now', '/Us' + 'ers/sam/shop'], ['Home folder', 'C:\\Us' + 'ers\\sam\\shop', 'C:\\Us' + 'ers\\sam\\shop'], ['Home folder', '"C:\\\\Us' + 'ers\\\\sam"', 'C:\\\\Us' + 'ers\\\\sam'],
    ...['/mnt/c/Us' + 'ers/sam/shop', '/mnt/c/us' + 'ers/sam/shop', '/c/Us' + 'ers/sam/shop', '/var' + HOME + 'sam/shop', 'c:\\us' + 'ers\\sam\\shop', HOME + 'zoë/café', HOME + 'éric'].map((x) => ['Home folder', `in ${x}.`, x]),
    ['Email address', `Ask ${MAIL}.`, MAIL], ['Private network address', 'http://192.168.1.20:3000', '192.168.1.20'], ['Private network address', 'on 100.101.2.3', '100.101.2.3'],
    ['Private network address', 'at fd7a:115c:a1e0::5', 'fd7a:115c:a1e0::5'], ['Private network address', 'box.tail12.ts.net', 'box.tail12.ts.net'],
    ['Phone number', 'Call (312) 867-5309.', '(312) 867-5309'], ['Phone number', 'or +44 20 7946 0958', '+44 20 7946 0958'],
    ...['+44 7700 900' + '123', '+447700900' + '123', '+1312867' + '5309', '+1 (312) 867-' + '5309', '+33 6 12 34 ' + '56 78', '+49 30 1234' + '5678', '+44 (0)20 7946 ' + '0958'].map((x) => ['Phone number', `or ${x}.`, x]),
    ['Key', `x ${KEY}`, KEY], ['Key', `api_key = "${VALUE}"`, VALUE], ['Key', '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----', '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----'],
  ]) assert.deepEqual(found(text), [[kind, want]], text);
});

test('each find has its whole line, and one over several lines has them all', () => {
  const text = 'ab cd\nef\n\ngh ij kl', at = (...finds) => linesOf(text, finds.map((x) => ({ at: text.indexOf(x), text: x })));
  assert.deepEqual(at('ab', 'cd', 'ef', 'gh', 'kl'), ['ab cd', 'ab cd', 'ef', 'gh ij kl', 'gh ij kl']);
  assert.deepEqual(at('ab', 'cd\nef', 'gh'), ['ab cd', 'ab cd\nef', 'gh ij kl']); assert.deepEqual(at(), []);
});

test('placeholders and look-alikes are not marked', () => {
  for (const text of [HOME + 'user/shop', HOME + 'user.', '/Us' + 'ers/you/x', `site.com${HOME}products`, 'site.com/c/Us' + 'ers/list', HOME + 'pi/x', HOME + 'vagrant', 'a@example.co.uk', '+2026-12-23 10:00', '+1 312-555-0123', '+12345678', 'a@example.com, b@mail.example.org, git@github.com:o/r.git, 1+sam@users.noreply.github.com', 'icon@2x.png',
    '10.0.0.0/8', 'v1.10.0.1.2', '8.8.8.8', '127.0.0.1', '312-555-0123', '2026-12-23', '1234567890', 'token: "your_token_here_123456"', 'const token = getToken1234567890abcd(x)', 'a'.repeat(40), '']) assert.deepEqual(found(text), [], text);
});

test('his own words match whole and in any case; nothing is marked twice', () => {
  const f = finder(' Kestrel \n\nMaple Street\nann\nC++ (old)\nx\nkestrel');
  assert.deepEqual(wordList(' Kestrel \n\nx\nKestrel'), ['Kestrel'], 'one letter is no word');
  assert.deepEqual(found('KESTREL at maple  street, Ann, annual, C++ (old)', f), [['Your word', 'KESTREL'], ['Your word', 'maple  street'], ['Your word', 'Ann'], ['Your word', 'C++ (old)']]);
  assert.deepEqual(found(`${HOME}sam/kestrel`, f), [['Home folder', `${HOME}sam/kestrel`]]);
  assert.deepEqual(found(`${MAIL} ${MAIL}`).length, 2, 'each place counts');
  assert.deepEqual(found('kestrel_backup kestrel2 my_ann annual joann', f).map((x) => x[1]), ['kestrel', 'kestrel', 'ann'], 'a _ or a digit ends a word, a letter does not');
  assert.deepEqual(found('在李小龙家 1234 91234', finder('李小龙\n1234')).map((x) => x[1]), ['李小龙', '1234'], 'no spaces between words there');
});

test('a diff written to be slow is still read quickly', (t) => {
  for (const s of ['a-', 'token=', 'token=1a', 'eyJaaaaaaaaaa-', 'a@a.', 'a.', '1.', '10.', '+44 ', '312-', 'f', '/Us' + 'ers/a', '-----BEGIN A ', ' ', '-']) {
    const from = performance.now(); find(s.repeat(Math.ceil(250000 / s.length)) + '(');
    assert.ok(performance.now() - from < 3000, `${JSON.stringify(s)}: ${Math.round(performance.now() - from)} ms`);
  }
  // As many words of one's own as the setting takes, none of them there, though every place starts like many of them.
  // The pattern is built on the first run, so the clock covers the build too.
  const own = Array.from({ length: 1666 }, (_, i) => String.fromCodePoint(97 + i % 26, 0x100 + Math.floor(i / 26))).join('\n');
  assert.ok(own.length <= 5000 && own.length > 4990, 'the longest list');
  const from = performance.now(), full = finder(own); full('ab-ab '.repeat(42000)); const ms = Math.round(performance.now() - from);
  t.diagnostic(`a full list of words: ${ms} ms`);
  assert.ok(ms < 3000, `a full list: ${ms} ms`);
});

test('the daemon keeps his words for the page alone: no agent tool, no log', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] })), SECRET = 'Zanzibarword';
  assert.deepEqual((await call(instance, '/pr-words')).body, { words: '' });
  assert.deepEqual((await call(instance, '/pr-words', 'POST', { words: SECRET + '\nMaple Street' })).body, { ok: true }, 'not the words: the ledger keeps an answer for a week');
  for (const body of [{}, { words: 1 }, { words: 'x'.repeat(5001) }, { words: 'x', more: 1 }, []]) assert.equal((await call(instance, '/pr-words', 'POST', body)).status, 400, JSON.stringify(body).slice(0, 40));
  assert.deepEqual((await call(instance, '/pr-words')).body, { words: SECRET + '\nMaple Street' }, 'a refusal keeps them');
  const names = await (await agent(t, instance, { front: true })).list();
  assert.ok(names.includes('send_chat'), 'the real list'); assert.deepEqual(names.filter((n) => /word|personal|dismiss/i.test(n)), []);
  for (const f of await readdir(instance.directory, { recursive: true, withFileTypes: true })) if (f.isFile() && !/^p9\.db/.test(f.name))
    assert.ok(!(await readFile(path.join(f.parentPath, f.name), 'latin1')).includes(SECRET), `${f.name} has none of them`);
  const { prWords } = chatRoutes([]);
  assert.deepEqual([prWords({}), prWords({ words: 'a' }), prWords({ words: 1 }), prWords({ words: 'a', x: 1 })], [['GET', '/pr-words'], ['POST', '/pr-words', { words: 'a' }], false, false]);
});

test('the daemon keeps what was dismissed in one pull request, as hashes, one at a time', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] })), k = (c) => c.repeat(64);
  const get = async (q) => (await call(instance, '/pr-dismissed?' + q)).body.keys, put = (body) => call(instance, '/pr-dismissed', 'POST', { repo: 'Example/shop', number: 13, ...body });
  assert.deepEqual(await get('repo=example/shop&number=13'), []);
  assert.deepEqual((await put({ key: k('a'), on: true })).body, { ok: true }); await put({ key: k('b'), on: true }); await put({ key: k('a'), on: true });
  assert.deepEqual((await get('repo=example/SHOP&number=13')).sort(), [k('a'), k('b')], 'once each, whatever the case of the name');
  assert.deepEqual([await get('repo=example/shop&number=14'), await get('repo=example/other&number=13')], [[], []], 'that pull request only');
  for (const body of [{}, { key: 'sam@shop', on: true }, { key: k('c') }, { key: k('c'), on: 1 }, { key: k('c'), on: true, more: 1 }, { key: k('c'), on: true, number: 0 }, { key: k('c'), on: true, repo: 'shop' }]) assert.equal((await put(body)).status, 400, JSON.stringify(body));
  for (const q of ['', 'repo=example/shop', 'repo=shop&number=1', 'repo=example/shop&number=x']) assert.equal((await call(instance, '/pr-dismissed?' + q)).status, 400, q);
  await put({ key: k('a'), on: false }); assert.deepEqual(await get('repo=example/shop&number=13'), [k('b')], 'a refusal changes nothing, and one is taken back alone');
  const { prDismissed } = chatRoutes([]), at = { repo: 'example/shop', number: 13 };
  assert.deepEqual([prDismissed(at), prDismissed({ ...at, key: k('a'), on: true }), prDismissed({ ...at, x: 1 }), prDismissed({ number: 13 })],
    [['GET', '/pr-dismissed?repo=example%2Fshop&number=13'], ['POST', '/pr-dismissed', { ...at, key: k('a'), on: true }], false, false]);
});
