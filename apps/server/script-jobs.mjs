// Scheduled jobs that run a command macro in the project's work folder, with no chat and no agent (SECURITY.md
// § Scheduled macros). schedules.mjs keeps the times, macros.mjs runs it; here is what may run, and what is said when it
// does not. A job keeps the macro as it was approved (rev and was). A macro that no longer matches does not run: the job
// pauses and says so, until the user approves what it holds now. The user's own save of the macro in P9 is that approval.
import { authority, stillAuthorized } from './authority.mjs';
import { inputsError, LIMITS } from './macros.mjs';

export const MINUTES = 60, MINUTES_MAX = 24 * 60;
const refuse = (error, detail) => ({ error, ...(detail && { detail }) });
const WORDS = {
  'macro-changed': 'macro changed. Review it to resume.',
  'not-approved': 'not approved. Review it to resume.',
  'unknown-macro': 'its macro was deleted. Pick another, or remove the job.',
  'unknown-project': 'its project is gone. Remove the job.',
  'prompt-macro': 'its macro is a prompt now, not a command. Pick another.',
  inputs: 'its macro asks for other inputs now. Open the job to fill them in.',
  'folder-changed': 'its project folder changed. Review the job to resume.',
  'folder-unavailable': 'the project\'s work folder cannot be found.',
  'macros-need-tmux': 'commands cannot run here: P9 needs tmux and its own service.',
  'too-many-runs': 'too many macros were running at once.',
  launch: 'its command could not be started.',
  lost: 'P9 lost track of its last run, as after a restart of this computer.',
};
// What a job of the user's needs from them before it runs again; anything else may be right by its next time.
const PAUSES = ['macro-changed', 'not-approved', 'unknown-macro', 'unknown-project', 'prompt-macro', 'inputs', 'folder-changed'];

// chat: chat.mjs's (loose, wakeAll). macros: macros.mjs's. schedules: schedules.mjs's, asked for when used, as it is made with fire.
export function createScriptJobs({ chat, macros, schedules }) {
  const wake = () => chat.wakeAll?.('jobs');
  // What of a macro an approval covers, kept to show beside what it holds later.
  const kept = (macro) => ({ name: macro.name, command: macro.command, ...(macro.args && { args: macro.args }) });
  // A failure like the last one keeps its time, so a screen that said it does not say it again.
  function fail(id, key, words) {
    const row = schedules().row(id);
    if (!row) return;
    const was = row.fail && JSON.parse(row.fail);
    if (was?.key !== key) { schedules().setFail(id, { key, at: Date.now(), words }); wake(); }
  }
  const well = (id) => { if (schedules().row(id)?.fail) { schedules().setFail(id, null); wake(); } };

  // null, or why the macro as it is may not run on this job: the approved one may, and one the user saved in P9 since.
  const refusal = (st, macro, trusted) => !st.approved ? 'not-approved'
    : macro.rev === st.rev || (trusted && macro.by === 'user') ? null : 'macro-changed';

  // The values were given for the inputs the macro asked for then: renamed or in another order, each would go to the wrong one.
  const labels = (args) => (args ?? []).map((a) => a.label ?? a);
  const misfit = (st, macro) => !!inputsError(macro, st.inputs) || JSON.stringify(labels(macro.args)) !== JSON.stringify(labels(st.was.args));

  async function find(project, id, rev) {
    const listed = await macros.list(project);
    if (listed.error) return refuse(listed.error);
    const same = listed.macros.filter((m) => m.id === id);
    return same.find((m) => m.rev === rev) ?? same[0] ?? refuse('unknown-macro');
  }

  async function attempt(row, byHand, once = false) {
    const st = JSON.parse(row.script), trigger = byHand ? 'now' : 'schedule', due = byHand ? null : row.next;
    const no = (key, macro) => {
      const words = WORDS[key] ?? 'it could not start (' + key + ').';
      macros.jobs.note(row.id, st.project, macro ?? { id: st.macro, ...st.was }, trigger, 'failed', key, due);
      fail(row.id, key, words);
      return { error: key, reason: words, detail: words, pause: PAUSES.includes(key) };
    };
    if (!byHand && chat.lock?.().on) return { error: 'agent-lock-on', again: true, detail: 'Agent lock pauses unattended jobs.' };
    const macro = await find(st.project, st.macro, st.rev);
    if (macro.error) return no(macro.error);
    if (macro.kind !== 'command') return no('prompt-macro', { ...st.was, id: macro.id });
    const wrong = refusal(st, macro, macro.trusted);
    if (wrong) return no(wrong, macro);
    if (misfit(st, macro)) return no('inputs', macro);
    // Asked again where the run is claimed, with nothing awaited after: the job as it was when it came due, and the approval.
    let claimedFolder;
    const check = ({ trusted, folder }) => {
      if (!byHand && chat.lock?.().on) return 'agent-lock-on';
      const now = schedules().row(row.id);
      if (!now || now.script !== row.script || (now.paused && !byHand && (row.every || row.clock))) return 'job-changed';
      if (st.folder && folder !== st.folder) return 'folder-changed';
      claimedFolder = folder;
      return refusal(st, macro, trusted);
    };
    const ran = await macros.run('job:' + row.id, macro.id, trigger, macro.rev, undefined, check, st.inputs, { project: st.project, minutes: st.minutes, due });
    if (ran.status === 201) {
      // A trusted owner edit becomes the approved revision.
      const advanced = macro.rev !== st.rev && macro.trusted && macro.by === 'user';
      if (st.approved && (advanced || !st.folder)) schedules().approve(row.id, row.script,
        { ...st, folder: claimedFolder, ...(advanced && { rev: macro.rev, was: kept(macro) }) });
      wake();
      return { sent: 'started' };
    }
    if (ran.error === 'agent-lock-on') return { error: ran.error, again: true, detail: 'Agent lock pauses unattended jobs.' };
    if (ran.again) return { error: ran.error, again: true, detail: 'P9 is stopping or updating. Try again in a moment.' };
    if (ran.error === 'job-changed') return { error: 'job-changed', detail: 'The job was changed as it was starting; nothing ran.' };
    if (['starting', 'running', 'ending'].includes(ran.error)) {
      if (byHand) return { error: 'still-running', detail: 'Its last run is still going.' };
      macros.jobs.note(row.id, st.project, macro, trigger, 'skipped', 'still-running', due);
      wake();
      return { sent: 'skipped: its last run was still going' };
    }
    // Edited between the read and the start: read once more, which runs it or says why not.
    if (['macro-changed', 'unknown-macro'].includes(ran.error) && !once) return attempt(row, byHand, true);
    if (ran.error === 'macro-start-failed') return { error: ran.error, detail: WORDS.launch }; // its run is in the list, and its end was told (ended)
    return no(ran.error, macro);
  }

  // The end of a job's run, from macros.mjs. A Stop by the user is no failure, and says nothing of whether it works.
  macros?.jobs?.ended((run) => {
    const id = run.chat.slice(4);
    const row = schedules().row(id), said = row?.fail && JSON.parse(row.fail);
    if (!row) return void macros.jobs.drop(id); // removed while its run was being stopped
    // The job began to wait for the user while this run was going: how the run ended does not answer that.
    if (row.paused && PAUSES.includes(said?.key) && run.started <= said.at) return wake();
    if (run.state === 'exited') well(id);
    else if (run.why === 'exit') fail(id, 'exit:' + run.code, 'it ended with exit code ' + run.code + '.');
    else if (run.why === 'time') fail(id, 'time', 'it was stopped at its time limit.');
    else if (run.why !== 'stop') fail(id, run.why, WORDS[run.why] ?? 'it could not be run.');
    wake();
  });

  // The script part of a save, checked and as it is stored. by: the chat whose agent set it up, or null for the user;
  // approved: the user was shown this macro and said yes. rev: the macro as they were shown it.
  async function prepare(s, { by = null, approved = true } = {}) {
    if (!macros) return refuse('macros-unavailable');
    if (!s || typeof s !== 'object' || Array.isArray(s) || Object.keys(s).some((k) => !['project', 'macro', 'rev', 'inputs', 'minutes'].includes(k))
      || !['project', 'macro', 'rev'].every((k) => typeof s[k] === 'string' && s[k].length <= 200)
      || (s.minutes !== undefined && (!Number.isInteger(s.minutes) || s.minutes < 1 || s.minutes > MINUTES_MAX))) return refuse('request-refused', 'script: project, macro, rev, inputs, and minutes from 1 to ' + MINUTES_MAX + '.');
    const macro = await find(s.project, s.macro, s.rev);
    if (macro.error) return macro;
    if (macro.kind !== 'command') return refuse('prompt-macro', 'Only a command macro runs on a schedule.');
    if (macro.rev !== s.rev) return refuse('macro-changed', 'The macro was changed since it was shown. Look at it again.');
    const wrong = inputsError(macro, s.inputs?.length ? s.inputs : undefined);
    if (wrong) return refuse(wrong, 'inputs: one line for each thing the macro asks for, a choice one of its list.');
    const folder = await macros.projectFolder(s.project).catch(() => null);
    if (!folder) return refuse('folder-unavailable', WORDS['folder-unavailable']);
    stillAuthorized();
    return { macro, script: { project: s.project, folder, macro: macro.id, ...(s.inputs?.length && { inputs: s.inputs }), minutes: s.minutes ?? MINUTES, rev: macro.rev, was: kept(macro), approved, ...(by && { by }) } };
  }

  return {
    // The timer may have been armed inside a request (a phone's save): the run is P9's own, so it does not end with that session.
    fire: (row, byHand) => (!macros ? refuse('macros-unavailable') : byHand ? attempt(row, true) : authority.exit(() => attempt(row, false))),
    prepare,
    // A job as the lists show it: the approved text stays out (detail has it), its last run without the output.
    // labels: what its inputs were given for, so the form does not fill them in under other names.
    listed: ({ script, ...job }) => {
      if (!script) return job;
      const { was, ...rest } = script, from = script.by && chat.info(script.by);
      return { ...job, script: { ...rest, ...(was.args?.length && { labels: labels(was.args) }), ...(from && { byTitle: from.title }) }, last: macros?.jobs.last(job.id) ?? null };
    },
    // Its runs, and the macro as approved beside the macro as it is now: ask names why it waits for the user's approval. A job
    // paused for one stays paused until the owner reviews it.
    async detail(id) {
      const row = schedules().row(id);
      if (!row?.script) return refuse('schedule-not-found');
      if (!macros) return refuse('macros-unavailable');
      const st = JSON.parse(row.script), macro = await find(st.project, st.macro, st.rev);
      const asked = row.paused && row.fail && JSON.parse(row.fail).key, waiting = ['macro-changed', 'not-approved', 'folder-changed'].includes(asked) ? asked : null;
      const ask = macro.error ?? (macro.kind !== 'command' ? 'prompt-macro' : refusal(st, macro, macro.trusted) ?? (misfit(st, macro) ? 'inputs' : waiting));
      return { runs: macros.jobs.runs(id), was: st.was, now: macro.error || macro.kind !== 'command' ? null : { ...kept(macro), rev: macro.rev }, ...(ask && { ask, words: WORDS[ask] ?? ask }) };
    },
    stop: async (id) => {
      const { status, ...out } = macros ? await macros.jobs.stop(id) : { status: 200, run: null };
      return status === 200 ? { action: 'stopped', id } : refuse(out.error, out.error === 'starting' ? 'It is just starting. Try again in a moment.' : 'It could not be stopped.');
    },
    drop: (id) => macros?.jobs.drop(id),
    well,
    // One notice for each job whose last run failed or that waits for an approval, for every screen to say once (server.mjs health).
    notices: () => Object.fromEntries((schedules()?.failing() ?? []).map((f) => ['job:' + f.id, { at: f.at, kind: 'Scheduled job', level: 'bad', txt: `"${f.name}": ${f.words}` }])),
    keeps: LIMITS.jobRuns,
  };
}
