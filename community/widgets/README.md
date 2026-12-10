# Community widgets

Widgets anyone can add to Bento's widget board. Each one is a folder here, reviewed in a pull request like
any other change. Once it is merged into main, every P9 can add it: no release needed.

The board shows them in its **Add widget** panel under **Community**, with their name, author, what they show, the
settings they ask for and a live preview. P9 reads this folder from GitHub's main branch when the panel opens (never
at startup or on a timer). **Add** keeps a copy of the widget as it was at that commit, so it never changes by itself;
when main has a newer copy, the panel offers **Update**. Offline or past GitHub's hourly limit, the panel says so in one
line and the widgets already added keep working. Nothing from this folder is on a board until someone adds it.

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

Any other field is refused, and the board says which one.

### card.html

A small page with inline CSS and JS only. It runs in P9's card frame (`sandbox="allow-scripts"`, CSP
`default-src 'none'`), the same frame Mission cards use:

- no network: `fetch`, XHR, WebSocket and files from other sites are blocked
- no storage or cookies, and no access to the page around it (`parent`, `window.p9`)
- with `data`, it gets each answer as a `p9data` event (`event.detail`), every 30 seconds
- it should follow the light or dark color scheme (`color-scheme: light dark`)

Keep it under 200 KB.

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

## Adding one

1. Make the folder and its two files (Bento's **Share to Community** on a widget you made writes them for you,
   with this pull request's text).
2. Open a pull request that adds only that folder.

## Review checklist

- [ ] widget.json has only name, about, author, size, data and settings, and the board loads it (no "not loaded" note)
- [ ] any memory it keeps with p9keep is small (under 4 KB) and works when p9settings and p9kept are missing
- [ ] card.html is inline CSS and JS only: no network, no storage, no files from other sites
- [ ] it follows the light and dark color scheme
- [ ] it reads only the data it names, and that data says nothing private
- [ ] it looks right at its size and one step smaller

By opening a pull request you agree to the terms in [CONTRIBUTING.md](../../CONTRIBUTING.md).
