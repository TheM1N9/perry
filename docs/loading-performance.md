# Perry launch and navigation

This pass follows [#618](https://github.com/TheM1N9/perry/issues/618) and [#691](https://github.com/TheM1N9/perry/issues/691). The goal is an immediately usable screen on return and less work between a fresh launch and the first useful action.

## What changed

- The [supervisor](../scripts/perry.ts) launches the local runner when the dashboard first answers its health check. It checks for a live runner and a check-in since that runner took its lock. The short polling interval ends after startup. Previously, a new runner could sleep for two seconds waiting for its configuration, or an existing one could fail its first recovery write and restart.
- [Library indexing](../server/index.ts) begins a second after backend startup. A visit requests an immediate refresh. A large scan gives other requests a turn between batches of 250 files. Newly discovered files can appear after the initial list.
- The dashboard starts likely reads on navigation intent. It loads editor code during session validation for a remembered chat. Data waits for a verified session, and restoring a chat requires finding it in that session's list. Recently visited route shells can be reused for a minute.
- Mobile starts the tapped chat during navigation, keeps unchanged pages subscribed when scrolling and avoids refreshing unrelated screens on search. An existing launch probe can satisfy the connection check when it covered all the addresses.
- The desktop and pet share an in-flight identity check when their target matches. The microphone window expires after a minute, the drag window goes away after use, and the pet's speech worker exits after 90 idle seconds following a transcription. First dictation may need to load or download the model.

## What stays in memory

The [live query client](../client/backend.ts) allows four concurrent subscription reads. Only visible screens and chats being opened can take the fourth slot. Inactive ordinary answers have an estimated 8 MiB budget per client, up to 64 entries for one minute by default. Mobile keeps its existing 150-entry, 20-minute limits within that byte budget. The [separate chat budget](../client/recent-chat.ts) allows up to 30 saved first pages for two minutes, at most 300 KiB each and 4 MiB combined. Live replies and older pages do not qualify.

These are estimates from serialized data. Active subscriptions, decoded objects, the framework's route cache and native windows contribute separately to total memory. A gap in the change stream or a vault change clears idle answers. No new persistent cache was added.

## Measured behavior

Local production builds on macOS, starting from QA revision `1ae2d638`. Times are milliseconds. Each row has its own start and end conditions.

| Scenario | Before | After | Measurement |
| --- | ---: | ---: | --- |
| Fresh Perry home | 3,246 | 718 | Median of three supervisor launches to ready with a new runner check-in |
| Restart of the same home | 3,161 | 530 | Same check after a clean stop |
| Open last chat from the dashboard root | 2,371 | 1,874 | Median of three Chrome loads with a key link, cache disabled and 150 ms added latency, until composer and transcript appeared |
| Open an existing chat directly | 2,199 | 1,852 | Same browser setup with a session cookie |
| Open a new chat from the root | 2,067 | 2,028 | Same setup until the composer appeared |
| Open the blank chat route directly | 1,598 | 1,637 | Same setup, little change |
| First visit to Settings → Devices | 325 | 315 | Five concurrent reads alongside the event stream |
| First dashboard navigation | 335 | 330 | Median across 16 destinations in Chrome at 150 ms added latency |
| Repeat dashboard navigation | 168 | 9 | Median across 16 destinations in Chrome at 150 ms added latency |
| Desktop dashboard with server starting | 1,594 | 1,091 | Electron fixture with server unavailable for 550 ms, from import |
| Pet with server starting | 2,656 | 224 | Same fixture, measured from server availability |
| Phone search with no matches | 881 | 133 | Expo web, median of three paired trials at 120 ms added latency, first request to empty state |

The route survey used direct router navigation, left each screen and returned, and measured the final DOM change before 400 ms of quiet with no skeleton. It excluded redirects and their shared Board destination. The first implementation took 476 ms to open Devices because the event stream left room for only five of six requests. The [device list](../convex/devices.ts) now reads phone relay state in the same transaction, preserving live updates with one fewer request. The final survey on QA revision `9f2802ff` plus this change verified that a relay change refreshed the list. All repeat visits improved and 13 finished within 16 ms. This survey measures route changes inside an open tab, separately from startup.

The website's initial compressed JavaScript fell from 311 kB to 208 kB with analytics disabled. When enabled, PostHog still loads separately.

## Verification and limits

- Use the [render census](../artifacts/render-census/README.md) with 220 messages, a 10,000-character reply, 12 chats and three laps. After garbage collection the three laps measured 26.5, 26.9 and 27.2 MB of heap. DOM nodes and listeners stayed at 6,639 and 1,264. The baseline ended at 27.6 MB. This short run cannot establish behavior over days.
- The [data checks](../artifacts/ux-data/README.md) cover cold backend requests, writes, conflicts and ten simultaneous clients. The [idle checks](../artifacts/live-queries-idle/README.md) exercise hidden tabs and stalled streams.
- For startup, use isolated temporary homes, settings and ports with the foreground supervisor. Check the health response, the matching non-revoked runner's check-in timestamp and the supervisor's ready state. Repeat with 5,000 files, both opening the Library immediately and letting indexing run in the background. Verify that a dashboard restart keeps its runner and that stopping during startup closes the port.
- The macOS measurements exclude installation, OS login, packaged updates and external model response times. Windows and Linux runtime timings and native iOS and Android device timings remain unverified. Both mobile platform exports passed.
