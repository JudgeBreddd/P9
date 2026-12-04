// The dependency bot's patch and minor PRs open at night and GitHub merges them once the required checks are green;
// majors, the agent engines and Node keep opening at any time and never merge themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { root } from './helpers.mjs';

const cfg = JSON.parse(await readFile(path.join(root, '.github/renovate.json'), 'utf8'));
const rules = cfg.packageRules;
const automerge = rules.find((r) => r.automerge);

test('GitHub merges a green bot PR at once, at most 3 open and 1 new an hour, security fixes unscheduled', () => {
  assert.equal(cfg.platformAutomerge, true);
  assert.equal(cfg.prConcurrentLimit, 3);
  assert.equal(cfg.prHourlyLimit, 1, 'majors, engines and Node open no faster than before');
  assert.deepEqual(cfg.vulnerabilityAlerts?.schedule, []);
  assert.equal(cfg.timezone, 'America/Chicago');
});

test('only patch and minor, never the engines or Node, merge themselves, and only at night', () => {
  assert.equal(rules.filter((r) => r.automerge).length, 1);
  assert.deepEqual(automerge.matchUpdateTypes, ['minor', 'patch']);
  for (const name of ['@agentclientprotocol/claude-agent-acp', '@agentclientprotocol/codex-acp', '@agentclientprotocol/sdk', 'node'])
    assert.ok(automerge.matchPackageNames.includes('!' + name), name);
  assert.deepEqual(automerge.schedule, ['* 23 * * *', '* 0-4 * * *']);
  assert.equal(automerge.updateNotScheduled, false, 'an open PR is not rebased in the day');
  for (const r of rules.filter((x) => x.matchUpdateTypes?.includes('major') || x.groupName === 'agent engines'))
    assert.equal(r.schedule, undefined, `${r.groupName} opens at any time`);
});

test('editor patch and minor updates come as one PR', () => {
  const editor = rules.find((r) => r.groupName === 'editor');
  assert.deepEqual(editor?.matchUpdateTypes, ['minor', 'patch']);
  assert.deepEqual(editor.matchPackageNames, ['@codingame/**', 'vscode']);
});
