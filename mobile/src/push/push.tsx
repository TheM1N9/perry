/**
 * Push for the paired phone: registering its token with Perry on each
 * connection, what a tapped notification or its Approve and Deny buttons do,
 * and clearing approval notifications that no longer wait.
 *
 * Mounted around the tabs, so it lives exactly as long as the pairing.
 * Permission is asked only when the owner presses the button for it
 * (cards.tsx), never at launch.
 */
import { router } from "expo-router";
import { createContext, use, useCallback, useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Alert, AppState, Platform } from "react-native";
import { BackendClient, BackendError } from "@/client/backend";
import { useConvex } from "@/client/react";
import { api } from "@/convex/_generated/api";
import type { Id } from "@/convex/_generated/dataModel";
import { errorText } from "@/lib/format";
import { answerFromNotification, type Outcome } from "~/needs-you/decide";
import { usePerry, type Server } from "~/perry/provider";
import { sentSomewhere } from "~/perry/sent";
import { perryFetch } from "~/perry/server";
import * as device from "./device";
import { hrefFor, payloadOf, SNOOZE_MINUTES } from "./payload";
import { PushUnavailable } from "./types";

export type PushStatus =
  | { kind: "checking" }
  /** Not asked yet. */
  | { kind: "ask" }
  | { kind: "denied" }
  /** Registered. `previews` is unset where the server does not say. */
  | { kind: "on"; previews?: boolean }
  /** This build or phone cannot get a token (no paid Apple account, Expo Go on Android). */
  | { kind: "unavailable"; reason: string }
  /** Perry on the computer cannot send to this phone. */
  | { kind: "server"; reason: string }
  | { kind: "error"; reason: string };

type Push = {
  status: PushStatus;
  /** Ask the phone for permission, then register. */
  turnOn: () => Promise<void>;
  /** Shows previews or not; on a refusal the switch goes back and the refusal is thrown, for the caller to say. */
  setPreviews: (previews: boolean) => Promise<void>;
  /** The last thing an answer led to, shown on the Board in a line: a quiet one goes by itself, a warning when dismissed. */
  outcome: Outcome | null;
  say: (outcome: Outcome | null) => void;
};

const Context = createContext<Push | null>(null);

export function usePush(): Push {
  const push = use(Context);
  if (!push) throw new Error("Wrap the screen in <PushProvider>.");
  return push;
}

/**
 * The push functions are called by name: a server without them answers 404,
 * which is how an older Perry is told apart.
 */
const call = <T,>(client: BackendClient, path: "push:register" | "push:unregister" | "push:forgetActivity" | "push:setPrefs", args: object) => client.call<T>(path, args, { timeoutMs: 15_000 }).then((result) => result.value);

/** `sending` is false when Perry on the computer has nothing to push to this phone with (no Firebase key for an Android phone). */
type Prefs = { notify?: { previews?: boolean }; sending?: boolean } | null;

/** Why registering failed, as the owner should hear it. */
function refusal(error: unknown): PushStatus {
  if (error instanceof PushUnavailable) return { kind: "unavailable", reason: error.message };
  if (error instanceof BackendError && error.status === 404) return { kind: "server", reason: "Perry on your computer can't send push notifications yet. Update it from its dashboard: Updates, in Settings." };
  // An older Perry takes only Expo's tokens, which an Android phone no longer gives.
  if (error instanceof BackendError && /Expo push token/i.test(error.message)) return { kind: "server", reason: "Perry on your computer is too old to push to Android phones. Update it from its dashboard: Updates, in Settings." };
  // The dashboard key is not a phone: push goes to paired devices.
  if (error instanceof BackendError && /paired phone/i.test(error.message)) return { kind: "server", reason: "Pair this phone with a code from Settings → Devices on your computer to get push notifications." };
  return { kind: "error", reason: errorText(error) };
}

/** Unpairing: stop pushes to this phone, with a client of its own as the session's is closing. */
function forgetToken(server: Server) {
  const client = new BackendClient(server.url, { fetch: perryFetch(server.key, { calls: true, stream: false }, () => {}) });
  // A phone already removed from Perry had its token deleted there.
  void call(client, "push:unregister", { key: server.key }).then(() => call(client, "push:forgetActivity", { key: server.key })).catch(() => {}).finally(() => client.close());
}

/** Done or Snoozed pressed on a to-do's notification: the same calls the To-dos tab makes (convex/todos.ts). */
async function answerTodo(client: BackendClient, key: string, todoId: string, done: boolean): Promise<Outcome> {
  try {
    const id = todoId as Id<"todos">;
    if (done) await client.mutation(api.todos.setDone, { key, id, done: true });
    else await client.mutation(api.todos.pushBack, { key, id, minutes: SNOOZE_MINUTES });
    return { tone: "quiet", text: done ? "Marked done." : "Snoozed for an hour." };
  } catch (error) {
    return { tone: "warning", text: `Couldn't ${done ? "mark it done" : "snooze it"}: ${errorText(error)}` };
  }
}

export function PushProvider({ children }: { children: ReactNode }) {
  const { session, connection } = usePerry();
  const client = useConvex();
  const server = session!.server;
  const { key } = server;
  const { gate } = session!;
  /**
   * Whether a call can leave now. Back from the background, the connection still
   * reads online while the gate is shut until Perry is found again, so effects
   * wait on `connection`, which is reported anew once it is.
   */
  const reachable = useCallback(() => connection.status === "online" && gate.calls, [connection, gate]);
  const [status, setStatus] = useState<PushStatus>({ kind: "checking" });
  const [outcome, say] = useState<Outcome | null>(null);
  /** What a notification's button asked of Perry, in the order pressed: an approval answered, a to-do ticked off or snoozed. */
  const [actions, setActions] = useState<({ kind: "approval"; approvalId: string; approved: boolean } | { kind: "todo"; todoId: string; done: boolean } | { kind: "open"; noticeId: string })[]>([]);
  /** Bumped to check permission and register again. */
  const [round, setRound] = useState(0);

  // Permission may have been changed in the phone's settings while away.
  useEffect(() => {
    const subscription = AppState.addEventListener("change", (state) => { if (state === "active") setRound((count) => count + 1); });
    const stop = device.onTokenChange(() => setRound((count) => count + 1));
    return () => { subscription.remove(); stop(); };
  }, []);

  // A push that arrives with the app in front is shown, as on the iPhone (device.ts).
  useEffect(() => device.showInForeground(), []);

  // Registered again on each connection: the token can change, and the server keeps one a phone (E41).
  useEffect(() => {
    let current = true;
    const report = (next: PushStatus) => { if (current) setStatus(next); };
    void (async () => {
      try {
        await device.setup();
        // A build that can never have a token is not asked for permission it could not use (E43).
        const never = device.unavailable();
        if (never) {
          report({ kind: "unavailable", reason: never });
          if (reachable()) await call(client, "push:unregister", { key }).catch(() => {});
          return;
        }
        const permission = await device.permission();
        if (permission !== "granted") {
          report({ kind: permission === "undetermined" ? "ask" : "denied" });
          // A token Perry still held would stand in for Telegram or WhatsApp, for pushes the phone never shows.
          if (permission === "denied" && reachable()) await call(client, "push:unregister", { key }).catch(() => {});
          return;
        }
        if (!reachable()) return;
        const token = await device.pushToken();
        if (!current) return;
        const registered = await call<Prefs>(client, "push:register", { key, token, platform: Platform.OS });
        if (registered?.sending === false) report({ kind: "server", reason: "Perry on your computer isn't set up to push to Android phones yet." });
        else report({ kind: "on", previews: registered?.notify?.previews });
      } catch (error) {
        report(refusal(error));
      }
    })();
    return () => { current = false; };
  }, [client, key, reachable, round]);

  const turnOn = useCallback(async () => {
    try {
      await device.setup();
      await device.requestPermission();
    } catch (error) {
      setStatus(refusal(error));
      return;
    }
    setRound((count) => count + 1);
  }, []);

  const setPreviews = useCallback(async (previews: boolean) => {
    setStatus({ kind: "on", previews });
    try {
      await call(client, "push:setPrefs", { key, notify: { previews } });
    } catch (error) {
      setStatus({ kind: "on", previews: !previews });
      throw error;
    }
  }, [client, key]);

  // Taps: open what it is about, and take an Approve or Deny to be sent.
  useEffect(() => device.onTap((tap) => {
    const payload = payloadOf(tap.data);
    if (!payload) return;
    say(null);
    sentSomewhere();
    router.navigate(hrefFor(payload, tap.action !== "open"));
    const { approvalId, todoId, noticeId } = payload;
    if (noticeId && tap.action === "open") setActions(queue => [...queue, { kind: "open", noticeId }]);
    if ((tap.action === "approve" || tap.action === "deny") && payload.kind === "approval" && approvalId) {
      setActions((queue) => [...queue, { kind: "approval", approvalId, approved: tap.action === "approve" }]);
    } else if ((tap.action === "done" || tap.action === "snooze") && todoId) {
      setActions((queue) => [...queue, { kind: "todo", todoId, done: tap.action === "done" }]);
    }
  }), []);

  // One at a time, once Perry is connected: nothing leaves the phone before that (perry/server.ts).
  const sending = useRef(false);
  useEffect(() => {
    const next = actions[0];
    if (!next || sending.current) return;
    // An approval's answer is told on the Board, where its tap leads; a to-do's tap leads to To-dos, which shows it done or not,
    // so only a failure is said, as an alert, wherever the owner is.
    if (next.kind === "open") {
      if (!reachable()) return;
      sending.current = true;
      void client.mutation(api.notices.respond, { key, id: next.noticeId as Id<"sent"> }).catch(() => {}).finally(() => {
        sending.current = false;
        setActions(queue => queue.slice(1));
      });
      return;
    }
    const todo = next.kind === "todo";
    if (!reachable()) {
      if (!todo) say({ tone: "quiet", text: "Your answer is sent when Perry is connected.", pending: true });
      return;
    }
    sending.current = true;
    if (!todo) say({ tone: "quiet", text: "Sending your answer…", pending: true });
    const answer = next.kind === "approval" ? answerFromNotification(client, key, next.approvalId, next.approved) : answerTodo(client, key, next.todoId, next.done);
    void answer
      .then((outcome) => { if (!todo) say(outcome); else if (outcome.tone === "warning") Alert.alert("Perry", outcome.text); })
      .finally(() => {
        sending.current = false;
        setActions((queue) => queue.slice(1));
      });
  }, [actions, reachable, client, key]);

  // An approval answered elsewhere or expired leaves the notification list (E46).
  useEffect(() => {
    if (!reachable()) return;
    const sweep = async () => {
      for (const notification of await device.presented()) {
        const payload = payloadOf(notification.data);
        if (payload?.kind !== "approval" || !payload.approvalId) continue;
        if (await client.query(api.approvals.active, { key, id: payload.approvalId }) === null) await device.dismiss(notification.id);
      }
    };
    // Tidying only: a failure leaves the notification, and tapping it says what became of it.
    const run = () => { void sweep().catch(() => {}); };
    const stop = client.onUpdate(api.approvals.pending, { key }, run, () => {});
    run();
    return stop;
  }, [client, key, reachable]);

  // Only a server that proved to be the paired one is sent the key on the way out.
  const leaving = useRef({ server, verified: false });
  leaving.current = { server, verified: connection.status === "online" };
  useEffect(() => () => {
    if (leaving.current.verified) forgetToken(leaving.current.server);
  }, [key]);

  const value = useMemo(() => ({ status, turnOn, setPreviews, outcome, say }), [status, turnOn, setPreviews, outcome]);
  return <Context value={value}>{children}</Context>;
}
