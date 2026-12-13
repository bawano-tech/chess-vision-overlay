# Chess Board Vision panel layout

| | Before | After |
| --- | --- | --- |
| Position | The board sat in a collapsed disclosure below the engine lines. | The board appears as soon as a tracked position is available. The position controls, side to move and depth sit below it. |
| Evaluation | A large score and horizontal bar occupied their own card. | A 16 px vertical bar matches the board height. The White share fills from White’s end, and the score follows the leading side when the board flips. |
| Engine lines | The panel board could be hidden during a preview. | Hover and keyboard focus show numbered arrows on the board and, for the live position with video arrows enabled, on the video. Click plays the first move on the panel board. |
| Background | Solid navy page and cards. | Fixed midnight gradient, soft blue and cyan light, and a fading 64 px grid. Dark cards use a translucent navy surface with 7 px blur. Reduced transparency uses solid cards, and the light theme keeps its light palette. |

The score reads along the bar so the full number fits inside 16 px. An even score or a pending dash uses White’s end. The Evaluation bar setting hides the fill and centre tick while keeping the score visible, as before. Local variations sit immediately below the engine lines. **Exploring** appears above the board, and **Back to video** sits directly below it.

The packaged panel no longer reads or writes the old fold preference. Its legacy helper remains in the tree because a unit test outside this branch’s edit scope imports it. No third-party assets or dependencies were added.

## Screenshots

| State | 360 px | 480 px |
| --- | --- | --- |
| Following the video | [PNG](panel-layout/360-following.png) | [PNG](panel-layout/480-following.png) |
| Exploring | [PNG](panel-layout/360-exploring.png) | [PNG](panel-layout/480-exploring.png) |
| Engine line hover | [PNG](panel-layout/360-engine-line-hover.png) | [PNG](panel-layout/480-engine-line-hover.png) |
| Settings | [PNG](panel-layout/360-settings.png) | [PNG](panel-layout/480-settings.png) |
| Empty | [PNG](panel-layout/360-empty.png) | [PNG](panel-layout/480-empty.png) |
| Live stream | [PNG](panel-layout/360-live-stream.png) | [PNG](panel-layout/480-live-stream.png) |

The captures use the packaged extension in Chromium. The analysis states use the built-in Opera Game playback with Stockfish. The live-stream state uses a YouTube-origin fixture.

## Verification

The browser checks used Playwright’s pinned Chromium 160.0.8195.19. The panel tests cover the board and bar at 320 and 520 px, White and Black advantages, both orientations, click and drag exploration, returning to the video, numbered hover and focus previews, and the video overlay. Chromium computed a 7 px blur for the dark cards and a solid navy card with blur disabled under reduced transparency. Calculated contrast pairs for secondary dark text, the selected move, and secondary light text were above 4.5:1.

| Command | Result |
| --- | --- |
| `npm run test` | 106 passed |
| `npx tsc --noEmit` | Passed |
| `npm run build` | Passed |
| `npx playwright test -c playwright.panel.config.ts` with screenshot capture | 13/13 passed |
| Same Playwright command, repeat 1 | 13/13 passed |
| Same Playwright command, repeat 2 | 13/13 passed |

Playwright printed its complete passing summary on the screenshot run before the shell running the repeat loop was interrupted. The two repeat runs each exited successfully in separate invocations.
