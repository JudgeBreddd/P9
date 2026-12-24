#!/usr/bin/env bash
# Installs the test app from its .dmg on this Mac, lets it run every step and update itself, then reads its report.
# For a throwaway machine (GitHub's): it writes to /Applications and the login keychain.
set -euo pipefail
app="/Applications/P9 Mac Test.app" data="$HOME/Library/Application Support/P9 Mac Test" out="${RUNNER_TEMP:?}/report"
mkdir -p "$data" "$out"; touch "$data/auto"
volume=$(hdiutil attach -nobrowse -readonly dist/mac-proof/*.dmg | sed -n 's|.*\(/Volumes/.*\)|\1|p' | tail -1)
ditto "$volume/P9 Mac Test.app" "$app"; hdiutil detach -quiet "$volume"
{
  sw_vers; uname -m
  codesign -dv "$app" 2>&1 | grep -E '^(Identifier|Signature|Format)='
  # What Gatekeeper says of the app as a browser would leave it: a copy, so the app run below is not the marked one.
  ditto "$app" "$RUNNER_TEMP/marked.app"; xattr -w com.apple.quarantine "0081;00000000;Safari;" "$RUNNER_TEMP/marked.app"
  spctl --assess --verbose=2 "$RUNNER_TEMP/marked.app" 2>&1 || true
} | tee "$out/machine.txt"
open --stdout "$out/app.log" --stderr "$out/app.log" "$app"
for _ in $(seq 150); do [ -e "$data/finished" ] && break; sleep 2; done
cp "$data"/{report.jsonl,swap.log,window.png} "$out/" 2>/dev/null || true
screencapture -x "$out/screen.png" || true
cat "$out/report.jsonl" || true
[ -e "$data/finished" ] || { cat "$out/app.log" || true; echo "::error::the app did not finish its steps"; exit 1; }
node -e '
const rows = require("fs").readFileSync(process.argv[1], "utf8").trim().split("\n").map((line) => JSON.parse(line));
const find = (build, step) => rows.find((row) => row.build === build && row.step === step) ?? {};
const checks = {
  "build 1 opened with a free signature": find("1", "open").signature === "Signature=adhoc",
  "the update carried no quarantine mark": ["github", "zip", "next"].every((key) => find("1", "update")[key] === "none"),
  "build 2 opened by itself, unmarked, build 1 kept": find("2", "open").mark === "none" && find("2", "open").previousKept === true,
  "a background job read a saved login": [find("1", "background"), find("2", "background")].every((row) => row.job?.testLogin?.result === "ok"),
};
for (const [name, ok] of Object.entries(checks)) console.log((ok ? "ok   " : "FAIL ") + name);
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
' "$out/report.jsonl"
