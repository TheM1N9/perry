/**
 * The To-dos tab's badge: open to-dos due today or late, as the desktop pet counts "N left today" (components/pet,
 * `leftToday`). One small read kept while the tabs are open, the same one the tab shows; it is counted again at
 * midnight on Perry's clock, when today's end moves.
 */
import { useEffect, useState } from "react";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import { serverNow } from "~/perry/clock";
import { leftToday } from "./list";
import { dayStartIn } from "./zone";

export function useTodosBadge(key: string): string | undefined {
  // The hook has run before anything throws, so catching keeps the hooks' order; a failed read leaves no badge.
  let board;
  try { board = useOptionalQuery(api.todos.board, { key }).value; } catch { board = undefined; }
  const [now, setNow] = useState(serverNow);
  const zone = board?.timezone;
  useEffect(() => {
    const timer = setTimeout(() => setNow(serverNow()), Math.max(1000, dayStartIn(now, zone, 1) - serverNow() + 1000));
    return () => clearTimeout(timer);
  }, [now, zone]);
  const count = board ? leftToday(board, now) : 0;
  return count === 0 ? undefined : count > 9 ? "9+" : String(count);
}
