// Made-up Claude Code and Codex session files, as each app writes them, in a home of the test's own.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export function oldHome(home) {
  const DAY = 86_400_000, now = Date.now();
  let turn = 0;
  const stamp = (days) => new Date(now - days * DAY + ++turn * 1000).toISOString();
  const write = (file, lines, days) => { fs.mkdirSync(path.dirname(file), { recursive: true }); fs.writeFileSync(file, lines.map((l) => (typeof l === 'string' ? l : JSON.stringify(l))).join('\n') + '\n'); const at = new Date(now - days * DAY); fs.utimesSync(file, at, at); };
  // says: strings are the user's; { agent }, { edit }, { read }, { run }, { raw: a whole row }.
  const claude = (cwd, says, { days = 5, id = randomUUID(), entrypoint, rows = [], name = id + '.jsonl' } = {}) => {
    const row = (type, content) => ({ type, cwd, timestamp: stamp(days), ...(entrypoint && { entrypoint }), message: { role: type, content } });
    const tool = (tool, input) => row('assistant', [{ type: 'tool_use', name: tool, input }]);
    const file = path.join(home, '.claude', 'projects', cwd.replace(/[^a-zA-Z0-9]/g, '-'), name);
    write(file, [...says.map((s) => (typeof s === 'string' ? row('user', s) : s.agent ? row('assistant', [{ type: 'text', text: s.agent }]) : s.edit ? tool('Edit', { file_path: s.edit })
      : s.read ? tool('Read', { file_path: s.read }) : s.run ? tool('Bash', { command: s.run }) : { ...row('user', ''), ...s.raw })), ...rows], days);
    return { id, file };
  };
  // events: false writes a user's message only as the item that goes to the model.
  const codex = (cwd, says, { days = 5, id = randomUUID(), originator = 'codex_cli_rs', source = 'cli', events = true } = {}) => {
    const row = (type, payload) => ({ type, timestamp: stamp(days), payload }), item = (role, text) => row('response_item', { type: 'message', role, content: [{ type: role === 'user' ? 'input_text' : 'output_text', text }] });
    const file = path.join(home, '.codex', 'sessions', '2026', '01', '02', `rollout-2026-01-02T03-04-05-${id}.jsonl`);
    write(file, [row('session_meta', { id, cwd, originator, source }), item('user', '<environment_context>\n<cwd>x</cwd>\n</environment_context>'),
      ...says.flatMap((s) => (typeof s === 'string' ? [item('user', s), ...(events ? [row('event_msg', { type: 'user_message', message: s })] : [])] : s.agent ? [item('assistant', s.agent)]
        : s.patch ? [row('response_item', { type: 'custom_tool_call', name: 'apply_patch', input: `*** Begin Patch\n*** Update File: ${s.patch}\n@@\n-a\n+b\n*** End Patch` })]
          : [row('response_item', { type: 'function_call', name: 'shell', arguments: JSON.stringify({ command: ['bash', '-lc', s.run] }) })]))], days);
    return { id, file };
  };
  // A folder with these files in it (a name ending in / is a folder).
  const folder = (dir, ...names) => { fs.mkdirSync(dir, { recursive: true }); for (const n of names) n.endsWith('/') ? fs.mkdirSync(path.join(dir, n), { recursive: true }) : fs.writeFileSync(path.join(dir, n), ''); return dir; };
  return { home, claude, codex, folder, now };
}
