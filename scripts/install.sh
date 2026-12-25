#!/usr/bin/env bash
# Installs P9 for this user from this clone: checks the tools, installs pnpm if missing, builds, and starts the
# daemon as a user service (the guide's Linux steps in one command).
# Usage: bash scripts/install.sh [--headless [--background]] [workspace folder, default ~/work]
# --headless: a server with no screen. The daemon only, no Electron download; desktops and phones connect to it.
# --background: the desktop's "No" to Keep P9 running there (threat model row I1): no linger and no service; P9 runs as a
# background process while a desktop is connected, the way VS Code's server runs. Without it, a server keeps P9 running.
# --slim FOLDER (U8): this is the small Temporary P9 the desktop sent (remote-install.mjs slimScript), unpacked beside
# FOLDER, which it replaces afterwards: no pnpm, no build, no service; the agents' binary packages are kept from FOLDER (agents.mjs --keep; the desktop fetches the rest), and
# start names FOLDER. Goes with --headless --background.
# --admin-stdin (row I2): the admin password the person typed into the desktop's install window is stdin's first line.
# Without it, --headless stops where an admin is needed: P9_ADMIN need and P9_ADMIN command lines, exit 5.
set -euo pipefail
headless= background= admin_stdin= p9_pw= slim=
while case "${1:-}" in --headless) headless=1 ;; --background) background=1 ;; --admin-stdin) admin_stdin=1 ;; --slim) shift; slim=${1:-} ;; *) false ;; esac; do shift; done
[ -z "$slim" ] || [ -n "$background" ] || { echo "--slim goes with --headless --background."; exit 1; }
[ -z "$background$admin_stdin" ] || [ -n "$headless" ] || { echo "--background and --admin-stdin go with --headless."; exit 1; }
# Before anything else can read stdin; never echoed (no set -x anywhere here).
if [ -n "$admin_stdin" ]; then IFS= read -r p9_pw || true; exec </dev/null; fi
# Shared with the desktop's remote install script and the start script: p9_tools, p9_install_command, p9_admin.
. "$(dirname -- "$0")/../apps/desktop/tools.sh"
q() { printf "'%s'" "$(printf %s "$1" | sed "s/'/'\\\\''/g")"; }
# need "name: reason": one thing P9 needs here. The desktop reads P9_ADMIN need; a person at a terminal reads "- ".
need() { if [ -n "$headless" ]; then echo "P9_ADMIN need $1"; else echo "- $1"; fi; }
# admin_run COMMAND (no sudo in it; empty: no package manager P9 knows): as admin, after the reasons are on the screen.
# The desktop's password (--admin-stdin), or for the desktop with none yet, stop and ask it (exit 5); at a terminal, ask.
admin_run() {
  [ -n "$1" ] || return 1
  if [ -n "$admin_stdin" ]; then p9_admin "$1"
  elif [ -n "$headless" ]; then echo "P9_ADMIN command $1"; exit 5
  else admin_install "sudo sh -c $(q "$1")"
  fi
}
# P9's own Node from nodejs.org, checked against the pinned SHA-256 from
# nodejs.org/dist/v26.15.1/SHASUMS256.txt (the same list package-windows.mjs pins its Windows zip from).
# $1, optional: the most seconds the download may take, so it ends and cleans up before a caller's own limit kills it.
place_node() {
  local arch sum tmp url limit=${1:+timeout $1}
  case "$(uname -m)" in
    x86_64) arch=x64 sum=1866b4e5a0116e006cdffd40c32980429760613406df18fa5e8900efd0a662cd ;;
    aarch64 | arm64) arch=arm64 sum=445cbe20f8dd106dabd470c81bcb0f7758684dac81dc2b68dffcb8af6de927b5 ;;
    *) echo "P9 needs Node v26.15.1 and has no download for $(uname -m). Install it yourself, then run this again."; exit 1 ;;
  esac
  share="$HOME/.local/share/p9" name="node-v26.15.1-linux-$arch"
  if [ ! -x "$share/$name/bin/node" ]; then
    echo "Downloading Node v26.15.1 for P9 into $share/$name"
    mkdir -p -- "$share"
    tmp=$(mktemp -d "$share/.download-XXXXXX")
    url="https://nodejs.org/dist/v26.15.1/$name.tar.gz"
    if ! { if command -v curl >/dev/null; then $limit curl -fsSL -o "$tmp/node.tar.gz" "$url"; else $limit wget -q -O "$tmp/node.tar.gz" "$url"; fi; }; then
      rm -f -- "$tmp/node.tar.gz"; rmdir -- "$tmp"
      echo "Node could not be downloaded from nodejs.org; nothing was installed."
      exit 1
    fi
    if ! echo "$sum  $tmp/node.tar.gz" | sha256sum -c --quiet; then
      rm -f -- "$tmp/node.tar.gz"; rmdir -- "$tmp"
      echo "The Node download does not match its pinned checksum; nothing was installed."
      exit 1
    fi
    tar -xzf "$tmp/node.tar.gz" -C "$tmp"
    mv -- "$tmp/$name" "$share/$name"
    rm -f -- "$tmp/node.tar.gz"; rmdir -- "$tmp"
  fi
}
# --place-node: only that, and where it is on the last line, for scripts/service-node.mjs.
if [ "${1:-}" = --place-node ]; then place_node 420; echo "$share/$name/bin/node"; exit 0; fi
run_dir="$HOME/.local/share/p9/run"
workspace=$(realpath -m -- "${1:-$HOME/work}")
cd "$(dirname -- "$0")/.."

# The tools from before Node exists (apps/desktop/tools.sh), each with its reason; then the one command for all of them.
p9_tools ${slim:+slim}
if [ -n "$P9_TOOLS_NEED" ]; then
  echo "P9 needs these on this machine:"
  printf '%s' "$P9_TOOLS_NEED" | while IFS= read -r line; do need "$line"; done
  admin_run "$(p9_install_command "$P9_TOOLS_PACKAGES")" || true
  p9_tools ${slim:+slim}
  [ -z "$P9_TOOLS_NEED" ] || { echo "P9 cannot install without them. Install them with this machine's package manager, then run this again."; exit 1; }
fi
# A non-interactive ssh session (a desktop's Install on a remote) can come without XDG_RUNTIME_DIR; systemd's own
# /run/user/<uid> stands in, as for remote.mjs READ and PROBE, and systemctl --user below finds the user bus through it.
# Only this user's own folder (systemd makes it 0700, owned by the user). None, or not this user's: no user manager
# runs, so P9's service has nothing to run under until linger is on.
# A server (--headless, which a desktop's Install on a remote runs) keeps P9 running when nobody is logged in: linger for
# this user's own account. systemd's polkit default for that (set-self-linger) needs no password; where a rule asks for
# one, --no-ask-password fails at once instead of waiting for an answer nobody can give.
lingered=
if [ -n "$headless" ] && [ -z "$background" ] && command -v loginctl >/dev/null && [ "$(loginctl show-user "$(id -u)" -p Linger --value 2>/dev/null)" != yes ]; then
  if loginctl --no-ask-password enable-linger 2>/dev/null; then lingered=1; echo "P9 keeps running on this machine when nobody is logged in (linger is on for this user)."; fi
fi
# A server with no user manager even so (linger refused, no systemd user session) still gets P9, as a background process of
# this user, the way VS Code's server runs (threat model row I1): scripts/background.sh. It stops when nobody uses it, a
# desktop's next connect starts it again, and the app's Keep it running moves it to the service once linger is on.
if [ -z "$background" ] && [ -z "${XDG_RUNTIME_DIR:-}" ]; then
  # Linger starts the user manager, which makes the folder a moment later.
  if [ -n "$lingered" ]; then for _ in $(seq 20); do [ -d "/run/user/$(id -u)" ] && break; sleep 0.5; done; fi
  if [ -d "/run/user/$(id -u)" ] && [ -O "/run/user/$(id -u)" ]; then export XDG_RUNTIME_DIR="/run/user/$(id -u)"
  elif [ -n "$headless" ]; then background=1
  else
    echo "P9 runs as a service of this user, and this user has none running here. Run this on this machine: loginctl enable-linger $(id -un)   (it keeps the service running when nobody is logged in), then Install again."
    exit 1
  fi
fi
# Each chat gets a memory-capped systemd scope only when this user's systemd manager is reachable on its own socket
# and has the memory controller; without them a chat runs uncapped, where one runaway tool can freeze the daemon. A
# warning, not a stop: P9 still works. The same tests as hasUserManager and memoryDelegated (apps/server/process-tree.mjs),
# so the installer and the chat's warning never disagree.
controllers=/sys/fs/cgroup/user.slice/user-$UID.slice/user@$UID.service/cgroup.controllers # bash's own UID: no id command needed
if [ -z "$background" ] && [ "$(uname -s)" = Linux ] && [ -n "${XDG_RUNTIME_DIR:-}" ] \
  && { [ ! -e "$XDG_RUNTIME_DIR/systemd/private" ] || { [ -r "$controllers" ] && ! grep -qw memory "$controllers"; }; }; then
  echo "P9_INSTALL uncapped"
  echo "Warning: this user's systemd manager is not reachable ($XDG_RUNTIME_DIR/systemd/private) or has no memory controller, so P9 cannot cap each chat's memory at 4 GB, and a tool that grows very large can make P9 stop answering. Run: loginctl enable-linger $(id -un); in a container, also let it pass the memory controller to its users. Then Install again."
fi
# Linux keeps a Unix socket's path in 107 bytes (the daemon refuses a longer one too); a long home folder path leaves none.
socket_length=$(printf %s "$run_dir/p9-foundation/daemon.sock" | wc -c)
if [ -n "$background" ] && [ "$socket_length" -gt 107 ]; then
  echo "P9_INSTALL socket-path-too-long"
  echo "P9 cannot run for this user here: Linux allows 107 characters for the path of P9's connection file, and in this user's home folder it is $socket_length."
  exit 1
fi
# Row I1: ~/.local/share/p9/run/start, the one script that starts, keeps or releases P9 on a server: these values, then
# scripts/background.sh. Written for every server install, so the desktop can switch modes later; the file background
# marks background mode (remote.mjs READ starts the daemon only then), lingered marks linger P9 turned on.
# Each value single-quoted (a ' as '\''), so sh, dash too, reads a path with spaces or quotes as it was.
write_start() {
  (umask 077 && mkdir -p -- "$run_dir")
  chmod 700 -- "$run_dir"
  [ -O "$run_dir" ] || { echo "P9 cannot use $run_dir: that folder is not this user's."; exit 1; }
  {
    echo '#!/bin/sh'
    echo "# Written by P9's install.sh: sh start [up | keep | release | deps | stop | restart] (scripts/background.sh)."
    echo "r=$(q "$run_dir") node=$(q "$node") checkout=$(q "${slim:-$PWD}")"
    if [ -n "$slim" ]; then echo "slim=1"; fi
    echo "workspace=$(q "$workspace") recovery=$(q "$HOME/.local/state/p9-foundation/conflicts")"
    echo "PATH=$(q "$PATH"); export PATH"
    cat apps/desktop/tools.sh scripts/background.sh
  } > "$run_dir/start.new"
  chmod 700 -- "$run_dir/start.new"
  mv -f -- "$run_dir/start.new" "$run_dir/start"
  if [ -n "$background" ]; then : > "$run_dir/background"; else rm -f -- "$run_dir/background"; fi
  if [ -n "$lingered" ]; then : > "$run_dir/lingered"; fi
}

# The menu entry and its icon (a Linux desktop): main.mjs names the window p9-event-horizon.desktop, which the desktop
# matches to this entry. Not with --headless or with no graphical session. Exec is one quoted argument (the spec's quoting
# rule, then its string escape, then % doubled); the open script quotes every value as start does (threat model row).
write_menu() {
  [ -z "$headless" ] && [ -n "${DISPLAY:-}${WAYLAND_DISPLAY:-}" ] || return 0
  local data="${XDG_DATA_HOME:-$HOME/.local/share}" open icon="$PWD/apps/web/public/p9-icon.png"
  open="$data/p9-event-horizon/open"
  case "$open$icon" in *[[:cntrl:]]*) echo "No menu entry: a folder name has a control character. Open P9 with the line below."; return 0 ;; esac
  mkdir -p -- "$data/p9-event-horizon" "$data/applications" || return 0
  {
    echo '#!/bin/sh'
    echo "# Written by P9's install.sh: the menu entry p9-event-horizon.desktop runs this to open P9."
    echo "PATH=$(q "$PATH"); export PATH"
    echo "cd $(q "$PWD") && exec pnpm desktop --state \"\$XDG_RUNTIME_DIR/p9-foundation\""
  } > "$open.new" && chmod 700 -- "$open.new" && mv -f -- "$open.new" "$open" || return 0
  {
    echo '[Desktop Entry]'
    echo 'Type=Application'
    echo 'Name=P9 Event Horizon'
    echo "Icon=$(printf %s "$icon" | sed 's/\\/\\\\/g')"
    echo "Exec=\"$(printf %s "$open" | sed -e 's/[\\"$`]/\\&/g' -e 's/\\/\\\\/g' -e 's/%/%%/g')\""
    echo 'Terminal=false'
    echo 'Categories=Development;'
  } > "$data/applications/p9-event-horizon.desktop.new" && mv -f -- "$data/applications/p9-event-horizon.desktop.new" "$data/applications/p9-event-horizon.desktop"
}

# p9 on PATH (p9 doctor, scripts/doctor.mjs): ~/.local/bin/p9 runs this folder's scripts/p9.mjs with this node. A self-update
# replaces the folder's contents in place, so the file stays right. Another program's p9 there is left alone.
# So is P9's own while the service runs another copy: p9 doctor and the service must be the same P9. The fresh
# install below writes it again once its service step made this copy the one the service runs. $2 empty: that service
# step still comes, so nothing is said yet.
write_command() {
  local bin="$HOME/.local/bin"
  if p9_runs_other "$PWD"; then
    [ -z "${2:-}" ] || echo "$bin/p9 stays on the P9 this machine's service runs; this copy's p9 doctor: $1 $PWD/scripts/p9.mjs doctor"
    return 0
  fi
  if [ -e "$bin/p9" ] && ! sed -n 2p "$bin/p9" | grep -q "^# Written by P9"; then echo "$bin/p9 is not P9's; left as is. Run p9 doctor as: $1 $PWD/scripts/p9.mjs doctor"; return 0; fi
  mkdir -p -- "$bin" || return 0
  {
    echo '#!/bin/sh'
    echo "# Written by P9's install.sh: p9 doctor and P9's other commands. P9's uninstall removes it."
    echo "exec $(q "$1") $(q "$PWD/scripts/p9.mjs") \"\$@\""
  } > "$bin/p9.new" && chmod 755 -- "$bin/p9.new" && mv -f -- "$bin/p9.new" "$bin/p9" || return 0
  case ":$PATH:" in *":$bin:"*) ;; *) echo "To type p9 doctor, add ~/.local/bin to your PATH: export PATH=\"\$HOME/.local/bin:\$PATH\"" ;; esac
}

# Item 15 (row 61): the admin password only for what P9 cannot carry, and only after the reason is on the screen.
# $1: the command, shown in full before the question. No answer (a pipe that ends, a closed terminal) is a no.
admin_install() {
  echo "This needs your admin password. The command:"
  echo "  $1"
  local answer=
  read -r -p "Run it with sudo now? [y/N] " answer || true
  case "$answer" in [yY]*) bash -c "$1" ;; *) return 1 ;; esac
}
# What P9 needs from the system (tmux, ssh; on a desktop, the AppArmor rule for its window): scripts/deps.mjs lists
# each missing one with its reason and the one command for all of them. $@: deps.mjs's flags.
system_deps() {
  local reasons command status=0
  # 3: something P9 needs is missing. Anything else non-zero is the check itself failing, which never counts as "nothing missing".
  # --place: a missing tmux first comes from P9's own pinned build, with no admin password (row 60).
  reasons=$("$node" scripts/deps.mjs "$@" --place) || status=$?
  case $status in 0 | 3) ;; *) echo "P9's dependency check failed (the error is above)."; return 1 ;; esac
  [ -n "$reasons" ] || return 0
  echo "P9 needs these on this machine:"
  printf '%s\n' "$reasons" | while IFS= read -r line; do need "${line#- }"; done
  # --root: the command with no sudo in it, as admin_run runs it.
  command=$("$node" scripts/deps.mjs "$@" --command --root) || { echo "P9's dependency check failed (the error is above)."; return 1; }
  admin_run "$command" || true
  "$node" scripts/deps.mjs "$@" >/dev/null && return 0
  echo "P9 cannot run without the ones above. Install them, then run this again."
  return 1
}

path_added=()
# Without Node v26.15.1 on PATH, P9 runs its own copy (place_node, above).
if [ "$(node --version 2>/dev/null || true)" != "v26.15.1" ]; then
  place_node
  export PATH="$share/$name/bin:$PATH"; path_added+=("$share/$name/bin")
fi
# Node itself needs libatomic1, which a minimal Ubuntu (a server image, a container) lacks; the desktop has it.
# Asked here, in the shell, because scripts/deps.mjs cannot run until Node does.
if ! node_error=$(node --version 2>&1 >/dev/null); then
  case "$node_error" in
    *libatomic.so.1*)
      echo "P9 needs this on this machine:"
      need "libatomic1: Node, which P9 runs on, cannot start without this system library."
      if command -v dnf >/dev/null && ! command -v apt-get >/dev/null; then command=$(p9_install_command " libatomic"); else command=$(p9_install_command " libatomic1"); fi
      if ! admin_run "$command" || ! node --version >/dev/null 2>&1; then
        echo "P9 cannot run without it. Install libatomic with your package manager, then run this again."; exit 1
      fi ;;
    *) echo "Node does not start: $node_error"; exit 1 ;;
  esac
fi
node=$(command -v node)
[ -n "$slim" ] || write_command "$node" "$background"
# U8: the slim Temporary P9 is built already; it needs tmux and the editor server, then start. The agents for this machine:
# only the ones the old install there had (kept, no download); the desktop fetches the ones the owner picks once connected.
if [ -n "$slim" ]; then
  "$node" scripts/agents.mjs --keep "$slim" || echo "P9 could not keep the agents from before; P9 downloads them again when you connect." 
  system_deps --headless || exit 1
  "$node" scripts/install-editor.mjs || echo "Dev Focus's editor server was not installed; Dev Focus offers Install the editor server."
  mkdir -p -- "$workspace"
  write_start
  exit 0
fi
# Only with node_modules here: a ~/p9 removed and installed again (the state folder kept) is a new install, not an update,
# or the daemon cannot load its packages and every start fails.
if [ -d node_modules ] && { [ -e "$HOME/.config/systemd/user/p9-foundation.service" ] || { [ -n "$background" ] && [ -e "$run_dir/background" ]; }; }; then
  # An update checks the system again: a new version can need something the old one did not. Node is in place by now
  # (above), so the check never skips. An install from before the editor server was part of it gets it now (issue #14);
  # one on the pinned release is left alone.
  system_deps --update ${headless:+--headless} || exit 1
  "$node" scripts/install-editor.mjs || echo "Dev Focus's editor server was not installed; Dev Focus offers Install the editor server."
  if [ -n "$background" ]; then write_start; echo "P9 is already installed here; a desktop's connect starts it."; exit 0; fi
  if [ -n "$headless" ]; then write_start; fi
  # The service names one Node by its version: point it at the one above. If that fails it says so, and P9 runs on as it was.
  "$node" scripts/service-node.mjs || true
  write_menu
  for f in AGENTS.md CLAUDE.md; do
    # The repository tracks both at its root since 0.1.9; a pull replaces an ignored local copy without asking.
    if [ -e "$f" ] && ! git ls-files --error-unmatch "$f" >/dev/null 2>&1; then
      echo "Before you update, move your own $f out of this folder: the update replaces it (see UPGRADE.md)."
    fi
  done
  echo "P9 is already installed. To update: git pull && pnpm install --frozen-lockfile && pnpm build && node scripts/service-node.mjs --restart"
  exit 0
fi
system_deps ${headless:+--headless} || exit 1

if ! command -v pnpm >/dev/null; then
  # A system Node installs global packages to /usr, which needs root; fall back to ~/.local.
  npm install -g pnpm@10.34.6 || npm install -g pnpm@10.34.6 --prefix "$HOME/.local"
  command -v pnpm >/dev/null || { export PATH="$HOME/.local/bin:$PATH"; path_added+=("$HOME/.local/bin"); }
fi
# --ignore-scripts skips package.json's postinstall, the one step that downloads Electron.
if [ -n "$headless" ]; then pnpm install --frozen-lockfile --ignore-scripts; else pnpm install --frozen-lockfile; fi
pnpm build
mkdir -p -- "$workspace"
if [ -n "$headless" ]; then write_start; fi
# Dev Focus's editor server (pinned and checked, threat model row 52). Headless too: a desktop in Server mode runs Dev Focus
# on the server's editor server. If it fails, Dev Focus offers the same install as a button. It runs before the service step, so a
# service step that stops the install cannot skip it.
node scripts/install-editor.mjs || echo "Dev Focus's editor server was not installed; Dev Focus offers Install the editor server."
if [ -n "$background" ]; then sh "$run_dir/start" up; else node scripts/install-service.mjs "$workspace"; write_command "$node" after; fi
write_menu
if [ ${#path_added[@]} -gt 0 ]; then
  new_path=$(IFS=:; echo "${path_added[*]}")
  echo "Add this line to ~/.bashrc so node and pnpm are found next time:  export PATH=\"$new_path:\$PATH\""
fi
if [ -n "$headless" ]; then
  echo "P9 runs on this server. Connect from a desktop's Settings > Server, or pair a phone with: node scripts/teh.mjs devices"
elif [ ${#path_added[@]} -gt 0 ]; then
  echo "Open P9:  export PATH=\"$new_path:\$PATH\" && cd $PWD && pnpm desktop --state \"\$XDG_RUNTIME_DIR/p9-foundation\""
else
  echo "Open P9:  cd $PWD && pnpm desktop --state \"\$XDG_RUNTIME_DIR/p9-foundation\""
fi
