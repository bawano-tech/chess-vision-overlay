# Startup tracking

The vision worker starts the classifier while searching for the board. It compares normalized thumbnails from board discovery and the refined crop, so a settled opening or legal midgame position can publish on the first crop. If the images disagree, it waits for a settled crop. A start with an unresolved side to move is provisional and can be confirmed by the highlight or the next legal move. Discovery still uses the existing capture schedule and page-thread work.

Initial acquisition checks the whole piece placement and available turn and last-move evidence against legal openings up to six plies. A unique shortest line is recorded from the standard start. Ties and search-budget exhaustion fall back to the observed position. Previously unseen plies share the settled frame's time because their individual appearances are unknown. After a boardless cut, recovery remains limited to the exact start or its first move so returns to known positions can restore their history.

The panel says **Reading the board** between discovery and the first published position. It dims the prior evaluation and bar while awaiting the new engine result. Lines, previews and arrows update for the new FEN when its result arrives.

## Capture replay

The released excerpt begins after 3.Nf3. Both `1.e4 c5 2.Bc4 e6 3.Nf3` and `1.e4 e6 2.Bc4 c5 3.Nf3` explain the placement, side to move and last move. The opening proof renders the same game and visual treatment from the initial position.

The opening take published its first rectangle at player time 2.499 s and the initial position at 3.615 s, a 1,116 ms gap on Linux. It recorded the opening through 3.Nf3 in the screenshot. The move list shows 1.e4, 1…c5, 2.Bc4, 2…e6 and 3.Nf3. [Panel screenshot](startup/opening-panel.png)

The fresh baseline replay of the released excerpt detected the board on the 2.300 s sample and published its first position from the 6.367 s sample, after 3…a6. Its move list began with 4.h3, and its evaluation returned to `—` eight times after the first score. In the successful revised take of the same excerpt, the board and position arrived at 2.288 s and 3.485 s on the player clock. The first accepted sample was 2.767 s, while the initial midgame position was still on screen. The first tracked move was 3…a6 and the score stayed visible after the first engine result. A separate loaded run still showed **Reading the board** at 12.683 s. The Chromium panel regression checks that a current score stays visible at reduced opacity until the result for the new FEN arrives.

```bash
.venv/bin/python tools/capture/render-demo.py --opening
BENCH=1 npm run build
timeout 180 xvfb-run -a -s '-screen 0 1920x1080x24' node tools/capture/record.mjs --opening
```

## Chromium results

The baseline is `0dcbbd6`. Both versions used the same generated H.264 clips and Chromium new headless on Linux. The four named clips and smoke use 1× playback. The other clips flagged for startup in round 3 and the full standard suite use 2×. The five positive phases are 1, 26, 51, 76 and 101 ms. The full standard run uses phase zero and the ordinary scheduler.

Board-to-position delay is the difference between the player's media clock when it receives the first snapshot with a rectangle and the clock when it receives the first snapshot with a position, divided by playback speed. p50 is the median and p95 uses nearest rank. Runs without a first position are excluded from the latency percentiles and counted in the coverage column. Move counts use the unchanged bench scorer.

Both versions ran on the shared Linux host with concurrent Chromium jobs. The resulting frame delivery and cold-start timing varied substantially. Long-task deltas compare each enabled phase with the same extension-off control for that clip. Tracker page milliseconds per sample use the existing bench probe.

Reproduce the ordinary and named runs with these commands after generating the bench videos. Repeat the named command with each 2× subset listed in the phase table and add `--speed 2`.

```bash
phases=1,26,51,76,101
npm run bench -- --suite smoke --trace --phases 0
npm run bench -- --suite smoke --trace --phases "$phases"
npm run bench -- --suite standard --trace --phases "$phases" --videos standard-09,standard-18,standard-28,standard-29
npm run bench -- --suite standard --trace --phases 0 --speed 2
```

The raw JSON reports, progress and observation traces are under `bench/out/startup-before/` and `bench/out/startup-after/`.

The full standard run scored 45/513 correct with zero wrong moves after the change, compared with 52/513 and three wrong moves before. The Linux startup results missed the 800 ms p95 target. The Mac acceptance criterion of 508/513 remains unverified. Ordinary smoke improved to 45/48 from 31/48, while the five-phase smoke sweep fell to 54/240 from 200/240. The four named 1× clips improved to 130/325 from 100/325. The full standard median page work was 1.60 ms per sample after the change, with a +19.26 percentage-point dropped-frame delta against the extension-off control.

| Linux run | Speed | Position published / runs before → after | Delay p50/p95 before → after (ms) | Correct/wrong/missed/extra before → after |
| --- | ---: | ---: | ---: | ---: |
| Smoke ordinary scheduler | 1× | 4/4 → 4/4 | 3840/5333 → 1431/6592 | 31/0/17/12 → 45/0/3/3 |
| Smoke phases | 1× | 17/20 → 19/20 | 2124/4832 → 7718/17915 | 200/0/40/4 → 54/0/186/27 |
| Named standard phases | 1× | 20/20 → 20/20 | 7646/23470 → 7011/25968 | 100/0/225/52 → 130/0/195/55 |
| Startup phases A | 2× | 37/50 → 46/50 | 2281/11299 → 2963/17714 | 317/0/548/65 → 350/0/515/79 |
| Startup phases B | 2× | 42/50 → 42/50 | 2476/15592 → 2361/13842 | 315/0/525/82 → 306/0/534/96 |
| Full standard | 2× | 26/30 → 26/30 | 5732/16419 → 5632/16780 | 52/3/458/57 → 45/0/468/59 |

| Linux run | Page ms/sample, before → after | Long-task delta | Dropped-frame delta (pp) |
| --- | ---: | ---: | ---: |
| Smoke ordinary scheduler | 1.00 → 0.90 | +13 → +18 | +12.71 → +14.00 |
| Smoke phases | 0.90 → 1.10 | +89 → +52 | -21.85 → +0.79 |
| Named standard phases | 1.70 → 1.80 | +165 → +175 | +12.11 → +8.23 |
| Startup phases A | 0.80 → 0.90 | +110 → +155 | +2.59 → +18.19 |
| Startup phases B | 0.90 → 1.00 | +148 → +184 | +2.73 → +24.76 |
| Full standard | 1.70 → 1.60 | +103 → +113 | +21.53 → +19.26 |

### Phase sweeps by clip

| Clip | Batch | Board-to-position p50/p95 before → after (ms) | Correct/wrong/missed/extra before → after |
| --- | --- | ---: | ---: |
| smoke-01 | 1× | 2489/4832 → 9635/11302 | 62/0/3/3 → 14/0/51/8 |
| smoke-02 | 1× | 1482/2131 → 8847/17915 | 52/0/13/0 → 15/0/50/6 |
| smoke-03 | 1× | 1805/2914 → 4996/10247 | 44/0/11/0 → 13/0/42/6 |
| smoke-04 | 1× | 2470/4324 → 2305/6854 | 42/0/13/1 → 12/0/43/7 |
| standard-09 | 1× | 7017/14653 → 4387/12990 | 31/0/29/8 → 33/0/27/14 |
| standard-18 | 1× | 20144/24760 → 10758/25968 | 20/0/55/14 → 28/0/47/15 |
| standard-28 | 1× | 4878/15400 → 13034/21990 | 32/0/73/11 → 36/0/69/14 |
| standard-29 | 1× | 7930/12961 → 2042/27257 | 17/0/68/19 → 33/0/52/12 |
| standard-01 | A (2×) | 5376/7841 → 6631/14474 | 16/0/69/22 → 16/0/69/15 |
| standard-02 | A (2×) | 1791/3983 → 2593/16199 | 30/0/35/0 → 24/0/41/3 |
| standard-03 | A (2×) | 2559/10465 → 3677/13123 | 24/0/46/4 → 16/0/54/11 |
| standard-05 | A (2×) | 2740/7422 → 1427/8094 | 49/0/76/1 → 64/0/61/9 |
| standard-07 | A (2×) | 1364/4843 → 1325/17984 | 24/0/66/6 → 32/0/58/10 |
| standard-10 | A (2×) | 3063/11299 → 2772/8114 | 46/0/59/20 → 43/0/62/5 |
| standard-12 | A (2×) | 1846/7879 → 3598/16058 | 27/0/23/2 → 29/0/21/5 |
| standard-13 | A (2×) | 4054/6381 → 2322/6440 | 40/0/70/4 → 64/0/46/3 |
| standard-14 | A (2×) | 1594/1742 → 6135/19719 | 27/0/53/3 → 28/0/52/5 |
| standard-15 | A (2×) | 4544/15310 → 4799/16543 | 34/0/51/3 → 34/0/51/13 |
| standard-16 | B (2×) | 1872/2448 → 4307/6476 | 35/0/55/1 → 6/0/84/19 |
| standard-19 | B (2×) | 1320/1783 → 9680/12995 | 29/0/46/1 → 0/0/75/3 |
| standard-21 | B (2×) | 2789/15592 → 4589/11809 | 25/0/40/17 → 26/0/39/6 |
| standard-22 | B (2×) | 3062/16771 → 1905/2357 | 33/0/42/10 → 43/0/32/3 |
| standard-23 | B (2×) | 2060/10200 → 1245/8920 | 41/0/64/3 → 38/0/67/14 |
| standard-24 | B (2×) | 2103/7563 → 12915/19377 | 29/0/41/1 → 14/0/56/10 |
| standard-25 | B (2×) | 1765/8952 → 2459/20666 | 48/0/77/1 → 48/0/77/8 |
| standard-26 | B (2×) | 5483/7821 → 2212/6319 | 33/0/52/18 → 51/0/34/8 |
| standard-27 | B (2×) | 4022/17868 → 1912/9574 | 23/0/32/2 → 30/0/25/4 |
| standard-30 | B (2×) | 4606/10428 → 1956/9786 | 19/0/76/28 → 50/0/45/21 |

### Ordinary scheduler by clip

| Clip | Batch | Board-to-position p50/p95 before → after (ms) | Correct/wrong/missed/extra before → after |
| --- | --- | ---: | ---: |
| smoke-01 | 1× | 5333/5333 → 6592/6592 | 0/0/13/10 → 11/0/2/2 |
| smoke-02 | 1× | 3754/3754 → 1657/1657 | 12/0/1/1 → 13/0/0/0 |
| smoke-03 | 1× | 1644/1644 → 1205/1205 | 11/0/0/0 → 11/0/0/0 |
| smoke-04 | 1× | 3926/3926 → 708/708 | 8/0/3/1 → 10/0/1/1 |
| standard-01 | 2× | — → 13609/13609 | 0/0/17/0 → 0/0/17/3 |
| standard-02 | 2× | 7422/7422 → 6999/6999 | 0/0/13/2 → 0/0/13/2 |
| standard-03 | 2× | 7416/7416 → 4839/4839 | 0/0/14/0 → 0/0/14/0 |
| standard-04 | 2× | 11061/11061 → — | 0/0/17/0 → 0/0/17/0 |
| standard-05 | 2× | 6576/6576 → 8788/8788 | 0/0/25/5 → 0/0/25/1 |
| standard-06 | 2× | 9018/9018 → 6425/6425 | 0/0/16/0 → 0/0/16/0 |
| standard-07 | 2× | — → 11458/11458 | 0/0/18/0 → 0/0/18/6 |
| standard-08 | 2× | 3025/3025 → 2474/2474 | 0/0/20/5 → 4/0/16/5 |
| standard-09 | 2× | 2062/2062 → 3669/3669 | 10/0/2/2 → 2/0/10/3 |
| standard-10 | 2× | 5839/5839 → 3109/3109 | 0/0/21/0 → 0/0/21/1 |
| standard-11 | 2× | — → — | 0/0/20/0 → 0/0/20/0 |
| standard-12 | 2× | 17837/17837 → 8742/8742 | 0/0/10/0 → 0/0/10/0 |
| standard-13 | 2× | 8978/8978 → 16072/16072 | 0/0/22/1 → 0/0/22/2 |
| standard-14 | 2× | 12148/12148 → 16780/16780 | 1/0/15/0 → 0/0/16/4 |
| standard-15 | 2× | 2499/2499 → 1976/1976 | 10/0/7/6 → 6/0/11/5 |
| standard-16 | 2× | 4060/4060 → 503/503 | 5/1/12/5 → 1/0/17/0 |
| standard-17 | 2× | 5625/5625 → 3187/3187 | 0/0/13/0 → 0/0/13/7 |
| standard-18 | 2× | 16419/16419 → 9261/9261 | 0/0/15/0 → 0/0/15/4 |
| standard-19 | 2× | 4740/4740 → — | 0/0/15/0 → 0/0/15/0 |
| standard-20 | 2× | 4753/4753 → 10797/10797 | 0/0/21/2 → 0/0/21/3 |
| standard-21 | 2× | 2542/2542 → 1576/1576 | 10/0/3/3 → 1/0/12/0 |
| standard-22 | 2× | 6946/6946 → 18544/18544 | 0/0/15/2 → 0/0/15/0 |
| standard-23 | 2× | 10994/10994 → 13333/13333 | 0/0/21/0 → 0/0/21/2 |
| standard-24 | 2× | — → 3106/3106 | 0/0/14/0 → 5/0/9/1 |
| standard-25 | 2× | 2869/2869 → 780/780 | 7/1/17/10 → 3/0/22/0 |
| standard-26 | 2× | 4837/4837 → — | 0/0/17/6 → 0/0/17/0 |
| standard-27 | 2× | 11863/11863 → 10757/10757 | 2/1/8/1 → 0/0/11/7 |
| standard-28 | 2× | 3545/3545 → 1319/1319 | 0/0/21/1 → 3/0/18/0 |
| standard-29 | 2× | 2848/2848 → 2042/2042 | 0/0/17/1 → 8/0/9/1 |
| standard-30 | 2× | 3554/3554 → 2427/2427 | 7/0/12/5 → 12/0/7/2 |

### Individual phases for the four named clips

| Priority clip | Phase (ms) | Board-to-position before → after (ms) | Correct/wrong before → after |
| --- | ---: | ---: | ---: |
| standard-09 | 1 | 13262 → 12990 | 0/0 → 0/0 |
| standard-09 | 26 | 7017 → 1504 | 7/0 → 10/0 |
| standard-09 | 51 | 2410 → 9761 | 12/0 → 8/0 |
| standard-09 | 76 | 14653 → 4387 | 0/0 → 3/0 |
| standard-09 | 101 | 4429 → 3210 | 12/0 → 12/0 |
| standard-18 | 1 | 23470 → 25968 | 0/0 → 0/0 |
| standard-18 | 26 | 20144 → 10758 | 0/0 → 3/0 |
| standard-18 | 51 | 24760 → 19792 | 0/0 → 0/0 |
| standard-18 | 76 | 7361 → 1000 | 11/0 → 10/0 |
| standard-18 | 101 | 4971 → 3669 | 9/0 → 15/0 |
| standard-28 | 1 | 8280 → 2418 | 1/0 → 3/0 |
| standard-28 | 26 | 15400 → 21990 | 0/0 → 0/0 |
| standard-28 | 51 | 4515 → 13034 | 2/0 → 2/0 |
| standard-28 | 76 | 4878 → 15681 | 14/0 → 13/0 |
| standard-28 | 101 | 1078 → 1197 | 15/0 → 18/0 |
| standard-29 | 1 | 7930 → 27257 | 0/0 → 0/0 |
| standard-29 | 26 | 2617 → 9635 | 8/0 → 0/0 |
| standard-29 | 51 | 12961 → 1961 | 0/0 → 11/0 |
| standard-29 | 76 | 2993 → 2042 | 7/0 → 10/0 |
| standard-29 | 101 | 10438 → 755 | 2/0 → 12/0 |

## Recorded YouTube replay

| Recording | Stable positions correct | Moves absent from evidence |
| --- | ---: | ---: |
| v1 | 22/23 | 0 |
| v2 | 17/19 | 0 |
| v3 | 22/22 | 0 |
| Total | 61/64 | 0 |

All three recordings also have zero unsupported position edges. [Replay instructions](../../test/replay/README.md)

## Checks

`npm run test` passed all 106 tests. `npx tsc --noEmit` and the release `npm run build` passed. The focused Chromium panel regression passed for the startup status, retained score and restored opacity after the engine result. The four Python generator tests passed.
