#!/usr/bin/env bash
# Mutation test the lines changed since BASE (default origin/main) against the tests in the same
# directory.
set -euo pipefail
base=${BASE:-origin/main}
git rev-parse --verify --quiet "$base^{commit}" > /dev/null || { echo "Unknown BASE: $base" >&2; exit 1; }

mutate=()
tests=()
while IFS= read -r range; do
  dir=$(dirname "${range%%:*}")
  found=$(find "$dir" -maxdepth 1 \( -name '*.test.ts' -o -name '*.test.tsx' \) \
    ! -name entry-points.test.ts)
  [[ -z $found ]] && continue
  mutate+=("$range")
  while IFS= read -r t; do tests+=("$t"); done <<< "$found"
done < <(git diff -U0 --diff-filter=AMR "$base"...HEAD -- src worker \
  | awk '/^\+\+\+ b\// { f = substr($0, 7) }
      /^@@/ { split($3, a, ","); s = substr(a[1], 2); n = a[2] == "" ? 1 : a[2]
        if (n > 0) print f ":" s "-" s + n - 1 }' \
  | grep -E '\.tsx?:' | grep -v -E '\.test\.tsx?:|\.d\.ts:|^src/lib/fonts/web-faces\.ts:' || true)

if (( ${#mutate[@]} == 0 )); then
  echo "No changed lines next to a test file."
  exit 0
fi

join() { printf '%s\n' "$@" | sort -u | sed 's/[][]/\\&/g' | paste -sd, -; }
bunx stryker run --mutate "$(join "${mutate[@]}")" --testFiles "$(join "${tests[@]}")" "$@"
