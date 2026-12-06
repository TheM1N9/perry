// From T3 Code's apps/mobile/src/features/threads/use-visible-second-clock.ts, Copyright (c) 2026 T3 Tools Inc., MIT (see licenses/t3code-LICENSE).
// Perry's edits: the shared second tick (T3's client-runtime clock.ts makeTickStore) is inlined here, and there is no
// sidebar pane to keep it running beside a page; focus comes from Expo Router; the time it gives is Perry's clock
// (src/perry/clock.ts), not the phone's.
import { useIsFocused } from "expo-router";
import { useSyncExternalStore } from "react";

import { serverNow } from "~/perry/clock";
import { useAppActive } from "../../lib/appState";

type Listener = () => void;

/** Epoch ms floored to the second, advancing on each wall-clock second while anyone listens. */
const secondTick = (() => {
  const read = () => Math.floor(Date.now() / 1000) * 1000;
  let value = read();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const listeners = new Set<Listener>();
  // Each tick lands on a wall-clock boundary so every label updates in the same frame.
  const schedule = () => {
    timer = setTimeout(() => {
      timer = undefined;
      value = read();
      for (const listener of listeners) listener();
      // Listeners may unsubscribe (stopping the clock) or resubscribe (arming a fresh timer) while notified.
      if (listeners.size > 0 && timer === undefined) schedule();
    }, 1000 - (Date.now() % 1000));
  };
  return {
    subscribe: (listener: Listener) => {
      if (listeners.size === 0) {
        value = read();
        schedule();
      }
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) {
          clearTimeout(timer);
          timer = undefined;
        }
      };
    },
    getSnapshot: () => {
      if (timer === undefined) value = read();
      return value;
    },
  };
})();

const subscribeNever = () => () => undefined;

/**
 * Perry's time now, a second at a time while the screen is focused and the app active. Retained routes stay mounted
 * when hidden, so an ungated tick would keep re-rendering them. Every visible label shares one module-level tick.
 */
export function useVisibleSecondClock(enabled: boolean): number {
  const focused = useIsFocused();
  const appActive = useAppActive();
  const ticking = enabled && focused && appActive;
  // While paused the snapshot still reads the shared tick, so resuming shows the current second.
  const tick = useSyncExternalStore(ticking ? secondTick.subscribe : subscribeNever, secondTick.getSnapshot, secondTick.getSnapshot);
  return tick + (serverNow() - Date.now());
}
