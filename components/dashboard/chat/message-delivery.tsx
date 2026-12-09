import { CheckIcon, Clock3Icon, CircleAlertIcon, ArrowUpIcon } from "lucide-react";
import type { MessageDelivery } from "@/convex/dashboard";
import { ENGINE_LABELS } from "@/convex/lib/engines";

/** Like T3's follow-up marker: always visible, separate from hover-only message actions. */
export function MessageDeliveryStatus({ delivery }: { delivery?: MessageDelivery }) {
  if (!delivery) return null;
  const engine = delivery.engine ? ENGINE_LABELS[delivery.engine] : "the engine";
  const labels: Record<MessageDelivery["stage"], [string, string]> = {
    uploading: [delivery.upload ? `Uploading ${delivery.upload.index} of ${delivery.upload.total}` : "Uploading attachments", "Your message appears immediately. Its attachments are still uploading."],
    sending: ["Sending…", "Waiting for Perry to confirm this message."],
    preparing: ["Preparing message", "Perry has your message and is preparing its context and attachments."],
    transcribing: ["Transcribing…", "Perry is writing down your voice note on its computer before replying."],
    queued: ["Queued for a reply", "This message is saved in Perry's queue and has not started in the engine."],
    starting: [`Starting ${engine}`, "The runner has picked up this message and is starting the engine."],
    waiting: [`Queued for ${engine}`, "This update is waiting to join the current reply. The engine may finish its current step first."],
    sent: delivery.following ? ["Added to the reply", `Handed to ${engine} for the current reply.`] : [`Sent to ${engine}`, "Handed to the engine for this reply."],
    held: ["Waiting for usage reset", "This message is saved. It will continue after the engine's usage limit resets."],
    stopped: ["Stopped", "The reply was stopped. Your message is preserved."],
    failed: ["Reply failed", "The reply could not finish. Your message is preserved; see the error below."],
  };
  const [label, detail] = labels[delivery.stage];
  const Icon = delivery.stage === "sent" ? CheckIcon : delivery.stage === "failed" ? CircleAlertIcon
    : delivery.stage === "sending" || delivery.stage === "starting" || delivery.stage === "uploading" ? ArrowUpIcon : Clock3Icon;
  return <p role="status" aria-live="polite" aria-atomic="true" title={detail} data-message-delivery={delivery.stage}
    className="flex max-w-[85%] self-end items-center justify-end gap-1 px-1 text-xs text-muted-foreground [overflow-wrap:anywhere]">
    <Icon className="size-3 shrink-0" aria-hidden="true" /><span>{label}</span>
  </p>;
}
