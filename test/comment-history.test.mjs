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
  'apps/desktop/main.mjs': 4,
  'apps/desktop/pets-ipc.mjs': 2,
  'apps/desktop/project-routes.mjs': 8,
  'apps/desktop/remote.mjs': 4,
  'apps/desktop/server-update.mjs': 1,
  'apps/desktop/use-installed.mjs': 2,
  'apps/dev/client.js': 1,
  'apps/server/acp-v2.mjs': 15,
  'apps/server/acp.mjs': 3,
  'apps/server/agents.mjs': 3,
  'apps/server/agy-usage.mjs': 1,
  'apps/server/auth.mjs': 1,
  'apps/server/auto-archive.mjs': 6,
  'apps/server/carry.mjs': 3,
  'apps/server/chat.mjs': 17,
  'apps/server/child-env.mjs': 2,
  'apps/server/claude-usage.mjs': 1,
  'apps/server/delegate.mjs': 11,
  'apps/server/folder-copy.mjs': 8,
  'apps/server/idle-stop.mjs': 1,
  'apps/server/macros.mjs': 11,
  'apps/server/mcp.mjs': 3,
  'apps/server/mission-fields.mjs': 1,
  'apps/server/move.mjs': 3,
  'apps/server/phone-errors.mjs': 1,
  'apps/server/projects.mjs': 18,
  'apps/server/schedules.mjs': 3,
  'apps/server/server.mjs': 15,
  'apps/server/setup-routes.mjs': 20,
  'apps/server/shell-edits.mjs': 7,
  'apps/server/sprint-files.mjs': 2,
  'apps/server/sprint-hooks.mjs': 12,
  'apps/server/update.mjs': 2,
  'apps/server/usage-history.mjs': 1,
  'apps/server/worker-folders.mjs': 12,
  'apps/server/xfer.mjs': 1,
  'apps/web/public/duwop-boot.js': 1,
  'apps/web/public/sw.js': 1,
  'apps/web/src/artifact.mjs': 1,
  'apps/web/src/cards-modal.mjs': 3,
  'apps/web/src/chat-files.mjs': 1,
  'apps/web/src/chat-view.mjs': 7,
  'apps/web/src/commands.mjs': 1,
  'apps/web/src/composer.mjs': 3,
  'apps/web/src/controller.mjs': 10,
  'apps/web/src/devices-view.mjs': 1,
  'apps/web/src/drafts.mjs': 1,
  'apps/web/src/files-view.mjs': 3,
  'apps/web/src/helpers.mjs': 4,
  'apps/web/src/k9/bento/layout.mjs': 1,
  'apps/web/src/k9/k9.mjs': 3,
  'apps/web/src/k9/layout.mjs': 2,
  'apps/web/src/k9/menu.mjs': 3,
  'apps/web/src/k9/omakase.mjs': 2,
  'apps/web/src/k9/quick-note.mjs': 2,
  'apps/web/src/k9/settings.mjs': 1,
  'apps/web/src/k9/views.mjs': 1,
  'apps/web/src/k9/waiting-items.mjs': 1,
  'apps/web/src/k9/widgets/apps.mjs': 1,
  'apps/web/src/k9/widgets/data.mjs': 2,
  'apps/web/src/k9/widgets/section.mjs': 1,
  'apps/web/src/k9/widgets/waiting.mjs': 1,
  'apps/web/src/landing-sky.mjs': 1,
  'apps/web/src/macro-card.mjs': 18,
  'apps/web/src/mission-sprint.mjs': 2,
  'apps/web/src/mission-view.mjs': 11,
  'apps/web/src/morph.mjs': 4,
  'apps/web/src/move-fx.mjs': 1,
  'apps/web/src/panel.mjs': 12,
  'apps/web/src/phone-errors.ts': 1,
  'apps/web/src/phone-projects.mjs': 2,
  'apps/web/src/phone.ts': 39,
  'apps/web/src/pinned.mjs': 3,
  'apps/web/src/press-hold.mjs': 1,
  'apps/web/src/projects-view.mjs': 11,
  'apps/web/src/quote.mjs': 10,
  'apps/web/src/settings-view.mjs': 3,
  'apps/web/src/shell-start.ts': 3,
  'apps/web/src/shots.mjs': 1,
  'apps/web/src/side.mjs': 3,
  'apps/web/src/sprint-copy-view.mjs': 1,
  'apps/web/src/sprint-scripts-view.mjs': 2,
  'apps/web/src/sprint-view.mjs': 11,
  'apps/web/src/terminal.mjs': 2,
  'packages/files/index.mjs': 1,
  'scripts/agents.mjs': 1,
  'scripts/gate.mjs': 7,
  'scripts/green-check.mjs': 2,
  'scripts/launch-diag.mjs': 1,
  'scripts/mem-guard.mjs': 1,
  'scripts/shot.mjs': 1,
  'scripts/teh.mjs': 1,
  'scripts/with-tmp.mjs': 2
};

// A history line names where work came from instead of what it does: a row id, an issue or PR number, a date, a review
// round, or work attributed to the owner. One line counts once, however many names it carries.
const HISTORY = /\bO\d{3}\b|#\d{3,}\b|\b20\d\d-\d\d-\d\d\b|\bround \d\b|\bthe owner\b/i;
// Only code is read; a script or markup file's comments are out of reach, and node_modules and build output are not ours.
const CODE = /\.(?:mjs|cjs|js|jsx|mts|cts|ts|tsx)$/;
const SKIP = ['node_modules', 'dist', 'out', 'build'];

// The comment lines of a code file as the scanner reads them: a // or /* inside a string, a template or a regex is never
// a comment, and a /* */ block is split per line so a long block counts by line. JSX files read with the JSX variant.
function commentLines(file, text) {
  const variant = /\.(?:jsx|tsx)$/.test(file) ? ts.LanguageVariant.JSX : ts.LanguageVariant.Standard;
  const scan = ts.createScanner(ts.ScriptTarget.Latest, false, variant, text);
  const lines = [];
  for (let kind = scan.scan(); kind !== ts.SyntaxKind.EndOfFileToken; kind = scan.scan()) {
    if (kind === ts.SyntaxKind.SingleLineCommentTrivia || kind === ts.SyntaxKind.MultiLineCommentTrivia) lines.push(...scan.getTokenText().split(/\r?\n/));
  }
  return lines;
}

// Every scanned file gets an entry, zero or not, so a file missing from the walk (deleted or renamed) is told apart
// from one that dropped to zero.
export function historyCounts(files, read) {
  const counts = {};
  for (const file of files) {
    if (!CODE.test(file) || file.split('/').some((part) => SKIP.includes(part))) continue;
    counts[file] = commentLines(file, read(file)).filter((line) => HISTORY.test(line)).length;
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

  test('the count is per comment line: strings, templates and code are not comments, skipped folders are not read', () => {
    const text = {
      'apps/server/a.mjs': [
        '// O123 and #456 in one line, which counts once',
        '// O124 fixed after round 2, set 2026-03-04, the owner asked',
        'const s = "// O125 inside a string is not a comment";',
        'const t = `O126 inside a template is not a comment`;',
        'const when = "2026-03-04"; // O127 the only name on this line',
        '/* O128 on the first line of a block',
        '   and O129 on the second */',
        '// O130 with a plain tail after the name',
        '// says what the code does and why',
        'const n = 2026-03-04;',
      ].join('\n'),
      'apps/web/src/b.jsx': '// O131 in a JSX file\nconst V = () => <span title="O132 in an attribute">text</span>;',
      'apps/web/src/c.tsx': '/* O133 in a TSX block */\nexport const C = () => null;',
      'apps/server/plain.mjs': '// says what and why, no history',
      'apps/server/code.ts': 'const id = "O139 in code, not a comment";',
      'apps/web/dist/x.mjs': '// O134 in build output',
      'apps/web/node_modules/y.mjs': '// O135 in a dependency',
      'packages/files/out/z.mjs': '// O136 in output',
      'apps/server/build/w.mjs': '// O137 in build',
      'scripts/not-code.sh': '# O138 in a shell script',
    };
    assert.deepEqual(historyCounts(Object.keys(text), (f) => text[f]), {
      'apps/server/a.mjs': 6, 'apps/web/src/b.jsx': 1, 'apps/web/src/c.tsx': 1, 'apps/server/plain.mjs': 0, 'apps/server/code.ts': 0,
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
