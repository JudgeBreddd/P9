// In-memory stateful store for /next development and contract tests.
export function createFakeStore(initial = {}) {
  let seq = 1;
  const state = {
    focus: initial.focus ?? 'chat',
    activeChatId: initial.activeChatId ?? (initial.chats?.[0]?.id ?? null),
    selectedProjectId: initial.selectedProjectId ?? 'all',
    serverId: initial.serverId ?? 'server-primary',
    servers: structuredClone(initial.servers ?? []),
    agents: structuredClone(initial.agents ?? []),
    models: structuredClone(initial.models ?? []),
    modelConfig: structuredClone(initial.modelConfig ?? {
      agentId: 'primary',
      modelId: 'model-large',
      effort: 'high',
      speed: 'standard',
      permission: 'ask',
    }),
    chats: structuredClone(initial.chats ?? []),
    projects: structuredClone(initial.projects ?? []),
    macros: structuredClone(initial.macros ?? []),
    usage: structuredClone(initial.usage ?? { contextPercent: 0, windows: [] }),
    files: structuredClone(initial.files ?? []),
    artifacts: structuredClone(initial.artifacts ?? []),
    changes: [],
    tasks: structuredClone(initial.tasks ?? []),
    workspaces: structuredClone(initial.workspaces ?? {}),
    waiting: structuredClone(initial.waiting ?? []),
    /** @type {string | null} the open chat's goal line (live only; the sample has none) */
    goal: null,
  };
  const listeners = new Set();
  const snapshot = () => structuredClone(state);
  const emit = () => {
    const snap = snapshot();
    for (const fn of listeners) fn(snap);
  };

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
    setServer(serverId) {
      state.serverId = serverId;
      emit();
      return true;
    },
    setSelectedProject(projectId) {
      state.selectedProjectId = projectId;
      emit();
      return true;
    },
    setModelConfig(patch) {
      state.modelConfig = { ...state.modelConfig, ...patch };
      emit();
      return true;
    },
    toggleFavoriteModel(modelId) {
      const m = state.models.find((item) => item.id === modelId);
      if (!m) return false;
      m.favorite = !m.favorite;
      emit();
      return true;
    },
    selectChat(chatId) {
      if (!state.chats.some((c) => c.id === chatId)) return false;
      state.activeChatId = chatId;
      emit();
      return true;
    },
    // Split view's right pane: the store as it sees its chat (id); a chat it opens (pick) replaces the pane's.
    view(id, pick) {
      const t = this;
      return new Proxy(t, { get(_, k) {
        if (k === 'getState') return () => ({ ...snapshot(), activeChatId: id });
        if (k === 'subscribe') return (fn) => t.subscribe((snap) => fn({ ...snap, activeChatId: id }));
        if (k === 'selectChat') return (c) => state.chats.some((x) => x.id === c) && (pick(c), true);
        return t[k];
      } });
    },
    listChats() {
      return structuredClone(state.chats);
    },
    // quiet: the live store's (a board-made chat that leaves the open chat open); the fake one always opens what it makes.
    /** @param {{ title?: string, agent?: string, projectId?: string | null, projectName?: string, branch?: string, quiet?: boolean }} [o] */
    addChat({ title = 'New chat', agent = 'default', projectId = /** @type {string | null} */ (null), projectName = 'P9 · Event Horizon', branch = 'main' } = {}) {
      const chat = {
        id: `fake-chat-${seq++}`,
        title,
        agent,
        model: 'Large',
        projectId,
        projectName,
        branch,
        updated: 'now',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      };
      state.chats.unshift(chat);
      state.activeChatId = chat.id;
      emit();
      return structuredClone(chat);
    },
    sendMessage(chatId, text, role = 'user', extra = {}) {
      const chat = state.chats.find((c) => c.id === chatId);
      if (!chat) return null;
      const now = new Date();
      const time = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}`;
      const msg = { id: `fake-msg-${seq++}`, role, text, time, ...extra };
      chat.messages.push(msg);
      if (role === 'user' && chat.title === 'New chat' && text.trim()) {
        chat.title = text.trim().slice(0, 42);
      }
      chat.updated = 'now';
      emit();
      return structuredClone(msg);
    },
    toggleThreadState(chatId, _reason) { // the fake store says no stop reason
      const chat = state.chats.find((c) => c.id === chatId);
      if (!chat) return false;
      chat.state = chat.state === 'stopped' ? 'running' : 'stopped';
      emit();
      return true;
    },
    // The agent's goal: Set again keeps it, Clear drops it (the live store's goalAct asks the agent).
    async goalAct(chatId, action) {
      const chat = state.chats.find((c) => c.id === chatId);
      if (action === 'clear' && chat?.goal) { delete chat.goal.agent; emit(); }
    },
    // The fake sends nothing anywhere, so nothing comes back to the box (the live store's onPutBack).
    onPutBack(_fn) { return () => {}; },
    onReplaced(_fn) { return () => {}; },
    // Nor holds sent pictures (the live store's imageOf reads them from the daemon).
    imageOf(_chatId, _hash) { return ''; },
    // The fake's asks are approvals only; it has no question forms to answer.
    answerQuestion(_chatId, _messageId, _vals, _touched) { return false; },
    answerApproval(chatId, messageId, choice) {
      const chat = state.chats.find((c) => c.id === chatId);
      if (!chat) return false;
      const msg = chat.messages.find((m) => m.id === messageId);
      if (!msg?.ask) return false;
      msg.ask.chosen = choice;
      chat.state = 'running';
      emit();
      return true;
    },
    deleteChat(chatId) {
      const before = state.chats.length;
      state.chats = state.chats.filter((c) => c.id !== chatId);
      if (state.chats.length === before) return false;
      if (state.activeChatId === chatId) state.activeChatId = state.chats[0]?.id ?? null;
      emit();
      return true;
    },
    listProjects() {
      return structuredClone(state.projects);
    },
    addProject({ name = 'Untitled project', folder = 'workspace/project' } = {}) {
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
    watchUsage() { return () => {}; },
    // want: 'run' (the row) or 'stop' (its Stop button), as the live store's.
    toggleMacro(macroId, want) {
      const macro = state.macros.find((m) => m.id === macroId);
      if (!macro) return false;
      if (want && (want === 'stop') !== macro.running) return true;
      macro.running = !macro.running;
      macro.elapsed = macro.running ? '1s' : undefined;
      emit();
      return true;
    },
    // A row's Output, as the live store's: the fake keeps no runs, so there is none to show.
    async macroOutput() { return null; },
    addMacro({ title = 'Custom check', shortcut = '' } = {}) {
      const macro = { id: `macro-${seq++}`, title, shortcut, running: false };
      state.macros.push(macro);
      emit();
      return structuredClone(macro);
    },
    stopTask(taskId) {
      const task = state.tasks.find((t) => t.id === taskId);
      if (!task) return false;
      task.status = 'stopped';
      emit();
      return true;
    },
    toggleWorkspaceScript(projectId, scriptId) {
      const ws = state.workspaces[projectId];
      if (!ws) return false;
      const sc = ws.scripts.find((s) => s.id === scriptId);
      if (!sc) return false;
      sc.running = !sc.running;
      emit();
      return true;
    },
    addWorkspaceScript(projectId, { name = 'Custom script', command = 'pnpm check' } = {}) {
      if (!state.workspaces[projectId]) {
        state.workspaces[projectId] = {
          folder: 'project',
          hasGit: false,
          branch: null,
          status: 'No git repository',
          scripts: [],
        };
      }
      const sc = { id: `ws-sc-${seq++}`, name, command, running: false };
      state.workspaces[projectId].scripts.push(sc);
      emit();
      return structuredClone(sc);
    },
    initWorkspaceGit(projectId) {
      const ws = state.workspaces[projectId];
      if (!ws) return false;
      ws.hasGit = true;
      ws.branch = 'main';
      ws.status = 'Clean working tree';
      emit();
      return true;
    },
  };
}
