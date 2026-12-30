# Tests that need a real systemd user manager

CI's Linux job has a systemd user manager and runs the 5 `chat.test.mjs` tests below, but not `survive-update.mjs`.
The maintainers' dev space runs both, in a container with a user manager, when you name the files (`all` leaves
`survive-update.mjs` out). They cover P9's process-kill safety: what stops an agent and everything it started, and the
one case (a server update) that keeps it. **Run them before merging any change that touches:**

- `scripts/chat-holder.mjs`, `apps/server/holders.mjs`
- `apps/server/chat.mjs`: `reattach`, `detach`, `connect`'s held branch, `shutdown`, `stopAll`, the startup sweep
- `apps/server/process-tree.mjs`: `launchTree`, `stopScopes`, `endTree`
- `apps/server/update.mjs`, `scripts/update-swap.mjs`
- `apps/server/acp.mjs`: the `_p9/old_answer` notification

## Where

The dev space (maintainers), or a Linux machine where `ls $XDG_RUNTIME_DIR/systemd/private` exists and
`systemctl --user show-environment` works: a normal desktop or server login. The tests start throwaway P9 daemons in
throwaway homes. Their scopes carry their own instance name, so a P9 already running on the machine keeps its chats.
Running them from inside a P9 chat is fine.

## How (about 3 minutes)

```sh
pnpm install --frozen-lockfile        # once per worktree
node test/systemd/survive-update.mjs  # 24 checks; a word as the first argument runs only the checks whose name has it
node --test-name-pattern="Stop ends everything|long poll open stops|Stop and a prompt sent during startup|shutdown during startup recovery|during a slow Stop" test/chat.test.mjs
```

Both must end with `fail 0`. **Never quarantined** (`AGENTS.md` section 9): a red check gets one rerun; red again,
it is fixed on the spot, before the change merges. In `chat.test.mjs`, the 5 named tests must show as passed, not skipped. A skip means the
machine has no user manager: those tests ran nothing.

## What `survive-update.mjs` proves

"What the agent started" is a `setsid` sleeper the stand-in agent leaves behind. The agent being the same process is
proven by `/goal`, which the stand-in keeps only in memory.

| Way P9 goes down | Expected |
|---|---|
| Update (pass written, P9 restarts) | agent, goal and sleeper kept, with no stop at its first idle point; a new turn runs in the same scope; Stop then ends it all |
| Update in the middle of a turn | the chat stays working on the new P9 till its agent ends the turn, and a message for the turn's end waits; the same agent goes on with its goal |
| Update in the middle of a turn, then: the agent ends it while no P9 is there, Stop, the agent dies, or no end ever comes | the turn is over (the last after a time with nothing from the agent), never working for ever |
| Update as a prompt is still on its way to the agent | an update waits for that; if P9 goes down all the same, the turn is told as cut, never as one that ended |
| Update during an open approval | the new P9 asks again; the turn ends with the answer, its last reply before its end |
| Update with a shared (pooled) agent | both chats kept and answering |
| Plain restart, no pass | agent and sleeper stopped |
| Crash (SIGKILL), no pass | stopped |
| Crash during the update window | the next P9 stops it at start (nothing to take back) |
| New P9 never comes back | stopped at the pass deadline |
| New P9 takes agents back, then crashes | stopped at the deadline |
| Stop All (the emergency stop) after an update | stopped |
| `systemctl --user stop` on the scope while P9 is down (the `p9 doctor` line) | stopped |
| Holders off (`P9_NO_HOLDER=1`) | a pass changes nothing; stopped |
| A desktop (not run as a systemd service, so no update ever writes a pass) | no holder process at all; stopped |
| No user manager (a container) | no scope; recorded only, as before this change (row O318) |

Last full run: 2026-12-30, a Linux server with a user manager, 24 of 24, plus the 5 `chat.test.mjs` tests.

## `memory-limit.mjs`: the memory limit against a real kernel

Run it by hand before merging a change to `apps/server/memory-guard.mjs`, `apps/server/memory-limit.mjs` or the caps in
`process-tree.mjs`. It fills several GB, so it refuses to run outside a container with a memory limit of its own (6 GB is
enough) or a CI runner: `node --test test/systemd/memory-limit.mjs`, about 5 minutes. It proves that a new limit reaches the
running slice, that P9 gives memory back to another program by stopping its oldest idle chat, that a runaway command is
named and no idle chat stops for it, that ten working chats all go on, and that at the hard cap the kernel ends a chat's
command and not the daemon. Its `P9_MEASURE` lines are the times. The swap check skips where there is no swap.
