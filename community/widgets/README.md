# Community widgets

Widgets anyone can add to Bento's widget board. Each one is a folder here, reviewed in a pull request like
any other change. Once it is merged into main, every P9 can add it: no release needed.

The board shows them in its **Add widget** panel under **Ekiben** (community), with their name, author, what they show, the
settings they ask for and a live preview. P9 reads this folder from GitHub's main branch when the panel opens (never
at startup or on a timer). **Add** keeps a copy of the widget as it was at that commit, so it never changes by itself;
when main has a newer copy, the panel offers **Update**. Offline or past GitHub's hourly limit, the panel says so in one
line and the widgets already added keep working. Nothing from this folder is on a board until someone adds it.

## Which ones come with P9

Only the widgets named in [`built-in.json`](built-in.json) are built into P9: they are in the Add panel even offline and
use the copy from P9's own release. Every other folder here comes only from GitHub: merging a widget does not build it
into the next release, and **Add** installs it at main's commit, kept in the space file, with **Update** when its folder
changes. Putting a widget on the built-in list is a separate choice by P9's owner, one line in `built-in.json`; a pull
request that adds a widget leaves that file alone.

Taking a widget off the list loses no board's tile. A board that installed it from Ekiben keeps that copy. A board that
used the built-in copy keeps the tile's spot, and Bento's bar says the widget is not installed, with an **Install
from Ekiben** button that opens **Add**; adding it from there brings the tile back.

## A widget is a folder with two files

```
community/widgets/<slug>/
  widget.json
  card.html
```

`<slug>` is the widget's name in lowercase with hyphens (`clock`, `week-progress`).

### widget.json

```json
{
  "name": "Clock",
  "about": "The time and date where you are, big enough to read across the room",
  "author": "P9",
  "size": { "w": 3, "h": 3 }
}
```

| Field | Needed | What |
|---|---|---|
| `name` | yes | 1 to 40 characters, shown as the tile's title |
| `about` | yes | one line, up to 200 characters, saying what it shows |
| `author` | no | who made it, up to 60 characters |
| `size` | no | `{ "w": 1 to 12, "h": 1 to 12 }`: its starting size on a 12-column board; people resize it after |
| `data` | no | the id of a data tile or card in the user's space; the widget gets its answers |
| `settings` | no | up to 8 things the user can set from the tile menu's **Settings…** (see below) |
| `uses` | no | more of P9 the widget may reach; today only `["asks"]` (see **Asks** below) |

Any other field is refused, and the board says which one.

### card.html

A small page with inline CSS and JS only. It runs in P9's card frame (`sandbox="allow-scripts"`, CSP
`default-src 'none'`), the same frame Mission cards use:

- no network: `fetch`, XHR, WebSocket and files from other sites are blocked
- no storage or cookies, and no access to the page around it (`parent`, `window.p9`); P9 hands it `p9settings`,
  `p9kept`, `p9keep` and `p9answer` instead
- with `data`, it gets each answer as a `p9data` event (`event.detail`), every 30 seconds
- it follows P9's light or dark theme: the frame sets `color-scheme` for it, so `light-dark()` and system colours match the page.
  A `color-scheme` of its own is overridden, so don't pin one (`dark`, `only light`) with fixed text colours

Keep it under 200 KB.

### The style kit

Every card frame gets P9's style kit before it draws, so a widget matches the board in every theme, light and dark,
with no build step. Use it instead of colours of your own; the widget checks flag `#hex`, `rgb()` and `hsl()` colours.

| Part | What |
|---|---|
| `var(--p9-text)` `--p9-muted` `--p9-accent` `--p9-line` `--p9-card` `--p9-bg` | the theme's colours |
| `var(--p9-good)` `--p9-warn` `--p9-bad` | state colours |
| `var(--p9-radius)` | the theme's corner size |
| `.p9-row` | label left, value right; rows in a row get a line between |
| `.p9-stat` | the big number |
| `.p9-muted` | small grey text |
| `.p9-bar` | a progress bar: one child, its `width` is the share |
| `.p9-dot` | a status dot |
| `.p9-list` | a `ul` with lines between items |
| `.p9-badge` | a small pill |
| `is-good` `is-warn` `is-bad` | on a dot, badge or bar: its state colour |

The kit weighs nothing in the cascade, so your own CSS always wins. `time-left` is an example that uses it.

A widget that names `data` only works in a space that has a data tile or card with that id, so most community
widgets should need no data, or say in `about` what they expect.

## Settings and memory

A widget can list settings in widget.json. The tile menu then has **Settings…**, which asks for each one:

```json
"settings": [
  { "id": "focus", "label": "Focus minutes", "type": "number", "min": 1, "max": 180, "default": 25 },
  { "id": "half", "label": "Half of the world", "type": "choice", "options": ["Northern", "Southern"] }
]
```

| Field | What |
|---|---|
| `id` | lowercase letters, digits and `-`, starting with a letter |
| `label` | what the form calls it, up to 60 characters |
| `type` | `text` (up to 200 characters), `number` (optional `min` and `max`), `choice` (2 to 20 `options`) or `check` (true or false) |
| `default` | optional; otherwise empty text, `min` or 0, the first option, or false |

Before the card's own scripts run, it gets:

- `window.p9settings`: each setting's value, with the defaults filled in
- `window.p9kept`: what it last kept, or `null`
- `p9keep(value)`: keeps plain JSON data of up to 4 KB (a timer's end time, say) and gives it back as `p9kept` the next
  time the card is drawn

Both are kept in this browser only, per space. A card should still work when they are missing, as it does in a
preview.

## Asks

An Ask is a question an agent put to the user without stopping its work. A widget whose widget.json has
`"uses": ["asks"]` can show the open ones and answer them. The **Add widget** panel says "Can read and answer your Asks"
for it before it is added. Such a widget cannot also name `data`.

- It gets the open Asks, oldest first, as its `p9data` event: `event.detail` is `{ "asks": [...] }`, read again as soon
  as an Ask is opened, answered or withdrawn, and every 30 seconds. Each Ask is
  `{ id, question, recommended?, options?, why?, agent?, chose?, ifNoAnswer?, title, folder, at, age }`: `title` and
  `folder` are the asking chat's, `at` is when it asked (ISO time) and `age` how long ago in milliseconds. `chose` is
  `{ choice, why?, by, at }` once the agent went on without the answer: show it as "<agent> went with <choice>", and
  answer with that same `choice` to keep it. `ifNoAnswer` is `{ choice, at }`: what it goes with, and when. Nothing
  else of the chat is sent.
  With Asks off in Settings, the list is empty and the tile says Asks are off.
- `p9answer(askId, text)` answers one. The answer goes to the chat that asked, marked as coming from this widget.
  Bento sends it only right after a click or a key in the widget, so call it from a button's click or Enter in a text
  box, never on a timer or when the card loads. From a widget without `"uses": ["asks"]`, Bento ignores it.

## Adding one

1. Make the folder and its two files (Bento's **Share to Ekiben** on a widget you made writes them for you,
   with this pull request's text).
2. Open a pull request that adds only that folder (not `built-in.json`).

## Review checklist

- [ ] widget.json has only name, about, author, size, data, settings and uses, and the board loads it (no "not loaded" note)
- [ ] a widget with uses: asks answers only on a click (or Enter in its text box), never on its own
- [ ] any memory it keeps with p9keep is small (under 4 KB) and works when p9settings and p9kept are missing
- [ ] card.html is inline CSS and JS only: no network, no storage, no files from other sites
- [ ] it follows the light and dark color scheme
- [ ] it uses the style kit's colours, none of its own (no #hex, rgb() or hsl())
- [ ] it reads only the data it names, and that data says nothing private
- [ ] it looks right at its size and one step smaller

By opening a pull request you agree to the terms in [CONTRIBUTING.md](../../CONTRIBUTING.md).
