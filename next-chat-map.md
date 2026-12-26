# `/next` Chat Component Map

Maps every visual element of the v4 Chat design (`docs/redesign-v4/01-chat-focus.png`, `DESIGN-SPEC.md`), owner Round 2–4 adjustments, and every Chat Focus feature in `apps/web/src/pages/index.astro`, `apps/web/src/shell.html`, and `apps/web/src/chat-view.mjs` to its library part.

All UI controls live in `apps/web/src/components/ui/` and are installed from DUWOP (`@duwop/<name>`) and pinned by sha256 in `duwop-source.json`. No raw `<button>`, `<dialog>`, `<input>`, `<select>`, `<textarea>`, or hand-rolled menu/popover/tooltip appears in `apps/web/src/next/` or `apps/web/src/pages/next.astro`.

## Drift check exceptions

None. `scripts/check-next-drift.mjs` runs with zero allow-list exceptions.

## 1. Top bar (48px borderless shell header)

| Element | Source (`index.astro` / `shell.html` / `chat-view.mjs`) | Library part | Location / Status |
|---|---|---|---|
| Brand mark + `Event Horizon` | `#brandBtn` (`shell.html`) | Brand mark + title | `next/NextApp.tsx` |
| Segmented `Chat \| Dev \| Mission` switcher | `#rChat`, `#rDev`, `#rMission` (`shell.html`) | `FocusSwitcher` (composed from `ToggleGroup`) | `components/ui/focus-switcher.tsx` (P9 composed, pinned) |
| Chat search input (filters chats and projects from 64rem; keyboard search deferred to Part 2) | `#rCmd`, `#stripSearch`, `#navQ` (`shell.html`) | `Input` (replaces redundant sidebar filter input) | `components/ui/input.tsx` |
| Compact server / machine picker (`home-server` / `Local`) | `#serverBadge`, `#serverPop` (`shell.html`) | **Removed** from the top bar (round 6). The Workspace card shows the machine as a label with its status; the `ServerPicker` dropdown (composed from `DropdownMenu`, `Button`) is kept unused until machine switching wires in Part 2 | `components/ui/server-picker.tsx` (P9 composed, pinned) |
| Quiet right-panel toggle icon group (Files, Artifacts, Tasks, Workspace, Macros) | `#files`, `openChatFiles`, `openArtifact` (`chat-view.mjs`) | Grouped `Button` (`ghost`/`secondary`, `icon-xs`) | `components/ui/button.tsx` |
| Active sessions count (`2 active` pill) | `#agentInd`, `#rBots` (`shell.html`) | **Replaced** by the **Working** group count at the top of the sidebar | `components/ui/sidebar-nav.tsx` |
| Settings button | `#setBtn` (`shell.html`) | **Moved** from top bar into compact sidebar icon footer | `components/ui/sidebar-nav.tsx` (`SidebarFooter`) |

## 2. Left sidebar (drag-resizable on desktop, slide-over drawer `< 48rem`)

| Element | Source (`index.astro` / `shell.html` / `chat-view.mjs`) | Library part | Location / Status |
|---|---|---|---|
| Resizable sidebar container + drag handle | `#nav`, `#collapse` (`shell.html`) | `ResizablePanelGroup`, `ResizablePanel`, `ResizableHandle` | `components/ui/resizable.tsx` (shadcn `base-nova` via CLI, pinned) |
| Primary `+ New chat` CTA | `#newBtn`, `newSession` (`chat-view.mjs`) | `Button` (`default`) | `components/ui/button.tsx` |
| Project switcher (`Add project`, `All projects`, each project) | Expandable project tree (`#navList`) | `ProjectSwitcher` (composed from `Popover`, `Command`, `Button`) — **replaces** the expand/collapse project tree; a button beside each project opens its page | `components/ui/project-switcher.tsx` (P9 composed, pinned) |
| Thread filter input (`Filter threads...`) | `#navQ` (`shell.html`) | **Removed** (covered by top-center search input) | — |
| Active pinned thread card (`ACTIVE`) | `renderTabs`, `focus` (`chat-view.mjs`) | **Removed** (current chat gets soft selected fill directly in its card) | `components/ui/sidebar-nav.tsx` |
| State-grouped two-line chat cards (**Working** count, collapsible **Settled** count with first 10 + `Show N more`, collapsible **Archived**) | `#navList`, `#navArch`, `Recent` (`shell.html`) | `SidebarNav` (composed from `Collapsible`, `Button`, hover-reveal pill scrollbar, bottom gradient fade) — **replaces** Projects tree, Recent section, and `2 active` pill | `components/ui/sidebar-nav.tsx` (P9 composed, pinned) |
| Compact single-row icon footer (`Usage` with three-bar icon, `Terminal`, `Split view`, `Settings`, tooltips); each opens a placeholder page until Part 2 | `#rUsage`, `#setBtn` (`shell.html`) | `SidebarFooter` (composed from `Tooltip`, `Button`) — replaces two-column text footer | `components/ui/sidebar-nav.tsx` |
| Library: every project, schedule, macro and skill, a tab each, with one search and one project filter; a project's page shows its own schedules and macros in the same rows | None (the old UI had no such page) | **New** page, loaded when opened; its rows open P9's own macro, job, schedule and skill forms | `next/library.tsx`, `next/library-rows.tsx` |
| `Anymouse · Guard on` status/action | `#amBtn` (`shell.html`) | **Moved to Settings** (wired in Part 2) | Deferred to Settings |

## 3. Center reading column (Chat Focus, pure `#000` void)

| Element | Source (`chat-view.mjs`) | Library part | Location / Status |
|---|---|---|---|
| Breadcrumb (`Project / Thread`) + `Resume` (only when stopped) | `pane`, `chatFolder`, `stopChat` | Layout header + `Button` (`default`, `xs`) aligned with reading column | `next/NextApp.tsx`, `components/ui/button.tsx` |
| `Stopped` status chip | `stopChat`, `busy` | **Removed** from breadcrumb row | — |
| `Hide steps` toggle | `hideSteps` (`chat-view.mjs`) | **Moved to Settings** (wired in Part 2) | Deferred to Settings |
| Steady 760px reading column (anchored to the viewport centre: a sidebar drag never moves it until the free space is too small; right edge pulls in only while a floating right panel overlaps it; width animates only on panel open/close, never during a drag) | `pane`, `reply`, `mdReply` | Shared CSS utilities (`.next-scroll`, `.next-gutter-stable`, `.next-fade-edge-t`, `.next-fade-edge-b`, `.next-col`) + `ResizeObserver` writing geometry straight to the DOM in the same frame | `styles/next.css`, `next/NextApp.tsx` |
| User message bubble with timestamp + attachment tags | `pane`, `sentImgs`, `quoteSent` | Surface container + `Tag` | `components/ui/tag.tsx` (Solid Glass) |
| Borderless inline tool steps + expandable diff/output | `event` tool calls, `lineDiff` | `StepGroup`, `DiffView` | `components/ui/tool-steps.tsx`, `components/ui/diff-view.tsx` (Solid Glass) |
| Pending approval / decision card | `ask`, `answered` | `AskCard` | `components/ui/ask-card.tsx` (Solid Glass) |
| Collapsible Goal / Plan bar above composer | `openPlan`, goal line | `GoalBar` (composed from `Button`) | `components/ui/goal-bar.tsx` (P9 composed, pinned) |
| Taller floating Composer dock; while running, send becomes a round red stop button | `composer.mjs`, `pickImages`, `sendText`, `interrupt` | `Composer` (model chip in its `trailing` slot, border while focused), `Tag` + `.next-composer-tall` / running red stop rule | `components/ui/composer.tsx`, `styles/next.css` |
| Single Model & Reasoning chip + popover (agent icon rail, searchable models with stars & `Ctrl+1..9` + `Show more`, 5-level reasoning column, `Standard`/`Fast` speed toggle, permissions segmented control (the agent's live modes, an icon per tier) + description) | Four footer pickers (`Agent`, `Model`, `Effort`, `Mode` via `ComposerPick`) | `ModelMenu` (composed from `Popover`, `Command`, `ToggleGroup`, `Collapsible`, `Button`) — **replaces** all four footer pickers | `components/ui/model-menu.tsx` (P9 composed, pinned) |
| Composer bottom-right context ring / spinner | `ContextRing` in `ComposerFooterEnd` | **Removed** from composer footer (context % remains in Usage & Macros card) | — |

## 4. Right side (floating glass overlay above everything in main area; Macros anchored in top slot)

| Element | Source (`index.astro` / `chat-view.mjs` / `macro-card.mjs`) | Library part | Location / Status |
|---|---|---|---|
| Floating glass overlay column (`z-30`, `bg-panel/90 backdrop-blur-md`) + left-edge fade (`.next-fade-edge-l`) | Owner Round 3–4 call | Absolute overlay `<aside>` above main area; reading column right edge pulls in while overlapping so zero text intersects the panel | `styles/next.css`, `next/NextApp.tsx` |
| Top slot (fixed position): `Usage & Macros` (`Context %`, `5h`/`7d` bars with even-pace tick, `Macros` rows (a key hint only when a macro has a key; none in the preview), `Session` / `Artifacts` triggers) | `meters`, `macro-card.mjs`, `#rUsage` | `Panel`, `UsagePace`, `MacroCard`, `Kbd`, `Button` | `components/ui/panel.tsx`, `components/ui/usage-pace.tsx`, `components/ui/macro-card.tsx`, `components/ui/kbd.tsx`, `components/ui/button.tsx` |
| Macro inputs (a command macro's `args`, asked for before each run) | `askInputs` (`macro-form.mjs`), `macroIns` (`phone.ts`) | **Not in `/next` yet**: a run there sends no inputs and P9 answers `inputs-needed`, shown as the run's failure. Needs a `Dialog` with an `Input` or `Select` per input | — |
| Stacked under Macros: `Workspace` panel (current machine + folder button, `Open in Dev` (the dropdown for other ways to open shows only once it has a handler, so not in the preview), project scripts with run buttons + `Add project script`, separator, git branch and status or `Initialize Git`) | `#serverBadge`, `#files`, macros/scripts, `git` status line | `WorkspacePanel` (composed from `Panel`, `Button`, `DropdownMenu`, `StatusGlyph`); opens from its own top-right toggle | `components/ui/workspace-panel.tsx` (P9 composed, pinned) |
| Stacked under Macros: `Files` panel (search + expandable workspace tree + shared bottom gradient fade) | `#files`, `#tree`, `#fileSearch`, `openChatFiles` | `Panel`, `PanelRow`, `Input`, `Button`, `.next-fade-b` | `components/ui/panel.tsx`, `components/ui/input.tsx`, `components/ui/button.tsx` |
| Stacked under Macros: `Artifacts` panel | `openArtifact`, `autoArtifact`, `chatItems` | `Panel`, `PanelRow`, `Tag`, `Button` | `components/ui/panel.tsx`, `components/ui/tag.tsx`, `components/ui/button.tsx` |
| Background tasks: a status row on the Workspace card (round 6), no standalone panel | `#rBots`, background runs | `Panel`, `PanelRow`, `StatusGlyph`, `Button` | `components/ui/panel.tsx`, `components/ui/status-glyph.tsx`, `components/ui/button.tsx` |

## 5. Deferred to Part 2 (real controller wiring) and later phases

- Live daemon SSE/WebSocket streaming, real `window.p9` IPC calls, real image picker/upload, real file transfer, real command palette search across disk, and full Settings modal (including Hide steps, Anymouse, Guard on) wire in **Phase 3, Part 2**.
- Dev Focus editor shell (`#fDev`, `#devTabs`, Monaco) migrates in **Phase 5**.
- Bento board replacing Mission Control (`#fMission`, `#fBento`) migrates in **Phase 6**.

## Round 6 (2026-12-03)

| Change | Where |
|---|---|
| Top-bar panel pills and server picker **removed** (machine label stays on the Workspace card); one `Toggle side cards` icon shows/hides the right stack (Usage & Macros + Workspace, both open by default) | `next/NextApp.tsx` header |
| Files opens from the Workspace folder button; Artifacts from the Macros card; the Tasks panel is **replaced** by the Workspace card's background-tasks row (1 = row, 2+ = accordion, 0 = hidden, per-task stop) | `components/ui/workspace-panel.tsx` |
| Project scripts list is an accordion, open by default | `components/ui/workspace-panel.tsx` |
| Breadcrumb left-aligned at the chat edge, padded clear of the right stack | `next/NextApp.tsx` `renderChatStage` |
| Model chip moved from the composer footer into the composer (`trailing` slot, before send); `ComposerFooter` dropped | `components/ui/composer.tsx` (now `p9/composed/composer`) |
| Review r1 fixes: side cards become a Dialog drawer when the chat cannot keep 300px beside them (any width); Attach opens it; drafts and chips kept per chat; sidebar width saved from the outer panel on user resize only; favorite star is a keyboard button | `next/NextApp.tsx`, `components/ui/model-menu.tsx` |
| Review r2 (rule 6) and fresh r1: Ctrl+K cut until Part 2; sidebar saved on library-reported user resize and kept in memory; drawers exist only in the mode that needs them; one switch for the whole right stack; send clears chips; filter applies only while search shows; Ctrl+N picks a model and Alt+N runs a macro, as the hints say | `next/NextApp.tsx` |
| Review r2b (rule 6): Alt+N macro keys and hints cut from the preview (main uses Alt+N for focus; real macro keys wire in Part 2), the macro card shows a key only when a macro has one; opening the drawer opens the stack, so widening keeps the cards | `next/NextApp.tsx`, `components/ui/macro-card.tsx` |
