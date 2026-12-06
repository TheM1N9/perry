/**
 * A status that never flashes: it shows only once it has held for `showAfterMs`, and once shown it stays at least
 * `holdMs`. The loading lines and spinners wait 0.4 s; the header's status waits 0.8 s, as T3 Code's does.
 */
import { useEffect, useRef, useState } from "react";

export function useSteady(on: boolean, showAfterMs = 400, holdMs = 400): boolean {
  const [shown, setShown] = useState(false);
  const shownAt = useRef(0);
  useEffect(() => {
    if (on === shown) return;
    const wait = on ? showAfterMs : Math.max(0, shownAt.current + holdMs - Date.now());
    const timer = setTimeout(() => {
      if (on) shownAt.current = Date.now();
      setShown(on);
    }, wait);
    return () => clearTimeout(timer);
  }, [on, shown, showAfterMs, holdMs]);
  return shown;
}
