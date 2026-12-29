// CAT-1: the agent catalog, one entry per agent P9 can run. The server's per-agent tables are read from here.
// No imports: scripts/deps.mjs (install.sh's check) loads deps.mjs, which reads this, before the daemon's modules are built.
// modes: name -> { value: what the agent is sent, tier: 0 reads only, 1 asks before each action, 2 edits files, 3 acts with
// a reviewer, 4 acts unasked }. start: the mode value a chat starts in; auto: the mode name a sprint worker starts in;
// first (optional, else auto): the mode name a new chat in the window starts in until the user picks one;
// narrow: the no-write mode value (the agent lock's, and a turn answering another chat's question).
// usage: reader, the limits.mjs reader of its plan limits; poll, the daemon's live poll of them (main.mjs POLLS), if any; staleMs, how old a reading may be before it is marked stale (the
// ledger's own 15 min line); pool, the plan the reading counts against; hideSignedOut, the limits are shown as signed out
// (null) when the sign-in file is missing. Claude's is false: on a Mac its sign-in can live in the keychain, not a file.
// apiPrice (optional): its turns get an API-price estimate from usage-turns.mjs PRICES; without it they show no price.
// acp: the ACP version P9 asks the agent for (chat.mjs ACP_ASK says why each is what it is). tellStart: the start mode P9
// sets on a new or resumed session is shown at once; false, it is set quietly and the window's mode comes with the first
// prompt (Claude's, as its adapter's own start was).
// resultCopy (optional): its adapter may send a streamed reply again under the result's uuid (claude-agent-acp's result
// fallback), so chat.mjs also drops a short copy under a uuid (DUP-1); without it only the same-id and 200-character rules apply.
// handOff (optional): its session can be handed to its own remote control (Claude Code Remote Control; chat.mjs handoff).
// bypassAsks (optional): in its tier-4 mode an ask that gives no reason is a tool its own bypass missed, so P9 answers it Yes
// (chat.mjs bypassed). Not Codex: its Full access asks nothing itself, so what still asks there is an MCP server's question.
// ladder (optional): its model families, smallest first; a lead told of a worker's third fix is named only the ones above
// the worker's (delegate.mjs thirdFix, O243). Without it, or on a provider profile, the lead is told only "a larger model".
// env (optional): set in the agent's environment at every chat start (chat.mjs). Claude's turns on the SDK's checklist
// tools, which claude-agent-acp sends as the plan the strip above the composer draws (O311).
// small (optional): the model family a short job P9 does by itself is given; without it, the ladder's first one offered.
// noTools (optional): what starts it with its own tools off: config, Codex's configuration; options, its adapter's session
// options; title, the name its session gets first. Without it the agent gets no job that must have no tools.
// effortDefaultFrom (optional): another agent's saved effort to use when this agent has no saved effort.
// binary: the agent's own program, found on this computer (deps.mjs locate); P9 ships none. cli: env (an agent
// with an adapter), the adapter's environment name that points it at that program; min, the oldest version the adapter
// works with, if any; install and installWindows, the official install command a missing program is named with; update, the
// program's own update command; exeOnly, on Windows only a native .exe will do (claude-agent-acp refuses npm's claude.cmd);
// the Updates popover's newest version comes from npm, the package its releases are published as, or from releases, the
// address its own installer reads one JSON file per system from (its version field).
const STALE = 15 * 60 * 1000;
const entry = (agent) => Object.freeze({ ...agent, ...(agent.cli && { cli: Object.freeze(agent.cli) }), modes: Object.freeze(agent.modes), usage: Object.freeze(agent.usage), env: Object.freeze({ ...agent.env }), ...(agent.ladder && { ladder: Object.freeze(agent.ladder) }) });
// Codex's config with each feature that adds a tool switched off, and its skills. agents and multi_agent_v2: a model's own entry
// can bring sub-agents with multi_agent off. The user's own MCP servers go by name (codex-usage.mjs toolless).
const NO_CODEX_TOOLS = Object.freeze({ web_search: 'disabled', agents: { enabled: false }, tools: { experimental_request_user_input: { enabled: false } }, skills: { include_instructions: false, bundled: { enabled: false } }, features: Object.fromEntries(['shell_tool', 'unified_exec', 'apps', 'plugins', 'remote_plugin', 'browser_use', 'browser_use_external', 'computer_use', 'in_app_browser', 'view_image', 'image_generation', 'multi_agent', 'multi_agent_v2', 'hooks', 'goals', 'tool_suggest', 'sleep_tool'].map((f) => [f, false])) });
// tools: [] is only Claude Code's built-in ones: its MCP servers, plugins and hooks come from the user's settings. Nothing is kept in its history.
const NO_CLAUDE_TOOLS = Object.freeze({ tools: [], strictMcpConfig: true, settingSources: [], persistSession: false });
export const CATALOG = Object.freeze([
  entry({ id: 'claude', name: 'Claude Code', adapter: 'claude-agent-acp', binary: 'claude',
    // min: claude-agent-acp sends a session's MCP servers and settings over stdin, which needs 2.1.327 (its claude-cli.js).
    cli: { env: 'CLAUDE_CODE_EXECUTABLE', npm: '@anthropic-ai/claude-code', min: '2.1.327', exeOnly: true, install: 'curl -fsSL https://claude.ai/install.sh | bash', installWindows: 'irm https://claude.ai/install.ps1 | iex', update: 'claude update' },
    login: { args: ['--cli', 'auth', 'login', '--claudeai'], command: 'claude auth login' },
    signIn: { kind: 'browser', dir: 'claudeDir', file: '.credentials.json' },
    modes: { Auto: { value: 'auto', tier: 3 }, Manual: { value: 'default', tier: 1 }, Plan: { value: 'plan', tier: 0 },
      'Accept edits': { value: 'acceptEdits', tier: 2 }, 'Bypass permissions': { value: 'bypassPermissions', tier: 4 } },
    acp: 1, tellStart: false, handOff: true, resultCopy: true, bypassAsks: true, taskMarks: true, goals: true, subagentFiles: true, recordsPrompt: true, hourCache: true, env: { CLAUDE_CODE_ENABLE_TODO_TOOLS: '1', CLAUDE_AGENT_ACP_IDLE_COMPACT_DELAY_MS: '2147483647' }, ladder: ['haiku', 'sonnet', 'opus', 'fable'], noTools: { options: NO_CLAUDE_TOOLS },
    // fallback: on a model that cannot run Auto, claude-agent-acp runs Accept edits instead, and says so.
    fallback: Object.freeze({ auto: 'acceptEdits' }),
    // refused: Auto can be turned off in Claude's own settings, and is then refused; a chat saved in it resumes in Manual.
    refused: Object.freeze({ auto: 'default' }),
    start: 'default', auto: 'Auto', narrow: 'plan', models: 'session', usage: { reader: 'claude-json', poll: 'claude-sdk', staleMs: STALE, pool: 'claude', hideSignedOut: false, apiPrice: true },
    signedOut: 'Claude Code is not signed in on this computer. Sign in from Settings → Setup in the desktop app, or open a terminal, run claude and log in. Then start a new chat.',
    why: "Claude Code is Anthropic's agent program, not part of P9. P9 runs it for Claude chats and a terminal; without it, Claude chats cannot start.",
    short: 'Claude', pick: 'Claude Code, by Anthropic. Needs a Claude account (Pro, Max or Team) or an API key.', account: 'A Claude account. After you sign in the browser shows a code: paste it here.' }),
  entry({ id: 'codex', name: 'Codex', adapter: 'codex-acp', binary: 'codex',
    // min: the @openai/codex range codex-acp declares (^0.180.0).
    cli: { env: 'CODEX_PATH', npm: '@openai/codex', min: '0.180.0', install: 'curl -fsSL https://chatgpt.com/codex/install.sh | sh', installWindows: 'powershell -ExecutionPolicy ByPass -c "irm https://chatgpt.com/codex/install.ps1 | iex"', update: 'codex update' },
    login: { args: ['cli', 'login', '--device-auth'], command: 'codex login' },
    signIn: { kind: 'device-code', flag: '--device-auth', dir: 'codexHome', file: 'auth.json' },
    modes: { 'Read-only': { value: 'read-only', tier: 0 }, 'Workspace access': { value: 'workspace-write', tier: 2 },
      'Auto review': { value: 'agent', tier: 3 }, 'Full access': { value: 'agent-full-access', tier: 4 } },
    acp: 2, tellStart: true, taskMarks: true, shared: true, guessAsk: true, small: 'luna', noTools: { config: NO_CODEX_TOOLS, title: 'P9' }, // its background terminals come with each state (acp-v2.mjs); one process holds every chat's session
    start: 'agent', auto: 'Auto review', narrow: 'read-only', models: 'session', usage: { reader: 'codex-files', poll: 'codex-app', staleMs: STALE, pool: 'codex', hideSignedOut: true },
    signedOut: 'Codex is not signed in on this computer. Sign in from Settings → Setup in the desktop app, or open a terminal and run codex login. Then start a new chat.',
    why: "Codex is OpenAI's agent program, not part of P9. P9 runs it for Codex chats and a terminal; without it, Codex chats cannot start.",
    short: 'Codex', pick: 'Codex, by OpenAI. Needs a ChatGPT account (Plus, Pro or Business) or an API key.', account: 'A ChatGPT account. P9 shows a one-time code to enter on OpenAI\'s sign-in page.' }),
  entry({ id: 'agy', name: 'Antigravity', effortDefaultFrom: 'claude', adapter: null, binary: 'agy', acpArgs: ['acp'],
    cli: { releases: 'https://antigravity-cli-auto-updater-974169037036.us-central1.run.app/manifests', install: 'curl -fsSL https://antigravity.google/cli/install.sh | bash', installWindows: 'irm https://antigravity.google/cli/install.ps1 | iex', update: 'agy update' },
    login: { args: [], command: 'agy' },
    signIn: { kind: 'external', dir: 'agyDir', file: 'antigravity-oauth-token' },
    modes: { Plan: { value: 'plan', tier: 0 }, Default: { value: 'default', tier: 1 },
      'Accept edits': { value: 'accept-edits', tier: 2 }, Auto: { value: 'auto', tier: 3 } },
    // agy 1.5 refuses auto where its OS terminal sandbox is not rolled out ("Auto mode is not available"), so a sprint worker starts in Accept edits.
    // modesFrom (review 670 #6): the window offers only the modes agy's own session lists on this computer (chat.mjs offeredModes).
    // unproven: agy 1.6.4 names the mode it was set to; whether every version P9 may meet does is not known, so one that names none still starts.
    // forkSteps: it sends no fork point, but numbers a reply's steps (messageId step-<n>) and from this version forks at one; before it, only whole sessions.
    unproven: true, forkSteps: '1.5.28', modesFrom: 'session', acp: 2, tellStart: true, ladder: ['hydrogen', 'carbon', 'neon'],
    // first (r4 1): a new chat in the window starts in Default, not the sprint worker's Accept edits; the user picks any other.
    start: 'default', auto: 'Accept edits', first: 'Default', narrow: 'plan', models: 'session', usage: { reader: 'agy-live', poll: 'agy-cli', staleMs: STALE, pool: 'agy', hideSignedOut: true },
    signedOut: 'Antigravity (AGY) is not signed in on this computer. Open a terminal, run agy and sign in with your Google account. Then start a new chat.',
    why: "Antigravity (AGY) is Google's agent CLI, not part of P9. P9 runs your installed agy binary over ACP; without it, AGY chats cannot start.",
    short: 'AGY', pick: 'Antigravity (AGY), by Google. Uses your installed agy CLI and Google account.', account: 'Sign in once in a terminal by running agy with your Google account.' }),
]);

const each = (pick) => Object.freeze(Object.fromEntries(CATALOG.map((a) => [a.id, pick(a)])));
// An id is a-z 0-9 - only: the desktop puts it in HTML attributes and drops any other.
export const AGENT_IDS = Object.freeze(CATALOG.map((a) => a.id));
// The agent a provider profile (Settings > Profiles: a model and key of its own) runs on.
export const PROFILE_AGENT = 'claude';
// What an agent's own session, and its share of a chat's usage, is kept under: a profile's model is an agent of its own.
export const agentKey = (provider, profile) => (profile ? `profile:${profile.id}/${profile.model}` : provider);
// The tables the server reads, keyed by agent id.
export const MODES = each((a) => Object.freeze(Object.fromEntries(Object.entries(a.modes).map(([name, m]) => [name, m.value]))));
export const TIER = each((a) => Object.freeze(Object.fromEntries(Object.entries(a.modes).sort((x, y) => x[1].tier - y[1].tier).map(([name, m]) => [name, m.tier]))));
export const NARROW = each((a) => a.narrow);
export const START = each((a) => a.start);
// The narrower mode an agent is known to run for one it cannot (by mode value); any other different answer is a refusal.
export const FALLBACK = each((a) => a.fallback ?? {});
// The mode a resume goes on in when the agent refuses the saved one: the start mode it is in already, never a wider one.
export const REFUSED = each((a) => a.refused ?? {});
// The agents not proven to name the mode they were set to. A start stops when a proven one names none (Claude's and Codex's
// adapters answer every set with all their settings); for one here, that would stop every chat on a guess, so the mode asked
// for is taken as set, its no-write mode excepted. Another mode named stops the start for all. Proven: drop the flag.
export const UNPROVEN = each((a) => a.unproven === true);
// The first version that forks its session at a step of a reply, for an agent that gives no fork point of its own (chat.mjs forkPoint).
export const FORK_STEPS = each((a) => a.forkSteps ?? null);
export const AUTO = each((a) => a.auto);
// The front chat's name (CAPCOM-PLAN phase 8), the one place it is written: every prompt, tool text, refusal and the
// /front route that says it reads this, and the window shows what /front answers.
export const FRONT_NAME = 'Capcom';
// The provider rule, in the front chat's prompt and on every back-lane event (an agent that takes no system prompt, or one
// that compacted, still has it in front of it).
export const PROVIDER_RULE = FRONT_NAME + ' provider rule: name each worker\'s provider by its work left (plan_usage workLeft; by % left only where a size is not known) and the task\'s size. Plans differ in size, so a lower % left can hold more work. A quick task can run on a plan with little left; a long one needs much more. Any signed-in provider may be named; one signed out or at 0% left is refused. send_chat with provider moves a worker you started to another provider and carries its chat over.';
export const GOALS = each((a) => a.goals === true); // keeps a /goal until it finds it met (the front chat's workers, delegate.mjs)
export const HOUR_CACHE = each((a) => a.hourCache === true); // its prompt cache lasts an hour, restarted by each read (keep-warm.mjs)
export const SMALL = each((a) => (a.small ? [a.small] : a.ladder ?? []));
export const NO_TOOLS = each((a) => a.noTools ?? null);
export const API_PRICED = each((a) => a.usage.apiPrice === true);
export const LOGIN = each((a) => Object.freeze([...a.login.args]));
export const COMMANDS = each((a) => Object.freeze({ login: a.login.command }));
export const SIGNED_OUT = each((a) => a.signedOut);
export const WHY = each((a) => a.why);
export const SHORT = each((a) => a.short); // the name a title or an approval uses (Claude, Codex, AGY)
export const NAME = each((a) => a.name); // the product's full name (Claude Code, Codex), for the install and update messages
export const ADAPTER = each((a) => a.adapter);
export const BINARY = each((a) => a.binary ?? null);
export const CLI = each((a) => a.cli ? Object.freeze({ ...a.cli }) : null);
export const ACP_ARGS = each((a) => Object.freeze([...(a.acpArgs ?? [])]));
export const SIGN_IN = each((a) => a.signIn);
// CAT-1b: 'browser', the CLI opens a page and the paste box takes a code; 'device-code', it prints a page and a one-time
// code, listens on no port, and so works when the daemon runs on another computer.
export const SIGN_IN_KIND = each((a) => a.signIn.kind);
// flag: a device-code agent's login argument; a CLI too old for it names the flag when it refuses it (unsupported).
export const SIGN_IN_FLAG = each((a) => a.signIn.flag ?? null);
export const ACP = each((a) => a.acp);
export const EFFORT_DEFAULT_FROM = each((a) => a.effortDefaultFrom);
export const TELL_START = each((a) => a.tellStart);
export const RESULT_COPY = each((a) => a.resultCopy === true);
export const BYPASS_ASKS = each((a) => a.bypassAsks === true);
// #646: the agent marks its background tasks so P9 sees them (chat.mjs marked); only these chats are stopped when idle.
export const TASK_MARKS = each((a) => a.taskMarks === true);
// Its subagents are not tasks P9 sees; each writes its own transcript, which says whether it is still at work (idle-stop.mjs).
export const SUBAGENT_FILES = each((a) => a.subagentFiles === true);
// Agents that record a session's system prompt at its first turn and send that record on every resume, whatever a later start passes.
export const RECORDS_PROMPT = each((a) => a.recordsPrompt === true);
export const ENV = each((a) => a.env);
// One adapter process holds every chat of this agent (chat.mjs pools): its sessions are told apart by sessionId.
export const SHARED = each((a) => a.shared === true);
// It guesses the user's next message only for a client that asks at `initialize`, with one more model call a turn, so it
// has a switch of its own, off until the user turns it on (chat.mjs nextMessage, hello).
export const GUESS_ASK = each((a) => a.guessAsk === true);
// Whether an agent offers a mode value on this computer. offered: { agent: [mode value] } from the agent's last session
// (chat.mjs offeredModes). An agent whose modes come from its session (modesFrom) offers only those; null until one listed them.
export const offersMode = (agent, value, offered = {}) => {
  const a = CATALOG.find((x) => x.id === agent);
  return a?.modesFrom !== 'session' ? true : offered[agent] ? offered[agent].includes(value) : null;
};
// The tier of a mode an agent may be put in on this computer, undefined for one it may not. While the list it offers is
// unknown, only modes up to its own worker mode (auto), which it offers.
export const modeTier = (agent, mode, offered) => {
  const tier = TIER[agent]?.[mode], has = offersMode(agent, MODES[agent]?.[mode], offered);
  return has === false || has === null && !(tier <= TIER[agent]?.[AUTO[agent]]) ? undefined : tier;
};
export const modesIn = (agent, offered) => Object.keys(TIER[agent]).filter((m) => modeTier(agent, m, offered) !== undefined);
// The widest mode of an agent at or under a tier.
export const modeUnder = (agent, tier, offered) => modesIn(agent, offered).filter((m) => TIER[agent][m] <= tier).sort((a, b) => TIER[agent][b] - TIER[agent][a])[0];
// GET /agents: what a window may know about each agent. No paths, no commands, no adapter package. CAT-1e: short, pick and
// account are the setup wizard's name and lines for it; signIn is its sign-in kind (SIGN_IN_KIND).
// While that list is unknown the window offers only the start mode.
export const publicAgents = (offered = {}) => ({ agents: CATALOG.map((a) => ({ id: a.id, name: a.name,
  modes: Object.entries(a.modes).filter(([, m]) => offersMode(a.id, m.value, offered) ?? m.value === a.start).map(([name, m]) => ({ name, tier: m.tier })), start: Object.keys(a.modes).find((k) => a.modes[k].value === a.start),
  auto: a.auto, first: a.first ?? a.auto, narrow: Object.keys(a.modes).find((k) => a.modes[k].value === a.narrow), models: a.models, usage: a.usage.reader, short: a.short, pick: a.pick, account: a.account, signIn: a.signIn.kind,
  ...(a.effortDefaultFrom && { effortDefaultFrom: a.effortDefaultFrom }),
  moves: a.adapter !== null, handOff: !!a.handOff })) }); // review 670 #7: a chat moves to a server only as a Claude or Codex transcript (move.mjs)
