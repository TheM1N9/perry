/**
 * The tray's and the notifications' view of Perry, kept current the way the
 * dashboard's is (client/backend.ts): one event stream naming the tables each
 * change wrote, then the queries that read them run again. No polling. Plain
 * JavaScript of its own, as a paired computer has only the pet's folder.
 */

import { call, reachable } from "./server.js";

/** How often a paired app says it is still here. */
const CHECK_IN_MS = 5 * 60_000;

/** Bursts of changes (a reply streaming) become one refetch. */
const SETTLE_MS = 400;
/** The server sends a keep-alive every 15 seconds; silent this long, the stream is dead (a network that changed). */
const STALL_MS = 45_000;
const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000];

const WATCHED = {
  approvals: "approvals:pending",
  approvalCount: "approvals:pendingCount",
  inbox: "dashboard:getInbox",
  questionCount: "questions:pendingCount",
  chats: "dashboard:listChats",
  pause: "pause:status",
};

/**
 * `onData(snapshot)` after each refetch; `onStatus(status)` with "connected",
 * "down" or "other" (another Perry at a paired address); `onRefused()` when
 * the server no longer takes the key. `close()` ends everything.
 */
export function watchPerry({ fetch, connection, onData, onStatus, onRefused, onError }) {
  const lifetime = new AbortController();
  const results = new Map();
  let status = null;
  let timer = null;
  let running = false;
  /** Names of the queries still to run again. */
  const due = new Set();
  let closed = false;
  /** When this paired app last told Perry it is here (devices:checkIn), for Settings → Devices. */
  let checkedInAt = 0;

  const say = (next) => {
    if (closed || next === status) return;
    status = next;
    onStatus(next);
  };

  const refused = (error) => {
    if (closed || error?.status !== 401) return false;
    onRefused();
    return true;
  };

  const schedule = (ms = SETTLE_MS) => {
    if (closed || timer || running) return;
    timer = setTimeout(() => { timer = null; void refresh(); }, ms);
  };

  const invalidate = (tables) => {
    for (const name of Object.keys(WATCHED)) {
      const reads = results.get(name)?.reads;
      if (!tables || !reads || reads.some((table) => tables.includes(table))) due.add(name);
    }
    // Removing this device writes only the device tables, which no query here reads: one is asked again, to hear the 401.
    if (connection.mode === "paired" && tables?.includes("petDevices")) due.add("pause");
    if (due.size) schedule();
  };

  const ask = async (path, args) => (await call(fetch, connection, path, args, lifetime.signal));

  async function refresh() {
    if (closed || running) return;
    running = true;
    const names = [...due];
    due.clear();
    let wait = SETTLE_MS;
    try {
      for (const name of names) results.set(name, await ask(WATCHED[name]));
      // The server writes it at most every few minutes; asking with the rest keeps the last-seen time true while open.
      if (connection.mode === "paired" && Date.now() - checkedInAt >= CHECK_IN_MS) {
        checkedInAt = Date.now();
        await ask("devices:checkIn", { platform: process.platform });
      }
      if (closed) return;
      const value = (name) => results.get(name)?.value;
      // Which chats are asking something: only looked for while something is.
      let chatQuestions = value("questionCount") === 0 ? [] : undefined;
      if (value("questionCount") > 0) {
        chatQuestions = [];
        for (const chat of (value("chats") ?? []).filter((chat) => chat.status === "running" || chat.status === "needs-approval").slice(0, 10)) {
          const { value: rows } = await ask("questions:pending", { conversationId: chat.id });
          for (const row of rows) chatQuestions.push({ id: row._id, chatId: chat.id, chat: chat.title, text: row.questions?.[0]?.question ?? "" });
        }
      }
      if (closed) return;
      onData({
        approvals: value("approvals"),
        approvalCount: value("approvalCount"),
        inbox: value("inbox"),
        questionCount: value("questionCount"),
        chatQuestions,
        chats: value("chats"),
        paused: value("pause") ? Boolean(value("pause").paused) : undefined,
      });
    } catch (error) {
      if (closed || refused(error)) return;
      for (const name of names) due.add(name);
      // Busy: when it says. Unreachable: the stream's reconnect asks for everything again.
      if (error?.status === 429) wait = (error.retryAfter ?? 5) * 1000;
      else {
        due.clear();
        if (error?.status) onError("Could not read from Perry", error);
      }
    } finally {
      running = false;
      if (due.size) schedule(wait);
    }
  }

  const pause = (ms) => new Promise((resolve) => {
    const done = () => { clearTimeout(wait); lifetime.signal.removeEventListener("abort", done); resolve(); };
    const wait = setTimeout(done, ms);
    lifetime.signal.addEventListener("abort", done, { once: true });
    if (lifetime.signal.aborted) done();
  });

  async function listen() {
    let failures = 0;
    while (!closed) {
      const attempt = new AbortController();
      let stall = null;
      const alive = () => { clearTimeout(stall); stall = setTimeout(() => attempt.abort(), STALL_MS); };
      try {
        const state = await reachable(fetch, connection, lifetime.signal);
        if (state === "ok") {
          alive();
          const response = await fetch(`${connection.base}/api/backend/events`, {
            headers: { accept: "text/event-stream", authorization: `Bearer ${connection.key}` },
            signal: AbortSignal.any([lifetime.signal, attempt.signal]),
            redirect: "error",
          });
          if (!response.ok || !response.body) {
            await response.body?.cancel();
            const error = new Error(`events: ${response.status}`);
            error.status = response.status;
            throw error;
          }
          failures = 0;
          say("connected");
          // What changed while not listening is unknown, so everything is read again.
          invalidate(null);
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = "";
          try {
            for (;;) {
              const { value, done } = await reader.read();
              if (done) break;
              alive();
              buffer += decoder.decode(value, { stream: true });
              let end;
              while ((end = buffer.indexOf("\n\n")) >= 0) {
                const data = buffer.slice(0, end).split("\n").filter((line) => line.startsWith("data:")).map((line) => line.slice(5).trim()).join("");
                buffer = buffer.slice(end + 2);
                if (!data) continue;
                let tables = null;
                try { tables = JSON.parse(data).tables; } catch { /* Not a change notice this app knows: everything is read again. */ }
                invalidate(Array.isArray(tables) ? tables : null);
              }
            }
          } finally {
            await reader.cancel().catch(() => { /* Already ended or aborted. */ });
          }
          say("down");
        } else say(state);
      } catch (error) {
        if (closed || refused(error)) break;
        say("down");
      } finally {
        clearTimeout(stall);
      }
      if (closed) break;
      const base = BACKOFF_MS[Math.min(failures++, BACKOFF_MS.length - 1)];
      await pause(base * (0.8 + Math.random() * 0.4));
    }
  }
  void listen();

  return {
    close() {
      closed = true;
      clearTimeout(timer);
      timer = null;
      due.clear();
      results.clear();
      lifetime.abort();
    },
  };
}
