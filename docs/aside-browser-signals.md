# Aside browser signals: installed-code audit

Inspected on 29 November 2026. Browser version: **1.0.1125.1**. The extension
manifest and embedded daemon configuration report **1.26.1124.1745**.

The installed-code sections below are a read-only static audit. They establish code
paths and schema defaults, not the owner's settings or requests made by this PC.
No user profiles, cookies, credentials, history, logs, account data, owner network
traffic or model calls were inspected. No installed files were changed. This
document paraphrases findings; it does not incorporate Aside's implementation
into Perry.

## What the code establishes

### Website requests and browser identity

- The browser harness uses Chromium/CDP beneath its Playwright-shaped API.
  `page.emulate()` supports viewport, device scale, mobile mode, touch and an
  optional User-Agent. It sends `Emulation.setUserAgentOverride` only when the
  requested/current emulation includes a User-Agent; removing emulation restores
  the override. `emulateMedia()` supports color scheme, reduced motion, forced
  colors and contrast. These are conditional emulation facilities, not evidence
  that every normal browsing request has its identity rewritten. [D1]
- A separate `browser.fetch()` path obtains URL-scoped cookies through
  `Network.getCookies` and a User-Agent through `Browser.getVersion`, supplies
  those headers unless the caller already supplied them, and calls the daemon's
  `fetch`. It first invokes the network-access hook. This is an authenticated
  HTTP convenience path outside page navigation; copying two headers does not
  establish identical TLS, HTTP/2, client hints, Origin or Fetch Metadata behavior
  to Chromium navigation. [D2]
- The inspected JavaScript does not establish a blanket removal of automation
  signals, client hints or tracking headers. Searches for literal CDP header
  override/interception commands and WebDriver property overrides are negative
  evidence only. Native code and dynamically constructed calls remain outside
  that conclusion.
- The extension exposes a getter/setter for Chromium's
  `privacy.websites.thirdPartyCookiesAllowed`. The code supports both allow and
  block; the owner's value and any effect on a particular site were not read.
  Cookie policy is separate from anti-detection behavior. [B2]

### Focus, visibility and background work

- Agent-tab creation calls `chrome.tabs.create` with `active:false` in the
  selected browser window, then groups the tab. It does not create a headless
  browser for this path. [B1]
- `FrameManager.setFocusEmulation()` applies Chromium's native
  `Emulation.setFocusEmulationEnabled` to its tracked sessions when not in
  observer mode. The input fallback checks `document.visibilityState` and
  `document.hasFocus()`. These are concrete focus/input mechanisms; they do not
  prove what a site's anti-bot script ultimately observes. [D3]
- Aside's engineering article describes additional native Blink changes for
  focus and fixed agent-tab viewport behavior. Those claims are not independently
  established by finding method names or source-path strings in a compiled DLL.

### Filtering a wait is not blocking a request

`NetworkTracker` observes CDP request/start/finish/failure events. Its readiness
selection excludes `WebSocket`, `EventSource`, `Ping`, `Prefetch` and
`CSPViolationReport`, and selects same-site unfinished requests using a simplified
domain calculation. Its disposal removes listeners. This logic prevents some
background traffic from holding a page-readiness wait; it does **not** cancel
those requests or prevent their transmission. The corresponding readiness
logic uses bounded network budgets and DOM probes. [D4]

There is separate, actual ad/tracker filtering support. The extension has a
private native adblock permission; its privacy screen calls native methods for
subscriptions, custom rules and enabled state. Onboarding completion attempts
to enable that engine and, if no subscriptions/custom rules exist, seed a set
including EasyList, EasyPrivacy and several uBlock ads/privacy/unbreak/cookie
notice lists. This is evidence of filtering capability and a setup path, not
proof that the engine is currently enabled or that it caused a site to accept
the browser. Native filter matching was not reconstructed. [A1–A3]

### What background observation keeps out

- The context-awareness schema defaults `enabled` to false. When enabled, the
  schema defaults typed-text capture and screen OCR to true and retention to
  14 days, with a 1–30 day range. The current settings were not inspected. [D5]
- `isCaptureAllowed()` checks enabled state, a pause deadline, the typed-text
  switch and app/domain `do_not_observe` rules. It rejects unresolved web domains
  and includes an exclusion for its Windows computer-use helper. These gates
  restrict capture/storage; they do not block the website's network access. [D5]
- The extension's tab-signal reporter excludes incognito/non-HTTP(S) tabs from
  ordinary URL reporting. An activation on an unobservable tab can send an empty
  URL marker. Normal reports include target ID, URL, activation/media kind,
  audible/dwell state, observation time and sequence to the local daemon's tRPC
  endpoint, whose production default is loopback port 21420. This local report
  should not be described as a direct cloud upload. [B3]
- Capture redaction uses field type, autocomplete and label rules, plus known
  secret-shaped values and payment-card candidates with Luhn validation. It
  explicitly covers password and telephone input types and password, one-time
  code and card autocomplete tokens. Context storage also scrubs authentication
  URL parameters and tracking parameters. These are protections in capture
  paths; they do not prove complete redaction of every model prompt, screenshot
  or arbitrary free text. [D6]

### Analytics and optional synchronization

The analytics schema and onboarding improvement checkbox default to enabled.
`AsidePostHog` guards capture, identification, alias and exception methods with
`analytics.enabled`, and its event `beforeSend` callback also checks that flag.
The profile-identification path includes email, plan, component/app versions,
timezone, locale, platform/architecture and OS/device information when
available. Its constructor supplies no custom PostHog host; the bundled SDK's
default host is `https://us.i.posthog.com`. These are source defaults and payload
capabilities, not observed traffic. [D7, A3]

One separate path deserves runtime verification: the wrapper's ten-minute flag
cache calls `evaluateFlags` with the analytics ID and account email without an
`analytics.enabled` check in that fetcher. `isAccountExperimentalEligible()` can
reach it. Consequently, the guarded event methods alone do not establish that
turning analytics off prevents every PostHog request. This audit did not exercise
the path or inspect the owner's choice. [D7]

Optional cloud cookie synchronization is also present. `isSyncEnabled()` requires
an active cloud account with a user ID and `experimental.sync`, whose schema
default is false. The sync code filters expired and opaque-partition cookies;
excludes loopback/API hosts and Google, YouTube and googleusercontent domains;
and uploads a changed snapshot to authenticated `PUT /drive/cookies` at the
Aside API base URL, default `https://api.aside.com`. The current cookie-envelope
function labels this payload `encryption:none`; its application-layer encrypted
branch is not implemented. HTTPS transport is a separate layer. The disable path
also attempts to delete the remote snapshot while authenticated. This is an
optional source capability, **not evidence that cookie synchronization is enabled
or has occurred on this machine**. [D8]

Bundled SDK domains, provider catalogs, PostHog release markers and native strings
by themselves are not an inventory of active outgoing connections.

## What remains unknown

The compiled browser has Aside-specific Chromium source-path references and
private APIs. Finding Chromium's `AutomationControlled` feature name in it does
not establish whether that feature is enabled, disabled or patched. Static
inspection did not reconstruct native code or establish its TLS behavior. The
controlled probe below covers selected HTTP headers and renderer traits, without
comparing a protected website in matched sessions or identifying a general
anti-bot bypass. The [public engineering article](https://aside.com/blog/how-we-built-the-sota-browser-agent-that-outperforms-fable)
claims native anti-detection modifications but does not disclose an exact patch.

## Useful choices for Perry

1. Keep normal browser identity and established, explicitly selected sessions.
   Report actual browser/source/profile state instead of assuming that a site
   failure means headless mode.
2. Borrow the readiness principle: observe relevant requests and document state
   with bounded waits and real teardown. Keep a clear distinction between
   ignoring a request for waiting and blocking the request itself.
3. Preserve foreground focus during agent work, identify owned tabs and retain
   explicit takeover/resume behavior.
4. Treat domain/app memory exclusions, capture redaction and retention as distinct
   data controls. A permission to execute a task is not a requirement to retain
   every observed page.
5. If telemetry is added or changed, verify that the intended setting covers
   event, exception, identity and feature-flag paths. Avoid silently adopting
   remote cookie synchronization as part of a browser-compatibility change.

No fingerprint spoofing, CAPTCHA bypass or browser-policy changes follow from
these findings.

## Reproducible source references

All paths below are relative to
`C:/Program Files/Aside/Application/1.0.1125.1/`. Decimal byte offsets identify the
first matching symbol in the hashed file; the daemon contains repeated bundles.
Offsets are lookup aids for this version, not native source line numbers.

| Reference | Installed file and searchable symbols (first byte offsets) |
| --- | --- |
| D1 | `AsideDaemon/win-x64/aside-daemon.exe`: `async emulate(dn)` (103452673), adjacent `emulateMedia` |
| D2 | Same EXE: `async fetch(dn,Xn={})` (103483693), `async getCookiesForUrl` (103484035) |
| D3 | Same EXE: `setFocusEmulation(dn)` (103303460), `shouldUseDomInputFallback` (103317946) |
| D4 | Same EXE: `REQUEST_SKIP_TYPES=` (103335976), `NetworkTracker=class` (103336388) |
| D5 | Same EXE: `isCaptureAllowed` (107414955), adjacent settings symbols `contextAwarenessSettingsObjectSchema` |
| D6 | Same EXE: `redactForCapture(dn,Xn)` (106816131), `recordContextAwarenessEvent` (108819500), `scrubAuthParams`, `stripTrackingParams` |
| D7 | Same EXE: `AsidePostHog` class implementation (101901351), `updateAnalyticsUserProfile` (112609215), `isAccountExperimentalEligible` (101900530), `analyticsSettingsSchema` |
| D8 | Same EXE: `isSyncEnabled` (106777339), `encodeCookies` (106764428), `toCookieParam` (106770359), `syncCookies` (106770768), `putRemoteCookies` (106757676) |
| B1 | `AsideAgentManager/background.js`: `Aside.createAgentTab` handler (313814) |
| B2 | Same JS: `Aside.setThirdPartyCookies` handler (314779) |
| B3 | Same JS: `async function Dr(` (386696), `var Qg =` daemon base (222975) |
| A1 | `AsideAgentManager/assets/privacy-G3qvFfd0.js`: native adblock state/subscription/custom-rule methods |
| A2 | `AsideAgentManager/assets/recommended-filters-g93TYTih.js`: filter-name list (555), enable/seed helper (1585) |
| A3 | `AsideAgentManager/assets/done-CnN12W24.js`: onboarding analytics default (3267) and adblock setup call |

Native source-path evidence in `Aside.dll` includes
`components/aside_adblock/content/browser/aside_adblock_service.cc`, its renderer
observer, and native agent-tab view/button files. The extension manifest grants
the private adblock and browser integration permissions. These identify built
components; they do not reveal their complete behavior.

### SHA-256 file identity

| File | SHA-256 |
| --- | --- |
| `Aside.dll` | `923d3e6231fda43750b4b1fdee1c735b6f38f1f89043b6915e50881ec9e18a1e` |
| `AsideDaemon/win-x64/aside-daemon.exe` | `c411dac1408b459aaaddc3e29f476fcbfb24e680a55442ec0f7ad1b7780b79c3` |
| `AsideAgentManager/manifest.json` | `74d92cc3efdb12f5915a664618934ab6ce3143f3f323e62d5963819ecda59093` |
| `AsideAgentManager/background.js` | `14dfbcc3cf05e418534c8788759ee40376157a3cae487f2ad6e00d082268420e` |
| `AsideAgentManager/assets/privacy-G3qvFfd0.js` | `720a81518476858a0323c841a17585696c6d16828c6e2cf28073e1302a8a4578` |
| `AsideAgentManager/assets/recommended-filters-g93TYTih.js` | `1054af7dc45ed416ab56e7d8b9fec21db37580352df2464ef76981d0b67dc55b` |
| `AsideAgentManager/assets/done-CnN12W24.js` | `44f99488c9363b2cfc2677d4c75513518399ef8f12918d97bcc5e1b8f368f2ad` |

## Controlled website-visible signal probe

A separate local HTTP fixture measured a regular Aside user tab and actual
Perry-managed Chrome in headed and headless modes. The fixture recorded a strict
header whitelist plus standard JavaScript traits. It did not collect Cookie or
Authorization headers, account content, history, canvas or saved passwords. The
Aside probe tab was closed and its original tab restored. Both disposable Perry
profiles were removed, and the loopback collector was stopped.

The recorded headers are from the page's same-origin report fetch, not the
initial document navigation or a cross-site request. They establish those
observable header values without measuring every navigation/transport signal.

| Observed trait | Aside user tab | Perry headed | Perry headless |
| --- | --- | --- | --- |
| User-Agent product | Chrome/158 | Chrome/158 | HeadlessChrome/158 |
| navigator.webdriver | false | false | false |
| Client Hint browser brands | Chromium + GREASE | Google Chrome + Chromium + GREASE | Google Chrome + Chromium + GREASE |
| Languages | en-GB, en-US, en | en-GB, en-US, en | en-GB, en-US, en |
| Initial inner viewport | 1118 × 806 | 1266 × 806 | 1280 × 900 |
| Device pixel ratio | 1.5 | 1.5 | 1 |

These are measurements from one machine and sample per mode, not a bot-detection
score. The Aside agent was not run: its panel still requested a subscription
connection. The probe does not establish its fixed agent viewport, behavior under
agent control, TLS/HTTP2 signature, or success on app.instinct.com. A first-script
Perry sample reported outerWidth/outerHeight zero; four subsequent post-load native
window samples reported normal 1280 × 900 bounds and matching outer dimensions.
Startup timing and foreground selection therefore confound a naive fingerprint
comparison. No property spoofing was added in response.

The browser headers and renderer traits give no evidence that simply hiding
WebDriver would explain the difference: all three modes already returned false.
Headless mode does expose a different User-Agent here. Session history, native
browser changes and website policy need separate controlled verification.

Evidence retained outside the repository: aside-normal.json, perry-headed.json,
perry-headless.json, comparison.json and perry-window-lifecycle.json in the task's
aside-signals-20261129 artifact bundle. The collector ran on a distinct loopback
host and retained no owner-session traffic.
