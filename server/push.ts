/**
 * Expo's push service, which passes notifications on to Apple's and Google's
 * (https://docs.expo.dev/push-notifications/sending-notifications/): the
 * requests, and what came of each. What is sent, to whom and when is decided
 * in convex/notify.ts; tokens and retries are kept in convex/push.ts.
 *
 * PERRY_EXPO_PUSH_URL names another endpoint to use instead, for a stand-in.
 */

const EXPO_PUSH_URL = "https://exp.host/--/api/v2/push";
/** Expo's limits: messages in one send, and receipt ids in one request for them. */
const SEND_BATCH = 100;
const RECEIPT_BATCH = 1000;
const TIMEOUT_MS = 15_000;

export type PushMessage = {
  to: string;
  title: string;
  body: string;
  data: Record<string, string>;
  /** Replaces what is already shown with the same one (iOS), or still on its way (both). */
  collapseId: string;
  /** Replaces what is already shown with the same one on Android. */
  tag: string;
  /** What the phone groups together: a chat's notifications. */
  threadId: string;
  categoryId?: string;
  priority?: "default" | "normal" | "high";
  sound?: "default";
  interruptionLevel?: "passive" | "active";
  /** Seconds Apple and Google may keep trying a phone that is off. */
  ttl?: number;
};

/** A ticket or a receipt; `retry` is the request itself failing in a way that may pass. */
export type PushResult =
  | { status: "ok"; id?: string }
  | { status: "error"; error: string }
  | { status: "retry"; error: string };

const url = (path: string) => `${(process.env.PERRY_EXPO_PUSH_URL?.trim() || EXPO_PUSH_URL).replace(/\/+$/, "")}/${path}`;

const batches = <T>(items: T[], size: number): T[][] =>
  Array.from({ length: Math.ceil(items.length / size) }, (_, index) => items.slice(index * size, (index + 1) * size));

type Ticket = { status?: string; id?: string; message?: string; details?: { error?: string } };

const resultOf = (ticket: Ticket | undefined): PushResult => ticket?.status === "ok"
  ? { status: "ok", ...(ticket.id ? { id: ticket.id } : {}) }
  : { status: "error", error: ticket?.details?.error ?? ticket?.message ?? "Expo gave no answer for this message." };

async function post(path: string, body: unknown): Promise<{ data: unknown } | { status: "error" | "retry"; error: string }> {
  try {
    const response = await fetch(url(path), {
      method: "POST",
      headers: { accept: "application/json", "content-type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      // Too many requests, or Expo's own trouble, may pass; anything else will be refused again.
      return { status: response.status === 429 || response.status >= 500 ? "retry" : "error", error: `Expo answered ${response.status}.` };
    }
    return await response.json() as { data: unknown };
  } catch (error) {
    return { status: "retry", error: `Expo could not be reached: ${error instanceof Error ? error.message : String(error)}` };
  }
}

/** Send, up to 100 at a time; one result for each message, in order. Never throws. */
export async function sendPush(messages: PushMessage[]): Promise<PushResult[]> {
  const results: PushResult[] = [];
  for (const batch of batches(messages, SEND_BATCH)) {
    const answer = await post("send", batch);
    if (!("data" in answer)) results.push(...batch.map(() => answer));
    else results.push(...batch.map((_, index) => resultOf((answer.data as Ticket[] | undefined)?.[index])));
  }
  return results;
}

/**
 * What became of sent messages, by ticket id: whether Apple or Google took
 * each. An id with no receipt yet is left out. Null when Expo could not be
 * asked. Never throws.
 */
export async function pushReceipts(ids: string[]): Promise<Record<string, PushResult> | null> {
  const found: Record<string, PushResult> = {};
  for (const batch of batches(ids, RECEIPT_BATCH)) {
    const answer = await post("getReceipts", { ids: batch });
    if (!("data" in answer)) return null;
    for (const [id, receipt] of Object.entries(answer.data as Record<string, Ticket> ?? {})) found[id] = resultOf(receipt);
  }
  return found;
}
