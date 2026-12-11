# Tracker fixes

The tracker evaluates both initial sides when placement permits. It estimates the
side from paired square highlights, then uses the first legal observed change to
resolve the start. Accepted transitions must explain all reliable changed
squares. A two-ply transition needs evidence for the source square of each move.
A held piece can look like a legal move, so a transition with no matching new
highlight is rejected when the previous move is still marked.

An exact known position can restore the cursor at any time. A different move
from that cursor creates a line anchored to its parent position. The panel renders
nested lines beneath their branch moves and keeps the containing game selected
while following or seeking a line.

## Real YouTube recordings

The replay compares placement and turn at the last classification at or before
each screenshot. Of the 72 checkpoints, 64 contain stable positions and eight
show a piece being dragged. The labels include the screenshot and move evidence
for each judgement. v2 uses the visible Lichess move list. The move audit
matches UCI and mover colour in chronological order, then checks exact
before/after positions separately. [Replay instructions](../../test/replay/README.md)

| Recording | Stable positions correct, before → after | Recorded moves absent from the move evidence | Move edges with wrong or unsupported positions | Root games, before → after / actual | Analysis lines, before → after | Rejected classifications, before → after |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| v1 GothamChess | 23/23 (100%) → 22/23 (95.7%) | 0 → 0 | 0 → 0 | 1 → 1 / 1 | 0 → 0 | 34/81 (42.0%) → 19/81 (23.5%) |
| v2 Eric Rosen | 9/19 (47.4%) → 17/19 (89.5%) | 9 → 0 | 17 → 0 | 2 → 1 / 1 | 0 → 0 | 350/390 (89.7%) → 71/390 (18.2%) |
| v3 agadmator | 18/22 (81.8%) → 22/22 (100%) | 0 → 0 | 4 → 0 | 3 → 1 / 1 | 0 → 2 | 169/270 (62.6%) → 18/270 (6.7%) |
| All three | 50/64 (78.1%) → 61/64 (95.3%) | 9 → 0 | 21 → 0 | 6 → 3 / 3 | 0 → 2 | 553/741 (74.6%) → 108/741 (14.6%) |

The actual old worker published `uncertain` on 19/317 (6.0%), 148/373 (39.7%)
and 112/414 (27.1%) of snapshots. Those denominators include throttled idle and
motion updates. The before/after replay comparison uses the same saved
classifications for both trackers. A fresh YouTube run would be needed to
measure the new worker's snapshot share on these clips.

The v1 mismatch occurs at 224.8 s. The screenshot has returned from a rewind,
but the old worker had held the pre-rewind position and did not classify the
return until 226.83 s. Both v2 misses are also between classification records.
The next recorded reads at 919.60 s and 1092.27 s show the positions in the
919.40 s and 1091.5 s checkpoints.

### What drove uncertainty

- v1's castling showed the king on its new square while the rook remained on
  its original square. Yellow markings coexist with unrelated red squares and
  arrows. Captions cover the back rank in the composite YouTube screenshots, but
  do not appear in the sampled video crops reviewed here.
- v2 starts during a held bishop preview, so the first classification shows the
  bishop on b7 before the move. Later, the held white queen appears on g2 while
  the marks for Black's knight move are still visible. The committed queen move
  is Qf5. After a sparse read missed a moved square, a full read could recover
  the pair. The worker now retries a rejected settled sparse read on the same
  crop.
- v3 contains legitimate rewinds as well as overlaid arrows and moving pieces.
  An orange arrow at 337.23 s was read as an extra pawn on f5. Restoring the
  branch points and rejecting any transition with unexplained strong evidence
  prevented those readings from rewriting the position.

## Chromium bench

| Suite | Correct / wrong / missed / extra, before → after | Correct, before → after | Latency p50 / p95, before → after | Wrong-position seconds, before → after | Dropped frames with extension, before → after | Dropped frames without extension, before → after |
| --- | --- | ---: | --- | ---: | --- | --- |
| Smoke | 20 / 0 / 28 / 2 → 34 / 0 / 14 / 0 | 41.7% → 70.8% | 378 / 927 ms → 156 / 593 ms | 38.905 → 29.772 | 1,073/4,500 (23.84%) → 1,164/4,500 (25.87%) | 1,246/4,500 (27.69%) → 1,003/4,500 (22.29%) |
| Standard | 163 / 6 / 344 / 103 → 278 / 0 / 235 / 82 | 31.8% → 54.2% | 584 / 1,576 ms → 186 / 712 ms | 302.147 → 226.849 | 10,915/44,100 (24.75%) → 10,505/44,100 (23.82%) | 10,987/44,100 (24.91%) → 8,054/44,100 (18.26%) |

| Smoke clip | Correct, before → after | Latency p50 / p95, before → after | Wrong-position seconds, before → after |
| --- | ---: | --- | ---: |
| smoke-01 | 3/13 (23.1%) → 12/13 (92.3%) | 381 / 927 ms → 124 / 251 ms | 11.421 → 1.924 |
| smoke-02 | 6/13 (46.2%) → 11/13 (84.6%) | 300 / 1,332 ms → 140 / 728 ms | 3.510 → 4.400 |
| smoke-03 | 11/11 (100%) → 11/11 (100%) | 408 / 707 ms → 244 / 593 ms | 3.574 → 3.048 |
| smoke-04 | 0/11 (0%) → 0/11 (0%) | — | 20.400 → 20.400 |

The smoke suite met both latency targets. Its exact opening-position score fell
from 4/5 to 1/5 despite detecting most later moves on the readable boards. The
bench counts a game only when the tracked opening placement, turn and rights
match; a late first observation can still score later moves. Its jump score
remained 1/1. Standard met the p50 target and exceeded the 700 ms p95 target
by 12 ms. Its exact opening-position and jump scores held at 23/42 and 5/6.
The orientation score, which also requires an exact opening, moved from 4/6
to 2/6 on smoke and from 24/48 to 22/48 on standard.

In the additional snapshot diagnostic, smoke-02's first tracked board was
already after e4. The second game reached its exact opening. Smoke-01 scored
only 3/13 moves in that repeat and its startup was correct. Short animation
windows and capture timing still make that clip sensitive to the run.

The four smoke clips ran together. The standard suite ran as six disjoint
five-clip batches at 1× to stay within the command timeout. The standard totals
use all 30 clips and recompute percentiles over individual matched moves. Both
versions used fresh profiles and Playwright's Chromium 160.0.8195.19 on this
server. The grouping and shared CPU affect timing and frame drops. Frame drops
were recorded without tuning against them. The extension-on minus off dropped
percentage-point difference moved from −3.84 to +3.58 on smoke and from −0.16
to +5.56 on standard. The smoke report timestamps are
`2026-12-11T13-51-43.175Z` and `2026-12-11T14-06-53.505Z`.
The standard before batches finished from 13:58:05 to 14:04:32 UTC and the
after batches from 14:09:55 to 14:10:05 UTC. The raw bench reports are in
`bench/out/`.

### The 280 px smoke board

A diagnostic run of the baseline worker on smoke-01 held the right rectangle
throughout, within 0.3 px of the 280 px truth. Its settled full-board top classes
agreed with the rendered positions. The blocker was the global stillness gate.
For example, the c6 change reached the gate at 4.87 s and the next
classification was at 7.70 s, after Nc3. A later stretch from 10.83 to 15.40 s
spanned four moves before another classification. Repeated motion on other
squares could starve the gate even at the existing 8 Hz burst rate. The
diagnostic run recorded 2/13 scored moves and 1,808/3,075 ms p50/p95. The
uninstrumented baseline figures are in the table.

The updated worker tests relevant square stability and can check a transition
during unrelated motion. An exact last-move highlight can confirm a newly
landed move before its changed squares settle. Unconfirmed animation frames
still need to settle, which prevents an e2–e4 animation from becoming e2–e3 and
e3–e4 in history. Normal sampling remains 4 Hz for ten seconds after activity,
with the existing 8 Hz burst and 1 Hz idle sampling. A first-seen timestamp
older than 600 ms is bounded by the current classification time so a prior
obstruction cannot date subsequent moves several seconds early. Smoke-04's firi set remains
within the separate piece-model work.

## Verification

- `npm run test` passed all 51 tests across eight files using the worktree-local
  Chromium install. The full suite also passed with a single Vitest worker.
- `npx tsc --noEmit` and `npm run build` passed.
- The panel Playwright suite passed 7/7 in Chromium 160. The new test covers
  inline rendering, game picker filtering, branch seeking and return to main.
- The two replay excerpts total 1,095,048 bytes. They contain only classifier
  output and chess observations. The recordings were used read-only.

## Contract requests

The existing `TrackedGame.parent?: { gameId: string; ply: number }` is sufficient
for analysis lines. To let the panel show genuine turn ambiguity at a mid-game
entry, add `startTurnKnown?: boolean` to `TrackedGame`. An explicit `false` would
mark the side in `startFen` provisional. Omitted values retain the existing
behaviour. The tracker currently keeps the alternative internally while
publishing a valid FEN. No shared contracts changed.

## Round 2

Baseline `4e96ecf` contains the round-1 tracker and the fine-tuned RGB model.
The Mac reference used 1× Chromium headless. Its standard suite scored 357/513
(69.6%) with 0 wrong, 156 missed and 68 extra moves, 73/247 ms p50/p95,
31/42 exact openings, 29/48 correct flips and 106.472 wrong-position seconds.
Its smoke suite scored 37/48 (77.1%). The tables below use the before and after runs on the Linux server.

### Burst recovery and missing samples

The Mac move histories contain both in-game bursts and returns to a different
game after a boardless segment. Standard-08, -16, -20 and -28 forked after
in-game bursts. Standard-07, -09, -17, -27 and -29 also lost the start of the
second real game. Those cuts flip the displayed board. Treating the automatic
flip as an explicit seek restored the first game's start instead of opening the
second game.

After the usual one- and two-ply paths fail, a settled full read searches
three and four plies. Every searched move must touch observed changed squares.
The search checks all reliable changed squares, considers castling and en passant,
and uses the last-move origin and destination to disambiguate. It leaves equally
supported paths pending and can extend them through later readings without
starting a new game. Standard-28 regresses without a special case for e5. One
white knight leaves e5 and another white knight replaces it, so e5 finishes with
the same class. The last highlight and the rest of the changed squares distinguish
the played `Nc6 Qd7 N4e5` from an unplayed knight detour.

The generator leaves only 33 ms and 17 ms of fully settled exposure after the
first two moves in standard-16's rapid sequence. Several similar intervals in
standard-08, -20, and -28 are 33–100 ms. That is shorter than the 125 ms burst
interval. Standard-16 also changes layout at 9.0 s. The trace saw old crop
checks at 9.083 and 9.583 s, search at 10.083 s, and the first settled crop at
10.683 s. The capture scheduler now takes the next available frame when changing
between search and crop. The steady 4 Hz, 8 Hz and 1 Hz rates stay in place. Paired pink highlights now
provide evidence for the early legal-transition path on those clips.

### Firi on club-green

The instrumented browser found the expected rectangles within 0.61 intrinsic
pixels and inferred the correct orientation on all 35 sampled affected crops.
The raw classifier produced 0/35 exact sampled worker crops and the tracker
could initialize from 0/35. Tile accuracy was 561/576 on smoke-04, 547/576 on
standard-04, 486/512 on standard-14, and 547/576 on standard-24. Running on the
native truth rectangle produced 562/576, 559/576, 496/512 and 559/576. The
dominant error was the opposite colour for the same piece shape. On the
standard-04 opening the black queen scored 0.217 for black and 0.737 for white.

The opening fallback tests for the full standard piece arrangement with weak
colour disagreement, tries a foreground contrast boost, and keeps it only if
the enhanced reading supports the opening. It reuses that contrast on the same
board and processes changed squares for sparse reads. The contrast changes
2779/2816 tiles to correct from 2741/2816 on the 44-crop native truth probe.
Exact boards improve from 2/44 to 19/44. The 35 club-green samples improve
from 2176/2240 to 2208/2240 tiles and 1/35 to 14/35 exact boards. Model weights,
base extraction and classifier tensor normalization are unchanged. Combining
the two colour scores for a strongly supported shape recovered 8/8 affected
opening and cursor crops, up from 3/8 with contrast alone. Short Chromium
traces published exact flipped openings and early moves on standard-04, -14
and -24. In instrumented smoke-04, all three burst moves entered the same game
after a multi-second sample gap. Two move timestamps fell outside the bench's
two-second matching window even though history contained the moves.

Standard-04 still loses the continuation after its 9.0 s resize. The worker
reacquired the rectangle at 9.233 s and refined it to approximately
`[745.9, 25.8, 507.4, 507.5]`, within 0.25 intrinsic pixels of the intended
position. Its flip stayed correct. The settled live crop at 9.700 s read the
c4 change but gave the unmoved white rook on h1 0.030 white versus 0.947 black
and the white pawn on h2 0.076 white versus 0.890 black. Those confident
colour disagreements blocked the transition. They persisted into the second
opening. A native truth crop could initialize that opening. The worker-size
crop could not. The residual is sensitive to classifier input resolution. The
opening correction is limited to complete, strongly supported opening shapes.

### Openings, orientation and wrong-position intervals

The first verified crop can publish an exact opening immediately. A rotated
broadcast cut remains a normal reading. Only an explicit seek or flip override
asks the tracker to restore history. A mid-game start whose side is ambiguous
publishes `startTurnKnown: false`, and the panel labels that side provisional.
The first observed legal move can revise the start and confirm the turn.

The standard-18 trace found the exact jump placement at 14.567 s. It contained
no last-move pair and either turn was legal. Black's `Rab8` was the next
observation at about 17.2 s, when the tracker could confirm Black's turn.
The bench compares the FEN turn during that interval even while the panel
labels it provisional. Its longest metric also includes periods with no
position during startup. The verification table preserves that metric.

### Server verification

Before uses `4e96ecf` and after uses `b146238`. Both ran in Chromium 160 new
headless mode at 1×. Smoke ran as four clips and standard as six five-clip
batches. Latency percentiles are recomputed from
all matched moves. One baseline standard batch hit a navigation timeout and
was rerun. Shared-host contention materially affected capture throughput. In
the initially concurrent baseline batches, reported tracking rates were about
0.8–1.4 samples/s and playback wall time often exceeded video duration. The
Mac speed reference appears above. Server frame drops
are reported without tuning for them.

| Suite | Correct / wrong / missed / extra | Correct rate | Latency p50 / p95 (ms) | Wrong position total / longest (s) | Exact openings | Flips |
| --- | --- | --- | --- | --- | --- | --- |
| Smoke | 12 / 0 / 36 / 3 → 48 / 0 / 0 / 0 | 25.0% → 100.0% | 609 / 10,012 → 206 / 1,012 | 63.450 / 30.000 → 8.438 / 2.424 | 3/5 → 5/5 | 2/6 → 6/6 |
| Standard | 32 / 0 / 481 / 80 → 478 / 0 / 35 / 3 | 6.2% → 93.2% | 264 / 3,134 → 203 / 983 | 558.507 / 48.000 → 100.482 / 20.000 | 19/42 → 40/42 | 16/48 → 45/48 |

| Suite | Dropped with extension | Dropped without extension | On minus off |
| --- | --- | --- | --- |
| Smoke | 2,329/4,500 (51.76%) → 1,319/4,500 (29.31%) | 1,581/4,500 (35.13%) → 1,274/4,500 (28.31%) | +16.62 pp → +1.00 pp |
| Standard | 16,769/44,100 (38.02%) → 10,562/44,100 (23.95%) | 10,360/44,100 (23.49%) → 8,662/44,100 (19.64%) | +14.53 pp → +4.31 pp |

### Named clips

Each server column is before → after. Counts are correct / wrong / missed / extra.
Wrong-position time is shown as total / longest. The Mac column is the supplied baseline.

| Clip | Mac correct | Server counts | Server correct | Server p50 / p95 (ms) | Server wrong total / longest (s) | Server openings / flips |
| --- | --- | --- | --- | --- | --- | --- |
| smoke-04 | 0.0% | 0 / 0 / 11 / 0 → 11 / 0 / 0 / 0 | 0.0% → 100.0% | — / — → 200 / 1,563 | 20.400 / 30.000 → 2.583 / 2.020 | 0/1 / 0/1 → 1/1 / 1/1 |
| standard-04 | 0.0% | 0 / 0 / 17 / 0 → 2 / 0 / 15 / 0 | 0.0% → 11.8% | — / — → 237 / 335 | 20.783 / 20.000 → 15.027 / 20.000 | 0/2 / 0/2 → 1/2 / 1/2 |
| standard-07 | 33.3% | 0 / 0 / 18 / 6 → 18 / 0 / 0 / 0 | 0.0% → 100.0% | — / — → 124 / 684 | 15.319 / 12.000 → 1.570 / 1.111 | 1/2 / 1/2 → 2/2 / 2/2 |
| standard-08 | 30.0% | 0 / 0 / 20 / 2 → 20 / 0 / 0 / 0 | 0.0% → 100.0% | — / — → 287 / 601 | 22.753 / 33.881 → 2.938 / 2.637 | 0/1 / 0/2 → 1/1 / 2/2 |
| standard-09 | 41.7% | 0 / 0 / 12 / 2 → 12 / 0 / 0 / 0 | 0.0% → 100.0% | — / — → 168 / 426 | 18.203 / 20.000 → 2.683 / 1.391 | 0/2 / 0/2 → 2/2 / 2/2 |
| standard-14 | 0.0% | 0 / 0 / 16 / 0 → 16 / 0 / 0 / 0 | 0.0% → 100.0% | — / — → 185 / 953 | 22.233 / 20.000 → 2.177 / 1.461 | 0/2 / 0/2 → 2/2 / 2/2 |
| standard-16 | 16.7% | 3 / 0 / 15 / 12 → 17 / 0 / 1 / 1 | 16.7% → 94.4% | 455 / 587 → 260 / 1,288 | 1.033 / 1.488 → 2.363 / 3.363 | 1/1 / 1/1 → 1/1 / 1/1 |
| standard-17 | 23.1% | 3 / 0 / 10 / 7 → 13 / 0 / 0 / 0 | 23.1% → 100.0% | 120 / 135 → 188 / 426 | 2.165 / 1.348 → 2.836 / 2.214 | 1/2 / 0/2 → 2/2 / 2/2 |
| standard-18 | 100.0% | 15 / 0 / 0 / 0 → 15 / 0 / 0 / 0 | 100.0% → 100.0% | 230 / 989 → 186 / 2,114 | 4.073 / 3.322 → 5.576 / 5.014 | 1/1 / 2/2 → 1/1 / 2/2 |
| standard-19 | 100.0% | 0 / 0 / 15 / 0 → 15 / 0 / 0 / 0 | 0.0% → 100.0% | — / — → 222 / 627 | 22.800 / 20.000 → 2.331 / 1.309 | 0/2 / 0/2 → 2/2 / 2/2 |
| standard-20 | 14.3% | 3 / 0 / 18 / 15 → 21 / 0 / 0 / 0 | 14.3% → 100.0% | 186 / 277 → 255 / 675 | 1.490 / 1.490 → 0.928 / 0.975 | 1/1 / 1/1 → 1/1 / 1/1 |
| standard-24 | 0.0% | 0 / 0 / 14 / 0 → 4 / 0 / 10 / 0 | 0.0% → 28.6% | — / — → 108 / 356 | 21.000 / 20.000 → 14.453 / 20.000 | 0/2 / 0/2 → 1/2 / 1/2 |
| standard-27 | 36.4% | 0 / 0 / 11 / 6 → 11 / 0 / 0 / 0 | 0.0% → 100.0% | — / — → 141 / 1,146 | 14.566 / 12.000 → 2.491 / 1.890 | 1/2 / 0/2 → 2/2 / 2/2 |
| standard-28 | 42.9% | 0 / 0 / 21 / 0 → 15 / 0 / 6 / 0 | 0.0% → 71.4% | — / — → 507 / 1,151 | 25.183 / 42.000 → 5.460 / 5.568 | 1/1 / 1/2 → 1/1 / 2/2 |
| standard-29 | 41.2% | 0 / 0 / 17 / 3 → 17 / 0 / 0 / 0 | 0.0% → 100.0% | — / — → 203 / 539 | 16.748 / 15.000 → 3.886 / 2.097 | 1/2 / 0/2 → 2/2 / 2/2 |

The lower-concurrency baseline repeat on standard-01 through standard-15
scored 162/258 (62.8%) at 189/924 ms p50/p95. The after run on those same
clips scored 241/258 (93.4%) at 200/989 ms with zero wrong moves.

### Replay and checks

| Recording | Stable positions correct | Unplayed moves | True root games | Analysis lines | Rejected classifications |
| --- | ---: | ---: | ---: | ---: | ---: |
| v1 | 22/23 → 22/23 | 0 → 0 | 1 → 1 | 0 → 0 | 23.5% → 23.5% |
| v2 | 17/19 → 17/19 | 0 → 0 | 1 → 1 | 0 → 0 | 18.2% → 18.2% |
| v3 | 22/22 → 22/22 | 0 → 0 | 1 → 1 | 2 → 2 | 6.7% → 6.7% |

- `npm run test` passed 72 tests across 12 files.
- `npx tsc --noEmit` and `npm run build` passed.
- The 20-board browser classifier check stayed at 17/20 exact positions and
  20/20 geometries. Full and sparse extraction parity passed.
- Six packaged panel tests passed during concurrent benches. The engine
  depth test timed out waiting for its initial lines, then passed on rerun.

The approved `TrackedGame.startTurnKnown?: boolean` field is implemented.
No additional shared contract changes were needed.

Standard reached 478/513 with 0 wrong moves and 23/30 perfect clips.
The 93.2% score falls short of 95%. The longest wrong-position
interval was 20.000 s on standard and 2.424 s on smoke, both above one second.
