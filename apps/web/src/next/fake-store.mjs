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

const SHELL_DIFF = `@@ -14,3 +14,6 @@
 const focus = getFocus()
+if (focus === 'chat') {
+  restoreSidebarWidth()
+}`;

export function createSeededFakeStore() {
  return createFakeStore({
    focus: 'chat',
    activeChatId: 'coord-019',
    selectedProjectId: 'all',
    serverId: 'server-primary',
    servers: [
      { id: 'server-primary', label: 'home-server', status: 'online', detail: '12 ms' },
      { id: 'local-host', label: 'Local machine', status: 'online', detail: 'local' },
      { id: 'desktop-rig', label: 'Desktop host', status: 'offline', detail: 'asleep' },
    ],
    agents: [
      { id: 'primary', name: 'Primary Agent', icon: 'bot' },
      { id: 'review', name: 'Review Agent', icon: 'shield' },
      { id: 'fast', name: 'Fast Agent', icon: 'zap' },
    ],
    models: [
      { id: 'model-large', name: 'Model Large', agentId: 'primary', favorite: true, shortcut: '', extra: false },
      { id: 'model-balanced', name: 'Model Balanced', agentId: 'primary', favorite: true, shortcut: '', extra: false },
      { id: 'model-review', name: 'Model Review', agentId: 'review', favorite: true, shortcut: '', extra: false },
      { id: 'model-fast', name: 'Model Fast', agentId: 'fast', favorite: false, shortcut: '', extra: false },
      { id: 'model-deep', name: 'Model Deep', agentId: 'primary', favorite: false, shortcut: '', extra: true },
      { id: 'model-compact', name: 'Model Compact', agentId: 'fast', favorite: false, shortcut: '', extra: true },
    ],
    modelConfig: {
      agentId: 'primary',
      modelId: 'model-large',
      effort: 'high',
      speed: 'standard',
      permission: 'ask',
    },
    projects: [
      { id: 'proj-p9', name: 'P9 · Event Horizon', folder: 'event-horizon' },
      { id: 'proj-lb', name: 'Dockyard', folder: 'dockyard' },
      { id: 'proj-srv', name: 'Server Management', folder: 'server-stack' },
      { id: 'proj-tools', name: 'Workspace Tools', folder: 'tools' },
    ],
    chats: [
      {
        id: 'coord-019',
        title: 'P9 0.1.9 Coordinator',
        agent: 'Primary Agent',
        model: 'Model Large',
        projectId: 'proj-p9',
        projectName: 'P9 · Event Horizon',
        branch: 'event-horizon · main',
        updated: 'now',
        state: 'stopped',
        pinned: true,
        archived: false,
        goal: {
          title: 'Verify nightly 21 deploy and disable wake service',
          steps: [
            { id: 'g1', label: 'Read deploy log and confirm live commit', done: true },
            { id: 'g2', label: 'Inspect blank screen after opening a remote', done: true },
            { id: 'g3', label: 'Disable leftover wake service from closed sprint', done: true },
            { id: 'g4', label: 'Confirm clean restart with zero wake alerts', done: true },
          ],
        },
        messages: [
          {
            id: 'm1',
            role: 'steps',
            time: '14:46',
            divider: 'Today · 14:46',
            steps: [
              {
                id: 's1',
                label: 'Shell edits · 3 files updated',
                status: 'done',
                patch: SHELL_DIFF,
              },
            ],
          },
          {
            id: 'm2',
            role: 'user',
            time: '14:46',
            text: 'P9 just restarted. The coordinator keep-alive went down with it.\nRead the deploy log, then carry on.',
          },
          {
            id: 'm3',
            role: 'assistant',
            author: 'Primary Agent · Model Large',
            time: '14:47',
            text: 'The goal session deployed the latest build. P9 is back up, and the session is checking the blank screen after opening a remote.\n\nThe wake service is left over from the closed sprint. It wakes this chat every time P9 restarts.\n\nNext for you: reply "disable it" and I will turn off the wake service.',
          },
          {
            id: 'm4',
            role: 'user',
            time: '15:39',
            text: 'Disable it',
          },
          {
            id: 'm5',
            role: 'steps',
            time: '15:40',
            steps: [
              {
                id: 's2',
                label: 'systemctl --user disable p9-wake-coordinator',
                status: 'done',
                detail: 'systemctl --user disable p9-wake-coordinator',
                detailLabel: 'Command',
                output: 'Removed ~/.config/systemd/user/timers.target.wants/p9-wake-coordinator.timer.',
              },
            ],
          },
          {
            id: 'm6',
            role: 'assistant',
            author: 'Primary Agent · Model Large',
            time: '15:40',
            text: 'I turned off the wake service. The goal session can deploy without waking this chat.',
            ask: {
              question: 'Confirm running the post-deploy health check?',
              detail: 'Runs the read-only health probe against the active daemon and writes the summary to the session log.',
              options: ['Approve', 'Skip for now'],
            },
          },
        ],
      },
      {
        id: 'p9-goal',
        title: 'Event Horizon 0.1.9 goal',
        agent: 'Primary Agent',
        model: 'Model Large',
        projectId: 'proj-p9',
        projectName: 'P9 · Event Horizon',
        branch: 'event-horizon · main',
        updated: '2m',
        elapsed: '12s',
        state: 'running',
        pinned: false,
        archived: false,
        goal: {
          title: 'Finish Phase 3 chat layout on /next',
          steps: [
            { id: 'p1', label: 'Map every v4 element to library parts', done: true },
            { id: 'p2', label: 'Keep Macros fixed when Files opens', done: true },
            { id: 'p3', label: 'Verify drag-resizable sidebar', done: false },
          ],
          agent: { status: 'active', checks: 0, lastCheck: null, fixed: false },
          plan: '# Phase 3 chat layout\n\n1. Map every v4 element to library parts\n2. Keep Macros fixed when Files opens\n3. Verify drag-resizable sidebar',
        },
        messages: [
          {
            id: 'g-m1',
            role: 'user',
            time: '16:05',
            text: 'Check that the sidebar width persists across reloads and respects min/max bounds.',
          },
          {
            id: 'g-m2',
            role: 'assistant',
            author: 'Primary Agent · Model Large',
            time: '16:06',
            text: 'The resizable panel persists its layout in localStorage and enforces 200px to 420px bounds on desktop, switching to a slide-over drawer below 48rem.',
          },
        ],
      },
      {
        id: 'p9-review',
        title: 'Goal run reviewer',
        agent: 'Review Agent',
        model: 'Model Balanced',
        projectId: 'proj-p9',
        projectName: 'P9 · Event Horizon',
        branch: 'event-horizon · next/chat-layout',
        updated: '14m',
        elapsed: '48s',
        state: 'running',
        pinned: false,
        archived: false,
        goal: { title: 'Review every merged PR of the goal run against the review bar and file a row for each finding that holds', steps: [] },
        messages: [
          {
            id: 'r-m1',
            role: 'assistant',
            author: 'Review Agent · Model Balanced',
            time: '15:52',
            text: 'Drift checks 1 and 2 passed with zero raw controls outside components/ui and all registry hashes verified.',
          },
        ],
      },
      {
        id: 'p9-macros',
        title: 'Macros engine',
        agent: 'Primary Agent',
        model: 'Model Large',
        projectId: 'proj-p9',
        projectName: 'P9 · Event Horizon',
        branch: 'event-horizon · main',
        updated: '2h',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [
          {
            id: 'mc-m1',
            role: 'assistant',
            author: 'Primary Agent · Model Large',
            time: '14:10',
            text: 'One-click macros bind Alt 1 through Alt 4 and stream running status in the top right card.',
          },
        ],
      },
      {
        id: 'rec-launcher',
        title: 'Personal app launcher',
        agent: 'Primary Agent',
        model: 'Model Large',
        projectId: 'proj-lb',
        projectName: 'Dockyard',
        branch: 'dockyard · main',
        updated: '1d',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [
          {
            id: 'lb-m1',
            role: 'assistant',
            author: 'Primary Agent · Model Large',
            time: 'Yesterday',
            text: 'App launcher cards and icon pack verified on desktop.',
          },
        ],
      },
      {
        id: 'rec-sandbox',
        title: 'Sandbox code mode',
        agent: 'Primary Agent',
        model: 'Model Balanced',
        projectId: null,
        projectName: 'Workspace',
        branch: 'main',
        updated: '4d',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      },
      {
        id: 'rec-routing',
        title: 'Model routing notes',
        agent: 'Primary Agent',
        model: 'Model Balanced',
        projectId: 'proj-p9',
        projectName: 'P9 · Event Horizon',
        branch: 'main',
        updated: 'Nov 15',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      },
      {
        id: 'set-nas-radar',
        title: 'Server radar health check',
        agent: 'Primary Agent',
        model: 'Model Balanced',
        projectId: 'proj-srv',
        projectName: 'Server Management',
        branch: 'main',
        updated: '3h',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      },
      {
        id: 'set-nas-nginx',
        title: 'Reverse proxy TLS renewal',
        agent: 'Review Agent',
        model: 'Model Review',
        projectId: 'proj-srv',
        projectName: 'Server Management',
        branch: 'main',
        updated: '6h',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      },
      {
        id: 'set-tools-sync',
        title: 'Workspace sync doctor',
        agent: 'Fast Agent',
        model: 'Model Fast',
        projectId: 'proj-tools',
        projectName: 'Workspace Tools',
        branch: 'main',
        updated: '1d',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      },
      {
        id: 'set-lb-icons',
        title: 'Dockyard card spacing',
        agent: 'Primary Agent',
        model: 'Model Large',
        projectId: 'proj-lb',
        projectName: 'Dockyard',
        branch: 'main',
        updated: '2d',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      },
      {
        id: 'set-p9-drift',
        title: 'Drift guard pin audit',
        agent: 'Review Agent',
        model: 'Model Review',
        projectId: 'proj-p9',
        projectName: 'P9 · Event Horizon',
        branch: 'main',
        updated: '3d',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      },
      {
        id: 'set-tools-backup',
        title: 'Nightly backup verify',
        agent: 'Fast Agent',
        model: 'Model Fast',
        projectId: 'proj-tools',
        projectName: 'Workspace Tools',
        branch: 'main',
        updated: '5d',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      },
      {
        id: 'set-p9-tokens',
        title: 'Monochrome token pass',
        agent: 'Primary Agent',
        model: 'Model Large',
        projectId: 'proj-p9',
        projectName: 'P9 · Event Horizon',
        branch: 'main',
        updated: '6d',
        state: 'idle',
        pinned: false,
        archived: false,
        goal: null,
        messages: [],
      },
      {
        id: 'arch-1',
        title: 'Release audit 0.1.7',
        agent: 'Primary Agent',
        model: 'Model Large',
        projectId: 'proj-p9',
        projectName: 'P9 · Event Horizon',
        branch: 'main',
        updated: 'Nov 03',
        state: 'idle',
        pinned: false,
        archived: true,
        goal: null,
        messages: [],
      },
      {
        id: 'arch-2',
        title: 'Prototype focus checks',
        agent: 'Review Agent',
        model: 'Model Review',
        projectId: 'proj-p9',
        projectName: 'P9 · Event Horizon',
        branch: 'main',
        updated: 'Oct 28',
        state: 'idle',
        pinned: false,
        archived: true,
        goal: null,
        messages: [],
      },
    ],
    usage: {
      contextPercent: 55,
      windows: [
        { id: '5h', label: '5h', usedPercent: 20, pacePercent: 45, status: 'under' },
        { id: '7d', label: '7d', usedPercent: 70, pacePercent: 60, status: 'over' },
      ],
    },
    macros: [
      { id: 'm-tests', title: 'Run Test Suite', shortcut: '', running: false },
      { id: 'm-preflight', title: 'Nightly Cut Preflight', shortcut: '', running: false },
      { id: 'm-deploy', title: 'Deploy Server & Shot', shortcut: '', running: false },
      { id: 'm-handoff', title: 'Morning Handoff Note', shortcut: '', running: false },
    ],
    files: [
      {
        id: 'apps',
        name: 'apps',
        kind: 'folder',
        children: [
          { id: 'apps/web/src/pages/next.astro', name: 'next.astro', kind: 'file', size: '1 KB' },
          { id: 'apps/web/src/styles/next.css', name: 'next.css', kind: 'file', size: '3 KB' },
          { id: 'apps/web/src/next/NextApp.tsx', name: 'NextApp.tsx', kind: 'file', size: '9 KB' },
          { id: 'apps/server/main.mjs', name: 'main.mjs', kind: 'file', size: '14 KB' },
        ],
      },
      {
        id: 'scripts',
        name: 'scripts',
        kind: 'folder',
        children: [
          { id: 'scripts/check-next-drift.mjs', name: 'check-next-drift.mjs', kind: 'file', size: '2 KB' },
          { id: 'scripts/check-component-pins.mjs', name: 'check-component-pins.mjs', kind: 'file', size: '1 KB' },
        ],
      },
      { id: 'next-chat-map.md', name: 'next-chat-map.md', kind: 'file', size: '5 KB' },
      { id: 'solid-glass-source.json', name: 'solid-glass-source.json', kind: 'file', size: '4 KB' },
    ],
    artifacts: [
      { id: 'art-1', title: 'next-chat-map.md', kind: 'Markdown', detail: 'Component mapping' },
      { id: 'art-2', title: 'v4-chat-layout.png', kind: 'Screenshot', detail: '1440 x 900' },
    ],
    tasks: [
      { id: 't-1', title: 'Nightly test shard 2', kind: 'Command', status: 'running', elapsed: '1m 14s', detail: 'node scripts/with-tmp.mjs' },
      { id: 't-3', title: 'Index workspace search', kind: 'Index', status: 'running', elapsed: '24s', detail: 'p9 index --watch' },
      { id: 't-2', title: 'Build static web bundle', kind: 'Build', status: 'done', elapsed: '2.1s', detail: 'astro build --root apps/web' },
    ],
    workspaces: {
      'proj-p9': {
        folder: 'event-horizon',
        hasGit: true,
        branch: 'next/chat-layout',
        status: '3 modified · clean index',
        scripts: [
          { id: 'ws-p9-1', name: 'Quick checks', command: 'pnpm quick', running: false },
          { id: 'ws-p9-2', name: 'Build web bundle', command: 'pnpm build', running: false },
          { id: 'ws-p9-3', name: 'Dev preview', command: 'pnpm dev', running: true },
        ],
      },
      'proj-lb': {
        folder: 'dockyard',
        hasGit: true,
        branch: 'main',
        status: 'Clean working tree',
        scripts: [
          { id: 'ws-lb-1', name: 'Build launcher', command: 'pnpm build', running: false },
        ],
      },
      'proj-srv': {
        folder: 'server-stack',
        hasGit: false,
        branch: null,
        status: 'No git repository',
        scripts: [
          { id: 'ws-srv-1', name: 'Check services', command: 'docker compose ps', running: false },
        ],
      },
      'proj-tools': {
        folder: 'tools',
        hasGit: true,
        branch: 'main',
        status: '1 untracked',
        scripts: [
          { id: 'ws-tools-1', name: 'Doctor check', command: 'bash doctor.sh', running: false },
        ],
      },
    },
  });
}
