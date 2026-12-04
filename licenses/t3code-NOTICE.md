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
