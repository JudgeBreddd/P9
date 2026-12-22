# P9 Performance Benchmarks

Repeatable server, desktop browser, and phone LTE benchmarks for tracking latency, frame times, and wire bytes over time.

## Suites

| Script | Measures |
|---|---|
| `scripts/bench/server.mjs` | `openLedger`, `usage()`, `chat.list()`, `ledger.tail()`, `chat.events()`, `chat.search()`, `ledger.remove()`, `applyEvent` / `toMessages` / `mdReply`, `memory` and `telemetry` worker cold starts |
| `scripts/bench/browser.mjs` | Desktop `/next` (1440x900) load, cold/warm biggest chat open, 300-update streaming frame pacing, scroll + 5 pulls, switching up to 8 chats, JS heap & DOM nodes |
| `scripts/bench/phone-lte.mjs` | Phone `/next` (390x844) over simulated LTE (350 ms RTT, 2 Mbps down / 1 Mbps up): cold open, PWA reopen, open 2nd chat, tap Send latency, switch top 3 chats, wire KB |

## Usage

By default, each script seeds a fresh synthetic ledger via `scripts/bench/seed.mjs` in a temporary directory.

```sh
node scripts/with-tmp.mjs node --test scripts/bench/server.mjs
node scripts/with-tmp.mjs node --test scripts/bench/browser.mjs
node scripts/with-tmp.mjs node --test scripts/bench/phone-lte.mjs
```

To benchmark against a copy of a real ledger (use a checkpointed copy, e.g. via SQLite `.backup`; the source file is copied before opening and never mutated):

```sh
P9_BENCH_DB=/path/to/copy-of-p9.db P9_BENCH_OUT=/path/to/metrics.json \
  node scripts/with-tmp.mjs node --test scripts/bench/server.mjs
```
