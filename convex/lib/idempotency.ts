import type { Id } from "../_generated/dataModel";
import type { QueryCtx } from "../_generated/server";

/**
 * SERVER-CONTRACT: what every app (dashboard, phone, desktop, pet) can rely on
 * when it writes, so a double tap, a retry or a reconnect never does a thing
 * twice, and two devices answering at once end the same way every time.
 *
 * Retrying. A write that may have been saved when its answer was lost is safe
 * to send again, unchanged, when it is in this list. client/backend.ts does so
 * for calls made with `mutation(ref, args, { idempotent: true })`.
 *
 *   dashboard:sendChat     pass `requestId` (a random id per message, kept with the draft until it is sent).
 *                          The same id and message again is a no-op; the same id with another message is refused.
 *                          `dashboard:sendReceipt` says whether an id was saved.
 *   dashboard:createChat   pass `requestId`: the same id gives back the chat it made.
 *   dashboard:rewindChat   pass `requestId`.
 *   approvals:decide       the same answer from the same device (or the dashboard) again returns true, as long as
 *                          what it asks was done: an `always` that made its rule, an `edited` that was kept.
 *                          Any other answer once one is in returns false; see "Two devices" below.
 *   questions:answer       the same answers from the same device again succeed; others are refused with who answered.
 *   dashboard:deleteChat   deleting a chat that is already gone succeeds.
 *   devices:redeem         pass `requestId` (16–128 random characters, kept until the key arrives): asked again with the
 *                          same code within 5 minutes, the same device gets a fresh key instead of "code used".
 *   dashboard:renameChat, dashboard:setChatPinned (pinned: boolean), dashboard:markChatSeen, dashboard:stopChat,
 *   pause:set, todos:setDone and every other "set to" write: they set a state, so twice is once.
 *
 * Not to be retried blindly: actions (they reach outside Perry) and writes that add something without an id
 * (todos:add, notes:jot). Show "Couldn't confirm: check, then try again" for those (WriteOutcomeUnknownError).
 *
 * Two devices. Writes are applied one at a time in the order they reach Perry; nothing is merged.
 *   - Approvals and questions: the first answer stands. A later one is told so and can show who answered:
 *     approvals:recent gives `decidedBy` (where) and `decidedByName` (which device, e.g. "Mani's iPhone"),
 *     and approvals:outcome gives the same for one approval. questions:answer refuses with
 *     "Already answered on Mani's iPhone." and userQuestions rows keep `answeredBy`.
 *   - Renames and settings: the last one to arrive stands (last write wins), for the whole field. renameChat
 *     takes `previous`, the title the device showed: when someone else renamed it since, the rename is refused
 *     with the current title, instead of silently replacing it.
 *
 * Freshness. Every answer from /api/backend/call carries `now` (the server's clock). A query's answer also carries
 * `at`, when it was read, and `etag`; BackendClient.asOf() gives "showing what Perry had at <time>", and
 * serverOffset the clock difference. Admission never shows a 429 to a person: the server queues a burst, and the
 * client waits a random moment and asks again until the call's own deadline.
 */

/** Who an answer came from, for "Answered on Mani's iPhone": where, and the device by id and by its name then. */
export type Decider = { by: "phone" | "desktop" | "dashboard"; device?: Id<"petDevices">; name?: string };

/** The calling device (server/devices.ts names it), or the dashboard. */
export async function deciderOf(ctx: Pick<QueryCtx, "db">, device: Id<"petDevices"> | undefined): Promise<Decider> {
  const row = device ? await ctx.db.get(device) : null;
  if (!row || (row.kind !== "phone" && row.kind !== "desktop")) return { by: "dashboard" };
  return { by: row.kind, device: row._id, name: row.name };
}

/** Whether a settled answer came from this same caller: its retry, not another device's. */
export const sameDecider = (recorded: { by?: string; device?: Id<"petDevices"> } | undefined, caller: Decider) =>
  Boolean(recorded) && recorded!.by === caller.by && recorded!.device === caller.device;

/** " on Mani's iPhone", " in the desktop app Studio", " from the dashboard": where an answer came from, for a sentence. */
export function whereAnswered(by: string | undefined, name: string | undefined): string {
  if (by === "phone") return name ? ` on ${name}` : " on a phone";
  if (by === "desktop") return name ? ` in the desktop app on ${name}` : " in the desktop app";
  if (by === "dashboard") return " from the dashboard";
  if (by === "telegram") return " on Telegram";
  if (by === "whatsapp") return " on WhatsApp";
  if (by === "terminal") return " in the terminal";
  return "";
}

