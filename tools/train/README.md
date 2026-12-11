# Piece-classifier training

Run from the worktree root on Linux with Python 3.12, Node 24, FFmpeg with
libx264, and libcairo. The extension contract is a dynamic batch of 32 × 32
luma tiles in `[0, 1]`, row-major within each tile, and bottom rank first
across a board. Output is a 13-class softmax in fenshot's `1KQRBNPkqrbnp`
order. The extension normally batches 64 tiles and can classify a subset.

## Setup

```bash
export CBV_TRAIN_OUT="$PWD/tools/train/out"
export CBV_BENCH_OUT="$CBV_TRAIN_OUT/bench"
export PLAYWRIGHT_BROWSERS_PATH="$CBV_TRAIN_OUT/browsers"
export OPENBLAS_NUM_THREADS=1
export PIP_CACHE_DIR="$CBV_TRAIN_OUT/pip-cache"
export npm_config_cache="$CBV_TRAIN_OUT/npm-cache"
mkdir -p "$CBV_TRAIN_OUT"

python3 -m venv .venv
timeout 1800 .venv/bin/pip install -r tools/train/requirements.txt
timeout 1800 .venv/bin/pip install torch==2.8.0+cpu --no-deps --index-url https://download.pytorch.org/whl/cpu
timeout 1800 npm ci
timeout 1800 npx playwright install chromium
git show ac0e4f8:public/models/piece-classifier.onnx > "$CBV_TRAIN_OUT/original.onnx"
```

All generated assets default to `tools/train/out/`. The training and
evaluation tools also accept `CBV_TRAIN_OUT` for a custom output root. The
existing bench uses `CBV_BENCH_OUT`.

## Generation

```bash
timeout 90 .venv/bin/python tools/train/split_games.py
time timeout 1800 nice -n 10 .venv/bin/python bench/generator/export_tiles.py \
  --split train --n 360 --seed 4187 --tile-size 32 --games "$CBV_TRAIN_OUT/train.pgn"
time timeout 1800 nice -n 10 .venv/bin/python bench/generator/export_tiles.py \
  --split test --n 500 --seed 4823 --tile-size 32 --games "$CBV_TRAIN_OUT/test.pgn"
time timeout 1800 nice -n 10 .venv/bin/python tools/train/corpus.py \
  --boards 3600 --bench "$CBV_BENCH_OUT/tiles/train" --seed 9183
```

The train and test splits use different piece sets and game records. The
training script uses a seeded, board-wise 5% validation carve-out of the
training corpus to choose checkpoints. The ONNX checkpoint came from fenshot,
whose original training corpus has its own wider piece-set selection.

The generator follows fenshot's mix of legal and uniformly sampled placements,
procedural palettes and hatched backgrounds, and burned-in degradations. It
adds randomized text and subtitles, cursor and arrow overlays, coloured
last-move highlights, coordinate labels, dark and tinted themes, material
variants, board resolution round trips, JPEG and H.264 CRF 28–36, blur,
photometric shifts, and independent edge jitter up to 3% of a square.
H.264 encoding uses groups of board crops and all-intra frames. The bench
videos exercise real inter-frame encoding separately.

## Checkpoint fitting and export

`fenshot` imports the exact deployed weights, including folded batch
normalizations. The compact model distils confident correct teacher reads and
trains against synthetic ground truth. Both use the same loss convention and
CPU thread ceiling. The first fit caches teacher scores for both models.
The parity test compares the imported weights against
ONNX Runtime Web before training.

```bash
timeout 100 .venv/bin/python tools/train/test_pipeline.py
time timeout 1800 nice -n 5 .venv/bin/python tools/train/train.py \
  --threads 4 --arch fenshot --checkpoint "$CBV_TRAIN_OUT/tuned.pt" \
  fit --epochs 2 --epoch-tiles 98304 --lr 0.00015 --cache-only
time timeout 1800 nice -n 5 .venv/bin/python tools/train/train.py \
  --threads 4 --arch fenshot --checkpoint "$CBV_TRAIN_OUT/tuned.pt" \
  fit --epochs 2 --stop-after-epochs 1 --epoch-tiles 98304 --lr 0.00015
time timeout 1800 nice -n 5 .venv/bin/python tools/train/train.py \
  --threads 4 --arch compact --checkpoint "$CBV_TRAIN_OUT/compact.pt" \
  fit --epochs 5 --epoch-tiles 131072 --lr 0.0015
time timeout 90 .venv/bin/python tools/train/train.py \
  --arch fenshot --checkpoint "$CBV_TRAIN_OUT/tuned.pt" \
  export --output "$CBV_TRAIN_OUT/tuned.onnx"
time timeout 90 .venv/bin/python tools/train/train.py \
  --arch compact --checkpoint "$CBV_TRAIN_OUT/compact.pt" \
  export --output "$CBV_TRAIN_OUT/compact.onnx"
```

## Colour correction and int8 candidates

Colour correction keeps fenshot's probability of an empty square and its
combined probability for each piece type. It learns a correction to the white
versus black odds within each type. The RGB corpus uses a wider range of
silver brightness on synthetic metal pieces drawn from the existing train
sets. The classifier samples R, G and B on the same 32 × 32 bilinear grid
used for luma, with input shape `[N, 3, 32, 32]`. Sparse inference reuses previous probabilities for squares outside the requested set.

```bash
time timeout 1800 nice -n 5 .venv/bin/python tools/train/corpus.py \
  --boards 1600 --bench "$CBV_BENCH_OUT/tiles/train" --seed 9183 --channels 3
time timeout 1800 nice -n 5 .venv/bin/python tools/train/color_branch.py \
  --threads 2 --checkpoint "$CBV_TRAIN_OUT/color.pt" fit --train-tiles 48000 --epochs 6 --lr 0.0018
time timeout 90 .venv/bin/python tools/train/color_branch.py \
  --threads 1 --checkpoint "$CBV_TRAIN_OUT/color.pt" export --output "$CBV_TRAIN_OUT/color.onnx"
```

The int8 variant quantizes convolution operators in the original network with
per-channel int8 weight scales and unsigned int8 activations. It calibrates
on a fixed sample of 96 grayscale training boards.

```bash
timeout 1800 .venv/bin/pip install -r tools/train/requirements-quant.txt
mkdir -p "$CBV_TRAIN_OUT/tmp"
calibration_cpu=$(.venv/bin/python -c 'import os; print(min(os.sched_getaffinity(0)))')
time TMPDIR="$CBV_TRAIN_OUT/tmp" timeout 240 nice -n 10 taskset -c "$calibration_cpu" \
  .venv/bin/python tools/train/quantize.py --output "$CBV_TRAIN_OUT/original-int8.onnx"
```

## Held-out evaluation

Smoke and standard videos use the normal bench renderer. The evaluator selects
the frame at each truth move index and uses the active truth rectangle,
including any layout change. Test-export evaluation uses the exported board
PNG so preprocessing matches the extension. YouTube evaluation also uses
truth rectangles and orientation. Run the separate browser probe for accuracy
with the actual board detector and orientation inference.

```bash
time timeout 1800 nice -n 10 .venv/bin/python bench/generator/make_suite.py --suite smoke --jobs 1
# Batch longer generation to keep each command within the timeout.
for start in 1 7 13 19 25; do
  names=$(printf "standard-%02d\n" $(seq "$start" "$((start + 5))") | paste -sd,)
  time timeout 1800 nice -n 8 .venv/bin/python bench/generator/make_suite.py \
    --suite standard --videos "$names" --jobs 2
done
time timeout 1800 nice -n 10 .venv/bin/python tools/train/prepare_eval.py youtube tiles smoke standard
```

To add upstream's golden cases, download the pinned training source and use the
same upstream crop arbitration for each model.

```bash
revision=10a246eb8c2c7feb94f88ea34306c610784e1c0e
upstream="fenshot-$revision"
timeout 120 curl -fLsS "https://codeload.github.com/scoriiu/fenshot/tar.gz/$revision" \
  -o "$CBV_TRAIN_OUT/fenshot.tar.gz"
tar -xzf "$CBV_TRAIN_OUT/fenshot.tar.gz" -C "$CBV_TRAIN_OUT" \
  "$upstream/tools/tile-classifier" "$upstream/packages/fenshot/src" \
  "$upstream/packages/fenshot/tests/fixtures"
cat > "$CBV_TRAIN_OUT/fenshot-eval-entry.ts" <<MODULE
export { recognizeGray } from "./$upstream/packages/fenshot/src/recognize.ts";
export { extractTiles } from "./$upstream/packages/fenshot/src/tiles.ts";
export { probsToPlacement } from "./$upstream/packages/fenshot/src/fen.ts";
MODULE
timeout 60 node_modules/.bin/esbuild "$CBV_TRAIN_OUT/fenshot-eval-entry.ts" \
  --bundle --platform=node --format=esm --external:onnxruntime-web \
  --outfile="$CBV_TRAIN_OUT/fenshot-eval-bundle.mjs"
time timeout 90 .venv/bin/python tools/train/prepare_eval.py fenshot \
  --fenshot-fixtures "$CBV_TRAIN_OUT/$upstream/packages/fenshot/tests/fixtures"
time timeout 1800 nice -n 8 .venv/bin/python tools/train/prepare_eval.py --channels 3 \
  --fenshot-fixtures "$CBV_TRAIN_OUT/$upstream/packages/fenshot/tests/fixtures" \
  youtube tiles smoke standard fenshot
```

```bash
for candidate in original tuned compact original-int8 color; do
  time timeout 900 nice -n 8 node tools/train/evaluate.mjs "$CBV_TRAIN_OUT/$candidate.onnx" \
    > "$CBV_TRAIN_OUT/accuracy-$candidate.jsonl"
done
time timeout 180 node tools/train/speed.mjs "$CBV_TRAIN_OUT/original.onnx" \
  "$CBV_TRAIN_OUT/tuned.onnx" "$CBV_TRAIN_OUT/compact.onnx" \
  "$CBV_TRAIN_OUT/original-int8.onnx" "$CBV_TRAIN_OUT/color.onnx"
time timeout 180 node test/vision-accuracy.mjs
time timeout 900 npm run bench -- --suite smoke
```

The final two commands read the model at `public/models/piece-classifier.onnx`.
For a before/after comparison, run both once with the pinned baseline and
again with the selected model. Keep the matching metadata beside it.
