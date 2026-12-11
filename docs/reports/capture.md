# Chess Board Vision 0.2.0 capture

Captured in a clean Chromium profile under a 1920 × 1080 Xvfb display. The composite uses a 1520 × 1080 loopback player and the real 400 × 1080 panel at 1×. The panel’s active-tab query is bound to the fixture tab ID. The normal extension content script, vision worker, Stockfish and message routing run in the standard bench build. The fixture player uses the overlay’s existing player ID and has no YouTube styling, browser chrome, accounts or creator footage.

The replay uses a standard game from the January 2013 Lichess CC0-1.0 export. It starts after 3.Nf3, holds the board after 7.Qc3 and omits the PGN usernames. [Game record](https://lichess.org/wjzz9bdm) · [Lichess open database](https://database.lichess.org/)

The video uses Alexis Luengas’s Chessnut pieces under Apache-2.0 on the bench’s Lichess brown palette. The extension’s analysis board uses Colin M. L. Burnett’s GPL-2.0-or-later pieces. [Chessnut source](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/chessnut) · [Apache-2.0 licence](../../bench/data/pieces/LICENSE.chessnut) · [Extension piece licence](../../THIRD_PARTY.md)

The scenario yields eight moves 2.33–2.97 seconds apart. The generated truth places 6…Nc6 at 20.10 seconds and 7.Qc3 at 23.07 seconds. Stockfish 17.1 Lite at depth 18 scores those positions +0.19 and −4.23 from White’s perspective, a 4.42-pawn swing. After 7.Qc3 the capture opens Explore and drags the bishop from f8 to b4. [Scenario](../../bench/data/capture-demo.json)

## Reproduce

From the repository root with Node 24, Python, FFmpeg and Xvfb installed:

```bash
npm ci
python3 -m venv .venv
.venv/bin/pip install -r bench/generator/requirements.txt fonttools brotli
export PLAYWRIGHT_BROWSERS_PATH="$PWD/bench/out/browsers"
npx playwright install chromium
BENCH=1 npm run build
.venv/bin/python tools/capture/render-demo.py
timeout 85 xvfb-run -a -s '-screen 0 1920x1080x24' node tools/capture/record.mjs
```

Pass the take directory printed by the recorder to the exporter:

```bash
.venv/bin/python tools/capture/export.py path/to/take /home/sharif/work/data/cbv-capture
```

The generated replay is `bench/out/videos/demo-replay.mp4` and its frame-aligned move truth is beside it. The capture intermediates are under `bench/out/capture`. The two CDP screencasts share a wall clock and FFmpeg composites them left to right with frame holds at missing sample times. The 1920 × 1080 raw deliverable takes precedence over the style guide’s 1280 × 720 recording default. Store framing removes an unused strip of the video to retain the board, title and full panel at the 1280 × 800 aspect ratio.

## Take timing

| Raw time | Event |
| --- | --- |
| 00:02–00:06 | Board appears and the panel starts tracking |
| 00:22–00:27 | White evaluation changes from +0.15 after 6…Nc6 to −4.16 after 7.Qc3, a 4.31-pawn swing |
| 00:32 | Three engine arrows visible after switching on Arrows on video |
| 00:34 | Hovering the top engine line shows three numbered moves on the video board |
| 00:40 | Panel is exploring 7…Bb4 after a drag from f8 to b4 |
| 00:44 | Back to video has restored analysis of 7.Qc3 |

## Product issues

- The panel reported tracking at replay media time 00:02.07 while its current position was unavailable. The first accepted position was at replay media time 00:05.17, after 3…a6 settled at 00:04.23. The move list therefore starts from the position after 3…a6 and lists 4.h3 as its first move. The take keeps the acquisition period visible.
- The evaluation briefly showed `—` at raw 00:25.96 while Stockfish changed positions. The first reading past −4 appeared at raw 00:26.25.

The software-rendered capture delivered 338 video and 170 panel screencast samples over 46 seconds. The MP4 uses a constant 30 fps timeline with source frames held between samples. The standalone rendered replay has 30 generated frames per second.

## Output inventory

Files are in `/home/sharif/work/data/cbv-capture/out/`. The README clips are cut at 00:19.00 (blunder), 00:25.00 (arrows) and 00:34.75 (Explore). The GIFs loop and each is under 8 MB.

| File | Dimensions | Duration and rate | Size in bytes |
| --- | ---: | --- | ---: |
| `demo-replay.mp4` | 1920 × 1080 | 48 s, 30 fps | 522,902 |
| `gif-arrows.gif` | 960 × 562 | 10 s, 15 fps | 498,498 |
| `gif-arrows.mp4` | 960 × 562 | 10 s, 15 fps | 83,806 |
| `gif-blunder.gif` | 960 × 562 | 10 s, 15 fps | 655,117 |
| `gif-blunder.mp4` | 960 × 562 | 10 s, 15 fps | 126,061 |
| `gif-explore.gif` | 960 × 562 | 10 s, 15 fps | 814,753 |
| `gif-explore.mp4` | 960 × 562 | 10 s, 15 fps | 157,942 |
| `promo-tile.png` | 440 × 280 | Still | 23,816 |
| `raw-demo.mp4` | 1920 × 1080 | 46 s, 30 fps | 1,638,638 |
| `store-arrows.png` | 1280 × 800 | Still | 202,704 |
| `store-engine.png` | 1280 × 800 | Still | 194,969 |
| `store-explore.png` | 1280 × 800 | Still | 237,610 |
| `store-following.png` | 1280 × 800 | Still | 190,463 |
| `store-settings.png` | 1280 × 800 | Still | 189,883 |

Viewed all five store screenshots and the promo tile at export size. Verified the video dimensions, duration and rates with FFprobe and the GIF frames, loop flag and canvas colour with Pillow. The bench build, all 97 Vitest tests and all four generator tests passed. The supplied brand checker returned zero errors and zero checks.
