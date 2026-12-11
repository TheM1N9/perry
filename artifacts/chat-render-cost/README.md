# Chat render cost

A streamed reply rebuilt its code blocks and tables from scratch on every tick. The Markdown renderer's `components` map was created anew on each render, so React treated each block as a new element type and remounted it. The code highlighting restarted from plain text each time. This branch:
- moves the map and the plugin list to module scope, reading skills and note links from context;
- keeps a bounded cache of parsed finished replies;
- highlights synchronously once a language is loaded, with a bounded token cache;
- lets long timelines skip drawing offscreen rows (`content-visibility`);
- stops a chat's details waiting for `getChat` when the chat list already has the chat.

The changes are copied from pingdotgg/t3code#9677, #27480, #33794, #11198, #23178, #42582, #11169 and #20860.

`run.ts`, removed after verification, starts a production build with a fake ACP engine. It streams a 20,000-character reply with code blocks and tables, switches between two long chats, and streams at the end of a 600-row chat, all in headless Chrome. To run it again, restore it with `git show <this PR's first commit>:artifacts/chat-render-cost/run.ts`, then run `pnpm build && bun artifacts/chat-render-cost/run.ts <outDir> <label>`.

| Streaming 36 code blocks and 36 tables | main | branch |
|---|---:|---:|
| Code-block mounts | 107 | 36 (once each) |
| Times a code block showed plain | 100 | 0 |
| Table mounts | 84 | 36 |

| Switching between two 50-row chats | main | branch |
|---|---:|---:|
| Time to show | 84–101 ms | 65–78 ms |
| Main-thread task time | 119–133 ms | 89–95 ms |
| Script time | 65–79 ms | 48–51 ms |

On the branch, a chat opened again shows highlighted code at once (`plainInView` 0), and streaming at the end of a 600-row chat keeps following with no blank rows. Neither run had uncaught page errors. Full results: `main.json` and `branch.json`.
