/**
 * The tray's and the notifications' view of Perry, kept current the way the
 * dashboard's is (client/backend.ts): one event stream naming the tables each
 * change wrote, then the queries that read them run again. No polling. Plain
 * JavaScript of its own, as a paired computer has only the pet's folder.
 */

import { call, locate } from "./server.js";

/** How often a paired app says it is still here. */
const CHECK_IN_MS = 5 * 60_000;

/** Bursts of changes (a reply streaming) become one refetch. */
const SETTLE_MS = 400;
/** The server sends a keep-alive every 15 seconds; silent this long, the stream is dead (a network that changed). */
const STALL_MS = 45_000;
/** A stream up this long (past a keep-alive) was a working one: only then do the reconnect delays start over. */
const STEADY_MS = 20_000;
const BACKOFF_MS = [1000, 2000, 5000, 10_000, 30_000];
/** A local server started alongside the app is often ready in less than the first reconnect delay. */
const STARTING_MS = [200, 400, 750];

/**
 * The most recently active chats, not all of them: what finished, or is asking, was just active, so it is at the
 * top, pinned or not (`newest`). All of them was every chat Perry has (1.3 MB at 5,000) read again on every
 * change, for days.
 */
const CHATS_READ = 50;

const WATCHED = {
  approvals: "approvals:pending",
  approvalCount: "approvals:pendingCount",
  inbox: "dashboard:getInbox",
  questionCount: "questions:pendingCount",
  chats: ["dashboard:listChatsPage", { cursor: null, numItems: CHATS_READ, newest: true }],
  pause: "pause:status",
  shortcuts: "dashboard:getShortcuts",
  // What the Notetaker answers whether or not the pet is on screen (pet/duties.js).
  meetings: "meetings:pet",
};
/** Its path and arguments, and the part of its answer kept. */
const watched = (name) => {
  const entry = WATCHED[name];
  return Array.isArray(entry) ? { path: entry[0], args: entry[1], pick: (value) => value?.page, done: (value) => value?.isDone === true } : { path: entry, args: undefined, pick: (value) => value };
};
/** Read when the server has them: an older Perry without one still gets the tray, and is not asked again until it reconnects. */
const OPTIONAL = new Set(["shortcuts", "meetings"]);

/** The longest a busy server's Retry-After is waited out before trying again. */
const RETRY_AFTER_MAX_MS = 5 * 60_000;

/**
 * `onData(snapshot)` after each refetch; `onStatus(status, reason)` with
 * "connected", "down" (with why, when known) or "other" (another Perry at a
 * paired address); `onRefused()` when the server no longer takes the key;
 * `onAway()` each time he is tried and doesn't answer, so also while the status
 * stays "down"; `onMoved(base)` when another of a paired Perry's addresses answers instead,
 * for the caller to connect over it. `close()` ends everything.
 */
export function watchPerry({ fetch, connection, onData, onStatus, onRefused, onError, onAway = () => {}, onMoved = () => {} }) {
  const lifetime = new AbortController();
  let locating = null;
  const results = new Map();
  let status = null;
  let reason = undefined;
  let timer = null;
  let running = false;
  /** Names of the queries still to run again. */
  const due = new Set();
  let closed = false;
  /** Reads that failed in a row, for how long to wait before the next. */
  let retries = 0;
  /** Calls this Perry refused as too old for them, asked again only once the stream connects again (it may have been updated). */
  const refusedHere = new Set();

  const say = (next, why) => {
    if (!closed && next === "down") onAway();
    if (closed || (next === status && why === reason)) return;
    status = next;
    reason = why;
    onStatus(next, why);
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

  /**
   * A paired computer says it is here, for Settings → Devices (the server writes it at most every few minutes).
   * On a timer of its own, as a quiet Perry sends only keep-alives; and only while connected, so a Perry that
   * stopped answering, or another at its address, is not sent the key.
   */
  const checkIn = () => {
    if (closed || connection.mode !== "paired" || status !== "connected") return;
    void ask("devices:checkIn", { platform: process.platform }).catch((error) => {
      if (!closed && !refused(error) && error?.status && error.status !== 429) onError("Could not check in with Perry", error);
    });
  };
  const checkInTimer = connection.mode === "paired" ? setInterval(checkIn, CHECK_IN_MS) : null;

  /** Refused as too old for it (403 to a device key, 404, or 400/500 for an unknown function or argument), not failed. */
  const tooOld = (error) => Boolean(error?.status) && error.status !== 401 && error.status !== 429 && error.status <= 500;
  /**
   * The chats, from the newest Perry has: the page by activity; from before `newest`, its pinned-first page; from
   * before the page, the whole list as it was read then. Each refusal remembered until the stream connects again.
   */
  async function askChats(path, args) {
    const tries = [["newest", path, args], [path, path, { cursor: null, numItems: args.numItems }]];
    for (const [mark, askPath, askArgs] of tries) {
      if (refusedHere.has(mark)) continue;
      try {
        return await ask(askPath, askArgs);
      } catch (error) {
        if (!tooOld(error)) throw error;
        refusedHere.add(mark);
      }
    }
    return { ...(await ask("dashboard:listChats")), fallback: true };
  }

  async function refresh() {
    // Not while the stream is down: connecting again reads everything, once it is known who answers.
    if (closed || running || status !== "connected") return;
    running = true;
    const names = [...due];
    due.clear();
    let wait = SETTLE_MS;
    try {
      for (const name of names) {
        const { path, args, pick, done } = watched(name);
        const answer = name === "chats" ? await askChats(path, args) : await ask(path, args).catch(async (error) => {
          if (!tooOld(error) || !OPTIONAL.has(name)) throw error;
          return { value: undefined, reads: [] };
        });
        results.set(name, answer.fallback ? { ...answer, done: true } : { ...answer, value: pick(answer.value), ...(done ? { done: done(answer.value) } : {}) });
      }
      if (closed) return;
      const value = (name) => results.get(name)?.value;
      // The questions waiting, only looked for while some are: every one questionCount counts, in whichever chat
      // (questions:pendingForOwner). A Perry from before it is asked chat by chat, as then: the running chats on the
      // page read, each of them, so a question asked meanwhile is not left out (and announced again later).
      const asked = value("questionCount") ?? 0;
      let chatQuestions = [];
      if (asked > 0) {
        try {
          if (refusedHere.has("questions:pendingForOwner")) throw Object.assign(new Error("refused before"), { status: 404 });
          chatQuestions = (await ask("questions:pendingForOwner")).value ?? [];
        } catch (error) {
          // A Perry from before it: 404, or 500 from builds that answered an unknown function so (server/api.ts).
          if (!tooOld(error)) throw error;
          refusedHere.add("questions:pendingForOwner");
          chatQuestions = [];
          for (const chat of (value("chats") ?? []).filter((chat) => chat.status === "running" || chat.status === "needs-approval")) {
            const { value: rows } = await ask("questions:pending", { conversationId: chat.id });
            for (const row of rows) chatQuestions.push({ id: row._id, chatId: chat.id, chat: chat.title, text: row.questions?.[0]?.question ?? "" });
          }
        }
      }
      if (closed) return;
      retries = 0;
      onData({
        approvals: value("approvals"),
        approvalCount: value("approvalCount"),
        inbox: value("inbox"),
        questionCount: value("questionCount"),
        chatQuestions,
        chats: value("chats"),
        // The page holds every chat: one missing from it is gone, not pushed down (alerts.js).
        allChats: results.get("chats")?.done === true,
        paused: value("pause") ? Boolean(value("pause").paused) : undefined,
        shortcuts: value("shortcuts"),
        meetings: value("meetings"),
        // Hold-to-talk's keys, as Settings has them.
        talkHotkey: value("shortcuts")?.shortcuts?.desktopTalk,
      });
    } catch (error) {
      if (closed || refused(error)) return;
      // Asked again, with whatever changed meanwhile: when a busy server says, else a little later each time.
      // The stream can stay up through a failed read, and nothing else would ask.
      for (const name of names) due.add(name);
      if (error?.status === 429) wait = (error.retryAfter ?? 5) * 1000;
      else {
        if (error?.status && retries === 0) onError("Could not read from Perry", error);
        wait = BACKOFF_MS[Math.min(retries++, BACKOFF_MS.length - 1)];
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
    let starting = connection.mode === "local" ? 0 : STARTING_MS.length;
    while (!closed) {
      const attempt = new AbortController();
      let stall = null;
      let since = null;
      /** A busy server's Retry-After on the stream, honoured over the backoff (E17). */
      let retryAfter = 0;
      const alive = () => { clearTimeout(stall); stall = setTimeout(() => attempt.abort(), STALL_MS); };
      try {
        locating = locate(fetch, connection, lifetime.signal);
        const found = await locating;
        locating = null;
        if (closed) break;
        const state = found.state;
        if (state === "ok" && found.base !== connection.base) {
          // The same Perry over another of its addresses (this computer left that network): the caller starts over on it.
          if (!closed) onMoved(found.base);
          break;
        }
        if (state === "ok") {
          alive();
          const response = await fetch(`${connection.base}/api/backend/events`, {
            headers: { accept: "text/event-stream", authorization: `Bearer ${connection.key}` },
            signal: AbortSignal.any([lifetime.signal, attempt.signal]),
            redirect: "error",
          });
          if (!response.ok || !response.body) {
            if (response.status === 429) retryAfter = Math.min((Number(response.headers.get("retry-after")) || 0) * 1000, RETRY_AFTER_MAX_MS);
            await response.body?.cancel();
            const error = new Error(`events: ${response.status}`);
            error.status = response.status;
            throw error;
          }
          since = Date.now();
          starting = STARTING_MS.length;
          say("connected");
          checkIn();
          // What changed while not listening is unknown, so everything is read again, now rather than at a retry.
          clearTimeout(timer);
          timer = null;
          retries = 0;
          refusedHere.clear();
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
        } else say(state, found.reason);
      } catch (error) {
        if (closed || refused(error)) break;
        say("down", retryAfter ? `Perry is busy. Trying again in ${Math.ceil(retryAfter / 1000)} s.` : undefined);
      } finally {
        locating = null;
        clearTimeout(stall);
      }
      if (closed) break;
      // Headers alone do not count: a stream that ends right after them is waited on longer each time.
      if (since !== null && Date.now() - since >= STEADY_MS) failures = 0;
      const base = starting < STARTING_MS.length ? STARTING_MS[starting++] : BACKOFF_MS[Math.min(failures++, BACKOFF_MS.length - 1)];
      await pause(Math.max(retryAfter, base * (0.8 + Math.random() * 0.4)));
    }
  }
  void listen();

  return {
    /** Only a check in flight can be shared. A later open always checks the address again. */
    locating: () => locating,
    close() {
      closed = true;
      clearInterval(checkInTimer);
      clearTimeout(timer);
      timer = null;
      due.clear();
      results.clear();
      lifetime.abort();
    },
  };
}
