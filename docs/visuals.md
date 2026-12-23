# Visuals in replies (SayShape)

A fenced `sayshape` block in a reply is drawn as a chart, key figures, a table with filters or a calculator.
The language and engine are [SayShape](https://github.com/premmannava/sayshape) (MIT, no dependencies), pinned in `package.json`.

| Where | What is shown | Code |
|---|---|---|
| Dashboard, pet | The engine on a canvas, live as the reply streams, in Perry's colours | `components/dashboard/chat/visual.tsx`, `visual-canvas.tsx` |
| Phone app | Perry's picture of it (`/api/media/visual`); a tap opens it full screen | `server/visual.ts`, `mobile/src/media/` |
| Telegram, WhatsApp, notifications | Its title and where to see it | `lib/visual.ts`, `withoutVisuals` |

**What the model is told.** The standing instructions (`convex/assistant.ts`) carry the report and one calculator, which
cover most answers. `visual_guide` returns the rest for the elements it names, from the engine's own definitions, so an
upgrade can't leave it out of date. The whole guide is about 6,000 tokens and is never sent by default.

**Safety.** A block is data: it has no way to run code, call a tool or send anything. `emit:` actions are not listened to.
Pictures from other sites are not loaded. Links open in a new tab when clicked, as Markdown's do. The picture route
reads nothing of the owner's: the spec is in the address, and only a key Perry knows gets an answer.

**Cost.** The engine is a chunk of its own (240 KB gzipped), loaded with the first visual. A canvas is a few megabytes,
so one scrolled more than a screen away is let go, keeping its height and values. On the server the engine and
`@napi-rs/canvas` load with the first picture or guide (about 20 MB); a picture takes about 50 ms.

**Limits.** Values set in a visual last while the chat is open, not across a reload. The phone's picture can't be
adjusted, and a block over about 9,000 characters is only named there. An ordinary block that can't be drawn shows as code.

Use [interactive answers](interactive-answers.md) for questions and for calculators, tables and charts that need
saved inputs or server-verified source receipts. Reserve custom code for explainers that neither format supports.
