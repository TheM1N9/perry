# UI foundations: tokens, motion, numerals, layout shift

An on-demand check of the shared UI layer (`components/ui/*`, `app/globals.css`, `lib/motion.ts`) in the built
dashboard. It starts one fresh production Perry: a temporary `PERRY_HOME`, a spare port, no runner and no engine.
The server runs with `PERRY_UX_GALLERY=1`, which turns on `/ux-gallery`, a page showing every shared primitive in
every state. One chat and one Board task are written through the backend, and the dashboard runs in headless
Chrome. No model is called.

```bash
pnpm build
PERRY_E2E_BROWSER=/usr/bin/google-chrome bun artifacts/ux-foundations/run.ts /tmp/perry-ux-foundations
```

The output folder gets:

- `result.json`: each check and what it saw, plus:
  - every stray literal in the source, grouped by area;
  - every duration, easing, radius and colour in the built CSS;
  - the layout shifts on each route, with the elements that moved.
- Screenshots:
  - `gallery-{light,dark}.png`: the full gallery;
  - `gallery-menu-{light,dark}.png`;
  - `gallery-dialog-light.png`;
  - `gallery-undo-toast-light.png` and `gallery-undo-failed-light.png`;
  - `{chat,board,settings}-{light,dark}.png`.

The exit code is 0 only when every check passed.

## What could go wrong, and the check for it

**Tokens**

- **A literal where a token belongs.** The source of `components/ui` and `globals.css` is scanned for hex colours,
  `duration-<n>`, `ease-[…]`, `cubic-bezier(…)`, `rounded-[<n>px]` and `shadow-[…]`. Any hit fails the check.
  Token definitions and art are allowlisted in `run.ts`, each with its reason. The rest of `components/` and `app/`
  is counted by area, as hand-offs to the agents who own those files; those counts don't fail the run.
- **A duration ships that isn't a token.** Every duration in the built CSS must be a token (100, 150, 200 or
  300 ms), or a library default listed in `run.ts`.
- **The tokens never reach the build.** The ease-out and ease-in curves must appear in the built CSS.

**Motion**

- **A popup grows from the wrong place.** For each popup, the check opens it, waits for it to settle, and reads
  where its computed `transform-origin` falls on screen:
  - a menu: on its trigger's bottom edge;
  - a popover opened above its trigger: on the trigger's top edge;
  - a dialog: on the centre of the button that opened it.
- **A transition can't be interrupted.** Every animation on an opening menu must be a `CSSTransition`, which
  reverses when interrupted, never a keyframe `CSSAnimation`. A menu closed while partway in (the page waits frame by frame
  until its opacity is between 0.05 and 0.9) must turn round from there: from the frame its ending style lands, its
  opacity starts below fully open and above 0, and only goes down.
- **The curves are the wrong way round.**
  - Opening must use the ease-out token.
  - Closing must use the ease-in token and take under 200 ms.
- **Frequent actions animate.** A tab's computed `transition-duration` must be 0.

**Rail tooltips**

- **A tooltip repeats a label that's already showing.** On the Board the sidebar folds to icons and peeks open on
  hover. Hovering a rail icon there must open the peek and show no tooltip.
- **The tooltip is gone when it's needed.** With the sidebar folded on another page, hovering an icon must show its
  tooltip. The check unfolds the sidebar again afterwards.

**Reduced motion**

- With `prefers-reduced-motion: reduce` emulated:
  - a skeleton has no animation (without the setting, it has one);
  - a spinner still turns;
  - an idle page runs nothing but spinners;
  - an opening menu transitions only `opacity`, never `scale`.

**Numerals**

- **Figures change width as they tick.** `time`, `[data-numeric]` and `kbd` must compute to `tabular-nums`.
- **The font ignores the setting.** "1111" and "0000" must be the same width with tabular figures and different
  widths without them. This proves Inter Tight has the feature and the setting matters.

**State primitives**

- **Undo is slow, wrong, or runs twice.** The check presses Archive, then Undo:
  - the toast with Undo must appear within 400 ms of the click, timed in the page (a `MutationObserver` from the
    `click` that runs the action), so polling and DevTools round trips don't count;
  - the count must go back;
  - a second press must change nothing.
- **A failed action is silent.** An action that fails must turn the toast into "Couldn't archive …" with Retry.
- **Retry gives no feedback.** The ErrorState's Retry must be `aria-busy` while it runs, and ready again after.

**Layout shift**

- On each main route, layout shifts are recorded from the start of the page:
  - `/chat`, `/chat/[id]`, `/board`, `/todos`, `/brain`, `/meetings`, `/library`, `/settings/general` and
    `/ux-gallery`. (`/inbox` redirects to `/board`, so it would only measure the redirect.)
  - Recording uses a `PerformanceObserver` with `buffered: true`, through `Page.addScriptToEvaluateOnNewDocument`.
  - Recording runs for 4 s after the page is ready.
  - Shifts right after input are excluded.
  - The score is CLS as web-vitals defines it: the largest session window (shifts less than 1 s apart, at most 5 s
    long), not the sum of every shift. Every shift is still kept in `result.json`.
- `/ux-gallery` holds only the shared primitives, so it must have a CLS of 0: anything there is a font, icon or
  primitive moving.
- The screens are owned by other areas, so they are held to the "good" bound, a CLS under 0.1. Each shift's source
  elements are kept in `result.json`, so the remaining shifts are named as hand-offs.

## Cleanup

`finish()` stops the server, deletes the temporary home and Chrome's profile, and writes `result.json`. The run
leaves nothing else behind except the output folder.
