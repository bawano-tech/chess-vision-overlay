# Piece-classifier training

Run from the worktree root on Linux with Python 3.12, Node 24, FFmpeg with
libx264, and libcairo. Models take a dynamic batch of 32 × 32 tiles in
`[0, 1]`, row-major within each channel and bottom rank first across a
board. The baseline uses grayscale and the shipped variant uses channel-first
RGB. Output is a 13-class softmax in fenshot's `1KQRBNPkqrbnp` order.
The extension normally batches 64 tiles and can classify a subset.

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
git show 69bbef5:public/models/piece-classifier.onnx > "$CBV_TRAIN_OUT/baseline.onnx"
timeout 100 .venv/bin/python tools/train/test_pipeline.py
time timeout 1800 nice -n 5 .venv/bin/python tools/train/train.py \
  --threads 4 --arch fenshot --checkpoint "$CBV_TRAIN_OUT/tuned.pt" \
  fit --epochs 2 --epoch-tiles 98304 --lr 0.00015 --cache-only
time timeout 1800 nice -n 5 .venv/bin/python tools/train/train.py \
  --threads 4 --arch fenshot --checkpoint "$CBV_TRAIN_OUT/tuned.pt" \
  fit --epochs 2 --stop-after-epochs 1 --epoch-tiles 98304 --lr 0.00015
time timeout 1800 nice -n 5 .venv/bin/python tools/train/train.py \
  --threads 4 --arch compact --checkpoint "$CBV_TRAIN_OUT/compact.pt" \
  fit --epochs 5 --stop-after-epochs 4 --epoch-tiles 131072 --lr 0.0015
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

# Try both light/dark assignments of the two metallic finishes.
time timeout 1200 nice -n 5 .venv/bin/python tools/train/corpus.py \
  --boards 840 --bench "$CBV_BENCH_OUT/tiles/train" --seed 6182 --channels 3 \
  --mix-metal-colors --output "$CBV_TRAIN_OUT/train-rgb-mixed.npz"
time timeout 1200 nice -n 5 .venv/bin/python tools/train/color_branch.py \
  --threads 2 --checkpoint "$CBV_TRAIN_OUT/color-mixed.pt" fit \
  --corpus "$CBV_TRAIN_OUT/train-rgb-mixed.npz" --train-tiles 48000 --epochs 6 --lr 0.0018
time timeout 90 .venv/bin/python tools/train/color_branch.py \
  --threads 1 --checkpoint "$CBV_TRAIN_OUT/color-mixed.pt" \
  export --output "$CBV_TRAIN_OUT/color-mixed.onnx"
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
time TMPDIR="$CBV_TRAIN_OUT/tmp" timeout 240 nice -n 10 taskset -c "$calibration_cpu" \
  .venv/bin/python tools/train/quantize.py --conv-index 1 --output "$CBV_TRAIN_OUT/middle-int8.onnx"
time TMPDIR="$CBV_TRAIN_OUT/tmp" timeout 240 nice -n 10 taskset -c "$calibration_cpu" \
  .venv/bin/python tools/train/quantize.py --model "$CBV_TRAIN_OUT/color-mixed.onnx" \
  --corpus "$CBV_TRAIN_OUT/train-rgb-mixed.npz" --conv-index 1 \
  --output "$CBV_TRAIN_OUT/color-mixed-int8.onnx"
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
for candidate in original tuned compact original-int8 middle-int8 color color-mixed color-mixed-int8; do
  time timeout 900 nice -n 8 node tools/train/evaluate.mjs "$CBV_TRAIN_OUT/$candidate.onnx" \
    > "$CBV_TRAIN_OUT/accuracy-$candidate.jsonl"
done
time timeout 300 taskset -c 4 node tools/train/speed.mjs "$CBV_TRAIN_OUT/original.onnx" \
  "$CBV_TRAIN_OUT/tuned.onnx" "$CBV_TRAIN_OUT/compact.onnx" \
  "$CBV_TRAIN_OUT/original-int8.onnx" "$CBV_TRAIN_OUT/middle-int8.onnx" \
  "$CBV_TRAIN_OUT/color.onnx" "$CBV_TRAIN_OUT/color-mixed.onnx" "$CBV_TRAIN_OUT/color-mixed-int8.onnx"
time timeout 180 node test/vision-accuracy.mjs
time timeout 900 npm run bench -- --suite smoke
```

The final two commands read the model at `public/models/piece-classifier.onnx`.
For a before/after comparison, run both once with the pinned baseline and
again with the selected model. Keep the matching metadata beside it.

## Observed wall times

| Stage | Time on the shared server |
| --- | ---: |
| Bench train tile export, 360 boards | 7m 12s |
| Bench test tile export, 500 boards | 8m 43s |
| Grayscale corpus generation, 3,960 boards | 14m 39s |
| RGB corpus generation, 1,960 boards | 6m 11s |
| Mixed-palette RGB generation, 1,200 boards | 6m 08s |
| Smoke video generation | 11m 42s |
| Standard video generation, five batches | 33m 00s |
| Grayscale test-export / smoke / standard eval preparation | 27s / 1m 46s / 7m 16s |
| Grayscale YouTube and fenshot eval preparation | 28s |
| RGB eval preparation across all sources | 13m 06s |
| Frozen fenshot scores for grayscale fitting | 14m 25s |
| Fine-tuning, first of two scheduled epochs | 13m 38s |
| Compact fitting, four of five scheduled epochs, including the capped run | 30m 00s |
| Colour / mixed-palette colour fitting | 4m 51s / 2m 41s |
| ONNX export of fine-tuned / compact / colour / mixed-palette | 7s / 20s / 13s / 8s |
| Int8 calibration of original / middle-only / mixed-palette middle-only | 1m 07s / 59s / 1m 09s |
| Held-out accuracy, original / fine-tuned / compact | 4m 24s / 4m 26s / 2m 20s |
| Held-out accuracy, original int8 / original middle-only int8 | 5m 32s / 5m 18s |
| Held-out accuracy, colour / mixed palettes / mixed palettes int8 | 7m 35s / 5m 18s / 5m 13s |
| Eight-model WASM speed ranking, pinned to server CPU 4 | 2m 15s |

The original fitting command spent 30m on the teacher cache, one complete
fine-tuning epoch, validation, and the start of the second epoch. The fitting
commands above stop at the exact completed epoch while preserving the original
learning-rate schedule. The four main fitting commands consumed 67m 33s wall
time and 2h 14m combined process CPU time, including the original teacher
cache. [Full evaluation report](../../docs/reports/piece-model.md)

## Round 2 worker-crop refit

Use the setup above for the repository-local Node packages, Chromium, and
Python CPU environment. Install both Python requirements files. The round 2
baseline is the quantized RGB model at `69bbef5`.

```bash
git show 69bbef5:public/models/piece-classifier.onnx > "$CBV_TRAIN_OUT/baseline.onnx"
time timeout 1800 nice -n 8 .venv/bin/python -u tools/train/generate_worker_training.py \
  --boards 1280 --seed 24619
time timeout 1800 nice -n 8 node tools/train/worker-crops.mjs train
time timeout 1800 nice -n 5 .venv/bin/python -u tools/train/worker_refit.py \
  --threads 4 --checkpoint "$CBV_TRAIN_OUT/refit.pt" fit --stop-after-epochs 2

for mix in .30 .55 .80 1.00; do
  timeout 90 nice -n 8 .venv/bin/python tools/train/worker_refit.py \
    --threads 1 --checkpoint "$CBV_TRAIN_OUT/refit.pt" export \
    --mix "$mix" --output "$CBV_TRAIN_OUT/refit-${mix//./}.onnx"
done

time timeout 1800 nice -n 5 .venv/bin/python -u tools/train/worker_refit.py \
  --threads 2 --checkpoint "$CBV_TRAIN_OUT/linear.pt" calibrate

for mix in .45 .75 1.00; do
  timeout 90 nice -n 8 .venv/bin/python tools/train/worker_refit.py \
    --threads 1 --checkpoint "$CBV_TRAIN_OUT/linear.pt" export \
    --mix "$mix" --output "$CBV_TRAIN_OUT/linear-${mix//./}.onnx"
done
```

The training positions exclude all games assigned to the smoke and standard
videos. The artwork comes from the existing train-tagged bench sets and the
two licensed additions documented above. Metallic finishes vary brightness,
relief, and hue across silver, gold, bronze, and cooler palettes. Both
colours are rendered on green and other board themes with independent square
overlays, JPEG or H.264, and sub-pixel crop offsets. Chromium takes the same
4%-padded bitmap capture at 512 × 512 as the worker, then extracts the
rounded board rectangle using the extension's RGB sampler. Some training
samples use native crops or the worker's foreground-contrast transform.

The fit uses occupied tiles and the frozen quantized backbone's six
white-minus-black logits. It starts from the deployed colour head and
penalizes drift, with a larger penalty on original artwork. Validation holds
out complete synthetic boards. Export interpolates the colour tensors back
toward the deployed weights and writes them into the existing ONNX graph.
The calibration variant freezes the intermediate colour features too and
fits the 48-weight final projection and bias on 12,288 occupied tiles.
The convolution operators, quantization scales, and tensor interface are
shared across all candidates.

To resume sampling the training images, copy the partial `worker-train.tmp`
to a separate file and set `CBV_WORKER_TRAIN_RESUME` to that file. Keep the
same rendered manifest. Sampling trims an incomplete final board and starts
at the next manifest record.

For held-out evaluation, generate the same smoke and standard videos and
500 test exports as above. Pack the native crops and the goldens using
`--channels 3`. Then use Chromium to collect the production-sized crops.

```bash
time timeout 1800 nice -n 8 node tools/train/worker-crops.mjs smoke
bash tools/train/worker-standard.sh
bash tools/train/worker-standard.sh native
time timeout 1800 node tools/train/evaluate.mjs "$CBV_TRAIN_OUT/baseline.onnx"
time timeout 1800 node tools/train/evaluate.mjs "$CBV_TRAIN_OUT/linear-100.onnx"
time timeout 900 node tools/train/speed.mjs "$CBV_TRAIN_OUT/baseline.onnx" \
  "$CBV_TRAIN_OUT/linear-100.onnx"
CBV_VISION_TEST_MODEL="$CBV_TRAIN_OUT/linear-100.onnx" \
  timeout 600 node test/vision-accuracy.mjs
```

The worker-crop commands decode truth openings and move frames from the
actual encoded videos with FFmpeg. They reconstruct I420 VideoFrames using
the colour space reported by Chromium's video decoder and run board search
and refinement at the production dimensions. Set `CBV_WORKER_LIVE_SEEK=1`
to use direct Chromium video-element seeking. Classifier scores use the
truth orientation. Standard collection saves independent five-clip shards
and combines them in scenario order.
The evaluator records same-shape opposite-colour errors, the subset assigned
at least 0.90 confidence, and tile and board scores for each set and theme.
Set `CBV_EVAL_SOURCES` to a comma-separated source list to score a subset.
An optional comma-separated clip list after the worker suite name is useful
for a focused trace. Use a separate output directory for partial collections.

Run the end-to-end before and after commands with the matching artifact in
`public/models/`. The standard coordinator invokes six five-clip shards
at 1× and runs two at a time. Each shard and smoke invocation has its own
timeout and log.

```bash
cp "$CBV_TRAIN_OUT/baseline.onnx" public/models/piece-classifier.onnx
git show 69bbef5:public/models/piece-classifier.json > public/models/piece-classifier.json
bash tools/train/bench-round2.sh before smoke
bash tools/train/bench-round2.sh before standard
cp "$CBV_TRAIN_OUT/linear-100.onnx" public/models/piece-classifier.onnx
git show HEAD:public/models/piece-classifier.json > public/models/piece-classifier.json
bash tools/train/bench-round2.sh after smoke
bash tools/train/bench-round2.sh after standard
```

The 1,280 renders took 29m 55s. Chromium sampling took another 17m 23s
after resuming from the first 188 boards. The full refit reached two
epochs in its 30m run and retained epoch one. The final projection fit
took 2m 22s. See the [round 2 report](../../docs/reports/piece-model-2.md)
for the candidate comparison and verification measurements.
