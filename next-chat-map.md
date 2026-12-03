# `/next` Chat Component Map

Maps every visual element of the v4 Chat design (`docs/redesign-v4/01-chat-focus.png`, `DESIGN-SPEC.md`) and every Chat Focus feature in `apps/web/src/pages/index.astro`, `apps/web/src/shell.html`, and `apps/web/src/chat-view.mjs` to its library part.

All UI controls live in `apps/web/src/components/ui/` and are pinned by sha256 in `solid-glass-source.json`. No raw `<button>`, `<dialog>`, `<input>`, `<select>`, `<textarea>`, or hand-rolled menu/popover/tooltip appears in `apps/web/src/next/` or `apps/web/src/pages/next.astro`.

## Drift check exceptions

None. `scripts/check-next-drift.mjs` runs with zero allow-list exceptions.

## 1. Top bar (48px borderless shell header)

| v4 / Current Chat element | Source (`index.astro` / `shell.html` / `chat-view.mjs`) | Library part | Location |
|---|---|---|---|
| Brand mark + `Event Horizon` | `#brandBtn` (`shell.html`) | `Button` (`ghost`) + brand badge | `components/ui/button.tsx` (shadcn `base-nova`) |
| Segmented `Chat \| Dev \| Mission` switcher | `#rChat`, `#rDev`, `#rMission` (`shell.html`) | `FocusSwitcher` (composed from `Button`) | `components/ui/focus-switcher.tsx` (P9 composed, pinned) |
| Universal search / command trigger (`Ctrl K`) | `#rCmd`, `#stripSearch` (`shell.html`) | `Button` (`outline`) + `Kbd` | `components/ui/button.tsx`, `components/ui/kbd.tsx` |
| Server / machine picker (`home-server` / `Local`) | `#serverBadge`, `#serverPop` (`shell.html`) | `ServerPicker` (composed from `DropdownMenu`, `Button`, `StatusGlyph`) | `components/ui/server-picker.tsx` (P9 composed, pinned) |
| Active sessions badge (`3 active`) | `#agentInd`, `#rBots` (`shell.html`) | `Tag` + `StatusGlyph` | `components/ui/tag.tsx`, `components/ui/status-glyph.tsx` (Solid Glass) |
| Right-panel drawer toggles (Files, Artifacts, Tasks, Macros) | `#files`, `openChatFiles`, `openArtifact` (`chat-view.mjs`) | `Button` (`ghost`, `icon-sm`) | `components/ui/button.tsx` |
| Settings button | `#setBtn` (`shell.html`) | `Button` (`ghost`, `icon-sm`) | `components/ui/button.tsx` |
| Anymouse & Guard indicator | `#amBtn` (`shell.html`) | `Button` (`ghost`, `sm`) | `components/ui/button.tsx` |

## 2. Left sidebar (drag-resizable on desktop, slide-over drawer `< 48rem`)

| v4 / Current Chat element | Source (`index.astro` / `shell.html` / `chat-view.mjs`) | Library part | Location |
|---|---|---|---|
| Resizable sidebar container + drag handle | `#nav`, `#collapse` (`shell.html`) | `ResizablePanelGroup`, `ResizablePanel`, `ResizableHandle` | `components/ui/resizable.tsx` (shadcn `base-nova` via CLI, pinned) |
| Primary `+ New chat` CTA | `#newBtn`, `newSession` (`chat-view.mjs`) | `Button` (`default`) | `components/ui/button.tsx` |
| Thread filter input (`Filter threads...`) | `#navQ` (`shell.html`) | `Input` | `components/ui/input.tsx` (shadcn `base-nova` via CLI, pinned) |
| Active pinned thread card (`ACTIVE`) | `renderTabs`, `focus` (`chat-view.mjs`) | `SidebarNav` / `SidebarThreadRow` (composed from `Button`, `StatusGlyph`) | `components/ui/sidebar-nav.tsx` (P9 composed, pinned) |
| Collapsible Projects tree + `+` new project | `#navList` (`shell.html`) | `SidebarNav` (composed from `Button`, `StatusGlyph`) | `components/ui/sidebar-nav.tsx` |
| Recent threads list | `#navList` (`shell.html`) | `SidebarNav` | `components/ui/sidebar-nav.tsx` |
| Collapsible Archived section (`Archived (N)`) | `#navArch` (`shell.html`) | `SidebarNav` | `components/ui/sidebar-nav.tsx` |
| Footer (`Anymouse · Guard on`, sidebar toggle) | `#amBtn`, `#collapse` (`shell.html`) | `Button` (`ghost`) | `components/ui/button.tsx` |

## 3. Center reading column (Chat Focus)

| v4 / Current Chat element | Source (`chat-view.mjs`) | Library part | Location |
|---|---|---|---|
| Breadcrumb (`Project / Thread`) | `pane`, `chatFolder` | Plain layout header + `Button` (mobile drawer trigger) | `next/NextApp.tsx` |
| Thread status pill (`Stopped` / `Resume` / `Needs review`) + `Hide steps` toggle | `stopChat`, `busy`, `hideSteps` | `Button`, `Tag`, `StatusGlyph` | `components/ui/button.tsx`, `components/ui/tag.tsx`, `components/ui/status-glyph.tsx` |
| Date / time divider (`Today · 14:46`) | `event` timestamps | Typography divider | `next/NextApp.tsx` |
| User message bubble with timestamp + attachment tags | `pane`, `sentImgs`, `quoteSent` | Surface container + `Tag` | `components/ui/tag.tsx` (Solid Glass) |
| Assistant message header (`Agent · Model · 14:47`) & prose | `pane`, `reply`, `mdReply` | Typography + `TurnStatus` | `components/ui/turn-status.tsx` (Solid Glass) |
| Borderless inline tool steps + expandable diff/output | `event` tool calls, `lineDiff` | `StepGroup`, `DiffView` | `components/ui/tool-steps.tsx`, `components/ui/diff-view.tsx` (Solid Glass) |
| Pending approval / decision card | `ask`, `answered` | `AskCard` | `components/ui/ask-card.tsx` (Solid Glass) |
| Collapsible Goal / Plan bar above composer | `openPlan`, goal line | `GoalBar` (composed from `Button`, `StatusGlyph`) | `components/ui/goal-bar.tsx` (P9 composed, pinned) |
| Taller floating Composer dock with quote/PR context chips, attach, Agent/Model/Effort/Mode pickers, send/stop CTA | `composer.mjs`, `pillMenuHtml`, `pickImages`, `sendText`, `interrupt`, `putAside` | `Composer`, `ComposerFooter`, `ComposerFooterEnd`, `ComposerPick`, `Tag`, `ContextRing` | `components/ui/composer.tsx`, `components/ui/tag.tsx`, `components/ui/context-ring.tsx` (Solid Glass) |

## 4. Right side (slide-over panels over chat; Macros anchored in top slot)

| v4 / Current Chat element | Source (`index.astro` / `chat-view.mjs` / `macro-card.mjs`) | Library part | Location |
|---|---|---|---|
| Top slot (fixed position): `Usage & Pace` (`Context %`, `5h` and `7d` bars with even-pace tick) + `Macros` list (`Alt 1-4` key hints, live run/stop state, `+ New`) + `Session` / `Artifacts` triggers | `meters`, `macro-card.mjs`, `#rUsage` | `Panel`, `UsagePace`, `MacroCard`, `Kbd`, `Button` | `components/ui/panel.tsx`, `components/ui/usage-pace.tsx`, `components/ui/macro-card.tsx`, `components/ui/kbd.tsx`, `components/ui/button.tsx` |
| Stacked under Macros: `Files` panel (search + expandable workspace tree + attach to chat) | `#files`, `#tree`, `#fileSearch`, `openChatFiles` | `Panel`, `PanelRow`, `Input`, `Button` | `components/ui/panel.tsx`, `components/ui/input.tsx`, `components/ui/button.tsx` |
| Stacked under Macros: `Artifacts` panel (pinned artifacts list) | `openArtifact`, `autoArtifact`, `chatItems` | `Panel`, `PanelRow`, `Tag`, `Button` | `components/ui/panel.tsx`, `components/ui/tag.tsx`, `components/ui/button.tsx` |
| Stacked under Macros: `Background tasks` panel (running/ended tasks with stop control) | `#rBots`, background runs | `Panel`, `PanelRow`, `StatusGlyph`, `Button` | `components/ui/panel.tsx`, `components/ui/status-glyph.tsx`, `components/ui/button.tsx` |

## 5. Deferred to Part 2 (real controller wiring) and later phases

- Live daemon SSE/WebSocket streaming, real `window.p9` IPC calls, real image picker/upload, real file transfer, real command palette search across disk, and Settings/Session modals are wired in **Phase 3, Part 2** (expanding `controller.mjs` and the shared contract test).
- Dev Focus editor shell (`#fDev`, `#devTabs`, Monaco) migrates in **Phase 5**.
- Bento board replacing Mission Control (`#fMission`, `#fBento`) migrates in **Phase 6**.
