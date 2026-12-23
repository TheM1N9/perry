# The chat panel opens on the browser when Perry starts using it

When a running reply first calls Perry's browser tool, the chat panel shows its Browser tab (#769). `getChatRuns` marks a run whose `toolCalls` include `browser`, and `components/dashboard/chat/panel/chat-panel.tsx` reveals the tab once per reply. It never takes focus from the composer, and only where the panel docks beside the chat.

This replay starts a disposable Perry from the production build: a server on a spare port with its own `PERRY_HOME`, and the real runner with the fake Grok agent (`artifacts/engine-acp/fake-agent.ts`). The agent's `BROWSE <url>` step calls Perry's browser tool for real, through the MCP server it is given, then stays quiet for 12 s, so the reply is still running. The dashboard runs in headless Chrome at 1600×900, 1000×800 and a phone's 390×844. Every failure case in `failure-cases.md` is a check.

```sh
pnpm build
bun artifacts/panel-auto-open/run.ts <outDir>
```

It needs Bun and a Chrome, Edge or Chromium (`PERRY_E2E_BROWSER` for the dashboard's, `PERRY_BROWSER_PATH` for Perry's own). It visits `example.com`, `example.org` and `example.net` with Perry's browser. It writes `result.json`, plus screenshots of the panel as it opens (`opened-docked.png`), once it is live (`live-docked.png`), and on a phone (`phone.png`).
