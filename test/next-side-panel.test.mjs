// The side panel beside the chat (next/side-panel.tsx): what opens as a tab, tabs kept by chat and across a reload, unsaved
// text, the keyboard, an Ask arriving while it is open, and the widths and layouts that keep the windows.
import test from 'node:test';
import assert from 'node:assert/strict';
import { A, B, LIST, chunk, ev, openDist } from './next-live-shared.mjs';
import { fileTextIs } from './file-text.mjs';
import { linkName } from './helpers.mjs';

const F = '```';
const HISTORY = [
  ev(1, A, 'user', { text: 'What changed?' }),
  ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Edit app.js', kind: 'edit', status: 'completed', content: [{ type: 'diff', path: '/w/src/app.js', oldText: 'let a = 1\n', newText: 'let a = 2\n' }] }),
  chunk(3, A, `See #13 and \`notes.md\` and \`src/app.js\` and \`src/sub\`.\n\n${F}html artifact panel Price table\n<h1>Prices</h1>\n${F}\n`),
  ev(4, A, 'turn-end', { stopReason: 'end_turn' }),
  ev(5, B, 'user', { text: 'Old question' }), chunk(6, B, 'Old answer.'), ev(7, B, 'turn-end', { stopReason: 'end_turn' }),
];

async function open(t, { width = 1440, height = 900 } = {}) {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width, height } }), errors = [];
  page.on('pageerror', (e) => errors.push(e.message)); page.on('console', (m) => m.type() === 'error' && errors.push('console: ' + m.text()));
  await page.addInitScript(({ LIST, HISTORY }) => {
    const queue = []; let wake = null;
    window.__push = (...e) => { queue.push(...e); wake?.(); };
    window.saves = [];
    const disk = { 'notes.md': 'first\nsecond\n', 'src/app.js': 'let a = 2\n' };
    let repo = 'example/shop';
    window.relink = (to, event) => { repo = to; window.__push(event); };
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'Card shop', github: { repo, folder: 'checkout' } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 7 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter((e) => body.only.includes(e.conversation)), cursor: 7 } };
        if (action === 'events') {
          if (!queue.length) await new Promise((r) => { wake = r; });
          const events = queue.splice(0);
          return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map((e) => e.cursor)) } };
        }
        if (action === 'chatPaths') return { status: 200, body: { found: body.paths.filter((p) => disk[p] || p === 'src/sub').map((p) => ({ text: p, real: '/w/' + p, type: disk[p] ? 'text' : 'dir', rel: p })) } };
        if (action === 'githubPulls' && body.refs) return { status: 200, body: { repo, pulls: [], issues: [] } };
        if (action === 'githubReference' && body.merge) return new Promise((done) => { window.mergeAnswer = done; });
        if (action === 'githubReference' && window.busy) return { status: 200, body: window.busy(body) };
        if (action === 'githubReference') return { status: 200, body: { repo, number: Number(body.number), title: 'Update prices', kind: 'pull', state: 'OPEN', canMerge: true, methods: ['squash'], head: 'a'.repeat(40), url: `https://github.com/${repo}/pull/13`, comments: [], checks: [] } };
        if (action === 'githubFiles' && window.viewed) return { status: 200, body: window.viewed };
        if (action === 'prompt' && window.refuse) return { status: 503, body: {} };
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'read') return { status: 200, body: { content: disk[body.path], hash: 'h' } };
        if (action === 'list') return { status: 200, body: { entries: { src: [{ name: 'sub', dir: true }, { name: 'app.js' }], 'src/sub': [{ name: 'deep.js' }], lib: [{ name: 'try.js' }] }[body.path] ?? [{ name: 'lib', dir: true }, { name: 'src', dir: true }, { name: 'notes.md' }] } };
        if (action === 'scratch') return { status: 200, body: { folder: 'lib' } };
        if (action === 'save') { window.saves.push(body); disk[body.path] = body.content; return { status: 200, body: { hash: 'h2' } }; }
        return new Promise(() => {});
      },
    };
  }, { LIST: LIST.map((c) => c.id === B ? { ...c, project: 'p1' } : c), HISTORY });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const reply = page.locator('[data-reply]').first();
  await reply.getByRole('button', { name: linkName(13) }).waitFor({ timeout: 15000 });
  const dark = (on) => page.evaluate((d) => document.documentElement.classList.toggle('dark', d), on);
  await dark(true);
  const panel = page.locator('[data-slot="side-panel"]');
  return { page, errors, panel, dark,
    pr: () => reply.getByRole('button', { name: linkName(13) }).click(),
    file: (p) => reply.locator(`[data-path-link][data-path="${p}"]`).click(),
    artifact: () => page.getByRole('button', { name: 'Open the artifact Price table' }).first().click(),
    chat: (name) => page.locator('[data-slot="sidebar-thread-card"]', { hasText: name }).click(),
    tabs: () => panel.locator('[data-slot="side-tab"] [role="tab"]').evaluateAll((all) => all.map((e) => (e.ariaSelected === 'true' ? '*' : '') + e.dataset.tab)),
    shot: async (name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); } } };
}

test('/next side panel: each kind opens as one tab beside the chat, the cards hide and come back, and each chat keeps its own across a reload', { timeout: 120000 }, async (t) => {
  const { page, errors, panel, dark, pr, file, artifact, chat, tabs, shot } = await open(t);
  const cards = page.getByRole('button', { name: /^Artifacts \(\d+\)$/ }), box = page.locator('[data-slot="chat-dock"] textarea').first();
  await cards.waitFor();
  await pr();
  await panel.getByRole('button', { name: 'Merge pull request…' }).waitFor();
  assert.equal(await cards.count(), 0, 'the cards are hidden while it is open');
  assert.equal(await page.getByRole('dialog').count(), 0, 'no window over the chat');
  await shot('side-pr-1440');
  await file('notes.md'); await fileTextIs(page, 'first\nsecond\n');
  await shot('side-file-1440');
  await artifact(); await page.frameLocator('[data-slot="artifact-view"] iframe').getByRole('heading', { name: 'Prices' }).waitFor({ timeout: 15000 });
  await shot('side-artifact-1440');
  await panel.getByRole('button', { name: 'Open in a new tab' }).click();
  await page.getByRole('menuitem', { name: 'Files' }).click();
  await panel.getByRole('button', { name: 'Workspace' }).click();
  await panel.locator('[data-slot="files-panel"] [data-file="notes.md"]').waitFor();
  await shot('side-tree-1440');
  const all = ['ref:13', 'file:notes.md', 'artifact:Price table', '*tree'];
  assert.deepEqual(await tabs(), all);
  // Opened again: gone to.
  await pr(); await file('notes.md'); await artifact();
  assert.deepEqual(await tabs(), ['ref:13', 'file:notes.md', '*artifact:Price table', 'tree']);
  // Sizes: the chat and the panel each keep their room, and nothing leaves the window.
  for (const width of [1280, 1920]) for (const skin of ['dark', 'light']) {
    await page.setViewportSize({ width, height: 900 }); await dark(skin === 'dark');
    for (const id of ['ref:13', 'file:notes.md', 'artifact:Price table', 'tree']) {
      await panel.locator(`[data-tab="${id}"]`).click();
      await panel.locator('[data-slot="side-view"]').waitFor();
      await shot(`side-${id.split(':')[0]}-${width}-${skin}`);
    }
    const p = await panel.boundingBox(), b = await box.boundingBox();
    assert.ok(p.width >= 340 && p.x + p.width <= width && b.x + b.width <= p.x + 1, `${width}: ${JSON.stringify([p, b])}`);
  }
  await page.setViewportSize({ width: 1440, height: 900 }); await dark(true);
  // Another chat has none; back, and after a reload, they are as they were.
  await chat('Old chat'); await page.getByText('Old answer.', { exact: true }).waitFor();
  assert.equal(await panel.count(), 0); await cards.or(page.locator('[data-slot="workspace-folder-btn"]')).first().waitFor();
  await chat('Deploy check'); await panel.waitFor();
  const kept = ['ref:13', 'file:notes.md', 'artifact:Price table', '*tree'];
  assert.deepEqual(await tabs(), kept);
  await page.reload(); await panel.waitFor({ timeout: 15000 });
  assert.deepEqual(await tabs(), kept, 'after a reload');
  await panel.locator('[data-tab="artifact:Price table"]').click();
  await panel.getByRole('tabpanel', { name: /Price table/ }).waitFor();
  await page.frameLocator('[data-slot="artifact-view"] iframe').getByRole('heading', { name: 'Prices' }).waitFor({ timeout: 15000 });
  // The cards' button keeps the tabs; the last tab closed closes the panel, and the cards are back.
  await panel.getByRole('button', { name: 'Show the side cards' }).click();
  await cards.waitFor(); assert.equal(await panel.count(), 0);
  await page.getByRole('button', { name: 'Toggle side panel' }).click(); await panel.waitFor();
  for (const id of ['ref:13', 'file:notes.md', 'artifact:Price table', 'tree']) await panel.locator(`[data-tab="${id}"]`).click({ button: 'middle' });
  await panel.waitFor({ state: 'detached' }); await cards.waitFor();
  assert.deepEqual(errors, []);
});

test('/next side panel: unsaved text outlives a tab, a chat and a hidden panel, and closing its tab asks', { timeout: 90000 }, async (t) => {
  const { page, errors, panel, pr, file, chat, tabs, shot } = await open(t);
  await file('notes.md'); await fileTextIs(page, 'first\nsecond\n');
  const text = page.locator('[data-slot="file-text"]'), dot = panel.locator('[data-tab="file:notes.md"] [data-slot="tab-unsaved"]');
  await text.click(); await page.keyboard.press('Control+End'); await page.keyboard.type('third');
  await dot.waitFor();
  await pr(); await panel.locator('[data-tab="file:notes.md"]').click(); await fileTextIs(page, 'first\nsecond\nthird');
  await chat('Old chat'); await panel.waitFor({ state: 'detached' });
  await chat('Deploy check'); await fileTextIs(page, 'first\nsecond\nthird');
  await panel.getByRole('button', { name: 'Show the side cards' }).click();
  await page.getByRole('button', { name: 'Toggle side panel' }).click(); await fileTextIs(page, 'first\nsecond\nthird');
  const ask = page.locator('[data-slot="side-unsaved"]'), x = panel.locator('[data-slot="side-tab"]', { has: page.locator('[data-tab="file:notes.md"]') }).locator('[data-slot="side-tab-close"]');
  await x.click(); await ask.waitFor(); await shot('side-unsaved');
  await ask.getByRole('button', { name: 'Keep editing' }).click(); await ask.waitFor({ state: 'detached' });
  await fileTextIs(page, 'first\nsecond\nthird'); await dot.waitFor();
  await x.click(); await ask.getByRole('button', { name: 'Discard and close' }).click();
  await page.waitForFunction(() => !document.querySelector('[data-tab="file:notes.md"]'));
  assert.deepEqual(await tabs(), ['*ref:13']);
  await file('notes.md'); await fileTextIs(page, 'first\nsecond\n');
  assert.ok(!(await text.innerText()).includes('third'), 'discarded');
  assert.deepEqual(await page.evaluate(() => window.saves), [], 'nothing saved by itself');
  assert.deepEqual(errors, []);
});

test('/next side panel: arrows, Enter, Delete and Escape; dragged width kept; an Ask and an artifact arriving do not take its place', { timeout: 90000 }, async (t) => {
  const { page, errors, panel, pr, file, artifact, tabs, shot } = await open(t);
  await pr(); await file('notes.md'); await artifact();
  const at = () => page.evaluate(() => document.activeElement?.dataset.tab ?? document.activeElement?.getAttribute('aria-label'));
  await panel.locator('[data-tab="artifact:Price table"]').focus();
  await page.keyboard.press('ArrowRight'); assert.equal(await at(), 'ref:13', 'round to the first');
  assert.deepEqual(await tabs(), ['ref:13', 'file:notes.md', '*artifact:Price table'], 'arrows move, they do not open');
  await page.keyboard.press('Enter'); assert.equal((await tabs())[0], '*ref:13');
  await page.keyboard.press('Delete');
  await page.waitForFunction(() => document.activeElement?.dataset.tab === 'file:notes.md');
  assert.deepEqual(await tabs(), ['*file:notes.md', 'artifact:Price table']);
  await page.keyboard.press('Escape');
  assert.equal(await at(), 'Message composer'); assert.equal(await panel.count(), 1, 'Escape leaves it open');
  // Dragged over the artifact's frame, which must not take the pointer.
  await panel.locator('[data-tab="artifact:Price table"]').click();
  await page.locator('[data-slot="artifact-view"] iframe').waitFor();
  const before = await panel.boundingBox(), grip = await page.getByRole('separator', { name: 'Resize side panel' }).boundingBox();
  const drag = async (by) => { const g = await page.getByRole('separator', { name: 'Resize side panel' }).boundingBox(); await page.mouse.move(g.x + g.width / 2, g.y + 200); await page.mouse.down(); await page.mouse.move(g.x + by, g.y + 200, { steps: 12 }); await page.mouse.up(); };
  assert.ok(grip);
  await drag(-80); const wide = await panel.boundingBox();
  assert.ok(Math.abs(wide.width - before.width - 80) < 12, `wider: ${before.width} to ${wide.width}`);
  await drag(120); const thin = await panel.boundingBox();
  assert.ok(thin.width < wide.width - 60, `narrower, over the frame: ${wide.width} to ${thin.width}`);
  await page.waitForTimeout(400);
  await page.reload(); await panel.waitFor({ timeout: 15000 });
  assert.ok(Math.abs((await panel.boundingBox()).width - thin.width) < 6, 'the width is kept');
  // An Ask arrives: its block is in the chat, on screen, beside the panel.
  const id = '55555555-5555-4555-8555-555555555555';
  await page.evaluate((e) => window.__push(e), ev(8, A, 'ask', { id, chat: A, folder: '/w', question: 'Ship it tonight?', options: ['Yes', 'No'], at: new Date().toISOString(), state: 'open' }));
  const block = page.locator(`[data-ask-block="${id}"]`);
  await block.getByRole('button', { name: 'Yes', exact: true }).waitFor({ timeout: 10000 });
  await page.waitForFunction((id) => { const r = document.querySelector(`[data-ask-block="${id}"]`).getBoundingClientRect(), p = document.querySelector('[data-slot="side-panel"]').getBoundingClientRect(); return r.top >= 0 && r.bottom <= innerHeight && r.right <= p.left; }, id, { timeout: 5000 });
  await shot('side-ask-arrives');
  // An artifact from the agent waits behind the tab being read.
  await page.evaluate((e) => window.__push(...e), [ev(9, A, 'user', { text: 'Another' }), chunk(10, A, `Here:\n\n${F}html artifact panel Second\n<h1>Two</h1>\n${F}\n`), ev(11, A, 'turn-end', { stopReason: 'end_turn' })]);
  await panel.locator('[data-tab="artifact:Second"] [data-slot="tab-fresh"]').waitFor({ timeout: 10000 });
  assert.deepEqual(await tabs(), ['file:notes.md', '*artifact:Price table', 'artifact:Second']);
  await shot('side-artifact-waits');
  assert.deepEqual(errors, []);
});

test('/next side panel: a narrow window and a phone keep the windows, and widening it again brings the tabs back', { timeout: 90000 }, async (t) => {
  const { page, errors, panel, pr, file, shot } = await open(t);
  await pr(); await panel.waitFor();
  await page.setViewportSize({ width: 820, height: 900 });
  await panel.waitFor({ state: 'detached' });
  await pr();
  const dialog = page.getByRole('dialog', { name: '#13 Update prices' });
  await dialog.waitFor(); await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).waitFor();
  assert.equal(await page.getByRole('button', { name: 'Toggle side panel' }).count(), 0, 'no panel button on a phone');
  await file('notes.md'); await fileTextIs(page, 'first\nsecond\n');
  assert.equal(await panel.count(), 0);
  await shot('side-phone-file');
  await page.keyboard.press('Escape'); await page.locator('[data-slot="file-editor"]').waitFor({ state: 'detached' });
  await pr(); await dialog.waitFor(); await shot('side-phone-pr'); await page.keyboard.press('Escape'); await dialog.waitFor({ state: 'detached' });
  await page.setViewportSize({ width: 1440, height: 900 });
  await panel.waitFor();
  assert.deepEqual(errors, []);
});

// A pull request with findings and a long diff, and an issue.
const busy = (page) => page.evaluate(() => {
  const found = [{ n: 1, file: 'src/price.js:4', summary: 'A price of 0 is shown as empty.' }, { n: 2, file: 'src/list.js:9', summary: 'The list sorts by name, not by price.' }];
  const diff = ['src/price.js', 'src/list.js'].map((f) => `diff --git a/${f} b/${f}\n--- a/${f}\n+++ b/${f}\n@@ -1,3 +1,43 @@\n const a = 1\n${Array.from({ length: 40 }, (_, i) => `+const line${i} = price(${i})`).join('\n')}\n const b = 2\n`).join('');
  window.busy = (body) => {
    const said = [{ id: 1, author: 'reviewer', at: '2026-12-02T10:00:00Z', body: 'Two things to change.\n\n```json\n' + JSON.stringify({ findings: found }) + '\n```' }, { id: 2, author: 'builder', at: '2026-12-02T11:00:00Z', body: 'On it, both today.' }];
    const both = { repo: 'example/shop', number: Number(body.number), url: 'https://github.com/example/shop/pull/13', author: 'builder', opened: '2026-12-01T10:00:00Z', comments: said };
    if (Number(body.number) === 14) return { ...both, title: 'Prices are wrong on the list', kind: 'issue', state: 'OPEN', body: 'The list shows **0** for a card with no price.' };
    return { ...both, title: 'Update every price on the list, and say where each one came from', kind: 'pull', state: 'OPEN', canMerge: true, methods: ['squash'], head: 'a'.repeat(40), branch: 'prices', base: 'main', files: 2, additions: 80, deletions: 0, body: 'New prices.', checks: [], ...(body.diff && { diff }) };
  };
});

test('/next side panel: a busy pull request’s header scrolls away for its diff, and nothing in the panel is a box in a box', { timeout: 90000 }, async (t) => {
  const { page, errors, panel, dark, pr, file, artifact, shot } = await open(t);
  await busy(page);
  await page.setViewportSize({ width: 1440, height: 700 });
  await pr();
  const view = panel.locator('[data-slot="pr-scroll"]'), tab = (name) => panel.getByRole('tablist', { name: /Pull request|Issue/ }).getByRole('tab', { name });
  // Boxes inside the panel: a border on both sides of something that is no control, label or picture.
  const boxes = () => panel.evaluate((p) => [...p.querySelectorAll('section, article, div, ul, pre, iframe')].filter((e) => {
    const c = getComputedStyle(e), r = e.getBoundingClientRect();
    return r.width > 200 && parseFloat(c.borderLeftWidth) && parseFloat(c.borderRightWidth) && !e.closest('button, [role="group"], [data-slot="input-group"]');
  }).map((e) => e.dataset.slot ?? e.ariaLabel ?? e.className.slice(0, 80)));
  await tab('Comments').click(); await panel.getByText('On it, both today.').first().waitFor();
  assert.deepEqual(await boxes(), [], 'comments and findings'); await shot('side-busy-comments');
  await tab('Diff').click(); await panel.locator('[data-file="src/list.js"]').waitFor();
  await shot('side-busy-diff-top');
  await view.evaluate((e) => { e.scrollTop = 600; });
  const seen = await panel.evaluate((p) => {
    const v = p.querySelector('[data-slot="side-view"]').getBoundingClientRect(), row = p.querySelector('[aria-label="Pull request"]').getBoundingClientRect(), d = p.querySelector('[data-file]').getBoundingClientRect();
    return { row: row.top - v.top, left: v.height - (row.bottom - v.top), all: v.height, side: [d.left - v.left, v.right - d.right] };
  });
  assert.ok(Math.abs(seen.row) <= 2 && seen.left > seen.all * 0.85, 'the tabs stay at the top and the diff has the rest: ' + JSON.stringify(seen));
  assert.ok(seen.side[0] <= 1 && seen.side[1] <= 16, 'the diff runs edge to edge: ' + JSON.stringify(seen)); // 16: a scrollbar
  assert.deepEqual(await boxes(), [], 'the diff'); await shot('side-busy-diff');
  // Another tab and back: where it was scrolled to.
  await file('notes.md'); await fileTextIs(page, 'first\nsecond\n'); assert.deepEqual(await boxes(), [], 'a file');
  await panel.locator('[data-tab="ref:13"]').click(); await panel.locator('[data-file="src/list.js"]').waitFor();
  await page.waitForFunction(() => document.querySelector('[data-slot="pr-scroll"]').scrollTop === 600);
  // A finding goes to its line.
  await tab('Comments').click(); await panel.getByRole('button', { name: 'src/list.js:9' }).last().click();
  await page.waitForFunction(() => { const r = document.querySelector('[data-file="src/list.js"] [data-line="9"]')?.getBoundingClientRect(); return r && r.top > 80 && r.bottom < innerHeight; });
  await artifact(); await page.frameLocator('[data-slot="artifact-view"] iframe').getByRole('heading', { name: 'Prices' }).waitFor({ timeout: 15000 });
  assert.deepEqual(await boxes(), [], 'an artifact');
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('p9-github', { detail: 14 })));
  await panel.getByText('Prices are wrong on the list').first().waitFor();
  await panel.locator('[data-tab="ref:14"] .lucide-circle-dot').waitFor(); // an issue's mark, not a pull request's
  assert.deepEqual(await boxes(), [], 'an issue');
  await page.setViewportSize({ width: 1440, height: 900 }); await shot('side-issue-dark');
  await dark(false); await shot('side-issue-light');
  await panel.locator('[data-tab="ref:13"]').click(); await tab('Comments').click(); await page.setViewportSize({ width: 1920, height: 1000 }); await shot('side-busy-comments-light');
  await dark(true); await shot('side-busy-comments-wide');
  assert.deepEqual(errors, []);
});

test('/next: on a phone a pull request’s title and buttons scroll away, and its tabs and the close button stay', { timeout: 90000 }, async (t) => {
  const { page, errors, pr, shot } = await open(t);
  await busy(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).waitFor();
  const dialog = page.locator('[data-slot="github-reference"]'), view = dialog.locator('[data-slot="pr-scroll"]');
  const tab = (name) => dialog.getByRole('tablist', { name: /Pull request|Issue/ }).getByRole('tab', { name });
  // The row is at the top, its tabs and the X are what a finger hits there, and no tab is under the X.
  const stays = async (what) => {
    const seen = await dialog.evaluate((d) => {
      const list = d.querySelector('[role="tablist"]'), x = d.querySelector('[data-slot="dialog-close"]'), r = list.getBoundingClientRect(), c = x.getBoundingClientRect();
      const hit = (e) => { const b = e.getBoundingClientRect(), at = document.elementFromPoint((b.left + b.right) / 2, (b.top + b.bottom) / 2); return e === at || e.contains(at); };
      return { row: Math.round(r.top), x: [Math.round(c.top), Math.round(innerWidth - c.right)], clear: r.right <= c.left, solid: getComputedStyle(x).backgroundColor !== 'rgba(0, 0, 0, 0)', tab: hit(list.querySelector('[role="tab"]')), close: hit(x), title: d.querySelector('[data-slot="dialog-title"]').getBoundingClientRect().bottom, sideways: document.querySelector('[data-slot="pr-scroll"]').scrollWidth - innerWidth };
    });
    assert.ok(seen.row <= 12 && seen.title <= 0, `${what}: the title is gone and the tabs are at the top: ${JSON.stringify(seen)}`);
    assert.deepEqual([seen.x, seen.clear, seen.solid, seen.tab, seen.close, seen.sideways <= 0], [[8, 8], true, true, true, true, true], `${what}: ${JSON.stringify(seen)}`);
  };
  await pr(); await tab('Diff').click(); await dialog.locator('[data-file="src/list.js"]').waitFor(); await shot('phone-pr-top');
  await view.evaluate((e) => { e.scrollTop = 600; }); await stays('the diff'); await shot('phone-pr-scrolled');
  // A finding goes to its line, clear of the tabs.
  await tab('Comments').click(); await shot('phone-pr-comments'); await dialog.getByRole('button', { name: 'src/list.js:9' }).last().click();
  await page.waitForFunction(() => { const r = document.querySelector('[data-file="src/list.js"] [data-line="9"]')?.getBoundingClientRect(); return r && r.top > 60 && r.bottom < innerHeight; });
  await stays('a finding');
  await dialog.locator('[data-slot="dialog-close"]').click(); await dialog.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

test('/next: on a phone, turning it or a late row keeps the line being read, and a refusal in the diff is said there', { timeout: 90000 }, async (t) => {
  const { page, errors, pr, shot } = await open(t);
  await busy(page);
  // As an iPhone's browser: it keeps no place by itself.
  await page.evaluate(() => {
    const has = CSS.supports.bind(CSS); CSS.supports = (...a) => !String(a[0]).includes('overflow-anchor') && has(...a);
    document.head.append(Object.assign(document.createElement('style'), { textContent: '* { overflow-anchor: none !important }' }));
    window.viewed = { head: 'b'.repeat(40), total: 2, files: [] }; window.refuse = true; // a newer commit: the diff offers Refresh
  });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).waitFor();
  const dialog = page.locator('[data-slot="github-reference"]'), view = dialog.locator('[data-slot="pr-scroll"]'), tab = (name) => dialog.getByRole('tab', { name });
  await pr(); await tab('Diff').click(); await dialog.locator('[data-file="src/list.js"]').waitFor();
  const line = dialog.locator('[data-file="src/price.js"] [data-line="20"]');
  // How far the line is under the row of tabs, once nothing moves.
  const under = () => page.evaluate(async () => {
    const d = document.querySelector('[data-slot="github-reference"]'), at = () => d.querySelector('[data-file="src/price.js"] [data-line="20"]').getBoundingClientRect().top - d.querySelector('[role="tablist"]').getBoundingClientRect().bottom;
    for (let was = NaN, same = 0; same < 5;) { await new Promise((r) => setTimeout(r, 50)); const now = at(); same = Math.abs(now - was) < 0.5 ? same + 1 : 0; was = now; }
    return at();
  });
  await view.evaluate((v) => { const d = v.closest('[data-slot="github-reference"]'); v.scrollTop += d.querySelector('[data-file="src/price.js"] [data-line="20"]').getBoundingClientRect().top - d.querySelector('[role="tablist"]').getBoundingClientRect().height - 16; });
  const was = await under(); assert.ok(was >= 0 && was < 20, `the first line under the tabs: ${was}`);
  // Rows above the tabs that come late, as the review's do.
  await view.evaluate((v) => v.firstElementChild.prepend(Object.assign(document.createElement('div'), { id: 'late', style: 'height: 160px' })));
  assert.ok(Math.abs(await under() - was) <= 2, `a late row moved the line from ${was} to ${await under()}`);
  await page.evaluate(() => document.getElementById('late').remove()); assert.ok(Math.abs(await under() - was) <= 2, 'nor when it goes');
  // Turned, and turned back: other boxes scroll in the two, and the line stays in view, not under what is over it.
  for (const [width, height] of [[844, 390], [390, 844]]) {
    await page.setViewportSize({ width, height });
    await page.waitForFunction((phone) => !!document.querySelector('[data-slot="github-reference"] [data-flow]') === phone, width < 640);
    const now = await under(); await shot(`phone-pr-turned-${width}`);
    assert.ok(Math.abs(now - was) <= 40, `${width} wide: the line went from ${was} to ${now} under the tabs`);
    assert.ok(await line.evaluate((l) => { const b = l.getBoundingClientRect(); return l.contains(document.elementFromPoint(b.left + 60, b.top + b.height / 2)); }), `${width} wide: the line shows`);
  }
  // Refused with the header scrolled away: the reason is on the screen, once.
  const seen = async (slot) => { const it = dialog.locator(`[data-slot="${slot}"]`); await it.waitFor(); assert.equal(await it.count(), 1, slot); const b = await it.boundingBox(); assert.ok(b.y > 40 && b.y + b.height < 844, `${slot} is in view: ${JSON.stringify(b)}`); };
  await dialog.locator('[data-slot="pr-extra"]').evaluate((b) => { const v = b.closest('[data-slot="pr-scroll"]'); v.scrollTop += b.getBoundingClientRect().top - 90; });
  assert.ok((await dialog.locator('[data-slot="dialog-title"]').boundingBox()).y < 0, 'the header is scrolled away');
  await page.evaluate(() => { const read = window.busy; window.busy = (body) => ({ ...read(body), failed: 'gh-error' }); });
  await dialog.locator('[data-slot="pr-viewed"]').getByRole('button', { name: 'Refresh' }).click(); await seen('pr-kept');
  await dialog.locator('[data-slot="pr-extra"]').click(); await seen('pr-say-error'); await shot('phone-pr-refused');
  // Refused above the tabs, on a phone and in a wider window: a line there, and the tab keeps its room.
  for (const [width, height] of [[390, 844], [760, 800]]) {
    await page.setViewportSize({ width, height });
    await dialog.getByRole('button', { name: 'Explain this PR' }).click();
    const said = dialog.locator('[data-slot="pr-say-error"]'); await said.waitFor();
    await page.waitForFunction(() => !document.querySelector('[data-slot="pr-extra"] ~ [data-slot="pr-say-error"]')); // the diff's own has gone
    const b = await said.boundingBox(), body = await dialog.getByRole('tabpanel').boundingBox(); await shot(`pr-refused-${width}`);
    assert.ok(b.height < 60, `${width} wide: the refusal is a line, not ${b.height} high`);
    assert.ok(body.height > 200, `${width} wide: the tab keeps its room: ${body.height}`);
  }
  assert.ok(await line.count()); assert.deepEqual(errors.filter((e) => !e.includes('503')), []);
});

test('/next: on a phone turned right after another tab was picked, the line in view there stays, not the tab’s top', { timeout: 60000 }, async (t) => {
  const { page, errors, pr } = await open(t);
  await busy(page);
  await page.evaluate(() => { const read = window.busy; window.busy = (body) => { const r = read(body); return { ...r, comments: [...r.comments, ...Array.from({ length: 40 }, (_, i) => ({ id: 10 + i, author: 'builder', at: '2026-12-02T12:00:00Z', body: `Note ${i}` }))] }; }; });
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open threads sidebar' }).waitFor();
  const dialog = page.locator('[data-slot="github-reference"]'), view = dialog.locator('[data-slot="pr-scroll"]'), tab = (name) => dialog.getByRole('tab', { name });
  await pr(); await tab('Diff').click(); await dialog.locator('[data-file="src/list.js"]').waitFor(); // read once, so its rows are there at the next click
  await tab('Comments').click(); await dialog.getByText('Note 39').waitFor();
  await view.evaluate((v) => { v.scrollTop = 900; }); await page.waitForTimeout(400); // the scroll rests: the place in Comments is kept
  await page.evaluate(() => { window.scrolls = 0; document.addEventListener('scroll', () => { window.scrolls++; }, true); });
  await tab('Diff').click(); await dialog.locator('[data-file="src/list.js"]').waitFor(); await page.waitForTimeout(400);
  assert.equal(await page.evaluate(() => window.scrolls), 0, 'nothing scrolled since the tab was picked');
  const under = () => page.evaluate(() => {
    const d = document.querySelector('[data-slot="github-reference"]'), edge = d.querySelector('[role="tablist"]').getBoundingClientRect().bottom;
    window.line ??= [...d.querySelectorAll('[data-line]')].find((l) => l.getBoundingClientRect().top >= edge);
    return { at: window.line.getBoundingClientRect().top - edge, line: window.line.dataset.line, there: window.line.isConnected };
  });
  const was = await under(); assert.ok(was.at < 40 && Number(was.line) > 3, 'a line in the middle of the diff is read: ' + JSON.stringify(was));
  await page.setViewportSize({ width: 844, height: 390 });
  await page.waitForFunction(() => !document.querySelector('[data-slot="github-reference"] [data-flow]')); await page.waitForTimeout(400);
  const now = await under(); assert.ok(now.there && Math.abs(now.at - was.at) <= 40, `the line went from ${JSON.stringify(was)} to ${JSON.stringify(now)}`);
  assert.deepEqual(errors, []);
});

test('/next side panel: a preview tab whose macro was deleted opens nothing and says so, and waits while the macros are read', { timeout: 60000 }, async (t) => {
  const { page, errors, panel, dark, shot } = await open(t);
  await page.addInitScript((chat) => {
    const { p9 } = window, was = p9.chat, read = new Promise((r) => { window.macrosAre = (macros) => r({ status: 200, body: { macros } }); });
    window.opened = []; window.asks = []; p9.preview = async (p) => { window.asks.push(p); if (p.url) window.opened.push(p.url); return { ok: true }; };
    p9.chat = async (action, body) => { if (action === 'macros') return read; if (action === 'events' && body.only?.includes(chat)) await window.held; return was(action, body); };
    localStorage.setItem('p9-next-tabs', JSON.stringify([[chat, { open: true, front: 'preview:m-serve', tabs: [
      { id: 'preview:m-serve', kind: 'preview', path: 'http://127.0.0.1:5173/', name: 'Serve', at: { n: 1 } },
      { id: 'preview:http://localhost:3000/', kind: 'preview', path: 'http://localhost:3000/', name: 'localhost:3000', at: { n: 2 } }] }]]));
  }, A);
  const opened = () => page.evaluate(() => window.opened), gone = panel.locator('[data-slot="side-gone"]'), tab = (name) => panel.getByRole('tab', { name });
  const again = async () => { await page.reload(); await tab('Serve').waitFor({ timeout: 15000 }); await page.waitForTimeout(500); };
  await again();
  assert.deepEqual(await opened(), [], 'nothing is opened before the macros are read'); await gone.getByText('Loading…').waitFor();
  await page.evaluate(() => window.macrosAre([]));
  await gone.getByText('This macro is gone, or has no preview address now.').waitFor(); assert.deepEqual(await opened(), []);
  for (const skin of ['dark', 'light']) { await dark(skin === 'dark'); await shot('macro-gone-' + skin); }
  // A localhost page has no macro behind it.
  await tab('localhost:3000').click(); await panel.locator('[data-slot="preview-tab"]').waitFor();
  await page.waitForFunction(() => window.opened.includes('http://localhost:3000/')); assert.ok(!(await opened()).includes('http://127.0.0.1:5173/'));
  await again();
  await page.evaluate(() => window.macrosAre([{ id: 'm-serve', rev: 'r1', name: 'Serve', kind: 'command', command: 'pnpm dev', url: 'http://127.0.0.1:5173/' }]));
  await page.waitForFunction(() => window.opened.includes('http://127.0.0.1:5173/')); assert.equal(await gone.count(), 0);
  // Reload chats empties the card until the chat is read again: the page that is open stays, not loaded again and not hidden.
  // It may be asked to move, when the line that says the chat loads takes its place.
  const drawn = panel.locator('[data-slot="preview-tab"]');
  await drawn.evaluate((e) => { e.dataset.same = '1'; window.asks = []; window.held = new Promise((r) => { window.letGo = r; }); });
  await page.getByRole('button', { name: 'Reload chats', exact: true }).click(); await page.getByText('Loading this chat…').first().waitFor();
  assert.deepEqual([await gone.count(), await drawn.getAttribute('data-same')], [0, '1'], 'the open page went while its chat was read again');
  await page.evaluate(() => window.letGo()); await page.getByText('Loading this chat…').first().waitFor({ state: 'detached' });
  assert.deepEqual([await gone.count(), await drawn.getAttribute('data-same')], [0, '1']);
  assert.deepEqual(await page.evaluate(() => window.asks.filter((p) => !p.visible || p.reload || p.url !== 'http://127.0.0.1:5173/')), []);
  assert.deepEqual(errors, []);
});

test('/next side panel: with another linked repository, a pull request tab reads its number there', { timeout: 60000 }, async (t) => {
  const { page, errors, panel, pr } = await open(t);
  await pr();
  const checks = panel.getByRole('tab', { name: /^Checks/ });
  await panel.getByText('example/shop').first().waitFor(); await checks.click();
  await page.evaluate((e) => window.relink('example/other', e), ev(8, A, 'project', { project: 'p1' }));
  await panel.getByText('example/other').first().waitFor({ timeout: 10000 });
  assert.equal(await panel.getByText('example/shop').count(), 0, 'the old repository is gone from the view');
  assert.equal(await checks.getAttribute('aria-selected'), 'false', 'what was kept was the other pull request\'s');
  assert.deepEqual(errors, []);
});

test('/next side panel: a merge refused while another tab is in front is said', { timeout: 60000 }, async (t) => {
  const { page, errors, panel, pr, file } = await open(t);
  await pr(); await panel.getByRole('button', { name: 'Merge pull request…' }).click();
  await page.waitForFunction(() => window.mergeAnswer);
  await file('notes.md'); await fileTextIs(page, 'first\nsecond\n');
  await page.evaluate(() => window.mergeAnswer({ status: 409, body: { error: 'pr-moved' } }));
  await page.locator('[data-slot="toast"]').getByText('Pull request #13: merge not confirmed').first().waitFor({ timeout: 5000 });
  assert.deepEqual(errors, []);
});

test('/next side panel: Files keeps the folder it shows and its search behind another tab', { timeout: 60000 }, async (t) => {
  const { page, errors, panel, file } = await open(t);
  const files = panel.locator('[data-slot="files-panel"]'), search = files.locator('input').first(), tried = files.locator('[data-file="lib/try.js"]');
  await page.locator('[data-reply]').first().locator('[data-path-link][data-path="src/sub"]').click(); await files.locator('[data-file="src/sub/deep.js"]').waitFor();
  assert.equal(await tried.count(), 0);
  await files.getByRole('button', { name: 'New scratch file' }).click(); await page.getByRole('menuitem', { name: 'Open scratch folder' }).click();
  await tried.waitFor();
  await search.fill('app');
  await file('notes.md'); await fileTextIs(page, 'first\nsecond\n');
  await panel.locator('[data-tab="tree"]').click(); await files.waitFor(); await page.waitForTimeout(300);
  assert.equal(await search.inputValue(), 'app', 'the search');
  await search.fill(''); await tried.waitFor({ timeout: 5000 }); // the folder, still open
  // Closed by hand, it stays closed.
  await files.locator('[data-dir="lib"]').click(); await tried.waitFor({ state: 'detached' });
  await panel.locator('[data-tab="file:notes.md"]').click(); await fileTextIs(page, 'first\nsecond\n');
  await panel.locator('[data-tab="tree"]').click(); await files.waitFor(); await page.waitForTimeout(300);
  assert.equal(await tried.count(), 0, 'the folder closed by hand');
  assert.deepEqual(errors, []);
});
