/**
 * What was typed or attached and not sent, per chat ("new" for a chat not made yet). Kept on the phone, so it is still
 * there after leaving the chat or closing the app, and forgotten on unpairing. Bounded: the oldest goes first.
 */
import { onPhone, type LocalFile } from "./files";
import { clearKept, readKeptNow, writeKept } from "./kept";

export type Draft = { text: string; files: LocalFile[] };
type Kept = { serverId: string; drafts: Array<[string, Draft]> };

const KEPT = "drafts";
const MAX_DRAFTS = 50;
/** Typing pauses this long before it is written to the phone; leaving the app writes it at once (flushDrafts). */
const WRITE_AFTER_MS = 400;

/** The paired Perry's drafts; another Perry's replace them. */
let held: { serverId: string; drafts: Map<string, Draft> } | null = null;
let timer: ReturnType<typeof setTimeout> | undefined;

function draftsOf(serverId: string): Map<string, Draft> {
  if (held?.serverId === serverId) return held.drafts;
  clearTimeout(timer);
  timer = undefined;
  const kept = readKeptNow<Kept>(KEPT);
  held = { serverId, drafts: new Map(kept?.serverId === serverId && Array.isArray(kept.drafts) ? kept.drafts : []) };
  return held.drafts;
}

export function readDraft(serverId: string, chat: string): Draft {
  const draft = draftsOf(serverId).get(chat);
  // A photo or file can have been cleared from the phone's cache since.
  return { text: draft?.text ?? "", files: draft?.files.filter((file) => onPhone(file.uri)) ?? [] };
}

export function keepDraft(serverId: string, chat: string, draft: Draft) {
  const drafts = draftsOf(serverId);
  drafts.delete(chat);
  if (draft.text || draft.files.length) drafts.set(chat, draft);
  if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
  clearTimeout(timer);
  timer = setTimeout(flushDrafts, WRITE_AFTER_MS);
}

/** Writes what is waiting to be written, as the app leaves the screen. */
export function flushDrafts() {
  if (timer === undefined) return;
  clearTimeout(timer);
  timer = undefined;
  if (held) writeKept(KEPT, { serverId: held.serverId, drafts: [...held.drafts] } satisfies Kept);
}

export function clearDrafts() {
  clearTimeout(timer);
  timer = undefined;
  held = null;
  clearKept(KEPT);
}
