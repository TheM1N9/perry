"use client"

import { toast } from "sonner"
import { errorText } from "@/lib/format"

/** How long Undo stays offered: long enough to notice a slip, short enough not to pile up. */
const UNDO_MS = 6_000

/** Toast ids for undoable actions (a counter: crypto.randomUUID needs a secure context, and the dashboard is also served over plain http). */
let lastId = 0

/**
 * Undo over confirm: do a reversible thing at once and offer Undo, rather than asking first. Keep a confirmation
 * only for what can't be undone.
 *
 * `action` runs immediately and the toast shows `label` ("Archived “Trip plan”") with Undo straight away, so the
 * reply is instant even when the server is slow. Undo runs `undo` once (with `action`'s result), after `action` has
 * finished if it was still running; pressing it again does nothing. If `action` fails, the toast becomes the error
 * (`failed`, plus the server's words) with Retry; if `undo` fails, likewise with Retry for the undo. Resolves with
 * `action`'s result, or undefined when it failed.
 *
 *     doWithUndo(() => archive({ id }), () => unarchive({ id }), `Archived “${title}”`, { failed: "Couldn't archive" })
 */
export async function doWithUndo<T>(
  action: () => Promise<T>,
  undo: (result: T) => unknown,
  label: string,
  options: { description?: string; duration?: number; id?: string | number; failed?: string } = {},
): Promise<T | undefined> {
  const id = options.id ?? `undo-${++lastId}`
  let undoing = false
  // Started at once, with a throw before its first await turned into a rejection, so it takes the failure path below.
  const running = new Promise<T>((resolve) => resolve(action()))

  // Sonner merges an update into the toast with the same id, so each one says what it no longer has.
  const done = () => toast.success("Undone", { id, description: undefined, action: undefined, duration: 2_000 })
  const runUndo = async () => {
    if (undoing) return
    undoing = true
    toast.loading("Undoing…", { id, description: undefined, action: undefined, duration: Infinity })
    let result: T
    try {
      result = await running
    } catch {
      // The action never went through, so there is nothing to take back: what was asked for is already true.
      done()
      return
    }
    try {
      await undo(result)
      done()
    } catch (cause) {
      undoing = false
      toast.error("Couldn't undo", {
        id,
        description: errorText(cause),
        action: { label: "Retry", onClick: (event) => { event.preventDefault(); void runUndo() } },
        duration: Infinity,
      })
    }
  }

  // toast() resets the type (it is sonner's `message`), so a Retry shown in place of the error toast loses its error look.
  toast(label, {
    id,
    description: options.description,
    duration: options.duration ?? UNDO_MS,
    // Kept open (preventDefault) to say how the undo went.
    action: { label: "Undo", onClick: (event) => { event.preventDefault(); void runUndo() } },
  })

  try {
    return await running
  } catch (cause) {
    // Undo pressed meanwhile: runUndo says so instead.
    if (!undoing) {
      undoing = true
      toast.error(options.failed ?? "That didn't go through", {
        id,
        description: errorText(cause),
        action: { label: "Retry", onClick: (event) => { event.preventDefault(); void doWithUndo(action, undo, label, { ...options, id }) } },
        duration: Infinity,
      })
    }
    return undefined
  }
}
