# Stage 1 chess vision bench

## Reproduce

Run these commands from the repository root with Node 24, Python 3.12, Cairo, and FFmpeg with libx264.

```bash
timeout 500 npm ci --no-audit --cache .npm-cache
python3 -m venv .venv
source .venv/bin/activate
timeout 300 python -m pip install --no-cache-dir -r bench/generator/requirements.txt
export PLAYWRIGHT_BROWSERS_PATH="$PWD/bench/out/browser"
timeout 480 npx playwright install chromium --no-shell
timeout 1800 python bench/generator/make_suite.py --suite smoke
timeout 240 python bench/generator/spot_check.py
timeout 480 npm run bench -- --suite smoke --oracle
timeout 480 npm run bench -- --suite smoke --oracle --speed 2 --oracle-delay-ms 250 --oracle-error-rate 0.4
timeout 1800 python bench/generator/make_suite.py --suite standard
timeout 1800 npm run bench -- --suite standard --videos standard-01,standard-02
```

The runner accepts `--videos` as a comma-separated subset of the chosen suite, and the same option lets
the generator resume with the missing video names if a long encode hits the per-command timeout.
`CBV_BENCH_OUT` changes the artifact directory for both tools. Each run writes timestamped JSON and
Markdown into that directory. The JSON includes every scored move, first appearance times, per-pass
long task start times and durations, dropped and total video frames, and estimated wall playback time.
Use the reports' `speed` field to distinguish 1× and 2× runs. A full standard benchmark plays the clips
twice and can exceed 30 minutes at 1×. Split the video list into batches on hosts with a run-time limit.

The committed PGN is 200 games (163,499 bytes) from the Lichess January 2013 CC0 archive, including
eight short completed records whose final board has no automatic chess termination. The reproducible
500-game sample can be generated with
`python bench/generator/fetch_data.py --game-output bench/out/games-500.pgn`.
The original SVGs are tracked, and `python bench/generator/fetch_data.py --pieces` retrieves missing
sprites from the pinned Lila revision. The standard suite uses five held-out sets six times each.
California assets are CC BY-NC-SA and listed for test use. [Lichess open database](https://database.lichess.org/) · [Lila asset licence notes](https://github.com/lichess-org/lila/blob/17d49ab414179ed1749b31caf644412992ede871/COPYING.md)

For stage 4, run `python bench/generator/export_tiles.py --split train --n 8` or change the split to
`test`. Here `--n` counts source boards, each producing 64 labelled RGB tiles plus a 512 × 512 RGB
board crop. Tile size defaults to 64 × 64. Each split has a JSONL index with the FEN, orientation,
piece set, board path, and tile paths with algebraic square names and numeric labels. Class IDs
come from `PIECE_CLASSES`. The stage 4 training split draws exclusively from the eleven
`train` piece sets. Square images are cropped before resizing and include board-scale variation,
coordinates, overlays, and JPEG artefacts.

## Bench hook and scoring

`BENCH=1` adds `http://127.0.0.1/*` and `http://localhost/*` to the bench manifest and enables
`emitBenchSnapshot(snapshot)` via `VITE_BENCH`. The vision stream calls the existing helper with
each `VisionSnapshot`. It posts `{source: 'cbv-bench', snapshot}` on the page. A Playwright init
script installs the listener before playback and records the player's `currentTime` when each
message arrives. The helper also keeps the snapshot's own fields intact. The browser uses a
fresh profile for each pass and compares playback with the built extension against playback
with no extension. Chrome's Long Tasks API includes startup and playback through the media
`ended` event. The dropped-frame percentage uses the summed frame counters as its denominator.

`--oracle` installs a test-only loopback content script, which reads the clip's truth and sends
the same snapshots through `emitBenchSnapshot`. Oracle runs keep the prototype content script
scoped to YouTube. Delay is in video milliseconds. The seeded error stream cycles through
omission, substitution, and insertion when it selects a move for corruption.

Moves align in order within matched game segments. An exact UCI and position match can align
within 2 video seconds of the truth timestamp. A wrong move aligns within half the neighbouring
move spacing, capped at 650 ms. Remaining truth and tracked moves count as missed and extra.
Correct percentage uses the truth move count. Correct moves contribute their first appearance
latency using the browser's media time at message receipt. The p50 is the median and p95 uses
nearest rank. A later correction contributes latency from the first report of the corrected move.

Position comparisons use placement, turn, castling rights, and en passant from FEN. The wrong-position
metric integrates over visible board intervals and excludes the first second after each settled
move. A position with no current snapshot counts as wrong during scored time. New games require
matching start positions within four video seconds. A mid-game cut is a new tracker segment with
`kind: "jump"`, scored separately from new source games. Flip accuracy includes both kinds of
segment. Layout switches record new board rectangles in `boardRects` without creating a game.

## Verification

- All 15 Vitest tests and four Python tests passed. Vitest covers delayed receipt, missed/wrong/extra moves, rapid move alignment, the wrong-position
  grace period, board absence, new games, jump segments, orientation, and history correction. Python checks suite
  balance and coverage, legal FEN replay, frame indices, SVG rasterization, orientation, and
  square and board boundaries.
- The smoke suite produced four 30 s clips and four truth files. The MP4s total 2,121,692 bytes
  (2.02 MiB), encoded in 384.1 s on the shared verification host.
- The 12 PNGs and contact strips are in `bench/out/frames/`. `checks.json` records each exact
  frame time, expected FEN, and pixel comparison. Mean absolute RGB differences from the
  scheduled render ranged from 1.68 to 3.40 levels on the 0–255 scale.
- Both tile splits exported eight board crops and 512 RGB tiles each. Their RGB dimensions, piece-set
  membership, and per-square labels were checked against the indexed FENs.
- `npm run build` passed. `grep -nE 'localhost|127\.0\.0\.1' dist/manifest.json` returned status 1
  with empty output. The shared contracts and hook signature are unchanged.

| Smoke clip | Visual spot-check |
| --- | --- |
| 01 | At 1.70 s the e4 pawn, yellow squares, and green arrow match the opening FEN. At 6.83 s the b1 knight is held at the cursor with the rest of the board in the pre-drop FEN. At 29.33 s the bishop on c4 and queen on g3 match the settled position. |
| 02 | At 1.07 s Black is at the bottom and the orange arrow points to White's e4 pawn. The 13.00 s frame shows only the enlarged talking head. At 18.77 s the new board is White-side down and the orange arrow points to the pawn on b3. |
| 03 | At 3.23 s the red e4 arrow appears on a green board with coordinates off. The 14.00 s cut moves directly to the recorded middlegame with Black's queen on a3. At 16.00 s the arrow and queen are on the a3–b2 capture. |
| 04 | At 2.38 s the flipped corner board shows a blue arrow over White's pawn on e4. At 8.85 s the knight is in flight near the cursor. At 9.02 s the board is visibly smaller and the drag is still active, so both frames retain the pre-drop FEN with the knight rendered separately. |

### Chromium smoke runs

Playwright 1.66.0 with Chrome for Testing 160.0.8195.19 loaded the extension in new headless mode.
The installed browser revision in the shared cache was older than the lockfile required, so
the matching revision was installed under `bench/out/browser`. The runner can retry under Xvfb
when the headless extension launch or content-script check fails.

| Mode | Correct / wrong / missed / extra | Correct | p50 / p95 / max | Wrong position | New games / jumps / flips | Long tasks on / off | Dropped Δ |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 1× oracle, zero errors | 48 / 0 / 0 / 0 | 100.0% | 43 / 149 / 215 ms | 0.055 s | 5/5, 1/1, 6/6 | 34 / 35 | +1.22 pp |

The 1× result is in `bench/out/report-smoke-2026-12-11T09-54-56.163Z.json`. The first
attempt exceeded the playback timeout on the 1080p60 clip. With a longer wall-clock allowance,
the clip completed in 65.4 s with the extension and 75.2 s in the baseline. Chrome reported
3,020 of 4,500 dropped frames with the oracle and 2,965 of 4,500 in the baseline. The shared
host was encoding the standard videos during the runs. Reproducible performance readings for
production tracking require the vision stream and a host with enough resources for real-time playback.

## Contract requests

None.
