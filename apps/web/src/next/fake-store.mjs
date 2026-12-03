// In-memory stateful store for /next development and contract tests.
export function createFakeStore(initial = {}) {
  let seq = 1;
  const state = {
    focus: initial.focus ?? 'chat',
    chats: structuredClone(initial.chats ?? []),
    projects: structuredClone(initial.projects ?? []),
    waiting: structuredClone(initial.waiting ?? []),
  };
  const listeners = new Set();
  const emit = () => { for (const fn of listeners) fn(snapshot()); };
  const snapshot = () => structuredClone(state);

  return {
    subscribe(fn) {
      listeners.add(fn);
      return () => listeners.delete(fn);
    },
    getState: snapshot,
    setFocus(focus) {
      if (!['chat', 'dev', 'mission', 'bento'].includes(focus)) return false;
      state.focus = focus;
      emit();
      return true;
    },
    listChats() {
      return structuredClone(state.chats);
    },
    addChat({ title = 'New chat', agent = 'default', projectId = null } = {}) {
      const chat = { id: `fake-chat-${seq++}`, title, agent, projectId, messages: [] };
      state.chats.push(chat);
      emit();
      return structuredClone(chat);
    },
    sendMessage(chatId, text, role = 'user') {
      const chat = state.chats.find((c) => c.id === chatId);
      if (!chat) return null;
      const msg = { id: `fake-msg-${seq++}`, role, text };
      chat.messages.push(msg);
      emit();
      return structuredClone(msg);
    },
    deleteChat(chatId) {
      const before = state.chats.length;
      state.chats = state.chats.filter((c) => c.id !== chatId);
      if (state.chats.length === before) return false;
      emit();
      return true;
    },
    listProjects() {
      return structuredClone(state.projects);
    },
    addProject({ name = 'Untitled project', folder = '/workspace' } = {}) {
      const project = { id: `fake-proj-${seq++}`, name, folder };
      state.projects.push(project);
      emit();
      return structuredClone(project);
    },
    deleteProject(projectId) {
      const before = state.projects.length;
      state.projects = state.projects.filter((p) => p.id !== projectId);
      if (state.projects.length === before) return false;
      emit();
      return true;
    },
  };
}
