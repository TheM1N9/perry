# The chat panel opening on the browser: how it can fail

Written before the replay (`run.ts`). Each case is a check in `result.json`.

1. The panel does not open when a running reply starts using the browser: the run never lists `browser` in `runs.toolCalls`, or the dashboard never sees it while it runs.
2. It opens on another tab, or the Browser surface does not mount, or it never shows the live page without a click.
3. Opening it takes focus from the composer the owner is typing in.
4. Closing it during the same reply opens it again.
5. The next reply that uses the browser does not open it again.
6. A reply that never uses the browser opens it.
7. In a narrow window it floats over the chat, or on a phone it covers the chat as a sheet.
8. Reloading a chat whose finished reply used the browser opens it.
