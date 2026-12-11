/**
 * What can be done to a to-do from the phone, through Perry's own calls (convex/todos.ts), each showing at once on
 * the list (an optimistic update) before Perry's list follows, as the desktop's rows do (components/todos/todos.tsx).
 * Done, Tomorrow and Delete say so with Undo (src/todos/undo.tsx); what fails says why.
 *
 * Tomorrow sets the exact time with `edit`, rather than `pushBack`, which counts minutes from now, so Undo puts back
 * the time it had to the minute (or no time). Tomorrow and a repeat's schedule are on Perry's clock (`zone`, the
 * list's timezone; src/todos/zone.ts), where Perry reads them.
 */
import { useMutation } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import type { Board, TodoView } from "@/convex/todos";
import { errorText } from "@/lib/format";
import { repeatOf, type Repeat } from "@/lib/when";
import { serverNow } from "~/perry/clock";
import { haptic } from "~/ui/haptic";
import { usePerry } from "~/perry/provider";
import { findTodo, tomorrowOf, withoutTodo, withTodo } from "./list";
import { useSayTodo } from "./undo";
import { cronIn, dayAtIn, weekdayIn } from "./zone";

/** A to-do shown before Perry has it, which can't be changed until it has. */
export const PENDING = "pending-todo:";
let pending = 0;
export const pendingTodo = (todo: Omit<TodoView, "id" | "createdAt">): TodoView =>
  ({ ...todo, id: `${PENDING}${++pending}` as Id<"todos">, createdAt: serverNow() });
export const isPending = (todo: TodoView) => todo.id.startsWith(PENDING);

type Store = { getQuery(query: typeof api.todos.board, args: { key: string }): Board | undefined; setQuery(query: typeof api.todos.board, args: { key: string }, value: Board): void };

/** Changes Perry's list as kept on the phone, when there is one. */
const change = (store: Store, key: string, edit: (board: Board) => Board | undefined) => {
  const board = store.getQuery(api.todos.board, { key });
  const next = board && edit(board);
  if (next) store.setQuery(api.todos.board, { key }, next);
};

export function useTodoActions(zone: string | undefined) {
  const { key } = usePerry().session!.server;
  const sayTodo = useSayTodo();
  const failed = (what: string) => (cause: unknown) => sayTodo({ message: `${what}: ${errorText(cause)}`, failed: true });

  const add = useMutation(api.todos.add);
  const setDone = useMutation(api.todos.setDone);
  const remove = useMutation(api.todos.remove);
  const restore = useMutation(api.todos.restore);
  const edit = useMutation(api.todos.edit);
  const setRepeat = useMutation(api.todos.setRepeat);

  const markDone = (todo: TodoView, done: boolean) => {
    const doneAt = serverNow();
    return setDone.withOptimisticUpdate((store, args) => change(store, args.key, (board) => {
      const row = findTodo(board, args.id);
      return row && withTodo(board, { ...row, doneAt: args.done ? row.doneAt ?? doneAt : undefined });
    }))({ key, id: todo.id, done });
  };

  const moveTo = (todo: TodoView, dueAt: number | null) =>
    edit.withOptimisticUpdate((store, args) => change(store, args.key, (board) => {
      const row = findTodo(board, args.id);
      return row && withTodo(board, { ...row, dueAt: args.dueAt ?? undefined });
    }))({ key, id: todo.id, dueAt });

  return {
    /** Added as typed; it shows on the list at once. Throws when Perry refuses, so the words can be put back. */
    add: (said: { title: string; dueAt?: number; repeat?: string }) => {
      // The reader builds a repeat on the phone's clock; Perry reads it on its own, at the same moment of the day.
      const kind = repeatOf(said.repeat);
      const read = kind && said.dueAt !== undefined ? { ...said, repeat: cronIn(kind, said.dueAt, zone) } : said;
      const shown = pendingTodo({ title: read.title.replace(/\s+/g, " ").trim().slice(0, 200), by: "owner", dueAt: read.dueAt, repeat: read.repeat });
      return add.withOptimisticUpdate((store) => change(store, key, (board) => withTodo(board, shown)))(
        { key, title: read.title, ...(read.dueAt ? { dueAt: read.dueAt } : {}), ...(read.repeat ? { repeat: read.repeat } : {}) });
    },

    /** Ticked off; one that repeats has its next on the list, so it has nothing to undo. */
    done: (todo: TodoView) => {
      void markDone(todo, true).then(() => haptic.success()).then(() => sayTodo(todo.repeat
        ? { message: `Done: “${todo.title}”. The next one is on your list.` }
        : { message: `Done: “${todo.title}”`, undo: () => void markDone(todo, false).catch(failed("Couldn't put it back")) }),
      failed(`Couldn't tick off “${todo.title}”`));
    },

    /** Put back; Undo ticks it off again. */
    undone: (todo: TodoView) => {
      // A repeat's next one is already on the list, and ticking it off again would add another: nothing to undo.
      void markDone(todo, false).then(
        () => sayTodo(todo.repeat
          ? { message: `Back on your list: “${todo.title}”` }
          : { message: `Back on your list: “${todo.title}”`, undo: () => void markDone(todo, true).catch(failed("Couldn't tick it off again")) }),
        failed(`Couldn't put back “${todo.title}”`));
    },

    tomorrow: (todo: TodoView) => {
      const before = todo.dueAt ?? null;
      const { at, later } = tomorrowOf(todo, serverNow(), zone);
      void moveTo(todo, at).then(
        () => sayTodo({ message: `“${todo.title}” moved to ${later ? weekdayIn(at, zone) : "tomorrow"}`, undo: () => void moveTo(todo, before).catch(failed("Couldn't move it back")) }),
        failed(`Couldn't move “${todo.title}”`));
    },

    /** Deleted; Undo brings it back as it was, done or not (todos.restore). */
    remove: (todo: TodoView) => {
      void remove.withOptimisticUpdate((store, args) => change(store, args.key, (board) => withoutTodo(board, args.id)))({ key, id: todo.id }).then(() => sayTodo({
        message: `Deleted “${todo.title}”`,
        undo: () => {
          const back = pendingTodo({ title: todo.title, by: todo.by, dueAt: todo.dueAt, repeat: todo.repeat, doneAt: todo.doneAt });
          void restore.withOptimisticUpdate((store) => change(store, key, (board) => withTodo(board, back)))({
            key, title: todo.title, by: todo.by,
            ...(todo.dueAt !== undefined ? { dueAt: todo.dueAt } : {}), ...(todo.repeat ? { repeat: todo.repeat } : {}), ...(todo.doneAt ? { doneAt: todo.doneAt } : {}),
          }).catch(failed("Couldn't bring it back"));
        },
      }), failed(`Couldn't delete “${todo.title}”`));
    },

    rename: (todo: TodoView, title: string) =>
      edit.withOptimisticUpdate((store, args) => change(store, args.key, (board) => {
        const row = findTodo(board, args.id);
        return row && withTodo(board, { ...row, title: (args.title ?? row.title).replace(/\s+/g, " ").trim() });
      }))({ key, id: todo.id, title }),

    /** A new time, or none. */
    moveTo,

    /**
     * Repeats at its own time of day (9 in the morning if it has none), weekly on its day and monthly on its date, as
     * the desktop's repeat menu sets it, all on Perry's clock; none stops it.
     */
    repeat: (todo: TodoView, repeat: Repeat | null) => {
      const at = todo.dueAt ?? dayAtIn(serverNow(), zone, 0, { hour: 9 });
      const schedule = repeat ? cronIn(repeat, at, zone) : null;
      return setRepeat.withOptimisticUpdate((store, args) => change(store, args.key, (board) => {
        const row = findTodo(board, args.id);
        return row && withTodo(board, { ...row, repeat: args.repeat ?? undefined });
      }))({ key, id: todo.id, repeat: schedule });
    },
  };
}
