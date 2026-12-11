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
