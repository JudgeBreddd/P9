// The chat box on /next, in real Electron with the real daemon and the fake agent: attaching any file with the paperclip,
// a big file sent in pieces, a big paste as pasted.txt, a failed load of the attach code, prompt history with Up and Down,
// and an agent's restart request. Covered elsewhere on /next: the picture view (next-live-2 "a sent picture opens full
// size"), quote chips (next-live-2 "/next quotes a reply"), saved drafts (next-live-2 "/next saved drafts"), and a tool
// call across a compaction and Show earlier (chat-events "a call sent again after a compaction", "Show earlier keeps the
// newest plan"; next-live "Show earlier puts the TAIL events"). Copy on a reply's code comes with the Code Block row.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { said, until, setupNext as setup, users } from './composer-setup.mjs';

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==';
const say = (page, text) => page.locator('[data-slot="chat-dock"]').getByText(text, { exact: false }).first().waitFor({ timeout: 15000 });
const chip = (page, name) => page.locator('[data-slot="attach-chip"]', { hasText: name });
const pick = async (page, files) => {
  const [chooser] = await Promise.all([page.waitForEvent('filechooser', { timeout: 10000 }), page.locator('[data-slot="chat-dock"] [aria-label="Attach file"]').click()]);
  return files ? chooser.setFiles(files) : chooser;
};
const editedBy = async (instance, id) => {
  let reply;
  await until(async () => (reply = (await said(instance, id, 'update')).map((e) => e.data.content?.text).find((text) => text?.startsWith('edited:'))), 'the agent edited the file');
  return Object.fromEntries(reply.slice('edited:'.length).split(',').map((pair) => pair.split('=')));
};
const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot({ type: 'png' })).toString('base64')); };

test('/next paperclip: any file attaches; the agent gets its path in the chat\'s folder and edits it there; a Windows device name is refused', { timeout: 120000 }, async (t) => {
  const { instance, id, page, send, errors } = await setup(t, 'a2-files');
  const docx = Buffer.from('PK\x03\x04 any bytes at all');
  const chooser = await pick(page);
  assert.equal(await chooser.element().evaluate((input) => input.accept), '', 'the picker greys nothing out');
  await chooser.setFiles([{ name: 'report.docx', mimeType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', buffer: docx },
    { name: 'empty.txt', mimeType: 'text/plain', buffer: Buffer.alloc(0) }, { name: 'dot.png', mimeType: 'image/png', buffer: Buffer.from(png, 'base64') }]);
  for (const name of ['report.docx', 'empty.txt', 'dot.png']) await chip(page, name).waitFor({ timeout: 10000 });
  await shot(page, 'next-a2-chips');
  await send('edit attached');
  const edited = await editedBy(instance, id);
  assert.deepEqual(Object.keys(edited), ['report.docx', 'empty.txt']);
  for (const [name, uri] of Object.entries(edited)) assert.match(uri, new RegExp('/attachments/' + id + '/' + name.replace('.', '\\.') + '$'), 'saved in the chat\'s own folder');
  assert.equal(await readFile(fileURLToPath(edited['report.docx']), 'utf8'), docx.toString() + ' edited by the agent', 'the agent\'s edit is on disk');
  assert.equal(await readFile(fileURLToPath(edited['empty.txt']), 'utf8'), ' edited by the agent', 'an empty file goes too');
  const user = (await said(instance, id, 'user')).at(-1).data;
  assert.deepEqual([user.text, user.files, user.images?.length], ['edit attached', [{ name: 'report.docx', size: docx.length }, { name: 'empty.txt', size: 0 }], 1]);
  await until(async () => (await page.locator('[data-slot="attach-chip"]').count()) === 0, 'the chips went with the message', 10000);
  // A name the daemon would refuse is refused when attached, with the reason; nothing is attached.
  await pick(page, [{ name: 'CON.txt', mimeType: 'text/plain', buffer: Buffer.from('x') }]);
  await say(page, 'Windows device name such as CON; rename it and attach it again');
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0, 'CON.txt was not attached');
  assert.deepEqual(errors, []);
});

test('/next paperclip: a 7 MiB file goes in pieces with Sending… and its rising share, and the agent edits it whole', { timeout: 120000 }, async (t) => {
  const { instance, id, page, send, errors } = await setup(t, 'big-file');
  const big = Buffer.alloc(7 * 1024 * 1024 + 5, 7);
  await pick(page, [{ name: 'big.bin', mimeType: 'application/octet-stream', buffer: big }]);
  await chip(page, 'big.bin').waitFor({ timeout: 10000 });
  await page.evaluate(() => { window.seen = []; new MutationObserver(() => { const m = /Sending… (\d+)%/.exec(document.querySelector('[data-slot="chat-dock"]')?.textContent ?? ''); if (m) window.seen.push(Number(m[1])); }).observe(document.body, { subtree: true, childList: true, characterData: true }); });
  await send('edit attached');
  const edited = await editedBy(instance, id);
  assert.match(edited['big.bin'], new RegExp('/attachments/' + id + '/big\\.bin$'));
  const disk = await readFile(fileURLToPath(edited['big.bin']));
  assert.ok(disk.subarray(0, big.length).equals(big) && disk.subarray(big.length).toString() === ' edited by the agent', 'the whole file reached the agent');
  const seen = await page.evaluate(() => window.seen);
  assert.ok(seen.length && seen.every((n, i) => n >= 0 && n <= 100 && (i === 0 || n >= seen[i - 1])), 'Sending… n% shown, rising: ' + seen.join(','));
  assert.deepEqual((await said(instance, id, 'user')).at(-1).data.files, [{ name: 'big.bin', size: big.length }]);
  assert.deepEqual(errors, []);
});

test('/next: a big paste attaches as pasted.txt and reaches the agent whole; a short one, one over a selection, or Ctrl+Shift+V stays text', { timeout: 120000 }, async (t) => {
  const { instance, id, page, box, errors } = await setup(t, 'a2-paste');
  const big = 'log line\n'.repeat(600);
  const paste = (text) => box.evaluate((ta, text) => {
    const dt = new DataTransfer(); dt.setData('text/plain', text); const ev = new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true });
    ta.dispatchEvent(ev); return ev.defaultPrevented;
  }, text);
  assert.equal(await paste('a short paste'), false, 'a short paste stays text');
  // The real shortcut through the real clipboard: the big text lands in the box.
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']).catch(() => {});
  await page.evaluate((text) => navigator.clipboard.writeText(text), big);
  await box.click(); await page.keyboard.press('Control+Shift+V');
  await until(async () => await box.inputValue() === big, 'Ctrl+Shift+V put the big paste in the box as text');
  await box.fill('an old prompt'); await box.evaluate((ta) => ta.select());
  assert.equal(await paste(big), false, 'a big paste over a selection replaces it as text');
  await box.fill('edit attached');
  assert.equal(await paste(big), true, 'a big paste is taken from the box');
  await chip(page, 'pasted.txt').waitFor({ timeout: 10000 });
  assert.equal(await box.inputValue(), 'edit attached', 'the typed words stay');
  await shot(page, 'next-a2-paste-chip');
  await box.press('Enter');
  const edited = await editedBy(instance, id);
  assert.equal(await readFile(fileURLToPath(edited['pasted.txt']), 'utf8'), big + ' edited by the agent', 'the paste reached the agent whole, as a file');
  assert.deepEqual(errors, []);
});

test('/next: a failed load of the attach code says so, keeps the draft, and the next attach works', { timeout: 120000 }, async (t) => {
  const { app, page, box, type } = await setup(t, 'a2-chunk');
  await app.evaluate(({ session }) => {
    globalThis.attachRequests = 0;
    session.defaultSession.webRequest.onBeforeRequest((details, callback) => {
      if (/\/_astro\/attach[^/]*\.js/.test(details.url)) callback({ cancel: ++globalThis.attachRequests === 1 }); else callback({});
    });
  });
  await type('keep this draft');
  const notes = [{ name: 'notes.txt', mimeType: 'text/plain', buffer: Buffer.from('n') }];
  await pick(page, notes);
  await say(page, 'Could not load attaching; nothing was attached. Try again.');
  assert.equal(await page.locator('[data-slot="attach-chip"]').count(), 0, 'nothing attached');
  assert.equal(await box.inputValue(), 'keep this draft', 'the draft is kept');
  await pick(page, notes);
  await chip(page, 'notes.txt').waitFor({ timeout: 10000 });
  assert.equal(await box.inputValue(), 'keep this draft', 'the draft is still there');
  assert.equal(await app.evaluate(() => globalThis.attachRequests), 2, 'the attach code was asked for again on the next attach');
});

test('/next: Up in an empty box brings back the prompts sent before, Down goes forward again; typed text is never replaced', { timeout: 120000 }, async (t) => {
  const { page, box, type, agentSaid, errors, instance, id } = await setup(t, 'a2-recall');
  const key = (k) => page.keyboard.press(k), value = () => box.inputValue(), caret = () => box.evaluate((b) => b.selectionStart);
  await type('second'); await key('Shift+Enter'); await page.keyboard.type('one'); await key('Enter');
  await until(() => agentSaid('echo:second\none'), 'second answered');
  await page.getByText('echo:second', { exact: false }).first().waitFor({ timeout: 10000 });
  await box.click();
  await key('ArrowUp'); assert.deepEqual([await value(), await caret()], ['second\none', 0], 'Up in an empty box: the last prompt, caret at its start');
  await key('ArrowUp'); assert.equal(await value(), 'hello', 'Up again: the one before');
  await key('ArrowUp'); assert.equal(await value(), 'hello', 'the first prompt stays');
  await key('End'); await key('ArrowDown'); assert.equal(await value(), 'second\none', 'Down at the end: forward again');
  await key('Control+End'); await key('ArrowDown'); assert.equal(await value(), '', 'Down at the end of the newest: an empty box');
  await page.keyboard.type('hello'); await key('Home'); await key('ArrowUp');
  assert.equal(await value(), 'hello', 'typed text is never replaced, even when it matches a sent prompt');
  // Keys straight after each other, inside a frame: each lands on the caret the recall placed.
  await box.fill(''); await key('ArrowUp'); await key('ArrowUp'); await key('End'); await page.keyboard.type(' again'); await key('Enter');
  await until(async () => (await users(instance, id)).join('|') === 'hello|second\none|hello again', 'the edited recall sent');
  await page.getByText('echo:hello again', { exact: false }).first().waitFor({ timeout: 10000 });
  await key('ArrowUp'); assert.equal(await value(), 'hello again', 'the newest sent prompt comes back first');
  assert.deepEqual(errors, []);
});

// The agent asks through P9's MCP server, as a real one does. The native "Restart P9?" dialog is answered Cancel, so nothing
// restarts; it opening proves the button reached the restart.
test('/next: an agent\'s restart request shows Restart P9 in the chat, which asks to restart P9', { timeout: 120000 }, async (t) => {
  const { Client } = await import('../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js');
  const { StdioClientTransport } = await import('../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js');
  const { app, instance, id, page, send } = await setup(t, 'rs2');
  await send('mcp');
  let entry;
  await until(async () => ([entry] = JSON.parse((await said(instance, id, 'update')).find((e) => e.data.content?.text?.startsWith('mcp:'))?.data.content.text.slice(4) ?? '[]')).length, 'the MCP entry');
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  await client.callTool({ name: 'request_restart', arguments: { reason: 'settings changed' } });
  await app.evaluate(({ dialog }) => { globalThis.asked = []; dialog.showMessageBox = async (_window, options) => { globalThis.asked.push(options.title); return { response: 0 }; }; });
  const notice = page.locator('[data-slot="chat-notice"]', { hasText: 'settings changed' });
  await notice.getByRole('button', { name: 'Restart P9' }).click({ timeout: 15000 });
  await until(async () => (await app.evaluate(() => globalThis.asked)).includes('Restart P9?'), 'the restart dialog', 5000);
  await shot(page, 'next-rs2');
});
