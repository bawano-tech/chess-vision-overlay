# Tracker corrections (release 0.4.0)

Measured on the Mac on 15 December 2026, Chromium headless at 1×.

## What changed

| Problem | Seen on | Change |
| --- | --- | --- |
| A frame caught during a capture looked like a legal pawn push (…d4 instead of …dxe4). The square that changed (e4) was still flagged as moving, so the real move was blocked and the wrong one accepted. The board then stayed wrong for about 9 s. | standard-14, about half the runs | A move is rejected when the board's last-move mark shows a different move from or to one of its squares. A move taken from a quick transition reading stays provisional until a settled reading confirms it; if the next settled reading is one move from the position before it, the move is replaced instead of opening a side line. |
| After 2.dxe5, …d6 exd6 Bxd6 and …d5 exd6 (en passant) Bxd6 leave the same board. The tracker refused to choose and missed all three moves. | standard-02, 2 of 3 runs | When every close candidate ends on the same board and exactly one has no en passant, that line is taken. |
| The video cut away 0.6 s after Bxd6, before any settled frame. | standard-02, 1 of 5 runs | A frame still flagged as moving may finish a fast sequence when the board marks its last move and the whole board matches exactly. |
| A cut to the standard starting position waited for a second reading (about 0.6 s). | standard-14 | A full starting position starts the new game at once. |
| A presenter stepping back before the first position the video showed opened a new game for each step. | Real YouTube (Rosen) | A position one or two moves before the game's first seen position extends that game backwards, after two matching readings and only once the game has recorded moves. |

## Results

| Run | Correct / wrong / missed / extra | p50 / p95 latency |
| --- | --- | --- |
| Standard, all 30 videos | 512 / 0 / 1 / 0 (99.8%) | 58 / 295 ms |
| Smoke, 4 videos | 48 / 0 / 0 / 0 | 67 / 499 ms |
| standard-14, 5 reruns | 16 / 0 / 0 / 0 every time (was 11 / 0 / 5 / 2 in about half the runs) | |
| standard-02, 5 reruns before the last change, then the full run | 13 / 0 / 0 / 0 in 4 of 5, then 13 / 0 / 0 / 0 | |
| standard-03, the one miss, 3 reruns | 14 / 0 / 0 / 0 every time | |

The one missed move was on standard-03: the video cuts to a new mid-game position and the first move comes 1.3 s later. Three reruns read all 14 moves.

The longest scored wrong-position interval in the full run is 3.1 s (standard-18). It is an unresolved turn after a cut to a mid-game position: the board is right, but whose turn it is stays unknown until the next move. Since 0.3.1 the panel shows no evaluation in that state. The other intervals over 1 s are the same case, startup before the first position (up to 2.5 s, the panel shows no board yet), or a cut to a new position (up to 1.6 s).

Unit tests: 124 pass, including the two real-video replay excerpts. Panel tests: 14 pass.

Reports: `bench/out/report-standard-2026-12-14T22-24-16.651Z.md`, `bench/out/report-smoke-2026-12-14T23-06-30.798Z.md`.
