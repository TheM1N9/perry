# The chat's timeline minimap

An on-demand check of the rail at the chat's left edge
(`components/dashboard/chat/timeline-minimap.tsx`), against one fresh
production Perry: a temporary `PERRY_HOME`, a spare port, and no runner. The
chats are written straight into Perry's history through `agentStore:saveMessages`,
so no model or agent is called. The dashboard runs in headless Chrome.

```bash
pnpm build
PERRY_E2E_BROWSER=/path/to/chrome bun artifacts/chat-minimap/run.ts /tmp/perry-chat-minimap
```

`PERRY_E2E_FFMPEG` names ffmpeg when it is not on `PATH`. The output folder gets:

- `result.json`: each check, and what it saw.
- Screenshots: `hover-{light,dark}-{1440,desktop-app-1280x840}.png`, each with a `-rail.png` close-up.
- `hover-fisheye.mp4`: a sweep down and up the rail, and `hover-fisheye-contact.png`, ten of its frames.

The exit code is 0 only when every check passed.

## The chats

| Chat | Turns | Why |
| --- | --- | --- |
| One turn | 1 | under the minimum of 2 |
| Five turns | 5 | one strip each, the fisheye at every distance |
| Forty turns | 40 | a rail at its natural height, 8px a turn |
| Five hundred turns | 500 | every page loaded; strips are grouped when the rail is short |

Each message has Markdown (bold, code, a link) and each reply a heading and a
list, so the preview's plain text is checked too.

## The checks

1. `belowMinimumHasNoRail`: no rail for one turn.
2. `oneStripPerTurn`: 5 and 40 strips, visible all the time in a wide gutter.
3. `groupedWhenTheRailIsShort`: 500 turns share `floor(railHeight / 5) + 1` strips.
4. `inViewFlagsFollowScrolling`: at four scroll positions, the lit strips are
   the turns on screen by geometry. A turn spans its message up to the next one.
5. `scrollingCostsNoLongTasksOrRowRenders`: 4 seconds of scrolling the 500-turn
   chat. The check counts long tasks, mutations in the message list (a React
   re-render of a row would show as one), and the most `getBoundingClientRect`
   reads in one frame. The rail's binary search makes O(log n) reads, not one per turn.
6. `hoverPreviewAndFisheye`: the preview shows the hovered message and the start
   of the reply. Strip widths are 100%, 66.7%, 41.7% and 33.3% by distance. The
   rail's label is "Jump to message: …".
7. `clickJumpsToTheTargetOffset`: a click puts that message 24px below the top.
8. `chevronsStepATurn`: Next turn and Previous turn, each with its tooltip.
   Next turn is off at the end of the chat.
9. `keyboard`: focus, ArrowUp, Home, ArrowDown, End, Escape and Enter.
10. `wheelOverTheRailScrollsTheChat`.
11. `textSelectionDragPassesThrough`: a selection dragged from a reply across
    the rail keeps selecting. The rail stops taking the pointer until the button
    is released.
12. `noListenersLeftAfterLeaving`: JS listeners (`Performance.getMetrics`) and
    the window's own (`DOMDebugger.getEventListeners`) after leaving a chat
    mid-press, against the count before it was opened.
13. `reducedMotion`: under reduced motion nothing on the rail or in the chat moves, grows or scrolls smoothly while hovering and jumping (colour and opacity fades may stay, as `app/globals.css` allows), and a jump lands at once.
14. `coarsePointerHidesTheRail`: touch emulation hides the rail.
15. `gutterRules`: at 1440×900, at the desktop app's 1280×840, with no gutter,
    and with a gutter under 46px, where an 8px edge reveals the rail on hover.
16. `lightAndDarkAtTwoWidths` and `hoverFisheyeRecording`: the screenshots and the recording.
