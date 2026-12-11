# Replay a board recording

Run `npm run replay -- <records-dir> [labels.json]` on Node 24. The directory
contains `records.jsonl` and the crop named by each row's `file`. Replay uses the
saved tile probabilities and display orientation. It reads highlight evidence
from the crop when available and uses the saved turn hint if the crop is
absent. It prints JSON with the games, lines, checkpoints, and metrics. It
automatically finds the included labels for directories named `v1-records`,
`v2-records` and `v3-records`.

The included excerpts are gzipped classifier data, with no crop images. They
cover the Rosen opening segment and both agadmator branch points. The labels
record what is visible at each screenshot, how the side to move was determined,
and the move evidence used to check recorded plies.

A checkpoint scores the last observation at or before its timestamp. The
uncertain share uses rejected classification records as its denominator.
Samples that the original worker skipped are absent from the recordings.
The move audit matches UCI moves and mover colour in chronological order
against the video evidence, and separately checks the exact before/after
positions.
