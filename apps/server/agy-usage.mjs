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

// agy's groups of models share a 5 h and a weekly limit; the meter reads the Gemini group (its buckets' ids start gemini-),
// found by id, not by place.
// ponytail: the other group (Claude and GPT models on AGY's plan) is not shown; add it as a models entry if asked.
export function limitsOf(answer) {
  const groups = answer?.command?.data?.groups;
  const buckets = Array.isArray(groups) ? groups.find((g) => Array.isArray(g?.buckets) && g.buckets.some((b) => String(b?.id).startsWith('gemini-')))?.buckets : undefined;
  const one = (window) => {
    const b = Array.isArray(buckets) && buckets.find((x) => x?.window === window);
    return b && Number.isFinite(b.remaining_fraction) ? { used_percentage: Math.round((1 - b.remaining_fraction) * 1000) / 10, resets_at: b.reset_time } : null;
  };
  const five_hour = one('5h'), seven_day = one('weekly');
  if (!five_hour && !seven_day) throw new Error('no plan limits (signed out, or agy has no /usage)');
  return { ...(five_hour ? { five_hour } : {}), ...(seven_day ? { seven_day } : {}) };
}

export function readOnce(bin = BINARY.agy, timeout = TIMEOUT_MS, started = () => {}) {
  return new Promise((resolve, reject) => {
    started(execFile(bin, READ_ARGS, { cwd: os.tmpdir(), env: childEnv(), timeout, maxBuffer: 1048576 }, (error, stdout) => {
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
