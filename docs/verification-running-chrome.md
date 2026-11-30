# Running Chrome connection verification

## Failure inventory before implementation

- Remote or contact-chat requests must not connect the host's personal browser.
- A missing, stale, refused or unsupported native bridge must return a useful error.
- Connecting while another browser or connection attempt exists must not replace it.
- Connection creates only a new inactive tab, starts paused and private, and must
  not expose, attach to, close, resize or navigate unrelated owner tabs.
- Popup ownership follows an owned opener; unrelated popups remain excluded.
- Target destruction and session detach remove stale tab/session references.
- Disconnect during input or streaming invalidates the old identity and releases
  capture, focus emulation, bindings, interception and attached sessions.
- Disconnect leaves Chrome, its tabs, their original viewport and downloaded files alive.
- A viewer ending must not remove focus from an active agent; an agent ending
  must not remove focus from its viewer. The final release disables emulation.
- Destroying a connected page with cross-process frames must dispose its frame
  sessions while unrelated owned pages keep their shared root connection.
- Existing Chrome downloads continue to use Chrome's normal Downloads behavior;
  Perry must not redirect browser-wide downloads or label them as saved to Files.
- Reconnecting gets a new identity and starts paused. Closing/reopening tabs repeatedly
  does not retain old targets or flattened sessions.
- Full Access reuses the existing automatic browser-session approval; Ask mode still
  follows the existing approval flow and takeover cancellation.
- The dashboard clearly distinguishes running Chrome from Perry's saved profiles,
  explains local bridge setup and the native-download behavior, and recovers on error.

## Replay scope

Use a disposable Chrome user-data directory and a separate disposable `PERRY_HOME`.
Set `PERRY_CHROME_USER_DATA_DIR` only to that fixture directory. Start real installed
Chrome with a loopback debugging endpoint and a local synthetic page. Leave a
synthetic unrelated owner tab open while connecting through `controlBrowser`.
Record target ownership, session counts, viewport, active-tab visibility, disconnect
and reconnect behavior, and native download destination. Never use the real owner
profile or alter its native bridge/security settings.

## Result (29 November 2026)

The isolated replay passed 22 checks on installed Chrome 158.0.8127.88 on Windows.
It covered the local-only gate, paused/private connection, inactive owned tab,
source diagnostics, unchanged unrelated viewport and foreground tab, real
screencast/agent focus holds ending in both orders, native background clicks,
owned popup inclusion and closure, unrelated-tab exclusion, native Downloads,
cross-process iframe observation and disposal, cancellation when one owned page
closes while the shared root stays connected, complete session/binding/focus
cleanup, preserved owner Chrome/tabs/geometry, and fresh paused reconnect.

The report and synthetic screenshot are in the task's external artifact folder:
`perry-running-chrome-20261129/confirmed`. Its disposable profile was removed.
No model calls, real accounts, native owner profile access or real browser-consent
interaction were used. Existing `native.ts` remains the separate manual native
Chrome-consent journey. The new disposable lifecycle harness was removed after
verification, as required by the project rules.

The baseline failed at the deliberately disabled connection route. The experiment
also found two independent interaction issues: background native mouse clicks
needed both temporary focus emulation and the pressed-button state; and native
visibility events could invalidate an explicit owner tab selection while it was
being prepared. The fixed replay verifies both behaviors through real Chrome.

Chrome owns downloads in this mode. Perry does not change browser-wide download
behavior and does not register these downloads in its Files library. This is shown
in the connection setup and in the connected browser banner.

An earlier failed fixture at `W:/motionclip-storage-513/temp/perry-running-chrome-6kND5Z`
could not be cleaned up: automatic approval review rejected the verified-path
recursive deletion with “blocked by policy.” It contains only disposable synthetic
browser data. No alternate deletion mechanism was attempted after that rejection.
