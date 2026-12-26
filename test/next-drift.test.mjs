import test from 'node:test';
import assert from 'node:assert/strict';
import { cp, mkdtemp, mkdir, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { checkNextDrift } from '../scripts/check-next-drift.mjs';
import { checkComponentPins, pinnedFiles } from '../scripts/check-component-pins.mjs';

const root = fileURLToPath(new URL('../', import.meta.url));

test('drift check 1: clean /next passes, planted raw <button> fails, components/ui Button passes', async () => {
  assert.deepEqual(await checkNextDrift(root), [], 'clean /next tree must pass drift check');

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-drift1-'));
  try {
    const nextDir = path.join(tmp, 'apps/web/src/next');
    await mkdir(nextDir, { recursive: true });

    const planted = path.join(nextDir, 'Planted.tsx');
    await writeFile(planted, 'export function Bad() { return <button type="button">Click</button>; }\n');
    const badFindings = await checkNextDrift(tmp);
    assert.ok(badFindings.some((f) => f.rule === 'raw-button' && f.file.endsWith('Planted.tsx')), 'raw <button> must fail');

    await writeFile(planted, 'import { Button } from "@/components/ui/button";\nexport function Good() { return <Button>Click</Button>; }\n');
    assert.deepEqual(await checkNextDrift(tmp), [], 'components/ui <Button> must pass');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('drift check 3: what /next imports is checked wherever it lives; tags and attributes are read parsed, not by line', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-drift3-'));
  const put = async (rel, text) => { await mkdir(path.dirname(path.join(tmp, rel)), { recursive: true }); await writeFile(path.join(tmp, rel), text); };
  const rules = async () => (await checkNextDrift(tmp)).map((f) => `${f.file}:${f.line} ${f.rule}`).sort();
  try {
    await writeFile(path.join(tmp, 'duwop-source.json'), JSON.stringify({ files: [{ target: 'src/components/ui/pinned.tsx', sha256: 'x' }, { target: 'src/components/ui/wrapper.tsx', sha256: 'x' }] }));
    await put('apps/web/src/components/ui/pinned.tsx', 'export const Pinned = () => <button />;\n');
    await put('apps/web/src/components/ui/loose.tsx', 'export const Loose = () => <button />;\n');
    await put('apps/web/src/components/helper.tsx', 'export const Helper = () => <button>Raw</button>;\n');
    // Through a pinned file: what it loads is still checked.
    await put('apps/web/src/components/ui/wrapper.tsx', "import { Deep } from './deep';\nimport { Far } from '../far';\nexport const W = () => <button><Deep /><Far /></button>;\n");
    await put('apps/web/src/components/ui/deep.tsx', 'export const Deep = () => null;\n');
    await put('apps/web/src/components/far.tsx', 'export const Far = () => <textarea />;\n');
    // A type-only import loads nothing.
    await put('apps/web/src/components/ui/typed.tsx', 'export type T = string; export const X = () => <button />;\n');
    // A package in this repo, outside apps/web/src.
    await put('packages/kit/raw.tsx', 'export const Raw = () => <input />;\n');
    // The page's own markup and an .astro component it uses.
    await put('apps/web/src/pages/next.astro', "---\nimport Panel from '../components/Panel.astro';\n---\n<!doctype html>\n<!-- <button> in a comment -->\n<body><button>raw</button><Panel /></body>\n<style>.x{color:red}</style>\n");
    await put('apps/web/src/components/Panel.astro', '---\n---\n<div>\n  <select></select>\n</div>\n');
    await put('apps/web/src/next/Entry.tsx', [
      "import { Helper } from '../components/helper';",
      "import { Pinned } from '@/components/ui/pinned';",
      "import { Loose } from '@/components/ui/loose';",
      "import { lazy, createElement } from 'react';",
      "export const A = () => <a href=\"https://x.test/a\">x</a>;",
      'export const B = () => <p title="a//b"><button>after a string with two slashes</button></p>;',
      'export const C = () => <div role=',
      '  "dialog">split</div>;',
      "export const D = () => <div {...{ role: 'menu' }} />;",
      "const T = 'textarea'; export const E = () => <T />;",
      "// <button> in a comment, and '<select role=\"menu\">' in a string: text, not markup",
      "export const F = () => <p>{'<input popover>'}</p>;",
      "const input = 'search'; export const G = () => <input />;",
      "import { W } from '@/components/ui/wrapper'; import type { T } from '@/components/ui/typed'; import { Raw } from '../../../../packages/kit/raw';",
      "export const H = () => createElement('div', { role: 'listbox' });",
      '',
    ].join('\n'));
    assert.deepEqual(await rules(), [
      'apps/web/src/components/Panel.astro:4 raw-select',
      'apps/web/src/components/far.tsx:1 raw-textarea',
      'apps/web/src/components/helper.tsx:1 raw-button',
      'apps/web/src/components/ui/deep.tsx:1 unpinned-ui',
      'apps/web/src/components/ui/loose.tsx:1 unpinned-ui',
      'apps/web/src/next/Entry.tsx:10 raw-textarea',
      'apps/web/src/next/Entry.tsx:13 raw-input',
      'apps/web/src/next/Entry.tsx:15 hand-rolled-overlay-role',
      'apps/web/src/next/Entry.tsx:6 raw-button',
      'apps/web/src/next/Entry.tsx:7 hand-rolled-overlay-role',
      'apps/web/src/next/Entry.tsx:9 hand-rolled-overlay-role',
      'apps/web/src/pages/next.astro:6 raw-button',
      'packages/kit/raw.tsx:1 raw-input',
    ]);
    // A module nothing in /next imports is not /next's: it may draw its own controls.
    await put('apps/web/src/components/elsewhere.tsx', 'export const X = () => <select />;\n');
    assert.equal((await rules()).some((r) => r.includes('elsewhere')), false);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('drift check 4: an inline type import still loads, a bundled .astro script is read, spread and alias names resolve by scope', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-drift4-'));
  const put = async (rel, text) => { await mkdir(path.dirname(path.join(tmp, rel)), { recursive: true }); await writeFile(path.join(tmp, rel), text); };
  try {
    await put('apps/web/src/components/ui/inline.tsx', 'export type U = string;\n');
    await put('apps/web/src/components/boot.tsx', 'export const Z = () => <dialog />;\n');
    await put('apps/web/src/components/inl.tsx', 'export const Y = () => <select />;\n');
    await put('apps/web/src/pages/next.astro', ['---', '---', '<body></body>', '<script>', "import '../components/boot';", "createElement('button');", '</script>', "<script is:inline>import '../components/inl';</script>", "<!-- <script>import '../components/inl';</script> -->", '<script type="application/json">{}</script>', ''].join('\n'));
    await put('apps/web/src/next/Small.tsx', [
      "import { type U } from '@/components/ui/inline';",
      "const p = { role: 'menu' }; export const S = () => <div {...p} />;",
      "function f() { const B = 'button'; return <B />; }",
      "function g() { const B = 'span'; return <B />; }",
      'export const h = (B) => <B />;',
      '',
    ].join('\n'));
    assert.deepEqual((await checkNextDrift(tmp)).map((f) => `${f.file}:${f.line} ${f.rule}`).sort(), [
      'apps/web/src/components/boot.tsx:1 raw-dialog',
      'apps/web/src/components/ui/inline.tsx:1 unpinned-ui',
      'apps/web/src/next/Small.tsx:2 hand-rolled-overlay-role',
      'apps/web/src/next/Small.tsx:3 raw-button',
      'apps/web/src/pages/next.astro:6 raw-button',
    ]);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('drift check 5: a script src is followed, a script-shaped string is not a script, names resolve by TypeScript scope', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-drift5-'));
  const put = async (rel, text) => { await mkdir(path.dirname(path.join(tmp, rel)), { recursive: true }); await writeFile(path.join(tmp, rel), text); };
  try {
    await put('apps/web/src/components/srcmod.ts', "import './raw';\n");
    await put('apps/web/src/components/raw.tsx', 'export const R = () => <textarea />;\n');
    await put('apps/web/src/components/inl.tsx', 'export const Y = () => <select />;\n');
    await put('apps/web/src/components/fm.tsx', 'export const F = () => <input />;\n');
    await put('apps/web/src/pages/next.astro', ['---', "const s = \"<script>import '../components/fm';</script>\";", '---',
      '<div title="<script>import \'../components/fm\';</script>"></div>', '<script src="../components/srcmod.ts"></script>',
      '<script is:inline src="../components/inl.tsx"></script>', ''].join('\n'));
    await put('apps/web/src/next/Scope.tsx', [
      "const C = 'button'; export const k = (xs) => { for (const C of xs) return <C />; };",
      "const q = { role: 'menu' }; export const c = () => { try { return 1; } catch (q) { return <div {...q} />; } };",
      "let D = 'button'; D = 'span'; export const d = () => <D />;",
      "const r = { role: 'dialog' } as const; export const e = () => <div {...r} />;",
      "const w = { role: 'menu' } satisfies object; export const f = () => <div {...w} />;",
      "let E = 'button'; export const g = () => <E />;",
      '',
    ].join('\n'));
    assert.deepEqual((await checkNextDrift(tmp)).map((f) => `${f.file}:${f.line} ${f.rule}`).sort(), [
      'apps/web/src/components/raw.tsx:1 raw-textarea',
      'apps/web/src/next/Scope.tsx:4 hand-rolled-overlay-role',
      'apps/web/src/next/Scope.tsx:5 hand-rolled-overlay-role',
      'apps/web/src/next/Scope.tsx:6 raw-button',
    ]);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('drift check 6: script edges: a line-1 script, a self-closing script, same-value and destructuring writes, an inline cast spread', async () => {
  const tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-drift6-'));
  const put = async (rel, text) => { await mkdir(path.dirname(path.join(tmp, rel)), { recursive: true }); await writeFile(path.join(tmp, rel), text); };
  const rules = async () => (await checkNextDrift(tmp)).map((f) => `${f.file}:${f.line} ${f.rule}`).sort();
  try {
    await put('apps/web/src/components/a.tsx', 'export const A = () => <input />;\n');
    await put('apps/web/src/components/b.tsx', 'export const B = () => <select />;\n');
    await put('apps/web/src/components/c.tsx', 'export const C = () => <textarea />;\n');
    // No frontmatter: the first script sits on line 1, after the parse's own prefix.
    await put('apps/web/src/pages/next.astro', [
      "<script>import '../components/a'; React.createElement('button');</script>",
      '<script src="../components/b.tsx" />',
      '<div title="a>b"></div>',
      "<script>import '../components/c';</script>",
      '',
    ].join('\n'));
    await put('apps/web/src/next/Writes.tsx', [
      "let D = 'button'; D = 'button'; export const d = () => <D />;",
      "let T = 'button'; [T] = ['span']; export const t = () => <T />;",
      "let U = 'button'; ({ U } = { U: 'span' }); export const u = () => <U />;",
      "let V = 'button'; for (V of ['span']); export const v = () => <V />;",
      "const o = { role: 'menu' }; o.role = 'note'; export const w = () => <div {...o} />;",
      "const p = { role: 'menu' }; p['role'] = 'note'; export const x = () => <div {...p} />;",
      "const o2 = { role: 'menu' }; o2.id = 'x'; o2.s.role = 1; o2['onClick'] = f; export const y = () => <div {...o2} />;",
      "const o3 = { role: 'menu' }; o3[key] = 1; export const z = () => <div {...o3} />;",
      "var W = 'button'; var W = 'span'; export const ww = () => <W />;",
      '',
    ].join('\n'));
    await put('apps/web/src/next/Spread.tsx', [
      "const role = 'menu'; export const a = () => <div {...({ role } as const)} />;",
      "export const b = () => <div {...({ role: 'dialog' } satisfies object)} />;",
      "const base = { popover: 'auto' }; export const c = () => <div {...({ ...base } as const)} />;",
      "const R = 'tooltip'; export const d = () => <div role={R} />;",
      'const q = { ...q }; export const e = () => <div {...q} />;',
      "const a2 = { role: 'menu' }; const b2 = { ...a2, ...a2 }; export const f = () => <div {...b2} />;",
      '',
    ].join('\n'));
    assert.deepEqual(await rules(), [
      'apps/web/src/components/a.tsx:1 raw-input',
      'apps/web/src/components/b.tsx:1 raw-select',
      'apps/web/src/components/c.tsx:1 raw-textarea',
      'apps/web/src/next/Spread.tsx:1 hand-rolled-overlay-role',
      'apps/web/src/next/Spread.tsx:2 hand-rolled-overlay-role',
      'apps/web/src/next/Spread.tsx:3 hand-rolled-popover',
      'apps/web/src/next/Spread.tsx:4 hand-rolled-overlay-role',
      'apps/web/src/next/Spread.tsx:6 hand-rolled-overlay-role',
      'apps/web/src/next/Writes.tsx:1 raw-button',
      'apps/web/src/next/Writes.tsx:7 hand-rolled-overlay-role',
      'apps/web/src/pages/next.astro:1 raw-button',
    ].sort());

    // With frontmatter (CRLF too) the script body keeps the page's lines.
    await put('apps/web/src/pages/next.astro', ['---', 'const x = 1;', '---', '<p>hi</p>', "<script>React.createElement('button');</script>", ''].join('\r\n'));
    await rm(path.join(tmp, 'apps/web/src/next'), { recursive: true });
    assert.deepEqual(await rules(), ['apps/web/src/pages/next.astro:5 raw-button']);
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

test('drift check 2: clean pins pass, one-character edit to an installed component fails', async () => {
  const clean = await checkComponentPins(root);
  assert.ok(clean.count > 0, 'manifest must pin installed components');
  assert.deepEqual(clean.mismatches, [], 'clean checkout must match all pinned sha256 hashes');

  const tmp = await mkdtemp(path.join(os.tmpdir(), 'p9-drift2-'));
  try {
    await cp(path.join(root, 'duwop-source.json'), path.join(tmp, 'duwop-source.json'));
    for (const f of await pinnedFiles(root)) await cp(path.join(root, f.path), path.join(tmp, f.path));

    const target = path.join(tmp, 'apps/web/src/components/ui/button.tsx');
    const text = await readFile(target, 'utf8');
    await writeFile(target, text + ' ');

    const after = await checkComponentPins(tmp);
    assert.ok(after.mismatches.some((m) => m.path === 'apps/web/src/components/ui/button.tsx' && m.reason === 'sha256-mismatch'),
      'one-character edit must fail sha256 pin check');
  } finally {
    await rm(tmp, { recursive: true, force: true });
  }
});

// A pinned file without `text eol=lf` checks out with CRLF on Windows, its sha256 changes, and the Windows installers
// fail the pin check (nightly v0.1.9-beta.26: context-menu.tsx was pinned in #785 but not listed here).
test('every pinned file keeps LF on every checkout (.gitattributes text eol=lf)', async () => {
  const pinned = await pinnedFiles(root);
  const attributes = new Set((await readFile(path.join(root, '.gitattributes'), 'utf8')).split('\n')
    .map((line) => line.trim().split(/\s+/)).filter((f) => f.includes('eol=lf')).map((f) => f[0]));
  const missing = pinned.map((f) => f.path).filter((p) => !attributes.has(`/${p}`));
  assert.deepEqual(missing, [], 'add `/<path> text eol=lf` to .gitattributes for each pinned file');
});

// astro.config.mjs points @radix-ui/react-dialog at lib/no-radix-dialog.mjs, whose parts throw when drawn. That is safe only
// while cmdk is the one package that asks for it and nothing here draws cmdk's own dialog.
test('cmdk\'s own dialog, left out of the build, is used by nothing', async () => {
  const web = path.join(root, 'apps/web/src'), users = [], bad = [];
  for (const f of await readdir(web, { recursive: true })) {
    if (!/\.(tsx?|jsx?|mjs|astro)$/.test(f)) continue;
    const text = await readFile(path.join(web, f), 'utf8'), file = f.split(path.sep).join('/');
    if (/["']cmdk["']/.test(text)) users.push(file);
    if (/["']@radix-ui\//.test(text)) bad.push(file);
  }
  assert.deepEqual(users, ['components/ui/command.tsx'], 'cmdk is imported only by the shared command menu');
  assert.deepEqual(bad, [], 'nothing imports Radix');
  // In that one file: one import from cmdk, and only the parts named here, so no other way to its dialog.
  const menu = await readFile(path.join(web, 'components/ui/command.tsx'), 'utf8');
  assert.equal(menu.match(/["']cmdk["']/g).length, 1, 'command.tsx imports cmdk once');
  const left = menu.replace(/(import \{ defaultFilter, useCommandState, Command as |<\/?|typeof )CommandPrimitive(\.(Input|List|Empty|Group|Separator|Item))?(?=[\s>])/g, '');
  assert.ok(!left.includes('CommandPrimitive'), 'command.tsx uses a part of cmdk not in this list; for a dialog use CommandDialog');
  // Each package's block in the lockfile's snapshots, and whether it lists Radix's dialog.
  const lock = (await readFile(path.join(root, 'pnpm-lock.yaml'), 'utf8')).replaceAll('\r\n', '\n');
  const asks = lock.slice(lock.indexOf('\nsnapshots:')).split(/\n(?=  \S)/).filter((b) => /^ {6}'@radix-ui\/react-dialog':/m.test(b)).map((b) => /^\s*'?(@?[^@']+)@/.exec(b)?.[1]);
  assert.deepEqual([...new Set(asks)], ['cmdk'], 'only cmdk asks for Radix\'s dialog; another package that does would get parts that throw');
  const stub = await import('../apps/web/src/lib/no-radix-dialog.mjs');
  for (const part of Object.keys(stub)) assert.throws(stub[part], /cmdk's own dialog is left out/, part);
  // What cmdk's own code takes from Radix's dialog: a part the stub lacks would be undefined, with only a warning from the build.
  const dist = path.dirname(fileURLToPath(import.meta.resolve('cmdk'))), taken = new Set();
  for (const f of await readdir(dist)) {
    if (!f.endsWith('.mjs')) continue;
    const code = await readFile(path.join(dist, f), 'utf8');
    for (const [, what, from] of code.matchAll(/\b(?:import|export)\s*([^;"']*?)\s*(?:from\s*)?\(?["'](@radix-ui\/react-dialog[^"']*)["']/g)) {
      const name = from === '@radix-ui/react-dialog' && /^\*\s*as\s+([\w$]+)$/.exec(what)?.[1];
      assert.ok(name, `cmdk takes Radix's dialog in a new way (${what} from ${from}): check lib/no-radix-dialog.mjs still covers it`);
      for (const [, part] of code.matchAll(new RegExp(`(?<![\\w$.])${name.replaceAll('$', '\\$')}\\.([\\w$]+)`, 'g'))) taken.add(part);
    }
  }
  assert.deepEqual([...taken].sort(), Object.keys(stub).sort(), 'lib/no-radix-dialog.mjs has just the parts cmdk takes from Radix\'s dialog');
});
