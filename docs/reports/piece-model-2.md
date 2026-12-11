# Piece classifier round 2

## Method

The baseline is the RGB, middle-convolution int8 model at `69bbef5`.
The original classifier input and 13-class output order are used throughout.

Training renders used the 11 train-tagged bench sets plus Totoy and
Papercut. The source PGNs exclude every game used by the video suite.
Chessnut, Kiwen-Suwi, MPChess, Firi, and California were held out with
the videos, YouTube frames, and fenshot cases.
Metallic, low-contrast, bright, and natural palettes vary independently
of board theme. The crops include green backgrounds, varied contrast,
capture offsets, overlays, JPEG, and H.264. The Chromium crop pass uses
the extension's 4% capture pad, 512 × 512 low-quality bitmap resize,
rounded board bounds and 32 × 32 RGB sampler. Some training examples
use native crops or the worker's foreground-contrast transform.

The fit uses white-versus-black labels and the frozen backbone's six
same-shape logits. The original colour delta provides an anchor with
extra weight on clean renders. The full refit adjusts the colour head
end to end. A second fit uses cached features from the deployed colour
head and adjusts only its final projection and bias. Validation holds
out complete synthetic boards in both runs. ONNX exports interpolate
the weights toward the prior checkpoint and retain the same nodes,
tensor shapes, and backbone weights.

For video evaluation, FFmpeg extracts the labelled opening and move
frames as I420. Chromium reconstructs VideoFrames with the original
decoder's colour-space metadata and runs the normal search, padded crop
and local refinement. A fresh search follows each labelled game or
layout boundary. Classification uses truth orientation. The result is a
raw classifier sample before any opening recovery. The end-to-end
bench separately exercises the tracker, opening fallback and capture
schedule. The frame-level comparison against direct Chromium video
seeks on smoke-01 found identical rectangles for all 14 frames and a
mean absolute difference of 0.00085 in normalized RGB samples.

A colour error is a nonempty tile read as the opposite colour of the
same shape. A confident colour error assigns that opposite class a
probability of at least 0.90. The native metrics use the round-1
methodology and the full standard suite scores the 513 truth move
frames. The worker suite includes openings as well as these moves.

## Reproduction on standard-04

The comparison uses the same 17 labelled post-move frames in both paths.
All 17 production-sized rectangles were found. The worker diagnostic also
sampled both openings.

| Baseline input | Correct tiles | Exact boards | Same-shape colour errors |
| --- | ---: | ---: | ---: |
| Native truth rectangles | 1,061/1,088 | 1/17 | 25 |
| Production-sized worker rectangles | 1,017/1,088 | 0/17 | 71 |
| Worker rectangles including openings | 1,140/1,216 | 1/19 | 76 |

After calibration, the same 17 production-sized move crops score
1,086/1,088 tiles, 15/17 exact boards and two colour errors.

The calibrated projection reduces colour errors from 175 to 23 on the
three Firi standard clips. The corresponding 47 native
truth crops improve from 2,942/3,008 tiles and 4 exact boards to
2,989/3,008 tiles and 31 exact boards. Native smoke-04 improves from
0/11 to 11/11 exact boards.

| Firi / club-green worker crops | Baseline tiles · exact boards | Calibrated tiles · exact boards | Colour errors before → after |
| --- | ---: | ---: | ---: |
| standard-04 | 1,140/1,216 · 1/19 | 1,213/1,216 · 16/19 | 76 → 3 |
| standard-14 | 1,108/1,152 · 0/18 | 1,146/1,152 · 12/18 | 44 → 6 |
| standard-24 | 969/1,024 · 1/16 | 1,010/1,024 · 3/16 | 55 → 14 |
| smoke-04 | 759/768 · 3/12 | 768/768 · 12/12 | 9 → 0 |

## Runtime and training budget

The server rendered 1,280 training boards in 29m 55s. Chromium sampling
resumed from 188 boards and took 17m 23s for the remaining 1,092. The
corpus produced 30,735 occupied tiles. The full fit was capped at 30m,
with two completed epochs and the first checkpoint retained. That run
used 19m 47s of combined process CPU time. The projection fit cached
12,288 training features and 2,610 validation features, taking 2m 22s
wall time and 49s of combined CPU time. Training used at most six CPU
threads across the overlapping fits.
Standard-video rendering took 86m 13s across six bounded runs. The
combined native and worker standard scoring took 4m 21s for the baseline
and 3m 35s for the calibrated projection.

The selected checkpoint uses the full final-projection calibration.
It scores 31,930/32,000 on the held-out test export, ahead of the
75% projection blend at 31,925 and the full-head refit's 31,914
in candidate screening. On the first 25 standard clips, the native
screen scores 27,336/27,392, 27,327/27,392 and 27,305/27,392,
respectively. The full projection and full-head refit both reach
18/20 in the browser probe and 10/10 on fenshot positives.
Across all 30 standard clips, the full projection scored 456/513 exact
on native crops and 505/561 on worker crops. The 75% blend scored 436/513
and 501/561, respectively, and reached 17/20 on the browser probe.

The server timing probes use Node and the locked ONNX Runtime Web 1.24.1
backend with WASM SIMD, one inference thread, 20 warm-ups, and 60 timed
64-tile samples per session. The sessions alternate within each run.
The initial candidate ranking measured 421.38 ms for the baseline and
413.79 ms for the selected calibration. Other two-model runs measured
188.51 → 195.82 ms on CPU 4, 472.93 → 411.12 ms on CPU 1, and
400.61 → 393.18 ms on CPU 6. The final rerun on CPU 4 measured
184.27 → 192.42 ms. The median of the five paired latency ratios was
0.982. A four-session contention check measured
233.01 and 248.19 ms for duplicate baseline sessions and 292.00 and
295.75 ms for duplicate calibrated sessions. Shared-host variation
limits the comparison. The input, operator graph, tensor layout and
model size are identical. The export changes 43 of the 48 projection
weights and the bias. There is no new Mac timing measurement.

## Verification

The browser accuracy probe finds all 20 YouTube board rectangles before
and after. Exact readings improve from 17/20 to 18/20. The annotation
on `test-agadmator-carlsen-niemann.webp` no longer appears as a pawn in
the browser's result. The other two failed fixtures remain unresolved.

| Check | Baseline | Calibrated |
| --- | --- | --- |
| `node test/vision-accuracy.mjs` | 17/20 exact | 18/20 exact |
| `npm run test` | 72/73, one tracker test timeout | 73/73 on retry, after tracker and capture timeouts on the initial run |
| `npm run test -- --maxWorkers=1` | — | 73/73 with the unchanged test timeouts |
| `npx tsc --noEmit` | Pass | Pass |
| `npm run build` | Pass | Pass |
| Python pipeline and WASM parity | — | 7/7 |


## Held-out accuracy and 64-tile inference

Each source shows tile accuracy and exact boards. The server median and p95
are from the initial ranking. The repeat measurements are listed above.

| Model | Size | Mac-equivalent note | Server median / p95 | Test export | Native standard | YouTube truth | Fenshot positives | Native smoke | Worker standard | Worker smoke | Round-1 aggregate |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| Round 1 | 1.354 MB | M5 not remeasured | 421.38 / 868.64 ms | 99.59% · 429/500 | 99.52% · 394/513 | 99.77% · 18/20 | 100.00% · 10/10 | 99.48% · 33/48 | 99.35% · 462/561 | 99.62% · 41/54 | 99.5656% (66,462/66,752) |
| Worker-crop projection | 1.354 MB | Same graph, M5 not remeasured | 413.79 / 1,051.65 ms | 99.78% · 446/500 | 99.81% · 456/513 | 99.84% · 19/20 | 100.00% · 10/10 | 99.87% · 44/48 | 99.83% · 505/561 | 99.88% · 50/54 | 99.7963% (66,616/66,752) |

The round-1 aggregate pools the test export, native standard, YouTube truth
and fenshot positives. Both models reject the board-free fenshot image.
The worker captures include 48 standard openings and six smoke openings.
Pooling all seven sources gives 108,633/109,184 before and
108,978/109,184 after (99.4953% → 99.8113%). That larger pool counts
both crop types for shared video positions.

## Production-sized crops by piece set and board theme

Parentheses give the number of opposite-colour predictions at confidence
0.90 or higher. Every worker crop was found. The median largest edge
error on the standard worker crops was 0.276 source pixels.

### Standard

| Piece set × theme | Baseline tiles | Baseline exact | Baseline colour | Calibrated tiles | Calibrated exact | Calibrated colour |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| california × teal | 99.98% | 63/64 | 1 (0) | 99.98% | 63/64 | 1 (0) |
| california × wood | 100.00% | 70/70 | 0 (0) | 100.00% | 70/70 | 0 (0) |
| chessnut × grey | 99.97% | 53/54 | 0 (0) | 99.97% | 53/54 | 0 (0) |
| chessnut × lichess-brown | 99.82% | 47/53 | 1 (0) | 99.85% | 48/53 | 0 (0) |
| firi × club-green | 94.84% | 2/53 | 175 (0) | 99.32% | 31/53 | 23 (0) |
| firi × rose | 98.72% | 18/50 | 40 (1) | 99.19% | 29/50 | 25 (0) |
| kiwen-suwi × lichess-blue | 99.89% | 41/44 | 0 (0) | 99.93% | 42/44 | 0 (0) |
| kiwen-suwi × purple | 100.00% | 48/48 | 0 (0) | 100.00% | 48/48 | 0 (0) |
| mpchess × lichess-green | 99.90% | 59/63 | 1 (0) | 99.93% | 60/63 | 0 (0) |
| mpchess × sand | 99.97% | 61/62 | 0 (0) | 99.97% | 61/62 | 0 (0) |
| All | 99.35% | 462/561 | 218 (1) | 99.83% | 505/561 | 49 (0) |

### Smoke

| Piece set × theme | Baseline tiles | Baseline exact | Baseline colour | Calibrated tiles | Calibrated exact | Calibrated colour |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| chessnut × lichess-brown | 99.67% | 11/14 | 0 (0) | 99.67% | 11/14 | 0 (0) |
| firi × club-green | 98.83% | 3/12 | 9 (0) | 100.00% | 12/12 | 0 (0) |
| kiwen-suwi × lichess-blue | 99.90% | 14/15 | 0 (0) | 99.90% | 14/15 | 0 (0) |
| mpchess × lichess-green | 100.00% | 13/13 | 0 (0) | 100.00% | 13/13 | 0 (0) |
| All | 99.62% | 41/54 | 9 (0) | 99.88% | 50/54 | 0 (0) |

## End-to-end Chromium playback at 1×

| Suite | Model | Correct moves | Wrong / missed / extra | Latency p50 / p95 | Dropped-frame delta |
| --- | --- | ---: | ---: | ---: | ---: |
| smoke | Round 1 | 31/48 (64.6%) | 0 / 17 / 6 | 1,012 / 2,404 ms | -2.29 pp |
| smoke | Calibrated | 38/48 (79.2%) | 0 / 10 / 3 | 703 / 1,983 ms | +3.51 pp |
| standard | Round 1 | 265/513 (51.7%) | 0 / 248 / 102 | 632 / 2,761 ms | +0.84 pp |
| standard | Calibrated | 409/513 (79.7%) | 0 / 104 / 43 | 382 / 1,496 ms | +3.62 pp |

| Firi / club-green clip | Baseline moves | Calibrated moves |
| --- | ---: | ---: |
| smoke-04 | 11/11 | 11/11 |
| standard-04 | 2/17 | 6/17 |
| standard-14 | 15/16 | 16/16 |
| standard-24 | 1/14 | 13/14 |

The standard bench uses six five-clip shards with the same 1× settings.
Frames dropped heavily in both extension and no-extension runs on this
host. The tracker’s captures and missed moves depend on that scheduling.
The offline worker-crop counts above run on every labelled frame and
measure the classifier before tracker recovery. The supplied Mac
smoke-04 benchmark of 3/11 moves differs from this server’s 11/11 baseline.

The run used about 4.2 GiB of generated data at the largest disk check.
The generated training and evaluation inputs, checkpoints, and temporary
browser data were removed after verification. The local measurement logs
and reports remain under the ignored training output directory.

## Contract requests

None.
