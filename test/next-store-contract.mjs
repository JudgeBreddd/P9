// What every /next store promises the page (NextApp.tsx), run against the fake store (next-controller.test.mjs) and a
// live store over the test bridge (next-live.test.mjs), so the two cannot drift apart. A helper, not a test file.
// until(fn): resolves with the store's state once fn(state) is true (the live store answers later than the fake one).
import assert from 'node:assert/strict';

export const STORE_METHODS = ['subscribe', 'getState', 'selectChat', 'listChats', 'listProjects', 'addChat', 'sendMessage',
  'setModelConfig', 'toggleFavoriteModel', 'answerApproval', 'answerQuestion', 'toggleThreadState', 'onPutBack', 'onReplaced', 'imageOf',
  'watchUsage', 'toggleMacro', 'setSelectedProject', 'setFocus'];

export async function storeContract(store, { until }) {
  for (const m of STORE_METHODS) assert.equal(typeof store[m], 'function', `the store has ${m}`);
  let heard = 0;
  const off = store.subscribe(() => heard++);
  try {
    const s0 = await until(s => s.chats.length > 1 && s.projects.length > 0);
    for (const k of ['chats', 'projects', 'models']) assert.ok(Array.isArray(s0[k]), `getState has ${k}`);
    assert.ok(s0.chats.some(c => c.id === s0.activeChatId), 'getState names an open chat that is in its list');
    assert.deepEqual(store.listChats().map(c => c.id), s0.chats.map(c => c.id), 'listChats is getState\'s chats');
    assert.deepEqual(store.listProjects().map(p => [p.id, p.name]), s0.projects.map(p => [p.id, p.name]), 'listProjects is getState\'s projects');

    // A click on another chat opens it, and subscribers hear it.
    const other = s0.chats.find(c => c.id !== s0.activeChatId && !c.archived) ?? s0.chats.find(c => c.id !== s0.activeChatId);
    const was = heard;
    assert.equal(store.selectChat(other.id), true);
    await until(s => s.activeChatId === other.id);
    assert.ok(heard > was, 'subscribe hears the change');
    assert.equal(store.selectChat('no-such-chat'), false, 'a chat not in the list is not opened');

    // New chat in a project: opened, empty, in that project.
    const project = s0.projects[0], before = new Set(store.listChats().map(c => c.id));
    await store.addChat({ projectId: project.id });
    const s1 = await until(s => s.activeChatId && !before.has(s.activeChatId));
    const made = s1.chats.find(c => c.id === s1.activeChatId);
    assert.equal(made.projectId, project.id, 'the new chat is in the project asked for');
    assert.equal(made.messages.length, 0, 'the new chat starts empty');

    // A message sent shows the user's words.
    await store.sendMessage(made.id, 'contract words');
    await until(s => s.chats.find(c => c.id === made.id)?.messages.some(m => m.role === 'user' && m.text === 'contract words'));
  } finally { off(); }
}
