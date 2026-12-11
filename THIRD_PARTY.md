# Third-party notices

## Side panel

| Component | Version | Licence | Source |
| --- | --- | --- | --- |
| Chessground | 9.2.1 | GPL-3.0-or-later | [Chessground source](https://github.com/lichess-org/chessground/tree/v9.2.1) |
| Chessops | 0.15.2 | GPL-3.0-or-later | [Chessops source](https://github.com/niklasf/chessops/tree/v0.15.2) |
| @badrap/result (Chessops dependency) | 0.3.1 | MIT | [Result source](https://github.com/badrap/result) |
| Stockfish.js and embedded NNUE models | 17.1.0, Lite and Lite Single | GPL-3.0 | [Release and corresponding source](https://github.com/nmrugg/stockfish.js/tree/v17.1.0) |
| Burnett chess pieces by Colin M. L. Burnett | Chessground 9.2.1 CSS assets | GPL-2.0-or-later | [Chessground piece CSS](https://github.com/lichess-org/chessground/blob/v9.2.1/assets/chessground.cburnett.css), [Lichess licence](https://github.com/lichess-org/lila/blob/master/COPYING.md) |
| Merida chess pieces by Armando Hernandez Marroquin | Lichess snapshot `17d49ab` | GPL-2.0-or-later | [SVG source](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/merida), [Lichess licence](https://github.com/lichess-org/lila/blob/17d49ab414179ed1749b31caf644412992ede871/COPYING.md) |
| Opera Game and Evergreen Game move scores | 1858 and 1852 | Public-domain game facts | [Opera Game](https://en.wikipedia.org/wiki/Opera_Game), [Evergreen Game](https://en.wikipedia.org/wiki/Evergreen_Game) |
| @playwright/test, playwright, playwright-core (test only) | 1.66.0 | Apache-2.0 | [Playwright source](https://github.com/microsoft/playwright/tree/v1.66.0) |

Stockfish worker scripts and WASM are copied verbatim from the pinned npm release.
The extension includes the upstream licence in `engine/Copying.txt`.

## Vision core

| Component | Version | Licence | Source |
|---|---|---|---|
| fenshot tile model, grid finder, tile extraction and pawn-orientation logic | 0.1.8, commit `10a246eb8c2c7feb94f88ea34306c610784e1c0e` | MIT | [scoriiu/fenshot](https://github.com/scoriiu/fenshot/tree/10a246eb8c2c7feb94f88ea34306c610784e1c0e/packages/fenshot) |
| Elucidation chessboard-finder and tile-extraction algorithms, via fenshot | Upstream `chessfenbot` branch port in fenshot | MIT | [Elucidation/tensorflow_chessbot](https://github.com/Elucidation/tensorflow_chessbot/tree/chessfenbot) |
| ONNX Runtime Web and ONNX Runtime Common | 1.24.1 | MIT | [microsoft/onnxruntime](https://github.com/microsoft/onnxruntime/tree/v1.24.1) |
| chess.js | 1.4.0 | BSD-2-Clause | [jhlywa/chess.js](https://github.com/jhlywa/chess.js/tree/v1.4.0) |
| Playwright and Playwright Test | 1.66.0, development only | Apache-2.0 | [microsoft/playwright](https://github.com/microsoft/playwright) |
| Cburnett piece SVGs from Lichess | Commit `17d49ab414179ed1749b31caf644412992ede871`, test only | GPL-2.0-or-later | [Lichess assets and licence index](https://github.com/lichess-org/lila/blob/17d49ab414179ed1749b31caf644412992ede871/COPYING.md) |
| Chessray screenshot fixtures and expected labels | Commit `1e66411a873c3ffddade0a4bac92273188de0768`, test only | GPL-3.0 repository licence, screenshots depict third-party broadcasts | [chessray fixture sources](https://github.com/chessraygg/chessray/tree/1e66411a873c3ffddade0a4bac92273188de0768/packages/core/test) |

The fenshot licence accompanies the distributed model and borrowed code in [public/models/FENSHOT-LICENSE.txt](public/models/FENSHOT-LICENSE.txt). The shipped `piece-classifier.onnx` derives from upstream `chess-tiles-v2.onnx`. It adds a learned RGB colour correction trained on synthetic boards and uses int8 for the middle base convolution. The round 2 colour projection was calibrated on worker-sized crops of recoloured, training-only artwork from the sources below. The finite-resolution recognizer trains on synthetic boards upstream, including renders with piece artwork from external sources.

The vision changes use the repository's existing chess.js and ONNX Runtime package dependencies. The fixtures are excluded from the extension build.

## Test bench (stage 1) bench dependencies and data

The Python packages and assets below are used by the local bench and its generated
datasets. The extension build does not package the generator, piece sets, or PGN.
The Playwright dependency listed above is also used by the bench.

| Component | Version | Licence | Source |
| --- | --- | --- | --- |
| Lichess standard rated games | 2013-01 export, 200-game subset | CC0-1.0 | [Open database](https://database.lichess.org/), [archive](https://database.lichess.org/standard/lichess_db_standard_rated_2013-01.pgn.zst) |
| python-chess / chess | 1.999 / 1.11.2 | GPL-3.0-or-later | [python-chess](https://github.com/niklasf/python-chess) |
| Pillow | 13.0.0 | MIT-CMU | [Pillow](https://github.com/python-pillow/Pillow) |
| Aileron Regular glyph subset | Bundled with Pillow 13.0.0 | CC0-1.0 | [Aileron](https://dotcolon.net/font/aileron/), [Pillow ImageFont](https://pillow.readthedocs.io/en/stable/reference/ImageFont.html#PIL.ImageFont.load_default) |
| NumPy | 2.5.5 | BSD-3-Clause with 0BSD, MIT, Zlib and CC0-1.0 components | [NumPy](https://github.com/numpy/numpy) |
| CairoSVG | 2.9.1 | LGPL-3.0-or-later | [CairoSVG](https://github.com/Kozea/CairoSVG) |
| zstandard | 0.26.0 | BSD-3-Clause | [python-zstandard](https://github.com/indygreg/python-zstandard) |
| cairocffi | 1.7.1 | BSD-3-Clause | [cairocffi](https://github.com/Kozea/cairocffi) |
| cffi | 2.1.1 | MIT-0 | [cffi](https://github.com/python-cffi/cffi) |
| cssselect2 | 0.10.1 | BSD-3-Clause | [cssselect2](https://github.com/Kozea/cssselect2) |
| defusedxml | 0.7.1 | PSF-2.0 | [defusedxml](https://github.com/tiran/defusedxml) |
| pycparser | 3.12 | BSD-3-Clause | [pycparser](https://github.com/eliben/pycparser) |
| tinycss2 | 1.5.1 | BSD-3-Clause | [tinycss2](https://github.com/Kozea/tinycss2) |
| webencodings | 0.6.1 | BSD-3-Clause | [webencodings](https://github.com/gsnedders/python-webencodings) |
| FFmpeg with libx264 (system tools) | FFmpeg 6.1.1 on verification host | GPL-enabled FFmpeg and GPL-2.0-or-later x264 | [FFmpeg](https://ffmpeg.org/legal.html), [x264](https://www.videolan.org/developers/x264.html) |

Every piece set below comes from Lila `17d49ab414179ed1749b31caf644412992ede871`.
See [Lila's licence and credits](https://github.com/lichess-org/lila/blob/17d49ab414179ed1749b31caf644412992ede871/COPYING.md).
The source SVGs are verbatim. The generator tints the monochrome set at render time
to distinguish colours. Board palettes, the webcam animation, and stream panels are
generated by the project.

| Set | Author | Licence | Source |
| --- | --- | --- | --- |
| cburnett | Colin M. L. Burnett | GPL-2.0-or-later | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/cburnett) |
| mono | Thibault Duplessis and Colin M. L. Burnett | GPL-2.0-or-later | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/mono) |
| merida | Armando Hernandez Marroquin | GPL-2.0-or-later | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/merida) |
| letter | usolando | AGPL-3.0-or-later | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/letter) |
| pirouetti | pirouetti | AGPL-3.0-or-later | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/pirouetti) |
| shapes | flugsio | CC-BY-SA-4.0 | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/shapes) |
| pixel | therealqtpi | AGPL-3.0-or-later | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/pixel) |
| rhosgfx | RhosGFX | CC0-1.0 | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/rhosgfx) |
| fantasy | Maurizio Monge | MIT | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/fantasy) |
| spatial | Maurizio Monge | MIT | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/spatial) |
| celtic | Maurizio Monge | MIT | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/celtic) |
| chessnut | Alexis Luengas | Apache-2.0 | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/chessnut) |
| kiwen-suwi | neverRare | CC-BY-4.0 | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/kiwen-suwi) |
| mpchess | Maxime Chupin | GPL-3.0-or-later | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/mpchess) |
| firi | James Faure | CC-BY-4.0 | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/firi) |
| california (test only) | Jerry S. | CC-BY-NC-SA-4.0 | [SVGs](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/california) |

## Piece-classifier training and evaluation

The additional Lila sprites below are downloaded into the ignored training
directory. They are training-only assets. All 11 previously listed Lila bench
sets marked `train` in `bench/data/piece-sets.json` are also training inputs.
The five bench sets marked `test` are evaluation-only for this project.

| Component | Version | Licence | Source |
| --- | --- | --- | --- |
| Totoy by Kosal Sen | Lila `17d49ab`, training only | CC-BY-4.0 | [Sprites](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/totoy), [Lila credits](https://github.com/lichess-org/lila/blob/17d49ab414179ed1749b31caf644412992ede871/COPYING.md) |
| Papercut by Nikolay Anzarov | Lila `17d49ab`, training only | CC-BY-4.0 | [Sprites](https://github.com/lichess-org/lila/tree/17d49ab414179ed1749b31caf644412992ede871/public/piece/papercut), [Lila credits](https://github.com/lichess-org/lila/blob/17d49ab414179ed1749b31caf644412992ede871/COPYING.md) |
| fenshot training architecture and corpus design | `10a246e` | MIT | [Training sources](https://github.com/scoriiu/fenshot/tree/10a246eb8c2c7feb94f88ea34306c610784e1c0e/tools/tile-classifier) |
| fenshot public golden cases and detector | `10a246e`, evaluation only | MIT repository licence, cases depict third-party artwork | [Golden cases](https://github.com/scoriiu/fenshot/tree/10a246eb8c2c7feb94f88ea34306c610784e1c0e/packages/fenshot/tests/fixtures) |
| PyTorch CPU | 2.8.0+cpu | BSD-3-Clause | [PyTorch source](https://github.com/pytorch/pytorch/tree/v2.8.0) |
| ONNX | 1.19.1 | Apache-2.0 | [ONNX source](https://github.com/onnx/onnx/tree/v1.19.1) |
| filelock | 4.2.4 | MIT | [Source](https://github.com/tox-dev/py-filelock) |
| fsspec | 2026.9.0 | BSD-3-Clause | [Source](https://github.com/fsspec/filesystem_spec) |
| Jinja2 | 3.1.6 | BSD-3-Clause | [Source](https://github.com/pallets/jinja) |
| MarkupSafe | 3.0.3 | BSD-3-Clause | [Source](https://github.com/pallets/markupsafe) |
| ml_dtypes | 0.7.0 | Apache-2.0 | [Source](https://github.com/jax-ml/ml_dtypes) |
| mpmath | 1.3.0 | BSD-3-Clause | [Source](https://github.com/mpmath/mpmath) |
| NetworkX | 3.7 | BSD-3-Clause | [Source](https://github.com/networkx/networkx) |
| protobuf | 7.37.0 | BSD-3-Clause | [Source](https://github.com/protocolbuffers/protobuf) |
| setuptools | 78.1.0 | MIT | [Source](https://github.com/pypa/setuptools) |
| SymPy | 1.14.0 | BSD-3-Clause | [Source](https://github.com/sympy/sympy) |
| typing_extensions | 4.16.0 | PSF-2.0 | [Source](https://github.com/python/typing_extensions) |
| ONNX Runtime (Python quantizer) | 1.24.1, training tools only | MIT | [Source](https://github.com/microsoft/onnxruntime/tree/v1.24.1) |
| FlatBuffers (Python) | 25.2.10, training tools only | Apache-2.0 | [Source](https://github.com/google/flatbuffers/tree/v25.2.10) |
| packaging | 25.0, training tools only | Apache-2.0 OR BSD-2-Clause | [Source](https://github.com/pypa/packaging/tree/25.0) |

## Recording replay

| Component | Version | Licence | Source |
| --- | --- | --- | --- |
| pngjs (test and offline replay only) | 7.0.0 | MIT | [pngjs source](https://github.com/pngjs/pngjs/tree/v7.0.0) |

The replay fixtures contain numerical classifier output and chess position
labels from the supplied recordings. The recorded video frames and board crops
remain outside the repository.

## Interface assets

| Component | Licence | Source |
| --- | --- | --- |
| Nunito, weights 400, 600 and 700 | SIL Open Font License 1.1 | [Nunito project](https://github.com/googlefonts/nunito), [bundled notice](public/fonts/OFL-NOTICE.txt), [licence](public/fonts/OFL.txt) |

The pawn icon and the SMJ Dynamics mark are supplied project assets.
