// Prime (PRIME-PLAN.md phase 3): a chat started as Prime gets its own prompt, no sprint tools, workers in any project
// without the start approval, and no Workers per chat, only the runaway guard. A chat that is not Prime is unchanged.
import test from 'node:test';
import assert from 'node:assert/strict';
import { boot, call, agent, rows, until } from './delegate-helpers.mjs';

const HIDDEN = (name) => name.includes('sprint') || ['ready', 'verdict', 'set_rules'].includes(name);

test('Prime: set only at create; its prompt rides the system prompt; its tool list has no sprint tools and refuses them; a plain chat\'s list is unchanged', { timeout: 180000 }, async (t) => {
  const instance = await boot(t);
  for (const prime of [false, 'yes', 1]) assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', prime })).status, 400, 'prime ' + JSON.stringify(prime));
  const p = await agent(t, instance, { prime: true }), n = await agent(t, instance);
  const [mine, plain] = [await p.list(), await n.list()];
  for (const name of ['new_sprint', 'start_sprint', 'sprint_status', 'ready', 'verdict', 'set_rules']) assert.ok(plain.includes(name), 'a plain chat lost ' + name);
  assert.deepEqual(mine.filter(HIDDEN), [], 'Prime was offered a sprint tool');
  assert.deepEqual(mine, plain.filter((name) => !HIDDEN(name)), 'Prime\'s list is the plain list less the sprint tools');
  for (const name of ['open_chat', 'send_chat', 'archive_chat', 'plan_usage', 'ask_user']) assert.ok(mine.includes(name), 'Prime lacks ' + name);
  await assert.rejects(() => p.tool('sprint_status', {}), /Unknown tool/, 'a hidden tool still ran for Prime');
  assert.ok(!(await n.tool('sprint_status', {})).error?.includes?.('Unknown'), 'a plain chat lost sprint_status');
  const listed = await rows(instance);
  assert.equal(listed.find((c) => c.id === p.conversation).prime, true);
  assert.equal(listed.find((c) => c.id === n.conversation).prime, undefined);
  // The prompt: appended to the system prompt (the stand-in takes one), Prime's only.
  const system = async (id, after) => { await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tmp' }); return JSON.parse((await until(instance, (e) => e.conversation === id && e.data?.content?.text?.startsWith('tmp:'), after)).hit.data.content.text.slice(4)).system; };
  assert.match(await system(p.conversation, p.cursor), /^P9 Prime: you are the user's master chat\..*Mistakes happen, and that's fine\./s);
  assert.doesNotMatch(await system(n.conversation, n.cursor), /P9 Prime/);
  console.log('PASS Prime tools: ' + mine.length + ' tools for Prime, ' + plain.length + ' for a plain chat; hidden: ' + plain.filter(HIDDEN).join(', '));
});

test('Prime: open_chat starts a worker in another project with no approval and files it there; past Workers per chat up to the runaway guard; a plain chat is still asked and its limit holds', { timeout: 300000 }, async (t) => {
  const instance = await boot(t); // Settings > Delegation: Ask me first, as a new install
  assert.equal((await call(instance, '/delegation', 'POST', { start: 'ask', max: 1, workers: [] })).status, 200);
  const other = (await call(instance, '/projects', 'POST', { name: 'Other', work: { kind: 'new', parent: '', name: 'other' } })).body.project.id;
  const p = await agent(t, instance, { prime: true }), n = await agent(t, instance);
  const firstCall = p.tool('open_chat', { text: 'hello', title: 'W1', folder: 'other' });
  // File protection is on and Delegation asks first: a plain chat would be asked here; Prime is not.
  const early = await Promise.race([firstCall.then(() => null), until(instance, (e) => e.conversation === p.conversation && e.type === 'approval', p.cursor).then((x) => x.hit.data)]);
  assert.equal(early, null, 'Prime\'s worker asked the user: ' + JSON.stringify(early?.toolCall?.title));
  const first = await firstCall;
  assert.ok(first.chat, JSON.stringify(first));
  const w1 = (await rows(instance)).find((c) => c.id === first.chat);
  assert.deepEqual([w1.project, w1.parent, w1.prime], [other, p.conversation, undefined], 'filed under the folder\'s project, not Prime');
  // Workers per chat is 1: Prime goes on to 20, MAX_CHILDREN, and the 21st is refused.
  for (let i = 2; i <= 20; i += 1) assert.ok((await p.tool('open_chat', { text: 'hello', title: 'W' + i })).chat, 'worker ' + i);
  const over = await p.tool('open_chat', { text: 'hello', title: 'W21' });
  assert.equal(over.error, 'too-many-chats', JSON.stringify(over));
  assert.match(over.detail, /^At most 20 running workers per chat, 3 levels deep/);
  // A plain chat in the same folder: the user is still asked (rejected here), and its limit of 1 holds.
  const pending = n.tool('open_chat', { text: 'hello', title: 'N1', folder: 'other' });
  const ask = await until(instance, (e) => e.conversation === n.conversation && e.type === 'approval', n.cursor);
  assert.match(ask.hit.data.toolCall.title, /^This chat's first worker \(Settings > Delegation: Ask me first\)\./);
  await call(instance, `/chat/${n.conversation}/answer`, 'POST', { request: ask.hit.data.request, answer: { optionId: 'reject' } });
  assert.equal((await pending).error, 'not-allowed');
  await call(instance, '/delegation', 'POST', { start: 'agent', max: 1, workers: [] });
  // Agent decides, File protection on: the plain chat's worker still asks the usual approval; allowed, it starts.
  const again = n.tool('open_chat', { text: 'hello', title: 'N1' });
  const ask2 = await until(instance, (e) => e.conversation === n.conversation && e.type === 'approval', ask.cursor);
  await call(instance, `/chat/${n.conversation}/answer`, 'POST', { request: ask2.hit.data.request, answer: { optionId: 'allow' } });
  assert.ok((await again).chat);
  const plainOver = await n.tool('open_chat', { text: 'hello', title: 'N2' });
  assert.equal(plainOver.error, 'too-many-chats');
  assert.match(plainOver.detail, /^At most 1 running workers per chat \(the user sets this in Settings > Delegation\)/);
  console.log('PASS Prime workers: W1 filed under Other with no approval, 20 started, the 21st refused; the plain chat was asked, then held at 1');
});

test('Prime: the crown beside New chat starts a Prime chat; the plain button does not', { timeout: 180000 }, async (t) => {
  const { setupNext } = await import('./composer-setup.mjs');
  const { page, instance, errors } = await setupNext(t, 'prime');
  const crown = page.getByRole('button', { name: 'New Prime chat' });
  await crown.waitFor({ timeout: 20000 });
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  await shot('prime-crown');
  const before = (await rows(instance)).length;
  await crown.click();
  let made; for (let i = 0; i < 100 && !made; i += 1) { made = (await rows(instance)).find((c) => c.prime); if (!made) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(made, 'the crown made no Prime chat');
  assert.equal(made.title, 'Prime');
  assert.equal((await rows(instance)).length, before + 1);
  assert.equal((await rows(instance)).filter((c) => c.prime).length, 1, 'the first chat became Prime');
  await shot('prime-opened');
  assert.deepEqual(errors, []);
  console.log('PASS Prime crown: one click made chat ' + made.id.slice(0, 8) + ' titled Prime with prime: true');
});
