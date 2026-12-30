// N1 (threat model row N1): the window's project actions, added to main.mjs's chatRoutes (p9:chat). Each names a daemon
// route and passes the body on; the daemon checks every field again (apps/server/projects.mjs). uuid: main.mjs's check.
export const projectRoutes = (uuid) => {
  const body = (value) => !!value && typeof value === 'object' && !Array.isArray(value);
  const only = (rest) => !Object.keys(rest).length; // nothing beyond the named fields; one copy, as these reach the /next bundle
  const scope = (id) => (id === null ? '/skills' : uuid(id) && '/projects/' + id + '/skills'), skill = (name) => typeof name === 'string' && /^[A-Za-z0-9-]{1,64}$/.test(name);
  return {
    projects: (rest) => only(rest) && ['GET', '/projects'],
    project: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', '/projects/' + id],
    createProject: (rest) => body(rest) && ['POST', '/projects', rest],
    updateProject: ({ id, ...rest }) => uuid(id) && ['POST', '/projects/' + id, rest],
    // What the chats decided and noted (project-pages.mjs): a project's, every idea, and one line changed, removed or added.
    projectMemory: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', '/projects/' + id + '/memory'],
    memoryIdeas: (rest) => only(rest) && ['GET', '/work-memory/ideas'],
    memoryLines: (rest) => body(rest) && ['POST', '/work-memory/lines', rest],
    projectFolder: ({ id, allow, ...rest }) => uuid(id) && typeof allow === 'boolean' && only(rest) && ['POST', '/projects/' + id + '/folder', { allow }],
    locateProject: ({ id, folder, ...rest }) => uuid(id) && typeof folder === 'string' && only(rest) && ['POST', '/projects/' + id + '/locate', { folder }],
    projectGithub: ({ id, folder, ...rest }) => uuid(id) && (folder === null || typeof folder === 'string') && only(rest) && ['POST', '/projects/' + id + '/github', { folder }],
    deleteProject: ({ id, ...rest }) => uuid(id) && only(rest) && ['POST', '/projects/' + id + '/delete', {}],
    addProjectFile: ({ id, name, data, ...rest }) => uuid(id) && typeof name === 'string' && typeof data === 'string' && only(rest) && ['POST', '/projects/' + id + '/files', { name, data }],
    sprintFile: ({ id, lead, name, text, hash, ...rest }) => uuid(id) && uuid(lead) && typeof name === 'string' && typeof text === 'string' && typeof hash === 'string' && only(rest) && ['POST', '/projects/' + id + '/sprint-file', { lead, name, text, hash }],
    // SECURITY.md § Worker folders, "Who cleans up": lead is the sprint's lead chat.
    cleanSprint: ({ lead, ...rest }) => uuid(lead) && only(rest) && ['POST', '/sprints/' + lead + '/clean', {}],
    // SECURITY.md § Start sprint: a sprint to prepare, and the owner's Start press (the approval record of its plan).
    newSprint: ({ id, title, ...rest }) => uuid(id) && typeof title === 'string' && only(rest) && ['POST', '/projects/' + id + '/sprints', { title }],
    // hooks: the SHA-256 of the hooks.json the page showed, so the press approves the scripts the owner saw (SECURITY.md § Sprint scripts).
    startSprint: ({ sprint, hooks, ...rest }) => uuid(sprint) && only(rest) && (hooks === undefined || /^[0-9a-f]{64}$/.test(hooks)) && ['POST', '/sprints/' + sprint + '/start', hooks ? { hooks } : {}],
    // H2: the owner's Seen press on a Setup file marked "Written by ... · not seen"; hash: the text the page showed.
    sprintSeen: ({ sprint, name, hash, ...rest }) => uuid(sprint) && typeof name === 'string' && typeof hash === 'string' && only(rest) && ['POST', '/sprints/' + sprint + '/seen', { name, hash }],
    // Sprint View: where a started sprint stands (what sprint_status tells an agent).
    sprintStatus: ({ sprint, ...rest }) => uuid(sprint) && only(rest) && ['GET', '/sprints/' + sprint + '/status'],
    // Sprint View's Close sprint button (what close_sprint does for an agent, after asking you).
    closeSprint: ({ sprint, ...rest }) => uuid(sprint) && only(rest) && ['POST', '/sprints/' + sprint + '/close', {}],
    // Folder sprints (SECURITY.md "Applying to your folder is a yes"): the copies, one copy's change to show, its close view, and
    // the user's yes for exactly the change shown (the daemon checks the yes and the digest again).
    sprintCopies: (rest) => only(rest) && ['GET', '/sprints'],
    sprintPreview: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', '/sprints/' + id + '/apply'],
    sprintClose: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', '/sprints/' + id + '/close'],
    sprintApply: ({ id, shown, ...rest }) => uuid(id) && typeof shown === 'string' && only(rest) && ['POST', '/sprints/' + id + '/apply', { yes: true, shown }],
    // O164 part (3): the Sprint View's click on a v line (Role: owner), closing the owner's own item. No merge involved.
    ownerDone: ({ sprint, item, ...rest }) => uuid(sprint) && typeof item === 'string' && only(rest) && ['POST', '/sprints/' + sprint + '/owner-done', { item }],
    // SECURITY.md § Sprint scripts, "The library": the owner's saved scripts, and a run of one approved script of a sprint.
    scriptLibrary: ({ sprint, ...rest }) => (sprint === undefined || uuid(sprint)) && only(rest) && ['GET', '/sprint-scripts' + (sprint ? '?sprint=' + sprint : '')],
    allowScripts: ({ on, ...rest }) => typeof on === 'boolean' && only(rest) && ['POST', '/sprint-scripts/allow', { on }],
    approveScripts: ({ sprint, hash, names, ...rest }) => uuid(sprint) && typeof hash === 'string' && (names === undefined || (Array.isArray(names) && names.every((n) => typeof n === 'string'))) && only(rest) && ['POST', '/sprints/' + sprint + '/approve-scripts', { hash, ...(names && { names }) }],
    // sprint: that sprint's hooks.json; left out: the library.
    saveScript: ({ script, sprint, ...rest }) => body(script) && (sprint === undefined || uuid(sprint)) && only(rest) && ['POST', '/sprint-scripts', { save: script, ...(sprint && { sprint }) }],
    removeScript: ({ name, sprint, ...rest }) => typeof name === 'string' && (sprint === undefined || uuid(sprint)) && only(rest) && ['POST', '/sprint-scripts', { remove: name, ...(sprint && { sprint }) }],
    addScript: ({ name, sprint, ...rest }) => typeof name === 'string' && uuid(sprint) && only(rest) && ['POST', '/sprint-scripts', { add: name, sprint }],
    runSprintScript: ({ sprint, name, ...rest }) => uuid(sprint) && typeof name === 'string' && only(rest) && ['POST', '/sprints/' + sprint + '/run-script', { name }],
    // SECURITY.md § Pause sprint: the owner's Pause and Resume on the sprint row.
    pauseSprint: ({ sprint, ...rest }) => uuid(sprint) && only(rest) && ['POST', '/sprints/' + sprint + '/pause', {}],
    resumeSprint: ({ sprint, ...rest }) => uuid(sprint) && only(rest) && ['POST', '/sprints/' + sprint + '/resume', {}],
    // SECURITY.md § Standing merge: the owner's switch on Sprint Setup.
    standingMerge: ({ sprint, on, ...rest }) => uuid(sprint) && typeof on === 'boolean' && only(rest) && ['POST', '/sprints/' + sprint + '/merge', { on }],
    sprintSettings: ({ id, source, setup, ...rest }) => uuid(id) && typeof source === 'string' && typeof setup === 'string' && only(rest) && ['POST', '/projects/' + id + '/sprint-settings', { source, setup }],
    // Skills (SECURITY.md § Skills): a project's (id) or the all-chats ones (id null). Adding names a path on this computer,
    // so the daemon refuses it from a device (403) and the phone's screen does not offer it.
    skills: ({ id, ...rest }) => scope(id) && only(rest) && ['GET', scope(id)],
    addSkill: ({ id, folder, ...rest }) => scope(id) && typeof folder === 'string' && only(rest) && ['POST', scope(id), { folder }],
    skillText: ({ id, name, ...rest }) => scope(id) && skill(name) && only(rest) && ['GET', scope(id) + '/' + name],
    setSkill: ({ id, name, on, digest, ...rest }) => scope(id) && skill(name) && typeof on === 'boolean' && (digest === undefined || (on && typeof digest === 'string' && /^[0-9a-f]{64}$/.test(digest))) && only(rest) && ['POST', scope(id) + '/' + name, digest ? { on, digest } : { on }],
    removeSkill: ({ id, name, ...rest }) => scope(id) && skill(name) && only(rest) && ['POST', scope(id) + '/' + name + '/remove', {}],
    removeProjectFile: ({ id, name, ...rest }) => uuid(id) && typeof name === 'string' && only(rest) && ['POST', '/projects/' + id + '/files/remove', { name }],
    startedIn: ({ folder, ...rest }) => typeof folder === 'string' && folder.length <= 4096 && only(rest) && ['GET', '/chat/started-in?' + new URLSearchParams({ folder })],
    search: ({ q, warm, quick, ...rest }) => typeof q === 'string' && q.length <= 200 && [warm, quick].every((f) => f === undefined || f === true) && only(rest)
      && ['GET', '/chat/search?' + new URLSearchParams({ q, ...(warm && { warm: '1' }), ...(quick && { quick: '1' }) })],
    // U11 Macros (SECURITY.md § Macros): a project's list, and a chat's runs, Run, Stop, Output and goal line (the card).
    macros: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', '/projects/' + id + '/macros'],
    // U11 PR3: the form's save (rev: the entry as the form opened it, left out for a new one) and Delete.
    saveMacro: ({ id, macro, rev, fields, ...rest }) => uuid(id) && uuid(macro) && body(fields) && (rev === undefined || typeof rev === 'string') && only(rest) && ['PUT', '/projects/' + id + '/macros/' + macro, { ...fields, ...(rev !== undefined && { rev }) }],
    deleteMacro: ({ id, macro, rev, ...rest }) => uuid(id) && uuid(macro) && typeof rev === 'string' && only(rest) && ['DELETE', '/projects/' + id + '/macros/' + macro + '?' + new URLSearchParams({ rev })],
    macroRuns: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', `/chat/${id}/macro-runs`],
    runMacro: ({ id, macro, rev, trigger, inputs, ...rest }) => uuid(id) && uuid(macro) && typeof rev === 'string' && ['click', 'key'].includes(trigger) && (inputs === undefined || (Array.isArray(inputs) && inputs.length <= 4 && inputs.every((v) => typeof v === 'string')))
      && only(rest) && ['POST', `/chat/${id}/macros/${macro}/run`, { rev, trigger, ...(inputs && { inputs }) }],
    stopMacro: ({ id, macro, run, ...rest }) => uuid(id) && uuid(macro) && uuid(run) && only(rest) && ['POST', `/chat/${id}/macros/${macro}/stop`, { run }],
    macroOutput: ({ id, macro, run, ...rest }) => uuid(id) && uuid(macro) && uuid(run) && only(rest) && ['POST', `/chat/${id}/macros/${macro}/output`, { run }],
    // The card's scheduled prompts. by: 'agent' for one its agent set (pause, resume or remove only).
    schedules: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', `/chat/${id}/schedules`],
    saveSchedule: ({ id, schedule, ...rest }) => uuid(id) && body(schedule) && only(rest) && ['POST', `/chat/${id}/schedules`, schedule],
    removeSchedule: ({ id, schedule, by, ...rest }) => uuid(id) && uuid(schedule) && ['you', 'agent'].includes(by) && only(rest) && ['DELETE', `/chat/${id}/schedules/${schedule}?` + new URLSearchParams({ by })],
    // The Library page: every chat's scheduled prompts; Remove all on the archived chats'; Run now on a job or one of the person's own.
    allSchedules: ({ ...rest }) => only(rest) && ['GET', '/schedules'],
    clearSchedules: ({ ids, ...rest }) => Array.isArray(ids) && ids.length > 0 && ids.length <= 1000 && ids.every(uuid) && only(rest) && ['POST', '/schedules/remove', { ids }],
    runSchedule: ({ schedule, ...rest }) => uuid(schedule) && only(rest) && ['POST', `/schedules/${schedule}/run`],
    // Scheduled jobs, set in no chat: no job lists them, a job's id removes it, a job's fields save it.
    jobs: ({ job, ...rest }) => only(rest) && (job === undefined ? ['GET', '/jobs'] : uuid(job) ? ['DELETE', `/jobs/${job}`] : body(job) && ['POST', '/jobs', job]),
    // A job that runs a macro: its runs, or with stop the end of the one it has going.
    jobRuns: ({ job, stop, ...rest }) => uuid(job) && only(rest) && (stop === undefined ? ['GET', `/jobs/${job}/runs`] : stop === true && ['POST', `/jobs/${job}/stop`]),
    // The chat's quick note: read it, or save text typed on revision rev.
    quickNote: ({ id, text, rev, ...rest }) => uuid(id) && only(rest) && (text === undefined && rev === undefined ? ['GET', `/chat/${id}/quick-note`]
      : typeof text === 'string' && Number.isSafeInteger(rev) && ['POST', `/chat/${id}/quick-note`, { text, rev }]),
    goalLine: ({ id, text, ...rest }) => uuid(id) && typeof text === 'string' && only(rest) && ['POST', `/chat/${id}/goal-line`, { text }],
    // Git actions (SECURITY.md § Git actions): the card's git state and one commit on the chat's folder.
    // folder: one of the repository's worktrees (the Git card's worktree list), checked by the server against git's own list.
    gitStatus: ({ id, folder, ...rest }) => uuid(id) && (folder === undefined || typeof folder === 'string' && folder.length <= 4096) && only(rest)
      && ['GET', `/chat/${id}/git${folder === undefined ? '' : '?folder=' + encodeURIComponent(folder)}`],
    gitWorktrees: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', `/chat/${id}/git/worktrees`],
    gitBranches: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', `/chat/${id}/git/branches`],
    // One changed file's diff; the server takes only a path its own status lists.
    gitDiff: ({ id, file, ...rest }) => uuid(id) && typeof file === 'string' && file.length <= 4096 && only(rest) && ['GET', `/chat/${id}/git/diff?file=${encodeURIComponent(file)}`],
    // merge: { repo, prHead, method?, confirm? } posts the merge instead, checked by the server (git-actions.mjs mergeReference),
    // as gitAct's act is. kept: as it was last opened, at once.
    githubReference: ({ id, number, diff, merge, kept, summary, ...rest }) => uuid(id) && Number.isSafeInteger(number) && number > 0 && (diff === undefined || diff === true)
      && (kept === undefined || kept === true && !diff && !merge && !summary)
      && (summary === undefined || summary === true && !diff && !merge && !kept)
      && (merge === undefined || !diff && body(merge)) && only(rest)
      && [merge ? 'POST' : 'GET', `/chat/${id}/github/${number}${merge ? '/merge' : diff ? '?diff=1' : kept ? '?kept=1' : summary ? '?summary=1' : ''}`, merge],
    // act: { act: 'pick' | 'send' | 'auto-off', ... } posts it, checked by the server (pr-review.mjs); without one, the read.
    githubReview: ({ id, number, act, ...rest }) => uuid(id) && Number.isSafeInteger(number) && number > 0 && (act === undefined || body(act)) && only(rest)
      && [act ? 'POST' : 'GET', `/chat/${id}/github/${number}/review`, act],
    // act: { act: 'label' | 'update' | 'continue' | ..., ... } posts it, checked by the server (pr-manage.mjs).
    githubManage: ({ id, number, act, ...rest }) => uuid(id) && Number.isSafeInteger(number) && number > 0 && (act === undefined || body(act)) && !Object.keys(rest).length
      && [act ? 'POST' : 'GET', `/chat/${id}/github/${number}/manage`, act],
    // An issue (issue-manage.mjs): the same shape; without a number, what a new one needs, or its 'create'.
    githubIssue: ({ id, number, act, ...rest }) => uuid(id) && (number === undefined || Number.isSafeInteger(number) && number > 0) && (act === undefined || body(act)) && !Object.keys(rest).length
      && [act ? 'POST' : 'GET', `/chat/${id}/github/${number ?? 'new'}/issue`, act],
    // The same shape for the Comments tab (pr-comments.mjs): 'reply', 'comment', 'resolve' or 'like', or its read.
    githubComments: ({ id, number, act, ...rest }) => uuid(id) && Number.isSafeInteger(number) && number > 0 && (act === undefined || body(act)) && only(rest)
      && [act ? 'POST' : 'GET', `/chat/${id}/github/${number}/comments`, act],
    // The Checks tab (pr-checks.mjs): its read, one check's log (job, whole: all of it), or 'again' and 'again-failed'.
    githubChecks: ({ id, number, act, job, whole, ...rest }) => uuid(id) && Number.isSafeInteger(number) && number > 0 && !Object.keys(rest).length
      && (act === undefined || (body(act) && job === undefined)) && (job === undefined ? whole === undefined : Number.isSafeInteger(job) && job > 0) && (whole === undefined || whole === true)
      && [act ? 'POST' : 'GET', `/chat/${id}/github/${number}/checks${job ? `?job=${job}${whole ? '&whole=1' : ''}` : ''}`, act],
    // Its files (pr-files.mjs): which are ticked Viewed, or that tick (act); notes: the open CodeQL notes instead.
    githubFiles: ({ id, number, act, notes, ...rest }) => uuid(id) && Number.isSafeInteger(number) && number > 0 && !Object.keys(rest).length
      && (act === undefined || (body(act) && notes === undefined)) && (notes === undefined || notes === true)
      && [act ? 'POST' : 'GET', `/chat/${id}/github/${number}/files${notes ? '?notes=1' : ''}`, act],
    // artifact and picture (its place in the artifact's text): that one picture instead of the list.
    githubArtifacts: ({ id, number, artifact, picture, ...rest }) => uuid(id) && Number.isSafeInteger(number) && number > 0 && only(rest)
      && (artifact === undefined ? picture === undefined : Number.isSafeInteger(artifact) && artifact > 0 && Number.isSafeInteger(picture) && picture >= 0)
      && ['GET', `/chat/${id}/github/${number}/artifacts${artifact === undefined ? '' : `/${artifact}/${picture}`}`],
    // wide: what the GitHub page's rows show. id may be a project's own there, as githubReference's may. fresh: GitHub is read first (Refresh). refs: include merged/closed PRs and ref fields for #N links.
    githubPulls: ({ id, wide, fresh, refs, ...rest }) => uuid(id) && (wide === undefined || wide === true) && (fresh === undefined || fresh === true) && (refs === undefined || refs === true) && only(rest)
      && ['GET', `/chat/${id}/github${[wide && 'wide=1', fresh && 'fresh=1', refs && 'refs=1'].filter(Boolean).length ? '?' + [wide && 'wide=1', fresh && 'fresh=1', refs && 'refs=1'].filter(Boolean).join('&') : ''}`],
    gitPr: ({ id, ...rest }) => uuid(id) && only(rest) && ['GET', `/chat/${id}/git/pr`],
    gitAct: ({ id, act, ...rest }) => uuid(id) && body(act) && only(rest) && ['POST', `/chat/${id}/git`, act],
    moveChat: ({ id, project, ...rest }) => uuid(id) && (project === null || uuid(project)) && only(rest) && ['POST', `/chat/${id}/project`, { project }],
    renameChat: ({ id, title, ...rest }) => uuid(id) && typeof title === 'string' && only(rest) && ['POST', `/chat/${id}/rename`, { title }],
    archiveChat: ({ id, archived, ...rest }) => uuid(id) && typeof archived === 'boolean' && only(rest) && ['POST', `/chat/${id}/archive`, { archived }],
    askableChat: ({ id, on, ...rest }) => uuid(id) && typeof on === 'boolean' && only(rest) && ['POST', `/chat/${id}/askable`, { on }],
    prWakeChat: ({ id, on, ...rest }) => uuid(id) && typeof on === 'boolean' && only(rest) && ['POST', `/chat/${id}/pr-wake`, { on }],
    unlinkChat: ({ id, chat, ...rest }) => uuid(id) && uuid(chat) && only(rest) && ['POST', `/chat/${id}/unlink`, { chat }],
    repoChat: ({ id, folder, ...rest }) => uuid(id) && (folder === null || typeof folder === 'string') && only(rest) && ['POST', `/chat/${id}/repo`, { folder }],
    pinChat: ({ id, on, ...rest }) => uuid(id) && typeof on === 'boolean' && only(rest) && ['POST', `/chat/${id}/pin`, { on }],
    deleteChat: ({ id, empty, ...rest }) => uuid(id) && (empty === undefined || empty === true) && only(rest) && ['POST', `/chat/${id}/delete`, empty ? { empty } : {}],
  };
};
