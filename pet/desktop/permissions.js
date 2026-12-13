/**
 * What the system lets the desktop app do, for the onboarding's Permissions step (screen.html): asked for, read back
 * every second or so while that step is on screen, and sent to Perry (convex/pet.ts, permissions) so the dashboard's
 * Get started checklist knows. Only what a platform has is listed:
 *
 *   microphone     talking to Perry and meeting notes (a Mac asks; Windows has a switch in its Settings)
 *   accessibility  the global Talk keys, reading controls and desktop input (a Mac's Privacy & Security)
 *   screen         showing Perry the screen, and a call's other side (a Mac; it only works after the app restarts)
 *   notifications  heads-ups, answered by a test one (no system lets an app read the setting back)
 *   login          the app opening at login (login.js)
 *   wake           waking the computer for scheduled work (Windows, convex/wake.ts, server/wake.ts)
 *
 * Nothing here runs by itself: each call is the page asking.
 */

import { desktopCapturer, Notification, shell, systemPreferences } from "electron";

const MAC_PRIVACY = "x-apple.systempreferences:com.apple.preference.security?Privacy_";
/** Where each one is set, by system: fixed addresses, so a page can never name one. */
const SETTINGS = {
  darwin: {
    microphone: `${MAC_PRIVACY}Microphone`,
    accessibility: `${MAC_PRIVACY}Accessibility`,
    screen: `${MAC_PRIVACY}ScreenCapture`,
    notifications: "x-apple.systempreferences:com.apple.Notifications-Settings.extension",
    login: "x-apple.systempreferences:com.apple.LoginItems-Settings.extension",
  },
  win32: {
    microphone: "ms-settings:privacy-microphone",
    notifications: "ms-settings:notifications",
    login: "ms-settings:startupapps",
    wake: "ms-settings:powersleep",
  },
};
const ROWS = {
  darwin: ["microphone", "accessibility", "screen", "notifications", "login"],
  win32: ["microphone", "notifications", "login", "wake"],
  linux: ["notifications", "login"],
};
/** How long a test notification gets to show or fail. */
const NOTICE_WAIT_MS = 4000;

/**
 * `state` is the app's own file (desktopState): where the answer to the test notification is kept. `login` and `wake`
 * are { get(), set(on) } for the two switches; `wake` is left out where Perry isn't there to ask.
 */
export function permissions({ state, login, wake, platform = process.platform }) {
  const rows = ROWS[platform] ?? ROWS.linux;
  /** Whether the screen was already allowed as this app began: if not, allowed later, it works from the next start. */
  const screenAtStart = platform === "darwin" ? systemPreferences.getMediaAccessStatus("screen") === "granted" : true;
  let asking = null;

  /** "granted" | "denied" | "not-determined" | "restricted" | "unknown" of each row, and `restart` where it takes one. */
  async function status() {
    const out = [];
    for (const id of rows) {
      let value = "unknown";
      let restart = false;
      try {
        if (id === "microphone") {
          // Windows says "unknown" for a system with no per-app switch.
          value = systemPreferences.getMediaAccessStatus("microphone");
        } else if (id === "accessibility") value = systemPreferences.isTrustedAccessibilityClient(false) ? "granted" : "not-determined";
        else if (id === "screen") {
          value = systemPreferences.getMediaAccessStatus("screen");
          restart = value === "granted" && !screenAtStart;
        } else if (id === "notifications") value = state.read().notificationsOk === true ? "granted" : state.read().notificationsOk === false ? "denied" : "not-determined";
        else if (id === "login") value = login.get() ? "granted" : "not-determined";
        else if (id === "wake") value = (await wake?.get().catch(() => null)) === false ? "not-determined" : "granted";
      } catch {
        value = "unknown";
      }
      out.push({ id, status: value, ...(restart ? { restart } : {}) });
    }
    return out;
  }

  /** The system's own switch for one of them, when there is one. */
  function openSettings(id) {
    const url = SETTINGS[platform]?.[id];
    if (!url) return false;
    void shell.openExternal(url).catch(() => {});
    return true;
  }

  /** A notification shown, or failing to be: the only answer the system gives. */
  function testNotice() {
    if (!Notification.isSupported()) return Promise.resolve(false);
    return new Promise((resolve) => {
      const notice = new Notification({ title: "Perry", body: "This is how Perry will tap you on the shoulder." });
      let settled = false;
      const done = (ok) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(ok);
      };
      const timer = setTimeout(() => done(false), NOTICE_WAIT_MS);
      notice.once("show", () => done(true));
      notice.once("failed", () => done(false));
      notice.show();
    });
  }

  /**
   * Asks for one, in the way its system has: a prompt where there is one, else its Settings page. `on` is for the
   * two switches. Answers { opened } (true when a Settings page was opened, so the page can show how) and the rows now.
   */
  async function ask(id, on) {
    if (!rows.includes(id)) return { opened: false, rows: await status() };
    // One at a time: a second press while a system prompt waits is the same question.
    if (asking) return { opened: false, rows: await status() };
    asking = id;
    let opened = false;
    try {
      if (id === "microphone") {
        if (platform === "darwin" && systemPreferences.getMediaAccessStatus("microphone") === "not-determined") await systemPreferences.askForMediaAccess("microphone").catch(() => false);
        else if (systemPreferences.getMediaAccessStatus("microphone") !== "granted") opened = openSettings(id);
      } else if (id === "accessibility") {
        // true asks: macOS shows its own prompt, with a button to the right pane.
        if (!systemPreferences.isTrustedAccessibilityClient(true)) opened = openSettings(id);
      } else if (id === "screen") {
        if (systemPreferences.getMediaAccessStatus("screen") === "not-determined") await desktopCapturer.getSources({ types: ["screen"], thumbnailSize: { width: 0, height: 0 } }).catch(() => {});
        if (systemPreferences.getMediaAccessStatus("screen") !== "granted") opened = openSettings(id);
      } else if (id === "notifications") {
        const ok = await testNotice();
        state.save({ notificationsOk: ok });
        if (!ok) opened = openSettings(id);
      } else if (id === "login") login.set(on !== false);
      else if (id === "wake") await wake?.set(on !== false);
    } finally {
      asking = null;
    }
    return { opened, rows: await status() };
  }

  return { rows: () => rows, status, ask, openSettings, platform };
}

/** { microphone: true, … } for Perry: whether each is allowed. */
export const granted = (list) => Object.fromEntries(list.map((row) => [row.id, row.status === "granted"]));
