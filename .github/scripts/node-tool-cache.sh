#!/usr/bin/env bash
set -euo pipefail

# Match setup-node's exact tool-cache layout, including its completion marker.
# All current project workflows use Linux runners.
root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
version="$(<"$root/.node-version")"
[[ "$version" =~ ^24\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]] || {
  echo 'Expected a pinned Node.js 24 version in .node-version.' >&2
  exit 1
}
[[ "${RUNNER_OS:-}" == Linux ]] || { echo 'Expected a Linux workflow runner.' >&2; exit 1; }
case "${RUNNER_ARCH:-}" in
  X64) arch=x64 ;;
  ARM64) arch=arm64 ;;
  *) echo 'Unsupported workflow runner architecture.' >&2; exit 1 ;;
esac
cache_root="${RUNNER_TOOL_CACHE:?Missing runner tool cache}"
[[ "$cache_root" == /* && "$cache_root" != / ]] || { echo 'Invalid runner tool cache path.' >&2; exit 1; }
directory="$cache_root/node/$version/$arch"
marker="$directory.complete"
key="tc-node-tool-v1-$RUNNER_OS-$arch-$version"

installed() {
  local actual
  [[ -f "$marker" && -x "$directory/bin/node" ]] &&
    actual="$("$directory/bin/node" --version 2>/dev/null)" &&
    [[ "$actual" == "v$version" ]]
}

case "${1:-}" in
  identity)
    present=false
    if installed; then present=true; fi
    printf 'version=%s\narchitecture=%s\nkey=%s\ndirectory=%s\nmarker=%s\npresent=%s\n' \
      "$version" "$arch" "$key" "$directory" "$marker" "$present" >> "${GITHUB_OUTPUT:?Missing step output file}"
    ;;
  repair)
    if installed; then
      echo "Node.js $version is available in the tool cache."
    elif [[ -e "$directory" || -L "$directory" || -e "$marker" || -L "$marker" ]]; then
      echo "Incomplete or invalid Node.js tool cache; setup-node will install a fresh copy."
      rm -rf -- "$directory" "$marker"
    fi
    ;;
  verify)
    installed || { echo 'Node.js installation is incomplete or has the wrong version.' >&2; exit 1; }
    [[ "$(node --version)" == "v$version" ]] || { echo 'The Node.js version on PATH is not the pinned version.' >&2; exit 1; }
    echo "Using Node.js $version ($arch)."
    ;;
  *)
    echo 'Expected identity, repair or verify.' >&2
    exit 1
    ;;
esac
