/**
 * What is new enough to notify about, from one snapshot (live.js) to the next:
 * an approval to give, a question to answer, a reply that finished. Each list
 * remembered is replaced by the next snapshot's, so it never grows. The first
 * snapshot only sets what is already there: opening the app is not news.
 */

const NEEDS_YOU = "tab=needs+you";
/** As long as a notification's body is kept: past it, the end of what was asked is cut. */
const BODY = 160;
/** Chats remembered after slipping off the page read (live.js), for their replies. */
const OFF_PAGE_KEPT = 200;
/**
 * The approvals whose title is the whole request (the words of a message and who it is to, who wrote and what),
 * with what approving them lets happen, in a line under it. Only these can be approved from the notification, and
 * only when the title fits: a command, a file change, a tool's or a permission's scope is elsewhere (its text, a
 * diff, its detail), so those open Perry, where all of it can be read first.
 */
const WHOLE_IN_TITLE = {
  message: "Approve sends it, and Perry may write to them from now on.",
  contact: "Approve lets them talk with Perry, in a chat of its own.",
};
const clip = (text, length = BODY) => {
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
    list("approvals", snapshot.approvals, (approval) => {
      const written = String(approval.title ?? "").trim();
      const title = written.replace(/\s+/g, " ");
      const consequence = WHOLE_IN_TITLE[approval.kind];
      // Whole only when the title as written is short: a producer cuts a long request's title (600 characters,
      // contacts.requestSend), and folding a run of spaces could make a cut one look short.
      const approvable = Boolean(consequence) && written.length > 0 && written.length <= BODY;
      return {
        id: `approval:${approval.id}`,
        title: "Perry needs your approval",
        // A command's text can hold anything, so a notification only says there is one.
        body: approval.kind === "command" ? clip(`A command is waiting${approval.chat ? ` in ${approval.chat.title}` : ""}.`)
          : approvable ? `${title}\n${consequence}` : clip(title),
        route: routes.approval(approval),
        group: "approvals",
        approve: approvable ? approval.id : undefined,
      };
    });
    list("tasks", snapshot.inbox?.filter((item) => item.kind === "question"), (item) => ({
      id: `task:${item.id}`, title: "A task needs your answer", body: clip(item.text || item.title), route: routes.task(item.id), group: "questions",
    }));
    list("questions", snapshot.chatQuestions, (question) => ({
      id: `question:${question.id}`, title: "Perry has a question", body: clip(question.text || question.chat), route: routes.chat(question.chatId), group: "questions",
    }));
    if (snapshot.chats) {
      // The newest page of chats (live.js), not all of them: one that slips off it keeps what was known of it, so
      // coming back with a reply is still news, and its notification stays up.
      const chats = new Map();
      for (const chat of snapshot.chats) {
        const before = known.chats?.get(chat.id);
        const id = `reply:${chat.id}`;
        if (replied(before, chat)) fresh.push({ id, title: "Perry replied", body: clip(chat.title), route: routes.chat(chat.id), group: "replies", reply: chat.id });
        // Read somewhere, or running again: its notification is out of date.
        else if (before && ((before.unseen && !chat.unseen) || (chat.status === "running" && before.status !== "running"))) gone.push(id);
        chats.set(chat.id, { status: chat.status, lastMessageAt: chat.lastMessageAt, unseen: chat.unseen });
      }
      // Off the page: deleted (or settled) when the page holds every chat, or when it was newer than the oldest
      // still on it; otherwise only pushed down by newer ones.
      // The oldest unpinned one: an older Perry's page puts pinned chats first, whatever their age.
      const oldest = Math.min(...snapshot.chats.filter((chat) => !chat.pinned).map((chat) => chat.lastMessageAt ?? 0));
      const off = [];
      for (const [id, before] of known.chats ?? []) {
        if (chats.has(id)) continue;
        if (snapshot.allChats || (before.lastMessageAt ?? 0) > oldest) gone.push(`reply:${id}`);
        else off.push([id, before]);
      }
      // A bounded memory of those, newest kept. One forgotten can no longer be followed (read or deleted), so its
      // notification, if still up, comes down with it.
      off.sort((a, b) => (b[1].lastMessageAt ?? 0) - (a[1].lastMessageAt ?? 0));
      for (const [id, before] of off.slice(0, OFF_PAGE_KEPT)) chats.set(id, before);
      for (const [id] of off.slice(OFF_PAGE_KEPT)) gone.push(`reply:${id}`);
      known.chats = chats;
    }
    return { fresh, gone };
  };
}
