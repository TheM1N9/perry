/**
 * Perry's reply to a message sent from this phone, on the lock screen and in the Dynamic Island while the app is away (the
 * look is plugins/live-activity/ChatWidget.swift; the sending, throttling and the system's side are live-activity.ts).
 *
 * It starts when a reply is running in the chat the owner last sent from this phone and the app goes to the background,
 * or the owner leaves that chat: one chat at a time, the newest replaces the older. It follows the reply by the same reads
 * the chat screen makes (its step, what waits on the owner), which change per step and not per word. It ends when the
 * reply does (left up a few minutes with what it said), when it is stopped, and, at once, when the phone unpairs or Perry's
 * vault changes. With push in the build, the computer goes on updating it while the app is asleep (convex/liveActivity.ts).
 */
import { usePathname } from "expo-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { AppState } from "react-native";
import { useConvex, useOptionalQuery, useQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { useChatRequests } from "~/chats/dock";
import { chatActivity, chatActivityAvailable, chatActivityPush, endChatActivity, onChatActivityStartToken, onChatActivityStop, onChatActivityToken, watchChatActivityPush, type ChatActivityContent } from "~/chats/live-activity";
import { outboxFor } from "~/chats/outbox";
import { ensureNotifications } from "~/intents/notify";
import { clearRecentChats } from "~/intents/shortcuts";
import { usePerry } from "~/perry/provider";
import * as device from "~/push/device";
import { usePush } from "~/push/push";

/** How long "Reply ready" or what went wrong stays on the lock screen. */
const READY_SECONDS = 4 * 60;
/** "Stopped" stays a moment. */
const STOPPED_SECONDS = 20;
/** The reply's saved words can come a moment after the chat says it has ended: asked again this often, this many times. */
const WORDS_RETRY_MS = 700;
const WORDS_TRIES = 4;
const NOBODY: ReadonlySet<string> = new Set();

/** The reply's first line in plain words: no markdown marks, and not longer than a lock screen line is. */
export function firstLine(text: string): string {
  const line = text.split("\n").map((part) => part.replace(/^[\s>#*\-•]+|^\d+[.)]\s+/g, "").replace(/[*_`~]+/g, "").trim()).find(Boolean) ?? "";
  return line.length > 110 ? `${line.slice(0, 109).trimEnd()}…` : line;
}

export function ChatLiveActivity() {
  const { session } = usePerry();
  const client = useConvex();
  const { key } = session!.server;
  const outbox = outboxFor(session!.server, client);
  const push = usePush();
  const hidden = push.status.kind === "on" && push.status.previews === false;
  // This build can have push: the computer then keeps the activity current while the app sleeps, and can start it.
  const canPush = chatActivityPush() && device.unavailable() === null;
  // The chat the owner last sent a message in from this phone, once it has an id.
  const [sent, setSent] = useState<{ id: string; at: number } | null>(null);
  const sentRef = useRef(sent);
  sentRef.current = sent;
  // Android: the notification permission is asked for while the app is in front, when a reply is first about to want it.
  const sentId = sent?.id;
  useEffect(() => { if (sentId) void ensureNotifications(); }, [sentId]);
  /** Calls to the computer: an older Perry has none of them, which is no reason to say anything. */
  const tell = useCallback((path: string, args: object) => { void client.call(path, { key, ...args }, { timeoutMs: 15_000 }).catch(() => {}); }, [client, key]);

  useEffect(() => {
    if (!chatActivityAvailable) return;
    const since = Date.now();
    const look = () => {
      let newest: { id: string; at: number } | null = null;
      for (const item of outbox.snapshot()) {
        if (item.chatId && item.stage !== "failed" && item.at >= since && (!newest || item.at > newest.at)) newest = { id: item.chatId, at: item.at };
      }
      if (newest && (sentRef.current?.id !== newest.id || sentRef.current.at < newest.at)) {
        // One chat at a time: the newest replaces the older, whose activity goes.
        if (sentRef.current && sentRef.current.id !== newest.id) void chatActivity.end(sentRef.current.id);
        setSent(newest);
      }
    };
    look();
    return outbox.subscribe(look);
  }, [outbox]);

  // Once: an activity a past run of the app left, in a build without push, is of no chat this one knows and its clock would run
  // for nothing. With push the computer keeps (or ends) it, and this run takes it over.
  useEffect(() => {
    if (chatActivityAvailable && !canPush) void endChatActivity();
    if (chatActivityAvailable && canPush) void watchChatActivityPush();
  }, [canPush]);

  useEffect(() => {
    if (!chatActivityAvailable) return;
    // Pressed on the activity: stops the reply as the chat's own Stop does, and says so for a moment.
    const stop = onChatActivityStop((chatId) => {
      void client.mutation(api.dashboard.stopChat, { key, id: chatId as Id<"conversations"> })
        .then(() => {
          if (sentRef.current?.id === chatId) setSent(null);
          void chatActivity.finishCurrent("stopped", "Stopped", STOPPED_SECONDS);
        }, () => {});
    });
    // The system's tokens go to Perry: one to start an activity, one for the activity, each a phone's only (a new one replaces).
    const tokens = canPush ? [
      onChatActivityStartToken((token) => tell("push:setActivityStartToken", { token })),
      onChatActivityToken((chatId, token) => tell("push:setActivityToken", { chatId, token })),
    ] : [];
    chatActivity.ended = canPush ? () => tell("push:clearActivityToken", {}) : undefined;
    // The vault changed or locked: nothing of a chat stays on the lock screen.
    const dropped = client.subscribeDropped(() => { void endChatActivity(); clearRecentChats(); setSent(null); });
    return () => { stop(); for (const off of tokens) off(); dropped(); chatActivity.ended = undefined; chatActivity.dispose(); };
  }, [client, key, canPush, tell]);

  // The computer follows the chat sent from here, and learns when the app is away from it, so it can start the activity itself
  // when the app is asleep, and take it down when the owner is back.
  const chat = sent?.id;
  useEffect(() => {
    if (canPush && chat) tell("push:followActivityChat", { chatId: chat });
  }, [canPush, chat, tell]);
  const path = usePathname();
  useEffect(() => {
    if (!chatActivityAvailable) return;
    const inChat = (state: string | null | undefined) => state === "active" && /^\/chat\/[\w-]+$/.test(path);
    const opened = path.split("/")[2] ?? "";
    const sync = (state: string | null | undefined) => {
      if (inChat(state)) void chatActivity.end(opened);
      if (canPush && chat) {
        const away = !inChat(state) || opened !== chat;
        // Followed again each time it goes away: the computer lets go of the chat when its activity ends.
        if (away) tell("push:followActivityChat", { chatId: chat });
        tell("push:setActivityAway", { away });
      }
    };
    sync(AppState.currentState);
    const subscription = AppState.addEventListener("change", sync);
    return () => subscription.remove();
  }, [canPush, chat, path, tell]);

  if (!sent || !chatActivityAvailable) return null;
  return <Watch key={sent.id} id={sent.id} sentAt={sent.at} hidden={hidden} canPush={canPush} done={() => setSent(null)} />;
}

/** One chat's reply, from its start while the app is away to its end. Mounted only while there is a chat to follow. */
function Watch({ id, sentAt, hidden, canPush, done }: { id: string; sentAt: number; hidden: boolean; canPush: boolean; done: () => void }) {
  const { session } = usePerry();
  const client = useConvex();
  const { key } = session!.server;
  const chat = useQuery(api.dashboard.getChat, { key, id });
  const activity = useOptionalQuery(api.dashboard.getActivity, { key, id: id as Id<"conversations"> }).value;
  const requests = useChatRequests({ id: id as Id<"conversations">, key, task: false, focus: {}, answeredHere: NOBODY });
  const path = usePathname();
  const [app, setApp] = useState(AppState.currentState);
  useEffect(() => {
    const subscription = AppState.addEventListener("change", setApp);
    return () => subscription.remove();
  }, []);

  const away = app !== "active" || path !== `/chat/${id}`;
  const running = Boolean(chat?.isRunning && !chat.waiting);
  const waits = requests.approvals.length > 0 || requests.asked !== null;
  const title = hidden ? "Perry" : chat?.title || "Perry";
  const startedAt = activity?.startedAt ?? sentAt;
  const error = chat?.lastError;
  // A reply seen running on this screen: what ends it later says "ready" about it.
  const ran = useRef(false);
  const shown = useRef(false);
  if (running) ran.current = true;

  const step = waits ? (requests.approvals.length > 0 ? "Waiting for your approval" : "Has a question for you")
    : hidden ? "Working" : activity?.running ? activity.step?.label ?? "Thinking" : "Thinking";
  const state = waits ? "needs-you" : "working";

  // While it runs and the app is away. Back in the chat the owner is looking at it: the activity goes.
  useEffect(() => {
    if (!running) return;
    if (away) {
      const content: ChatActivityContent = { chatId: id, title, state, step, startedAt };
      chatActivity.set(content, canPush);
      shown.current = true;
    } else if (shown.current) {
      shown.current = false;
      void chatActivity.end(id);
    }
  }, [running, away, id, title, state, step, startedAt, canPush]);

  // The reply ended: said if the activity was up, with its first line; then there is nothing more to follow.
  const ended = ran.current && !running && !waits && chat !== undefined;
  useEffect(() => {
    if (!ended) return;
    if (!shown.current) { done(); return; }
    let live = true;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (text: string) => {
      if (!live) return;
      const failed = Boolean(error);
      void chatActivity.finish({
        chatId: id, title, startedAt, endedAt: Date.now(),
        state: failed ? "failed" : "done",
        step: hidden ? "" : failed ? firstLine(error ?? "") || "Something went wrong" : text,
      }, READY_SECONDS);
      done();
    };
    const look = async (attempt: number) => {
      if (error || hidden) { finish(""); return; }
      try {
        const page = await client.query(api.dashboard.getChatMessages, { key, id, paginationOpts: { numItems: 4, cursor: null } });
        const reply = page.page.filter((message) => message.role === "assistant" && message.createdAt >= startedAt).sort((a, b) => b.createdAt - a.createdAt)[0];
        if (!live) return;
        if (reply?.text || attempt >= WORDS_TRIES) { finish(reply?.text ? firstLine(reply.text) : ""); return; }
      } catch {
        if (attempt >= WORDS_TRIES) { finish(""); return; }
      }
      if (live) timer = setTimeout(() => { void look(attempt + 1); }, WORDS_RETRY_MS);
    };
    void look(1);
    return () => { live = false; clearTimeout(timer); };
  }, [ended, client, key, id, title, startedAt, error, hidden, done]);
  return null;
}
