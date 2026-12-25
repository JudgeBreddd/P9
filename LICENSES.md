# Dependency licences

Versions are pinned by pnpm-lock.yaml. scripts/licenses.mjs (run by CI on every change) walks the
whole installed graph and fails if any package states no licence or a licence outside its allowed
list; `node scripts/licenses.mjs --write` also writes the full inventory (SPDX and notice hashes) to
dependency-licenses.json for a release audit.
Hono and its Node adapter follow the existing agent-first-workspace backend pattern;
the handlers and security boundary here are new code.

| Runtime dependency | Licence |
|---|---|
| hono | MIT |
| marked | MIT |
| @lezer/highlight, @lezer/javascript, @lezer/python, @lezer/json, @lezer/css, @lezer/markdown (build time, bundled into the pages as code colour chunks) | MIT |
| @codemirror/autocomplete, commands, language, search, state, view and the css, javascript, json, markdown and python language packages (build time, bundled as the file editor) | MIT |
| @codemirror/legacy-modes (build time, only its shell mode is bundled) | MIT |
| simple-icons (build time, only the language logos a code block shows are bundled) | CC0-1.0 |
| qrcode-generator (build time, bundled into the phone page) | MIT |
| gridstack (build time, bundled into the Mission board) | MIT |
| @hono/node-server | MIT |
| web-push | MPL-2.0 (its http_ece and proxy-agent-negotiate are MIT, published without a licence file; the texts are in third-party/) |
| astro | MIT |
| @astrojs/react | MIT |
| react / react-dom | MIT |
| electron | MIT plus bundled third-party notices |
| @agentclientprotocol/sdk | Apache-2.0 |
| @agentclientprotocol/claude-agent-acp | Apache-2.0 |
| @agentclientprotocol/codex-acp | Apache-2.0 (brings @openai/codex, Apache-2.0) |

The Claude adapter brings @anthropic-ai/claude-agent-sdk and its native
claude-agent-sdk-linux-x64 binary, under Anthropic's own terms (their LICENSE.md and
README.md), not an open-source licence. P9 runs it locally with the user's own login
and does not redistribute it; Phase 13 packaging must decide whether a packaged app
may bundle it or must install it on first run. fast-sha256 (transitive) is Unlicense.

Vendored DUWOP: MIT, copyright 2026 itsdankai, from
[JudgeBreddd/DUWOP](https://github.com/JudgeBreddd/DUWOP/tree/f660e9d046c302d759f0fd8d3ceaa09c21721017)
main commit **f660e9d046c302d759f0fd8d3ceaa09c21721017**, after
[Prime PR 1](https://github.com/JudgeBreddd/DUWOP/pull/1) merged, including Anymouse #13.
Items installed: theme, command-center, boot, boot-astro, gods (from commit 7bc53c2, 2026-10-19), and aphrodite (from commit 227bf73,
2026-10-22, [PR 4](https://github.com/JudgeBreddd/DUWOP/pull/4)). duwop-source.json records
upstream paths/hashes. command-center.css differs only in comments (personal names removed). duwop-config.ts is customized: default Prime, AMOLED,
every theme offered, Command Center, Gods and Aphrodite packs added, and local fonts. MIT text is in [third-party/DUWOP-LICENSE.md](third-party/DUWOP-LICENSE.md).

Vendored Solid Glass: MIT, from
[deeplethe/solid-glass](https://github.com/deeplethe/solid-glass/tree/6e8903e494a15491ceda38fafea5056c95a74d44)
main commit **6e8903e494a15491ceda38fafea5056c95a74d44**, installed via the shadcn CLI (Base UI `base-nova` style) for the `/next` page.
`duwop-source.json` records the source (the DUWOP fork, or Solid Glass for its stylesheet and agent workspace) and sha256 hash of every installed component and stylesheet; each component's `origin` says where it first came from. MIT text is in [third-party/SOLID-GLASS-LICENSE.md](third-party/SOLID-GLASS-LICENSE.md).

Space Grotesk, Inter, JetBrains Mono, Fraunces, Orbitron, Cinzel, Pixelify Sans, Outfit, Chakra Petch and
Press Start 2P: pinned @fontsource and @fontsource-variable packages, OFL-1.1. Original notices remain in their installed packages. The app
serves these fonts locally; DUWOP never calls Google Fonts.

Astro's sharp build dependency includes libvips, LGPL-3.0-or-later. This source
checkout does not distribute a packaged app or libvips binary. Phase 13 packaging
must retain Electron LICENSES.chromium.html, dependency/font notices, and libvips
source/relinking terms if that build-only library is included.

Node (the version package.json's engines field pins) is the host runtime, distributed under the Node.js licence with bundled
third-party notices in its distribution. No Node binary is redistributed here.
pnpm (package.json's packageManager pin) is the development package manager, MIT, not a runtime dependency.

Linux startup also invokes the host's util-linux flock command, observed version
2.42.4. Its [upstream command source](https://github.com/util-linux/util-linux/blob/master/sys-utils/flock.c)
is MIT; the operating-system distribution carries its linked-library and other
util-linux notices. No util-linux binary or source is redistributed here.
