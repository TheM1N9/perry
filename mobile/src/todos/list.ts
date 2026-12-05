/**
 * The to-do list in the phone's sections, from Perry's list (`todos.board`, convex/todos.ts): Today (late first, as
 * the list comes soonest first), Later (dated after today, then those with no time, in the desktop's order), and
 * Done today. Days are Perry's (src/todos/zone.ts): today ends at midnight on the owner's clock, as the desktop pet's
 * "left today" does (components/pet), and Done today is the day Perry counts it in.
 */
import type { Board, TodoView } from "@/convex/todos";
import { dayAtIn, dayStartIn } from "./zone";

export type Sections = { today: TodoView[]; later: TodoView[]; done: TodoView[] };

/** Midnight at the end of the phone's own day: for the days a time is said in ("Today, 2:00 PM"), as the clock shows it. */
export function endOfDay(now: number): number {
  const midnight = new Date(now);
  midnight.setHours(24, 0, 0, 0);
  return midnight.getTime();
}

/** Due before midnight on Perry's clock: today's, late ones included. A to-do with no time is no day's. */
const dueBy = (end: number) => (todo: TodoView) => todo.dueAt !== undefined && todo.dueAt < end;

export function sectionsOf(board: Board, now: number): Sections {
  const today = dueBy(dayStartIn(now, board.timezone, 1));
  // Perry's Done today as it sends it; a copy kept from an earlier day keeps only what is still today's.
  const start = dayStartIn(now, board.timezone);
  return {
    today: board.open.filter(today),
    later: board.open.filter((todo) => !today(todo)),
    done: board.doneToday.filter((todo) => todo.doneAt === undefined || todo.doneAt >= start),
  };
}

/** What the tab's badge counts: open to-dos due today on Perry's clock or late, the desktop pet's "N left today". */
export const leftToday = (board: Board, now: number) => board.open.filter(dueBy(dayStartIn(now, board.timezone, 1))).length;

/**
 * Tomorrow, for a swipe: the day after today on Perry's clock, at its own time of day there; 9 in the morning for one
 * with no time, as a day typed with no time reads (lib/when.ts). One already due tomorrow goes to the day after, and
 * `later` says so. (The desktop has no Tomorrow to match: its pet only pushes a to-do back by minutes.)
 */
export const tomorrowOf = (todo: TodoView, now: number, zone: string | undefined): { at: number; later: boolean } => {
  const time = todo.dueAt ?? { hour: 9 };
  // Already due tomorrow: Tomorrow can't move it there, so it goes a day later.
  const later = todo.dueAt !== undefined && todo.dueAt >= dayStartIn(now, zone, 1) && todo.dueAt < dayStartIn(now, zone, 2);
  return { at: dayAtIn(now, zone, later ? 2 : 1, time), later };
};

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
