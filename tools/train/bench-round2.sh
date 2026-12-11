#!/usr/bin/env bash
# From the repository root, using the model currently in public/models.
set -euo pipefail
phase=${1:?Use before or after}
suite=${2:?Use smoke or standard}
out=${CBV_TRAIN_OUT:-"$PWD/tools/train/out"}
export CBV_BENCH_OUT=${CBV_BENCH_OUT:-"$out/bench"}
export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-"$out/browsers"}
export npm_config_cache=${npm_config_cache:-"$out/npm-cache"}

run() {
  local group=$1
  shift
  local log="$out/bench-$phase-$suite-$group.log"
  local prior
  prior=$(sed -n 's/^Reports: //p' "$log" 2>/dev/null || :)
  prior=${prior%'.{json,md}'}.json
  if [[ -n "$prior" && -s "$prior" ]]; then return; fi
  if ! { time timeout 1800 npm run bench -- --suite "$suite" "$@"; } > "$log" 2>&1; then
    mv "$log" "$log.attempt-1"
    { time timeout 1800 npm run bench -- --suite "$suite" "$@"; } > "$log" 2>&1
  fi
}

await_truth() {
  timeout 1800 bash -c '
    for clip in "$@"; do
      until test -s "$CBV_BENCH_OUT/videos/$clip.truth.json"; do sleep 8; done
    done
  ' _ "$@"
}

if [[ "$suite" == smoke ]]; then
  await_truth smoke-01 smoke-02 smoke-03 smoke-04
  run all
elif [[ "$suite" == standard ]]; then
  for start in 1 11 21; do
    pids=()
    for first in "$start" "$((start + 5))"; do
      last=$((first + 4))
      mapfile -t clips < <(printf "standard-%02d\n" $(seq "$first" "$last"))
      names=$(IFS=,; printf '%s' "${clips[*]}")
      (await_truth "${clips[@]}"; run "$first" --videos "$names") &
      pids+=("$!")
    done
    result=0
    for pid in "${pids[@]}"; do wait "$pid" || result=1; done
    if (( result )); then exit "$result"; fi
  done
else
  echo "Use smoke or standard" >&2
  exit 2
fi
