"use client";

import { useCallback, useState } from "react";

/**
 * What the chat keeps on this computer so a reload, a crash or closing the window never loses work: each chat's
 * draft (localStorage, small and read at once), and the files attached to a draft and the messages not yet sent
 * (IndexedDB, which keeps a File as it is). Every store is bounded: the oldest drafts and unsent messages go first.
 */

const DRAFT_PREFIX = "perry.prompt.";
const DRAFT_INDEX = "perry.prompt.index";
/** The suffix of a draft's quoted passages (composer.tsx), kept beside its words. */
const CITATIONS = ".citations";
/** Drafts kept at most; the least recently written go first. */
const MAX_DRAFTS = 100;
/** File drafts (up to 100 MB each) and unsent messages kept at most, and how long. */
const MAX_ROWS: Record<"files" | "outbox", number> = { files: 10, outbox: 50 };
const MAX_AGE_MS = 30 * 24 * 60 * 60 * 1000;

// --- Text drafts -------------------------------------------------------------------------------------------------

function draftIndex(): Record<string, number> {
  try {
    const parsed: unknown = JSON.parse(localStorage.getItem(DRAFT_INDEX) ?? "{}");
    return parsed && typeof parsed === "object" ? parsed as Record<string, number> : {};
  } catch { return {}; }
}

/** A draft's text, or "": localStorage first, then a draft this tab kept before drafts outlived the tab. */
export function readDraft(key: string): string {
  try { return localStorage.getItem(key) ?? sessionStorage.getItem(key) ?? ""; } catch { return ""; }
}

/** Note a key written (or removed) in the draft index, and drop the least recently written past MAX_DRAFTS. */
function indexDraft(key: string, present: boolean) {
  const index = draftIndex();
  if (present) index[key] = Date.now(); else delete index[key];
  const keys = Object.keys(index).sort((a, b) => index[b] - index[a]);
  for (const old of keys.slice(MAX_DRAFTS)) {
    localStorage.removeItem(old); localStorage.removeItem(`${old}${CITATIONS}`); delete index[old];
  }
  localStorage.setItem(DRAFT_INDEX, JSON.stringify(index));
}

/** Write a draft ("" removes it). */
export function writeDraft(key: string, text: string) {
  try {
    if (text) localStorage.setItem(key, text); else localStorage.removeItem(key);
    try { sessionStorage.removeItem(key); } catch { /* the old copy only shadows nothing once localStorage has it */ }
    indexDraft(key, Boolean(text) || localStorage.getItem(`${key}${CITATIONS}`) !== null);
  } catch { /* storage full or blocked: the draft lives for this visit only */ }
}

/** A draft's JSON side value (its citations), read the same way. */
export function readDraftJson(key: string): unknown {
  try { return JSON.parse(localStorage.getItem(key) ?? sessionStorage.getItem(key) ?? "null"); } catch { return null; }
}

export function writeDraftJson(key: string, value: unknown | null) {
  try {
    if (value === null) localStorage.removeItem(key); else localStorage.setItem(key, JSON.stringify(value));
    try { sessionStorage.removeItem(key); } catch { /* as above */ }
    // A draft's quoted passages share its slot in the index, so ones left without words go with the oldest drafts.
    const owner = key.endsWith(CITATIONS) ? key.slice(0, -CITATIONS.length) : key;
    indexDraft(owner, value !== null || localStorage.getItem(owner) !== null);
  } catch { /* storage full or blocked: kept for this visit only */ }
}

export const draftKey = (scope: string) => `${DRAFT_PREFIX}${scope}`;

/** A small box's words (an answer or an update to an agent), kept like a chat's draft: closing its tab or pane loses nothing. */
export function useDraft(scope: string) {
  const key = draftKey(scope);
  const [text, setText] = useState(() => readDraft(key));
  return [text, useCallback((next: string) => { setText(next); writeDraft(key, next); }, [key])] as const;
}

// --- IndexedDB ---------------------------------------------------------------------------------------------------

type Store = "files" | "outbox";
let opening: Promise<IDBDatabase | null> | null = null;

function database(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === "undefined") return Promise.resolve(null);
  opening ??= new Promise<IDBDatabase | null>((resolve) => {
    let request: IDBOpenDBRequest;
    try { request = indexedDB.open("perry-chat", 1); } catch { resolve(null); return; }
    request.onupgradeneeded = () => {
      const db = request.result;
      for (const name of ["files", "outbox"]) if (!db.objectStoreNames.contains(name)) db.createObjectStore(name);
    };
    request.onsuccess = () => {
      const db = request.result;
      // Another tab upgrading closes this one; the next use opens it again.
      db.onversionchange = () => { db.close(); opening = null; };
      db.onclose = () => { opening = null; };
      resolve(db);
    };
    // Private windows and blocked site data: nothing is kept past this visit, and the chat still works.
    request.onerror = () => { opening = null; resolve(null); };
    request.onblocked = () => resolve(null);
  });
  return opening;
}

async function run<T>(store: Store, mode: IDBTransactionMode, work: (store: IDBObjectStore) => IDBRequest<T> | void): Promise<T | undefined> {
  const db = await database();
  if (!db) return undefined;
  return await new Promise<T | undefined>((resolve) => {
    try {
      const transaction = db.transaction(store, mode);
      const request = work(transaction.objectStore(store));
      transaction.oncomplete = () => resolve(request ? request.result : undefined);
      transaction.onerror = transaction.onabort = () => resolve(undefined);
    } catch { resolve(undefined); }
  });
}

type Row<T> = { at: number; value: T };

/** Write a row; false when it was not kept (no IndexedDB here, or storage full). */
async function put<T>(store: Store, key: string, value: T) {
  const written = await run(store, "readwrite", (s) => s.put({ at: Date.now(), value } satisfies Row<T>, key));
  await prune(store);
  return written !== undefined;
}

async function remove(store: Store, key: string) {
  await run(store, "readwrite", (s) => s.delete(key));
}

async function get<T>(store: Store, key: string): Promise<T | undefined> {
  const row = await run<Row<T> | undefined>(store, "readonly", (s) => s.get(key));
  return row && Date.now() - row.at < MAX_AGE_MS ? row.value : undefined;
}

async function all<T>(store: Store): Promise<Array<{ key: string; value: T; at: number }>> {
  const db = await database();
  if (!db) return [];
  return await new Promise((resolve) => {
    const rows: Array<{ key: string; value: T; at: number }> = [];
    try {
      const transaction = db.transaction(store, "readonly");
      const cursor = transaction.objectStore(store).openCursor();
      cursor.onsuccess = () => {
        const at = cursor.result;
        if (!at) return;
        const row = at.value as Row<T>;
        rows.push({ key: String(at.key), value: row.value, at: row.at });
        at.continue();
      };
      transaction.oncomplete = () => resolve(rows);
      transaction.onerror = transaction.onabort = () => resolve(rows);
    } catch { resolve(rows); }
  });
}

/** Keep the newest MAX_ROWS[store] rows younger than MAX_AGE_MS. */
async function prune(store: Store) {
  const rows = (await all<unknown>(store)).sort((a, b) => b.at - a.at);
  const stale = rows.filter((row, index) => index >= MAX_ROWS[store] || Date.now() - row.at >= MAX_AGE_MS);
  if (stale.length) await run(store, "readwrite", (s) => { for (const row of stale) s.delete(row.key); });
}

// --- File drafts -------------------------------------------------------------------------------------------------

export const loadFileDraft = (scope: string) => get<File[]>("files", scope);
/** Resolves true once the files are on disk (or, with none, removed). */
export const saveFileDraft = (scope: string, files: File[]) => files.length ? put("files", scope, files) : remove("files", scope).then(() => true);

// --- Unsent messages ---------------------------------------------------------------------------------------------

/** A message that has not been confirmed sent: kept until the server lists it or the owner discards it. */
export type OutboxJob = {
  requestId: string;
  /** The draft scope it was written in: the chat's id, or "new:<project>". */
  scope: string;
  chatId: string | null;
  /** The new chat's own request id, so sending again never makes a second chat. */
  createRequestId?: string;
  projectId?: string;
  /** What is sent: the words with any quoted passages. */
  text: string;
  /** What goes back in the composer to edit it. */
  draftText: string;
  citations: Array<{ id: string; text: string; comment: string }>;
  mode: "auto" | "queue";
  files: File[];
  /** Once its files are uploaded, the exact arguments sent, so the server matches a resend to the first. */
  args?: Record<string, unknown>;
  /** What was picked for a chat not made yet. */
  picks?: Record<string, unknown>;
  /** Perry Live with computer use: a preview, or the final words that release its speech hold. */
  voice?: import("@/lib/voice-steer").VoiceSend;
  duringReply: boolean;
  /** Why the last try failed, and whether trying again by itself is safe and may help. */
  error?: string;
  retryable?: boolean;
  createdAt: number;
};

export const saveOutboxJob = (job: OutboxJob) => put("outbox", job.requestId, job);
export const removeOutboxJob = (requestId: string) => remove("outbox", requestId);
export async function loadOutbox(): Promise<OutboxJob[]> {
  return (await all<OutboxJob>("outbox")).filter((row) => Date.now() - row.at < MAX_AGE_MS).map((row) => row.value);
}
