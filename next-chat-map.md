# `/next` Chat Component Map

Maps every visual element of the v4 Chat design (`docs/redesign-v4/01-chat-focus.png`, `DESIGN-SPEC.md`), owner Round 2 adjustments, and every Chat Focus feature in `apps/web/src/pages/index.astro`, `apps/web/src/shell.html`, and `apps/web/src/chat-view.mjs` to its library part.

All UI controls live in `apps/web/src/components/ui/` and are pinned by sha256 in `solid-glass-source.json`. No raw `<button>`, `<dialog>`, `<input>`, `<select>`, `<textarea>`, or hand-rolled menu/popover/tooltip appears in `apps/web/src/next/` or `apps/web/src/pages/next.astro`.

## Drift check exceptions

None. `scripts/check-next-drift.mjs` runs with zero allow-list exceptions.

## 1. Top bar (48px borderless shell header)

| Element | Source (`index.astro` / `shell.html` / `chat-view.mjs`) | Library part | Location / Status |
|---|---|---|---|
| Brand mark + `Event Horizon` | `#brandBtn` (`shell.html`) | Brand mark + title | `next/NextApp.tsx` |
| Segmented `Chat \| Dev \| Mission` switcher | `#rChat`, `#rDev`, `#rMission` (`shell.html`) | `FocusSwitcher` (composed from `Button`) | `components/ui/focus-switcher.tsx` (P9 composed, pinned) |
| Universal search input (`Ctrl K`) | `#rCmd`, `#stripSearch`, `#navQ` (`shell.html`) | `Input` + `Kbd` (replaces redundant sidebar filter input) | `components/ui/input.tsx`, `components/ui/kbd.tsx` |
| Compact server / machine picker (`home-server` / `Local`) | `#serverBadge`, `#serverPop` (`shell.html`) | `ServerPicker` (composed from `DropdownMenu`, `Button`) | `components/ui/server-picker.tsx` (P9 composed, pinned) |
| Quiet right-panel toggle icon group (Files, Artifacts, Tasks, Macros) | `#files`, `openChatFiles`, `openArtifact` (`chat-view.mjs`) | Grouped `Button` (`ghost`/`secondary`, `icon-xs`) | `components/ui/button.tsx` |
| Active sessions count (`2 active`) | `#agentInd`, `#rBots` (`shell.html`) | **Moved** from top bar into sidebar Projects header | `components/ui/sidebar-nav.tsx` |
| Settings button | `#setBtn` (`shell.html`) | **Moved** from top bar into sidebar footer | `components/ui/sidebar-nav.tsx` (`SidebarFooter`) |

## 2. Left sidebar (drag-resizable on desktop, slide-over drawer `< 48rem`)

| Element | Source (`index.astro` / `shell.html` / `chat-view.mjs`) | Library part | Location / Status |
|---|---|---|---|
| Resizable sidebar container + drag handle | `#nav`, `#collapse` (`shell.html`) | `ResizablePanelGroup`, `ResizablePanel`, `ResizableHandle` | `components/ui/resizable.tsx` (shadcn `base-nova` via CLI, pinned) |
| Primary `+ New chat` CTA | `#newBtn`, `newSession` (`chat-view.mjs`) | `Button` (`default`) | `components/ui/button.tsx` |
| Thread filter input (`Filter threads...`) | `#navQ` (`shell.html`) | **Removed** (covered by top-center search input) | — |
| Active pinned thread card (`ACTIVE`) | `renderTabs`, `focus` (`chat-view.mjs`) | **Removed** (repeated the selected chat; current chat is highlighted directly in the project tree) | `components/ui/sidebar-nav.tsx` |
| Collapsible Projects tree + running count badge + `+` new project | `#navList` (`shell.html`) | `SidebarNav` (composed from `Button`, hover-reveal pill scrollbar, bottom gradient fade) | `components/ui/sidebar-nav.tsx` (P9 composed, pinned) |
| Recent threads list | `#navList` (`shell.html`) | `SidebarNav` | `components/ui/sidebar-nav.tsx` |
| Collapsible Archived section (`Archived (N)`) | `#navArch` (`shell.html`) | `SidebarNav` | `components/ui/sidebar-nav.tsx` |
| Sidebar footer (`Usage` + `Settings` button row) | `#rUsage`, `#setBtn` (`shell.html`) | `SidebarFooter` (Solid Glass `data-slot="sidebar-footer"` + `sidebar-menu-button` pattern) | `components/ui/sidebar-nav.tsx` |
| `Anymouse · Guard on` status/action | `#amBtn` (`shell.html`) | **Moved to Settings** (wired in Part 2) | Deferred to Settings |

## 3. Center reading column (Chat Focus, pure `#000` void)

| Element | Source (`chat-view.mjs`) | Library part | Location / Status |
|---|---|---|---|
| Breadcrumb (`Project / Thread`) | `pane`, `chatFolder` | Layout header + mobile drawer `Button` | `next/NextApp.tsx` |
| `Resume` action (shown only when chat is stopped) | `stopChat`, `busy` | `Button` (`default`, `xs`) | `components/ui/button.tsx` |
| `Stopped` status chip | `stopChat`, `busy` | **Removed** from breadcrumb row | — |
| `Hide steps` toggle | `hideSteps` (`chat-view.mjs`) | **Moved to Settings** (wired in Part 2) | Deferred to Settings |
| Steady viewport-centered 760px reading column with `scrollbar-gutter: stable both-edges`, translucent pill scrollbar, and top/bottom gradient fade | `pane`, `reply`, `mdReply` | Shared CSS utilities (`.next-scroll`, `.next-gutter-stable`, `.next-fade-edge-t`, `.next-fade-edge-b`) + `ResizeObserver` viewport centering | `styles/next.css`, `next/NextApp.tsx` |
| User message bubble with timestamp + attachment tags | `pane`, `sentImgs`, `quoteSent` | Surface container + `Tag` | `components/ui/tag.tsx` (Solid Glass) |
| Borderless inline tool steps + expandable diff/output | `event` tool calls, `lineDiff` | `StepGroup`, `DiffView` | `components/ui/tool-steps.tsx`, `components/ui/diff-view.tsx` (Solid Glass) |
| Pending approval / decision card | `ask`, `answered` | `AskCard` | `components/ui/ask-card.tsx` (Solid Glass) |
| Collapsible Goal / Plan bar above composer | `openPlan`, goal line | `GoalBar` (composed from `Button`) | `components/ui/goal-bar.tsx` (P9 composed, pinned) |
| Taller floating Composer dock with quote/PR context chips, attach, Agent/Model/Effort/Mode pickers, ContextRing | `composer.mjs`, `pillMenuHtml`, `pickImages`, `sendText`, `interrupt`, `putAside` | `Composer`, `ComposerFooter`, `ComposerFooterEnd`, `ComposerPick`, `Tag`, `ContextRing` | `components/ui/composer.tsx`, `components/ui/tag.tsx`, `components/ui/context-ring.tsx` (Solid Glass) |

## 4. Right side (floating glass overlay; chat stays put, Macros anchored in top slot)

| Element | Source (`index.astro` / `chat-view.mjs` / `macro-card.mjs`) | Library part | Location / Status |
|---|---|---|---|
| Floating glass overlay column (`bg-panel/90 backdrop-blur-md`) + left-edge fade (`.next-fade-edge-l`) | Owner Round 2 correction | Absolute overlay `<aside>` over chat (no reflow; thread content fades softly under the panel edge) | `styles/next.css`, `next/NextApp.tsx` |
| Top slot (fixed position): `Usage & Macros` (`Context %`, `5h`/`7d` bars with even-pace tick, `Macros` rows with `Alt 1-4` key hints, `Session` / `Artifacts` triggers) | `meters`, `macro-card.mjs`, `#rUsage` | `Panel`, `UsagePace`, `MacroCard`, `Kbd`, `Button` | `components/ui/panel.tsx`, `components/ui/usage-pace.tsx`, `components/ui/macro-card.tsx`, `components/ui/kbd.tsx`, `components/ui/button.tsx` |
| Stacked under Macros: `Files` panel (search + expandable workspace tree + shared bottom gradient fade) | `#files`, `#tree`, `#fileSearch`, `openChatFiles` | `Panel`, `PanelRow`, `Input`, `Button`, `.next-fade-b` | `components/ui/panel.tsx`, `components/ui/input.tsx`, `components/ui/button.tsx` |
| Stacked under Macros: `Artifacts` panel | `openArtifact`, `autoArtifact`, `chatItems` | `Panel`, `PanelRow`, `Tag`, `Button` | `components/ui/panel.tsx`, `components/ui/tag.tsx`, `components/ui/button.tsx` |
| Stacked under Macros: `Background tasks` panel | `#rBots`, background runs | `Panel`, `PanelRow`, `StatusGlyph`, `Button` | `components/ui/panel.tsx`, `components/ui/status-glyph.tsx`, `components/ui/button.tsx` |

## 5. Deferred to Part 2 (real controller wiring) and later phases

- Live daemon SSE/WebSocket streaming, real `window.p9` IPC calls, real image picker/upload, real file transfer, real command palette search across disk, and full Settings modal (including Hide steps, Anymouse, Guard on) wire in **Phase 3, Part 2**.
- Dev Focus editor shell (`#fDev`, `#devTabs`, Monaco) migrates in **Phase 5**.
- Bento board replacing Mission Control (`#fMission`, `#fBento`) migrates in **Phase 6**.
