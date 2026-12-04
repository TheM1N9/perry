"use client";

import { createContext, useContext } from "react";
import { DEVICE_REFUSAL, DEVICE_REMOVED, SESSION_KEY } from "./session-key";

/**
 * The unlocked dashboard, and how to lock it again. The browser never holds
 * the dashboard key: `dashboardKey` is SESSION_KEY, which the server swaps for
 * the real key on a request with this browser's HttpOnly session cookie
 * (server/session.ts). The desktop pet's page keeps a real key here.
 */
export type Session = {
  dashboardKey: string; lock: () => void;
  /**
   * Set when this is a paired phone's or desktop app's dashboard view (a device session, server/session.ts): what
   * the device may not do (server/devices.ts) is "Not available on this device" rather than a control that fails.
   */
  device?: SessionDevice;
};
export type SessionDevice = { id: string; name: string; kind: string };

export const SessionContext = createContext<Session | null>(null);

export function useSession(): Session {
  const session = useContext(SessionContext);
  if (!session) throw new Error("useSession is used outside the unlocked dashboard.");
  return session;
}

/** Shorthand: most calls only need the key. */
export const useDashboardKey = () => useSession().dashboardKey;

/** Where the dashboard used to keep the key, and the desktop pet's page still does; the dashboard only moves it to a session. */
export const KEY_STORAGE = "perry.dashboard.key";
export const ACTIVE_CHAT = "perry.activeChat";
export { DEVICE_REFUSAL, DEVICE_REMOVED, SESSION_KEY };

/**
 * Give the server the dashboard key once, for this browser's session cookie: "ok", "wrong", "removed" (a paired
 * device's key whose device is gone), or what went wrong. Throws when the server can't be reached.
 */
export async function startSession(key: string): Promise<"ok" | "wrong" | "removed" | { error: string }> {
  const response = await fetch("/api/session", { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ key }), cache: "no-store" });
  if (response.ok) return "ok";
  const body = await response.json().catch(() => null) as { error?: unknown } | null;
  if (response.status === 401) return body?.error === DEVICE_REMOVED ? "removed" : "wrong";
  return { error: typeof body?.error === "string" ? body.error : `Perry's server answered ${response.status}.` };
}

/** Whether this browser has a session, and as which paired device if it is one; `removed` when that device is gone. Throws when the server can't be reached. */
export async function sessionState(): Promise<{ unlocked: boolean; device?: SessionDevice; removed?: boolean }> {
  const response = await fetch("/api/session", { cache: "no-store" });
  if (!response.ok) throw new Error(`Perry's server answered ${response.status}.`);
  const body = (await response.json()) as { unlocked?: unknown; device?: Partial<SessionDevice>; removed?: unknown };
  const device = body.device && typeof body.device.id === "string" ? { id: body.device.id, name: String(body.device.name ?? ""), kind: String(body.device.kind ?? "") } : undefined;
  return { unlocked: Boolean(body.unlocked), ...(device ? { device } : {}), ...(body.removed === true ? { removed: true } : {}) };
}

/** Sign this browser out: the server clears its cookie. */
export async function endSession(): Promise<void> {
  const response = await fetch("/api/session", { method: "DELETE", cache: "no-store" });
  if (!response.ok) throw new Error(`Perry's server answered ${response.status}.`);
}
