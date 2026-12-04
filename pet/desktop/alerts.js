/**
 * What is new enough to notify about, from one snapshot (live.js) to the next:
 * an approval to give, a question to answer, a reply that finished. Each list
 * remembered is replaced by the next snapshot's, so it never grows. The first
 * snapshot only sets what is already there: opening the app is not news.
 */

const NEEDS_YOU = "tab=needs+you";
const clip = (text, length = 160) => {
  const line = String(text ?? "").replace(/\s+/g, " ").trim();
  return line.length > length ? `${line.slice(0, length - 1)}…` : line;
};

/** Where the Board, the chat or the thread is that answers it (lib/board-links.ts). */
export const routes = {
  needsYou: `/board?${NEEDS_YOU}`,
  chat: (id) => `/chat/${encodeURIComponent(id)}`,
  approval: (approval) => approval.chat ? routes.chat(approval.chat.id) : `/board?${NEEDS_YOU}&thread=${encodeURIComponent(`approval:${approval.id}`)}`,
  task: (id) => `/board?channel=tasks&${NEEDS_YOU}&thread=${encodeURIComponent(`task:${id}`)}`,
};

/** The Needs you number, as the dashboard counts it (components/dashboard/needs-you-count.tsx). */
export const needsYouCount = ({ approvalCount, inbox, questionCount }) =>
  (approvalCount ?? 0) + (inbox ?? []).filter((item) => item.kind === "question").length + (questionCount ?? 0);

/**
 * A reply that has finished: one seen running before and now done, or a newer,
 * unread reply (one too quick to be seen running). Only web chats: Telegram
 * and WhatsApp replies already arrive where they were asked.
 */
function replied(before, chat) {
  if (!before || chat.channel !== "web" || chat.isAgent || chat.systemJob) return false;
  if (chat.status !== "idle" || !chat.replyCompleted) return false;
  // A schedule's quiet run says nothing: only an unread result counts.
  if (chat.jobId && !chat.unseen) return false;
  if (before.status === "running" || before.status === "needs-approval") return true;
  return chat.unseen && chat.lastMessageAt > before.lastMessageAt;
}

export function alertTracker() {
  const known = { approvals: null, tasks: null, questions: null, chats: null };

  /** `fresh`: to notify. `gone`: ids that no longer wait on the owner, so their notifications come down. */
  return function next(snapshot) {
    const fresh = [];
    const gone = [];
    const list = (name, rows, toAlert) => {
      if (!rows) return;
      const ids = new Set();
      for (const row of rows) {
        const alert = toAlert(row);
        ids.add(alert.id);
        if (known[name] && !known[name].has(alert.id)) fresh.push(alert);
      }
      for (const id of known[name] ?? []) if (!ids.has(id)) gone.push(id);
      known[name] = ids;
    };
    list("approvals", snapshot.approvals, (approval) => ({
      id: `approval:${approval.id}`,
      title: "Perry needs your approval",
      // A command's text can hold anything, so a notification only says there is one.
      body: clip(approval.kind === "command" ? `A command is waiting${approval.chat ? ` in ${approval.chat.title}` : ""}.` : approval.title),
      route: routes.approval(approval),
      group: "approvals",
      // Approved from the notification only when it says what is approved: a command's text is not in it, so
      // that one opens Perry, where it can be read first.
      approve: approval.kind === "command" ? undefined : approval.id,
    }));
    list("tasks", snapshot.inbox?.filter((item) => item.kind === "question"), (item) => ({
      id: `task:${item.id}`, title: "A task needs your answer", body: clip(item.text || item.title), route: routes.task(item.id), group: "questions",
    }));
    list("questions", snapshot.chatQuestions, (question) => ({
      id: `question:${question.id}`, title: "Perry has a question", body: clip(question.text || question.chat), route: routes.chat(question.chatId), group: "questions",
    }));
    if (snapshot.chats) {
      const chats = new Map();
      for (const chat of snapshot.chats) {
        const before = known.chats?.get(chat.id);
        const id = `reply:${chat.id}`;
        if (replied(before, chat)) fresh.push({ id, title: "Perry replied", body: clip(chat.title), route: routes.chat(chat.id), group: "replies", reply: chat.id });
        // Read somewhere, or running again: its notification is out of date.
        else if (before && ((before.unseen && !chat.unseen) || (chat.status === "running" && before.status !== "running"))) gone.push(id);
        chats.set(chat.id, { status: chat.status, lastMessageAt: chat.lastMessageAt, unseen: chat.unseen });
      }
      // A chat deleted since: there is nothing left for its notification to open.
      for (const id of known.chats?.keys() ?? []) if (!chats.has(id)) gone.push(`reply:${id}`);
      known.chats = chats;
    }
    return { fresh, gone };
  };
}
