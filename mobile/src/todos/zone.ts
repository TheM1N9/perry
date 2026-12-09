/**
 * Days and times of day on Perry's clock: the owner's timezone (`todos.board`'s `timezone`, the computer's), in which
 * Perry keeps its days (Done today, the streak) and reads a repeat's schedule (convex/todos.ts), as the desktop pet
 * does on that computer. Hermes reads time zones with Intl on iPhone and Android; with no timezone yet, or one it
 * can't read, these fall back to the phone's own clock.
 */
import { cronFor, type Repeat } from "@/lib/when";

type Wall = { year: number; month: number; day: number; hour: number; minute: number };

// One timezone at a time: Perry's, replaced if it changes.
let cached: { zone: string; format: Intl.DateTimeFormat | null } | null = null;
function formatIn(zone: string): Intl.DateTimeFormat | null {
  if (cached?.zone !== zone) {
    let format: Intl.DateTimeFormat | null = null;
    try {
      format = new Intl.DateTimeFormat("en-US", { timeZone: zone, hourCycle: "h23", year: "numeric", month: "numeric", day: "numeric", hour: "numeric", minute: "numeric" });
    } catch {
      format = null;
    }
    cached = { zone, format };
  }
  return cached.format;
}

/** What the clock in `zone` reads at `at`. */
export function wallIn(at: number, zone: string | undefined): Wall {
  const format = zone ? formatIn(zone) : null;
  if (format) {
    try {
      const parts = format.formatToParts(new Date(at));
      const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
      const wall = { year: part("year"), month: part("month"), day: part("day"), hour: part("hour") % 24, minute: part("minute") };
      if (Object.values(wall).every(Number.isFinite)) return wall;
    } catch {
      // The phone's own clock, below.
    }
  }
  const local = new Date(at);
  return { year: local.getFullYear(), month: local.getMonth() + 1, day: local.getDate(), hour: local.getHours(), minute: local.getMinutes() };
}

/** The day of the week at `at` in `zone`, in the phone's language ("Tuesday"). */
export function weekdayIn(at: number, zone: string | undefined): string {
  try {
    return new Date(at).toLocaleDateString(undefined, { weekday: "long", ...(zone ? { timeZone: zone } : {}) });
  } catch {
    return new Date(at).toLocaleDateString(undefined, { weekday: "long" });
  }
}

/** When the clock in `zone` reads `wall`; a day number past the month's end runs on into the next. */
export function atWall(wall: Wall, zone: string | undefined): number {
  const asUtc = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  // How far the zone's clock is ahead of UTC at a moment, to the minute; asked twice, for a moment near a clock change.
  const ahead = (at: number) => {
    const read = wallIn(at, zone);
    return Date.UTC(read.year, read.month - 1, read.day, read.hour, read.minute) - Math.floor(at / 60_000) * 60_000;
  };
  const first = asUtc - ahead(asUtc);
  const second = asUtc - ahead(first);
  if (second + ahead(second) === asUtc) return second;
  // In a clock gap the guesses straddle the change. Choose the one after it so
  // a missing midnight still starts on the new day.
  return Math.max(first, second);
}

/** Midnight at the start of `now`'s day on Perry's clock, and `days` days on from it. */
export function dayStartIn(now: number, zone: string | undefined, days = 0): number {
  const today = wallIn(now, zone);
  return atWall({ year: today.year, month: today.month, day: today.day + days, hour: 0, minute: 0 }, zone);
}

/** `days` days on from `now`'s day on Perry's clock, at `at`'s time of day there (or at `hour` o'clock). */
export function dayAtIn(now: number, zone: string | undefined, days: number, at: number | { hour: number }): number {
  const today = wallIn(now, zone);
  const time = typeof at === "number" ? wallIn(at, zone) : { hour: at.hour, minute: 0 };
  return atWall({ year: today.year, month: today.month, day: today.day + days, hour: time.hour, minute: time.minute }, zone);
}

/**
 * A repeat's schedule, which Perry reads on its own clock: `at`'s time of day there, and its day of the week or of
 * the month there, through the desktop's own builder (lib/when.ts). That builder reads a date's own clock fields, so
 * it is given that day at noon on the phone's clock (never in a clock change's gap), and the time comes from Perry's
 * clock as it reads.
 */
export function cronIn(repeat: Repeat, at: number, zone: string | undefined): string {
  const wall = wallIn(at, zone);
  const [, , ...day] = cronFor(repeat, new Date(wall.year, wall.month - 1, wall.day, 12)).split(" ");
  return [String(wall.minute), String(wall.hour), ...day].join(" ");
}
