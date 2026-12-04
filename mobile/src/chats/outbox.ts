/**
 * Messages this phone is sending, until the chat lists them. Each has one
 * requestId from the moment it is written: it is the message's key (how the
 * chat's own copy is recognised), the send's idempotency key (dashboard.sendChat
 * keeps a receipt), and, for a new chat, what createChat dedupes on. So a
 * retry, after a lost connection or the app going to the background, sends
 * nothing twice: uploads already attached are kept, and a send whose answer
 * was lost is checked with sendReceipt before anything is sent again.
 *
 * One outbox per backend client, so it goes with the session (unpairing).
 * An entry leaves when the chat lists its message or the owner discards it.
 */
import { useSyncExternalStore } from "react";
import { BackendError, WriteOutcomeUnknownError, type BackendClient } from "@/client/backend";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { attachStorage } from "./contract";
import { uploadFile, type LocalFile } from "./files";

export type Stage = "uploading" | "creating" | "sending" | "checking" | "sent" | "failed";

export type Outgoing = {
  requestId: string;
  /** null until createChat has answered for a new chat; createId makes that call safe to repeat. */
  chatId: Id<"conversations"> | null;
  createId?: string;
  text: string;
  files: LocalFile[];
  /** Per file: its upload address (kept for a retry), then its attachment once attached. */
  uploads: Array<{ ticket?: string; storageId?: Id<"_storage">; attachmentId?: Id<"chatAttachments"> }>;
  stage: Stage;
  upload?: { index: number; total: number };
  error?: string;
  /** Failed because the connection went, not because Perry refused: tried again once it is back. */
  transient?: boolean;
  /** Was sent while a reply ran, so it steers that reply (or waits its turn). */
  duringReply: boolean;
  at: number;
};

const MAX_ENTRIES = 50;

export function newRequestId(): string {
  const c = globalThis.crypto as Crypto | undefined;
  if (typeof c?.randomUUID === "function") return c.randomUUID();
  const bytes = new Uint8Array(16);
  if (typeof c?.getRandomValues === "function") c.getRandomValues(bytes);
  else for (let i = 0; i < 16; i++) bytes[i] = Math.floor(Math.random() * 256);
  bytes[6] = (bytes[6]! & 0x0f) | 0x40;
  bytes[8] = (bytes[8]! & 0x3f) | 0x80;
  const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, "0")).join("");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}

/** Waits until the change stream is connected again (the connection's own retries bring it back), or the signal aborts. */
function connected(client: BackendClient, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (client.connectionSnapshot() === "connected" || signal.aborted) return resolve();
    const done = () => { stop(); signal.removeEventListener("abort", done); resolve(); };
    const stop = client.subscribeConnection(() => { if (client.connectionSnapshot() === "connected") done(); });
    signal.addEventListener("abort", done);
  });
}

const transport = (error: unknown) => !(error instanceof BackendError) || error instanceof WriteOutcomeUnknownError || [0, 502, 503, 504].includes(error.status);
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export class Outbox {
  private items: Outgoing[] = [];
  private listeners = new Set<() => void>();
  private running = new Map<string, AbortController>();
  private stopConnection: () => void;
  closed = false;

  constructor(private readonly client: BackendClient, private readonly key: string) {
    // Back online: what failed only for want of a connection goes again, once.
    this.stopConnection = client.subscribeConnection(() => {
      if (client.connectionSnapshot() !== "connected") return;
      for (const item of this.items) if (item.stage === "failed" && item.transient) this.retry(item.requestId);
    });
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.items;

  private set(requestId: string, change: Partial<Outgoing>) {
    this.items = this.items.map((item) => item.requestId === requestId ? { ...item, ...change } : item);
    for (const listener of this.listeners) listener();
  }

  private get(requestId: string) { return this.items.find((item) => item.requestId === requestId); }

  /** Queue a message and start sending it. Returns its requestId. */
  send(entry: { chatId: Id<"conversations"> | null; text: string; files: LocalFile[]; duringReply: boolean }): string {
    const requestId = newRequestId();
    const item: Outgoing = {
      requestId, chatId: entry.chatId, ...(entry.chatId ? {} : { createId: newRequestId() }), text: entry.text, files: entry.files,
      uploads: entry.files.map(() => ({})), stage: entry.files.length ? "uploading" : entry.chatId ? "sending" : "creating", duringReply: entry.duringReply, at: Date.now(),
    };
    // Too many: the oldest that is not on its way (sent, or failed) makes room.
    const idle = this.items.length >= MAX_ENTRIES ? this.items.find((other) => !this.running.has(other.requestId)) : undefined;
    this.items = [...this.items.filter((other) => other !== idle), item];
    for (const listener of this.listeners) listener();
    void this.deliver(requestId);
    return requestId;
  }

  retry(requestId: string) {
    const item = this.get(requestId);
    if (!item || this.running.has(requestId) || item.stage !== "failed") return;
    this.set(requestId, { error: undefined, transient: false, stage: "sending" });
    void this.deliver(requestId);
  }

  /** Remove a message: one not sent, or one the chat now lists. */
  discard(requestId: string) {
    this.running.get(requestId)?.abort();
    this.running.delete(requestId);
    this.items = this.items.filter((item) => item.requestId !== requestId);
    for (const listener of this.listeners) listener();
  }

  close() {
    this.closed = true;
    this.stopConnection();
    for (const controller of this.running.values()) controller.abort();
    this.running.clear();
    this.listeners.clear();
  }

  private async deliver(requestId: string) {
    const controller = new AbortController();
    this.running.set(requestId, controller);
    const { signal } = controller;
    const { client, key } = this;
    try {
      let item = this.get(requestId)!;
      // A new chat first: createChat with the same createId returns the chat it made before.
      if (!item.chatId) {
        this.set(requestId, { stage: "creating" });
        const chatId = await client.mutation(api.dashboard.createChat, { key, requestId: item.createId });
        signal.throwIfAborted();
        this.set(requestId, { chatId });
        item = this.get(requestId)!;
      }
      const chatId = item.chatId!;
      for (const [index, file] of item.files.entries()) {
        if (item.uploads[index]?.attachmentId) continue;
        this.set(requestId, { stage: "uploading", upload: { index: index + 1, total: item.files.length } });
        let { ticket, storageId } = item.uploads[index] ?? {};
        if (!storageId) {
          for (let attempt = 0; ; attempt++) {
            ticket ??= await client.mutation(api.dashboard.generateUploadUrl, { key });
            this.setUpload(requestId, index, { ticket });
            const uploaded = await uploadFile(client.resolve(ticket), file, signal);
            // An address used or expired (an hour) is replaced; anything else is the file's own problem.
            if (uploaded.kind === "expired" && attempt === 0) { ticket = undefined; continue; }
            if (uploaded.kind !== "ok") throw new BackendError(uploaded.error, uploaded.kind === "expired" ? 403 : 0);
            storageId = uploaded.storageId as Id<"_storage">;
            break;
          }
          this.setUpload(requestId, index, { storageId });
        }
        signal.throwIfAborted();
        const attachmentId = await client.mutation(attachStorage, { key, conversationId: chatId, messageKey: requestId, storageId, name: file.name, mime: file.mime });
        this.setUpload(requestId, index, { attachmentId });
        item = this.get(requestId)!;
      }
      signal.throwIfAborted();
      this.set(requestId, { stage: "sending", upload: undefined });
      const args = { key, id: chatId, text: item.text, requestId, messageKey: requestId, mode: "auto" as const,
        attachmentIds: item.uploads.map((upload) => upload.attachmentId!).filter(Boolean) };
      try {
        await client.mutation(api.dashboard.sendChat, args);
      } catch (error) {
        if (!transport(error)) throw error;
        // The answer was lost (or a gateway in front of Perry gave up): it may have been sent. Asked once the connection is back, never guessed.
        this.set(requestId, { stage: "checking" });
        for (;;) {
          await connected(client, signal);
          signal.throwIfAborted();
          try {
            if (!await client.query(api.dashboard.sendReceipt, { key, id: chatId, requestId })) await client.mutation(api.dashboard.sendChat, args);
            break;
          } catch (again) {
            if (!transport(again)) throw again;
            await new Promise((resolve) => setTimeout(resolve, 2_000));
          }
        }
      }
      if (!signal.aborted) this.set(requestId, { stage: "sent" });
    } catch (error) {
      if (signal.aborted) return;
      this.set(requestId, { stage: "failed", error: message(error), transient: transport(error) });
    } finally {
      if (this.running.get(requestId) === controller) this.running.delete(requestId);
    }
  }

  private setUpload(requestId: string, index: number, change: Outgoing["uploads"][number]) {
    const item = this.get(requestId);
    if (!item) return;
    this.set(requestId, { uploads: item.uploads.map((upload, at) => at === index ? { ...upload, ...change } : upload) });
  }
}

const outboxes = new WeakMap<BackendClient, Outbox>();

/** The session's outbox. The chats tab closes it when the session ends ((chats)/_layout.tsx); it is forgotten with its client. */
export function outboxFor(client: BackendClient, key: string): Outbox {
  let outbox = outboxes.get(client);
  if (!outbox || outbox.closed) {
    outbox = new Outbox(client, key);
    outboxes.set(client, outbox);
  }
  return outbox;
}

export function useOutbox(outbox: Outbox): Outgoing[] {
  return useSyncExternalStore(outbox.subscribe, outbox.snapshot, outbox.snapshot);
}
