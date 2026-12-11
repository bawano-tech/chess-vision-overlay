# Chess Board Vision 0.2.0

## Panel and video

Chess Board Vision uses the supplied pawn icons, the original white SMJ Dynamics mark, and local Nunito with its SIL Open Font License. Dark and blue-grey are the defaults. The existing theme, board colours, pieces, evaluation, and engine preferences are still available in Settings.

Explore starts folded and saves the open choice locally. Opening it manually pins the displayed position. Opening a new panel with that saved choice starts with the board expanded and following the video. Back to video resumes tracking and keeps the board open. Clicking a video move seeks to its timestamp and resumes following with the board still open if it was open. Clicking an engine line plays its first move on the explore board. A compact opening row stays pinned while the move history follows the current move. An opening row with an inline variation scrolls with the history so a long variation cannot cover later moves.

Video arrows and the video eval bar start off. The video arrow count defaults to three. A live engine-line preview replaces the regular video arrows with up to three numbered moves. Preview uses the open explore board when the video overlay cannot apply to the position being analysed. The overlay uses the recorded game's orientation. The header Flip affects the explore board only.

## Live streams

Chess Board Vision analyses recorded YouTube videos. The content script checks for an infinite media duration or YouTube’s active live marker on navigation, metadata changes, and before sampling. Entering a live stream removes the vision frame and video overlays, cancels capture, and clears that tab’s engine analysis. The panel shows the recorded-video notice. Once YouTube presents the finished stream as a recording, capture resumes from a fresh vision frame. [HTML media duration](https://html.spec.whatwg.org/multipage/media.html#dom-media-duration-dev)

## Engine and lifecycle

One offscreen document hosts Stockfish and reuses a search worker for each eligible tab. The panel and the video share that tab's engine. The background sends video results only for the published position and discards results from older searches. The side panel searches each position to depth 22 or five seconds, whichever comes first. Automatic panel analysis uses half the available logical CPUs, rounded down, with one to four threads. Overlay-only analysis uses 300 ms and at most two threads. The configured thread and hash settings cap resource use.

The default isolated package ran Stockfish 17.1 Lite WASM Multithreaded. Packaged Playwright inspected the offscreen worker and its configured pthreads during panel analysis. With the isolation policies removed, it observed the Lite Single worker and zero pthreads. Automatic background analysis requests two threads when isolated. With the panel closed and no eligible position to analyse, searches stop and a browser alarm closes the offscreen document after 60 seconds of idle time. [Chrome offscreen documents](https://developer.chrome.com/docs/extensions/reference/api/offscreen)

### Initial panel timing

The packaged 520 px test replayed the same Opera Game positions as the earlier panel report. Board timing runs from snapshot receipt to the animation frame after the board update. The new engine timings start when the offscreen document receives the FEN. The browser build and host load differ across samples. [Earlier panel measurements](panel-engine.md)

| Position | Snapshot → board, before → after | Request → UCI search, before → after | Request → first info, before → after |
| --- | ---: | ---: | ---: |
| 7. Qb3, cold | 40.2 → 75.3 ms | 433.6 → 360.8 ms | 463.4 → 479.8 ms |
| 7… Qe7, warm | 10.3 → 7.7 ms | 10.2 → 6.2 ms | 15.8 → 21.1 ms |
| 8. Nc3, warm | 9.6 → 26.4 ms | 18.8 → 5.3 ms | 31.7 → 10.3 ms |

## Contract request

Publish position confidence independently of playback state and distinguish board geometry acquisition from position validation. The vision worker's `paused` state can mask a new uncertain reading. It can also publish the previous tracked position alongside a newly acquired rectangle before verifying the crop. The overlay hides on published uncertainty, suppresses the same unconfirmed position when pausing, hides provisional starting turns and clears its local overlay on seek, ad, or geometry reset. The current contract leaves a gap for uncertainty first detected while paused and for a previously accepted FEN paired with an unverified crop.

## Smoke benchmark

The initial branding and overlay build was benchmarked in Chromium headless at 1× on the six-CPU AMD EPYC server. Each setting used all four smoke clips and its own extension-unloaded control. The runner's page median measures the capture path.

| Run | Correct moves | Tracker page ms/sample | Long tasks, extension / control | Frames dropped, extension / control | Dropped change |
| --- | ---: | ---: | ---: | ---: | ---: |
| Arrows off, initial | 48/48 | 1.05 | 16 / 3 | 532 / 544 | −0.27 pp |
| Arrows forced on, initial | 48/48 | 1.10 | 32 / 5 | 606 / 794 | −4.18 pp |
| Arrows off, repeat | 48/48 | 1.10 | 12 / 0 | 367 / 275 | +2.04 pp |
| Arrows forced on, 150 ms search budget | 37/48 | 0.90 | 15 / 0 | 447 / 375 | +1.60 pp |

All passes met the 2 ms tracker median limit. The bounded-search pass recorded 15 long tasks, down from 32 in the first forced-on pass. The repeat passes missed the +0.5 pp dropped-frame limit and did not verify the no-long-task requirement. Workload and extension-unloaded controls varied across runs.

Smoke-04 accounts for all 11 missed moves in the bounded-search pass. None of its 58 snapshots contained a current position, so it triggered neither an offscreen search nor an overlay draw. Eight of the pass's 15 long tasks occurred in that clip. The other three clips matched every move in both repeat passes.

A focused 26 ms capture-phase repeat of smoke-04 also scored 11/11 with arrows off and 0/11 with arrows forced on. The forced-on trace again had no current position in any snapshot. Each run recorded eight long tasks. Dropped-frame change against the matching unloaded controls was −3.56 pp with arrows off and +7.50 pp with arrows forced on. These runs did not establish move-score or playback parity.

A separate diagnostic captured the first seven seconds of smoke-01, smoke-02 and smoke-04 with arrows and the video eval bar enabled. Across 39 content-script overlay updates, the median handler time was 0.20 ms and the maximum was 13.70 ms. Chromium recorded zero long tasks during those excerpts. The forced bench build exposes the handler timings through the `cbv:overlay-update` performance measure.

The original runner artifacts are under `bench/out`. The report timestamps are `18-06-47.058Z` and `18-12-25.810Z` for the first pair and `18-23-30.866Z` and `18-19-18.619Z` for the repeat pair.

## Captures

| State | 360 px | 480 px |
| --- | --- | --- |
| Following the video | [Following](ui-brand-overlay/360-following.png) | [Following](ui-brand-overlay/480-following.png) |
| Explore board open | [Exploring](ui-brand-overlay/360-exploring.png) | [Exploring](ui-brand-overlay/480-exploring.png) |
| Settings | [Settings](ui-brand-overlay/360-settings.png) | [Settings](ui-brand-overlay/480-settings.png) |
| No YouTube video tab | [Empty state](ui-brand-overlay/360-empty.png) | [Empty state](ui-brand-overlay/480-empty.png) |
| Live stream |  | [Recorded-video notice](ui-brand-overlay/480-live-stream.png) |

[Normal overlay on smoke-01](ui-brand-overlay/overlay-normal.png) and [flipped overlay on smoke-02](ui-brand-overlay/overlay-flipped.png) show the real tracker and Stockfish results on paused bench footage with no panel open. Each frame has the optional evaluation bar enabled.

## Verification

The 96 unit tests include live detection, the no-capture check, and the engine budgets. All 11 packaged Playwright tests passed. They check that switching to a live stream removes the overlay and stops the engine worker, the live-stream notice, the first and selected rows in a scrolled move history, saved folding, drag and promotion, and the video overlay. Type checking and the production build passed. The production package contains the full project GPL-3.0 text, Stockfish’s `engine/Copying.txt`, and fenshot’s `models/FENSHOT-LICENSE.txt`. The manifest describes recorded videos and uses the existing YouTube host permissions.

## Reproduce

```bash
npm run test
npx tsc --noEmit
npm run build
python3 /home/sharif/work/data/cbv-ui-assets/check_brand.py dist src
CBV_PANEL_SCREENSHOTS=docs/reports/ui-brand-overlay npx playwright test -c playwright.panel.config.ts
npm run bench -- --suite smoke --trace
CBV_BENCH_OVERLAY=1 npm run bench -- --suite smoke --trace
```

The bench build flag applies only on loopback pages. The runner also plays the four clips with the extension unloaded in each run. Videos were generated with the existing smoke generator. The pinned NumPy download failed its checksum, so the generator used NumPy 2.4.6 in an ignored virtual environment.
