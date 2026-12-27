// A started chat's model menu switches it to another agent and keeps the thread: the live store's side, the bridge's
// route, and the page (the divider, the handover line above the box, the question before a switch).
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLiveStore } from '../apps/web/src/next/live-store.mjs';
import { createSeededFakeStore } from '../apps/web/src/next/demo-store.mjs';
import { chatRoutes, NEXT_ACTIONS } from '../apps/desktop/chat-routes.mjs';
import { A, B, N0, T0, ev, chunk, bridge, until, mine, openDist, sends, swapBridge } from './next-live-shared.mjs';

const HIST = [ev(1, A, 'user', { text: 'Read the deploy log' }), chunk(2, A, 'It deployed at nine.'), ev(3, A, 'turn-end', { stopReason: 'end_turn' })];
const CHATS = [{ id: A, provider: 'codex', title: 'Deploy check', folder: '/w', project: null, created: T0, used: T0 + 3000, said: T0 + 1000, state: 'idle' },
  { id: B, provider: 'codex', title: 'Planner', folder: '/w', project: null, created: T0 - 9e6, used: T0 - 9e6, state: 'idle' }];
const AGENTS = [{ id: 'codex', name: 'Codex', modes: [] }, { id: 'claude', name: 'Claude', modes: [] }];
const opt = (value, name) => ({ value, name });
const LISTS = { codex: { state: 'ok', at: 9.6e12, model: { current: 'm', options: [opt('m', 'M'), opt('n', 'N')] }, pickers: [] },
  claude: { state: 'ok', at: 9.6e12, model: { current: 'deep', options: [opt('deep', 'Deep'), opt('quick', 'Quick')] }, pickers: [] } };
const HANDOVER = 'Handover from Codex\n\nYou: Read the deploy log\nCodex: It deployed at nine.';
const LAB = { id: 'p1', name: 'Lab', models: ['lab-1', 'lab-2'] };

// The daemon's side of a switch: the chat's agent changes in the list, and the chat gets a 'switched' event and its mode.
// A switch straight back, with nothing sent between, owes no handover (the old agent's session resumes).
const answers = (list, profiles, push, refuse) => {
  let cursor = 100; const was = new Map();
  return (a, body) => a === 'agents' ? { status: 200, body: { agents: AGENTS } }
    : a === 'profiles' ? { status: 200, body: { profiles } }
    : a === 'prompt' ? { status: 202, body: {} }
    : a === 'switch' ? refuse?.() ?? (() => {
      const c = list.find(x => x.id === body.id), from = c.provider, fromProfile = c.profile ?? null, back = was.get(c.id) === (body.profile ? 'profile:' + body.profile + '/' + body.model : body.provider);
      const profile = body.profile ? { id: body.profile, name: profiles.find(p => p.id === body.profile).name, model: body.model } : null;
      was.set(c.id, fromProfile ? 'profile:' + fromProfile.id + '/' + fromProfile.model : from); c.provider = body.provider; c.profile = profile;
      push(ev(++cursor, c.id, 'switched', { from, to: body.provider, ...(fromProfile && { fromProfile }), ...(!fromProfile && { fromModel: 'M' }), ...(profile && { profile }), mode: 'Ask', by: 'user', ...(back ? { resumes: true } : { handover: HANDOVER }) }),
        ev(++cursor, c.id, 'mode', { mode: 'ask', name: 'Ask', lock: false }));
      return { status: 200, body: { provider: body.provider } };
    })() : null;
};
async function open(t, { profiles = [], history = HIST, refuse = null, usage, lists = LISTS, prompt = null, agents = null } = {}) {
  const list = structuredClone(CHATS);
  let b; const act = answers(list, profiles, (...e) => b.push(...e), refuse);
  b = bridge({ list, lists: () => lists, history, act: (a, body) => a === 'prompt' && prompt ? prompt() : a === 'agents' && agents ? { status: 200, body: { agents } } : act(a, body) });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000, undefined, usage).start();
  t.after(() => { store.stop(); b.push(); });
  await until(store, s => s.chats.find(c => c.id === A)?.messages.length && s.agents.length === 2 + profiles.length);
  return { b, store, list, chat: () => store.getState().chats.find(c => c.id === A), switches: () => b.calls.filter(([a]) => a === 'switch').map(([, { op, ...body }]) => body) };
}
const rows = s => s.models.map(m => [m.id, m.name, m.agentId, ...(m.off ? ['off'] : [])]);
const divider = c => c.messages.find(m => m.switched)?.switched;

// The list of several machines' chats sorts by saidAt (multi-store.mjs), so the live store must send it.
test('a chat\'s row carries when you last wrote (saidAt), apart from its last event of any kind (usedAt)', { timeout: 30000 }, async (t) => {
  const { chat } = await open(t);
  assert.equal(chat().saidAt, HIST[0].at);
  assert.equal(chat().usedAt, HIST.at(-1).at);
});

test('a started chat\'s menu lists the other agents, and a pick there asks before it switches the chat', { timeout: 30000 }, async (t) => {
  const { b, store, chat, switches } = await open(t);
  let s = store.getState();
  assert.deepEqual(s.agents, [{ id: 'codex', name: 'Codex' }, { id: 'claude', name: 'Claude' }]);
  assert.deepEqual(rows(s), [['m', 'M', 'codex'], ['n', 'N', 'codex'], ['claude\ndeep', 'Deep', 'claude'], ['claude\nquick', 'Quick', 'claude']]);
  assert.equal(s.switchAsk, null);

  store.setModelConfig({ modelId: 'claude\nquick', agentId: 'claude' });
  s = store.getState();
  assert.deepEqual(s.switchAsk, { title: 'Switch this chat to Claude?', text: 'Claude gets a handover of this chat; pictures, reasoning and most tool output are not copied.' });
  assert.deepEqual(switches(), [], 'nothing is switched before the answer');
  store.answerSwitch('no');
  assert.equal(store.getState().switchAsk, null);
  assert.deepEqual([switches(), s.modelConfig.agentId], [[], 'codex'], 'Cancel leaves the chat as it was');

  store.setModelConfig({ modelId: 'claude\nquick', agentId: 'claude' });
  store.answerSwitch('yes');
  s = await until(store, s => s.modelConfig.agentId === 'claude' && s.modelConfig.modelId === 'quick');
  assert.deepEqual(switches(), [{ id: A, provider: 'claude' }], 'one switch, to the agent only: the model row goes with the next message');
  assert.equal(s.switchAsk, null);
  const c = chat();
  assert.deepEqual(divider(c), { from: 'Codex', to: 'Claude', fromModel: 'M', by: 'you', handover: HANDOVER });
  assert.deepEqual(c.messages.map(m => m.role), ['user', 'assistant', 'steps'], 'the thread is kept, the divider under it');
  assert.equal(c.messages[1].author, 'Codex', 'the reply above the divider keeps the name of the agent that wrote it');
  assert.equal(c.handoverTo, 'Claude');
  assert.equal(s.usage.cacheFrom, null, 'the cache clock is not known: Claude has kept nothing of this chat yet, and the last reply was Codex\'s');
  assert.match(s.modelMenu.note, /^Quick pending/, 'the picked row waits as any pick');
  assert.deepEqual(rows(s), [['deep', 'Deep', 'claude'], ['quick', 'Quick', 'claude'], ['codex\nm', 'M', 'codex'], ['codex\nn', 'N', 'codex']], 'the menu is the new agent\'s; the one it left is another agent now');

  // The message that carries the handover ends the line above the box; the new agent's reply has its name.
  assert.equal(await store.sendMessage(A, 'And the one before?'), null);
  assert.equal(b.calls.findLast(([a]) => a === 'prompt')[1].model, 'quick');
  b.push(ev(200, A, 'user', { text: 'And the one before?' }), ev(201, A, 'update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'At eight.' }, messageId: 'n1' }), ev(202, A, 'turn-end', { stopReason: 'end_turn' }));
  await until(store, s => s.chats.find(c => c.id === A).messages.some(m => m.text === 'At eight.') && !s.chats.find(c => c.id === A).running);
  assert.deepEqual(chat().messages.filter(m => m.role === 'assistant').map(m => m.author), ['Codex', 'Claude']);
  assert.equal(chat().handoverTo, null);
  store.cancelSwitch(A);
  assert.equal(switches().length, 1, 'nothing to cancel once the new agent has the handover');
});

test('the x on the handover line switches back: the divider goes and the chat has its own lists again', { timeout: 30000 }, async (t) => {
  const { store, chat, switches } = await open(t);
  store.setModelConfig({ modelId: 'claude\ndeep', agentId: 'claude' }); store.answerSwitch('yes');
  await until(store, s => s.chats.find(c => c.id === A).handoverTo === 'Claude');
  store.cancelSwitch(A);
  const s = await until(store, s => s.modelConfig.agentId === 'codex' && !s.chats.find(c => c.id === A).messages.some(m => m.switched));
  assert.deepEqual(switches(), [{ id: A, provider: 'claude' }, { id: A, provider: 'codex', mode: 'Ask' }], 'the switch back says the mode the chat shows now');
  assert.deepEqual([chat().handoverTo, chat().messages.map(m => m.role), chat().pickNote], [null, ['user', 'assistant'], null]);
  assert.deepEqual(rows(s).slice(0, 2), [['m', 'M', 'codex'], ['n', 'N', 'codex']]);
  assert.equal(s.modelMenu.note, '', 'no pick of the other agent is left pending');
});

test('a chat that cannot switch now shows the other agents off and says why; a pick there asks nothing', { timeout: 30000 }, async (t) => {
  let hold; const held = new Promise(r => { hold = r; });
  const { store, switches } = await open(t, { prompt: () => held.then(() => ({ status: 202, body: {} })) });
  void store.sendMessage(A, 'Still there?');
  let s = await until(store, s => s.agents[1].off);
  assert.deepEqual(s.agents, [{ id: 'codex', name: 'Codex' }, { id: 'claude', name: 'Claude', off: 'Switch after this turn: stop it or wait for it to end.' }]);
  assert.deepEqual(rows(s), [['m', 'M', 'codex'], ['n', 'N', 'codex'], ['claude\ndeep', 'Deep', 'claude', 'off'], ['claude\nquick', 'Quick', 'claude', 'off']], 'its own rows are picked as ever');
  store.setModelConfig({ modelId: 'claude\ndeep', agentId: 'claude' });
  assert.deepEqual([store.getState().switchAsk, switches()], [null, []]);
  hold();
});

test('an agent that is signed out is off in the menu; the daemon\'s own refusal is said above the box', { timeout: 30000 }, async (t) => {
  const out = await open(t, { usage: async () => ({ status: 200, body: { limits: { signedOut: ['claude'] }, contexts: [] } }) });
  t.after(out.store.watchUsage());
  const s = await until(out.store, s => s.agents[1].off);
  assert.equal(s.agents[1].off, 'Claude is signed out.');
  assert.ok(rows(s).filter(r => r[2] === 'claude').every(r => r[3] === 'off'));
  out.store.setModelConfig({ modelId: 'claude\ndeep', agentId: 'claude' });
  assert.deepEqual([out.store.getState().switchAsk, out.switches()], [null, []]);

  // A page with no reading of its own offers the switch, and the daemon refuses it.
  const { store, chat, switches } = await open(t, { refuse: () => ({ status: 409, body: { error: 'provider-refused', why: 'signed-out' } }) });
  store.setModelConfig({ modelId: 'claude\ndeep', agentId: 'claude' }); store.answerSwitch('yes');
  await until(store, s => s.chats.find(c => c.id === A).pickNote);
  assert.equal(chat().pickNote, 'Not switched to Claude: it is signed out.');
  assert.deepEqual([switches().length, store.getState().modelConfig.agentId, divider(chat())], [1, 'codex', undefined]);
});

test('an agent off on an old plan reading is offered again once that reading is too old to go by: the daemon decides', { timeout: 30000 }, async (t) => {
  const { store } = await open(t, { usage: async () => ({ status: 200, body: { limits: { signedOut: ['claude'] }, contexts: [] } }) });
  const unwatch = store.watchUsage();
  await until(store, s => s.agents[1].off);
  // The Usage card is gone, so nothing reads the plan again; two read periods on, the page no longer goes by it.
  unwatch();
  const now = Date.now; t.after(() => { Date.now = now; });
  Date.now = () => now() + 130000;
  store.setModelConfig({ modelId: 'claude\ndeep', agentId: 'claude' });
  const s = store.getState();
  assert.deepEqual([s.agents[1].off, !!s.switchAsk], [undefined, true]);
});

test('a quiet page stops showing an agent as off once its plan reading is too old: the reading running out is said to the page', { timeout: 30000 }, async (t) => {
  const { store } = await open(t, { usage: async () => ({ status: 200, body: { limits: { signedOut: ['claude'] }, contexts: [] } }) });
  const unwatch = store.watchUsage();
  await until(store, s => s.agents[1].off);
  // The reading is a tenth of a second from too old when the Usage card goes; nothing else happens on the page after.
  const now = Date.now; t.after(() => { Date.now = now; });
  Date.now = () => now() + 119900;
  unwatch();
  assert.ok(store.getState().agents[1].off, 'still on the reading while it is fresh');
  await until(store, s => !s.agents[1].off);
});

test('the handover line follows what the daemon owes: a note does not take it, a failed turn owes it again, and the x is there only while it can undo the switch whole', { timeout: 30000 }, async (t) => {
  const { b, store, chat, switches } = await open(t);
  const line = () => [chat().handoverTo, !!chat().handoverBack];
  const pushed = async (e) => { const n = chat().messages.length; b.push(e); await until(store, s => s.chats.find(c => c.id === A).messages.length > n); };
  store.setModelConfig({ modelId: 'claude\ndeep', agentId: 'claude' }); store.answerSwitch('yes');
  await until(store, s => s.chats.find(c => c.id === A).handoverTo === 'Claude');
  assert.deepEqual(line(), ['Claude', true]);
  // A note from another chat starts nothing, so the handover is still owed. A cancel now would leave a second divider.
  await pushed(ev(200, A, 'note', { text: 'FYI: the branch is ready', from: B, fromTitle: 'Planner' }));
  assert.deepEqual(line(), ['Claude', false]);
  store.cancelSwitch(A);
  assert.equal(switches().length, 1, 'the x that is not drawn switches nothing');
  // A slash command does not carry the handover either.
  await pushed(ev(201, A, 'user', { text: '/help' }));
  assert.deepEqual(line(), ['Claude', false]);
  // A message carries it; a turn that failed did not, so the daemon owes it again.
  await pushed(ev(202, A, 'user', { text: 'Go on' }));
  assert.deepEqual(line(), [null, false]);
  await pushed(ev(203, A, 'error', { message: 'The agent stopped answering.', ends: true }));
  assert.deepEqual(line(), ['Claude', false]);
  // Once a message has taken it, a later turn that fails owes nothing: that turn carried no handover.
  await pushed(ev(204, A, 'user', { text: 'Go on' }));
  await pushed(ev(205, A, 'user', { text: 'More' }));
  assert.deepEqual(line(), [null, false]);
  await pushed(ev(206, A, 'error', { message: 'The agent stopped answering.', ends: true }));
  assert.deepEqual(line(), [null, false]);
});

test('while the agent the chat left writes its handover the line says so and its button skips the wait; the divider then says who wrote what', { timeout: 30000 }, async (t) => {
  const run = async (...after) => {
    const { b, store, chat, switches } = await open(t);
    const applied = async (...e) => { b.push(...e); await b.polled(e.at(-1).cursor); };
    store.setModelConfig({ modelId: 'claude\ndeep', agentId: 'claude' }); store.answerSwitch('yes');
    await until(store, s => s.chats.find(c => c.id === A).handoverTo === 'Claude');
    // The first message takes the handover: the daemon asks Codex for its own first.
    await applied(ev(200, A, 'user', { text: 'Go on' }), ev(201, A, 'handing'));
    assert.deepEqual([chat().handoverTo, chat().handoverBack], [{ writing: 'Codex', to: 'Claude' }, true]);
    if (after.length) await applied(...after);
    return { b, store, chat, switches, line: () => [chat().handoverTo, !!chat().handoverBack] };
  };
  const skips = b => b.calls.filter(([a]) => a === 'skipHandover').map(([, { op, ...body }]) => body);
  // The button skips the wait: it does not switch back.
  const wait = await run();
  wait.store.cancelSwitch(A);
  assert.deepEqual([skips(wait.b), wait.switches().length], [[{ id: A }], 1]);
  // Codex wrote one: the line goes, and the fold has its text in front of P9's record.
  const wrote = await run(ev(202, A, 'handover', { by: 'agent', text: 'Objective: check the deploy' }));
  assert.deepEqual(wrote.line(), [null, false]);
  assert.deepEqual([divider(wrote.chat()).wrote, divider(wrote.chat()).handover], [{ by: 'Codex', text: 'Objective: check the deploy' }, HANDOVER]);
  wrote.store.cancelSwitch(A);
  assert.deepEqual(skips(wrote.b), [], 'nothing to skip once it is written');
  // It wrote none: P9's record goes alone, and the fold says why.
  const late = await run(ev(202, A, 'handover', { by: 'p9', why: 'timeout' }));
  assert.deepEqual([late.line(), divider(late.chat()).wrote], [[null, false], { why: 'Codex wrote no handover: it did not answer in time.' }]);
  // A Stop during the wait hands the message back, so the next one still carries the handover.
  const stopped = await run(ev(202, A, 'handover', { by: 'p9', why: 'stopped' }), ev(203, A, 'unheld', { id: 't1', text: 'Go on', why: 'stopped' }), ev(204, A, 'turn-end', { stopReason: 'cancelled' }));
  assert.deepEqual([stopped.line(), divider(stopped.chat()).wrote], [['Claude', false], { why: 'Codex wrote no handover: the chat was stopped.' }]);
  // The wait cut off with nothing said of the handover (P9 closed): the chat no longer works, so nothing is being written.
  const cut = await run(ev(202, A, 'error', { message: 'P9 restarted.', ends: true }));
  assert.deepEqual(cut.line(), ['Claude', false]);
});

test('a provider profile\'s model switches the chat to that profile, and back', { timeout: 30000 }, async (t) => {
  const { store, chat, switches } = await open(t, { profiles: [LAB] });
  let s = store.getState();
  assert.deepEqual(s.agents.map(a => a.id), ['codex', 'claude', 'profile:p1']);
  assert.deepEqual(rows(s).slice(4), [['profile:p1\nlab-1', 'lab-1', 'profile:p1'], ['profile:p1\nlab-2', 'lab-2', 'profile:p1']]);
  store.setModelConfig({ modelId: 'profile:p1\nlab-2', agentId: 'profile:p1' });
  assert.equal(store.getState().switchAsk.title, 'Switch this chat to Lab?');
  store.answerSwitch('yes');
  s = await until(store, s => s.modelConfig.agentId === 'profile:p1');
  assert.deepEqual(switches(), [{ id: A, provider: 'claude', profile: 'p1', model: 'lab-2' }]);
  assert.deepEqual(divider(chat()), { from: 'Codex', to: 'Lab', fromModel: 'M', toModel: 'lab-2', by: 'you', handover: HANDOVER });
  assert.equal(chat().handoverTo, 'Lab');
  // Its own rail: the model it is on, and the profile's other model as a row that switches; plain Claude is another agent.
  assert.deepEqual(s.agents.map(a => a.id), ['profile:p1', 'codex', 'claude']);
  assert.deepEqual(rows(s).filter(r => r[2] === 'profile:p1'), [['lab-2', 'lab-2', 'profile:p1'], ['profile:p1\nlab-1', 'lab-1', 'profile:p1']]);
  store.cancelSwitch(A);
  await until(store, s => s.modelConfig.agentId === 'codex');
  assert.deepEqual(switches()[1], { id: A, provider: 'codex', mode: 'Ask' });
  assert.equal(divider(chat()), undefined);
});

test('a switched chat read again: each agent\'s models stay its own, and a switch another chat asked for names it', { timeout: 30000 }, async (t) => {
  // Codex reported its models in this chat before the switch; the agent it is on now has reported none anywhere.
  const history = [...HIST.slice(0, 2), ev(3, A, 'config', { model: { current: 'old', options: [opt('old', 'Old Codex')] }, pickers: [] }), ev(4, A, 'turn-end', { stopReason: 'end_turn' }),
    ev(5, A, 'switched', { from: 'codex', to: 'other', fromModel: 'Old Codex', mode: 'Ask', fromMode: 'Auto', narrowed: true, by: B, handover: HANDOVER }), ev(6, A, 'mode', { mode: 'ask', name: 'Ask', lock: false })];
  const list = structuredClone(CHATS); list[0].provider = 'other';
  const b = bridge({ list, lists: () => ({ codex: LISTS.codex }), history, act: a => a === 'agents' ? { status: 200, body: { agents: [AGENTS[0], { id: 'other', name: 'Other', modes: [] }] } } : a === 'profiles' ? { status: 200, body: { profiles: [] } } : null });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000).start();
  t.after(() => { store.stop(); b.push(); });
  const s = await until(store, s => s.chats.find(c => c.id === A)?.messages.length && s.agents.length === 2);
  assert.deepEqual([s.modelConfig.agentId, mine(s)], ['other', []], 'Codex\'s list is not shown as the new agent\'s');
  assert.ok(rows(s).every(r => r[2] === 'codex') && rows(s).length, 'Codex\'s rows are Codex\'s');
  const c = s.chats.find(c => c.id === A);
  assert.deepEqual(divider(c), { from: 'Codex', to: 'Other', fromModel: 'Old Codex', by: 'Planner', mode: 'Mode: Ask (Other has no Auto)', handover: HANDOVER });
  assert.equal(c.handoverTo, 'Other', 'the handover is still owed after a reload');
});

// An empty chat changes agent, profile, folder or project by being replaced, and that code is not in the startup JS
// either: the store is given the read of it, which these hold open or fail.
const SWITCH = '../apps/web/src/next/switch-store.mjs';
const emptyChat = (t, loadSwitch, pickFolder) => {
  const E = 'chat-e1';
  const b = swapBridge({ list: [{ id: E, provider: 'codex', title: 'Empty', folder: '/w', created: T0, used: T0, state: 'idle' }] });
  const store = createLiveStore(createSeededFakeStore(), b.bridge, 5000, undefined, undefined, pickFolder, false, loadSwitch).start();
  t.after(() => { store.stop(); b.push(); });
  return { E, b, store, note: () => store.getState().chats.find(c => c.id === E)?.pickNote ?? '',
    ready: () => until(store, s => s.activeChatId === E && s.chats.find(c => c.id === E).loading === false && s.agents.length === 2 && s.models.some(m => m.id === 'other\ny')) };
};

test('an empty chat\'s change-over starts with the click while its code still loads: a send and a second pick wait, and the project pick ends with it', { timeout: 30000 }, async (t) => {
  let release; const held = new Promise(r => { release = r; });
  const { E, b, store, note, ready } = emptyChat(t, () => held.then(() => import(SWITCH)));
  t.after(() => release());
  await ready();
  let done = false; const picked = store.pickProject(E, 'p1').then(() => { done = true; });
  assert.match(note(), /Changing over/, 'said in the click\'s own tick');
  assert.equal(store.sendMessage(E, 'Too soon'), null, 'the message waits in the box');
  store.setModelConfig({ modelId: 'y', agentId: 'other' });
  await new Promise(r => setTimeout(r, 50));
  assert.equal(done, false, 'the project pick is not over before the change-over is');
  assert.deepEqual(b.calls.filter(([a]) => a === 'create' || a === 'prompt'), [], 'nothing is made or sent before the code is there');
  release(); await picked;
  assert.equal(store.getState().activeChatId, N0, 'the pick ends on the new chat');
  const creates = b.calls.filter(([a]) => a === 'create').map(([, x]) => [x.provider, x.project, x.folder]);
  assert.deepEqual(creates, [['codex', 'p1', undefined]], 'one change-over, the first pick\'s: the second pick started nothing');
  assert.ok(!store.getState().chats.some(c => c.id === E), 'the empty chat is gone');
});

test('a change-over whose code cannot be read leaves the empty chat as it was and says so; a later pick works', { timeout: 30000 }, async (t) => {
  let fail = true;
  const { E, b, store, note, ready } = emptyChat(t, () => fail ? Promise.reject(new Error('offline')) : import(SWITCH));
  await ready();
  store.setModelConfig({ modelId: 'y', agentId: 'other' });
  assert.match(note(), /Changing over/);
  await until(store, () => /could not be replaced/.test(note()));
  assert.deepEqual(b.calls.filter(([a]) => a === 'create' || a === 'deleteChat'), [], 'nothing was made or deleted');
  assert.equal(store.getState().activeChatId, E);
  b.push(ev(40, B, 'created', { provider: 'codex', folder: '/w', title: 'Made elsewhere' })); await b.polled(40);
  assert.ok(store.getState().chats.some(c => c.id === B), 'a chat made elsewhere is listed: no create counts as still out');
  // The read is tried again 3 s after it failed.
  fail = false; await new Promise(r => setTimeout(r, 3100));
  store.setModelConfig({ modelId: 'y', agentId: 'other' });
  await until(store, s => s.activeChatId === N0 && !s.chats.some(c => c.id === E));
  assert.equal(await store.sendMessage(N0, 'First'), null);
  assert.equal(sends(b).at(-1).model, 'y', 'the model picked with the agent goes with the first message');
});

// The folder pick's outcome and the choice of what a model pick makes of an empty chat load with the change-over.
test('an empty chat\'s folder pick and a pick that changes nothing: said or left alone with the code read, and said when it cannot be', { timeout: 30000 }, async (t) => {
  let fail = true, folder = null;
  const { E, b, store, note, ready } = emptyChat(t, () => fail ? Promise.reject(new Error('offline')) : import(SWITCH), async () => folder);
  await ready();
  await store.pickFolder(E);
  assert.match(note(), /could not be replaced/, 'the code cannot be read: said, whatever the picker answered');
  fail = false; await new Promise(r => setTimeout(r, 3100));
  await store.pickFolder(E);
  assert.match(note(), /P9 cannot start a chat in that folder/, 'a folder the window refuses');
  folder = { failed: true }; await store.pickFolder(E);
  assert.match(note(), /P9 could not check that folder/, 'a check that failed is not a refusal');
  folder = '/w'; await store.pickFolder(E);
  assert.equal(note(), '', 'the same folder: nothing to do, and the last words are gone');
  // A model row of an agent the daemon does not list: with the code read, the change-over starts, finds nothing to
  // change to and ends in the same tick, so the chat is not held.
  store.setModelConfig({ modelId: 'nope\nz', agentId: 'nope' });
  assert.equal(note(), '', 'nothing is said');
  await new Promise(r => setTimeout(r, 50));
  assert.deepEqual(b.calls.filter(([a]) => a === 'create' || a === 'deleteChat'), [], 'nothing was made or deleted');
  folder = '/w/other'; await store.pickFolder(E);
  await until(store, s => s.activeChatId === N0 && !s.chats.some(c => c.id === E));
  assert.deepEqual(b.calls.filter(([a]) => a === 'create').map(([, x]) => [x.provider, x.folder, x.replaces]), [['codex', '/w/other', E]], 'the chat is made again in the picked folder, the one pick after the empty one');
});

// The agent hears of a mode pick only with the next message, so the switch itself says what the Mode menu shows.
test('a switch carries the mode the Mode menu shows, also one picked and not sent yet', { timeout: 30000 }, async (t) => {
  const collab = { id: 'collab', name: 'Collaboration', category: 'collaboration_mode', current: 'default', options: [opt('default', 'Default'), opt('plan', 'Plan')] };
  const agents = [{ id: 'codex', name: 'Codex', first: 'Workspace', modes: [{ name: 'Read only', tier: 0 }, { name: 'Workspace', tier: 2 }] }, AGENTS[1]];
  for (const [pick, shown] of [[null, 'Workspace'], ['Plan', 'Plan'], ['Read only', 'Read only']]) {
    const { store, switches } = await open(t, { agents, history: [...HIST, ev(4, A, 'mode', { mode: 'workspace-write', name: 'Workspace' }), ev(5, A, 'config', { pickers: [collab] })] });
    await until(store, s => s.modelConfig.permission === 'Workspace');
    if (pick) store.setModelConfig({ permission: pick });
    assert.equal(store.getState().modelConfig.permission, shown);
    store.setModelConfig({ modelId: 'claude\nquick', agentId: 'claude' });
    store.answerSwitch('yes');
    await until(store, s => s.modelConfig.agentId === 'claude');
    assert.deepEqual(switches(), [{ id: A, provider: 'claude', mode: shown }], `the menu showed ${shown}`);
  }
});

test('the desktop lets /next ask for a switch, and only in its shape', () => {
  assert.ok(NEXT_ACTIONS.includes('switch'));
  const { switch: route } = chatRoutes([]);
  assert.deepEqual(route({ id: A, provider: 'claude' }), ['POST', `/chat/${A}/switch`, { provider: 'claude' }]);
  assert.deepEqual(route({ id: A, provider: 'claude', profile: 'p1', model: 'lab-2' }), ['POST', `/chat/${A}/switch`, { provider: 'claude', profile: 'p1', model: 'lab-2' }]);
  assert.deepEqual(route({ id: A, provider: 'claude', mode: 'Plan' }), ['POST', `/chat/${A}/switch`, { provider: 'claude', mode: 'Plan' }]);
  for (const bad of [{ id: 'x', provider: 'claude' }, { id: A }, { id: A, provider: 7 }, { id: A, provider: 'claude', model: 'deep' }, { id: A, provider: 'claude', profile: 'p1' }, { id: A, provider: 'claude', profile: 'p1', model: 7 }, { id: A, provider: 'claude', by: B }, { id: A, provider: 'claude', mode: 7 }, { id: A, provider: 'claude', mode: 'x'.repeat(101) }])
    assert.ok(!route(bad), 'refuses ' + JSON.stringify(bad));
  // Skipping the wait for the old agent's handover names the chat and nothing else.
  const { skipHandover } = chatRoutes([]);
  assert.ok(NEXT_ACTIONS.includes('skipHandover'));
  assert.deepEqual(skipHandover({ id: A }), ['POST', `/chat/${A}/handover/skip`]);
  for (const bad of [{ id: 'x' }, {}, { id: A, by: B }]) assert.ok(!skipHandover(bad), 'refuses ' + JSON.stringify(bad));
});

// The page's stand-in daemon. writes: every switch gives a handover, a message is taken, and the agent the chat left is
// asked for its own handover first (the daemon's `handing`), which __wrote or a skip ends.
const PAGE = ({ CHATS, HIST, AGENTS, LISTS, HANDOVER, writes }) => {
  const waiting = []; let queued = [], cursor = 100;
  const push = (...events) => { queued.push(...events.map(([type, data]) => ({ cursor: ++cursor, conversation: CHATS[0].id, type, at: Date.now(), data }))); waiting.splice(0).forEach(r => r()); };
  window.p9 = { chat: async (action, body) => {
    (window.__calls ||= []).push([action, body]);
    if (action === 'list') return { status: 200, body: { conversations: CHATS, lists: LISTS } };
    if (action === 'projects') return { status: 200, body: { projects: [] } };
    if (action === 'agents') return { status: 200, body: { agents: AGENTS } };
    if (action === 'profiles') return { status: 200, body: { profiles: [] } };
    if (action === 'quickNote') return { status: 200, body: { text: '', rev: 0 } };
    if (action === 'events' && body.only) return { status: 200, body: { events: HIST.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
    if (action === 'events') {
      if (!queued.length) await new Promise(r => waiting.push(r));
      const events = queued.filter(e => e.cursor > body.after); queued = [];
      return { status: 200, body: { events, cursor: Math.max(body.after, ...events.map(e => e.cursor)) } };
    }
    if (action === 'switch') {
      const c = CHATS.find(x => x.id === body.id), from = c.provider, back = !writes && from !== 'codex'; c.provider = body.provider;
      queued.push({ cursor: ++cursor, conversation: c.id, type: 'switched', at: Date.now(), data: { from, to: body.provider, fromModel: 'M', mode: 'Ask', by: 'user', ...(back ? { resumes: true } : { fromMode: 'Auto', narrowed: true, handover: from === 'codex' ? HANDOVER : HANDOVER.replace('Codex', 'Claude') }) } },
        { cursor: ++cursor, conversation: c.id, type: 'mode', at: Date.now(), data: { mode: 'ask', name: 'Ask', lock: false } });
      waiting.splice(0).forEach(r => r());
      return { status: 200, body: {} };
    }
    // The new agent's session reports its models before the old agent is asked, as the daemon's does.
    if (writes && action === 'prompt') { const list = LISTS[CHATS.find(x => x.id === body.id).provider].model; push(['user', { text: body.text }], ['config', { model: { ...list, current: body.model ?? list.current }, pickers: [] }], ['handing', {}]); return { status: 202, body: {} }; }
    if (writes && action === 'skipHandover') { window.__wrote({ by: 'p9', why: 'skipped' }); return { status: 200, body: {} }; }
    return new Promise(() => {});
  } };
  // What the daemon says of the handover the old agent was asked for, then the new agent's turn.
  window.__wrote = (data) => push(['handover', data], ['update', { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Carrying on.' }, messageId: 'm' + cursor }], ['turn-end', { stopReason: 'end_turn' }]);
};
const VIEWS = [['desk', { width: 1440, height: 900 }], ['phone', { width: 390, height: 844 }]];
// The page, at the desktop's size and a phone's, in the dark theme: the other agent's rows in the menu, the question,
// the divider with its handover, the line above the box and its x.
for (const [name, viewport] of VIEWS) test(`/next draws a switch to another agent (${name})`, { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(PAGE, { CHATS, HIST, AGENTS, LISTS, HANDOVER });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.getByText('It deployed at nine.').waitFor({ timeout: 15000 }).catch(e => { throw new Error(`${e.message}\npage errors: ${errors.join(' | ')}`); });
  const shot = async what => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT switch-${what}-${name} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
  const calls = () => page.evaluate(() => window.__calls.filter(([a]) => a === 'switch').map(([, { op, ...b }]) => b));

  // The menu: the other agent has a rail button, and its models are rows.
  await page.locator('[data-slot="model-menu-trigger"]').click();
  const menu = page.locator('[data-slot="model-menu-popover"]');
  await menu.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Claude' }).click();
  const quick = menu.locator('[data-slot="command-item"]', { hasText: 'Quick' });
  await quick.waitFor();
  await shot('menu');
  await quick.click();

  // The question: Cancel changes nothing; Switch is the plain primary button, and on a phone it is at the bottom.
  const ask = page.locator('[data-slot="switch-ask"]');
  await ask.waitFor();
  assert.match(await ask.innerText(), /Switch this chat to Claude\?[\s\S]*Claude gets a handover of this chat; pictures, reasoning and most tool output are not copied\./);
  await shot('ask');
  const box = await ask.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, 'the question fits the screen');
  if (name === 'phone') assert.ok(viewport.height - (box.y + box.height) <= 24, 'under the thumb: at the bottom of the screen');
  await ask.getByRole('button', { name: 'Cancel', exact: true }).click();
  await ask.waitFor({ state: 'detached' });
  assert.deepEqual(await calls(), []);

  await page.locator('[data-slot="model-menu-trigger"]').click();
  await menu.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Claude' }).click();
  await quick.click();
  await ask.getByRole('button', { name: 'Switch', exact: true }).click();
  const div = page.locator('[data-slot="switch-divider"]');
  await div.waitFor();
  assert.deepEqual(await calls(), [{ id: CHATS[0].id, provider: 'claude' }]);
  assert.match(await div.innerText(), /Handover: Codex \(M\) → Claude[\s\S]*by you[\s\S]*Mode: Ask \(Claude has no Auto\)/);
  const due = page.locator('[data-slot="handover-due"]');
  assert.equal((await due.innerText()).trim(), 'Handover to Claude when you send');
  assert.ok(await page.getByText('It deployed at nine.').isVisible(), 'the thread is kept');
  await shot('divider');
  // The fold shows what the new agent is given, word for word.
  await div.locator('[data-slot="switch-handover"]').getByRole('button', { name: 'Handover' }).click();
  await div.getByText('Codex: It deployed at nine.').waitFor();
  await shot('handover');
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 0, 'nothing sticks out sideways');

  // The x switches back: the divider and the line go.
  await due.getByRole('button', { name: 'Cancel the switch' }).click();
  await div.waitFor({ state: 'detached' });
  assert.equal(await due.count(), 0);
  assert.deepEqual((await calls())[1], { id: CHATS[0].id, provider: 'codex', mode: 'Ask' });

  // A starred row of the other agent is listed on the Favorites rail too.
  await page.locator('[data-slot="model-menu-trigger"]').click();
  await menu.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Claude' }).click();
  await menu.getByRole('button', { name: 'Favorite Quick' }).click();
  await page.keyboard.press('Escape');
  await menu.waitFor({ state: 'detached' });

  // While a message is on its way the other agent's rows cannot be picked, and the menu says why.
  await page.getByRole('textbox').first().fill('Still there?');
  await page.getByRole('button', { name: 'Send', exact: true }).click();
  await page.locator('[data-slot="model-menu-trigger"]').click();
  await menu.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Claude' }).click();
  assert.equal((await menu.locator('[data-slot="model-menu-off"]').innerText()).trim(), 'Switch after this turn: stop it or wait for it to end.');
  assert.equal(await quick.getAttribute('aria-disabled'), 'true');
  await shot('off');
  await menu.getByRole('button', { name: 'Favorite models' }).click();
  assert.equal((await menu.locator('[data-slot="model-menu-off"]').innerText()).trim(), 'Switch after this turn: stop it or wait for it to end.', 'the Favorites rail says why its greyed rows are off');
  await shot('favorites');
  await menu.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Claude' }).click();
  await quick.click({ force: true });
  assert.equal(await ask.count(), 0, 'a pick there asks nothing');
  assert.equal((await calls()).length, 2);
  assert.deepEqual(errors, []);
});

// The agent the chat is on has reported no models: the others' names still open their rows (in an empty chat the click on a name can be the pick).
test('/next: a started chat whose own agent lists no models can still be switched from its menu', { timeout: 60000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } });
  await page.addInitScript(({ CHATS, HIST, AGENTS, claude }) => {
    window.p9 = { chat: async (action, body) => {
      (window.__calls ||= []).push(action);
      if (action === 'list') return { status: 200, body: { conversations: CHATS, lists: { claude } } };
      if (action === 'projects') return { status: 200, body: { projects: [] } };
      if (action === 'agents') return { status: 200, body: { agents: AGENTS } };
      if (action === 'profiles') return { status: 200, body: { profiles: [] } };
      if (action === 'events' && body.only) return { status: 200, body: { events: HIST.filter(e => body.only.includes(e.conversation)), cursor: 3 } };
      return new Promise(() => {});
    } };
  }, { CHATS, HIST, AGENTS, claude: LISTS.claude });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.getByText('It deployed at nine.').waitFor({ timeout: 15000 });
  await page.locator('[data-slot="model-menu-trigger"]').click();
  const menu = page.locator('[data-slot="model-menu-popover"]');
  await menu.getByText("Codex's models are not listed yet.").waitFor({ timeout: 5000 });
  await menu.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: 'Claude' }).click();
  await menu.locator('[data-slot="command-item"]', { hasText: 'Quick' }).click({ timeout: 5000 });
  await page.locator('[data-slot="switch-ask"]').getByText('Switch this chat to Claude?').waitFor({ timeout: 5000 });
  assert.deepEqual(await page.evaluate(() => window.__calls.filter(a => a === 'switch' || a === 'create')), [], 'nothing changes before the answer');
});

// The first message after a switch waits while the agent the chat left writes its handover: the line above the box says
// so and can skip it, and the divider's fold then shows each part under who wrote it, or why there is only P9's.
for (const [name, viewport] of VIEWS) test(`/next draws the old agent writing its handover, and who wrote what (${name})`, { timeout: 90000 }, async (t) => {
  const { server, browser } = await openDist(t);
  const page = await browser.newPage({ viewport });
  const errors = []; page.on('pageerror', e => errors.push(e.message));
  await page.addInitScript(PAGE, { CHATS, HIST, AGENTS, LISTS, HANDOVER, writes: true });
  await page.goto(`http://127.0.0.1:${server.address().port}/next/`);
  await page.evaluate(() => document.documentElement.classList.add('dark'));
  await page.getByText('It deployed at nine.').waitFor({ timeout: 15000 }).catch(e => { throw new Error(`${e.message}\npage errors: ${errors.join(' | ')}`); });
  const shot = async what => { if (!process.env.GITHUB_ACTIONS) console.log(`P9_SHOT switch-${what}-${name} ` + (await page.screenshot({ animations: 'disabled' })).toString('base64')); };
  const menu = page.locator('[data-slot="model-menu-popover"]'), due = page.locator('[data-slot="handover-due"]'), dividers = page.locator('[data-slot="switch-divider"]');
  const to = async (agent, row, n) => {
    await page.locator('[data-slot="model-menu-trigger"]').click();
    await menu.locator('[data-slot="model-agent-rail"]').getByRole('button', { name: agent }).click();
    await menu.locator('[data-slot="command-item"]', { hasText: row }).click();
    await page.locator('[data-slot="switch-ask"]').getByRole('button', { name: 'Switch', exact: true }).click();
    await dividers.nth(n).waitFor();
  };
  const send = async (text) => { await page.getByRole('textbox').first().fill(text); await page.getByRole('button', { name: 'Send', exact: true }).click(); };
  const fold = async (n) => { const f = dividers.nth(n).locator('[data-slot="switch-handover"]'); await f.getByRole('button', { name: 'Handover' }).click(); await f.getByText('Codex: It deployed at nine.').waitFor(); return f.innerText(); };
  const said = async () => (await due.innerText()).replace(/\s+/g, ' ').trim();

  // Codex writes one: the line names both agents while it does, with Skip beside it.
  await to('Claude', 'Quick', 0);
  await send('Carry on');
  await due.getByRole('button', { name: 'Skip', exact: true }).waitFor();
  assert.equal(await said(), 'Codex is writing the handover for Claude Skip');
  assert.match(await dividers.nth(0).innerText(), /Handover: Codex \(M\) → Claude \(Quick\)/, 'the divider names the new model while the old agent writes');
  const box = await due.boundingBox();
  assert.ok(box.x >= 0 && box.x + box.width <= viewport.width, 'the line fits the screen');
  await shot('writing');
  await page.evaluate(() => window.__wrote({ by: 'agent', text: 'Objective: check the nine o\'clock deploy.\nNext action: read the deploy log again.' }));
  await due.waitFor({ state: 'detached' });
  assert.match(await fold(0), /Written by Codex\s+Objective: check the nine o'clock deploy\.\s+Next action: read the deploy log again\.\s+Recorded by P9\s+Handover from Codex/);
  await shot('wrote');
  const wide = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert.ok(wide <= 0, 'nothing sticks out sideways');

  // Back to Codex, and this time the wait is skipped: P9's record goes alone, and the fold says why.
  await page.getByText('Carrying on.').first().waitFor();
  await to('Codex', /\bN\b/, 1);
  await send('And again');
  await due.getByRole('button', { name: 'Skip', exact: true }).click();
  await due.waitFor({ state: 'detached' });
  assert.deepEqual(await page.evaluate(() => window.__calls.filter(([a]) => a === 'skipHandover').map(([, { op, ...b }]) => b)), [{ id: CHATS[0].id }]);
  assert.match(await fold(1), /Claude wrote no handover: it was skipped\.\s+Handover from Claude/);
  await shot('skipped');
  assert.deepEqual(errors, []);
});
