// Capcom (CAPCOM-PLAN.md phases 3 and 8; front in the code): a chat started as Capcom gets its own prompt, no sprint tools, workers in any project
// without the start approval, up to the runaway guard (every chat's only cap since Workers per chat went). A chat that
// is not Capcom is still asked.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import { boot, call, agent, rows, until } from './delegate-helpers.mjs';
import { ledgerPath, root } from './helpers.mjs';
import { FRONT_NAME } from '../apps/server/agents.mjs';

const HIDDEN = (name) => name.includes('sprint') || ['ready', 'verdict', 'set_rules'].includes(name);

test('Capcom: set only at create; its prompt rides the system prompt; its tool list has no sprint tools and refuses them; a plain chat\'s list is unchanged', { timeout: 180000 }, async (t) => {
  const instance = await boot(t);
  // The switch: off on a new install, and while it is off no front chat is made.
  const { prompts, machine, machineId, ...rest } = (await call(instance, '/front')).body;
  assert.deepEqual(rest, { on: false, wake: true, name: FRONT_NAME, open: null, has: null, max: 20000 });
  assert.ok(machine && machineId, 'the machine its prompts are saved on');
  assert.deepEqual(Object.keys(prompts), ['front', 'lane'], 'its two prompts, for Settings');
  const off = await call(instance, '/chat', 'POST', { provider: 'claude', front: true });
  assert.deepEqual([off.status, off.body.error], [409, 'front-off'], JSON.stringify(off.body));
  assert.equal((await call(instance, '/front/setting', 'POST', { on: 'yes' })).status, 400);
  for (const front of [false, 'yes', 1]) assert.equal((await call(instance, '/chat', 'POST', { provider: 'claude', front })).status, 400, 'front ' + JSON.stringify(front));
  const p = await agent(t, instance, { front: true }), n = await agent(t, instance);
  const [mine, plain] = [await p.list(), await n.list()];
  for (const name of ['new_sprint', 'start_sprint', 'sprint_status', 'ready', 'verdict', 'set_rules']) assert.ok(plain.includes(name), 'a plain chat lost ' + name);
  assert.deepEqual(mine.filter(HIDDEN), [], 'Capcom was offered a sprint tool');
  assert.deepEqual([...mine].sort(), [...plain.filter((name) => !HIDDEN(name)), 'ledger', 'hands_off', 'pass_ask', 'worker_goal'].sort(), 'Capcom\'s list is the plain list less the sprint tools, plus its ledger, hands_off, pass_ask and worker_goal');
  for (const name of ['ledger', 'hands_off', 'pass_ask', 'worker_goal']) assert.ok(!plain.includes(name), 'a plain chat was offered ' + name);
  for (const name of ['open_chat', 'send_chat', 'archive_chat', 'plan_usage', 'ask_user']) assert.ok(mine.includes(name), 'Capcom lacks ' + name);
  await assert.rejects(() => p.tool('sprint_status', {}), /Unknown tool/, 'a hidden tool still ran for Capcom');
  assert.ok(!(await n.tool('sprint_status', {})).error?.includes?.('Unknown'), 'a plain chat lost sprint_status');
  // One open at a time: a second is refused with the open one's id, and an archived one makes room.
  assert.equal((await call(instance, '/front')).body.open, p.conversation);
  const second = await call(instance, '/chat', 'POST', { provider: 'claude', front: true });
  assert.deepEqual([second.status, second.body.error, second.body.chat], [409, 'front-open', p.conversation], JSON.stringify(second.body));
  // An archived one makes room, and unarchiving it while another is open is refused the same way.
  const archive = (id, archived) => call(instance, `/chat/${id}/archive`, 'POST', { archived });
  assert.equal((await archive(p.conversation, true)).status, 200);
  const q = await call(instance, '/chat', 'POST', { provider: 'claude', front: true });
  assert.equal(q.status, 201, JSON.stringify(q.body));
  const back = await archive(p.conversation, false);
  assert.deepEqual([back.status, back.body.error, back.body.chat], [409, 'front-open', q.body.conversation], JSON.stringify(back.body));
  assert.equal((await call(instance, '/front')).body.open, q.body.conversation);
  assert.equal((await archive(q.body.conversation, true)).status, 200);
  assert.equal((await archive(p.conversation, false)).status, 200);
  // A window or phone one build behind still says prime: true, and it still means the front chat.
  const old = await call(instance, '/chat', 'POST', { provider: 'claude', prime: true });
  assert.deepEqual([old.status, old.body.error], [409, 'front-open'], JSON.stringify(old.body));
  // A chat marked by v0.1.9 (prefs prime:<chat>, written straight to the database) is one too.
  const db = new DatabaseSync(ledgerPath(instance), { timeout: 5000 });
  try {
    db.prepare("INSERT INTO prefs (key, value) VALUES (?, 'on')").run('prime:' + n.conversation);
    assert.equal((await rows(instance)).find((c) => c.id === n.conversation).front, true, 'a v0.1.9 mark is still a front chat');
    db.prepare('DELETE FROM prefs WHERE key = ?').run('prime:' + n.conversation);
  } finally { db.close(); }
  const listed = await rows(instance);
  assert.equal(listed.find((c) => c.id === p.conversation).front, true);
  assert.equal(listed.find((c) => c.id === n.conversation).front, undefined);
  // The prompt: appended to the system prompt (the stand-in takes one), Capcom's only.
  const system = async (id, after) => { await call(instance, `/chat/${id}/prompt`, 'POST', { text: 'tmp' }); return JSON.parse((await until(instance, (e) => e.conversation === id && e.data?.content?.text?.startsWith('tmp:'), after)).hit.data.content.text.slice(4)).system; };
  assert.match(await system(p.conversation, p.cursor), new RegExp('^\\[fresh\\]P9 ' + FRONT_NAME + ": you are the user's master chat\\..*Mistakes happen, and that's fine\\.", 's'));
  assert.doesNotMatch(await system(n.conversation, n.cursor), new RegExp('P9 ' + FRONT_NAME));
  console.log('PASS Capcom tools: ' + mine.length + ' tools for Capcom, ' + plain.length + ' for a plain chat; hidden: ' + plain.filter(HIDDEN).join(', '));
});

test('Capcom: open_chat starts a worker in another project with no approval and files it there; up to the runaway guard; a plain chat is still asked', { timeout: 300000 }, async (t) => {
  const instance = await boot(t); // Who may start workers: Ask me first, as a new install
  assert.equal((await call(instance, '/delegation', 'POST', { start: 'ask' })).status, 200);
  const other = (await call(instance, '/projects', 'POST', { name: 'Other', work: { kind: 'new', parent: '', name: 'other' } })).body.project.id;
  const p = await agent(t, instance, { front: true }), n = await agent(t, instance);
  const firstCall = p.tool('open_chat', { text: 'hello', title: 'W1', folder: 'other' });
  // File protection is on and Delegation asks first: a plain chat would be asked here; Capcom is not.
  const early = await Promise.race([firstCall.then(() => null), until(instance, (e) => e.conversation === p.conversation && e.type === 'approval', p.cursor).then((x) => x.hit.data)]);
  assert.equal(early, null, 'Capcom\'s worker asked the user: ' + JSON.stringify(early?.toolCall?.title));
  const first = await firstCall;
  assert.ok(first.chat, JSON.stringify(first));
  const w1 = (await rows(instance)).find((c) => c.id === first.chat);
  assert.deepEqual([w1.project, w1.parent, w1.front], [other, p.conversation, undefined], 'filed under the folder\'s project, not Capcom');
  // Capcom goes on to 20, MAX_CHILDREN, and the 21st is refused (a max of 1 saved in Settings is only a row count).
  for (let i = 2; i <= 20; i += 1) assert.ok((await p.tool('open_chat', { text: 'hello', title: 'W' + i })).chat, 'worker ' + i);
  const over = await p.tool('open_chat', { text: 'hello', title: 'W21' });
  assert.equal(over.error, 'too-many-chats', JSON.stringify(over));
  assert.match(over.detail, /^At most 20 running workers per chat, 3 levels deep/);
  // A plain chat in the same folder: the user is still asked (rejected here).
  const pending = n.tool('open_chat', { text: 'hello', title: 'N1', folder: 'other' });
  const ask = await until(instance, (e) => e.conversation === n.conversation && e.type === 'approval', n.cursor);
  assert.match(ask.hit.data.toolCall.title, /^This chat's first worker \(Settings > Chat Focus: Ask me first\)\./);
  await call(instance, `/chat/${n.conversation}/answer`, 'POST', { request: ask.hit.data.request, answer: { optionId: 'reject' } });
  assert.equal((await pending).error, 'not-allowed');
  await call(instance, '/delegation', 'POST', { start: 'agent' });
  // Agent decides, File protection on: the plain chat's worker still asks the usual approval; allowed, it starts.
  const again = n.tool('open_chat', { text: 'hello', title: 'N1' });
  const ask2 = await until(instance, (e) => e.conversation === n.conversation && e.type === 'approval', ask.cursor);
  await call(instance, `/chat/${n.conversation}/answer`, 'POST', { request: ask2.hit.data.request, answer: { optionId: 'allow' } });
  assert.ok((await again).chat);
  console.log('PASS Capcom workers: W1 filed under Other with no approval, 20 started, the 21st refused; the plain chat was asked');
});

test('Capcom: the switch shows the headset beside New chat; it starts one, then opens that one; its row and header wear the headset', { timeout: 180000 }, async (t) => {
  const { setupNext } = await import('./composer-setup.mjs');
  const { page, instance, errors } = await setupNext(t, 'front');
  const shot = async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };
  const button = page.locator('[data-slot="front-button"]');
  // Off by default: no button. Settings > Chat Focus has the switch, named from P9.
  await page.getByRole('button', { name: 'New chat', exact: true }).first().waitFor({ timeout: 20000 });
  await page.waitForTimeout(1500);
  assert.equal(await button.count(), 0, 'the button shows while the switch is off');
  const win = page.locator('[data-slot="settings-window"]');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await win.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const box = win.getByRole('checkbox', { name: FRONT_NAME, exact: true });
  await box.waitFor({ timeout: 10000 });
  await box.scrollIntoViewIfNeeded();
  assert.equal(await box.isChecked(), false);
  await shot('front-switch-off');
  await box.click();
  for (let i = 0; i < 50 && !(await call(instance, '/front')).body.on; i += 1) await new Promise((r) => setTimeout(r, 100));
  assert.equal((await call(instance, '/front')).body.on, true, 'the switch did not reach P9');
  await shot('front-switch-on');
  await page.keyboard.press('Escape'); await win.waitFor({ state: 'detached' });
  // On: the headset starts one, titled with the name.
  await button.waitFor({ timeout: 10000 });
  assert.equal(await button.getAttribute('aria-label'), 'New ' + FRONT_NAME + ' chat');
  await shot('front-button');
  const before = (await rows(instance)).length;
  await button.click();
  let made; for (let i = 0; i < 100 && !made; i += 1) { made = (await rows(instance)).find((c) => c.front); if (!made) await new Promise((r) => setTimeout(r, 100)); }
  assert.ok(made, 'the headset made no front chat');
  assert.equal(made.title, FRONT_NAME);
  assert.equal((await rows(instance)).length, before + 1);
  await page.locator('[data-slot="chat-front"]').waitFor({ timeout: 10000 });
  assert.equal(await page.locator('[data-slot="thread-front"]').count(), 1, 'one row wears the headset');
  await page.waitForFunction((name) => document.querySelector('[data-slot="front-button"]')?.getAttribute('aria-label') === 'Open ' + name, FRONT_NAME, { timeout: 10000 });
  const activeIsFront = () => page.waitForFunction(() => !!document.querySelector('[data-slot="sidebar-thread-card"][data-active="true"] [data-slot="thread-front"]'), null, { timeout: 10000 });
  await activeIsFront(); // the highlighted row is the front chat's
  await shot('front-opened');
  // Open: the button opens that chat and makes no second one.
  await page.getByRole('button', { name: 'New chat', exact: true }).first().click(); // away from it
  await page.locator('[data-slot="chat-front"]').waitFor({ state: 'detached', timeout: 10000 });
  await button.click();
  await page.locator('[data-slot="chat-front"]').waitFor({ timeout: 10000 });
  await activeIsFront();
  await shot('front-reopened');
  assert.equal((await rows(instance)).filter((c) => c.front).length, 1, 'the open button made a second');
  assert.deepEqual(errors, []);
  console.log('PASS Capcom button: hidden while off, ' + FRONT_NAME + ' switch saved, chat ' + made.id.slice(0, 8) + ' made, then opened again with no second');
});

// The name is written once: a stand-in for agents.mjs's FRONT_NAME (a load hook, so the file is untouched) changes the
// front chat's prompt, the lane's prompt and the tool texts, and no other file in apps/ writes the name.
test('Capcom: the name comes from one constant', () => {
  const hook = `data:text/javascript,${encodeURIComponent(`export async function load(url, context, next) { const r = await next(url, context); return url.endsWith('/apps/server/agents.mjs') ? { ...r, source: String(r.source).replace("FRONT_NAME = '${FRONT_NAME}'", "FRONT_NAME = 'Standin'") } : r; }`)}`;
  const reg = `data:text/javascript,${encodeURIComponent(`import { register } from 'node:module'; register(${JSON.stringify(hook)});`)}`;
  const probe = `const c = await import(${JSON.stringify(root + 'apps/server/chat.mjs')}); const d = await import(${JSON.stringify(root + 'apps/server/delegate.mjs')});`
    + ` console.log(JSON.stringify({ front: c.FRONT_PROMPT, lane: c.LANE_PROMPT, tools: JSON.stringify(d.DELEGATE_TOOLS((properties) => ({ type: 'object', properties }))) }));`;
  const run = spawnSync(process.execPath, ['--import', reg, '--input-type=module', '-e', probe], { encoding: 'utf8' });
  assert.equal(run.status, 0, run.stderr);
  const got = JSON.parse(run.stdout.trim().split('\n').at(-1));
  assert.match(got.front, /^P9 Standin: /);
  for (const [k, v] of Object.entries(got)) { assert.match(v, /Standin/, k + ' does not read the name'); assert.doesNotMatch(v, new RegExp(FRONT_NAME + '|Prime'), k + ' writes a name of its own'); }
  // Both send a question about deleting to the user, and say that the approval rule wins over the project's list.
  for (const text of [got.front, got.lane]) {
    assert.match(text, /question[^.]* not about money, merges, sudo, logins, hardware or deleting/);
    assert.match(text, /For a question about money, merges, sudo, logins, hardware or deleting, ask the user/);
    assert.match(text, /wins over the (project's )?list/);
  }
  // Source only (the dev space's copy has no .git): what's-new is release text, kept as it was written.
  const written = fs.readdirSync(path.join(root, 'apps'), { recursive: true }).filter((f) => /\.(mjs|cjs|js|ts|tsx|html|css)$/.test(f) && !/(^|\/)(node_modules|dist|out|build)\//.test(f) && f !== 'web/src/whats-new.mjs')
    .filter((f) => fs.readFileSync(path.join(root, 'apps', f), 'utf8').includes(FRONT_NAME)).map((f) => 'apps/' + f);
  assert.deepEqual(written, ['apps/server/agents.mjs'], 'the name is written outside agents.mjs');
  console.log('PASS Capcom name: a stand-in changed the front prompt, the lane prompt and the tool texts; only agents.mjs writes ' + FRONT_NAME);
});
