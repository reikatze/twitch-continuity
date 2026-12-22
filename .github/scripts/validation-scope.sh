#!/usr/bin/env bash
# Print false only for a verified, nonempty documentation-only PR merge diff.
# All other events, incomplete history and uncertain comparisons run every test.
set -euo pipefail

if [[ "${TC_EVENT_NAME:-}" != 'pull_request' || ! "${TC_PR_BASE_SHA:-}" =~ ^[0-9a-f]{40}$ ]]; then
  printf 'true\n'
  exit 0
fi

base="$TC_PR_BASE_SHA"
parent="$(git rev-parse --verify HEAD^1 2>/dev/null || true)"
if [[ "$parent" != "$base" ]]; then
  printf 'true\n'
  exit 0
fi

diff_file="$(mktemp)"
trap 'rm -f "$diff_file"' EXIT

# With rename detection disabled, a source-to-document rename still includes
# the removed source path. NUL delimiters also preserve unusual filenames.
if ! git diff --no-renames --name-only -z "$base" HEAD > "$diff_file" || [[ ! -s "$diff_file" ]]; then
  printf 'true\n'
  exit 0
fi

while IFS= read -r -d '' file; do
  case "$file" in
    README.md|SOURCE-DEVELOPMENT.md|docs/*.md) ;;
    *)
      printf 'true\n'
      exit 0
      ;;
  esac
done < "$diff_file"

printf 'false\n'
