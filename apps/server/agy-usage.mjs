// Live Antigravity (AGY) plan use (5 h and 7 d). Each poll runs the owner's agy with its /usage slash command in print
// mode: agy answers it itself (no turn, no tokens) and prints JSON. The poll's timing is claude-usage.mjs's. Any failure
// leaves the meter empty, as it was before the poll.
import { execFile } from 'node:child_process';
import os from 'node:os';
import { BINARY } from './agents.mjs';
import { childEnv } from './child-env.mjs';
import { createPoll } from './claude-usage.mjs';

export const READ_ARGS = ['-p', '/usage', '--output-format', 'json'];
const TIMEOUT_MS = 15000; // agy takes about 2 s to start

// agy's groups of models each have a 5 h and a weekly limit (review 670 #8: shown as agy reports them, under agy's own names).
// The Gemini group (its buckets' ids start gemini-, found by id, not by place) is the meter's main 5 h and weekly reading,
// labelled with its name (group); with no Gemini group, the first group is. Each other group (Claude and GPT models) gets
// its own 5 h and weekly rows (five_hour_g<n>, seven_day_g<n>), named by agy.
export function limitsOf(answer) {
  const groups = (Array.isArray(answer?.command?.data?.groups) ? answer.command.data.groups : []).filter((g) => Array.isArray(g?.buckets));
  const main = groups.find((g) => g.buckets.some((b) => String(b?.id).startsWith('gemini-'))) ?? groups[0];
  const one = (group, window) => {
    const b = group?.buckets.find((x) => x?.window === window);
    // An unused group's buckets reset at 1970-01-01: no reset time rather than one in the past.
    return b && Number.isFinite(b.remaining_fraction) ? { used_percentage: Math.round((1 - b.remaining_fraction) * 1000) / 10, resets_at: Date.parse(b.reset_time) > 0 ? b.reset_time : null } : null;
  };
  const name = (group) => typeof group?.name === 'string' && group.name.trim() ? group.name.trim().slice(0, 60) : null;
  const five_hour = one(main, '5h'), seven_day = one(main, 'weekly');
  if (!five_hour && !seven_day) throw new Error('no plan limits (signed out, or agy has no /usage)');
  const others = groups.filter((g) => g !== main && name(g)).slice(0, 8).flatMap((g, i) => [['five_hour_g', '5h'], ['seven_day_g', 'weekly']]
    .map(([key, window]) => { const w = one(g, window); return w ? [key + (i + 1), { ...w, name: name(g) }] : null; }).filter(Boolean));
  return { ...(five_hour ? { five_hour } : {}), ...(seven_day ? { seven_day } : {}), ...(name(main) ? { group: name(main) } : {}), ...Object.fromEntries(others) };
}

export function readOnce(bin = BINARY.agy, timeout = TIMEOUT_MS, started = () => {}) {
  return new Promise((resolve, reject) => {
    started(execFile(bin, READ_ARGS, { cwd: os.tmpdir(), env: childEnv(), timeout, maxBuffer: 1048576, windowsHide: true }, (error, stdout) => {
      // Never agy's own text: it can name the account.
      if (error) return reject(new Error(error.killed ? 'timed out' : error.code === 'ENOENT' ? 'agy not found' : 'agy ended with an error'));
      let answer;
      try { answer = JSON.parse(stdout); } catch { return reject(new Error('agy answered no JSON')); }
      try { resolve(limitsOf(answer)); } catch (e) { reject(e); }
    }));
  });
}

// W2: the daemon's stop (the poll's close) ends an agy still answering.
export function createAgyUsage({ read, ...rest } = {}) {
  let child = null;
  return createPoll({ ...rest, name: 'agy', read: read ?? (() => readOnce(undefined, undefined, (c) => { child = c; })), close: () => { child?.kill(); child = null; } });
}
