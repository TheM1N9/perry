/**
 * This app's own updates: its JavaScript, newer, from the Perry it is paired with (app/api/phone-app). expo-updates
 * checks its signature against the certificate this app was built with, keeps it beside the one running, and goes back
 * by itself when a new one doesn't start, or keeps closing soon after (patches/expo-updates). What needs a new build (a
 * native module, an icon, a permission) never comes this way: the runtime version, a hash of the native side, must match.
 *
 * On iPhone only: Android's side of expo-updates hasn't those patches, and no update is made for it.
 */
import * as Updates from "expo-updates";
import { useEffect, useSyncExternalStore } from "react";
import { Platform } from "react-native";
import { flushDrafts } from "~/chats/drafts";
import { readKept, writeKept } from "~/chats/kept";
import { sendingNow } from "~/chats/outbox";
import type { Connection } from "~/perry/connection";
import { usePerry } from "~/perry/provider";
import { notRestarting, restarting } from "./restarted";

export type AppUpdate =
  | { kind: "idle" | "checking" | "current" | "available" | "ready" | "restarting" }
  | { kind: "downloading"; progress: number }
  /** Update was tapped, and it is downloaded: the app restarts once no message is on its way. */
  | { kind: "waiting" }
  /** Perry's newer app needs to be installed again: no update can bring it. */
  | { kind: "build" }
  /** The last one broke as it opened, or kept closing soon after, and the app went back. Never taken again; a newer one is. */
  | { kind: "back" }
  | { kind: "failed"; why: string };

/** Off in a development build, whose JavaScript is Metro's. */
export const UPDATES = Platform.OS === "ios" && Updates.isEnabled;

let state: AppUpdate = { kind: "idle" };
let auto = true;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => { listeners.add(listener); return () => { listeners.delete(listener); }; };
const changed = () => listeners.forEach((listener) => listener());
const set = (next: AppUpdate) => { state = next; changed(); };
const is = (...kinds: AppUpdate["kind"][]) => kinds.includes(state.kind);
const AUTO = "app-updates";
const autoRead = UPDATES ? readKept<{ auto: boolean }>(AUTO).then((kept) => { if (kept?.auto === false) { auto = false; changed(); } }) : null;

export const useAppUpdate = () => useSyncExternalStore(subscribe, () => state, () => state);
export const useAutoUpdate = () => useSyncExternalStore(subscribe, () => auto, () => auto);
export function setAutoUpdate(on: boolean) {
  auto = on;
  writeKept(AUTO, { auto: on });
  if (on && perry && UPDATES) from(perry);
  park();
  changed();
}

/** In plain words; the library's own go to the log. */
function why(error: unknown): string {
  const text = error instanceof Error ? error.message : String(error);
  console.warn("[app update]", text);
  if (/code sign|signature|keyid/i.test(text)) return "This update isn't signed by Perry, so it wasn't installed.";
  return "Couldn't get the update. The app stays as it is.";
}

/**
 * Where updates come from, kept by expo-updates between launches: it looks there itself at each start, before any of this
 * runs (app.config.ts), so a fixed one still arrives when this one is stuck. With "Update automatically" off, it is sent
 * nowhere again by an app that works; with one downloaded, only once that one does, so a fix for it can arrive.
 */
const lookAt = (updateUrl: string) => Updates.setUpdateURLAndRequestHeadersOverride({ updateUrl, requestHeaders: {} });
const nowhere = () => lookAt("https://perry.invalid/api/phone-app/manifest");
const from = (url: string) => lookAt(`${url}/api/phone-app/manifest`);
const park = () => { if (!auto && UPDATES && !is("downloading", "ready", "waiting")) nowhere(); };

/** Where the paired Perry is now; null while there is none. What was asked of an address since left changes nothing. */
let perry: string | null = null;
/** Unpairing: the next start asks that Perry for nothing. */
export function forgetUpdates() {
  if (!UPDATES) return;
  perry = null;
  nowhere();
  if (!is("downloading", "ready", "waiting", "restarting")) set({ kind: "idle" });
}

/** The newest update this phone had: when an older one runs, for the same build, the app went back. Said once. */
const NEWEST = "app-updates-newest";
const keepNewest = (at: string | undefined) => writeKept(NEWEST, { runtime: Updates.runtimeVersion, at });
let backNotice = false;
if (UPDATES && Updates.createdAt) {
  const running = Updates.createdAt;
  void readKept<{ runtime?: string; at?: string }>(NEWEST).then((kept) => {
    if (kept?.at && kept.runtime === Updates.runtimeVersion && new Date(kept.at) > running) { backNotice = true; set({ kind: "back" }); }
    // The built-in app is no update: another install may bring an older one.
    keepNewest(Updates.isEmbeddedLaunch ? undefined : running.toISOString());
  });
}
export const useBackNotice = () => useSyncExternalStore(subscribe, () => backNotice, () => backNotice);
export function closeBackNotice() { backNotice = false; changed(); }

type Build = { runtimeVersion: string; createdAt: string };
const ASK_MS = 15_000;
/** The builds of the app Perry has an update for; null from a Perry too old to have any. */
async function buildsAt(url: string): Promise<Build[] | null> {
  const stop = new AbortController();
  const timer = setTimeout(() => stop.abort(), ASK_MS);
  try {
    const response = await fetch(`${url}/api/phone-app/builds`, { signal: stop.signal });
    if (response.status === 404) return null;
    if (!response.ok) throw new Error(`Perry answered ${response.status}`);
    return ((await response.json()) as { ios: Build[] }).ios;
  } finally {
    clearTimeout(timer);
  }
}

let checking: Promise<void> | null = null;
/** Someone tapped Check and waits for the answer, also from a check already under way. */
let byHand = false;

export function check(tapped: boolean): void {
  if (!UPDATES) return;
  if (is("downloading", "ready", "waiting", "restarting")) {
    // A fix for the one that opens next comes from where Perry is now, also when paired anew.
    if (perry) from(perry);
    return;
  }
  if (tapped) { byHand = true; set({ kind: "checking" }); }
  checking ??= checkAll().finally(() => { checking = null; byHand = false; });
}

/** Again when Perry moved to another address meanwhile. */
async function checkAll() {
  await autoRead;
  for (let url = perry; url; url = perry === url || is("ready") ? null : perry) await checkAt(url);
  if (is("checking")) set({ kind: "idle" });
}

async function checkAt(url: string) {
  try {
    const builds = await buildsAt(url);
    if (perry !== url) return;
    if (!builds) return set(byHand ? { kind: "failed", why: "Update Perry on your computer first." } : { kind: "idle" });
    from(url);
    const found = await Updates.checkForUpdateAsync();
    if (perry !== url) return;
    if (found.isAvailable) {
      set({ kind: "available" });
      if (auto && !byHand) await download();
      return;
    }
    if (found.reason === Updates.UpdateCheckResultNotAvailableReason.UPDATE_PREVIOUSLY_FAILED) return set({ kind: "back" });
    // Perry's is for other builds than this one, and newer: a Perry behind this app says nothing of it.
    const other = builds.length > 0 && builds.every((build) => build.runtimeVersion !== Updates.runtimeVersion);
    set({ kind: other && builds.some((build) => new Date(build.createdAt) > (Updates.createdAt ?? new Date(0))) ? "build" : "current" });
  } catch (error) {
    const reason = why(error);
    // Not asked for, the row stays as it was, unless the update was refused.
    if (perry === url && (byHand || /wasn't installed/.test(reason))) set({ kind: "failed", why: reason });
    else if (is("downloading")) set({ kind: "available" });
  } finally {
    park();
  }
}

async function download() {
  set({ kind: "downloading", progress: 0 });
  const subscription = Updates.addUpdatesStateChangeListener(({ context }) => {
    if (state.kind === "downloading" && context.downloadProgress !== undefined) set({ kind: "downloading", progress: context.downloadProgress });
  });
  try {
    const fetched = await Updates.fetchUpdateAsync();
    if (fetched.isNew) keepNewest((fetched.manifest as { createdAt?: string }).createdAt);
    set({ kind: fetched.isNew ? "ready" : "current" });
  } finally {
    subscription.remove();
  }
}

/** Whether Settings, with its Update row, is in front: the app restarts only there, never over something else begun since. */
let inFront = false;
export function updateRowInFront() {
  inFront = true;
  return () => { inFront = false; if (state.kind === "waiting") set({ kind: "ready" }); };
}

/** One tap: what is left of downloading it, after any check under way, then the restart (restartWhenSent). */
export async function install() {
  if (is("available")) {
    set({ kind: "downloading", progress: 0 });
    await checking;
    if (!is("ready")) {
      try {
        if (!perry) return set({ kind: "idle" });
        from(perry);
        await download();
      } catch (error) {
        set({ kind: "failed", why: why(error) });
      }
      park();
    }
  }
  if (is("ready") && inFront) set({ kind: "waiting" });
}

/** Restarts the app into the update once no message is on its way. What is typed and not sent is kept (chats/drafts.ts). */
export function restartWhenSent(): () => void {
  const restart = () => {
    if (state.kind !== "waiting" || sendingNow()) return;
    set({ kind: "restarting" });
    flushDrafts();
    restarting();
    Updates.reloadAsync().catch((error: unknown) => { notRestarting(); set({ kind: "failed", why: why(error) }); });
  };
  const timer = setInterval(restart, 500);
  restart();
  return () => clearInterval(timer);
}

/** Whether Perry can be asked for an update: also when he is too new for this app, which is when it needs one most. */
export const updatesReached = (connection: Connection) => connection.status === "online" || (connection.status === "outdated" && connection.update === "app");

/** Looks for an update each time Perry is reached, coming back to the app too, and when "Update automatically" is turned on. */
export function useAppUpdates() {
  const { connection, session } = usePerry();
  const auto = useAutoUpdate();
  const url = session?.server.url;
  // Each time Perry is reached is a new `connection`, also when it was online before.
  useEffect(() => {
    perry = (connection.status === "outdated" ? connection.url : url) ?? null;
    if (updatesReached(connection)) check(false);
  }, [connection, url, auto]);
}
