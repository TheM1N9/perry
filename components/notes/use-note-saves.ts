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
  // Leaving by an in-app link: what is typed is saved on the way out (never over a newer note).
  useEffect(() => () => { void controller.flush().finally(() => controller.dispose()); }, [controller]);
  return { controller, state };
}
