# Piece classifier training and evaluation

The branch ships the mixed-palette RGB model with its middle fenshot
convolution quantized to int8. The file is 1,354,266 bytes. Its held-out
tile accuracy is 99.5656%, up 0.4779 percentage points from the original.
The float mixed-palette model leads at 99.5880%. The shipped variant is
0.0225 percentage points behind and has the lower measured server median
of the two candidates in the 0.1-point window.

The RGB input uses 32 × 32 channel-first tiles and the same half-pixel
sampling grid as the grayscale model. Sparse inference batches the
changed squares. The fenshot MIT notice accompanies the derived weights.

## Method

The baseline is the original `chess-tiles-v2.onnx` from `ac0e4f8`. The
fine-tune imports fenshot's ONNX weights into an equivalent PyTorch CPU
network with batch normalization already folded into convolution. The
conversion test compares all 832 output probabilities against ONNX Runtime
Web. The compact model learns from labels and the original model's soft
targets on examples it classifies correctly. The colour variants retain the
original model's combined probability for each piece type and learn the
white-versus-black odds from RGB patches. The mixed corpus varies the
assignment of metallic finishes on synthetic renders. The quantization
variants use per-channel int8 convolution weights and unsigned int8
activations, calibrated against 96 training boards.

The 42 game records reserved for the smoke and standard videos were excluded
from synthetic position sampling and the train export. The other 158 records
supplied training positions. The 11 train-tagged
bench piece sets, Totoy, and Papercut supplied all newly rendered piece art.
A board-wise 5% carve-out of that corpus selected training checkpoints. The
five test-tagged styles, YouTube frames, and upstream golden screenshots
were evaluation inputs. Upstream's pretraining corpus was broader and had
its own asset and benchmark split, so the upstream checkpoint carries its
prior exposure.

The held-out bench tile export uses the exported board PNG, its FEN, and
its orientation. The video score uses FFmpeg's decoded frame at each
truth move's frame index, including the updated board rectangle after a
layout change. YouTube truth-crop evaluation uses the fixture labels.
The public fenshot score uses the upstream detector and its crop
arbitration with the manifest orientation. The 10 positive cases count
toward tile and board scores. The board-free case is scored separately.
Overall tile accuracy is micro-averaged over the bench test export,
standard videos, YouTube truth crops and fenshot positives. The smoke
truth-crop score and the end-to-end tracking bench are diagnostic.

Node 24.15.0 used the extension's locked ONNX Runtime Web 1.24.1 on an
AMD EPYC server with WASM SIMD, one inference thread, and full graph
optimization. The ranking run pinned the process to CPU 4. Timing is wall-clock for model inference on 64
preprocessed tiles. Each model gets 20 warm-ups and 60 timed samples
in one alternating run. Mac-equivalent notes apply the paired server
latency ratio to the user-provided 30 ms M5 baseline. They are estimates
across hardware and runtime environments.

## Held-out accuracy and 64-tile inference

Each source column shows tile accuracy and exact boards. The overall
column uses 66,752 tiles across the test export, 513 standard move
frames, 20 YouTube truth crops and 10 fenshot positives.

| Model | Size | M5-equivalent | Server median / p95 | Bench test export | Standard videos | YouTube truth crops | Fenshot goldens | Smoke truth crops | Overall tile accuracy |
|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|
| Original fenshot | 1.289 MB | ~30 ms (given) | 198.86 / 383.53 ms | 99.46% · 413/500 | 98.68% · 388/513 | 99.92% · 19/20 | 100.00% · 10/10 | 98.18% · 33/48 | 99.0877% (66,143/66,752) |
| Fine-tuned fenshot | 1.288 MB | ~29.7 ms | 196.69 / 393.72 ms | 99.35% · 406/500 | 98.45% · 410/513 | 99.61% · 15/20 | 100.00% · 10/10 | 97.95% · 35/48 | 98.9169% (66,029/66,752) |
| Compact grayscale | 0.598 MB | ~8.3 ms | 55.26 / 105.20 ms | 94.62% · 183/500 | 94.19% · 204/513 | 88.36% · 12/20 | 97.19% · 8/10 | 92.94% · 22/48 | 94.3133% (62,956/66,752) |
| Original, int8 convs | 1.125 MB | ~21.7 ms | 143.94 / 396.31 ms | 99.30% · 405/500 | 98.50% · 386/513 | 99.77% · 17/20 | 100.00% · 10/10 | 97.82% · 33/48 | 98.9199% (66,031/66,752) |
| Original, middle conv int8 | 1.235 MB | ~27.8 ms | 184.49 / 468.19 ms | 99.41% · 411/500 | 98.61% · 392/513 | 99.92% · 19/20 | 100.00% · 10/10 | 98.21% · 33/48 | 99.0337% (66,107/66,752) |
| Colour-corrected fenshot | 1.404 MB | ~36.0 ms | 238.60 / 449.01 ms | 99.23% · 423/500 | 98.82% · 397/513 | 97.34% · 14/20 | 99.84% · 9/10 | 98.18% · 33/48 | 99.0008% (66,085/66,752) |
| Colour-corrected, mixed palettes | 1.404 MB | ~32.4 ms | 214.94 / 492.40 ms | 99.60% · 430/500 | 99.56% · 390/513 | 99.77% · 18/20 | 100.00% · 10/10 | 99.48% · 33/48 | 99.5880% (66,477/66,752) |
| Mixed palettes, middle conv int8 | 1.354 MB | ~31.3 ms | 207.45 / 393.82 ms | 99.59% · 429/500 | 99.52% · 394/513 | 99.77% · 18/20 | 100.00% · 10/10 | 99.48% · 33/48 | 99.5656% (66,462/66,752) |

All eight candidates rejected the fenshot board-free case. The compact
model ran 3.60× faster than the original in the ranking run and scored
94.3133% on held-out tiles despite reaching 99.34% in internal validation.
The shipped candidate ran at 207.45 ms per board, versus 198.86 ms for
the original. Median process CPU times were 190.52 and 179.05 ms,
respectively. The 10 ms laptop target remains unmet for the shipped model.
Timing varied with shared-host load.

### Firi held-out subset

| Source | Original tiles · exact boards | Shipped tiles · exact boards |
|---|---:|---:|
| Test export | 7,379/7,552 · 32/118 | 7,422/7,552 · 48/118 |
| Standard video frames | 5,424/5,824 · 0/91 | 5,700/5,824 · 4/91 |
| Smoke-04 frames | 652/704 · 0/11 | 692/704 · 0/11 |

The shipped model had one error on ten smoke-04 truth crops and two on
the remaining crop. The original had three to six errors per crop.

## Browser verification

The browser probe uses Chromium 160 with the extension's board finder,
classifier, and orientation logic.

| Metric | Original | Shipped |
|---|---:|---:|
| Exact YouTube boards with detected rectangles and inferred orientation | 18/20 | 17/20 |
| Exact boards with detected rectangles and truth orientation | 18/20 | 17/20 |
| Board rectangles within the probe's 1.5% error threshold | 20/20 | 20/20 |
| Median full classifier call on detected boards | 499.3 ms | 405.7 ms |
| Median two-square classifier call | 7.2 ms | 3.9 ms |

The probe checked agreement between full and incremental probabilities
on identical pixels. The annotation-arrow pawn on
`test-agadmator-carlsen-niemann.webp` and the cursor-covered king on
`test-agadmator-topalov-yagiz.webp` remain errors in the browser path.
The shipped model adds a pawn-colour error on the detected crop of
`test-agadmator-carlsen-svidler4.webp`. Its classification of that
frame's truth crop is exact.

### Headless smoke at 1×

| Scenario | Original correct / wrong / missed / extra | Shipped correct / wrong / missed / extra |
|---|---:|---:|
| smoke-01 | 0 / 0 / 13 / 0 | 0 / 0 / 13 / 3 |
| smoke-02 | 5 / 0 / 8 / 2 | 5 / 0 / 8 / 2 |
| smoke-03 | 11 / 0 / 0 / 0 | 11 / 0 / 0 / 0 |
| smoke-04 | 0 / 0 / 11 / 0 | 0 / 0 / 11 / 0 |
| **Overall** | **16 / 0 / 32 / 2** | **16 / 0 / 32 / 5** |

| Metric | Original | Shipped |
|---|---:|---:|
| Correct move rate | 33.3% | 33.3% |
| Move latency p50 / p95 | 619 / 1,245 ms | 561 / 961 ms |
| Wrong-position time / longest interval | 48.607 / 30.000 s | 42.040 / 30.000 s |
| Tracker page median per sample | 1.30 ms | 1.20 ms |
| Dropped-frame delta, extension on vs off | +1.64 pp | +3.76 pp |
| Smoke command wall time | 5m 12s | 4m 50s |

Both models scored 0/11 end-to-end Firi moves. Both runs detected
three of five games overall. The smoke timings and dropped-frame
measurements reflect load during each run on this shared server.

## Checks and reproducibility

- `npm run test` finished with 42/43 passing on the shipped branch.
  The existing noisy game-tracker simulation reported 998/1000 correct
  moves and hit its 5 s Vitest timeout. It hit the same timeout with
  the original model and in a single-worker retry.
- `npx tsc --noEmit` and `npm run build` passed. The built ONNX file
  matches the 1,354,266-byte source artifact.
- The four training pipeline regression tests and four bench-generator
  tests passed.
- The before and after commands `node test/vision-accuracy.mjs` and
  `npm run bench -- --suite smoke` completed in headless Chromium.

The main fitting commands spent 67m 33s wall time and 2h 14m combined
process CPU time. The grayscale and RGB corpora, extracted frames, and
temporary checkpoints were removed after scoring. [Reproduction commands
and per-stage timings](../../tools/train/README.md).

## Contract requests

None.
