// The Files editor (next/code-editor.tsx) as a reader and a typist meet it: at a line of a long file, coloured while typing, at a
// phone's speed, read-only, with Find open, and with the file's own line ends. The panels it opens from are next-live-2's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, LIST, chunk, ev, openDist } from './next-live-shared.mjs';
import { fileReadOnly, fileText, fileTextIs } from './file-text.mjs';

const LINES = 5000;
const DISK = {
  'big.py': Array.from({ length: LINES }, (_, i) => i % 5 ? `    value_${i + 1} = compute(${i + 1}, "text")  # line ${i + 1}` : `def step_${i + 1}(count):`).join('\n') + '\n',
  'small.py': 'def step(count):\n    return count\n',
  'crlf.txt': 'one\r\ntwo\r\nthree\r\n', 'tabs.ts': 'function a() {\n\treturn 1\n}\n', 'note.md': '# Title\n\nSome *words* here\n', 'run.sh': 'echo "hi" # say it\n', 'data.json': '{"a": 1}\n', 'spaced.ts': 'function a() {\n   // odd\n    return 1\n}\n', 'look.css': 'a { color: red }\n',
};
const P = '44444444-4444-4444-8444-444444444444';

async function open(t, { width = 1440, height = 900, touch = false, dark = true } = {}) {
  const { server, browser } = await openDist(t);
  const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch });
  const page = await context.newPage(), errors = [];
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));
  const names = [...Object.keys(DISK), 'big.py:200', 'locked.py'];
  const history = [ev(1, A, 'user', { text: 'Which files?' }), chunk(2, A, 'See ' + names.map((n) => '`' + n + '`').join(', ') + '.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ list, history, disk, P }) => {
    window.saves = [];
    const found = (p) => p === 'locked.py' ? { type: 'text', rel: p, project: true } : { type: 'text', rel: p.split(':')[0], ...(p.includes(':') && { line: Number(p.split(':')[1]) }) };
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: P, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter((e) => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'chatPaths') return { status: 200, body: { found: body.paths.map((p) => ({ text: p, real: '/w/' + p, ...found(p) })) } };
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'read') return { status: 200, body: { content: disk[body.path], hash: 'h' } };
        if (action === 'projectRead') return { status: 200, body: { content: 'x = 1\n', hash: 'p' } };
        if (action === 'save') { window.saves.push(body); return { status: 200, body: { hash: 'h2' } }; }
        return new Promise(() => {});
      },
    };
  }, { list: LIST.map((c) => c.id === A ? { ...c, project: P } : c), history, disk: DISK, P });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const link = (p) => page.locator('[data-reply]').first().locator(`[data-path-link][data-path="${p}"]`);
  await link('big.py').waitFor({ timeout: 15000 });
  await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark);
  const ed = page.locator('[data-slot="file-editor"]'), text = ed.locator('[data-slot="file-text"]');
  return { page, link, ed, text, errors, context,
    settled: () => page.evaluate(() => Promise.allSettled(document.getAnimations().map((a) => a.finished))),
    shot: async (name) => { if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); },
    close: async () => { await page.keyboard.press('Escape'); await ed.waitFor({ state: 'detached' }); } };
}

// The middle time of 20 keys, each from its press to the frame that draws it.
const keyTimes = (text) => text.evaluate(async () => {
  const out = [];
  for (const c of 'total = count + 1234') {
    const t0 = performance.now();
    document.execCommand('insertText', false, c);
    await new Promise((r) => requestAnimationFrame(() => setTimeout(r)));
    out.push(performance.now() - t0);
  }
  return Math.round(out.sort((a, b) => a - b)[10]);
});

test('/next Files editor: a 5,000-line file opens at its line and types and scrolls at a phone\'s speed, coloured, drawing only what is near the screen', { timeout: 90000 }, async (t) => {
  const { page, link, ed, text, errors, context, settled, shot, close } = await open(t, { width: 390, height: 844, touch: true });
  await (await context.newCDPSession(page)).send('Emulation.setCPUThrottlingRate', { rate: 4 });
  await link('big.py:200').tap();
  await ed.locator('.cm-activeLine').waitFor();
  await page.waitForFunction(() => document.querySelector('.cm-scroller').scrollTop > 0);
  assert.match(await ed.locator('.cm-line.cm-activeLine').textContent(), /# line 200$/, 'the cursor is on line 200');
  await settled();
  assert.equal(await text.evaluate((e) => document.activeElement === e), false, 'a phone\'s keyboard stays down until the text is tapped');
  const box = await ed.locator('.cm-scroller').boundingBox(), at = await ed.locator('.cm-activeLine').boundingBox();
  assert.ok(at.y >= box.y && at.y + at.height <= box.y + box.height, 'line 200 is on the screen: ' + JSON.stringify({ at, box }));
  await ed.locator('.cm-line .cc-keyword').first().waitFor();
  await shot('phone-editor-line-200');
  await ed.locator('.cm-line.cm-activeLine').tap();
  await page.waitForFunction(() => document.activeElement?.dataset.slot === 'file-text');
  const big = await keyTimes(text);
  assert.match(await ed.locator('.cm-line.cm-activeLine').textContent(), /total = count \+ 1234/);
  await ed.locator('.cm-scroller').evaluate((s) => { s.scrollTop = s.scrollHeight; });
  await ed.locator('.cm-lineNumbers').getByText(String(LINES), { exact: true }).waitFor({ timeout: 5000 });
  assert.ok(await ed.locator('.cm-line').count() < 300, 'only the lines near the screen are drawn');
  await close();
  // Against a three-line file on the same page, so a busy test machine slows both.
  await link('small.py').tap();
  await ed.locator('.cc-keyword').first().waitFor();
  await settled();
  await ed.locator('.cm-line').first().tap();
  await page.waitForFunction(() => document.activeElement?.dataset.slot === 'file-text');
  const small = await keyTimes(text);
  console.log(`key to frame at a quarter of the speed, ms: ${LINES} lines ${big}, 3 lines ${small}`);
  assert.ok(big < 3 * small + 30, `a key in a long file is drawn about as soon as in a short one: ${big} ms, ${small} ms`);
  await close();
  assert.deepEqual(errors, []);
});

test('/next Files editor: on a phone it fills the screen at 14 px text, and Markdown opens to read or to edit', { timeout: 60000 }, async (t) => {
  for (const dark of [true, false]) {
    const { page, link, ed, text, errors, settled, shot, close } = await open(t, { width: 390, height: 844, touch: true, dark });
    const skin = dark ? 'dark' : 'light';
    await link('note.md').tap();
    await text.waitFor();
    await settled();
    assert.deepEqual(await ed.boundingBox(), { x: 0, y: 0, width: 390, height: 844 }, 'the whole screen');
    assert.equal(await text.evaluate((e) => getComputedStyle(e).fontSize), '14px');
    await ed.locator('.cc-heading').first().waitFor();
    await shot('phone-editor-md-edit-' + skin);
    await ed.getByRole('button', { name: 'Preview', exact: true }).tap();
    await ed.locator('[data-slot="file-rendered"] em', { hasText: 'words' }).waitFor();
    await shot('phone-editor-md-read-' + skin);
    await close();
    await link('big.py').tap();
    await ed.locator('.cc-fn').first().waitFor();
    await settled();
    await shot('phone-editor-py-' + skin);
    await text.press('ControlOrMeta+f');
    await ed.locator('.cm-search').waitFor();
    const find = await ed.locator('.cm-search').boundingBox();
    assert.equal(await ed.getByPlaceholder('Find').evaluate((e) => getComputedStyle(e).fontSize), '16px', 'a phone does not zoom in on Find');
    assert.ok(find.x >= 0 && find.x + find.width <= 390 && find.height < 200, 'Find fits the phone: ' + JSON.stringify(find));
    await shot('phone-editor-find-' + skin);
    assert.deepEqual(errors, []);
  }
});

test('/next Files editor: colours each language while typing, indents by the file\'s own indent, closes brackets and undoes', { timeout: 60000 }, async (t) => {
  const { page, link, ed, text, errors, settled, shot, close } = await open(t);
  for (const [name, cls] of [['tabs.ts', 'cc-keyword'], ['note.md', 'cc-heading'], ['run.sh', 'cc-string'], ['data.json', 'cc-prop'], ['look.css', 'cc-prop'], ['big.py', 'cc-keyword']]) {
    await link(name).click();
    await ed.locator('.cm-line .' + cls).first().waitFor({ timeout: 10000 }).catch(() => assert.fail(name + ' has no ' + cls));
    await settled();
    if (name === 'big.py') for (const skin of ['light', 'dark']) {
      await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), skin === 'dark');
      await settled();
      await shot('desktop-editor-py-' + skin);
    }
    if (name === 'big.py') {
      // The classes are drawn in the shared code colours (styles/code-colours.css), each its own and none the plain text's.
      const drawn = await ed.locator('.cm-content').evaluate((el) => [el, ...['keyword', 'string', 'const'].map((c) => el.querySelector('.cc-' + c))].map((e) => e && getComputedStyle(e).color));
      assert.equal(new Set(drawn).size, 4, 'plain text, a keyword, a string and a number have four colours: ' + drawn);
      assert.ok(!drawn.includes(null), 'big.py shows a keyword, a string and a number');
    }
    await close();
  }
  await link('tabs.ts').click();
  await fileTextIs(page, DISK['tabs.ts']);
  await text.press('ControlOrMeta+End');
  await page.keyboard.type('if (x) {');
  await page.keyboard.press('Enter');
  await page.keyboard.type('const y = 2');
  assert.equal(await fileText(page), DISK['tabs.ts'] + 'if (x) {\n\tconst y = 2\n}', 'the bracket closes and the new line is indented with the file\'s tab');
  await ed.locator('.cm-activeLine .cc-keyword', { hasText: 'const' }).waitFor();
  await page.keyboard.press('Tab');
  assert.match(await fileText(page), /const y = 2\t\n/, 'Tab types the file\'s indent');
  for (let i = 0; i < 12 && await fileText(page) !== DISK['tabs.ts']; i++) await page.keyboard.press('ControlOrMeta+z');
  assert.equal(await fileText(page), DISK['tabs.ts'], 'undo goes back to the text on disk');
  await ed.getByText('saved', { exact: true }).waitFor();
  await close();
  // One line in by 3 spaces is not the file's indent.
  await link('spaced.ts').click();
  await fileTextIs(page, DISK['spaced.ts']);
  await text.press('ControlOrMeta+End');
  await page.keyboard.press('Tab');
  assert.equal(await fileText(page), DISK['spaced.ts'] + '    ');
  await close();
  assert.deepEqual(errors, []);
});

test('/next Files editor: a read-only file takes no typing, Escape closes Find before the file, and a file\'s own line ends are saved', { timeout: 60000 }, async (t) => {
  const { page, link, ed, text, errors, settled, shot, close } = await open(t);
  await link('locked.py').click();
  await fileTextIs(page, 'x = 1\n');
  assert.ok(await fileReadOnly(page));
  await text.focus();
  await page.keyboard.type('nope'); await page.keyboard.press('Enter'); await page.keyboard.press('Backspace');
  assert.equal(await fileText(page), 'x = 1\n', 'nothing typed');
  await page.keyboard.press('Tab');
  assert.equal(await text.evaluate((e) => document.activeElement === e), false, 'Tab leaves a read-only file');
  await close();
  // Find and replace: Escape closes only Find, then the file.
  await link('crlf.txt').click();
  await fileTextIs(page, 'one\ntwo\nthree\n');
  await text.press('ControlOrMeta+f');
  const find = ed.locator('.cm-search');
  await find.getByPlaceholder('Find').fill('two');
  await find.getByPlaceholder('Replace').fill('2');
  await settled();
  await shot('desktop-editor-find-dark');
  await find.getByRole('button', { name: 'replace all', exact: true }).click();
  await fileTextIs(page, 'one\n2\nthree\n');
  await find.getByPlaceholder('Find').press('Escape');
  await find.waitFor({ state: 'detached' });
  assert.equal(await ed.count(), 1, 'the file stays open');
  // The same for Go to line.
  await text.press('Control+Alt+g');
  const go = ed.locator('.cm-goto-line');
  await go.locator('input').fill('3');
  await settled();
  await shot('desktop-editor-goto-dark');
  await go.locator('input').press('Escape');
  await go.waitFor({ state: 'detached' });
  await settled();
  assert.equal(await ed.count(), 1, 'the file stays open after Go to line too');
  // Written with \r\n: saved with them.
  await text.press('Control+s');
  await ed.getByText('saved', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.saves.map((s) => s.content ?? s.text)), ['one\r\n2\r\nthree\r\n']);
  await close();
  assert.deepEqual(errors, []);
});
