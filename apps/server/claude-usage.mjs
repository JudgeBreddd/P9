// Live Claude plan use (5 h and 7 d), so the meters move with no P9 Claude chat running (threat model row 42). One idle
// Claude Agent SDK query asks the call claude-agent-acp's /usage uses. It runs no settings, hooks, plugins or MCP
// servers and is never sent a prompt. It polls every minute while someone looks at usage (a /usage request in the last
// 2 minutes) and closes after 10 minutes with none. Any failure leaves the other sources in limits.mjs as they were.
import { realpathSync } from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import { pathToFileURL } from 'node:url';
import { childEnv } from './child-env.mjs';
import { agentCli } from './deps.mjs';

// The name says it can go in any SDK release: test/claude-usage.test.mjs fails when the bundled SDK lacks it.
export const USAGE_CALL = 'usage_EXPERIMENTAL_MAY_CHANGE_DO_NOT_RELY_ON_THIS_API_YET';
export const POLL_MS = 60000, LOOKING_MS = 120000, IDLE_MS = 600000, TIMEOUT_MS = 5000; // 5 s: the adapter's own timeout

// The SDK claude-agent-acp itself loads, so an adapter upgrade moves both together. From the adapter's real path: pnpm
// links it, and only its real folder sees its own dependencies.
// chat.mjs is loaded here, not imported at the top: chat.mjs imports the usage modules, and a static import back would be
// a loop that leaves the bundled daemon's start waiting forever.
export const sdkPath = async () => createRequire(realpathSync((await import('./chat.mjs')).adapterEntry('claude'))).resolve('@anthropic-ai/claude-agent-sdk');

// The SDK runs the user's own Claude Code (deps.mjs agentCli); P9 ships none. sdk: the tests' stand-in, which runs no CLI.
export async function openQuery(sdk) {
  const cli = sdk ? null : await agentCli('claude');
  if (cli?.error) throw new Error('Claude Code ' + cli.error); // one log line per kind (createPoll), never a path
  const { query } = await import(pathToFileURL(sdk ?? await sdkPath()).href);
  // Streaming input that never yields: the process starts and answers control calls, but no turn ever runs.
  return query({ prompt: (async function* () { await new Promise(() => {}); })(), options: {
    settingSources: [], hooks: {}, mcpServers: {}, strictMcpConfig: true, plugins: [], persistSession: false, cwd: os.tmpdir(), env: childEnv(), ...(cli && { pathToClaudeCodeExecutable: cli.path }) } });
}

// The poll both agents' reads share: every minute while someone looks at usage, stopped after 10 minutes with no look.
// `read` answers the agent's windows or throws; `close` ends whatever it keeps open.
export function createPoll({ name, read, close = () => {}, now = Date.now, log = (line) => console.error(line), wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms).unref()) }) {
  let reading = null, looked = 0, running = false, said = '', stopped = false, ended = Promise.resolve(), wake;
  const woken = new Promise((resolve) => { wake = resolve; }); // the stop ends the minute's wait at once
  async function poll() {
    try { reading = { windows: await read(), at: now() }; said = ''; } catch (error) {
      // One line per kind of failure, never the answer; the process is restarted at the next poll.
      if (said !== error.message) log(name + ' usage: ' + (said = error.message) + '; the meters keep their other sources');
      close();
    }
  }
  async function loop() {
    running = true;
    try {
      // stopped: the daemon's stop came while a read was still opening; the finally closes what that read opened.
      for (let idle = 0; idle < IDLE_MS && !stopped; idle = now() - looked) {
        if (idle <= LOOKING_MS) await poll();
        if (!stopped) await Promise.race([wait(POLL_MS), woken]);
      }
    } finally { close(); running = false; }
  }
  return {
    // A /usage request: someone is looking. Returns the last good answer ({ windows, at }) or null.
    look() { looked = now(); if (!running && !stopped) ended = loop(); return reading; },
    // O244: the last good answer with no look, so it starts no read (the usage history's tick).
    peek: () => reading,
    // The daemon's stop: a look during its request drain starts nothing new. Resolves once a read still running has ended
    // and closed what it opened, so the daemon exits after that (its 10 s stop timer bounds the wait).
    close() { stopped = true; wake(); close(); return ended; },
  };
}

export function createClaudeUsage({ open = openQuery, ...rest } = {}) {
  let query = null;
  const close = () => { try { query?.close(); } catch {} query = null; };
  return createPoll({ ...rest, name: 'claude', close, async read() {
    query ??= await open();
    if (typeof query[USAGE_CALL] !== 'function') throw new Error('the bundled SDK has no usage call');
    let timer;
    const answer = await Promise.race([query[USAGE_CALL]({ skipBehaviors: true }), new Promise((_, reject) => { timer = setTimeout(() => reject(new Error('timed out')), TIMEOUT_MS); })]).finally(() => clearTimeout(timer));
    if (!answer?.rate_limits_available || !answer.rate_limits) throw new Error('no plan limits (signed out, or not a Claude plan)');
    return answer.rate_limits;
  } });
}
