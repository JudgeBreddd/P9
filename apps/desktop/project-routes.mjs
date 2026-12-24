// The window's project actions, added to chatRoutes (p9:chat). uuid: the check for an id.
import { count, digest, flag, listOf, makeRoute, matching, maybe, object, oneOf, orNull, text, upTo, yes } from './route.mjs';

export const projectRoutes = (uuid) => {
  const route = makeRoute(uuid), number = (value) => count(value) && value > 0;
  // Skills (SECURITY.md § Skills): a project's (id) or the all-chats ones (id null). Adding names a path on this computer,
  // so the daemon refuses it from a device (403) and the phone's screen does not offer it.
  const name = matching(/^[A-Za-z0-9-]{1,64}$/);
  const skill = (method, tail, fields) => {
    const mine = route(`${method} /projects/:id/skills${tail}`, fields), all = route(`${method} /skills${tail}`, fields);
    return ({ id, ...rest }) => (id === null ? all(rest) : mine({ id, ...rest }));
  };
  const setSkill = skill('POST', '/:name', { name, on: flag, digest: maybe(digest) });
  return {
    projects: route('GET /projects'),
    project: route('GET /projects/:id'),
    createProject: route('POST /projects', null),
    updateProject: route('POST /projects/:id', null),
    locateProject: route('POST /projects/:id/locate', { folder: text }),
    projectGithub: route('POST /projects/:id/github', { folder: orNull(text) }),
    deleteProject: route('POST /projects/:id/delete'),
    addProjectFile: route('POST /projects/:id/files', { name: text, data: text }),
    removeProjectFile: route('POST /projects/:id/files/remove', { name: text }),
    sprintFile: route('POST /projects/:id/sprint-file', { lead: uuid, name: text, text, hash: text }),
    // SECURITY.md § Worker folders, "Who cleans up": lead is the sprint's lead chat.
    cleanSprint: route('POST /sprints/:lead/clean'),
    // SECURITY.md § Start sprint: a sprint to prepare, and the owner's Start press (the approval record of its plan).
    newSprint: route('POST /projects/:id/sprints', { title: text }),
    // hooks: the SHA-256 of the hooks.json the page showed, so the press approves the scripts the owner saw (SECURITY.md § Sprint scripts).
    startSprint: route('POST /sprints/:sprint/start', { hooks: maybe(digest) }),
    // The owner's Seen press on a Setup file marked "Written by ... · not seen"; hash: the text the page showed.
    sprintSeen: route('POST /sprints/:sprint/seen', { name: text, hash: text }),
    // What sprint_status tells an agent, and what close_sprint does for one after asking you.
    sprintStatus: route('GET /sprints/:sprint/status'),
    closeSprint: route('POST /sprints/:sprint/close'),
    // Folder sprints (SECURITY.md "Applying to your folder is a yes"): the copies, one copy's change to show, its close view, and
    // the user's yes for exactly the change shown (the daemon checks the yes and the digest again).
    sprintCopies: route('GET /sprints'),
    sprintPreview: route('GET /sprints/:id/apply'),
    sprintClose: route('GET /sprints/:id/close'),
    sprintApply: ({ id, shown, ...rest }) => uuid(id) && text(shown) && !Object.keys(rest).length && ['POST', `/sprints/${id}/apply`, { yes: true, shown }],
    // The Sprint View's click on a v line (Role: owner), closing the owner's own item. No merge involved.
    ownerDone: route('POST /sprints/:sprint/owner-done', { item: text }),
    // SECURITY.md § Sprint scripts, "The library": the owner's saved scripts, and a run of one approved script of a sprint.
    // sprint: that sprint's hooks.json; left out: the library.
    scriptLibrary: route('GET /sprint-scripts', { sprint: maybe(uuid) }),
    allowScripts: route('POST /sprint-scripts/allow', { on: flag }),
    approveScripts: route('POST /sprints/:sprint/approve-scripts', { hash: text, names: maybe(listOf(text)) }),
    saveScript: ({ script: save, ...rest }) => route('POST /sprint-scripts', { save: object, sprint: maybe(uuid) })({ save, ...rest }),
    removeScript: ({ name: remove, ...rest }) => route('POST /sprint-scripts', { remove: text, sprint: maybe(uuid) })({ remove, ...rest }),
    addScript: ({ name: add, ...rest }) => route('POST /sprint-scripts', { add: text, sprint: uuid })({ add, ...rest }),
    runSprintScript: route('POST /sprints/:sprint/run-script', { name: text }),
    pauseSprint: route('POST /sprints/:sprint/pause'), // SECURITY.md § Pause sprint
    resumeSprint: route('POST /sprints/:sprint/resume'),
    standingMerge: route('POST /sprints/:sprint/merge', { on: flag }), // SECURITY.md § Standing merge
    sprintSettings: route('POST /projects/:id/sprint-settings', { source: text, setup: text }),
    skills: skill('GET', ''),
    addSkill: skill('POST', '', { folder: text }),
    skillText: skill('GET', '/:name', { name }),
    setSkill: (body) => !(body.digest && !body.on) && setSkill(body), // a digest approves the text shown, so only with on
    removeSkill: skill('POST', '/:name/remove', { name }),
    startedIn: route('GET /chat/started-in', { folder: upTo(4096) }),
    search: route('GET /chat/search', { q: upTo(200), warm: maybe(yes), quick: maybe(yes) }),
    // Macros (SECURITY.md § Macros): a project's list, and a chat's runs, Run, Stop, Output and goal line (the card).
    macros: route('GET /projects/:id/macros'),
    // rev: the entry as the form opened it, left out for a new one.
    saveMacro: ({ id, macro, rev, fields, ...rest }) => uuid(id) && uuid(macro) && object(fields) && maybe(text)(rev) && !Object.keys(rest).length
      && ['PUT', `/projects/${id}/macros/${macro}`, { ...fields, ...(rev !== undefined && { rev }) }],
    deleteMacro: route('DELETE /projects/:id/macros/:macro', { rev: text }),
    macroRuns: route('GET /chat/:id/macro-runs'),
    runMacro: route('POST /chat/:id/macros/:macro/run', { rev: text, trigger: oneOf('click', 'key'), inputs: maybe(listOf(text, 4)) }),
    stopMacro: route('POST /chat/:id/macros/:macro/stop', { run: uuid }),
    macroOutput: route('POST /chat/:id/macros/:macro/output', { run: uuid }),
    // The card's scheduled prompts. by: 'agent' for one its agent set (pause, resume or remove only).
    schedules: route('GET /chat/:id/schedules'),
    saveSchedule: ({ id, schedule, ...rest }) => object(schedule) && !Object.keys(rest).length && uuid(id) && ['POST', `/chat/${id}/schedules`, schedule],
    removeSchedule: route('DELETE /chat/:id/schedules/:schedule', { by: oneOf('you', 'agent') }),
    // The sidebar's Scheduled jobs, set in no chat: no job lists them, a job's id removes it, a job's fields save it.
    jobs: ({ job, ...rest }) => !Object.keys(rest).length && (job === undefined ? ['GET', '/jobs'] : uuid(job) ? ['DELETE', `/jobs/${job}`] : object(job) && ['POST', '/jobs', job]),
    // The chat's quick note: read it, or save text typed on revision rev.
    quickNote: (body) => ('text' in body || 'rev' in body ? route('POST /chat/:id/quick-note', { text, rev: Number.isSafeInteger }) : route('GET /chat/:id/quick-note'))(body),
    goalLine: route('POST /chat/:id/goal-line', { text }),
    // Git actions (SECURITY.md § Git actions): the card's git state and one commit on the chat's folder.
    // folder: one of the repository's worktrees, checked by the server against git's own list.
    gitStatus: route('GET /chat/:id/git', { folder: maybe(upTo(4096)) }),
    gitWorktrees: route('GET /chat/:id/git/worktrees'),
    gitDiff: route('GET /chat/:id/git/diff', { file: upTo(4096) }), // the server takes only a path its own status lists
    gitPr: route('GET /chat/:id/git/pr'),
    gitAct: ({ id, act, ...rest }) => uuid(id) && object(act) && !Object.keys(rest).length && ['POST', `/chat/${id}/git`, act],
    // merge: { repo, prHead, confirm? } posts the merge instead, checked by the server (git-actions.mjs mergeReference).
    // kept: as it was last opened, at once.
    githubReference: ({ id, number: n, diff, merge, kept, summary, ...rest }) => uuid(id) && number(n) && maybe(yes)(diff) && maybe(yes)(kept) && maybe(yes)(summary) && [diff, merge, kept, summary].filter(Boolean).length < 2 && (merge === undefined || !diff && object(merge)) && !Object.keys(rest).length
      && [merge ? 'POST' : 'GET', `/chat/${id}/github/${n}${merge ? '/merge' : diff ? '?diff=1' : kept ? '?kept=1' : summary ? '?summary=1' : ''}`, merge],
    // act: { act: 'pick' | 'send' | 'auto-off', ... } posts it, checked by the server (pr-review.mjs); without one, the read.
    githubReview: ({ id, number: n, act, ...rest }) => uuid(id) && number(n) && maybe(object)(act) && !Object.keys(rest).length
      && [act ? 'POST' : 'GET', `/chat/${id}/github/${n}/review`, act],
    // The same shape for the Comments tab (pr-comments.mjs): 'reply', 'comment', 'resolve' or 'like', or its read.
    githubComments: ({ id, number: n, act, ...rest }) => uuid(id) && number(n) && maybe(object)(act) && !Object.keys(rest).length
      && [act ? 'POST' : 'GET', `/chat/${id}/github/${n}/comments`, act],
    // The Checks tab (pr-checks.mjs): its read, one check's log (job, whole: all of it), or 'again' and 'again-failed'.
    githubChecks: ({ id, number: n, act, job, whole, ...rest }) => uuid(id) && number(n) && !Object.keys(rest).length
      && maybe(object)(act) && maybe(number)(job) && maybe(yes)(whole) && !(act && job) && !(whole && !job)
      && [act ? 'POST' : 'GET', `/chat/${id}/github/${n}/checks${job ? `?job=${job}${whole ? '&whole=1' : ''}` : ''}`, act],
    // artifact and picture (its place in the artifact's text): that one picture instead of the list.
    githubArtifacts: (body) => route('GET /chat/:id/github/:number/artifacts' + ('artifact' in body || 'picture' in body ? '/:artifact/:picture' : ''),
      { number, ...(('artifact' in body || 'picture' in body) && { artifact: number, picture: count }) })(body),
    // wide: what the GitHub page's rows show. id may be a project's own there, as githubReference's may. fresh: GitHub is read first (Refresh). refs: include merged/closed PRs and ref fields for #N links.
    githubPulls: route('GET /chat/:id/github', { wide: maybe(yes), fresh: maybe(yes), refs: maybe(yes) }),
    moveChat: route('POST /chat/:id/project', { project: orNull(uuid) }),
    renameChat: route('POST /chat/:id/rename', { title: text }),
    archiveChat: route('POST /chat/:id/archive', { archived: flag }),
    askableChat: route('POST /chat/:id/askable', { on: flag }),
    unlinkChat: route('POST /chat/:id/unlink', { chat: uuid }),
    repoChat: route('POST /chat/:id/repo', { folder: orNull(text) }),
    pinChat: route('POST /chat/:id/pin', { on: flag }),
    deleteChat: route('POST /chat/:id/delete', { empty: maybe(yes) }),
  };
};
