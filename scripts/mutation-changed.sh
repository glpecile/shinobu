#!/usr/bin/env bash
# Mutation test the lines changed since BASE (default origin/main) against the tests in the same
# directory.
set -euo pipefail
base=${BASE:-origin/main}
merge_base=$(git merge-base "$base" HEAD)
diff=$(git diff -U0 --diff-filter=AMR "$merge_base" -- src worker)

ranges=$(awk '/^\+\+\+ b\// { f = substr($0, 7) }
    /^@@/ { split($3, a, ","); s = substr(a[1], 2); n = a[2] == "" ? 1 : a[2]
      if (n > 0) print f ":" s "-" s + n - 1 }' <<< "$diff" \
  | grep -E '\.tsx?:' | grep -v -E '\.test\.tsx?:|\.d\.ts:|^src/lib/fonts/web-faces\.ts:' || true)

join() { printf '%s\n' "$@" | sort -u | sed 's/[][]/\\&/g' | paste -sd, -; }

ran=0
while IFS= read -r dir; do
  tests=()
  while IFS= read -r t; do tests+=("$t"); done < <(find "$dir" -maxdepth 1 \
    \( -name '*.test.ts' -o -name '*.test.tsx' \) ! -name entry-points.test.ts)
  (( ${#tests[@]} == 0 )) && continue
  mutate=()
  while IFS= read -r range; do
    file=${range%%:*}
    [[ ${file%/*} == "$dir" ]] && mutate+=("$range")
  done <<< "$ranges"
  bunx stryker run --mutate "$(join "${mutate[@]}")" --testFiles "$(join "${tests[@]}")" \
    --reporters clear-text,progress "$@" < /dev/null
  ran=1
done < <(while IFS= read -r range; do
  file=${range%%:*}
  [[ -n $range ]] && echo "${file%/*}"
done <<< "$ranges" | sort -u)

(( ran )) || echo "No changed lines next to a test file."
