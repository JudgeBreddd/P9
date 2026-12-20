// Turns a raw recording (acp-record.mjs) into test/fixtures/acp/<provider>.json: drops _auth/*, auth/* and quota/* account
// notices (sign-in, plan usage, credit balance), the cf-ray header in command output (it names the nearest Cloudflare edge),
// replaces the available-command list, replaces the scratch workspace with /workspace and the repo with /p9, its folder with /scratch, the home directory with ~,
// redacts email addresses, and drops account metadata (_meta: rate limits and models, cost, usage) and plugin-provided
// agent options (values with a colon), which carry Builder's own plugins.
// Usage: node test/acp-sanitize.mjs <provider> <raw.jsonl> <scratch workspace dir>
//        node test/acp-sanitize.mjs <provider> --fixture   (re-scrub the committed fixture)
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const [provider, raw, scratch] = process.argv.slice(2);
const pkg = provider === 'claude' ? 'claude-agent-acp' : 'codex-acp';
const target = new URL(`./fixtures/acp/${provider}.json`, import.meta.url);
const DROP = new Set(['_meta', 'cost', 'usage', 'model_usage']);
// The relay's command is the node P9 runs on, a full path on the recording machine: kept as plain "node".
const command = (key, item) => key === 'command' && typeof item === 'string' && /[\\/]node(\.exe)?$/.test(item) ? 'node' : item;
function scrub(value) {
  if (Array.isArray(value)) return value.filter((item) => !(typeof item?.value === 'string' && item.value.includes(':'))).map(scrub);
  if (!value || typeof value !== 'object') return value;
  // The command list carries the user's own skills, in an update on v1 and in the session reply too on v2: one placeholder keeps the shape.
  return Object.fromEntries(Object.entries(value).filter(([key]) => !DROP.has(key)).map(([key, item]) => [key, key === 'availableCommands' && Array.isArray(item)
    ? [{ name: 'example', description: 'Placeholder for the recorded command list', input: null }] : scrub(command(key, item))]));
}
let fixture;
if (raw === '--fixture') {
  fixture = JSON.parse(readFileSync(target, 'utf8'));
} else {
  const version = JSON.parse(readFileSync(new URL(`../node_modules/@agentclientprotocol/${pkg}/package.json`, import.meta.url), 'utf8')).version;
  // The P9 checkout the relay ran from (any path ending in apps/server/) and the scratch daemon's folder name this
  // computer's layout: both go too.
  const clean = (text) => text.split(scratch).join('/workspace').split(path.dirname(scratch)).join('/scratch')
    .replace(/[^"\s]*\/(apps\/server\/)/g, '/p9/$1').split(os.homedir()).join('~')
    .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, 'user@example.invalid');
  const lines = readFileSync(raw, 'utf8').trim().split('\n').map((l) => JSON.parse(l))
    .map(({ dir, line }) => ({ dir, msg: JSON.parse(clean(line)) }));
  // A reply streams a path split over its chunks, where the per-line clean above cannot see it: in a run of text chunks
  // of one message whose joined text still holds one, the cleaned text is cut back at the chunks' old lengths, so the
  // run keeps its chunk count (the last chunk takes what is left).
  const text = (l) => { const u = l?.msg.params?.update; return u?.sessionUpdate === 'agent_message_chunk' && u.content?.type === 'text' ? u : null; };
  for (let i = 0; i < lines.length; i += 1) {
    if (!text(lines[i])) continue;
    let j = i; while (text(lines[j + 1]) && text(lines[j + 1]).messageId === text(lines[i]).messageId) j += 1;
    const run = lines.slice(i, j + 1).map(text), joined = run.map((u) => u.content.text).join('');
    let rest = clean(joined);
    if (rest !== joined) run.forEach((u, k) => { const n = k === run.length - 1 ? rest.length : u.content.text.length; u.content.text = rest.slice(0, n); rest = rest.slice(n); });
    i = j;
  }
  // The command list carries the user's own skills; one placeholder keeps the message shape.
  for (const { msg } of lines) if (msg.params?.update?.sessionUpdate === 'available_commands_update') msg.params.update.availableCommands = [{ name: 'example', description: 'Placeholder for the recorded command list', input: null }];
  fixture = { provider, package: '@agentclientprotocol/' + pkg, version, lines };
}
// Command output is base64: its cf-ray line goes after decoding. Here, so --fixture re-scrubs the committed files too.
const noRay = (data) => Buffer.from(Buffer.from(data, 'base64').toString('utf8').replace(/^cf-ray:[^\n]*\n/gim, ''), 'utf8').toString('base64');
fixture.lines = fixture.lines.filter(({ msg }) => !/^_?(auth|quota)\//.test(msg.method ?? '')).map(({ dir, msg }) => {
  const u = msg.params?.update;
  if (u?.sessionUpdate === 'terminal_output_chunk' && typeof u.data === 'string') u.data = noRay(u.data);
  return { dir, msg: scrub(msg) };
});
mkdirSync(new URL('./fixtures/acp/', import.meta.url), { recursive: true });
writeFileSync(target, JSON.stringify(fixture, null, 1) + '\n');
console.log(provider, fixture.version, fixture.lines.length, 'lines');
