// Desktop /next: every p9:mission action the Bento board and /next's own pages ask for is on NEXT_MISSION, the list
// main.mjs lets the /next page use. With /next the window's page an action missing there is refused (ipc-sender-refused),
// and the board reads it as "no answer from P9": its cards, lists, runs and layout saves all failed that way.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { NEXT_MISSION } from '../apps/desktop/chat-routes.mjs';

const web = path.join(import.meta.dirname, '..', 'apps', 'web', 'src');
const files = (dir) => readdirSync(dir, { recursive: true }).map((f) => path.join(dir, f)).filter((f) => /\.(mjs|tsx?)$/.test(f));
const sources = [...files(path.join(web, 'k9')), ...files(path.join(web, 'next')), path.join(web, 'k9-board.mjs')];

test('every mission action the board and /next ask for is allowed on /next', () => {
  const asked = new Set();
  for (const f of sources) {
    const text = readFileSync(f, 'utf8');
    // bridge.mission('x', mission()('x', and section.mjs's ask('x', (its ask calls bridge.mission).
    for (const m of text.matchAll(/(?:\.mission|mission\(\)|\bask)\(\s*['"]([a-zA-Z]+)['"]\s*[,)]/g)) asked.add(m[1]);
  }
  assert.ok(asked.has('card') && asked.has('board') && asked.has('checklist'), 'the scan finds the board\'s calls: ' + [...asked].join(' '));
  assert.deepEqual([...asked].filter((a) => !NEXT_MISSION.includes(a)).sort(), []);
});
