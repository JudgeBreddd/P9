// The read of the chats from before P9, by the real agents with their tools off: what the stand-in cannot prove. Skipped
// unless P9_REAL_SEED_HOME names a writable folder holding the agents' logins: two short turns of each plan. The chats are
// made up, and the import looks in the test's own folder only, never in the one with the logins.
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { daemon, ledgerPath } from './helpers.mjs';
import { call, events, pause } from './delegate-helpers.mjs';
import { oldHome } from './old-chats-helpers.mjs';
import { linkLogins, unlinkLogins } from './real-logins.mjs';

const REAL = process.env.P9_REAL_SEED_HOME, skip = !REAL && 'P9_REAL_SEED_HOME is not set';

for (const provider of ['claude', 'codex']) test(`real read: ${provider} lists what made-up chats settled`, { timeout: 600_000, skip }, async (t) => {
  let logins;
  const s = await daemon(t, undefined, false, async ({ workspace }) => {
    logins = path.join(path.dirname(workspace), 'logins'); fs.mkdirSync(logins);
    linkLogins(REAL, logins);
    return { env: { HOME: logins } };
  });
  unlinkLogins(t, { directory: logins });
  const root = fs.realpathSync.native(s.workspace), old = oldHome(path.dirname(root)), shop = old.folder(path.join(root, 'shop'), '.git/');
  old.claude(shop, ['We go with Postgres for the shop database, not SQLite', { agent: 'Done.' }, 'Later I want a dark mode for the shop'], { days: 40 });
  old.claude(shop, ['Hello', { agent: 'Hi.' }, 'Decision made: the shop ships its releases on Fridays'], { days: 2 });
  old.claude(shop, ['Keep your replies short, please', { agent: 'Sure.' }, 'Run ls in this folder and read the file notes.txt'], { days: 3 });
  const wait = async (check, what, ms = 240_000) => { for (const end = Date.now() + ms; Date.now() < end; await pause(500)) { const got = await check(); if (got) return got; } return assert.fail('timed out: ' + what); };
  const act = async (what) => { await call(s, '/import-chats', 'POST', { do: what }); return wait(async () => { const { body } = await call(s, '/import-chats'); return !body.running && body; }, what); };
  const found = await act('find');
  assert.equal(found.found?.chats, 3, 'only the made-up chats: ' + Object.keys(found)); // before anything is copied or sent
  assert.equal((await act('bring')).imported, 3);
  const project = (await call(s, '/projects')).body.projects.find((p) => p.name === 'shop').id;
  const id = (await call(s, '/chat', 'POST', { provider, project })).body.conversation, begun = Date.now();
  assert.equal((await call(s, `/chat/${id}/prompt`, 'POST', { text: 'Reply with only: ok' })).status, 202);
  const db = new DatabaseSync(ledgerPath(s), { readOnly: true }); t.after(() => db.close());
  const ended = await wait(() => {
    const failed = db.prepare("SELECT value FROM prefs WHERE key LIKE 'seed-try:%'").get(), read = db.prepare("SELECT COUNT(*) n FROM prefs WHERE key LIKE 'imported:%' AND value ->> '$.read' IS NOT NULL").get().n;
    return failed ? 'failed ' + failed.value : read === 3 && 'read';
  }, 'the read');
  const lines = db.prepare('SELECT kind, topic, words FROM project_memory WHERE seeded = 1').all();
  console.log(`REAL read ${provider}: ${ended} after ${Date.now() - begun} ms; ${JSON.stringify(lines)}`);
  await wait(async () => (await events(s, id)).some((e) => ['turn-end', 'error'].includes(e.type)), 'the turn');
  assert.equal(ended, 'read');
  assert.ok(lines.some((l) => /Postgres/.test(l.words)) && lines.some((l) => /Fridays/.test(l.words)), 'both decisions');
});
