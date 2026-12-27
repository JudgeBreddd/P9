// Live Codex plan use (5 h and 7 d), so the meters are right when the same Codex account is used on another computer:
// the session files limits.mjs reads only know what this computer's own Codex turns saw. Each poll starts the user's own
// Codex's app server (deps.mjs agentCli; P9 ships none), asks the one account call below,
// and ends the process. No thread is started and nothing is sent to a model. The poll's timing is claude-usage.mjs's.
// Any failure leaves the session files as the source.
import { spawn } from 'node:child_process';
import os from 'node:os';
import { agentCli } from './deps.mjs';
import { childEnv } from './child-env.mjs';
import { createPoll, TIMEOUT_MS } from './claude-usage.mjs';

export const READ_CALL = 'account/rateLimits/read';

// One read: { primary, secondary } as Codex answers them ({ usedPercent, windowDurationMins, resetsAt in seconds }).
// program: Codex's path; a .mjs or .js file runs with node (the tests' stand-in).
export const readOnce = (program, timeout) => askOnce(program, { method: READ_CALL }, ({ rateLimits: limits }) => limits && typeof limits === 'object' && { primary: limits.primary, secondary: limits.secondary },
  'no plan limits (signed out, or not a ChatGPT plan)', timeout);

// The environment that starts Codex in folder cwd with no tools: config (agents.mjs noTools), and each MCP server it would
// load there off by name, as Codex has no switch for all of them. Throws when Codex does not list them.
export async function toolless(program, config, cwd) {
  const servers = await askOnce(program, { method: 'config/read', params: { cwd, includeLayers: false } }, ({ config: now }) => now && typeof now === 'object' && Object.keys(now.mcp_servers ?? {}), 'no config');
  return { CODEX_CONFIG: JSON.stringify({ ...config, mcp_servers: Object.fromEntries(servers.map((name) => [name, { enabled: false }])) }) };
}

// One call to a Codex app server started for it: what pick takes from the answer, or an error saying none.
async function askOnce(program, call, pick, none, timeout = TIMEOUT_MS) {
  if (!program) {
    const cli = await agentCli('codex');
    if (cli.error) throw new Error('Codex ' + cli.error); // one log line per kind (createPoll), never a path
    program = cli.path;
  }
  // A .cmd (npm's shim on Windows) runs only through cmd.exe.
  const shell = process.platform === 'win32' && /\.cmd$/i.test(program);
  const argv = /\.m?js$/.test(program) ? [process.execPath, program, 'app-server'] : [shell ? `"${program}"` : program, 'app-server'];
  return new Promise((resolve, reject) => {
    const child = spawn(argv[0], argv.slice(1), { cwd: os.tmpdir(), env: childEnv(), stdio: ['pipe', 'pipe', 'ignore'], windowsHide: true, shell });
    const send = (message) => child.stdin.write(JSON.stringify(message) + '\n');
    const end = (error, value) => { clearTimeout(timer); child.kill(); error ? reject(error) : resolve(value); };
    const timer = setTimeout(() => end(new Error('timed out')), timeout);
    let text = '';
    child.on('error', () => end(new Error('Codex did not start')));
    child.on('exit', () => end(new Error('Codex ended before it answered')));
    child.stdin.on('error', () => {}); // a process that has already gone: its exit says so
    child.stdout.setEncoding('utf8').on('data', (chunk) => {
      text += chunk;
      if (text.length > 1048576) return end(new Error('answer too long'));
      for (let at; (at = text.indexOf('\n')) >= 0; text = text.slice(at + 1)) {
        let message;
        try { message = JSON.parse(text.slice(0, at)); } catch { continue; }
        if (message?.id === 1 && message.result) { send({ method: 'initialized' }); send({ id: 2, ...call }); }
        else if (message?.id === 1 || message?.id === 2) {
          const value = message.result && pick(message.result);
          // Never the error's own text: it can name the account.
          return value ? end(null, value) : end(new Error(none));
        }
      }
    });
    send({ id: 1, method: 'initialize', params: { clientInfo: { name: 'p9', version: '1' } } });
  });
}

export const createCodexUsage = ({ read = readOnce, ...rest } = {}) => createPoll({ ...rest, name: 'codex', read });
