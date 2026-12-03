// The shell's start: every value the install calls can reach through the outer object is set
// before they run. mountShell is one function; its state used to be declared after the install
// calls that hand out outer, so an install-time read of one of them threw the unset-value error
// and the window stayed hidden. This checks the source order, so the whole class stays shut.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { root } from './helpers.mjs';

// Values still declared later in the shell function, after the install calls: a getter for one
// of these stays unset until then. No install function reads or sets one of these while it runs;
// taking a name off this list means moving its declaration above the install calls.
const LATE = new Set(['CTP', 'FRAME', 'FX', 'IND', 'S', 'cmds', 'autoArchived', 'readArchived', 'bottoms', 'cardList', 'chatImgs', 'chatOn', 'closedChats', 'danChat', 'defaultMode', 'edSave', 'files', 'focusNames', 'focusOn', 'fx', 'fxFiles', 'guide', 'hideSteps', 'lastArt', 'lastCards', 'lastModels', 'takeLists', 'newLists', 'isDefault', 'pickerKind', 'defaultModel', 'profiles', 'loadProfiles', 'loadStarts', 'saveStarts', 'claimFresh', 'usedAgent', 'lastOverview', 'leave', 'live', 'liveChat', 'looseOk', 'maintain', 'mdOf', 'mdl', 'mirror', 'missionFiles', 'names', 'needsLabel', 'lastAgent', 'noteModal', 'petSpots', 'petTimer', 'openPal', 'placeDev', 'queueTimer', 'renderMission', 'renderModal', 'renderSideChat', 'renderTabs', 'reviewSort', 'serverMenu', 'setFocus', 'setPage', 'setSideChat', 'settings', 'setupMode', 'showTerminal', 'side', 'sideSession', 'spaceMenuHtml', 'spacePop', 'startMode', 'startTurn', 'still', 'topAt', 'tree', 'usageSoon', 'walkthrough', 'wins', 'wiredBars', 'wizRender']);

const src = readFileSync(path.join(root, 'apps/web/src/controller.mjs'), 'utf8');

test('Shell order: outer values are set before the install calls run', () => {
  const head = /export function mountShell\([^)]*\)\s*\{/.exec(src); // the param default holds no parens
  assert.ok(head, 'mountShell starts the way this check expects');
  assert.ok(src.trimEnd().endsWith('}'), 'the shell function still ends the file, so its body runs from the opening brace to the last one');
  const body = src.slice(head.index + head[0].length, src.lastIndexOf('}'));
  const firstInstall = body.search(/\binstall[A-Z]\w*\s*\(/);
  assert.ok(firstInstall >= 0, 'the install calls are inside the shell function');
  const outer = body.indexOf('const outer = {');
  assert.ok(outer >= 0, 'the outer object is inside the shell function');
  const literal = body.slice(outer, firstInstall); // the outer literal sits between its start and the first install call
  const declOf = (name) => {
    const n = name.replace(/\$/g, '\\$');
    const spots = [new RegExp(`(?:const|let|var)\\s+${n}(?![\\w$])`, 'g'), new RegExp(`function\\s+${n}(?![\\w$])`, 'g')]
      .flatMap((re) => [...body.matchAll(re)].map((m) => m.index));
    return spots.length ? Math.min(...spots) : -1;
  };
  const seen = new Set(), unset = [], misplaced = [];
  for (const g of literal.matchAll(/get\s+([\w$]+)\s*\(\s*\)\s*\{\s*return\s+([A-Za-z_$][\w$]*)\s*;?\s*\}/g)) {
    const ref = g[2];
    seen.add(ref);
    const pos = declOf(ref);
    if (pos < 0) continue; // brought in by an import or an install call's return, both set before any install-time read
    if (LATE.has(ref)) {
      if (pos < firstInstall) misplaced.push(ref);
    } else if (pos > firstInstall) unset.push(ref);
  }
  assert.deepEqual(unset, [], 'the install calls can reach these before they are set; move their declarations above the install calls');
  assert.deepEqual(misplaced, [], 'the late list holds values whose declarations came before the install calls; take them off the list');
  const stale = [...LATE].filter((n) => !seen.has(n));
  assert.deepEqual(stale, [], 'the late list holds values no simple outer getter returns; prune it');
});
