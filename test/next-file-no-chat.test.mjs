// A file added with no chat open: it stays in the box and goes with the words to the chat that opens, on the desktop and the
// phone, or P9 says why it was not added. The daemon answers as each test tells it to.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, atOnce, waitFor } from './next-live-shared.mjs';

// rows: the chats the list answers with; hold: the list waits for window.list(). A file whose name begins with "slow" is read
// only once window.read() is called.
async function noChat(browser, server, width, { rows = [], hold = false } = {}) {
  const phone = width === 390, context = await browser.newContext({ viewport: { width, height: phone ? 844 : 900 }, colorScheme: 'dark', ...(phone && { hasTouch: true, isMobile: true }) });
  const page = await context.newPage(), errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(([rows, hold]) => {
    window.calls = []; window.rows = rows; let cursor = 0, poll = null; const out = [];
    const flush = () => { if (poll && out.length) { poll({ status: 200, body: { events: out.splice(0), cursor } }); poll = null; } };
    window.say = (conversation, type, data) => { out.push({ cursor: ++cursor, conversation, type, data, at: Date.now() }); flush(); };
    const list = new Promise((r) => { window.list = r; }); if (!hold) window.list();
    const read = new Promise((r) => { window.read = r; });
    for (const how of ['arrayBuffer', 'text']) { const was = Blob.prototype[how]; Blob.prototype[how] = async function () { if (this.name?.startsWith('slow')) await read; return was.call(this); }; }
    const url = FileReader.prototype.readAsDataURL; FileReader.prototype.readAsDataURL = function (f) { if (f.name?.startsWith('slow')) void read.then(() => url.call(this, f)); else url.call(this, f); };
    DataTransferItem.prototype.webkitGetAsEntry = function () { return { isDirectory: this.getAsFile()?.type === 'inode/directory' }; };
    window.p9 = { droppedFolder: async () => ({ path: '/w/garden' }), chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'profiles') return { status: 200, body: { profiles: [] } };
      if (action === 'list') { await list; return { status: 200, body: { conversations: window.rows, lists: {} } }; }
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'create') return new Promise((r) => { window.answer = r; });
      if (action === 'quickNote') return { status: 404, body: {} };
      if (action === 'prompt') return { status: 202, body: {} };
      if (action === 'cancel') return { status: 409, body: { error: 'the agent did not answer' } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor } };
      if (action === 'events') return new Promise((r) => { poll = r; flush(); });
      return new Promise(() => {});
    } };
  }, [rows, hold]);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const dock = page.locator('[data-slot="chat-dock"]'), box = page.getByRole('textbox', { name: 'Message composer' }), send = dock.getByRole('button', { name: 'Send', exact: true });
  await box.waitFor(); if (!hold) await page.getByText('Loading chats…').waitFor({ state: 'detached' });
  await page.waitForTimeout(300);
  const put = (how, files) => how === 'paperclip'
    ? Promise.all([page.waitForEvent('filechooser'), dock.getByRole('button', { name: 'Attach file' }).click()]).then(([c]) => c.setFiles(files.map(([name, text]) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(text) }))))
    : page.evaluate(([how, files]) => {
      const dt = new DataTransfer(), ta = document.querySelector('[data-slot="chat-dock"] textarea'); for (const [name, text, type = 'text/plain'] of files) dt.items.add(new File([text], name, { type }));
      ta.focus(); ta.dispatchEvent(how === 'paste' ? new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true }) : new DragEvent('drop', { dataTransfer: dt, bubbles: true, cancelable: true }));
    }, [how, files]);
  const chips = () => dock.locator('[data-slot="attach-chip"]').allTextContents();
  return { page, context, box, send, put, chips, errors, says: dock.locator('[data-slot="live-status"]'),
    has: (names, what) => waitFor(async () => JSON.stringify(await chips()) === JSON.stringify(names), what),
    count: (a) => page.evaluate((a) => window.calls.filter(([b]) => b === a).length, a),
    made: () => page.waitForFunction(() => window.answer).then(() => page.evaluate(() => window.answer({ status: 201, body: { conversation: 'new-1' } }))),
    sent: () => page.evaluate(() => window.calls.filter(([a]) => a === 'prompt').map(([, b]) => [b.id, b.text, [...(b.files ?? []), ...(b.images ?? [])].map((f) => [f.name, atob(f.data)])])),
    shot: async (name) => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name}-${phone ? 'phone' : 'desktop'} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); } };
}
const both = async (t, ways, run) => { const { server, browser } = await openDist(t); await atOnce([1440, 390].flatMap((width) => ways.map((way) => [width, way])), async ([width, way]) => run(browser, server, width, way, `${width} px, ${way}`)); };

test('/next with no chat open: a file from the paperclip, a paste or a drop stays in the box and goes with the words, or alone, to the chat Send starts', { timeout: 120000 }, async (t) => {
  await both(t, ['paperclip', 'paste', 'drop', 'alone'], async (browser, server, width, way, at) => {
    const { context, box, send, put, has, made, sent, count, chips, errors, shot } = await noChat(browser, server, width), words = way === 'alone' ? '' : 'Read this';
    if (words) await box.fill(words);
    await put(way === 'alone' ? 'paperclip' : way, [['plan.txt', 'dig the beds']]); await has(['plan.txt'], at + ': the file is in the box');
    if (way === 'paperclip') await shot('file-no-chat');
    await send.click(); await made(); await waitFor(async () => (await sent()).length, at + ': it is sent');
    assert.deepEqual(await sent(), [['new-1', words, [['plan.txt', 'dig the beds']]]], at); assert.deepEqual([await chips(), await box.inputValue(), await count('create')], [[], '', 1], at);
    assert.deepEqual(errors, []); await context.close();
  });
});

test('/next with no chat open: Send waits for a file still being read; New chat takes it along, beside what is typed there meanwhile; a chat that cannot start leaves it in the box; a chat of another window does not hide it', { timeout: 120000 }, async (t) => {
  await both(t, ['Send', 'New chat', 'refused', 'another window'], async (browser, server, width, way, at) => {
    const { page, context, box, send, put, has, made, sent, count, chips, says, errors } = await noChat(browser, server, width);
    await box.fill('Read this'); await put('paperclip', [['slow.txt', 'one']]);
    await says.getByText('Adding…', { exact: true }).waitFor(); // said 300 ms into a read, over what Send said before it
    await send.click(); await says.getByText('Still adding a file or folder. Send again in a moment.').waitFor(); assert.equal(await count('create'), 0, at);
    if (way === 'another window') { await box.fill(''); await page.evaluate(() => window.say('other-1', 'created', { provider: 'claude', title: 'Of another window' })); await page.waitForTimeout(500); }
    if (way === 'New chat') {
      if (width === 390) await page.getByRole('button', { name: 'Open threads sidebar' }).click();
      await page.getByRole('button', { name: /^New chat/ }).first().click(); await made(); await page.waitForTimeout(500);
      assert.equal(await box.inputValue(), 'Read this', at + ': the words are there at once'); await box.fill('Read this on Friday'); await send.click(); assert.deepEqual(await sent(), [], at + ': nothing goes without the file');
    }
    await page.evaluate(() => window.read()); await has(['slow.txt'], at + ': the file is in the box');
    if (way === 'another window') { assert.equal(await box.inputValue(), ''); assert.deepEqual(errors, []); return context.close(); }
    const words = way === 'New chat' ? 'Read this on Friday' : 'Read this'; assert.equal(await box.inputValue(), words, at); await send.click();
    if (way === 'refused') {
      await page.waitForFunction(() => window.answer); await page.evaluate(() => window.answer({ status: 500, body: { detail: 'The disk is full' } })); await says.getByText('The disk is full').waitFor();
      assert.deepEqual([await chips(), await box.inputValue(), await sent()], [['slow.txt'], 'Read this', []], at); await page.evaluate(() => { window.answer = null; }); await send.click();
    }
    if (way !== 'New chat') await made(); await waitFor(async () => (await sent()).length, at + ': it is sent');
    assert.deepEqual(await sent(), [['new-1', words, [['slow.txt', 'one']]]], at); assert.deepEqual(errors, []); await context.close();
  });
});

test('/next before the chat list is in: a file added goes to the chat the list opens, also one still being read then', { timeout: 120000 }, async (t) => {
  await both(t, ['plan.txt', 'slow.txt'], async (browser, server, width, name, at) => {
    const { page, context, box, send, put, has, sent, chips, says, errors } = await noChat(browser, server, width, { hold: true, rows: [{ id: 'old-1', provider: 'claude', title: 'Beds', created: 1, used: 1, state: 'idle' }] });
    await box.fill('Read this'); await put('paperclip', [[name, 'one']]); if (name === 'plan.txt') await has([name], at);
    await page.evaluate(() => window.list()); await page.getByText('Loading chats…').waitFor({ state: 'detached' }); await page.waitForTimeout(500);
    if (name === 'slow.txt') { await send.click(); assert.deepEqual(await sent(), [], at + ': nothing goes without the file'); await page.evaluate(() => window.read()); }
    await has([name], at + ': the file is in the chat that opened'); await send.click(); await waitFor(async () => (await sent()).length, at + ': it is sent');
    assert.deepEqual(await sent(), [['old-1', 'Read this', [[name, 'one']]]], at); assert.deepEqual([await chips(), await says.getByText(/^Still adding/).count()], [[], 0], at);
    assert.deepEqual(errors, []); await context.close();
  });
});

test('/next with no chat open: a file that cannot be added says so, a fifth one is not sent, a dropped folder is a line in the box, and all that is in the box is there after a reload', { timeout: 120000 }, async (t) => {
  await both(t, ['all'], async (browser, server, width, way, at) => {
    const { page, context, box, send, put, has, count, says, errors, shot } = await noChat(browser, server, width);
    await put('paste', [['bad:name.txt', 'x']]); await says.getByText(/^Not attached: .*bad:name\.txt/).waitFor(); await shot('file-no-chat-refused');
    await put('drop', [['garden', '', 'inode/directory']]); await waitFor(async () => (await box.inputValue()).includes('Folder: /w/garden'), at + ': the folder');
    await put('paste', [1, 2, 3, 4].map((n) => [`f${n}.txt`, 'file ' + n])); await has([1, 2, 3, 4].map((n) => `f${n}.txt`), at);
    await put('paste', [['f5.txt', 'file 5']]); await says.getByText(/^Not attached: /).waitFor(); assert.equal(await count('create'), 0);
    await page.waitForTimeout(800); await page.reload(); await has([1, 2, 3, 4].map((n) => `f${n}.txt`), at + ': after a reload'); assert.equal(await box.inputValue(), 'Folder: /w/garden');
    assert.deepEqual(errors, []); await context.close();
  });
});

test('/next with no chat open: a file still being read holds up no other chat and says nothing there; one taken out after Send leaves nothing to send; a long paste that cannot be attached is text; a file alone keeps the box after a reload; a late file comes after the files added since, a fifth is refused; a second New chat leaves it with the first; one added after the open chat was deleted elsewhere goes to the next chat', { timeout: 120000 }, async (t) => {
  await both(t, ['another chat', 'taken out', 'long paste', 'reload', 'late files', 'two New chats', 'deleted elsewhere'], async (browser, server, width, way, at) => {
    const { page, context, box, send, put, has, made, sent, count, chips, says, errors } = await noChat(browser, server, width), other = () => page.evaluate(() => window.say('other-1', 'created', { provider: 'claude', title: 'Beds' }));
    const list = async () => { if (width === 390) await page.getByRole('button', { name: 'Open threads sidebar' }).click(); };
    const newChat = async (id) => { await page.evaluate(() => { window.answer = null; }); await list(); await page.getByRole('button', { name: /^New chat/ }).first().click(); await page.waitForFunction(() => window.answer); await page.evaluate((id) => window.answer({ status: 201, body: { conversation: id } }), id); await page.locator(`[data-thread-chat="${id}"]`).waitFor(); await page.waitForTimeout(300); };
    if (way === 'late files') {
      await put('paperclip', [['a.txt', 'a'], ['slow.txt', '1'], ['slow2.txt', '2'], ['slow3.txt', '3']]); await has(['a.txt'], at); await newChat('new-1'); await put('paste', [['b.txt', 'b']]); await has(['a.txt', 'b.txt'], at);
      await page.evaluate(() => window.read()); await has(['a.txt', 'b.txt', 'slow.txt', 'slow2.txt'], at + ': in the order they are ready'); await says.getByText(/^Not attached: /).waitFor();
    } else if (way === 'two New chats') {
      await box.fill('Read this'); await put('paperclip', [['slow.txt', 'one']]); await newChat('new-1'); await newChat('new-2');
      await page.evaluate(() => window.read()); await page.waitForTimeout(500); assert.deepEqual([await box.inputValue(), await chips()], ['', []], at + ': the second chat');
      await list(); await page.locator('[data-slot="sidebar-thread"]').nth(1).click(); await page.locator('[data-thread-chat="new-1"]').waitFor(); await has(['slow.txt'], at + ': the first chat'); assert.equal(await box.inputValue(), 'Read this', at);
    } else if (way === 'deleted elsewhere') {
      await newChat('new-1'); await page.evaluate(() => { window.answer = null; window.say('new-1', 'deleted', {}); }); await page.locator('[data-thread-chat="new-1"]').waitFor({ state: 'detached' });
      await put('paperclip', [['plan.txt', 'dig']]); await has(['plan.txt'], at); await box.fill('Read this'); await send.click(); await page.waitForFunction(() => window.answer);
      await page.evaluate(() => window.answer({ status: 201, body: { conversation: 'new-2' } })); await waitFor(async () => (await sent()).length, at + ': it is sent'); assert.deepEqual([await sent(), await chips()], [[['new-2', 'Read this', [['plan.txt', 'dig']]]], []], at);
    } else if (way === 'another chat') {
      await put('paperclip', [['slow.txt', 'one'], ['bad:name.txt', 'x']]); await other();
      if (width === 390) await page.getByRole('button', { name: 'Open threads sidebar' }).click();
      await page.getByRole('button', { name: /Beds/ }).first().click(); await page.locator('[data-thread-chat="other-1"]').waitFor(); await page.waitForTimeout(300);
      await box.fill('Water them'); await send.click(); await waitFor(async () => (await sent()).length, at + ': it is sent'); await page.evaluate(() => window.read()); await page.waitForTimeout(500);
      assert.deepEqual([await sent(), await chips(), await says.getByText(/Still adding|Not attached/).count()], [[['other-1', 'Water them', []]], [], 0], at);
    } else if (way === 'taken out') {
      await put('paperclip', [['plan.txt', 'dig']]); await has(['plan.txt'], at); await send.click(); await page.waitForFunction(() => window.answer);
      await page.getByRole('button', { name: 'Remove plan.txt' }).click(); await has([], at); await made(); await page.waitForTimeout(700);
      assert.deepEqual([await sent(), await says.count()], [[], 0], at); await box.fill('Water them'); await page.waitForTimeout(300); assert.deepEqual(await sent(), [], at + ': the next words wait for Send');
    } else if (way === 'long paste') {
      const names = [1, 2, 3, 4].map((n) => `f${n}.txt`), long = 'long '.repeat(2000); await put('paste', names.map((n) => [n, 'file ' + n])); await has(names, at); await box.fill('Read this');
      await page.evaluate((long) => { const dt = new DataTransfer(), ta = document.querySelector('[data-slot="chat-dock"] textarea'); dt.setData('text/plain', long); ta.setSelectionRange(9, 9); ta.dispatchEvent(new ClipboardEvent('paste', { clipboardData: dt, bubbles: true, cancelable: true })); }, long);
      await waitFor(async () => (await box.inputValue()) === 'Read this' + long, at + ': the paste is text in the box'); assert.deepEqual(await chips(), names, at);
    } else {
      await put('paperclip', [['plan.txt', 'dig']]); await has(['plan.txt'], at); await page.waitForTimeout(800); await page.reload(); await has(['plan.txt'], at + ': after a reload');
      await other(); await page.waitForTimeout(500); assert.deepEqual([await chips(), await count('create')], [['plan.txt'], 0], at + ': another window\'s chat does not hide it');
    }
    assert.deepEqual(errors, []); await context.close();
  });
});

// What Send said while a file was still being read is not written over by the adding: not by "Adding…", its end or its refusals.
const STILL = 'Still adding a file or folder. Send again in a moment.', UNSENT = 'Not sent yet: what you added is in the box now. Press Send.';
test('/next: a message Send refused while a file was being read says so until it is sent or the box is empty, also after a refused file, typing, a second file, New chat and another chat', { timeout: 120000 }, async (t) => {
  await both(t, ['sent', 'refused file', 'emptied', 'New chat', 'another chat'], async (browser, server, width, way, at) => {
    const rows = way === 'another chat' ? [{ id: 'old-1', provider: 'claude', title: 'Beds', created: 1, used: 2, state: 'idle' }, { id: 'old-2', provider: 'claude', title: 'Tools', created: 1, used: 1, state: 'idle' }] : [];
    const { page, context, box, send, put, has, made, sent, count, chips, says, errors, shot } = await noChat(browser, server, width, { rows });
    const line = (words, what) => waitFor(async () => (await says.allTextContents()).join() === words, `${at}: ${what}`);
    const go = async (name) => { if (width === 390) await page.getByRole('button', { name: 'Open threads sidebar' }).click(); await page.getByRole('button', { name }).first().click(); };
    await box.fill('Read this');
    // Send right after the file, so "Adding…" comes after its answer.
    await put('paste', [['slow.txt', 'one'], ...(way === 'refused file' ? [['bad:name.txt', 'x']] : [])]); await send.click();
    await line(STILL, 'refused'); await page.waitForTimeout(700); await line(STILL, 'still said once the read is slow'); assert.equal(await count('create'), 0, at);
    if (way === 'sent') await shot('send-refused');
    if (way === 'emptied') {
      await box.fill(''); await line('', 'the box is empty'); await page.evaluate(() => window.read()); await has(['slow.txt'], at);
      await page.waitForTimeout(300); await line('', 'nothing was held back'); assert.deepEqual(errors, []); return context.close();
    }
    if (way === 'New chat') { await go(/^New chat/); await made(); await page.locator('[data-thread-chat="new-1"]').waitFor(); await line(STILL, 'the box went to the new chat'); }
    if (way === 'another chat') { await go(/Tools/); await page.locator('[data-thread-chat="old-2"]').waitFor(); await line('', 'nothing there'); }
    await page.evaluate(() => window.read());
    if (way === 'another chat') { await page.waitForTimeout(500); await line('', 'nothing there after the read'); await box.fill('For Tools'); await send.click(); await waitFor(async () => (await sent()).length, at); await go(/Beds/); await page.locator('[data-thread-chat="old-1"]').waitFor(); }
    await has(['slow.txt'], at + ': the file is in the box');
    if (way === 'refused file') { await waitFor(async () => /^Not attached: .*bad:name\.txt.* Your message was not sent\.$/.test((await says.allTextContents()).join()), at + ': both are said'); await box.fill('Read this now'); }
    if (way === 'New chat') {
      await page.evaluate(() => { window.answer = null; }); await go(/^New chat/); await page.waitForFunction(() => window.answer); await page.evaluate(() => window.answer({ status: 201, body: { conversation: 'new-2' } }));
      await page.locator('[data-thread-chat="new-2"]').waitFor(); await line('', 'the second new chat has nothing to send');
      if (width === 390) await page.getByRole('button', { name: 'Open threads sidebar' }).click(); await page.locator('[data-slot="sidebar-thread"]', { hasText: 'New chat' }).nth(1).click(); await page.locator('[data-thread-chat="new-1"]').waitFor();
    }
    const others = way === 'another chat' ? 1 : 0; // the message sent in Tools
    await line(UNSENT, 'not sent, and the file is in'); assert.equal((await sent()).length, others, at + ': nothing goes by itself');
    if (way === 'sent') {
      await shot('send-refused-added'); await box.fill('Read this now'); await line(UNSENT, 'typing leaves it');
      await page.evaluate(() => { const was = Blob.prototype.arrayBuffer, url = FileReader.prototype.readAsDataURL, more = new Promise((r) => { window.more = r; }); Blob.prototype.arrayBuffer = async function () { await more; return was.call(this); }; FileReader.prototype.readAsDataURL = function (f) { void more.then(() => url.call(this, f)); }; });
      await put('paste', [['two.txt', 'two']]); await line(STILL, 'a second file is read'); await page.waitForTimeout(500); await line(STILL, 'and is slow'); await page.evaluate(() => window.more()); await has(['slow.txt', 'two.txt'], at); await line(UNSENT, 'the second is in too');
    }
    if (way === 'refused file') { await page.getByRole('button', { name: 'Remove slow.txt' }).click(); await line('Not sent yet. Press Send.', 'the file was taken out'); }
    await send.click(); await waitFor(async () => !(await says.allTextContents()).join().includes('Not sent yet'), at + ': gone at the next Send');
    if (way === 'sent' || way === 'refused file') await made();
    await waitFor(async () => (await sent()).length > others, at + ': it is sent'); assert.deepEqual((await sent()).slice(others).map(([, words, got]) => [words, got.map(([n]) => n)]), [[way === 'sent' || way === 'refused file' ? 'Read this now' : 'Read this', { sent: ['slow.txt', 'two.txt'], 'refused file': [] }[way] ?? ['slow.txt']]], at);
    await waitFor(async () => !(await chips()).length && !(await says.allTextContents()).join().includes('ot sent'), at + ': nothing left to say'); assert.deepEqual(errors, []); await context.close();
  });
});

test('/next: a first Send that waits for its chat is never called not sent, and a file refused meanwhile is still said once it went', { timeout: 120000 }, async (t) => {
  await both(t, ['a slow file', 'a refused file too'], async (browser, server, width, way, at) => {
    const { page, context, box, send, put, made, sent, says, errors } = await noChat(browser, server, width), refused = way === 'a refused file too';
    await page.evaluate(() => { window.lines = new Set(); new MutationObserver(() => window.lines.add(document.querySelector('[data-slot="chat-dock"] [data-slot="live-status"]')?.textContent ?? '')).observe(document.body, { subtree: true, childList: true, characterData: true }); });
    await box.fill('Read this'); await send.click(); await page.waitForFunction(() => window.answer);
    await put('paste', [['slow.txt', 'one'], ...(refused ? [['bad:name.txt', 'x']] : [])]); await made(); await page.locator('[data-thread-chat="new-1"]').waitFor(); await page.waitForTimeout(500);
    assert.deepEqual(await sent(), [], at + ': it waits for the file'); await page.evaluate(() => window.read());
    await waitFor(async () => (await sent()).length, at + ': it goes by itself'); assert.deepEqual(await sent(), [['new-1', 'Read this', [['slow.txt', 'one']]]], at); await page.waitForTimeout(300);
    assert.deepEqual(await page.evaluate(() => [...window.lines].filter((x) => /not sent|Send again/i.test(x))), [], at);
    if (refused) assert.match((await says.allTextContents()).join(), /^Not attached: .*bad:name\.txt/, at + ': why the file is missing');
    assert.deepEqual(errors, []); await context.close();
  });
});

test('/next: a refused Stop is said beside a message that was not sent', { timeout: 120000 }, async (t) => {
  await both(t, ['Stop'], async (browser, server, width, way, at) => {
    const { page, context, box, send, put, has, says, errors, count, shot } = await noChat(browser, server, width, { rows: [{ id: 'old-1', provider: 'claude', title: 'Beds', created: 1, used: 1, state: 'turn' }] });
    await box.fill('Read this'); await put('paste', [['slow.txt', 'one']]); await send.click(); await says.getByText(STILL).waitFor();
    await page.evaluate(() => window.read()); await has(['slow.txt'], at); await says.getByText(UNSENT).waitFor();
    await box.click(); await box.press('Escape'); await waitFor(async () => count('cancel'), at + ': the Stop went');
    await waitFor(async () => (await says.allTextContents()).join() === 'Not stopped (the agent did not answer). The turn may still be running. ' + UNSENT, at + ': both are said');
    await shot('stop-refused'); assert.deepEqual(errors, []); await context.close();
  });
});
