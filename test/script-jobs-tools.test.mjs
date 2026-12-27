// Scheduled macros over the real daemon: the /jobs routes the Library uses, and the agent's schedule_macro, which
// asks the user with the whole macro, its times and folder (SECURITY.md § Scheduled macros). What runs is
// script-jobs.test.mjs's; here no command can start (no user manager in the test space), which is the failure told.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir, rename, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import { projectRoutes } from '../apps/desktop/project-routes.mjs';
import { outsideFiles } from '../packages/protocol/index.mjs';
import { jobBody, named, seen, wentHow } from '../apps/web/src/schedule-rules.mjs';
import { start, call, pause, until, agent } from './delegate-helpers.mjs';

const soon = (s) => new Date(Date.now() + s * 1000).toISOString();
async function site(instance) {
  const project = (await call(instance, '/projects', 'POST', { name: 'Site', work: { kind: 'new', parent: '', name: 'site' } })).body.project.id;
  const macro = async (body, id = randomUUID(), rev) => { const r = await call(instance, `/projects/${project}/macros/${id}`, 'PUT', { name: 'Backup', kind: 'command', ...body, ...(rev && { rev }) }); assert.equal(r.status, 200, JSON.stringify(r)); return r.body.macro; };
  return { project, macro };
}
// An edit outside P9: the project's macros file itself.
async function byHand(instance, project, from, to) {
  const at = (await readdir(instance.directory, { recursive: true })).find((f) => f.endsWith(path.join(project, 'macros.json')));
  const file = path.join(instance.directory, at), text = await readFile(file, 'utf8');
  assert.ok(text.includes(from)); await writeFile(file, text.replace(from, to));
}
const jobs = async (instance) => (await call(instance, '/jobs')).body.jobs;

test('the files a macro names outside itself', () => {
  assert.deepEqual(outsideFiles('#!/usr/bin/env bash\nset -e\nbash ~/p9/thing.sh\n./go && $HOME/bin/x; /usr/bin/rsync a b'), ['./go', '$HOME/bin/x', '~/p9/thing.sh']);
  assert.deepEqual(outsideFiles('/usr/local/bin/backup'), ['/usr/local/bin/backup']);
  assert.deepEqual(outsideFiles('python3 -u tools/run "a b"'), ['tools/run']);
  assert.deepEqual(outsideFiles('#!/usr/bin/env python3\nimport os\nos.system("deploy.sh")'), ['deploy.sh']);
  for (const none of ['echo hi', 'pnpm test && git push', 'curl https://example.com/a.js', 'python3 -c "print(1)"', '# bash x.sh\ndate > /dev/null', undefined]) assert.deepEqual(outsideFiles(none), [], String(none));
});

test('what the Library says of a job: hidden characters as codes, inputs by name, skipped times counted; a finished once job given a time runs', () => {
  assert.equal(seen('a\u202eb\u200bc\u3164\r\n\té 日本 ⚠️'), 'a\\u{202e}b\\u{200b}c\\u{3164}\\u{d}\n\té 日本 ⚠️');
  assert.equal(seen('bash a.sh\ufe0f ⚠️\ufe0f'), 'bash a.sh\\u{fe0f} ⚠️\\u{fe0f}', 'only right after an emoji');
  assert.deepEqual(named(['Folder', { label: 'Keep', choices: ['x'] }], ['/w\u202e', 'x']), ['Folder: /w\\u{202e}', 'Keep: x']);
  assert.deepEqual([null, 1, 3].map((code) => wentHow({ state: 'skipped', code })), ['Skipped: the run before was still going', 'Skipped: the run before was still going', 'Skipped 3 times: the run before was still going']);
  const x = { id: 'j', paused: true, nextRun: soon(-3600), last: { state: 'exited' }, script: {} }, script = { project: 'p', macro: { id: 'm', rev: 'r' }, inputs: [], minutes: '60' };
  const body = (job, more) => jobBody({ x: job, at: soon(86400), every: 0, script, ...more }).job;
  assert.equal(body(x).paused, false);
  assert.equal(body({ ...x, nextRun: soon(3600), last: null }).paused, undefined, 'one the user paused before its time stays paused');
});

test('a macro job over the routes: saved with a clock time, refused when it does not match, told once when it fails, removed', { timeout: 120000 }, async (t) => {
  const instance = await start(t), { project, macro } = await site(instance);
  const m = await macro({ command: 'date' }), clock = { time: '06:00', days: [5, 1, 2, 3, 4] }, script = { project, macro: m.id, rev: m.rev };
  const post = (body) => call(instance, '/jobs', 'POST', body);
  for (const [bad, status] of [[{ script }, 400], [{ clock }, 400], [{ clock, script, text: 'x' }, 400], [{ clock, script, start: { provider: 'claude' } }, 400], [{ clock, script: null }, 400], [{ clock, script: { ...script, approved: true } }, 400],
    [{ clock, script: { ...script, by: 'x' } }, 400], [{ clock, script: { ...script, rev: 'old' } }, 409], [{ clock, script: { ...script, macro: randomUUID() } }, 409], [{ clock, script: { ...script, minutes: 0 } }, 400], [{ clock: { time: '6:00', days: [1] }, script }, 400]])
    assert.equal((await post(bad)).status, status, JSON.stringify([bad, (await post(bad)).body]));
  const made = (await post({ clock, script })).body;
  assert.deepEqual([made.text, made.clock, made.script.approved, made.script.minutes, made.script.was, made.last], ['Backup', { time: '06:00', days: [1, 2, 3, 4, 5] }, true, 60, undefined, null], JSON.stringify(made));
  const next = new Date(made.nextRun);
  assert.deepEqual([next.getHours(), next.getMinutes(), next.getDay() % 6 > 0], [6, 0, true]);
  // A job keeps its kind.
  const prompt = (await post({ text: 'say', at: soon(3600), start: { provider: 'claude', project } })).body;
  assert.equal((await post({ id: prompt.id, script })).status, 400);
  assert.equal((await post({ id: made.id, text: 'say' })).status, 400);
  assert.equal((await post({ id: made.id, start: { provider: 'claude' } })).status, 400);
  assert.equal((await call(instance, `/jobs/${prompt.id}/stop`, 'POST', {})).status, 404);
  // It cannot start here: said on the row, in its runs and as one notice; the same again keeps the notice's time.
  const health = async () => (await call(instance, '/chat/events?after=0')).body.health?.['job:' + made.id];
  assert.equal(await health(), undefined);
  assert.match((await call(instance, `/schedules/${made.id}/run`, 'POST', {})).body.detail, /tmux/);
  const said = await health();
  assert.match(said.txt, /^"Backup": commands cannot run here/); assert.equal(said.level, 'bad');
  await pause(20);
  await call(instance, `/schedules/${made.id}/run`, 'POST', {});
  assert.deepEqual(await health(), said);
  const detail = (await call(instance, `/jobs/${made.id}/runs`)).body;
  assert.deepEqual(detail.runs.map((r) => [r.state, r.why, r.trigger]), [['failed', 'macros-need-tmux', 'now'], ['failed', 'macros-need-tmux', 'now']]);
  assert.deepEqual([detail.was, detail.now, detail.ask], [{ name: 'Backup', command: 'date' }, { name: 'Backup', command: 'date', rev: m.rev }, undefined]);
  // Pausing leaves the failure; any other save of the user's clears it.
  assert.ok((await post({ id: made.id, paused: true })).body.fail);
  assert.equal((await post({ id: made.id, paused: false })).body.fail, undefined);
  assert.equal(await health(), undefined);
  assert.equal((await call(instance, `/jobs/${made.id}/stop`, 'POST', {})).status, 200, 'nothing to stop');
  assert.equal((await call(instance, '/jobs/' + made.id, 'DELETE')).status, 200);
  assert.equal((await call(instance, `/jobs/${made.id}/runs`)).status, 404);
  assert.deepEqual((await jobs(instance)).map((x) => x.text), ['say']);
  const routes = projectRoutes((v) => /^[0-9a-f-]{36}$/.test(v ?? ''));
  assert.deepEqual([routes.jobRuns({ job: made.id }), routes.jobRuns({ job: made.id, stop: true })], [['GET', `/jobs/${made.id}/runs`], ['POST', `/jobs/${made.id}/stop`]]);
  assert.deepEqual([routes.jobRuns({ job: '../x' }), routes.jobRuns({}), routes.jobRuns({ job: made.id, stop: 1 }), routes.jobRuns({ job: made.id, x: 1 })], [false, false, false, false]);
});

test('schedule_macro asks with the whole macro, its times and folder; every change and resume asks again; no other chat reaches it', { timeout: 180000 }, async (t) => {
  const instance = await start(t), { project, macro } = await site(instance);
  const m = await macro({ command: '#!/usr/bin/env bash\nbash ~/p9/thing.sh "$1"\necho "the end"', args: ['Where'] });
  const { conversation, tool, cursor } = await agent(t, instance, { project }), other = await agent(t, instance, { project });
  let from = cursor;
  // Calls the tool, answers the ask it raises, and gives back both.
  const asked = async (args, optionId, during) => {
    const pending = tool('schedule_macro', args), got = await Promise.race([until(instance, (e) => e.conversation === conversation && e.type === 'approval', from), pending.then((out) => { throw new Error('it did not ask: ' + JSON.stringify(out)); })]);
    from = got.cursor; await during?.();
    await call(instance, `/chat/${conversation}/answer`, 'POST', { request: got.hit.data.request, answer: { optionId } });
    return { title: got.hit.data.toolCall.title, out: await pending };
  };
  const clock = { time: '06:00', days: [1, 5] }, args = { macro: m.id, clock, inputs: ['a "b"'], minutes: 5 };
  await call(instance, '/agent-lock', 'POST', { on: true });
  assert.equal((await tool('schedule_macro', args)).error, 'agent-lock-on');
  await call(instance, '/agent-lock', 'POST', { on: false });
  assert.equal((await tool('schedule_macro', { macro: m.id, clock })).error, 'inputs-needed');
  assert.equal((await tool('schedule_macro', { macro: m.id, inputs: ['x'] })).error, 'request-refused', 'no time');
  const no = await asked(args, 'reject');
  assert.equal(no.out.error, 'not-allowed');
  assert.match(no.title, /^P9 macros: run on a schedule "Backup" from the project "Site"\nWhen: at 06:00 \([^)]+\) on Monday, Friday, next .+\nIn the folder: "[^"]+\/site", with no chat open and without asking again\nStopped after: 5 minutes\nRuns files outside this macro, which can change without P9 asking you: "~\/p9\/thing\.sh"\nCommand: /);
  assert.ok(no.title.includes('Command: ' + JSON.stringify(m.command) + '\nWith the inputs: "Where" "a \\"b\\""'), no.title);
  assert.deepEqual(await jobs(instance), []);
  const yes = (await asked(args, 'allow')).out;
  assert.deepEqual([yes.action, yes.script?.approved, yes.script?.by, yes.script?.byTitle !== undefined], ['scheduled', true, conversation, true], JSON.stringify(yes));
  const { id } = yes;
  assert.deepEqual((await tool('list_schedules')).macros.map((x) => x.id), [id]);
  assert.deepEqual((await other.tool('list_schedules')).macros, []);
  for (const [name, a] of [['schedule_macro', { id }], ['pause_schedule', { id }], ['remove_schedule', { id }]]) assert.equal((await other.tool(name, a)).error, 'schedule-not-found', name);
  assert.equal((await tool('schedule_prompt', { id, paused: false })).error, 'schedule-not-found', 'the prompt tool must not resume it');
  // Pausing asks no one; resuming, and any change, asks, and a no leaves it as it was.
  assert.equal((await tool('pause_schedule', { id })).paused, true);
  const kept = await asked({ id }, 'reject');
  assert.match(kept.title, /^P9 macros: change the schedule of "Backup", to run "Backup" .*\nWhen: at 06:00 /);
  assert.equal((await jobs(instance))[0].paused, true);
  const slower = await asked({ id, every: 90 }, 'allow');
  assert.match(slower.title, /\nWhen: every 90 minutes, next /);
  assert.deepEqual([slower.out.everyMinutes, slower.out.paused, slower.out.script.inputs, slower.out.script.minutes], [90, false, ['a "b"'], 5], JSON.stringify(slower.out));
  // The user changes it while the agent's ask waits: that yes was for something else.
  // A once job resumed after its time runs at once, and the question says so.
  const gone = (await asked({ macro: m.id, at: soon(3600), inputs: ['x'] }, 'allow')).out.id;
  assert.equal((await call(instance, '/jobs', 'POST', { id: gone, paused: true, at: soon(-60) })).status, 200);
  assert.match((await asked({ id: gone }, 'reject')).title, /\nWhen: once, as soon as you allow it\n/);
  await tool('remove_schedule', { id: gone });
  const crossed = await asked({ id, minutes: 9 }, 'allow', () => call(instance, '/jobs', 'POST', { id, every: 30 }));
  assert.equal(crossed.out.error, 'changed-since-allowed', JSON.stringify(crossed.out));
  assert.deepEqual([(await jobs(instance))[0].everyMinutes, (await jobs(instance))[0].script.minutes], [30, 5]);
  // The lock turned on, or the folder gone, while it waits: nothing is saved.
  const locked = await asked({ id, minutes: 9 }, 'allow', () => call(instance, '/agent-lock', 'POST', { on: true }));
  assert.ok(locked.out.error, JSON.stringify(locked.out));
  await call(instance, '/agent-lock', 'POST', { on: false });
  const folder = JSON.parse(no.title.match(/\nIn the folder: ("[^"]+")/)[1]);
  const moved = await asked({ id, minutes: 9 }, 'allow', () => rename(folder, folder + '-moved'));
  await rename(folder + '-moved', folder);
  assert.equal(moved.out.error, 'changed-since-allowed', JSON.stringify(moved.out));
  assert.equal((await jobs(instance))[0].script.minutes, 5);
  // The macros file edited outside P9 while it waits: the yes is for the one the user read, so the edited one waits for its own approval.
  const second = await macro({ command: 'echo one' });
  const edited = await asked({ macro: second.id, clock }, 'allow', () => byHand(instance, project, 'echo one', 'echo two'));
  assert.match(edited.title, /\nCommand: "echo one"$/);
  assert.equal(edited.out.script?.rev, second.rev, JSON.stringify(edited.out));
  const held = (await call(instance, `/jobs/${edited.out.id}/runs`)).body;
  assert.deepEqual([held.ask, held.was.command, held.now.command], ['macro-changed', 'echo one', 'echo two'], JSON.stringify(held));
  assert.equal((await tool('remove_schedule', { id: edited.out.id })).action, 'removed');
  // Another project's macro is not one it can name.
  const far = (await call(instance, '/projects', 'POST', { name: 'Far', work: { kind: 'new', parent: '', name: 'far' } })).body.project.id, theirs = randomUUID();
  assert.equal((await call(instance, `/projects/${far}/macros/${theirs}`, 'PUT', { name: 'Theirs', kind: 'command', command: 'date' })).status, 200);
  assert.equal((await tool('schedule_macro', { macro: theirs, clock })).error, 'unknown-macro');
  // Unrestricted asks no one, and what it sets is approved by no one.
  await call(instance, '/file-protection', 'POST', { on: false });
  const free = await tool('schedule_macro', { id, minutes: 7 });
  assert.deepEqual([free.action, free.script.approved, free.script.minutes], ['changed', false, 7], JSON.stringify(free));
  await call(instance, '/file-protection', 'POST', { on: true });
  const waiting = (await call(instance, `/jobs/${id}/runs`)).body;
  assert.equal(waiting.ask, 'not-approved', JSON.stringify(waiting));
  // The user's approval: the macro as shown, saved.
  const ok = await call(instance, '/jobs', 'POST', { id, paused: false, script: { project, macro: m.id, rev: waiting.now.rev, inputs: ['a "b"'], minutes: 7 } });
  assert.deepEqual([ok.body.script.approved, ok.body.script.by], [true, conversation], JSON.stringify(ok.body));
  assert.equal((await call(instance, `/jobs/${id}/runs`)).body.ask, undefined);
  assert.equal((await tool('remove_schedule', { id })).action, 'removed');
  assert.deepEqual(await jobs(instance), []);
});
