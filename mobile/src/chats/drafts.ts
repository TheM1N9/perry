/**
 * What was typed or attached and not sent, per chat ("new" for a chat not made yet, "to-do" for the box on To-dos). Kept on the phone, so it is still
 * there after leaving the chat or closing the app, and forgotten on unpairing. Bounded: the oldest goes first.
 */
import { moved, onPhone, type LocalFile } from "./files";
import { clearKept, readKeptNow, writeKept } from "./kept";

/** `literal`: a to-do whose words hold no time ("Use text only"). */
export type Draft = { text: string; files: LocalFile[]; literal?: boolean };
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
  held = { serverId, drafts: new Map(kept?.serverId === serverId && Array.isArray(kept.drafts) ? kept.drafts.map(([chat, draft]) => [chat, { ...draft, files: draft.files.map(moved) }]) : []) };
  return held.drafts;
}

export function readDraft(serverId: string, chat: string): Draft {
  const draft = draftsOf(serverId).get(chat);
  // A photo or file can have been cleared from the phone's cache since.
  return { text: draft?.text ?? "", files: draft?.files.filter((file) => onPhone(file.uri)) ?? [], ...(draft?.literal ? { literal: true } : {}) };
}

/** The draft as it is held now, the same object until it changes. */
export const heldDraft = (serverId: string, chat: string) => held?.serverId === serverId ? held.drafts.get(chat) : undefined;

export function keepDraft(serverId: string, chat: string, draft: Draft) {
  const drafts = draftsOf(serverId);
  drafts.delete(chat);
  if (draft.text || draft.files.length) drafts.set(chat, draft);
  if (drafts.size > MAX_DRAFTS) drafts.delete(drafts.keys().next().value!);
  clearTimeout(timer);
  timer = setTimeout(flushDrafts, WRITE_AFTER_MS);
}

/** The composers open on each chat's draft, the newest last, so a photo picked before one opened reaches it. A chat can be open twice, one over another. */
const boxes = new Map<string, Array<(files: LocalFile[], text?: string) => void>>();

/** Called by a chat's composer while it shows; returns how to stop. */
export function openBox(chat: string, add: (files: LocalFile[], text?: string) => void): () => void {
  boxes.set(chat, [...boxes.get(chat) ?? [], add]);
  return () => {
    const left = boxes.get(chat)?.filter((box) => box !== add);
    if (left?.length) boxes.set(chat, left);
    else boxes.delete(chat);
  };
}

/** What is typed and what was added after it, on lines of their own. */
export const joinText = (typed: string, added: string | null | undefined) => [typed.trimEnd(), added?.trim()].filter(Boolean).join("\n");

/** Files (and, from a share, words) for a chat: into the composer open on it, or its draft when it was left meanwhile. */
export function addToDraft(serverId: string, chat: string, files: LocalFile[], most: number, text?: string | null) {
  // Unpaired, or paired with another Perry, while they were picked: there is no draft to add to.
  if (held?.serverId !== serverId) return;
  const box = boxes.get(chat)?.at(-1);
  if (box) return box(files, text ?? undefined);
  const draft = readDraft(serverId, chat);
  keepDraft(serverId, chat, { text: joinText(draft.text, text), files: [...draft.files, ...files].slice(0, most) });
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
