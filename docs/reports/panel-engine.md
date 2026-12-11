# Panel and engine — stages 6 and 7

The panel follows the active YouTube tab and displays its tracked position, video move list, and Stockfish analysis. Board moves and engine-line clicks create variations. Video tracking continues during exploration. **Back to video** or **B** resumes following, and **Left / Right** navigate positions and branches. A video move uses the time supplied by the tracker.

## Board and engine

- Chessground handles animated positions, legal drag and click moves, check and last-move highlights, coordinates, orientation, and user drawings with the standard Chessground brushes. Chessops supplies legal destinations, promotion, SAN, and FEN throughout the panel. Board settings offer Burnett and Merida pieces.
- Stockfish.js **17.1.0 Lite** ships in two locally packaged builds. The threaded edition uses the smaller NNUE network and loads from a classic extension Worker. Its JS and WASM keep their upstream names so it can resolve both the WASM and its own pthread workers. The single-thread edition works without cross-origin isolation. Each uses one unsplit WASM file of roughly 7 MB. The upstream full build is roughly 75 MB for the threaded edition alone. Lichess's Stockfish packaging targets several variants and builds. Stockfish.js provides the required standard-chess worker pair directly. [Stockfish.js 17.1 source](https://github.com/nmrugg/stockfish.js/tree/v17.1.0), [Lichess Stockfish Web](https://github.com/lichess-org/stockfish-web)
- The MV3 manifest sets COOP to `same-origin`, COEP to `require-corp`, and permits packaged WASM. The engine starts when a YouTube tab becomes active or an analysis position arrives. The default is MultiPV 3, 64 MB hash, and up to four search threads. Settings are synced. [Chrome extension COOP](https://developer.chrome.com/docs/extensions/reference/manifest/cross-origin-opener-policy), [Chrome extension COEP](https://developer.chrome.com/docs/extensions/reference/manifest/cross-origin-embedder-policy)
- On a position change the panel clears the previous result, sends `stop`, and ignores that search's remaining `info` until `bestmove` marks its end. It then sends the newest FEN and `go infinite`. PV rendering is limited to 10 updates per second. White-perspective evaluations retain bounds and mate notation, and analysis arrows update through Chessground's automatic shape layer.
- The panel accepts `VisionSnapshot` broadcasts for the active tab and asks for a snapshot on activation, navigation, and reload. The service worker forwards `VideoCommand` to the content-script top frame. The build also copies the existing manifest-declared stylesheet at its required path so Chromium can load the package.

## Chromium verification

| State | 360 px | 520 px |
| --- | --- | --- |
| Live | [Screenshot](panel-engine/360-live.png) | [Screenshot](panel-engine/520-live.png) |
| Exploring | [Screenshot](panel-engine/360-exploring.png) | [Screenshot](panel-engine/520-exploring.png) |
| After Back to video | [Screenshot](panel-engine/360-back-to-video.png) | [Screenshot](panel-engine/520-back-to-video.png) |
| Engine lines with a hover arrow | [Screenshot](panel-engine/360-engine-lines.png) | [Screenshot](panel-engine/520-engine-lines.png) |
| Empty | [Screenshot](panel-engine/360-empty.png) | [Screenshot](panel-engine/520-empty.png) |

The captures use the built `chrome-extension://…/src/panel/panel.html?mock=1` document and real historical PGN moves. The mock feed is opt-in. The normal route was exercised with a YouTube-origin fixture containing a vision iframe and a top-frame command listener. The fixture verifies the snapshot request and seek relay, old-video snapshot filtering, and reload behavior. The browser suite also covers click and drag, underpromotion, check, drawings, settings, game changes, and widths from 320 to 600 px.

On the extension page `self.crossOriginIsolated` was **true**. Chromium exposed six logical CPUs, and the panel reported **4** search threads and **Stockfish 17.1 Lite WASM Multithreaded**. Playwright observed one controller Worker and four pthread Workers. A separate build with the isolation headers removed returned `false`, instantiated the Lite Single worker with no pthreads, and analysed at one thread.

## Server measurements

AMD EPYC server, Chrome for Testing 156.0.8078.4, dark theme, MultiPV 3, hash 64 MB, four threads. Timings are in milliseconds. Board timing runs from snapshot callback entry to the animation frame following the Chessground update. Engine timings cover the interval from requesting the changed FEN to sending `go infinite` and to the first parsed `info`, respectively. Depth is the deepest displayed PV1 within the specified interval after requesting that position.

| Position | Snapshot → board | Request → go | Request → first info | Depth at 2 s | Depth at 5 s |
| --- | ---: | ---: | ---: | ---: | ---: |
| 7. Qb3, cold start | 40.2 | 433.6 | 463.4 | 19 | 21 |
| 7… Qe7, warm | 10.3 | 10.2 | 15.8 | 20 | 22 |
| 8. Nc3, warm | 9.6 | 18.8 | 31.7 | — | — |

The warm samples in this run met the 30 ms board, 50 ms restart and 150 ms first-info targets. A run during higher host load recorded maxima of 434 ms, 422 ms and 656 ms respectively for warm changes, so these are measured targets rather than guaranteed deadlines. Cold worker startup also exceeded target. Across the measured runs, cold first info took 463–1,366 ms. Starting the worker while vision searches for its first position reduces the wait in normal use.

## Build and reproduction

| Asset | Raw | Gzip |
| --- | ---: | ---: |
| Panel JavaScript | 84.16 kB | 29.31 kB |
| Panel CSS | 47.31 kB | 14.09 kB |
| Panel HTML | 6.54 kB | 2.04 kB |
| Mock PGN and parser chunk | 19.86 kB | 6.16 kB |
| Threaded Stockfish JS + WASM | 7.107 MB | 5.57 MB |
| Single-thread Stockfish JS + WASM | 7.301 MB | 5.62 MB |
| Unpacked extension including existing vision assets | 39.95 MB | — |

```sh
timeout 90 npm run build
timeout 60 npm run test
timeout 60 npx tsc --noEmit
CBV_PANEL_SCREENSHOTS=docs/reports/panel-engine timeout 170 npx playwright test -c playwright.panel.config.ts
```

The production build and TypeScript check passed. All nine Vitest cases and all six Playwright cases passed. For a preinstalled Chromium build, set `CBV_CHROMIUM_PATH` to its executable. Test profiles and timing JSON default to `.panel-artifacts/playwright`. Override the directory with `CBV_PANEL_ARTIFACTS`.

## Remaining integration

This branch uses the new contracts. The checked-out production content stream still emits legacy messages, so live YouTube recognition and seeking depend on merging the vision/content stream. Chromium evidence covers the packaged panel document and the fixture transport. Stage 8 covers real video validation. Stockfish Lite trades some engine strength for a substantially smaller package. The pinned Chessground npm entry is marked deprecated by npm.

## Contract requests

None.
