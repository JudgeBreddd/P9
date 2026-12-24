// Likely personal info in a pull request (apps/web/src/next/personal-info.mjs): what is marked and what is not, and the
// person's own words, which the daemon keeps for that view alone (SECURITY.md § Pull request marks).
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import path from 'node:path';
import { finder, wordList } from '../apps/web/src/next/personal-info.mjs';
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
    ['Email address', `Ask ${MAIL}.`, MAIL], ['Private network address', 'http://192.168.1.20:3000', '192.168.1.20'], ['Private network address', 'on 100.101.2.3', '100.101.2.3'],
    ['Private network address', 'at fd7a:115c:a1e0::5', 'fd7a:115c:a1e0::5'], ['Private network address', 'box.tail12.ts.net', 'box.tail12.ts.net'],
    ['Phone number', 'Call (312) 867-5309.', '(312) 867-5309'], ['Phone number', 'or +44 20 7946 0958', '+44 20 7946 0958'],
    ['Key', `x ${KEY}`, KEY], ['Key', `api_key = "${VALUE}"`, VALUE], ['Key', '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----', '-----BEGIN OPENSSH ' + 'PRIVATE KEY-----'],
  ]) assert.deepEqual(found(text), [[kind, want]], text);
});

test('placeholders and look-alikes are not marked', () => {
  for (const text of [HOME + 'user/shop', HOME + 'user.', '/Us' + 'ers/you/x', `site.com${HOME}products`, 'a@example.com, b@mail.example.org, git@github.com:o/r.git, 1+sam@users.noreply.github.com', 'icon@2x.png',
    '10.0.0.0/8', 'v1.10.0.1.2', '8.8.8.8', '127.0.0.1', '312-555-0123', '2026-12-23', '1234567890', 'token: "your_token_here_123456"', 'const token = getToken1234567890abcd(x)', 'a'.repeat(40), '']) assert.deepEqual(found(text), [], text);
});

test('his own words match whole and in any case; nothing is marked twice', () => {
  const f = finder(' Kestrel \n\nMaple Street\nann\nC++ (old)\nx\nkestrel');
  assert.deepEqual(wordList(' Kestrel \n\nx\nKestrel'), ['Kestrel'], 'one letter is no word');
  assert.deepEqual(found('KESTREL at maple  street, Ann, annual, C++ (old)', f), [['Your word', 'KESTREL'], ['Your word', 'maple  street'], ['Your word', 'Ann'], ['Your word', 'C++ (old)']]);
  assert.deepEqual(found(`${HOME}sam/kestrel`, f), [['Home folder', `${HOME}sam/kestrel`]]);
  assert.deepEqual(found(`${MAIL} ${MAIL}`).length, 2, 'each place counts');
});

test('a diff written to be slow is still read quickly', () => {
  for (const s of ['a-', 'token=', 'token=1a', 'eyJaaaaaaaaaa-', 'a@a.', 'a.', '1.', '10.', '+44 ', '312-', 'f', '/Us' + 'ers/a', '-----BEGIN A ', ' ', '-']) {
    const from = performance.now(); find(s.repeat(Math.ceil(250000 / s.length)) + '(');
    assert.ok(performance.now() - from < 3000, `${JSON.stringify(s)}: ${Math.round(performance.now() - from)} ms`);
  }
});

test('the daemon keeps his words for the page alone: no agent tool, no log', { timeout: 120000 }, async (t) => {
  const instance = await daemon(t, undefined, false, async () => ({ args: ['--acp-override', fake] })), SECRET = 'Zanzibarword';
  assert.deepEqual((await call(instance, '/pr-words')).body, { words: '' });
  assert.deepEqual((await call(instance, '/pr-words', 'POST', { words: SECRET + '\nMaple Street' })).body, { words: SECRET + '\nMaple Street' });
  for (const body of [{}, { words: 1 }, { words: 'x'.repeat(5001) }, { words: 'x', more: 1 }, []]) assert.equal((await call(instance, '/pr-words', 'POST', body)).status, 400, JSON.stringify(body).slice(0, 40));
  assert.deepEqual((await call(instance, '/pr-words')).body, { words: SECRET + '\nMaple Street' }, 'a refusal keeps them');
  const names = await (await agent(t, instance, { front: true })).list();
  assert.ok(names.includes('send_chat'), 'the real list'); assert.deepEqual(names.filter((n) => /word|personal/i.test(n)), []);
  for (const f of await readdir(instance.directory, { recursive: true, withFileTypes: true })) if (f.isFile() && !/^p9\.db/.test(f.name))
    assert.ok(!(await readFile(path.join(f.parentPath, f.name), 'latin1')).includes(SECRET), `${f.name} has none of them`);
  const { prWords } = chatRoutes([]);
  assert.deepEqual([prWords({}), prWords({ words: 'a' }), prWords({ words: 1 }), prWords({ words: 'a', x: 1 })], [['GET', '/pr-words'], ['POST', '/pr-words', { words: 'a' }], false, false]);
});
