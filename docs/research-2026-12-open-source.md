# Open-source building blocks for Chess Vision Overlay

Research date: 11 December 2026. Every repository, release and package below was checked on GitHub, npm, Hugging Face, Kaggle or the vendor page on that date. Where a claim could not be checked, it says **unverified**. Accuracy figures are the authors' own unless stated otherwise.

This file supersedes parts of `docs/research.md` (February 2026). Two claims there are wrong:

- `linrock/chessboard-recognizer` was **not** trained on lichess and chess.com screenshots. Its `generate_chessboards.py` downloads boards from diagram generators (fen-to-image.com, jinchess.com, chessdiagram.online, backscattering.de).
- The Elucidation TensorFlow.js model is not ready for modern TF.js. It is a TF.js 0.12.5 "frozen model" (`tensorflowjs_model.pb` plus 5 weight shards). TF.js 1.0 and later load graph models from `model.json`, so it would need re-conversion (unverified that the old format fails, but the demo pins `@tensorflow/tfjs@0.12.5`).

## Summary

| Area | Recommendation | Licence | Size |
|---|---|---|---|
| 1. Recognition model | fenshot `chess-tiles-v2.onnx` (64 grayscale 32×32 tiles, 13 classes) | MIT (code and weights) | 1.29 MB |
| 2. Fine-tuning data | Generate our own with fenshot's MIT corpus generator; koryakinp/chess-positions as a held-out test set | MIT / CC0 (Kaggle label) | generator: code only; Kaggle 2.39 GB |
| 3. Board localisation | fenshot `detect.ts` (gradient-peak grid finder, pure TypeScript), run rarely and cached | MIT | ~24 KB source |
| 4. Board UI | chessground if we accept GPL; cm-chessboard if we stay MIT | GPL-3.0+ / MIT | 33 KB min (10 KB gz) / ~150 KB source |
| 5. Stockfish | `stockfish` npm 19.0.2, **lite** multi-threaded, with lite single-threaded fallback | GPL-3.0 | 1.70 MB / 1.85 MB wasm |
| 6. Move tree | chessops (GPL) or chess.js (BSD-2) plus our own variation tree | GPL-3.0+ / BSD-2-Clause | 0.49 MB / 0.72 MB unpacked |
| 7. Prior art to borrow from | chessray (GPL, same product idea, YouTube test frames) and fenshot (MIT, best small model) | GPL-3.0+ / MIT | – |
| 8. Licence position | The shipped extension is GPL-3.0 once it bundles Stockfish; our own code can stay MIT | – | – |

**Biggest risk:** no small open model is proven on YouTube frames. fenshot's own published benchmark reads only 188 of 240 chess.com board images and 41 of 60 themed lichess pages exactly right. We need our own labelled set of real YouTube frames, fine-tuning, and checks across consecutive frames before we can claim "the detected position is right".

---

## 1. Ready-made recognition models

The task is a 2D digital board in a video frame. Tile classifiers (cut the board into 64 squares, classify each) are tiny and fast; whole-board models are more accurate on odd styles but 20 to 170 MB.

### 1a. Models that are small enough for real-time use in the browser

| Model | Weights published? (exact path) | Size | Input | Classes | Accuracy claimed | Trained on | Licence (code / weights) |
|---|---|---|---|---|---|---|---|
| **fenshot `chess-tiles-v2`** ([scoriiu/fenshot](https://github.com/scoriiu/fenshot), npm [`@scoriiu/fenshot`](https://www.npmjs.com/package/@scoriiu/fenshot) 0.1.6) | Yes: `packages/fenshot/model/chess-tiles-v2.onnx` in the repo and in the npm package | 1,289,483 B (~330k params) | `tiles` float [N,1024] = 32×32 **grayscale**, 0..1; board resized to 256×256 then cut | 13, order `1KQRBNPkqrbnp`, output `probs` [N,13] softmax | "Zero wrong tiles on every positive case" on their fixture set. Published benchmark (2026-11-10 run, 540 images): lichess default 60/60 exact; chess.com page screenshots 58/60; chess.com board images 188/240 exact (+14 right but warned); themed lichess 41/60 (+6 warned); book diagrams 55/120 (+33 warned). Reddit set: 390/488 exact, 19 silently wrong. Source: `tools/benchmark/history.json` | Fully synthetic: ~72 piece sets and ~55 board themes (lichess lila assets plus chess.com CDN assets "training input only"), procedural flat boards, book-style hatched boards; **with last-move highlights, arrows, coordinate labels**, dimming overlays, JPEG q35–95, blur, resize round-trips, ±3 px corner jitter | MIT / MIT. Training pipeline is in the repo (`tools/tile-classifier`) |
| sonto-chess tile model ([artttj/sonto-chess](https://github.com/artttj/sonto-chess)) | Yes: `model/model.json` + `model/group1-shard1of1.bin` | 1,369,012 B shard | 48×48 tile (colour not stated) | 13 | "Around 99% per-tile accuracy" on chess.com renders; author says per-board accuracy is lower and "shaky on low-resolution or unusual themes" | lichess and chess.com piece sets, plus HF, Kaggle and Roboflow board sets | MIT / MIT (repo licence; training data under third-party terms) |
| linrock chessboard-recognizer ([linrock/chessboard-recognizer](https://github.com/linrock/chessboard-recognizer)) | Yes: release [v0.5 `nn.zip`](https://github.com/linrock/chessboard-recognizer/releases/download/v0.5/nn.zip) | 1,408,514 B zip (TF2 SavedModel, `nn/model.tf`) | 32×32 grayscale tile | 13, order `1RNBQKPrnbqkp` | No accuracy figure; README shows 99.6–99.99% *confidence* on two examples | Online diagram generators (fen-to-image, jinchess themes, chessdiagram.online, backscattering.de); training images in release v0.4 (42 MB) | MIT / MIT (repo licence). Needs conversion to ONNX or TF.js |
| Elucidation tensorflow_chessbot / ChessboardFenTensorflowJs ([repo](https://github.com/Elucidation/ChessboardFenTensorflowJs), [chessfenbot branch](https://github.com/Elucidation/tensorflow_chessbot/tree/chessfenbot)) | Yes: `frozen_model/` (5 shards) in the JS repo; `saved_models/` (frozen graph 17 MB, checkpoint 51 MB) on the chessfenbot branch | ~17 MB weights (4×4 MB + 0.27 MB shards; 4096×1024 dense layer) | 32×32 grayscale tile, 256×256 board | 13 | "~73% success rate on 71 chess subreddit posts" (README) | Lichess screenshots of ~80 random FENs | MIT / MIT. TF.js 0.12.5 frozen format, see note above. fenshot measured it misreading up to 34 tiles on one board |

### 1b. Larger models (accurate but too heavy for continuous use; possible "second opinion" or teacher)

| Model | Weights | Size | Input | Accuracy claimed | Trained on | Licence |
|---|---|---|---|---|---|---|
| chessimg2pos v0.2 ([mdicio/chessimg2pos](https://github.com/mdicio/chessimg2pos)) | Release [v0.2.0 `chessimg2pos-v2-onnx.zip`](https://github.com/mdicio/chessimg2pos/releases/download/v0.2.0/chessimg2pos-v2-onnx.zip) (`board.onnx` + `locator.onnx`); has an onnxruntime-web demo in `web/index.html` | 169,475,272 B zip | Locator (ResNet-18) finds 4 corners; reader (ConvNeXt-tiny + transformer) on 256×256 colour board | Exact-board: 100% lichess (1,000), 99.0% mixed styles with highlights/arrows/coordinates/JPEG, 98.8% board inside a screenshot; ~90 ms/image CPU (Python ORT). Suites are rendered by their own pipeline, so self-favouring. Same table scores fenshot 61.9% on mixed styles and 76.6% on board-in-screenshot | Their own synthetic pipeline | MIT / MIT. The old v0.1.6 tile model (589 KB zip) also exists but scored 43.5% on their lichess suite |
| ChessQ V6 Nano ([joelseytre/chessq-lite](https://huggingface.co/joelseytre/chessq-lite)) | Yes, on HF: `cq-nano-384-v6-onnx-int8-r1.onnx` | 12.2 MB int8 (46.8 MB fp32), 12M params | 384×384 cropped board | 5,763/6,605 exact (87%) on a proprietary test set | Not public | **PolyForm Noncommercial 1.0.0**: not usable in a commercial product without permission |
| ChessCam MobileNetV4 ([PBatch23888/chesscam-mobilenetv4](https://huggingface.co/PBatch23888/chesscam-mobilenetv4)) | Yes: `chesscam-mobilenetv4-320-v5-cal-fp16.tflite` | 21.8 MB | 320×320 RGBA, finds the board itself (per-square centre output) | ~100 ms/frame on a Pixel 7a CPU with LiteRT.js | Camera footage (15 datasets, distilled from DINOv3) | MIT (card). Aimed at photos and camera, not screen boards |
| NAKSTStudio YOLOv8m ([HF](https://huggingface.co/NAKSTStudio/yolov8m-chess-piece-detection)) | Yes: `best.onnx` | 103.7 MB | 640×640 RGB, classes 0=board, 1–12 pieces | None stated; "50,000+ images, 120 epochs" | 2D images, video, app screenshots | **AGPL-3.0** (Ultralytics) |
| 2d-chess-ocr ([AndrewSpano/2d-chess-ocr](https://github.com/AndrewSpano/2d-chess-ocr)) | Via `download_models.py` (not in repo tree; path unverified) | unverified (YOLO26m) | Whole image; one YOLO pass detects board, pieces, the "1" label and last-move squares | unverified | Autolabelled 2D screenshots (labels in `public-datasets/`, no images) | MIT repo, but Ultralytics YOLO weights are AGPL-3.0 by Ultralytics' terms |
| Chess_diagram_to_FEN ([tsoj](https://github.com/tsoj/Chess_diagram_to_FEN)) | Release 1.0 `models.zip` | 864 MB | torchvision backbones | 86–95% exact in chessimg2pos's comparison | Generated diagrams | MIT |
| lunar-chess piece detector ([KaoruLOL/lunar-chess-piece-detector](https://huggingface.co/KaoruLOL/lunar-chess-piece-detector)) | `piece.onnx` | 44.8 MB | unverified | none | unverified | MIT card. Its app is a live-game "best move" screen overlay; do not borrow from it |

### 1c. Photo / physical-board models (secondary use case)

| Model | Weights | Size | Accuracy claimed | Licence |
|---|---|---|---|---|
| chesscog ([georg-wolflein/chesscog](https://github.com/georg-wolflein/chesscog)) | Release [0.1.0](https://github.com/georg-wolflein/chesscog/releases/tag/0.1.0): `occupancy_classifier.zip`, `piece_classifier.zip` | 41.6 MB + 91.1 MB zips (PyTorch) | 0.23% per-square error, 93.86% boards fully right; ~2 s per image on CPU ([paper](https://www.mdpi.com/2313-433X/7/6/94)) | MIT |
| LiveChess2FEN ([davidmallasen/LiveChess2FEN](https://github.com/davidmallasen/LiveChess2FEN)) | Release v0.1.0: ONNX for many CNNs, e.g. `MobileNetV2_0p35_all_last.onnx` 6.9 MB, `SqueezeNet1p1.onnx` 5.1 MB; board detector `laps_model.onnx` 0.3 MB in repo | 5–254 MB | 92% piece classification, 95% board detection, <1 s on Jetson Nano ([arXiv](https://arxiv.org/abs/2012.06858)) | **AGPL-3.0** |
| cstr/chess-board-photo-onnx ([HF](https://huggingface.co/cstr/chess-board-photo-onnx)) | `board_photo_occupancy.onnx`, `board_photo_pieces.onnx` | 6.1 MB each | none stated | MIT card |
| YOLO11n piece detectors ([yamero999](https://huggingface.co/yamero999/chess-piece-detection-yolo11n), [honi05/ChessBoardDetector](https://huggingface.co/honi05/ChessBoardDetector)) | `.pt`/`.onnx` | 5–20 MB | none stated | Cards say Apache-2.0 / MIT, but Ultralytics claims AGPL-3.0 over all YOLO-trained weights |

Roboflow Universe: the chess projects found are photos of physical boards (the classic "Chess Pieces" set and its forks); licences vary per project (public domain or CC BY 4.0). No 2D digital-board model there was found worth using.

### Verdict for area 1

Use **fenshot `chess-tiles-v2.onnx`** as the starting model. It is MIT end to end, 1.3 MB, reads all 64 squares in one batch, was trained with highlights, arrows and coordinates drawn on the board (exactly what streamers show), and returns per-tile confidence with a `reliable` flag (min confidence ≥ 0.7). Its training pipeline is MIT and reproducible, so we can add YouTube-style boards and retrain the same network. Treat chessimg2pos v2 as an offline teacher for labelling, not as the runtime model.

---

## 2. Open datasets of 2D boards with FEN labels

| Dataset | Licence | Size | Styles covered | Notes |
|---|---|---|---|---|
| [koryakinp/chess-positions](https://www.kaggle.com/datasets/koryakinp/chess-positions) (Kaggle) | CC0 per Kaggle listing | 100,000 images, 400×400, 2.39 GB (80k train / 20k test) | 28 board styles × 32 piece sets (896 combinations) | 5–15 pieces, random (some illegal) positions, FEN in the filename. Acknowledges chess.com for the artwork, so the CC0 label may not cover the piece art. No highlights, arrows or coordinates |
| [MohammedHemed/Chessboard-digital-images_with_fen](https://huggingface.co/datasets/MohammedHemed/Chessboard-digital-images_with_fen) (HF) | CC BY 4.0 | 64,386 images (57,928 train / 6,458 val) | unverified | YOLO box labels for 12 piece classes, positions from lichess games |
| [AGKing3242/chessboard_combined_data](https://huggingface.co/datasets/AGKing3242/chessboard_combined_data) (HF) | none stated | 100,000 images with FEN, 2.2 GB | unverified | No card text beyond the schema; licence unknown |
| [Tm24sense/chess-board-detection](https://huggingface.co/datasets/Tm24sense/chess-board-detection) (HF) | none stated | 100,000 images, 2.3 GB | unverified | Board array labels |
| linrock training images ([release v0.4](https://github.com/linrock/chessboard-recognizer/releases/download/v0.4/training-images.zip)) | MIT repo | 42 MB zip | Diagram-generator themes | Labelled boards and 32×32 tiles |
| fenshot corpus generator (`tools/tile-classifier/generate-corpus.ts`) | MIT | Generates any size (they used 12,000 + 6,000 boards) | ~72 piece sets, ~55 themes, procedural colours, book style | Best option: labels are true by construction, decorations and degradations built in. Assets are fetched at build time, not redistributed |
| fenshot benchmark recipes (`tools/benchmark/cases.json`) | MIT | 540 board images + 40 no-board pages, rebuilt from recipes | chess.com images and pages, lichess pages and themes, LaTeX book diagrams | Use as an independent test set; their rule is never to train on it |
| chessray test fixtures (`packages/core/test/screenshots/`) | GPL-3.0 (the repo); the frames themselves are YouTube screenshots | ~20 real frames | agadmator, Eric Rosen, Take Take Take, tournament broadcasts | Real YouTube frames with expected outputs; good for evaluation only |

None of these has real YouTube frames with facecams, overlays and video compression at scale. We will need to label our own (a few hundred frames from 20–30 channels), which is also our only honest accuracy test.

---

## 3. Finding the board inside a video frame quickly

| Approach | Code | Licence | Cost | Fit |
|---|---|---|---|---|
| **Gradient-peak grid finder** (sum of signed x/y gradients, find 7 evenly spaced lines, score sub-grids against a checkerboard) | fenshot [`packages/fenshot/src/detect.ts`](https://github.com/scoriiu/fenshot/blob/main/packages/fenshot/src/detect.ts), a TypeScript port of Elucidation's `chessboard_finder.py`, plus grid-snap arbitration and an empty-board rescan | MIT | Pure JS, no model; a few ms on a downscaled grayscale frame (timing unverified) | Best fit: axis-aligned 2D boards, works when the board is a small part of the frame. Fails on 3D or tilted boards |
| Same idea, simplified | Elucidation `chessboard_detection.js` | MIT | – | Needs the board to fill the image; superseded by fenshot |
| Same idea, with a quality gate | infcodev/StudyChess-OCR-2dboard `src/geometry/` (adapted from fenshot 0.1.6) | MIT | 34–41 ms end to end on an M1 Pro with a model loaded | Adds king-count and checkerboard-score checks before accepting a crop; 1 star, new |
| YOLO board detector | chessray uses NAKSTStudio YOLOv8m (board is class 0), ~250 ms per call | AGPL-3.0 weights, GPL code | 104 MB model | Too heavy and licence-encumbered for us |
| Learned corner locator | chessimg2pos `locator.onnx` (ResNet-18), ChessCam MobileNetV4 | MIT | Tens of MB | Only worth it for physical boards |
| OpenCV.js (Hough lines, contours) | [`@techstark/opencv-js`](https://www.npmjs.com/package/@techstark/opencv-js) 5.0.0 | Apache-2.0 | `dist/opencv.js` is 13.3 MB | Not needed for 2D boards; consider only for the physical-board mode |

**Speed tricks worth copying:**

- Find the board rarely and cache the box. chessray (GPL, so copy the idea, not the code) samples ~500 pixels **outside** the cached box each frame; if the surroundings have not changed, the box has not moved and detection is skipped. A second ~500-pixel sample **inside** the box tells whether anything on the board changed, so the classifier only runs on change.
- Classify only when the board image is stable for 2–3 sampled frames (skips animation and drag frames).
- youtube-to-fen (no licence) finds the board once per video from a middle frame and reuses it; fine for a first pass, wrong when the layout changes.

**Getting pixels out of YouTube without stutter (must be tested):**

| Method | Notes |
|---|---|
| Content script draws the `<video>` element to an `OffscreenCanvas` / `createImageBitmap(video)` | Cheapest. Whether YouTube's MediaSource (`blob:`) video taints the canvas in Chrome is **unverified**; DRM (Widevine) videos give black frames. Pixels must then reach the analysis page: `chrome.runtime` messages are JSON, so send a small downscaled grayscale crop, not full frames |
| `chrome.tabCapture` stream into an offscreen document (chessray's approach) | Works on any page and keeps all pixel work off YouTube's page; needs a user gesture and shows Chrome's capture indicator |
| `chrome.tabs.captureVisibleTab` | Limited to `MAX_CAPTURE_VISIBLE_TAB_CALLS_PER_SECOND = 2` ([docs](https://developer.chrome.com/docs/extensions/reference/api/tabs)); captures the whole visible tab as an image |

---

## 4. Interactive board for the side panel

| Library | Licence | Version / size | Engine arrows | User drawing (right-click) | Drag / animation | Notes |
|---|---|---|---|---|---|---|
| **chessground** ([lichess-org/chessground](https://github.com/lichess-org/chessground), npm `@lichess-org/chessground`) | **GPL-3.0-or-later** | 10.5.0; `dist/chessground.min.js` 33,291 B; README: "10K gzipped (31K unzipped), no dependencies" | Yes, natively: `drawable.autoShapes` (what lichess uses for engine arrows), custom brushes | Yes: `drawable.shapes`, arrows snap to legal moves, circles | Yes: drag, click-move, premove, piece animation, last-move and check highlights | No chess logic inside; pair with chessops or chess.js. The default `cburnett` pieces in its CSS are a separate artwork licence (GPL-family, check before shipping) |
| **cm-chessboard** ([shaack/cm-chessboard](https://github.com/shaack/cm-chessboard)) | **MIT** | 8.15.8; ~150 KB of unminified ES source; SVG; no dependencies | Yes, via the Arrows extension (programmatic) | Yes, via the RightClickAnnotator extension (uses Markers + Arrows) | Yes: drag, move input validation hooks, animation | Best MIT choice; extensions need their own CSS |
| react-chessboard ([Clariity/react-chessboard](https://github.com/Clariity/react-chessboard)) | MIT | 5.12.4; `dist/index.esm.js` 186 KB; peer React 19, depends on @dnd-kit | Yes: `arrows`, `arrowOptions` (verified in the bundle) | Yes: `allowDrawingArrows`, `clearArrowsOnClick` | Yes | Pulls React + dnd-kit into the panel; heavier |
| chessboard.js ([oakmac/chessboardjs](https://github.com/oakmac/chessboardjs)) | MIT | npm `@chrisoakman/chessboardjs` 1.0.0, repo last pushed April 2024 | No | No | Drag, simple animation | Needs jQuery; no arrows; effectively unmaintained. Drop it from the README's tech stack |

---

## 5. Stockfish in the browser

### Builds

| Build | Licence | Version | Files and sizes | Threads | Strength / NNUE |
|---|---|---|---|---|---|
| **`stockfish` npm / [nmrugg/stockfish.js](https://github.com/nmrugg/stockfish.js)** (Chess.com's engine) | GPL-3.0 | 19.0.2 (released 10 Dec 2026; Stockfish 19 was tagged 5 Sep 2026) | Release assets: `stockfish-19-lite.wasm` 1,697,617 B + `.js` 33,556 B; `stockfish-19-lite-single.wasm` 1,845,971 B + `.js` 28,360 B; `stockfish-19.wasm` 99,076,105 B; `stockfish-19-single.wasm` 99,169,054 B; `stockfish-19-asm.js` 3.2 MB. Whole npm package unpacks to 205 MB | `lite` and full: multi-threaded, need cross-origin isolation. `-single`: no setup | Nets are embedded. Lite uses the small sscg13 "1 MB" net: "far smaller and quite a bit weaker", still far above human strength. Full embeds the big net (~97 MB by size difference, inferred) |
| [lichess-org/stockfish-web](https://github.com/lichess-org/stockfish-web) (npm `@lichess-org/stockfish-web`) | GitHub repo says **GPL-3.0**; npm `package.json` says **AGPL-3.0-or-later** (conflict, unresolved) | 0.6.1 | `sf_19.wasm` 587 KB, `sf_19_smallnet.wasm` 517 KB, relaxed-SIMD variants, `sf_dev`, Fairy-Stockfish 14. Whole package 4.5 MB | Multi-threaded (pthreads) | Nets are **not** embedded: load with `setNnueBuffer()`; big net `nn-1a298aa575a0`, small net `nn-61e7af4bb97d` from tests.stockfishchess.org. README: "not straight-forward to load and use… check out nmrugg/stockfish.js for a simpler browser Stockfish" |

Our `package.json` pins `stockfish ^16.0.0`; move to 19.x.

**Recommendation:** ship `stockfish-19-lite` (multi-threaded, 1.7 MB) in a Web Worker started by the side panel, fall back to `stockfish-19-lite-single` (1.85 MB) when `self.crossOriginIsolated` is false. Offer the 99 MB full engine only as an optional download, never in the default package. Limit threads to about half the cores and stop searching when the panel is hidden so YouTube keeps its CPU.

**MultiPV:** standard UCI in every build: `setoption name MultiPV value 3`, then read `info … multipv N … pv …` lines. chessray already parses this (`packages/core/src/engine/stockfish-uci-parser.ts`, GPL).

### What multithreading needs inside a Manifest V3 extension

1. `SharedArrayBuffer` requires cross-origin isolation. Extensions opt in with two manifest keys (Chrome 93+, [COEP key docs](https://developer.chrome.com/docs/extensions/reference/manifest/cross-origin-embedder-policy), [cross-origin isolation guide](https://developer.chrome.com/docs/extensions/develop/concepts/cross-origin-isolation)):

   ```json
   "cross_origin_embedder_policy": { "value": "require-corp" },
   "cross_origin_opener_policy": { "value": "same-origin" }
   ```

2. WebAssembly needs `'wasm-unsafe-eval'` in the extension-page CSP; Chrome's minimum MV3 policy is `script-src 'self' 'wasm-unsafe-eval'; object-src 'self';` ([CSP docs](https://developer.chrome.com/docs/extensions/reference/manifest/content-security-policy)). fenshot's manifest does exactly this.
3. Caveats from Chrome's guide: not every extension context becomes isolated; **service workers and shared workers may not be**, and web-accessible frames inside a normal page are not. The side panel and offscreen documents are extension pages, so they should be isolated, but this is **unverified**: check `self.crossOriginIsolated` in the side panel and in the engine worker at start-up.
4. Never run Stockfish or the model in a content script or the service worker. Content scripts share YouTube's main thread; the service worker can be suspended.

The same isolation also lets `onnxruntime-web` use its threaded WASM backend; without it ORT falls back to one thread, which is fine for a 1.3 MB model.

`onnxruntime-web` 1.31.1 (MIT) cost: `ort-wasm-simd-threaded.wasm` is 14.8 MB (the JSEP/WebGPU variant 29.5 MB). For a 330k-parameter CNN this runtime is larger than the model by 10×; acceptable, but a hand-written WebGL/WebGPU or TF.js version of the same small network is an option later if package size matters.

---

## 6. Move tree, PGN and analysis lines

| Library | Licence | Version | Rules / legality | Variations tree | Notes |
|---|---|---|---|---|---|
| **chessops** ([niklasf/chessops](https://github.com/niklasf/chessops)) | **GPL-3.0-or-later** | 0.15.2 (0.49 MB unpacked) | Yes, bitboards, Chess960, variants, setup validation | Yes: PGN game tree model (`Node`/`ChildNode`), streaming parser, tree transforms with user data, SAN/UCI/FEN | Lichess's own library; natural partner for chessground |
| **chess.js** ([jhlywa/chess.js](https://github.com/jhlywa/chess.js)) | BSD-2-Clause | 1.4.0 (0.72 MB unpacked) | Yes | **No usable tree:** the PGN grammar parses variations, but `loadPgn` follows only `node.variations[0]` (main line), so side lines are dropped (`src/chess.ts` line ~2304) | Permissive. Use for legality and SAN; keep our own small tree of `{fen, san, uci, children[]}` |
| cm-chess ([shaack](https://www.npmjs.com/package/cm-chess)) | MIT | 4.0.2 | Uses chess.js-style rules | Yes ("can handle variations, tree-structured move history") | Pairs with cm-chessboard; adoption small |
| @jackstenglein/chess | MIT | 2.3.0 | Built on chess.js | Yes | Same idea, smaller project |
| @mliebelt/pgn-parser / pgn-reader | Apache-2.0 | 1.5.0 / 1.3.1 | reader yes | Yes, full PGN with variations | Good if we import or export PGN files |

For our flow (video position, user explores lines, then resyncs) a small custom tree is enough: one "video" main line appended as positions are recognised, user branches as children, and "resync" moves the cursor back to the newest video node. chessops gives this for free if we accept GPL; chess.js plus about 100 lines of our own if we stay permissive.

---

## 7. Existing products and open-source projects doing the same thing

| Project | Licence | What it does | Approach (from source where available) | What to borrow |
|---|---|---|---|---|
| **chessray** ([chessraygg/chessray](https://github.com/chessraygg/chessray)), Chrome extension + Electron app, v0.2.x, May 2026, 3 stars | **GPL-3.0-or-later** | Overlays Stockfish arrows and an eval bar on boards in any tab, **including YouTube and Twitch**; side panel with lines; refuses to run on chess.com and lichess.org (anti-cheat) | MV3, `tabCapture` → offscreen document; README says YOLOv11n but the code loads **NAKSTStudio YOLOv8m** (`chess-pieces.onnx`, 103.7 MB, 640×640) for board and pieces; ~250 ms board call cached with an outside-the-box pixel fingerprint; last-move highlight detection to infer side to move; orientation from pieces, PaddleOCR (PP-OCRv5) on coordinate labels as fallback; Stockfish 18 lite single in the offscreen doc with multi-PV and an LRU eval cache. Known limits: needs a highlighted last move, misreads held/dragged pieces | Architecture, highlight-based side-to-move, change detection, its ~20 real YouTube test frames. Code is GPL, so copying it makes our extension GPL (it will be anyway if we bundle Stockfish) |
| **fenshot** ([scoriiu/fenshot](https://github.com/scoriiu/fenshot)), web app + extension (Chrome, Firefox, Edge) | MIT | One-click scan of any page to FEN, also whole games from move lists | MV3 with `activeTab` + `scripting`; gradient-peak detector + 1.3 MB ONNX tile CNN; orientation from pawn direction; honest `reliable` flag; public accuracy benchmark | The model, detector, tile extraction, orientation logic and the benchmark method. Not continuous; no video sync |
| **chessvision.ai** ([Chrome store](https://chromewebstore.google.com/detail/chessvisionai-chess-posit/johejpedmdkeiffkdaodgoipdjodhlld)) | Closed | ~100K users, 4.6★, v3.8.3 (29 Mar 2026), in-app purchases; click "Scan" on any page or video, opens the position on lichess/chess.com; can search YouTube for videos of a position | Package is only 413 KiB and the listing declares "Website content" handling, so recognition is **probably server-side** (inferred, unverified). Click-to-scan, not continuous | Proves demand; a fully local, continuous, video-synced tool is the gap |
| sonto-chess ([artttj/sonto-chess](https://github.com/artttj/sonto-chess)) | MIT | MV3 side panel with Stockfish 18 | Reads the FEN from the page DOM on chess.com/lichess; falls back to a 1.4 MB TF.js 48×48 tile model for screenshots and video | DOM-first idea is irrelevant for YouTube; its model is a second candidate |
| Chess Assist ([fejelude/ChessAssist](https://github.com/fejelude/ChessAssist)) | GPL-3.0 | MV3, Stockfish 19 WASM, position editor, optional page board recognition | DOM/SVG/attribute reading first, screenshots for canvas and images; ships the Stockfish source and network to satisfy the GPL | Its GPL compliance pattern (source, notices, network in the package) |
| youtube-to-fen ([nkinney06](https://github.com/nkinney06/youtube-to-fen)) | No licence (cannot reuse code) | Python: FEN per YouTube timestamp | Finds the board once from a middle frame, reuses it for the whole video | Idea only |
| lunar-chess ([namecallfilter](https://github.com/namecallfilter/lunar-chess)) | MIT | Desktop overlay showing best moves on live boards | ONNX piece detector | Nothing: it is a live-game assistance tool |

No open-source project was found that follows a YouTube video continuously, keeps a move list in sync, and lets the user branch and resync. chessray is the closest and shows the full pipeline works in an MV3 extension.

---

## 8. Licence implications

Plain answer: **once the extension package contains Stockfish, the package we distribute must be offered under GPL-3.0 terms.** Our own source files can keep their MIT headers, because MIT code may be combined into a GPL work.

| Component | Licence | Effect on the distributed extension |
|---|---|---|
| Stockfish (nmrugg/stockfish.js) | GPL-3.0 | Running it in a separate Web Worker over UCI text messages is arguably "two programs communicating" rather than one combined program, but the FSF reading is uncertain for code shipped in one package. Safe course: distribute the whole extension under GPL-3.0, include the licence text, and publish the exact source (including Stockfish's source and how the `.wasm` was built, or a link to the exact upstream release) |
| NNUE network | Distributed by the Stockfish project with the engine | Ship it under the same GPL terms; Chess Assist includes "the corresponding Stockfish source and network" |
| @lichess-org/stockfish-web | GPL-3.0 (repo) vs AGPL-3.0-or-later (npm) | Avoid until the conflict is resolved; AGPL adds network-use obligations |
| chessground, chessops | GPL-3.0-or-later | These are bundled into our JS, so the combined panel code is a GPL work. Chessground's README says plainly: "you must release your source code" |
| fenshot model and code | MIT | No obligations beyond keeping the notice. Note the model was trained partly on chess.com artwork; weights are MIT-licensed by the author, but the legal status of weights trained on third-party art is untested (low risk, worth knowing) |
| Ultralytics YOLO weights (NAKSTStudio, 2d-chess-ocr, most HF chess YOLO models) | AGPL-3.0 per Ultralytics, regardless of what a model card says | Usable only if the whole extension is AGPL and fully open, or with a paid Ultralytics Enterprise licence ([Ultralytics licence](https://www.ultralytics.com/license)). Avoid |
| ChessQ models | PolyForm Noncommercial | Not usable commercially without permission |
| LiveChess2FEN | AGPL-3.0 | Avoid |
| koryakinp dataset | CC0 label, chess.com artwork inside | Fine for evaluation; for training prefer our own renders |

Practical consequences:

- The Chrome Web Store accepts GPL extensions. Put the source on GitHub, link it in the listing, keep `LICENSE` (GPL-3.0) and a `THIRD_PARTY_NOTICES` file in the package.
- Nobody may add restrictions beyond the GPL (for example, a licence key check on GPL code) to the distributed package. Paid features would need to live outside the GPL bundle or be fine with the code being free to copy.
- If we want the repository to stay MIT for a possible proprietary future, keep GPL pieces as separate, swappable files (engine worker, board) and choose cm-chessboard + chess.js for the UI. Stockfish alone still makes the shipped package GPL.

---

## Sources checked

- GitHub repos and release assets via `gh api`: scoriiu/fenshot, chessraygg/chessray, Elucidation/tensorflow_chessbot, Elucidation/ChessboardFenTensorflowJs, linrock/chessboard-recognizer, georg-wolflein/chesscog, davidmallasen/LiveChess2FEN, mdicio/chessimg2pos, AndrewSpano/2d-chess-ocr, tsoj/Chess_diagram_to_FEN, infcodev/StudyChess-OCR-2dboard, artttj/sonto-chess, fejelude/ChessAssist, nkinney06/youtube-to-fen, namecallfilter/lunar-chess, gudbrandtandberg/ChessVision (no weights published), nmrugg/stockfish.js, lichess-org/stockfish-web, lichess-org/chessground, shaack/cm-chessboard, Clariity/react-chessboard, oakmac/chessboardjs, niklasf/chessops, jhlywa/chess.js, official-stockfish/Stockfish releases.
- npm registry and jsDelivr file listings for package versions and file sizes.
- Hugging Face model and dataset APIs and cards: joelseytre/chessq-lite, PBatch23888/chesscam-mobilenetv4, NAKSTStudio/yolov8m-chess-piece-detection, KaoruLOL/lunar-chess-piece-detector, cstr/chess-board-photo-onnx, honi05/ChessBoardDetector, yamero999/chess-piece-detection-yolo11n, deglaus/simple_digital_chess_pieces_limited_styles (LGPL-3.0, 343 MB ViT, not useful), MohammedHemed/Chessboard-digital-images_with_fen and others.
- Kaggle dataset API for koryakinp/chess-positions.
- Chrome developer docs: cross-origin isolation, `cross_origin_embedder_policy`, extension CSP, `chrome.tabs`.
- Papers: chesscog ([J. Imaging 2021](https://www.mdpi.com/2313-433X/7/6/94)), LiveChess2FEN ([arXiv 2012.06858](https://arxiv.org/abs/2012.06858)).
- Chrome Web Store listing for chessvision.ai; Ultralytics licensing page.

Not verified: canvas taint when drawing YouTube's MediaSource video from a content script; cross-origin isolation of the side panel and offscreen document in practice; exact NNUE file sizes; 2d-chess-ocr weight download path and size; on-device timings for fenshot on a typical laptop.
