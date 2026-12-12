/**
 * The newest words of the chats opened last, kept on the phone (private-files.ts), so the app opened on one of them
 * shows it at once, and without a connection too. Only what was said: no files, no tool's output, no reasoning.
 *
 * Perry's vault can hide words the phone has kept. So every copy is deleted as soon as Perry says the vault changed, and
 * each time the change stream opens again, as a change may have gone by unheard; each is made again from Perry's next answer.
 * What was hidden while the app was closed, or out of reach of Perry, can still show until Perry answers.
 */
import { useEffect, useMemo } from "react";
import { functionName, type BackendClient } from "@/client/backend";
import { useConvex, useDropped } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { ChatMessage } from "@/convex/dashboard";
import type { Id } from "@/convex/_generated/dataModel";
import { clearKept, readKeptNow, writeKept } from "./kept";
import { clearPrivate, readPrivate, removePrivate, writePrivate } from "./private-files";
import { firstPage } from "./warm";

const MOST_CHATS = 5;
/** Of each: more than a screen of them, and no more than this many letters in all. */
const MOST_MESSAGES = 20;
const MOST_LETTERS = 30_000;
/** A reply that ends changes a chat a few times over. */
const WRITE_AFTER_MS = 500;

const MESSAGES = functionName(api.dashboard.getChatMessages);
/** Which chats, the last opened first: no words. */
const OPENED = "opened";
type Opened = { serverId: string; ids: string[] };
type KeptMessage = Pick<ChatMessage, "id" | "role" | "text" | "createdAt" | "runId" | "attachmentKey">;
type Kept = { serverId: string; messages: KeptMessage[] };
const NONE: ChatMessage[] = [];

/** The newest that fit, newest first as Perry sends them; one too long for what is left ends them, so none is missing in between. */
function newest(page: ChatMessage[]): KeptMessage[] {
  const kept: KeptMessage[] = [];
  let letters = 0;
  for (const { id, role, text, createdAt, runId, attachmentKey, pending } of page) {
    if (pending || !text) continue;
    letters += text.length;
    if (kept.length === MOST_MESSAGES || letters > MOST_LETTERS) break;
    kept.push({ id, role, text, createdAt, ...(runId ? { runId } : {}), ...(attachmentKey ? { attachmentKey } : {}) });
  }
  return kept;
}

/**
 * The app has just been opened: the change stream's first opening says nothing was missed that the phone could have heard,
 * so it doesn't delete the copies the chat on screen is about to show (the change stream opening again does).
 */
let coldStart = true;

/** The chat on screen, for the client in use; none between sessions. It returns how to stop keeping that chat. */
let opened: ((id: string) => () => void) | null = null;

/**
 * Keeps the copy of the chat on screen for as long as the session's client lasts, and no other chat is held in memory:
 * a chat left is written once more and let go, so the five on disk cost no memory. Returns how to stop.
 */
function keepMessages(client: BackendClient, { key, serverId }: { key: string; serverId: string }): () => void {
  const last = readKeptNow<Opened>(OPENED);
  let ids = last?.serverId === serverId && Array.isArray(last.ids) ? last.ids.slice(0, MOST_CHATS) : [];
  let closed = false;
  const write = (id: string) => {
    if (closed) return;
    const args = firstPage(key, id);
    const { loaded, error, value } = client.snapshot(MESSAGES, args);
    // An answer from before the vault changed is not kept: the next one is.
    if (!loaded || error || client.isOutlived(MESSAGES, args)) return;
    const messages = newest((value as { page: ChatMessage[] }).page);
    if (messages.length) writePrivate(id, { serverId, messages } satisfies Kept);
    else removePrivate(id);
  };
  const watch = (id: string) => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const later = () => { clearTimeout(timer); timer = setTimeout(() => write(id), WRITE_AFTER_MS); };
    const stop = client.subscribe(MESSAGES, firstPage(key, id), later, { background: true });
    later();
    return () => {
      clearTimeout(timer);
      write(id);
      stop();
    };
  };
  let firstOpening = coldStart && client.droppedSnapshot() === 0;
  coldStart = false;
  const stops = [client.subscribeDropped(() => {
    if (firstOpening) firstOpening = false;
    else clearPrivate();
  })];
  /** The chats on screen, the one on top last: a chat opened over another is kept while it shows, and the one under it again when it closes. */
  const screens: { id: string }[] = [];
  let leave: (() => void) | undefined;
  const show = () => {
    leave?.();
    leave = undefined;
    const top = screens[screens.length - 1];
    if (!top) return;
    if (ids[0] !== top.id) {
      ids = [top.id, ...ids.filter((other) => other !== top.id)];
      for (const old of ids.splice(MOST_CHATS)) removePrivate(old);
      writeKept(OPENED, { serverId, ids } satisfies Opened);
    }
    leave = watch(top.id);
  };
  const mine = (id: string) => {
    const screen = { id };
    screens.push(screen);
    show();
    return () => {
      const at = screens.indexOf(screen);
      if (at < 0) return;
      screens.splice(at, 1);
      // One that was under another is already not watched.
      if (at === screens.length) show();
    };
  };
  opened = mine;
  return () => {
    closed = true;
    if (opened === mine) opened = null;
    screens.length = 0;
    leave?.();
    for (const stop of stops) stop();
  };
}

export function useKeepMessages(server: { key: string; serverId: string }) {
  const client = useConvex();
  const { key, serverId } = server;
  useEffect(() => keepMessages(client, { key, serverId }), [client, key, serverId]);
}

/** The chat on screen is among those kept, and the last opened. `there`: Perry has it. */
export function useOpenedChat(id: string | undefined, there: boolean) {
  const client = useConvex();
  useEffect(() => (id && there ? opened?.(id) : undefined), [client, id, there]);
}

/** What was kept of a chat, newest first, for its screen until Perry's answer comes; nothing once the vault has changed. */
export function useKeptMessages(serverId: string, key: string, id: Id<"conversations"> | undefined): ChatMessage[] {
  const client = useConvex();
  useDropped();
  const generation = client.chatCacheGeneration;
  const kept = useMemo(() => {
    const copy = id && !client.snapshot(MESSAGES, firstPage(key, id)).loaded ? readPrivate<Kept>(id) : null;
    return { generation: client.chatCacheGeneration, messages: copy?.serverId === serverId && Array.isArray(copy.messages) ? copy.messages.map((message) => ({ ...message, attachments: [] })) : NONE };
  }, [client, serverId, key, id]);
  return kept.generation === generation ? kept.messages : NONE;
}

export function clearKeptMessages() {
  clearPrivate();
  clearKept(OPENED);
}
