import { powerMonitor } from "electron";

/**
 * What the computer is doing, as it bears on how hard the pet may work: the screen locked, asleep, on battery, running
 * hot; and the owner's power profile (Settings → Desktop pet → Power, pet.json's `power`). The page is told each time any
 * of it changes (pet:power), and acts on the two numbers this works out:
 *
 *   restMs       how long nothing may happen before he stands still (0: now, and stay so).
 *   heartbeatMs  how often he must tell the server he is still there (0: not at all, locked or asleep).
 *
 * T3 Code's profile names: performance, balanced (the default), battery-saver.
 */
export const PROFILES = ["performance", "balanced", "battery-saver"];

// Seconds of nothing before he stands still, on power / on battery. The server counts a pet gone after 150 s without a
// check-in (convex/todos.ts), so a heartbeat is never longer than 110 s.
const REST_MS = {
  performance: { ac: 60_000, battery: 30_000 },
  balanced: { ac: 30_000, battery: 10_000 },
  "battery-saver": { ac: 10_000, battery: 10_000 },
};
const HEARTBEAT_MS = {
  performance: { ac: 60_000, battery: 60_000 },
  balanced: { ac: 60_000, battery: 110_000 },
  "battery-saver": { ac: 110_000, battery: 110_000 },
};

export const profileOf = (value) => PROFILES.includes(value) ? value : "balanced";

/** The numbers for a state: pure, so the same rules apply wherever it is asked. */
export function policy({ profile, locked, suspended, battery, thermal }) {
  const away = locked || suspended;
  const hot = thermal === "serious" || thermal === "critical";
  const kind = battery ? "battery" : "ac";
  return {
    restMs: away || hot ? 0 : REST_MS[profile][kind],
    heartbeatMs: away ? 0 : HEARTBEAT_MS[profile][hot ? "battery" : kind],
  };
}

/**
 * Watches the power monitor. `profile()` is read each time the state is worked out (the profile is pet.json's, which may
 * change under him: call `refresh()`); `changed(state)` is called with each new state. `dispose()` takes every listener off.
 */
export function watchPower({ profile, changed }) {
  const facts = { locked: false, suspended: false, battery: false, thermal: "unknown" };
  try { facts.battery = powerMonitor.isOnBatteryPower(); } catch { /* Not known: on power. */ }
  try { facts.thermal = powerMonitor.getCurrentThermalState?.() ?? "unknown"; } catch { /* Not on this system. */ }
  let last = "";
  const state = () => {
    const chosen = profileOf(profile());
    return { ...facts, profile: chosen, ...policy({ profile: chosen, ...facts }) };
  };
  const refresh = () => {
    const now = state();
    const key = JSON.stringify(now);
    if (key === last) return;
    last = key;
    changed(now);
  };
  const on = [
    ["lock-screen", () => { facts.locked = true; }],
    ["unlock-screen", () => { facts.locked = false; }],
    ["suspend", () => { facts.suspended = true; }],
    ["resume", () => { facts.suspended = false; }],
    ["on-battery", () => { facts.battery = true; }],
    ["on-ac", () => { facts.battery = false; }],
    ["thermal-state-change", (details) => { facts.thermal = String(details?.state ?? "unknown"); }],
  ].map(([name, set]) => {
    const listener = (...args) => { set(...args); refresh(); };
    // thermal-state-change exists on macOS only; on the others `on` simply never fires, but a build without it must not throw.
    try { powerMonitor.on(name, listener); } catch { /* Unknown event. */ }
    return [name, listener];
  });
  last = JSON.stringify(state());
  return {
    state,
    refresh,
    dispose() { for (const [name, listener] of on) powerMonitor.off(name, listener); },
  };
}
