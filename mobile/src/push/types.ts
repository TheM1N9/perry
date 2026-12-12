/** What the app needs from the phone's notifications (device.ts; device.web.ts stands in for it in a browser). */
export type Permission = "granted" | "denied" | "undetermined";

/** A notification the owner tapped, or one of its buttons. `data` is the notification's own. */
export type Tap = { id: string; action: "open" | "approve" | "deny" | "done" | "snooze"; data: unknown };

export type Presented = { id: string; data: unknown };

/** This build or phone cannot get a push token, and why. Everything else in the app works. */
export class PushUnavailable extends Error {
  override name = "PushUnavailable";
}
