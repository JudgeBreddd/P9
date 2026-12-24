import test from 'node:test';
import assert from 'node:assert/strict';
import { limitLine, readLimit } from '../apps/server/usage-limit.mjs';
import { isRateLimitError } from '../apps/server/provider-usage.mjs';
import { start, call, until, events } from './delegate-helpers.mjs';

const CLAUDE = "You've hit your 5-hour limit · resets 3:10am (America/Chicago)";
const CODEX = 'You’ve hit your usage limit. Upgrade to Pro (https://chatgpt.com/explore/pro), visit https://chatgpt.com/settings/usage to purchase more credits or try again at Dec 22nd, 2026 1:06 AM.';
const AGY = '⚠ Individual quota reached. Please upgrade your subscription to increase your limits. Resets in 4h54m17s.';
const OLLAMA = 'Internal error: API Error: Request rejected (429) · you (someone) have reached your session usage limit, upgrade for higher limits: https://ollama.com/upgrade';
const at = Date.parse('2026-12-22T05:00:00Z'); // 11 PM on the 21st in Chicago

test('a limit message gives its window and reset, for every agent', () => {
  assert.deepEqual(readLimit('Internal error: ' + CLAUDE, at), { window: 'five_hour', resetsAt: Date.parse('2026-12-22T09:10:00Z') }, 'a time of day past midnight is the next day');
  assert.equal(readLimit("You've hit your 5-hour limit · resets 11:30pm (America/Chicago)", at).resetsAt, Date.parse('2026-12-22T05:30:00Z'), 'a time of day still to come is today');
  assert.deepEqual(readLimit("You've hit your weekly limit · resets Dec 25, 9am (America/Chicago)", at), { window: 'seven_day', resetsAt: Date.parse('2026-12-25T15:00:00Z') });
  assert.equal(readLimit("You've hit your weekly limit · resets Jan 2, 9am (America/Chicago)", at).resetsAt, Date.parse('2027-01-02T15:00:00Z'), 'a date with no year is the next one');
  assert.deepEqual(readLimit(CODEX, at), { window: null, resetsAt: new Date(2026, 11, 22, 1, 6).getTime() }, 'no zone named: this computer\'s clock');
  assert.deepEqual(readLimit(AGY, at), { window: null, resetsAt: at + ((4 * 60 + 54) * 60 + 17) * 1000 });
  assert.equal(readLimit('⚠ 5-hour third-party usage limit reached. Switch to Gemini models or wait for your limit to reset. Resets in 7m18s.', at).window, 'five_hour');
  assert.equal(readLimit('Try again in 3 days 2 hours 5 minutes.', at).resetsAt, at + ((3 * 24 + 2) * 60 + 5) * 60000);
});

test('a reset across a clock change is the moment that clock shows', () => {
  // The night Chicago's clocks go forward.
  assert.equal(readLimit('resets 3:10am (America/Chicago)', Date.parse('2027-03-14T05:00:00Z')).resetsAt, Date.parse('2027-03-14T08:10:00Z'));
});

test('a message with no reset time P9 can read gives none, never a guess', () => {
  for (const text of [OLLAMA, '', undefined, 'resets soon', 'resets 25:00pm (America/Chicago)', 'resets 13pm', 'resets 3am (Not/AZone)', 'resets Foo 3, 9am'])
    assert.equal(readLimit(text, at).resetsAt, null, String(text));
});

test('only a reply that ends on an agent\'s own limit line is one', () => {
  for (const text of [CLAUDE, '\n' + AGY + '\n', 'Working on it.\n\n' + AGY]) assert.ok(limitLine(text), text);
  for (const text of ['', null, 'The log says: ' + CLAUDE, '`' + CLAUDE + '`', '- ' + CLAUDE, AGY + '\nThat was the message I saw.', '⚠ The build reached its size.', "You've hit your stride."])
    assert.equal(limitLine(text), null, String(text));
});

test('each agent\'s limit error is known by its text alone', () => {
  for (const text of [CLAUDE, CODEX, OLLAMA]) assert.equal(isRateLimitError(new Error(text)), true, text);
});

test('a turn that ends on a limit leaves one limited event after its end', { timeout: 180000 }, async (t) => {
  const instance = await start(t, { P9_UNPROMPTED_QUIET_MS: '500' });
  // Sends text to a new chat, waits for match, then sends hello, so a second limited event would be in the list by then.
  const run = async (provider, text) => {
    const chat = (await call(instance, '/chat', 'POST', { provider, title: 'Limit' })).body.conversation;
    assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text })).status, 202);
    if (text !== 'hello') await until(instance, (e) => e.conversation === chat && e.type === 'limited');
    if (text.startsWith('limit-told')) await until(instance, (e) => e.conversation === chat && e.type === 'turn-end' && e.data.unprompted);
    const { cursor } = await until(instance, (e) => e.conversation === chat && (e.type === 'turn-end' || e.type === 'error'));
    assert.equal((await call(instance, `/chat/${chat}/prompt`, 'POST', { text: 'hello' })).status, 202);
    await until(instance, (e) => e.conversation === chat && e.type === 'turn-end', cursor);
    const all = (await events(instance, chat)).filter((e) => ['turn-end', 'error', 'limited'].includes(e.type));
    return { all, limited: all.filter((e) => e.type === 'limited') };
  };
  const hour = 3600000;

  const failed = await run('codex', 'limit-error Your usage limit is reached, try again in 2 hours.');
  assert.deepEqual(failed.all.slice(0, 2).map((e) => e.type), ['error', 'limited']);
  assert.equal(failed.limited.length, 1);
  assert.deepEqual({ ...failed.limited[0].data, resetsAt: 0 }, { provider: 'codex', window: null, resetsAt: 0, source: 'message' });
  assert.ok(Math.abs(failed.limited[0].data.resetsAt - failed.limited[0].at - 2 * hour) < 5000);

  const replied = await run('agy', 'limit-reply ' + AGY);
  assert.deepEqual(replied.all.slice(0, 2).map((e) => e.type), ['turn-end', 'limited']);
  assert.equal(replied.limited.length, 1);
  assert.equal(replied.limited[0].data.provider, 'agy');
  assert.equal(replied.limited[0].data.source, 'message');

  const told = await run('claude', 'limit-told ' + CLAUDE);
  assert.equal(told.limited.length, 1, 'a later run that says nothing does not tell the same limit again');
  assert.equal(told.limited[0].data.window, 'five_hour');
  assert.equal(told.limited[0].data.source, 'agent', 'the agent\'s own figure goes before its words');
  assert.ok(Math.abs(told.limited[0].data.resetsAt - told.limited[0].at - 2 * hour) < 5000);

  const later = await run('claude', 'limit-later ' + CLAUDE);
  assert.equal(later.limited.length, 1, 'a run nobody prompted that hit the limit is not told once');

  const unknown = await run('claude', 'limit-error ' + OLLAMA);
  assert.deepEqual(unknown.limited.map((e) => e.data), [{ provider: 'claude', window: null, resetsAt: null, source: null }]);

  assert.equal((await run('claude', 'hello')).limited.length, 0);
});
