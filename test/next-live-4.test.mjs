// The fourth part of next-live.test.mjs: next-live-3.test.mjs alone decided when a whole CI run could end.
// Same fixtures and bridge, from next-live-shared.mjs.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { createLiveStore, ago } from '../apps/web/src/next/live-store.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { CATALOG } from '../apps/server/agents.mjs';
import { modes } from '../apps/web/src/helpers.mjs';
import { A, B, C, HISTORY, LIST, T0, CLICK_CODE, NOT_LOADED, bridge, chunk, ev, fadesWhole, jump, mine, openDist, opened, putAway, root, sends, until, waitFor } from './next-live-shared.mjs';
import { fileReadOnly, fileText, fileTextIs, fillFile } from './file-text.mjs';

test('/next: Settings → General controls Agent lock, File protection and Keep asking independently', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let lock = false, prot = true, keepAsking = false;
    const agents = [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }, { name: 'Wide open', tier: 4 }] }];
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      openLink: async () => ({ opened: true }),
      mission: async () => new Promise(() => {}),
      // A write answers the setting as it now is, with its rev; window.refuse makes File protection refuse.
      fileProtection: async (...a) => {
        if (!a.length) return { status: 200, body: { on: prot } };
        window.calls.push(['protect', ...a]);
        if (window.refuse) return { status: 403, body: { error: 'refused' } };
        prot = a[0]; return { status: 200, body: { on: prot, rev: 'p' + window.calls.length } };
      },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'chatSafety') {
          if (typeof body.keepAsking === 'boolean') {
            window.calls.push(['keepAsking', body.keepAsking]);
            keepAsking = body.keepAsking;
          }
          return { status: 200, body: { keepAsking, notice: false } };
        }
        if (action === 'lock') return { status: 200, body: { on: lock } };
        if (action === 'setLock') { window.calls.push(['lock', body]); lock = body.on; return { status: 200, body: { on: lock, rev: 'l' + window.calls.length } }; }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  const win = page.locator('[data-slot="settings-security"]');
  await win.waitFor({ timeout: 15000 });
  const box = name => win.getByRole('checkbox', { name, exact: true });
  const state = name => page.evaluate(n => { const b = document.querySelector(`[data-slot="settings-security"] [role="checkbox"][aria-label="${n}"]`);
    return b && (b.hasAttribute('data-disabled') ? 'off-limits' : b.getAttribute('aria-checked')); }, name);
  const settled = (name, want) => page.waitForFunction(([n, w]) => { const b = document.querySelector(`[data-slot="settings-security"] [role="checkbox"][aria-label="${n}"]`);
    return b && !b.hasAttribute('data-disabled') && b.getAttribute('aria-checked') === w; }, [name, want]);
  const [LOCK, PROT, WARN, LINKS, KEEP] = ['Agent lock', 'File protection', 'Warn before Full access and Bypass permissions', 'Ask before opening agent links', 'Keep asking'];
  // Read the daemon's settings and the device's existing warning preferences.
  await settled(LOCK, 'false'); await settled(PROT, 'true'); await settled(LINKS, 'true');
  await settled(WARN, 'true'); await settled(KEEP, 'false');
  assert.equal(await box('Unrestricted mode').count(), 0);
  if (!process.env.GITHUB_ACTIONS) { await win.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); console.log('P9_SHOT security ' + (await page.screenshot()).toString('base64')); }
  // One switch: the lock goes to the daemon and shows its answer.
  await box(LOCK).click();
  await settled(LOCK, 'true');
  await box(LOCK).click();
  await settled(LOCK, 'false');
  // Keep asking changes the daemon's P9 approvals without changing defaults or other safety settings.
  await box(KEEP).click();
  await settled(KEEP, 'true');
  assert.deepEqual([await state(PROT), await state(WARN), await state(LINKS), await state(LOCK)], ['true', 'true', 'true', 'false']);
  await box(LINKS).click();
  await settled(LINKS, 'false');
  await box(KEEP).click();
  await settled(KEEP, 'false');
  assert.deepEqual([await state(PROT), await state(WARN), await state(LINKS), await state(LOCK)], ['true', 'true', 'false', 'false']);
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-mode-default:claude')), null);
  // File protection remains a separate daemon setting. A refused write keeps its previous value.
  await box(PROT).click();
  await settled(PROT, 'false');
  await win.getByText('Off: the editor, here and on your phone, can open and change any file, including secrets and .git.').waitFor();
  await box(PROT).click();
  await settled(PROT, 'true');
  await page.evaluate(() => { window.refuse = true; });
  await box(PROT).click();
  await page.waitForFunction(() => window.calls.filter(c => c[0] === 'protect').length === 3);
  await settled(PROT, 'true');
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ['lock', { on: true }], ['lock', { on: false }], ['keepAsking', true], ['keepAsking', false],
    ['protect', false], ['protect', true], ['protect', false],
  ]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Git sets who writes a commit message and how, through the daemon', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let set = { provider: null, model: null, effort: null, style: '' };
    const agents = [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }, { id: 'codex', name: 'Codex', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }];
    const lists = { claude: { state: 'ok', at: 1, model: { current: 'deep', options: [{ value: 'deep', name: 'Deep' }, { value: 'quick', name: 'Quick' }] },
      pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', options: [{ value: 'high', name: 'High' }, { value: 'low', name: 'Low' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents } };
        if (action === 'profiles') return { status: 200, body: { profiles: [{ id: 'cloud', name: 'Cloud', models: ['m1', 'm2'] }] } };
        if (action === 'gitWriter') {
          if (!Object.keys(body).length) return { status: 200, body: set };
          window.calls.push(body);
          if (window.refuse) return { status: 400, body: { error: 'request-refused' } };
          const kept = set = { ...set, ...body };
          if (window.hold) await window.hold;
          return { status: 200, body: kept };
        }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Git', exact: true }).click();
  const g = page.locator('[data-slot="settings-git"]');
  await g.waitFor({ timeout: 15000 });
  const pick = name => g.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, w]) => { const b = document.querySelector(`[data-slot="settings-git"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === w; }, [name, want]);
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allTextContents(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }); return all; };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // Read from the daemon: the chat's own agent, no model or effort to pick.
  await settled('Git writer agent', '');
  await g.getByText('The chat\'s own agent: the agent, model and effort the chat is on.').waitFor();
  assert.deepEqual(await options('Git writer agent'), ['The chat\'s own agent', 'Claude', 'Codex', 'Cloud']);
  assert.equal(await pick('Git writer model').count(), 0, 'no model until a provider is picked');
  // A provider: its models and efforts as its chats reported them, none set; the note names it.
  await choose('Git writer agent', 'Claude'); await settled('Git writer model', '');
  await g.getByText('Claude, for every chat\'s Write it.').waitFor();
  assert.deepEqual(await options('Git writer model'), ['Not set', 'Deep', 'Quick']);
  assert.deepEqual(await options('Git writer effort'), ['Not set', 'High', 'Low']);
  await choose('Git writer model', 'Quick'); await settled('Git writer model', 'quick');
  await choose('Git writer effort', 'Low'); await settled('Git writer effort', 'low');
  // A profile starts on its first model; Codex has reported none, so it says to start a Codex chat first.
  await choose('Git writer agent', 'Cloud'); await settled('Git writer model', 'm1');
  await choose('Git writer agent', 'Codex'); await settled('Git writer agent', 'codex');
  await g.getByText('Start one Codex chat first: its models and efforts are listed here after that.').waitFor();
  // The style is saved on leaving the box.
  const box = g.getByRole('textbox', { name: 'How to write it' });
  await box.fill('Conventional commits'); await box.blur();
  await page.waitForFunction(() => window.calls.length === 6);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT settings-git ' + (await page.screenshot()).toString('base64')); }
  // A refusal keeps what P9 has, keeps the words typed and says so; back to the chat's own agent clears model and effort.
  await page.evaluate(() => { window.refuse = true; });
  await box.fill('Something else'); await box.blur();
  await g.getByText('Not saved: P9 did not take it. Try again in a moment.').waitFor();
  assert.equal(await box.inputValue(), 'Something else');
  await page.evaluate(() => { window.refuse = false; });
  await choose('Git writer agent', 'The chat\'s own agent'); await settled('Git writer agent', '');
  assert.equal(await g.getByText('Not saved: P9 did not take it. Try again in a moment.').count(), 0);
  // Words typed while a save's answer is out stay when it lands, and leaving the box saves them.
  await page.evaluate(() => { window.hold = new Promise((r) => { window.letGo = r; }); });
  await box.fill('First'); await box.blur();
  await page.waitForFunction(() => window.calls.length === 9);
  await box.focus(); await page.keyboard.press('End'); await page.keyboard.type(' and more');
  await page.evaluate(() => { window.hold = null; window.letGo(); });
  await settled('Git writer agent', ''); // the answer is in: the picks are open again
  assert.equal(await box.inputValue(), 'First and more');
  assert.ok(await box.evaluate((b) => b === document.activeElement), 'the box was not drawn anew');
  await box.blur();
  await page.waitForFunction(() => window.calls.length === 10);
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { provider: 'claude', model: null, effort: null },
    { provider: 'claude', model: 'quick', effort: null },
    { provider: 'claude', model: 'quick', effort: 'low' },
    { provider: 'profile:cloud', model: 'm1', effort: null },
    { provider: 'codex', model: null, effort: null },
    { style: 'Conventional commits' },
    { style: 'Something else' },
    { provider: null, model: null, effort: null },
    { style: 'First' },
    { style: 'First and more' },
  ], 'each save names only what it changes');
  assert.deepEqual(errors, []);
});

// The old screen's Remote group (settings-view.mjs serverRow, openOnRow) on /next's Remote Connect page.
test('/next: Settings → Remote Connect lists the remotes with Connect, Remove, the keep pick and Offer a P9 key again; Add remote, Open P9 on and Use this computer', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const errors = [];
  // host: the remote this window works on (null: this computer), as main's p9:server answers with no args.
  const open = async host => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(host => {
      window.calls = []; window.refuse = false;
      let info = { host, last: 'box', connected: true, error: null, hosts: ['devbox'], remotes: ['box'], keep: { box: true }, noKey: ['box'], openOn: null };
      const keep = (name, answer) => async (...a) => { window.calls.push([name, ...a]); return answer(...a); };
      window.p9 = {
        version: '0.1.9',
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
        setSettings: async s => s,
        xferPlan: async () => ({}),
        server: keep('server', (...a) => a.length ? { ok: true } : info),
        remotes: keep('remotes', (action, h) => {
          if (window.refuse) throw new Error('refused');
          if (action === 'open-on') { info = { ...info, openOn: h }; return { remotes: info.remotes, openOn: h }; }
          info = { ...info, remotes: action === 'add' ? [...info.remotes, h] : info.remotes.filter(x => x !== h) };
          return { remotes: info.remotes };
        }),
        remoteKeepSetting: keep('remoteKeepSetting', (h, c) => { const k = { ...info.keep }; if (c === null) delete k[h]; else k[h] = c; info = { ...info, keep: k }; return { keep: k }; }),
        sshKeySetting: keep('sshKeySetting', h => { info = { ...info, noKey: info.noKey.filter(x => x !== h) }; return { noKey: info.noKey }; }),
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [] } };
          if (action === 'profiles') return { status: 200, body: { profiles: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
    }, host);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
    const g = page.locator('[data-slot="settings-remote"]');
    await g.waitFor({ timeout: 15000 });
    return { page, g };
  };
  const { page, g } = await open(null);
  const calls = () => page.evaluate(() => window.calls.filter(c => !(c[0] === 'server' && c.length === 1)));
  const settled = (name, want) => page.waitForFunction(([n, w]) => document.querySelector(`[data-slot="settings-remote"] button[aria-label="${n}"]`)?.dataset.value === w, [name, want]);
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await g.getByRole('button', { name, exact: true }).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // On this computer: the added remote first, then ~/.ssh/config's; only the added one can be removed; no Use this computer.
  await g.getByText('This window works on this computer. Connect to a remote to work on its P9 over ssh.').waitFor();
  await g.getByText('Added here', { exact: true }).waitFor(); await g.getByText('From ~/.ssh/config', { exact: true }).waitFor();
  assert.equal(await g.getByRole('button', { name: 'Remove box' }).count(), 1);
  assert.equal(await g.getByRole('button', { name: 'Remove devbox' }).count(), 0);
  assert.equal(await g.getByRole('button', { name: 'Use this computer' }).count(), 0);
  await page.locator('[data-slot="settings-send-files"]').waitFor(); // Send files stays below it
  // The keep pick: what P9 on the remote does when you disconnect.
  await settled('P9 on box when you disconnect', 'keep');
  await choose('P9 on box when you disconnect', 'Temporary'); await settled('P9 on box when you disconnect', 'stop');
  await choose('P9 on box when you disconnect', 'Ask'); await settled('P9 on box when you disconnect', '');
  // Offer a P9 key again, only for a remote that said Don't ask again; it goes once main takes it.
  await g.getByRole('button', { name: 'Offer a P9 key again' }).click();
  await g.getByRole('button', { name: 'Offer a P9 key again' }).waitFor({ state: 'detached' });
  await g.getByText('P9 offers its key at your next password login', { exact: false }).waitFor();
  // Open P9 on: where it was last until picked; a refusal says so and keeps what main has.
  await settled('Open P9 on', 'last');
  await choose('Open P9 on', 'box'); await settled('Open P9 on', 'box');
  await page.evaluate(() => { window.refuse = true; });
  await choose('Open P9 on', 'This computer');
  await g.getByRole('alert').filter({ hasText: 'Not saved. P9 will open where it did before.' }).waitFor();
  await settled('Open P9 on', 'box');
  await page.evaluate(() => { window.refuse = false; });
  // Add remote: the old screen's rule first (nothing sent), then a good name is added and the box empties.
  const name = g.getByLabel('Remote to add');
  await name.fill('bad name!'); await g.getByRole('button', { name: 'Add remote' }).click();
  await g.getByRole('alert').filter({ hasText: 'A remote is a Host name from ~/.ssh/config or user@address' }).waitFor();
  await name.fill('  me@10.0.0.2 '); await g.getByRole('button', { name: 'Add remote' }).click();
  await g.getByRole('button', { name: 'Remove me@10.0.0.2' }).waitFor();
  assert.equal(await name.inputValue(), '');
  assert.equal(await g.getByRole('alert').count(), 0, 'a save clears the last refusal');
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); console.log('P9_SHOT settings-remote ' + (await page.screenshot()).toString('base64')); }
  await g.getByRole('button', { name: 'Remove box' }).click();
  await g.getByText('Added here', { exact: true }).waitFor(); // only me@10.0.0.2 is still added here
  await g.getByRole('button', { name: 'Remove box' }).waitFor({ state: 'detached' });
  await g.getByRole('button', { name: 'Connect to devbox' }).click();
  assert.deepEqual(await calls(), [
    ['remoteKeepSetting', 'box', false], ['remoteKeepSetting', 'box', null], ['sshKeySetting', 'box'], ['remotes', 'open-on', 'box'], ['remotes', 'open-on', ''],
    ['remotes', 'add', 'me@10.0.0.2'], ['remotes', 'remove', 'box'], ['server', 'devbox'],
  ]);
  // On a remote: that row says Connected instead of Connect, it cannot be removed, and Use this computer goes back.
  const on = await open('box');
  await on.g.getByText('This window works on box. Chats there keep running when you switch or quit.').waitFor();
  await on.g.getByText('Connected', { exact: true }).waitFor();
  assert.equal(await on.g.getByRole('button', { name: 'Connect to box' }).count(), 0);
  assert.equal(await on.g.getByRole('button', { name: 'Remove box' }).count(), 0);
  await on.g.getByRole('button', { name: 'Use this computer' }).click();
  assert.deepEqual(await on.page.evaluate(() => window.calls.at(-1)), ['server', null]);
  assert.deepEqual(errors, []);
});

// The Workspace card's machine line: this computer by its hostname (main's p9:server self), a remote by its host, each by
// the name chosen in Settings → Remote Connect; a click opens the old screen's server menu (controller.mjs renderServerMenu).
test('/next: the Workspace card names the machine from its hostname, a name set in Remote Connect shows after a reload, and the line opens the server menu, solid and inside the card', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const errors = [];
  // host: the remote this window works on (null: this computer). The names live in localStorage, as main keeps them over a reload.
  const open = async (host, context) => {
    const page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(host => {
      window.calls = [];
      const names = () => JSON.parse(localStorage.getItem('test-names') || '{}');
      const keep = (name, answer) => async (...a) => { window.calls.push([name, ...a]); return answer(...a); };
      window.up = !host; // the remote's connection: still connecting when the page first reads it
      window.p9 = {
        version: '0.1.9',
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
        setSettings: async s => s,
        server: keep('server', (...a) => a.length ? { ok: true } : { host, last: null, connected: window.up, error: null, hosts: ['devbox', 'constructor'], remotes: ['box'], keep: {}, noKey: [], openOn: null, self: 'stub-host', names: names() }),
        serverOff: keep('serverOff', () => ({ ok: true })),
        // A saved remote is asked whether P9 runs there; the one in use, whether this window reaches it (a slim Temporary P9).
        remoteState: h => new Promise(r => setTimeout(r, 400, h === 'box' ? 'no-p9' : 'unreachable')),
        ...(host && { getStatus: async () => ({ status: 'ok', mode: 'server', host, slim: true }) }),
        remotes: keep('remotes', (action, h, v) => {
          if (action !== 'name') return { remotes: ['box'] };
          const n = names(); if (v) n[h] = v; else delete n[h];
          localStorage.setItem('test-names', JSON.stringify(n));
          return { names: n };
        }),
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [] } };
          if (action === 'profiles') return { status: 200, body: { profiles: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
    }, host);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    return page;
  };
  const line = page => page.locator('[data-slot="workspace-panel"] [data-slot="workspace-server"]');
  const shot = async (page, name) => { if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); } };
  // This computer, by the hostname main reads from the system; never the sample store's label.
  const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
  let page = await open(null, context);
  await line(page).filter({ hasText: 'This computer (stub-host)' }).waitFor({ timeout: 15000 });
  assert.equal(await page.getByText('home-server').count(), 0);
  // The line opens the server menu: this computer in use, the remotes to connect to, Add a machine; no Disconnect here.
  await line(page).click();
  const menu = page.getByRole('menu');
  await menu.getByRole('menuitem', { name: 'This computer (stub-host)' }).waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished)));
  await shot(page, 'server-menu-local');
  // Solid, so the card's buttons do not show through it, and inside the window and the card at the right edge.
  const box = await page.locator('[data-slot="dropdown-menu-content"]').evaluate((el) => {
    const bg = getComputedStyle(el).backgroundColor, r = el.getBoundingClientRect();
    const alpha = /\/\s*([\d.]+)%?\s*\)$/.exec(bg)?.[1] ?? /^rgba\(.*,\s*([\d.]+)\)$/.exec(bg)?.[1] ?? '1';
    return { bg, alpha: Number(alpha), right: r.right, width: innerWidth, card: document.querySelector('[data-slot="workspace-panel"]').getBoundingClientRect().right };
  });
  assert.equal(box.alpha, 1, 'menu background ' + box.bg);
  assert.ok(box.right <= box.width && box.right <= box.card, JSON.stringify(box));
  // Each saved or last-used machine is checked as the menu opens (the old menu's dots); the others are not asked about.
  await menu.getByRole('menuitem', { name: /^box\s*P9 not running$/ }).waitFor();
  assert.equal(await menu.locator('[data-slot="server-dot"][data-s="warn"]').count(), 1);
  assert.deepEqual(await menu.getByRole('menuitem').allInnerTexts(), ['This computer (stub-host)\nIn use', 'box\nP9 not running', 'devbox', 'constructor', 'Add a machine…'], 'a host named as an object key is still its own name');
  await menu.getByRole('menuitem', { name: 'devbox' }).click();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c.length > 1)), [['server', 'devbox']]);
  // Settings → Remote Connect: a name for this computer and one for box; after a reload the card and the menu use them.
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
  const g = page.locator('[data-slot="settings-remote"]');
  await g.getByLabel('Name for this computer').fill('Desk');
  await g.getByLabel('Name for this computer').press('Enter');
  await g.getByLabel('Name for box').fill('Garage server');
  await g.getByLabel('Name for box').press('Tab');
  await g.getByText('Garage server', { exact: true }).waitFor();
  await line(page).filter({ hasText: 'This computer (Desk)' }).waitFor(); // the card follows at once, too
  await shot(page, 'settings-names');
  page = await open('box', context);
  await line(page).filter({ hasText: 'Garage server' }).waitFor({ timeout: 15000 });
  // Read while still connecting: the dot is off until the remote comes up, then on without opening the menu.
  const dot = page.locator('[data-slot="workspace-panel"] .rounded-full').first();
  assert.equal(await dot.evaluate(el => el.classList.contains('bg-success')), false);
  await page.evaluate(() => { window.up = true; dispatchEvent(new Event('p9:remote-up')); });
  await page.waitForFunction(() => document.querySelector('[data-slot="workspace-panel"] .rounded-full')?.classList.contains('bg-success'), null, { timeout: 5000 });
  await shot(page, 'card-remote');
  // On a remote: its row is in use, This computer goes back, and Disconnect turns P9 there off.
  await line(page).click();
  await page.getByRole('menu').getByRole('menuitem', { name: /^Garage server\s*Connected$/ }).waitFor();
  await shot(page, 'server-menu-remote');
  assert.deepEqual(await page.getByRole('menu').getByRole('menuitem').allInnerTexts(),
    ['This computer (Desk)', 'Garage server\nConnected', 'devbox', 'constructor', 'Disconnect and turn off P9 on Garage server', 'Add a machine…']);
  await page.getByRole('menu').getByRole('menuitem', { name: 'This computer (Desk)' }).click();
  await line(page).click();
  await page.getByRole('menu').getByRole('menuitem', { name: 'Disconnect and turn off P9 on Garage server' }).click();
  assert.deepEqual(await page.evaluate(() => window.calls.filter(c => c.length > 1 || c[0] === 'serverOff')), [['server', null], ['serverOff']]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Remote Connect lists the phones asking and signed in, with Approve, Refuse and Remove, a phone that asks while open, and Try again when the list fails', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const errors = [];
  // host: the remote this window works on (null: this computer). window.devStatus: what the daemon's /devices answers.
  const open = async (host, status) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(([host, status]) => {
      window.calls = []; window.devStatus = status; window.fail = false;
      const soon = Date.now() + 10 * 60000, day = Date.UTC(2026, 11, 1);
      window.enrollments = [{ id: 'e1', name: 'Pixel', state: 'pending', code: '4821', expires: soon }, { id: 'e2', name: 'iPad', state: 'approved', code: '1111', expires: soon }];
      window.devices = [{ id: 'd1', name: 'Fold', state: 'active', created: day }, { id: 'd2', name: 'Old phone', state: 'revoked', created: day }, { id: 'd3', name: 'Tab', state: 'locked', created: day }];
      window.p9 = {
        version: '0.1.9',
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
        setSettings: async s => s,
        server: async () => ({ host, last: null, connected: true, error: null, hosts: [], remotes: [], keep: {}, noKey: [], openOn: null }),
        remotes: async () => ({ remotes: [] }),
        mission: async () => new Promise(() => {}),
        chat: async (action, body) => {
          if (action === 'devices') return window.devStatus === 200 ? { status: 200, body: { devices: window.devices, enrollments: window.enrollments } } : { status: window.devStatus, body: {} };
          if (action.startsWith('device')) {
            window.calls.push([action, body]);
            if (window.fail) return { status: 409, body: {} };
            if (action === 'deviceApprove') window.enrollments = window.enrollments.map(e => e.id === body.id ? { ...e, state: 'approved' } : e);
            if (action === 'deviceRefuse') window.enrollments = window.enrollments.filter(e => e.id !== body.id);
            if (action === 'deviceRemove') window.devices = window.devices.map(d => d.id === body.id ? { ...d, state: 'revoked' } : d);
            return { status: 200, body: {} };
          }
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'agents') return { status: 200, body: { agents: [] } };
          if (action === 'profiles') return { status: 200, body: { profiles: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        },
      };
    }, [host, status]);
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
    await page.waitForTimeout(500);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Remote Connect', exact: true }).click();
    const g = page.locator('[data-slot="settings-devices"]');
    await g.waitFor({ timeout: 15000 });
    return { page, g };
  };
  const { page, g } = await open(null, 200);
  // Waiting for approval: a pending ask shows its code with Approve and Refuse; an approved one only Refuse.
  await g.getByText('Waiting for approval', { exact: true }).waitFor();
  await g.getByText(/^Code 4821 · asks until .+\. Approve only if the phone shows this code\.$/).waitFor();
  await g.getByText(/^Approved: waiting for the phone to finish, until /).waitFor();
  assert.equal(await g.getByRole('button', { name: 'Approve iPad' }).count(), 0);
  // Signed in: a revoked device is not listed; a locked one says so.
  await g.getByText('Signed in', { exact: true }).waitFor();
  await g.getByText('Fold', { exact: true }).waitFor();
  await g.getByText(/^Locked · Added /).waitFor();
  assert.equal(await g.getByText('Old phone').count(), 0);
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(400); console.log('P9_SHOT settings-devices ' + (await page.screenshot()).toString('base64')); }
  // Approve: the list is asked again, so Pixel now waits for the phone.
  await g.getByRole('button', { name: 'Approve Pixel' }).click();
  await g.getByRole('button', { name: 'Approve Pixel' }).waitFor({ state: 'detached' });
  // A refused press says so above a fresh list; the next good press clears it.
  await page.evaluate(() => { window.fail = true; });
  await g.getByRole('button', { name: 'Refuse iPad' }).click();
  await g.getByRole('alert').filter({ hasText: 'Not done for iPad: P9 did not take it (it may have lapsed or been answered already). The list below is fresh.' }).waitFor();
  await page.evaluate(() => { window.fail = false; });
  await g.getByRole('button', { name: 'Refuse iPad' }).click();
  await g.getByRole('button', { name: 'Refuse iPad' }).waitFor({ state: 'detached' });
  assert.equal(await g.getByRole('alert').count(), 0);
  // Remove asks first: No sends nothing, Yes signs it out.
  page.once('dialog', d => { assert.match(d.message(), /^Remove Fold\? It is signed out of every linked machine at once/); d.dismiss(); });
  await g.getByRole('button', { name: 'Remove Fold' }).click();
  await page.waitForTimeout(300);
  page.once('dialog', d => d.accept());
  await g.getByRole('button', { name: 'Remove Fold' }).click();
  await g.getByRole('button', { name: 'Remove Fold' }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ['deviceApprove', { id: 'e1' }], ['deviceRefuse', { id: 'e2' }], ['deviceRefuse', { id: 'e2' }], ['deviceRemove', { id: 'd1' }],
  ]);
  // A phone that asks while the page is open shows without a press.
  await page.evaluate(() => { window.enrollments = [...window.enrollments, { id: 'e3', name: 'Watch', state: 'pending', code: '9090', expires: Date.now() + 60000 }]; });
  await g.getByRole('button', { name: 'Approve Watch' }).waitFor({ timeout: 8000 });
  // The daemon does not answer: the list goes, and Try again brings it back.
  await page.evaluate(() => { window.devStatus = 500; });
  await g.getByRole('button', { name: 'Refresh' }).click();
  await g.getByRole('alert').filter({ hasText: 'this P9 did not answer, so the devices are not shown. Try again in a moment.' }).waitFor();
  assert.equal(await g.getByText('Signed in', { exact: true }).count(), 0);
  await page.evaluate(() => { window.devStatus = 200; });
  await g.getByRole('button', { name: 'Try again' }).click();
  await g.getByRole('button', { name: 'Approve Watch' }).waitFor();
  // No phones yet, then phone access off, named by the P9 it is on.
  await page.evaluate(() => { window.enrollments = []; window.devices = []; });
  await g.getByRole('button', { name: 'Refresh' }).click();
  await g.getByText("No phones yet. Open this P9's phone link on the phone; its request shows here.").waitFor();
  const off = await open('box', 404);
  await off.g.getByText('Phone access is off on P9 on box, so no phone can ask.').waitFor();
  assert.deepEqual(errors, []);
});

test('/next: Anymouse in the top bar sends an idea, a bug or a gripe, counts to 50,000, offers GitHub in the browser when the token is refused, and keeps or clears the note as the old screen does', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const errors = [];
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  page.on('pageerror', e => errors.push(e.message));
  // window.amAnswers: what the desktop answers each send, in turn.
  await page.addInitScript(() => {
    window.notes = []; window.amAnswers = [];
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
      setSettings: async s => s,
      server: async () => ({ host: null, last: null, connected: true, error: null, hosts: [], remotes: [], keep: {}, noKey: [], openOn: null }),
      remotes: async () => ({ remotes: [] }),
      mission: async () => new Promise(() => {}),
      anymouse: async (note) => { window.notes.push(note); return window.amAnswers.shift(); },
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  const top = page.locator('header.next-topbar');
  const box = page.locator('[data-slot="anymouse"]'), text = box.getByRole('textbox', { name: 'Your note' });
  const send = box.getByRole('button', { name: 'Send', exact: true }), web = box.getByRole('button', { name: 'Open on GitHub' });
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  await box.getByText('An idea, a bug or a gripe. It becomes an issue on P9\'s GitHub.', { exact: false }).waitFor();
  await box.getByText('0 / 50,000', { exact: true }).waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.equal(await box.getByRole('radio', { name: 'Idea' }).getAttribute('aria-checked'), 'true');
  // Kind and count: Bug is picked; over 50,000 the count says how many too many, the text stays and Send waits.
  await box.getByRole('radio', { name: 'Bug' }).click();
  assert.equal(await box.getByRole('radio', { name: 'Bug' }).getAttribute('aria-checked'), 'true');
  await text.fill('x'.repeat(50002));
  await box.getByText('50,002 / 50,000: 2 too many. Your text is kept; shorten it to send.', { exact: true }).waitFor();
  assert.equal(await send.isDisabled(), true);
  assert.equal(await text.getAttribute('aria-invalid'), 'true');
  await text.fill('The bell forgets the last chat');
  await box.getByText('30 / 50,000', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(300); console.log('P9_SHOT anymouse ' + (await page.screenshot()).toString('base64')); }
  // GitHub refuses the token: the error shows with Open on GitHub, and the note stays.
  await page.evaluate(() => { window.amAnswers = [{ status: 502, body: { error: 'GitHub refused P9\'s token.', refused: true } }]; });
  await send.click();
  await box.getByRole('status').filter({ hasText: 'GitHub refused P9\'s token.' }).waitFor();
  assert.equal(await text.inputValue(), 'The bell forgets the last chat');
  // The browser way, cut: GitHub got only the start, so the box stays open with the note to paste from.
  await page.evaluate(() => { window.amAnswers = [{ status: 200, body: { opened: true, cut: true, kept: 7000, total: 9000 } }]; });
  await web.click();
  await box.getByRole('status').filter({ hasText: 'Opened GitHub in your browser: finish the issue there. Your note is still here to copy. It was too long for a link, so GitHub got only the start (the first 7,000 of 9,000 characters); paste the rest from here.' }).waitFor();
  assert.equal(await text.inputValue(), 'The bell forgets the last chat');
  assert.equal(await web.count(), 0, 'Open on GitHub shows only after a refusal, as on the old screen');
  // The browser way, whole: the box closes; the next open starts empty, as GitHub has it all.
  await page.evaluate(() => { window.amAnswers = [{ status: 502, body: { error: 'GitHub refused P9\'s token.', refused: true } }, { status: 200, body: { opened: true } }]; });
  await send.click();
  await web.click();
  await box.waitFor({ state: 'detached' });
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  await box.getByText('0 / 50,000', { exact: true }).waitFor();
  assert.equal(await web.count(), 0);
  // Ctrl+K has it too, with the desktop: the row opens the same box.
  await box.getByRole('button', { name: 'Close', exact: true }).first().click();
  await box.waitFor({ state: 'detached' });
  await page.keyboard.press('Control+KeyK');
  await page.getByRole('combobox', { name: 'Search commands and chats' }).fill('Anymouse');
  await page.keyboard.press('Enter');
  await box.getByText('0 / 50,000', { exact: true }).waitFor();
  // Filed by the token: the box empties and names the issue. Closed, a typed note stays for the next open.
  await text.fill('Gripe: too many clicks');
  await box.getByRole('radio', { name: 'Gripe' }).click();
  await page.evaluate(() => { window.amAnswers = [{ status: 200, body: { number: 42 } }]; });
  await send.click();
  await box.getByRole('status').filter({ hasText: 'Sent as issue #42. Thanks.' }).waitFor();
  assert.equal(await text.inputValue(), '');
  await text.fill('half a thought');
  await box.getByRole('button', { name: 'Close', exact: true }).first().click();
  await box.waitFor({ state: 'detached' });
  await top.getByRole('button', { name: 'Anymouse', exact: true }).click();
  assert.equal(await text.inputValue(), 'half a thought');
  assert.deepEqual(await page.evaluate(() => window.notes.map(n => [n.kind, n.text, n.browser ?? false, typeof n.page])), [
    ['bug', 'The bell forgets the last chat', false, 'string'], ['bug', 'The bell forgets the last chat', true, 'string'],
    ['bug', 'The bell forgets the last chat', false, 'string'], ['bug', 'The bell forgets the last chat', true, 'string'], ['gripe', 'Gripe: too many clicks', false, 'string'],
  ]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus sets Notices, Archive unused chats, Stop idle chats and Memory P9 may use through the daemon', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let notices = { ready: 'message', approval: 'message', question: 'message', compacting: 'note', ended: 'note', sprint: 'message' };
    let archive = { hours: 0, choices: [0, 24, 72, 168, 336] }, idle = { minutes: 0, choices: [0, 30, 60, 240, 1440] };
    const G = 2 ** 30, share = p => ({ percent: p, bytes: 16 * G * p / 100 });
    window.limit = { kind: 'automatic', percent: 0, max: '50%', total: 16 * G, automatic: share(50), choices: [25, 50, 75].map(share) };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (['notices', 'autoArchive', 'idleStop', 'memoryLimit'].includes(action) && Object.keys(body).length) {
          window.calls.push([action, body]);
          if (window.refuse) return { status: 400, body: { error: 'request-refused' } };
        }
        if (action === 'notices') { if (body.set) notices = { ...notices, ...body.set }; return { status: 200, body: notices }; }
        if (action === 'autoArchive') { if ('hours' in body) archive = { ...archive, hours: body.hours, archived: 3 }; return { status: 200, body: archive }; }
        if (action === 'idleStop') { if ('minutes' in body) idle = { ...idle, minutes: body.minutes, stopped: 1 }; return { status: 200, body: idle }; }
        if (action === 'memoryLimit') {
          if (window.limitStatus) return { status: window.limitStatus, body: { error: window.limitError } };
          if ('percent' in body) window.limit = { ...window.limit, kind: body.percent ? 'percent' : 'automatic', percent: body.percent };
          return { status: 200, body: window.limit };
        }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const w = page.locator('[data-slot="settings-window"]');
  await w.locator('[data-slot="settings-notices"]').waitFor({ timeout: 15000 });
  const pick = name => w.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, v]) => { const b = document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === v; }, [name, want]);
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allTextContents(); await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' }); return all; };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // Read from the daemon: each notice's kind, and the hours and minutes with the choices P9 names.
  await settled('Ready report', 'message'); await settled('Compacting', 'note');
  await settled('Archive unused chats after', '0'); await settled('Stop idle chats after', '0');
  assert.deepEqual(await options('Turn ended'), ['Note', 'Message']);
  assert.deepEqual(await options('Archive unused chats after'), ['Never', '24 hours', '72 hours', '7 days', '14 days']);
  assert.deepEqual(await options('Stop idle chats after'), ['Never', '30 minutes', '60 minutes', '4 hours', '1 day']);
  // A change saves only that kind; a save that archives or stops chats says how many.
  await choose('Ready report', 'Note'); await settled('Ready report', 'note');
  await choose('Archive unused chats after', '7 days'); await settled('Archive unused chats after', '168');
  await w.getByText('Archived 3 chats unused for 7 days. They are on the Archived page.').waitFor();
  await choose('Stop idle chats after', '4 hours'); await settled('Stop idle chats after', '240');
  await w.getByText('Stopped 1 idle chat. A message starts one again.').waitFor();
  // The memory limit: each choice says what it gives on this machine; one below what P9 uses now is refused with the reason.
  await settled('Memory P9 may use', '0');
  assert.deepEqual(await options('Memory P9 may use'), ['Automatic: 50% (8.0 GB)', '25% (4.0 GB)', '50% (8.0 GB)', '75% (12.0 GB)']);
  await choose('Memory P9 may use', '75% (12.0 GB)'); await settled('Memory P9 may use', '75');
  await page.evaluate(() => { window.limitStatus = 409; window.limitError = 'limit-in-use'; });
  await choose('Memory P9 may use', '25% (4.0 GB)');
  await w.getByRole('alert').filter({ hasText: 'Not changed: P9 uses more than that now.' }).waitFor();
  await settled('Memory P9 may use', '75');
  await page.evaluate(() => { window.limitStatus = 0; });
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT settings-chat ' + (await page.screenshot()).toString('base64')); }
  // A refusal keeps what P9 has and says so.
  await page.evaluate(() => { window.refuse = true; });
  await choose('Sprint paused or resumed', 'Note');
  await w.getByRole('alert').filter({ hasText: 'Not saved: P9 did not take it. Try again in a moment.' }).waitFor();
  await settled('Sprint paused or resumed', 'message');
  assert.deepEqual(await page.evaluate(() => window.calls), [
    ['notices', { set: { ready: 'note' } }], ['autoArchive', { hours: 168 }], ['idleStop', { minutes: 240 }], ['memoryLimit', { percent: 75 }], ['memoryLimit', { percent: 25 }], ['notices', { set: { sprint: 'note' } }],
  ]);
  // A limit P9 did not set shows as it is and cannot be picked; a machine without one, and a P9 without the setting, say so.
  const again = async set => {
    await page.keyboard.press('Escape'); await w.waitFor({ state: 'detached' });
    await page.evaluate(set);
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await w.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
    await w.locator('[data-slot="settings-chats"]').waitFor();
  };
  await again(() => { window.limit = { ...window.limit, kind: 'other', percent: 0, max: '6G' }; });
  await w.getByText('Set by hand in p9.slice, so P9 leaves it alone.').waitFor();
  assert.deepEqual([await pick('Memory P9 may use').innerText(), await pick('Memory P9 may use').isDisabled()], ['6G', true]);
  await again(() => { window.limit = { ...window.limit, kind: 'none', max: null }; });
  await w.getByText('A set limit needs Linux, with P9 installed as a service.').waitFor();
  assert.equal(await w.getByText('idle chats go to swap first').count(), 0, 'nothing is swapped without a limit');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT settings-no-limit ' + (await page.screenshot()).toString('base64')); }
  assert.equal(await pick('Memory P9 may use').innerText(), 'Not set');
  await again(() => { window.limitStatus = 404; });
  await w.getByText('Memory P9 may use: the P9 this window is on does not have it yet.').waitFor();
  assert.equal(await pick('Memory P9 may use').isDisabled(), true);
  assert.deepEqual(errors, []);
});

test('/next: an agent name, mode or id with markup in it shows as text in the chat pane and in Settings, and an id outside a-z 0-9 - is not taken', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const lists = { twelfth: { state: 'ok', at: 1, model: { options: [{ value: 'm', name: 'M' }] }, pickers: [] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [{ id: '44444444-4444-4444-8444-444444444444', provider: 'twelfth', title: 'Markup chat', folder: '/w', project: null, created: 1, used: 2, state: 'idle' }], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'twelfth', name: 'Twelfth agent', short: '<b data-x>Cl"</b>', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }, { name: '<i data-x>Go</i>', tier: 9 }] },
          { id: 'x" data-x="1', name: 'Odd', short: 'Odd', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'newChatDefaults') return { status: 200, body: { rev: 0 } };
        if (['autoArchive', 'idleStop', 'memoryLimit', 'notices'].includes(action)) return { status: 404, body: {} };
        if (action === 'events' && body.only?.length) return { status: 200, body: { events: [
          { cursor: 1, conversation: body.only[0], type: 'user', at: 1000, data: { text: 'Hello' } },
          { cursor: 2, conversation: body.only[0], type: 'update', at: 2000, data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Plain reply.' }, messageId: 'r1' } },
          { cursor: 3, conversation: body.only[0], type: 'turn-end', at: 3000, data: { stopReason: 'end_turn' } }], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  // The chat pane: the agent's name heads its reply as text.
  await page.getByText('Markup chat', { exact: true }).first().click();
  await page.getByText('Plain reply.', { exact: true }).waitFor({ timeout: 15000 });
  assert.ok((await page.locator('[data-slot="chat-main"]').textContent()).includes('<b data-x>Cl"</b>'), 'the name shows as its text in the chat pane');
  assert.equal(await page.locator('[data-x]').count(), 0, 'no element or attribute from the name in the chat pane');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const w = page.locator('[data-slot="settings-window"]');
  await w.locator('[data-slot="settings-starts"]').waitFor({ timeout: 15000 });
  const bad = '<b data-x>Cl"</b>';
  await w.getByText(bad, { exact: true }).waitFor();
  await w.getByRole('button', { name: 'Default mode for ' + bad, exact: true }).click();
  await page.getByRole('menuitemradio').first().waitFor();
  const modes = (await page.getByRole('menuitemradio').allInnerTexts()).map((x) => x.trim());
  assert.ok(modes.includes('<i data-x>Go</i>'), 'the mode shows as its text: ' + JSON.stringify(modes));
  assert.equal(await page.locator('[data-x]').count(), 0, 'no element or attribute from the name, mode or id');
  await page.keyboard.press('Escape');
  assert.equal(await w.getByText('Odd', { exact: true }).count(), 0, 'the agent with an odd id is not listed');
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus sets each agent\'s New chats start in mode, model and effort, a loosened mode asking first', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let starts = { twelfth: {}, rev: 0 };
    const lists = { twelfth: { state: 'ok', at: 1, def: { model: 'deep', pickers: { effort: 'low' } },
      model: { options: [{ value: 'quick', name: 'Quick' }, { value: 'deep', name: 'Deep (default)' }] },
      pickers: [{ id: 'effort', category: 'thought_level', name: 'Effort', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'twelfth', name: 'Twelfth agent', short: 'Twelfth', first: 'Ask', modes: [{ name: 'Look', tier: 0 }, { name: 'Ask', tier: 1 }, { name: 'Free', tier: 4 }] }] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'newChatDefaults') {
          if (!body.set) return { status: 200, body: starts };
          window.calls.push(body);
          if (window.refuse) return { status: 400, body: { error: 'request-refused' } };
          for (const [a, f] of Object.entries(body.set)) starts = { ...starts, [a]: { ...starts[a], ...f }, rev: starts.rev + 1 };
          return { status: 200, body: starts };
        }
        if (['autoArchive', 'idleStop', 'memoryLimit', 'notices'].includes(action)) return { status: 404, body: {} };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForTimeout(500);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"] nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const w = page.locator('[data-slot="settings-window"]');
  await w.locator('[data-slot="settings-starts"]').waitFor({ timeout: 15000 });
  const pick = name => w.getByRole('button', { name, exact: true });
  const settled = (name, want) => page.waitForFunction(([n, v]) => { const b = document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === v; }, [name, want]);
  const options = async name => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio').first().waitFor(); const all = await page.getByRole('menuitemradio').allInnerTexts(); await page.keyboard.press('Escape'); return all.map(s => s.trim()); };
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick(name).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  const stored = () => page.evaluate(() => [localStorage.getItem('p9-mode-default:twelfth'), localStorage.getItem('p9-mode-ok:Free')]);
  // The agent by its catalog name; its modes, models and efforts as P9 lists them, the agent's own default named.
  await w.getByText('Twelfth', { exact: true }).waitFor();
  await settled('Default mode for Twelfth', ''); await settled('Default model for Twelfth', ''); await settled('Default effort for Twelfth', '');
  assert.deepEqual(await options('Default mode for Twelfth'), ['Last mode picked', 'Look', 'Ask', 'Free']);
  assert.deepEqual(await options('Default model for Twelfth'), ["Agent's default", 'Quick', 'Deep (default)']);
  assert.deepEqual(await options('Default effort for Twelfth'), ["Agent's default (Low)", 'Low', 'High']);
  // Model and effort save one field each through the daemon; the mode is this computer's and is sent too.
  await choose('Default model for Twelfth', 'Quick'); await settled('Default model for Twelfth', 'quick');
  await choose('Default effort for Twelfth', 'High'); await settled('Default effort for Twelfth', 'high');
  await choose('Default mode for Twelfth', 'Ask'); await settled('Default mode for Twelfth', 'Ask');
  assert.deepEqual(await stored(), ['Ask', null]);
  // A loosened mode asks first, in red: Cancel keeps the mode; Turn on, don't show again starts new chats in it.
  await choose('Default mode for Twelfth', 'Free');
  const askDlg = page.locator('[data-slot="starts-ask"]');
  await askDlg.getByText('Turn on Free for Twelfth?').waitFor();
  await askDlg.getByText('Twelfth acts without asking first', { exact: false }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT settings-starts-ask ' + (await page.screenshot()).toString('base64')); }
  await askDlg.getByRole('button', { name: 'Cancel', exact: true }).click();
  await askDlg.waitFor({ state: 'detached' });
  await settled('Default mode for Twelfth', 'Ask');
  assert.equal(await w.count(), 1, 'Cancel closed only the question, not Settings');
  await choose('Default mode for Twelfth', 'Free');
  await askDlg.getByRole('button', { name: "Turn on, don't show again", exact: true }).click();
  await settled('Default mode for Twelfth', 'Free');
  assert.deepEqual(await stored(), ['Free', '1']);
  assert.equal(await w.getByText(/^Workers of Twelfth/).count(), 0, 'the daemon keeps the same mode');
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(400); console.log('P9_SHOT settings-starts ' + (await page.screenshot()).toString('base64')); }
  // A refusal keeps what P9 has and says so.
  await page.evaluate(() => { window.refuse = true; });
  await choose('Default model for Twelfth', 'Deep (default)');
  await w.getByRole('alert').filter({ hasText: 'Not saved: P9 did not take it. Try again in a moment.' }).waitFor();
  await settled('Default model for Twelfth', 'quick');
  assert.deepEqual(await page.evaluate(() => window.calls), [
    { set: { twelfth: { model: 'quick' } } }, { set: { twelfth: { effort: 'high' } } }, { set: { twelfth: { mode: 'Ask' } } },
    { set: { twelfth: { mode: 'Free' } } }, { set: { twelfth: { model: 'deep' } } },
  ]);
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus has Provider profiles: add, edit and remove, the key or a key command, the not-encrypted warning', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.saves = []; window.removes = []; window.links = []; window.reads = 0; window.refuse = false; window.lose = false; window.ops = [];
    // The daemon's list, as GET /profiles answers it (no key, only what kind is saved).
    let list = [{ id: '11111111-1111-4111-8111-111111111111', name: 'Cloud', baseUrl: 'https://cloud.example/api', models: ['m1', 'm2'], secret: 'key' }];
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      openLink: async href => { window.links.push(href); },
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [] } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }] } };
        if (action === 'profiles') { window.reads++; return { status: 200, body: { profiles: list } }; }
        if (action === 'profileSave') {
          const { op, ...sent } = body;
          // The daemon answers an operation ID it has done again, and adds nothing twice.
          window.ops.push(op); if (window.done?.has(op)) return { status: 200, body: { ok: true } };
          window.saves.push(sent);
          if (window.refuse) return { status: 400, body: { error: 'bad-profile' } };
          (window.done ??= new Set()).add(op);
          const { key, command, ...p } = sent, was = list.find(x => x.id === p.id);
          const secret = key ? 'key' : command ? 'command' : was?.secret ?? 'none';
          list = was ? list.map(x => x.id === p.id ? { ...x, ...p, secret } : x) : [...list, { ...p, id: '22222222-2222-4222-8222-222222222222', secret }];
          if (window.lose) { window.lose = false; return { status: 503, body: { error: 'daemon-unavailable', unsure: true } }; }
          return { status: 200, body: { ok: true } };
        }
        if (action === 'profileRemove') { window.removes.push(body); list = list.filter(x => x.id !== body.id); return { status: 200, body: { ok: true } }; }
        if (['notices', 'autoArchive', 'idleStop', 'memoryLimit'].includes(action)) return new Promise(() => {});
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.waitForFunction(() => window.reads >= 1);
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.locator('[data-slot="settings-window"]').getByRole('button', { name: 'Chat Focus', exact: true }).click();
  const g = page.locator('[data-slot="profiles"]');
  await g.waitFor({ timeout: 15000 });
  // The saved profile: its address, models and what kind of key, never the key.
  await g.getByText('https://cloud.example/api · m1, m2 · Key saved').waitFor();
  const reads = await page.evaluate(() => window.reads);
  // Add: the address links open outside, a plain http address warns in red, and a refusal keeps the form with the reason.
  await g.getByRole('button', { name: 'Add a profile' }).click();
  const form = page.locator('[data-slot="profile-form"]');
  await form.getByRole('link', { name: 'ollama.com' }).click();
  assert.deepEqual(await page.evaluate(() => window.links), ['https://ollama.com/']);
  await form.getByText('openrouter.ai').locator('xpath=..').getByText('(not checked with P9)').waitFor();
  await form.getByLabel('Name', { exact: true }).fill('Home box');
  await form.getByLabel('Base URL').fill('http://10.0.0.5:11434');
  await form.getByText('Not encrypted: anyone on the network path can read the chat and the key.').waitFor();
  await form.getByLabel('Models').fill('llama3\n\n  qwen2  ');
  await form.getByLabel('Or a command that prints the key').fill('  pass show home  ');
  if (!process.env.GITHUB_ACTIONS) { await form.scrollIntoViewIfNeeded(); await page.waitForTimeout(500); console.log('P9_SHOT profiles-form ' + (await page.screenshot()).toString('base64')); }
  await page.evaluate(() => { window.refuse = true; });
  await form.getByRole('button', { name: 'Save' }).click();
  await form.getByText(/^Not saved\. It needs a name/).waitFor();
  // Saved, but the answer is lost on the way: asked for again under the same ID, so it is added once.
  await page.evaluate(() => { window.refuse = false; window.lose = true; window.ops = []; });
  await form.getByRole('button', { name: 'Save' }).click();
  await form.waitFor({ state: 'detached' });
  const ops = await page.evaluate(() => window.ops);
  assert.ok(ops.length === 2 && ops[0] && ops[0] === ops[1], 'one operation ID, asked twice: ' + ops);
  assert.deepEqual(await page.evaluate(() => window.saves.at(-1)), { name: 'Home box', baseUrl: 'http://10.0.0.5:11434', models: ['llama3', 'qwen2'], command: 'pass show home' });
  // The list and the live store both read the profiles again.
  await g.getByText('http://10.0.0.5:11434 (not encrypted) · llama3, qwen2 · Key from a command').waitFor();
  assert.ok(await page.evaluate(() => window.reads) > reads, 'the profiles were read again after the save');
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(500); console.log('P9_SHOT profiles ' + (await page.screenshot()).toString('base64')); }
  // Edit: the form is filled, the key is never shown, and a new address with a saved key asks for the key again.
  await g.getByRole('button', { name: 'Edit' }).first().click();
  assert.equal(await form.getByLabel('Name', { exact: true }).inputValue(), 'Cloud');
  assert.equal(await form.getByLabel('Models').inputValue(), 'm1\nm2');
  assert.equal(await form.getByLabel('Key', { exact: true }).inputValue(), '');
  await form.getByText('Empty keeps what is saved, unless the base URL changes: then type it again.', { exact: false }).waitFor();
  const n = await page.evaluate(() => window.saves.length);
  await form.getByLabel('Base URL').fill('https://other.example/api');
  await form.getByRole('button', { name: 'Save' }).click();
  await form.getByText('The base URL changed, so the saved key is not sent to the new address.', { exact: false }).waitFor();
  assert.equal(await page.evaluate(() => window.saves.length), n, 'nothing sent without the key');
  await form.getByLabel('Key', { exact: true }).fill('sk-new');
  await form.getByRole('button', { name: 'Save' }).click();
  await form.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.saves.at(-1)), { id: '11111111-1111-4111-8111-111111111111', name: 'Cloud', baseUrl: 'https://other.example/api', models: ['m1', 'm2'], key: 'sk-new' });
  await g.getByText('https://other.example/api · m1, m2 · Key saved').waitFor();
  assert.equal((await page.content()).includes('sk-new'), false, 'the page holds no key after Save');
  // Cancel sends nothing; Remove sends the id and the row goes.
  await g.getByRole('button', { name: 'Edit' }).first().click();
  await form.getByRole('button', { name: 'Cancel' }).click();
  await form.waitFor({ state: 'detached' });
  assert.equal(await page.evaluate(() => window.saves.length), n + 1);
  await g.getByRole('button', { name: 'Remove' }).first().click();
  await g.getByText('https://other.example/api', { exact: false }).waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.removes), [{ id: '11111111-1111-4111-8111-111111111111' }]);
  await g.getByText('Home box').waitFor();
  assert.deepEqual(errors, []);
});

test('/next: Settings → Chat Focus has Who may start workers through the daemon; General has Sprints and no Delegation rows', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    window.calls = []; window.refuse = false;
    let set = { start: 'ask' };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 }, nextChat: true }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        if (action === 'profiles') return { status: 200, body: { profiles: [] } };
        if (action === 'delegation') {
          if (!Object.keys(body).length) return { status: 200, body: set };
          window.calls.push(body);
          if (window.refuse) return { status: 400, body: { error: 'refused' } };
          set = body; return { status: 200, body: set };
        }
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  // General: Sprints' text, and no Delegation section or worker rows.
  await page.locator('[data-slot="settings-sprints"]').getByText('A branch per worker').waitFor({ timeout: 15000 });
  assert.equal(await page.locator('[data-slot="settings-delegation"]').count(), 0, 'Settings still has a Delegation section');
  assert.equal(await page.getByText('Worker 1', { exact: true }).count(), 0, 'Settings still has worker rows');
  await page.getByRole('navigation', { name: 'Settings pages' }).getByRole('button', { name: 'Chat Focus' }).click();
  const g = page.locator('[data-slot="settings-workers"]');
  await g.waitFor({ timeout: 15000 });
  const pick = g.getByRole('button', { name: 'Who may start workers', exact: true });
  const settled = want => page.waitForFunction(w => { const b = document.querySelector('[data-slot="settings-workers"] button[aria-label="Who may start workers"]');
    return b && !b.disabled && b.dataset.value === w; }, want);
  const choose = async item => { await page.getByRole('menu').waitFor({ state: 'detached' }); await pick.click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  // Read from the daemon: Ask me first. Its three choices, and nothing else in it to set.
  await settled('ask');
  await pick.click(); await page.getByRole('menuitemradio').first().waitFor();
  assert.deepEqual(await page.getByRole('menuitemradio').allTextContents(), ['Off', 'Ask me first', 'Agent decides']);
  await page.keyboard.press('Escape'); await page.getByRole('menu').waitFor({ state: 'detached' });
  assert.equal(await g.getByRole('button').count(), 1, 'the workers setting has more than its one pick');
  if (!process.env.GITHUB_ACTIONS) { await g.scrollIntoViewIfNeeded(); await page.waitForTimeout(800); console.log('P9_SHOT workers ' + (await page.screenshot()).toString('base64')); }
  await choose('Agent decides'); await settled('agent');
  // A refusal keeps what P9 has and says so.
  await page.evaluate(() => { window.refuse = true; });
  await choose('Off');
  await g.getByText('Not saved: P9 did not take it. Try again in a moment.').waitFor();
  await settled('agent');
  assert.deepEqual(await page.evaluate(() => window.calls), [{ start: 'agent' }, { start: 'off' }]);
  assert.deepEqual(errors, []);
});

test('live store: the cards an agent pinned, a card replaced by its id, taken down by unpin, and worker reports left out', async (t) => {
  const R = 'ready-' + B;
  const b = bridge({ history: [...HISTORY, ev(9, A, 'card', { id: 'status', kind: 'note', text: 'Deploying' }), ev(10, A, 'card', { id: R, kind: 'report', text: 'Done' })] });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const cards = () => store.getState().chats.find(c => c.id === A).cards;
  await until(store, s => s.chats.find(c => c.id === A).cards.length === 1);
  assert.deepEqual(cards(), [{ id: 'status', kind: 'note', text: 'Deploying' }], 'the pinned card, not the worker report');
  b.push(ev(11, A, 'card', { id: 'status', kind: 'note', text: 'Deployed' }), ev(12, A, 'card', { id: 'risks', kind: 'list', text: '- none' }));
  await until(store, s => s.chats.find(c => c.id === A).cards.length === 2);
  assert.deepEqual(cards().map(c => [c.id, c.text]), [['status', 'Deployed'], ['risks', '- none']], 'the same id replaced in its place, a new one after it');
  b.push(ev(13, A, 'unpin', { id: 'status' }));
  await until(store, s => s.chats.find(c => c.id === A).cards.length === 1);
  assert.deepEqual(cards().map(c => c.id), ['risks'], 'unpin takes it down');
});

test('/next: the cards an agent pinned show above the composer, with their id and kind, Markdown drawn and HTML as text', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = [...HISTORY,
    ev(9, A, 'card', { id: 'status', kind: 'note', text: 'Deploy is **green**. <b>raw</b> ![chart](https://x.test/c.png)' }),
    ev(10, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'Worker done' }),
    ev(11, A, 'card', { id: 'risks', kind: 'list', text: '- none left\n- one watched' })];
  await page.addInitScript(({ LIST, history }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 11 } };
      if (action === 'events' && body.only) {
        const more = Array.from({ length: +(sessionStorage.getItem('more') ?? 0) }, (_, i) => ({ ...history[0], cursor: 20 + i, type: 'card', data: { id: 'n' + i, kind: 'note', text: 'line\n'.repeat(6) } }));
        return { status: 200, body: { events: [...history, ...more].filter(e => body.only.includes(e.conversation)), cursor: 11 } };
      }
      return new Promise(() => {});
    } };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('textbox', { name: 'Message composer' }).waitFor({ timeout: 15000 });
  const card = page.locator('[data-slot="pinned-card"]');
  await card.first().waitFor();
  assert.deepEqual(await card.evaluateAll(e => e.map(x => x.dataset.card)), ['status', 'risks'], 'the pinned cards in order; the worker report is not one');
  assert.equal(await card.first().locator('div').first().textContent(), 'status · note');
  assert.equal(await card.first().locator('strong').textContent(), 'green', 'Markdown drawn');
  assert.match(await card.first().textContent(), /<b>raw<\/b>/, 'HTML shown as text');
  assert.equal(await card.first().locator('img, b').count(), 0, 'no picture and no raw tag drawn');
  assert.deepEqual(await card.nth(1).locator('li').allTextContents(), ['none left', 'one watched']);
  const box = await page.getByRole('textbox', { name: 'Message composer' }).boundingBox(), last = await card.last().boundingBox();
  assert.ok(last.y + last.height <= box.y, 'above the composer');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT pinned-cards ' + (await page.screenshot()).toString('base64'));
  // Many long cards: the stack stops at its height and scrolls, so the thread above keeps its room.
  await page.evaluate(() => sessionStorage.setItem('more', '8'));
  await page.reload();
  await card.nth(9).waitFor({ state: 'attached' });
  const stack = await page.locator('[data-slot="pinned-cards"]').evaluate(e => ({ h: e.clientHeight, sh: e.scrollHeight, vh: innerHeight }));
  assert.ok(stack.h <= stack.vh * 0.35 + 1 && stack.sh > stack.h, 'capped at about a third of the window, the rest scrolls: ' + JSON.stringify(stack));
  assert.deepEqual(errors, []);
});

test('live store: the newest worker report shows above the composer, its line left out of the chat until it is closed, and an archived worker\'s never', async (t) => {
  const b = bridge({ history: [...HISTORY, ev(9, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'B is done' })] });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  const chat = () => store.getState().chats.find(c => c.id === A);
  const lines = () => chat().messages.filter(m => m.author === 'Worker report').map(m => m.text);
  await until(store, s => s.chats.find(c => c.id === A).report);
  assert.deepEqual(({ ...chat().report, key: typeof chat().report.key }), { key: 'string', text: 'B is done', worker: 'Old chat' }, 'the report and its worker');
  assert.ok(!lines().includes('B is done'), 'not also a line in the chat');
  store.closeReport(A);
  assert.equal(chat().report, null, 'closed');
  assert.ok(lines().includes('B is done'), 'it stays in the chat as its line');
  b.push(ev(10, A, 'card', { id: 'ready-' + C, kind: 'report', text: 'C is done' }));
  await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.author === 'Worker report' && m.text === 'C is done'));
  assert.equal(chat().report, null, 'an archived worker\'s report is not shown, and the closed one stays closed');
  b.push(ev(11, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'B is done' })); await b.polled(11);
  assert.equal(chat().report, null, 'the closed report sent again unchanged is not new: it stays closed');
  b.push(ev(13, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'B again: done twice' }));
  await until(store, s => s.chats.find(c => c.id === A).report?.text === 'B again: done twice');
  assert.ok(!lines().includes('B again: done twice'), 'a new report from the same worker shows again');
  // Archived while its report shows: the report leaves, and its line is back in the chat.
  b.push(ev(14, B, 'archived', { archived: true }));
  await until(store, s => s.chats.find(c => c.id === A).report === null);
  assert.ok(lines().includes('B again: done twice'), 'the archived worker\'s report is a line in the chat');
});

test('/next: the worker report shows folded to its title above the composer, slides up and down, and its x closes it for good', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const history = [...HISTORY, ev(9, A, 'card', { id: 'ready-' + B, kind: 'report', text: 'Shipped **4b33af2a**.\n- tests green' })];
  await page.addInitScript(({ LIST, history }) => {
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', modes: [] }] } };
      if (action === 'newChatDefaults') return { status: 200, body: {} };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 9 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 9 } };
      return new Promise(() => {});
    } };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const composer = page.getByRole('textbox', { name: 'Message composer' });
  await composer.waitFor({ timeout: 15000 });
  const rep = page.locator('[data-slot="worker-report"]');
  const title = rep.getByRole('button', { name: 'Worker report · Old chat' });
  await title.waitFor();
  assert.equal(await title.getAttribute('aria-expanded'), 'false');
  assert.equal(await rep.locator('[data-md]').count(), 0, 'folded: only its title');
  assert.equal(await page.getByText('Shipped').count(), 0, 'not also a line in the chat');
  const box = await composer.boundingBox(), r = await rep.boundingBox();
  assert.ok(r.y + r.height <= box.y, 'above the composer');
  await title.click();
  assert.equal(await rep.locator('strong').textContent(), '4b33af2a', 'slid up: the report as Markdown');
  assert.deepEqual(await rep.locator('li').allTextContents(), ['tests green']);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-report ' + (await page.screenshot()).toString('base64'));
  await title.click();
  assert.equal(await rep.locator('[data-md]').count(), 0, 'slid down again');
  await rep.getByRole('button', { name: 'Close the worker report' }).click();
  await rep.waitFor({ state: 'detached' });
  const kept = page.locator('[data-md]', { hasText: 'Shipped 4b33af2a.' });
  await kept.waitFor();
  assert.equal(await kept.locator('strong').textContent(), '4b33af2a', 'closed, it stays in the chat, drawn as Markdown');
  assert.equal(await page.getByText('Worker report', { exact: true }).count(), 1, 'under its own name');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-report-kept ' + (await page.screenshot()).toString('base64'));
  assert.equal(await page.evaluate(() => JSON.parse(localStorage.getItem('p9-reports-closed')).length), 1, 'kept under the old screen\'s key');
  await page.reload();
  await composer.waitFor({ timeout: 15000 });
  await kept.waitFor();
  assert.equal(await rep.count(), 0, 'still closed after a reload');
  assert.deepEqual(errors, []);
});

test('/next: on a phone, a chat another chat started sits right under it, and a family with a running chat keeps its place', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 390, height: 844 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // Each child is newer than its parent, so by age alone it would be listed above it.
  const id = n => `${n}${n}${n}${n}${n}${n}${n}${n}-0000-4000-8000-000000000000`, at = (n, s) => ({ created: T0 + s, used: T0 + s });
  const list = [
    { id: id(1), provider: 'claude', title: 'Lead', folder: '/w', project: 'p1', state: 'idle', ...at(1, 1000) },
    { id: id(2), provider: 'claude', title: 'Worker one', folder: '/w', project: 'p1', state: 'idle', parent: id(1), ...at(2, 5000) },
    { id: id(3), provider: 'codex', title: 'Helper of one', folder: '/w', project: 'p1', state: 'idle', parent: id(2), ...at(3, 9000) },
    { id: id(4), provider: 'claude', title: 'Sprint', folder: '/w', project: 'p1', state: 'idle', ...at(4, 2000) },
    { id: id(5), provider: 'claude', title: 'Sprint worker', folder: '/w', project: 'p1', state: 'turn', parent: id(4), ...at(5, 8000) },
    { id: id(6), provider: 'claude', title: 'Gone lead', folder: '/w', project: 'p1', state: 'idle', archived: true, ...at(6, 500) },
    { id: id(7), provider: 'claude', title: 'Left on its own', folder: '/w', project: 'p1', state: 'idle', parent: id(6), ...at(7, 7000) },
  ];
  await page.addInitScript(list => {
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 0 } };
        return new Promise(() => {});
      },
    };
  }, list);
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByRole('button', { name: 'Open threads sidebar' }).click({ timeout: 15000 });
  await page.locator('[data-slot="sidebar-thread-card"]').first().waitFor({ timeout: 15000 });
  const rows = slot => page.evaluate(s => [...document.querySelectorAll(`[data-slot="${s}"] [data-slot="sidebar-thread"]`)]
    .map(r => [r.querySelector('[data-slot="sidebar-thread-card"]').textContent.match(/Lead|Worker one|Helper of one|Sprint worker|Sprint|Left on its own/)[0], Number(r.dataset.depth ?? 0)]), slot);
  // One list, newest family head first: a child under its parent, a grandchild under that; a chat whose parent is
  // archived stands on its own; the running worker does not lift its family.
  const all = await rows('sidebar-chats');
  assert.deepEqual(all, [['Left on its own', 0], ['Sprint', 0], ['Sprint worker', 1], ['Lead', 0], ['Worker one', 1], ['Helper of one', 2]]);
  const lead = all.findIndex(([n]) => n === 'Lead');
  // Indented on screen, one step each.
  const left = await page.evaluate(() => [...document.querySelectorAll('[data-slot="sidebar-chats"] [data-slot="sidebar-thread"]')].map(r => Math.round(r.getBoundingClientRect().left)));
  const steps = [left[lead + 1] - left[lead], left[lead + 2] - left[lead + 1]];
  assert.ok(steps.every(s => s >= 11 && s <= 13), `one 12 px step in for each level (${steps})`);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT phone-family ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
});

test('/next: a worker chat has Notes, its notes file read again each time it opens, with the old words for no file and a failed read', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const history = [ev(1, A, 'user', { text: 'Build it' }), chunk(2, A, 'Done.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  const list = LIST.map(c => c.id === A ? { ...c, title: 'Page building', parent: B } : c);
  await page.addInitScript(({ list, history }) => {
    window.__notes = { status: 200, body: { text: '## Now\n- doing: the header\n\n## Log\n- 04:10 tests green' } }; window.__asked = [];
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'notes') { window.__asked.push(body.id); if (window.__asked.length === 1) await new Promise((r) => { window.__answer = r; }); if (window.__notes === 'throw') throw new Error('gone'); return window.__notes; }
        return new Promise(() => {});
      },
    };
  }, { list, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const btn = page.locator('[data-slot="notes-button"]'), dlg = page.locator('[data-slot="worker-notes"]'), text = dlg.locator('[data-notes-text]');
  assert.equal(await btn.getAttribute('title'), "This worker's notes file, read-only");
  await btn.click();
  const title = dlg.getByText('Notes · Page building', { exact: true });
  await title.waitFor();
  // The file's text is still being read: the window has its full size, so no button moves when the text arrives.
  const tall = () => dlg.evaluate((e) => [e.offsetWidth, e.offsetHeight]), first = await tall();
  assert.equal(await text.textContent(), 'Reading the notes…');
  await page.evaluate(() => window.__answer());
  const [letters, line] = await title.evaluate((e) => [e.scrollHeight, e.clientHeight]);
  assert.ok(letters <= line, `the title's letters are ${letters} px high in a line of ${line} px`);
  await page.waitForFunction(() => document.querySelector('[data-notes-text]')?.textContent.includes('tests green'));
  assert.equal(await text.textContent(), '## Now\n- doing: the header\n\n## Log\n- 04:10 tests green', 'the file as it is, read-only text');
  assert.deepEqual(await tall(), first, 'the window does not grow when the text arrives');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT worker-notes ' + (await page.screenshot()).toString('base64'));
  await fadesWhole(page, 'worker-notes', () => page.keyboard.press('Escape'));
  // Read again on each open: the file changed, then is gone, then the read fails.
  for (const [answer, want] of [[{ status: 200, body: { text: '## Now\n- doing: the dialog' } }, '## Now\n- doing: the dialog'],
    [{ status: 200, body: { text: '' } }, '(empty)'], [{ status: 404, body: { error: 'no-notes' } }, 'This worker has no notes file yet.'],
    [{ status: 500, body: { error: 'EACCES' } }, 'The notes could not be read.'], ['throw', 'The notes could not be read.']]) {
    await page.evaluate((a) => { window.__notes = a; }, answer);
    await btn.click();
    await page.waitForFunction((w) => document.querySelector('[data-notes-text]')?.textContent === w, want);
    await dlg.getByRole('button', { name: 'Close' }).click();
    await dlg.waitFor({ state: 'detached' });
  }
  assert.deepEqual(await page.evaluate(() => window.__asked), [A, A, A, A, A, A], 'one read per open, for this chat');
  // A chat with no parent has no Notes.
  await page.getByText('Old chat', { exact: true }).click();
  await page.waitForFunction(() => !document.querySelector('[data-slot="notes-button"]'));
  assert.deepEqual(errors, []);
});


// The live Files panel: the Current project's tree (a linked project by its folder, a P9 project by its id), search, the
// Workspace scope kept, and a file in the modal editor: save, the changed-on-disk choices, a refused save's words, Discard,
// an image and a project's own file read-only. The page reads only through window.p9.mission.
test('/next: the live Files panel browses the project, opens a file in the editor, saves, handles a disk change, shows an image and a read-only project file', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const P3 = '44444444-4444-4444-8444-444444444444';
  const list = LIST.map(c => c.id === B ? { ...c, project: P3 } : c);
  await page.addInitScript(({ list, history, P3 }) => {
    window.__saves = []; window.__answers = [];
    window.__disk = { 'proj/README.md': { content: '# Hi\nline two\n', hash: 'h1' }, 'proj/src/a.txt': { content: 'aaa', hash: 'a1' }, 'proj/src/b.py': { content: 'x = 1\n'.repeat(20) + `y = "${'word '.repeat(60)}"\n`, hash: 'b1' }, 'top.md': { content: 'top', hash: 't1' } };
    const L = { 'list:proj': [{ name: 'src', dir: true }, { name: 'README.md', dir: false }, { name: 'logo.png', dir: false }, { name: 'fake.png', dir: false }],
      'list:proj/src': [{ name: 'a.txt', dir: false }, { name: 'b.py', dir: false }], 'list:': [{ name: 'proj', dir: true }, { name: 'top.md', dir: false }], 'projectList:': [{ name: 'plan.md', dir: false }] };
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'linked', folder: 'proj' } }, { id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'list' || action === 'projectList') { const e = L[action + ':' + body.path]; return e ? { status: 200, body: { entries: e } } : { status: 404, body: { error: 'ENOENT' } }; }
        if (action === 'read') return window.__disk[body.path] ? { status: 200, body: window.__disk[body.path] } : { status: 404, body: { error: 'not-found' } };
        if (action === 'projectRead') return body.project === P3 && body.path === 'plan.md' ? { status: 200, body: { content: 'the plan', hash: 'p1' } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'image' && body.path === 'proj/fake.png') return { status: 415, body: { error: 'not-an-image' } };
        if (action === 'image') return { status: 200, body: { mimeType: 'image/png', data: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==' } };
        if (action === 'save') { window.__saves.push(body); const a = window.__answers.shift(); return a === 'hold' ? new Promise(r => { window.__release = r; }) : a; }
        return { status: 400, body: { error: 'request-refused' } };
      },
    };
  }, { list, history: HISTORY, P3 });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const panel = page.locator('[data-slot="files-panel"]'), where = panel.locator('[data-slot="files-where"]');
  const ed = page.locator('[data-slot="file-editor"]'), text = ed.locator('[data-slot="file-text"]'), foot = ed.locator('[data-slot="file-foot"]');
  const toast = (w) => page.locator('[data-slot="toast-title"]', { hasText: w }).first().waitFor();
  // The folder button opens the panel on the chat's project folder; a folder is read when opened; search keeps matching files.
  await page.click('[data-slot="workspace-folder-btn"]');
  await where.getByText('proj', { exact: true }).waitFor();
  await panel.locator('[data-dir="proj/src"]').click();
  await panel.locator('[data-file="proj/src/a.txt"]').waitFor();
  await panel.getByLabel('Search files').fill('read');
  await panel.locator('[data-file="proj/src/a.txt"]').waitFor({ state: 'detached' });
  assert.ok(await panel.locator('[data-file="proj/README.md"]').isVisible(), 'a matching file stays');
  await panel.getByLabel('Search files').fill('');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-panel ' + (await page.screenshot()).toString('base64'));
  // A code file opens in the editor and has Preview: a Code Block in the file's language, coloured; Edit goes back to the text.
  await panel.locator('[data-file="proj/src/b.py"]').click();
  await ed.waitFor();
  await fileTextIs(page, 'x = 1\n'.repeat(20) + `y = "${'word '.repeat(60)}"\n`);
  await foot.getByRole('button', { name: 'Preview' }).click();
  const view = ed.locator('[data-slot="file-rendered"] [data-slot="code-block"]');
  await view.getByRole('button', { name: 'Language: Python' }).waitFor();
  await view.locator('span[style*="--shiki-token"]').first().waitFor({ timeout: 10000 });
  assert.equal(await view.getByRole('button', { name: 'Show more' }).count(), 0, 'the Preview of a file shows all of it, unfolded');
  assert.ok(await view.locator('[data-slot="code-block-content"]').evaluate((el) => el.clientWidth > 0 && el.scrollWidth <= el.clientWidth), 'a long line wraps in the Preview');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-code ' + (await page.screenshot()).toString('base64'));
  await foot.getByRole('button', { name: 'Edit' }).click();
  await text.waitFor();
  await putAway(page);
  // A file opens in the editor with its text; an edit is a draft, Ctrl S saves it with the hash it was read with.
  await panel.locator('[data-file="proj/README.md"]').click();
  await ed.waitFor();
  await fileTextIs(page, '# Hi\nline two\n');
  // The first save's answer carries the text the daemon wrote (another than the one sent): the editor shows it, saved.
  await page.evaluate(() => window.__answers.push({ status: 200, body: { hash: 'h2', content: '# Hi\nmine, as written\n' } }, { status: 409, body: { diskContent: 'disk text', diskHash: 'h3' } },
    { status: 409, body: { diskContent: 'disk again', diskHash: 'h4' } }, { status: 200, body: { hash: 'h5' } }, { status: 500, body: { error: 'EACCES' } }));
  await fillFile(text, '# Hi\nmine\n');
  await foot.getByText('draft', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-editor ' + (await page.screenshot()).toString('base64'));
  await text.press('Control+s');
  await toast('Saved proj/README.md');
  await foot.getByText('saved', { exact: true }).waitFor();
  assert.equal(await fileText(page), '# Hi\nmine, as written\n', 'the editor shows the text the file holds');
  // Changed on disk: the bar says so; Load disk version takes the disk's text and hash.
  await fillFile(text, 'second');
  await text.press('Control+s');
  await toast('proj/README.md changed on disk since you opened it. Your text is still here.');
  const bar = ed.locator('[data-slot="file-conflict"]');
  await bar.getByText('Changed on disk since you opened it. Your text is still here.').waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-conflict ' + (await page.screenshot()).toString('base64'));
  await bar.getByRole('button', { name: 'Load disk version' }).click();
  await bar.waitFor({ state: 'detached' });
  assert.equal(await fileText(page), 'disk text');
  // Again, then Save mine over it saves with the disk's hash.
  await fillFile(text, 'third');
  await text.press('Control+s');
  await bar.getByRole('button', { name: 'Save mine over it' }).click();
  await bar.waitFor({ state: 'detached' });
  // A refused save says why, in words, and keeps the text; Discard reads the file again.
  await fillFile(text, 'fourth');
  // Ctrl S saves from anywhere in the editor, here with a button focused, not only from the text.
  await foot.getByRole('button', { name: 'Discard' }).press('Control+s');
  await toast('Could not save proj/README.md: no permission to write it (EACCES). Your text is still here.');
  assert.equal(await fileText(page), 'fourth');
  assert.deepEqual(await page.evaluate(() => window.__saves), [
    { path: 'proj/README.md', hash: 'h1', content: '# Hi\nmine\n' }, { path: 'proj/README.md', hash: 'h2', content: 'second' },
    { path: 'proj/README.md', hash: 'h3', content: 'third' }, { path: 'proj/README.md', hash: 'h4', content: 'third' },
    { path: 'proj/README.md', hash: 'h5', content: 'fourth' }]);
  await foot.getByRole('button', { name: 'Discard' }).click();
  await fileTextIs(page, '# Hi\nline two\n');
  assert.equal(await page.evaluate(() => window.__saves.length), 5, 'Discard sends no save');
  await putAway(page);
  // A clean file changed on disk meanwhile opens as it is now, not as it was first read.
  await page.evaluate(() => { window.__disk['proj/README.md'] = { content: 'an agent wrote this', hash: 'h6' }; });
  await panel.locator('[data-file="proj/README.md"]').click();
  await fileTextIs(page, 'an agent wrote this');
  // Reopened when its re-read fails: it says it is not there, with no text box holding the copy read before.
  await putAway(page);
  await page.evaluate(() => { window.__gone = window.__disk['proj/README.md']; delete window.__disk['proj/README.md']; });
  await panel.locator('[data-file="proj/README.md"]').click();
  await ed.getByText('This file is not on the computer P9 runs on.', { exact: true }).waitFor();
  assert.equal(await text.count(), 0, 'no text box with the old copy');
  await putAway(page);
  await page.evaluate(() => { window.__disk['proj/README.md'] = window.__gone; });
  await panel.locator('[data-file="proj/README.md"]').click();
  await fileTextIs(page, 'an agent wrote this');
  // A save's answer that lands after another file opened stays off that file: no bar, and its draft is kept.
  await page.evaluate(() => window.__answers.push('hold'));
  await fillFile(text, 'late');
  await text.press('Control+s');
  await page.waitForFunction(() => window.__release);
  // A save on its way cannot be called back, so Discard waits for it.
  assert.equal(await foot.getByRole('button', { name: 'Discard' }).isDisabled(), true, 'Discard is disabled while a save is on its way');
  // The same file opened again while its save is held still waits for it.
  await putAway(page);
  await panel.locator('[data-file="proj/README.md"]').click();
  await ed.waitFor();
  assert.equal(await foot.getByRole('button', { name: 'Discard' }).isDisabled(), true, 'reopened, Discard still waits for the held save');
  await putAway(page);
  await panel.locator('[data-file="proj/src/a.txt"]').click();
  await fileTextIs(page, 'aaa');
  await fillFile(text, 'b draft');
  await page.evaluate(() => window.__release({ status: 409, body: { diskContent: 'README on disk', diskHash: 'h7' } }));
  await toast('proj/README.md changed on disk since you opened it. Your text is still here.');
  assert.equal(await ed.locator('[data-slot="file-conflict"]').count(), 0, 'the other file shows no conflict bar');
  assert.equal(await fileText(page), 'b draft');
  await putAway(page);
  // An image shows read-only.
  await panel.locator('[data-file="proj/logo.png"]').click();
  await ed.locator('img[src^="data:image/png;base64,"]').waitFor();
  assert.ok(await foot.getByText('Read-only', { exact: true }).isVisible());
  assert.equal(await text.count(), 0, 'an image has no text box to edit');
  await putAway(page);
  // A file named like an image that is not one says so, from the daemon's answer.
  await panel.locator('[data-file="proj/fake.png"]').click();
  await ed.getByText('Not a PNG, JPEG, GIF or WebP image. P9 checks the file\'s first bytes, not its name.').waitFor();
  await putAway(page);
  // The Workspace scope lists the workspace and is kept.
  await panel.getByRole('button', { name: 'Workspace' }).click();
  await where.getByText('Workspace', { exact: true }).waitFor();
  await panel.locator('[data-file="top.md"]').waitFor();
  assert.equal(await page.evaluate(() => localStorage.getItem('eh-file-scope')), 'workspace');
  await panel.getByRole('button', { name: 'Current project' }).click();
  // A chat in a P9 project: its own files, by id, read-only.
  await page.getByText('Old chat', { exact: true }).click(); // its own tabs: none yet
  await page.click('[data-slot="workspace-folder-btn"]');
  await where.getByText('Plans / files', { exact: true }).waitFor();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).click();
  await fileTextIs(page, 'the plan');
  assert.ok(await fileReadOnly(page), 'a project file is read-only');
  assert.ok(await foot.getByText('Read-only', { exact: true }).isVisible());
  await ed.getByText('plan.md', { exact: true }).first().waitFor();
  // Switching chats switches Current project both ways: back to the folder project's chat, then again to the P9 one.
  await putAway(page);
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await where.getByText('proj', { exact: true }).waitFor();
  await panel.locator('[data-file="proj/README.md"]').waitFor();
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  await where.getByText('Plans / files', { exact: true }).waitFor();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).click();
  await fileTextIs(page, 'the plan');
  // At phone width the panel is in the cards' drawer, and the editor opens over it.
  await putAway(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await page.click('[data-slot="workspace-folder-btn"]'); // no tabs at this width: the card
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).click();
  await fileTextIs(page, 'the plan');
  assert.equal(await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).getAttribute('aria-current'), 'true', 'the open file is marked in the tree');
  await page.waitForFunction(() => document.querySelector('[data-slot="file-editor"]').getAnimations().every(a => a.playState === 'finished'));
  assert.ok(await text.isVisible(), 'the editor shows over the drawer');
  // A refused save's notice leaves the editor's Save and Discard in reach.
  await putAway(page);
  if (!(await panel.isVisible())) await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await panel.getByRole('button', { name: 'Workspace' }).click();
  await panel.locator('[data-file="top.md"]').click();
  await fileTextIs(page, 'top');
  await page.evaluate(() => window.__answers.push({ status: 500, body: { error: 'EACCES' } }));
  await fillFile(text, 'top, edited');
  await text.press('Control+s');
  await toast('Could not save top.md: no permission to write it (EACCES). Your text is still here.');
  await foot.getByRole('button', { name: 'Save' }).click({ trial: true, timeout: 3000 });
  await foot.getByRole('button', { name: 'Discard' }).click({ trial: true, timeout: 3000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-editor-phone ' + (await page.screenshot()).toString('base64'));
  assert.deepEqual(errors, []);
});

// The Files panel's New file, New folder, rename and delete: each one guarded route through window.p9.mission (fileMake,
// fileRename, fileRemove), a name with a slash or .. refused before it is sent, the route's refusal shown in words in the
// ask, one request per click, delete asked first and sent with the hash of the bytes read just then, a draft moved with its
// file's new name, and none of it on a project's own files.
test('/next Files panel: New file, New folder, rename and delete go through the guarded routes, ask first and show refusals', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const P3 = '44444444-4444-4444-8444-444444444444', PNG = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==';
  const list = LIST.map(c => c.id === B ? { ...c, project: P3 } : c);
  await page.addInitScript(({ list, history, P3, PNG }) => {
    window.__calls = []; window.__answers = [];
    window.__dirs = { proj: [{ name: 'src', dir: true }, { name: 'README.md', dir: false }, { name: 'logo.png', dir: false }], 'proj/src': [], '': [{ name: 'proj', dir: true }] };
    window.__disk = { 'proj/README.md': { content: '# Hi', hash: 'a'.repeat(64) } };
    const parent = (p) => p.split('/').slice(0, -1).join('/'), base = (p) => p.split('/').pop();
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'linked', folder: 'proj' } }, { id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'list') return window.__dirs[body.path] ? { status: 200, body: { entries: window.__dirs[body.path] } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'projectList') return { status: 200, body: { entries: [{ name: 'plan.md', dir: false }] } };
        if (action === 'read') return window.__disk[body.path] ? { status: 200, body: window.__disk[body.path] } : { status: 404, body: { error: 'not-found' } };
        if (action === 'image') return { status: 200, body: { mimeType: 'image/png', data: PNG } };
        if (!action.startsWith('file')) return { status: 400, body: { error: 'request-refused' } };
        window.__calls.push([action, body]);
        const a = window.__answers.shift();
        if (a === 'hold') return new Promise(r => { window.__release = r; });
        if (a) return a;
        const dir = window.__dirs[parent(body.path)];
        if (action === 'fileMake') { dir.push({ name: base(body.path), dir: body.folder }); if (body.folder) window.__dirs[body.path] = []; return { status: 201, body: { kind: 'created' } }; }
        if (action === 'fileRename') { dir.find(e => e.name === base(body.path)).name = base(body.to); window.__disk[body.to] = window.__disk[body.path]; return { status: 200, body: { kind: 'moved' } }; }
        dir.splice(dir.findIndex(e => e.name === base(body.path)), 1);
        return { status: 200, body: { kind: 'removed' } };
      },
    };
  }, { list, history: HISTORY, P3, PNG });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
  const panel = page.locator('[data-slot="files-panel"]'), where = panel.locator('[data-slot="files-where"]');
  const ask = page.locator('[data-slot="file-name-ask"]'), name = ask.getByRole('textbox', { name: 'Name' }), note = ask.locator('[data-slot="file-ask-note"]');
  const del = page.locator('[data-slot="file-delete-ask"]');
  const calls = () => page.evaluate(() => window.__calls);
  const menu = async (p, item) => { await panel.locator(`[data-file="${p}"], [data-dir="${p}"]`).hover(); await panel.getByRole('button', { name: 'More for ' + p.split('/').pop() }).click(); await page.getByRole('menuitem', { name: item }).click(); };
  await page.click('[data-slot="workspace-folder-btn"]');
  await where.getByText('proj', { exact: true }).waitFor();
  await panel.locator('[data-file="proj/README.md"]').waitFor();
  // New file in the shown folder: a slash or .. is refused before anything is sent; a good name is made and listed.
  await panel.getByRole('button', { name: 'New file' }).click();
  // A name over 255 bytes (100 three-byte characters) is refused too: file systems count bytes, not characters.
  for (const bad of ['a/b.md', '..', 'a\\b', '語'.repeat(100)]) {
    await name.fill(bad);
    await ask.getByRole('button', { name: 'Create' }).click();
    await note.getByText(/one name, with no \/ or \\/).waitFor();
  }
  assert.deepEqual(await calls(), [], 'a bad name never reaches the route');
  await name.fill('new.md');
  await ask.getByRole('button', { name: 'Create' }).click();
  await ask.waitFor({ state: 'detached' });
  await panel.locator('[data-file="proj/new.md"]').waitFor();
  // New folder from a folder's menu: made inside it, and the folder opens to show it.
  await menu('proj/src', 'New folder…');
  await name.fill('lib');
  await ask.getByRole('button', { name: 'Create' }).click();
  await panel.locator('[data-dir="proj/src/lib"]').waitFor();
  assert.deepEqual(await calls(), [['fileMake', { path: 'proj/new.md', folder: false }], ['fileMake', { path: 'proj/src/lib', folder: true }]]);
  // A double click sends one request.
  await page.evaluate(() => window.__answers.push('hold'));
  await panel.getByRole('button', { name: 'New folder' }).click();
  await name.fill('twice');
  await ask.getByRole('button', { name: 'Create' }).dblclick();
  await page.evaluate(() => window.__release({ status: 201, body: { kind: 'created' } }));
  await ask.waitFor({ state: 'detached' });
  assert.equal((await calls()).filter(([a, b]) => a === 'fileMake' && b.path === 'proj/twice').length, 1, 'one request for a double click');
  // A draft, then rename onto a taken name: the route's refusal shows in the ask, which stays open; then a free name.
  await panel.locator('[data-file="proj/README.md"]').click();
  const text = page.locator('[data-slot="file-text"]');
  await fileTextIs(page, '# Hi');
  await fillFile(text, '# Hi, draft');
  await putAway(page);
  await menu('proj/README.md', 'Rename…');
  assert.equal(await name.inputValue(), 'README.md', 'the rename starts from the name');
  await page.evaluate(() => window.__answers.push({ status: 409, body: { error: 'file-exists' } }));
  await name.fill('new.md');
  await ask.getByRole('button', { name: 'Rename' }).click();
  await note.getByText('Not renamed: that name is taken.').waitFor();
  await name.fill('NOTES.md');
  await fadesWhole(page, 'file-name-ask', () => ask.getByRole('button', { name: 'Rename' }).click());
  await panel.locator('[data-file="proj/NOTES.md"]').waitFor();
  assert.equal(await panel.locator('[data-file="proj/README.md"]').count(), 0);
  assert.deepEqual((await calls()).filter(([a]) => a === 'fileRename').at(-1), ['fileRename', { path: 'proj/README.md', to: 'proj/NOTES.md' }]);
  await panel.locator('[data-file="proj/NOTES.md"]').click();
  await fileTextIs(page, '# Hi, draft');
  await putAway(page);
  // Delete asks first, says the draft goes too; Cancel sends nothing.
  await menu('proj/NOTES.md', 'Delete…');
  await del.getByText(/unsaved changes/).waitFor();
  await del.getByRole('button', { name: 'Cancel' }).click();
  assert.equal((await calls()).filter(([a]) => a === 'fileRemove').length, 0, 'Cancel deletes nothing');
  // A file changed on disk since it was read: refused, said in the ask; then deleted with the hash read just then.
  await menu('proj/NOTES.md', 'Delete…');
  await page.evaluate(() => window.__answers.push({ status: 409, body: { kind: 'changed' } }));
  await del.getByRole('button', { name: 'Delete', exact: true }).click();
  await del.getByText('Not deleted: it changed on disk since it was read.').waitFor();
  await del.getByRole('button', { name: 'Delete', exact: true }).click();
  await panel.locator('[data-file="proj/NOTES.md"]').waitFor({ state: 'detached' });
  assert.deepEqual((await calls()).filter(([a]) => a === 'fileRemove').at(-1), ['fileRemove', { path: 'proj/NOTES.md', hash: 'a'.repeat(64) }]);
  // A picture is deleted with the hash of its bytes; Delete permanently sends permanent.
  await menu('proj/logo.png', 'Delete…');
  await fadesWhole(page, 'file-delete-ask', () => del.getByRole('button', { name: 'Delete permanently' }).click());
  await panel.locator('[data-file="proj/logo.png"]').waitFor({ state: 'detached' });
  const { createHash } = await import('node:crypto');
  assert.deepEqual((await calls()).at(-1), ['fileRemove', { path: 'proj/logo.png', hash: createHash('sha256').update(Buffer.from(PNG, 'base64')).digest('hex'), permanent: true }]);
  // A folder's menu has no rename or delete (the routes act on one file).
  await panel.locator('[data-dir="proj/src"]').hover();
  await panel.getByRole('button', { name: 'More for src' }).click();
  await page.getByRole('menuitem').first().waitFor();
  assert.deepEqual(await page.getByRole('menuitem').allInnerTexts(), ['New file…', 'New folder…']);
  await page.keyboard.press('Escape');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-edit ' + (await page.screenshot()).toString('base64'));
  // A project's own files: no New buttons, no menus.
  await page.getByText('Old chat', { exact: true }).click();
  await page.click('[data-slot="workspace-folder-btn"]');
  await where.getByText('Plans / files', { exact: true }).waitFor();
  await panel.locator(`[data-file=":project-files/${P3}/plan.md"]`).waitFor();
  assert.equal(await panel.getByRole('button', { name: /^(New file|New folder|More for)/ }).count(), 0, 'a project\'s own files are not changed here');
  assert.deepEqual(errors, []);
});

// The Files panel's own Send files (the old screen's #xferBtn): the shown folder goes to the same folder on the remote, through
// move.tsx's files ask (with the Syncthing warning), the send's bar, and Sent / Nothing to send / a refusal's words. Only on
// the desktop's local window, never for a project's own files; the move chunk loads on the first press.
test('/next Files panel: Send files asks, sends with its bar, says what was sent, and is shown only for a local desktop folder', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const errors = [];
  const P3 = '44444444-4444-4444-8444-444444444444';
  const list = LIST.map(c => c.id === B ? { ...c, project: P3 } : c);
  const plan = { id: '55555555-5555-4555-8555-555555555555', host: 'box', folder: 'proj', kind: 'conflict', asked: 2, deletes: 1, send: 3, sendBytes: 3 * 1048576, same: 10, protectedSkipped: 2, unverifiedSkipped: 1,
    syncthing: { laptop: [], server: ['docs'] }, summary: { laptopNewer: 1, serverNewer: 1 }, list: [{ path: 'a.txt', text: 'newer here' }], deleteList: ['gone.txt'] };
  const open = async (xfer, status = null) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, colorScheme: "dark" });
    const scripts = [];
    page.on('request', q => q.url().endsWith('.js') && scripts.push(q.url()));
    page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ list, history, P3, plan, xfer, status }) => {
      window.__calls = []; window.__plan = plan; window.__run = 'hold'; window.__xfer = null;
      const keep = (name, answer) => async (...args) => { window.__calls.push([name, ...args]); return answer(...args); };
      window.p9 = {
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'linked', folder: 'proj' } }, { id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
          return new Promise(() => {});
        },
        mission: keep('mission', (action, body) => action === 'list' ? { status: 200, body: { entries: [{ name: 'README.md', dir: false }] } } : action === 'projectList' ? { status: 200, body: { entries: [] } } : { status: 400, body: { error: 'request-refused' } }),
        server: keep('server', (...a) => a.length ? { ok: true } : { host: null, last: 'box' }),
        sendToServer: keep('sendToServer', () => ({ status: 200, body: {} })), cancelMove: async () => ({ ok: true }), onMove: () => {},
      };
      if (status) window.p9.getStatus = async () => status;
      if (xfer) Object.assign(window.p9, {
        xferPlan: keep('xferPlan', (...a) => typeof window.__plan === 'function' ? window.__plan(...a) : window.__plan),
        xferFolders: keep('xferFolders', async (kind) => kind === 'folders' ? { status: 403, body: { error: 'unrestricted-only' } } : { status: 200, body: { entries: [{ name: 'app', dir: true }] } }),
        xferRun: keep('xferRun', () => window.__run === 'hold' ? new Promise(r => { window.__done = r; }) : window.__run),
        onXfer: (fn) => { window.__xfer = fn; },
      });
    }, { list, history: HISTORY, P3, plan, xfer, status });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-reply]').first().waitFor({ timeout: 15000 });
    await page.click('[data-slot="workspace-folder-btn"]');
    await page.locator('[data-slot="files-panel"] [data-slot="files-where"]').getByText('proj', { exact: true }).waitFor();
    return { page, scripts };
  };
  const calls = (page, name) => page.evaluate(n => window.__calls.filter(c => c[0] === n).map(c => c.slice(1)), name);
  const chunk = scripts => scripts.filter(u => /\/move\.[^/]*\.js$/.test(u)).length;

  const { page, scripts } = await open(true);
  const panel = page.locator('[data-slot="files-panel"]'), btn = panel.locator('[data-slot="files-send"]'), ask = page.locator('[data-slot="xfer-ask"]');
  await btn.waitFor();
  assert.equal(await btn.textContent(), 'Send files');
  assert.match(await btn.getAttribute('title'), /^Copy proj to the same folder on box over P9's own tunnel/);
  assert.equal(chunk(scripts), 0, 'the move chunk waits for the first press');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-button ' + (await page.screenshot()).toString('base64'));

  // A plan that asks: the files that differ, the delete and the Syncthing warning; no "the chat moves".
  await btn.click();
  await ask.getByText('Files changed on both sides', { exact: true }).waitFor();
  assert.equal(chunk(scripts), 1);
  assert.deepEqual(await calls(page, 'xferPlan'), [['proj']]);
  assert.ok(await ask.getByText(/^proj on box: 3 files to send \(3\.0 MiB\)\./).isVisible());
  assert.match(await ask.locator('[data-slot="dialog-description"]').innerText(), /2 protected files skipped, 1 file could not be compared/);
  assert.match(await ask.locator('[data-xfer-syncthing]').innerText(), /Syncthing already syncs this folder.*docs \(server\)/s);
  assert.equal(await btn.isDisabled(), true, 'one send at a time from the panel');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-ask ' + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
  await ask.getByRole('checkbox', { name: /Delete on the remote too/ }).click();
  await ask.getByRole('button', { name: 'Keep the remote\'s' }).click();
  // The send: its bar from main's p9:xfer events (another send's are not drawn), then what was done.
  await ask.getByText('Sending to box', { exact: true }).waitFor();
  assert.deepEqual(await calls(page, 'xferRun'), [[plan.id, 'server', true]]);
  assert.equal(await calls(page, 'sendToServer').then(c => c.length), 0, 'no chat moves');
  await page.evaluate(id => { window.__xfer({ id: 'other', sent: 9, total: 10 }); window.__xfer({ id, sent: 1048576, total: 2621440 }); }, plan.id);
  await ask.getByText('1.0 MiB of 2.5 MiB', { exact: true }).waitFor();
  const reads = (await calls(page, 'mission')).filter(c => c[0] === 'list').length;
  await page.evaluate(() => window.__done({ sent: 2, received: 1, deletedOnServer: 1, deletedHere: 0, kept: 1 }));
  await ask.getByText('Sent', { exact: true }).waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-protected-done ' + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
  assert.ok(await ask.getByText('2 sent, 2 protected files skipped, 1 file could not be compared, 1 taken from the remote, 1 deleted on the remote, 1 old copy kept in recovery.', { exact: true }).isVisible());
  await page.waitForFunction(n => window.__calls.filter(c => c[0] === 'mission' && c[1] === 'list').length > n, reads);
  assert.equal(await btn.isDisabled(), false);
  await ask.getByRole('button', { name: 'Close' }).click();
  await ask.waitFor({ state: 'detached' });

  // Nothing to ask and nothing to send: said so, nothing run.
  await page.evaluate(p => { window.__plan = { ...p, asked: 0, deletes: 0, send: 0, syncthing: { laptop: [], server: [] } }; }, plan);
  await btn.click();
  await ask.getByText('Nothing to send', { exact: true }).waitFor();
  assert.ok(await ask.getByText('No eligible files need sending. 2 protected files skipped, 1 file could not be compared.', { exact: true }).isVisible());
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-protected-nothing ' + (await page.screenshot({ animations: 'disabled' })).toString('base64'));
  await ask.getByRole('button', { name: 'Close' }).click();
  // Nothing to ask: sent at once; a limit's refusal names its Setting.
  await page.evaluate(p => { window.__plan = { ...p, asked: 0, deletes: 0, syncthing: { laptop: [], server: [] } }; window.__run = { error: 'limit', setting: 'fileMiB', message: 'One file is over the 512 MiB limit.' }; }, plan);
  await btn.click();
  await ask.getByText('One file is over the 512 MiB limit.', { exact: true }).waitFor();
  assert.deepEqual((await calls(page, 'xferRun')).at(-1), [plan.id, null, false]);
  assert.equal(await ask.getByRole('button', { name: 'Open Settings' }).count(), 1);
  await ask.getByRole('button', { name: 'Close' }).click();
  // A plan main refuses: its words.
  await page.evaluate(() => { window.__plan = { error: 'no-server', message: 'No remote yet: add one in Settings > Remote Connect first.' }; });
  await btn.click();
  await ask.getByText('No remote yet: add one in Settings > Remote Connect first.', { exact: true }).waitFor();
  await ask.getByRole('button', { name: 'Close' }).click();
  // While main plans, a dialog says so. A folder the remote lacks: the server folder picker, then the plan again to the folder picked.
  await page.evaluate(p => { window.__plan = (folder, to) => new Promise(r => { window.__planned = () => r(to !== undefined ? { ...p, asked: 0, deletes: 0, send: 0, syncthing: { laptop: [], server: [] } }
    : { error: 'pick-folder', message: 'The remote has no folder proj.' }); }); }, plan);
  await btn.click();
  await ask.getByText('Checking proj…', { exact: true }).waitFor();
  await page.evaluate(() => window.__planned());
  const pick = page.locator('[data-slot="remote-folders"]');
  await pick.getByText('Choose where the files go on the remote', { exact: true }).waitFor();
  await pick.getByText('The remote has no folder proj.', { exact: true }).waitFor();
  await pick.getByRole('button', { name: 'Select' }).click();
  await ask.getByText('Checking proj…', { exact: true }).waitFor(); // the plan again, with the folder picked, says so too
  await page.evaluate(() => window.__planned());
  await ask.getByText('Nothing to send', { exact: true }).waitFor();
  assert.equal((await calls(page, 'xferPlan')).at(-1).length, 2, 'the plan again, with the folder picked');
  await ask.getByRole('button', { name: 'Close' }).click();
  // A P9 project's own files: no Send files.
  await page.getByText('Old chat', { exact: true }).click();
  await page.click('[data-slot="workspace-folder-btn"]');
  await panel.locator('[data-slot="files-where"]').getByText('Plans / files', { exact: true }).waitFor();
  assert.equal(await btn.count(), 0, 'not for a project\'s own files');
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  await btn.waitFor();
  // At phone width the panel is in the cards' drawer, as in the Files panel test.
  await page.setViewportSize({ width: 390, height: 844 });
  await page.getByRole('button', { name: 'Open workspace panels' }).click();
  await page.click('[data-slot="workspace-folder-btn"]');
  await btn.waitFor();
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished))); // the drawer fades in
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT files-send-phone ' + (await page.screenshot()).toString('base64'));
  await page.close();
  // A window with no Send files bridge (the phone's, or an old main): no button.
  const other = await open(false);
  await other.page.locator('[data-slot="files-panel"] [data-slot="file-tree"]').waitFor();
  assert.equal(await other.page.locator('[data-slot="files-send"]').count(), 0);
  await other.page.close();
  // A window on the remote (Remote mode): its files are the remote's own, so no Send files.
  const there = await open(true, { status: 'ok', mode: 'server', host: 'box' });
  await there.page.locator('[data-slot="files-panel"] [data-slot="file-tree"]').waitFor();
  await there.page.locator('[data-slot="files-send"]').waitFor({ state: 'detached', timeout: 5000 }); // gone once the status says Remote mode
  await there.page.close();
  assert.deepEqual(errors, []);
});

// A path in a reply (chat-paths.mjs marks it; the daemon finds it through chatPaths) is a link; a click or Enter opens it in
// the Files editor: a workspace file by its path, a file outside the workspace by its real path, a project's own file
// read-only by its project. A path the daemon no longer finds says so and stops being a link; one it never found stays text.
test('/next: a path in a reply opens in the Files editor, at its line; one gone since the reply says so and stops being a link', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const P3 = '44444444-4444-4444-8444-444444444444';
  const list = LIST.map(c => c.id === A ? { ...c, project: P3 } : c);
  const history = [ev(1, A, 'user', { text: 'Where is it?' }),
    chunk(2, A, 'See `docs/plan.md`, `/srv/out/notes.txt`, `brief.md`, `old/gone.txt`, `docs/long.txt:30` and `not/here.md`.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' }),
    chunk(4, B, 'Also `brief.md`.'), ev(5, B, 'turn-end', { stopReason: 'end_turn' })];
  await page.addInitScript(({ list, history, P3 }) => {
    window.__asked = []; window.__reads = [];
    window.__found = { 'docs/plan.md': { type: 'text', rel: 'docs/plan.md' }, '/srv/out/notes.txt': { type: 'text', real: '/srv/out/notes.txt' },
      'brief.md': { type: 'text', rel: 'brief.md', project: true }, 'old/gone.txt': { type: 'text', rel: 'old/gone.txt' }, 'docs/long.txt:30': { type: 'text', rel: 'docs/long.txt', line: 30 } };
    const disk = { 'docs/plan.md': 'the plan', '/srv/out/notes.txt': 'outside notes', 'docs/long.txt': Array.from({ length: 60 }, (_, i) => 'line ' + (i + 1)).join('\n') };
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [{ id: P3, name: 'Plans', work: { kind: 'p9', folder: null } }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 5 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 5 } };
        if (action === 'chatPaths') { window.__asked.push([body.id, ...body.paths]); return { status: 200, body: { found: body.paths.filter(p => window.__found[p]).map(p => ({ text: p, real: '/w/' + p, ...window.__found[p] })) } }; }
        return new Promise(() => {});
      },
      mission: async (action, body) => {
        if (action === 'read' || action === 'projectRead') window.__reads.push([action, body.project ?? '', body.path]);
        if (action === 'read') return disk[body.path] !== undefined ? { status: 200, body: { content: disk[body.path], hash: 'h' } } : { status: 404, body: { error: 'not-found' } };
        if (action === 'projectRead') return body.project === P3 && body.path === 'brief.md' ? { status: 200, body: { content: 'the brief', hash: 'b' } } : { status: 404, body: { error: 'not-found' } };
        return new Promise(() => {});
      },
    };
  }, { list, history, P3 });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const reply = page.locator('[data-reply]').first(), link = (p) => reply.locator(`[data-path-link][data-path="${p}"]`);
  const ed = page.locator('[data-slot="file-editor"]'), text = ed.locator('[data-slot="file-text"]');
  const toast = (w) => page.locator('[data-slot="toast-title"]', { hasText: w }).first().waitFor();
  await link('docs/plan.md').waitFor({ timeout: 15000 });
  assert.deepEqual(await page.evaluate(() => window.__asked[0]), [A, 'docs/plan.md', '/srv/out/notes.txt', 'brief.md', 'old/gone.txt', 'docs/long.txt:30', 'not/here.md'], 'the reply\'s paths, asked once, for its chat');
  assert.equal(await reply.locator('[data-path="not/here.md"]').count(), 1, 'a path the daemon did not find is still marked');
  assert.equal(await link('not/here.md').count(), 0, '... but is no link');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT reply-path-links ' + (await page.screenshot()).toString('base64'));
  // A workspace file opens by its path, in the editor.
  await link('docs/plan.md').click();
  await fileTextIs(page, 'the plan');
  await ed.getByText('docs/plan.md', { exact: true }).first().waitFor();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT reply-path-editor ' + (await page.screenshot()).toString('base64'));
  await putAway(page);
  // Outside the workspace (Unrestricted mode): by its real path, opened with Enter.
  await link('/srv/out/notes.txt').focus();
  await page.keyboard.press('Enter');
  await fileTextIs(page, 'outside notes');
  await putAway(page);
  // A project's own file: read by the chat's project, read-only.
  await link('brief.md').click();
  await fileTextIs(page, 'the brief');
  assert.ok(await fileReadOnly(page), 'a project file is read-only');
  await putAway(page);
  // A path with a line: the editor opens with the cursor on that line, scrolled to it.
  await link('docs/long.txt:30').click();
  await page.waitForFunction(() => document.querySelector('[data-slot="file-editor"] .cm-scroller')?.scrollTop > 0);
  const at = await text.evaluate(t => ({ line: document.getSelection().anchorNode.parentElement.closest('.cm-line')?.textContent, top: t.closest('.cm-scroller').scrollTop, focused: document.activeElement === t }));
  assert.equal(at.line, 'line 30', 'the cursor is on line 30');
  assert.ok(at.top > 0 && at.focused, 'scrolled to it, in focus: ' + JSON.stringify(at));
  await putAway(page);
  assert.deepEqual(await page.evaluate(() => window.__reads), [['read', '', 'docs/plan.md'], ['read', '', '/srv/out/notes.txt'], ['projectRead', P3, 'brief.md'], ['read', '', 'docs/long.txt']]);
  // Gone since the reply: the click asks again, says so, opens nothing, and the link goes.
  await page.evaluate(() => { delete window.__found['old/gone.txt']; });
  await link('old/gone.txt').click();
  await toast('old/gone.txt is not there any more.');
  await link('old/gone.txt').waitFor({ state: 'detached' });
  assert.equal(await ed.count(), 0, 'nothing opened');
  assert.deepEqual(await page.evaluate(() => window.__reads.length), 4, 'no read for a gone file');
  // A project's own file in a chat the store has outside any project (it left its project since): it says so, opens nothing.
  await page.getByText('Old chat', { exact: true }).first().click();
  const other = page.locator('[data-reply]').first().locator('[data-path-link][data-path="brief.md"]');
  await other.waitFor({ timeout: 15000 });
  await other.click();
  await toast("brief.md is a project's own file, and this chat is not in a project any more.");
  assert.equal(await ed.count(), 0, 'nothing opened for it');
  assert.deepEqual(await page.evaluate(() => window.__reads.length), 4, 'no read for it');
  assert.deepEqual(errors, []);
});

// A long line in a file opened from a chat wraps, as on the old screen: no sideways scroll, and the gutter keeps one number per
// line, on the first row of each wrapped line, on the desktop and at a phone's width.
test('/next: a file opened from a chat wraps its long lines, with each line number on its first row, at 1440 and 390 wide and for a reopened draft', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const history = [ev(1, A, 'user', { text: 'Where is it?' }), chunk(2, A, 'See `docs/wide.txt`.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  const wide = ['short one', 'a long line ' + 'that keeps going and going '.repeat(12) + 'end', 'third', 'x'.repeat(300), 'last'].join('\n');
  await page.addInitScript(({ list, history, wide }) => {
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
        if (action === 'chatPaths') return { status: 200, body: { found: body.paths.filter(p => p === 'docs/wide.txt').map(p => ({ text: p, real: '/w/' + p, type: 'text', rel: p })) } };
        return new Promise(() => {});
      },
      mission: async (action, body) => action === 'read' && body.path === 'docs/wide.txt' ? { status: 200, body: { content: wide, hash: 'h' } } : new Promise(() => {}),
    };
  }, { list: LIST, history, wide });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const link = page.locator('[data-reply]').first().locator('[data-path-link][data-path="docs/wide.txt"]');
  await link.waitFor({ timeout: 15000 });
  const fits = async (shot, value = wide) => {
    await link.click();
    await fileTextIs(page, value);
    const ed = page.locator('[data-slot="file-editor"]');
    await page.evaluate(() => Promise.allSettled(document.getAnimations().map((x) => x.finished))); // the dialog fades in
    const got = await ed.evaluate((e) => {
      const box = e.querySelector('.cm-scroller'), top = (x) => Math.round(x.getBoundingClientRect().top);
      const gutter = [...e.querySelectorAll('.cm-lineNumbers .cm-gutterElement')].filter(x => x.style.visibility !== 'hidden');
      const lines = [...e.querySelectorAll('.cm-line')], row = parseFloat(getComputedStyle(lines[0]).lineHeight);
      return { over: box.scrollWidth - box.clientWidth, numbers: gutter.map(x => x.textContent), apart: gutter.map((x, i) => top(x) - top(lines[i])), at: gutter.slice(1).map(x => Math.round((top(x) - top(gutter[0])) / row)) };
    });
    assert.ok(got.apart.every(x => Math.abs(x) <= 1), 'each number is level with its line: ' + JSON.stringify(got));
    assert.equal(got.over, 0, 'no sideways scroll: ' + JSON.stringify(got));
    assert.deepEqual(got.numbers, ['1', '2', '3', '4', '5'], 'one number per line, none added');
    assert.ok(got.at[1] > got.at[0] + 1 && got.at[3] > got.at[2] + 1, 'lines 2 and 4 wrap onto blank gutter rows: ' + JSON.stringify(got.at));
    if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + shot + ' ' + (await page.screenshot()).toString('base64'));
    await putAway(page);
  };
  await fits('chat-file-wrap-desktop');
  await page.setViewportSize({ width: 390, height: 844 });
  await fits('chat-file-wrap-phone');
  // A draft reopened: its text is there at once, and the gutter still wraps.
  await link.click();
  const text = page.locator('[data-slot="file-text"]');
  await fileTextIs(page, wide);
  await text.press('ControlOrMeta+End');
  await text.pressSequentially('!');
  await putAway(page);
  await fits('chat-file-wrap-draft', wide + '!');
  assert.deepEqual(errors, []);
});

// A folder in a reply opens the Files panel on Workspace with every folder down to it open; a pdf or another kind goes to
// main (window.p9.openFound), as on the old screen, with main's refusal as a toast. Without openFound (the phone, a
// browser) a pdf or another kind comes over in pieces and is shared, opened or downloaded there.
test('/next: a folder in a reply opens Files at it; a pdf or another kind goes to main, and opens on the phone without main', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const history = [ev(1, A, 'user', { text: 'Where?' }), chunk(2, A, 'See the folder `docs/deep/sub`, `doc.pdf`, `pack.zip`, `far.zip`, `big.pdf` and `slow.pdf`.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
  const open = async (main, host = 'far-host') => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
    await page.addInitScript(({ list, history, main, host }) => {
      window.__opened = []; localStorage.setItem('eh-file-scope', 'project'); sessionStorage.setItem('p9-csrf', 'token');
      const found = { 'docs/deep/sub': { type: 'dir', rel: 'docs/deep/sub' }, 'doc.pdf': { type: 'pdf', rel: 'doc.pdf' }, 'pack.zip': { type: 'other', rel: 'pack.zip' }, 'far.zip': { type: 'other', rel: 'far.zip' },
        'big.pdf': { type: 'pdf', rel: 'big.pdf' }, 'slow.pdf': { type: 'pdf', rel: 'slow.pdf' } };
      const tree = { '': ['docs/', 'top.txt'], docs: ['deep/'], 'docs/deep': ['sub/'], 'docs/deep/sub': ['in.txt'] };
      window.p9 = {
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
          if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 3 } };
          if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
          if (action === 'chatPaths') return { status: 200, body: { found: body.paths.filter(p => found[p]).map(p => ({ text: p, real: '/w/' + p, ...found[p] })) } };
          return new Promise(() => {});
        },
        mission: async (action, body) => action === 'list' && tree[body.path] ? { status: 200, body: { entries: tree[body.path].map(n => ({ name: n.replace('/', ''), dir: n.endsWith('/') })) } } : new Promise(() => {}),
        // pack.zip answers after 2 s, past the 1.5 s "copied here first" toast; server(): the remote main is on, or none.
        ...(main && { openFound: async (chat, text) => (window.__opened.push([chat, text]), text === 'pack.zip' && await new Promise(r => setTimeout(r, 2000)), window.__answered = (window.__answered ?? 0) + 1, text === 'far.zip' ? { opened: false, why: 'program' } : { opened: true }),
          server: async () => ({ host }) }),
      };
    }, { list: LIST, history, main, host });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    return { page, errors, link: (p) => page.locator('[data-reply]').first().locator(`[data-path-link][data-path="${p}"]`) };
  };
  const { page, errors, link } = await open(true);
  await link('docs/deep/sub').waitFor({ timeout: 15000 });
  await link('docs/deep/sub').click();
  const panel = page.locator('[data-slot="files-panel"]');
  await panel.locator('[data-file="docs/deep/sub/in.txt"]').waitFor({ timeout: 10000 });
  assert.deepEqual(await panel.locator('[data-dir]').evaluateAll(d => d.map(x => [x.dataset.dir, x.getAttribute('aria-expanded')])), [['docs', 'true'], ['docs/deep', 'true'], ['docs/deep/sub', 'true']], 'every folder down to it is open');
  assert.equal(await panel.locator('[data-slot="files-where"]').innerText(), 'Workspace', 'on the Workspace scope');
  assert.equal(await page.evaluate(() => localStorage.getItem('eh-file-scope')), 'project', 'the saved scope is left alone');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT reply-folder-files ' + (await page.screenshot()).toString('base64'));
  await link('doc.pdf').click(); await link('pack.zip').focus(); await page.keyboard.press('Enter');
  await page.waitForFunction(() => window.__opened.length === 2);
  assert.deepEqual(await page.evaluate(() => window.__opened), [[A, 'doc.pdf'], [A, 'pack.zip']], 'a pdf and another kind go to main by the chat and the words');
  // A chat on a remote: a file still coming after 1.5 s says so.
  await page.locator('[data-slot="toast-title"]', { hasText: 'pack.zip is opening: a file on the server is copied here first.' }).first().waitFor({ timeout: 5000 });
  await link('far.zip').click();
  await page.locator('[data-slot="toast-title"]', { hasText: 'far.zip did not open: P9 never runs a program from a link.' }).first().waitFor();
  assert.deepEqual(errors, []);
  // On this computer (main names no remote) a slow open copies nothing, so it says nothing while it opens.
  const here = await open(true, null);
  await here.link('pack.zip').waitFor({ timeout: 15000 });
  await here.link('pack.zip').click();
  await here.page.waitForFunction(() => window.__answered === 1, null, { timeout: 5000 });
  assert.equal(await here.page.locator('[data-slot="toast-title"]', { hasText: 'is opening' }).count(), 0, 'no "copied here first" toast for a chat on this computer');
  assert.deepEqual(here.errors, []);
  // No main (the phone): a pdf and another kind are links too. The daemon's pieces (two for doc.pdf) are put together here,
  // typed by the kind; with no file share a pdf opens in a new tab and another kind downloads.
  const plain = await open(false), pg = plain.page, pdf = '%PDF-1.4 ' + 'x'.repeat(100), pieces = [];
  await pg.route('**/chat/*/found-piece', async (route) => {
    const { text, offset } = route.request().postDataJSON(); pieces.push([text, offset, route.request().headers()['x-p9-csrf']]);
    if (text === 'far.zip') return route.fulfill({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: 'program' }) });
    if (text === 'slow.pdf') await new Promise(r => setTimeout(r, 1300));
    const all = text === 'pack.zip' ? 'PK zip' : pdf, part = offset ? all.slice(offset) : text === 'doc.pdf' ? all.slice(0, 40) : all;
    const size = text === 'big.pdf' ? 70 * 1024 * 1024 : all.length;
    route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify({ status: 200, bytes: part.length, data: Buffer.from(part).toString('base64'), size, mtimeMs: 1, ctimeMs: 1, ino: 1, type: text.endsWith('.zip') ? 'other' : 'pdf', name: text }) });
  });
  await pg.evaluate(() => {
    window.__got = [];
    const keep = (how, url, name) => fetch(url).then(r => r.blob()).then(async b => window.__got.push([how, name, b.type, await b.text()]));
    HTMLAnchorElement.prototype.click = function () { if (this.href.startsWith('blob:')) keep(this.download ? 'download' : 'tab ' + this.target + ' ' + this.rel, this.href, this.download); };
  });
  const got = (n) => pg.waitForFunction((n) => window.__got.length === n, n, { timeout: 10000 }).then(() => pg.evaluate(() => window.__got.splice(0)));
  const toastSays = (words) => pg.locator('[data-slot="toast-title"]', { hasText: words }).first().waitFor({ timeout: 10000 });
  await plain.link('pack.zip').waitFor({ timeout: 15000 });
  await plain.link('doc.pdf').click();
  assert.deepEqual(await got(1), [['tab _blank noopener', '', 'application/pdf', pdf]], 'the pdf, from its two pieces, opens in a new tab');
  assert.deepEqual(pieces.splice(0), [['doc.pdf', 0, 'token'], ['doc.pdf', 40, 'token']], 'asked in pieces, with the CSRF token');
  await plain.link('pack.zip').click();
  assert.deepEqual(await got(1), [['download', 'pack.zip', 'application/octet-stream', 'PK zip']], 'another kind downloads, never typed by its name');
  // A slow pdf has spent the tap, so a new tab would be blocked: the toast's button opens it.
  await plain.link('slow.pdf').click();
  // dispatchEvent: the toast stack is still moving in as the new toast lands, so a pointer click waits on it.
  await pg.locator('[data-slot="toast-action"]', { hasText: 'Open slow.pdf' }).first().dispatchEvent('click', null, { timeout: 10000 });
  assert.deepEqual(await got(1), [['tab _blank noopener', '', 'application/pdf', pdf]], 'a slow pdf opens from the button');
  pieces.splice(0);
  await plain.link('far.zip').click(); await toastSays('far.zip did not open: P9 never runs a program from a link.');
  await plain.link('big.pdf').click(); await toastSays('big.pdf is over 64 MiB, so it opens in the P9 desktop app.');
  assert.equal(await plain.page.locator('[data-slot="file-editor"]').count(), 0, 'no editor for a pdf');
  // Where files can be shared, the share sheet gets the file. A share refused for want of a fresh tap, or a fetch that took
  // over a second, puts the share on a toast's button; a closed sheet says nothing.
  await pg.evaluate(() => {
    window.__shared = []; window.__deny = [];
    navigator.canShare = (d) => d?.files?.length === 1;
    navigator.share = async ({ files: [f] }) => { const no = window.__deny.shift(); if (no) throw new DOMException('no', no); window.__shared.push([f.name, f.type, await f.text()]); };
  });
  const shared = (n) => pg.waitForFunction((n) => window.__shared.length === n, n, { timeout: 10000 }).then(() => pg.evaluate(() => window.__shared.splice(0)));
  await plain.link('doc.pdf').click();
  assert.deepEqual(await shared(1), [['doc.pdf', 'application/pdf', pdf]]);
  await pg.evaluate(() => window.__deny.push('NotAllowedError'));
  await plain.link('doc.pdf').click();
  await pg.locator('[data-slot="toast-action"]', { hasText: 'Open doc.pdf' }).first().dispatchEvent('click', null, { timeout: 10000 });
  assert.deepEqual(await shared(1), [['doc.pdf', 'application/pdf', pdf]], 'the toast button shares it');
  await plain.link('slow.pdf').click();
  await pg.locator('[data-slot="toast-action"]', { hasText: 'Open slow.pdf' }).first().dispatchEvent('click', null, { timeout: 10000 });
  assert.deepEqual(await shared(1), [['slow.pdf', 'application/pdf', pdf]], 'a slow fetch shares from the button');
  await pg.evaluate(() => window.__deny.push('AbortError'));
  await plain.link('doc.pdf').click();
  await pg.waitForFunction(() => !window.__deny.length);
  await pg.waitForTimeout(300);
  assert.equal(await pg.locator('[data-slot="toast-title"]', { hasText: 'doc.pdf did not open' }).count(), 0, 'a closed sheet says nothing');
  assert.deepEqual(await pg.evaluate(() => window.__got.length), 0, 'and nothing opens instead');
  // The browser logs far.zip's refusal (403) as a failed load; nothing else.
  assert.deepEqual(plain.errors.filter(e => !e.includes('status of 403')), []);
});

// The first start after an update says so on /next too, as the old screen does: the version, one line per change and the
// full list's link. Close closes it and a reload does not bring it back (main answers once per start).
test('/next in the desktop app says what is new after an update, once', { timeout: 120000 }, async t => {
  const { _electron } = await import('@playwright/test');
  const { daemon } = await import('./helpers.mjs');
  const { mkdtemp, mkdir, rm, writeFile } = await import('node:fs/promises');
  const { existsSync } = await import('node:fs');
  const os = await import('node:os');
  const instance = await daemon(t);
  const dir = await mkdtemp(path.join(os.tmpdir(), 'p9-next-news-'));
  const profile = path.join(dir, 'profile'), opened = path.join(dir, 'opened');
  await mkdir(profile);
  await writeFile(path.join(profile, 'p9-version.txt'), '0.1.5');
  await writeFile(path.join(dir, 'open'), '#!/bin/sh\necho "$1" > ' + JSON.stringify(opened) + '\n', { mode: 0o755 });
  const { version } = JSON.parse(await readFile(path.join(root, 'package.json'), 'utf8'));
  const env = { ...process.env, P9_NEXT: '1', P9_OPEN_URL: path.join(dir, 'open') }; delete env.ELECTRON_RUN_AS_NODE;
  let app, proc;
  const within = (p, ms) => { let timer; return Promise.race([p, new Promise(r => { timer = setTimeout(r, ms); })]).finally(() => clearTimeout(timer)); };
  t.after(async () => {
    if (app) await within(app.close().catch(() => {}), 15000);
    if (proc && proc.exitCode === null && proc.signalCode === null) { const gone = new Promise(r => proc.once('exit', r)); proc.kill('SIGKILL'); await within(gone, 5000); }
    await rm(dir, { recursive: true, force: true });
  });
  app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, timeout: 20000 });
  proc = app.process();
  const page = await app.firstWindow();
  const dlg = page.locator('[data-slot="whats-new"]');
  await dlg.waitFor({ timeout: 30000 }).catch(async e => { throw new Error(`${e.message}\nurl: ${page.url()}`); });
  assert.equal(page.url(), 'p9://app/next/index.html');
  assert.equal(await dlg.getByRole('heading').textContent(), 'Updated to ' + version);
  const { WHATS_NEW } = await import('../apps/web/src/whats-new.mjs');
  const changes = WHATS_NEW.version === version ? WHATS_NEW.changes : [];
  assert.equal(await dlg.locator('p').first().textContent(), `P9 went from 0.1.5 to ${version}.${changes.length ? ' What changed:' : ''}`);
  assert.deepEqual(await dlg.locator('li').allTextContents(), changes);
  await page.evaluate(() => Promise.allSettled(document.getAnimations().map(a => a.finished)));
  const png = await page.screenshot();
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT whats-new ' + png.toString('base64'));
  // A long list scrolls inside the window: its title and buttons stay on the screen.
  const box = await dlg.boundingBox(), high = await page.evaluate(() => innerHeight);
  assert.ok(box.y >= 0 && box.y + box.height <= high, `the window is ${JSON.stringify(box)} on a screen ${high} tall`);
  await dlg.getByRole('button', { name: 'Full list of changes' }).click();
  for (const end = Date.now() + 10000; Date.now() < end && !existsSync(opened); await new Promise(r => setTimeout(r, 100)));
  assert.equal((await readFile(opened, 'utf8')).trim(), 'https://github.com/JudgeBreddd/p9/releases/tag/v' + version);
  await dlg.getByRole('button', { name: 'Close' }).click();
  await dlg.waitFor({ state: 'detached' });
  assert.equal(await readFile(path.join(profile, 'p9-version.txt'), 'utf8'), version, 'this version is kept as seen');
  await page.reload();
  await page.locator('[data-slot="daemon-status"]').waitFor({ timeout: 30000 });
  assert.equal(await page.evaluate(() => window.p9.whatsNew()), null, 'asked once per start');
  assert.equal(await dlg.count(), 0);
});

test('/next: the setup wizard opens itself on the first start, picks and signs in an agent, says each failure and its fix, Skip leaves the Set up row in the bell', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    // sessionStorage keeps the daemon's answers across the reload; localStorage is the page's own.
    const st = () => JSON.parse(sessionStorage.getItem('fake') || '{"writable":false,"down":0,"changes":0,"saved":[],"installs":[],"cli":false,"claude":false,"login":{},"asked":[]}');
    const put = s => sessionStorage.setItem('fake', JSON.stringify(s));
    window.fake = { get: st, put };
    { const f = st(); if (f.downNext) { f.down = f.downNext; delete f.downNext; put(f); } } // from this page's start on
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
      setSettings: async s => { const f = st(); f.saved.push(s.name); put(f); return s; },
      getStatus: async () => ({ mode: '', status: 'ok' }),
      // The usage ping in a build with an address: each call kept (a read is 'read'), the answer saved.
      ping: async (...on) => { const f = st(); f.pings = [...(f.pings || []), on.length ? on[0] : 'read']; if (on.length) { f.pingOn = on[0]; f.pingAsked = true } put(f); return { address: true, on: !!f.pingOn, asked: !!f.pingAsked }; },
      // The agent's sign-in: Claude's takes a pasted code, Codex's shows a one-time code; Cancel ends it unsigned.
      agentLogin: async (action, agent, code) => { const f = st(); f.asked.push([action, agent, code].filter(x => x !== undefined).join(' '));
        if (action === 'start') f.login[agent] = { running: true, url: true, code: agent === 'codex' ? 'ABCD-12345' : null, exit: null };
        if (action === 'code') { f.login[agent] = { running: false, exit: 0 }; f.claude = true; }
        if (action === 'stop') f.login[agent] = { running: false, exit: 1 };
        put(f); return action === 'state' ? { status: 200, body: f.login } : action === 'open' ? { status: 200, body: { opened: true } } : { status: 200, body: {} }; },
      // The desktop app (its admin install), where the sign-in can also run in a P9 terminal.
      adminInstall: async () => ({ ok: true }),
      workspaceChange: async () => { const f = st(); f.changes++; if (f.changes === 1) { put(f); return { error: 'workspace-refused' }; } f.writable = true; put(f); return { changed: true, workspace: '/work/mine' }; },
      chat: async function (action) {
        if (action === 'setup') { const f = st(); if (f.down > 0) { f.down--; put(f); return { status: 503, body: { error: 'daemon-unavailable' } }; }
          return { status: 200, body: { workspace: f.writable ? '/work/mine' : '/work/app', writable: f.writable, claude: f.claude, codex: false, agy: false, claudeCli: f.cli, codexCli: f.cli, agyCli: false, tmux: null, settingsPresent: false, found: {} } }; }
        if (action === 'agentTerminal') { const f = st(); f.asked.push('terminal ' + JSON.stringify(arguments[1])); put(f); return { status: 503, body: { error: 'terminal-unavailable', command: 'claude /login' } }; }
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code, by Anthropic.', account: 'A Claude account.', signIn: 'browser' },
          { id: 'codex', name: 'Codex', short: 'Codex', pick: 'Codex, by OpenAI.', account: 'A ChatGPT account.', signIn: 'device-code' },
          { id: 'agy', name: 'Antigravity', short: 'AGY', pick: 'Antigravity (AGY), by Google.', account: 'Sign in once in a terminal.', signIn: 'external' }] } };
        if (action === 'installAgents') { const f = st(); f.installs.push(arguments[1]); if (f.installs.length === 1) { put(f); return { status: 409, body: { error: 'agents-not-installed', detail: 'Codex is not installed on this computer. Install it in a terminal: curl -fsSL https://chatgpt.com/codex/install.sh | sh' } }; } f.cli = true; put(f); return { status: 200, body: {} }; }
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'events') return new Promise(() => {});
        return new Promise(() => {});
      } };
  });
  // The wizard's chunk refused first: the dialog says so in words, and Try again loads it.
  let refuse = true;
  await page.route(/setup-steps[^/]*\.js$/, r => refuse ? r.abort() : r.continue());
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const missing = page.locator('[data-slot="setup-missing"]'), wiz = page.locator('[data-slot="setup-wizard"]');
  await missing.waitFor({ timeout: 15000 });
  assert.match(await missing.innerText(), /The setup wizard could not load\. P9 may have been updated: reload the window, or try again\./);
  refuse = false;
  await missing.getByRole('button', { name: 'Try again' }).click();
  // It starts on the first check that fails: the folder P9 cannot write to, with its cause and fix.
  await wiz.and(page.locator('[data-step="workspace"]')).waitFor();
  assert.equal(await wiz.locator('h2').innerText(), 'Your workspace');
  assert.match(await wiz.innerText(), /Step 2 of 6/);
  assert.equal(await wiz.locator('[data-slot="wiz-workspace"]').innerText(), '/work/app');
  assert.match(await wiz.innerText(), /P9 cannot write here/);
  assert.equal(await wiz.locator('[data-slot="wiz-fail"]').count(), 1);
  // A refused change says why; the next one moves the folder and the failures go.
  await wiz.getByRole('button', { name: 'Change the folder' }).click();
  await wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: "That folder can't be the workspace." }).waitFor();
  assert.match(await wiz.innerText(), /Pick a folder of your own/);
  await wiz.getByRole('button', { name: 'Change the folder' }).click();
  await wiz.locator('[data-slot="wiz-workspace"]').filter({ hasText: '/work/mine' }).waitFor();
  assert.match(await wiz.innerText(), /✓ P9 can write here/);
  assert.equal(await wiz.locator('[data-slot="wiz-fail"]').count(), 0);
  // Which agent: nothing picked holds Continue; an agent P9 does not ship says it is not installed.
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.and(page.locator('[data-step="pick"]')).waitFor();
  assert.equal(await wiz.locator('h2').innerText(), 'Claude, Codex, AGY or several?');
  assert.match(await wiz.innerText(), /Pick one to go on, or Skip\./);
  assert.equal(await wiz.getByRole('button', { name: 'Continue' }).isDisabled(), true);
  await wiz.getByRole('button', { name: 'Pick AGY' }).click();
  assert.match(await wiz.locator('[data-slot="wiz-not-installed"]').innerText(), /^AGY is not installed\. It does not come with P9: install it, then sign in once in a terminal\.$/);
  await wiz.getByRole('button', { name: 'Remove AGY' }).click();
  await wiz.getByRole('button', { name: 'Pick Claude' }).click();
  await wiz.getByRole('button', { name: 'Pick Codex' }).click();
  assert.match(await wiz.innerText(), /P9 runs the copy installed on this computer and comes with none\. Continue checks each one you pick, and names the command that installs any that is missing\./);
  assert.equal(await wiz.locator('[data-slot="wiz-not-installed"]').count(), 0);
  // Continue sets up the two picked; a failure says its cause and fix, and Retry then Continue tries again.
  await wiz.getByRole('button', { name: 'Continue' }).click();
  const noCli = wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: 'An agent you picked is not installed on this computer, or is too old.' });
  await noCli.waitFor();
  assert.match(await noCli.innerText(), /curl -fsSL https:\/\/chatgpt\.com\/codex\/install\.sh \| sh[\s\S]*Run the command shown above in a terminal, then Retry\./);
  await wiz.getByRole('button', { name: 'Continue without it' }).waitFor();
  await noCli.getByRole('button', { name: 'Retry' }).click();
  await wiz.getByRole('button', { name: 'Continue', exact: true }).click();
  await wiz.and(page.locator('[data-step="agents"]')).waitFor();
  assert.deepEqual(await page.evaluate(() => window.fake.get().installs), [{ claude: true, codex: true, agy: false }, { claude: true, codex: true, agy: false }]);
  // Sign in: the two picked, neither signed in, Next held until one is.
  assert.equal(await wiz.locator('h2').innerText(), 'Sign in to an agent');
  assert.deepEqual(await wiz.locator('[data-slot="wiz-agent"]').evaluateAll(n => n.map(x => x.dataset.agent)), ['claude', 'codex']);
  assert.match(await wiz.innerText(), /Sign in to one to go on, or Skip\./);
  assert.equal(await wiz.getByRole('button', { name: 'Next' }).isDisabled(), true);
  // Or the agent's own sign-in in a P9 terminal: one that does not open says so, with the command to run by hand.
  assert.match(await wiz.locator('[data-agent="claude"]').innerText(), /Or sign in with Claude's own command in a P9 terminal\./);
  await wiz.getByRole('button', { name: "Run Claude's sign-in in a terminal" }).click();
  const noTerm = wiz.locator('[data-agent="claude"] [data-slot="wiz-fail"]');
  await noTerm.waitFor();
  assert.match(await noTerm.innerText(), /The terminal did not open\.[\s\S]*Run it yourself in a terminal: claude \/login/);
  assert.deepEqual((await page.evaluate(() => window.fake.get().asked)).filter(a => a.startsWith('terminal')), ['terminal {"agent":"claude","action":"login"}']);
  // Skip here: the bell keeps the Set up row, which opens the wizard again on the sign-in.
  await wiz.getByRole('button', { name: 'Skip' }).click();
  await wiz.waitFor({ state: 'hidden' });
  assert.equal(await page.evaluate(() => localStorage.getItem('p9-welcome-skipped')), '1');
  // Skipped before the You step: the usage ping was never shown, so nothing was saved as yes.
  assert.deepEqual((await page.evaluate(() => window.fake.get().pings || [])).filter(x => x !== 'read'), [], 'no ping answer before the You step');
  await page.locator('[data-slot="bell"][aria-label="Notification Center (1)"]').waitFor();
  await page.locator('[data-slot="bell"]').click();
  const row = page.locator('[data-slot="center-setup"]');
  assert.equal(await row.innerText(), 'Set up · 1 of 2 done\nagent sign-in');
  await row.click();
  await wiz.and(page.locator('[data-step="agents"]')).waitFor();
  // Codex shows its one-time code and the page to enter it on; Cancel ends it, and it says so with Retry.
  const codex = wiz.locator('[data-agent="codex"]'), claude = wiz.locator('[data-agent="claude"]');
  await codex.getByRole('button', { name: 'Sign in to Codex' }).click();
  await codex.locator('[data-slot="wiz-device-code"]').filter({ hasText: 'ABCD-12345' }).waitFor();
  assert.match(await codex.innerText(), /Your one-time code, for 15 minutes/);
  await codex.getByRole('button', { name: 'Open the sign-in page' }).click();
  await codex.getByText('Opened the sign-in page in your browser. Sign in there, then enter the code.').waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT wizard-agents ' + (await page.screenshot()).toString('base64')); }
  await codex.getByRole('button', { name: 'Cancel the Codex sign-in' }).click();
  await codex.getByText('Codex sign-in ended without signing in. Retry starts it again; finish in the browser before closing it.').waitFor();
  await codex.getByRole('button', { name: 'Retry the Codex sign-in' }).waitFor();
  // Claude waits for the browser and takes the pasted code; then it is signed in and Next goes on.
  await claude.getByRole('button', { name: 'Sign in to Claude' }).click();
  await claude.getByText('Waiting for the browser…').waitFor();
  await claude.getByLabel('Sign-in code').fill('  pasted-code ');
  await claude.getByRole('button', { name: 'Send' }).click();
  await claude.getByText('✓ Signed in').waitFor();
  assert.deepEqual((await page.evaluate(() => window.fake.get().asked)).filter(a => a !== 'state' && !a.startsWith('terminal')), ['start codex', 'open codex', 'stop codex', 'start claude', 'code claude pasted-code']);
  await claude.getByRole('button', { name: 'Sign in again to Claude' }).waitFor();
  // Your name, saved as it is left; then done lists each check.
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.getByLabel('Your name').fill('  Ada\u200b ');
  // The usage ping is asked here once, ticked, saved as yes when this step shows; unticking it saves no.
  const pingBox = wiz.getByRole('checkbox', { name: 'Send a usage ping' });
  await page.waitForFunction(() => window.fake.get().pings?.includes(true));
  await pingBox.and(page.locator('[aria-checked="true"]')).waitFor(); // ticked when asked
  await pingBox.click();
  await page.waitForFunction(() => window.fake.get().pingOn === false);
  await pingBox.and(page.locator('[aria-checked="false"]')).waitFor();
  assert.deepEqual((await page.evaluate(() => window.fake.get().pings)).filter(x => x !== 'read'), [true, false], 'asked once: one yes, then the no');
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.and(page.locator('[data-step="done"]')).waitFor();
  await page.waitForFunction(() => window.fake.get().saved.at(-1) === 'Ada');
  assert.equal(await wiz.locator('h2').innerText(), 'You are set');
  assert.match(await wiz.innerText(), /Workspace folder\s*✓ Done\s*Agent sign-in\s*✓ Done/);
  assert.ok(!/Terminal/.test(await wiz.innerText()), 'no terminal row where tmux is not used');
  await wiz.getByRole('button', { name: 'Close' }).click();
  await wiz.waitFor({ state: 'hidden' });
  await page.locator('[data-slot="bell"][aria-label="Notification Center"]').waitFor();
  // A second start: no wizard by itself; Settings → Setup opens it, and a daemon not answering says so, with Retry.
  // Set as the new page starts: closing the wizard reads the setup once more, and a late one here would use one up.
  await page.evaluate(() => { const f = window.fake.get(); f.downNext = 99; window.fake.put(f); });
  await page.reload();
  await page.locator('[data-slot="bell"]').waitFor({ timeout: 15000 });
  await page.waitForFunction(() => window.fake.get().down < 99); // the start's own read, asked again until it answers
  assert.equal(await wiz.count(), 0, 'not opened by itself after the first start');
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await wiz.getByRole('button', { name: 'Start' }).click();
  const down = wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: "P9's background service is not answering." });
  await down.waitFor();
  assert.match(await down.innerText(), /It restarts on its own\. Retry in a few seconds\./);
  await page.evaluate(() => { const f = window.fake.get(); f.down = 0; window.fake.put(f); });
  await down.getByRole('button', { name: 'Retry' }).click();
  await wiz.locator('[data-slot="wiz-workspace"]').filter({ hasText: '/work/mine' }).waitFor();
  // Back on welcome, with /setup read: no terminal where tmux is not used.
  await wiz.getByRole('button', { name: 'Back' }).click();
  assert.equal(await wiz.locator('h2').innerText(), 'Welcome to Event Horizon');
  assert.match(await wiz.innerText(), /a workspace folder it can write to and an agent you are signed in to\. About five minutes\./);
  assert.deepEqual(errors, []);
});

// P9's service still starting refuses /setup: the first start asks again until it answers, then opens the wizard, or,
// with no check failing, the folder alone, once. The mark is set by the answer, so quitting before it loses nothing.
test('/next: the first start waits for a setup that answers late, then opens the wizard once, or the folder screen when nothing is missing', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const url = `http://127.0.0.1:${server.address().port}/next/`;
  const start = async (o) => {
    const context = await browser.newContext({ viewport: { width: 1440, height: 900 } });
    t.after(() => context.close());
    const page = await context.newPage();
    page.errors = []; page.on('pageerror', e => page.errors.push(e.message));
    await page.addInitScript((o) => {
      const n = (k) => Number(sessionStorage.getItem(k) || 0);
      window.reads = () => n('reads');
      window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
        getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', nextChat: true }),
        setSettings: async s => s, getStatus: async () => ({ mode: o.mode || '', status: 'ok' }), agentLogin: async () => ({ status: 200, body: {} }),
        ...(o.phone ? {} : { workspaceChange: async () => { sessionStorage.setItem('moved', '1'); return { changed: true, workspace: '/work/mine' }; } }),
        chat: async (action) => {
          if (action === 'setup') { sessionStorage.setItem('reads', n('reads') + 1);
            if (sessionStorage.getItem('up') !== '1') return { status: 503, body: { error: 'daemon-unavailable' } };
            return { status: 200, body: { workspace: n('moved') ? '/work/mine' : o.folder || '/work/P9', writable: true, claude: !o.missing, claudeCli: true, tmux: null, settingsPresent: false, found: {} } }; }
          if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code', account: '', signIn: 'browser' }] } };
          if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
          return new Promise(() => {});
        } };
    }, o);
    await page.clock.install();
    await page.goto(url);
    return { page, wiz: page.locator('[data-slot="setup-wizard"]'), up: async () => { await page.evaluate(() => sessionStorage.setItem('up', '1')); await jump(page, 5000); /* the longest pause between two asks */ }, mark: () => page.evaluate(() => localStorage.getItem('p9-walked')) };
  };
  const again = async ({ page, wiz }) => { // the next start: the read answered, and nothing opened
    await page.evaluate(() => sessionStorage.setItem('reads', '0'));
    await page.reload();
    await page.waitForFunction(() => window.reads() > 0, null, { timeout: 15000 });
    await jump(page, 1000);
    assert.equal(await wiz.count(), 0, 'not on the next start');
  };
  await Promise.all([
    (async () => { // a check fails: the full wizard, on that step
      const w = await start({ missing: true });
      await jump(w.page, 1000);
      await w.page.waitForFunction(() => window.reads() > 1, null, { timeout: 15000 });
      assert.deepEqual([await w.mark(), await w.wiz.count()], [null, 0], 'no answer: no mark, no wizard');
      await w.up();
      await w.wiz.and(w.page.locator('[data-step="agents"]')).waitFor({ timeout: 20000 });
      assert.equal(await w.mark(), '1');
      await w.wiz.getByRole('button', { name: 'Skip' }).click();
      await w.wiz.waitFor({ state: 'hidden' });
      await again(w);
      assert.deepEqual(w.page.errors, []);
    })(),
    ...['dark', 'light'].map(async (scheme) => { // nothing missing: the folder, a way to change it, Start
      const w = await start({ scheme });
      await w.page.waitForFunction(() => window.reads() > 0, null, { timeout: 15000 });
      await w.up();
      await w.wiz.locator('[data-slot="wiz-workspace"]').filter({ hasText: '/work/P9' }).waitFor({ timeout: 20000 });
      assert.deepEqual(await w.wiz.getByRole('button').allInnerTexts(), ['Change the folder', 'Start']);
      await w.wiz.getByText('P9 is ready. Your agents work in this folder.', { exact: true }).waitFor();
      await w.wiz.getByText('You can change it any time in Settings.', { exact: true }).waitFor();
      await w.page.waitForFunction(() => document.activeElement?.textContent === 'Start', null, { timeout: 5000 }); // Enter starts, and changes nothing
      if (!process.env.GITHUB_ACTIONS) { await w.page.evaluate((dark) => document.documentElement.classList.toggle('dark', dark), scheme === 'dark'); await w.page.waitForTimeout(500); console.log(`P9_SHOT o752-start-${scheme} ` + (await w.page.screenshot()).toString('base64')); }
      await w.wiz.getByRole('button', { name: 'Change the folder' }).click();
      await w.wiz.locator('[data-slot="wiz-workspace"]').filter({ hasText: '/work/mine' }).waitFor();
      await w.wiz.getByRole('button', { name: 'Start' }).click();
      await w.wiz.waitFor({ state: 'hidden' });
      await again(w);
      assert.deepEqual(w.page.errors, []);
    }),
    (async () => { // a long path with no place to break wraps: the mark, Start and the whole screen stay in a small window
      const w = await start({ folder: 'C:\\Users\\someone\\Documents\\' + 'AVeryLongFolderNameWithoutSpaces'.repeat(2) + '\\P9' });
      await w.page.setViewportSize({ width: 380, height: 480 });
      await w.up();
      await w.wiz.locator('[data-slot="wiz-workspace"]').waitFor({ timeout: 20000 });
      await w.page.waitForTimeout(500);
      const box = (l) => l.boundingBox(), dialog = await box(w.wiz), path = await box(w.wiz.locator('[data-slot="wiz-workspace"]')), mark = await box(w.wiz.getByText('P9 can write here'));
      const inside = (b) => b.x >= dialog.x && b.x + b.width <= dialog.x + dialog.width && b.y >= dialog.y && b.y + b.height <= dialog.y + dialog.height;
      assert.ok([path, mark, await box(w.wiz.getByRole('button', { name: 'Start' }))].every(inside), JSON.stringify({ dialog, path, mark }));
      assert.ok(dialog.y >= 0 && dialog.y + dialog.height <= 480, JSON.stringify(dialog));
      assert.ok(mark.x >= path.x + path.width || mark.y >= path.y + path.height, 'the path does not run under the mark');
      if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT o752-long-path ' + (await w.page.screenshot()).toString('base64'));
    })(),
    (async () => { // opened by hand and closed while the read waits to ask again: it does not open again by itself
      const w = await start({ missing: true });
      for (const ms of [1000, 2000, 4000]) await jump(w.page, ms);
      await w.page.waitForFunction(() => window.reads() > 3, null, { timeout: 20000 });
      await w.page.getByRole('button', { name: 'Settings', exact: true }).first().click();
      await w.page.getByRole('button', { name: 'Setup', exact: true }).click();
      await w.wiz.waitFor();
      await w.page.keyboard.press('Escape');
      await w.wiz.waitFor({ state: 'hidden' });
      await w.up();
      await w.page.waitForFunction(() => localStorage.getItem('p9-walked') === '1', null, { timeout: 15000 });
      await jump(w.page, 1000);
      assert.equal(await w.wiz.count(), 0, 'closed by hand: it stays closed');
    })(),
    ...[{ phone: true }, { mode: 'server' }].map(async (o) => { // a phone, or a window on a remote: this computer's folder is not the one in use
      const w = await start(o);
      await w.up();
      await w.page.waitForFunction(() => localStorage.getItem('p9-walked') === '1', null, { timeout: 20000 });
      await jump(w.page, 1000);
      assert.equal(await w.wiz.count(), 0, JSON.stringify(o));
    }),
  ]);
});
test('/next: the setup wizard\'s terminal screen installs tmux with the admin password here, and on a remote asks there', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    // sessionStorage keeps the computer's state across the reload into remote mode.
    const st = () => JSON.parse(sessionStorage.getItem('fake') || '{"tmux":false,"mode":"","asked":[],"checks":0}');
    const put = s => sessionStorage.setItem('fake', JSON.stringify(s));
    window.fake = { get: st, put };
    const TMUX = { id: 'tmux', ok: false, admin: true, why: "P9's terminals run in tmux.", command: 'sudo apt-get install -y tmux' };
    const SANDBOX = { id: 'sandbox', ok: false, admin: true, why: "An extra Ubuntu setting that lets P9's window use its sandbox.", command: 'sudo apparmor_parser -r /etc/apparmor.d/p9-electron' };
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: 'Ada', nextChat: true }),
      setSettings: async s => s,
      getStatus: async () => ({ mode: st().mode, status: 'ok' }),
      agentLogin: async () => ({ status: 200, body: {} }),
      // Here: only the right password installs it. asked keeps which one came, never the text (the fake's state is in sessionStorage).
      adminInstall: async (id, password) => { const f = st(); f.asked.push('install ' + id + (password === 'right' ? ' right' : ' wrong'));
        if (password !== 'right') { put(f); return { error: 'wrong-password' }; } f.tmux = true; put(f); return { ok: true }; },
      // On a remote: each password needs a check first.
      remoteDepsCheck: async () => { const f = st(); f.checks++; put(f); return { command: 'sudo dnf install -y tmux' }; },
      remoteDeps: async password => { const f = st(); f.asked.push(password === 'right' ? 'remote right' : 'remote wrong'); if (password !== 'right') { put(f); return { error: 'wrong-password' }; } f.tmux = true; put(f); return { ok: true }; },
      chat: async function (action) {
        if (action === 'setup') { const f = st();
          return { status: 200, body: { workspace: '/work/mine', writable: true, claude: true, codex: false, agy: false, claudeCli: true, codexCli: true, agyCli: false,
            tmux: f.tmux, dependencies: f.tmux ? [] : f.mode === 'server' ? [TMUX] : [TMUX, SANDBOX], settingsPresent: false, found: {} } }; }
        if (action === 'adminTerminal') { const f = st(); f.asked.push('terminal ' + arguments[1].id); put(f); return { status: 503, body: { error: 'terminal-unavailable', command: SANDBOX.command } }; }
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code, by Anthropic.', account: 'A Claude account.', signIn: 'browser' },
          { id: 'codex', name: 'Codex', short: 'Codex', pick: 'Codex, by OpenAI.', account: 'A ChatGPT account.', signIn: 'device-code' }] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        return new Promise(() => {});
      } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const wiz = page.locator('[data-slot="setup-wizard"]');
  // It opens on the first check that fails: the terminal.
  await wiz.and(page.locator('[data-step="terminal"]')).waitFor({ timeout: 15000 });
  assert.equal(await wiz.locator('h2').innerText(), 'Admin password required');
  assert.match(await wiz.innerText(), /Step 5 of 7/);
  const tmux = wiz.locator('[data-admin="tmux"]'), sandbox = wiz.locator('[data-admin="sandbox"]');
  assert.match(await tmux.innerText(), /^tmux\nP9's terminals run in tmux\.\nNot installed\n[\s\S]*so your computer asks for your password\.\s+sudo apt-get install -y tmux\nAdmin password for your account on this computer\n[\s\S]*P9 runs the command above as admin with it\./);
  // A command the desktop will not type into a P9 terminal (only ssh's) is copied, and the desktop is never asked.
  assert.match(await sandbox.innerText(), /sudo apparmor_parser -r \/etc\/apparmor\.d\/p9-electron[\s\S]*Run it in your own terminal app and type your password there, then Retry\./);
  assert.equal(await sandbox.getByRole('button', { name: 'Run the sandbox command in a terminal' }).count(), 0);
  await sandbox.getByRole('button', { name: 'Copy the sandbox command' }).waitFor();
  assert.deepEqual((await page.evaluate(() => window.fake.get().asked)).filter(a => a.startsWith('terminal')), []);
  // No password, then a wrong one: each says so, with no Retry beside it (Install again fixes it).
  await tmux.getByRole('button', { name: 'Install tmux' }).click();
  await tmux.locator('[data-slot="wiz-fail"]').filter({ hasText: 'Type your admin password first.' }).waitFor();
  assert.equal(await tmux.getByRole('button', { name: 'Retry' }).count(), 0);
  await tmux.getByLabel('Admin password for your account on this computer').fill('wrong');
  await tmux.getByRole('button', { name: 'Install tmux' }).click();
  await tmux.locator('[data-slot="wiz-fail"]').filter({ hasText: 'That password did not work.' }).waitFor();
  assert.equal(await tmux.getByLabel('Admin password for your account on this computer').inputValue(), '', 'the field is emptied');
  assert.equal(await wiz.getByRole('button', { name: 'Retry' }).count(), 1, "the screen's one Retry");
  await tmux.getByLabel('Admin password for your account on this computer').fill('right');
  await tmux.getByLabel('Admin password for your account on this computer').press('Enter');
  // Installed: the screen re-reads /setup and shows tmux found.
  await wiz.getByText('✓ Found').waitFor();
  assert.equal(await wiz.locator('h2').innerText(), 'Terminal');
  assert.deepEqual(await page.evaluate(() => window.fake.get().asked.filter(a => !a.startsWith('terminal'))), ['install tmux wrong', 'install tmux right']);
  await wiz.getByRole('button', { name: 'Next' }).click();
  await wiz.and(page.locator('[data-step="you"]')).waitFor();
  await wiz.getByRole('button', { name: 'Next' }).click();
  assert.match(await wiz.innerText(), /Workspace folder\s*✓ Done\s*Agent sign-in\s*✓ Done\s*Terminal\s*✓ Done/);
  await wiz.getByRole('button', { name: 'Close' }).click();

  // On a remote: no password field here; one button asks the remote for its command, then the password runs it there.
  await page.evaluate(() => { const f = window.fake.get(); f.tmux = false; f.mode = 'server'; f.asked = []; window.fake.put(f); });
  await page.reload();
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="terminal"]')).waitFor();
  assert.match(await wiz.innerText(), /so the remote asks for your admin password there\./);
  assert.equal(await wiz.getByLabel(/Admin password/).count(), 0);
  await wiz.getByRole('button', { name: 'Install with admin password' }).click();
  await wiz.locator('[data-slot="wiz-command"]').filter({ hasText: 'sudo dnf install -y tmux' }).waitFor();
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT wizard-terminal ' + (await page.screenshot()).toString('base64')); }
  await wiz.getByLabel('Admin password for your account on this remote').fill('wrong');
  await wiz.getByRole('button', { name: 'Install with admin password' }).click();
  // A wrong password checks again, so the next one can run.
  await wiz.locator('[data-slot="wiz-fail"]').filter({ hasText: 'That password did not work.' }).waitFor();
  await wiz.getByLabel('Admin password for your account on this remote').fill('right');
  await wiz.getByRole('button', { name: 'Install with admin password' }).click();
  await wiz.getByText('✓ Found').waitFor();
  assert.deepEqual(await page.evaluate(() => [window.fake.get().asked, window.fake.get().checks]), [['remote wrong', 'remote right'], 2]);
  assert.deepEqual(errors, []);
});

// The setup wizard's welcome screen offers a remote, as the old screen does: Connect to a remote shows the same rows as
// Settings > Remote Connect (the ssh config's hosts, Add remote, Connect), and Hide puts them away.
test('/next: the setup wizard\'s welcome screen connects to a remote over ssh with the Remote Connect rows', { timeout: 120000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const asked = window.asked = [], remotes = [];
    window.p9 = { version: '0.1.9', nextChat: async () => new Promise(() => {}), mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, focus: { chat: true, dev: true, mission: true }, pet: {}, name: 'Ada', nextChat: true }),
      setSettings: async s => s,
      getStatus: async () => ({ mode: '', status: 'ok' }),
      server: async (...a) => { if (a.length) { asked.push('server ' + a[0]); return new Promise(() => {}); }
        return { host: null, last: null, connected: true, error: null, hosts: ['box'], remotes: [...remotes], keep: {}, noKey: [], openOn: null }; },
      remotes: async (action, h) => { asked.push(action + ' ' + h); if (action === 'add') remotes.push(h); return { remotes: [...remotes] }; },
      chat: async function (action) {
        if (action === 'setup') { const held = window.hold, writable = !!window.writable; return Promise.resolve(held).then(() => { window.landed = !!held; return { status: 200, body: { workspace: '/work/mine', writable, claude: true, codex: false, agy: false, claudeCli: true, codexCli: false, agyCli: false,
          tmux: true, dependencies: [], settingsPresent: false, found: {} } }; }); }
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', short: 'Claude', pick: 'Claude Code, by Anthropic.', account: 'A Claude account.', signIn: 'browser' }] } };
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        return new Promise(() => {});
      } };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const wiz = page.locator('[data-slot="setup-wizard"]');
  // It opens on the folder that fails; Back is the welcome.
  await wiz.and(page.locator('[data-step="workspace"]')).waitFor({ timeout: 15000 });
  await wiz.getByRole('button', { name: 'Back' }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  assert.match(await wiz.innerText(), /Work on a remote over ssh\?\nThis window can use P9 on another machine\. Once connected, you choose how P9 runs there: kept running, so your phone and this desktop reach it any time, or only while you are connected\. A remote with no P9 yet gets it installed when you say so\./);
  assert.equal(await wiz.getByRole('button', { name: 'Set up this computer' }).count(), 1, 'this window can work on a remote, so the welcome\'s next is this computer');
  assert.equal(await wiz.locator('[data-slot="settings-remote"]').count(), 0, 'the rows wait for Connect to a remote');
  await wiz.getByRole('button', { name: 'Connect to a remote' }).click();
  const rows = wiz.locator('[data-slot="settings-remote"]');
  await rows.getByText('From ~/.ssh/config').waitFor();
  // A name ssh cannot take says so; a good one joins the list, and Connect asks main to move this window there.
  await rows.getByRole('textbox', { name: 'Remote to add' }).fill('not a host');
  await rows.getByRole('button', { name: 'Add remote' }).click();
  await rows.getByRole('alert').filter({ hasText: 'A remote is a Host name' }).waitFor();
  await rows.getByRole('textbox', { name: 'Remote to add' }).fill('me@devbox');
  await rows.getByRole('button', { name: 'Add remote' }).click();
  await rows.getByText('Added here').waitFor();
  assert.equal(await rows.getByRole('alert').count(), 0);
  if (!process.env.GITHUB_ACTIONS) { await page.waitForTimeout(500); console.log('P9_SHOT wizard-remote ' + (await page.screenshot()).toString('base64')); }
  await rows.getByRole('button', { name: 'Connect to me@devbox' }).click();
  await page.waitForFunction(() => window.asked.includes('server me@devbox'));
  await wiz.getByRole('button', { name: 'Hide' }).click();
  await rows.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.asked), ['add me@devbox', 'server me@devbox']);
  // Opened again with its read slow: the user moves on twice before the read lands, and the read leaves them where they are.
  await page.evaluate(() => { window.hold = new Promise(r => { window.release = r; }); });
  await wiz.getByRole('button', { name: 'Skip' }).click();
  await wiz.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await wiz.getByRole('button', { name: 'Set up this computer' }).click();
  await wiz.getByRole('button', { name: 'Next', exact: true }).click();
  await wiz.and(page.locator('[data-step="pick"]')).waitFor();
  // Then back to the first step: a user who went back is still one who moved.
  await wiz.getByRole('button', { name: 'Back' }).click();
  await wiz.getByRole('button', { name: 'Back' }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => window.landed);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await wiz.getAttribute('data-step'), 'welcome', 'a user who went back to the first step is left there');
  // A read from an earlier open that lands late does not pick the next open's step: opened with its read held (the
  // folder failing), closed, the folder fixed and opened again (done: the first step), then the old read lands.
  await page.evaluate(() => { window.landed = false; window.hold = new Promise(r => { window.release = r; }); });
  await wiz.getByRole('button', { name: 'Skip' }).click();
  await wiz.waitFor({ state: 'detached' });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await wiz.getByRole('button', { name: 'Skip' }).click();
  await wiz.waitFor({ state: 'detached' });
  await page.evaluate(() => { window.hold = null; window.writable = true; });
  await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
  await page.getByRole('button', { name: 'Setup', exact: true }).click();
  await wiz.and(page.locator('[data-step="welcome"]')).waitFor();
  await page.evaluate(() => window.release());
  await page.waitForFunction(() => window.landed);
  await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
  assert.equal(await wiz.getAttribute('data-step'), 'welcome', 'the closed open\'s read does not move this one to the folder step');
  assert.deepEqual(errors, []);
});

test('/next: the Usage page shows each plan\'s windows with their pace, the totals, Tokens with a range, and says so when a read fails', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const H = 3600000, now = Date.now(), day = n => new Date(now + n * 86400000).toLocaleDateString('sv');
    // Claude's session is 3 h of 5 in (60% elapsed) at 90% used: ahead of pace. Codex's week is fresh.
    const body = { state: 'ok', telemetryTab: true, totals: { inputTokens: 12345, outputTokens: 678, costUsd: 1.5 },
      limits: { signedOut: ['grok'], claude: { fiveHour: { usedPercent: 90, resetsAt: now + 2 * H }, sevenDay: { usedPercent: 20, resetsAt: now + 100 * H }, asOf: now },
        codex: { fiveHour: { usedPercent: 10, resetsAt: now - H }, sevenDay: { usedPercent: 5, resetsAt: now + 160 * H }, asOf: now - 2 * H },
        gemini: { notReported: true, asOf: now }, grok: null,
        // A key's spend, the daemon's words (provider-usage.mjs spentLabel), on a capped key and on one with no limit set.
        openrouter: { name: 'OpenRouter', monthly: { usedPercent: 35, resetsAt: now + 100 * H }, asOf: now, pool: 'openrouter', sharedWith: ['openrouter_free'],
          spent: '$1.23 week of Dec 14 (UTC) · $4.56 month of Dec 1 (UTC)' },
        openrouter_free: { name: 'OpenRouter Free', notReported: true, reason: 'no spending limit set', asOf: now, pool: 'openrouter', sharedWith: [],
          spent: '$0.00 week of Dec 14 (UTC) · $0.00 month of Dec 1 (UTC)' } } };
    window.calls = []; window.fail = false; window.usageBody = body;
    window.p9 = {
      usage: async () => { window.calls.push('usage'); return window.fail ? { status: 503, body: {} } : { status: 200, body: { ...body } }; }, // a fresh copy, as the bridge sends
      usageTurns: async days => { window.calls.push('turns ' + days); if (window.holdTurns === days) { window.holdTurns = 0; await new Promise(r => { window.release = r; }); } return { status: 200, body: { state: 'ok', days, since: now - days * 86400000, from: day(1 - days), to: day(0), chats: { claude: 1 },
        rows: [{ day: day(0), provider: 'claude', model: 'm', profile: false, turns: 3, measured: 3, known: { input: 3, output: 3, cacheRead: 3, cacheWrite: 3, total: 3 },
          priced: 0, estimated: 0, input: 4000, output: 600, cacheRead: 9000, cacheWrite: 100, total: 13700, cost: null, usd: null }],
        keySpend: { from: day(1 - days), to: day(0), gaps: [], rows: [{ day: day(0), usd: 0.42, keys: 1, partial: false, today: true, name: 'OpenRouter' },
          { day: day(-1), usd: 1.1, keys: 1, partial: true, today: false, name: 'OpenRouter' }] } } }; },
      getSettings: async () => ({}),
      mission: async () => new Promise(() => {}),
      chat: async (action, b) => {
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && b.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]');
  const claude = usage.locator('article[data-agent="claude"]');
  await claude.waitFor({ timeout: 15000 });
  assert.equal(await usage.locator('article').count(), 6, 'one card per agent');
  const session = claude.locator('.prow').first();
  assert.match(await session.innerText(), /Session[\s\S]*10% left/);
  assert.equal(await session.getAttribute('data-pace'), 'ahead', '90% used 60% in is ahead of pace');
  const codex = usage.locator('article[data-agent="codex"]');
  assert.match(await codex.locator('.prow').first().innerText(), /new window/, 'a passed reset reads as a new window');
  assert.match(await codex.innerText(), /Last read 2 h ago/, 'an old reading says its age');
  assert.equal(await codex.getAttribute('data-stale'), '', 'and is dimmed');
  const gemini = usage.locator('article[data-agent="gemini"]');
  assert.match(await gemini.innerText(), /not reported/, 'a tool that has not reported says so');
  assert.equal(await gemini.locator('.prow').count(), 0, 'with no empty rows');
  const grok = usage.locator('article[data-agent="grok"]');
  assert.match(await grok.innerText(), /grok not logged in/, 'a signed-out tool says so, not its old windows');
  assert.equal(await grok.locator('.prow').count(), 0);
  // A key's spend ends its card's line, whether the key reports a window or not.
  const capped = usage.locator('article[data-agent="openrouter"]'), free = usage.locator('article[data-agent="openrouter_free"]');
  assert.match(await capped.innerText(), /Last read [^\n]* · \$1\.23 week of Dec 14 \(UTC\) · \$4\.56 month of Dec 1 \(UTC\)/);
  assert.match(await capped.locator('.prow').first().innerText(), /Monthly[\s\S]*65% left/);
  assert.match(await capped.innerText(), /Last read [^\n]* · shared plan with (OpenRouter Free|openrouter_free)/, 'a plan another tool shares says so');
  assert.match(await free.innerText(), /not reported[^\n]* · \$0\.00 week of Dec 14 \(UTC\) · \$0\.00 month of Dec 1 \(UTC\)/);
  assert.equal(await free.locator('.prow').count(), 0);
  assert.match(await usage.locator('[data-slot="usage-totals"]').innerText(), /12,345 in · 678 out · \$1\.50/);
  // A provider profile's spend is its own line, outside the Claude totals, named an estimate; the totals say what they count.
  const FAR = { id: 'p1', name: 'Far <b>Cloud</b>', inputTokens: 1000, outputTokens: 500, cachedTokens: 200, costUsd: 47.42, turns: 1 };
  const PROFILE_LINE = 'Far <b>Cloud</b> (profile): 1,000 input · 500 output tokens · 1 turn · $47.42 estimated at Claude prices, not billed by Claude';
  const refresh = () => usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await page.evaluate(f => Object.assign(window.usageBody, { profiles: [f], tokens: 'prompted turns and Claude Code\'s own runs' }), FAR);
  await refresh();
  await usage.locator('[data-profile]').waitFor();
  assert.equal(await usage.locator('[data-profile]').innerText(), PROFILE_LINE);
  assert.equal(await usage.locator('[data-tokens]').innerText(), 'Tokens counted: prompted turns and Claude Code\'s own runs');
  assert.match(await usage.locator('[data-slot="usage-totals"]').innerText(), /12,345 in · 678 out · \$1\.50/, 'the totals leave the profile out');
  // With no Claude records (state counts Claude records only) the profile line still shows.
  await page.evaluate(() => { window.usageBody.state = 'unavailable'; });
  await refresh();
  await usage.getByText(/No chat token records yet/).waitFor();
  assert.deepEqual([await usage.locator('[data-profile]').count(), await usage.locator('[data-tokens]').count()], [1, 0]);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-profile-only ' + (await page.screenshot()).toString('base64'));
  // An answer with neither (an older daemon after a reconnect) takes both lines away, without a reload.
  await page.evaluate(() => { Object.assign(window.usageBody, { state: 'ok' }); delete window.usageBody.profiles; delete window.usageBody.tokens; });
  await refresh();
  await usage.locator('[data-profile]').waitFor({ state: 'detached' });
  assert.equal(await usage.locator('[data-tokens]').count(), 0);

  // Tokens: the history loads, its range buttons read again for the picked days; arrow keys move along the tabs.
  await usage.getByRole('tab', { name: 'Limits' }).focus();
  await page.keyboard.press('ArrowRight');
  assert.equal(await usage.getByRole('tab', { name: 'Tokens' }).getAttribute('aria-selected'), 'true');
  await usage.locator('.next-usage .uh-chart').waitFor();
  assert.ok(await page.evaluate(() => window.calls.includes('turns 7')));
  await usage.locator('[data-uh-days="30"]').click();
  await page.waitForFunction(() => window.calls.includes('turns 30'));
  assert.equal(await usage.locator('[data-uh-days="30"]').getAttribute('aria-pressed'), 'true');
  // A slow 7-day read answered after the 30-day one is dropped: the page stays on 30 days (turnsSeq).
  const n = d => page.evaluate(d => window.calls.filter(c => c === 'turns ' + d).length, d), n30 = await n(30);
  await page.evaluate(() => { window.holdTurns = 7; });
  await usage.locator('[data-uh-days="7"]').click();
  await page.waitForFunction(() => typeof window.release === 'function');
  await usage.locator('[data-uh-days="30"]').click();
  await page.waitForFunction(n => window.calls.filter(c => c === 'turns 30').length > n, n30);
  await usage.locator('.next-usage .uh-chart').waitFor();
  await page.evaluate(() => window.release());
  await page.waitForTimeout(500);
  assert.equal(await usage.locator('[data-uh-days="30"]').getAttribute('aria-pressed'), 'true');
  assert.ok(await usage.locator('.next-usage .uh-chart').isVisible(), 'the 30-day chart stays drawn');
  assert.doesNotMatch(await usage.locator('.next-usage').innerText(), /Loading…/, 'the late 7-day answer drew nothing');
  // Closed and opened again, the page keeps the picked range (the old usage window's rule).
  await usage.getByRole('button', { name: 'Done', exact: true }).click();
  await usage.waitFor({ state: 'detached' });
  const before = await n(30);
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  await usage.getByRole('tab', { name: 'Tokens' }).click();
  await page.waitForFunction(n => window.calls.filter(c => c === 'turns 30').length > n, before);
  assert.equal(await usage.locator('[data-uh-days="30"]').getAttribute('aria-pressed'), 'true');
  // Cost: the turn with no price is a dash, never $0, and the OpenRouter key spend the daemon stored shows below it.
  await usage.getByRole('tab', { name: 'Cost' }).click();
  const spend = usage.locator('[data-uh-spend]');
  await spend.waitFor();
  assert.match(await spend.innerText(), /\$0\.42\s*so far/);
  // A day read before it ended is "at least", and so is the total it is in.
  assert.match(await spend.innerText(), /\$1\.10\s*at least/);
  assert.match(await spend.innerText(), /Recorded total[^$]*\$1\.52\s*at least/);
  const cost = await usage.locator('.next-usage').innerText();
  assert.match(cost, /0 of 3 turns have a price/);
  assert.doesNotMatch(cost, /\$0\.00/, 'no price is not $0');
  // The switch off (Settings > Usage telemetry) hides Tokens and Cost at the next read; on again, they come back.
  await usage.getByRole('tab', { name: 'Limits' }).click();
  await page.evaluate(() => { window.usageBody.telemetryTab = false; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await usage.getByRole('tab', { name: 'Cost' }).waitFor({ state: 'detached' });
  assert.equal(await usage.getByRole('tab', { name: 'Tokens' }).count(), 0);
  await page.evaluate(() => { window.usageBody.telemetryTab = true; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await usage.getByRole('tab', { name: 'Cost' }).waitFor();

  // A failed read says so instead of drawing the last numbers as if current.
  await usage.getByRole('tab', { name: 'Limits' }).click();
  await page.evaluate(() => { window.fail = true; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await usage.getByText(/Usage unavailable/).waitFor();
  await page.evaluate(() => { window.fail = false; });
  await usage.getByRole('button', { name: 'Refresh', exact: true }).click();
  await claude.waitFor();
  await usage.getByRole('button', { name: 'Done', exact: true }).click();
  await usage.waitFor({ state: 'detached' });
  assert.deepEqual(errors, []);
});

// Right after P9 starts, the turn history can say "unavailable" for a moment.
test('/next: the Usage page asks for the turn history again soon after "unavailable", then once a minute while it stays so', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.clock.install();
  await page.addInitScript(() => {
    window.turns = 0; window.state = 'unavailable';
    window.p9 = {
      usage: async () => ({ status: 200, body: { state: 'ok', telemetryTab: true, totals: { inputTokens: 1, outputTokens: 1, costUsd: 0 }, limits: {} } }),
      usageTurns: async days => { window.turns++; return { status: 200, body: { state: window.state, days, since: 0, rows: [], chats: {} } }; },
      getSettings: async () => ({}),
      mission: async () => new Promise(() => {}),
      chat: async (action) => action === 'list' ? { status: 200, body: { conversations: [], lists: {} } }
        : action === 'projects' ? { status: 200, body: { projects: [] } } : new Promise(() => {}),
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]'), away = usage.locator('[data-uh-state="unavailable"]');
  await usage.getByRole('tab', { name: 'Tokens' }).click();
  await away.waitFor({ timeout: 15000 });
  const asked = () => page.evaluate(() => window.turns), first = await asked();
  await page.clock.runFor(31000);
  const soon = await asked() - first;
  assert.ok(soon >= 5, 'asked again every few seconds at first: ' + soon);
  await page.clock.runFor(300000);
  const later = await asked() - first - soon;
  assert.ok(later >= 4 && later <= 6, 'then about once a minute, for five minutes: ' + later);
  assert.equal(await away.count(), 1, 'and still says so');
  await page.evaluate(() => { window.state = 'ok'; });
  await page.clock.runFor(61000);
  await away.waitFor({ state: 'detached', timeout: 15000 });
});

test('/next: the Usage page shows every agent\'s sign-in in one group below the limits, totals and tabs, and Sign in starts the agent\'s own sign-in', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(() => {
    const H = 3600000, now = Date.now();
    // Claude is signed in; Codex is not, so its plan says so; AGY reports no limits and is not signed in either.
    const body = { state: 'ok', telemetryTab: true, totals: { inputTokens: 1, outputTokens: 1, costUsd: 0 },
      limits: { signedOut: ['codex'], claude: { fiveHour: { usedPercent: 40, resetsAt: now + 2 * H }, sevenDay: { usedPercent: 20, resetsAt: now + 100 * H }, asOf: now }, codex: null } };
    window.asked = []; window.login = {};
    window.p9 = {
      usage: async () => ({ status: 200, body }),
      getSettings: async () => ({}),
      getStatus: async () => ({ mode: '', status: 'ok' }),
      mission: async () => new Promise(() => {}),
      agentLogin: async (action, agent, code) => {
        if (action === 'state') return { status: 200, body: window.login };
        if (action === 'start' && window.tooOld) return { status: 409, body: { error: 'agent-not-installed', detail: window.tooOld } };
        window.asked.push([action, agent, code].filter(x => x !== undefined).join(' '));
        if (action === 'start') window.login[agent] = { running: true, url: true, code: 'ABCD-12345', exit: null };
        if (action === 'stop') window.login[agent] = { running: false, exit: 1 };
        return { status: 200, body: {} };
      },
      chat: async (action, b) => {
        if (action === 'setup') return { status: 200, body: { workspace: '/w', writable: true, claude: true, codex: false, agy: false, claudeCli: true, codexCli: true, agyCli: false, tmux: null, found: {} } };
        if (action === 'agents') return { status: 200, body: { agents: [
          { id: 'claude', name: 'Claude', short: 'Claude', account: 'A Claude account.', signIn: 'browser' },
          { id: 'codex', name: 'Codex', short: 'Codex', account: 'A ChatGPT account.', signIn: 'device-code' },
          { id: 'agy', name: 'Antigravity', short: 'AGY', account: 'Sign in once in a terminal.', signIn: 'external' }] } };
        if (action === 'programs' && window.programs) return window.programs;
        if (action === 'list') return { status: 200, body: { conversations: [], lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'events' && b.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name: 'Usage', exact: true }).click();
  const usage = page.locator('[data-page="usage"]');
  const card = agent => `[data-slot="usage-sign-in"][data-agent="${agent}"]`;
  // Every sign-in sits in one group at the bottom, none inside a plan card, each below every limit, the totals and the tabs.
  const group = usage.locator('[data-slot="sign-in-cards"]');
  const claude = group.locator(card('claude'));
  await claude.waitFor({ timeout: 15000 });
  await usage.locator('[data-slot="usage-totals"]').waitFor();
  assert.match(await claude.innerText(), /✓ Signed in/);
  await claude.getByRole('button', { name: 'Sign in again to Claude' }).waitFor();
  const codex = group.locator(card('codex'));
  assert.match(await usage.locator('article[data-agent="codex"]').innerText(), /Codex not logged in/);
  assert.match(await codex.innerText(), /Not signed in/);
  assert.equal(await usage.locator('article [data-slot="usage-sign-in"]').count(), 0);
  const below = async (width) => {
    await page.setViewportSize({ width, height: 900 });
    // Measured in one go once the page has settled at the new width (a resize can redraw it).
    const { last, first } = await (await page.waitForFunction(() => {
      const shown = (sel) => [...document.querySelectorAll('[data-page="usage"] ' + sel)].map(e => e.getBoundingClientRect()).filter(b => b.height > 0);
      const stats = shown('article[data-agent], [data-slot="usage-totals"], [role="tablist"]'), cards = shown('[data-slot="usage-sign-in"]');
      // Two plan cards and the totals (no history here, so no tabs), and all three sign-ins.
      return stats.length === 3 && cards.length === 3 && { last: Math.max(...stats.map(b => b.bottom)), first: Math.min(...cards.map(b => b.top)) };
    }, null, { timeout: 10000 })).jsonValue();
    assert.ok(first >= last, `at ${width} px the first sign-in (${first}) starts below the last usage stat (${last})`);
  };
  await below(390);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-sign-in-390 ' + (await page.screenshot({ type: 'png', fullPage: true })).toString('base64'));
  await below(1440);
  // One that signs in only in its own program has no button.
  const agy = group.locator(card('agy'));
  assert.match(await agy.innerText(), /AGY[\s\S]*Sign in once in a terminal\.[\s\S]*Not signed in/);
  assert.equal(await agy.getByRole('button').count(), 0);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-sign-in ' + (await page.screenshot({ type: 'png' })).toString('base64'));

  // Sign in starts Codex's own sign-in through main: its page, its one-time code and Cancel.
  await codex.getByRole('button', { name: 'Sign in to Codex' }).click();
  await codex.locator('[data-slot="wiz-device-code"]').filter({ hasText: 'ABCD-12345' }).waitFor();
  await codex.getByRole('button', { name: 'Open the sign-in page' }).click();
  await page.waitForFunction(() => window.asked.includes('open codex'));
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-sign-in-code ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  await codex.getByRole('button', { name: 'Cancel the Codex sign-in' }).click();
  await codex.getByRole('button', { name: 'Retry the Codex sign-in' }).waitFor();
  assert.deepEqual(await page.evaluate(() => window.asked), ['start codex', 'open codex', 'stop codex']);

  // Too old for P9: Update beside the reason, no command; when the programs cannot be read, where to update instead.
  const say = (detail, programs) => page.evaluate(([d, p]) => { window.tooOld = d; window.programs = p; }, [detail, programs]);
  const OLD = 'Codex 0.150.0 is too old for P9, which needs 0.180.0 or newer.';
  await say(OLD, { status: 200, body: { programs: [{ id: 'codex', name: 'Codex', version: '0.150.0', latest: null, error: 'too-old', message: OLD, install: 'x', update: 'codex update' }] } });
  await codex.getByRole('button', { name: 'Retry the Codex sign-in' }).click();
  await codex.getByRole('button', { name: 'Update Codex', exact: true }).waitFor();
  await codex.getByText('Press Update, then sign in again.').waitFor();
  assert.doesNotMatch(await codex.locator('[role="alert"]').innerText(), /terminal|codex update/i);
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT usage-too-old ' + (await page.screenshot({ type: 'png' })).toString('base64'));
  await say(OLD.replace('0.150.0', '0.151.0'), { status: 503, body: { error: 'daemon-unavailable' } });
  await codex.getByRole('button', { name: 'Retry the Codex sign-in' }).click();
  await codex.getByText('Open Updates in the sidebar to update it.').waitFor();
  assert.deepEqual(errors, []);
});

// The Asks list read is tried again after a failure; an own answer that was not sent keeps its
// note when the reopen push lands first; a 404 that is not ask-not-found does not mark the Ask withdrawn; outcome-unknown waits.
test('live store Asks: a failed list read is tried again, and a failed answer keeps its note through the reopen push', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k1', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' };
  let reads = 0, reply = null;
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return ++reads === 1 ? { status: 503, body: { error: 'daemon-unavailable' } } : { status: 200, body: { asks: [ASK1] } };
    if (a === 'answerAsk') return reply();
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  assert.equal(reads, 2, 'read again after the failure');
  reply = () => ({ status: 409, body: { error: 'not-delivered' } });
  store.answerAsk('k1', 'Yes', 'chat');
  await until(store, s => /Your answer was not sent \(not-delivered\)/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(20, A, 'ask', ASK1));
  await b.polled(20);
  assert.match(store.getState().openAsks[0].error, /not sent/, 'the reopen push does not wipe it');
  reply = () => ({ status: 404, body: { error: 'unknown-conversation' } });
  store.answerAsk('k1', 'Yes', 'chat');
  await until(store, s => /unknown-conversation/.test(s.openAsks[0]?.error ?? ''));
  assert.equal(store.getState().openAsks[0].state, 'open', 'not shown as withdrawn');
  // outcome-unknown is not faked here: liveCall asks again under the same ID until its 60 s deadline, so only then does the store see it.
  b.push(ev(21, A, 'ask', { ...ASK1, state: 'answered', answer: 'Yes' }));
  await until(store, s => !s.openAsks.length);
});

test('live store Asks: a dismissal P9 has not confirmed at the deadline is not called undone; the Ask updates when it lands', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k0', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' }, now = Date.now;
  t.after(() => { Date.now = now; });
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return { status: 200, body: { asks: [ASK1] } };
    if (a === 'withdrawAsk') { Date.now = () => now() + 61_000; return { status: 409, body: { error: 'outcome-unknown' } }; } // the call's deadline is up
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  store.answerAsk('k0', null, 'chat');
  await until(store, s => s.openAsks[0]?.error);
  Date.now = now;
  assert.equal(store.getState().openAsks[0].error, 'P9 has not confirmed the dismissal yet. This Ask updates when it does.');
  b.push(ev(20, A, 'ask', { ...ASK1, state: 'withdrawn', withdrawnBy: 'user' }));
  await until(store, s => !s.openAsks.length);
});

test('live store Asks: a not-sent note survives the delivering and open pushes that land after the reply', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k2', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' };
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return { status: 200, body: { asks: [ASK1] } };
    if (a === 'answerAsk') return { status: 409, body: { error: 'not-delivered' } };
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  store.answerAsk('k2', 'Yes', 'chat');
  await until(store, s => /Your answer was not sent \(not-delivered\)/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(20, A, 'ask', { ...ASK1, state: 'delivering' }), ev(21, A, 'ask', ASK1));
  await b.polled(21);
  const ask = store.getState().openAsks[0];
  assert.equal(ask.state, 'open');
  assert.match(ask.error ?? '', /Your answer was not sent \(not-delivered\)/, 'the delivering push does not wipe it');
  b.push(ev(22, A, 'ask', { ...ASK1, state: 'answered', answer: 'Yes' }));
  await until(store, s => !s.openAsks.length);
});

test('live store Asks: another window\'s answer that fails opens the Ask again with its note gone', { timeout: 20000 }, async (t) => {
  const ASK1 = { id: 'k3', chat: A, folder: '/w', question: 'Ship it?', options: ['Yes'], at: new Date(T0).toISOString(), state: 'open' };
  const b = bridge({ act: async (a) => {
    if (a === 'asks') return { status: 200, body: { asks: [ASK1] } };
    if (a === 'answerAsk') return { status: 409, body: { error: 'ask-delivering' } };
  } });
  const store = await opened(b);
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.openAsks.length === 1);
  store.answerAsk('k3', 'Yes', 'chat');
  await until(store, s => /Another answer to this Ask is being sent/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(30, A, 'ask', ASK1));
  await b.polled(30);
  assert.equal(store.getState().openAsks[0]?.error, undefined, 'the reopen took the waiting note with it');
  store.answerAsk('k3', 'Yes', 'chat');
  await until(store, s => /Another answer to this Ask is being sent/.test(s.openAsks[0]?.error ?? ''));
  b.push(ev(31, A, 'ask', { ...ASK1, state: 'answered', answer: 'Yes' }));
  await until(store, s => !s.openAsks.length);
  b.push(ev(32, A, 'ask', ASK1));
  await b.polled(32);
  assert.equal(store.getState().openAsks[0]?.error, undefined, 'the answered push took the note with it');
});

test('live store: a search pick pages back to its message; opening another chat meanwhile says left, not a failure', async (t) => {
  const many = Array.from({ length: 450 }, (_, i) => ev(i + 1, A, 'user', { text: 'm' + (i + 1) }));
  let release = () => {}; let slow = null;
  const b = bridge({ history: many, slowHistory: { then: (r, j) => (slow ?? Promise.resolve()).then(r, j) } }), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); release(); });
  const a = () => store.getState().chats.find(c => c.id === A);
  await until(store, () => a()?.messages.length);
  b.fail.add('history');
  assert.equal(await store.reveal(A, 100), false, 'a failed page');
  b.fail.delete('history');
  assert.equal(await store.reveal(A, 100), true, 'paged back to it; the earlier failure does not stop a new pick');
  assert.ok(a().messages.some(m => m.text === 'm100'));
  slow = new Promise(r => { release = r; });
  const pick = store.reveal(A, 2);
  await waitFor(() => b.calls.some(([act, body]) => act === 'events' && body.until < 100), 'the older page');
  store.selectChat(B);
  release(); slow = null;
  assert.equal(await pick, 'left');
});

// The old screen's chat marks (chat-view.mjs event()): a message sent again after a restart, a failed command's exit tag,
// and Sign in on a not-signed-in error, which opens the setup wizard.
test('/next: a repeat after a restart, a command\'s exit and Sign in on a not-signed-in error are drawn', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1100, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message)); page.on('console', m => m.type() === 'error' && errors.push('console: ' + m.text()));
  const history = [ev(1, A, 'user', { text: 'Run the build', repeat: true }),
    ev(2, A, 'update', { sessionUpdate: 'tool_call', toolCallId: 't1', title: 'Run make', kind: 'execute', status: 'in_progress' }),
    ev(3, A, 'update', { sessionUpdate: 'tool_call_update', toolCallId: 't1', status: 'failed', _meta: { 'p9/exit': { exitCode: 2 } } }),
    ev(4, A, 'error', { message: 'Claude Code is not signed in on this computer. Sign in from Settings → Setup in the desktop app.', ends: true })];
  await page.addInitScript(({ LIST, history }) => {
    window.p9 = {
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 4 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: history.filter(e => body.only.includes(e.conversation)), cursor: 4 } };
        // Every check passes (Codex signed in, Claude not): Sign in still opens on the sign-in step, not Welcome.
        if (action === 'setup') return { status: 200, body: { writable: true, claudeCli: true, codex: true, claude: false, tmux: null } };
        if (action === 'agents') return { status: 200, body: { agents: [] } };
        return new Promise(() => {});
      },
    };
  }, { LIST, history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('You · sent again after a restart, may be a repeat').waitFor({ timeout: 15000 });
  const steps = page.getByText('exit 2 · Run make');
  if (!(await steps.isVisible())) await page.getByRole('button', { name: /1 step|Ran|step/ }).first().click();
  await steps.waitFor({ timeout: 5000 });
  const sign = page.getByRole('button', { name: 'Sign in', exact: true });
  await sign.waitFor({ timeout: 5000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT next-chat-marks ' + (await page.screenshot()).toString('base64'));
  await sign.click();
  await page.locator('[data-slot="setup-wizard"][data-step="agents"]').waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
});

test('/next sidebar: right-click opens a row\'s menu, a project archives from its page with Undo and comes back from Archived projects, the bots strip shows the chats going with the sidebar shut', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const D = '55555555-5555-4555-8555-555555555555', W = '66666666-6666-4666-8666-666666666666';
  // Old chat is stopped and read (no strip); Failed run is stopped with a failed turn not read yet; Worker is in a turn.
  const list = [...LIST, { id: D, provider: 'codex', title: 'Failed run', folder: '/w', project: null, created: T0, used: T0 + 3000, state: 'stopped' },
    { id: W, provider: 'codex', title: 'Worker', folder: '/w', project: 'p1', created: T0, used: T0 + 2000, state: 'turn' }];
  const project = { id: 'p1', name: 'P9 · Event Horizon', about: '', archived: false, work: { kind: 'folder', folder: '/w' }, found: true, agentFiles: [], instructions: '', files: [], sprints: [] };
  await page.addInitScript(({ list, project, HISTORY, D, W }) => {
    localStorage.setItem('p9-unseen', JSON.stringify({ [D]: 'failed', [W]: 'done' }));
    window.calls = [];
    const shelf = { p1: false, p2: true };
    window.p9 = { chat: async (action, body) => {
      window.calls.push([action, body]);
      if (action === 'list') return { status: 200, body: { conversations: list, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: project.name, folder: '/w', archived: shelf.p1 }, { id: 'p2', name: 'Old site', folder: '/s', archived: shelf.p2 }] } };
      if (action === 'project') return body.id === 'p1' ? { status: 200, body: { project } } : { status: 404, body: {} };
      if (action === 'updateProject') { shelf[body.id] = body.archived; return { status: 200, body: {} }; }
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      return new Promise(() => {});
    } };
  }, { list, project, HISTORY, D, W });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Reading it now.', { exact: true }).waitFor({ timeout: 15000 });
  const shot = async name => { await page.waitForTimeout(300); if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT ' + name + ' ' + (await page.screenshot()).toString('base64')); };
  const updates = () => page.evaluate(() => window.calls.filter(c => c[0] === 'updateProject').map(c => { const { op, ...b } = c[1]; return b; }));
  const note = page.locator('[data-slot="row-note"]'), shelved = page.locator('[data-slot="sidebar-archived-projects"]');

  // Right-click on a row: its ⋯ menu, not the browser's.
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).click({ button: 'right' });
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).waitFor({ timeout: 3000 });
  await page.keyboard.press('Escape');
  await page.getByRole('menuitem', { name: 'Pin', exact: true }).waitFor({ state: 'detached' });

  // Archived projects lists Old site; Unarchive puts it back and the group goes with nothing left in it.
  await shelved.getByRole('button', { name: /Archived projects/ }).click();
  await shelved.locator('[data-slot="archived-project"]', { hasText: 'Old site' }).getByRole('button', { name: 'Unarchive' }).click();
  await note.getByText('Old site is back in the projects').waitFor();
  assert.deepEqual(await updates(), [{ id: 'p2', archived: false }]);
  await shelved.waitFor({ state: 'detached' });

  // Archive project, from its page, with that project picked in the switcher: the page closes, the project goes to
  // Archived projects, the list shows every project's chats again (not only those with none), and Undo brings it back.
  const rows = () => page.locator('[data-slot="sidebar-thread-card"] [data-slot="thread-title"]').allInnerTexts();
  await page.getByRole('button', { name: 'Switch project' }).click();
  await page.getByRole('option', { name: 'P9 · Event Horizon' }).click();
  await page.waitForFunction(() => ![...document.querySelectorAll('[data-slot="thread-title"]')].some(e => e.textContent === 'Old chat'));
  await page.getByTitle("Open this project's page").click();
  const pj = page.locator('[data-slot="project-page"]');
  await pj.getByRole('button', { name: 'Archive project' }).click();
  await note.getByText('Archived P9 · Event Horizon').waitFor();
  assert.deepEqual((await updates())[1], { id: 'p1', archived: true });
  await pj.waitFor({ state: 'detached' });
  await page.locator('[data-slot="sidebar-thread"]', { hasText: 'Old chat' }).waitFor();
  assert.deepEqual((await rows()).sort(), ['Deploy check', 'Failed run', 'Old chat', 'Worker'], 'every project\'s chats, not only those with none');
  await shelved.getByRole('button', { name: /Archived projects/ }).click();
  await shelved.locator('[data-slot="archived-project"]', { hasText: 'P9 · Event Horizon' }).waitFor();
  await shot('sidebar-project-archived');
  await note.getByRole('button', { name: 'Undo' }).click();
  assert.deepEqual(await page.waitForFunction(() => window.calls.filter(c => c[0] === 'updateProject').length >= 3).then(updates).then(u => u[2]), { id: 'p1', archived: false });
  await shelved.waitFor({ state: 'detached' });

  // Sidebar shut: the strip has the chats going (idle, in a turn, failed unread), not the stopped read one or the archived one.
  assert.equal(await page.locator('[data-slot="bots-strip"]').count(), 0, 'no strip while the sidebar is open');
  await page.getByRole('button', { name: 'Chats sidebar' }).click();
  const strip = page.locator('[data-slot="bots-strip"]');
  await strip.waitFor();
  assert.deepEqual(await strip.locator('[data-slot="bots-strip-chat"]').evaluateAll(b => b.map(x => x.getAttribute('aria-label'))),
    ['Deploy check · Idle', 'Failed run · Failed', 'Worker · Running']);
  await shot('sidebar-bots-strip');
  await strip.getByRole('button', { name: 'Worker · Running' }).click();
  await strip.locator('[aria-current="true"][aria-label="Worker · Running"]').waitFor();
  // A phone has the Chats drawer, not the strip.
  await page.setViewportSize({ width: 390, height: 844 });
  await strip.waitFor({ state: 'detached' });
  await shot('sidebar-bots-strip-phone');
  assert.deepEqual(errors, []);
});

test('/next: the macro card says why command macros cannot run and a damaged macros file, lists the chat\'s Scheduled prompts with Edit, opens Sprint view and Sprint Setup, and clears stopped workers', { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const W = [1, 2, 3].map(n => `7777777${n}-7777-4777-8777-777777777777`), MINE = '66666666-6666-4666-8666-666666666666';
  const SCHEDS = [{ id: MINE, text: 'Summarise the day', by: 'you', paused: false, chat: A, nextRun: new Date(Date.now() + 7200000).toISOString() }];
  const open = async (list, { sprints = [{ lead: list[0].id, title: 'Sprint 1', workers: [], files: [] }], refuse = [], hidden = [], onCode } = {}) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    if (onCode) await page.route(CLICK_CODE, onCode);
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, HISTORY, SCHEDS, sprints, refuse, hidden }) => {
      localStorage.setItem('p9-next-workspace-card', JSON.stringify(hidden));
      window.__calls = [];
      window.p9 = { chat: async (action, body) => {
        window.__calls.push([action, body]);
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        // The live poll: one event batch once a test sets __push.
        if (action === 'events' && body.wait) return new Promise(r => { const t = setInterval(() => { if (window.__push) { clearInterval(t); const events = window.__push; window.__push = null; r({ status: 200, body: { events, cursor: 9 } }); } }, 100); });
        if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
        if (action === 'macros') return { status: 200, body: { macros: [{ id: 'm1', name: 'Lint', kind: 'command', command: 'pnpm lint', rev: 'r1' }], damaged: true } };
        if (action === 'macroRuns') return { status: 200, body: { runs: [], refused: 'tmux' } };
        // __noScheds: the row removed elsewhere; the read waits until the test lets it go (window.__go).
        if (action === 'schedules' && window.__noScheds) return new Promise(r => (window.__held ??= []).push(() => r({ status: 200, body: { schedules: [] } })));
        if (action === 'schedules') return { status: 200, body: { schedules: SCHEDS } };
        if (action === 'project' && window.__noProject) return { status: 500, body: { error: 'read-failed' } };
        if (action === 'project') return { status: 200, body: { project: { id: 'p1', name: 'P9 · Event Horizon', work: { kind: 'folder', folder: '/w' }, files: [], archived: false, sprints } } };
        if (action === 'archiveChat') return refuse.includes(body.id) ? { status: 409, body: { error: 'busy' } } : { status: 200, body: {} };
        if (action === 'scriptLibrary') return { status: 200, body: { library: [{ name: 'lint', command: '/usr/bin/true', point: 'before-step' }], points: ['before-step'], blocking: [], allowed: false } };
        return new Promise(() => {});
      } };
    }, { LIST: list, HISTORY, SCHEDS, sprints, refuse, hidden });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    return { page, errors, calls: (a) => page.evaluate(a => window.__calls.filter(([x]) => x === a).map(([, b]) => b), a) };
  };
  const { page, errors, calls } = await open([...LIST, ...W.map((id, i) => ({ id, provider: 'codex', title: `Worker ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: 'stopped', parent: A }))]);
  // The notes under the macros: no terminal service for a command macro, and a macros file read only in part.
  const notes = page.locator('[data-slot="macro-note"]');
  await notes.nth(1).waitFor({ timeout: 15000 });
  assert.match(await notes.nth(0).innerText(), /^Command macros need P9's terminal service/);
  assert.equal(await notes.nth(1).innerText(), 'Some entries in this project\'s macros file could not be read. The others still run.');
  // Scheduled: the chat's prompts on the card; Edit opens the dialog on that row; closing it reads the list again.
  const sched = page.locator('[data-slot="workspace-scheduled"]');
  await sched.getByText('Summarise the day').waitFor();
  const reads = (await calls('schedules')).length;
  await sched.getByRole('button', { name: 'Edit', exact: true }).click();
  const dlg = page.locator('[data-slot="schedule-dialog"]');
  await page.waitForFunction(() => document.querySelector('[data-slot="schedule-dialog"] [name="text"]')?.value === 'Summarise the day', null, { timeout: 10000 });
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT macro-card ' + (await page.screenshot()).toString('base64'));
  await page.keyboard.press('Escape');
  await dlg.waitFor({ state: 'detached' });
  await waitFor(async () => (await calls('schedules')).length > reads, 'the card read its list again');
  // The Workers header: Sprint view opens the project's page on this sprint.
  const wk = page.locator('[data-slot="workspace-workers"]');
  await wk.locator('[data-slot="workspace-sprint-view"]').click();
  await page.locator('[data-slot="sprint-page"]').waitFor({ timeout: 10000 });
  await page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Deploy check' }).click();
  // Clear 3 stopped archives each one.
  const clear = wk.locator('[data-slot="workspace-workers-clear"]');
  assert.equal(await clear.innerText(), 'Clear 3 stopped');
  await clear.click();
  await page.getByText('Archived 3 chats').waitFor({ timeout: 10000 });
  assert.deepEqual((await calls('archiveChat')).map(b => [b.id, b.archived]), W.map(id => [id, true]));
  await wk.waitFor({ state: 'detached' });
  assert.equal(await page.locator('[data-slot="macro-host"]').innerText(), 'Runs on this computer', 'no server: the macros run here');
  // Sprint Setup: the sprint this chat leads, its scripts.
  await page.locator('[data-slot="macro-sprint-setup"]').click();
  await page.locator('[data-slot="sprint-scripts"]').waitFor({ timeout: 10000 });
  assert.deepEqual(errors, []);
  // A closed sprint's lead with no workers left: the section stays to clear the chat itself.
  const c = await open(LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)));
  const wk2 = c.page.locator('[data-slot="workspace-workers"]');
  await wk2.waitFor({ timeout: 15000 });
  assert.match((await wk2.innerText()).replace(/\s+/g, ' '), /Sprint Closed · no workers left Clear this chat/i);
  await wk2.locator('[data-slot="workspace-workers-clear"]').click();
  await c.page.getByText('Archived Deploy check').waitFor({ timeout: 10000 });
  assert.deepEqual((await c.calls('archiveChat')).map(b => b.id), [A]);
  // An archived lead no longer offers to clear itself again, nor Sprint Setup or its Scheduled rows (the old card's).
  await wk2.waitFor({ state: 'detached', timeout: 10000 });
  await c.page.locator('[data-slot="workspace-scheduled"]').waitFor({ state: 'detached', timeout: 10000 });
  assert.equal(await c.page.locator('[data-slot="macro-sprint-setup"]').count(), 0);
  // No project: Sprint Setup is off and says why.
  await c.page.locator('[data-slot="sidebar-thread-card"]', { hasText: 'Old chat' }).click();
  const setup = c.page.locator('[data-slot="macro-sprint-setup"]');
  assert.deepEqual([await setup.getAttribute('aria-disabled'), await setup.getAttribute('title')], ['true', 'This chat has no project']);
  assert.deepEqual(c.errors, []);
  // A closed sprint whose lead still has a worker not stopped: Clear takes the stopped ones, goes on past a refusal, and the
  // lead stays while a worker is left. A project with no sprint: Sprint Setup opens the script library alone.
  const V = ['55555551-5555-4555-8555-555555555555', '55555552-5555-4555-8555-555555555555', '55555553-5555-4555-8555-555555555555'];
  const d = await open([...LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)),
    ...V.map((id, i) => ({ id, provider: 'codex', title: `Helper ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: i === 2 ? 'idle' : 'stopped', parent: A }))], { sprints: [], refuse: [V[0]] });
  const clear3 = d.page.locator('[data-slot="workspace-workers-clear"]');
  await clear3.waitFor({ timeout: 15000 });
  assert.equal(await clear3.innerText(), 'Clear 2 stopped', 'Helper 3 is idle, so the lead stays and the label does not say it goes');
  await clear3.click();
  await d.page.getByText('Archived Helper 2. One chat was not archived (busy).').waitFor({ timeout: 10000 });
  assert.deepEqual((await d.calls('archiveChat')).map(b => b.id), [V[0], V[1]], 'the lead stays: a worker is left');
  await d.page.locator('[data-slot="macro-sprint-setup"]').click();
  const lib = d.page.locator('[data-slot="sprint-scripts"]');
  await lib.getByRole('heading', { name: 'Your script library' }).waitFor({ timeout: 10000 });
  await lib.locator('[data-slot="script-row"][data-where="library"]', { hasText: 'lint' }).waitFor();
  assert.deepEqual(await lib.locator('[data-slot="script-row"]').getByRole('button').allInnerTexts(), ['Edit', 'Remove'], 'no Add to sprint');
  assert.equal(await lib.getByRole('button', { name: 'Save to sprint' }).count(), 0);
  assert.equal((await d.calls('scriptLibrary')).at(-1).sprint, undefined, 'the library, for no sprint');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT macro-library ' + (await d.page.screenshot()).toString('base64'));
  assert.deepEqual(d.errors, []);
  // Every worker stopped: the label says the lead goes too, and it does, after the workers.
  // Pressed twice while the code that archives is still loading: the first press does it all once the code comes, the second sends nothing.
  let letGo, askedCode = 0; const loaded = new Promise(r => { letGo = r; });
  const all = await open([...LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)),
    ...V.slice(0, 2).map((id, i) => ({ id, provider: 'codex', title: `Helper ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: 'stopped', parent: A }))],
  { onCode: async route => { askedCode++; await loaded; await route.continue(); } });
  const clear4 = all.page.locator('[data-slot="workspace-workers-clear"]');
  await clear4.waitFor({ timeout: 15000 });
  assert.equal(await clear4.innerText(), 'Clear 2 stopped and this chat');
  assert.match(await clear4.getAttribute('title'), /then this lead chat/);
  await clear4.click(); await clear4.click();
  await waitFor(() => askedCode === 1, 'the press asks for the code');
  await all.page.waitForTimeout(300);
  assert.deepEqual(await all.calls('archiveChat'), [], 'held: nothing sent yet');
  letGo();
  await all.page.getByText('Archived 3 chats').waitFor({ timeout: 10000 });
  await all.page.waitForTimeout(300);
  assert.deepEqual((await all.calls('archiveChat')).map(b => b.id), [V[0], V[1], A]);
  assert.deepEqual(all.errors, []);
  // That code does not load: the note says so and nothing is sent; pressed again once it can load, it clears them.
  const lost = await open([...LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)),
    ...V.slice(0, 2).map((id, i) => ({ id, provider: 'codex', title: `Helper ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: 'stopped', parent: A }))],
  { onCode: route => route.abort() });
  const clear6 = lost.page.locator('[data-slot="workspace-workers-clear"]');
  await clear6.click({ timeout: 15000 });
  await lost.page.getByText(`That did not work: 2 chats were not archived (${NOT_LOADED}). This lead chat stays while a worker is left.`, { exact: true }).waitFor({ timeout: 10000 });
  assert.deepEqual(await lost.calls('archiveChat'), [], 'nothing sent');
  assert.equal(await clear6.innerText(), 'Clear 2 stopped and this chat', 'the button is still there');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT clear-not-loaded ' + (await lost.page.screenshot()).toString('base64'));
  await lost.page.unrouteAll();
  await clear6.click();
  await lost.page.getByText('Archived 3 chats').waitFor({ timeout: 10000 });
  assert.deepEqual((await lost.calls('archiveChat')).map(b => b.id), [V[0], V[1], A]);
  assert.deepEqual(lost.errors, []);
  // Every worker stopped but one refuses its archive: the lead is not tried, and the note says it stays.
  const kept = await open([...LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)),
    ...V.slice(0, 2).map((id, i) => ({ id, provider: 'codex', title: `Helper ${i + 1}`, folder: '/w', project: 'p1', created: T0, used: T0 - i, state: 'stopped', parent: A }))], { refuse: [V[0]] });
  const clear5 = kept.page.locator('[data-slot="workspace-workers-clear"]');
  await clear5.waitFor({ timeout: 15000 });
  assert.equal(await clear5.innerText(), 'Clear 2 stopped and this chat');
  await clear5.click();
  await kept.page.getByText('Archived Helper 2. One chat was not archived (busy). This lead chat stays while a worker is left.', { exact: true }).waitFor({ timeout: 10000 });
  assert.deepEqual((await kept.calls('archiveChat')).map(b => b.id), [V[0], V[1]], 'the lead is not tried: a worker is left');
  if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT clear-kept ' + (await kept.page.screenshot()).toString('base64'));
  assert.deepEqual(kept.errors, []);
  // Workers hidden in the card's checklist: the empty list is not "no workers left", so no Clear this chat.
  const e = await open([...LIST.map(x => (x.id === A ? { ...x, sprintClosed: true } : x)),
    { id: V[0], provider: 'codex', title: 'Helper 1', folder: '/w', project: 'p1', created: T0, used: T0, state: 'idle', parent: A }], { hidden: ['workers'] });
  await e.page.locator('[data-slot="macro-note"]').first().waitFor({ timeout: 15000 });
  assert.equal(await e.page.locator('[data-slot="workspace-workers"]').count(), 0);
  assert.deepEqual(e.errors, []);
  // A sprint closed while the page is open: the lead's sprint-state event says so and it offers Clear this chat, with no
  // list read (the list here still says open, so a read taken onto the row would hide the button).
  const f = await open(LIST);
  await f.page.locator('[data-slot="macro-note"]').first().waitFor({ timeout: 15000 });
  assert.equal(await f.page.locator('[data-slot="workspace-workers"]').count(), 0);
  const listsBefore = (await f.calls('list')).length;
  await f.page.evaluate(A => { window.__push = [{ type: 'sprint-state', conversation: A, data: { sprintClosed: true } }]; }, A);
  await f.page.locator('[data-slot="workspace-workers"]').getByText('Clear this chat').waitFor({ timeout: 10000 });
  assert.equal((await f.calls('list')).length, listsBefore, 'a batch of events reads no list');
  // Edit on a row another window removed meanwhile does nothing (the dialog reads the list and closes), as the old card's.
  await f.page.evaluate(() => { window.__noScheds = true; });
  await f.page.locator('[data-slot="workspace-scheduled"]').getByRole('button', { name: 'Edit', exact: true }).click();
  const dlg2 = f.page.locator('[data-slot="schedule-dialog"]');
  await dlg2.waitFor({ timeout: 10000 });
  // Save while its row is still being read adds nothing and says why.
  await dlg2.locator('[name="text"]').fill('Something else');
  await dlg2.getByRole('button', { name: 'Schedule', exact: true }).click();
  await dlg2.getByText('This prompt is still being read. Try again in a moment.').waitFor({ timeout: 10000 });
  await f.page.evaluate(() => { for (const go of window.__held ?? []) go(); });
  await dlg2.waitFor({ state: 'detached', timeout: 10000 });
  assert.equal((await f.calls('saveSchedule')).length, 0);
  // The project not read: Sprint Setup opens the script library alone, as the old window's.
  await f.page.evaluate(() => { window.__noProject = true; });
  await f.page.locator('[data-slot="macro-sprint-setup"]').click();
  await f.page.locator('[data-slot="sprint-scripts"]').getByRole('heading', { name: 'Your script library' }).waitFor({ timeout: 10000 });
  assert.deepEqual(f.errors, []);
});

// A streamed piece hands the screen the same object for every message it did not change, so only the reply
// that grew is drawn again (NextApp.tsx keepRow).
test('live store: a streamed piece keeps every unchanged message the same object; only the growing reply is new', async (t) => {
  const b = bridge(), store = createLiveStore(createSeededFakeStore(), b.bridge).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length);
  b.push(chunk(9, A, ' Done.'));
  const before = (await until(store, s => s.chats.find(c => c.id === A).messages.at(-1).text === ' Done.')).chats.find(c => c.id === A).messages;
  b.push(chunk(10, A, ' More.'));
  const after = (await until(store, s => s.chats.find(c => c.id === A).messages.at(-1).text === ' Done. More.')).chats.find(c => c.id === A).messages;
  assert.equal(after.length, before.length);
  assert.deepEqual(after.map((m, i) => m === before[i]), [...before.slice(0, -1).map(() => true), false]);
});

// While a turn streams tool calls: the reader's place, draft, selection and open menu all stay put (the old chat view's
// streaming guarantees, ported for the flip).
// One chat streaming tool calls under a reader who is busy in it.
async function streamingKeeps(t, phone) {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage(phone ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } : { viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  const live = LIST.map(c => (c.id === A ? { ...c, state: 'running' } : c));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); HISTORY.push(...e); wake?.(); };
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [{ id: 'p1', name: 'P9 · Event Horizon', folder: '/w' }] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 8 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 8 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST: live, HISTORY: HISTORY.slice(0, -1) });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  const reply = page.locator('[data-reply] p').last();
  await reply.waitFor({ timeout: 15000 });
  let n = 9;
  // Three tool calls, each drawn before the next: a step row in the thread.
  const stream = async () => {
    for (let i = 0; i < 3; i++, n++) {
      const title = `Read part${n}.md`;
      const before = await page.evaluate(() => document.querySelector('[data-slot="chat-main"]').textContent);
      await page.evaluate(([c, title]) => window.push({ cursor: c, conversation: '11111111-1111-4111-8111-111111111111', type: 'update', at: Date.now(), data: { sessionUpdate: 'tool_call', toolCallId: 's' + c, title, kind: 'read', status: 'pending' } }), [n, title]);
      // The steps fold under a closed "Running N steps" line, so wait for the thread's text to change, not for the title.
      await page.waitForFunction((was) => document.querySelector('[data-slot="chat-main"]').textContent !== was, before);
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))));
    }
  };
  const box = page.locator('[data-slot="chat-dock"] textarea').first();
  await box.fill('half a thought');
  await box.evaluate((el) => { window.__box = el; });
  // Scrolled up from the end (a tall space above its first row makes the short thread scroll; padding on the scroller itself would grow the box): the view holds still while steps arrive.
  await page.evaluate(() => new Promise((ok) => { const el = document.querySelector('[data-slot="chat-main"] .next-gutter-stable'), frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)));
    const to = async (top) => { el.scrollTop = top; el.dispatchEvent(new Event('scroll')); await frame(); };
    el.firstElementChild.style.marginTop = '2000px';
    // At the end first, then up 40 px (the last reply stays on screen), as a reader moves: a move down to the same place would keep the follow on.
    frame().then(() => to(el.scrollHeight)).then(() => to(el.scrollHeight - el.clientHeight - 40)).then(ok); }));
  const top = () => page.evaluate(() => document.querySelector('[data-slot="chat-main"] .next-gutter-stable').scrollTop);
  const at = await top();
  assert.ok(at > 0, 'the chat scrolls');
  await stream();
  assert.equal(await top(), at, 'a scrolled-up chat holds still while tool calls arrive');
  // The last reply on screen selected (scrolled up, the newest one is below the view, and a pick out of sight has no
  // Comment): its Comment stays, on the same words, and the draft keeps its box and text.
  const shown = await page.evaluate(() => {
    const v = document.querySelector('[data-slot="thread-scroll"]').getBoundingClientRect();
    return [...document.querySelectorAll('[data-reply] p')].findLastIndex((p) => { const r = p.getBoundingClientRect(); return r.top >= v.top && r.bottom <= v.bottom; });
  });
  assert.ok(shown >= 0, 'a reply is on screen');
  const pick = page.locator('[data-reply] p').nth(shown);
  if (phone) await pick.tap(); // a touch: the phone reads the selection once its handles settle, 250 ms on
  await pick.evaluate((p) => {
    const w = document.createTreeWalker(p, NodeFilter.SHOW_TEXT), nodes = [];
    for (let x = w.nextNode(); x; x = w.nextNode()) nodes.push(x);
    const r = document.createRange(); r.setStart(nodes[0], 0); r.setEnd(nodes.at(-1), nodes.at(-1).data.length);
    getSelection().removeAllRanges(); getSelection().addRange(r);
    p.closest('[data-reply]').dispatchEvent(new MouseEvent('mouseup', { bubbles: true }));
  });
  const pop = page.locator('[data-slot="comment-pop"]');
  await pop.waitFor({ timeout: 5000 });
  if (phone) await page.waitForTimeout(300); // past the settle, so the stream below is what would move it
  const words = await page.evaluate(() => getSelection().toString());
  assert.ok(words.length > 0, 'something is selected');
  await stream();
  assert.equal(await pop.count(), 1, 'the Comment stays, once');
  assert.equal(await page.evaluate(() => getSelection().toString()), words, 'on the same words');
  assert.deepEqual(await box.evaluate((el) => [el === window.__box, el.value]), [true, 'half a thought'], 'the draft keeps its box and text');
  if (phone) {
    // The box focused, typing (a focus there drops the selection, so on its own): it keeps its node, text and focus.
    await page.evaluate(() => getSelection().removeAllRanges());
    await box.tap();
    await stream();
    assert.deepEqual(await box.evaluate((el) => [el === window.__box, el.value, document.activeElement === el]), [true, 'half a thought', true], 'the box keeps its node, text and focus');
    assert.deepEqual(errors, []);
    return;
  }
  await pop.click();
  await page.locator('[data-slot="quote-box"]').waitFor();
  await page.keyboard.press('Escape');
  await page.locator('[data-slot="quote-box"]').waitFor({ state: 'detached' });
  // The model menu, open: it stays open with the focus in it.
  await page.locator('[data-slot="model-menu-trigger"]').first().click();
  const menu = page.locator('[data-slot="model-menu-popover"]');
  await menu.waitFor();
  const inMenu = () => page.evaluate(() => !!document.activeElement?.closest('[data-slot="model-menu-popover"]'));
  assert.equal(await inMenu(), true, 'the focus is in the menu');
  await stream();
  assert.equal(await menu.count(), 1, 'the model menu stays open');
  assert.equal(await inMenu(), true, 'with the focus still in it');
  assert.equal(await box.inputValue(), 'half a thought');
  assert.deepEqual(errors, []);
}

test('/next live: while tool calls stream in, a scrolled-up chat holds still, the draft, selection and its Comment stay, and the model menu stays open', { timeout: 60000 }, (t) => streamingKeeps(t, false));
test('/next live on a phone: while tool calls stream in, a scrolled-up chat holds still, a touch selection keeps its Comment, and the box keeps its node, text and focus', { timeout: 60000 }, (t) => streamingKeeps(t, true));

test('/next live: a chat hidden behind a footer page or Dev gets steps and text meanwhile, and comes back at the reader\'s place', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // One chat long enough to read from the middle.
  const history = [];
  for (let i = 0; i < 40; i++) history.push(ev(history.length + 1, A, 'user', { text: `Question ${i}` }),
    ev(history.length + 2, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Answer ${i}. `.repeat(30) }, messageId: 'm' + i }),
    ev(history.length + 3, A, 'turn-end', { stopReason: 'end_turn' }));
  await page.addInitScript(({ LIST, HISTORY }) => {
    let queue = [], wake = null;
    window.push = (...e) => { queue.push(...e); HISTORY.push(...e); wake?.(); };
    window.waiting = () => queue.length;
    window.p9 = { chat: async (action, body) => {
      if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 999 } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 999 } };
      if (action === 'events') {
        if (!queue.length) await new Promise(r => { wake = r; });
        const events = queue.splice(0);
        return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
      }
      return new Promise(() => {});
    } };
  }, { LIST: LIST.filter(c => c.id === A), HISTORY: history });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('Question 39', { exact: true }).waitFor({ timeout: 15000 });
  const scroller = page.locator('[data-slot="thread-scroll"]');
  const top = () => scroller.evaluate(e => Math.round(e.scrollTop));
  await scroller.hover();
  await page.mouse.wheel(0, -1500);
  await page.waitForTimeout(500);
  const before = await top();
  assert.ok(before > 1000, 'read from the middle');
  let n = 1000;
  // A step and a line of text land while the chat is hidden, and are taken in (the poll emptied) before it shows again.
  const arrive = async () => {
    await page.evaluate(([c, conv]) => window.push(
      { cursor: c, conversation: conv, type: 'update', at: Date.now(), data: { sessionUpdate: 'tool_call', toolCallId: 's' + c, title: 'Read notes.md', kind: 'read', status: 'completed' } },
      { cursor: c + 1, conversation: conv, type: 'update', at: Date.now(), data: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: `Hidden line ${c}. `.repeat(20) }, messageId: 'h' + c } },
      { cursor: c + 2, conversation: conv, type: 'turn-end', at: Date.now(), data: { stopReason: 'end_turn' } }), [n, A]);
    n += 3;
    await page.waitForFunction(() => window.waiting() === 0);
    await page.waitForTimeout(300); // drawn into the hidden thread
  };
  // A footer page draws in the chat's own scroller (its short body clamps it to the top).
  for (const name of ['Usage', 'Terminal']) {
    await page.locator('[data-slot="sidebar-footer"]').getByRole('button', { name, exact: true }).click();
    await page.locator('[data-slot="footer-page"]').waitFor();
    await arrive();
    await page.locator('[data-slot="footer-page"]').getByRole('button', { name: 'Done', exact: true }).click();
    await page.locator('[data-slot="footer-page"]').waitFor({ state: 'detached' });
    await page.getByText(`Hidden line ${n - 3}.`, { exact: false }).first().waitFor({ state: 'attached' });
    await page.waitForTimeout(300);
    assert.equal(await top(), before, `${name}: back at the reader's place after steps came in`);
  }
  // Dev hides the chat beside the editor.
  const modes = page.getByRole('group', { name: 'Focus mode' });
  await modes.getByRole('button', { name: 'Dev', exact: true }).click();
  await page.waitForTimeout(300);
  await arrive();
  await modes.getByRole('button', { name: 'Chat', exact: true }).click();
  await page.getByText('Question 39', { exact: true }).waitFor();
  await page.waitForTimeout(300);
  assert.equal(await top(), before, 'Dev: back at the reader\'s place after steps came in');
  assert.deepEqual(errors, []);
});

test('/next: a window opens in Chat, and with Chat Focus off opens on the first focus still on', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const open = async (focus) => {
    const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
    const errors = []; page.on('pageerror', e => errors.push(e.message));
    await page.addInitScript(({ LIST, focus }) => {
      window.p9 = { version: '0.1.9', setSettings: async s => s, mission: async () => new Promise(() => {}),
        getSettings: async () => ({ zoom: 1, closeOnSend: false, focus, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
        chat: async (action, body) => {
          if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
          if (action === 'projects') return { status: 200, body: { projects: [] } };
          if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
          return new Promise(() => {});
        } };
    }, { LIST, focus });
    await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
    await page.locator('[data-slot="focus-switcher"]').waitFor({ timeout: 15000 });
    const pressed = page.locator('[data-slot="focus-switcher"] button[aria-pressed="true"]');
    const seen = [];
    for (let i = 0; i < 20; i++) { seen.push((await pressed.allInnerTexts()).map(x => x.trim()).join()); await page.waitForTimeout(100); }
    assert.deepEqual(errors, []);
    return [...new Set(seen)];
  };
  assert.deepEqual(await open({ chat: true, dev: true, mission: true }), ['Chat'], 'Chat is the first and only focus shown');
  const off = await open({ chat: false, dev: true, mission: true });
  assert.deepEqual(off, ['Dev'], 'Chat Focus off: opens on Dev, the first still on, and never shows Chat');
});

test('/next: Settings New chats saves go one at a time, a thrown save does not hold the next, an older answer is not shown, and reopening reads what another window saved', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The stub keeps the daemon's rule: each save merges its field and counts up rev.
  await page.addInitScript(() => {
    window.sent = []; window.held = []; window.mode = '';
    window.starts = { twelfth: { model: '', effort: '' }, rev: 0 };
    const lists = { twelfth: { state: 'ok', at: 1, model: { options: [{ value: 'quick', name: 'Quick' }, { value: 'deep', name: 'Deep' }] },
      pickers: [{ id: 'effort', category: 'thought_level', name: 'Effort', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] }] } };
    window.p9 = {
      version: '0.1.9',
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
      setSettings: async s => s,
      mission: async () => new Promise(() => {}),
      chat: async (action, body) => {
        if (action === 'newChatDefaults' && !body.set) return { status: 200, body: structuredClone(window.starts) };
        if (action === 'newChatDefaults') {
          window.sent.push(body.set);
          if (window.mode === 'hold') await new Promise(r => window.held.push(r));
          if (window.mode === 'throw') { window.mode = ''; throw new Error('gone'); }
          for (const [a, f] of Object.entries(body.set)) window.starts = { ...window.starts, [a]: { ...window.starts[a], ...f }, rev: window.starts.rev + 1 };
          if (window.mode === 'old') { window.mode = ''; return { status: 200, body: { twelfth: { model: 'deep', effort: '' }, rev: 0 } }; }
          return { status: 200, body: structuredClone(window.starts) };
        }
        if (action === 'list') return { status: 200, body: { conversations: [], lists } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'twelfth', name: 'Twelfth agent', short: 'Twelfth', first: 'Ask', modes: [{ name: 'Ask', tier: 1 }] }] } };
        if (action === 'events' && body.only) return { status: 200, body: { events: [], cursor: 1 } };
        return new Promise(() => {});
      },
    };
  });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.waitForFunction(() => document.querySelector('[data-slot="sidebar-footer"]'));
  const w = page.locator('[data-slot="settings-window"]');
  const openSettings = async () => {
    await page.getByRole('button', { name: 'Settings', exact: true }).first().click();
    await w.locator('nav').getByRole('button', { name: 'Chat Focus', exact: true }).click();
    await w.locator('[data-slot="settings-starts"]').waitFor({ timeout: 15000 });
  };
  const value = name => page.evaluate(n => document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`)?.dataset.value, name);
  const settled = (name, want) => page.waitForFunction(([n, v]) => { const b = document.querySelector(`[data-slot="settings-window"] button[aria-label="${n}"]`);
    return b && !b.disabled && b.dataset.value === v; }, [name, want]);
  const choose = async (name, item) => { await page.getByRole('menu').waitFor({ state: 'detached' }); await w.getByRole('button', { name, exact: true }).click(); await page.getByRole('menuitemradio', { name: item, exact: true }).click(); };
  const MODEL = 'Default model for Twelfth', EFFORT = 'Default effort for Twelfth';
  await openSettings();
  await settled(MODEL, '');
  // One at a time: the effort is not sent while the model's save is out, and goes once that one is answered.
  await page.evaluate(() => { window.mode = 'hold'; });
  await choose(MODEL, 'Quick');
  await page.waitForFunction(() => window.held.length === 1);
  await choose(EFFORT, 'High');
  await page.waitForTimeout(500);
  assert.deepEqual(await page.evaluate(() => window.sent), [{ twelfth: { model: 'quick' } }], 'the second waits for the first');
  assert.equal(await value(MODEL), '', 'nothing shown as saved before the daemon answers');
  await page.evaluate(() => { window.mode = ''; window.held.shift()(); });
  await page.waitForFunction(() => window.sent.length === 2);
  await page.evaluate(() => window.held.splice(0).forEach(r => r()));
  await settled(MODEL, 'quick'); await settled(EFFORT, 'high');
  // A save that throws says so and does not hold the next.
  await page.evaluate(() => { window.mode = 'throw'; });
  await choose(MODEL, 'Deep');
  await w.getByRole('alert').filter({ hasText: 'Not saved' }).waitFor();
  await settled(MODEL, 'quick');
  await choose(EFFORT, 'Low');
  await settled(EFFORT, 'low');
  // An answer older than one already shown (a lower rev) is not shown.
  await page.evaluate(() => { window.mode = 'old'; });
  await choose(EFFORT, 'High');
  await page.waitForFunction(() => window.mode === '');
  await page.waitForTimeout(300);
  assert.equal(await value(MODEL), 'quick', 'the rev 0 answer did not put back Deep');
  // Another window saves; Settings opened again reads it.
  await page.keyboard.press('Escape');
  await w.waitFor({ state: 'detached' });
  await page.evaluate(() => { window.starts = { ...window.starts, twelfth: { ...window.starts.twelfth, model: 'deep' }, rev: window.starts.rev + 1 }; });
  await openSettings();
  await settled(MODEL, 'deep');
  assert.deepEqual(errors, []);
});

test('/next live: a resumed chat\'s own model, effort and mode show on its pills after the window reloads', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  // The daemon's half (the session put back on them) is chat.test 'resume: a chat keeps its
  // model, effort and mode across a daemon restart'. Here the chat's history as the daemon replays it after the restarts.
  // The model names come from the catalog's ladder, not literals here.
  const [SMALL, , BIG] = CATALOG.find((x) => x.id === 'claude').ladder, Big = BIG[0].toUpperCase() + BIG.slice(1);
  const o = (...v) => v.map(x => ({ value: x, name: x[0].toUpperCase() + x.slice(1) }));
  const history = [
    ev(1, A, 'config', { model: { current: 'default', options: o('default', BIG, SMALL) }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'medium', options: o('low', 'medium', 'high') }] }),
    ev(2, A, 'user', { text: 'config' }),
    ev(3, A, 'config', { model: { current: BIG, options: o('default', BIG, SMALL) }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'high', options: o('low', 'medium', 'high') }] }),
    ev(4, A, 'mode', { mode: 'plan', name: 'Plan' }),
    chunk(5, A, `config:model=${BIG},effort=high`), ev(6, A, 'turn-end', { stopReason: 'end_turn' }),
    ev(7, A, 'resumed', { model: Big }),
    ev(8, A, 'config', { model: { current: BIG, options: o('default', BIG, SMALL) }, pickers: [{ id: 'effort', name: 'Effort', category: 'thought_level', current: 'high', options: o('low', 'medium', 'high') }] }),
    ev(9, A, 'mode', { mode: 'plan', name: 'Plan' }),
  ];
  await page.addInitScript(({ LIST, HISTORY }) => {
    window.p9 = { version: '0.1.9', setSettings: async s => s, mission: async () => new Promise(() => {}),
      getSettings: async () => ({ zoom: 1, closeOnSend: false, focus: { chat: true, dev: true, mission: true }, pet: {}, name: '', xfer: { fileMiB: 512, files: 20000, sendGiB: 4 } }),
      chat: async (action, body) => {
        if (action === 'list') return { status: 200, body: { conversations: LIST, lists: {} } };
        if (action === 'projects') return { status: 200, body: { projects: [] } };
        if (action === 'agents') return { status: 200, body: { agents: [{ id: 'claude', name: 'Claude', short: 'Claude', first: 'Manual', modes: [{ name: 'Plan', tier: 0 }, { name: 'Manual', tier: 1 }, { name: 'Accept edits', tier: 2 }] }] } };
        if (action === 'events' && body.only?.length === 0) return { status: 200, body: { events: [], cursor: 999 } };
        if (action === 'events' && body.only) return { status: 200, body: { events: HISTORY.filter(e => body.only.includes(e.conversation)), cursor: 999 } };
        return new Promise(() => {});
      } };
    localStorage.setItem('p9-mode:claude', 'Manual'); // this computer's last mode, not the chat's own
  }, { LIST: LIST.filter(c => c.id === A), HISTORY: history });
  const pills = async () => {
    await page.getByText(`config:model=${BIG},effort=high`, { exact: true }).waitFor({ timeout: 15000 });
    const trigger = page.locator('[data-slot="model-menu-trigger"]');
    await page.waitForFunction((label) => (document.querySelector('[data-slot="model-menu-trigger"]')?.innerText ?? '').includes(label), `${Big} · High`, { timeout: 5000 })
      .catch(async () => assert.fail('model pill: ' + await trigger.innerText()));
    await trigger.click();
    const perm = page.locator('[data-slot="permissions-trigger"]');
    await perm.waitFor();
    assert.equal((await perm.innerText()).trim(), 'Plan', 'the mode is the chat\'s own');
    await page.keyboard.press('Escape');
    await page.locator('[data-slot="model-menu-popover"]').waitFor({ state: 'detached' });
  };
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await pills();
  await page.reload(); // the app restarted
  await pills();
  assert.deepEqual(errors, []);
});
