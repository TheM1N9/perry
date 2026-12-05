/**
 * The to-do list in the phone's sections, from Perry's list (`todos.board`, convex/todos.ts): Today (late first, as
 * the list comes soonest first), Later (dated after today, then those with no time, in the desktop's order), and
 * Done today. "Today" ends at midnight on Perry's clock, as the desktop pet's "left today" does (components/pet).
 */
import type { Board, TodoView } from "@/convex/todos";

export type Sections = { today: TodoView[]; later: TodoView[]; done: TodoView[] };

/** Midnight at the end of the day `now` falls in. */
export function endOfDay(now: number): number {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return midnight.getTime();
}

/** Due before midnight: today's, late ones included. A to-do with no time is no day's. */
export const dueToday = (todo: TodoView, now: number) => todo.dueAt !== undefined && todo.dueAt < endOfDay(now);

export function sectionsOf(board: Board, now: number): Sections {
  return {
    today: board.open.filter((todo) => dueToday(todo, now)),
    later: board.open.filter((todo) => !dueToday(todo, now)),
    // A kept copy from an earlier day has that day's ticks: only today's are Done today.
    done: board.doneToday.filter((todo) => todo.doneAt !== undefined && endOfDay(todo.doneAt) === endOfDay(now)),
  };
}

/** What the tab's badge counts: open to-dos due today or late, the desktop pet's "N left today". */
export const leftToday = (board: Board, now: number) => board.open.filter((todo) => dueToday(todo, now)).length;

/**
 * Tomorrow, for a swipe: its own time of day on the day after today; 9 in the morning for one with no time, as a
 * day typed with no time reads (lib/when.ts).
 */
export function tomorrowOf(todo: TodoView, now: number): number {
  const at = new Date(endOfDay(now));
  if (todo.dueAt === undefined) at.setHours(9, 0, 0, 0);
  else {
    const due = new Date(todo.dueAt);
    at.setHours(due.getHours(), due.getMinutes(), 0, 0);
  }
  return at.getTime();
}

/** Timed ones first, soonest first; then the rest, oldest first, as Perry sorts them. */
const byDue = (a: TodoView, b: TodoView) => (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) || a.createdAt - b.createdAt;

/** The list with one to-do put back, where Perry would put it. */
export function withTodo(board: Board, todo: TodoView): Board {
  const open = board.open.filter((row) => row.id !== todo.id);
  const doneToday = board.doneToday.filter((row) => row.id !== todo.id);
  return todo.doneAt
    ? { ...board, open, doneToday: [todo, ...doneToday].sort((a, b) => b.doneAt! - a.doneAt!) }
    : { ...board, open: [...open, todo].sort(byDue), doneToday };
}

/** The list without one to-do. */
export const withoutTodo = (board: Board, id: string): Board =>
  ({ ...board, open: board.open.filter((row) => row.id !== id), doneToday: board.doneToday.filter((row) => row.id !== id) });

export const findTodo = (board: Board | null | undefined, id: string) => board ? [...board.open, ...board.doneToday].find((row) => row.id === id) : undefined;
