# Vision core report

## Scope

Stages 2, 3 and 5 replace the page-thread scaffold with video capture, a hidden extension frame, and a dedicated vision worker. The worker verifies or reacquires the board, waits for one still sample, runs fenshot, and updates the chess.js game history. The content script handles player replacement, YouTube navigation, pause, end, ads, seeking and the panel commands. It forwards each published snapshot to the existing bench hook in bench builds. The iframe's Chrome messaging listener serves the latest snapshot on request.

The frame is restricted to YouTube and YouTube's privacy-enhanced embed origin in production. Bench builds also allow loopback. A runtime handshake binds the frame to the content script before it accepts samples. Content and frame check the sender's window and origin. Each sample has an epoch so a stale frame cannot publish after a seek or navigation. Seeks retain game history and clear the displayed position until a reading at the destination is accepted.

`src/vision/pipeline.ts` adapts accepted positions to the scaffold panel's existing update and storage format. Its legacy confidence fields are placeholders. The new snapshot contains the unchanged contract fields. The panel, engine, board UI, bench code and shared contracts were left untouched.

## Chromium capture

Playwright Chromium ran the unpacked bench build. The first result was `VhP0n0OCw3o` in the initial run and `LzmSy2N5GaQ` in the fresh-profile verification run. [YouTube query](https://www.youtube.com/results?search_query=chess+game+analysis).

| Page | Observation |
|---|---|
| [Final watch page](https://www.youtube.com/watch?v=LzmSy2N5GaQ) | The extension iframe and its dedicated worker loaded, and the frame published a snapshot with the video ID. YouTube reported `LOGIN_REQUIRED` and “Sign in to confirm you’re not a bot”. The player stayed at ready state 0, with zero decoded frames. The page reported HTTP 401 and an unrelated CSS deprecation. |
| [Final privacy-enhanced embed](https://www.youtube-nocookie.com/embed/LzmSy2N5GaQ?autoplay=1) | The iframe and worker loaded and published a searching snapshot. Playback stayed at ready state 0, with zero decoded frames during the observation window. |
| Local HTML video | A 1280 × 850 VP9 video derived from the Carlsen–Svidler fixture decoded and produced the exact board placement. Chromium loaded the WASM and ONNX files over the extension origin with HTTP 200. The worker published the snapshot through the extension and bench hook. The iframe's `chrome.tabs.getCurrent()` returned the matching tab ID on all three pages. The local run passed snapshot requests, pause, seek with temporary position suppression, tracking toggle and resume from a panel extension page. |

The shipping extension iframe and worker produced no CSP errors in those runs. A separate diagnostic attempted to start a page-origin Blob worker from the content script. The real watch page rejected it under YouTube's `script-src`, which also served as its `worker-src` fallback. The diagnostic was removed.

The native path is `createImageBitmap(video, ...crop, { resizeQuality: 'low' })`, followed by bitmap transfer. The local run proved that path, but native capture measured about 19.5 ms median during startup on this machine. A Canvas 2D experiment also missed the 2 ms budget. Direct transfer of a decoder `VideoFrame` did not arrive across the page-to-extension boundary. On a slow native path the content script instead copies the decoder's planes for the requested crop, transfers the buffer, and leaves resize and RGB conversion to the worker. Search needs the entire source region in this fallback. The buffer is transferred without an additional structured-clone copy. [Chromium's agent-cluster restrictions](https://chromium.googlesource.com/chromium/src/+/HEAD/extensions/docs/back_forward_cache.md).

## Recognition

The shipped model is fenshot's MIT-licensed `chess-tiles-v2.onnx`. Its input uses ITU-R 601 luma, half-pixel bilinear resize to 256 × 256, no tile inset, and 32 × 32 bottom-rank-first tiles. The adapter maps all 13 model classes and reverses the rank order for the shared row-major contract. Inference uses single-threaded SIMD WASM. Chromium returned no WebGPU adapter on this host. The full model and a real sparse inference were exercised in Chromium. A temporary model and TemplateSquareClassifier were unnecessary.

| Metric | Result |
|---|---:|
| Real screenshot board edges within 1.5% of board width | 20/20, maximum 0.29% |
| Exact real screenshot boards with inferred orientation | 18/20 (90%) |
| Exact real screenshot boards with labelled orientation | 18/20 (90%) |
| Exact boards with 2% random top-class errors in the PGN tracker test | 998/1,000 (99.8%) |

Chessray's labels supplied 19 ground-truth positions. The remaining one was manually transcribed with its orientation and its pixel rectangle recorded alongside it. The two exact-board failures were agadmator screenshots. The annotation arrow on `carlsen-niemann` read as a white pawn on e3 after the tracking crop. Classification of its unscaled labelled crop read it correctly. In `topalov-yagiz`, the king under the cursor on g1 read as a knight on both crops. The other boards with the same piece style worked, so these misses did not trigger a template fallback. [Fixture labels and provenance](../../test/fixtures/youtube/README.md).

The tracker scores candidate boards using square log-likelihoods. It accepts a clear legal winner against the current position, then tries replies to the strongest candidate first plies when the evidence indicates a missed sample. It uses historical positions for seeks, and requires a second agreeing reading for an unfamiliar jump before adding a game. It can revise a nonstandard start's side to move when a later move contradicts the initial reading. Castling rights in a midgame entry are inferred from king and rook home-square presence. The tracker handles standard chess castling. The Chess960 images test recognition. When both plies first appear in one sample they receive the same first-observed video time.

## Performance

Measurements use the local AMD EPYC host. The worker probe uses 20 real frames and the same search sizing, crop refinement and ONNX preprocessing as the extension. It measures the timed stage separately from media decoding.

| Stage | Median |
|---|---:|
| Search at 640 px wide | 16.6 ms |
| Cached rectangle check | 0.1 ms |
| Change gate | 0.3 ms |
| Full 64-square classifier | 87.6 ms |
| Two changed squares | 3.4 ms |
| Tracker, noisy PGN | 1.7 ms |
| Page capture, final local extension run | 2.1 ms |
| Cold initial model read in the final local extension run | 156.3 ms |

The full-board inference exceeded the 10 ms budget on this host. The incremental reader keeps unchanged probabilities and classifies only changed tiles on ordinary moves, then retries a full read after contradictory evidence. Page work varied from 1.9 ms to 24.2 ms median across local trials, with 2.1 ms in the final run near 6.5 seconds of playback. The final smoke comparison dropped 19 of 201 frames with the extension and 3 of 187 with it disabled, approximately 9.5% and 1.6%. An earlier pair measured 24.3% and 17.8%. These short, variable headless runs missed the 0.5 percentage-point dropped-frame target. The 25 ms search budget describes the median. Cold and cluttered samples took longer. The runtime latency counter starts when a sample first sees change and stops at recognition. It does not measure video-to-panel delivery. The 400/800 ms delivery targets and the memory budget were not established in this run.

## Reproduction

```sh
npx playwright install chromium
npm run test
npx tsc --noEmit
npm run build
VITE_BENCH=1 npm run build
node test/capture-proof.mjs --baseline
node test/vision-accuracy.mjs
```

On this machine Chromium 1259 was installed inside the ignored worktree directory and selected with `PLAYWRIGHT_BROWSERS_PATH="$PWD/.vision-work/browsers"`. The capture script writes its media and temporary profile under `.vision-work`, with `CBV_ARTIFACTS` available for an override. The independently owned video bench was outside this change.

The worktree verification passed 25 Vitest tests, the production build and `npx tsc --noEmit`. The shipped manifest was checked for YouTube-only exposure. The bench build was separately exercised in Chromium.

## Contract requests

None.
