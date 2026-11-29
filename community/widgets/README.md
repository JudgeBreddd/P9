# Community widgets (Ekiben)

Widgets anyone can add to Mission Control's widget board. Each one is a folder here, reviewed in a pull request like
any other change, and ships with P9: nothing is fetched from the internet at run time.

The board shows them in its **Add widget** panel under **Ekiben** (the station bentos, one from every place), with
their name, author, what they show and a live preview. Nothing from this folder is on a board until someone adds it.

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
  "author": "K9",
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

## Adding one

1. Make the folder and its two files (Mission Control's **Share to Ekiben** on a widget you made writes them for you,
   with this pull request's text).
2. Open a pull request that adds only that folder.

## Review checklist

- [ ] widget.json has only name, about, author, size and data, and the board loads it (no "not loaded" note)
- [ ] card.html is inline CSS and JS only: no network, no storage, no files from other sites
- [ ] it follows the light and dark color scheme
- [ ] it reads only the data it names, and that data says nothing private
- [ ] it looks right at its size and one step smaller

By opening a pull request you agree to the terms in [CONTRIBUTING.md](../../CONTRIBUTING.md).
