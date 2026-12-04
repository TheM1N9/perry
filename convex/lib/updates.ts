import type { InboxItem } from "../dashboard";

/**
 * Updates as the owner reads them (the Board's Updates and the phone's Needs you): the same news once, not once per
 * message. Deliveries that failed go on one line per chat, or per kind and day; a task that failed again and again is
 * one line; Perry's own upkeep goes under health, not in the owner's updates. Pure, so the dashboard and the phone
 * group alike from the same getInbox.
 */

export type UpdateGroup = {
  /** Stable while its members come and go: kind, what it is about, and for deliveries the day. */
  key: string;
  kind: Exclude<InboxItem["kind"], "question">;
  title: string;
  /** The newest member's text. */
  text: string;
  /** The newest member's time. */
  at: number;
  count: number;
  /** Newest first; marking the group read marks each of these. */
  items: Array<Exclude<InboxItem, { kind: "question" }>>;
  /** Something the owner should act on (a failure of their work, a message that did not reach them), not just news. */
  actionable: boolean;
};

const dayOf = (at: number) => new Date(at).toDateString();
const sameTitle = (title: string) => title.trim().toLowerCase().replace(/\s+/g, " ");

function keyOf(item: Exclude<InboxItem, { kind: "question" }>): string {
  if (item.kind === "delivery") return `delivery:${item.chatId ?? sameTitle(item.title)}:${dayOf(item.at)}`;
  if (item.kind === "task-failed") return `task-failed:${sameTitle(item.title)}`;
  return `${item.kind}:${item.id}`;
}

/** The owner's updates and Perry's health, each grouped, newest first; `actionable` is what the badge counts. */
export function groupUpdates(items: readonly InboxItem[]): { updates: UpdateGroup[]; health: UpdateGroup[]; actionable: number } {
  const groups = new Map<string, UpdateGroup>();
  for (const item of [...items].sort((a, b) => b.at - a.at)) {
    if (item.kind === "question") continue;
    const key = `${item.system ? "health" : "owner"}:${keyOf(item)}`;
    const group = groups.get(key);
    if (group) {
      group.count += 1;
      group.items.push(item);
      continue;
    }
    groups.set(key, {
      key, kind: item.kind, title: item.title, text: item.text, at: item.at, count: 1, items: [item],
      actionable: !item.system && (item.kind === "task-failed" || item.kind === "job-error" || item.kind === "delivery"),
    });
  }
  const all = [...groups.values()];
  const updates = all.filter((group) => group.key.startsWith("owner:"));
  return { updates, health: all.filter((group) => group.key.startsWith("health:")), actionable: updates.filter((group) => group.actionable).length };
}
