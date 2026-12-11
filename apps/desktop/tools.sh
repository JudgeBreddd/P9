# What P9's install needs from the system before Node exists, and the admin step for it (threat model row I2). POSIX sh:
# install.sh sources it, the desktop's remote install script runs it before it unpacks anything (tar and gzip come first),
# and ~/.local/share/p9/run/start carries it for Keep it running. It sits in apps/desktop because a packaged app ships that.

# p9_tools [slim]: sets P9_TOOLS_NEED (one "name: reason" line per missing tool) and P9_TOOLS_PACKAGES (" pkg pkg").
# slim: the small Temporary P9 (U8), which has no source and so no git.
p9_tools() {
  P9_TOOLS_NEED= P9_TOOLS_PACKAGES= p9_g=git
  if [ "${1:-}" = slim ]; then p9_g=; fi
  for p9_t in $p9_g systemctl systemd-run sha256sum tar gzip flock setsid curl; do
    case $p9_t in
      curl) { command -v curl || command -v wget; } >/dev/null 2>&1 && continue ;; # Ubuntu Desktop has wget and not curl
      *) command -v "$p9_t" >/dev/null 2>&1 && continue ;;
    esac
    case $p9_t in
      git) p9_p=git p9_w="P9's source and its updates come with git." ;;
      systemctl | systemd-run) p9_p=systemd p9_w="P9 runs as this user's service, and runs each agent command inside its own limits." ;;
      sha256sum) p9_p=coreutils p9_w="P9 checks each download against its pinned checksum." ;;
      tar | gzip) p9_p=$p9_t p9_w="P9 and Node arrive as a compressed archive." ;;
      flock | setsid) p9_p=util-linux p9_w="P9 starts its background process with it, and checks whether one runs." ;;
      curl) p9_p=curl p9_w="P9 downloads Node with it." ;;
    esac
    P9_TOOLS_NEED="$P9_TOOLS_NEED$p9_t: $p9_w
"
    case " $P9_TOOLS_PACKAGES " in *" $p9_p "*) ;; *) P9_TOOLS_PACKAGES="$P9_TOOLS_PACKAGES $p9_p" ;; esac
  done
}

# p9_service_start: the ExecStart P9's user service runs, the last one of its unit and then its drop-ins, in name order.
# Fails with no unit. ponytail: plain "ExecStart=" lines as install-service.mjs writes them, in the user unit folder only;
# teh.mjs useInstalledDaemon reads the full syntax. A path with % $ " or \ in it (the unit escapes them) is not matched.
# || : because cat fails on a drop-in glob that matches nothing, and install.sh runs with pipefail.
p9_service_start() {
  p9_u="$HOME/.config/systemd/user/p9-foundation.service"
  [ -f "$p9_u" ] || return 1
  cat -- "$p9_u" "$p9_u.d"/*.conf 2>/dev/null | grep '^ExecStart=.' | tail -n 1 || :
}

# p9_runs_other ROOT: P9's user service runs a P9 other than the one in ROOT: its ExecStart names neither ROOT's
# apps/server/main.mjs nor that of ROOT's real path (install-service.mjs writes Node's real path; a home behind a symlink
# differs). No unit, or a unit whose main.mjs is gone: false (no P9 owns the service).
p9_runs_other() {
  p9_l=$(p9_service_start) || return 1
  [ -n "$p9_l" ] || return 1
  case $p9_l in *'/apps/server/main.mjs"'*) p9_m=${p9_l%%'/apps/server/main.mjs"'*}; [ -f "${p9_m##*\"}/apps/server/main.mjs" ] || return 1 ;; esac
  case $p9_l in *"\"$1/apps/server/main.mjs\""*) return 1 ;; esac
  p9_r=$(cd -- "$1" 2>/dev/null && pwd -P) || return 0
  case $p9_l in *"\"$p9_r/apps/server/main.mjs\""*) return 1 ;; esac
}

# p9_install_command " pkg pkg": the package manager's command, with no sudo in it (p9_admin runs it as admin). Empty when
# this machine has none P9 knows.
p9_install_command() {
  if command -v apt-get >/dev/null 2>&1; then echo "apt-get update; apt-get install -y$1"
  elif command -v dnf >/dev/null 2>&1; then echo "dnf install -y$1"
  elif command -v zypper >/dev/null 2>&1; then echo "zypper install -y$1"
  fi
}

# The admin password the person typed into the app: read from stdin (IFS= read -r p9_pw, the first line), never an
# argument or the environment. printf is a shell builtin, so the password is in no process's command line; sudo prints
# no prompt (-p ''), and nothing here prints it. Checked once: P9_ADMIN wrong-password (exit 6) or not-allowed (exit 7).
p9_sudo_check() {
  [ -z "${p9_sudo_ok:-}" ] || return 0
  command -v sudo >/dev/null 2>&1 || { echo "P9_ADMIN not-allowed"; exit 7; }
  if p9_e=$(printf '%s\n' "$p9_pw" | LC_ALL=C sudo -S -k -p '' -v 2>&1); then p9_sudo_ok=1; return 0; fi
  case $p9_e in *sudoers* | *"may not run sudo"* | *"not allowed to"*) echo "P9_ADMIN not-allowed"; exit 7 ;; esac
  echo "P9_ADMIN wrong-password"; exit 6
}
# p9_admin COMMAND: runs COMMAND as admin, the same string the app showed (it has no sudo in it), after printing it. COMMAND
# is its own argument to sh, and its stdin is closed, so the password line sudo reads never reaches the command.
p9_admin() {
  p9_sudo_check
  echo "P9_ADMIN running $1"
  printf '%s\n' "$p9_pw" | sudo -S -p '' -- sh -c 'exec </dev/null; eval "$1"' p9-admin "$1"
}
