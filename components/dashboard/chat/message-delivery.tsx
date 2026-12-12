import { ArrowUpIcon, CheckIcon, Clock3Icon } from "lucide-react";
import type { MessageDelivery } from "@/convex/dashboard";
import { ENGINE_LABELS, type EngineKind } from "@/convex/lib/engines";

/** Where a reply's message is before its engine's turn begins: said in the reply's working row (message.tsx, ReplyInProgress). */
export const BEFORE_START: ReadonlySet<MessageDelivery["stage"]> = new Set(["uploading", "sending", "preparing", "transcribing", "queued", "starting", "held"]);

/**
 * A stage in T3 Code's words, and the longer reason for its title. `reply`: said for the reply on its way
 * ("Queued for Claude"), rather than as a marker under a message that waits for one ("Queued for a reply").
 */
export function deliveryText(delivery: MessageDelivery, fallbackEngine?: EngineKind, reply = false): [string, string] {
  const kind = delivery.engine ?? fallbackEngine;
  const engine = kind ? ENGINE_LABELS[kind] : "the engine";
  switch (delivery.stage) {
    case "uploading": return [delivery.upload ? `Uploading ${delivery.upload.index} of ${delivery.upload.total}` : "Uploading attachments", "Your message appears immediately. Its attachments are still uploading."];
    case "sending": return ["Sending…", "Waiting for Perry to confirm this message."];
    case "preparing": return ["Preparing your message", "Perry has your message and is preparing its context and attachments."];
    case "transcribing": return ["Transcribing your voice note", "Perry is writing down your voice note on its computer before replying."];
    case "queued": return reply ? [`Queued for ${engine}`, "This message is saved in Perry's queue and has not started in the engine."]
      : ["Queued for a reply", "This message is saved in Perry's queue and has not started in the engine."];
    case "starting": return [`Connecting to ${engine}`, "The runner has picked up this message and is starting the engine."];
    case "waiting": return [`Queued for ${engine}`, "This update is waiting to join the current reply. The engine may finish its current step first."];
    case "held": return [`Waiting for ${engine}'s usage to reset`, "This message is saved. It continues after the engine's usage limit resets."];
    case "sent": return delivery.following ? ["Added to the reply", `Handed to ${engine} for the current reply.`] : [`Sent to ${engine}`, "Handed to the engine for this reply."];
    case "stopped": return ["Stopped", "The reply was stopped. Your message is preserved."];
    case "failed": return ["Reply failed", "The reply could not finish. Your message is preserved."];
  }
}

/**
 * Like T3's follow-up marker: under a message that waits while another reply runs, and in Up next, always visible and
 * apart from the hover-only actions, until the follow-up has joined the reply ("Added to the reply"). The message a reply
 * is on its way for says its stage in that reply's working row instead; one handed to its engine says nothing (the reply
 * shows it), and a stopped or failed reply has a row of its own.
 */
export function MessageDeliveryStatus({ delivery }: { delivery?: MessageDelivery }) {
  // A message sent into a running reply says nothing: it sits in the chat where it was sent, as Claude Code shows it.
  if (!delivery || (delivery.stage === "sent" && !delivery.following) || delivery.stage === "stopped" || delivery.stage === "failed"
    || (delivery.following && (delivery.stage === "waiting" || delivery.stage === "sent"))) return null;
  const [label, detail] = deliveryText(delivery);
  const Icon = delivery.stage === "sent" ? CheckIcon : delivery.stage === "sending" || delivery.stage === "starting" || delivery.stage === "uploading" ? ArrowUpIcon : Clock3Icon;
  return <p role="status" aria-live="polite" aria-atomic="true" title={detail} data-message-delivery={delivery.stage}
    className="flex max-w-[85%] self-end items-center justify-end gap-1 px-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
    <Icon className="size-3 shrink-0" aria-hidden="true" /><span>{label}</span>
  </p>;
}
