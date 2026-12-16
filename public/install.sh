#!/bin/sh
# Installs the lawn CLI: curl -fsSL https://lawn.video/install.sh | sh
#
#   LAWN_INSTALL_DIR   where to put the binary (default: ~/.local/bin)
#   LAWN_VERSION       a specific release, e.g. 0.1.0 (default: latest)
#
# Downloads the binary for this machine from the project's GitHub releases,
# checks it against the release's SHA-256 list, and replaces any existing
# binary in one step. Nothing else on the machine is changed.
set -eu

install_lawn() {
  releases=${LAWN_RELEASES_URL:-https://github.com/pingdotgg/lawn/releases}

  case "$(uname -s)" in
    Darwin) os=darwin ;;
    Linux) os=linux ;;
    *) echo 'lawn supports macOS and Linux (including WSL).' >&2; exit 1 ;;
  esac
  case "$(uname -m)" in
    arm64|aarch64) arch=arm64 ;;
    x86_64|amd64) arch=x64 ;;
    *) echo 'lawn requires arm64 or x64.' >&2; exit 1 ;;
  esac

  version=${LAWN_VERSION:-}
  if [ -z "$version" ]; then
    base="$releases/latest/download"
  else
    case "$version" in
      [!0-9]*|*[!a-zA-Z0-9.-]*) echo 'Invalid lawn version.' >&2; exit 1 ;;
    esac
    base="$releases/download/cli-v$version"
  fi

  dir=${LAWN_INSTALL_DIR:-"$HOME/.local/bin"}
  mkdir -p "$dir"
  tmp=$(mktemp -d "$dir/.lawn.XXXXXXXX")
  trap 'rm -rf "$tmp"' EXIT
  trap 'exit 1' HUP INT TERM

  file="lawn-$os-$arch.gz"
  curl -fsSL "$base/SHA256SUMS" -o "$tmp/checksums"
  curl -fsSL "$base/$file" -o "$tmp/$file"
  expected=$(awk -v file="$file" '$2 == file { print $1 }' "$tmp/checksums")
  if command -v sha256sum >/dev/null 2>&1; then
    actual=$(sha256sum < "$tmp/$file")
  else
    actual=$(shasum -a 256 < "$tmp/$file")
  fi
  if [ -z "$expected" ] || [ "${actual%% *}" != "$expected" ]; then
    echo 'lawn checksum mismatch. Nothing installed.' >&2
    exit 1
  fi

  gzip -dc "$tmp/$file" > "$tmp/lawn"
  chmod 755 "$tmp/lawn"
  # Cross-compiled Intel builds can carry a stale signature that macOS refuses
  # to run. Re-sign the verified binary ad hoc.
  if [ "$os-$arch" = darwin-x64 ]; then
    codesign --force --sign - "$tmp/lawn"
  fi
  # Run it before replacing anything. Kept apart from the parsing below so a
  # binary that cannot start stops the install here.
  output=$("$tmp/lawn" --version)
  installed=$(printf '%s\n' "$output" | sed 's/.*"version":"\([^"]*\)".*/\1/')
  mv -f "$tmp/lawn" "$dir/lawn"

  printf 'Installed lawn %s at %s/lawn\n' "$installed" "$dir" >&2
  case ":$PATH:" in
    *":$dir:"*) ;;
    *) printf 'Add %s to PATH or run %s/lawn directly.\n' "$dir" "$dir" >&2 ;;
  esac
  printf 'Next: "%s/lawn" login\n' "$dir" >&2
}

install_lawn
