/**
 * Google's push service, straight to it: what the Android app gets, in place of Expo's push service (server/push.ts, which still
 * serves the iPhone). Firebase Cloud Messaging's HTTP v1 API, signed in with a service account's key, kept on this computer:
 *
 *   PERRY_FCM_SERVICE_ACCOUNT        the Firebase Admin service-account key's path (default ~/.perry-android/fcm-service-account.json)
 *   PERRY_FCM_SERVICE_ACCOUNT_JSON   or the key's text itself
 *
 * Without a key nothing is sent to an Android phone, and the app says so in Settings → Notifications (it asks `fcmConfigured`
 * through push:register). No Google library: the key signs a JWT (RS256), which Google trades for an access token, kept until
 * shortly before it runs out. Neither the key nor a device token is ever logged.
 *
 * A message is data-only: expo-notifications on the phone shows one with a title and message even when the app is asleep or
 * killed, with its channel and buttons (a notification message would be shown by the system, without buttons), and reads
 * `body` as the notification's own data. What is sent, to whom and when is decided in convex/notify.ts and convex/push.ts.
 */
import { createPrivateKey, sign, type KeyObject } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { PushMessage, PushResult } from "./push";

const SCOPE = "https://www.googleapis.com/auth/firebase.messaging";
const TIMEOUT_MS = 15_000;
/** A new access token is asked for this long before the last one runs out. */
const RENEW_BEFORE_MS = 5 * 60_000;
/** Without a key, the file is looked for again after this long (a key put there later is found without a restart). */
const RECHECK_MS = 60_000;
/** After Google answers 429 or 5xx, nothing is sent for this long, whatever else is asked. */
const BACKOFF_MS = 30_000;
const DEFAULT_KEY = join(homedir(), ".perry-android", "fcm-service-account.json");

type Account = { key: KeyObject; email: string; project: string; tokenUri: string };

let account: Account | null = null;
let checkedAt = 0;
let access: { value: string; until: number } | undefined;
let signingIn: Promise<string | null> | undefined;
let backoffUntil = 0;

function load(): Account | null {
  if (account) return account;
  if (Date.now() - checkedAt < RECHECK_MS) return null;
  checkedAt = Date.now();
  try {
    const file = process.env.PERRY_FCM_SERVICE_ACCOUNT?.trim() || DEFAULT_KEY;
    const text = process.env.PERRY_FCM_SERVICE_ACCOUNT_JSON?.trim() || (existsSync(file) ? readFileSync(file, "utf8") : "");
    if (!text) return null;
    const parsed = JSON.parse(text) as { private_key?: string; client_email?: string; project_id?: string; token_uri?: string };
    if (!parsed.private_key || !parsed.client_email || !parsed.project_id) throw new Error("it lacks private_key, client_email or project_id");
    account = {
      key: createPrivateKey(parsed.private_key), email: parsed.client_email, project: parsed.project_id,
      tokenUri: parsed.token_uri?.startsWith("https://") ? parsed.token_uri : "https://oauth2.googleapis.com/token",
    };
  } catch (error) {
    // Said once a minute at most (the next check): never the key.
    // Never the error's own text: a JSON parse error can quote the key.
    console.warn(`[perry] Android push is off: the FCM service account is unusable (${error instanceof SyntaxError ? "it is not valid JSON" : error instanceof Error && error.message.startsWith("it lacks") ? error.message : "it could not be read"}).`);
  }
  return account;
}

/** Whether this computer can send to Android phones. */
export const fcmConfigured = () => load() !== null;

const base64url = (value: Buffer | string) => Buffer.from(value).toString("base64url");

async function fetchAccessToken(a: Account): Promise<string | null> {
  const now = Math.floor(Date.now() / 1000);
  const head = `${base64url(JSON.stringify({ alg: "RS256", typ: "JWT" }))}.${base64url(JSON.stringify({ iss: a.email, scope: SCOPE, aud: a.tokenUri, iat: now, exp: now + 3600 }))}`;
  const assertion = `${head}.${base64url(sign("RSA-SHA256", Buffer.from(head), a.key))}`;
  try {
    const response = await fetch(a.tokenUri, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "urn:ietf:params:oauth:grant-type:jwt-bearer", assertion }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    if (!response.ok) {
      await response.body?.cancel();
      console.warn(`[perry] Android push: Google refused the service account (${response.status}).`);
      if (response.status === 429 || response.status >= 500) backoffUntil = Date.now() + BACKOFF_MS;
      return null;
    }
    const answer = await response.json() as { access_token?: string; expires_in?: number };
    if (!answer.access_token) return null;
    access = { value: answer.access_token, until: Date.now() + (answer.expires_in ?? 3600) * 1000 - RENEW_BEFORE_MS };
    return access.value;
  } catch (error) {
    console.warn(`[perry] Android push: Google could not be reached to sign in (${error instanceof Error ? error.name : "error"}).`);
    return null;
  }
}

/** One sign-in at a time, however many sends wait for it. */
function accessToken(a: Account): Promise<string | null> {
  if (access && Date.now() < access.until) return Promise.resolve(access.value);
  signingIn ??= fetchAccessToken(a).finally(() => { signingIn = undefined; });
  return signingIn;
}

// --- What is shown --------------------------------------------------------------------------------------

/**
 * The notification channels the app makes (mobile/src/push/payload.ts says the same): one for each kind of notification,
 * so each can be turned down in the phone's own settings, and a quiet one for a notification that only replaces another.
 */
const KINDS = new Set(["approval", "question", "reply", "todo", "meeting", "health", "news", "headsup", "brief"]);
export const channelFor = (kind: string | undefined, quiet: boolean) => quiet ? "perry_quiet" : kind && KINDS.has(kind) ? `perry_${kind}` : "default";

/** Google's v1 error: a token it does not know, or one that is no good. Anything else is not the token's fault. */
type Failure = { error?: { status?: string; message?: string } };

const resultOf = async (response: Response): Promise<PushResult> => {
  if (response.ok) {
    await response.body?.cancel();
    return { status: "ok" };
  }
  const failure = await response.json().then((json) => json as Failure, () => ({} as Failure));
  const status = failure.error?.status ?? "";
  if (response.status === 429 || response.status >= 500) {
    backoffUntil = Date.now() + BACKOFF_MS;
    return { status: "retry", error: `FCM answered ${response.status} ${status}.` };
  }
  // The access token was refused (revoked, or expired early): a new one is asked for, and the message tried again.
  if (response.status === 401) {
    access = undefined;
    return { status: "retry", error: "FCM did not accept the access token." };
  }
  // convex/push.ts drops a token whose error is "DeviceNotRegistered". INVALID_ARGUMENT is the token's own fault only when it says so.
  if (status === "UNREGISTERED" || response.status === 404 || status === "INVALID_ARGUMENT" && /registration token|not a valid FCM/i.test(failure.error?.message ?? "")) {
    return { status: "error", error: "DeviceNotRegistered" };
  }
  return { status: "error", error: `FCM answered ${response.status} ${status}${response.status === 400 ? `: ${(failure.error?.message ?? "").slice(0, 160)}` : ""}.` };
};

async function post(a: Account, bearer: string, message: object): Promise<PushResult> {
  try {
    const response = await fetch(`https://fcm.googleapis.com/v1/projects/${encodeURIComponent(a.project)}/messages:send`, {
      method: "POST",
      headers: { authorization: `Bearer ${bearer}`, "content-type": "application/json" },
      body: JSON.stringify({ message }),
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    return await resultOf(response);
  } catch (error) {
    return { status: "retry", error: `FCM could not be reached: ${error instanceof Error ? error.name : "error"}` };
  }
}

/** What expo-notifications shows from a data-only message (its "Android push notification payload specification"). */
function dataOf(message: PushMessage): Record<string, string> {
  return {
    title: message.title, message: message.body,
    // The notification's own data on the phone: what a tap reads (src/push/payload.ts).
    body: JSON.stringify(message.data),
    channelId: channelFor(message.data.kind, message.interruptionLevel === "passive"),
    tag: message.tag, threadIdentifier: message.threadId,
    ...(message.categoryId ? { categoryId: message.categoryId } : {}),
  };
}

const off = (): PushResult => ({ status: "error", error: "Android push is off on this computer: no FCM service account." });

/** Send, one request each; one result for each message, in order. Never throws. */
export async function sendFcm(messages: PushMessage[]): Promise<PushResult[]> {
  const a = load();
  if (!a) return messages.map(off);
  if (Date.now() < backoffUntil) return messages.map(() => ({ status: "retry", error: "FCM asked to slow down." }));
  const bearer = await accessToken(a);
  if (!bearer) return messages.map(() => ({ status: "retry", error: "FCM could not be signed in to." }));
  const results: PushResult[] = [];
  for (const message of messages) {
    results.push(Date.now() < backoffUntil ? { status: "retry", error: "FCM asked to slow down." } : await post(a, bearer, {
      token: message.to, data: dataOf(message),
      android: {
        priority: message.priority === "normal" || message.interruptionLevel === "passive" ? "NORMAL" : "HIGH",
        ...(message.ttl ? { ttl: `${Math.max(1, Math.floor(message.ttl))}s` } : {}),
        collapse_key: message.collapseId.slice(0, 100),
      },
    }));
  }
  return results;
}

/**
 * A message with no notification in it, for the app to act on: what a chat's or a recording's live notification on the phone
 * is told as it changes (the app, awake for it, updates the notification it shows). `data` is strings; `collapseKey` keeps
 * only the newest of those waiting for a phone that is off. High priority wakes a sleeping phone and should be rare: a
 * change of state, not every step. Never throws; "gone" means the token is no good and should be dropped.
 */
export async function sendAndroidData(token: string, data: Record<string, string>, options: { collapseKey?: string; ttl?: number; high?: boolean } = {}): Promise<"ok" | "gone" | "failed" | "retry" | "off"> {
  const a = load();
  if (!a) return "off";
  if (Date.now() < backoffUntil) return "retry";
  const bearer = await accessToken(a);
  if (!bearer) return "retry";
  const result = await post(a, bearer, {
    token, data,
    android: {
      priority: options.high ? "HIGH" : "NORMAL", ttl: `${Math.max(1, Math.floor(options.ttl ?? 60))}s`,
      ...(options.collapseKey ? { collapse_key: options.collapseKey.slice(0, 100) } : {}),
    },
  });
  return result.status === "ok" ? "ok" : result.status === "retry" ? "retry" : result.error === "DeviceNotRegistered" ? "gone" : "failed";
}
