import { track } from "@vercel/analytics";

/** On in production builds unless the build sets it to "false"; in development only when it is "true". */
export const posthogEnabled = process.env.NEXT_PUBLIC_POSTHOG_ENABLED !== "false"
  && (process.env.NODE_ENV === "production" || process.env.NEXT_PUBLIC_POSTHOG_ENABLED === "true");

/**
 * The custom events the site sends to PostHog and Vercel Web Analytics. The dashboard
 * groups by these names and properties, so renaming one starts a new series.
 */
type Events = {
  /** A desktop installer downloaded; `os` is the file's system. */
  "Download": { os: "mac" | "windows" | "linux" | "deb"; from: "nav" | "hero" | "close" };
  /** A link out to GitHub: the repo or the install guide. */
  "GitHub click": { link: "repo" | "install_guide" };
  /** A Copy button in Setup; `copied` is false when the browser refused the clipboard. */
  "Copy command": { command: "install" | "run"; os: "unix" | "windows"; copied: boolean };
};

export type EventName = keyof Events;
export type EventData<E extends EventName> = Events[E];

export function trackEvent<E extends EventName>(name: E, data: Events[E]) {
  track(name, data);
  if (!posthogEnabled) return;
  // Share the import started by instrumentation-client, including clicks made while it is loading.
  void import("posthog-js").then(({ default: posthog }) => posthog.capture(name, data)).catch(() => {
    // Keep links and clipboard actions working even if tracking fails.
  });
}
