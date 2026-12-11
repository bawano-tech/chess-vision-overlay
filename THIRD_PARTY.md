# Third-party notices

| Component | Version | Licence | Source |
|---|---|---|---|
| fenshot tile model, grid finder, tile extraction and pawn-orientation logic | 0.1.8, commit `10a246eb8c2c7feb94f88ea34306c610784e1c0e` | MIT | [scoriiu/fenshot](https://github.com/scoriiu/fenshot/tree/10a246eb8c2c7feb94f88ea34306c610784e1c0e/packages/fenshot) |
| Elucidation chessboard-finder and tile-extraction algorithms, via fenshot | Upstream `chessfenbot` branch port in fenshot | MIT | [Elucidation/tensorflow_chessbot](https://github.com/Elucidation/tensorflow_chessbot/tree/chessfenbot) |
| ONNX Runtime Web and ONNX Runtime Common | 1.24.1 | MIT | [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime/tree/v1.24.1) |
| chess.js | 1.4.0 | BSD-2-Clause | [jhlywa/chess.js](https://github.com/jhlywa/chess.js/tree/v1.4.0) |
| Playwright and Playwright Test | 1.66.0, development only | Apache-2.0 | [microsoft/playwright](https://github.com/microsoft/playwright) |
| Cburnett piece SVGs from Lichess | Commit `17d49ab414179ed1749b31caf644412992ede871`, test only | GPL-2.0-or-later | [Lichess assets and licence index](https://github.com/lichess-org/lila/blob/17d49ab414179ed1749b31caf644412992ede871/COPYING.md) |
| Chessray screenshot fixtures and expected labels | Commit `1e66411a873c3ffddade0a4bac92273188de0768`, test only | GPL-3.0 repository licence, screenshots depict third-party broadcasts | [chessray fixture sources](https://github.com/chessraygg/chessray/tree/1e66411a873c3ffddade0a4bac92273188de0768/packages/core/test) |

The fenshot licence accompanies the distributed model and borrowed code in [public/models/FENSHOT-LICENSE.txt](public/models/FENSHOT-LICENSE.txt). The shipped classifier is the unmodified upstream `chess-tiles-v2.onnx`, stored as `piece-classifier.onnx`. The finite-resolution recognizer trains on synthetic boards upstream, including renders with piece artwork from external sources. No training assets are shipped here.

The vision changes use the repository's existing chess.js and ONNX Runtime package dependencies. The fixtures are excluded from the extension build.
