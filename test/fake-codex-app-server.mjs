// A stand-in for the installed Codex's app server, for the live Codex usage read (main.mjs --codex-usage): started as
// `node <this file> app-server`: P9 runs the installed codex itself. It answers the handshake and the one account call: 12% of the 5 h window and 88%
// of the week (=full: 100% of the week). FAKE_CODEX_USAGE=signed-out answers the call with an error; =hang never answers it. config/read lists two MCP servers of the user's; =signed-out refuses that too.
// While XDG_STATE_HOME (a test daemon's own folder) has a file codex-hold, config/read is not answered, and the folder asked about is written in it.
import { existsSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { createInterface } from 'node:readline';
const mode = process.env.FAKE_CODEX_USAGE || '', now = Math.round(Date.now() / 1000);
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
if (process.argv.slice(2).join(' ') !== 'app-server') process.exit(2);
createInterface({ input: process.stdin }).on('line', async (line) => {
  const message = JSON.parse(line), hold = path.join(process.env.XDG_STATE_HOME ?? os.tmpdir(), 'codex-hold');
  if (message.method === 'config/read' && existsSync(hold)) { writeFileSync(hold, message.params.cwd); while (existsSync(hold)) await new Promise((resolve) => setTimeout(resolve, 20)); }
  if (message.method === 'initialize') send({ id: message.id, result: { userAgent: 'fake' } });
  else if (message.method === 'config/read') send({ id: message.id, ...(mode === 'signed-out' ? { error: { code: -32600, message: 'no' } } : { result: { config: { mcp_servers: { mail: { command: 'mail-mcp' }, 'my.notes': { url: 'http://127.0.0.1:1' } } } } }) });
  else if (message.method === 'account/rateLimits/read' && mode === 'signed-out') send({ id: message.id, error: { code: -32600, message: 'not signed in as someone@example.com' } });
  else if (message.method === 'account/rateLimits/read' && mode !== 'hang') send({ method: 'account/updated', params: {} }), send({ id: message.id, result: { accountId: 'acct', rateLimits: {
    primary: { usedPercent: 12, windowDurationMins: 300, resetsAt: now + 3600 }, secondary: { usedPercent: mode === 'full' ? 100 : 88, windowDurationMins: 10080, resetsAt: now + 2 * 86400 } } } });
});
