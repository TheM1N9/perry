"use client";

import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import { useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { NoteView } from "@/convex/notes";
import { useSession } from "@/lib/session";
import { NoteAutosave } from "./autosave";

/** The note's saves (NoteAutosave), made once for the note and fed each newer version the server sends. */
export function useNoteSaves(note: NoteView) {
  const { dashboardKey } = useSession();
  const save = useMutation(api.notes.save);
  const saveRef = useRef(save);
  saveRef.current = save;
  const [controller] = useState(() => {
    const made = new NoteAutosave((noteId, patch) => saveRef.current({ key: dashboardKey, id: noteId, ...patch }));
    made.receive(note);
    return made;
  });
  const state = useSyncExternalStore(controller.subscribe, controller.getSnapshot, controller.getSnapshot);
  useEffect(() => controller.receive(note), [controller, note]);
  // Words kept from a window that closed before they were saved (autosave.ts) are saved once the page is here (never while it is only rendering).
  useEffect(() => { if (controller.dirty) void controller.flush(); }, [controller]);
  // Closing the tab with words still to save asks first, and saves them meanwhile.
  useEffect(() => {
    const leaving = (event: BeforeUnloadEvent) => {
      if (!controller.dirty) return;
      void controller.flush();
      event.preventDefault();
    };
    window.addEventListener("beforeunload", leaving);
    return () => window.removeEventListener("beforeunload", leaving);
  }, [controller]);
  // In the pet's window, which closes for a quit or an update without asking: it waits (a moment, pet/main.js) for this save.
  useEffect(() => window.perryPet?.setNotesFlush?.(note.id, () => (controller.dirty ? controller.flush() : Promise.resolve(true))), [controller, note.id]);
  // Leaving by an in-app link: what is typed is saved on the way out (never over a newer note).
  useEffect(() => () => { void controller.flush().finally(() => controller.dispose()); }, [controller]);
  return { controller, state };
}
