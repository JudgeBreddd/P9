// /next: the approval card on a window and a phone: a long command's flagged lines, the whole of it to open and copy, a
// reason that quotes nothing, the fields beside a command, and a change with its file and what is left out of it.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist, A, ev, HISTORY, LIST } from './next-live-shared.mjs';
import { askFiles, askText } from '../apps/server/chat.mjs';

const RM = 'rm -rf "$OUT/cache"';
const lines = Array.from({ length: 700 }, (_, i) => `echo "step ${i} of the build" >> "$OUT/log"`);
lines.splice(350, 0, RM);
const LONG = lines.join('\n'), QUOTES = `Reason: a delete whose target is known only when it runs: \`${RM}\``;
const options = [{ optionId: 'allow', name: 'Yes', kind: 'allow_once' }, { optionId: 'reject', name: 'No', kind: 'reject_once' }];
const CARDS = {
  'long-command': [{ title: LONG, kind: 'execute', rawInput: { command: LONG, description: 'Build the example', timeout: 600000 } }, QUOTES],
  'quotes-nothing': [{ title: LONG, kind: 'execute', rawInput: { command: LONG } }, 'Reason: this command needs approval'],
  'fields': [{ title: 'ls build', kind: 'execute', rawInput: { command: 'ls build', cwd: '/workspace/example', dangerouslyDisableSandbox: true } }],
  'long-title': [{ title: 'Add nine scripts to the sprint?\n' + Array.from({ length: 40 }, (_, i) => `script ${i}: checks one part of the example`).join('\n') }],
  'edit': [{ toolCallId: 'e1', title: 'Edit notes.md', rawInput: { file_path: '/workspace/example/notes.md' } }],
  'edit-passed-on': [{ toolCallId: 'e1', title: 'Edit notes.md', rawInput: { file_path: '/workspace/example/notes.md' } }],
  'many-files': [{ title: 'Edit files', kind: 'edit', locations: Array.from({ length: 300 }, (_, i) => ({ path: `/workspace/example/part-${i}.md` })), content: [{ type: 'diff', path: '/workspace/example/part-0.md', oldText: 'old', newText: 'new' }] }],
  'passed-on': [{ title: 'npm install', kind: 'execute', rawInput: { command: 'npm install', cwd: '/workspace/example', dangerouslyDisableSandbox: true } }, 'Reason: it runs outside the sandbox'],
  'long-change': [{ title: 'Edit files', kind: 'edit', locations: [{ path: '/workspace/example/other.md' }], content: [{ type: 'diff', path: '/workspace/example/notes.md', oldText: 'old', newText: Array.from({ length: 300 }, (_, i) => 'line ' + i).join('\n') }] }],
};

test('/next: an approval card shows the lines the reason quotes, the fields and the file, and says what it leaves out', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.context().grantPermissions(['clipboard-read', 'clipboard-write']);
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(({ list, history }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); history.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 10 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 10 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { list: LIST, history: [...HISTORY, ev(9, A, 'user', { text: 'Build the example' })] });
  // A page left open over an update cannot load a part's file any more: the card must not need one.
  await page.route(/approval-card/, (route) => route.fulfill({ status: 404 }));
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const shot = async (name) => { await page.waitForTimeout(500); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  let cursor = 10;
  // Draws one card, on both widths; look checks it while it is up.
  const draw = async (name, look, extra) => {
    const [toolCall, reason] = CARDS[name], request = 'r-' + name + (extra?.said ? '-said' : '');
    await page.evaluate((e) => window.push(e), ev(++cursor, A, 'approval', { request, toolCall, options, ...askText(toolCall, reason), files: askFiles(toolCall), ...extra }));
    const ask = page.locator(`[data-msg$=":ask:${request}"]`);
    await ask.locator('[data-slot="ask-card"]').waitFor({ timeout: 15000 });
    for (const [size, width, height] of [['desktop', 1440, 900], ['phone', 390, 844]]) {
      await page.setViewportSize({ width, height });
      await ask.scrollIntoViewIfNeeded();
      await page.waitForTimeout(300);
      await ask.getByRole('button', { name: 'Yes', exact: true }).scrollIntoViewIfNeeded();
      await shot(`${request.slice(2)}-${size}`);
      assert.ok(await ask.evaluate((el) => el.scrollWidth <= el.clientWidth), `${name}: the card is wider than the ${size}`);
    }
    await look?.(ask);
    await page.setViewportSize({ width: 1440, height: 900 });
    await page.evaluate((e) => window.push(e), ev(++cursor, A, 'answered', { request, answer: { outcome: { outcome: 'selected', optionId: 'reject' } } }));
    await ask.waitFor({ state: 'detached' });
  };

  await draw('long-command', async (ask) => {
    assert.match(await ask.locator('[data-ask-part]').innerText(), /Only part of this command is shown: it has 701 lines and [\d,]+ characters\. These are the lines the reason quotes\.\s+Line 351/);
    assert.equal(await ask.locator('[data-ask-place] mark').innerText(), RM);
    assert.notEqual(await ask.locator('mark').evaluate((el) => getComputedStyle(el).backgroundColor), 'rgb(255, 255, 0)', "the browser's own yellow, under the theme's light text");
    assert.match(await ask.locator('[data-ask-why]').innerText(), /Build the example\nReason: a delete/);
    assert.equal(await ask.locator('[data-ask-fields]').innerText(), 'timeout: 600000');
    const whole = ask.locator('[data-ask-command]');
    assert.equal(await whole.locator('pre').isVisible(), false);
    await whole.locator('summary').click();
    assert.equal(await whole.locator('pre').textContent(), LONG);
    await whole.scrollIntoViewIfNeeded();
    await shot('long-command-opened-phone');
    await whole.getByRole('button', { name: 'Copy the command' }).click();
    await whole.locator('[data-slot="copied"]').waitFor({ timeout: 5000 });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), LONG);
  });
  await draw('quotes-nothing', async (ask) => {
    assert.match(await ask.locator('[data-ask-part]').innerText(), /Only part of this command is shown.*The reason quotes none of it, so these are only its first lines\./);
    assert.equal(await ask.locator('mark').count(), 0);
    assert.equal(await ask.locator('[data-ask-command] summary').innerText(), 'Show the whole command');
  });
  await draw('fields', async (ask) => {
    assert.equal(await ask.locator('[data-ask-fields]').innerText(), 'cwd: /workspace/example\ndangerouslyDisableSandbox: true');
    assert.equal(await ask.locator('[data-ask-part], [data-ask-command]').count(), 0, 'a short command is not folded');
  });
  await draw('long-change', async (ask) => {
    assert.match(await ask.innerText(), /\/workspace\/example\/notes\.md\n− old\n\+ line 0/);
    assert.equal(await ask.locator('[data-ask-left]').innerText(), 'Only the first 200 lines of this change are shown. 102 more lines left out.');
    assert.equal(await ask.locator('[data-slot="ask-card"] [data-ask-files]').innerText(), 'Files: /workspace/example/notes.md, /workspace/example/other.md');
  });
  await draw('long-title', async (ask) => {
    assert.match(await ask.locator('[data-slot="ask-card"]').innerText(), /Add nine scripts to the sprint\?[^]*script 39/);
    assert.equal(await ask.locator('[data-ask-command]').count(), 0);
  });
  await draw('many-files', async (ask) => {
    assert.match(await ask.locator('[data-ask-files]').textContent(), /part-299\.md$/);
    assert.ok(await ask.evaluate((el) => el.offsetHeight < innerHeight), 'the card with 300 files is higher than the phone');
  });
  // Three edits at once, two of one file, and the steps hidden: the card holds the change of its own call.
  for (const [i, file] of ['notes', 'notes', 'other'].entries()) await page.evaluate((e) => window.push(e), ev(++cursor, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 'e' + (i + 1), title: `Edit ${file}.md`, kind: 'edit', status: 'pending', content: [{ type: 'diff', path: `/workspace/example/${file}.md`, oldText: 'old ' + (i + 1), newText: 'new ' + (i + 1) }] }));
  await page.getByRole('button', { name: 'Hide steps' }).click();
  await draw('edit', async (ask) => {
    assert.match(await ask.innerText(), /− old 1\n\+ new 1/);
    assert.doesNotMatch(await ask.innerText(), /new [23]|P9 was not given all/);
  }, { missing: true });
  const said = { by: 'Lead', text: 'Changes one line of the notes.' };
  await draw('edit-passed-on', async (ask) => {
    const whole = ask.locator('[data-ask-command]');
    assert.equal(await whole.locator('summary').innerText(), 'In the words of “Lead”. Show the whole request');
    assert.match(await whole.locator('pre').textContent(), /− old 1\n\+ new 1/);
  }, { missing: true, said: { ...said, missing: true } });
  await draw('long-change', async (ask) => {
    const part = ask.locator('[data-ask-command]');
    assert.equal(await part.locator('summary').innerText(), 'In the words of “Lead”. Show the request, as much as P9 kept');
    await part.locator('summary').click();
    assert.match(await part.innerText(), /Copy what P9 kept/);
  }, { said });
  await draw('passed-on', async (ask) => {
    assert.ok(await ask.locator('[data-ask-fields]').isVisible() && await ask.locator('[data-ask-why]').isVisible(), 'the fields and the reason stand outside the fold');
    assert.match(await ask.locator('[data-ask-fields]').innerText(), /dangerouslyDisableSandbox: true/);
    const whole = ask.locator('[data-ask-command]');
    assert.equal(await whole.locator('summary').innerText(), 'In the words of “Lead”. Show the whole request');
    await whole.locator('summary').click();
    await whole.getByRole('button', { name: 'Copy the request' }).click();
    await whole.locator('[data-slot="copied"]').waitFor({ timeout: 5000 });
    assert.equal(await page.evaluate(() => navigator.clipboard.readText()), await whole.locator('pre').textContent());
  }, { said: { by: 'Lead', text: 'Installs the example\u2019s packages, outside the sandbox.' } });
  assert.deepEqual(errors, []);
});
