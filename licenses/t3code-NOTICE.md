The chat work-log primitives and provider logo paths are adapted from
[T3 Code](https://github.com/pingdotgg/t3code), Copyright (c) 2026 T3 Tools Inc.,
under the included [MIT license](t3code-LICENSE).

Sources: `apps/web/src/components/chat/WorkLog.tsx`,
`apps/web/src/components/chat/TimelineWorkGroupRows.tsx`,
`apps/web/src/components/Icons.tsx`, and the Grok, Cursor, OpenCode, fx, Muse
Code and Pi provider client icons in `packages/provider-*/src/client.ts`.

Perry supplies its existing activity data, styling tokens, tool details and
provider identities. Provider names and marks identify their respective products.

The engines for T3 Code's other providers (`runner/engines/cli-acp.ts` and the
fx, Kiro, Muse Code, Pi, GitHub Copilot, Factory Droid, Kimi Code, Devin, Gemini
CLI and Cursor engines beside it) follow how T3 Code drives each CLI: launch
arguments, status and model commands, modes, thinking levels, steering and sign-in
(`packages/provider-{fx,kiro,muse,pi,cursor,acp-registry}`), and Claude's per-model
default thinking levels (`apps/server/src/provider/model-manifest.json`). The
Kiro and Devin marks are from `apps/web/src/components/Icons.tsx`.

## Phone app

The phone app's UI kit in `mobile/src/t3/` is copied from T3 Code's
`apps/mobile/src` (commit f12f15315505db23a5d1404c69f36075a6820aa6) under the same
MIT license, along with `mobile/global.css`, its theme variables and the
`@react-native-menu/menu` 2.0.0 patch in `mobile/patches/` (from T3 Code's
`patches/`). `@react-native-menu/menu` is itself MIT licensed. Each copied source file names
its source on its first line (the patch, which pnpm reads as is, is named here
instead). Perry's edits to them are the translation import (`lib/gt`), a header
role on `EmptyState`'s title, a `font-t3-semibold` utility T3's Toast uses but its
sheet lacks, Inter Tight, Perry's typeface, in place of T3's fonts in
`global.css`, and three fixes: `GlassSurface` passes an object tint colour on
unchanged, `ListToggleRow` passes `leading` and `meta` on, `Menu` takes touch
start on the menu view, so a trigger that doesn't forward it still works, and
`SearchField`'s text keeps no line height of its own, which set it low on iOS; `Toast` takes `opaque`, a
card-coloured fill under its glass for a toast over a list. Perry's stand-ins for T3
modules it does not ship say so at the top of each file, and the theme colours
are recoloured to Perry's teal, with the dark theme's user bubble a little lighter.

The chat screen is built from T3 Code's thread screen. As is: the user-message fold
(`features/threads/CollapsibleUserMessageBody.tsx`), the work-log layout and shimmer
steps, the feed's end-follow settings (`threadFeedEndFollow.ts`), the read-only bar,
`components/ComposerToolbar.tsx` and `lib/useUniwindTheme.ts`.
Adapted, each naming Perry's edits on its second line: `ThreadFeed.tsx` (the rows,
taking Perry's messages as plain props), `thread-work-log.tsx` (the chevron, the
shimmering label and the thinking row, without T3's tool and provider icons, and
without the shimmer on the web, which has no mask, and its animated value made
in place of `useAnimatedValue`, which the web lacks), `floating-working-control.tsx`
(the working status and Jump to latest only), `CopyTextButton.tsx`, `lib/appState.ts`
(a stale reduce-motion seed is dropped),
`components/ComposerSurface.tsx`, `components/ComposerAttachmentStrip.tsx` (Perry's
photos, files and voice notes), `native/EnrichedMarkdownText.tsx` (no file embeds,
model references, link chips, Mermaid or highlighted code blocks; darker light-theme
code colours; a `streaming` prop), and subsets of `native/SelectableMarkdownText.types.ts` and `lib/layout.ts`.
The appearance stand-in gains the font families the markdown asks for, and the
theme stand-in T3's colour-contrast helpers as written. The list's behaviour (its
keyboard handling, landing at the newest, end following and Jump to latest) follows
T3's `ThreadDetailScreen.tsx` in Perry's own `mobile/src/chats/feed.tsx` and
`mobile/src/app/(paired)/chat/[id].tsx`, and the `@legendapp/list` 3.9.0 patch in
`mobile/patches/` is T3 Code's, as is.

What a reply waits on docks in its chat as T3 Code's thread screen docks a pending approval and question. As is:
`features/threads/pendingUserInputLayout.ts` and `features/threads/ComposerErrorNotice.tsx`. Adapted, each naming
Perry's edits at its top: `features/threads/PendingApprovalCard.tsx` (Perry's approval in the Board's words: who
wants to do what, the command, folder, paths, details, reviewer or change to Brain, when it is declined unanswered,
allow once, always allow where a rule can be saved, decline, and how many more wait; without the provider-process,
push-hooks and full-access notes; only its details scroll, so the buttons always show, with the command on a grouped
surface, Always allow outlined, and a rule's folder said as "this folder") and `features/threads/PendingUserInputCard.tsx` (Perry's questions and a task's,
in Perry's words, read through the Board's logic; plain text for the question, no Dismiss, a failed answer said in
the card, a focused answer box scrolled whole into view, and in a browser the card takes its room as on Android), with its answer box lifted from
`features/threads/QuestionAttachments.tsx` without attachments, which Perry's questions don't carry.
`floating-working-control.tsx` keeps T3's lift over a rising question card. How the cards dock above the composer
(their fade in and out, the question's collapse and keyboard-aware height, the list's room for them, a question in
the composer's place) follows T3's `ThreadDetailScreen.tsx` in Perry's own `mobile/src/chats/dock.tsx` and
`mobile/src/app/(paired)/chat/[id].tsx`. Where T3's composer declines a waiting approval and redirects the agent,
Perry's chat keeps the composer as a steer while an approval waits, as its dashboard does.

The Chats tab is built from T3 Code's home list. As is: `features/threads/threadListAnimations.ts`,
`features/home/swipe-row-activation.ts`, `features/home/thread-dismissal.ts`,
`features/home/FabScrollContext.ts`, `features/home/fab-scroll.ts` and
`components/ui/FloatingActionButton.tsx` and `.types.ts`. Adapted, each naming Perry's
edits on its second line: `components/ui/FloatingActionButton.android.tsx` (a collapsed extended button's
icon centred), `features/home/HomeScreen.tsx` (the list, its swipe coordination and the
Android button's scroll, with Perry's rows, header, footer and empty state in place of T3's threads,
shelves, projects, environments, filters and launch splash, room for the Android button only while it
shows, the list's size and its rows' heights estimated so a cold start paints its rows at once, the open
row known by its chat, a list left at its top kept there, and
without the row activation and the trackpad gesture on the web), `features/threads/thread-list-v2-items.tsx` (the row, its status, the
section divider as the Settled link, with plain props, Perry's states and words in T3's order (Approval,
Question, Working, Failed, Not sent, New reply), Working's time ticking each second, in what VoiceOver says too, a working chat at full emphasis, what an approval
wants and the last message on the line under the title, the time on the title's line without one, a
spinner for a chat that is working, a semibold title for an unseen reply, a chat's kind on the line under the title, no
long-press menu, snooze, pin or archive, and the swipe's action on the row for VoiceOver and TalkBack),
`features/home/thread-swipe-actions.tsx` (a full swipe read when the stock gesture handler's swipeable
opens on release, in place of T3's patched release hook and native vertical-pan refusal; no app-wide
scrolling flag; the click that ends a drag swallowed on the web, that click only; a dismissal's slide cut
short still ending, so its action runs; a recycled row telling the list it shows another chat; a light
haptic as a full swipe arms, not set off by the dismissal's slide), `features/home/ThreadUndoNotice.tsx`
(Perry's settle state and words in T3's toast, with refusals and a chat brought back, no machine load
pill, opaque over the rows, and above an iPhone's tab bar), `features/threads/use-visible-second-clock.ts` (the shared second
tick inlined, no sidebar, Perry's clock), `features/home/home-empty-state.ts` (Perry's states and words, offline never a spinner, no chats naming the
button that starts one),
`features/home/AndroidHomeFab.tsx`, `.android.tsx` and `.shared.tsx` (T3's extended floating button with
the caller's label, collapsing on scroll as T3's `ScrollComposeButton` does, under the system's tab bar),
`features/threads/thread-search-match.tsx` (Perry's snippet with the searched words lit up, case aside,
up to two lines, without who wrote it, the longest word first) and a subset of `features/threads/thread-list-v2-row-appearance.ts`.
The route that feeds them,
`mobile/src/app/(paired)/(tabs)/(chats)/index.tsx`, follows T3's `HomeRouteScreen.tsx`.

The Chats home's header and the tab bar follow T3 Code's phone home. The row's line under the title is T3's metadata
line (a small icon, then `text-xs` tertiary text), and its run status takes the time's place, as T3's does.
Adapted, each naming Perry's edits at its top: `components/CompactBrandTitle.tsx` (Perry's app icon and name in
place of T3's wordmark, "Code" and stage badge, put in the header's leading item, since Perry's
react-native-screens lacks the editor navigation-item style T3's fork has), `features/home/WorkspaceConnectionTitle.tsx`
(Perry's status in the brand's place, given as a prop), `native/glass-header-options.ts` (Expo Router's options
type, without the navigation-item style) with `native/scrollEdgeEffects.ts` as is, and
`features/layout/workspace/WorkspaceTabDock.ios.tsx` and `WorkspaceTabDock.tsx` (Perry's tabs, badges and New chat as
props; the phone's floating placement only). The dock's native view is T3's, in a local Expo module,
`mobile/modules/t3-native-controls/` (from T3's `apps/mobile/modules/t3-native-controls/`): `T3SidebarTabBarView.swift`
(Perry's tabs as items with SF Symbols and badges, compose's label and disabled state, and the bar's height given
to the tab bar controller beside it as bottom safe area, since Perry hides the system tab bar for it),
`T3NativeControlsModule.swift` (only that view) and `T3NativeControls.podspec`, each naming Perry's edits at its top.
Search behind a round magnifier follows T3's `WorkspaceToolbar.tsx`: on an iPhone, Expo Router's native search bar in
T3's integrated-button placement, and its header items as Expo Router's native toolbar.

The Board tab copies no further T3 files. It asks a task's question and a change to Brain in a sheet with the same
`PendingUserInputCard` and `PendingApprovalCard` (`mobile/src/app/(paired)/ask/[id].tsx`), presented as a form sheet
with detents and a grabber, and on Android as a modal, as T3 Code's route options present its sheets. Its lanes,
words and what each item offers follow Perry's desktop Board (`components/dashboard/screens/board*.tsx`), in Perry's
own `mobile/src/board/`.

The To-dos tab copies no further T3 files. Its rows' swipe (`mobile/src/todos/swipe.tsx`) lifts pieces of T3 Code's
`features/home/thread-swipe-actions.tsx`, naming Perry's edits at its top: an action on each side (Tomorrow and
Delete), T3's spring, full-swipe mark, stretching action circle and light haptic as the full swipe arms, and the web's
click after a drag swallowed. Its Undo notice uses T3's `Toast`, placed above the tab bar as PR4's port of
`ThreadUndoNotice.tsx` places it, and its sheet (`mobile/src/app/(paired)/todo/[id].tsx`) T3's `ListSection`,
`ListRowLayout`, `ListActionRow`, `RowPressable` and `RadioIndicator`, presented as the Board's sheet is.
`components/ui/AppSymbol.android.tsx` gains three symbols for it (flame, repeat, sparkles). Its words, sections and
calls follow Perry's desktop to-dos (`components/todos/todos.tsx`, `components/pet/pet.tsx`).

The Library tab ports T3 Code's segmented control: `components/ui/SegmentedControl.shared.tsx` and
`SegmentedControl.types.ts` with `disabled` added, and `segmentedControlColors.ts` with the theme id a plain string (Perry has one
theme). `SegmentedControl.tsx` and `SegmentedControl.ios.tsx` name Perry's edits at their top: T3's own native control
isn't in Perry's build, so Android and the web show T3's flat control, and an iPhone SwiftUI's segmented picker
(`@expo/ui`). The theme stand-in gains T3's
`themeColorContrastRatio` as written. Its views use T3's `EmptyState` and `Menu` with no further edits, and
`Button`, `Chip` and `SearchField` with Perry's edits named at their top (an
outline tone, the control fill and border, which show in the dark, and no line
height on the typed search); its words, filters, groups and what a file and a meeting offer follow Perry's desktop Library and
Meetings (`components/dashboard/screens/library.tsx`, `meetings.tsx`), in Perry's own `mobile/src/library/`.

Settings, opened from a gear on the Chats tab, is laid out as T3 Code's settings screens are. Adapted, each naming
Perry's edits at its top: `features/settings/components/SettingsRow.tsx` (a row opens an Expo Router address or runs
its action, with no split-view sidebar), Perry's `mobile/src/app/(paired)/settings/index.tsx` from
`features/settings/SettingsRouteScreen.tsx` (Perry's own rows in T3's grouped list, without its search, sidebar or
environment filter) and `mobile/src/app/(paired)/settings/about.tsx` from `features/settings/SettingsAboutRouteScreen.tsx`
(the app's and Perry's versions and Perry's build, without the update check, licenses or diagnostics). Its pages use
T3's `ListSection`, `ListRowLayout`, `ListToggleRow` and `ListActionRow`; `ListRow.tsx` and `ListActionRow.tsx` take a
test id, named at their top. Pause reuses the Board's sheet, and its words, the On your computer list and the
Notifications, Chats and Connection pages follow Perry's desktop and its earlier phone Settings.

The Board, To-dos, Library, Settings and Pair screens, and the pages and sheets that open from them, are drawn as
T3 Code's are. The Chats home's `native/glass-header-options.ts` and `native/scrollEdgeEffects.ts`, above, with
`mobile/src/ui/header.tsx`, give those pages T3's clear bar, the tabs their name large at the top left. Adapted, each
naming Perry's edits at its top: `components/ui/SheetHeader.tsx` (the
inline header only, without actions, menus or the dismiss guard), the to-do's and the Board's sheets' top; and
`PairingScanCard` and `PairingInputRow` from `features/connection/ConnectionsNewRouteScreen.tsx` as
`mobile/src/t3/features/connection/PairingScanCard.tsx` (no FrostedCutout, Perry's words, "Pairing…" while a scanned
code pairs), which the Pair screen lays out as T3's new-connection screen. `mobile/global.css` loads Inter Tight bold
for T3's bold titles. The rows, sections, composer-style inputs, buttons and empty states on those screens are T3's
`ListSection`, `ListRowLayout`, `ListActionRow`, `RowPressable`, `RadioIndicator`, `EmptyState` and
`AppActivityIndicator` with no further edits, and `Button` (a disabled outline button stays outlined) and `Notice`
(`announce`, so a notice on a screen behind another isn't read out), each naming Perry's edits at its top;
`components/ui/AppSymbol.web.tsx` draws Android's Tabler icons in a browser, which has no SF Symbols.
`mobile/src/ui/index.tsx` keeps the names the screens use as thin wrappers over them.
