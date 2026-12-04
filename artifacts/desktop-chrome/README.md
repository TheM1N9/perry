# The desktop app's window chrome on macOS

On macOS the desktop app draws no title bar (`pet/desktop/window.js`). The traffic lights sit in the dashboard's
top left, centred in its 48-point top bars, and the page makes room for them under `html[data-desktop="mac"]`
(`app/globals.css`). macOS can't be run here, so `run.ts` draws the real dashboard in headless Chrome at 2×, the
way a Retina Mac shows it. It marks `<html>` as the app's preload does on a Mac (`pet/desktop/preload.cjs`) and
measures the page against where macOS puts the lights: 14 points across, 20 apart, the first one 16 in, centred
24 down.

```bash
pnpm build
bun artifacts/desktop-chrome/run.ts /tmp/perry-desktop-chrome
# or against a Perry that is already running:
PERRY_CHROME_BASE=http://127.0.0.1:3999 PERRY_CHROME_KEY=… bun artifacts/desktop-chrome/run.ts /tmp/perry-desktop-chrome
```

Without `PERRY_CHROME_BASE` it starts a throwaway production Perry (temporary `PERRY_HOME`, a spare port, no
runner) from `../engine-acp/harness.ts`. Chrome comes from `../mobile-chats/phone.ts` (`PERRY_E2E_BROWSER`
if it isn't `google-chrome`). The output folder gets `result.json` (each check and what it measured) and a
screenshot of every screen in every frame, with stand-in traffic lights drawn on top. The page never has them,
and the checks run before they are drawn.

## How it could fail

Written before the check. Each is asserted, on Chat, Board, To-dos, Riff, Meetings, Library and Settings, with
the sidebar open, folded to icons, and in full screen, in light and in dark:

1. Something is drawn under the lights: a word, an icon, a button, a field or the Perry mark.
   (`windowChromeOnEveryScreen`: every painted box against the lights, with 2 points of air around them.)
2. The folded rail is narrower than the lights, so its divider runs through the green one, or the rail's colour
   ends under them, which draws an edge through the lights. (Pixels read from the screenshot along the divider
   and inside the rail, down to below the lights, must match the top bar's.)
3. A page's top bar is taller, shorter or laid out differently from the others, so its sidebar toggle or title
   sits off the lights' centre line. (Every control and line of words in each bar's first row must be centred
   on 24 points, give or take 1.)
4. Full screen still keeps room for lights that macOS has hidden, or puts something under where they were.
5. A narrow window (the sidebar becomes a sheet) puts the top bar's toggle under the lights.
   (`narrowWindowKeepsClearOfTheLights`, Chat and Board at 700 points.)
6. A ring shows after a pointer click: on Board in the open sidebar (which folds it), on To-dos and on Board in
   the folded rail, or when the window gets focus back. And a ring must show after Tab.
   (`focusRingsForTheKeyboardOnly`, with real pointer and key events through DevTools.)

What it can't show: the real lights, the window's drag region (Chromium only acts on `-webkit-app-region` in an
app window), and macOS's own window shadow. `../desktop-app/run.ts` checks what window.js asks of macOS
(`trafficLightPosition`) and the drag region in the real app on Linux.
