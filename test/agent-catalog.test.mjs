// CAT-1: the agent catalog. The server's per-agent tables now read from apps/server/agents.mjs; each must hold the
// values the literal tables held before the switch, and GET /agents serves the catalog without paths or commands.
import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { CATALOG, MODES, TIER, NARROW, START, AUTO, LOGIN, COMMANDS, PASS, SIGNED_OUT, WHY, SIGN_IN } from '../apps/server/agents.mjs';
import { AGENTS, dependencies } from '../apps/server/deps.mjs';
import { adapterEntry } from '../apps/server/chat.mjs';
import { ROUTES } from '../packages/protocol/index.mjs';
import { daemon, http, authenticated } from './helpers.mjs';

// The literal tables on main before CAT-1, plus agy (external CLI over ACP v2 with v1 fallback).
const BEFORE = {
  AGENTS: ['claude', 'codex', 'agy'],
  PASS: { claude: ' --cli', codex: '', agy: '' },
  MODES: { claude: { Auto: 'auto', Manual: 'default', Plan: 'plan', 'Accept edits': 'acceptEdits', 'Bypass permissions': 'bypassPermissions' },
    codex: { 'Read-only': 'read-only', 'Workspace access': 'workspace-write', 'Auto review': 'agent', 'Full access': 'agent-full-access' },
    agy: { Plan: 'plan', Default: 'default', 'Accept edits': 'accept-edits', Auto: 'auto', 'Bypass permissions': 'bypass' } },
  TIER: { claude: { Plan: 0, Manual: 1, 'Accept edits': 2, Auto: 3, 'Bypass permissions': 4 },
    codex: { 'Read-only': 0, 'Workspace access': 2, 'Auto review': 3, 'Full access': 4 },
    agy: { Plan: 0, Default: 1, 'Accept edits': 2, Auto: 3, 'Bypass permissions': 4 } },
  NARROW: { claude: 'plan', codex: 'read-only', agy: 'plan' },
  START: { claude: 'default', codex: 'agent', agy: 'default' },
  AUTO: { claude: 'Auto', codex: 'Auto review', agy: 'Accept edits' },
  LOGIN: { claude: ['--cli', 'auth', 'login', '--claudeai'], codex: ['cli', 'login', '--device-auth'], agy: [] },
  COMMANDS: { claude: { login: 'claude auth login' }, codex: { login: 'codex login' }, agy: { login: 'agy' } },
  SIGNED_OUT: { claude: 'Claude Code is not signed in on this computer. Sign in from Settings → Setup in the desktop app, or open a terminal, run claude and log in. Then start a new chat.',
    codex: 'Codex is not signed in on this computer. Sign in from Settings → Setup in the desktop app, or open a terminal and run codex login. Then start a new chat.',
    agy: 'Antigravity (AGY) is not signed in on this computer. Open a terminal, run agy and sign in with your Google account. Then start a new chat.' },
  WHY: { claude: "Claude Code is Anthropic's agent program, not part of P9. P9 runs it for Claude chats and a terminal; without it, Claude chats cannot start.",
    codex: "Codex is OpenAI's agent program, not part of P9. P9 runs it for Codex chats and a terminal; without it, Codex chats cannot start.",
    agy: "Antigravity (AGY) is Google's agent CLI, not part of P9. P9 runs your installed agy binary over ACP; without it, AGY chats cannot start." },
  SIGN_IN: { claude: ['claudeDir', '.credentials.json'], codex: ['codexHome', 'auth.json'], agy: ['agyDir', 'antigravity-oauth-token'] },
  ADAPTER: { claude: 'claude-agent-acp', codex: 'codex-acp', agy: null },
};

test('CAT-1: every server table read from the catalog holds the value its literal held, for claude, codex and agy', async () => {
  assert.deepEqual(AGENTS, BEFORE.AGENTS);
  assert.deepEqual(CATALOG.map((a) => a.id), BEFORE.AGENTS);
  for (const [name, table] of Object.entries({ PASS, MODES, NARROW, START, AUTO, LOGIN, COMMANDS, SIGNED_OUT, WHY })) assert.deepEqual(table, BEFORE[name], name);
  // Key order too: delegate.mjs lists the modes in TIER's order in a refusal, chat.mjs in MODES's order.
  for (const id of AGENTS) {
    assert.deepEqual(Object.entries(TIER[id]), Object.entries(BEFORE.TIER[id]), 'TIER ' + id);
    assert.deepEqual(Object.keys(MODES[id]), Object.keys(BEFORE.MODES[id]), 'MODES ' + id);
    assert.deepEqual([SIGN_IN[id].dir, SIGN_IN[id].file], BEFORE.SIGN_IN[id], 'SIGN_IN ' + id);
    if (BEFORE.ADAPTER[id]) assert.equal(adapterEntry(id).split(path.sep).join('/').endsWith(`/@agentclientprotocol/${BEFORE.ADAPTER[id]}/dist/index.js`), true, 'adapter ' + id);
    else assert.equal(adapterEntry(id), null, 'external binary adapter ' + id);
  }
  const agents = (await dependencies({ platform: 'darwin', env: {}, home: '/nonexistent' })).filter((d) => AGENTS.includes(d.id));
  assert.deepEqual(agents.map((d) => [d.id, d.why]), AGENTS.map((id) => [id, BEFORE.WHY[id]]));
  assert.equal(Object.isFrozen(CATALOG) && CATALOG.every((a) => Object.isFrozen(a) && Object.isFrozen(a.modes)), true);
});

const WIZARD = {
  claude: ['Claude', 'Claude Code, by Anthropic. Needs a Claude account (Pro, Max or Team) or an API key.', 'A Claude account. After you sign in the browser shows a code: paste it here.', 'browser'],
  codex: ['Codex', 'Codex, by OpenAI. Needs a ChatGPT account (Plus, Pro or Business) or an API key.', 'A ChatGPT account. P9 shows a one-time code to enter on OpenAI\'s sign-in page.', 'device-code'],
  agy: ['AGY', 'Antigravity (AGY), by Google. Uses your installed agy CLI and Google account.', 'Sign in once in a terminal by running agy with your Google account.', 'external'],
};
test('CAT-1: GET /agents through a real daemon serves each agent, its modes and tiers, and no path or command', async (t) => {
  assert.ok(ROUTES.includes('/agents'));
  const instance = await daemon(t);
  const socketPath = instance.credentials.socketPath;
  assert.equal((await http({ socketPath, route: '/agents' })).status, 401);
  const answer = await http({ socketPath, route: '/agents', headers: authenticated(instance.credentials) });
  assert.equal(answer.status, 200);
  const { agents } = JSON.parse(answer.text);
  assert.deepEqual(agents.map((a) => [a.id, a.name]), [['claude', 'Claude Code'], ['codex', 'Codex'], ['agy', 'Antigravity']]);
  for (const a of agents) {
    // AGY offers only its start mode and start-only Bypass until its own session has listed what this computer allows.
    const names = a.id === 'agy' ? ['Default', 'Bypass permissions'] : Object.keys(BEFORE.MODES[a.id]);
    assert.deepEqual(a.modes.map((m) => [m.name, m.tier]), names.map((name) => [name, BEFORE.TIER[a.id][name]]));
    if (a.id === 'agy') assert.equal(a.modes.find((m) => m.name === 'Bypass permissions')?.only, 'unrestricted-before-first');
    assert.deepEqual([a.start, a.auto, a.narrow], { claude: ['Manual', 'Auto', 'Plan'], codex: ['Auto review', 'Auto review', 'Read-only'], agy: ['Default', 'Accept edits', 'Plan'] }[a.id]);
    // r4 1: a new window chat starts in first: the worker's auto, except AGY's, which starts in Default.
    assert.equal(a.first, { claude: 'Auto', codex: 'Auto review', agy: 'Default' }[a.id]);
    // CAT-1e: the setup wizard's name, pick line, sign-in line and sign-in kind, read from here (no list of its own).
    assert.deepEqual([a.short, a.pick, a.account, a.signIn], WIZARD[a.id], 'wizard ' + a.id);
    assert.equal(a.moves, a.id !== 'agy', 'review 670 #7: only a Claude or Codex chat offers Move to a server ' + a.id);
  }
  for (const secret of ['.credentials.json', 'auth.json', 'antigravity-oauth-token', 'login', '--cli', 'claude-agent-acp', 'codex-acp', 'claudeDir', 'codexHome', 'agyDir']) assert.equal(answer.text.includes(secret), false, secret);
});
