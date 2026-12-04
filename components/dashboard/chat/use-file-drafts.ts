"use client";

import { useCallback, useEffect, useReducer, useRef, type SetStateAction } from "react";
import { toast } from "sonner";
import { loadFileDraft, saveFileDraft } from "./chat-store";

/**
 * The files attached to each chat's draft: in memory for the chats visited, and in IndexedDB (chat-store.ts), so
 * a reload or a closed window finds them still attached.
 */
export function useFileDrafts(scope: string) {
  const drafts = useRef(new Map<string, File[]>());
  /** Scopes whose saved files were read, so a late read never replaces files attached since. */
  const loaded = useRef(new Set<string>());
  const [, redraw] = useReducer(value => value + 1, 0);
  useEffect(() => {
    if (loaded.current.has(scope)) return;
    let live = true;
    void loadFileDraft(scope).then((files) => {
      if (!live || loaded.current.has(scope)) return;
      loaded.current.add(scope);
      if (files?.length && !drafts.current.get(scope)?.length) { drafts.current.set(scope, files); redraw(); }
    });
    return () => { live = false; };
  }, [scope]);
  const setFiles = useCallback((change: SetStateAction<File[]>) => {
    loaded.current.add(scope);
    const before = drafts.current.get(scope) ?? [];
    const next = typeof change === "function" ? change(before) : change;
    if (next.reduce((total, file) => total + file.size, 0) > 100 * 1024 ** 2) { toast.error("Keep unsent attachments under 100 MB per chat."); return; }
    drafts.current.delete(scope);
    if (next.length) drafts.current.set(scope, next);
    void saveFileDraft(scope, next);
    const bytes = () => [...drafts.current.values()].flat().reduce((total, file) => total + file.size, 0);
    // Memory holds the chats visited lately; the rest stay saved on disk and come back when their chat is opened.
    for (const key of drafts.current.keys()) {
      if (drafts.current.size <= 8 && bytes() <= 100 * 1024 ** 2) break;
      if (key === scope) continue;
      drafts.current.delete(key); loaded.current.delete(key);
    }
    if (loaded.current.size > 64) loaded.current.delete(loaded.current.values().next().value!);
    redraw();
  }, [scope]);
  return [drafts.current.get(scope) ?? [], setFiles] as const;
}
