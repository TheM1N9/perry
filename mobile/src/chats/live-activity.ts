/**
 * A running chat reply on the lock screen and in the Dynamic Island (iPhone; modules/perry-live-activity, plugins/live-activity),
 * and on Android as one ongoing notification, promoted to a "Live Update" on Android 16 (modules/perry-live-activity/android).
 * The system draws the clock itself, so Perry only says when the step or the state changes: at most one update every few
 * seconds, and none while nothing changes but a refresh of the "out of date" time every so often while the app is awake.
 * One activity at a time, so the controller below holds one piece of content and one timer. The watching that decides what
 * to say is in live-activity-watch.tsx. Android has no push token for it yet: the computer cannot update it (phase 3, FCM).
 */
import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo";
import { Platform } from "react-native";

export type ChatActivityState = "working" | "needs-you" | "done" | "failed" | "stopped";
export type ChatActivityContent = {
  chatId: string;
  title: string;
  state: ChatActivityState;
  /** The step in plain words, or for a state that has ended, the reply's first line or what went wrong. */
  step: string;
  /** Milliseconds since 1970. */
  startedAt: number;
  endedAt?: number;
};

type Native = {
  show(chatId: string, title: string, state: string, step: string, startedAt: number, endedAt: number | null, staleSeconds: number, push: boolean): Promise<boolean>;
  end(chatId: string | null, afterSeconds: number): Promise<void>;
  watchPush(): Promise<void>;
  /** The chat of the activity on screen, if any. */
  current(): string | null;
  addListener(event: "onStop", listener: (event: { chatId: string }) => void): { remove(): void };
  addListener(event: "onToken", listener: (event: { chatId: string; token: string }) => void): { remove(): void };
  addListener(event: "onStartToken", listener: (event: { token: string }) => void): { remove(): void };
};

// Absent in a browser, in Expo Go and in a build made before it.
const native = Platform.OS === "ios" || Platform.OS === "android" ? requireOptionalNativeModule<Native>("PerryChatActivity") : null;
export const chatActivityAvailable = native !== null;

/**
 * Two updates at least this far apart (ActivityKit has a budget, and a step can change several times in a second). Android has no such
 * budget, and no timers while the app is in the background (React Native pauses them there): `set` sends there at once.
 */
const MIN_GAP_MS = 4_000;
/** Seconds after an update when the system calls it out of date: the activity then says to open Perry rather than a step long gone. */
const STALE_SECONDS = 60;
/** While the app is awake the time is pushed out again this often, so a step that takes minutes is not called out of date. */
const REFRESH_MS = 45_000;

/** Whether this build has push (app.config.ts): an activity then asks for a token, so the computer can go on updating it. */
export const chatActivityPush = () => Platform.OS === "ios" && Constants.expoConfig?.extra?.iosPush !== false;

class Controller {
  private latest: ChatActivityContent | undefined;
  /** What it last said, until it ends: a button's answer ("Stopped") is said in the same words about the same chat. */
  private current: ChatActivityContent | undefined;
  private lastSent = 0;
  private timer: ReturnType<typeof setTimeout> | undefined;
  /** The native calls one after another: they are Swift tasks that start in no set order, and an end must not pass the show before it. */
  private chain: Promise<unknown> = Promise.resolve();
  private push = false;
  /** Called once an activity of this chat is over, for the computer to be told (src/chats/live-activity-watch.tsx). */
  ended: ((chatId: string) => void) | undefined;

  private queue<T>(job: () => Promise<T>): Promise<T | undefined> {
    const next = this.chain.then(job).catch(() => undefined);
    this.chain = next;
    return next;
  }

  private cancel() {
    clearTimeout(this.timer);
    this.timer = undefined;
  }

  /** Says this, at once if the last update is old enough and else a moment later (the latest wins); then again before it goes out of date. */
  set(content: ChatActivityContent, push: boolean) {
    if (!native) return;
    const same = this.latest && this.latest.chatId === content.chatId && this.latest.state === content.state && this.latest.step === content.step && this.latest.title === content.title;
    this.latest = content;
    this.current = content;
    this.push = push;
    // What is already said is not said again before it is time to refresh it.
    if (same && (this.timer !== undefined || Platform.OS === "android")) return;
    this.cancel();
    if (Platform.OS === "android") { this.send(); return; }
    this.timer = setTimeout(() => this.send(), Math.max(0, this.lastSent + MIN_GAP_MS - Date.now()));
  }

  private send() {
    this.timer = undefined;
    const content = this.latest;
    if (!native || !content) return;
    this.lastSent = Date.now();
    void this.queue(async () => {
      const shown = await native.show(content.chatId, content.title, content.state, content.step, content.startedAt / 1000, null, STALE_SECONDS, this.push);
      if (this.latest !== content) return;
      // Not shown (switched off, or the app is not in front where a start must be made): nothing to refresh until it is said again.
      if (shown && this.timer === undefined) this.timer = setTimeout(() => this.send(), REFRESH_MS);
    });
  }

  /** The last word on it (the reply is ready, failed or was stopped), then it goes after `seconds`. Not held back. */
  finish(content: ChatActivityContent, seconds: number) {
    if (!native) return Promise.resolve();
    this.cancel();
    this.latest = undefined;
    this.current = undefined;
    const push = this.push;
    return this.queue(async () => {
      if (await native.show(content.chatId, content.title, content.state, content.step, content.startedAt / 1000, (content.endedAt ?? Date.now()) / 1000, 0, push)) await native.end(content.chatId, seconds);
      this.ended?.(content.chatId);
    });
  }

  /** `finish` for what it last showed, with another state and line. */
  finishCurrent(state: ChatActivityState, step: string, seconds: number) {
    const current = this.current;
    return current ? this.finish({ ...current, state, step, endedAt: Date.now() }, seconds) : Promise.resolve();
  }

  /** Gone at once: this chat's, or whichever there is. */
  end(chatId?: string) {
    // One named that is not the one shown (the chat the owner just opened): nothing to end, nothing to tell.
    if (native && chatId && native.current() !== chatId && this.current?.chatId !== chatId) return Promise.resolve();
    const was = chatId ?? this.current?.chatId ?? native?.current() ?? undefined;
    this.cancel();
    this.latest = undefined;
    this.current = undefined;
    if (!native) return Promise.resolve();
    return this.queue(async () => { await native.end(chatId ?? null, 0); if (was) this.ended?.(was); });
  }

  /** The timer only: the activity itself stays where it is. */
  dispose() {
    this.cancel();
    this.latest = undefined;
    this.current = undefined;
  }
}

export const chatActivity = new Controller();

/** Unpairing, or Perry's vault changing: it goes at once, and nothing of the chat stays on the lock screen. */
export const endChatActivity = () => chatActivity.end();

/** This build can have push (a token for the activity, one to start it from the computer): asks the system for them. */
export const watchChatActivityPush = () => native?.watchPush().catch(() => {});

/** The system's token for starting an activity by push (iOS 17.2 on), once it has one and whenever it changes. */
export function onChatActivityStartToken(listener: (token: string) => void): () => void {
  const subscription = native?.addListener("onStartToken", ({ token }) => listener(token));
  return () => subscription?.remove();
}

/** Stop pressed on the activity, as the chat it is for. */
export function onChatActivityStop(listener: (chatId: string) => void): () => void {
  const subscription = native?.addListener("onStop", ({ chatId }) => listener(chatId));
  return () => subscription?.remove();
}

/** The system's push token for the activity, once it has one and whenever it changes. */
export function onChatActivityToken(listener: (chatId: string, token: string) => void): () => void {
  const subscription = native?.addListener("onToken", ({ chatId, token }) => listener(chatId, token));
  return () => subscription?.remove();
}
