/**
 * Messages this phone is sending, until the chat lists them. Each has one
 * requestId from the moment it is written: it is the message's key (how the
 * chat's own copy is recognised), the send's idempotency key (dashboard.sendChat
 * keeps a receipt), and, for a new chat, what createChat dedupes on. So a
 * retry, after a lost connection or the app going to the background, sends
 * nothing twice: uploads already attached are kept, and a send whose answer
 * was lost is checked with sendReceipt before anything is sent again.
 *
 * One outbox per paired server and key, so it goes with the session (unpairing)
 * but not with the client: the session swaps its client when the phone moves to
 * another of the server's addresses, and what was on its way goes on over the
 * new one. An entry leaves when the chat lists its message or the owner discards it.
 *
 * Written without a connection, a message waits and goes once Perry is back, a
 * chat's in the order they were written. What is not yet sent is also kept on the
 * phone (kept.ts): one that waited still waits after a restart, while one the app
 * was closed in the middle of sending shows as not sent, with Retry (E50); one
 * that did reach Perry (sendReceipt says so) is not offered again.
 */
import { useSyncExternalStore } from "react";
import { BackendError, WriteOutcomeUnknownError, type BackendClient } from "@/client/backend";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { attachStorage } from "./contract";
import { dropOwnCopy, moved, uploadFile, type LocalFile } from "./files";
import { clearKept, readKept, writeKept } from "./kept";
import type { Picks } from "./picks";

export type Stage = "uploading" | "creating" | "sending" | "checking" | "sent" | "failed";

export type Outgoing = {
  requestId: string;
  /** null until createChat has answered for a new chat; createId makes that call safe to repeat. */
  chatId: Id<"conversations"> | null;
  createId?: string;
  text: string;
  /** What it takes along for a new chat: its project, model, thinking, access and computer (picks.ts). Once the chat is made they are the chat's (`unsent`). */
  picks?: Picks;
  files: LocalFile[];
  /** Per file: its upload address (kept for a retry), then its attachment once attached. */
  uploads: Array<{ ticket?: string; storageId?: Id<"_storage">; attachmentId?: Id<"chatAttachments"> }>;
  stage: Stage;
  upload?: { index: number; total: number };
  error?: string;
  /** Failed for want of a connection, not because Perry refused: it waits, and goes once the connection is back. */
  transient?: boolean;
  /** How often it was cut off while the connection stood. */
  tries?: number;
  /** Was sent while a reply ran, so it steers that reply (or waits its turn). */
  duringReply: boolean;
  at: number;
};

const MAX_ENTRIES = 50;
/** An upload cut off by the connection is tried again on the same address this many more times, this long apart, before the message shows failed (E35). */
const UPLOAD_RETRIES_MS = [1_000, 3_000];
/** A message cut off while the connection stands is tried again after this long, then twice that, and so on; after the last it shows as not sent, with why. */
const RETRY_MS = 5_000;
const RETRIES = 4;
/** Whether Perry has a message is asked again this long after the connection cut the question off. */
const ASK_AGAIN_MS = 2_000;
const KEPT = "outbox";
const INTERRUPTED = "The app closed before this was sent.";
type Kept = { serverId: string; items: Outgoing[]; unsent?: Array<[Id<"conversations">, Picks]> };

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

function pause(ms: number, signal: AbortSignal) {
  return new Promise<void>((resolve) => {
    if (signal.aborted) return resolve();
    const done = () => { clearTimeout(timer); signal.removeEventListener("abort", done); resolve(); };
    const timer = setTimeout(done, ms);
    signal.addEventListener("abort", done);
  });
}

/** The connection, not Perry, failed. A success whose body broke off comes as WriteOutcomeUnknownError. */
const transport = (error: unknown) => !(error instanceof BackendError) || error instanceof WriteOutcomeUnknownError
  || [0, 502, 503, 504].includes(error.status);
/** Nothing is wrong with the message: it goes by itself once the phone reaches Perry. */
export const isWaiting = (item: Outgoing) => item.stage === "failed" && Boolean(item.transient);
/** Neither with Perry nor given up: what is written after it in the same chat goes after it. */
const isPending = (item: Outgoing) => item.stage !== "sent" && (item.stage !== "failed" || Boolean(item.transient));
const chatOf = (item: Outgoing) => item.chatId ?? item.requestId;
const message = (error: unknown) => error instanceof Error ? error.message : String(error);

export class Outbox {
  private items: Outgoing[] = [];
  /**
   * What chats made here were picked with and Perry doesn't have yet: it goes with the first message that reaches each,
   * also when an earlier one was refused or removed. The oldest go past MAX_ENTRIES.
   */
  private unsent = new Map<Id<"conversations">, Picks>();
  /** Chats with a message the app was closed in the middle of sending, until Perry says whether it has it, and with it what the chat was picked with: the rest wait for that. */
  private unsure = new Set<string>();
  /** Settings being changed in Perry, by chat and name, with what to put back should it refuse: the newest change of each. */
  private changing = new Map<string, { was: unknown }>();
  private listeners = new Set<() => void>();
  private running = new Map<string, AbortController>();
  private stopConnection = () => {};
  private client!: BackendClient;
  /** Ends with the outbox: what waits for a connection stops waiting. */
  private life = new AbortController();
  closed = false;

  constructor(readonly id: string, private readonly serverId: string, private readonly key: string, client: BackendClient) {
    this.attach(client);
    void this.restore();
  }

  /** What the last launch left unsent comes back: waiting, if it waited for a connection (or for Perry's word on it, its answer lost), else as not sent; each one that reached Perry after all is marked sent. */
  private async restore() {
    const kept = await readKept<Kept>(KEPT);
    if (this.closed || kept?.serverId !== this.serverId || !Array.isArray(kept.items)) return;
    this.unsent = new Map([...(Array.isArray(kept.unsent) ? kept.unsent : []), ...this.unsent]);
    const known = new Set(this.items.map((item) => item.requestId));
    const back = kept.items.filter((item) => !known.has(item.requestId) && item.stage !== "sent")
      .map((item): Outgoing => ({ ...item, files: item.files.map(moved), stage: "failed", error: item.stage === "failed" && item.error ? item.error : INTERRUPTED, transient: isWaiting(item) || item.stage === "checking", upload: undefined }));
    const all = [...back, ...this.items];
    // Too many: the oldest given up make room, never one that still goes.
    let over = all.length - MAX_ENTRIES;
    this.items = all.filter((item) => isPending(item) || over-- <= 0);
    this.changed();
    const asking = new Set(kept.items.filter((item) => item.stage === "checking").map((item) => item.requestId));
    const interrupted = back.filter((item) => item.chatId && (!item.transient || asking.has(item.requestId)));
    for (const chatId of new Set(interrupted.map((item) => item.chatId!))) {
      this.unsure.add(chatId);
      void Promise.all(interrupted.filter((item) => item.chatId === chatId).map((item) => this.confirm(item.requestId, chatId))).then(() => {
        this.unsure.delete(chatId);
        if (!this.closed && this.client.connectionSnapshot() === "connected") this.retryTransient(chatId);
      });
    }
    // The connection may have come before what was kept was read.
    if (this.client.connectionSnapshot() === "connected") this.retryTransient();
  }

  /** Asks Perry whether it has a message, until it answers, or the message is sent again meanwhile. One removed meanwhile may have taken its chat's picks along already. */
  private async confirm(requestId: string, chatId: Id<"conversations">) {
    for (;;) {
      await this.connected(this.life.signal);
      const item = this.get(requestId);
      if (this.closed || (item && item.stage !== "failed")) return;
      try {
        const sent = await this.client.query(api.dashboard.sendReceipt, { key: this.key, id: chatId, requestId });
        if (sent && !this.closed && !this.get(requestId) && this.unsent.delete(chatId)) this.changed();
        if (sent && this.get(requestId)?.stage === "failed" && !this.running.has(requestId)) this.reached(requestId, chatId);
        return;
      } catch (error) {
        // Perry won't say: it stays not sent, and Retry asks again (sendChat keeps one message per requestId).
        if (!transport(error)) return;
        await pause(ASK_AGAIN_MS, this.life.signal);
      }
    }
  }

  /** What waits for the connection, looked at again as it comes and as the client is replaced. */
  private waking = new Set<() => void>();

  /** Waits until the change stream is connected, over whichever client the session has by then, or the signal aborts. */
  private connected(signal: AbortSignal) {
    return new Promise<void>((resolve) => {
      const there = () => this.client.connectionSnapshot() === "connected";
      if (there() || signal.aborted) return resolve();
      const done = () => { this.waking.delete(look); signal.removeEventListener("abort", done); resolve(); };
      const look = () => { if (there()) done(); };
      this.waking.add(look);
      signal.addEventListener("abort", done);
    });
  }

  connectedNow = () => this.client.connectionSnapshot() === "connected";

  /** Tell the screens, and keep what is not yet sent for the next launch. */
  private changed() {
    for (const listener of this.listeners) listener();
    if (this.closed) return;
    const items = this.items.filter((item) => item.stage !== "sent");
    writeKept(KEPT, { serverId: this.serverId, items, unsent: [...this.unsent] } satisfies Kept);
  }

  /** Perry has it, and with it what its chat was picked with: shown from here until the chat lists the message, sent with no other. */
  private reached(requestId: string, chatId: Id<"conversations">) {
    const picks = this.unsent.get(chatId);
    this.unsent.delete(chatId);
    this.set(requestId, { stage: "sent", error: undefined, ...(picks ? { picks } : {}) });
  }

  /** What a chat was picked with, until Perry shows it. */
  picksOf(chatId: Id<"conversations">): Picks | undefined {
    return this.unsent.get(chatId) ?? this.items.find((item) => item.chatId === chatId && item.picks)?.picks;
  }

  /** The session's client now. Sends cut short by the old one, and those that failed for want of a connection, go again over it. */
  attach(client: BackendClient) {
    if (this.closed || client === this.client) return;
    this.stopConnection();
    this.client = client;
    // Back online: what failed only for want of a connection goes again, once.
    this.stopConnection = client.subscribeConnection(() => {
      if (client.connectionSnapshot() !== "connected") return;
      for (const look of this.waking) look();
      // Another connection, another count of how often it was cut off.
      this.items = this.items.map((item) => isWaiting(item) && item.tries ? { ...item, tries: 0 } : item);
      this.retryTransient();
    });
    for (const look of this.waking) look();
    if (client.connectionSnapshot() === "connected") this.retryTransient();
  }

  /** The chats whose waiting messages are going now. */
  private rounds = new Set<string>();

  /** Each chat's one after another, so they arrive in the order they were written; one that still can't go holds up the rest of its chat. */
  private retryTransient(only?: string) {
    for (const chat of new Set(this.items.filter(isWaiting).map(chatOf))) {
      if (only !== undefined && chat !== only) continue;
      // One of it is on its way: the rest go once that is settled (deliver).
      if (this.unsure.has(chat) || this.rounds.has(chat) || this.items.some((item) => chatOf(item) === chat && this.running.has(item.requestId))) continue;
      this.rounds.add(chat);
      void (async () => {
        try {
          for (let next; (next = this.items.find((item) => isWaiting(item) && chatOf(item) === chat));) {
            await this.again(next.requestId);
            const after = this.get(next.requestId);
            if (after && isPending(after)) return;
          }
        } finally { this.rounds.delete(chat); }
      })();
    }
  }

  subscribe = (listener: () => void) => { this.listeners.add(listener); return () => { this.listeners.delete(listener); }; };
  snapshot = () => this.items;

  private set(requestId: string, change: Partial<Outgoing>) {
    this.items = this.items.map((item) => item.requestId === requestId ? { ...item, ...change } : item);
    this.changed();
  }

  private get(requestId: string) { return this.items.find((item) => item.requestId === requestId); }

  /** Queue a message and start sending it. Returns its requestId. */
  send(entry: { chatId: Id<"conversations"> | null; text: string; files: LocalFile[]; duringReply: boolean; picks?: Picks }): string {
    const requestId = newRequestId();
    if (this.closed) return requestId;
    const item: Outgoing = {
      requestId, chatId: entry.chatId, ...(entry.chatId ? {} : { createId: newRequestId() }), text: entry.text, files: entry.files, ...(entry.picks ? { picks: entry.picks } : {}),
      uploads: entry.files.map(() => ({})), stage: entry.files.length ? "uploading" : entry.chatId ? "sending" : "creating", duringReply: entry.duringReply, at: Date.now(),
    };
    // Without a connection it waits; behind others of its chat it waits its turn, so it can't overtake them.
    const online = this.client.connectionSnapshot() === "connected";
    const waits = !online || (entry.chatId !== null && this.unsure.has(entry.chatId)) || this.items.some((other) => entry.chatId !== null && other.chatId === entry.chatId && isPending(other));
    if (waits) Object.assign(item, { stage: "failed", transient: true } satisfies Partial<Outgoing>);
    // Too many: the oldest sent one makes room, else the oldest given up; never one that still goes.
    const idle = this.items.length < MAX_ENTRIES ? undefined : this.items.find((other) => other.stage === "sent") ?? this.items.find((other) => !isPending(other));
    this.items = [...this.items.filter((other) => other !== idle), item];
    this.changed();
    if (!waits) void this.deliver(requestId);
    // One before it that was cut off has its own time to be tried again.
    else if (online && !this.items.some((other) => chatOf(other) === chatOf(item) && isWaiting(other) && other.tries)) this.retryTransient(chatOf(item));
    return requestId;
  }

  /** The owner's Retry: it goes in its chat's turn, or waits for the connection. */
  retry(requestId: string) {
    const item = this.get(requestId);
    if (this.closed || item?.stage !== "failed") return;
    this.set(requestId, { tries: 0, error: undefined, transient: true });
    if (this.client.connectionSnapshot() === "connected") this.retryTransient(chatOf(item));
  }

  /** The chats whose settings are being changed in Perry: a message goes once Perry has answered, so it takes along what stands then. */
  private settling = new Map<Id<"conversations">, Promise<unknown>>();

  /**
   * The owner changes these settings of a chat in Perry. Where Perry doesn't have yet what the chat was picked with, the
   * change stands and not the picks; refused, they are put back, unless a newer change took their place meanwhile.
   */
  insteadOfPicks(chatId: Id<"conversations">, names: ReadonlyArray<keyof Picks>, change: () => Promise<unknown>): Promise<void> {
    const done = this.changePicks(chatId, names, change);
    const all: Promise<unknown> = Promise.allSettled([this.settling.get(chatId), done]).then(() => { if (this.settling.get(chatId) === all) this.settling.delete(chatId); });
    this.settling.set(chatId, all);
    return done;
  }

  private async changePicks(chatId: Id<"conversations">, names: ReadonlyArray<keyof Picks>, change: () => Promise<unknown>): Promise<void> {
    const had = this.picksOf(chatId);
    if (!had) { await change(); return; }
    const edit = (next: (picks: Picks) => Picks) => {
      const picks = this.unsent.get(chatId);
      if (picks) this.unsent.set(chatId, next(picks));
      this.items = this.items.map((item) => item.chatId === chatId && item.picks ? { ...item, picks: next(item.picks) } : item);
      this.changed();
    };
    const mine = names.map((name) => {
      const at = `${chatId}:${name}`;
      const entry = { was: had[name] ?? this.changing.get(at)?.was };
      this.changing.set(at, entry);
      return { name, at, entry };
    });
    const without = (picks: Picks): Picks => Object.fromEntries(Object.entries(picks).filter(([name]) => !names.includes(name as keyof Picks)));
    edit(without);
    try {
      await change();
      // Perry has this one: a newer change it refuses goes back to it, not to the picks.
      for (const { at, entry } of mine) { const newest = this.changing.get(at); if (newest && newest !== entry) newest.was = undefined; }
      // A newer one refused meanwhile put them back.
      edit(without);
    } catch (error) {
      const back = mine.filter(({ at, entry }) => this.changing.get(at) === entry && entry.was !== undefined);
      if (back.length) edit((picks) => ({ ...Object.fromEntries(back.map(({ name, entry }) => [name, entry.was])), ...picks }));
      throw error;
    } finally {
      for (const { at, entry } of mine) if (this.changing.get(at) === entry) this.changing.delete(at);
    }
  }

  private async again(requestId: string) {
    const item = this.get(requestId);
    if (this.closed || !item || this.running.has(requestId) || item.stage !== "failed") return;
    this.set(requestId, { error: undefined, transient: false, stage: "sending" });
    await this.deliver(requestId);
  }

  /** The chat lists it: Perry has it, and its own copy here goes. */
  listed(requestId: string) {
    const chatId = this.get(requestId)?.chatId;
    // Sent, its picks went with it already; any there now would be another's.
    if (chatId && this.get(requestId)?.stage !== "sent") this.unsent.delete(chatId);
    this.discard(requestId);
  }

  /**
   * Remove a message. What its chat was picked with stays for the next one, and those that waited behind it go. So do
   * the copies of its files the app made for itself (a picked photo, a voice note): Perry has them, or the owner took
   * the message back.
   */
  discard(requestId: string) {
    const item = this.get(requestId);
    this.running.get(requestId)?.abort();
    this.running.delete(requestId);
    this.items = this.items.filter((other) => other !== item);
    this.changed();
    for (const file of item?.files ?? []) dropOwnCopy(file.uri);
    if (item && !this.closed && this.client.connectionSnapshot() === "connected") this.retryTransient(chatOf(item));
  }

  /** The session ended (unpairing, or another server): nothing more is sent, and nothing kept for the next launch. */
  close() {
    if (this.closed) return;
    this.closed = true;
    this.life.abort();
    clearKept(KEPT);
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
        const { projectId } = item.picks ?? {};
        const make = (inIt: Pick<Picks, "projectId">) => client.mutation(api.dashboard.createChat, { key, requestId: item.createId, ...inIt });
        // Its project deleted meanwhile, the chat is in none, as the project's other chats are.
        const chatId = await make(projectId ? { projectId } : {}).catch((error: unknown) => {
          if (!projectId || transport(error) || !/project was deleted|should be an id in/i.test(message(error))) throw error;
          return make({});
        });
        signal.throwIfAborted();
        if (item.picks) {
          this.unsent.set(chatId, item.picks);
          if (this.unsent.size > MAX_ENTRIES) this.unsent.delete(this.unsent.keys().next().value!);
        }
        this.set(requestId, { chatId, picks: undefined });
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
            const uploaded = await this.upload(client.resolve(ticket), file, signal);
            // An address used or expired (an hour) is replaced; anything else is the file's own problem.
            if (uploaded.kind === "expired" && attempt === 0) { ticket = undefined; continue; }
            if (uploaded.kind !== "ok") throw new BackendError(uploaded.error, uploaded.kind === "expired" ? 403 : uploaded.status);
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
      const attachmentIds = item.uploads.map((upload) => upload.attachmentId!).filter(Boolean);
      // The picks are read for each try: the chat's settings can be changed meanwhile (insteadOfPicks). It was made in its project.
      const sendOver = async (over: BackendClient) => {
        for (let change; (change = this.settling.get(chatId));) await change;
        signal.throwIfAborted();
        const { projectId: _made, ...picks } = this.unsent.get(chatId) ?? {};
        await over.mutation(api.dashboard.sendChat, { key, id: chatId, text: item.text, requestId, messageKey: requestId, mode: "auto", ...picks, attachmentIds });
      };
      try {
        await sendOver(client);
      } catch (error) {
        if (!transport(error)) throw error;
        // The answer was lost (or a gateway in front of Perry gave up): it may have been sent. Asked once the connection is back, never guessed.
        this.set(requestId, { stage: "checking" });
        for (;;) {
          // The session's client may have changed meanwhile: asked over the one in use.
          await this.connected(signal);
          signal.throwIfAborted();
          try {
            if (!await this.client.query(api.dashboard.sendReceipt, { key, id: chatId, requestId })) await sendOver(this.client);
            break;
          } catch (again) {
            if (!transport(again)) throw again;
            await pause(ASK_AGAIN_MS, signal);
          }
        }
      }
      if (!signal.aborted) this.reached(requestId, chatId);
    } catch (error) {
      if (signal.aborted) return;
      const replaced = this.client !== client;
      const cutOff = !replaced && transport(error) && client.connectionSnapshot() === "connected";
      const tries = (this.get(requestId)?.tries ?? 0) + (cutOff ? 1 : 0);
      this.set(requestId, { stage: "failed", error: message(error), tries: replaced ? 0 : tries, transient: replaced || (transport(error) && tries <= RETRIES) });
      // Cut short by a client the session has replaced: on over the new one (from where it got to), now or once that is connected.
      if (replaced) queueMicrotask(() => { if (this.client.connectionSnapshot() === "connected") void this.again(requestId); });
      // Cut off while the connection stands (a gateway in front of Perry): no reconnect will come to send it, so it is tried again shortly.
      else if (cutOff && tries <= RETRIES) {
        void pause(RETRY_MS * 2 ** (tries - 1), this.life.signal).then(() => {
          const now = this.get(requestId);
          // Tried again meanwhile, it has its own next time.
          if (now && now.tries === tries && this.client.connectionSnapshot() === "connected") this.retryTransient(chatOf(now));
        });
      }
    } finally {
      if (this.running.get(requestId) === controller) this.running.delete(requestId);
      // Settled, one way or the other: what was written after it in its chat goes now. Gone, discard saw to that.
      const after = this.get(requestId);
      if (!this.closed && after && !isPending(after) && this.client.connectionSnapshot() === "connected") queueMicrotask(() => this.retryTransient(chatOf(after)));
    }
  }

  /** One file to its address; cut off by the connection, sent again to the same address, a few times. */
  private async upload(url: string, file: LocalFile, signal: AbortSignal) {
    for (let attempt = 0; ; attempt++) {
      try {
        return await uploadFile(url, file, signal);
      } catch (error) {
        signal.throwIfAborted();
        if (attempt >= UPLOAD_RETRIES_MS.length) throw error;
        await pause(UPLOAD_RETRIES_MS[attempt]!, signal);
        signal.throwIfAborted();
      }
    }
  }

  private setUpload(requestId: string, index: number, change: Outgoing["uploads"][number]) {
    const item = this.get(requestId);
    if (!item) return;
    this.set(requestId, { uploads: item.uploads.map((upload, at) => at === index ? { ...upload, ...change } : upload) });
  }
}

/** One session at a time, so one outbox: another server or key replaces it. */
let current: Outbox | null = null;

/**
 * The session's outbox, made with its client the first time. (paired)/_layout.tsx
 * gives it each new client of the session, and closes it when the session ends.
 */
export function outboxFor(server: { serverId: string; key: string }, client: BackendClient): Outbox {
  const id = `${server.serverId}\n${server.key}`;
  if (current?.id !== id || current.closed) {
    current?.close();
    current = new Outbox(id, server.serverId, server.key, client);
  }
  return current;
}

/**
 * A message on its way to Perry: the app doesn't restart into an update over it (src/updates). One whose answer was lost
 * doesn't count while there is no connection to ask over: it is kept, and goes on after the restart.
 */
export const sendingNow = () => Boolean(current && !current.closed && current.snapshot().some((item) =>
  item.stage !== "sent" && item.stage !== "failed" && (item.stage !== "checking" || current!.connectedNow())));

export function useOutbox(outbox: Outbox): Outgoing[] {
  return useSyncExternalStore(outbox.subscribe, outbox.snapshot, outbox.snapshot);
}
