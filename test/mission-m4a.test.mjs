import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { daemon, http, authenticated, root } from './helpers.mjs';
import { TEMPLATES } from '../apps/server/mission-fields.mjs';
import { missionKeys } from '../apps/web/src/mission-files.mjs';

// D10: the Settings rows say "remote", never "server" (server_host has no row since the built-in hub went, 0.1.6).
test('D10: no Mission Control files row says server in its name or tip', { timeout: 5000 }, () => {
  const rows = missionKeys();
  for (const [key, name, , tip] of rows) assert.doesNotMatch(name + ' ' + (tip ?? ''), /server/i, key);
});
import { Client } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/index.js';
import { StdioClientTransport } from '../node_modules/.pnpm/node_modules/@modelcontextprotocol/sdk/dist/esm/client/stdio.js';

// Mission M4 part 1: the shipped templates (threat model rows 71 and 72). describe_mission hands them to an agent as examples.
// Installing one, scratch spaces, Delete, user templates and the build chat were the Mission UI's and went with it.
const fake = path.join(root, 'test/fake-acp-agent.mjs');
// A fresh profile: what Set up's starter writes (server.mjs STARTER_SETTINGS), nothing in it yet.
const FRESH = { primary: 'AGENTS.md', registry: 'mission/registry.json', waiting: 'needs-you' };

async function start(t, settings = FRESH, space) {
  return daemon(t, undefined, false, async ({ directory, workspace }) => {
    await mkdir(path.join(workspace, 'mission'), { recursive: true });
    await mkdir(path.join(workspace, 'needs-you'));
    await writeFile(path.join(workspace, 'AGENTS.md'), '# Workspace\n');
    await writeFile(path.join(workspace, 'mission/registry.json'), '{}\n');
    if (space) await writeFile(path.join(workspace, 'mission/space.json'), JSON.stringify(space, null, 2) + '\n');
    // Settings in their own folder, as installed: the space P9 makes beside them is never in the recovery folder's parent.
    await mkdir(path.join(directory, '.config/p9'), { recursive: true });
    await writeFile(path.join(directory, '.config/p9/settings.json'), JSON.stringify(settings));
    return { args: ['--acp-override', fake, '--settings', path.join(directory, '.config/p9/settings.json')] };
  });
}
const call = (instance, route, method = 'GET', body) => http({ socketPath: instance.credentials.socketPath, route, method, timeout: 30000,
  headers: { ...authenticated(instance.credentials), ...(body === undefined ? {} : { 'content-type': 'application/json' }) }, body: body === undefined ? undefined : JSON.stringify(body) })
  .then((result) => ({ status: result.status, body: result.text ? JSON.parse(result.text) : null }));
async function until(instance, match, after = 0) {
  for (let i = 0; i < 40; i += 1) {
    const { body } = await call(instance, `/chat/events?after=${after}&wait=2000`);
    after = body.cursor;
    const hit = body.events.find(match);
    if (hit) return hit;
  }
  throw new Error('event-timeout');
}
async function agent(t, instance) {
  const { body: { conversation } } = await call(instance, '/chat', 'POST', { provider: 'claude' });
  await call(instance, `/chat/${conversation}/prompt`, 'POST', { text: 'mcp' });
  const hit = await until(instance, (event) => event.conversation === conversation && event.data?.content?.text?.startsWith('mcp:'));
  const [entry] = JSON.parse(hit.data.content.text.slice(4));
  const client = new Client({ name: 'p9-test', version: '1' });
  await client.connect(new StdioClientTransport({ command: entry.command, args: entry.args, env: Object.fromEntries(entry.env.map(({ name, value }) => [name, value])) }));
  t.after(() => client.close());
  const tool = async (name, args = {}) => JSON.parse((await client.callTool({ name, arguments: args })).content[0].text);
  tool.resource = async (uri) => JSON.parse((await client.readResource({ uri })).contents[0].text);
  return tool;
}

test('M4a templates: four shipped files, sections with text and https links only; each validates, and describe_mission hands out all four', { timeout: 90000 }, async (t) => {
  assert.deepEqual(TEMPLATES.map((entry) => entry.name), ['icm', 'obsidian', 'homelab', 'blank']);
  for (const template of TEMPLATES) {
    for (const section of template.space.sections) {
      assert.deepEqual(Object.keys(section).filter((key) => !['id', 'title', 'icon', 'text', 'links', 'widget', 'folders', 'quick_note'].includes(key)), [], template.name + ': only text, links and folders');
      // Obsidian's links open Obsidian on this computer (rows 74, 75); its folders are read-only lists in the vault root (row 73).
      for (const link of section.links ?? []) assert.match(link.url, template.name === 'obsidian' ? /^obsidian:\/\// : /^https:\/\//);
      // Homelab and ICM list by name pattern across the workspace (no fixed folder that a fresh workspace lacks).
      for (const folder of section.folders ?? []) assert.ok(template.name === 'obsidian' ? folder.root === 'vault' : !folder.root && !folder.path && folder.recursive, template.name + ':' + folder.id);
    }
    // No home path, host address or user folder in a shipped template (D10).
    assert.doesNotMatch(JSON.stringify(template), /\/home\/|~\/|\/Users\/|\\\\|\b\d{1,3}(\.\d{1,3}){3}\b|\.local\b|\.lan\b|\.ts\.net\b/, template.name);
  }
  const instance = await start(t);
  const tool = await agent(t, instance);
  for (const template of TEMPLATES) {
    const checked = await tool('validate_space', { text: JSON.stringify(template.space) });
    assert.deepEqual([checked.ok, checked.accepted.sections, checked.invalid], [true, template.space.sections.length, []], template.name);
  }
  assert.equal((await tool('describe_mission')).templates.length, 4);
});
