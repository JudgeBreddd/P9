// A linked machine's project page on /next while its machine is away or unlinked: what it says, keeps and refuses.
import test, { describe } from 'node:test';
import assert from 'node:assert/strict';
import { waitFor } from './next-live-shared.mjs';
import { uid, T0, world, silent, open, barnPage, BOXES, ADDS, GONE } from './next-library-shared.mjs';

// Two pages at once, each with a browser and a stand-in daemon of its own.
describe('/next Library, a machine away', { concurrency: 2 }, () => {
test("/next project page: when its machine goes away it says so once, keeps what it had and what was typed, and is off; nothing is asked of this computer; all of it works again when it is back", { timeout: 90000 }, async (t) => {
  const { page, peer, feed, at, line, button, here, lose, look, on, errors, shot } = await barnPage(t), words = at.getByRole('textbox', { name: 'Instructions' });
  await button('Edit').click(); await words.waitFor(); peer.down = true; await words.fill('Lock both doors.');
  await lose(); await shot('away-page'); await at.locator('[data-slot="project-macros"]').scrollIntoViewIfNeeded(); await shot('away-page-lists');
  assert.equal(await line.textContent(), GONE);
  assert.equal(await at.getByText(/can't be reached|Connecting to/).count(), 1, 'it is said more than once');
  assert.equal(await feed.count(), 1, 'the macros it had are gone'); assert.equal(await at.getByText('plan.txt').count(), 1);
  // A row opens to be read. The boxes stay, with the Save of the one being edited and of the sprint settings: it says why it can't.
  assert.deepEqual((await on()).filter((x) => !['Done', 'Save', ...BOXES].includes(x) && !/^(Feed|Barn digest|Paint it red)/.test(x)), [], 'these can still be pressed');
  assert.equal(await at.getByRole('button', { name: 'Browse…' }).count(), 0); assert.equal(await at.getByText(/None yet|No chats yet|Nothing scheduled/).count(), 0, 'a list says it is empty');
  assert.equal(await words.inputValue(), 'Lock both doors.');
  peer.macros[uid(50)][0].name = 'Feed the hens'; peer.down = false; await look();
  for (let s = 0; s < 40 && !(await feed.filter({ hasText: 'Feed the hens' }).count()); s++) await silent(page, 1);
  assert.equal(await feed.filter({ hasText: 'Feed the hens' }).count(), 1, 'the lists are not read again'); await silent(page, 2);
  assert.equal(await line.count(), 0, 'it still says it');
  for (const name of ADDS) assert.equal(await button(name).isDisabled(), false, name + ' is still off');
  assert.equal(await words.inputValue(), 'Lock both doors.'); await button('Save').first().click();
  await waitFor(() => peer.projects[0].instructions === 'Lock both doors.', 'the words reach Rig');
  assert.deepEqual(here(), [], 'this computer was asked about it');
  assert.deepEqual(errors, []);
});

test("/next project page: a linked machine's project offers no folder picker, since it would show this computer's folders, and says where to choose one; one of this computer still does", { timeout: 90000 }, async (t) => {
  const { page, peer, w, at, button, here, shot, errors } = await barnPage(t), there = at.getByText("To choose a folder, open this project in P9 on Rig. Its folders can't be shown here.", { exact: true });
  await button('Unlink').waitFor(); assert.equal(await button('Unlink').isDisabled(), false, 'taking the checkout away needs no picker');
  assert.equal(await at.getByRole('button', { name: /checkout…$|Browse…|Locate…/ }).count(), 0); assert.equal(await there.count(), 1); await there.scrollIntoViewIfNeeded(); await shot('far-checkout');
  // Its folder is gone on Rig.
  Object.assign(peer.projects[0], { found: false, github: null, work: { kind: 'folder', folder: 'barn' } }); w.projects[0].work = { kind: 'folder', folder: 'garden' }; w.projects[0].found = false;
  const open = async (name) => { await page.keyboard.press('Escape'); await page.getByRole('button', { name: 'Library', exact: true }).first().click(); await page.getByRole('button', { name: 'Open page: ' + name, exact: true }).click(); await at.getByText('Folder not found').waitFor(); };
  await open('Barn'); assert.equal(await at.getByRole('button', { name: /checkout…$|Locate…/ }).count(), 0); assert.equal(await there.count(), 1, 'said once'); await shot('far-folder');
  await open('Garden'); await button('Locate…').waitFor(); await button('Link GitHub checkout…').waitFor(); assert.equal(await at.getByText(/open this project in P9 on/).count(), 0);
  assert.deepEqual(here(), []); assert.deepEqual(errors, []);
});

test("/next: with a linked machine's chat open, the Workspace card and New project open no picker of this computer's folders, and say where to choose one; with one of this computer they do", { timeout: 90000 }, async (t) => {
  const far = { id: uid(60), provider: 'claude', title: 'Count the hens', folder: '/w', project: null, created: T0, used: T0, state: 'idle' }, set = { ...far, id: uid(62), title: 'Paint the barn', repo: 'barn' }, own = { ...far, id: uid(61), title: 'Mend the gate' };
  const w = world(); w.chats.push(own); const { page, errors, shot } = await open(t, { w, peer: { ...world(), id: 'rig', name: 'Rig', chats: [far, set] } });
  await page.evaluate(() => { window.p9.mission = async () => ({ status: 200, body: { folders: [] } }); }); // this computer's folders, for its picker
  const walk = page.locator('[data-slot="remote-folders"]'), dialog = page.locator('[data-slot="new-project"]');
  // A closing menu is still on the page and shows the next chat's words. Opened again before it is gone, it is read in place of the
  // new one, and an Escape then comes before the new one opens, which stays open over the page.
  const menu = page.locator('[data-slot="card-sections-menu"]'), shut = async () => { await page.keyboard.press('Escape'); await menu.waitFor({ state: 'detached' }); };
  const card = async (title) => { assert.equal(await menu.count(), 0, 'the last menu is still closing'); await page.locator('[data-slot="sidebar-thread"]', { hasText: title }).first().click(); await page.getByRole('button', { name: 'Show in this card' }).click(); return page.getByRole('menuitem', { name: /git repository/i }).first(); };
  const make = async () => { await shut(); await page.locator('[data-slot="project-switcher-trigger"]').click(); await page.locator('[data-slot="project-switcher-popover"]').getByText(/^(New|Add) project/).click(); await dialog.waitFor(); };
  const item = await card('Count the hens'); assert.equal(await item.getAttribute('aria-disabled'), 'true', 'no picker for Rig');
  assert.equal(await item.textContent(), 'Different git repository folder: choose it in P9 on Rig.'); await shot('far-card');
  await shut(); const other = await card('Paint the barn'); assert.deepEqual([await other.textContent(), await other.getAttribute('aria-disabled')], ['Git repository: barn. Change it in P9 on Rig.', 'true']);
  await make(); assert.equal(await dialog.getByRole('radio', { name: 'In a folder I already have' }).count(), 0);
  await dialog.getByRole('radio', { name: 'In a new folder somewhere else' }).click(); assert.equal(await dialog.getByRole('button', { name: /Browse…|Change parent…/ }).count(), 0);
  await dialog.getByText("The project is made on Rig, where the open chat is. To choose a folder, make it in P9 on Rig. Its folders can't be shown here.", { exact: true }).waitFor(); await dialog.getByText('P9 makes the folder in the workspace on Rig.', { exact: true }).waitFor(); await shot('far-new-project');
  await dialog.getByRole('button', { name: 'Cancel' }).click();
  await (await card('Mend the gate')).click(); await walk.waitFor(); await page.keyboard.press('Escape'); await walk.waitFor({ state: 'detached' });
  await make(); await dialog.getByRole('radio', { name: 'In a folder I already have' }).click(); await dialog.getByRole('button', { name: 'Browse…' }).click(); await walk.waitFor();
  await walk.getByRole('button', { name: 'Cancel' }).click(); await dialog.getByRole('radio', { name: 'In a new folder somewhere else' }).click(); await dialog.getByRole('button', { name: 'Change parent…' }).click(); await walk.waitFor();
  assert.deepEqual(errors, []);
});

for (const [what, place, pick] of [['folder', 'In a folder I already have', 'Browse…'], ['parent', 'In a new folder somewhere else', 'Change parent…']]) test(`/next New project: a ${what} picked for this computer is not sent to a linked machine whose chat is opened behind the window`, { timeout: 90000 }, async (t) => {
  const far = { id: uid(60), provider: 'claude', title: 'Count the hens', folder: '/w', project: null, created: T0, used: T0, state: 'idle' }, own = { ...far, id: uid(61), title: 'Mend the gate' };
  const w = world(); w.chats.push(own); const peer = { ...world(), id: 'rig', name: 'Rig', chats: [far] }, { page, errors } = await open(t, { w, peer });
  await page.evaluate(() => { window.p9.mission = async () => ({ status: 200, body: { workspace: '/w', path: '/w/orchard', parent: '/w', dirs: [] } }); });
  const dialog = page.locator('[data-slot="new-project"]'), walk = page.locator('[data-slot="remote-folders"]');
  for (const title of ['Count the hens', 'Mend the gate']) { const row = page.locator('[data-slot="sidebar-thread"]', { hasText: title }).first(); await row.click(); await page.waitForTimeout(300); }
  await page.locator('[data-slot="project-switcher-trigger"]').click(); await page.locator('[data-slot="project-switcher-popover"]').getByText(/^(New|Add) project/).click(); await dialog.waitFor();
  await dialog.getByRole('textbox', { name: 'Name' }).fill('Plum jam'); await dialog.getByRole('radio', { name: place }).click(); await dialog.getByRole('button', { name: pick }).click();
  await walk.getByRole('button', { name: 'Select', exact: true }).click(); await walk.waitFor({ state: 'detached' }); await dialog.getByText(/orchard/).waitFor();
  await page.keyboard.press('Control+Tab'); await dialog.getByText(/^The project is made on Rig,/).waitFor();
  assert.equal(await dialog.getByText(/orchard/).count(), 0, 'the folder is no longer shown'); assert.equal(await dialog.getByRole('radio', { checked: true }).getAttribute('aria-label'), what === 'folder' ? 'In P9' : place);
  await dialog.getByRole('button', { name: 'Create project' }).click(); const made = (x) => x.asked.filter(([m, at]) => m === 'POST' && at === '/projects').map(([, , b]) => b.work);
  await waitFor(() => made(peer).length, 'the project is made on Rig');
  assert.deepEqual([made(peer), made(w)], [[what === 'folder' ? { kind: 'p9' } : { kind: 'new', parent: '', name: 'plum-jam' }], []]); assert.deepEqual(errors, []);
});

test("/next project page: when its machine is unlinked its rows go, it is off, and nothing about it is asked of this computer or sent there", { timeout: 90000 }, async (t) => {
  const { feed, line, here, unlink, on, errors, shot } = await barnPage(t);
  await unlink(); await feed.waitFor({ state: 'detached' }); await shot('unlinked-page');
  assert.equal(await line.textContent(), 'The machine this project is on is no longer linked. What was last read stays here. Nothing can be saved until its machine is back.');
  assert.deepEqual((await on()).filter((x) => !['Done', 'Save', ...BOXES].includes(x)), [], 'these can still be pressed');
  assert.deepEqual(here(), [], 'this computer was asked about it');
  assert.deepEqual(errors, []);
});

for (const how of ['silent', 'unlinked']) test(`/next project page: opened again while its machine is ${how} it says that, not that the project was deleted`, { timeout: 90000 }, async (t) => {
  const { page, lib, opener, peer, at, line, feed, here, lose, unlink, look, errors, shot } = await barnPage(t);
  await (how === 'silent' ? lose() : unlink());
  await opener.click(); await lib.getByRole('button', { name: 'Done' }).click(); await line.waitFor(); await silent(page, 2); await shot('again-' + how);
  assert.equal(await line.textContent(), how === 'silent' ? "Rig can't be reached." : 'The machine this project is on is no longer linked.');
  assert.equal(await at.getByText(/deleted|not found|Could not read/i).count(), 0);
  if (how === 'silent') { peer.down = false; await look(); for (let s = 0; s < 40 && !(await feed.count()); s++) await silent(page, 1); await feed.waitFor(); assert.equal(await line.count(), 0); }
  assert.deepEqual(here(), [], 'this computer was asked about it');
  assert.deepEqual(errors, []);
});

// Each window a project's page opens, opened before its machine goes away and used after. kept: where its words still are.
const by = (page, name) => page.getByRole('dialog').getByRole('button', { name, exact: true });
const WINDOWS = {
  'New job': { open: 'New job', type: (page) => page.locator('[data-slot="jobs"] textarea[name="text"]').fill('Count the eggs'), go: (page) => by(page, 'Add').click(), kept: ['[data-slot="jobs"] textarea[name="text"]', 'Count the eggs'], says: /^Not saved: this project's machine is away\./ },
  'Edit job': { open: 'Edit: Barn digest', type: (page) => page.locator('[data-slot="jobs"] textarea[name="text"]').fill('Count the eggs'), go: (page) => by(page, 'Save').click(), kept: ['[data-slot="jobs"] textarea[name="text"]', 'Count the eggs'], says: /^Not saved: this project's machine is away\./ },
  'Edit macro': { open: 'Edit: Feed', type: (page) => page.locator('input[name="name"]').fill('Feed two'), go: (page) => by(page, 'Save').click(), kept: ['input[name="name"]', 'Feed two'], says: /Rig can't be reached\.$/ },
  'Run macro in a new chat': { open: 'Run: Feed', go: (page) => by(page, 'New chat').click(), says: /^No chat was started\. Rig can't be reached\.$/ },
  'Send idea to a new chat': { open: 'Send to chat: Paint it red', go: (page) => page.getByRole('dialog').getByRole('button', { name: /^New chat/ }).click(), says: /^No chat was started\. Rig can't be reached\.$/ },
  'Add idea': { open: 'Add idea', type: (page) => page.getByRole('dialog').getByRole('textbox').first().fill('Sell the eggs'), go: async (page) => { assert.equal(await page.getByRole('dialog').getByRole('button', { name: 'Project of this idea' }).textContent(), 'Barn'); await by(page, 'Save').click(); }, kept: ['[role="dialog"] textarea', 'Sell the eggs'], says: /^Not saved: / },
  'New sprint': { open: 'New sprint', type: (page) => page.getByRole('textbox', { name: 'Sprint title' }).fill('Two'), go: (page) => by(page, 'Make it').click(), kept: ['[aria-label="Sprint title"]', 'Two'], says: /^Rig can't be reached\.$/ },
  'Delete project': { open: 'Delete project…', go: (page) => by(page, 'Delete project').click(), kept: ['[role="dialog"] [role="alert"]', null], says: /^Not deleted: Rig can't be reached\.$/ },
};
for (const [name, x] of Object.entries(WINDOWS)) test(`/next project page: a window opened before its machine went away sends nothing to this computer, says why and keeps its words: ${name}`, { timeout: 90000 }, async (t) => {
  const { page, button, here, lose, errors, shot } = await barnPage(t);
  await button(x.open).click(); await page.getByRole('dialog').first().waitFor(); await x.type?.(page);
  await lose(); await x.go(page); await page.getByText(x.says).first().waitFor();
  if (x.kept?.[1]) assert.equal(await page.locator(x.kept[0]).inputValue(), x.kept[1]); else if (x.kept) assert.equal(await page.locator(x.kept[0]).textContent(), "Not deleted: Rig can't be reached.", 'the window closed, or does not say it');
  await shot('window-' + name.replace(/ /g, '-'));
  await silent(page, 3); assert.deepEqual(here(), [], 'this computer was asked');
  assert.deepEqual(errors, []);
});

// Typing goes on through a silence of the project's own P9, however long: no box goes off, and what is not saved says so.
// The first letters come before it, the next in it, the last after it (45 s: in it still, and saved once it is back).
for (const phone of [false, true]) for (const secs of [1, 6, 45]) test(`/next project page: each box keeps the cursor and every letter through a silence of ${secs} s, by ${phone ? 'touch' : 'mouse'}`, { timeout: 120000 }, async (t) => {
  const w = world(), clock = secs === 45; Object.assign(w.projects[0], { about: 'Beds', instructions: 'Water early.', github: { repo: 'x/y', folder: '/w/garden' }, needsLabel: 'mine' });
  const { page, press, opener, errors, shot } = await open(t, { w, phone, clock }), at = page.locator('[data-slot="project-page"]'), wait = (s) => (clock ? silent(page, s) : page.waitForTimeout(s * 1000));
  await press(opener); await press(page.getByRole('button', { name: 'Open page: Garden', exact: true })); await at.locator('[data-slot="project-macros"]').waitFor();
  // The four lists are left out: their buttons go off in a short silence too, and each list says Connecting to….
  const off = () => at.locator('button, input, textarea').evaluateAll((all) => all.filter((x) => x.matches(':disabled') && !x.closest('[data-slot="project-items"]')).filter((x) => x.textContent.trim() !== 'Add skill').map((x) => x.getAttribute('aria-label') || x.textContent.trim()));
  assert.deepEqual(await off(), [], 'a page whose machine answers has something off');
  for (const [name, key] of [['Project name', 'name'], ['What it is about', 'about'], ['Label for Needs me', 'needsLabel'], ['Instructions', 'instructions']]) {
    if (key === 'instructions') await press(at.getByRole('button', { name: 'Edit', exact: true }).first());
    const box = at.getByRole('textbox', { name, exact: true }), was = w.projects[0][key]; await press(box); await page.keyboard.press('End');
    const type = async (text) => { for (const c of text) { await page.keyboard.type(c); await page.waitForTimeout(20); assert.equal(await page.evaluate(() => document.activeElement?.getAttribute('aria-label')), name, name + ': the cursor left the box'); } };
    await type(' one two'); w.down = true; w.tell?.(); await type(' three'); // the open poll ends, and the next is not answered
    await wait(secs / 2); await type(' four'); await wait(secs / 2 + (clock ? 6 : 0));
    if (!clock) { assert.equal(await at.locator('[data-slot="project-away"]').count(), 0, 'a short silence is said at the top'); w.down = false; }
    await type(' five'); assert.equal(await box.inputValue(), was + ' one two three four five', name);
    if (clock) {
      // A phone cannot tell its P9 from its own network, so it only says Reconnecting, and a press is refused in words.
      assert.equal(await at.locator('[data-slot="project-away"]').count(), phone ? 0 : 1); assert.equal((await off()).includes('New chat'), !phone, 'the actions');
      if (key === 'instructions') await press(at.getByRole('button', { name: 'Save', exact: true }).first()); else await box.press('Enter');
      await silent(page, 3); await at.getByText(/^Not saved: /).first().waitFor(); assert.equal(await box.inputValue(), was + ' one two three four five', name + ': the words stay');
      if (key === 'name') await shot('typed-while-away');
      w.down = false; await page.evaluate(() => document.dispatchEvent(new Event('visibilitychange'))); for (let s = 0; s < 40 && await at.locator('[data-slot="project-away"]').count(); s++) await silent(page, 1);
      assert.equal(await box.inputValue(), was + ' one two three four five', name + ': the words went when it came back');
    }
    if (key === 'instructions') await press(at.getByRole('button', { name: 'Save', exact: true }).first()); else { await press(box); await box.press('Enter'); }
    for (let s = 0; s < 40 && w.projects[0][key] !== was + ' one two three four five'; s++) await wait(clock ? 1 : 0.25);
    assert.equal(w.projects[0][key], was + ' one two three four five', name + ': saved');
  }
  assert.deepEqual(errors, []);
});

test("/next project page: long instructions unfold while its machine is away, and a skill's path typed there is refused and stays", { timeout: 90000 }, async (t) => {
  const { at, opener, peer, page, lose, errors } = await barnPage(t); peer.projects[0].instructions = 'a\nb\nc\nd\ne\nf';
  await at.getByRole('button', { name: 'Done', exact: true }).click(); await opener.click(); await page.getByRole('button', { name: 'Open page: Barn', exact: true }).click(); await at.getByRole('button', { name: 'Show 3 more lines' }).waitFor();
  await lose(); await at.getByRole('button', { name: 'Show 3 more lines' }).click(); await at.getByText(/a\s+b\s+c\s+d\s+e\s+f/).waitFor();
  const path = at.getByRole('textbox', { name: 'Skill folder' }); await path.fill('/w/coop'); await path.press('Enter'); await at.getByText("Not added: Rig can't be reached.", { exact: true }).waitFor(); assert.equal(await path.inputValue(), '/w/coop');
  assert.deepEqual(errors, []);
});
});
