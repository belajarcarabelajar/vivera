#!/usr/bin/env bash
# scripts/cloud-setup.sh [--profile mdbook,scan,tauri] [--force]
#
# Installs the tools a fresh, disposable Ubuntu cloud machine lacks for this pipeline. Run it once per
# machine, before the first coding step; a second run finds everything in place and installs nothing.
#
# Sources: Ubuntu's signed apt archive, npm for bun (the version package.json pins), and crates.io for
# mdBook (fixed version, --locked). Nothing is piped from a URL into a shell and no secret is read.
#
# Not covered: a browser, the Android SDK, and Rust toolchains other than the one already installed.
# Exit: 0 everything is in place, 1 refused or something is missing (named on stderr), 2 usage.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LINK_DIR="${VIVERA_CLOUD_BIN:-/usr/local/bin}"
MDBOOK_VERSION="0.5.3"

BASE_PACKAGES=(shellcheck sqlite3 fd-find rsync)
SCAN_PACKAGES=(tesseract-ocr tesseract-ocr-ind qrencode)
TAURI_PACKAGES=(
  libwebkit2gtk-4.1-dev libxdo-dev libayatana-appindicator3-dev librsvg2-dev
  libpipewire-0.3-dev libasound2-dev libgbm-dev libdrm-dev patchelf mold
)

usage() {
  cat <<'EOF'
Usage: cloud-setup.sh [--profile NAME[,NAME]] [--force]
  --profile  extra tools on top of the base set:
               mdbook  mdBook, for a repository with a book.toml
               scan    Tesseract OCR (English and Indonesian) and qrencode
               tauri   Linux libraries and the linker for a Tauri desktop app
  --force    run although CLAUDE_CODE_REMOTE is not "true" (it installs system packages)
  -h, --help print this text
Base set: the bun version package.json pins, shellcheck, sqlite3, fd, rsync.
EOF
}

bad_usage() {
  echo "cloud-setup.sh: $1" >&2
  usage >&2
  exit 2
}

packages=("${BASE_PACKAGES[@]}")
want_mdbook=0
force=0

while [ $# -gt 0 ]; do
  case "$1" in
    --profile)
      [ -n "${2:-}" ] || bad_usage "--profile needs a name"
      IFS=',' read -r -a profiles <<<"$2"
      for profile in "${profiles[@]}"; do
        case "$profile" in
          mdbook) want_mdbook=1 ;;
          scan) packages+=("${SCAN_PACKAGES[@]}") ;;
          tauri) packages+=("${TAURI_PACKAGES[@]}") ;;
          *) bad_usage "unknown profile: $profile" ;;
        esac
      done
      shift 2
      ;;
    --force) force=1; shift ;;
    -h | --help) usage; exit 0 ;;
    *) bad_usage "unknown argument: $1" ;;
  esac
done

if [ "${CLAUDE_CODE_REMOTE:-}" != "true" ] && [ "$force" -eq 0 ]; then
  echo "[FAIL] this is not a cloud session; pass --force on a disposable Ubuntu machine only" >&2
  exit 1
fi
if [ "$(id -u)" -ne 0 ] || ! command -v apt-get >/dev/null; then
  echo "[FAIL] needs root and apt-get" >&2
  exit 1
fi

bun_version="$(sed -n 's/.*"packageManager": *"bun@\([0-9.]*\)".*/\1/p' "$ROOT/package.json" 2>/dev/null)"
if [ -z "$bun_version" ]; then
  echo "[FAIL] no bun pin in $ROOT/package.json; run the script from its checkout" >&2
  exit 1
fi

failed=()

is_installed() {
  [ "$(dpkg-query -W -f='${db:Status-Status}' "$1" 2>/dev/null)" = "installed" ]
}

apt_install() {
  DEBIAN_FRONTEND=noninteractive apt-get install -y -qq --no-install-recommends "$@" >/dev/null
}

missing=()
for package in "${packages[@]}"; do
  is_installed "$package" || missing+=("$package")
done
if [ "${#missing[@]}" -gt 0 ]; then
  echo "==> apt: ${missing[*]}"
  # An unrelated apt source that is blocked fails the update; the install below decides.
  apt-get update -qq || true
  # One package apt cannot find makes it refuse the whole list, so a failed run retries them one by one.
  if ! apt_install "${missing[@]}"; then
    for package in "${missing[@]}"; do
      apt_install "$package" || failed+=("apt package $package")
    done
  fi
fi

# Ubuntu names the fd binary fdfind.
if ! command -v fd >/dev/null && command -v fdfind >/dev/null; then
  ln -sfn "$(command -v fdfind)" "$LINK_DIR/fd"
  command -v fd >/dev/null || failed+=("fd (linked in $LINK_DIR, check PATH)")
fi

if [ "$(bun --version 2>/dev/null)" != "$bun_version" ]; then
  echo "==> npm: bun $bun_version"
  npm install -g "bun@$bun_version" >/dev/null
  hash -r
  [ "$(bun --version 2>/dev/null)" = "$bun_version" ] || failed+=("bun $bun_version (found: $(command -v bun || echo none), check PATH)")
fi

if [ "$want_mdbook" -eq 1 ] && [ "$(mdbook --version 2>/dev/null)" != "mdbook v$MDBOOK_VERSION" ]; then
  echo "==> cargo: mdbook $MDBOOK_VERSION (compiles, one to two minutes)"
  # From /, so the rust-toolchain.toml of the caller's project does not pick the compiler.
  (cd / && cargo install mdbook --version "$MDBOOK_VERSION" --locked --quiet)
  hash -r
  [ "$(mdbook --version 2>/dev/null)" = "mdbook v$MDBOOK_VERSION" ] || failed+=("mdbook $MDBOOK_VERSION (found: $(command -v mdbook || echo none), check PATH)")
fi

if [ "${#failed[@]}" -gt 0 ]; then
  printf '[FAIL] missing: %s\n' "${failed[@]}" >&2
  exit 1
fi
echo "[OK] cloud tools are in place"
