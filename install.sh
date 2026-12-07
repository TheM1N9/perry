#!/bin/sh
# Perry installer for macOS and Linux (and WSL).
#
#   curl -fsSL https://raw.githubusercontent.com/TheM1N9/perry/main/install.sh | sh
#
# It installs Perry prebuilt: the release for this computer (the dashboard, its
# server, the runner and the perry command, with a Node.js of their own), from
# GitHub, checked against its SHA-256, into ~/.perry/runtime/versions/<version>,
# with ~/.perry/runtime/current linking to it and the perry command in
# ~/.perry/bin. Nothing is compiled and nothing else is installed, none of it
# needing root. PERRY_CHANNEL picks the release: nightly (the default, built
# from main) or stable. Then it runs `perry setup`, which sets up a Telegram bot if you want
# one, asks which engine Perry thinks with (Codex, Claude Code, Grok Build or
# Antigravity: it never picks one for you) and offers to install and sign in
# to it, keeps your data in ~/.perry, starts Perry in the background and opens
# the dashboard. Safe to run again: it installs the newest release and starts
# Perry on it, keeping the one before.
#
# From source instead, a checkout of Perry that you can change (--source, or
# PERRY_SOURCE=1): it uses the Node.js, pnpm and Bun you already have, wherever
# your shell or a version manager keeps them, and installs only what is missing.
# A Node older than Perry needs is left alone: Perry gets its own copy in
# ~/.perry/node. It gets Perry into ~/perry and installs its packages, then runs
# perry setup the same way. A checkout from an earlier run is updated from
# source, and PERRY_DIR, PERRY_REPO and PERRY_BRANCH, which change where it goes
# and what it fetches, mean from source too. --engine (or PERRY_ENGINE) chooses the default engine without
# asking: codex, claude, cursor or another engine INSTALL.md lists. With it, an install with no
# terminal to ask in sets up too:
#
#   curl -fsSL https://raw.githubusercontent.com/TheM1N9/perry/main/install.sh | sh -s -- --engine claude
#
# The dashboard listens on this computer alone unless you let your phone and
# other computers in; perry setup asks. --lan (or PERRY_LAN=1) lets them in
# without asking, --no-lan (PERRY_LAN=0) keeps it to this computer, and with
# no one to ask it stays on this computer. PERRY_HOST=0.0.0.0 in Perry's
# .env.local turns it on later.
#
# PERRY_NO_SETUP=1 stops after installing, with the perry command linked.
#
# Just the desktop pet, on another computer, for the Perry on your main one
# (its Settings → Desktop pet → Add a computer shows this line, with its own
# address and a pairing code):
#
#   curl -fsSL https://raw.githubusercontent.com/TheM1N9/perry/main/install.sh | PERRY_PET='http://192.168.1.20:7377 ABCD-EFGH' sh
#
# That needs only Git, Node.js and pnpm, gets only the pet's folder of Perry
# into ~/perry-pet, installs Electron there, and pairs it (pet/connect.js).
# The Perry it pairs with must let other computers in (PERRY_HOST=0.0.0.0).

set -eu

# --engine <name> is PERRY_ENGINE, and --lan or --no-lan PERRY_LAN, which perry setup reads.
while [ $# -gt 0 ]; do
  case "$1" in
    --engine) [ $# -ge 2 ] || { printf '  --engine needs a name: codex, claude, cursor or another engine INSTALL.md lists.\n'; exit 1; }; PERRY_ENGINE=$2; export PERRY_ENGINE; shift 2 ;;
    --engine=*) PERRY_ENGINE=${1#--engine=}; export PERRY_ENGINE; shift ;;
    --lan) PERRY_LAN=1; export PERRY_LAN; shift ;;
    --no-lan) PERRY_LAN=0; export PERRY_LAN; shift ;;
    --source) PERRY_SOURCE=1; shift ;;
    *) printf '  Unknown option: %s\n' "$1"; exit 1 ;;
  esac
done

REPO="${PERRY_REPO:-https://github.com/TheM1N9/perry.git}"
BRANCH="${PERRY_BRANCH:-main}"
PET="${PERRY_PET:-}"
if [ -n "$PET" ]; then DIR="${PERRY_DIR:-$HOME/perry-pet}"; else DIR="${PERRY_DIR:-$HOME/perry}"; fi
PERRY_HOME="${PERRY_HOME:-$HOME/.perry}"
# Node and npm packages Perry installs itself live here, so nothing needs sudo.
LOCAL_NODE="$PERRY_HOME/node"
LOCAL_NPM="$PERRY_HOME/npm"

ok() { printf '  \033[32m%s\033[0m\n' "$*"; }
TOOLS=""
found() { TOOLS="${TOOLS:+$TOOLS, }$*"; }
added() { found "$* (new)"; }
note() { printf '  \033[2m%s\033[0m\n' "$*"; }
run_step() {
  note "$1..."
  shift
  "$@"
}
fail() { printf '\n  \033[31m%s\033[0m\n  \033[2mFix that, then run the installer again; it picks up where it stopped.\033[0m\n\n' "$*"; exit 1; }
has() { command -v "$1" >/dev/null 2>&1; }
# After everything already here, so a tool you have always wins over one this script adds.
add_path() { case ":$PATH:" in *":$1:"*) ;; *) PATH="$PATH:$1" ;; esac; }

# The first with full-text search in its SQLite; no 23 has it.
NODE_OK_JS='const [a,b]=process.versions.node.split(".").map(Number);process.exit(a>23||(a===22&&b>=16)?0:1)'
node_ok() { has node && node -e "$NODE_OK_JS" 2>/dev/null; }

# Tools you already have, where a version manager or your shell's startup files keep them rather than
# the PATH this script was started with: Homebrew, Bun, pnpm, Volta, asdf, mise, fnm, nvm, and npm's
# own global folder. Looked for before anything is installed, so nothing you have is installed twice.
find_existing() {
  for d in /opt/homebrew/bin /usr/local/bin "$HOME/.local/bin" "$HOME/.bun/bin" "$HOME/.volta/bin" \
    "$HOME/.asdf/shims" "$HOME/.local/share/mise/shims" "$HOME/.local/share/pnpm" "$HOME/Library/pnpm" \
    "$HOME/.local/share/fnm/aliases/default/bin" "$HOME/Library/Application Support/fnm/aliases/default/bin"; do
    [ -d "$d" ] && add_path "$d"
  done
  # An nvm-installed Node new enough for Perry, if the one on PATH is not.
  if ! node_ok; then
    for d in "$HOME"/.nvm/versions/node/*/bin; do
      [ -x "$d/node" ] && "$d/node" -e "$NODE_OK_JS" 2>/dev/null && { add_path "$d"; break; }
    done
  fi
  if has npm; then prefix=$(npm prefix -g 2>/dev/null) && [ -d "$prefix/bin" ] && add_path "$prefix/bin"; fi
  export PATH
}

# Node's own build for this machine, checked against its published SHA-256, into ~/.perry/node.
install_node() {
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) fail "Unsupported system: $(uname -s). On Windows, use install.ps1." ;; esac
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) fail "Unsupported processor: $(uname -m)." ;; esac
  base="https://nodejs.org/dist/latest-v22.x"
  line=$(curl -fsSL "$base/SHASUMS256.txt" | grep " node-v.*-$os-$arch.tar.gz\$") || fail "Could not find Node.js for $os-$arch."
  sum=${line%% *}; file=${line##* }
  tmp=$(mktemp -d)
  if [ -t 2 ]; then set -- --progress-bar; else set -- --silent; fi
  curl -fSL "$@" "$base/$file" -o "$tmp/$file" || fail "Could not download Node.js."
  if has sha256sum; then got=$(sha256sum "$tmp/$file" | cut -d' ' -f1); else got=$(shasum -a 256 "$tmp/$file" | cut -d' ' -f1); fi
  [ "$got" = "$sum" ] || fail "The Node.js download did not match its checksum."
  rm -rf "$LOCAL_NODE"; mkdir -p "$LOCAL_NODE"
  tar -xzf "$tmp/$file" -C "$LOCAL_NODE" --strip-components=1
  rm -rf "$tmp"
}

# The pnpm Perry's lockfiles are written with: packageManager in the folder's package.json. Asked from inside that
# folder, Corepack and pnpm 10 switch to it themselves; asked from anywhere else, Corepack fetches its own newest pnpm
# instead (a fresh install once got pnpm 12 that way). A pnpm that still answers otherwise, or none at all, gets the
# pinned one in Perry's npm folder, used for the rest of this script; yours stays the one your terminal runs.
use_pinned_pnpm() {
  want=$(node -p 'JSON.parse(require("fs").readFileSync(process.argv[1], "utf8")).packageManager.replace(/^pnpm@/, "")' "$1/package.json" 2>/dev/null) \
    || fail "Could not read the pnpm version in $1/package.json."
  [ -n "$want" ] || fail "Could not read the pnpm version in $1/package.json."
  have=$(cd "$1" && COREPACK_ENABLE_DOWNLOAD_PROMPT=0 pnpm --version </dev/null 2>/dev/null) || have=""
  if [ "$have" = "$want" ]; then ok "pnpm $have"; return; fi
  pnpm() { "$LOCAL_NPM/bin/pnpm" "$@"; }
  have=$(cd "$1" && pnpm --version </dev/null 2>/dev/null) || have=""
  if [ "$have" != "$want" ]; then
    run_step "installing pnpm $want" npm install -g --prefix "$LOCAL_NPM" "pnpm@$want" || fail "Installing pnpm failed."
  fi
  ok "pnpm $want, Perry's own"
}
# Runs a command inside a folder, for what reads its settings from where it runs (Corepack's pnpm version).
in_dir() { (cd "$1" && shift && "$@"); }

# This terminal's own device, such as /dev/ttys003 or /dev/pts/0, for setup to read from. Not /dev/tty:
# macOS cannot poll a file opened through that alias, and Bun, which runs setup, polls its stdin
# ("EINVAL: invalid argument, kqueue"). ps names the terminal this script runs in even with stdin piped.
real_tty() {
  name=$(ps -o tty= -p $$ 2>/dev/null | tr -d ' ')
  case "$name" in ""|"?"|"??") return 1 ;; esac
  case "$name" in /dev/*) ;; *) name="/dev/$name" ;; esac
  [ -r "$name" ] && [ -w "$name" ] && printf '%s' "$name"
}

# The perry command, and whatever this script or perry setup installed, on PATH for new terminals. After your own
# PATH, never before it: a Node or pnpm you already have stays the one your terminal runs. Perry's npm folder is
# there even before it exists, for an engine perry setup puts in it.
remember_path() {
  dirs="$PERRY_HOME/bin:$LOCAL_NPM/bin"
  [ -d "$LOCAL_NODE/bin" ] && dirs="$dirs:$LOCAL_NODE/bin"
  line="export PATH=\"\$PATH:$dirs\"  # added by Perry"
  case "${SHELL:-}" in *zsh) rc="$HOME/.zshrc" ;; *bash) rc="$HOME/.bashrc" ;; *) rc="$HOME/.profile" ;; esac
  for f in "$rc" "$HOME/.profile"; do
    # One Perry line per file, replaced when this run installed something an earlier one did not.
    if [ -f "$f" ] && grep -q "added by Perry" "$f"; then
      grep -qxF "$line" "$f" && continue
      grep -v "added by Perry" "$f" > "$f.perry" && mv "$f.perry" "$f"
      printf '%s\n' "$line" >> "$f"
    else
      printf '\n%s\n' "$line" >> "$f"
    fi
  done
}

# --- Perry prebuilt: a release of the perry command -----------------------------------------------------

CHANNEL="${PERRY_CHANNEL:-nightly}"
RELEASES="${PERRY_RELEASES:-https://github.com/TheM1N9/perry/releases}"
sha256() { if has sha256sum; then sha256sum "$1" | cut -d' ' -f1; else shasum -a 256 "$1" | cut -d' ' -f1; fi; }

install_release() {
  printf '\n\033[1mInstalling Perry\033[0m\n'
  case "$(uname -s)" in Darwin) os=darwin ;; Linux) os=linux ;; *) fail "Unsupported system: $(uname -s). On Windows, use install.ps1." ;; esac
  case "$(uname -m)" in x86_64|amd64) arch=x64 ;; arm64|aarch64) arch=arm64 ;; *) fail "Unsupported processor: $(uname -m)." ;; esac
  # A shell under Rosetta on an Apple Silicon Mac still gets the Apple Silicon build. An Intel Mac gets none.
  if [ "$os" = darwin ] && [ "$arch" = x64 ]; then
    [ "$(sysctl -n sysctl.proc_translated 2>/dev/null)" = 1 ] || { printf '\n  \033[31m%s\033[0m\n\n' "Perry needs a Mac with Apple Silicon (M1 or later)."; exit 1; }
    arch=arm64
  fi
  case "$os-$arch" in darwin-arm64|linux-x64) ;; *) fail "There is no Perry release for $os-$arch yet. Install from source instead: add --source." ;; esac
  file="perry-$os-$arch.tar.gz"
  has curl || fail "curl is needed. Install it with your package manager, then run this again."
  has tar || fail "tar is needed. Install it with your package manager, then run this again."
  tmp=$(mktemp -d)
  trap 'rm -rf "$tmp"' EXIT
  if [ -n "${PERRY_ARCHIVE:-}" ]; then
    # A release archive on this computer (Perry's own tests), with its <archive>.sha256 when there is one.
    cp "$PERRY_ARCHIVE" "$tmp/$file" || fail "Could not read $PERRY_ARCHIVE."
    if [ -f "$PERRY_ARCHIVE.sha256" ]; then cp "$PERRY_ARCHIVE.sha256" "$tmp/sums"; fi
  else
    case "$CHANNEL" in
      nightly) base="$RELEASES/download/nightly" ;;
      stable) base="$RELEASES/latest/download" ;;
      *) fail "PERRY_CHANNEL is nightly or stable, not $CHANNEL." ;;
    esac
    note "downloading Perry ($CHANNEL, $os-$arch)..."
    if [ -t 2 ]; then set -- --progress-bar; else set -- --silent; fi
    curl -fSL "$@" "$base/$file" -o "$tmp/$file" || fail "Could not download Perry from $base/$file."
    curl -fsSL "$base/SHA256SUMS" -o "$tmp/sums" || fail "Could not download Perry's checksums from $base/SHA256SUMS."
  fi
  if [ -f "$tmp/sums" ]; then
    want=$(awk -v f="$file" '$2 == f || $2 == "*" f { print $1 }' "$tmp/sums")
    [ -n "$want" ] || fail "Perry's checksums do not list $file."
    [ "$(sha256 "$tmp/$file")" = "$want" ] || fail "The Perry download did not match its checksum. Run this again; if it happens again, tell us."
  elif [ -z "${PERRY_ARCHIVE:-}" ]; then
    fail "Perry's checksums did not download."
  fi
  mkdir "$tmp/x"
  tar -xzf "$tmp/$file" -C "$tmp/x" || fail "Could not unpack $file."
  [ -x "$tmp/x/perry/bin/perry" ] && [ -f "$tmp/x/perry/perry-artifact.json" ] || fail "$file is not a release of Perry."
  version=$(sed -n 's/^ *"version": *"\([^"]*\)".*/\1/p' "$tmp/x/perry/perry-artifact.json" | head -n 1)
  case "$version" in ""|*[!A-Za-z0-9._+-]*) fail "$file names no version Perry can use." ;; esac

  versions="$PERRY_HOME/runtime/versions"
  current="$PERRY_HOME/runtime/current"
  mkdir -p "$versions" "$PERRY_HOME/bin"
  # Only for you. A folder that can't be changed is left as it is.
  chmod 700 "$PERRY_HOME" 2>/dev/null || true
  previous=""
  if [ -L "$current" ]; then previous=$(readlink "$current"); fi
  if [ -x "$versions/$version/bin/perry" ]; then
    ok "Perry $version, here already"
  else
    rm -rf "$versions/$version.partial" "$versions/$version"
    # Moved in whole, or not at all: a version folder is always a complete release.
    mv "$tmp/x/perry" "$versions/$version.partial" && mv "$versions/$version.partial" "$versions/$version" || fail "Could not put Perry in $versions."
    ok "Perry $version"
  fi
  # The release running now stops before the new one takes over; Perry starts again below, on the new one.
  stopped=""
  if [ -n "$previous" ] && [ "$previous" != "$versions/$version" ] && [ -x "$current/bin/perry" ]; then
    note "stopping Perry $(basename "$previous")..."
    "$current/bin/perry" stop >/dev/null 2>&1 || true
    # Started again on the new release, if it was set up (and so had a service to stop).
    if grep -qs '^DASHBOARD_KEY=.' "$PERRY_HOME/settings.env"; then stopped=1; fi
  fi
  ln -sfn "$versions/$version" "$current" || fail "Could not point $current at Perry $version."
  # The perry command on PATH hands over to the release in use (the same as perry setup writes).
  printf '#!/bin/sh\n# Perry'"'"'s command. Written by install.sh; runs %s.\nexec "%s/bin/perry" "$@"\n' "$current" "$current" > "$PERRY_HOME/bin/perry"
  chmod 755 "$PERRY_HOME/bin/perry"
  # The release in use and the one before it are kept, to go back to; older ones go. The same release again changes
  # nothing, so the one kept from before stays.
  if [ "$previous" != "$versions/$version" ]; then
    for dir in "$versions"/*; do
      [ -e "$dir" ] || continue
      case "$dir" in "$versions/$version"|"$previous") ;; *) rm -rf "$dir" ;; esac
    done
  fi
  remember_path

  perry="$PERRY_HOME/bin/perry"
  if [ "${PERRY_NO_SETUP:-}" = 1 ] && [ -n "$stopped" ]; then
    # An update without setup: the Perry it stopped starts again, on the new release.
    "$perry" start
  elif [ "${PERRY_NO_SETUP:-}" = 1 ]; then
    printf '\n  \033[32mInstalled.\033[0m Run \033[1mperry setup\033[0m in a new terminal to finish.\n\n'
  elif [ -t 0 ]; then
    "$perry" setup
  elif terminal=$(real_tty); then
    # Piped into sh, this script's stdin is the script itself; setup asks questions, so it reads the terminal.
    "$perry" setup <"$terminal"
  elif [ -n "${PERRY_ENGINE:-}" ]; then
    "$perry" setup </dev/null
  elif [ -n "$stopped" ]; then
    # An update where nobody can answer questions: Perry was set up already, so the one it stopped starts again.
    "$perry" start </dev/null
  else
    printf '\n  \033[32mInstalled.\033[0m There is no terminal to ask questions in; run \033[1mperry setup\033[0m in one,\n'
    printf '  or this again with \033[1m--engine\033[0m and an engine (codex, claude, cursor, …) to set up without questions.\n\n'
  fi
  # Optional install count: off unless PERRY_TELEMETRY_ENABLED=1; PERRY_TELEMETRY_DISABLED=1 overrides.
  "$current/node/bin/node" "$current/scripts/telemetry.mjs" "Installation completed" || true
}

# From source when asked, for the pet, for a checkout an earlier run made, or when told where to fetch it from.
if [ -z "$PET" ] && [ "${PERRY_SOURCE:-}" != 1 ] && [ -z "${PERRY_DIR:-}" ] && [ -z "${PERRY_REPO:-}" ] && [ -z "${PERRY_BRANCH:-}" ] && [ ! -d "$HOME/perry/.git" ]; then
  install_release
  exit 0
fi

if [ -n "$PET" ]; then
  printf "\n\033[1mInstalling Perry's desktop pet\033[0m\n"
  # Perry's address and the pairing code, split on spaces.
  set -- $PET
  [ $# -eq 2 ] || fail "PERRY_PET is Perry's address and a pairing code, as its Settings → Desktop pet → Add a computer shows them."
  PET_SERVER=$1; PET_CODE=$2
else
  printf '\n\033[1mInstalling Perry\033[0m\n'
fi
note "checking prerequisites..."
find_existing
# What an earlier run installed for Perry, again after everything you have.
add_path "$LOCAL_NPM/bin"; add_path "$HOME/.bun/bin"; export PATH
has curl || fail "curl is needed. Install it with your package manager, then run this again."
if ! has git; then
  if [ "$(uname -s)" = Darwin ]; then xcode-select --install 2>/dev/null || true; fail "Git is needed; macOS is offering to install it. Run this again once that finishes."; fi
  fail "Git is needed. Install it with your package manager (for example: sudo apt install git), then run this again."
fi
# macOS ships a git placeholder even without Command Line Tools. Checking only
# PATH accepts it, and a pipeline to sed hides its failed exit status.
if ! git_version=$(git --version 2>/dev/null); then
  if [ "$(uname -s)" = Darwin ]; then
    fail "Git is not ready. Finish installing macOS Command Line Tools, then verify git --version and rerun this installer. If no install window appeared, run xcode-select --install."
  fi
  fail "Git is installed but not working. Run git --version, fix its error, then rerun this installer."
fi
found "$git_version"

if node_ok; then
  found "node $(node --version)"
elif [ -x "$LOCAL_NODE/bin/node" ] && "$LOCAL_NODE/bin/node" -e "$NODE_OK_JS" 2>/dev/null; then
  export PATH="$LOCAL_NODE/bin:$PATH"
  found "node $(node --version), Perry's own"
else
  # Perry's copy is Perry's alone: the Node you have, if any, stays the one your terminal runs.
  has node && note "Your node $(node --version) can't run Perry, which needs 22.16 or newer (not 23) for its built-in SQLite; Perry gets its own copy and yours is left as it is."
  printf '  installing Node.js 22\n'; install_node
  export PATH="$LOCAL_NODE/bin:$PATH"
  node_ok || fail "Perry needs Node.js 22.16 or newer (not 23)."
  added "node $(node --version)"
fi

if [ -n "$PET" ]; then
  # The pet alone needs neither Bun nor an engine: Perry thinks and works on its own computer.
  remember_path
  ok "$TOOLS"
  # Only pet/ of Perry's files (and the few at the top), and only their latest version: the pet is all this computer runs.
  if [ -d "$DIR/.git" ]; then
    run_step "updating the pet" git -C "$DIR" pull --progress --ff-only || fail "Updating the pet failed."
  elif [ -d "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
    fail "$DIR exists and is not the pet's folder. Move it, or set PERRY_DIR to another folder."
  else
    run_step "downloading the pet" git clone --progress --depth 1 --filter=blob:none --sparse --branch "$BRANCH" "$REPO" "$DIR" || fail "Downloading the pet failed."
    run_step "picking out his folder" git -C "$DIR" sparse-checkout set pet || fail "Downloading the pet failed."
  fi
  use_pinned_pnpm "$DIR/pet"
  run_step "installing pet dependencies (Electron and ONNX Runtime)" in_dir "$DIR/pet" pnpm install --frozen-lockfile || fail "Installing the pet failed."
  ok "the pet in $DIR"
  node "$DIR/pet/connect.js" "$PET_SERVER" "$PET_CODE" || fail "Pairing failed."
  exit 0
fi
if has bun; then found "bun $(bun --version)"
else
  printf '  installing Bun\n'
  # Bun's own installer needs unzip, which a fresh Linux often lacks; its npm package does not.
  if has unzip; then curl -fsSL https://bun.sh/install | bash || fail "Installing Bun failed."
  else npm install -g --prefix "$LOCAL_NPM" bun || fail "Installing Bun failed."; fi
  added "bun $(bun --version)"
fi
# No engine here: perry setup asks which one Perry should think with, and installs that one.
remember_path
ok "$TOOLS"

if [ -d "$DIR/.git" ]; then
  run_step "updating Perry" git -C "$DIR" pull --progress --ff-only || fail "Updating Perry failed."
elif [ -d "$DIR" ] && [ -n "$(ls -A "$DIR" 2>/dev/null)" ]; then
  fail "$DIR exists and is not a Perry checkout. Move it, or set PERRY_DIR to another folder."
else
  run_step "downloading Perry" git clone --progress --branch "$BRANCH" "$REPO" "$DIR" || fail "Downloading Perry failed."
fi
use_pinned_pnpm "$DIR"
cd "$DIR"
run_step "installing Perry dependencies" pnpm install --frozen-lockfile || fail "Installing packages failed."
ok "Perry in $DIR"

if [ "${PERRY_NO_SETUP:-}" = 1 ]; then
  bun --cwd "$DIR" "$DIR/scripts/perry.ts" link
  printf '\n  \033[32mInstalled.\033[0m Run \033[1mperry setup\033[0m in a new terminal to finish.\n\n'
elif [ -t 0 ]; then
  bun --cwd "$DIR" "$DIR/scripts/perry.ts" setup
elif terminal=$(real_tty); then
  # Piped into sh, this script's stdin is the script itself; setup asks questions, so it reads the terminal.
  bun --cwd "$DIR" "$DIR/scripts/perry.ts" setup <"$terminal"
elif [ -n "${PERRY_ENGINE:-}" ]; then
  # No one to ask, and the engine named: setup goes on without questions, skipping what only a person could answer.
  bun --cwd "$DIR" "$DIR/scripts/perry.ts" setup </dev/null
else
  printf '\n  \033[32mInstalled.\033[0m There is no terminal to ask questions in; run \033[1mperry setup\033[0m in one,\n'
  printf '  or this again with \033[1m--engine\033[0m and an engine (codex, claude, cursor, …) to set up without questions.\n\n'
  bun --cwd "$DIR" "$DIR/scripts/perry.ts" link
fi

# Optional install count: off unless PERRY_TELEMETRY_ENABLED=1; PERRY_TELEMETRY_DISABLED=1 overrides.
bun --cwd "$DIR" "$DIR/scripts/telemetry.ts" "Installation completed" || true
