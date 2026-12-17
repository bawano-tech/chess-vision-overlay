<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/readme/banner-dark.png">
    <img alt="Chess Board Vision: see the engine's best moves in any chess video. By SMJ Dynamics." src="docs/readme/banner-light.png" width="100%">
  </picture>
</p>

<p align="center">
  <a href="https://chromewebstore.google.com/detail/chess-board-vision/pjccngjlcjgehhombnhacnmiijdiehmb"><img alt="Install from the Chrome Web Store" src="https://img.shields.io/badge/Chrome_Web_Store-install-0099FF?style=flat-square&logo=googlechrome&logoColor=white&labelColor=0B1221"></a>
  <a href="https://github.com/bawano-tech/chess-vision-overlay/stargazers"><img alt="GitHub stars" src="https://img.shields.io/github/stars/bawano-tech/chess-vision-overlay?style=flat-square&logo=github&logoColor=white&labelColor=0B1221&color=0099FF"></a>
  <a href="LICENSE"><img alt="Licence GPL-3.0" src="https://img.shields.io/badge/licence-GPL--3.0-64748B?style=flat-square&labelColor=0B1221"></a>
  <a href="https://stockfishchess.org/"><img alt="Powered by Stockfish" src="https://img.shields.io/badge/powered_by-Stockfish-22D3EE?style=flat-square&labelColor=0B1221"></a>
  <img alt="Runs on your computer, no account" src="https://img.shields.io/badge/runs_on-your_computer-0077CC?style=flat-square&labelColor=0B1221">
</p>

**Chess Board Vision** shows you what Stockfish thinks while you watch any recorded chess video on YouTube.

- **Reads the board from the video picture.** It needs no move list and no link to the game. On our 30 test videos it read 512 of 513 moves correctly and put no wrong move on the panel.
- **Stockfish 17.1 beside the video.** The evaluation, the top three lines, and the best moves as arrows on the panel and, if you switch it on, on the video's own board.
- **Play your own ideas, then go back.** Drag a piece to explore a line, then press Back to video.
- **Runs on your computer.** No account, no server, no data collected.
- **For watching, not playing.** It works only on recorded YouTube videos. It never runs on sites where people play, and it does not analyse live streams.

<p align="center">
  <img alt="The engine's best moves drawn as arrows on the video's board while the panel follows the game" src="docs/readme/gif-arrows.gif" width="100%">
</p>

<p align="center">
  <img alt="The evaluation swings from +1.78 to mate in 2 after Black takes the queen" src="docs/readme/gif-blunder.gif" width="49%">
  <img alt="Playing Bxf7+ on the panel board, then pressing Back to video" src="docs/readme/gif-explore.gif" width="49%">
</p>

To try it, open one of our demo videos after you install: [Légal's Mate](https://youtu.be/SXuWRSiOAhU) or [the Opera Game](https://youtu.be/NSAYXkg3uCE).

If this helps you enjoy chess videos, a star on this page helps other chess fans find it.

## Install

Install it free from the [Chrome Web Store](https://chromewebstore.google.com/detail/chess-board-vision/pjccngjlcjgehhombnhacnmiijdiehmb).

To build it yourself instead:

1. Install [Node.js](https://nodejs.org/) 24 or newer.
2. Run `npm ci` and then `npm run build` in this folder.
3. Open `chrome://extensions`, switch on **Developer mode**, press **Load unpacked** and choose the `dist` folder.
4. Open a recorded chess video on YouTube and click the Chess Board Vision icon to open the side panel.

Chrome is tested. Other Chromium browsers, such as Edge and Brave, should work but are not tested yet.

## What it does

| On the panel | What you get |
| --- | --- |
| Board | The position on screen, with the evaluation bar beside it. It flips with the video's board. |
| Engine lines | Stockfish's top three lines. Point at a line to see its moves as numbered arrows. |
| Moves | Every move read from the video, with its time. Click a move to jump the video to that moment. |
| Explore | Drag a piece to play your own line. The engine follows you. **Back to video** returns to the game on screen. |
| Arrows on the video | Optional. Draws the engine's best moves on the video's own board. |

When a video starts in the middle of a game, the extension cannot see whose turn it is. It waits for the next move before it shows an evaluation, so it never shows a score for the wrong side.

## How it works

The video gives the extension nothing but pictures, so it reads the board the way you do: by looking at it.

1. **Find the board.** A chess board is an eight-by-eight grid of light and dark squares, and that pattern stands out in a frame. Once found, the extension only checks that the board is still there.
2. **Read the pieces.** A small recognition model, [fenshot](https://github.com/scoriiu/fenshot) fine-tuned on our own board pictures, labels each of the 64 squares in your browser with [ONNX Runtime Web](https://onnxruntime.ai/). It looks again only when a square changes and the picture has stopped moving.
3. **Check with the rules of chess.** The extension keeps the game it has followed so far and asks which legal move best explains the new picture. A board that no legal move could produce is not accepted, so a misread square does not turn into a wrong position.
4. **Analyse.** [Stockfish 17.1](https://stockfishchess.org/) runs as WebAssembly inside the extension. The panel board is [chessground](https://github.com/lichess-org/chessground), the open-source board from Lichess.

Nothing leaves your computer. The extension has access to youtube.com and youtube-nocookie.com only.

## Privacy

Chess Board Vision collects no data. It has no account, no server and no analytics. The video picture is read in your browser and discarded. Your settings are saved in Chrome's storage on your computer.

## Contributing

Bug reports and ideas are welcome in [Issues](https://github.com/bawano-tech/chess-vision-overlay/issues). Issues labelled `good first issue` are small, real tasks that say which files to change and how to test them.

```bash
npm ci
npm run build        # builds the extension into dist/
npm test             # unit tests
npx playwright test -c playwright.panel.config.ts   # side panel tests
npm run bench -- --suite smoke                      # reading accuracy on test videos
```

The test videos are generated from games in the [Lichess open database](https://database.lichess.org/) with open-licence boards and pieces. See [docs/reports/bench.md](docs/reports/bench.md) for how they are made and scored.

## Credits

Built by [SMJ Dynamics](https://smj.dev). Chess Board Vision is not affiliated with YouTube, Stockfish or any chess creator.

It stands on open-source work: Stockfish, chessground and chessops from Lichess, chess.js, ONNX Runtime Web and the fenshot model. Every component and its licence is listed in [THIRD_PARTY.md](THIRD_PARTY.md).

## Licence

[GPL-3.0](LICENSE).
