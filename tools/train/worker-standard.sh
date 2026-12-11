#!/usr/bin/env bash
# Collect in bounded shards so a retry never discards earlier video crops.
set -euo pipefail
out=${CBV_TRAIN_OUT:-"$PWD/tools/train/out"}
export CBV_BENCH_OUT=${CBV_BENCH_OUT:-"$out/bench"}
export PLAYWRIGHT_BROWSERS_PATH=${PLAYWRIGHT_BROWSERS_PATH:-"$out/browsers"}
mode=${1:-worker}
if [[ "$mode" == native ]]; then
  source_name=bench-standard
  command=(.venv/bin/python -u tools/train/prepare_eval.py --channels 3 --bench "$CBV_BENCH_OUT" standard --videos)
elif [[ "$mode" == worker ]]; then
  source_name=worker-standard
  command=(node tools/train/worker-crops.mjs standard)
else
  echo "Use worker or native" >&2
  exit 2
fi
for start in 1 6 11 16 21 26; do
  group="$out/$source_name-shards/$start"
  if [[ -s "$group/eval-rgb/$source_name.json" ]]; then continue; fi
  mapfile -t clips < <(printf "standard-%02d\n" $(seq "$start" "$((start + 4))"))
  timeout 1800 bash -c '
    for clip in "$@"; do
      until test -s "$CBV_BENCH_OUT/videos/$clip.truth.json"; do sleep 8; done
    done
  ' _ "${clips[@]}"
  names=$(IFS=,; printf '%s' "${clips[*]}")
  log="$out/$source_name-$start.log"
  if ! { time CBV_TRAIN_OUT="$group" timeout 1800 nice -n 8 "${command[@]}" "$names"; } > "$log" 2>&1; then
    mv "$log" "$log.attempt-1"
    { time CBV_TRAIN_OUT="$group" timeout 1800 nice -n 8 "${command[@]}" "$names"; } > "$log" 2>&1
  fi
done

timeout 120 python3 - "$out" "$source_name" <<'PY'
import json
from pathlib import Path
import shutil
import sys

out = Path(sys.argv[1])
source_name = sys.argv[2]
root = out / "eval-rgb"
root.mkdir(exist_ok=True, parents=True)
rows = []
temp = root / f"{source_name}.tmp"
with temp.open("wb") as target:
    for start in range(1, 31, 5):
        source = out / f"{source_name}-shards" / str(start) / "eval-rgb" / source_name
        records = json.loads(source.with_suffix(".json").read_text())
        data = source.with_suffix(".f32")
        if data.stat().st_size != len(records) * 64 * 3 * 1024 * 4:
            raise ValueError(f"Truncated standard shard {start}")
        rows.extend(records)
        with data.open("rb") as file:
            shutil.copyfileobj(file, target)
if len({row["id"] for row in rows}) != len(rows):
    raise ValueError("Repeated standard frames")
temp.replace(temp.with_suffix(".f32"))
temp.with_suffix(".json").write_text(json.dumps(rows) + "\n")
print(f"{len(rows)} {source_name} crops")
PY
