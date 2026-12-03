// A comment in apps, packages or scripts says what the code does and why; row and PR numbers, dates, review rounds
// and who asked are history, which lives in commits and PRs, not code. This check counts history comment lines per
// file and holds each file to its ALLOW number, so the counts only go down (same shape as test/model-literals.test.mjs).
// To lower a number: rewrite that file's history comments, run COMMENT_HISTORY_PRINT=1 node test/comment-history.test.mjs
// and paste the map it prints over ALLOW below.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { root } from './helpers.mjs';

// The count of history comment lines per file when this check started. Only a file with a count is listed.
const ALLOW = {
  'apps/desktop/dev-ipc.mjs': 3,
  'apps/desktop/dev-preload.cjs': 1,
  'apps/desktop/editor-host.mjs': 4,
  'apps/desktop/installed-offer.mjs': 1,
  'apps/desktop/main.mjs': 23,
  'apps/desktop/pets-ipc.mjs': 2,
  'apps/desktop/project-routes.mjs': 8,
  'apps/desktop/remote.mjs': 4,
  'apps/desktop/server-update.mjs': 1,
  'apps/desktop/use-installed.mjs': 2,
  'apps/dev/client.js': 5,
  'apps/server/acp-v2.mjs': 15,
  'apps/server/acp.mjs': 3,
  'apps/server/agents.mjs': 3,
  'apps/server/agy-usage.mjs': 1,
  'apps/server/auth.mjs': 1,
  'apps/server/auto-archive.mjs': 6,
  'apps/server/carry.mjs': 3,
  'apps/server/chat.mjs': 208,
  'apps/server/child-env.mjs': 2,
  'apps/server/claude-usage.mjs': 1,
  'apps/server/delegate.mjs': 80,
  'apps/server/deps.mjs': 2,
  'apps/server/folder-copy.mjs': 9,
  'apps/server/idle-stop.mjs': 1,
  'apps/server/ledger.mjs': 15,
  'apps/server/macros.mjs': 16,
  'apps/server/main.mjs': 4,
  'apps/server/mcp.mjs': 3,
  'apps/server/memory.mjs': 1,
  'apps/server/mission-fields.mjs': 1,
  'apps/server/mission.mjs': 21,
  'apps/server/move.mjs': 3,
  'apps/server/phone-errors.mjs': 1,
  'apps/server/projects.mjs': 18,
  'apps/server/schedules.mjs': 3,
  'apps/server/server.mjs': 27,
  'apps/server/setup-routes.mjs': 22,
  'apps/server/shell-edits.mjs': 7,
  'apps/server/sprint-files.mjs': 12,
  'apps/server/sprint-hooks.mjs': 40,
  'apps/server/telemetry.mjs': 3,
  'apps/server/update.mjs': 2,
  'apps/server/usage-history.mjs': 1,
  'apps/server/worker-folders.mjs': 21,
  'apps/server/xfer.mjs': 1,
  'apps/web/public/duwop-boot.js': 1,
  'apps/web/public/sw.js': 1,
  'apps/web/src/artifact.mjs': 2,
  'apps/web/src/cards-modal.mjs': 3,
  'apps/web/src/chat-files.mjs': 3,
  'apps/web/src/chat-view.mjs': 73,
  'apps/web/src/commands.mjs': 1,
  'apps/web/src/composer.mjs': 8,
  'apps/web/src/controller.mjs': 49,
  'apps/web/src/devices-view.mjs': 1,
  'apps/web/src/drafts.mjs': 1,
  'apps/web/src/files-view.mjs': 3,
  'apps/web/src/helpers.mjs': 15,
  'apps/web/src/k9/bento/layout.mjs': 1,
  'apps/web/src/k9/k9.mjs': 11,
  'apps/web/src/k9/layout.mjs': 2,
  'apps/web/src/k9/menu.mjs': 3,
  'apps/web/src/k9/omakase.mjs': 2,
  'apps/web/src/k9/quick-note.mjs': 2,
  'apps/web/src/k9/settings.mjs': 1,
  'apps/web/src/k9/views.mjs': 1,
  'apps/web/src/k9/waiting-items.mjs': 2,
  'apps/web/src/k9/widgets/apps.mjs': 1,
  'apps/web/src/k9/widgets/data.mjs': 2,
  'apps/web/src/k9/widgets/section.mjs': 1,
  'apps/web/src/k9/widgets/waiting.mjs': 1,
  'apps/web/src/landing-sky.mjs': 1,
  'apps/web/src/lib/theme.ts': 1,
  'apps/web/src/macro-card.mjs': 22,
  'apps/web/src/mission-sprint.mjs': 2,
  'apps/web/src/mission-view.mjs': 20,
  'apps/web/src/morph.mjs': 4,
  'apps/web/src/move-fx.mjs': 1,
  'apps/web/src/panel.mjs': 20,
  'apps/web/src/phone-errors.ts': 1,
  'apps/web/src/phone-projects.mjs': 2,
  'apps/web/src/phone.ts': 122,
  'apps/web/src/pinned.mjs': 4,
  'apps/web/src/press-hold.mjs': 1,
  'apps/web/src/projects-view.mjs': 14,
  'apps/web/src/quote.mjs': 10,
  'apps/web/src/settings-view.mjs': 16,
  'apps/web/src/shell-start.ts': 3,
  'apps/web/src/shots.mjs': 1,
  'apps/web/src/side.mjs': 3,
  'apps/web/src/sprint-copy-view.mjs': 1,
  'apps/web/src/sprint-scripts-view.mjs': 4,
  'apps/web/src/sprint-view.mjs': 15,
  'apps/web/src/terminal.mjs': 2,
  'packages/files/index.mjs': 2,
  'packages/files/win32.mjs': 13,
  'scripts/agents.mjs': 1,
  'scripts/gate.mjs': 7,
  'scripts/green-check.mjs': 6,
  'scripts/launch-diag.mjs': 1,
  'scripts/mem-guard.mjs': 1,
  'scripts/package-windows.mjs': 2,
  'scripts/shot.mjs': 1,
  'scripts/teh.mjs': 7,
  'scripts/with-tmp.mjs': 2
};

// A history line names where work came from instead of what it does: a row id, an issue or PR number, a date, a review
// round, or work attributed to the owner. One line counts once, however many names it carries.
const HISTORY = /\bO\d{3}\b|#\d{3,}\b|\b20\d\d-\d\d-\d\d\b|\bround \d+\b|\bthe owner\b/i;
// Only code is read; a script or markup file's comments are out of reach, and node_modules and build output are not ours.
const CODE = /\.(?:mjs|cjs|js|jsx|mts|cts|ts|tsx)$/;
const SKIP = ['node_modules', 'dist', 'out', 'build'];

// The history-bearing source lines of a code file, read the way the parser attaches its comments. The walk is
// over tokens. Every comment is either on a later line inside a token's leading trivia, which the leading
// ranges at the token's position collect, or on the same line right after a token, which only the trailing
// ranges at that token's end return: the leading scan starts collecting past a line break, never before one.
// Together they find every comment, including one inside an empty parameter list, array or object where no
// node starts or ends, and a // inside a string, a template or a regex is never a comment, because those are
// tokens. JSX text runs read like comments to the scanner, so every JsxText span is kept on the way and any
// range that starts inside one is dropped: it is rendered text, where a real comment never starts (JSX
// comments live in expression containers), while a real comment after any JSX expression, self-closing or
// paired, starts outside every span and stays. A range counts each source line it spans whose slice of the
// comment matches; the Set holds a line to one count however many ranges sit on it.
function commentLines(file, text) {
  const sf = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, true, /\.(?:jsx|tsx)$/.test(file) ? ts.ScriptKind.TSX : ts.ScriptKind.TS);
  const starts = sf.getLineStarts(), ranges = new Map(), spans = [];
  const add = (found) => {
    for (const range of found ?? []) if (range.kind === ts.SyntaxKind.SingleLineCommentTrivia || range.kind === ts.SyntaxKind.MultiLineCommentTrivia) ranges.set(range.pos, range);
  };
  const visit = (node) => {
    if (node.kind === ts.SyntaxKind.JsxText || node.kind === ts.SyntaxKind.JsxTextAllWhiteSpaces) spans.push([node.pos, node.end]);
    const children = node.getChildren(sf);
    if (children.length) { for (const child of children) visit(child); return; }
    add(ts.getLeadingCommentRanges(text, node.pos));
    add(ts.getTrailingCommentRanges(text, node.end));
  };
  visit(sf);
  add(ts.getLeadingCommentRanges(text, sf.endOfFileToken.pos));
  for (const pos of [...ranges.keys()]) if (spans.some(([start, end]) => pos >= start && pos < end)) ranges.delete(pos);
  const lines = new Set();
  for (const range of ranges.values()) {
    if (!HISTORY.test(text.slice(range.pos, range.end))) continue;
    for (let line = sf.getLineAndCharacterOfPosition(range.pos).line, last = sf.getLineAndCharacterOfPosition(range.end).line; line <= last; line++) {
      if (HISTORY.test(text.slice(Math.max(range.pos, starts[line]), Math.min(range.end, line + 1 < starts.length ? starts[line + 1] : text.length)))) lines.add(line);
    }
  }
  return lines;
}

// Every scanned file gets an entry, zero or not, so a file missing from the walk (deleted or renamed) is told apart
// from one that dropped to zero.
export function historyCounts(files, read) {
  const counts = {};
  for (const file of files) {
    if (!CODE.test(file) || file.split('/').some((part) => SKIP.includes(part))) continue;
    const text = read(file);
    // A matching comment slice is a substring of the raw text, so a file with no match anywhere needs no parse.
    counts[file] = HISTORY.test(text) ? commentLines(file, text).size : 0;
  }
  return counts;
}

export function historyProblems(counts, allow = ALLOW) {
  const problems = [];
  for (const file of new Set([...Object.keys(counts), ...Object.keys(allow)])) {
    const n = counts[file] ?? 0, kept = allow[file] ?? 0;
    if (file in allow && !(file in counts)) problems.push(`${file}: gone from the walk, remove it from ALLOW`);
    else if (n > kept) problems.push(`${file}: ${n} history comment lines, allowed ${kept}. Say what the code does and why; history goes in the commit and the PR.`);
    else if (n < kept) problems.push(`${file}: now ${n}, lower ALLOW to ${n}.`);
  }
  return problems;
}

// A walk, not git ls-files: the dev space's copy has no .git.
function walk() {
  return ['apps', 'packages', 'scripts'].flatMap((top) => readdirSync(path.join(root, top), { recursive: true, withFileTypes: true })
    .filter((d) => d.isFile()).map((d) => path.relative(root, path.join(d.parentPath, d.name)).split(path.sep).join('/')));
}

if (process.env.COMMENT_HISTORY_PRINT) {
  // The regeneration mode: print the map a fresh ALLOW holds, every file with a count, sorted by path.
  const counts = historyCounts(walk(), (f) => readFileSync(path.join(root, f), 'utf8'));
  console.log(JSON.stringify(Object.fromEntries(Object.keys(counts).filter((f) => counts[f]).sort().map((f) => [f, counts[f]])), null, 2));
} else {
  test('no new history comment line in apps, packages or scripts; the counts only go down', () => {
    assert.deepEqual(historyProblems(historyCounts(walk(), (f) => readFileSync(path.join(root, f), 'utf8'))), []);
  });

  test('the count is per source line: a string, a template, a regex or JSX text holds no comment, and one line counts once', () => {
    const text = {
      'apps/server/a.mjs': [
        '// O123 names the row',
        '// fixed in #456',
        '// set on 2026-03-04',
        '// changed in round 10',
        '// the owner asked',
        'const s = "// O125 inside a string is not a comment";',
        'const t = `a${x} // O141 inside a template tail`;',
        'const u = `a${x}`; // O140 after a template',
        'const re = /\\/\\/O145/;',
        'function f(/* O150 */) {}',
        'const a = [ /* O151 */ ];',
        'const t = `a${x /* O152 */}b // O153 not a comment`;',
        '/* O142 */ /* O143 */',
        'const when = "2026-03-04"; // O127 the only name on this line',
        '/* O128 on the first line of a block',
        '   and O129 on the second */',
        '// says what the code does and why',
        'const n = 2026-03-04;',
      ].join('\n'),
      'apps/web/src/b.jsx': '// O131 in a JSX file\nconst V = () => <span title="O132 in an attribute">// O146 in JSX text</span>;\n<a><b/>// O154 text</a>',
      'apps/web/src/c.tsx': '/* O133 in a TSX block */\nexport const C = () => null;',
      'apps/web/src/d.jsx': 'const view = <div /> /* O155 */;',
      'apps/web/src/e.jsx': '<a><b></b>// O156</a>',
      'apps/server/plain.mjs': '// says what and why, no history',
      'apps/server/code.ts': 'const id = "O139 in code, not a comment";',
      'apps/web/dist/x.mjs': '// O134 in build output',
      'apps/web/node_modules/y.mjs': '// O135 in a dependency',
      'packages/files/out/z.mjs': '// O136 in output',
      'apps/server/build/w.mjs': '// O137 in build',
      'scripts/not-code.sh': '# O138 in a shell script',
    };
    assert.deepEqual(historyCounts(Object.keys(text), (f) => text[f]), {
      'apps/server/a.mjs': 13, 'apps/web/src/b.jsx': 1, 'apps/web/src/c.tsx': 1, 'apps/web/src/d.jsx': 1, 'apps/web/src/e.jsx': 0,
      'apps/server/plain.mjs': 0, 'apps/server/code.ts': 0,
    });
  });

  test('a file over, under or gone from its ALLOW number says so', () => {
    const counts = { 'apps/server/a.mjs': 5, 'apps/server/b.mjs': 0 };
    const problems = historyProblems(counts, { 'apps/server/a.mjs': 3, 'apps/server/b.mjs': 2, 'apps/server/gone.mjs': 4 });
    assert.equal(problems.length, 3, problems.join('\n'));
    assert.match(problems[0], /^apps\/server\/a\.mjs: 5 history comment lines, allowed 3\. Say what the code does and why; history goes in the commit and the PR\.$/);
    assert.match(problems[1], /^apps\/server\/b\.mjs: now 0, lower ALLOW to 0\.$/);
    assert.match(problems[2], /^apps\/server\/gone\.mjs: gone from the walk, remove it from ALLOW$/);
  });
}
