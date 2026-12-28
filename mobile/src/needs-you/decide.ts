/**
 * Answering an approval, and saying what became of one that no longer waits:
 * the dashboard's calls (convex/approvals.ts) and its words.
 */
import type { BackendClient } from "@/client/backend";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { DecidedApproval, PendingApproval } from "@/convex/approvals";
import { errorText } from "@/lib/format";

export type Outcome = {
  tone: "quiet" | "warning";
  text: string;
  /** The approval or question this settles, so it is not shown again beside these words. */
  about?: string;
  /** On its way rather than over ("Sending your answer…"): it stays until what follows replaces it. */
  pending?: true;
};

const WHERE: Record<string, string> = {
  terminal: " in the terminal", dashboard: " from the dashboard", phone: " on your phone", desktop: " in the desktop app",
  telegram: " on Telegram", whatsapp: " on WhatsApp",
};

/** What happened to an approval that is not waiting any more, and who answered it (E45, E46). */
export function describeSettled(row: DecidedApproval | undefined): string {
  if (!row) return "That approval was answered or has expired.";
  const where = WHERE[row.decidedBy ?? ""] ?? "";
  if (row.status === "approved") return `Already answered${where}: approved.`;
  if (row.status === "declined") return `Already answered${where}: declined.`;
  if (row.status === "expired") return "That approval expired: nobody answered in time, so it was declined.";
  if (row.status === "auto") return "Already allowed: it no longer needed your answer.";
  return "That approval is no longer waiting.";
}

/** The words for an answer that went through. */
function applied({ id, kind }: Pick<PendingApproval, "id" | "kind">, choice: "approve" | "decline" | "always"): Outcome {
  const text = kind === "brain"
    ? choice === "decline" ? "Declined. Brain stays as it is." : "Approved. Brain is changed; you can undo it in Brain."
    : choice === "always" ? "Allowed, and saved as a rule for next time." : choice === "approve" ? "Approved. It's going ahead." : "Declined. It won't run.";
  return { tone: "quiet", text, about: id };
}

/** Send an answer. A late one says what had already happened. */
export async function decide(client: BackendClient, key: string, approval: Pick<PendingApproval, "id" | "kind">, choice: "approve" | "decline" | "always"): Promise<Outcome> {
  try {
    const went = await client.mutation(api.approvals.decide, { key, id: approval.id, approved: choice !== "decline", ...(choice === "always" ? { always: true } : {}) });
    if (went) return applied(approval, choice);
    return await settled(client, key, approval.id);
  } catch (error) {
    return { tone: "warning", text: `Couldn't send your answer: ${errorText(error)}` };
  }
}

async function settled(client: BackendClient, key: string, id: Id<"approvals"> | string): Promise<Outcome> {
  const recent = await client.query(api.approvals.recent, { key });
  return { tone: "warning", text: describeSettled(recent.find((row) => row.id === id)), about: id };
}

/** Approve or Deny pressed on the notification itself. */
export async function answerFromNotification(client: BackendClient, key: string, id: string, approved: boolean): Promise<Outcome> {
  try {
    const approval = await client.query(api.approvals.active, { key, id });
    if (!approval) return await settled(client, key, id);
    // A connected app's write too long for a notification is read before it is approved, as on Telegram.
    if (approved && approval.reviewRequired) return { tone: "warning", text: "Open Perry to review the full request before approving it." };
    if (approved && approval.kind === "tool" && (approval.detail?.length ?? 0) > 800) return { tone: "warning", text: "This one is long. Read it below, then approve it." };
    return await decide(client, key, approval, approved ? "approve" : "decline");
  } catch (error) {
    return { tone: "warning", text: `Couldn't send your answer: ${errorText(error)}` };
  }
}
