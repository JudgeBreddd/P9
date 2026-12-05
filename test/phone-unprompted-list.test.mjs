import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import { remoteDaemon, root } from './helpers.mjs';
import { phone } from './phone-c16-helpers.mjs';

// A run nobody prompted (a background task's report, "bg-run") on a chat the phone has not opened: its list row reads the
// chat's state from GET /chat. That run sends only agent output, so the row lists again when it starts (Working), and its
// end, after the quiet time, comes as an unprompted turn-end (idle again). The run sends no closing usage_update.
test('A phone list row shows a run nobody prompted as Working while it runs, and idle once it ends', { timeout: 120000 }, async (t) => {
  const QUIET = 6000;
  const setup = async ({ workspace }) => { await mkdir(path.join(workspace, 'proj')); return { env: { P9_UNPROMPTED_QUIET_MS: String(QUIET) } }; };
  const server = await remoteDaemon(t, { setup, args: ['--acp-override', path.join(root, 'test/fake-acp-agent.mjs')] });
  const made = async () => (await server.desk('/chat', 'POST', { provider: 'claude', folder: 'proj' })).body.conversation;
  const events = async (id) => (await server.desk('/chat/events?after=0&only=' + id)).body.events;
  const ends = async (id) => (await events(id)).filter((e) => e.type === 'turn-end');
  const until = async (what, check, ms = 20000) => { for (const end = Date.now() + ms; Date.now() < end; await new Promise((r) => setTimeout(r, 200))) if (await check()) return; throw new Error('timed out: ' + what); };
  const quiet = await made(), shown = await made();
  await server.desk('/chat/' + shown + '/prompt', 'POST', { text: 'hello' });
  await until('the shown chat\'s turn ends', async () => (await ends(shown)).length === 1);
  {
    const { page } = await phone(t, server);
    await page.evaluate((id) => localStorage.setItem('p9-last-chat', id), shown); // the first read takes this chat; the other stays a stub
    await page.reload();
    const row = page.locator('.row[data-chat="' + quiet + '"]');
    await row.waitFor({ timeout: 15000 });
    await server.desk('/chat/' + quiet + '/prompt', 'POST', { text: 'bg-run' });
    await until('the prompted turn ends', async () => (await ends(quiet)).length === 1);
    await until('the unprompted run starts', async () => (await events(quiet)).some((e) => e.type === 'update' && e.data?.content?.text === 'bg-run done'));
    await page.waitForSelector('.row[data-chat="' + quiet + '"][data-run="working"]', { timeout: 10000 });
    await until('the unprompted run ends with a turn-end', async () => (await ends(quiet)).length === 2, QUIET + 15000);
    const end = (await ends(quiet))[1];
    assert.deepEqual(end.data, { stopReason: 'end_turn', unprompted: true });
    await page.waitForSelector('.row[data-chat="' + quiet + '"][data-run="idle"]', { timeout: 10000 });
    await page.screenshot({ path: (process.env.P9_SCREENSHOTS || '/tmp') + '/phone-unprompted-list.png' });
  }
  await new Promise((r) => setTimeout(r, QUIET + 1000));
  assert.equal((await ends(quiet)).length, 2, 'one end for the run, not a second after another quiet time');
});
