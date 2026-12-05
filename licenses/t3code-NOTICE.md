The chat work-log primitives and provider logo paths are adapted from
[T3 Code](https://github.com/pingdotgg/t3code), Copyright (c) 2026 T3 Tools Inc.,
under the included [MIT license](t3code-LICENSE).

Sources: `apps/web/src/components/chat/WorkLog.tsx`,
`apps/web/src/components/chat/TimelineWorkGroupRows.tsx`,
`apps/web/src/components/Icons.tsx`, and the Grok, Cursor and OpenCode provider
client icons in `packages/provider-*/src/client.ts`.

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
unchanged, `ListToggleRow` passes `leading` and `meta` on, and `Menu` takes touch
start on the menu view, so a trigger that doesn't forward it still works. Perry's stand-ins for T3
modules it does not ship say so at the top of each file, and the theme colours
are recoloured to Perry's teal.
