// The dependency bot's patch and minor PRs open at night and GitHub merges them once the required checks are green;
// majors, the agent engines and Node keep opening at any time and never merge themselves.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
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

test('the packages below the direct ones come as one PR a week, at night, past the limits, for a person to review', () => {
  const weekly = cfg.lockFileMaintenance;
  assert.equal(weekly?.enabled, true);
  assert.deepEqual(weekly.schedule, ['* 0-3 * * 1']);
  assert.equal(weekly.updateNotScheduled, false, 'not rebuilt in the day');
  assert.deepEqual([weekly.prConcurrentLimit, weekly.prHourlyLimit], [0, 0], 'other open bot PRs do not hold it back');
  for (const from of [cfg, weekly, ...rules.filter((r) => !r.matchUpdateTypes || r.matchUpdateTypes.includes('lockFileMaintenance'))])
    assert.ok(!from.automerge && !from.labels && !from.addLabels, 'it never merges itself, and has no label the bot review is posted for');
  // A preset or an npm block could switch automerge on where the check above does not look.
  assert.deepEqual(cfg.extends, ['config:recommended']);
  assert.equal(cfg.npm, undefined);
});

test('the 3 days hold for every package in Renovate\'s runs, and never stop an install', async () => {
  assert.equal(cfg.minimumReleaseAge, '3 days');
  assert.equal(cfg.minimumReleaseAgePackageManagerSync, true, 'Renovate passes the 3 days to pnpm');
  // docs/rules/ci.md says why.
  assert.doesNotMatch(await readFile(path.join(root, 'pnpm-workspace.yaml'), 'utf8'), /^\s*["']?(minimumReleaseAge|minimumReleaseAgeStrict)["']?\s*:/m);
});

test('editor patch and minor updates come as one PR', () => {
  const editor = rules.find((r) => r.groupName === 'editor');
  assert.deepEqual(editor?.matchUpdateTypes, ['minor', 'patch']);
  assert.deepEqual(editor.matchPackageNames, ['@codingame/**', 'vscode']);
});

test('a workflow names every outside action by its full commit, with the version Renovate reads beside it', async () => {
  // A step on lines of its own, or on one line in braces.
  const step = /(?:^|[{,])[ \t]*(?:-[ \t]+)?["']?uses["']?[ \t]*:[ \t]*(.*)$/gm;
  for (const line of ['- uses: a/b@v7', '    -   uses: a/b@v7', '      uses: a/b@v7', '- "uses" : a/b@v7', '- { uses: a/b@v7 }', '- { name: x, uses: a/b@v7 }']) assert.match([...line.matchAll(step)][0]?.[1] ?? '', /^a\/b@v7/, line);
  const dir = path.join(root, '.github/workflows'), used = [];
  for (const file of await readdir(dir)) {
    for (const [, name] of (await readFile(path.join(dir, file), 'utf8')).matchAll(step)) used.push([file, name]);
  }
  const outside = used.filter(([, name]) => !name.startsWith('./'));
  assert.ok(outside.length > 50, `found ${outside.length}`);
  assert.deepEqual(outside.filter(([, name]) => !/^[\w.-]+\/[\w./-]+@[0-9a-f]{40} # v\d+\.\d+\.\d+$/.test(name)), []);
  // One version of an action everywhere.
  const versions = new Map(outside.map(([, name]) => [name, name.split('@')[0]]));
  assert.equal(versions.size, new Set(versions.values()).size, [...versions.keys()].join('\n'));
  assert.ok(cfg.enabledManagers.includes('github-actions'));
});

test('an update of a GitHub Action never merges itself; an npm patch or minor still does', () => {
  // The rules Renovate applies to an update, in order, a later one winning.
  const applied = (manager, name, type) => Object.assign({}, ...rules.filter((r) => (!r.matchManagers || r.matchManagers.includes(manager)) && (!r.matchUpdateTypes || r.matchUpdateTypes.includes(type))
    && (!r.matchPackageNames || (r.matchPackageNames.every((n) => n.startsWith('!')) ? !r.matchPackageNames.includes('!' + name) : r.matchPackageNames.includes(name)))));
  for (const type of ['minor', 'patch', 'digest', 'pin', 'pinDigest', 'major']) {
    const action = applied('github-actions', 'actions/checkout', type);
    assert.ok(!action.automerge && !action.addLabels, type);
    assert.deepEqual([action.groupName, action.schedule], ['actions', ['* 0-3 * * 1']], type);
  }
  assert.ok(!cfg.automerge && !cfg.labels && !cfg.addLabels);
  assert.equal(cfg.minimumReleaseAge, '3 days');
  for (const type of ['minor', 'patch']) assert.deepEqual([applied('npm', 'hono', type).automerge, applied('npm', 'hono', type).addLabels], [true, ['automerge']], type);
});

test('the bot review is posted for a PR of npm files, never for one that changes a workflow', async () => {
  const yaml = await readFile(path.join(root, '.github/workflows/bot-review.yaml'), 'utf8');
  const step = yaml.slice(yaml.indexOf('        run: |\n') + '        run: |\n'.length).replace(/^ {10}/gm, '');
  const dir = await mkdtemp(path.join(os.tmpdir(), 'bot-review-'));
  try {
    await writeFile(path.join(dir, 'gh'), '#!/bin/bash\ncase "$2" in */events) echo "renovate[bot]" ;; */commits) ;; */files) printf "%s\\n" $FILES ;; */statuses/*) echo POSTED ;; esac\n', { mode: 0o755 });
    const go = (...files) => execFileSync('bash', ['-ec', step], { encoding: 'utf8', env: { ...process.env, PATH: `${dir}:${process.env.PATH}`, REPO: 'o/r', PR: '1', SHA: 'a'.repeat(40), FILES: files.join(' ') } });
    assert.match(go('package.json', 'pnpm-lock.yaml'), /^POSTED$/m);
    for (const files of [['.github/workflows/test.yaml'], ['package.json', '.github/workflows/nightly.yaml'], ['scripts/x.mjs']]) assert.doesNotMatch(go(...files), /POSTED/, files.join());
  } finally { await rm(dir, { recursive: true, force: true }); }
});
