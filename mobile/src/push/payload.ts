/**
 * What a Perry push notification carries, and where tapping it goes.
 *
 * The server's half is convex/notify.ts: `data` as below, and an approval's
 * `categoryId` is APPROVAL_CATEGORY, whose buttons answer with the action ids
 * APPROVE and DENY. The category id has no "-" or ":", which expo-notifications
 * does not allow in one.
 */
import type { Href } from "expo-router";

export const APPROVAL_CATEGORY = "perry_approval";
export const APPROVE = "approve";
export const DENY = "deny";
/** The same for a to-do's notification (a due to-do, or a notice about one): its buttons are Done and Snooze (an hour). */
export const TODO_CATEGORY = "perry_todo";
export const DONE = "done";
export const SNOOZE = "snooze";
export const SNOOZE_MINUTES = 60;

/**
 * Android's notification channels, one for each kind of notification so each can be turned down in the phone's own settings,
 * and a quiet one for a notification that only replaces another. The server names one in each message (server/fcm.ts, channelFor:
 * `perry_<kind>`), and a channel must exist on the phone before then, so device.ts makes them all when the app starts.
 * `perry_live` is for the live notification of a running chat or recording, which updates in place and never sounds.
 */
export const CHANNELS = [
  { id: "perry_approval", name: "Approvals", importance: "high" },
  { id: "perry_question", name: "Questions", importance: "high" },
  { id: "perry_reply", name: "Finished replies", importance: "high" },
  { id: "perry_todo", name: "To-do reminders", importance: "high" },
  { id: "perry_meeting", name: "Meeting notes", importance: "default" },
  { id: "perry_health", name: "Problems", importance: "high" },
  { id: "perry_headsup", name: "Heads-ups", importance: "default" },
  { id: "perry_brief", name: "Daily brief", importance: "default" },
  { id: "perry_news", name: "Good news", importance: "low" },
  { id: "perry_quiet", name: "Updates", importance: "low" },
  { id: "perry_live", name: "Live progress", importance: "low" },
] as const;

const KINDS = ["approval", "question", "reply", "todo", "meeting", "health", "news", "headsup", "brief"] as const;

export type Payload = {
  kind: (typeof KINDS)[number];
  chatId?: string;
  approvalId?: string;
  questionId?: string;
  todoId?: string;
  meetingId?: string;
  noticeId?: string;
};

/** The `data` of a notification, or null for one that is not Perry's. */
export function payloadOf(data: unknown): Payload | null {
  if (!data || typeof data !== "object") return null;
  const raw = data as Record<string, unknown>;
  const kind = KINDS.find((known) => known === raw.kind);
  if (!kind) return null;
  const payload: Payload = { kind };
  for (const name of ["chatId", "approvalId", "questionId", "todoId", "meetingId", "noticeId"] as const) {
    // Ids go into a route: nothing that could name another one.
    const value = raw[name];
    if (typeof value === "string" && /^[\w-]{1,100}$/.test(value)) payload[name] = value;
  }
  return payload;
}

/**
 * The screen for a notification. `/chat/<id>` opens the chat full screen, over the tabs ((paired)/chat/[id].tsx). An
 * approval or a question in a chat opens that chat, where it waits above the composer; a task's question or a change to
 * Brain opens the Board with it in a sheet; Approve or Deny pressed on the notification itself (`answering`) opens the
 * Board, which says what became of the answer. A to-do's reminder opens the To-dos tab on that to-do, and "Meeting
 * notes ready" that meeting's notes, over the Library tab; a problem or a heads-up opens the first screen.
 */
export function hrefFor({ kind, chatId, approvalId, questionId, todoId, meetingId }: Payload, answering = false): Href {
  switch (kind) {
    case "approval":
      return chatId && !answering
        ? { pathname: "/chat/[id]", params: { id: chatId, approval: approvalId ?? "" } }
        : { pathname: "/board", params: { approval: approvalId ?? "", ...(answering ? { answering: "1" } : {}) } };
    case "question":
      return chatId
        ? { pathname: "/chat/[id]", params: { id: chatId, question: questionId ?? "" } }
        : { pathname: "/board", params: { question: questionId ?? "" } };
    case "todo":
      return { pathname: "/todos", params: { todo: todoId ?? "" } };
    case "reply":
      return (chatId ? `/chat/${chatId}` : "/") as Href;
    // Something Perry can't work without: the first screen, where what is wrong is said.
    case "health":
    case "news":
    case "headsup":
    case "brief":
      return "/" as Href;
    case "meeting":
      return meetingId ? { pathname: "/meeting/[id]", params: { id: meetingId } } : { pathname: "/library", params: { view: "meetings" } };
  }
}
