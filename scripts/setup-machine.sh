#!/bin/sh
# Installs what flow needs on this machine. Safe to rerun: each tool is installed only when it is missing.
#   macOS:                      Homebrew packages, OrbStack for containers (it runs `flow stack` and the docker CLI).
#   Ubuntu, Debian:             apt packages, Docker Engine from Docker's own repository.
#   Fedora, RHEL (and Rocky,    dnf packages, Docker Engine from Docker's own repository; on Amazon Linux its own
#   AlmaLinux, CentOS Stream),  docker package (Docker's repository has none for it) with the compose plugin.
#   Amazon Linux 2023:
# Linux on x86_64 or arm64. Then git, Python 3, Node.js, the GitHub CLI, tmux, rsync, ffmpeg, Claude Code and the
# Codex CLI everywhere, and the Playwright MCP's own ffmpeg, which `flow test` needs to record video.
# Sign-ins are not done here: `flow machine add` runs them after this script, or run them yourself.
#
# Usage: setup-machine.sh [--dry-run] [--with-ngrok] [--only STEP]... [--json]
#
# For a program (the desktop app): --only runs just the named steps (repeatable), and --json prints one line per
# step on stdout, {"step", "state": ok|add|done|failed|note, "message"}, with the commands' own output on stderr.
# `add` is what --dry-run would install, `done` what it installed. Steps on macOS: homebrew (installed only when
# named; it asks for an administrator password), orbstack, git, python, node, gh, tmux, rsync, ffmpeg, ngrok,
# claude, codex, playwright-ffmpeg, path. On Linux: packages, docker, gh, node, ngrok, docker-group, claude, codex,
# playwright-ffmpeg, path, and docker-start (starts Docker; only when named). Everywhere, antigravity
# installs Google's Antigravity CLI and gemini the Gemini CLI, each only when named (for someone who chose it in the app's
# "Which AI tools do you use?"). `system` (only when named, everywhere)
# says which system this is, or fails naming what is supported. Homebrew's installer runs with NONINTERACTIVE=1, and
# sudo asks through SUDO_ASKPASS (sudo -A) when it is set. FLOW_OS_RELEASE names another os-release file (tests).
# --user NAME (Linux, run as root): the desktop app runs a whole step as root with pkexec (or sudo), so one password
# covers it, and sets up NAME: what is theirs (Claude Code and Antigravity in ~/.local/bin, Playwright's cache, the PATH lines, the
# docker group) is still installed as them, in their home.
set -eu

MAC_STEPS="system homebrew orbstack git python node gh tmux rsync ffmpeg ngrok claude codex antigravity gemini playwright-ffmpeg path"
LINUX_STEPS="system packages docker docker-start gh node ngrok docker-group claude codex antigravity gemini playwright-ffmpeg path"
OS_RELEASE="${FLOW_OS_RELEASE:-/etc/os-release}"
SUPPORTED="Debian, Ubuntu, Fedora, RHEL (or Rocky, AlmaLinux, CentOS Stream) and Amazon Linux 2023, on x86_64 or arm64"

usage() { echo "usage: $0 [--dry-run] [--with-ngrok] [--only STEP]... [--json] [--user NAME]" >&2; exit 2; }

DRY=0
NGROK=0
JSON=0
ONLY=""
FOR_USER=""
while [ $# -gt 0 ]; do
  case "$1" in
    --dry-run) DRY=1 ;;
    --with-ngrok) NGROK=1 ;;
    --json) JSON=1 ;;
    --only)
      [ $# -gt 1 ] || usage
      case " $MAC_STEPS $LINUX_STEPS " in *" $2 "*) ;; *) echo "unknown step: $2" >&2; usage ;; esac
      ONLY="$ONLY $2 "
      shift ;;
    --user)
      [ $# -gt 1 ] || usage
      FOR_USER="$2"
      shift ;;
    *) usage ;;
  esac
  shift
done

# A step runs when no --only names steps, or when it is named.
want() { [ -z "$ONLY" ] && return 0; named "$1"; }
named() { case "$ONLY" in *" $1 "*) return 0 ;; esac; return 1; }

if [ -n "${SUDO_ASKPASS:-}" ]; then SUDO_CMD="sudo -A"; else SUDO_CMD="sudo"; fi

# The home of the person being set up: their own, or with --user (root only) NAME's.
USER_HOME="$HOME"
if [ -n "$FOR_USER" ]; then
  [ "$(id -u)" = 0 ] || { echo "--user needs root (pkexec or sudo)" >&2; exit 2; }
  entry="$(getent passwd "$FOR_USER")" || { echo "no such user: $FOR_USER" >&2; exit 2; }
  USER_HOME="$(printf '%s' "$entry" | cut -d: -f6)"
  cd "$USER_HOME" 2>/dev/null || cd /
fi
# Who is being set up, and their groups (with --user, as the system has them now, a join included).
me() { if [ -n "$FOR_USER" ]; then printf '%s' "$FOR_USER"; else id -un; fi; }
my_groups() { if [ -n "$FOR_USER" ]; then id -nG "$FOR_USER"; else id -nG; fi; }
# A command as the person being set up: as is, or with --user as NAME, in their home.
as_user() {
  if [ -z "$FOR_USER" ]; then "$@"; return; fi
  runuser -u "$FOR_USER" -- env HOME="$USER_HOME" USER="$FOR_USER" LOGNAME="$FOR_USER" PATH="$PATH" "$@"
}

say() { printf '%s\n' "$*"; }
# What would have gone to the terminal goes to stderr under --json, so stdout holds only the step lines.
tell() { if [ "$JSON" = 1 ]; then say "$*" >&2; else say "$*"; fi; }

json_escape() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g' | tr -d '\000-\037'; }
emit() { printf '{"step": "%s", "state": "%s", "message": "%s"}\n' "$1" "$2" "$(json_escape "$3")"; }

# Under --json a step being added is reported once its commands have run: done, failed, or (dry run) add.
PSTEP=""
PMSG=""
PFAIL=0
FAILED=0
flush() {
  [ -n "$PSTEP" ] || return 0
  if [ "$DRY" = 1 ]; then emit "$PSTEP" add "$PMSG"
  elif [ "$PFAIL" = 1 ]; then emit "$PSTEP" failed "$PMSG"; FAILED=1
  else emit "$PSTEP" done "$PMSG"; fi
  PSTEP=""
}
ok() { step="$1"; shift; if [ "$JSON" = 1 ]; then flush; emit "$step" ok "$*"; else say "ok    $*"; fi; }
add() { step="$1"; shift; if [ "$JSON" = 1 ]; then flush; PSTEP="$step"; PMSG="$*"; PFAIL=0; else say "add   $*"; fi; }
note() { step="$1"; shift; if [ "$JSON" = 1 ]; then flush; emit "$step" note "$*"; fi; }

run() {
  if [ "$DRY" = 1 ]; then tell "  would run: $*"
  elif [ "$JSON" = 1 ]; then "$@" >&2 || PFAIL=1
  else "$@"; fi
}
# Runs a shell snippet (pipes, redirects) the same way.
run_sh() {
  if [ "$DRY" = 1 ]; then tell "  would run: $1"
  elif [ "$JSON" = 1 ]; then sh -c "$1" >&2 || PFAIL=1
  else sh -c "$1"; fi
}
have() { command -v "$1" >/dev/null 2>&1; }
# run and run_sh, as the person being set up.
run_mine() { if [ -n "$FOR_USER" ]; then run as_user "$@"; else run "$@"; fi; }
run_sh_mine() { if [ -n "$FOR_USER" ]; then run as_user sh -c "$1"; else run_sh "$1"; fi; }

PATH="$USER_HOME/.local/bin:$USER_HOME/bin:$PATH"
# pkexec's PATH leaves out /usr/local.
[ -z "$FOR_USER" ] || PATH="$PATH:/usr/local/sbin:/usr/local/bin"
export PATH

node_major() { node --version 2>/dev/null | sed -E 's/^v([0-9]+).*/\1/'; }

install_claude() {
  want claude || return 0
  if have claude; then ok claude "claude $(as_user claude --version 2>/dev/null | head -1)"; return; fi
  add claude "Claude Code (native installer, into ~/.local/bin)"
  run_sh_mine "curl -fsSL https://claude.ai/install.sh | bash"
}

# An npm tool, for every shell here. On a Mac whose npm keeps its tools in a folder only an administrator can write
# (Node from nodejs.org), into ~/.local instead, whose bin Flow looks in too: no password, and nothing to fix by hand.
npm_tool() {
  here="$(command -v npm || true)"
  here="${here%/*}"
  if [ "$(id -u)" = 0 ]; then run npm install -g "$1"
  elif [ "$(uname -s)" != Darwin ]; then run $SUDO_CMD npm install -g "$1"
  elif [ -z "$here" ] || takes_npm "${here%/*}" || takes_npm "$(npm prefix -g 2>/dev/null)"; then run npm install -g "$1"
  else run npm install -g --prefix "$USER_HOME/.local" "$1"; fi
}
# Whether npm can put a tool under $1: its bin and its lib/node_modules, or the folders they would be made in.
takes_npm() {
  [ -d "$1" ] || return 1
  for d in "$1/bin" "$1/lib/node_modules"; do
    while [ ! -e "$d" ]; do d="${d%/*}"; done
    [ -w "$d" ] || return 1
  done
}

install_codex() {
  want codex || return 0
  if have codex; then ok codex "codex $(as_user codex --version 2>/dev/null | head -1)"; return; fi
  add codex "Codex CLI (npm package @openai/codex)"
  npm_tool @openai/codex
}

# Only when named: Flow's own setup never adds a third AI tool nobody chose.
# Google's installer, which checks what it downloads, into ~/.local/bin. Its last step adds lines to every shell profile
# it finds, wherever it installs; Flow's own `path` step does that part, so the installer gets a home folder of its own.
install_antigravity() {
  named antigravity || return 0
  if have agy; then ok antigravity "agy $(as_user agy --version 2>/dev/null | head -1)"; return; fi
  add antigravity "Antigravity (Google's installer, into ~/.local/bin)"
  run_sh_mine 'd="$(mktemp -d)" && mkdir -p "$HOME/.local/bin" && curl -fsSL -o "$d/install.sh" https://antigravity.google/cli/install.sh && HOME="$d" bash "$d/install.sh" --dir "$HOME/.local/bin"; rc=$?; rm -rf "$d"; exit $rc'
}

install_gemini() {
  named gemini || return 0
  if have gemini; then ok gemini "gemini $(as_user gemini --version 2>/dev/null | head -1)"; return; fi
  if have node && ! [ "$(node_major)" -ge 20 ] 2>/dev/null; then
    why="Gemini CLI needs Node 20 or newer, and this has $(node --version 2>/dev/null). Update Node, then try again."
    if [ "$JSON" = 1 ]; then flush; emit gemini failed "$why"; FAILED=1; else say "$why"; fi
    return
  fi
  add gemini "Gemini CLI (npm package @google/gemini-cli)"
  npm_tool @google/gemini-cli
}

# `flow machine add` copies this script to the new machine on its own, so it carries the Playwright MCP version
# instead of reading config.defaults.json; tests/unit_test.py checks the two match.
PLAYWRIGHT_MCP="@playwright/mcp@0.0.86"

# The Playwright MCP writes video only with its own ffmpeg build, kept in Playwright's cache.
install_playwright_ffmpeg() {
  want playwright-ffmpeg || return 0
  cache="${PLAYWRIGHT_BROWSERS_PATH:-}"
  if [ -z "$cache" ] || [ "$cache" = 0 ]; then
    if [ "$(uname -s)" = Darwin ]; then cache="$HOME/Library/Caches/ms-playwright"; else cache="$USER_HOME/.cache/ms-playwright"; fi
  fi
  if ls -d "$cache"/ffmpeg-* >/dev/null 2>&1; then ok playwright-ffmpeg "Playwright's ffmpeg"; return; fi
  add playwright-ffmpeg "Playwright's ffmpeg ($PLAYWRIGHT_MCP), for flow test videos"
  run_mine npx -y "$PLAYWRIGHT_MCP" install-browser ffmpeg
}

# Puts ~/bin (where install.sh links `flow`) and ~/.local/bin (Claude Code) on PATH for login shells.
add_path_line() {
  want path || return 0
  file="$1"
  line='export PATH="$HOME/bin:$HOME/.local/bin:$PATH"'
  if [ -f "$file" ] && grep -qF "$line" "$file"; then
    if [ "$JSON" = 1 ]; then ok path "~/bin and ~/.local/bin on PATH in $file"; fi
    return
  fi
  add path "~/bin and ~/.local/bin to PATH in $file"
  run_sh_mine "printf '\n%s\n' '$line' >> '$file'"
}

BREW_STEPS="orbstack git python node gh tmux rsync ffmpeg ngrok"

setup_macos() {
  needs_brew=0
  for s in $BREW_STEPS; do if want "$s"; then needs_brew=1; fi; done
  if have brew; then
    if [ "$JSON" = 1 ] && want homebrew; then ok homebrew "Homebrew"; fi
  elif named homebrew; then
    add homebrew "Homebrew (it asks for an administrator password)"
    run_sh 'NONINTERACTIVE=1 /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
    for d in /opt/homebrew/bin /usr/local/bin; do
      if [ -x "$d/brew" ]; then PATH="$d:$PATH"; export PATH; break; fi
    done
  elif [ "$needs_brew" = 1 ]; then
    if [ "$JSON" = 1 ]; then
      emit homebrew failed "Homebrew is missing; install it first with --only homebrew (it asks for your password)"
      exit 1
    fi
    say "Homebrew is missing. Install it first (it asks for your password), then rerun this script:"
    say '  /bin/bash -c "$(curl -fsSL https://raw.githubusercontent.com/Homebrew/install/HEAD/install.sh)"'
    exit 1
  fi
  if want orbstack; then
    if [ -d /Applications/OrbStack.app ]; then
      ok orbstack "OrbStack"
    else
      add orbstack "OrbStack (containers for flow stack and the docker CLI)"
      run brew install --cask orbstack
    fi
    if [ -d /Applications/Docker.app ]; then
      if [ "$JSON" = 1 ]; then
        note orbstack "Docker Desktop is also installed. Only one of them owns the docker CLI: open OrbStack and let it take over (it can import Docker Desktop's containers and volumes), then quit Docker Desktop."
      else
        say "note  Docker Desktop is also installed. Only one of them owns the docker CLI: open OrbStack and let it"
        say "      take over (it can import Docker Desktop's containers and volumes), then quit Docker Desktop."
      fi
    fi
  fi
  for pkg in git python node gh tmux rsync ffmpeg; do
    want "$pkg" || continue
    cmd="$pkg"
    [ "$pkg" = python ] && cmd=python3
    if have "$cmd" && { [ "$pkg" != rsync ] || rsync --version 2>/dev/null | grep -q 'rsync  version 3'; }; then
      ok "$pkg" "$pkg"
    else
      add "$pkg" "$pkg"
      run brew install "$pkg"
    fi
  done
  if { [ "$NGROK" = 1 ] && want ngrok; } || named ngrok; then
    if have ngrok; then ok ngrok "ngrok"; else add ngrok "ngrok"; run brew install ngrok; fi
  fi
  install_claude
  install_codex
  install_antigravity
  install_gemini
  install_playwright_ffmpeg
  add_path_line "$HOME/.zprofile"
  if [ "$DRY" = 0 ] && want orbstack && [ -d /Applications/OrbStack.app ] && ! docker info >/dev/null 2>&1; then
    if [ "$JSON" = 1 ]; then
      note orbstack "open OrbStack once (open -a OrbStack) to finish its setup; flow stack needs it running."
    else
      say "note  open OrbStack once (open -a OrbStack) to finish its setup; flow stack needs it running."
    fi
  fi
}

setup_debian() {
  if [ "$(id -u)" = 0 ]; then SUDO=""; else SUDO="$SUDO_CMD"; fi
  . "$OS_RELEASE"
  # Docker's repository exists only for debian and ubuntu, so a derivative (Pop!_OS, Mint) uses its parent's.
  case " $ID " in
    " debian "|" ubuntu ") DOCKER_DISTRO="$ID" ;;
    *) case " ${ID_LIKE:-} " in *" ubuntu "*) DOCKER_DISTRO=ubuntu ;; *) DOCKER_DISTRO=debian ;; esac ;;
  esac
  export DEBIAN_FRONTEND=noninteractive
  if want packages; then
    base="ca-certificates curl gnupg git python3 tmux rsync ffmpeg"
    missing=""
    for pkg in $base; do
      dpkg -s "$pkg" >/dev/null 2>&1 || missing="$missing $pkg"
    done
    if [ -n "$missing" ]; then
      add packages "${missing# }"
      run $SUDO apt-get update -qq
      run $SUDO apt-get install -y -qq $missing
    else
      ok packages "git, python3, tmux, rsync, ffmpeg, curl"
    fi
  fi
  if want docker || want gh || want node || named ngrok || { [ "$NGROK" = 1 ] && want ngrok; }; then
    run $SUDO install -d -m 0755 /etc/apt/keyrings
  fi
  added_repo=0
  docker_pkgs=""
  if want docker; then
    if have docker && docker compose version >/dev/null 2>&1; then
      ok docker "Docker Engine $(docker --version | sed -E 's/Docker version ([^,]+).*/\1/') with compose"
    else
      add docker "Docker Engine (Docker's apt repository: docker-ce, buildx, compose)"
      run_sh "curl -fsSL https://download.docker.com/linux/$DOCKER_DISTRO/gpg | $SUDO gpg --dearmor --yes -o /etc/apt/keyrings/docker.gpg"
      run_sh "echo \"deb [arch=\$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.gpg] https://download.docker.com/linux/$DOCKER_DISTRO $VERSION_CODENAME stable\" | $SUDO tee /etc/apt/sources.list.d/docker.list >/dev/null"
      docker_pkgs="docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin"
      added_repo=1
    fi
  fi
  gh_pkg=""
  if want gh; then
    if have gh; then
      ok gh "gh"
    else
      add gh "GitHub CLI (cli.github.com apt repository)"
      run_sh "curl -fsSL https://cli.github.com/packages/githubcli-archive-keyring.gpg | $SUDO tee /etc/apt/keyrings/githubcli-archive-keyring.gpg >/dev/null"
      run $SUDO chmod go+r /etc/apt/keyrings/githubcli-archive-keyring.gpg
      run_sh "echo \"deb [arch=\$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/githubcli-archive-keyring.gpg] https://cli.github.com/packages stable main\" | $SUDO tee /etc/apt/sources.list.d/github-cli.list >/dev/null"
      gh_pkg="gh"
      added_repo=1
    fi
  fi
  node_pkg=""
  if want node; then
    if have node && [ "$(node_major)" -ge 20 ] 2>/dev/null; then
      ok node "node $(node --version)"
    else
      add node "Node.js 22 (NodeSource apt repository)"
      run_sh "curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key | $SUDO gpg --dearmor --yes -o /etc/apt/keyrings/nodesource.gpg"
      run_sh "echo 'deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_22.x nodistro main' | $SUDO tee /etc/apt/sources.list.d/nodesource.list >/dev/null"
      node_pkg="nodejs"
      added_repo=1
    fi
  fi
  ngrok_pkg=""
  if { [ "$NGROK" = 1 ] && want ngrok; } || named ngrok; then
    if have ngrok; then
      ok ngrok "ngrok"
    else
      add ngrok "ngrok (ngrok's apt repository)"
      run_sh "curl -fsSL https://ngrok-agent.s3.amazonaws.com/ngrok.asc | $SUDO tee /etc/apt/trusted.gpg.d/ngrok.asc >/dev/null"
      run_sh "echo 'deb https://ngrok-agent.s3.amazonaws.com buster main' | $SUDO tee /etc/apt/sources.list.d/ngrok.list >/dev/null"
      ngrok_pkg="ngrok"
      added_repo=1
    fi
  fi
  if [ "$added_repo" = 1 ]; then
    # The packages of every repository added above install together, as the last step that added one.
    run $SUDO apt-get update -qq
    run $SUDO apt-get install -y -qq $docker_pkgs $gh_pkg $node_pkg $ngrok_pkg
  fi
  if want docker-group && { [ -n "$SUDO" ] || [ -n "$FOR_USER" ]; } && have docker && ! my_groups | grep -qw docker; then
    add docker-group "$(me) to the docker group (takes effect at your next login)"
    run $SUDO usermod -aG docker "$(me)"
  fi
  start_docker
  docker_socket_access
  install_claude
  install_codex
  install_antigravity
  install_gemini
  install_playwright_ffmpeg
  add_path_line "$USER_HOME/.bashrc"
  add_path_line "$USER_HOME/.profile"
}

# Starts Docker and keeps it starting at boot, when named: what `flow doctor` offers when Docker is installed but not
# answering. Whether it runs is asked of systemd, since docker itself does not answer a user outside the docker group.
start_docker() {
  named docker-start || return 0
  if ! have docker; then
    if [ "$JSON" = 1 ]; then flush; emit docker-start failed "Docker is not installed yet; install it first (the docker step)."; FAILED=1
    else say "Docker is not installed yet; install it first (the docker step)."; fi
    return 0
  fi
  # systemd only when it runs this machine (sd_booted: /run/systemd/system; FLOW_SYSTEMD_DIR for tests); a container
  # or WSL can have systemctl without it, and there `service` starts Docker.
  if have systemctl && [ -d "${FLOW_SYSTEMD_DIR:-/run/systemd/system}" ]; then
    if systemctl is-active --quiet docker 2>/dev/null; then ok docker-start "Docker is running"; return; fi
    add docker-start "Start Docker, and start it at boot (systemctl enable --now docker)"
    run $SUDO systemctl enable --now docker
  else
    if $SUDO service docker status >/dev/null 2>&1; then ok docker-start "Docker is running"; return; fi
    add docker-start "Start Docker (service docker start)"
    run $SUDO service docker start
  fi
}

# Joining the docker group takes effect at the next login, so until then docker refuses this user: when docker-group
# is named and that is so, the socket's access list lets this user in now (the desktop app's setup, with no new login
# coming). It lasts until Docker restarts, by which time the group holds.
docker_socket_access() {
  named docker-group || return 0
  { [ -n "$SUDO" ] || [ -n "$FOR_USER" ]; } && have docker && have setfacl && [ -S /var/run/docker.sock ] || return 0
  if [ -n "$FOR_USER" ]; then
    # Their session started before any join (a new login would have the group), so only the list tells.
    getfacl -p /var/run/docker.sock 2>/dev/null | grep -q "^user:$FOR_USER:rw" && return 0
  else
    id -nG | grep -qw docker && return 0
    docker info >/dev/null 2>&1 && return 0
  fi
  add docker-group "Let $(me) use Docker now, before the next login (setfacl on /var/run/docker.sock)"
  run $SUDO setfacl -m "u:$(me):rw" /var/run/docker.sock
}

# Fedora, RHEL and its rebuilds, Amazon Linux 2023: dnf (yum where there is no dnf), Docker's own repository, or
# Amazon Linux's docker package where Docker publishes none.
setup_dnf() {
  if [ "$(id -u)" = 0 ]; then SUDO=""; else SUDO="$SUDO_CMD"; fi
  . "$OS_RELEASE"
  if have dnf; then PKG=dnf; else PKG=yum; fi
  case " $ID ${ID_LIKE:-} " in
    *" amzn "*) DOCKER_REPO="" ;;
    " fedora "*) DOCKER_REPO=fedora ;;
    " rhel "*) DOCKER_REPO=rhel ;;
    *) DOCKER_REPO=centos ;;
  esac
  if want packages; then
    missing=""
    for pkg in git python3 tmux rsync; do
      rpm -q "$pkg" >/dev/null 2>&1 || missing="$missing $pkg"
    done
    # Amazon Linux and Fedora ship curl-minimal, which a full curl conflicts with: any curl will do.
    have curl || missing="$missing curl"
    # ffmpeg is in Fedora as ffmpeg-free; RHEL and Amazon Linux have none without third-party repositories.
    if ! have ffmpeg && [ "$ID" = fedora ]; then missing="$missing ffmpeg-free"; fi
    if [ -n "$missing" ]; then
      add packages "${missing# }"
      run $SUDO $PKG install -y -q $missing
    else
      ok packages "git, python3, tmux, rsync, curl"
    fi
    if ! have ffmpeg && [ "$ID" != fedora ]; then
      note packages "ffmpeg is not in ${NAME:-this Linux}'s own packages; flow test videos keep their pauses without it."
    fi
  fi
  if want docker; then
    if have docker && docker compose version >/dev/null 2>&1; then
      ok docker "Docker Engine $(docker --version | sed -E 's/Docker version ([^,]+).*/\1/') with compose"
    elif [ -z "$DOCKER_REPO" ]; then
      add docker "Docker (Amazon Linux's docker package) with the compose plugin"
      have docker || run $SUDO $PKG install -y -q docker
      run $SUDO install -d -m 0755 /usr/local/lib/docker/cli-plugins
      run_sh "curl -fsSL https://github.com/docker/compose/releases/latest/download/docker-compose-linux-\$(uname -m) | $SUDO tee /usr/local/lib/docker/cli-plugins/docker-compose >/dev/null"
      run $SUDO chmod +x /usr/local/lib/docker/cli-plugins/docker-compose
      run $SUDO systemctl enable --now docker
    else
      add docker "Docker Engine (Docker's $DOCKER_REPO repository: docker-ce, buildx, compose)"
      run_sh "curl -fsSL https://download.docker.com/linux/$DOCKER_REPO/docker-ce.repo | $SUDO tee /etc/yum.repos.d/docker-ce.repo >/dev/null"
      run $SUDO $PKG install -y -q docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
      run $SUDO systemctl enable --now docker
    fi
  fi
  start_docker
  docker_socket_access
  if want gh; then
    if have gh; then
      ok gh "gh"
    else
      add gh "GitHub CLI (cli.github.com rpm repository)"
      run_sh "curl -fsSL https://cli.github.com/packages/rpm/gh-cli.repo | $SUDO tee /etc/yum.repos.d/gh-cli.repo >/dev/null"
      run $SUDO $PKG install -y -q gh
    fi
  fi
  if want node; then
    if have node && [ "$(node_major)" -ge 20 ] 2>/dev/null; then
      ok node "node $(node --version)"
    else
      add node "Node.js 22 (NodeSource rpm repository)"
      run_sh "curl -fsSL https://rpm.nodesource.com/setup_22.x | $SUDO bash -"
      run $SUDO $PKG install -y -q nodejs
    fi
  fi
  if { [ "$NGROK" = 1 ] && want ngrok; } || named ngrok; then
    if have ngrok; then
      ok ngrok "ngrok"
    else
      # ngrok publishes no rpm repository: its own build, from the archive for this processor.
      case "$(uname -m)" in aarch64|arm64) NGROK_ARCH=arm64 ;; *) NGROK_ARCH=amd64 ;; esac
      add ngrok "ngrok (ngrok's own build, into /usr/local/bin)"
      run_sh "curl -fsSL https://bin.equinox.io/c/bNyj1mQVY4c/ngrok-v3-stable-linux-$NGROK_ARCH.tgz | $SUDO tar -xz -C /usr/local/bin ngrok"
    fi
  fi
  if want docker-group && { [ -n "$SUDO" ] || [ -n "$FOR_USER" ]; } && have docker && ! my_groups | grep -qw docker; then
    add docker-group "$(me) to the docker group (takes effect at your next login)"
    run $SUDO usermod -aG docker "$(me)"
  fi
  install_claude
  install_codex
  install_antigravity
  install_gemini
  install_playwright_ffmpeg
  add_path_line "$USER_HOME/.bashrc"
  add_path_line "$USER_HOME/.bash_profile"
}

# Which kind of Linux this is, from os-release: debian (apt), rhel (dnf), or nothing (not supported).
linux_family() {
  [ -f "$OS_RELEASE" ] || return 0
  # In a subshell, so os-release's names stay out of this script.
  ( . "$OS_RELEASE"
    case " ${ID:-} ${ID_LIKE:-} " in
      *" debian "*|*" ubuntu "*) echo debian ;;
      *" fedora "*|*" rhel "*|*" centos "*|*" amzn "*) echo rhel ;;
    esac )
}

# What this system is, in a line: "Ubuntu 24.04 LTS · x86_64".
linux_name() {
  if [ -f "$OS_RELEASE" ]; then
    ( . "$OS_RELEASE"; printf '%s' "${PRETTY_NAME:-${NAME:-Linux}}" )
  else
    printf 'Linux'
  fi
}

unsupported() {
  if [ "$JSON" = 1 ]; then
    emit system failed "$1 Flow sets up $SUPPORTED."
    exit 1
  fi
  say "$1 Flow sets up $SUPPORTED, so install these yourself: Docker Engine with compose, git,"
  say "python3, Node.js 20+, gh, tmux, rsync, ffmpeg, Claude Code (curl -fsSL https://claude.ai/install.sh | bash) and"
  say "Codex (npm install -g @openai/codex). Then run flow doctor."
  exit 1
}

case "$(uname -s)" in
  Darwin)
    if [ "$JSON" = 1 ] && named system; then
      v="$(sw_vers -productVersion 2>/dev/null || true)"
      emit system ok "macOS${v:+ $v} · $(uname -m)"
    fi
    setup_macos ;;
  Linux)
    arch="$(uname -m)"
    case "$arch" in
      x86_64|aarch64|arm64) ;;
      *) unsupported "This machine's processor is $arch." ;;
    esac
    family="$(linux_family)"
    [ -n "$family" ] || unsupported "This is $(linux_name)."
    if [ "$JSON" = 1 ] && named system; then emit system ok "$(linux_name) · $arch"; fi
    if [ "$family" = debian ]; then setup_debian; else setup_dnf; fi
    ;;
  *)
    if [ "$JSON" = 1 ]; then emit system failed "flow runs on macOS and Linux; this is $(uname -s)."; exit 1; fi
    say "flow runs on macOS and Linux; this is $(uname -s)." >&2; exit 1 ;;
esac
if [ "$JSON" = 1 ]; then
  flush
  exit "$FAILED"
fi
say "done  Next: sign in to gh, claude and codex if you have not (flow machine add does it for you), then flow doctor."
