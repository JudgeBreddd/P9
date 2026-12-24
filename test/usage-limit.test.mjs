import test from 'node:test';
import assert from 'node:assert/strict';
import { limitLine, onlyBusy, ownLimit, readLimit } from '../apps/server/usage-limit.mjs';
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

test('a reset that passed seconds before the message was read is that one, not the next day\'s', () => {
  const text = 'resets 3:10am (America/Chicago)', reset = Date.parse('2026-12-22T09:10:00Z');
  assert.equal(readLimit(text, reset + 5000).resetsAt, reset);
  assert.equal(readLimit(text, reset + 10 * 60000).resetsAt, reset + 86400000);
  assert.equal(readLimit('resets 11:59pm (America/Chicago)', Date.parse('2026-12-22T06:00:30Z')).resetsAt, Date.parse('2026-12-22T05:59:00Z'), 'also just after midnight');
});

test('Claude\'s "session limit" is its 5-hour window, a provider\'s is not', () => {
  assert.equal(readLimit("Internal error: You've hit your session limit · resets 3:10am (America/Chicago)", at).window, 'five_hour');
  assert.equal(readLimit(OLLAMA, at).window, null);
});

test('with both windows full, the one that resets last is the limit', () => {
  const s = at / 1000, five = { status: 'rejected', rateLimitType: 'five_hour', resetsAt: s + 7200 };
  assert.deepEqual(ownLimit(five, null, at), { window: 'five_hour', resetsAt: at + 7200000 });
  assert.deepEqual(ownLimit({ ...five, unifiedWindows: { seven_day: { status: 'rejected', resetsAt: s + 86400 } } }, null, at), { window: 'seven_day', resetsAt: at + 86400000 });
  assert.equal(ownLimit({ ...five, unifiedWindows: { seven_day: { status: 'allowed', resetsAt: s + 86400 } } }, null, at).window, 'five_hour');
  const error = { code: -32003, data: { meterId: 'seven_day', resetsAt: new Date(at + 86400000).toISOString() } };
  assert.deepEqual(ownLimit(null, error, at), { window: 'seven_day', resetsAt: at + 86400000 });
  assert.equal(ownLimit({ ...five, rateLimitType: 'seven_day_opus', resetsAt: s + 86400 }, error, at).window, 'seven_day_opus', 'the same time: the window Claude Code named');
  assert.deepEqual(ownLimit({ ...five, resetsAt: s - 2 }, null, at), { window: 'five_hour', resetsAt: at - 2000 }, 'just passed');
  for (const none of [null, { ...five, resetsAt: undefined }, { ...five, resetsAt: s - 3600 }]) assert.equal(ownLimit(none, null, at), null);
});

test('a refusal for sending too fast is told apart from a used-up plan', () => {
  const claude = (message, data) => Object.assign(new Error(message), { data: { errorKind: 'rate_limit', ...data } });
  assert.equal(onlyBusy(claude('Server is temporarily limiting requests (not your usage limit)')), true);
  assert.equal(onlyBusy(claude('Turn failed')), true);
  assert.equal(onlyBusy(claude('Turn failed', { rateLimit: { status: 'rejected' } })), false);
  assert.equal(onlyBusy(Object.assign(new Error('Turn failed'), { code: -32003 })), false);
  assert.equal(onlyBusy(Object.assign(new Error('Turn failed'), { data: { codexErrorInfo: 'usageLimitExceeded' } })), false);
  assert.equal(onlyBusy({ message: 'Turn failed', error: { data: { codexErrorInfo: 'usageLimitExceeded' } } }), false);
  for (const text of [CLAUDE, CODEX, OLLAMA]) assert.equal(onlyBusy(new Error(text)), false, text);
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
  assert.deepEqual({ ...failed.limited[0].data, resetsAt: 0 }, { provider: 'codex', window: null, resetsAt: 0, source: 'message', busy: false });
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

  const full = await run('claude', 'limit-full ' + CLAUDE);
  assert.equal(full.limited.length, 1);
  assert.equal(full.limited[0].data.window, 'seven_day', 'the weekly window is full too, so its later reset counts');
  assert.ok(Math.abs(full.limited[0].data.resetsAt - full.limited[0].at - 72 * hour) < 5000);

  const compacted = await run('claude', 'limit-compact ' + CLAUDE);
  assert.equal(compacted.limited.length, 1, 'a limit in the run after a compaction is told, once');

  const busy = await run('claude', 'limit-error Rate limit: the server is temporarily limiting requests (not your usage limit)');
  assert.deepEqual(busy.limited.map((e) => e.data), [{ provider: 'claude', window: null, resetsAt: null, source: null, busy: true }]);

  const unknown = await run('claude', 'limit-error ' + OLLAMA);
  assert.deepEqual(unknown.limited.map((e) => e.data), [{ provider: 'claude', window: null, resetsAt: null, source: null, busy: false }]);

  assert.equal((await run('claude', 'hello')).limited.length, 0);
});
