/** What the chats say: delivery stages as the dashboard words them, what kind of chat it is, times. */
import { useEffect, useRef, useState } from "react";
import type { ChatMessage, ChatSummary, MessageDelivery } from "@/convex/dashboard";
import { ENGINE_LABELS } from "@/convex/lib/engines";
import { serverNow } from "~/perry/clock";
import { isWaiting, type Outgoing } from "./outbox";

/** components/dashboard/chat/message-delivery.tsx's words; "transcribing" is a voice note being written down first (C9). */
export function deliveryLabel(delivery: MessageDelivery | undefined, queued?: ChatMessage["queued"]): string | null {
  if (!delivery) return null;
  const engine = delivery.engine ? ENGINE_LABELS[delivery.engine] : "the engine";
  const stage = delivery.stage as MessageDelivery["stage"] | "transcribing";
  switch (stage) {
    case "uploading": return delivery.upload ? `Uploading ${delivery.upload.index} of ${delivery.upload.total}` : "Uploading attachments";
    case "sending": return "Sending…";
    case "preparing": return "Preparing message";
    case "transcribing": return "Transcribing…";
    case "queued": return queued && !queued.now ? `Queued · ${ordinal(queued.position)} in line` : "Queued for a reply";
    case "starting": return `Starting ${engine}`;
    // A message sent into a running reply says nothing: it sits where it was sent.
    case "waiting": return delivery.following ? null : `Queued for ${engine}`;
    case "sent": return delivery.following ? null : `Sent to ${engine}`;
    case "held": return "Waiting for usage reset";
    case "stopped": return "Stopped";
    case "failed": return "Reply failed";
    default: return null;
  }
}

export function outgoingLabel(item: Outgoing, connected: boolean): string {
  switch (item.stage) {
    case "uploading": return item.upload ? `Uploading ${item.upload.index} of ${item.upload.total}` : "Uploading";
    case "creating":
    case "sending": return "Sending…";
    case "checking": return "Checking…";
    case "sent": return item.files.some((file) => file.voice) ? "Transcribing…" : "Sent";
    case "failed": return isWaiting(item) ? connected ? "Waiting to send" : "Waiting for a connection" : `Not sent${item.error ? `: ${item.error}` : ""}`;
  }
}

function ordinal(position: number): string {
  const n = Math.max(1, Math.round(position));
  const suffix = n % 100 >= 11 && n % 100 <= 13 ? "th" : ({ 1: "st", 2: "nd", 3: "rd" } as Record<number, string>)[n % 10] ?? "th";
  return `${n}${suffix}`;
}

/**
 * Job, task and agent chats are labelled (E33), a project's by chatLine; a messaging app's chat says which. Perry's chats with
 * other people come first: the owner only reads those (E31, E32).
 */
export function chatLabel(chat: Pick<ChatSummary, "channel" | "jobId" | "systemJob" | "taskId" | "isAgent" | "contact">): string | undefined {
  if (chat.contact) return `${chat.contact.group ? "Group" : "Guest"} · read only`;
  if (chat.jobId) return chat.systemJob ? "Perry job" : "Scheduled job";
  if (chat.isAgent) return chat.taskId ? "Task" : "Agent";
  if (chat.channel === "telegram") return "Telegram";
  if (chat.channel === "whatsapp") return "WhatsApp";
  return undefined;
}

/** What the line under a chat's title starts with: its kind, or the project it is in. */
export function chatLine(label: string | undefined, projectId: string | undefined, projects: ReadonlyArray<{ id: string; name: string }> | null): { label?: string; labelIcon?: ReturnType<typeof chatLabelIcon> } {
  if (label) return { label, labelIcon: chatLabelIcon(label) };
  return projectId ? { label: projects?.find((project) => project.id === projectId)?.name ?? "Project", labelIcon: "folder" } : {};
}

/**
 * The small icon before a chat's label on its row, as T3's metadata line has its computer's: who the chat is with,
 * what started it, or where it lives. It reads the label, so the kept list (which keeps only the label) shows it too.
 */
export function chatLabelIcon(label: string | undefined): "person.crop.circle" | "person.2" | "clock" | "robot" | "bubble.left" | "folder" | undefined {
  if (!label) return undefined;
  if (label.startsWith("Guest")) return "person.crop.circle";
  if (label.startsWith("Group")) return "person.2";
  if (label === "Perry job" || label === "Scheduled job") return "clock";
  if (label === "Task" || label === "Agent") return "robot";
  if (label === "Telegram" || label === "WhatsApp") return "bubble.left";
  if (label === "Project") return "folder";
  return undefined;
}

/** When something happened, by Perry's clock (E22). */
export function when(at: number, now = serverNow()): string {
  const date = new Date(at);
  const today = new Date(now);
  if (date.toDateString() === today.toDateString()) return date.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
  if (now - at < 6 * 86_400_000) return date.toLocaleDateString([], { weekday: "short" });
  return date.toLocaleDateString([], { day: "numeric", month: "short", ...(date.getFullYear() !== today.getFullYear() ? { year: "numeric" } : {}) });
}

/** A value that changes at most every `ms` (the live reply's text: at most ten updates a second, E24). Its timer is cleared on unmount. */
export function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const wait = last.current + ms - Date.now();
    if (wait <= 0) { last.current = Date.now(); setShown(value); return; }
    const timer = setTimeout(() => { last.current = Date.now(); setShown(value); }, wait);
    return () => clearTimeout(timer);
  }, [value, ms]);
  return shown;
}
