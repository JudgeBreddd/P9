// Turns a raw recording (acp-record.mjs) into test/fixtures/acp/<provider>.json: drops _auth/* and auth/* account notices,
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
    .map(({ dir, line }) => ({ dir, msg: JSON.parse(clean(line)) }))
    .filter(({ msg }) => !/^_?auth\//.test(msg.method ?? '')); // v2 has auth/status_update too
  // A reply streams a path split over its chunks, where the per-line clean above cannot see it: a run of reply chunks
  // whose joined text still holds one becomes one chunk, cleaned. ponytail: the turn's streaming shape is lost only there.
  for (let i = 0; i < lines.length; i += 1) {
    const chunk = (l) => l?.msg.params?.update?.sessionUpdate === 'agent_message_chunk';
    if (!chunk(lines[i])) continue;
    let j = i; while (chunk(lines[j + 1])) j += 1;
    const text = lines.slice(i, j + 1).map((l) => l.msg.params.update.content.text ?? '').join('');
    if (clean(text) !== text) { lines[i].msg.params.update.content.text = clean(text); lines.splice(i + 1, j - i); }
  }
  // The command list carries the user's own skills; one placeholder keeps the message shape.
  for (const { msg } of lines) if (msg.params?.update?.sessionUpdate === 'available_commands_update') msg.params.update.availableCommands = [{ name: 'example', description: 'Placeholder for the recorded command list', input: null }];
  fixture = { provider, package: '@agentclientprotocol/' + pkg, version, lines };
}
fixture.lines = fixture.lines.map(({ dir, msg }) => ({ dir, msg: scrub(msg) }));
mkdirSync(new URL('./fixtures/acp/', import.meta.url), { recursive: true });
writeFileSync(target, JSON.stringify(fixture, null, 1) + '\n');
console.log(provider, fixture.version, fixture.lines.length, 'lines');
