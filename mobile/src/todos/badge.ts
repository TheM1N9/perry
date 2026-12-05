/**
 * The To-dos tab's badge: open to-dos due today or late, as the desktop pet counts "N left today" (components/pet,
 * `leftToday`). One small read kept while the tabs are open, the same one the tab shows; it is counted again at
 * midnight on Perry's clock, when today's end moves. Offline it counts the last list read, or the one the tab kept on
 * the phone, as the Board's badge does (src/board/count.ts).
 */
import { useEffect, useState } from "react";
import { useOptionalQuery } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Board } from "@/convex/todos";
import { serverNow } from "~/perry/clock";
import { readCachedTodos } from "./cache";
import { leftToday } from "./list";
import { dayStartIn } from "./zone";

export function useTodosBadge(key: string, serverId: string): string | undefined {
  // The hook has run before anything throws, so catching keeps the hooks' order; a failed read counts what was kept.
  let live;
  try { live = useOptionalQuery(api.todos.board, { key }).value; } catch { live = undefined; }
  // The last list read, held while the read is out ("storing information from previous renders").
  const [last, setLast] = useState<Board | undefined>(undefined);
  if (live !== undefined && live !== last) setLast(live);
  // Before any read, the list the tab kept from an earlier launch.
  const [kept, setKept] = useState<Board | undefined>(undefined);
  useEffect(() => {
    let current = true;
    void readCachedTodos(serverId).then((saved) => { if (current) setKept(saved ?? undefined); });
    return () => { current = false; };
  }, [serverId]);
  const board = live ?? last ?? kept;
  const [now, setNow] = useState(serverNow);
  const zone = board?.timezone;
  useEffect(() => {
    const timer = setTimeout(() => setNow(serverNow()), Math.max(1000, dayStartIn(now, zone, 1) - serverNow() + 1000));
    return () => clearTimeout(timer);
  }, [now, zone]);
  const count = board ? leftToday(board, now) : 0;
  return count === 0 ? undefined : count > 9 ? "9+" : String(count);
}
