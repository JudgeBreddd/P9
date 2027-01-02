// The Files editor (next/code-editor.tsx) as a reader and a typist meet it: at a line of a long file, coloured while typing, at a
// phone's speed, read-only, with Find open, and with the file's own line ends. The panels it opens from are next-live-4's.
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, LIST, chunk, ev, fadesWhole, openDist, putAway } from './next-live-shared.mjs';
import { fileReadOnly, fileText, fileTextIs, fillFile } from './file-text.mjs';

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
    window.saves = []; window.runs = []; window.term = [];
    const found = (p) => p === 'locked.py' ? { type: 'text', rel: p, project: true } : { type: 'text', rel: p.split(':')[0], ...(p.includes(':') && { line: Number(p.split(':')[1]) }) };
    window.answers = [];
    window.p9 = {
      onUpdateAsk: (cb) => { window.askUpdate = cb; }, updateAnswer: async (...a) => { window.answers.push(a); return true; },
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
        if (action === 'list' && window.folders) return window.folders[body.path] ? { status: 200, body: { entries: window.folders[body.path] } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'list') return { status: 200, body: { entries: Object.keys(disk).map((name) => ({ name })) } };
        if (action === 'projectList') return { status: 200, body: { entries: [{ name: 'notes.py' }] } };
        if (action === 'projectRead') return { status: 200, body: { content: 'x = 1\n', hash: 'p' } };
        if (action === 'save') { window.saves.push(body); return window.saveAnswer ?? { status: 200, body: { hash: 'h2' } }; }
        if (action === 'fileRun') { window.runs.push(body); return window.runAnswer ?? { status: 201, body: { terminal: 't' + window.runs.length } }; }
        if (action === 'scratch') return window.scratchAnswer;
        if (action === 'fileRename' && window.moveAnswer) return window.moveAnswer;
        if (action === 'fileRename') { disk[body.to] = disk[body.path]; delete disk[body.path]; return { status: 200, body: { kind: 'moved' } }; }
        if (action === 'fileMake') { disk[body.path] = ''; return { status: 201, body: { kind: 'created' } }; }
        return new Promise(() => {});
      },
      // The desktop's terminal relay: a run's terminal opens and says which one it is. list: a plain shell, and big.py's run from before.
      terminal: async (action, body) => {
        if (action === 'list') await window.held;
        if (action === 'list') return window.listFails ? { status: 503, body: {} } : { status: 200, body: { terminals: [{ id: 'old', state: 'stopped', file: 'small.py' }, { id: 'mine', state: window.mineEnded ? 'stopped' : 'running', created: Date.now() }, { id: 'live', state: 'running', file: window.longRun ?? 'big.py', created: Date.now() }] } };
        window.term.push(action + ' ' + body?.id); return { status: 200, body: { result: 'stopped' } }; },
      terminalOpen: async (id) => { const s = 's' + id; window.term.push('open ' + id); setTimeout(() => { window.relay(s, { open: true }); window.relay(s, { text: '{"lease":"0123456789abcdef"}' }); window.relay(s, { bytes: new TextEncoder().encode('output of ' + id + '\r\n').buffer }); }, 50); return s; },
      terminalSend: () => {}, terminalClose: () => {}, onTerminal: (cb) => { window.relay = cb; },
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
    close: () => putAway(page) };
}

// Ctrl K's own row, which opens the cards too where they are closed; it would close a Files pane that shows.
const filesPane = async (page) => {
  await page.keyboard.press('Control+k');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('Toggle files pane');
  await page.locator('[data-slot="command-item"]', { hasText: 'Toggle files pane' }).first().click();
  await page.locator('[data-slot="files-panel"]').waitFor();
};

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
    // The text has the screen's whole width and all but two slim rows of its height.
    const code = await ed.locator('.cm-editor').boundingBox();
    assert.ok(code.x === 0 && code.width === 390 && code.height >= 760, 'edge to edge: ' + JSON.stringify(code));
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

test('/next Files editor: a read-only file takes no typing, Escape closes Find and then goes to the message box, and a file\'s own line ends are saved', { timeout: 60000 }, async (t) => {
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
  // Find and replace: Escape closes only Find; the next one goes to the message box, the file still open.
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
  await text.press('Escape');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Message composer');
  assert.equal(await ed.count(), 1, 'the file stays open beside the chat');
  // Written with \r\n: saved with them.
  await text.press('Control+s');
  await ed.getByText('saved', { exact: true }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.saves.map((s) => s.content ?? s.text)), ['one\r\n2\r\nthree\r\n']);
  await close();
  assert.deepEqual(errors, []);
});

test('/next Files editor: a phone\'s key row sits above the keyboard, types as a keyboard would, and leaves the line being typed in sight', { timeout: 60000 }, async (t) => {
  const { page, link, ed, text, errors, settled, shot, close } = await open(t, { width: 390, height: 844, touch: true });
  const keys = ed.getByRole('toolbar', { name: 'Editing keys' }), key = (name) => keys.getByRole('button', { name, exact: true });
  const line = () => ed.locator('.cm-line.cm-activeLine').textContent();
  // A headless browser has no keyboard: a shorter window is what the page sees when one opens.
  const keyboard = (up) => page.setViewportSize({ width: 390, height: up ? 480 : 844 });
  await link('big.py').tap();
  await ed.locator('.cc-keyword').first().waitFor();
  await settled();
  assert.equal(await keys.isVisible(), false, 'no keyboard, no key row');
  await ed.locator('.cm-line', { hasText: '# line 15' }).tap();
  await page.waitForFunction(() => document.activeElement?.dataset.slot === 'file-text');
  await keyboard(true);
  await keys.waitFor();
  await page.waitForFunction(() => {
    const at = document.querySelector('.cm-activeLine').getBoundingClientRect(), box = document.querySelector('.cm-scroller').getBoundingClientRect();
    return at.top >= box.top && at.bottom <= box.bottom;
  }, null, { timeout: 5000 });
  await settled();
  const row = await keys.boundingBox();
  assert.ok(row.x >= 0 && row.x + row.width <= 390 && row.y + row.height <= 480 && row.y + row.height >= 464, 'the row is the last thing above the keyboard: ' + JSON.stringify(row));
  for (const skin of ['light', 'dark']) {
    await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), skin === 'dark');
    await settled();
    await shot('phone-editor-keys-' + skin);
  }
  await text.press('End'); await text.press('Enter');
  const focused = () => text.evaluate((e) => document.activeElement === e);
  const indent = (await line()).length;
  await key('Tab').tap();
  assert.equal((await line()).length, indent + 4, 'Tab moves in by the file\'s indent');
  await page.keyboard.type('f');
  await key('Bracket').tap();
  await key('Double quote').tap();
  assert.match(await line(), /f\(""\)$/, 'a bracket and a quote bring their partners');
  await page.keyboard.type('hi');
  await key('Right').tap(); await key('Right').tap(); await key('Left').tap();
  await page.keyboard.type(', x');
  assert.match(await line(), /f\("hi", x\)$/, 'the arrows move by one');
  assert.ok(await focused(), 'the keys leave the text focused, so the keyboard stays up');
  await key('Undo').tap();
  assert.doesNotMatch(await line(), /, x/, 'undo');
  // Held, an arrow repeats, and lifting stops it.
  const at = () => page.evaluate(() => [...document.querySelectorAll('.cm-activeLineGutter')].map((e) => Number(e.textContent)).find(Boolean));
  const from = await at();
  await key('Up').dispatchEvent('pointerdown');
  await page.waitForFunction((n) => [...document.querySelectorAll('.cm-activeLineGutter')].some((e) => e.textContent && Number(e.textContent) <= n - 3), from, { timeout: 5000 });
  await key('Up').dispatchEvent('pointerup');
  const stopped = await at();
  await page.waitForTimeout(200);
  assert.equal(await at(), stopped, 'it stops when lifted');
  await key('Find').tap();
  await page.waitForFunction(() => document.activeElement?.getAttribute('name') === 'search');
  const before = await text.textContent();
  await key('Bracket').tap();
  assert.equal(await ed.getByPlaceholder('Find').inputValue(), '(', 'with the cursor in Find a bracket goes there');
  assert.equal(await text.textContent(), before);
  // What the row puts in Find is searched for at once.
  const find = ed.getByPlaceholder('Find'), replace = ed.getByPlaceholder('Replace');
  await find.fill('compute');
  await key('Bracket').tap();
  await page.waitForFunction(() => { const m = [...document.querySelectorAll('.cm-searchMatch')]; return m.length && m.every((e) => e.textContent === 'compute('); }, null, { timeout: 5000 });
  // The other keys act on the field too, never on the file behind it.
  const caret = () => page.evaluate(() => [document.activeElement.getAttribute('name'), document.activeElement.selectionStart]);
  await key('Left').tap();
  assert.deepEqual(await caret(), ['search', 7]);
  await key('Up').tap();
  assert.deepEqual(await caret(), ['search', 0]);
  await key('Right').tap();
  assert.deepEqual(await caret(), ['search', 1]);
  await key('Down').tap();
  assert.deepEqual(await caret(), ['search', 8]);
  await key('Undo').tap();
  assert.equal(await find.inputValue(), 'compute(');
  await key('Tab').tap();
  assert.equal((await caret())[0], 'replace');
  assert.ok(await replace.isVisible());
  await key('Tab').tap();
  assert.equal((await caret())[0], 'search');
  assert.equal(await text.textContent(), before, 'the file is as it was');
  await key('Find').tap();
  await ed.locator('.cm-search').waitFor({ state: 'detached' });
  await keyboard(false);
  await keys.waitFor({ state: 'hidden' });
  await close();
  // Markdown: autocorrect and capitals are on, and Enter goes on with a list.
  await link('note.md').tap();
  await ed.locator('.cc-heading').first().waitFor();
  assert.deepEqual(await text.evaluate((e) => [e.getAttribute('autocorrect'), e.getAttribute('autocapitalize'), e.spellcheck]), ['on', 'sentences', true]);
  await text.press('ControlOrMeta+End');
  await page.keyboard.type("- don't");
  await page.keyboard.press('Enter');
  await page.keyboard.type('two');
  assert.match(await fileText(page), /- don't\n- two$/);
  assert.deepEqual(errors, []);
});

test('/next Files editor: Ask the agent puts the selected lines in the message box, leaves the file open beside it and sends nothing', { timeout: 60000 }, async (t) => {
  const { page, link, ed, text, errors, settled, shot } = await open(t);
  const ask = ed.getByRole('button', { name: 'Ask the agent' }), box = page.getByRole('textbox', { name: 'Message composer' });
  // The box gets the cursor, behind its text, a frame after the text: in the middle of an emptying it would undo the selection.
  const cursor = () => page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Message composer');
  await box.fill('Why this?');
  await link('small.py').click();
  await ed.locator('.cc-keyword').first().waitFor();
  assert.equal(await ask.count(), 0, 'nothing selected, nothing to ask about');
  // From the middle of line 1 to the middle of line 2: whole lines go.
  await ed.locator('.cm-line').first().click();
  await text.press('Home'); await text.press('ArrowRight'); await text.press('Shift+ArrowDown');
  await ask.waitFor();
  await settled();
  await shot('desktop-editor-ask');
  await ask.click();
  assert.equal(await ed.count(), 1, 'the file stays open beside the box');
  assert.equal(await box.inputValue(), 'Why this?\n`small.py` lines 1-2:\n```python\ndef step(count):\n    return count\n```\n');
  await cursor();
  // One whole line selected down to the start of the next is that line; an edit not saved is said; a fence in the text gets a longer one.
  await box.fill('');
  await link('note.md').click();
  await ed.locator('.cc-heading').first().waitFor();
  await text.press('ControlOrMeta+Home');
  await page.keyboard.type('```');
  await text.press('Home'); await text.press('Shift+ArrowDown');
  await ask.click();
  assert.equal(await ed.count(), 1, 'the file stays open beside the box');
  assert.equal(await box.inputValue(), '`note.md` line 1 (with changes not saved yet):\n````markdown\n```# Title\n````\n');
  await cursor();
  // A read-only file can be asked about too.
  await box.fill('');
  await link('locked.py').click();
  await page.locator('[data-slot="file-text"][aria-readonly="true"]').waitFor();
  await text.press('ControlOrMeta+a');
  await ask.click();
  assert.match(await box.inputValue(), /^`locked\.py` line/);
  await cursor();
  // A project's own file is named inside its project only, so the text says whose it is.
  await box.fill('');
  await filesPane(page);
  const files = page.locator('[data-slot="files-panel"]');
  await files.getByRole('button', { name: 'Current project' }).click();
  await files.getByText('notes.py').click();
  await ed.getByText('notes.py').first().waitFor();
  await text.waitFor();
  await text.press('ControlOrMeta+a');
  await ask.click();
  assert.equal(await ed.count(), 1, 'the file stays open beside the box');
  assert.match(await box.inputValue(), /^`notes\.py` line 1 \(a file of this project\):\n/);
  // The app's own shortcut works from the text, as it did from the plain box.
  await link('small.py').click();
  await ed.locator('.cm-line').first().click();
  const side = page.locator('[data-slot="next-sidebar-surface"]');
  await side.waitFor();
  await page.keyboard.press('Control+b');
  await side.waitFor({ state: 'hidden', timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next Files editor: Run saves first, runs nothing after a save that failed, and shows the run below the code with Run again and Stop', { timeout: 60000 }, async (t) => {
  const { page, link, ed, text, errors, settled, shot, close } = await open(t);
  const foot = ed.locator('[data-slot="file-foot"]'), pane = ed.locator('[data-slot="file-run"]'), run = foot.getByRole('button', { name: 'Run', exact: true });
  const says = (words) => page.locator('[data-slot="toast"]').getByText(words).first().waitFor({ timeout: 5000 });
  const shows = (words) => page.waitForFunction((w) => document.querySelector('[data-slot="file-run"] .xterm-rows')?.textContent.includes(w), words, { timeout: 15000 });
  const runs = () => page.evaluate(() => window.runs), answer = (key, value) => page.evaluate(([k, v]) => { window[k] = v; }, [key, value]);
  // Only a Python, TypeScript or JavaScript file that can be saved has it.
  for (const name of ['note.md', 'run.sh', 'locked.py']) { await link(name).click(); await text.waitFor(); assert.equal(await run.count(), 0, name); await close(); }
  // A run the page does not know (it was read again since) is found by its file; an ended one is not.
  await link('big.py').click();
  await shows('output of live');
  await pane.getByRole('button', { name: 'Stop', exact: true }).waitFor();
  await settled();
  assert.equal(await pane.evaluate((e) => e.contains(document.activeElement)), false, 'keys do not go to a program the file was opened over');
  await close();
  await link('small.py').click();
  await ed.locator('.cc-keyword').first().waitFor();
  await text.press('ControlOrMeta+End');
  await page.keyboard.type('x = 1');
  await answer('saveAnswer', { status: 409, body: { diskContent: 'theirs', diskHash: 'd' } });
  await run.click();
  await ed.locator('[data-slot="file-conflict"]').waitFor();
  await answer('saveAnswer', { status: 500, body: { error: 'EACCES' } });
  await run.click();
  await says(/no permission to write it/);
  assert.equal((await page.evaluate(() => window.saves)).length, 2);
  assert.deepEqual(await runs(), [], 'a save that failed or conflicted runs nothing');
  await answer('saveAnswer', null);
  await run.click();
  await shows('output of t1');
  await page.waitForFunction(() => document.activeElement?.closest('[data-slot="file-run"]'), null, { timeout: 5000 })
    .catch(async () => assert.fail('the run has not the cursor: ' + await page.evaluate(() => document.activeElement?.outerHTML.slice(0, 300))));
  assert.deepEqual(await runs(), [{ path: 'small.py', hash: 'h2' }], 'the saved text runs, by its hash');
  await settled();
  await shot('desktop-editor-run');
  for (const name of ['Choose terminal', 'New terminal', 'Stop terminal']) assert.equal(await pane.getByRole('button', { name }).count(), 0, 'the Run view has no ' + name);
  // F6 leaves the terminal, which keeps Tab and Escape, for its X; hidden, it goes on and comes back.
  await pane.locator('.xterm-helper-textarea').focus();
  await page.keyboard.press('F6');
  await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Hide the terminal');
  await page.keyboard.press('Enter');
  await pane.waitFor({ state: 'detached' });
  await foot.getByRole('button', { name: 'Show run' }).click();
  await shows('output of t1');
  await pane.getByRole('button', { name: 'Run again' }).click();
  await shows('output of t2');
  // Closing the file leaves it running, and opening the file shows it.
  await foot.getByText('saved', { exact: true }).click();
  await putAway(page);
  await link('small.py').click();
  await shows('output of t2');
  await pane.getByRole('button', { name: 'Stop', exact: true }).click();
  await pane.locator('[data-slot="dev-terminal-state"]').getByText('Stopped', { exact: true }).waitFor();
  assert.deepEqual((await page.evaluate(() => window.term)).filter((x) => x.startsWith('stop')), ['stop t2']);
  // Refused by the daemon, in words.
  await answer('runAnswer', { status: 503, body: { error: 'tmux-not-found' } });
  await pane.getByRole('button', { name: 'Run again' }).click();
  await says(/Could not run small\.py: terminals need tmux/);
  await answer('runAnswer', { status: 409, body: { error: 'file-changed' } });
  await pane.getByRole('button', { name: 'Run again' }).click();
  await says(/small\.py changed on disk since you opened it\. It is read again/);
  // Typed while Run was starting: that text stays, and the words say so.
  await page.evaluate(() => { window.runAnswer = new Promise((go) => { window.answerRun = go; }); });
  const asked = (await runs()).length;
  await pane.getByRole('button', { name: 'Run again' }).click();
  await page.waitForFunction((n) => window.runs.length > n, asked);
  await text.press('ControlOrMeta+End');
  await page.keyboard.type('y = 2');
  await page.evaluate(() => window.answerRun({ status: 409, body: { error: 'file-changed' } }));
  await says(/small\.py changed on disk since you opened it\. What you typed is kept/);
  assert.match(await text.innerText(), /y = 2/);
  // Terminal opens on the shell that was in use, not on the newer run.
  await putAway(page);
  await page.keyboard.press('Control+Backquote');
  await page.waitForFunction(() => window.term.includes('open mine'), null, { timeout: 15000 });
  // Its picker names a file's run by the file. A list that fails leaves the rows as they were.
  const dock = page.locator('[data-slot="dev-terminal"]').filter({ has: page.getByRole('button', { name: 'Choose terminal' }) }), picker = page.locator('[data-slot="terminal-picker"]');
  let tall; // the rows' heights: one line each
  const rows = async (name) => { await dock.getByRole('button', { name: 'Choose terminal' }).click(); await picker.waitFor(); await page.waitForTimeout(200); const r = await picker.getByRole('menuitemradio').allInnerTexts(); tall = await picker.getByRole('menuitemradio').evaluateAll((xs) => xs.map((x) => x.offsetHeight)); if (name) await shot(name); await page.keyboard.press('Escape'); await picker.waitFor({ state: 'detached' }); return r.map((x) => x.replace(/[\d:]+$/, '').trim()); };
  assert.deepEqual(await rows(), ['big.py ·', 'Terminal ·']);
  await answer('longRun', 'build-the-weekly-report.py');
  assert.deepEqual(await rows('terminal-picker-long'), ['build-the-weekly-report.py ·', 'Terminal ·']);
  assert.equal(tall[0], tall[1], "a long file's name stays on one line: " + tall);
  await answer('longRun', undefined); await rows();
  await answer('listFails', true);
  assert.deepEqual(await rows(), ['big.py ·', 'Terminal ·'], 'a failed list keeps the rows');
  await answer('listFails', false);
  // Hidden beside a file's Run view, it still says so, and the file's run is not counted; with that run alone, nothing is said.
  const hides = async () => { await page.keyboard.press('Control+Backquote'); await dock.waitFor({ state: 'detached' }); };
  await hides();
  await link('big.py').click();
  await shows('output of live');
  const note = page.locator('[data-slot="toast"]', { hasText: 'still running' });
  await page.keyboard.press('Control+Backquote'); await dock.waitFor(); await note.waitFor({ state: 'detached' });
  await hides();
  await note.getByText('Terminal still running', { exact: true }).waitFor({ timeout: 5000 });
  await page.keyboard.press('Control+Backquote'); await dock.waitFor(); await note.waitFor({ state: 'detached' });
  // Hidden, opened and hidden again before the first list answers: one notice comes, not one that replaces another.
  await page.evaluate(() => {
    window.held = new Promise((r) => { window.release = r; }); window.came = [];
    new MutationObserver((all) => { for (const m of all) for (const n of m.addedNodes) if (n.nodeType === 1 && n.matches('[data-slot="toast"]')) window.came.push(n.textContent); }).observe(document.body, { childList: true, subtree: true });
  });
  await hides(); await page.keyboard.press('Control+Backquote'); await dock.waitFor(); await hides();
  await page.evaluate(() => { window.held = undefined; window.release(); });
  await note.getByText('Terminal still running', { exact: true }).waitFor({ timeout: 5000 }); await page.waitForTimeout(300);
  assert.deepEqual(await page.evaluate(() => window.came), ['Terminal still runningOpen'], 'one notice for two quick hides');
  await page.keyboard.press('Control+Backquote'); await dock.waitFor(); await note.waitFor({ state: 'detached' });
  await answer('mineEnded', true);
  await hides(); await page.waitForTimeout(1000);
  assert.equal(await note.count(), 0, "a file's run alone is not said");
  assert.deepEqual(errors, []);
});

test('/next Files: a renamed file takes its run with it, and a new file under the old name has none', { timeout: 60000 }, async (t) => {
  const { page, ed, errors, close } = await open(t);
  await filesPane(page);
  const files = page.locator('[data-slot="files-panel"]'), file = (p) => files.locator(`[data-file="${p}"]`), ask = page.locator('[data-slot="file-name-ask"]');
  const pane = ed.locator('[data-slot="file-run"]'), run = ed.getByRole('button', { name: 'Run', exact: true });
  const shows = () => page.waitForFunction(() => document.querySelector('[data-slot="file-run"] .xterm-rows')?.textContent.includes('output of t1'), null, { timeout: 15000 });
  if (!await file('small.py').isVisible()) await files.getByRole('button', { name: 'Workspace' }).click();
  await file('small.py').click();
  await run.click();
  await shows();
  await putAway(page);
  await file('small.py').hover();
  await files.getByRole('button', { name: 'More for small.py' }).click();
  await page.getByRole('menuitem', { name: 'Rename…' }).click();
  await ask.getByRole('textbox').fill('moved.py');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await file('moved.py').waitFor();
  await files.getByRole('button', { name: 'New file' }).click();
  await ask.getByRole('textbox').fill('small.py');
  await ask.getByRole('button', { name: 'Create' }).click();
  await file('small.py').click();
  await run.waitFor();
  assert.equal(await pane.count(), 0, 'the new file shows no run');
  await close();
  await file('moved.py').click();
  await shows();
  assert.deepEqual(errors, []);
});

test('/next Files: Move to takes a file\'s unsaved edits and its run to the new folder, waits for its answer, and a refusal moves nothing', { timeout: 60000 }, async (t) => {
  const { page, ed, text, errors, close } = await open(t);
  await page.evaluate(() => { window.folders = { '': [{ name: 'box', dir: true }, { name: 'small.py' }], box: [{ name: 'deep', dir: true }] }; });
  await filesPane(page);
  const files = page.locator('[data-slot="files-panel"]'), file = (p) => files.locator(`[data-file="${p}"]`), move = page.locator('[data-slot="file-move"]');
  const here = move.getByRole('button', { name: 'Move here' }), pane = ed.locator('[data-slot="file-run"]'), box = move.locator('[data-into="box"]'), up = move.locator('[data-up]');
  if (!await file('small.py').isVisible()) await files.getByRole('button', { name: 'Workspace' }).click();
  await file('small.py').click();
  await ed.getByRole('button', { name: 'Run', exact: true }).click();
  await pane.waitFor();
  await text.click();
  await page.keyboard.press('Control+Home');
  await page.keyboard.type('unsaved = 7 ');
  await close();
  await file('small.py').hover();
  await files.getByRole('button', { name: 'More for small.py' }).click();
  await page.getByRole('menuitem', { name: 'Move to…' }).click();
  const [letters, line] = await move.getByRole('heading', { name: 'Move small.py' }).evaluate((e) => [e.scrollHeight, e.clientHeight]);
  assert.ok(letters <= line, `the title's letters are ${letters} px high in a line of ${line} px`);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT file-move ' + (await page.screenshot()).toString('base64')); }
  await box.click();
  // The answer is held: no other folder can be shown under it.
  await page.evaluate(() => { window.moveAnswer = new Promise((r) => { window.refuse = () => r({ status: 409, body: { error: 'other-drive' } }); }); });
  await here.click();
  assert.deepEqual([await up.isDisabled(), await move.locator('[data-into="deep"]').isDisabled()], [true, true]);
  await page.evaluate(() => window.refuse());
  await move.getByText('Not moved: that folder is on another drive; use the terminal.').waitFor();
  assert.equal(await up.isDisabled(), false);
  await page.evaluate(() => { delete window.moveAnswer; window.folders[''].pop(); window.folders.box.push({ name: 'small.py' }); });
  await fadesWhole(page, 'file-move', () => here.click());
  await file('small.py').waitFor({ state: 'detached' });
  if (!await file('box/small.py').isVisible()) await files.locator('[data-dir="box"]').click();
  await file('box/small.py').click();
  await pane.waitFor();
  assert.match(await text.innerText(), /^unsaved = 7 /, 'the unsaved text came along');
  assert.deepEqual(errors, []);
});

test('/next Files: a scratch folder that cannot be read says why, and its box stays shut', { timeout: 60000 }, async (t) => {
  const { page, errors } = await open(t);
  await filesPane(page);
  const files = page.locator('[data-slot="files-panel"]'), pick = async () => { await files.getByRole('button', { name: 'New scratch file' }).click(); await page.getByRole('menuitem', { name: 'Change scratch folder…' }).click(); };
  if (!await files.getByText('small.py').isVisible()) await files.getByRole('button', { name: 'Workspace' }).click();
  await page.evaluate(() => { window.scratchAnswer = { status: 503, body: { error: 'daemon-unavailable' } }; });
  await pick();
  await page.locator('[data-slot="toast"]').getByText(/The scratch folder could not be read: daemon-unavailable/).first().waitFor({ timeout: 5000 });
  assert.equal(await page.locator('[data-slot="file-name-ask"]').count(), 0);
  await page.evaluate(() => { window.scratchAnswer = { status: 200, body: { folder: 'tries' } }; });
  await pick();
  const folder = page.locator('[data-slot="file-name-ask"]').getByRole('textbox', { name: 'Folder' });
  await folder.waitFor();
  assert.equal(await folder.inputValue(), 'tries');
  assert.deepEqual(errors, []);
});

test('/next Files: Open scratch folder shows it in the workspace tree, from Current project too, again after a switch away, and says so when there is none', { timeout: 60000 }, async (t) => {
  const { page, errors, shot, settled } = await open(t);
  await page.evaluate(() => {
    window.scratchAnswer = { status: 200, body: { folder: 'code/tries' } };
    window.folders = { '': [{ name: 'code', dir: true }, { name: 'small.py' }], code: [{ name: 'other.py' }] };
  });
  await filesPane(page);
  const files = page.locator('[data-slot="files-panel"]'), project = files.getByRole('button', { name: 'Current project' });
  const pick = async () => { await files.getByRole('button', { name: 'New scratch file' }).click(); await page.getByRole('menuitem', { name: 'Open scratch folder' }).click(); };
  await project.click();
  await pick();
  await page.locator('[data-slot="toast"]').getByText('There is no code/tries folder yet. A new scratch file makes it.').first().waitFor({ timeout: 5000 });
  assert.equal(await project.getAttribute('aria-pressed'), 'true', 'the panel stays where it was');
  await page.evaluate(() => { window.folders.code.push({ name: 'tries', dir: true }); window.folders['code/tries'] = [{ name: 'scratch-1.py' }]; });
  await pick();
  await files.locator('[data-file="code/tries/scratch-1.py"]').waitFor({ timeout: 5000 });
  await settled();
  await shot('next-files-scratch-folder');
  await project.click();
  await files.locator('[data-dir="code"]').waitFor({ state: 'detached' });
  await pick();
  await files.locator('[data-file="code/tries/scratch-1.py"]').waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next Files editor: Ask the agent from the Files card shows the message box, whatever the window was showing', { timeout: 90000 }, async (t) => {
  const { page, ed, text, errors, settled, shot } = await open(t);
  const box = page.getByRole('textbox', { name: 'Message composer' }), files = page.locator('[data-slot="files-panel"]');
  const askFrom = async (where) => {
    await box.evaluateAll(([b]) => { if (b) b.blur(); });
    if (!await files.isVisible()) await filesPane(page);
    await files.waitFor();
    if (!await files.getByText('small.py').isVisible()) await files.getByRole('button', { name: 'Workspace' }).click();
    await files.getByText('small.py').click();
    await ed.locator('.cc-keyword').first().waitFor();
    await text.press('ControlOrMeta+Home'); await text.press('Shift+End');
    await ed.getByRole('button', { name: 'Ask the agent' }).click();
    if (where !== 'chat') await ed.waitFor({ state: 'detached' }); // a tab stays open beside the box
    await page.waitForFunction(() => document.activeElement?.getAttribute('aria-label') === 'Message composer', null, { timeout: 5000 })
      .catch(() => assert.fail(where + ': the message box did not get the cursor'));
    await settled();
    await shot('ask-from-' + where);
    assert.ok(await box.isVisible(), where);
    assert.equal(await page.getByRole('dialog').count(), 0, where + ': nothing lies over the chat');
    // Typing goes on in the box, so nothing took the cursor back after it.
    await page.keyboard.type('Why?');
    assert.equal(await box.inputValue(), '`small.py` line 1:\n```python\ndef step(count):\n```\nWhy?', where);
    await box.fill('');
  };
  await askFrom('chat');
  for (const id of ['file:small.py', 'tree']) await page.locator(`[data-tab="${id}"]`).click({ button: 'middle' }); // so none comes back with Chat
  await page.keyboard.press('Control+3');
  await box.waitFor({ state: 'hidden' });
  await askFrom('bento');
  await page.keyboard.press('Control+2');
  await box.waitFor({ state: 'hidden' });
  await askFrom('dev-chat-off');
  await askFrom('dev-chat-on');
  await page.keyboard.press('Control+1');
  // Too narrow for the cards beside the chat: they are a drawer over it.
  await page.setViewportSize({ width: 780, height: 800 });
  await settled();
  await filesPane(page);
  await page.getByRole('button', { name: 'Close panels' }).waitFor();
  await askFrom('drawer');
  assert.deepEqual(errors, []);
});

// The button goes as it is pressed. Its window must not take the focus back a frame later (held here, as on a slow phone):
// the text tapped meanwhile would lose it, and the browser drops all but the first line of what is put in then.
test('/next Files editor: after Load disk version the text keeps the focus and every line that goes in', { timeout: 60000 }, async (t) => {
  const { page, link, errors } = await open(t, { width: 390, height: 844, touch: true });
  await link('look.css').click();
  const text = page.locator('[data-slot="file-text"]');
  await fillFile(text, 'mine\n');
  await page.evaluate(() => { window.saveAnswer = { status: 409, body: { error: 'conflict', diskContent: 'theirs\n', diskHash: 'h9' } }; });
  await text.press('ControlOrMeta+s');
  const load = page.getByRole('button', { name: 'Load disk version' });
  await load.waitFor();
  await page.evaluate(() => { const real = window.requestAnimationFrame, held = []; window.requestAnimationFrame = (f) => held.push(f); window.frames = () => { window.requestAnimationFrame = real; for (const f of held) f(performance.now()); }; });
  await load.click();
  await fileTextIs(page, 'theirs\n');
  await page.evaluate(() => { const el = document.querySelector('[data-slot="file-text"]'); el.focus(); getSelection().selectAllChildren(el); window.frames(); });
  assert.equal(await page.evaluate(() => document.activeElement?.dataset.slot), 'file-text', 'the text has the focus');
  await page.keyboard.insertText('a\nb\n');
  await fileTextIs(page, 'a\nb\n');
  assert.deepEqual(errors, []);
});

test('/next Files editor: a shorter window leaves the text where it was scrolled to, away from the cursor', { timeout: 60000 }, async (t) => {
  const { page, link, ed, errors, settled } = await open(t);
  await link('big.py').click();
  await ed.locator('.cc-keyword').first().waitFor();
  await ed.locator('.cm-line').first().click();
  const scroller = ed.locator('.cm-scroller'), top = () => scroller.evaluate((e) => e.scrollTop);
  await scroller.evaluate((e) => { e.scrollTop = 8000; });
  await ed.locator('.cm-line', { hasText: /# line [2-9]\d\d$/ }).first().waitFor();
  await settled();
  const was = await top(), tall = (await scroller.boundingBox()).height;
  await page.setViewportSize({ width: 1440, height: 500 });
  await page.waitForFunction((h) => document.querySelector('.cm-scroller').clientHeight < h - 100, tall);
  await page.waitForTimeout(200);
  assert.ok(Math.abs(await top() - was) < 100, was + ' then ' + await top());
  assert.deepEqual(errors, []);
});

test('/next Files editor: on a phone held sideways the key row stays above a keyboard that covers the page', { timeout: 60000 }, async (t) => {
  const { page, link, ed, text, errors, settled, shot } = await open(t, { width: 844, height: 390, touch: true });
  await link('small.py').tap();
  await ed.locator('.cc-keyword').first().waitFor();
  await text.tap();
  // iOS leaves the page as tall as it was and shortens only the visible part.
  await page.evaluate(() => { Object.defineProperty(visualViewport, 'height', { configurable: true, get: () => 210 }); visualViewport.dispatchEvent(new Event('resize')); });
  const keys = ed.getByRole('toolbar', { name: 'Editing keys' });
  await keys.waitFor();
  await settled();
  await shot('phone-sideways-keys');
  const row = await keys.boundingBox(), lines = await ed.locator('.cm-scroller').boundingBox();
  assert.ok(row.y >= 0 && row.y + row.height <= 210, 'the row ends above the keyboard: ' + JSON.stringify(row));
  assert.ok(lines.height >= 40, 'and leaves room for text: ' + JSON.stringify(lines));
  assert.deepEqual(errors, []);
});

// An update started on another machine (update-ask.tsx): a minute to answer, and what is typed is back after the restart.
test('/next update question: it counts down once, keeps a half-typed message and an unsaved file edit, and stops for what it cannot keep', { timeout: 90000 }, async (t) => {
  const { page, link, ed, text, errors, settled, shot, close } = await open(t);
  const box = page.locator('textarea[data-slot="composer-input"], [data-slot="composer"] textarea').first(), ask = page.locator('[data-slot="update-ask"]');
  const push = (id, ms) => page.evaluate(([id, ms]) => window.askUpdate({ id, version: '99.1.0', until: Date.now() + ms }), [id, ms]), answers = () => page.evaluate(() => window.answers);
  await link('small.py').click(); await text.waitFor(); await text.click(); await page.keyboard.press('Control+End'); await page.keyboard.type('# half an edit'); await close();
  await box.fill('Half a messa');
  await push('q1', 60000); await ask.getByText(/P9 updates to 99\.1\.0 in \d+ s/).waitFor(); await settled(); await shot('update-ask-dark');
  await page.evaluate(() => document.documentElement.classList.remove('dark')); await settled(); await shot('update-ask-light'); await page.evaluate(() => document.documentElement.classList.add('dark'));
  await push('q1', 1000); await new Promise((r) => setTimeout(r, 1500));
  assert.deepEqual(await answers(), [], 'the same question said again does not start the count again');
  await ask.getByRole('button', { name: 'Later' }).click(); await ask.waitFor({ state: 'detached' }); assert.deepEqual(await answers(), [['q1', 'later']]);
  // No room to keep it: the count stops and names it.
  await page.evaluate(() => { window.realSet = Storage.prototype.setItem; Storage.prototype.setItem = () => { throw new Error('quota'); }; });
  await push('q2', 1000); await ask.getByText('Save this before P9 updates').waitFor(); await settled(); await shot('update-ask-unsaved');
  assert.equal((await answers()).length, 1);
  await page.evaluate(() => { Storage.prototype.setItem = window.realSet; });
  await ask.getByRole('button', { name: 'Check again' }).click(); await ask.waitFor({ state: 'detached' }); assert.deepEqual((await answers())[1], ['q2', 'now']);
  // The press on this machine, or the go: nothing to ask, kept at once.
  await push('q3', 0); await page.waitForFunction(() => window.answers.length === 3); assert.equal(await ask.count(), 0);
  await page.reload(); await link('small.py').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => [...document.querySelectorAll('textarea')].some((b) => b.value === 'Half a messa'));
  await link('small.py').click(); await text.waitFor(); await page.waitForFunction(() => document.querySelector('[data-slot="file-text"]').textContent.includes('# half an edit'));
  await shot('update-ask-back');
  // Saved since it was kept: the older copy is not left to come back over the saved file at the next start.
  const kept = () => page.evaluate(() => localStorage.getItem('p9-next-file-drafts'));
  await push('q4', 0); await page.waitForFunction(() => window.answers.length === 1); assert.match(await kept(), /half an edit/);
  await text.click(); await page.keyboard.press('Control+s'); await page.waitForFunction(() => window.saves.length === 1); await settled();
  await push('q5', 0); await page.waitForFunction(() => window.answers.length === 2); assert.equal(await kept(), null);
  await close();
  // A form's words: named, and not asked about again for the same press once the user gave them up.
  await page.getByRole('button', { name: 'Switch project' }).click(); await page.getByRole('option', { name: 'Add project' }).click();
  await page.getByRole('dialog', { name: 'New project' }).getByPlaceholder('Holiday cards').fill('Half a name');
  const at = (id, press) => page.evaluate(([id, at]) => window.askUpdate({ id, at, version: '99.1.0', until: Date.now() }), [id, press]);
  await at('q6', 7); await ask.getByText('the new project you are filling in').waitFor(); assert.equal((await answers()).length, 2);
  await ask.getByRole('button', { name: 'Update anyway' }).click(); await ask.waitFor({ state: 'detached' }); assert.deepEqual((await answers())[2], ['q6', 'now']);
  await at('q7', 7); await page.waitForFunction(() => window.answers.length === 4); assert.equal(await ask.count(), 0);
  await at('q8', 8); await ask.getByText('the new project you are filling in').waitFor();
  assert.deepEqual(errors, []);
});

test('/next Files: one Files panel at every width as the window is resized both ways, with the search, the open folder, and the open file and its unsaved text still there', { timeout: 90000 }, async (t) => {
  const { page, ed, text, errors, settled, shot } = await open(t, { width: 800 });
  await page.evaluate(() => { window.folders = { '': [{ name: 'docs', dir: true }, { name: 'small.py' }], docs: [{ name: 'plan.py' }, { name: 'other.py' }] }; });
  const files = page.locator('[data-slot="files-panel"]'), search = files.getByRole('textbox', { name: 'Search files' }), panels = page.getByRole('button', { name: 'Close panels' });
  // The most Files panels in the page at once, read at every change of it.
  await page.evaluate(() => { window.most = 0; new MutationObserver(() => { window.most = Math.max(window.most, document.querySelectorAll('[data-slot="files-panel"]').length); }).observe(document.body, { childList: true, subtree: true }); });
  const wide = async () => { await page.setViewportSize({ width: 1440, height: 900 }); await page.locator('[data-slot="right-panel-column"]').waitFor(); await settled(); };
  // Narrower, the cards close on purpose, and their button opens them as a drawer.
  const narrow = async () => { await page.setViewportSize({ width: 800, height: 900 }); await page.locator('[data-slot="right-panel-column"]').waitFor({ state: 'detached' }); await settled(); };
  const drawer = async () => { await page.click('button[aria-label="Toggle side cards"]'); await files.waitFor(); await settled(); };
  const one = async (when) => { assert.equal(await files.count(), 1, when); assert.equal(await page.evaluate(() => window.most), 1, when + ': never two at once'); };

  await filesPane(page);
  await panels.waitFor();
  await files.getByRole('button', { name: 'Workspace' }).click();
  await files.getByText('docs', { exact: true }).click();
  await files.getByText('plan.py').waitFor();
  await search.fill('plan');
  await wide();
  await one('widened');
  assert.equal(await panels.count(), 0, 'the drawer is gone');
  assert.equal(await search.inputValue(), 'plan');
  await files.getByText('plan.py').waitFor({ timeout: 5000 });
  await page.getByRole('textbox', { name: 'Message composer' }).click({ timeout: 5000 }); // nothing lies over the chat
  await shot('widened-dark');
  // The left bar's picture is a dark one, so the light shot goes without it, as when it can't be loaded.
  await page.evaluate(() => { document.querySelector('[data-slot="space-art"] img')?.dispatchEvent(new Event('error')); document.documentElement.classList.remove('dark'); });
  await page.locator('[data-slot="space-art"]').waitFor({ state: 'detached' }); await settled();
  await shot('widened-light');
  await narrow(); await drawer();
  await one('narrowed');
  assert.equal(await search.inputValue(), 'plan');
  await search.fill('');
  await files.getByText('other.py').waitFor({ timeout: 5000 });

  // A file open over the drawer, with text not saved.
  await files.getByText('small.py').click();
  await ed.locator('.cc-keyword').first().waitFor();
  await text.press('ControlOrMeta+Home'); await page.keyboard.type('# mine ');
  await wide();
  await one('widened with a file open');
  await ed.waitFor({ timeout: 5000 });
  await page.waitForFunction(() => document.querySelector('[data-slot="file-editor"] [data-slot="file-text"]')?.textContent.includes('# mine def step'), null, { timeout: 5000 });
  await narrow(); await drawer();
  await ed.waitFor({ timeout: 5000 });
  assert.match(await text.textContent(), /# mine def step/);
  await one('narrowed with a file open');
  await page.keyboard.press('Escape'); await ed.waitFor({ state: 'detached' });

  // Closed by hand, the card opens fresh.
  await wide();
  await search.fill('gone');
  await files.getByRole('button', { name: /^Close/ }).click(); await files.waitFor({ state: 'detached' });
  await filesPane(page);
  assert.equal(await search.inputValue(), '');
  assert.deepEqual(errors, []);
});
