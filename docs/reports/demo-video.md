# Chess Board Vision YouTube demos

Two original replays for the SMJ Dynamics channel use public-domain game scores. The [Légal's Mate PGN](../../tools/capture/games/legals-mate.pgn) follows the supplied Paris 1750 score. The [Opera Game PGN](../../tools/capture/games/opera-game.pgn) records Paul Morphy's full game against Duke Karl of Brunswick and Count Isouard in Paris in 1858. [Opera Game score](https://www.chesscenter.net/files/NotationANOperaHse.pdf#page=2)

Both videos use the 896 px Lichess brown board with White at the bottom, coordinates, last-move highlights and 300 ms eased piece motion. The Nunito info card shows the players, event, year and current full-move number. The title and end cards use the supplied SMJ Dynamics SVG and Chess Board Vision pawn PNG. The video itself contains only the board and game information during play.

Alexis Luengas's Chessnut pieces are used under Apache-2.0. Both upload descriptions credit the piece set, link to the licence and credit SMJ Dynamics. [Chessnut source](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/chessnut) · [Apache-2.0 licence](../../bench/data/pieces/LICENSE.chessnut)

## Timing and files

| Video | Plies | First move | Final position | End card | Duration |
| --- | ---: | ---: | ---: | ---: | ---: |
| `legals-mate.mp4` | 13 | 0:05 | 0:41–0:45 | 0:45–0:48 | 48 s |
| `opera-game.mp4` | 33 | 0:05 | 1:41–1:45 | 1:45–1:48 | 108 s |

The board appears at 0:02 and shows the starting position for three seconds before the first move settles. Positions settle every three seconds after that. Both MP4s use H.264, 1920 × 1080, a constant 30 fps, yuv420p and fast-start metadata. The files are silent and have one video stream each.

On Légal's Mate, 5.Nxe5 settles at 0:29 and 5…Bxd1 at 0:32. Stockfish 17.1 Lite at depth 18 scores the first position +1.71 for White and the second as mate in two for White. The extension can supply the evaluation during the recording.

The MP4s are in `/home/sharif/work/data/cbv-capture/youtube/`. The plain-text upload copy is in its `out/` subdirectory as `youtube-legals-mate.txt` and `youtube-opera-game.txt`. The first line is the YouTube title and the paragraphs after the first blank line are the description.

## Extension verification

The extension's bench build read the encoded MP4s in Chromium at 1× from the loopback player, with the live vision worker and capture phase 0. The scorer matched each reported move to the PGN's move and resulting position. First-position delay is the video time of the first snapshot with the correct starting FEN, minus the board cut at 0:02.

| Video | Correct | Wrong | Missed | Extra | First correct position | First-position delay |
| --- | ---: | ---: | ---: | ---: | ---: | ---: |
| Légal's Mate | 13/13 | 0 | 0 | 0 | 0:04.827 | 2.827 s |
| The Opera Game | 33/33 | 0 | 0 | 0 | 0:03.093 | 1.093 s |

The tracker reported 5…Bxd1 at 0:32.604. Both files passed a full FFmpeg decode and inspection of their MP4 stream, frame count and fast-start metadata. The bench build, all 97 Vitest tests and all four generator tests passed.

## Product issues

- The extension entered tracking before it could provide a position. The gap was 2.427 s on Légal's Mate and 0.940 s on The Opera Game.
- On Légal's Mate, the extension reported the final mate at 0:42.339, 1.339 s after the position settled.

## Reproduce

Run from the repository root with Node 24, Python and FFmpeg. Use the existing brand kit as the renderer's asset directory.

```bash
npm ci
python3 -m venv .venv
.venv/bin/pip install -r bench/generator/requirements.txt fonttools brotli
export PLAYWRIGHT_BROWSERS_PATH="$PWD/bench/out/browsers"
npx playwright install chromium

assets=/home/sharif/work/data/cbv-capture
timeout -k 10 600 .venv/bin/python tools/capture/render-youtube.py \
  tools/capture/games/legals-mate.pgn --assets "$assets" \
  --description-hook 'Follow the game in Chess Board Vision to see the evaluation swing to forced mate after Black takes the queen.'
timeout -k 10 600 .venv/bin/python tools/capture/render-youtube.py \
  tools/capture/games/opera-game.pgn --assets "$assets" \
  --description-hook 'Watch Paul Morphy use rapid development and a queen sacrifice to deliver checkmate in 17 moves.'

CBV_BENCH_OUT="$PWD/bench/out/youtube" timeout -k 10 510 npm run bench -- \
  --suite demo --scenario-file tools/capture/games/scenarios.json --trace --phases 0
```

The renderer stages MP4s and frame-aligned truth in `bench/out/youtube/videos/` and upload copy in `bench/out/youtube/out/`. The bench runner writes scores and timestamped snapshot traces to `bench/out/youtube/`.
