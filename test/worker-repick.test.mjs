// I3 worker window (OPEN-ITEMS 5.5): each chat's row on the Sprint page (next/sprint-page.tsx ChatRow) has Model or effort,
// which moves it to another model or effort from its next turn as a message the owner sends it. Here the lists it offers
// (repickLists) and the press (repickPress). The page itself, a closed sprint's record with none, and the picks locked
// while a send is out: next-live's Sprint page Details test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { repickLists, repickPress } from '../apps/web/src/sprint-view-rules.mjs';

const effort = { id: 'effort', category: 'thought_level', options: [{ value: 'low', name: 'Low' }, { value: 'high', name: 'High' }] };
const l = { pickerKind: (p) => (p.category === 'thought_level' ? 'effort' : ''),
  lastModels: { fake: { options: [{ value: 'default', name: 'Default' }, { group: 'more', name: 'More', options: [{ value: 'opus', name: 'Opus' }] }] }, claude: { options: [{ value: 'sonnet', name: 'Sonnet' }] } },
  lastPickers: { fake: [effort], claude: [effort] } };
const w = (more) => ({ provider: 'fake', profile: null, model: 'default', effort: 'medium', ...more });
const ids = (xs) => xs.map(([v]) => v);

test('I3 worker window: each chat row has Model or effort, with its agent\'s lists and what it runs on picked', () => {
  const a = repickLists(w(), l);
  assert.deepEqual([ids(a.models), a.effort.id, ids(a.effort.choices)], [['default', 'opus'], 'effort', ['medium', 'low', 'high']], 'grouped models flattened; an effort not in the list still shows');
  // A provider profile chat keeps its model (SECURITY.md § Delegate, I3): effort only.
  const b = repickLists(w({ profile: 'p1', effort: 'low' }), l);
  assert.deepEqual([b.a, b.models, ids(b.effort.choices)], ['claude', [], ['low', 'high']]);
  // An agent with no lists yet: nothing to pick (the page says to start one chat of it first).
  assert.deepEqual(repickLists(w({ provider: 'other' }), l), { a: 'other', models: [], effort: null });
  assert.deepEqual(ids(repickLists(w({ model: 'gone' }), l).models), ['gone', 'default', 'opus']);
});

test('I3 worker window: with nothing picked, Send sends nothing; a pick goes as a queued message', async () => {
  const sent = [], go = async (what, body) => { sent.push([what, body]); return { status: 202 }; };
  assert.deepEqual(await repickPress({ to: 'x' }, go), { ok: false, said: 'Pick another model or effort first.' });
  assert.equal(sent.length, 0);
  assert.deepEqual(await repickPress({ effort: 'high', effortId: 'effort', to: 'default · high' }, go), { ok: true, said: 'Sent: default · high from its next turn.' });
  assert.deepEqual({ ...sent[0][1], text: undefined }, { placed: true, when: 'queue', text: undefined, config: { effort: 'high' } });
});
