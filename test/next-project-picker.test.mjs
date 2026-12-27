// The sidebar's project picker: the button beside a project opens its page with no chat of it open, by mouse and by
// keyboard, and picking the row still only filters. The phone's half is in next-phone-2.test.mjs.
// Also the name and description boxes at the top of that page.
import test from 'node:test';
import assert from 'node:assert/strict';
import { openDist } from './next-live-shared.mjs';

test('/next: a project with no chats opens its page from the picker, by mouse and by keyboard, and its instructions save; a row still filters', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  const errors = []; page.on('pageerror', (e) => errors.push(e.message));
  await page.addInitScript(() => {
    const projects = ['Garden', 'Kitchen', 'Workshop'].map((name, i) => ({ id: 'p' + (i + 1), name, archived: false, work: { kind: 'p9', folder: null }, found: true, agentFiles: [], instructions: '', files: [], sprints: [] }));
    window.saves = []; window.made = 0;
    window.p9 = { chat: async (action, body) => {
      const project = projects.find((p) => p.id === body?.id);
      if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects } };
      if (action === 'project') return { status: 200, body: { project } };
      if (action === 'updateProject') { const { id, op, ...fields } = body; window.saves.push([id, fields]); Object.assign(project, fields); return { status: 200, body: { project } }; }
      if (action === 'create') window.made++;
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
      return new Promise(() => {});
    } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const trigger = page.getByRole('button', { name: 'Switch project' }), pop = page.locator('[data-slot="project-switcher-popover"]');
  const search = page.getByRole('combobox', { name: 'Search projects' }), pj = page.locator('[data-slot="project-page"]');
  const opens = (name) => pop.getByRole('button', { name: `Open ${name}'s page`, exact: true });
  const named = (name) => page.waitForFunction((n) => document.querySelector('[data-slot="project-page"] [aria-label="Project name"]')?.value === n, name, { timeout: 10000 });
  const shot = async (name) => { await page.waitForTimeout(400); if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT ${name} ` + (await page.screenshot()).toString('base64')); };
  const focused = (l) => l.evaluate((el) => new Promise((ok) => { const end = Date.now() + 5000, look = () => (document.activeElement === el || Date.now() > end ? ok(document.activeElement === el) : setTimeout(look, 30)); look(); }));

  // Mouse: one button a project, none on All projects or Add project; a press opens the page and picks nothing.
  await trigger.click({ timeout: 15000 });
  await opens('Kitchen').waitFor();
  assert.equal(await pop.getByRole('option').count(), 5, 'Add project, All projects and three projects');
  assert.deepEqual(await pop.getByRole('button').evaluateAll((all) => all.map((b) => b.getAttribute('aria-label'))), ["Open Garden's page", "Open Kitchen's page", "Open Workshop's page"], 'only projects have the button');
  for (const dark of [false, true]) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await shot(`picker-desktop-${dark ? 'dark' : 'light'}`); }
  await opens('Kitchen').click();
  await named('Kitchen');
  await pop.waitFor({ state: 'detached' });
  assert.match(await trigger.innerText(), /All projects/, 'the press did not also pick the row');
  assert.equal((await page.locator('[data-slot="project-crumb"]').innerText()).trim(), 'Kitchen', 'the header names the project, not New chat');
  await pj.getByRole('button', { name: 'Edit', exact: true }).click();
  await pj.getByRole('textbox', { name: 'Instructions' }).fill('Measure twice.');
  await pj.getByRole('button', { name: 'Save', exact: true }).click();
  await page.waitForFunction(() => window.saves.some(([id, f]) => id === 'p2' && f.instructions === 'Measure twice.'));
  await pj.getByText('Measure twice.', { exact: true }).waitFor();
  for (const dark of [false, true]) { await page.evaluate((d) => document.documentElement.classList.toggle('dark', d), dark); await shot(`project-page-desktop-${dark ? 'dark' : 'light'}`); }

  // Keyboard, from the page of another project: the arrows and the search pick the row, Tab goes to its button, Enter opens.
  await trigger.focus(); await page.keyboard.press('Enter');
  assert.ok(await focused(search), 'the search box is ready');
  for (const key of ['ArrowDown', 'ArrowDown', 'Tab']) await page.keyboard.press(key);
  assert.ok(await focused(opens('Garden')), 'Tab goes to the highlighted row\'s button');
  await page.keyboard.press('ArrowDown');
  assert.ok(await focused(search), 'an arrow there goes on in the list');
  await page.keyboard.press('Tab');
  assert.ok(await focused(opens('Kitchen')), 'and it moved one row');
  await page.keyboard.press('w');
  assert.ok(await focused(search), 'a letter there goes on searching');
  assert.equal(await search.inputValue(), 'w');
  await opens('Garden').waitFor({ state: 'hidden' });
  await page.keyboard.press('Tab');
  assert.ok(await focused(opens('Workshop')), 'the search\'s row has its button');
  await page.keyboard.press('Enter');
  await named('Workshop');
  await pop.waitFor({ state: 'detached' });
  assert.match(await trigger.innerText(), /All projects/, 'Enter on the button did not also pick the row');
  await trigger.focus(); await page.keyboard.press('Enter');
  assert.ok(await focused(search));
  for (const key of ['ArrowDown', 'ArrowDown', 'Tab', 'Space']) await page.keyboard.press(key);
  await named('Garden');

  // The row itself filters, by a click and by Enter, and leaves the page that is open alone.
  await trigger.click();
  await pop.getByRole('option', { name: 'Kitchen' }).click();
  await pop.waitFor({ state: 'detached' });
  assert.match(await trigger.innerText(), /Kitchen/);
  await trigger.click(); assert.ok(await focused(search));
  await search.fill('works'); await page.keyboard.press('Enter');
  await pop.waitFor({ state: 'detached' });
  assert.match(await trigger.innerText(), /Workshop/);
  assert.equal(await pj.locator('[aria-label="Project name"]').inputValue(), 'Garden', 'picking a row opens no page');
  assert.equal(await page.evaluate(() => window.made), 0, 'no chat was made');
  assert.deepEqual(errors, []);
});

test('/next: the project picker keeps its order after a search, tells two projects of one name apart, and a page with no chat has no chat buttons', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.setDefaultTimeout(10000);
  await page.addInitScript(() => {
    const projects = ['Garden', 'Kitchen', 'Kitchen', 'Workshop'].map((name, i) => ({ id: 'p' + (i + 1), name, archived: false, work: { kind: 'p9', folder: null }, found: true, agentFiles: [], instructions: 'Text of p' + (i + 1), files: [], sprints: [] }));
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects } };
      if (action === 'project') return { status: 200, body: { project: projects.find((p) => p.id === body.id) } };
      if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events') return new Promise((ok) => { window.answer = (events) => ok({ status: 200, body: { events, cursor: 9 } }); });
      return new Promise(() => {});
    } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const trigger = page.getByRole('button', { name: 'Switch project' }), pop = page.locator('[data-slot="project-switcher-popover"]');
  const search = page.getByRole('combobox', { name: 'Search projects' });
  const order = () => pop.getByRole('option').evaluateAll((all) => all.map((o) => o.textContent.trim()));
  const lit = () => pop.locator('[role="option"][aria-selected="true"]').evaluateAll((all) => all.map((o) => [...document.querySelectorAll('[data-slot="project-switcher-popover"] [role="option"]')].indexOf(o)));
  const until = async (read, want, why) => { let got; for (let i = 0; i < 60; i++) { got = await read(); try { assert.deepEqual(got, want); return; } catch { await page.waitForTimeout(50); } } assert.deepEqual(got, want, why); };
  const all = ['Add project', 'All projects', 'Garden', 'Kitchen', 'Kitchen', 'Workshop'];
  await trigger.click({ timeout: 15000 });
  await until(order, all, 'every project shows');
  await search.pressSequentially('ga');
  await until(order, ['Garden'], 'the search looks at names only');
  await page.keyboard.press('Backspace'); await page.keyboard.press('Backspace');
  await until(order, all, 'a cleared search puts the list back in order');
  await until(lit, [0], 'and lights its first row');
  // Down through the two of one name: one row at a time, and each opens its own page.
  for (let row = 1; row <= 5; row++) { await page.keyboard.press('ArrowDown'); await until(lit, [row], `one row is lit, row ${row}`); }
  await page.keyboard.press('ArrowUp'); await page.keyboard.press('Tab');
  const on = () => page.evaluate(() => document.activeElement?.getAttribute('data-slot'));
  await until(on, 'project-open-page', 'Tab goes to the button');
  await page.keyboard.press('Control');
  await page.waitForTimeout(100);
  assert.equal(await on(), 'project-open-page', 'Ctrl alone leaves the button focused');
  // Ctrl+P moves the list too, so focus goes back to the search box, never left on a row that is no longer lit.
  await page.keyboard.press('Control+p');
  await until(lit, [3], 'Ctrl+P moves up one row');
  assert.equal(await search.evaluate((el) => document.activeElement === el), true, 'and the search box has focus');
  await page.keyboard.press('ArrowDown'); await page.keyboard.press('Tab');
  await until(on, 'project-open-page', 'Tab goes to the button again');
  await page.keyboard.press('Enter');
  await page.locator('[data-slot="project-page"]').getByText('Text of p3', { exact: true }).waitFor();

  // A chat made elsewhere arrives: the page stays, and the header has no button that acts on that chat.
  await page.evaluate(() => window.answer([{ cursor: 9, conversation: 'c1', type: 'created', data: { provider: 'claude', title: 'Made elsewhere' }, at: Date.now() }]));
  await page.getByText('Made elsewhere').first().waitFor();
  assert.equal((await page.locator('[data-slot="project-crumb"]').innerText()).trim(), 'Kitchen');
  assert.equal(await page.locator('[data-slot="steps-button"], [data-slot="phone-button"], [data-slot="notes-button"], [data-slot="send-remote"]').count(), 0, 'no chat button beside the project\'s name');
});

test('/next: a project\'s description keeps its line breaks, takes 4,000 characters, waits for a composing keyboard, and shows in full without field-sizing', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const lines = 'Beds by the fence\n\n  - beans\n  - peas', long = 'Plans and notes for the vegetable garden. '.repeat(12).trim();
  const bad = []; // every fault, so one run shows them all
  const check = (ok, what) => { if (!ok) bad.push(what); };
  const open = async (about, old = false) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => bad.push('page error: ' + e.message));
    await page.addInitScript(({ about, old }) => {
      if (old) { const real = CSS.supports.bind(CSS); CSS.supports = (...a) => !a.join(':').includes('field-sizing') && real(...a); }
      const project = { id: 'p1', name: 'Garden', about, archived: false, work: { kind: 'p9', folder: null }, found: true, agentFiles: [], instructions: '', files: [], sprints: [] };
      window.saves = [];
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [project] } };
        if (action === 'project') return { status: 200, body: { project: { ...project } } };
        if (action === 'updateProject') { const { id, op, ...fields } = body; window.saves.push(fields); Object.assign(project, fields); return { status: 200, body: { project: { ...project } } }; }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
        return new Promise(() => {});
      } };
    }, { about, old });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    if (old) await page.addStyleTag({ content: 'textarea { field-sizing: fixed !important }' }); // iOS before 26.2
    await page.getByRole('button', { name: 'Switch project' }).click({ timeout: 15000 });
    await page.getByRole('button', { name: "Open Garden's page", exact: true }).click();
    const box = page.getByLabel('What it is about');
    await page.waitForFunction((v) => document.querySelector('[aria-label="What it is about"]')?.value === v, about);
    return { page, box, saves: () => page.evaluate(() => window.saves), here: () => box.evaluate((el) => document.activeElement === el) };
  };

  // 1. A visit saves nothing; an edit keeps the breaks.
  {
    const { page, box, saves, here } = await open(lines);
    await box.focus(); await box.blur(); await page.waitForTimeout(300);
    check(!(await saves()).length, 'a visit saved ' + JSON.stringify(await saves()));
    await box.fill(lines + ' '); await box.fill(lines + '\n  - kale '); await box.press('Enter');
    await page.waitForFunction(() => window.saves.length); await page.waitForTimeout(300);
    check((await saves()).at(-1).about === lines + '\n  - kale', 'an edit saved ' + JSON.stringify((await saves()).at(-1)));
    // 3. Enter that accepts a composed word is the keyboard's: Chromium marks it isComposing, Safari only keyCode 229.
    for (const [label, how] of [['What it is about', { isComposing: true }], ['What it is about', { keyCode: 229 }], ['Project name', { isComposing: true }]]) {
      const el = page.getByLabel(label); await el.focus();
      await el.evaluate((n, how) => n.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true, cancelable: true, ...how })), how);
      check(await el.evaluate((n) => document.activeElement === n), `Enter while composing left ${label} (${JSON.stringify(how)})`);
    }
    // Android: Enter while a plain word is still underlined enters a line break, so it saves, and adds no line.
    const cdp = await page.context().newCDPSession(page);
    for (const label of ['What it is about', 'Project name']) {
      const el = page.getByLabel(label), was = await el.inputValue(), n = (await saves()).length;
      await el.focus(); await el.press('ControlOrMeta+End');
      await cdp.send('Input.imeSetComposition', { text: 'word', selectionStart: 4, selectionEnd: 4 });
      await cdp.send('Input.dispatchKeyEvent', { type: 'keyDown', key: 'Enter', code: 'Enter', windowsVirtualKeyCode: 229, text: '\r' });
      await page.waitForTimeout(300);
      check(!(await el.evaluate((x) => document.activeElement === x)), `Android's Enter mid-word did not leave ${label}`);
      check((await saves()).length === n + 1 && Object.values((await saves()).at(-1))[0] === was + 'word', `Android's Enter mid-word saved ${JSON.stringify((await saves()).slice(n))} from ${label}`);
    }
    await box.focus(); await box.press('Enter');
    check(!(await here()), 'a plain Enter still leaves the box');
    await page.close();
  }
  // 2. More can be typed past 400 characters.
  {
    const { page, box } = await open(long);
    assert.ok(long.length > 400);
    await box.press('ControlOrMeta+End'); await box.pressSequentially(' More.');
    check(await box.inputValue() === long + ' More.', `typing at ${long.length} characters added nothing`);
    check(await box.getAttribute('maxlength') === '4000', 'the limit is New project\'s and the server\'s');
    await page.close();
  }
  // 4. No field-sizing: the box is as tall as its text, as it is typed and as the page narrows; empty is one line.
  {
    const { page, box } = await open(long, true);
    const at = () => box.evaluate((el) => ({ sizing: getComputedStyle(el).fieldSizing, hidden: el.scrollHeight - el.clientHeight, tall: el.clientHeight }));
    for (const width of [1440, 390, 360]) {
      await page.setViewportSize({ width, height: 844 }); await page.waitForTimeout(400);
      const d = await at();
      assert.equal(d.sizing, 'fixed', 'the box really has no field-sizing here');
      check(d.hidden <= 0, `without field-sizing, ${d.hidden}px hidden at ${width}`);
    }
    await box.fill(long + ' ' + long);
    check((await at()).hidden <= 0, 'without field-sizing, typed text is hidden');
    // Typing at the end of a description taller than the screen does not move the page (Safari has no scroll anchoring).
    await page.addStyleTag({ content: '* { overflow-anchor: none !important }' });
    await page.setViewportSize({ width: 390, height: 480 });
    await box.fill(Array.from({ length: 80 }, (_, i) => 'Bed ' + (i + 1) + ': beans, peas and kale').join('\n'));
    await box.evaluate((el) => el.scrollIntoView({ block: 'end' })); await page.waitForTimeout(400);
    const top = () => page.locator('[data-slot="thread-scroll"]').evaluate((el) => el.scrollTop);
    const before = await top();
    assert.ok(before > 400, 'the page is scrolled to the end of the text: ' + before);
    await box.pressSequentially('s'); await page.waitForTimeout(300);
    check(Math.abs(await top() - before) <= 1, `typing scrolled the page from ${before} to ${await top()}`);
    await box.fill('');
    check((await at()).tall < 30, 'without field-sizing, an empty box is ' + (await at()).tall + 'px tall');
    await page.close();
  }
  assert.deepEqual(bad, []);
});

test('/next: a project\'s name and description keep what was typed while a save is out and when it is refused, and Shift+Enter adds a line', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const bad = []; // every fault, so one run shows them all
  const check = (ok, what) => { if (!ok) bad.push(what); };
  const open = async (options = { viewport: { width: 1440, height: 900 } }) => {
    const page = await (await browser.newContext(options)).newPage();
    page.setDefaultTimeout(10000);
    page.on('pageerror', (e) => bad.push('page error: ' + e.message));
    await page.addInitScript(() => {
      const project = { id: 'p1', name: 'Garden', about: 'Beds', archived: false, work: { kind: 'p9', folder: null }, found: true, agentFiles: [], instructions: '', files: [], sprints: [], github: { repo: 'example/garden', folder: 'repos/garden' } };
      window.saves = []; window.held = []; // hold: each answer waits in held; refuse: P9 cannot save
      window.p9 = { chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [project] } };
        if (action === 'project') return { status: 200, body: { project: { ...project } } };
        if (action === 'projectGithub') { delete project.github; return { status: 200, body: { project: { ...project } } }; }
        if (action === 'updateProject') {
          const { id, op, ...fields } = body; window.saves.push(fields);
          if (!window.refuse) Object.assign(project, fields);
          const answer = window.refuse ? { status: 500, body: { error: 'busy' } } : { status: 200, body: { project: { ...project } } };
          return window.hold ? new Promise((r) => window.held.push(() => r(answer))) : answer;
        }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 8 } };
        return new Promise(() => {});
      } };
    });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    const show = async () => {
      await page.getByRole('button', { name: 'Switch project' }).click({ timeout: 15000 });
      await page.getByRole('button', { name: "Open Garden's page", exact: true }).click();
      await page.getByLabel('What it is about').waitFor();
    };
    return { page, show, about: page.getByLabel('What it is about'), name: page.getByLabel('Project name'), saves: () => page.evaluate(() => window.saves),
      sent: (n) => page.waitForFunction((n) => window.saves.length === n, n), answer: async (i) => { await page.evaluate((i) => window.held[i](), i); await page.waitForTimeout(200); } };
  };
  const here = (el) => el.evaluate((n) => document.activeElement === n);
  const kept = (page) => page.locator('[data-slot="project-kept"]');

  // Typed while the save before it is out: still there when that save is answered, and saved in its turn.
  {
    const { page, show, about, name, saves, sent, answer } = await open();
    await show(); await page.evaluate(() => { window.hold = true; });
    await about.fill('Beds and pots'); await about.press('Enter'); await sent(1);
    await about.press('ControlOrMeta+End'); await about.pressSequentially(' and more');
    await answer(0);
    check(await about.inputValue() === 'Beds and pots and more', 'the answer to an earlier save left ' + JSON.stringify(await about.inputValue()));
    check(await here(about), 'the answer took the cursor');
    await about.fill('Beds and pots and more'); await about.press('Enter'); await sent(2); await answer(1);
    check((await saves()).at(-1).about === 'Beds and pots and more', 'then saved ' + JSON.stringify((await saves()).at(-1)));
    // Two saves out, the older one answered last: the newer text stays.
    await name.fill('Garden 1'); await name.press('Enter'); await sent(3);
    await name.fill('Garden 2'); await name.press('Enter'); await sent(4);
    await answer(3); await answer(2);
    check(await name.inputValue() === 'Garden 2', 'an older answer that came last left ' + JSON.stringify(await name.inputValue()));
    check(!(await kept(page).count()), 'nothing is said to be unsaved once all is saved');
    // The merge choice: an older press refused after a newer one was saved says nothing.
    const choices = page.getByRole('radiogroup', { name: 'When I approve a pull request' }).getByRole('radio');
    await page.evaluate(() => { window.refuse = true; }); await choices.nth(1).click(); await sent(5);
    await page.evaluate(() => { window.refuse = false; }); await choices.nth(2).click(); await sent(6);
    await answer(5); await answer(4);
    check(await choices.nth(2).getAttribute('aria-checked') === 'true' && !(await page.getByText('Not saved', { exact: false }).count()), 'an older refused merge choice is shown over the saved one');
    await page.close();
  }
  // Refused: the text stays, says so, is there after the page was closed, and is sent again.
  {
    const { page, show, about, name, saves, sent } = await open();
    await show(); await page.evaluate(() => { window.refuse = true; });
    const text = 'Beds by the fence\n' + 'and what to plant after the last frost. '.repeat(20).trim();
    await about.fill(text); await about.press('Enter'); await sent(1); await page.waitForTimeout(300);
    check(await about.inputValue() === text, 'a refused save left ' + JSON.stringify(await about.inputValue()));
    check(await kept(page).innerText({ timeout: 500 }).catch(() => '') === 'Your text is still here. Press Enter to try again.', 'a kept description is not said');
    await page.locator('[data-slot="project-page"]').getByRole('button', { name: 'Done', exact: true }).click();
    await about.waitFor({ state: 'detached' }); await show();
    check(await about.inputValue() === text, 'after the page was closed the box held ' + JSON.stringify(await about.inputValue()));
    check(await kept(page).count() === 1, 'the next visit does not say it is unsaved');
    await page.evaluate(() => { window.refuse = false; });
    await about.focus(); await about.press('Enter'); await page.waitForTimeout(300);
    check((await saves()).length === 2 && (await saves())[1].about === text, 'Enter sent again ' + JSON.stringify((await saves()).slice(1)));
    check(!(await kept(page).count()), 'still said to be unsaved after it was saved');
    // Escape lets a refused name go; an emptied one goes back by itself.
    await page.evaluate(() => { window.refuse = true; });
    await name.fill('Orchard'); await name.press('Enter'); await page.waitForTimeout(300);
    check(await name.inputValue() === 'Orchard', 'a refused name left ' + JSON.stringify(await name.inputValue()));
    await name.focus(); await name.press('Escape'); await page.waitForTimeout(100);
    check(await name.inputValue() === 'Garden' && !(await kept(page).count()) && !(await page.getByText('Not saved', { exact: false }).count()), 'Escape did not put the saved name back and clear its words');
    await name.fill(''); await name.press('Enter');
    check(await name.inputValue() === 'Garden', 'an emptied name did not go back');
    // However a refused box gets back to its saved text, its words go with it.
    const saved = await about.inputValue(), words = page.getByText('Not saved', { exact: false });
    for (const [how, box, back] of [
      ['one more key, then Escape', about, async () => { await about.focus(); await about.pressSequentially('x'); await about.press('Escape'); }],
      ['the saved text typed back', about, async () => { await about.fill(saved); await about.press('Enter'); }],
      ['the name emptied', name, async () => { await name.fill(''); await name.press('Enter'); }],
    ]) {
      await box.fill('Refused'); await box.press('Enter'); await words.first().waitFor();
      await back(); await page.waitForTimeout(200);
      check(!(await words.count()) && !(await kept(page).count()), how + ' left the refusal shown');
    }
    // The label says so under its own box, and unlinking the checkout drops it with the box.
    const github = page.getByRole('region', { name: 'GitHub' }), label = github.getByLabel('Label for Needs me');
    await label.fill('mine'); await label.press('Enter'); await words.first().waitFor();
    check(await label.inputValue() === 'mine' && await github.locator('[data-slot="project-kept"]').count() === 1 && await kept(page).count() === 1, 'a refused label is not said beside its box');
    await github.getByRole('button', { name: 'Unlink' }).click(); await label.waitFor({ state: 'detached' });
    check(!(await words.count()) && !(await kept(page).count()), 'an unlinked checkout left its label said to be unsaved');
    await page.close();
  }
  // Shift+Enter: a new line in the description, not in the name, and not on a touch screen, where a capital at the start
  // of a sentence can hold Shift down by itself.
  for (const touch of [false, true]) {
    const { page, show, about, name, saves } = await open(touch ? { viewport: { width: 1024, height: 900 }, hasTouch: true, isMobile: true } : undefined);
    await show(); await about.focus(); await about.press('ControlOrMeta+End'); await about.press('Shift+Enter'); await page.waitForTimeout(100);
    if (touch) { check(!(await here(about)) && await about.inputValue() === 'Beds', 'Shift+Enter on a touch screen did not leave the box'); await page.close(); continue; }
    check(await here(about) && await about.inputValue() === 'Beds\n', 'Shift+Enter in the description left ' + JSON.stringify(await about.inputValue()));
    await about.focus(); await about.pressSequentially('Pots'); await about.press('Enter'); await page.waitForTimeout(200);
    check(!(await here(about)) && (await saves()).at(-1)?.about === 'Beds\nPots', 'then Enter saved ' + JSON.stringify(await saves()));
    await name.focus(); await name.press('Shift+Enter');
    check(!(await here(name)), 'Shift+Enter did not leave the name');
    await page.close();
  }
  assert.deepEqual(bad, []);
});
