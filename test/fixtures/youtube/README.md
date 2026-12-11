# Real YouTube board fixtures

The 20 stills come from the Chessray GPL-3.0 repository at commit `1e66411a873c3ffddade0a4bac92273188de0768`. They depict agadmator, Eric Rosen, Take Take Take and other chess broadcasts. They are used for independent recognition tests only. Each source PNG was converted to lossless WebP at its original dimensions. [Original frames](https://github.com/chessraygg/chessray/tree/1e66411a873c3ffddade0a4bac92273188de0768/packages/core/test/screenshots).

[labels.json](labels.json) records the board rectangle in intrinsic image pixels, the canonical FEN placement with a8 first, whether the screenshot has White at the top and the provenance of each label. Nineteen entries use Chessray's curated box and raw-image FEN. White-at-top FENs were rotated 180 degrees for comparison. [Source labels](https://github.com/chessraygg/chessray/blob/1e66411a873c3ffddade0a4bac92273188de0768/packages/core/test/fixtures/pipeline-cases.yaml).

Chessray's labels omit `test-carlsen-titled2`. Its visible top-left and bottom-right board edges are (46, 115) and (745, 814) in the 1623 × 896 screenshot. Visual transcription from the screen gives `1K6/7k/7p/8/8/1P6/PR6/r7`. White is at the top, established by the visible White pawn's highlighted one-square move toward the bottom edge. The canonical placement is `7r/6RP/6P1/8/8/p7/k7/6K1`.

Run `node test/vision-accuracy.mjs` with Playwright Chromium installed. It exercises the finder, tracking crop refinement, the shipped fenshot classifier and automatic orientation in a Chromium worker. It compares all 64 square classes without applying the game tracker.
