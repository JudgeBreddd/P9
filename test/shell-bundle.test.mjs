// The desktop shell's bundle (phase 4, window-5, list 29). Two budgets (O124): BUDGET, the raw bytes of the /_astro/ scripts
// the page parses before the shell is usable ("P9_STARTUP"), and USABLE_BUDGET, the warm median ms from navigation start to the
// shell's own "p9-shell-usable" mark (controller.mjs, set where the shell drops data-pending and its buttons work); everything is logged first, so the file still measures main. Logs "P9_BUNDLE <json>": every JS file the
// built shell page (apps/web/dist/index.html) loads, followed through its imports, with raw and gzip bytes; then one
// launch per run x5 with "P9_SHELL_AT <json>" (below) and, on the last, "P9_SHOT shell <png base64>" so the shell's look can be compared side by side,
// and "P9_SCRIPTS <json>": the /_astro/ scripts the page has parsed, from Chrome's debugger, with raw bytes.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, existsSync } from 'node:fs';
import { mkdtemp } from 'node:fs/promises';
import { gzipSync } from 'node:zlib';
import os from 'node:os';
import path from 'node:path';
import { _electron } from '@playwright/test';
import { daemon, root } from './helpers.mjs';

const dist = path.join(root, 'apps/web/dist');
// ponytail: one fixed budget, raw bytes of JS parsed at startup (827844 after window-5; 841636 with @xterm/xterm 6.1.0-beta.337,
// the terminal chunk +6957; about 1.5% headroom); raise it on purpose. 855412: O173 B's Discard button and its per-file save guard (+423 on 854989). 855468: O181 waiting-project rows and the separator fixup (+56 on 855412). 855480: O136 a profile chat's Claude row shows Claude's start (+12 on 855468). 855507: O137 the Settings default mode is saved to the daemon (+27 on 855480). 855522: O131 a New chat reads the saved defaults again after a failed first read (+15 on 855507). 855691: O131 label, "(Default)" marks the Settings default when one is set (+169 on 855522). 856178: O133 the Model and Effort pills name what the chat runs, a pick not taken yet shown as pending (+487 on 855691). 856182: O131 a Default save draws the open chats again (+4 on 856178). 856277: O125 (4) the queue strip shows the oldest wait (+95 on 856182). 856577: O191 the Usage window shows each provider profile as its own row (+300 on 856277). 858483: O197 Settings > Notices, a Note or Message row per kind of worker notice (+1906 on 856577). 858656: O197 FIX1 Notices saves one after another, a pick still saving stays shown (+173 on 858483). 858744: O197 FIX2 a pending Notices pick cleared by its own write number (+88 on 858656).
// O124: the budget counts only scripts parsed before the shell is usable (the terminal chunk loads after it since O118), set
// to the measured 0 B-spread size; lower it when startup JS shrinks, never raise it to fit a change. 499551: O124 on a8ed192
// (dev space x5, 0 spread; all parsed JS with the idle terminal chunk was 838879, against the old budget 858744).
// 493827: O249 (#513), the Mission edit form loading on its first open (-7.0 KB) less #513's launch and queue code (+1.2 KB).
// 488464: O249 part 2, the send-to-server move and the screenshot loader (shots.mjs) each loading on first use, and one
// chat lookup (sess) for 17 copies in chat-view (-5.4 KB net).
// 471653: O324, the first-run wizard loading on first use, out of the shell's startup JS — the 489147 that O223 (#670)
// and AGY's setup lines raised on purpose by the owner (2026-12-02), taken back down as planned. Measured on the branch.
// 471910: O324 review round 1 (#676), the dialog's close-to-tour handling and the chunk-missing Reload button moved into
// the shell's always-loaded startup JS, where the review asked them to live (+257 on 471653; raised on purpose, owner ask).
// 472911: the Usage page's per-account rows (+1001 on 471910).
// 472934: single redraw owner for the Usage modal (+23 on 472911).
// 474659: per-message timestamps (O333) and chat event-loop recovery after a sleep (O332) on 472934 (+1725).
// 474726: no new jump while a shown chat still loads from the last one (O335, +67 on 474659).
// 474800: the jump guard also counts the side pane's chat and skips a retrying load (O335 r1, +74 on 474726).
// 474910: the jump guard waits only on a drawn chat's history request in flight (O335 r2, +110 on 474800).
// 474917: the jump guard is checked again when a jump lands (O335 r1b, +7 on 474910).
// 475014: the live-chat transport moved into its own module, live-call.mjs (migration 3.2 PR 1, +97 on 474917).
// 475201: O313, each drawn chat block keyed by its event so a redraw keeps its node, a tool call's screenshots and plan
// button too (+187 on 475014; the lead's ask).
// 475319: an archived project's refused create named in words, in the shared chatFailed (+118 on 475201).
// 475600: the chat event rebuild moved into chat-events.mjs, shared with /next; the window's hooks object costs +281.
// 476181: Show earlier's paging and the sender name moved into chat-events.mjs, shared with /next, with the protocol's
// TAIL_MAX (+581 on 475600, measured on this branch merged with main).
// 474405: the icon table shares one stroke frame, paying for the spent dollars on the usage rows; locked to the measured
// size on this branch merged with main.
// 474335: the goal line opens in place while it has focus (CSS, tabindex only), paid for by the Drafts button using the
// shared ghost-button attributes (-70 on 474405; measured on this branch).
// 476049: path links in replies (+650 on 475399, the owner's approved size for them; the rest loads with the first reply).
// 476155: main was 476119 after /next's remote connect (13d3a98e, +70 on 476049, /next's standing raise); Write it
// (F10 G3) adds +36 after five trims on its branch, the owner's approved raise (2026-12-06). Measured merged with main.
// 476187: the macro form's rules move to macro-rules.mjs, shared by the old form and /next's lazy form, so the bundler
// gives them their own chunk and the startup preload list names one more file (+32, no code at startup; /next's standing
// raise after two trims: code trims cannot shorten a file name, and putting the rules in macro-words.mjs would load them
// at /next's start). Measured merged with main.
// 476315: the old Settings' "New Chat screen" switch (one box and its handler, in the shell's startup Settings code), after two trims.
// 476335: that row's "i" tip (every Settings row has one), after two trims (476521 -> 476374 -> 476335).
// 476369: the same switch measured merged with main's Write it words (write-why.mjs): 34 more once both minify together.
// 476443: /next's Settings gets the Maintenance group, sharing the restart notice (wiz-err.mjs) and the Updates line with
// the old screen, after two trims.
// 476451: that restart notice made one function both screens call (+8 after two trims: 476482 -> 476453 -> 476451).
// 476618: /next Settings > Chat Focus (Notices, Chats) shares its words with the old screen (delegation.mjs), after two
// trims (476732 -> 476663 -> 476618).
// 476718: the old screen opens the sprint a /next project page asked for, once its projects are in, after two trims
// (476792 -> 476753 -> 476718).
// 476725 (2026-12-08): /next's What's new imports the change list the old screen already loads (whats-new.mjs), so the
// bundler moves that file into a chunk both pages share: 7 bytes of import between chunks, no old-screen code added, so no trim.
// 476955: two fixes, +230 together on 476725: a focused keyed row keeps its focus when rows swap without moveBefore
// (morph.mjs; two trims first: the fallback written shorter -8, two shorter equivalents -33), and Create PR's request
// tells the agent to name staged files outside the list and unpushed commits and ask (two trims first: the request
// reworded -36, its list built without spreads -6); the owner's OK to raise by the gap after two trims. Measured here.
const BUDGET = 476955;
// ponytail: warm median of four launches against one fixed line (O124). 300: CI's measured median 221 ms plus a 79 ms margin
// (about a third, for runner noise); CI x5 on 2edeb22, runs 691347 932428 226241 467595 763484, warm medians 221 233 226 217
// 221 (spread 217-233; dev space x5 median 123). Lower it when startup gets faster, never raise it to fit a change.
const USABLE_BUDGET = 300;
const USABLE = 'p9-shell-usable';

test('Shell bundle: JS the desktop shell page loads, and its look', { timeout: 300000 }, async (t) => {
  const html = readFileSync(path.join(dist, 'index.html'), 'utf8');
  const seen = new Map(), todo = [...html.matchAll(/["'(](\/_astro\/[^"'()\s]+\.js)/g)].map((m) => m[1]);
  while (todo.length) {
    const url = todo.pop(); if (seen.has(url)) continue;
    const file = path.join(dist, url); if (!existsSync(file)) continue;
    const src = readFileSync(file);
    seen.set(url, { raw: src.length, gzip: gzipSync(src).length });
    const dir = path.posix.dirname(url);
    for (const m of src.toString().matchAll(/(?:from|import)\s*\(?\s*["'](\.\.?\/[^"']+\.js)["']/g)) todo.push(path.posix.join(dir, m[1]));
  }
  const files = [...seen].map(([url, s]) => ({ file: path.posix.basename(url), ...s })).sort((a, b) => b.raw - a.raw);
  const sum = (k) => files.reduce((n, f) => n + f[k], 0);
  const inlineScripts = [...html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/g)].reduce((n, m) => n + m[1].length, 0);
  console.log('P9_BUNDLE ' + JSON.stringify({ jsRaw: sum('raw'), jsGzip: sum('gzip'), files: files.length, htmlBytes: html.length, inlineScripts, island: html.includes('<astro-island'), top: files.slice(0, 6) }));
  assert.ok(files.length > 0, 'the shell page loads JS');

  // Five launches on one profile (the first is a first run). Per launch, ms from the launch call: the shell's markup on the
  // page (#rChat has a size), the shell's code run (mountShell has put its icon in #rChat), DOMContentLoaded and load.
  const instance = await daemon(t);
  const profile = path.join(await mkdtemp(path.join(os.tmpdir(), 'p9-shell-bundle-')), 'profile');
  const env = { ...process.env }; delete env.ELECTRON_RUN_AS_NODE;
  const init = () => {
    const at = window.__shellAt = {}; const now = () => Math.round(performance.now());
    document.addEventListener('DOMContentLoaded', () => { at.dcl = now(); });
    addEventListener('load', () => { at.load = now(); });
    const tick = () => {
      const el = document.getElementById('rChat');
      if (el && at.markup === undefined && el.getBoundingClientRect().width) at.markup = now();
      if (el && at.mounted === undefined && el.querySelector('svg')) at.mounted = now();
      if (at.mounted === undefined || at.markup === undefined) setTimeout(tick, 2);
    };
    tick();
  };
  const launches = [];
  for (let i = 0; i < 5; i++) {
    const t0 = Date.now();
    const app = await _electron.launch({ args: [path.join(root, 'apps/desktop/start.cjs'), '--state', instance.state, '--user-data-dir=' + profile], env, chromiumSandbox: true, timeout: 20000 });
    await app.context().addInitScript(init);
    const proc = app.process();
    try {
      const page = await app.firstWindow({ timeout: 20000 });
      await page.waitForURL(/^p9:\/\/app\//, { timeout: 20000 });
      await page.locator('#rChat svg').waitFor({ timeout: 20000 });
      await page.waitForFunction((name) => performance.getEntriesByName(name).length > 0, USABLE, { timeout: 20000 })
        .catch(() => assert.fail(`launch ${i + 1}: the shell never set its "${USABLE}" mark`));
      const { origin, at, usable } = await page.evaluate((name) => ({ origin: performance.timeOrigin, at: window.__shellAt || {}, usable: Math.round(performance.getEntriesByName(name)[0].startTime) }), USABLE);
      const from = (k) => at[k] === undefined ? null : Math.round(origin - t0 + at[k]);
      launches.push({ usable, markup: from('markup'), mounted: from('mounted'), dcl: from('dcl'), load: from('load') });
      if (i === 4) {
        await page.waitForTimeout(1500);
        // The size that counts: every /_astro/ script the page has parsed by now, from Chrome's debugger (Debugger.enable
        // reports the scripts already parsed). The walk above reads imports from the files and missed both terminal.*.js
        // (main) and a backtick import() (after #116); this list cannot miss a script the page runs.
        const cdp = await app.context().newCDPSession(page), parsed = new Set();
        cdp.on('Debugger.scriptParsed', (e) => { const m = /\/_astro\/([^/?#]+\.js)$/.exec(e.url); if (m) parsed.add(m[1]); });
        await cdp.send('Debugger.enable'); await page.waitForTimeout(500); await cdp.detach();
        const sizes = (list) => list.map((file) => ({ file, raw: readFileSync(path.join(dist, '_astro', file)).length })).sort((a, b) => b.raw - a.raw);
        const scripts = sizes([...parsed]), scriptsRaw = scripts.reduce((n, f) => n + f.raw, 0);
        console.log('P9_SCRIPTS ' + JSON.stringify({ raw: scriptsRaw, files: scripts.length, scripts }));
        assert.ok(scripts.length > 0, 'the shell page parsed JS from /_astro/');
        // O116: the QR library (qrcode-generator, about 44 KB) loads with the Continue on phone dialog, not at startup.
        const qr = scripts.filter((f) => readFileSync(path.join(dist, '_astro', f.file), 'utf8').includes('createSvgTag')).map((f) => f.file);
        assert.deepEqual(qr, [], `the shell page parsed the QR library at startup in ${qr.join(', ')}`);
        // O124: the scripts parsed before the shell is usable. The window reloads with the debugger already on, and the usable mark
        // calls a binding the moment it is set; the debugger's script events and the binding's call come in order on this one
        // session, so every script before the call is startup JS and every one after it (the idle terminal chunk) is not.
        const pre = await app.context().newCDPSession(page), order = [];
        pre.on('Debugger.scriptParsed', (e) => { const m = /\/_astro\/([^/?#]+\.js)$/.exec(e.url || ''); if (m) order.push(m[1]); });
        pre.on('Runtime.bindingCalled', (e) => { if (e.name === '__p9usable') order.push(null); });
        await pre.send('Runtime.enable'); await pre.send('Runtime.addBinding', { name: '__p9usable' }); await pre.send('Page.enable');
        await pre.send('Page.addScriptToEvaluateOnNewDocument', { source: `{ const mark = performance.mark.bind(performance);
          performance.mark = (name, o) => { const r = mark(name, o); if (name === ${JSON.stringify(USABLE)}) __p9usable(''); return r; }; }` });
        await pre.send('Debugger.enable'); order.length = 0; // the scripts of the page before the reload are reported first
        await page.reload(); await page.locator('#rChat svg').waitFor({ timeout: 20000 });
        await page.waitForFunction((name) => performance.getEntriesByName(name).length > 0, USABLE, { timeout: 20000 });
        // The idle loads after it (O118's terminal chunk, O261's project page) come in, to be listed as after: up to 10 s for the
        // project page's, which waits for an idle moment (2 s at most) after the window's load.
        const pages = (files) => files.filter((f) => readFileSync(path.join(dist, '_astro', f), 'utf8').includes('data-sp-scripts'));
        await page.waitForTimeout(2500);
        for (let i = 0; i < 30 && !pages(order.slice(order.indexOf(null) + 1)).length; i++) await page.waitForTimeout(250);
        await pre.detach();
        const cut = order.indexOf(null);
        assert.ok(cut > 0, `the reload's usable mark came ${cut < 0 ? 'never' : 'before any script'}: ${JSON.stringify(order)}`);
        const startup = sizes([...new Set(order.slice(0, cut))]), startupRaw = startup.reduce((n, f) => n + f.raw, 0);
        console.log('P9_STARTUP ' + JSON.stringify({ raw: startupRaw, files: startup.length, after: [...new Set(order.slice(cut + 1))], scripts: startup }));
        assert.ok(startupRaw <= BUDGET, `the shell page parsed ${startupRaw} bytes of JS before it was usable, over the budget of ${BUDGET} by ${startupRaw - BUDGET}. The budget only goes down: cut what grew, never raise BUDGET to pass.`);
        // O261: the project page's code (projects-view.mjs) is not on the startup path; it loads once the window is idle.
        assert.deepEqual(pages(startup.map((f) => f.file)), [], 'the project page\'s code was parsed before the shell was usable');
        assert.equal(pages([...new Set(order.slice(cut + 1))]).length, 1, 'the project page\'s code loaded once the window was idle');
        const png = await page.screenshot({ animations: 'disabled' });
        if (!process.env.GITHUB_ACTIONS) console.log('P9_SHOT shell ' + png.toString('base64'));
        assert.ok(await page.locator('[data-p9-island]').count() === 1, 'the shell markup is on the page once');
      }
    } finally {
      await Promise.race([app.close(), new Promise((resolve) => setTimeout(resolve, 15000))]); proc.kill();
    }
  }
  const median = (list) => { const s = [...list].sort((a, b) => a - b); return s[Math.floor(s.length / 2)]; };
  const warm = launches.slice(1), pick = (k) => median(warm.map((l) => l[k]));
  console.log('P9_SHELL_AT ' + JSON.stringify({ first: launches[0], warm: { usable: pick('usable'), markup: pick('markup'), mounted: pick('mounted'), dcl: pick('dcl'), load: pick('load') }, launches }));
  // C1 (O286): time on a shared runner is not a pass/fail fact. The warm-usable budget is checked only where P9_TIMED is set
  // (CI's quarantine job, which reports and never blocks; or by hand); the byte budget above stays blocking everywhere.
  if (process.env.P9_TIMED) assert.ok(pick('usable') <= USABLE_BUDGET, `the shell was usable at a warm median of ${pick('usable')} ms from navigation start, over the budget of ${USABLE_BUDGET} ms: ${JSON.stringify(warm.map((l) => l.usable))}`);
});
